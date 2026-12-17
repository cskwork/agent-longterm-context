// LoCoMo as a multi-turn benchmark for session-aware auto-recall.
//
// Each LoCoMo conversation (two people, about 19 sessions) is stored in a fresh bank, one event per message.
// Then its questions are asked in simulated chat sessions: --turns questions in a row in ONE Claude session
// (--session-id, then --resume), so earlier questions, attached memory and answers stay in the conversation.
// Before each question the real hook path runs: `alc auto-recall --session <sim session>`, so the first prompt,
// later prompts and the session marker behave exactly as in Claude Code. The output is put under the question,
// as the UserPromptSubmit hook does. The model also has context_recall / context_read.
//
// Conditions (same system prompt, same sessions and question order):
//   every    — full recall on every prompt (--every-prompt)
//   later2k  — 0.5.0 defaults: full recall on the first prompt, later prompts only strong new matches at 2000
//   later8k  — same, later prompts at 8000
// Category 5 (adversarial, no answer in the data) is left out, as in most LoCoMo reports.
//
// Usage: node bench/locomo/run.mjs --data locomo10.json --out runs/x --conditions every,later2k,later8k
//          [--sessions-per-conv 2] [--turns 10] [--seed 1] [--budget 8000] [--model claude-haiku-5-5]
//          [--judge-model claude-sonnet-5-5] [--concurrency 4] [--samples conv-26,conv-30]
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    conditions: { type: 'string', default: 'every,later2k,later8k' },
    'sessions-per-conv': { type: 'string', default: '2' },
    turns: { type: 'string', default: '10' },
    seed: { type: 'string', default: '1' },
    budget: { type: 'string', default: '8000' },
    model: { type: 'string', default: 'claude-haiku-5-5' },
    'judge-model': { type: 'string', default: 'claude-sonnet-5-5' },
    concurrency: { type: 'string', default: '4' },
    'max-turns': { type: 'string', default: '12' },
    'hindsight-api': { type: 'string', default: 'http://127.0.0.1:8888' },
    samples: { type: 'string' },
  },
});
if (!opt.data || !opt.out) throw new Error('--data and --out are required');
// ALC conditions run the real hook with these flags. `none` has no hook and no memory tools (the harness alone).
// `hindsight` reproduces the Hindsight hook's default (autoInject "reflect", autoInjectEveryTurns 0): the reflect
// answer on the first prompt of the session, nothing on later prompts, plus Hindsight recall as a tool
// (bench/locomo/hindsight_mcp.mjs; bank locomo-<sample_id>, stored by hindsight_ingest.mjs).
const CONDITIONS = {
  none: null,
  hindsight: null,
  every: ['--every-prompt'],
  later2k: ['--later-budget', '2000'],
  later8k: ['--later-budget', '8000'],
  // same flags as later8k, run after the reminder wording changed (0.6.2)
  later8kr: ['--later-budget', '8000'],
  // the same two conditions with the 9,500-character hook cap (recall.maxChars, 0.8.0) turned off. Claude Code itself
  // moves hook output over 10,000 characters to a file, so these show what the cap costs, not what Claude Code would see.
  everynocap: ['--every-prompt', '--max-chars', '0'],
  later8knocap: ['--later-budget', '8000', '--max-chars', '0'],
};
const conds = opt.conditions.split(',');
for (const c of conds) if (!(c in CONDITIONS)) throw new Error(`unknown condition ${c}`);
const OUT = path.resolve(opt.out);
fs.mkdirSync(OUT, { recursive: true });
const RESULTS = path.join(OUT, 'results.jsonl');
const CWD = path.join(OUT, 'cwd');
fs.mkdirSync(CWD, { recursive: true });
const BANK = 'locomo';

