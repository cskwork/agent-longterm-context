#!/usr/bin/env node
// Same reader, different memory: an apples-to-apples comparison with other memory systems.
//
// Scores on LongMemEval mix two things: what the memory system retrieves and how strong the model that
// reads it is. Published results use different answer models, so their accuracies cannot be compared.
// This runner keeps everything except the memory fixed:
//   - the context comes either from this repo (--memory alc: raw events, the auto-recall ledger) or from a
//     published Agent Memory Benchmark run (--memory <outputs/longmemeval/<system>/rag/s.json.gz>), which
//     stores, per question, the exact context that system retrieved;
//   - every context is put into AMB's own LongMemEval answer prompt (copied verbatim below) and formatted the
//     way AMB's rag mode does ("## Memory N"), then answered by --model with AMB's {reasoning, answer} schema;
//   - the answer is scored by the official LongMemEval judge prompts (judge.mjs) with --judge-model.
//
// The question date in the prompt is taken from a published AMB run (--reference) for every memory, so all
// prompts are identical except for the context. Those runs carry the date only, as midnight UTC; this repo's
// ledger is computed against that same instant.
//
//   node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory alc --name alc --out runs/swap-alc
//   node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory hindsight-s.json.gz --name hindsight --out runs/swap-hindsight
//
// Output: <out>/results.jsonl, one line per question, resumable (rerun to retry missing questions).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { Store } from '../../src/store.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { elements, haystackRows, lmeDate, questionIndex, SESSION_ID_SCHEME } from './data.mjs';
import { judgePrompt } from './judge.mjs';
import { completedQuestions } from './results.mjs';
import { sample } from './sample.mjs';
import { runCodex } from './codex-cli.mjs';

// LongMemEval dates are wall-clock times stored as UTC (see run.mjs).
process.env.ALC_TZ = 'UTC';

const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    memory: { type: 'string' },
    reference: { type: 'string' },
    name: { type: 'string' },
    out: { type: 'string' },
    n: { type: 'string', default: '500' },
    seed: { type: 'string', default: '1' },
    ids: { type: 'string' },
    model: { type: 'string', default: 'claude-haiku-5-5' },
    'judge-model': { type: 'string', default: 'claude-sonnet-5-5' },
    budget: { type: 'string', default: '16000' },
    ledger: { type: 'string', default: 'session' },
    concurrency: { type: 'string', default: '4' },
    // --reader codex: the answer comes from `codex exec` (--model, --codex-effort), asked for the same JSON object;
    // no memory tools, as in the claude reader. The judge stays --judge-model (claude -p).
    reader: { type: 'string', default: 'claude' },
    'codex-effort': { type: 'string', default: 'low' },
  },
});
if (!opt.data || !opt.reference || !opt.memory || !opt.name || !opt.out) throw new Error('--data, --reference, --memory, --name and --out are required');
const sessionIdScheme = opt.memory === 'alc' ? SESSION_ID_SCHEME : 'published-context';

// AMB LongMemEvalDataset.build_rag_prompt, copied verbatim
// (github.com/vectorize-io/agent-memory-benchmark, src/memory_bench/dataset/longmemeval.py).
const ragPrompt = (query, ctx, date) => `You are a helpful assistant that must answer user questions based on the previous conversations.

**Answer Guidelines:**
1. Start by scanning retrieved context to understand the facts and events that happened and the timeline.
2. Reason about all the memories and find the right answer, considering the most recent memory as an update of the current facts.
3. If you have 2 possible answers, just say both.

In general the answer must be comprehensive and plenty of details from the retrieved context.

For quantitative/counting questions ("how many..."): First list each unique item in your reasoning (1. X, 2. Y, 3. Z...), scanning ALL facts, then count them for your answer.
If questions asks a location (where...?) make sure to include the location name.
For recommendation questions ("can you recommend...", "suggest...", "any tips..."): DO NOT give actual recommendations. Instead, describe what KIND the user would prefer based on their context. Example answer format: "The user would prefer recommendations for [category] that focus on [their interest]. They would not prefer [what to avoid based on context]."
For questions asking for help or instructions, consider the users' recent memories and previous interactions with the assistant to understand their current situation better (recent purchases, specific product models used..)
For specific number/value questions, use the context to understand what is the most up-to-date number based on recency, but also include the reasoning (in the answer) on previous possible values and why you think are less relevant.
For open questions, include as much details as possible from different sources that are relevant.
For questions where a specific entity/role is mentioned and it's different from your memory, just say the truth, don't make up anything just to fulfill the question. For example, if the question is about a specific sport, you should consider if the memories and the question are about the same sport. (e.g. american football vs soccer, shows vs podcasts)
For comparative questions, say you don't know the answer if you don't have information about both sides. (or more sides)
For questions related to time/date, carefully review the question date and the memories date to correctly answer the question.
For questions related to time/date calculation (e.g. How many days passed between X and Y?), carefully review the memories date to correctly answer the question and only provide an answer if you have information about both X and Y, otherwise say it's not possible to calculate and why.

Consider assistant's previous actions (e.g., bookings, reminders) as impactful to the user experiences.


Question: ${query}
Question Date: ${date}

Retrieved Context:
${ctx}


Answer:
`;

