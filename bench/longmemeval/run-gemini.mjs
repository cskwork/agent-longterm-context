#!/usr/bin/env node
// LongMemEval runner for agent-longterm-context using Gemini via Antigravity CLI (agy, OAuth)
// and official LongMemEval judging via Claude CLI (claude-sonnet-5-5 by default).
//
// Mirrors bench/longmemeval/run.mjs for ingestion, prompts, judge prompts, and JSONL schema.
// Memory storage, search, and ledger rendering use the repository's untouched src/ modules.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { estimateTokens } from '../../src/tokens.mjs';
import { elements, haystackRows, lmeDate, questionIndex, SESSION_ID_SCHEME } from './data.mjs';
import { declinedPrompt, judgePrompt } from './judge.mjs';
import { completedQuestions } from './results.mjs';
import { sample } from './sample.mjs';

// LongMemEval dates are wall-clock times stored as UTC. Display them in UTC so labels match the dataset (src/clock.mjs).
process.env.ALC_TZ = 'UTC';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = 'lme';
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    n: { type: 'string', default: '50' },
    seed: { type: 'string', default: '1' },
    ids: { type: 'string' },
    mode: { type: 'string', default: 'auto' },
    model: { type: 'string', default: 'gemini-4-neon-medium' },
    'judge-model': { type: 'string', default: 'claude-sonnet-5-5' },
    concurrency: { type: 'string', default: '4' },
    'max-turns': { type: 'string', default: '12' },
    'auto-budget': { type: 'string', default: '8000' },
    'later-min-weight': { type: 'string', default: '10' },
    'later-budget': { type: 'string', default: '2000' },
    guide: { type: 'boolean', default: false },
    multi: { type: 'boolean', default: false },
    effort: { type: 'string' },
    retries: { type: 'string', default: '3' },
    'timeout-sec': { type: 'string', default: '300' },
    'chunk-bytes': { type: 'string', default: '150000' },
    'spawn-stagger-ms': { type: 'string', default: '2000' },
    'ledger-only': { type: 'boolean', default: false },
  },
});

if (!opt.data || !opt.out) throw new Error('--data and --out are required');
if (!['auto', 'alc', 'full', 'later'].includes(opt.mode)) throw new Error(`--mode must be auto, alc, full or later: ${opt.mode}`);
if (opt.multi && (!opt.guide || opt.mode === 'full')) throw new Error('--multi adds a rule to --guide about a memory tool: use it with --guide and --mode auto or alc');

const CONCURRENCY = Number(opt.concurrency);
const MAX_TURNS = Number(opt['max-turns']);
const MAX_RETRIES = Number(opt.retries);
const TIMEOUT_SEC = Number(opt['timeout-sec']);
const CHUNK_BYTES = Number(opt['chunk-bytes']);
const SPAWN_STAGGER_MS = Number(opt['spawn-stagger-ms']);
const AUTO_BUDGET = opt.mode === 'auto' ? Number(opt['auto-budget']) : opt.mode === 'later' ? Number(opt['later-budget']) : null;
const EFFORT = opt.effort ?? opt.model.match(/-(low|medium|high|xhigh|max)$/)?.[1] ?? null;
const sessionIdScheme = opt.mode === 'full' ? 'transcript-ordinal' : SESSION_ID_SCHEME;

const CLEAN_CWD = path.resolve(opt.out, 'cwd');
const ANSWERS_DIR = path.resolve(opt.out, 'answers');
const EVENTS_FILE = path.resolve(opt.out, 'events.jsonl');
const CONV_FILE = path.resolve(opt.out, 'conversations.txt');
const RESULTS_FILE = path.resolve(opt.out, 'results.jsonl');

function probeVersion(bin, args = ['--version']) {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000 });
  return (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || 'unknown';
}

const AGY_VERSION = probeVersion('agy');
const CLAUDE_VERSION = probeVersion('claude');

const ALLOWED_ALC_TOOLS = new Set(['context_recall', 'context_read']);
const DISALLOWED_ALC_TOOLS = [
  'context_state',
  'context_apply',
  'context_log',
  'context_history',
  'context_probe',
  'context_diff',
];

function appendJsonl(file, obj) {
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}

