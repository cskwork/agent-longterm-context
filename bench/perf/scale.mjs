#!/usr/bin/env node
// Speed and size of one growing bank, on real chat text (no LLM, no cost).
//
// The distinct sessions of LongMemEval-S (all 500 haystacks share a pool of sessions) are stored in ONE bank,
// in date order, in steps. After each step the bank file size is read and every question text is run as a query
// through `recall` (the call the auto-recall hook makes) and rendered at --budget, timing each call.
//
//   node bench/perf/scale.mjs --data longmemeval_s_cleaned.json --steps 10000,50000,100000,all --out perf.json
//   node bench/perf/scale.mjs --data ... --root <checkout of another version>   # same measurement on other code
//
// --root points at a directory holding src/ of the version to measure (default: this checkout).
// --queries N limits the number of question texts used as queries per step (default all 500).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { elements, lmeDate, EVENT_MAX } from '../longmemeval/data.mjs';

process.env.ALC_TZ = 'UTC';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    root: { type: 'string', default: path.resolve(HERE, '../..') },
    steps: { type: 'string', default: '10000,50000,100000,all' },
    budget: { type: 'string', default: '8000' },
    queries: { type: 'string', default: '500' },
    repeat: { type: 'string', default: '1' },
    out: { type: 'string' },
  },
});
if (!opt.data) throw new Error('--data is required');
const root = path.resolve(opt.root);
const { Store } = await import(pathToFileURL(path.join(root, 'src/store.mjs')).href);
const { renderRecall } = await import(pathToFileURL(path.join(root, 'src/tools.mjs')).href);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

// 1. distinct sessions and the question texts
const sessions = new Map();
const questions = [];
for (const q of elements(opt.data)) {
  questions.push({ text: q.question, date: lmeDate(q.question_date) });
  q.haystack_sessions.forEach((s, i) => {
    const sid = String(q.haystack_session_ids[i]);
    if (!sessions.has(sid)) sessions.set(sid, { ts: lmeDate(q.haystack_dates[i]), turns: s });
  });
}
const rows = [];
let n = 0;
for (const [, s] of [...sessions].sort((a, b) => a[1].ts.localeCompare(b[1].ts))) {
  const alias = `S${String(++n).padStart(6, '0')}`;
  for (const t of s.turns)
    for (let i = 0; i < t.content.length; i += EVENT_MAX) {
      const text = t.content.slice(i, i + EVENT_MAX);
      if (text.trim()) rows.push({ ts: s.ts, role: t.role === 'user' ? 'user' : 'agent', session: alias, text });
    }
}
// 'all' = every distinct session of the data file (199,508 events for LongMemEval-S)
const steps = opt.steps.split(',').map((x) => (x === 'all' ? rows.length : Number(x))).filter((x) => x <= rows.length);
const qs = questions.slice(0, Number(opt.queries));
const budget = Number(opt.budget);
console.log(`v${version} · ${sessions.size} distinct sessions · ${rows.length} events available · ${qs.length} queries per step · budget ${budget}`);

// 2. grow one bank and time
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-scale-'));
const file = path.join(dir, 'scale.db');
const pctl = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const result = { version, node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model, budget, queries: qs.length, steps: [] };
let done = 0;
try {
  for (const target of steps) {
    const store = new Store({ file, bank: 'scale' });
    const t0 = performance.now();
    const chunk = rows.slice(done, target);
    for (let i = 0; i < chunk.length; i += 5000) store.importEvents(chunk.slice(i, i + 5000));
    const ingestMs = performance.now() - t0;
    done = target;
    store.close();
    const bytes = fs.readdirSync(dir).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
    const recallMs = [];
    const renderMs = [];
    const reader = new Store({ file, bank: 'scale' });
    // warm-up
    for (const q of qs.slice(0, 5)) renderRecall(reader.recall({ query: q.text, limit: 50 }), 'raw', budget, reader);
    for (let rep = 0; rep < Number(opt.repeat); rep++)
      for (const q of qs) {
        let t = performance.now();
        const r = reader.recall({ query: q.text, limit: 50 });
        recallMs.push(performance.now() - t);
        t = performance.now();
        renderRecall(r, 'raw', budget, reader);
        renderMs.push(performance.now() - t);
      }
    reader.close();
    const total = recallMs.map((x, i) => x + renderMs[i]).sort((a, b) => a - b);
    recallMs.sort((a, b) => a - b);
    const step = {
      events: target,
      chars: rows.slice(0, target).reduce((s, r) => s + r.text.length, 0),
      db_mb: Math.round(bytes / 1e5) / 10,
      ingest_events_per_s: Math.round(chunk.length / (ingestMs / 1000)),
      recall_ms_p50: Math.round(pctl(recallMs, 50) * 10) / 10,
      recall_ms_p95: Math.round(pctl(recallMs, 95) * 10) / 10,
      recall_render_ms_p50: Math.round(pctl(total, 50) * 10) / 10,
      recall_render_ms_p95: Math.round(pctl(total, 95) * 10) / 10,
      recall_render_ms_max: Math.round(total.at(-1) * 10) / 10,
    };
    result.steps.push(step);
    console.log(JSON.stringify(step));
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2) + '\n');
