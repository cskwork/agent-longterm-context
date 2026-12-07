#!/usr/bin/env node
// Paired comparison of two retrieval.mjs --out files (same data, baseline first).
// For every budget: evidence complete and latest complete, overall and by question type,
// with the questions only one run got complete and an exact two-sided McNemar p-value.
// Also recall time per question (p50/p95) and tokens used.
//   node bench/longmemeval/retrieval-compare.mjs base.jsonl candidate.jsonl

import fs from 'node:fs';

/** Exact two-sided McNemar p-value: binomial test of b successes in b + c trials at p = 0.5. */
export function mcnemar(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  let logC = 0;
  let tail = 0;
  for (let k = 0; k <= Math.min(b, c); k++) {
    tail += Math.exp(logC - n * Math.LN2);
    logC += Math.log(n - k) - Math.log(k + 1);
  }
  return Math.min(1, 2 * tail);
}

const [baseFile, candFile] = process.argv.slice(2);
if (!candFile) throw new Error('usage: retrieval-compare.mjs <baseline.jsonl> <candidate.jsonl>');
const read = (f) => new Map(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.question_id, r]));
const base = read(baseFile);
const cand = read(candFile);
const ids = [...base.keys()].filter((id) => cand.has(id));
const budgets = Object.keys(base.get(ids[0]).complete);
const types = [...new Set(ids.map((id) => base.get(id).question_type))];
const pct = (x, n) => `${((100 * x) / n).toFixed(1)}%`;
const q = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

console.log(`${ids.length} paired questions (${baseFile} vs ${candFile})\n`);
console.log('| metric | budget | scope | base | candidate | only base | only cand | McNemar p |');
console.log('|---|---|---|---|---|---|---|---|');
for (const metric of ['complete', 'latest']) {
  for (const b of budgets) {
    for (const scope of ['all', ...types]) {
      const sel = ids.filter((id) => scope === 'all' || base.get(id).question_type === scope);
      const x = sel.filter((id) => base.get(id)[metric][b]).length;
      const y = sel.filter((id) => cand.get(id)[metric][b]).length;
      const onlyB = sel.filter((id) => base.get(id)[metric][b] && !cand.get(id)[metric][b]).length;
      const onlyC = sel.filter((id) => !base.get(id)[metric][b] && cand.get(id)[metric][b]).length;
      if (scope !== 'all' && onlyB + onlyC === 0) continue;
      console.log(`| ${metric} | ${b / 1000}k | ${scope} (${sel.length}) | ${pct(x, sel.length)} | ${pct(y, sel.length)} | ${onlyB} | ${onlyC} | ${mcnemar(onlyB, onlyC).toPrecision(2)} |`);
    }
  }
}
const ms = (m) => ids.map((id) => m.get(id).recall_ms);
console.log(`\nrecall ms p50/p95: base ${q(ms(base), 0.5)}/${q(ms(base), 0.95)} · candidate ${q(ms(cand), 0.5)}/${q(ms(cand), 0.95)}`);
for (const b of budgets) console.log(`tokens @${b / 1000}k mean: base ${Math.round(mean(ids.map((id) => base.get(id).tokens[b])))} · candidate ${Math.round(mean(ids.map((id) => cand.get(id).tokens[b])))}`);
