#!/usr/bin/env node
// LongMemEval runner for agent-longterm-context.
//
// For each question:
//   1. ingest   — every turn of every haystack session is stored as a raw event (no LLM call).
//                 The event timestamp is the session date, so recall results carry dates.
//   2. answer   — `claude -p` gets ONLY the context_recall tool of our MCP server and must search
//                 the memory itself (mode=alc), or gets the whole haystack in the prompt (mode=full).
//   3. judge    — the official LongMemEval yes/no judge prompt (judge.mjs), run with --judge-model.
//
// Output: <out>/results.jsonl (one line per question, resumable) — summarize with report.mjs.
//
//   node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s50 --n 50 --mode alc

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';
import { judgePrompt } from './judge.mjs';
import { sample } from './sample.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = 'lme';
const EVENT_MAX = 20000;

const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    n: { type: 'string', default: '50' },
    seed: { type: 'string', default: '1' },
    ids: { type: 'string' },
    mode: { type: 'string', default: 'alc' },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    'judge-model': { type: 'string', default: 'claude-sonnet-5-5' },
    concurrency: { type: 'string', default: '3' },
    'max-turns': { type: 'string', default: '12' },
    'max-usd': { type: 'string', default: '0.5' },
  },
});
if (!opt.data || !opt.out) throw new Error('--data and --out are required');
if (!['alc', 'full'].includes(opt.mode)) throw new Error(`--mode must be alc or full: ${opt.mode}`);

/** "2023/05/20 (Sat) 02:21" → "2023-05-20T02:21:00.000Z" */
export function lmeDate(s) {
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) \(\w{3}\) (\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`unexpected LongMemEval date: ${JSON.stringify(s)}`);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z`;
}

/** Split text into ≤EVENT_MAX chunks so nothing is dropped. */
function chunks(text) {
  const out = [];
  for (let i = 0; i < text.length; i += EVENT_MAX) out.push(text.slice(i, i + EVENT_MAX));
  return out;
}

function ingest(q, home) {
  fs.rmSync(home, { recursive: true, force: true });
  let ts = '';
  const store = new Store({ file: bankFile(home, BANK), bank: BANK, now: () => ts });
  const t0 = performance.now();
  let events = 0;
  try {
    store.tx(() => {
      q.haystack_sessions.forEach((session, i) => {
        ts = lmeDate(q.haystack_dates[i]);
        const sid = String(q.haystack_session_ids[i]);
        for (const turn of session) {
          for (const part of chunks(turn.content)) {
            if (part.trim() === '') continue;
            store.db.prepare('INSERT INTO events (ts, role, session, text) VALUES (?, ?, ?, ?)').run(ts, turn.role === 'user' ? 'user' : 'agent', sid, part);
            store.db.prepare('INSERT INTO events_fts (rowid, text) VALUES (last_insert_rowid(), ?)').run(part);
            events++;
          }
        }
      });
    });
  } finally {
    store.close();
  }
  return { events, ms: Math.round(performance.now() - t0) };
}

function claude(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: CLEAN_CWD, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      // Hitting --max-turns / --max-budget-usd is a legitimate outcome (the agent gave no answer), not a crash.
      const r = out.trim().startsWith('{') ? JSON.parse(out) : null;
      if (r && (r.subtype === 'error_max_turns' || r.subtype === 'error_max_budget_usd')) return resolve({ ...r, result: '', gave_up: r.subtype });
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 500)} ${out.slice(0, 500)}`));
      resolve(r);
    });
    child.stdin.end(input);
  });
}