function atomicWrite(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function logEvent(ev) {
  appendJsonl(EVENTS_FILE, { ts: new Date().toISOString(), ...ev });
}

function classifyError(message) {
  const msg = String(message || '');
  if (/authentication failed or timed out|auth timed out/i.test(msg)) return 'TEMPORARY';
  if (/unauthorized|authentication|not logged in|sign in|login required|401\b/i.test(msg)) return 'AUTH';
  if (/quota|usage.?limit|limit reached|exhausted|credit balance|out of credits|resource_exhausted|five hour|weekly limit|rate.?limit.*exceeded/i.test(msg)) return 'QUOTA';
  if (/429\b|rate.?limit|overloaded|timed out|deadline_exceeded|temporarily unavailable|connection reset|econnreset|socket hang up|503\b|502\b|500\b|internal error|empty response/i.test(msg)) return 'TEMPORARY';
  return 'CLI';
}

let lastSpawnAt = 0;
let spawnQueue = Promise.resolve();
function acquireSpawnSlot() {
  const run = spawnQueue.then(async () => {
    const wait = lastSpawnAt + SPAWN_STAGGER_MS - Date.now();
    if (wait > 0) await delay(wait);
    lastSpawnAt = Date.now();
  });
  spawnQueue = run.catch(() => {});
  return run;
}

function countToolRounds(indices) {
  if (indices.size === 0) return 0;
  const sorted = [...indices].sort((a, b) => a - b);
  let rounds = 1;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] > sorted[i - 1] + 1) rounds++;
  }
  return rounds;
}

function makeError(message, codeOverride) {
  const code = codeOverride || classifyError(message);
  return Object.assign(new Error(String(message).slice(0, 1500)), { code });
}

function ingest(q, home) {
  fs.rmSync(home, { recursive: true, force: true });
  const store = new Store({ file: bankFile(home, BANK), bank: BANK });
  try {
    const { rows, meta } = haystackRows(q);
    const t0 = performance.now();
    const ids = store.importEvents(rows);
    return { events: rows.length, ms: Math.round(performance.now() - t0), answerIds: ids.filter((id, i) => meta[i].hasAnswer) };
  } finally {
    store.close();
  }
}

function autoContext(q, home) {
  const now = lmeDate(q.question_date);
  const store = new Store({ file: bankFile(home, BANK), bank: BANK, now: () => now });
  try {
    const r = store.recall({ query: q.question, limit: 50 });
    return renderRecall(r, 'raw', Number(opt['auto-budget']), store);
  } finally {
    store.close();
  }
}

function laterContext(q, home) {
  const now = lmeDate(q.question_date);
  const store = new Store({ file: bankFile(home, BANK), bank: BANK, now: () => now });
  try {
    const r = store.recall({ query: q.question, limit: 50 });
    const weight = r.signal?.bestWeight ?? 0;
    const attach = weight > 0 && weight >= Number(opt['later-min-weight']);
    return { weight, hits: attach ? renderRecall(r, 'raw', Number(opt['later-budget']), store) : null };
  } finally {
    store.close();
  }
}

const REMINDER = `Past context for this session was attached at its first prompt (bank=${BANK}). For earlier decisions, reasons, or work that is not in this conversation, call context_recall, then context_read on the hits.`;

// Verbatim from bench/longmemeval/run.mjs
const GUIDE = `
How to answer:
- Give one definite answer. When the sessions support an answer by a reasonable reading, state it. Do not hedge it into alternatives, and do not refuse because a detail is not repeated word for word: something the user describes inside a conversation about a place, event or product belongs to it unless the session says otherwise.
- First check that the sessions are about the very thing the question names. If the question asks about a person, item or activity that never appears (only a similar one does), say the information is not there and mention what was said instead. A thing that was never mentioned is unknown, not zero: do not turn a missing record into "0" or "none".
- For advice, suggestions or recommendations, tailor the answer to what the sessions tell you about the user (preferences, past experiences, things they own or already tried). Do not answer generically, and do not ask for details you already have.
- For questions that count, add up or compare, first list every instance across all sessions with its date, then compute. Count each distinct thing once. Include things the user mentioned only in passing, and give a single number.
- For time questions, compute from the session dates. A relative expression inside a session ("last month", "two weeks ago") is relative to that session's date, not to today.
- When a fact changed over time, the most recent session is the current truth.`;

const MULTI = `
- When a matching session was left out, or the ledger does not show the thing the question asks about, call context_recall once more: put 3 to 5 keyword sets that name the same thing differently (synonyms, broader terms, related names) in "queries", the session names you have already seen in "skip_sessions", and a "budget" of 8000. Without "skip_sessions" the same sessions come back and the ones left out stay out. Do not search one word at a time.`;

const guide = () => (opt.guide ? GUIDE : '') + (opt.multi ? MULTI : '');

const ALC_SYSTEM = (date) => `You are a personal assistant with long-term memory of your past chat sessions with the user.
Your memory is available ONLY through the context_recall tool (lexical search over raw past messages; each hit shows its id, date and session) and context_read (expand hits by id to the full message plus neighbouring turns).
Today is ${date}.
Search before answering. Use short keyword queries (2-5 distinctive words, not full sentences), and search again with synonyms or related words if the first results are not enough. For questions spanning several sessions, search for each part. For time questions, use the dates shown on the hits. If a hit is cut off or you need the surrounding turns, call context_read with its id.
If the memory does not contain the information, say you don't know. Finish with a concise final answer.${guide()}`;

