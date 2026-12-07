#!/usr/bin/env node
// Summarize swap.mjs runs (same reader, different memory) as a Markdown table.
// The first file is the baseline for the paired comparison: on the questions both runs answered,
// how many only one of them got right, with an exact two-sided McNemar test.
//   node bench/longmemeval/swap-report.mjs runs/swap-alc/results.jsonl runs/swap-hindsight/results.jsonl

import fs from 'node:fs';

const TYPES = ['single-session-user', 'single-session-assistant', 'single-session-preference', 'multi-session', 'knowledge-update', 'temporal-reasoning'];
const pct = (ok, n) => (n === 0 ? '—' : `${((100 * ok) / n).toFixed(1)}% (${ok}/${n})`);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** 95% Wilson score interval for a proportion, in percent */
function wilson(ok, n) {
  const z = 1.96;
  const p = ok / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return `${(100 * (centre - half)).toFixed(1)}–${(100 * (centre + half)).toFixed(1)}`;
}

/** Exact two-sided McNemar p-value: binomial test of b successes in b + c trials at p = 0.5. */
function mcnemar(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  let logC = 0; // log(n choose 0)
  let tail = 0;
  for (let k = 0; k <= Math.min(b, c); k++) {
    tail += Math.exp(logC - n * Math.LN2);
    logC += Math.log(n - k) - Math.log(k + 1);
  }
  return Math.min(1, 2 * tail);
}

const files = process.argv.slice(2);
if (files.length < 2) throw new Error('usage: swap-report.mjs <baseline results.jsonl> <other results.jsonl>...');

const runs = files.map((f) => {
  const rs = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (rs.length === 0) throw new Error(`no results in ${f}`);
  for (const k of ['memory', 'model', 'judge_model']) if (new Set(rs.map((r) => r[k])).size !== 1) throw new Error(`${f}: mixed ${k}`);
  return { name: rs[0].memory, model: rs[0].model, judge: rs[0].judge_model, rs, byId: new Map(rs.map((r) => [r.question_id, r])) };
});
if (new Set(runs.map((r) => r.model)).size !== 1 || new Set(runs.map((r) => r.judge)).size !== 1) throw new Error('the runs use different answer or judge models');

const score = (sel) => pct(sel.filter((r) => r.correct).length, sel.length);
const line = (label, vals) => `| ${label} | ${vals.join(' | ')} |`;
console.log(line('', runs.map((r) => r.name)));
console.log(line('---', runs.map(() => '---')));
console.log(line('**Overall**', runs.map((r) => `**${score(r.rs)}**`)));
console.log(line('95% confidence interval', runs.map((r) => wilson(r.rs.filter((x) => x.correct).length, r.rs.length))));
for (const t of TYPES) console.log(line(t, runs.map((r) => score(r.rs.filter((x) => x.question_type === t && !x.abstention)))));
console.log(line('abstention (_abs)', runs.map((r) => score(r.rs.filter((x) => x.abstention)))));
console.log(line('mean context tokens (chars / 4)', runs.map((r) => Math.round(mean(r.rs.map((x) => x.context_tokens))).toLocaleString('en-US'))));
console.log(line('median context tokens (chars / 4)', runs.map((r) => median(r.rs.map((x) => x.context_tokens)).toLocaleString('en-US'))));

const base = runs[0];
console.log(`\nPaired against ${base.name} (questions both runs answered):`);
for (const other of runs.slice(1)) {
  const shared = base.rs.filter((r) => other.byId.has(r.question_id));
  const onlyBase = shared.filter((r) => r.correct && !other.byId.get(r.question_id).correct).length;
  const onlyOther = shared.filter((r) => !r.correct && other.byId.get(r.question_id).correct).length;
  console.log(`- vs ${other.name}: ${shared.length} shared, only ${base.name} right ${onlyBase}, only ${other.name} right ${onlyOther}, exact McNemar p = ${mcnemar(onlyBase, onlyOther).toPrecision(2)}`);
}
console.log(`\nAnswer model: ${base.model}. Judge: ${base.judge} with the official LongMemEval prompts.`);
