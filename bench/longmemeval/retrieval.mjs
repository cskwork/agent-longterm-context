#!/usr/bin/env node
// Retrieval-only evaluation: no LLM, no cost. The question text itself is the query
// (what the auto-recall hook sends), and the output measured is the real tool output.
//
//   session R@k            share of questions whose answer sessions ALL rank among the top-k sessions
//   turn R@k               share of has_answer turns that rank among the top-k turns
//   evidence complete @B   share of questions for which EVERY has_answer turn is printed in the
//                          recall output at a token budget of B. This is the number that predicts
//                          answer accuracy: a model cannot use evidence it was not shown.
//
//   latest complete @B     share of questions for which every has_answer turn of the LATEST answer session (by date) is printed.
//                          For knowledge-update questions this is the evidence for the current value.
//
//   node bench/longmemeval/retrieval.mjs --data longmemeval_s_cleaned.json [--k 5,10,20] [--budgets 4000,8000,16000] [--types] [--limit 100] [--out per-question.jsonl]
//
// --out writes one JSON line per question (for paired comparison with retrieval-compare.mjs).
//
// Abstention questions (_abs) have no answer turns and are skipped.
// The data file is streamed, so the 2.7 GB M file works too.

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { estimateTokens } from '../../src/tokens.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { elements, haystackRows, lmeDate } from './data.mjs';

// LongMemEval dates are wall-clock times stored as UTC. Display them in UTC so labels match the dataset (src/clock.mjs).
process.env.ALC_TZ = 'UTC';

const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    k: { type: 'string', default: '5,10,20' },
    budgets: { type: 'string', default: '4000,8000,16000' },
    ledger: { type: 'string', default: 'session' },
    types: { type: 'boolean', default: false },
    limit: { type: 'string' },
    out: { type: 'string' },
  },
});
if (!opt.data) throw new Error('--data is required');
const KS = opt.k.split(',').map(Number);
const BUDGETS = opt.budgets.split(',').map(Number);
const LIMIT = opt.limit === undefined ? Infinity : Number(opt.limit);
if (opt.out) fs.writeFileSync(opt.out, '');

const zero = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
const acc = { n: 0, sess: zero(KS), turnHit: zero(KS), turnTotal: 0, complete: zero(BUDGETS), latest: zero(BUDGETS), tokens: zero(BUDGETS), events: 0, sessions: 0, ingestMs: 0, searchMs: 0, recallMs: 0 };
/** @type {Map<string, {n: number, sess: Record<number, number>, complete: Record<number, number>}>} */
const byType = new Map();

for (const q of elements(opt.data)) {
  if (q.question_id.endsWith('_abs')) continue;
  if (acc.n >= LIMIT) break;
  const now = lmeDate(q.question_date);
  const store = new Store({ file: ':memory:', bank: 'lme', now: () => now });
  const { rows, meta } = haystackRows(q);
  let t0 = performance.now();
  const ids = store.importEvents(rows);
  acc.ingestMs += performance.now() - t0;
  const sessionOf = new Map(ids.map((id, i) => [id, meta[i].session]));
  const answerTurns = ids.filter((id, i) => meta[i].hasAnswer);
  const dateOf = new Map(q.haystack_session_ids.map((sid, i) => [String(sid), q.haystack_dates[i]]));
  const answerSessions = [...new Set(answerTurns.map((id) => sessionOf.get(id)))];
  const latestSession = answerSessions.sort((a, b) => lmeDate(dateOf.get(b)).localeCompare(lmeDate(dateOf.get(a))))[0];
  const latestTurns = answerTurns.filter((id) => sessionOf.get(id) === latestSession);

  t0 = performance.now();
  const ranked = store.search({ query: q.question, limit: 200 }).events.map((e) => e.id);
  acc.searchMs += performance.now() - t0;
  const sessions = [...new Set(ranked.map((id) => sessionOf.get(id)))];
  t0 = performance.now();
  const r = store.recall({ query: q.question, limit: 50, passages: opt.ledger === 'focus' });
  const recallMs = performance.now() - t0;
  acc.recallMs += recallMs;
  const row = { question_id: q.question_id, question_type: q.question_type, recall_ms: Math.round(recallMs * 10) / 10, complete: {}, latest: {}, tokens: {} };

  const t = byType.get(q.question_type) ?? { n: 0, sess: zero(KS), complete: zero(BUDGETS) };
  byType.set(q.question_type, t);
  acc.n++;
  t.n++;
  acc.events += rows.length;
  acc.sessions += q.haystack_sessions.length;
  acc.turnTotal += answerTurns.length;
  for (const k of KS) {
    const top = new Set(sessions.slice(0, k));
    if (q.answer_session_ids.every((s) => top.has(String(s)))) {
      acc.sess[k]++;
      t.sess[k]++;
    }
    const topTurns = new Set(ranked.slice(0, k));
    acc.turnHit[k] += answerTurns.filter((id) => topTurns.has(id)).length;
  }
  for (const b of BUDGETS) {
    const text = renderRecall(r, 'raw', b, store, { ledger: opt.ledger });
    const shown = new Set([...text.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
    acc.tokens[b] += estimateTokens(text);
    row.tokens[b] = estimateTokens(text);
    row.complete[b] = answerTurns.every((id) => shown.has(id));
    row.latest[b] = latestTurns.every((id) => shown.has(id));
    if (row.complete[b]) {
      acc.complete[b]++;
      t.complete[b]++;
    }
    if (row.latest[b]) acc.latest[b]++;
  }
  if (opt.out) fs.appendFileSync(opt.out, `${JSON.stringify(row)}
`);
  store.close();
}

const pct = (x, n) => `${((100 * x) / n).toFixed(1)}%`;
const kb = (b) => `${b / 1000}k`;
console.log(`${acc.n} questions · ${Math.round(acc.sessions / acc.n)} sessions and ${Math.round(acc.events / acc.n)} messages per question · ingest ${(acc.ingestMs / acc.n).toFixed(0)} ms/question (no LLM) · search ${(acc.searchMs / acc.n).toFixed(1)} ms/query · recall ${(acc.recallMs / acc.n).toFixed(1)} ms/query`);
console.log(KS.map((k) => `session R@${k} ${pct(acc.sess[k], acc.n)}`).join(' | '));
console.log(KS.map((k) => `turn R@${k} ${pct(acc.turnHit[k], acc.turnTotal)}`).join(' | '));
console.log(BUDGETS.map((b) => `latest complete @${kb(b)} ${pct(acc.latest[b], acc.n)}`).join(' | '));
console.log(BUDGETS.map((b) => `evidence complete @${kb(b)} ${pct(acc.complete[b], acc.n)} (${Math.round(acc.tokens[b] / acc.n)} tokens used)`).join(' | '));
if (opt.types) {
  for (const [type, t] of byType) {
    console.log(`  ${type} (${t.n}): ${KS.map((k) => `R@${k} ${pct(t.sess[k], t.n)}`).join(' ')} · ${BUDGETS.map((b) => `@${kb(b)} ${pct(t.complete[b], t.n)}`).join(' ')}`);
  }
}