const AUTO_SYSTEM = (date) => `You are a personal assistant with long-term memory of your past chat sessions with the user.
The user's message comes with a "memory ledger": the past sessions found by searching your memory for the question, oldest first. Each session header gives its date and how many days before today it was. Inside a session every message the user wrote is shown as written; your own replies are shown only where they matched the search, and only the matching passage. Lines marked with a triangle are the messages that matched. A message that was cut says so in brackets after the role, with its full length. The last lines say whether any matching session was left out for space.
Today is ${date}.
Answer from the ledger. You answer in one turn and the user cannot reply, so never ask a question back and never offer to look something up: when the part you need is cut off, a matching session was left out, or the ledger does not mention what is asked, call context_read with the ev ids (full message plus neighbouring turns) or context_recall with other keywords now, and then answer.
If the memory does not contain the information, say you don't know. Finish with a concise final answer.${guide()}`;

const REMINDER_SYSTEM = (date) => `You are a personal assistant with long-term memory of your past chat sessions with the user, available through the context_recall tool (lexical search over raw past messages) and context_read (expand hits by id).
Today is ${date}.
You answer in one turn and the user cannot reply, so never ask a question back.
If the memory does not contain the information, say you don't know. Finish with a concise final answer.${guide()}`;

const FULL_SYSTEM = (date) => `You are a personal assistant. Below the question are the full transcripts of your past chat sessions with the user, each with its date.
Today is ${date}. Answer the question from those sessions. If they do not contain the information, say you don't know. Finish with a concise final answer.${guide()}`;

const MCP_HARNESS_NOTE = `[Harness note: When calling context_recall or context_read, call ONLY the "alc_bench" MCP server via call_mcp_tool (for example context_recall({query, queries?, skip_sessions?, budget?, limit?}) and context_read({ids, id?, around?, budget?})). Always pass "budget": 1800 (and never exceed 2000) on BOTH context_recall and context_read calls, because this CLI offloads tool outputs over 10 KB to a file that read_file cannot access; if you need more results, use skip_sessions or narrower queries/ids across smaller calls. Do not call any other MCP server, do not call context_state at start, and do not use file, shell, web, or subagent tools.]`;

function sliceUtf8Chunks(str, maxBytes) {
  const out = [];
  let start = 0;
  while (start < str.length) {
    let end = Math.min(str.length, start + maxBytes);
    // Avoid splitting surrogate pairs
    if (end < str.length && str.charCodeAt(end - 1) >= 0xd800 && str.charCodeAt(end - 1) <= 0xdbff) end--;
    while (end > start && Buffer.byteLength(str.slice(start, end), 'utf8') > maxBytes) {
      end = Math.max(start + 1, end - Math.ceil((Buffer.byteLength(str.slice(start, end), 'utf8') - maxBytes) / 2));
      if (end < str.length && str.charCodeAt(end - 1) >= 0xd800 && str.charCodeAt(end - 1) <= 0xdbff) end--;
    }
    out.push(str.slice(start, end));
    start = end;
  }
  return out;
}

function splitTranscriptChunks(sessionBlocks, maxBytes) {
  const chunks = [];
  let cur = '';
  const flush = () => {
    if (cur.length > 0) {
      chunks.push(cur);
      cur = '';
    }
  };
  const pushPiece = (piece, sep) => {
    const candidate = cur ? cur + sep + piece : piece;
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      cur = candidate;
      return;
    }
    flush();
    if (Buffer.byteLength(piece, 'utf8') <= maxBytes) {
      cur = piece;
      return;
    }
    // Single block larger than maxBytes: split by lines, then by UTF-8 bytes if needed
    for (const line of piece.split('\n')) {
      const lineCand = cur ? cur + '\n' + line : line;
      if (Buffer.byteLength(lineCand, 'utf8') <= maxBytes) {
        cur = lineCand;
      } else {
        flush();
        if (Buffer.byteLength(line, 'utf8') <= maxBytes) {
          cur = line;
        } else {
          for (const sub of sliceUtf8Chunks(line, maxBytes)) {
            chunks.push(sub);
          }
        }
      }
    }
  };
  for (const block of sessionBlocks) pushPiece(block, '\n\n');
  flush();
  return chunks;
}

