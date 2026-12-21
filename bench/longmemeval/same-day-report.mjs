#!/usr/bin/env node
// Paired comparison of runs made on the same day (no LLM): accuracy per run, exact McNemar per pair (A run i vs B run i,
// by question id), the run-to-run pairs within each side, and accuracy per question type over all runs.
//
//   node bench/longmemeval/same-day-report.mjs --a a-r1.jsonl,a-r2.jsonl --b b-r1.jsonl,b-r2.jsonl [--label-a v0.9.7 --label-b v0.9.9]

import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { a: { type: 'string' }, b: { type: 'string' }, 'label-a': { type: 'string', default: 'A' }, 'label-b': { type: 'string', default: 'B' } } });
const rd = (f) => new Map(fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((x) => [x.question_id, x]));
const A = opt.a.split(',').map(rd);
const B = opt.b.split(',').map(rd);
const LA = opt['label-a'];
const LB = opt['label-b'];

/** exact two-sided McNemar p from the discordant counts */
function mcnemar(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  const lg = (k) => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  let p = 0;
  for (let i = 0; i <= Math.min(b, c); i++) p += Math.exp(lg(n) - lg(i) - lg(n - i) - n * Math.log(2));
  return Math.min(1, 2 * p);
}
const pct = (k, n) => `${((100 * k) / n).toFixed(1)}%`;
const typeOf = (x) => (x.abstention ? 'abstention' : x.question_type);
/** pairs x (left) and y (right) by question id: counts and McNemar */
function pair(x, y) {
  let n = 0, l = 0, r = 0, won = 0, lost = 0;
  for (const [id, a] of x) {
    const b = y.get(id);
    if (!b) continue;
    n++;
    if (a.correct) l++;
    if (b.correct) r++;
    if (!a.correct && b.correct) won++;
    if (a.correct && !b.correct) lost++;
  }
  return { n, l, r, won, lost, p: mcnemar(won, lost) };
}
const tools = (m) => [...m.values()].filter((x) => (x.answer_turns ?? 1) > 1).length;

console.log('| run | correct | accuracy | questions with a tool call | median characters attached |');
console.log('|---|---:|---:|---:|---:|');
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
for (const [label, runs] of [[LA, A], [LB, B]])
  runs.forEach((m, i) => {
    const xs = [...m.values()];
    const ok = xs.filter((x) => x.correct).length;
    console.log(`| ${label} r${i + 1} | ${ok}/${xs.length} | ${pct(ok, xs.length)} | ${tools(m)} | ${med(xs.map((x) => x.auto_chars ?? 0))} |`);
  });

console.log(`\n| pair | pairs | ${LA} → ${LB}: wrong→right | right→wrong | exact McNemar p |`);
console.log('|---|---:|---:|---:|---:|');
A.forEach((a, i) => {
  if (!B[i]) return;
  const c = pair(a, B[i]);
  console.log(`| ${LA} r${i + 1} vs ${LB} r${i + 1} | ${c.n} | ${c.won} | ${c.lost} | ${c.p.toPrecision(2)} |`);
});
for (const [label, runs] of [[LA, A], [LB, B]])
  for (let i = 1; i < runs.length; i++) {
    const c = pair(runs[0], runs[i]);
    console.log(`| ${label} r1 vs ${label} r${i + 1} (run-to-run) | ${c.n} | ${c.won} | ${c.lost} | ${c.p.toPrecision(2)} |`);
  }

console.log(`\n| type | n per run | ${LA} (all runs) | ${LB} (all runs) |`);
console.log('|---|---:|---:|---:|');
const types = [...new Set([...A[0].values()].map(typeOf))].sort();
for (const t of types) {
  const acc = (runs) => {
    const xs = runs.flatMap((m) => [...m.values()].filter((x) => typeOf(x) === t));
    return pct(xs.filter((x) => x.correct).length, xs.length);
  };
  console.log(`| ${t} | ${[...A[0].values()].filter((x) => typeOf(x) === t).length} | ${acc(A)} | ${acc(B)} |`);
}