// "1:56 pm on 8 May, 2023" -> ISO
function locomoDate(s) {
  const m = s.match(/(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+(\w+),\s*(\d{4})/i);
  if (!m) throw new Error(`bad date ${s}`);
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') h += 12;
  const d = new Date(`${m[5]} ${m[4]}, ${m[6]} ${String(h).padStart(2, '0')}:${m[2]}:00 UTC`);
  if (Number.isNaN(d.getTime())) throw new Error(`bad date ${s}`);
  return d.toISOString();
}

function sessionsOf(conv) {
  const keys = Object.keys(conv).filter((k) => /^session_\d+$/.test(k)).sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
  return keys.map((k) => ({ key: k, ts: locomoDate(conv[`${k}_date_time`]), turns: conv[k] }));
}

function ingest(sample, home) {
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const store = new Store({ file: bankFile(home, BANK), bank: BANK });
  const rows = [];
  let last = '';
  for (const s of sessionsOf(sample.conversation)) {
    last = s.ts > last ? s.ts : last;
    for (const t of s.turns) {
      const photo = t.blip_caption ? ` [shares a photo: ${t.blip_caption}]` : '';
      rows.push({ ts: s.ts, role: 'user', session: `locomo:${s.key}`, text: `${t.speaker}: ${t.text}${photo}` });
    }
  }
  store.importEvents(rows);
  store.close();
  // "today" for the questions: one day after the last session
  return { events: rows.length, now: new Date(Date.parse(last) + 86400e3).toISOString() };
}

// seeded shuffle
function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function plan(data) {
  const r = rng(Number(opt.seed));
  const out = [];
  for (const sample of data) {
    if (opt.samples && !opt.samples.split(',').includes(sample.sample_id)) continue;
    const qs = sample.qa.filter((q) => q.category !== 5).map((q, i) => ({ ...q, qi: i }));
    for (let i = qs.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [qs[i], qs[j]] = [qs[j], qs[i]];
    }
    const T = Number(opt.turns);
    for (let s = 0; s < Number(opt['sessions-per-conv']); s++) {
      const chunk = qs.slice(s * T, (s + 1) * T);
      if (chunk.length) out.push({ sample: sample.sample_id, sim: `${sample.sample_id}-s${s}`, questions: chunk });
    }
  }
  return out;
}

function claude(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: CWD, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ALC_AUTO_RECALL: 'off' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      const r = out.trim().startsWith('{') ? JSON.parse(out) : null;
      if (r && (r.subtype === 'error_max_turns' || r.subtype === 'error_max_budget_usd')) return resolve({ ...r, result: '', gave_up: r.subtype });
      if (code !== 0 || !r) return reject(new Error(`claude exited ${code}: ${err.slice(0, 400)} ${out.slice(0, 400)}`));
      resolve(r);
    });
    child.stdin.end(input);
  });
}

// The same system prompt for every condition: it names no memory system, tag or tool.
const SYSTEM = (a, b, today) => `You are an assistant with long-term memory of the past conversations between ${a} and ${b}. The user asks you questions about them, one after another, in this chat.
Before a message reaches you, a memory hook may add past context under it. You may also have memory tools; when the answer is not in this chat or in the attached context, use them.
Today is ${today.slice(0, 10)}.
Answer from memory and from this chat. You answer in one turn and the user cannot reply, so never ask a question back. If the memory does not contain the information, say you don't know. Answer with a short phrase, then stop.`;

const JUDGE = (q, gold, resp) => `Question: ${q}
Gold answer: ${gold}
Response: ${resp}

Is the response correct? It is correct if it states the gold answer's key information (dates may use another format or relative wording that resolves to the same date; extra detail is fine if it does not contradict). Answer only "yes" or "no".`;

const BASE = ['-p', '--output-format', 'json', '--setting-sources', '', '--disable-slash-commands', '--tools', ''];