async function runAgy({ prompts, home, date, useMcp }) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alc-agy-ws-')));
  try {
    fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
    const mcpServers = {
      'agent-longterm-context': { disabled: true },
      mempalace: { disabled: true },
      context7_context7: { disabled: true },
      nanobanana_nanobanana: { disabled: true },
    };
    if (useMcp) {
      mcpServers.alc_bench = {
        command: process.execPath,
        args: [path.join(ROOT, 'src/mcp.mjs'), '--bank', BANK],
        env: { ALC_HOME: home, ALC_NOW: lmeDate(date), ALC_TZ: 'UTC' },
      };
    }
    fs.writeFileSync(path.join(ws, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers }, null, 2), 'utf8');

    const deny = [
      'read_file(*)',
      'write_file(*)',
      'command(*)',
      'read_url(*)',
      'execute_url(*)',
      'download_url(*)',
      'mcp(agent-longterm-context/*)',
      'mcp(mempalace/*)',
      'mcp(context7_context7/*)',
      'mcp(nanobanana_nanobanana/*)',
      ...DISALLOWED_ALC_TOOLS.map((t) => `mcp(alc_bench/${t})`),
    ];
    const allow = useMcp ? ['mcp(alc_bench/context_recall)', 'mcp(alc_bench/context_read)'] : [];
    if (!useMcp) deny.push('mcp(alc_bench/*)');

    const settings = {
      trustedWorkspaces: [ws],
      toolPermission: 'request-review',
      allowNonWorkspaceAccess: false,
      permissions: { deny, allow },
    };

    const agyLogPath = path.join(ws, 'agy.log');
    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--model', opt.model,
      '--disable-slash-commands',
      '--print-timeout', `${TIMEOUT_SEC}s`,
      '--log-file', agyLogPath,
      '--settings', JSON.stringify(settings),
    ];

    const promptBytes = prompts.reduce((s, p) => s + Buffer.byteLength(p, 'utf8'), 0);

    await acquireSpawnSlot();

    return await new Promise((resolve, reject) => {
      const child = spawn('agy', args, {
        cwd: ws,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });

      let buf = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      let gaveUp = null;
      let promptIdx = 0;
      let conversationId = '';
      let toolCalls = 0;
      let offloadedTools = 0;
      let finalTurnSteps = 0;
      let lastStepUsage = null;
      let lastResult = null;
      let streamError = null;
      const doneSteps = new Set();
      const toolStepIndices = new Set();
      const blockedTools = [];
      const unexpectedTools = [];

      const killChild = () => {
        try { child.kill('SIGTERM'); } catch {}
        const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
        t.unref();
      };

      const watchdog = setTimeout(() => {
        timedOut = true;
        killChild();
      }, (TIMEOUT_SEC + 30) * 1000);
      watchdog.unref();

      const sendPrompt = (idx) => {
        if (child.stdin.destroyed || child.stdin.writableEnded) return;
        const line = JSON.stringify({ event: 'user', message: { content: prompts[idx] } }) + '\n';
        child.stdin.write(line, 'utf8');
      };

      const handleEvent = (ev) => {
        if (!ev || typeof ev !== 'object') return;
        if (ev.event === 'init') {
          if (ev.conversation_id) conversationId = ev.conversation_id;
          return;
        }
        if (ev.event === 'error') {
          streamError = ev.error?.message || ev.message || JSON.stringify(ev);
          return;
        }
        if (ev.event === 'step_update' && ev.step_update) {
          const su = ev.step_update;
          if (su.conversation_id && !conversationId) conversationId = su.conversation_id;
          if (su.state !== 'DONE') return;
          const key = `${promptIdx}:${su.step_index}:${su.step_type}`;
          if (doneSteps.has(key)) return;
          doneSteps.add(key);

          if (su.step_type === 'tool' && su.tool_info) {
            const ti = su.tool_info;
            const isAllowedMcp =
              useMcp &&
              ti.name === 'call_mcp_tool' &&
              ti.parameters?.ServerName === 'alc_bench' &&
              ALLOWED_ALC_TOOLS.has(ti.parameters?.ToolName);
            if (isAllowedMcp) {
              toolCalls++;
              if (String(ti.output || '').includes('The output was large and was saved to:')) offloadedTools++;
              if (Number.isFinite(Number(su.step_index))) toolStepIndices.add(Number(su.step_index));
              const rounds = countToolRounds(toolStepIndices);
              if (rounds >= MAX_TURNS && !gaveUp) {
                gaveUp = 'error_max_turns';
                killChild();
              }
            } else {
              const label =
                ti.name === 'call_mcp_tool'
                  ? `mcp:${ti.parameters?.ServerName}/${ti.parameters?.ToolName}`
                  : String(ti.name || su.tool_name || 'unknown');
              if (ti.error) blockedTools.push(label);
              else unexpectedTools.push(label);
            }
          } else if (su.step_type === 'agent_response') {
            if (promptIdx === prompts.length - 1) finalTurnSteps++;
            if (su.usage) lastStepUsage = su.usage;
          }
          return;
        }
        if (ev.event === 'result' && ev.result) {
          lastResult = ev.result;
          if (ev.result.conversation_id) conversationId = ev.result.conversation_id;
          if (ev.result.status !== 'SUCCESS' || gaveUp) {
            try { child.stdin.end(); } catch {}
            return;
          }
          if (promptIdx + 1 < prompts.length) {
            promptIdx++;
            sendPrompt(promptIdx);
          } else {
            try { child.stdin.end(); } catch {}
          }
        }
      };

      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        buf += chunk;
        for (let nl; (nl = buf.indexOf('\n')) !== -1; ) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            handleEvent(JSON.parse(line));
          } catch {
            // ignore non-JSON diagnostic lines if any
          }
        }
      });
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-8000);
      });
      child.stdin.on('error', (err) => {
        if (err.code !== 'EPIPE' && !settled) {
          settled = true;
          clearTimeout(watchdog);
          reject(makeError(`agy stdin error: ${err.message}`, 'TEMPORARY'));
        }
      });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(watchdog);
          reject(makeError(`agy spawn error: ${err.message}`, 'CLI'));
        }
      });
      child.on('close', (code) => {
        clearTimeout(watchdog);
        if (settled) return;
        settled = true;
        if (buf.trim()) {
          try { handleEvent(JSON.parse(buf.trim())); } catch {}
        }

        const u = lastResult?.usage ?? { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0 };
        const inputTokens = (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0);
        const finalTurnInputTokens = lastStepUsage
          ? (lastStepUsage.input_tokens ?? 0) + (lastStepUsage.cache_read_tokens ?? 0)
          : inputTokens;
        const toolRounds = countToolRounds(toolStepIndices);

        if (gaveUp) {
          return resolve({
            result: '',
            gave_up: gaveUp,
            conversation_id: conversationId,
            answer_turns: useMcp ? 1 + toolRounds : Math.max(1, finalTurnSteps),
            answer_tool_calls: toolCalls,
            answer_tool_rounds: toolRounds,
            offloaded_tools: offloadedTools,
            blocked_tools: blockedTools,
            unexpected_tools: unexpectedTools,
            input_tokens: inputTokens,
            input_tokens_uncached: u.input_tokens ?? 0,
            cache_read_tokens: u.cache_read_tokens ?? 0,
            final_turn_input_tokens: finalTurnInputTokens,
            output_tokens: u.output_tokens ?? 0,
            thinking_tokens: u.thinking_tokens ?? 0,
            prompt_bytes: promptBytes,
            prompt_chunks: prompts.length,
            prompt_truncated: false,
          });
        }

        if (timedOut) {
          return reject(makeError(`agy timed out after ${TIMEOUT_SEC + 30}s. stderr: ${stderr.slice(0, 500)}`, 'TEMPORARY'));
        }

        if (code !== 0 || !lastResult || lastResult.status !== 'SUCCESS') {
          let logTail = '';
          if (!stderr && fs.existsSync(agyLogPath)) {
            try { logTail = fs.readFileSync(agyLogPath, 'utf8').slice(-800); } catch {}
          }
          const msg = lastResult?.error || streamError || stderr || logTail || `agy exited ${code} (status=${lastResult?.status ?? 'none'})`;
          return reject(makeError(msg));
        }

        const responseText = String(lastResult.response ?? '').trim();
        const promptTruncated = /<truncated \d+ bytes>/i.test(responseText);
        if (promptTruncated) {
          return reject(makeError(`Prompt was truncated by agy (prompt_bytes=${promptBytes}, chunks=${prompts.length})`, 'CLI'));
        }
        if (unexpectedTools.length > 0) {
          return reject(makeError(`Unexpected non-benchmark tool(s) executed: ${unexpectedTools.join(', ')}`, 'TEMPORARY'));
        }
        if (!responseText) {
          return reject(makeError('Empty response from agy', 'TEMPORARY'));
        }

        resolve({
          result: responseText,
          gave_up: null,
          conversation_id: conversationId,
          answer_turns: useMcp ? 1 + toolRounds : Math.max(1, finalTurnSteps),
          answer_tool_calls: toolCalls,
          answer_tool_rounds: toolRounds,
          offloaded_tools: offloadedTools,
          blocked_tools: blockedTools,
          unexpected_tools: unexpectedTools,
          input_tokens: inputTokens,
          input_tokens_uncached: u.input_tokens ?? 0,
          cache_read_tokens: u.cache_read_tokens ?? 0,
          final_turn_input_tokens: finalTurnInputTokens,
          output_tokens: u.output_tokens ?? 0,
          thinking_tokens: u.thinking_tokens ?? 0,
          prompt_bytes: promptBytes,
          prompt_chunks: prompts.length,
          prompt_truncated: false,
        });
      });

      sendPrompt(0);
    });
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

