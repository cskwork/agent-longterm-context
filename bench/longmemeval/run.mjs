#!/usr/bin/env node
// LongMemEval runner for agent-longterm-context.
//
// For each question:
//   1. ingest   — every turn of every haystack session is stored as a raw event (no LLM call).
//                 The event timestamp is the session date, so recall results carry dates.
//   2. answer   — mode=auto: the question is searched first (what a UserPromptSubmit hook does) and the
//                 hits are attached; the model may search more with context_recall / context_read.
//                 mode=alc: no attached hits, the model must search with those tools itself.
//                 mode=full: the whole haystack in the prompt (long-context baseline).
//   3. judge    — the official LongMemEval yes/no judge prompt (judge.mjs), run with --judge-model.
//
// Output: <out>/results.jsonl (one line per question, resumable) — summarize with report.mjs.
//
//   node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s50 --n 50 --mode alc

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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
import { runCodex } from './codex-cli.mjs';

// LongMemEval dates are wall-clock times stored as UTC. Display them in UTC so labels match the dataset (src/clock.mjs).
process.env.ALC_TZ = 'UTC';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = 'lme';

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
    'auto-budget': { type: 'string', default: '8000' },
    'later-min-weight': { type: 'string', default: '10' },
    'later-budget': { type: 'string', default: '2000' },
    guide: { type: 'boolean', default: false },
    multi: { type: 'boolean', default: false },
    // --advice-rule: replace the advice line of --guide with ADVICE (pre-registered in advice-rule-preregistration.md).
    // Off by default so earlier runs stay reproducible.
    'advice-rule': { type: 'boolean', default: false },
    effort: { type: 'string' },
    // --hook: build the attached ledger with the shipped hook command (`alc auto-recall`, default settings: focus
    // ledger, 9,500-character cap, --auto-budget as recall.budget) instead of rendering the session ledger here.
    hook: { type: 'boolean', default: false },
    // --reader codex: the answer comes from the Codex CLI (`codex exec`, subscription login) with --model and
    // --codex-effort, given the same system text, question, ledger and memory tools; the judge stays --judge-model (claude -p).
    reader: { type: 'string', default: 'claude' },
    // --paraphrase <paraphrase-s.jsonl>: ask the reworded question instead (paraphrase-fixes.md). Only rows that passed the
    // same-answer check are run (all of them unless --ids); the judge sees the reworded question and the same gold answer.
    paraphrase: { type: 'string' },
    'codex-effort': { type: 'string', default: 'low' },
  },
});
if (!opt.data || !opt.out) throw new Error('--data and --out are required');
if (!['auto', 'alc', 'full', 'later'].includes(opt.mode)) throw new Error(`--mode must be auto, alc, full or later: ${opt.mode}`);
const sessionIdScheme = opt.mode === 'full' ? 'transcript-ordinal' : SESSION_ID_SCHEME;
if (!['claude', 'codex'].includes(opt.reader)) throw new Error(`--reader must be claude or codex: ${opt.reader}`);
if (opt.multi && (!opt.guide || opt.mode === 'full')) throw new Error('--multi adds a rule to --guide about a memory tool: use it with --guide and --mode auto or alc');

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

/** What the auto-recall hook attaches: the question itself as the query, rendered by the real tool output. */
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

/** mode=later: the question arrives as a later prompt of a session (auto-recall 0.5.0). Nothing from this bank was
 * attached before and nothing of it is in the conversation, so every hit is new. The hits are attached at
 * --later-budget only when the best weight is at least --later-min-weight; otherwise only the one-line reminder. */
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
/** --hook: what the shipped UserPromptSubmit hook prints for this question (no config.json, so the built-in defaults). */
function hookContext(q, home) {
  const env = { ...process.env, ALC_HOME: home, ALC_NOW: lmeDate(q.question_date), ALC_TZ: 'UTC' };
  delete env.ALC_AUTO_RECALL;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/alc.mjs'), 'auto-recall', '--bank', BANK, '--prompt', q.question, '--budget', opt['auto-budget']], { cwd: CLEAN_CWD, env, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`auto-recall failed: ${r.stderr.slice(0, 500)}`);
  return r.stdout;
}
const REMINDER = `Past context for this session was attached at its first prompt (bank=${BANK}). For earlier decisions, reasons, or work that is not in this conversation, call context_recall, then context_read on the hits.`;

