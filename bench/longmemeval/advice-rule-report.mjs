#!/usr/bin/env node
// The decision of advice-rule-preregistration.md, computed from result files (no LLM).
//
//   node bench/longmemeval/advice-rule-report.mjs --base results/v0.9.9/s500-hook8k-guide-r1-haiku-5-5.jsonl,results/v0.9.9/s500-hook8k-guide-r2-haiku-5-5.jsonl \
//     --arm <r1 results.jsonl>,<r2 results.jsonl>
//
// Pairs: arm run i with base run i, by question id.

import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { base: { type: 'string' }, arm: { type: 'string' } } });
const rd = (f) => new Map(fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((x) => [x.question_id, x]));
const base = opt.base.split(',').map(rd);
const arm = opt.arm.split(',').map(rd);
if (base.length !== arm.length) throw new Error('--base and --arm need the same number of runs');

/** exact two-sided McNemar p from the discordant counts */
function mcnemar(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  let p = 0;
  const lg = (k) => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  for (let i = 0; i <= Math.min(b, c); i++) p += Math.exp(lg(n) - lg(i) - lg(n - i) - n * Math.log(2));
  return Math.min(1, 2 * p);
}
const typeOf = (x) => (x.abstention ? 'abstention' : x.question_type);

const pairs = [];
let charMismatch = 0;
base.forEach((b, i) => {
  for (const [id, a] of arm[i]) {
    const x = b.get(id);
    if (!x) continue;
    if (!a.abstention && x.auto_chars !== a.auto_chars) charMismatch++;
    pairs.push({ run: i + 1, id, type: typeOf(x), base: x.correct, arm: a.correct });
  }
});
const count = (ps) => ({ n: ps.length, base: ps.filter((p) => p.base).length, arm: ps.filter((p) => p.arm).length, won: ps.filter((p) => !p.base && p.arm).length, lost: ps.filter((p) => p.base && !p.arm).length });

console.log(`pairs ${pairs.length} (${base.length} runs); hook output length differs from the base run on ${charMismatch} non-abstention pairs`);
for (let i = 1; i <= base.length; i++) {
  const c = count(pairs.filter((p) => p.run === i));
  console.log(`run ${i}: base ${c.base}/${c.n} (${((100 * c.base) / c.n).toFixed(1)}%), arm ${c.arm}/${c.n} (${((100 * c.arm) / c.n).toFixed(1)}%), wrong→right ${c.won}, right→wrong ${c.lost}, p = ${mcnemar(c.won, c.lost).toPrecision(2)}`);
}
console.log('\n| type | pairs | base | arm | change | wrong→right | right→wrong |');
console.log('|---|---:|---:|---:|---:|---:|---:|');
const types = [...new Set(pairs.map((p) => p.type))].sort();
const drops = [];
for (const t of types) {
  const c = count(pairs.filter((p) => p.type === t));
  const d = (100 * (c.arm - c.base)) / c.n;
  if (t !== 'single-session-preference' && d < -5) drops.push(t);
  console.log(`| ${t} | ${c.n} | ${((100 * c.base) / c.n).toFixed(1)}% | ${((100 * c.arm) / c.n).toFixed(1)}% | ${d >= 0 ? '+' : ''}${d.toFixed(1)} | ${c.won} | ${c.lost} |`);
}
const pref = count(pairs.filter((p) => p.type === 'single-session-preference'));
const rest = count(pairs.filter((p) => p.type !== 'single-session-preference'));
const pPref = mcnemar(pref.won, pref.lost);
const pRest = mcnemar(rest.won, rest.lost);
const c1 = pref.won > pref.lost && pPref < 0.05;
const c2 = rest.lost - rest.won <= 5 && !(rest.lost > rest.won && pRest < 0.05);
const c3 = drops.length === 0;
console.log(`\n1. preference: wrong→right ${pref.won}, right→wrong ${pref.lost}, p = ${pPref.toPrecision(2)} → ${c1 ? 'met' : 'not met'}`);
console.log(`2. other ${rest.n} pairs: wrong→right ${rest.won}, right→wrong ${rest.lost}, p = ${pRest.toPrecision(2)} → ${c2 ? 'met' : 'not met'}`);
console.log(`3. other types down more than 5 points: ${drops.length ? drops.join(', ') : 'none'} → ${c3 ? 'met' : 'not met'}`);
console.log(`decision: ${c1 && c2 && c3 ? 'adopt' : 'do not adopt'}`);