// AMB rag mode's answer schema (src/memory_bench/modes/rag.py).
const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    reasoning: { type: 'string', description: 'Step-by-step explanation of how you used the context to arrive at the answer.' },
    answer: { type: 'string', description: 'The final concise answer to the question. If the context lacks the information, say so.' },
  },
  required: ['reasoning', 'answer'],
});

/** AMB rag mode: retrieved documents joined as "## Memory N". */
const ambFormat = (docs) => docs.map((d, i) => `## Memory ${i + 1}\n${d}`).join('\n\n');

/** Published AMB run → question_id → {context, query_timestamp}. */
function loadAmb(file) {
  const run = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  if (run.dataset !== 'longmemeval' || run.split !== 's') throw new Error(`${file}: not a LongMemEval-S run (${run.dataset}/${run.split})`);
  const byId = new Map(run.results.map((r) => [r.query_id, r]));
  console.log(`${file}: ${run.memory_provider}, published ${(run.accuracy * 100).toFixed(1)}% with ${run.answer_llm} / judge ${run.judge_llm}`);
  return byId;
}

/** This repo: every turn stored as a raw event (no LLM), then the auto-recall ledger for the question. */
function alcContext(q) {
  const now = new Date(questionDate(q)).toISOString();
  const store = new Store({ file: ':memory:', bank: 'lme', now: () => now });
  try {
    const t0 = performance.now();
    store.importEvents(haystackRows(q).rows);
    const ingestMs = performance.now() - t0;
    const t1 = performance.now();
    const ledger = renderRecall(store.recall({ query: q.question, limit: 50, passages: opt.ledger === 'focus' }), 'raw', Number(opt.budget), store, { ledger: opt.ledger });
    return { context: ambFormat([ledger]), ingest_ms: Math.round(ingestMs), retrieve_ms: Math.round(performance.now() - t1) };
  } finally {
    store.close();
  }
}

const reference = loadAmb(opt.reference);
const amb = opt.memory === 'alc' ? null : opt.memory === opt.reference ? reference : loadAmb(opt.memory);

/** The question date AMB put in the prompt ("2023-05-30T00:00:00+00:00"); its day must be the dataset's. */
function questionDate(q) {
  const r = reference.get(q.question_id);
  if (!r) throw new Error(`${q.question_id}: not in ${opt.reference}`);
  const t = r.meta.query_timestamp;
  if (t.slice(0, 10) !== lmeDate(q.question_date).slice(0, 10)) throw new Error(`${q.question_id}: question date ${t} in the reference run, ${q.question_date} in the dataset`);
  return t;
}

function contextFor(q) {
  if (!amb) return alcContext(q);
  const r = amb.get(q.question_id);
  if (!r) throw new Error(`${q.question_id}: not in ${opt.memory}`);
  if (r.meta.query_timestamp !== questionDate(q)) throw new Error(`${q.question_id}: question date ${r.meta.query_timestamp} in ${opt.memory}, ${questionDate(q)} in the reference`);
  return { context: r.context, ingest_ms: null, retrieve_ms: r.retrieve_time_ms };
}

const CLEAN_CWD = path.resolve(opt.out, 'cwd');
const BASE_ARGS = ['-p', '--output-format', 'json', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--tools', ''];

function claude(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: CLEAN_CWD, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        const r = out.trim().startsWith("{") ? JSON.parse(out) : null;
        const why = r ? `${r.subtype} / ${r.terminal_reason} after ${r.num_turns} turns: ${String(r.result).slice(0, 300)}` : `${err.slice(0, 500)} ${out.slice(0, 500)}`;
        return reject(new Error(`claude exited ${code}: ${why}`));
      }
      resolve(JSON.parse(out));
    });
    child.stdin.end(input);
  });
}