async function hindsightReflect(bank, query) {
  const ctrl = AbortSignal.timeout(90000);
  const r = await fetch(`${opt['hindsight-api']}/v1/default/banks/${encodeURIComponent(bank)}/reflect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, budget: 'low' }), signal: ctrl });
  if (!r.ok) throw new Error(`reflect ${r.status} ${(await r.text()).slice(0, 300)}`);
  const text = ((await r.json()).text ?? '').trim();
  // the hook's injection block, shortened to its first instructions
  return text ? `<hindsight_memory>\nAutomatically retrieved by Hindsight from memory. First judge relevance; if it does not relate to the question, ignore it.\n${text}\n</hindsight_memory>` : '';
}

function autoRecall(home, now, session, cond, prompt) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/alc.mjs'), 'auto-recall', '--bank', BANK, '--session', session, '--budget', opt.budget, '--ledger', 'focus', '--prompt', prompt, ...CONDITIONS[cond]], {
    env: { ...process.env, ALC_HOME: home, ALC_NOW: now, ALC_TZ: 'UTC', ALC_AUTO_RECALL: 'on' },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`auto-recall failed: ${r.stderr}`);
  return r.stdout;
}

async function runSession(item, cond, homes, data, done) {
  const sample = data.find((s) => s.sample_id === item.sample);
  const { home, now } = homes.get(item.sample);
  const session = `sim:${cond}:${item.sim}:${opt.seed}`;
  const claudeSession = crypto.randomUUID();
  const hsBank = `locomo-${item.sample}`;
  const mcp = cond === 'hindsight'
    ? { mcpServers: { hs: { type: 'stdio', command: process.execPath, args: [path.join(ROOT, 'bench/locomo/hindsight_mcp.mjs'), '--bank', hsBank, '--api', opt['hindsight-api']] } } }
    : { mcpServers: { alc: { type: 'stdio', command: process.execPath, args: [path.join(ROOT, 'src/mcp.mjs'), '--bank', BANK], env: { ALC_HOME: home, ALC_NOW: now, ALC_TZ: 'UTC' } } } };
  const tools = cond === 'hindsight' ? ['mcp__hs__hindsight_recall'] : ['mcp__alc__context_recall', 'mcp__alc__context_read'];
  const sys = SYSTEM(sample.conversation.speaker_a, sample.conversation.speaker_b, now);
  // A session that stopped part way cannot be resumed (new Claude session, wiped markers): run it again from the start.
  // report.mjs keeps the last row per (cond, sim, turn).
  if (item.questions.every((_, k) => done.has(`${cond}|${item.sim}|${k}`))) return;
  for (const [k, q] of item.questions.entries()) {
    const ctx = cond === 'none' ? '' : cond === 'hindsight' ? (k === 0 ? await hindsightReflect(hsBank, q.question) : '') : autoRecall(home, now, session, cond, q.question);
    const kind = ctx.startsWith('<hindsight_memory>') ? 'hs-reflect' : ctx.startsWith('<memory hits: new') ? 'later-hits' : ctx.startsWith('<memory hits') ? 'hits' : ctx.startsWith('<memory reminder') ? 'reminder' : 'none';
    const memoryArgs = cond === 'none' ? ['--strict-mcp-config'] : ['--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--allowedTools', ...tools];
    const args = [...BASE, '--model', opt.model, '--max-turns', opt['max-turns'], ...memoryArgs, '--system-prompt', sys,
      ...(k === 0 ? ['--session-id', claudeSession] : ['--resume', claudeSession])];
    const t0 = Date.now();
    const a = await claude(args, ctx ? `${q.question}\n\n${ctx}` : q.question);
    const gold = String(q.answer);
    const j = await claude([...BASE, '--no-session-persistence', '--model', opt['judge-model'], '--max-turns', '1'], JUDGE(q.question, gold, a.result ?? ''));
    const correct = /^\s*yes/i.test(j.result ?? '');
    const row = {
      cond, sample: item.sample, sim: item.sim, turn: k, category: q.category, question: q.question, gold, hypothesis: a.result ?? '', correct,
      attached: kind, attached_chars: ctx.length, answer_turns: a.num_turns, input_tokens: (a.usage?.input_tokens ?? 0) + (a.usage?.cache_read_input_tokens ?? 0) + (a.usage?.cache_creation_input_tokens ?? 0),
      answer_cost_usd: a.total_cost_usd, judge_cost_usd: j.total_cost_usd, gave_up: a.gave_up ?? null, answer_ms: Date.now() - t0, budget: Number(opt.budget), model: opt.model, judge_model: opt['judge-model'],
    };
    fs.appendFileSync(RESULTS, `${JSON.stringify(row)}\n`);
    console.log(`${correct ? 'O' : 'X'} ${cond} ${item.sim}#${k} [${kind} ${ctx.length}] in=${row.input_tokens}`);
  }
}

const data = JSON.parse(fs.readFileSync(opt.data, 'utf8'));
const lastDay = (s) => new Date(Date.parse(sessionsOf(s.conversation).reduce((m, x) => (x.ts > m ? x.ts : m), '')) + 86400e3).toISOString();
const items = plan(data);
const done = new Set(fs.existsSync(RESULTS) ? fs.readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => `${r.cond}|${r.sim}|${r.turn}`) : []);
// One bank per conversation and condition, so session markers never mix between conditions.
const homesByCond = new Map();
for (const c of conds) {
  const homes = new Map();
  if (!CONDITIONS[c]) { homesByCond.set(c, new Map(data.map((s) => [s.sample_id, { home: null, now: lastDay(s) }]))); continue; }
  for (const s of data) {
    if (!items.some((i) => i.sample === s.sample_id)) continue;
    const home = path.join(OUT, 'banks', c, s.sample_id);
    homes.set(s.sample_id, { home, now: ingest(s, home).now });
  }
  homesByCond.set(c, homes);
}
const jobs = conds.flatMap((c) => items.map((it) => () => runSession(it, c, homesByCond.get(c), data, done)));
console.log(`${items.length} sessions x ${conds.length} conditions, ${items.reduce((s, i) => s + i.questions.length, 0)} questions per condition, ${done.size} already done`);
let next = 0;
await Promise.all(Array.from({ length: Number(opt.concurrency) }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++];
    try { await job(); } catch (e) { console.error(`session failed: ${e.message}`); }
  }
}));