// No user/project settings, hooks or CLAUDE.md: empty --setting-sources and an empty working directory.
// (--safe-mode is not usable: it also disables the servers passed with --mcp-config.)
const BASE_ARGS = ['-p', '--output-format', 'json', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--tools', ''];
const CLEAN_CWD = path.resolve(opt.out, 'cwd');

const ALC_SYSTEM = (date) => `You are a personal assistant with long-term memory of your past chat sessions with the user.
Your memory is available ONLY through the context_recall tool (lexical keyword search over raw past messages; each hit shows its date and session).
Today is ${date}.
Search before answering. Use short keyword queries (2-5 distinctive words, not full sentences), and search again with synonyms or related words if the first results are not enough. For questions spanning several sessions, search for each part. For time questions, use the dates shown on the hits.
If the memory does not contain the information, say you don't know. Finish with a concise final answer.`;

const FULL_SYSTEM = (date) => `You are a personal assistant. Below the question are the full transcripts of your past chat sessions with the user, each with its date.
Today is ${date}. Answer the question from those sessions. If they do not contain the information, say you don't know. Finish with a concise final answer.`;

async function answer(q, home) {
  const date = q.question_date;
  if (opt.mode === 'alc') {
    const mcp = { mcpServers: { alc: { type: 'stdio', command: process.execPath, args: [path.join(ROOT, 'src/mcp.mjs'), '--bank', BANK], env: { ALC_HOME: home } } } };
    return claude(
      [...BASE_ARGS, '--model', opt.model, '--max-turns', opt['max-turns'], '--max-budget-usd', opt['max-usd'], '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--allowedTools', 'mcp__alc__context_recall', '--system-prompt', ALC_SYSTEM(date)],
      `Question: ${q.question}`,
    );
  }
  const transcript = q.haystack_sessions
    .map((s, i) => `### Session ${i + 1} (${q.haystack_dates[i]})\n${s.map((t) => `${t.role}: ${t.content}`).join('\n')}`)
    .join('\n\n');
  return claude([...BASE_ARGS, '--model', opt.model, '--max-turns', '1', '--system-prompt', FULL_SYSTEM(date)], `Question: ${q.question}\n\n${transcript}`);
}

async function judge(q, response) {
  const r = await claude([...BASE_ARGS, '--model', opt['judge-model'], '--max-turns', '1'], judgePrompt(q, response));
  const verdict = r.result.trim().toLowerCase();
  if (!/^(yes|no)\b/.test(verdict)) throw new Error(`judge said neither yes nor no: ${JSON.stringify(r.result)}`);
  return { correct: verdict.startsWith('yes'), cost: r.total_cost_usd };
}

async function runOne(q) {
  const home = path.resolve(opt.out, 'banks', q.question_id);
  const ing = opt.mode === 'alc' ? ingest(q, home) : { events: 0, ms: 0 };
  const t0 = performance.now();
  const a = await answer(q, home);
  const ms = Math.round(performance.now() - t0);
  // No answer is scored as wrong without asking the judge (an empty reply must not pass as abstention).
  const j = a.gave_up ? { correct: false, cost: 0 } : await judge(q, a.result);
  if (opt.mode === 'alc') fs.rmSync(home, { recursive: true, force: true });
  const u = a.usage;
  return {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention: q.question_id.endsWith('_abs'),
    mode: opt.mode,
    model: opt.model,
    judge_model: opt['judge-model'],
    question: q.question,
    gold: q.answer,
    hypothesis: a.result,
    correct: j.correct,
    gave_up: a.gave_up ?? null,
    ingest_events: ing.events,
    ingest_ms: ing.ms,
    ingest_llm_calls: 0,
    answer_ms: ms,
    answer_turns: a.num_turns,
    input_tokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    output_tokens: u.output_tokens,
    answer_cost_usd: a.total_cost_usd,
    judge_cost_usd: j.cost,
  };
}

const all = JSON.parse(fs.readFileSync(opt.data, 'utf8'));
const picked = opt.ids ? opt.ids.split(',').map((id) => all.find((q) => q.question_id === id) ?? (() => { throw new Error(`no question ${id}`); })()) : sample(all, Number(opt.n), Number(opt.seed));
fs.mkdirSync(CLEAN_CWD, { recursive: true });
const resultsFile = path.join(opt.out, 'results.jsonl');
const done = new Set(fs.existsSync(resultsFile) ? fs.readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).question_id) : []);
const todo = picked.filter((q) => !done.has(q.question_id));
console.log(`${picked.length} picked, ${done.size} already done, ${todo.length} to run (mode=${opt.mode}, model=${opt.model})`);

let next = 0;
let failed = 0;
async function worker() {
  while (next < todo.length) {
    const q = todo[next++];
    try {
      const r = await runOne(q);
      fs.appendFileSync(resultsFile, JSON.stringify(r) + '\n');
      console.log(`${r.correct ? 'O' : 'X'} ${q.question_id} [${q.question_type}] turns=${r.answer_turns} in=${r.input_tokens} $${r.answer_cost_usd.toFixed(3)}`);
    } catch (e) {
      failed++;
      console.error(`! ${q.question_id}: ${e.message}`);
    }
  }
}
await Promise.all(Array.from({ length: Number(opt.concurrency) }, worker));
if (failed) {
  console.error(`${failed} question(s) failed — rerun the same command to retry them`);
  process.exit(1);
}