async function answer(q, context) {
  if (opt.reader === 'codex') {
    const prompt = `You are a helpful assistant.\n\n${ragPrompt(q.question, context, questionDate(q))}\nReply with only a JSON object with two string fields, "reasoning" (step-by-step explanation of how you used the context) and "answer" (the final concise answer; if the context lacks the information, say so). No other text.`;
    const c = await runCodex({ model: opt.model, effort: opt['codex-effort'], prompt, memory: null });
    const m = c.text.match(/\{[\s\S]*\}/);
    let o = null;
    try { o = m && JSON.parse(m[0]); } catch { o = null; }
    if (!o || typeof o.answer !== 'string') throw new Error(`${q.question_id}: no JSON answer from codex: ${c.text.slice(0, 300)}`);
    return { structured_output: { reasoning: String(o.reasoning ?? ''), answer: o.answer }, total_cost_usd: 0 };
  }
  const args = [...BASE_ARGS, '--model', opt.model, '--max-turns', '4', '--system-prompt', 'You are a helpful assistant.', '--json-schema', SCHEMA];
  const r = await claude(args, ragPrompt(q.question, context, questionDate(q)));
  if (r.subtype !== 'success' || !r.structured_output) throw new Error(`${q.question_id}: no structured answer (${r.subtype}): ${String(r.result).slice(0, 300)}`);
  return r;
}

async function judge(q, response) {
  const r = await claude([...BASE_ARGS, '--model', opt['judge-model'], '--max-turns', '1'], judgePrompt(q, response));
  const verdict = r.result.trim().toLowerCase();
  if (!/^(yes|no)\b/.test(verdict)) throw new Error(`judge said neither yes nor no: ${JSON.stringify(r.result)}`);
  return { correct: verdict.startsWith('yes'), cost: r.total_cost_usd };
}

async function runOne(q) {
  const c = contextFor(q);
  const a = await answer(q, c.context);
  const j = await judge(q, a.structured_output.answer);
  return {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention: q.question_id.endsWith('_abs'),
    memory: opt.name,
    session_id_scheme: sessionIdScheme,
    model: opt.model,
    reader: opt.reader === 'codex' ? 'codex-cli' : undefined,
    effort: opt.reader === 'codex' ? opt['codex-effort'] : undefined,
    judge_model: opt['judge-model'],
    question: q.question,
    gold: q.answer,
    hypothesis: a.structured_output.answer,
    reasoning: a.structured_output.reasoning,
    correct: j.correct,
    // AMB counts context tokens as characters / 4; the same rule is used here for every memory.
    context_tokens: Math.round(c.context.length / 4),
    ingest_ms: c.ingest_ms,
    retrieve_ms: c.retrieve_ms,
    answer_cost_usd: a.total_cost_usd,
    judge_cost_usd: j.cost,
  };
}

const index = questionIndex(opt.data);
const picked = new Set(opt.ids ? opt.ids.split(',') : sample(index, Number(opt.n), Number(opt.seed)).map((q) => q.question_id));
for (const id of picked) if (!index.some((q) => q.question_id === id)) throw new Error(`no question ${id}`);
fs.mkdirSync(CLEAN_CWD, { recursive: true });
const resultsFile = path.join(opt.out, 'results.jsonl');
const done = completedQuestions(resultsFile, { memory: opt.name, session_id_scheme: sessionIdScheme });
const todoCount = [...picked].filter((id) => !done.has(id)).length;
console.log(`${picked.size} picked, ${picked.size - todoCount} already done, ${todoCount} to run (memory=${opt.name}, model=${opt.model}, judge=${opt['judge-model']})`);

function* todoQuestions() {
  if (todoCount === 0) return;
  for (const q of elements(opt.data)) if (picked.has(q.question_id) && !done.has(q.question_id)) yield q;
}
const todo = todoQuestions();
let failed = 0;
async function worker() {
  for (let n = todo.next(); !n.done; n = todo.next()) {
    const q = n.value;
    try {
      const r = await runOne(q);
      fs.appendFileSync(resultsFile, JSON.stringify(r) + '\n');
      console.log(`${r.correct ? 'O' : 'X'} ${q.question_id} [${q.question_type}] ctx=${r.context_tokens}`);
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
