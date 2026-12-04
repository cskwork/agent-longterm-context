#!/usr/bin/env node
// Draws chart.svg from the published result files, so the picture cannot drift from the data.
//   node bench/longmemeval/chart.mjs
//
// Form: two bar panels over the same rows (accuracy, cost per question). One axis per panel;
// this repo's rows in the accent hue, the full-history baseline in gray.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROWS = [
  { file: 'results/s50-ledger-guide-sonnet-5-5.jsonl', label: 'agent-longterm-context', model: 'Sonnet 5.5', ours: true },
  { file: 'results/s50-full-sonnet-5-5.jsonl', label: 'Full history in prompt', model: 'Sonnet 5.5', ours: false },
  { file: 'results/s500-ledger-guide-haiku-5-5.jsonl', label: 'agent-longterm-context', model: 'Haiku 5.5', ours: true },
  { file: 'results/s50-full-haiku-5-5.jsonl', label: 'Full history in prompt', model: 'Haiku 5.5', ours: false },
].filter((r) => fs.existsSync(path.join(DIR, r.file)));

const rows = ROWS.map((r) => {
  const rs = fs.readFileSync(path.join(DIR, r.file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ...r, n: rs.length, acc: (100 * rs.filter((x) => x.correct).length) / rs.length, cost: rs.reduce((s, x) => s + x.answer_cost_usd, 0) / rs.length };
});

const W = 880;
const ROW_H = 44;
const TOP = 96;
const H = TOP + rows.length * ROW_H + 40;
const LABEL_X = 24;
const ACC = { x: 300, w: 240, max: 100 };
const COST = { x: 640, w: 150, max: Math.max(...rows.map((r) => r.cost)) };
const BAR = 16;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const money = (v) => (v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`);

/** bar with a square baseline end and a 4px rounded data end */
function bar(x, y, w, cls) {
  const r = Math.min(4, w);
  return `<path class="${cls}" d="M${x},${y} h${(w - r).toFixed(1)} a${r},${r} 0 0 1 ${r},${r} v${BAR - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${(w - r).toFixed(1)} z"/>`;
}

const body = rows
  .map((r, i) => {
    const y = TOP + i * ROW_H;
    const cy = y + BAR / 2 + 5;
    const aw = Math.max(2, (r.acc / ACC.max) * ACC.w);
    const cw = Math.max(2, (r.cost / COST.max) * COST.w);
    const cls = r.ours ? 'ours' : 'base';
    return [
      `<text class="label${r.ours ? ' strong' : ''}" x="${LABEL_X}" y="${cy - 3}">${esc(r.label)}</text>`,
      `<text class="sub" x="${LABEL_X}" y="${cy + 12}">${esc(r.model)} · ${r.n} questions</text>`,
      bar(ACC.x, y, aw, cls),
      `<text class="value" x="${(ACC.x + aw + 8).toFixed(1)}" y="${cy}">${r.acc.toFixed(1)}%</text>`,
      bar(COST.x, y, cw, cls),
      `<text class="value" x="${(COST.x + cw + 8).toFixed(1)}" y="${cy}">${money(r.cost)}</text>`,
    ].join('\n');
  })
  .join('\n');

const bottom = TOP + rows.length * ROW_H - (ROW_H - BAR) + 6;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">
<title id="t">LongMemEval-S: accuracy and answer cost per question</title>
<desc id="d">${rows.map((r) => `${r.label}, ${r.model}: ${r.acc.toFixed(1)}% on ${r.n} questions at ${money(r.cost)} per question.`).join(' ')}</desc>
<style>
  .surface { fill: #ffffff; stroke: rgba(11,11,11,0.10); }
  .title { fill: #191919; font-size: 17px; font-weight: 600; }
  .sub, .head, .legend { fill: #666666; font-size: 12px; }
  .label { fill: #191919; font-size: 14px; }
  .strong { font-weight: 600; }
  .value { fill: #191919; font-size: 14px; font-weight: 600; }
  .axis { stroke: #c2c2c2; stroke-width: 1; }
  .ours { fill: #257de0; }
  .base { fill: #8f8f8f; }
  @media (prefers-color-scheme: dark) {
    .surface { fill: #191919; stroke: rgba(255,255,255,0.10); }
    .title, .label, .value { fill: #efefef; }
    .sub, .head, .legend { fill: #9c9c9c; }
    .axis { stroke: #474747; }
    .ours { fill: #338ced; }
    .base { fill: #6e6e6e; }
  }
</style>
<rect class="surface" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="8"/>
<text class="title" x="${LABEL_X}" y="34">LongMemEval-S: same answer model, with memory vs. the whole history in the prompt</text>
<rect class="ours" x="${LABEL_X}" y="48" width="10" height="10" rx="2"/><text class="legend" x="${LABEL_X + 16}" y="57">agent-longterm-context (memory ledger, 16k budget)</text>
<rect class="base" x="400" y="48" width="10" height="10" rx="2"/><text class="legend" x="416" y="57">Full history in prompt (all ~48 sessions)</text>
<text class="head" x="${ACC.x}" y="${TOP - 12}">Accuracy</text>
<text class="head" x="${COST.x}" y="${TOP - 12}">Answer cost per question (list price)</text>
<line class="axis" x1="${ACC.x}" y1="${TOP - 6}" x2="${ACC.x}" y2="${bottom}"/>
<line class="axis" x1="${COST.x}" y1="${TOP - 6}" x2="${COST.x}" y2="${bottom}"/>
${body}
<text class="sub" x="${LABEL_X}" y="${H - 14}">Judge: Claude Sonnet 5.5 with the official LongMemEval prompts. Raw answers: bench/longmemeval/results/</text>
</svg>
`;
fs.writeFileSync(path.join(DIR, 'chart.svg'), svg);
console.log(`chart.svg: ${rows.length} rows`);
for (const r of rows) console.log(`  ${r.label} / ${r.model}: ${r.acc.toFixed(1)}% (n=${r.n}), ${money(r.cost)}`);