const BASE_CLAUDE_ARGS = ['-p', '--output-format', 'json', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--tools', ''];

function claude(args, input, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: CLEAN_CWD, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '';
    let err = '';
    let settled = false;
    let timedOut = false;

    const watchdog = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
      t.unref();
    }, timeoutMs);
    watchdog.unref();

    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-6000)));
    child.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE' && !settled) {
        settled = true;
        clearTimeout(watchdog);
        reject(makeError(`claude stdin error: ${e.message}`, 'TEMPORARY'));
      }
    });
    child.on('error', (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(watchdog);
        reject(makeError(`claude spawn error: ${e.message}`, 'CLI'));
      }
    });
    child.on('close', (code) => {
      clearTimeout(watchdog);
      if (settled) return;
      settled = true;
      if (timedOut) return reject(makeError(`claude timed out after ${timeoutMs}ms: ${err.slice(0, 400)}`, 'TEMPORARY'));
      let r = null;
      const trimmed = out.trim();
      if (trimmed.startsWith('{')) {
        try { r = JSON.parse(trimmed); } catch {}
      }
      if (code !== 0 || !r || r.is_error) {
        const msg = r?.result || err || out || `claude exited ${code}`;
        return reject(makeError(`claude exited ${code}: ${String(msg).slice(0, 600)}`));
      }
      resolve(r);
    });
    child.stdin.end(input, 'utf8');
  });
}

