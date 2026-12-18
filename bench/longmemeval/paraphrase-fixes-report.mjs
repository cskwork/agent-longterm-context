#!/usr/bin/env node
// Paired comparison of run.mjs result files (paraphrase-fixes.md, N1): accuracy, exact McNemar, tool-call rate.
// Only questions present in every file are compared. --only <paraphrase-s.jsonl> restricts to the kept paraphrases.
//
//   node bench/longmemeval/paraphrase-fixes-report.mjs base=a.jsonl n1=b.jsonl [--only bench/longmemeval/results/paraphrase-s.jsonl]

import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt, positionals } = parseArgs({ options: { only: { type: 'string' } }, allowPositionals: true });
const load = (f) => new Map(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.question_id, r]));
const runs = positionals.map((p) => {
  const i = p.indexOf('=');
  return { name: p.slice(0, i), rows: load(p.slice(i + 1)) };
});
let ids = [...runs[0].rows.keys()].filter((id) => runs.every((r) => r.rows.has(id)));
if (opt.only) {
  const kept = new Set([...load(opt.only).values()].filter((r) => r.same).map((r) => r.question_id));
  ids = ids.filter((id) => kept.has(id));
}
/** Exact two-sided McNemar p from discordant counts. */
function mcnemar(b, c) {
  const m = b + c;
  if (m === 0) return 1;
  const lg = (k) => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  let p = 0;
  for (let i = 0; i <= Math.min(b, c); i++) p += Math.exp(lg(m) - lg(i) - lg(m - i) - m * Math.log(2));
  return Math.min(1, 2 * p);
}
const pct = (x) => `${((100 * x) / ids.length).toFixed(1)}%`;
console.log(`${ids.length} questions in every file`);
for (const r of runs) {
  const rows = ids.map((id) => r.rows.get(id));
  const tool = rows.filter((x) => x.answer_turns > 1).length;
  const turns = rows.reduce((a, x) => a + (x.answer_turns ?? 0), 0) / rows.length;
  console.log(`${r.name}: correct ${pct(rows.filter((x) => x.correct).length)} · tool called ${pct(tool)} · mean turns ${turns.toFixed(2)} · hook complete ${rows.filter((x) => x.auto_complete).length}`);
}
for (let i = 1; i < runs.length; i++) {
  const a = runs[0];
  const b = runs[i];
  const lost = ids.filter((id) => a.rows.get(id).correct && !b.rows.get(id).correct).length;
  const won = ids.filter((id) => !a.rows.get(id).correct && b.rows.get(id).correct).length;
  console.log(`${a.name} → ${b.name}: right only in ${a.name} ${lost}, only in ${b.name} ${won}, exact McNemar p = ${mcnemar(lost, won).toPrecision(2)}`);
  const types = [...new Set(ids.map((id) => a.rows.get(id).question_type))];
  for (const t of types) {
    const g = ids.filter((id) => a.rows.get(id).question_type === t);
    const c = (run) => g.filter((id) => run.rows.get(id).correct).length;
    console.log(`  ${t} (${g.length}): ${a.name} ${((100 * c(a)) / g.length).toFixed(1)}% · ${b.name} ${((100 * c(b)) / g.length).toFixed(1)}%`);
  }
}
