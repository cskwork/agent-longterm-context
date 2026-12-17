#!/usr/bin/env node
// Where does the evidence get lost? No LLM, no cost.
//
// For every answerable question, each evidence turn (has_answer) is traced through three stages, for three conditions:
// the 16k and 8k session ledgers that run.mjs attaches (--mode auto), and the shipped hook command
// (`alc auto-recall`, default settings: focus ledger, 8000-token budget, 9,500-character cap; run.mjs --hook).
//
//   a   retrieval   the evidence session is not among the recall candidates at all
//   a2  turn        the session is a candidate, but the evidence turn is neither a hit nor printed (focus ledger only:
//                   the session ledger prints every user turn of a candidate session)
//   b   packing     the evidence turn is a candidate hit (or its session is), but its line is not in the output
//   c   cut         the line is printed, but the gold answer, found verbatim in the full evidence turn, is cut away
//   ok  shown       nothing above (or the gold answer is not a verbatim phrase, so (c) cannot be tested)
//
// A question takes the first stage (in that order) that any of its evidence turns hits.
// With --results, the wrong answers of each run are counted by stage; a wrong answer at "ok" is (d) the model.
//
//   node bench/longmemeval/evidence-loss.mjs --data longmemeval_s_cleaned.json --out evidence.jsonl
//   node bench/longmemeval/evidence-loss.mjs --summary evidence.jsonl --results 16k=a.jsonl,16k=b.jsonl,hook=c.jsonl
//
// --cache keeps the banks between runs (to compare variants of the output quickly). --hook-args passes extra arguments to the hook command (e.g. "--max-chars 0"); --conditions picks a subset.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { elements, haystackRows, lmeDate } from './data.mjs';

process.env.ALC_TZ = 'UTC';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = 'lme';