async function withRetry(fn, { questionId, stage }) {
  let retries = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      const value = await fn(attempt);
      return { value, retries };
    } catch (err) {
      const code = err.code || classifyError(err.message);
      logEvent({ question_id: questionId, stage, attempt, event: 'error', code, message: err.message });
      if (code !== 'TEMPORARY' || attempt > MAX_RETRIES) {
        throw Object.assign(err, { code, retries });
      }
      retries++;
      const waitMs = 2000 * 3 ** (attempt - 1);
      logEvent({ question_id: questionId, stage, attempt, event: 'retry', code, wait_ms: waitMs });
      await delay(waitMs);
    }
  }
}

async function answerQuestion(q, home, answerIds) {
  const date = q.question_date;
  const useMcp = !opt['ledger-only'] && opt.mode !== 'full';

  if (opt.mode === 'alc' || opt.mode === 'auto' || opt.mode === 'later') {
    const note = useMcp ? `\n\n${MCP_HARNESS_NOTE}` : '';
    if (opt.mode === 'alc') {
      const prompt = `${ALC_SYSTEM(date)}${note}\n\nQuestion: ${q.question}`;
      if (Buffer.byteLength(prompt, 'utf8') > 180000) throw makeError(`alc prompt exceeds 180KB (${Buffer.byteLength(prompt, 'utf8')} bytes)`, 'CLI');
      return { ...(await runAgy({ prompts: [prompt], home, date, useMcp })), auto_tokens: 0, auto_complete: null };
    }
    if (opt.mode === 'later') {
      const { weight, hits: lh } = laterContext(q, home);
      const extra = { later_weight: Math.round(weight * 10) / 10, later_attached: lh !== null, auto_tokens: lh ? estimateTokens(lh) : 0, auto_complete: null };
      const prompt = lh
        ? `${AUTO_SYSTEM(date)}${note}\n\nQuestion: ${q.question}\n\n<memory ledger>\n${lh}\n</memory ledger>`
        : `${REMINDER_SYSTEM(date)}${note}\n\nQuestion: ${q.question}\n\n<memory reminder>${REMINDER}</memory reminder>`;
      if (Buffer.byteLength(prompt, 'utf8') > 180000) throw makeError(`later prompt exceeds 180KB (${Buffer.byteLength(prompt, 'utf8')} bytes)`, 'CLI');
      return { ...(await runAgy({ prompts: [prompt], home, date, useMcp })), ...extra };
    }
    const hits = autoContext(q, home);
    const shown = new Set([...hits.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
    const complete = answerIds.length === 0 ? null : answerIds.every((id) => shown.has(id));
    const prompt = `${AUTO_SYSTEM(date)}${note}\n\nQuestion: ${q.question}\n\n<memory ledger>\n${hits}\n</memory ledger>`;
    if (Buffer.byteLength(prompt, 'utf8') > 180000) throw makeError(`auto prompt exceeds 180KB (${Buffer.byteLength(prompt, 'utf8')} bytes)`, 'CLI');
    return {
      ...(await runAgy({ prompts: [prompt], home, date, useMcp })),
      auto_tokens: estimateTokens(hits),
      auto_complete: complete,
    };
  }

  // mode === 'full'
  const sessionBlocks = q.haystack_sessions.map(
    (s, i) => `### Session ${i + 1} (${q.haystack_dates[i]})\n${s.map((t) => `${t.role}: ${t.content}`).join('\n')}`,
  );
  const fullSingle = `${FULL_SYSTEM(date)}\n\nQuestion: ${q.question}\n\n${sessionBlocks.join('\n\n')}`;
  let prompts;
  if (Buffer.byteLength(fullSingle, 'utf8') <= CHUNK_BYTES) {
    prompts = [fullSingle];
  } else {
    const chunks = splitTranscriptChunks(sessionBlocks, CHUNK_BYTES);
    prompts = chunks.map((chunk, i) => {
      if (i < chunks.length - 1) {
        return `Part ${i + 1} of ${chunks.length} of the past chat session transcripts follows. Read and retain it. Do not answer any question yet; reply with ONLY "ACK".\n\n${chunk}`;
      }
      return `${FULL_SYSTEM(date)}\n\nAll ${chunks.length} parts of the past chat session transcripts are now in this conversation (final part ${chunks.length} of ${chunks.length} is below). Answer the question using ALL parts from Part 1 through Part ${chunks.length}. Do not call any tools.\n\nQuestion: ${q.question}\n\n${chunk}`;
    });
  }
  return { ...(await runAgy({ prompts, home: null, date, useMcp: false })), auto_tokens: 0, auto_complete: null };
}

async function judgeOnce(promptText) {
  const r = await claude([...BASE_CLAUDE_ARGS, '--model', opt['judge-model'], '--max-turns', '1'], promptText);
  const text = String(r.result ?? '').trim();
  const verdict = text.toLowerCase();
  if (!/^(yes|no)\b/.test(verdict)) {
    throw makeError(`judge said neither yes nor no: ${JSON.stringify(text.slice(0, 200))}`, 'TEMPORARY');
  }
  return { yes: verdict.startsWith('yes'), cost: r.total_cost_usd ?? 0 };
}

async function judgeAnswer(q, response) {
  const r = await judgeOnce(judgePrompt(q, response));
  return { correct: r.yes, cost: r.cost };
}

async function declinedAnswer(q, response) {
  const r = await judgeOnce(declinedPrompt(q, response));
  return { declined: r.yes, cost: r.cost };
}

function answerCheckpointFile(questionId) {
  return path.join(ANSWERS_DIR, `${questionId}.json`);
}

async function runOne(q) {
  const ckptPath = answerCheckpointFile(q.question_id);
  let saved = null;
  if (fs.existsSync(ckptPath)) {
    saved = JSON.parse(fs.readFileSync(ckptPath, 'utf8'));
  }

  let ing;
  let a;
  let ms;
  let answerRetries = 0;

  if (saved) {
    ing = saved.ing;
    a = saved.a;
    ms = saved.ms;
    answerRetries = saved.answerRetries ?? 0;
  } else {
    const home = path.resolve(opt.out, 'banks', q.question_id);
    ing = opt.mode === 'full' ? { events: 0, ms: 0, answerIds: [] } : ingest(q, home);
    try {
      const t0 = performance.now();
      const res = await withRetry(() => answerQuestion(q, home, ing.answerIds), { questionId: q.question_id, stage: 'answer' });
      a = res.value;
      answerRetries = res.retries;
      ms = Math.round(performance.now() - t0);
      if (a.conversation_id) fs.appendFileSync(CONV_FILE, `${a.conversation_id}\n`, 'utf8');
      atomicWrite(ckptPath, JSON.stringify({ ing: { events: ing.events, ms: ing.ms }, a, ms, answerRetries }));
    } finally {
      if (opt.mode !== 'full') fs.rmSync(home, { recursive: true, force: true });
    }
  }

  let judgeRetries = 0;
  let j;
  if (a.gave_up) {
    j = { correct: false, cost: 0 };
  } else {
    const jr = await withRetry(() => judgeAnswer(q, a.result), { questionId: q.question_id, stage: 'judge' });
    j = jr.value;
    judgeRetries += jr.retries;
  }

  const abstention = q.question_id.endsWith('_abs');
  let d;
  if (j.correct || a.gave_up || abstention) {
    d = { declined: null, cost: 0 };
  } else {
    const dr = await withRetry(() => declinedAnswer(q, a.result), { questionId: q.question_id, stage: 'declined' });
    d = dr.value;
    judgeRetries += dr.retries;
  }

  return {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention,
    mode: opt.mode,
    session_id_scheme: sessionIdScheme,
    guide: opt.guide,
    multi: opt.multi,
    effort: EFFORT,
    auto_budget: AUTO_BUDGET,
    later_min_weight: opt.mode === 'later' ? Number(opt['later-min-weight']) : undefined,
    model: opt.model,
    judge_model: opt['judge-model'],
    question: q.question,
    gold: q.answer,
    hypothesis: a.result,
    correct: j.correct,
    declined: d.declined,
    gave_up: a.gave_up ?? null,
    ingest_events: ing.events,
    ingest_ms: ing.ms,
    ingest_llm_calls: 0,
    answer_ms: ms,
    answer_turns: a.answer_turns,
    auto_context_tokens: a.auto_tokens ?? 0,
    later_weight: a.later_weight,
    later_attached: a.later_attached,
    auto_complete: a.auto_complete ?? null,
    input_tokens: a.input_tokens,
    output_tokens: a.output_tokens,
    answer_cost_usd: 0,
    judge_cost_usd: j.cost + d.cost,
    provider: 'agy-oauth',
    cli_version: AGY_VERSION,
    judge_cli_version: CLAUDE_VERSION,
    alc_version: PKG.version,
    answer_tool_calls: a.answer_tool_calls ?? 0,
    answer_tool_rounds: a.answer_tool_rounds ?? 0,
    offloaded_tools: a.offloaded_tools ?? 0,
    blocked_tools: a.blocked_tools ?? [],
    unexpected_tools: a.unexpected_tools ?? [],
    input_tokens_uncached: a.input_tokens_uncached ?? 0,
    cache_read_tokens: a.cache_read_tokens ?? 0,
    final_turn_input_tokens: a.final_turn_input_tokens ?? a.input_tokens,
    thinking_tokens: a.thinking_tokens ?? 0,
    prompt_bytes: a.prompt_bytes ?? 0,
    prompt_chunks: a.prompt_chunks ?? 1,
    prompt_truncated: a.prompt_truncated ?? false,
    retries: answerRetries + judgeRetries,
    answer_retries: answerRetries,
    judge_retries: judgeRetries,
    conversation_id: a.conversation_id ?? '',
  };
}

// Main
const index = questionIndex(opt.data);
if (opt.ids) {
  for (const id of opt.ids.split(',')) {
    if (!index.some((q) => q.question_id === id)) throw new Error(`no question ${id}`);
  }
}
const picked = new Set(opt.ids ? opt.ids.split(',') : sample(index, Number(opt.n), Number(opt.seed)).map((q) => q.question_id));
fs.mkdirSync(CLEAN_CWD, { recursive: true });
fs.mkdirSync(ANSWERS_DIR, { recursive: true });

const done = completedQuestions(RESULTS_FILE, {
  mode: opt.mode,
  session_id_scheme: sessionIdScheme,
  model: opt.model,
  auto_budget: AUTO_BUDGET,
});
const todoCount = [...picked].filter((id) => !done.has(id)).length;
console.log(
  `${picked.size} picked, ${picked.size - todoCount} already done, ${todoCount} to run ` +
    `(mode=${opt.mode}, budget=${AUTO_BUDGET}, model=${opt.model}, judge=${opt['judge-model']}, guide=${opt.guide}, multi=${opt.multi}, effort=${EFFORT ?? 'default'}, agy=${AGY_VERSION}, claude=${CLAUDE_VERSION})`,
);

function* todoQuestions() {
  if (todoCount === 0) return;
  for (const q of elements(opt.data)) {
    if (picked.has(q.question_id) && !done.has(q.question_id)) yield q;
  }
}

const todo = todoQuestions();
let completed = 0;
let failed = 0;
let consecutiveAuthTimeouts = 0;
let fatalError = null;

async function worker() {
  while (!fatalError) {
    const next = todo.next();
    if (next.done) return;
    const q = next.value;
    try {
      const r = await runOne(q);
      appendJsonl(RESULTS_FILE, r);
      completed++;
      consecutiveAuthTimeouts = 0;
      console.log(
        `${r.correct ? 'O' : 'X'} [${completed}/${todoCount}] ${q.question_id} [${q.question_type}] ` +
          `turns=${r.answer_turns} rounds=${r.answer_tool_rounds} tools=${r.answer_tool_calls} chunks=${r.prompt_chunks} ` +
          `in=${r.input_tokens} (final=${r.final_turn_input_tokens}) ${(r.answer_ms / 1000).toFixed(1)}s` +
          `${r.offloaded_tools ? ` offloaded=${r.offloaded_tools}` : ''}` +
          `${r.retries ? ` retries=${r.retries}` : ''}${r.blocked_tools.length ? ` blocked=${r.blocked_tools.length}` : ''}`,
      );
    } catch (e) {
      failed++;
      const code = e.code || classifyError(e.message);
      const isAuthTimeout = /authentication failed or timed out|auth timed out/i.test(e.message);
      logEvent({ question_id: q.question_id, stage: 'runOne', event: 'failed', code, message: e.message });
      console.error(`! ${q.question_id} [${code}]: ${e.message}`);
      if (isAuthTimeout) {
        consecutiveAuthTimeouts++;
        if (consecutiveAuthTimeouts >= 3) {
          fatalError = Object.assign(e, { code: 'AUTH' });
          logEvent({ question_id: q.question_id, stage: 'runOne', event: 'fatal', code: 'AUTH', message: `3 consecutive auth timeouts: ${e.message}` });
          return;
        }
      } else {
        consecutiveAuthTimeouts = 0;
      }
      if (code === 'QUOTA' || code === 'AUTH') {
        fatalError = e;
        logEvent({ question_id: q.question_id, stage: 'runOne', event: 'fatal', code, message: e.message });
        return;
      }
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));

if (fatalError) {
  console.error(`FATAL [${fatalError.code}]: ${fatalError.message} — ${completed}/${todoCount} completed in this run; rerun to resume`);
  process.exit(2);
}
if (failed) {
  console.error(`${failed} question(s) failed (${completed}/${todoCount} completed) — rerun the same command to retry them`);
  process.exit(1);
}
