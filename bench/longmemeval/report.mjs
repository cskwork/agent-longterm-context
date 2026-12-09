#!/usr/bin/env node
// Summarize one or more results.jsonl files as a Markdown table.
//   node bench/longmemeval/report.mjs runs/s50-alc/results.jsonl runs/s50-full/results.jsonl

import fs from 'node:fs';

const TYPES = ['single-session-user', 'single-session-assistant', 'single-session-preference', 'multi-session', 'knowledge-update', 'temporal-reasoning'];
const pct = (ok, n) => (n === 0 ? '—' : `${((100 * ok) / n).toFixed(1)}% (${ok}/${n})`);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
};

/** 95% Wilson score interval for a proportion, in percent */
function wilson(ok, n) {
  const z = 1.96;
  const p = ok / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return `${(100 * (centre - half)).toFixed(1)}–${(100 * (centre + half)).toFixed(1)}`;
}

const files = process.argv.slice(2);
if (files.length === 0) throw new Error('usage: report.mjs <results.jsonl>...');

const rows = files.map((f) => {
  const rs = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (rs.length === 0) throw new Error(`no results in ${f}`);
  const of = (pred) => rs.filter(pred);
  const score = (sel) => pct(sel.filter((r) => r.correct).length, sel.length);
  const has = (key) => rs.some((r) => r[key] !== undefined);
  return {
    name: `${rs[0].mode}${rs[0].auto_budget ? ` ${rs[0].auto_budget / 1000}k` : ''}${rs[0].guide ? ' + guide' : ''}${rs[0].multi ? ' + multi' : ''} / ${rs[0].model}`,
    n: rs.length,
    ci: wilson(rs.filter((r) => r.correct).length, rs.length),
    overall: score(rs),
    types: TYPES.map((t) => score(of((r) => r.question_type === t && !r.abstention))),
    abstention: score(of((r) => r.abstention)),
    // Fields added later (declined, auto_complete) are missing from older result files: show — for those.
    confidentWrong: has('declined') ? of((r) => r.declined === false).length : '—',
    declined: has('declined') ? of((r) => r.declined === true).length : '—',
    gaveUp: of((r) => r.gave_up).length,
    complete: has('auto_complete') ? score(of((r) => !r.abstention && r.auto_complete === true)) : '—',
    incomplete: has('auto_complete') ? score(of((r) => !r.abstention && r.auto_complete === false)) : '—',
    tools: score(of((r) => r.answer_turns > 1)),
    tokens: Math.round(median(rs.map((r) => r.input_tokens))),
    turns: median(rs.map((r) => r.answer_turns)),
    seconds: (median(rs.map((r) => r.answer_ms)) / 1000).toFixed(1),
    cost: (rs.reduce((s, r) => s + r.answer_cost_usd, 0) / rs.length).toFixed(4),
    ingestLlm: rs.reduce((s, r) => s + r.ingest_llm_calls, 0),
    ingestMs: median(rs.map((r) => r.ingest_ms)),
    judge: rs[0].judge_model,
  };
});

const head = ['', ...rows.map((r) => r.name)];
const line = (label, vals) => `| ${label} | ${vals.join(' | ')} |`;
console.log(line(head[0], head.slice(1)));
console.log(line('---', head.slice(1).map(() => '---')));
console.log(line('**Overall**', rows.map((r) => `**${r.overall}**`)));
console.log(line('95% confidence interval', rows.map((r) => r.ci)));
TYPES.forEach((t, i) => console.log(line(t, rows.map((r) => r.types[i]))));
console.log(line('abstention (_abs)', rows.map((r) => r.abstention)));
console.log(line('wrong: committed to an answer (answerable questions)', rows.map((r) => r.confidentWrong)));
console.log(line('wrong: declined to answer (answerable questions)', rows.map((r) => r.declined)));
console.log(line('wrong: no answer within the turn / cost limit', rows.map((r) => r.gaveUp)));
console.log(line('accuracy when the attached ledger showed every evidence turn (answerable questions)', rows.map((r) => r.complete)));
console.log(line('accuracy when it did not', rows.map((r) => r.incomplete)));
console.log(line('accuracy on questions where the model called a tool', rows.map((r) => r.tools)));
console.log(line('median input tokens / question', rows.map((r) => r.tokens.toLocaleString('en-US'))));
console.log(line('median answer turns', rows.map((r) => r.turns)));
console.log(line('median answer latency (s)', rows.map((r) => r.seconds)));
console.log(line('mean answer cost (USD, list price)', rows.map((r) => r.cost)));
console.log(line('LLM calls while storing', rows.map((r) => r.ingestLlm)));
console.log(line('median store time (ms)', rows.map((r) => r.ingestMs)));
console.log(`\nJudge: ${[...new Set(rows.map((r) => r.judge))].join(', ')} with the official LongMemEval prompts.`);