const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    limit: { type: 'string' },
    ids: { type: 'string' },
    conditions: { type: 'string', default: 'ledger16k,ledger8k,hook' },
    'hook-args': { type: 'string', default: '' },
    summary: { type: 'string' },
    results: { type: 'string' },
    // --cache <dir>: keep each question's bank there and reuse it on the next run (ingest is most of the time)
    cache: { type: 'string' },
  },
});

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** ev id → printed body (all slices of the same event joined) */
function printed(text) {
  const m = new Map();
  for (const x of text.matchAll(/^[▶-] ev#(\d+) [^\n]*?: (.*)$/gm)) {
    const id = Number(x[1]);
    m.set(id, `${m.get(id) ?? ''} ${x[2]}`);
  }
  return m;
}

/** @param {{id: number, session: string, text: string}[]} evidence @param {Set<string>} candSessions @param {Set<number>} hitIds @param {string} text @param {string} gold @param {boolean} sessionLedger */
function classify(evidence, candSessions, hitIds, text, gold, sessionLedger) {
  const shown = printed(text);
  const g = norm(gold);
  const turns = evidence.map((e) => ({
    id: e.id,
    cand: candSessions.has(e.session),
    hit: hitIds.has(e.id),
    shown: shown.has(e.id),
    goldInFull: g.length >= 4 && norm(e.text).includes(g),
    goldShown: g.length >= 4 && shown.has(e.id) && norm(shown.get(e.id)).includes(g),
  }));
  let stage = 'ok';
  if (turns.some((t) => !t.cand)) stage = 'a';
  else if (!sessionLedger && turns.some((t) => !t.hit && !t.shown)) stage = 'a2';
  else if (turns.some((t) => !t.shown)) stage = 'b';
  else if (turns.some((t) => t.goldInFull) && !turns.some((t) => t.goldShown)) stage = 'c';
  return { stage, complete: turns.every((t) => t.shown), chars: text.length, sessionsShown: (text.match(/^### /gm) ?? []).length, turns };
}

function hookText(q, home, extra) {
  const env = { ...process.env, ALC_HOME: home, ALC_NOW: lmeDate(q.question_date), ALC_TZ: 'UTC' };
  delete env.ALC_AUTO_RECALL;
  const args = [path.join(ROOT, 'bin/alc.mjs'), 'auto-recall', '--bank', BANK, '--prompt', q.question, '--budget', '8000', ...extra];
  const r = spawnSync(process.execPath, args, { cwd: os.tmpdir(), env, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`auto-recall failed: ${r.stderr.slice(0, 500)}`);
  return r.stdout;
}

if (opt.summary) {
  summarize();
} else {
  if (!opt.data || !opt.out) throw new Error('--data and --out are required (or --summary)');
  const conditions = opt.conditions.split(',');
  const extra = opt['hook-args'].split(' ').filter(Boolean);
  const ids = opt.ids ? new Set(opt.ids.split(',')) : null;
  const LIMIT = opt.limit === undefined ? Infinity : Number(opt.limit);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-evloss-'));
  fs.writeFileSync(opt.out, '');
  let n = 0;
  for (const q of elements(opt.data)) {
    if (q.question_id.endsWith('_abs') || (ids && !ids.has(q.question_id))) continue;
    if (n >= LIMIT) break;
    n++;
    const home = path.join(opt.cache ?? tmp, q.question_id);
    const cached = opt.cache && fs.existsSync(path.join(home, 'evidence.json'));
    if (!cached) fs.rmSync(home, { recursive: true, force: true });
    const now = lmeDate(q.question_date);
    const store = new Store({ file: bankFile(home, BANK), bank: BANK, now: () => now });
    let evidence;
    if (cached) evidence = JSON.parse(fs.readFileSync(path.join(home, 'evidence.json'), 'utf8'));
    else {
      const { rows, meta } = haystackRows(q);
      const evIds = store.importEvents(rows);
      evidence = evIds.map((id, i) => ({ id, session: rows[i].session, text: rows[i].text, has: meta[i].hasAnswer })).filter((e) => e.has);
      if (opt.cache) fs.writeFileSync(path.join(home, 'evidence.json'), JSON.stringify(evidence));
    }
    const row = { question_id: q.question_id, question_type: q.question_type, gold: String(q.answer), evidence: evidence.length };
    if (conditions.some((c) => c.startsWith('ledger'))) {
      const r = store.recall({ query: q.question, limit: 50 });
      const cand = new Set(r.sessions.map((s) => s.session));
      const hits = new Set(r.sessions.flatMap((s) => s.hits.map((h) => h.id)));
      for (const c of conditions.filter((x) => x.startsWith('ledger'))) {
        const budget = Number(c.slice('ledger'.length).replace('k', '')) * 1000;
        row[c] = classify(evidence, cand, hits, renderRecall(r, 'raw', budget, store), row.gold, true);
      }
    }
    if (conditions.includes('hook')) {
      const r = store.recall({ query: q.question, limit: 30, passages: true });
      const cand = new Set(r.sessions.map((s) => s.session));
      const hits = new Set(r.sessions.flatMap((s) => s.hits.map((h) => h.id)));
      store.close();
      row.hook = classify(evidence, cand, hits, hookText(q, home, extra), row.gold, false);
    } else store.close();
    if (!opt.cache) fs.rmSync(home, { recursive: true, force: true });
    fs.appendFileSync(opt.out, `${JSON.stringify(row)}\n`);
    if (n % 50 === 0) process.stderr.write(`${n} questions\n`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stderr.write(`${n} questions → ${opt.out}\n`);
}

function summarize() {
  const rows = fs.readFileSync(opt.summary, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const byId = new Map(rows.map((r) => [r.question_id, r]));
  const conds = ['ledger16k', 'ledger8k', 'hook'].filter((c) => rows[0][c]);
  const STAGES = ['a', 'a2', 'b', 'c', 'ok'];
  const pct = (x, n) => `${((100 * x) / n).toFixed(1)}%`;
  console.log(`${rows.length} answerable questions`);
  console.log('\nAll questions by stage (no LLM):');
  console.log(`| condition | ${STAGES.join(' | ')} | complete | mean chars | mean sessions shown |`);
  console.log(`|---|${STAGES.map(() => '---:').join('|')}|---:|---:|---:|`);
  for (const c of conds) {
    const cnt = Object.fromEntries(STAGES.map((s) => [s, rows.filter((r) => r[c].stage === s).length]));
    const avg = (f) => (rows.reduce((n, r) => n + f(r[c]), 0) / rows.length).toFixed(0);
    console.log(`| ${c} | ${STAGES.map((s) => cnt[s]).join(' | ')} | ${rows.filter((r) => r[c].complete).length} | ${avg((x) => x.chars)} | ${(rows.reduce((n, r) => n + r[c].sessionsShown, 0) / rows.length).toFixed(1)} |`);
  }
  if (!opt.results) return;
  console.log('\nWrong answers to answerable questions, by stage (ok = (d) evidence shown, model wrong):');
  console.log(`| run | condition | wrong | ${STAGES.join(' | ')} | complete-flag mismatch |`);
  console.log(`|---|---|---:|${STAGES.map(() => '---:').join('|')}|---:|`);
  const types = new Map();
  for (const spec of opt.results.split(',')) {
    const [c, file] = spec.split('=');
    const res = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.abstention);
    const wrong = res.filter((x) => !x.correct && byId.has(x.question_id));
    const cnt = Object.fromEntries(STAGES.map((s) => [s, 0]));
    for (const w of wrong) {
      const st = byId.get(w.question_id)[c].stage;
      cnt[st]++;
      const k = `${c}|${w.question_type}`;
      const t = types.get(k) ?? Object.fromEntries([...STAGES, 'runs'].map((s) => [s, 0]));
      t[st]++;
      types.set(k, t);
    }
    const mismatch = res.filter((x) => byId.has(x.question_id) && x.auto_complete !== null && x.auto_complete !== byId.get(x.question_id)[c].complete).length;
    console.log(`| ${path.basename(file)} | ${c} | ${wrong.length} | ${STAGES.map((s) => cnt[s]).join(' | ')} | ${mismatch} |`);
  }
  console.log('\nWrong answers by question type and stage (summed over runs):');
  console.log(`| condition · type | ${STAGES.join(' | ')} |`);
  console.log(`|---|${STAGES.map(() => '---:').join('|')}|`);
  for (const [k, t] of [...types].sort()) console.log(`| ${k.replace('|', ' · ')} | ${STAGES.map((s) => t[s]).join(' | ')} |`);
}