/** --reader codex: run the same system text and user message through `codex exec`; shaped like the claude -p result. */
async function codexAnswer(args, input, memory) {
  const sp = args.indexOf('--system-prompt');
  const system = sp >= 0 ? args[sp + 1] : '';
  const r = await runCodex({ model: opt.model, effort: opt['codex-effort'], prompt: `${system}\n\n${input}`, memory });
  const u = r.usage ?? {};
  return { result: r.text, num_turns: 1 + r.toolCalls, usage: { input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0 }, total_cost_usd: 0 };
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
// --effort applies to the answering call only; the judge always runs at the default.
const ANSWER_ARGS = opt.effort ? [...BASE_ARGS, '--effort', opt.effort] : BASE_ARGS;
const CLEAN_CWD = path.resolve(opt.out, 'cwd');

// Answer guidance, the same text for every mode (so a baseline run with --guide gets it too).
// It mirrors the rules shipped in skills/agent-longterm-context/SKILL.md.
const GUIDE = `
How to answer:
- Give one definite answer. When the sessions support an answer by a reasonable reading, state it. Do not hedge it into alternatives, and do not refuse because a detail is not repeated word for word: something the user describes inside a conversation about a place, event or product belongs to it unless the session says otherwise.
- First check that the sessions are about the very thing the question names. If the question asks about a person, item or activity that never appears (only a similar one does), say the information is not there and mention what was said instead. A thing that was never mentioned is unknown, not zero: do not turn a missing record into "0" or "none".
- For advice, suggestions or recommendations, tailor the answer to what the sessions tell you about the user (preferences, past experiences, things they own or already tried). Do not answer generically, and do not ask for details you already have.
- For questions that count, add up or compare, first list every instance across all sessions with its date, then compute. Count each distinct thing once. Include things the user mentioned only in passing, and give a single number.
- For time questions, compute from the session dates. A relative expression inside a session ("last month", "two weeks ago") is relative to that session's date, not to today.
- When a fact changed over time, the most recent session is the current truth.`;
// --multi: the keyword-set rule (queries / skip_sessions of context_recall). Off by default so earlier runs stay reproducible.
const MULTI = `
- When a matching session was left out, or the ledger does not show the thing the question asks about, call context_recall once more: put 3 to 5 keyword sets that name the same thing differently (synonyms, broader terms, related names) in "queries", the session names you have already seen in "skip_sessions", and a "budget" of 8000. Without "skip_sessions" the same sessions come back and the ones left out stay out. Do not search one word at a time.`;
// --advice-rule: the advice line of GUIDE, replaced (advice-rule-preregistration.md).
const ADVICE_LINE = '- For advice, suggestions or recommendations, tailor the answer to what the sessions tell you about the user (preferences, past experiences, things they own or already tried). Do not answer generically, and do not ask for details you already have.';
const ADVICE = '- For advice, suggestions or recommendations, always give concrete suggestions, even when the sessions never mention the exact trip, event or item the question names: the "not there" rule above is for questions that ask for a fact. Build the suggestions on what the sessions tell you about the user that bears on this request (preferences, past experiences, things they own or already tried, plans they mentioned), say which of those you used, and leave out interests that are unrelated to it. Do not answer generically, and do not ask for details you already have.';
if (!GUIDE.includes(ADVICE_LINE)) throw new Error('GUIDE no longer holds the advice line that --advice-rule replaces');
if (opt['advice-rule'] && !opt.guide) throw new Error('--advice-rule changes a line of --guide: use it with --guide');
const guide = () => (opt.guide ? (opt['advice-rule'] ? GUIDE.replace(ADVICE_LINE, ADVICE) : GUIDE) : '') + (opt.multi ? MULTI : '');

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

async function answer(q, home, answerIds) {
  const date = q.question_date;
  if (opt.mode === 'alc' || opt.mode === 'auto' || opt.mode === 'later') {
    const mcp = { mcpServers: { alc: { type: 'stdio', command: process.execPath, args: [path.join(ROOT, 'src/mcp.mjs'), '--bank', BANK], env: { ALC_HOME: home, ALC_NOW: lmeDate(date), ALC_TZ: 'UTC', ALC_TELEMETRY: 'on' } } } };
    const ask = (a, input) => (opt.reader === 'codex' ? codexAnswer(a, input, { home, now: lmeDate(date), bank: BANK }) : claude(a, input));
    const args = [...ANSWER_ARGS, '--model', opt.model, '--max-turns', opt['max-turns'], '--max-budget-usd', opt['max-usd'], '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--allowedTools', 'mcp__alc__context_recall', 'mcp__alc__context_read'];
    if (opt.mode === 'alc') return { ...(await ask([...args, '--system-prompt', ALC_SYSTEM(date)], `Question: ${q.question}`)), auto_tokens: 0 };
    if (opt.mode === 'later') {
      const { weight, hits: lh } = laterContext(q, home);
      const extra = { later_weight: Math.round(weight * 10) / 10, later_attached: lh !== null, auto_tokens: lh ? estimateTokens(lh) : 0 };
      if (lh) return { ...(await ask([...args, '--system-prompt', AUTO_SYSTEM(date)], `Question: ${q.question}\n\n<memory ledger>\n${lh}\n</memory ledger>`)), ...extra };
      return { ...(await ask([...args, '--system-prompt', REMINDER_SYSTEM(date)], `Question: ${q.question}\n\n<memory reminder>${REMINDER}</memory reminder>`)), ...extra };
    }
    const hits = opt.hook ? hookContext(q, home) : autoContext(q, home);
    // Same test as retrieval.mjs "evidence complete": every has_answer turn is printed in the attached ledger.
    const shown = new Set([...hits.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
    const complete = answerIds.length === 0 ? null : answerIds.every((id) => shown.has(id));
    return { ...(await ask([...args, '--system-prompt', AUTO_SYSTEM(date)], `Question: ${q.question}\n\n<memory ledger>\n${hits}\n</memory ledger>`)), auto_tokens: estimateTokens(hits), auto_chars: hits.length, auto_complete: complete };
  }
  const transcript = q.haystack_sessions
    .map((s, i) => `### Session ${i + 1} (${q.haystack_dates[i]})\n${s.map((t) => `${t.role}: ${t.content}`).join('\n')}`)
    .join('\n\n');
  const fullArgs = [...ANSWER_ARGS, '--model', opt.model, '--max-turns', '1', '--system-prompt', FULL_SYSTEM(date)];
  if (opt.reader === 'codex') return codexAnswer(fullArgs, `Question: ${q.question}\n\n${transcript}`, null);
  return claude(fullArgs, `Question: ${q.question}\n\n${transcript}`);
}

async function judge(q, response) {
  const r = await claude([...BASE_ARGS, '--model', opt['judge-model'], '--max-turns', '1'], judgePrompt(q, response));
  const verdict = r.result.trim().toLowerCase();
  if (!/^(yes|no)\b/.test(verdict)) throw new Error(`judge said neither yes nor no: ${JSON.stringify(r.result)}`);
  return { correct: verdict.startsWith('yes'), cost: r.total_cost_usd };
}

/** For a wrong answer to an answerable question: did the model decline ("I don't know") or commit to a wrong claim? */
async function declined(q, response) {
  const r = await claude([...BASE_ARGS, '--model', opt['judge-model'], '--max-turns', '1'], declinedPrompt(q, response));
  const verdict = r.result.trim().toLowerCase();
  if (!/^(yes|no)\b/.test(verdict)) throw new Error(`declined check said neither yes nor no: ${JSON.stringify(r.result)}`);
  return { declined: verdict.startsWith('yes'), cost: r.total_cost_usd };
}

/** Memory tool calls of one answer, from the MCP server's telemetry (counts only, no query text). */
function toolCalls(home) {
  const file = path.join(home, 'logs', 'tool-calls.jsonl');
  const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const recall = rows.filter((r) => r.tool === 'context_recall');
  return {
    recall: recall.length,
    recallWithQueries: recall.filter((r) => r.queries > 0).length,
    firstRecallQueries: recall.length ? recall[0].queries : null,
    read: rows.filter((r) => r.tool === 'context_read').length,
  };
}

async function runOne(q) {
  const home = path.resolve(opt.out, 'banks', q.question_id);
  const ing = opt.mode === 'full' ? { events: 0, ms: 0, answerIds: [] } : ingest(q, home);
  const t0 = performance.now();
  const a = await answer(q, home, ing.answerIds);
  const ms = Math.round(performance.now() - t0);
  // No answer is scored as wrong without asking the judge (an empty reply must not pass as abstention).
  const j = a.gave_up ? { correct: false, cost: 0 } : await judge(q, a.result);
  const abstention = q.question_id.endsWith('_abs');
  const d = j.correct || a.gave_up || abstention ? { declined: null, cost: 0 } : await declined(q, a.result);
  const calls = toolCalls(home);
  if (opt.mode !== 'full') fs.rmSync(home, { recursive: true, force: true });
  const u = a.usage;
  return {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention,
    mode: opt.mode,
    session_id_scheme: sessionIdScheme,
    guide: opt.guide,
    multi: opt.multi,
    advice_rule: opt['advice-rule'] || undefined,
    effort: opt.reader === 'codex' ? opt['codex-effort'] : (opt.effort ?? null),
    reader: opt.reader === 'codex' ? 'codex-cli' : undefined,
    auto_budget: opt.mode === 'auto' ? Number(opt['auto-budget']) : opt.mode === 'later' ? Number(opt['later-budget']) : null,
    later_min_weight: opt.mode === 'later' ? Number(opt['later-min-weight']) : undefined,
    model: opt.model,
    judge_model: opt['judge-model'],
    question: q.question,
    original_question: q.original_question,
    gold: q.answer,
    hypothesis: a.result,
    correct: j.correct,
    declined: d.declined,
    gave_up: a.gave_up ?? null,
    ingest_events: ing.events,
    ingest_ms: ing.ms,
    ingest_llm_calls: 0,
    answer_ms: ms,
    answer_turns: a.num_turns,
    auto_context_tokens: a.auto_tokens ?? 0,
    later_weight: a.later_weight,
    later_attached: a.later_attached,
    auto_complete: a.auto_complete ?? null,
    hook: opt.hook || undefined,
    auto_chars: a.auto_chars,
    recall_calls: calls.recall,
    recall_calls_with_queries: calls.recallWithQueries,
    first_recall_queries: calls.firstRecallQueries,
    read_calls: calls.read,
    input_tokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    output_tokens: u.output_tokens,
    answer_cost_usd: a.total_cost_usd,
    judge_cost_usd: j.cost + d.cost,
  };
}

// The data file is streamed (the M file is 2.7 GB): first only ids and types to choose the questions,
// then the chosen questions one at a time, so memory holds at most --concurrency haystacks.
const index = questionIndex(opt.data);
if (opt.ids) for (const id of opt.ids.split(',')) if (!index.some((q) => q.question_id === id)) throw new Error(`no question ${id}`);
const paraphrases = opt.paraphrase
  ? new Map(fs.readFileSync(opt.paraphrase, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.same).map((r) => [r.question_id, r.paraphrase]))
  : null;
const picked = new Set(opt.ids ? opt.ids.split(',') : paraphrases ? [...paraphrases.keys()] : sample(index, Number(opt.n), Number(opt.seed)).map((q) => q.question_id));
fs.mkdirSync(CLEAN_CWD, { recursive: true });
const resultsFile = path.join(opt.out, 'results.jsonl');
const done = completedQuestions(resultsFile, { mode: opt.mode, session_id_scheme: sessionIdScheme });
const todoCount = [...picked].filter((id) => !done.has(id)).length;
console.log(`${picked.size} picked, ${picked.size - todoCount} already done, ${todoCount} to run (mode=${opt.mode}, model=${opt.model}, guide=${opt.guide}, multi=${opt.multi}, effort=${opt.effort ?? 'default'})`);

function* todoQuestions() {
  if (todoCount === 0) return;
  for (const q of elements(opt.data)) {
    if (!picked.has(q.question_id) || done.has(q.question_id)) continue;
    if (paraphrases) {
      if (!paraphrases.has(q.question_id)) throw new Error(`no kept paraphrase for ${q.question_id}`);
      q.original_question = q.question;
      q.question = paraphrases.get(q.question_id);
    }
    yield q;
  }
}
const todo = todoQuestions();
let failed = 0;
async function worker() {
  for (let n = todo.next(); !n.done; n = todo.next()) {
    const q = n.value;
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
