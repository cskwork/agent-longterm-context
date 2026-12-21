#!/usr/bin/env node
// Why are preference questions (single-session-preference) answered wrong? No LLM, no cost.
//
// For the 30 preference questions of LongMemEval-S, the shipped hook command (`alc auto-recall`, default settings) is run
// on each question's haystack, and every evidence turn (has_answer) is traced:
//   session  the evidence session has no printed line at all            → (a) not in the ledger
//   turn     the session is printed, but the evidence turn is not        → (b) cut
//   clip     the evidence turn is printed, but less than --clip of it    → (b) cut
//   shown    the evidence turn is printed with at least --clip of its text
// With --results, each wrong answer is put in the first bucket its question hits; a wrong answer with every evidence
// turn shown is (c) the answer. The answers themselves are not classified here (see the README for the hand reading).
//
//   node bench/longmemeval/preference-loss.mjs --data longmemeval_s_cleaned.json --out pref.jsonl [--cache dir]
//   node bench/longmemeval/preference-loss.mjs --summary pref.jsonl --results a.jsonl,b.jsonl

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';
import { passageTerms } from '../../src/search.mjs';
import { elements, haystackRows, lmeDate } from './data.mjs';

process.env.ALC_TZ = 'UTC';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = 'lme';
const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    cache: { type: 'string' },
    type: { type: 'string', default: 'single-session-preference' },
    clip: { type: 'string', default: '0.8' },
    'hook-args': { type: 'string', default: '' },
    summary: { type: 'string' },
    results: { type: 'string' },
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

/** share of the full text's words that are printed (word multiset overlap) */
function coverage(full, shown) {
  const have = new Map();
  for (const w of norm(shown).split(' ')) have.set(w, (have.get(w) ?? 0) + 1);
  const words = norm(full).split(' ').filter(Boolean);
  let hit = 0;
  for (const w of words) {
    const n = have.get(w) ?? 0;
    if (n > 0) {
      hit++;
      have.set(w, n - 1);
    }
  }
  return words.length ? hit / words.length : 1;
}

if (opt.summary) summarize();
else run();

function run() {
  if (!opt.data || !opt.out) throw new Error('--data and --out are required (or --summary)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-pref-'));
  const extra = opt['hook-args'].split(' ').filter(Boolean);
  fs.writeFileSync(opt.out, '');
  for (const q of elements(opt.data)) {
    if (q.question_type !== opt.type || q.question_id.endsWith('_abs')) continue;
    const home = path.join(opt.cache ?? tmp, q.question_id);
    const cached = opt.cache && fs.existsSync(path.join(home, 'rows.json'));
    if (!cached) fs.rmSync(home, { recursive: true, force: true });
    let rows;
    if (cached) rows = JSON.parse(fs.readFileSync(path.join(home, 'rows.json'), 'utf8'));
    else {
      const now = lmeDate(q.question_date);
      const store = new Store({ file: bankFile(home, BANK), bank: BANK, now: () => now });
      const h = haystackRows(q);
      const ids = store.importEvents(h.rows);
      store.close();
      rows = ids.map((id, i) => ({ id, session: h.rows[i].session, role: h.rows[i].role, text: h.rows[i].text, has: h.meta[i].hasAnswer }));
      if (opt.cache) fs.writeFileSync(path.join(home, 'rows.json'), JSON.stringify(rows));
    }
    const env = { ...process.env, ALC_HOME: home, ALC_NOW: lmeDate(q.question_date), ALC_TZ: 'UTC' };
    delete env.ALC_AUTO_RECALL;
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/alc.mjs'), 'auto-recall', '--bank', BANK, '--prompt', q.question, '--budget', '8000', ...extra], { cwd: os.tmpdir(), env, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`auto-recall failed: ${r.stderr.slice(0, 500)}`);
    const shown = printed(r.stdout);
    const sessionOf = new Map(rows.map((x) => [x.id, x.session]));
    const shownSessions = new Set([...shown.keys()].map((id) => sessionOf.get(id)));
    const evidence = rows.filter((x) => x.has).map((x) => {
      const cov = shown.has(x.id) ? coverage(x.text, shown.get(x.id)) : 0;
      const where = !shownSessions.has(x.session) ? 'session' : !shown.has(x.id) ? 'turn' : cov < Number(opt.clip) ? 'clip' : 'shown';
      return { id: x.id, role: x.role, chars: x.text.length, coverage: Math.round(cov * 100) / 100, where };
    });
    const order = ['session', 'turn', 'clip', 'shown'];
    const stage = order.find((w) => evidence.some((e) => e.where === w)) ?? 'shown';
    const row = { question_id: q.question_id, question: q.question, terms: passageTerms(q.question), stage, chars: r.stdout.length, sessionsShown: shownSessions.size, evidence };
    fs.appendFileSync(opt.out, `${JSON.stringify(row)}\n`);
    process.stderr.write(`${q.question_id} ${stage}\n`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

function summarize() {
  const rows = fs.readFileSync(opt.summary, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const byId = new Map(rows.map((r) => [r.question_id, r]));
  const STAGES = ['session', 'turn', 'clip', 'shown'];
  console.log(`${rows.length} questions. By stage: ${STAGES.map((s) => `${s} ${rows.filter((r) => r.stage === s).length}`).join(', ')}`);
  if (!opt.results) return;
  console.log(`| run | wrong | ${STAGES.join(' | ')} |`);
  console.log(`|---|---:|${STAGES.map(() => '---:').join('|')}|`);
  for (const file of opt.results.split(',')) {
    const res = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => byId.has(x.question_id));
    const wrong = res.filter((x) => !x.correct);
    const cnt = Object.fromEntries(STAGES.map((s) => [s, wrong.filter((w) => byId.get(w.question_id).stage === s).length]));
    console.log(`| ${path.basename(file)} | ${wrong.length}/${res.length} | ${STAGES.map((s) => cnt[s]).join(' | ')} |`);
  }
}
