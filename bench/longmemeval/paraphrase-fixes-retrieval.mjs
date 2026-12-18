#!/usr/bin/env node
// Retrieval test of the candidates in paraphrase-fixes.md (K1, S1, S2). No LLM, no cost.
//
// Per answerable question, one bank, focus ledger, limit 50, budgets 8k and 16k:
//   A  the original question (all 470)            B  the kept paraphrase (430)
//   Aq / Bq  the same plus the first-call keyword sets of first-queries-s.jsonl in one recall (secondary)
// Variants of the search:
//   base  synonyms off, Korean forms off (the search before this change)
//   k1    Korean forms on (must print the same evidence ids as base: the set has no Hangul)
//   s1    synonym table --s1 (WordNet, most frequent sense)
//   s2    synonym table --s2 (S1 + one step broader/narrower)
// Metrics: evidence complete (every answer turn printed) and entered (at least one), mean ledger tokens, recall time.
//
//   node bench/longmemeval/paraphrase-fixes-retrieval.mjs --data longmemeval_s_cleaned.json --set bench/longmemeval/results/paraphrase-s.jsonl \
//     --first bench/longmemeval/results/first-queries-s.jsonl --s1 s1.txt --s2 s2.txt [--out per-question.jsonl] [--limit 10]

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { loadLexicon } from '../../src/lexicon.mjs';
import { matchedQueryWords } from '../../src/search.mjs';
import { Store } from '../../src/store.mjs';
import { estimateTokens } from '../../src/tokens.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { elements, haystackRows, lmeDate } from './data.mjs';

process.env.ALC_TZ = 'UTC';
const { values: opt } = parseArgs({ options: { data: { type: 'string' }, set: { type: 'string' }, first: { type: 'string' }, s1: { type: 'string' }, s2: { type: 'string' }, budgets: { type: 'string', default: '8000,16000' }, out: { type: 'string' }, limit: { type: 'string' } } });
for (const k of ['data', 'set', 'first', 's1', 's2']) if (!opt[k]) throw new Error(`--${k} is required`);
const BUDGETS = opt.budgets.split(',').map(Number);
const load = (f) => new Map(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.question_id, r]));
const set = load(opt.set);
const first = load(opt.first);
const VARIANTS = {
  base: { koreanForms: false },
  k1: { koreanForms: true },
  s1: { koreanForms: false, lexicon: loadLexicon(opt.s1) },
  s2: { koreanForms: false, lexicon: loadLexicon(opt.s2) },
};
const QVARIANTS = ['base', 's1', 's2'];
if (opt.out) fs.writeFileSync(opt.out, '');

const shownIds = (text) => new Set([...text.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
const rows = [];
let n = 0;
for (const q of elements(opt.data)) {
  if (q.question_id.endsWith('_abs')) continue;
  if (opt.limit && n >= Number(opt.limit)) break;
  n++;
  const p = set.get(q.question_id);
  const kept = Boolean(p?.same);
  const now = lmeDate(q.question_date);
  const store = new Store({ file: ':memory:', bank: 'lme', now: () => now });
  const { rows: evRows, meta } = haystackRows(q);
  const ids = store.importEvents(evRows);
  const answerTurns = ids.filter((_, i) => meta[i].hasAnswer);
  const evidenceText = q.haystack_sessions.flat().filter((t) => t.has_answer === true).map((t) => t.content).join('\n');
  const row = { question_id: q.question_id, question_type: q.question_type, kept, sharedB: kept ? matchedQueryWords(p.paraphrase, evidenceText) : null, complete: {}, entered: {}, tokens: {}, ms: {}, same_k1: {} };
  const arms = [['A', q.question, []]];
  if (kept) {
    arms.push(['B', p.paraphrase, []]);
    const f = first.get(q.question_id)?.queries;
    if (f?.original?.length) arms.push(['Aq', q.question, f.original]);
    if (f?.paraphrase?.length) arms.push(['Bq', p.paraphrase, f.paraphrase]);
  }
  for (const [arm, text, queries] of arms) {
    for (const [vk, v] of Object.entries(VARIANTS)) {
      if (queries.length && !QVARIANTS.includes(vk)) continue;
      const key = `${arm}.${vk}`;
      const t0 = performance.now();
      const r = store.recall({ query: text, queries, limit: 50, passages: true, ...v });
      row.ms[key] = Math.round((performance.now() - t0) * 10) / 10;
      for (const b of BUDGETS) {
        const out = renderRecall(r, 'raw', b, store, { ledger: 'focus' });
        const shown = shownIds(out);
        (row.complete[key] ??= {})[b] = answerTurns.every((id) => shown.has(id));
        (row.entered[key] ??= {})[b] = answerTurns.some((id) => shown.has(id));
        (row.tokens[key] ??= {})[b] = estimateTokens(out);
        if (vk === 'base') row[`_shown_${arm}_${b}`] = [...shown].sort((x, y) => x - y).join(',');
        if (vk === 'k1') row.same_k1[`${arm}.${b}`] = row[`_shown_${arm}_${b}`] === [...shown].sort((x, y) => x - y).join(',');
      }
    }
  }
  for (const k of Object.keys(row)) if (k.startsWith('_shown_')) delete row[k];
  store.close();
  rows.push(row);
  if (opt.out) fs.appendFileSync(opt.out, `${JSON.stringify(row)}\n`);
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
const pct = (x, t) => `${((100 * x) / t).toFixed(1)}%`;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const p95 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * 0.95)] : 0; };
const kept = rows.filter((r) => r.kept);
const groups = { 'A (all answerable)': [rows, 'A'], 'A (430 kept)': [kept, 'A'], B: [kept, 'B'], Aq: [kept.filter((r) => r.complete['Aq.base']), 'Aq'], Bq: [kept.filter((r) => r.complete['Bq.base']), 'Bq'], 'B, no shared word': [kept.filter((r) => r.sharedB === 0), 'B'] };
for (const [name, [list, arm]] of Object.entries(groups)) {
  console.log(`\n${name} (${list.length})`);
  for (const b of BUDGETS) {
    for (const m of ['complete', 'entered']) {
      const c = (vk) => list.filter((r) => r[m][`${arm}.${vk}`][b]).length;
      const parts = [];
      for (const vk of Object.keys(VARIANTS)) {
        if (!list[0]?.[m][`${arm}.${vk}`]) continue;
        let s = `${vk} ${pct(c(vk), list.length)}`;
        if (vk !== 'base') {
          const lost = list.filter((r) => r[m][`${arm}.base`][b] && !r[m][`${arm}.${vk}`][b]).length;
          const won = list.filter((r) => !r[m][`${arm}.base`][b] && r[m][`${arm}.${vk}`][b]).length;
          s += ` (${((100 * (c(vk) - c('base'))) / list.length).toFixed(1)} pt, lost ${lost} / won ${won}, p=${mcnemar(lost, won).toPrecision(2)})`;
        }
        parts.push(s);
      }
      console.log(`  ${m} @${b / 1000}k: ${parts.join(' · ')}`);
    }
    const tok = (vk) => Math.round(list.reduce((a, r) => a + (r.tokens[`${arm}.${vk}`]?.[b] ?? 0), 0) / list.length);
    console.log(`  tokens @${b / 1000}k: ${Object.keys(VARIANTS).filter((vk) => list[0]?.tokens[`${arm}.${vk}`]).map((vk) => `${vk} ${tok(vk)}`).join(' · ')}`);
  }
  console.log(`  recall ms median/p95: ${Object.keys(VARIANTS).filter((vk) => list[0]?.ms[`${arm}.${vk}`] !== undefined).map((vk) => `${vk} ${median(list.map((r) => r.ms[`${arm}.${vk}`]))}/${p95(list.map((r) => r.ms[`${arm}.${vk}`]))}`).join(' · ')}`);
}
const k1Diff = rows.flatMap((r) => Object.entries(r.same_k1).filter(([, same]) => !same).map(([k]) => `${r.question_id}:${k}`));
console.log(`\nK1 identity: ${k1Diff.length === 0 ? 'every A and B ledger printed the same evidence ids with and without K1' : `differs in ${k1Diff.length}: ${k1Diff.slice(0, 10).join(', ')}`}`);
