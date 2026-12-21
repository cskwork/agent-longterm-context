#!/usr/bin/env node
// Why does the 8k ledger miss evidence? Cause breakdown, no LLM, no cost.
//
// For every answerable LongMemEval-S question (original wording, 470) and every kept paraphrase (paraphrase-s.jsonl, 430),
// the search runs as in paraphrase-retrieval.mjs (focus ledger, limit 50, 8k). For each search whose ledger does not print
// every evidence turn, each question search word that the evidence does not contain is compared with the evidence words.
// "Contains" is decided by SQLite FTS5 with the same tokenizer as the word index (porter unicode61), so plural and tense
// that porter already folds count as contained.
//
// Relation of a missing question word to the evidence (first that holds, in this order):
//   c  form       another form of the same word is in the evidence: WordNet base form or irregular form
//                 ("bought" → "buy"), a derivation ("baker" ↔ "bake"), or a shared prefix of ≥ 5 letters
//   d  number     a digit vs number-word difference ("3" ↔ "three", "2nd" ↔ "second")
//   a  synonym    a word of one of its WordNet synsets is in the evidence ("trip" ↔ "commute")
//   b  broader/narrower  a word up to 2 hypernym or hyponym steps away is in the evidence ("sibling" ↔ "brother")
//   For a and b, only the 3 most frequent senses of each word count, on both sides (all senses made "receive" ↔ "have").
//   e  other      none of the above (a description, a phrase, or a word the evidence never states)
// A missed search takes the first letter (c, d, a, b) that any of its missing words has, else e.
// A missed search whose question words are all in the evidence is "r" (ranking or budget: the words are there).
//
// Paraphrases also get a pairwise table (for every kept paraphrase, missed or not): each original search word that the
// evidence contains and the paraphrase lost is compared with the paraphrase's own words, not with the whole evidence,
// so a relation cannot come from chance overlap with thousands of evidence words.
//
// Control: WordNet relations also match unrelated text by chance. The same check is run against the user turns of one
// non-evidence session of the same question (the closest in length), and reported next to the real numbers.
//
//   node bench/longmemeval/paraphrase-causes.mjs --data longmemeval_s_cleaned.json --set bench/longmemeval/results/paraphrase-s.jsonl --wordnet <wordnet dir> [--out causes.jsonl]

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { rankTerms } from '../../src/search.mjs';
import { Store } from '../../src/store.mjs';
import { renderRecall } from '../../src/tools.mjs';
import { elements, haystackRows, lmeDate } from './data.mjs';
import { WordNet } from './wordnet.mjs';

process.env.ALC_TZ = 'UTC';
const { values: opt } = parseArgs({ options: { data: { type: 'string' }, set: { type: 'string' }, wordnet: { type: 'string' }, out: { type: 'string' }, budget: { type: 'string', default: '8000' }, limit: { type: 'string' } } });
if (!opt.data || !opt.set || !opt.wordnet) throw new Error('--data, --set and --wordnet are required');
const BUDGET = Number(opt.budget);
const SENSES = 3; // WordNet lists senses by frequency; only the first 3 of each word are used
const wn = new WordNet(opt.wordnet);
const set = new Map(fs.readFileSync(opt.set, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.question_id, r]));
if (opt.out) fs.writeFileSync(opt.out, '');

const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const ORD = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const SUF = ['th', 'st', 'nd', 'rd'];
/** other spellings of a number word @param {string} w */
function numberForms(w) {
  const out = new Set();
  const n = NUM.indexOf(w);
  if (n >= 0) out.add(String(n));
  const o = ORD.indexOf(w);
  if (o >= 0) for (const s of SUF) out.add(`${o}${s}`);
  const m = /^(\d+)(st|nd|rd|th)?$/.exec(w);
  if (m) {
    const k = Number(m[1]);
    if (m[2] && k < ORD.length) out.add(ORD[k]);
    if (!m[2] && k < NUM.length) out.add(NUM[k]);
  }
  if (w === 'dozen') out.add('12');
  if (w === 'couple' || w === 'pair') out.add('2');
  return out;
}

/** text → matcher with the word index tokenizer */
function matcher(text) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE VIRTUAL TABLE t USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2')");
  db.prepare('INSERT INTO t(text) VALUES (?)').run(text);
  const q = db.prepare('SELECT 1 FROM t WHERE t MATCH ?');
  const cache = new Map();
  const has = (/** @type {string} */ w) => {
    const words = w.toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!words) return false;
    const k = words.join(' ');
    if (!cache.has(k)) cache.set(k, Boolean(q.get(`"${k.replaceAll('"', '""')}"`)));
    return cache.get(k);
  };
  const vocab = new Set(text.toLowerCase().match(/\p{L}{5,}/gu) ?? []);
  return { has, vocab, close: () => db.close() };
}

/** relation of one missing word to a text, or null @param {string} w @param {ReturnType<typeof matcher>} m */
function relation(w, m) {
  // c: base form, irregular form, derivation, shared 5-letter prefix
  const forms = new Set();
  for (const [l] of wn.lemmas(w)) forms.add(l);
  for (const list of Object.values(wn.exc)) for (const [infl, bases] of list) if (bases.some((x) => forms.has(x) || x === w)) forms.add(infl);
  for (const [l, p] of wn.lemmas(w)) for (const x of wn.derivations(l, p)) if (!x.includes(' ')) forms.add(x);
  const ids = wn.synsetsOf(w, SENSES);
  forms.delete(w);
  for (const f of forms) if (m.has(f)) return { rel: 'c', via: f };
  if (w.length >= 5 && /^\p{L}+$/u.test(w)) for (const v of m.vocab) if (v !== w && v.slice(0, 5) === w.slice(0, 5)) return { rel: 'c', via: v };
  // d: numbers
  for (const f of numberForms(w)) if (m.has(f)) return { rel: 'd', via: f };
  // a: synonyms. Only frequent meanings: the synset is among the first SENSES senses of both words, else "receive" ↔ "have".
  const frequent = (/** @type {string} */ x, /** @type {string} */ id) => x.includes(' ') || wn.synsetsOf(x, SENSES).includes(id);
  for (const id of ids) for (const x of wn.words([id])) if (x !== w && frequent(x, id) && m.has(x)) return { rel: 'a', via: x };
  // b: up to 2 steps up or down from a frequent sense, landing on a frequent sense of the evidence word
  for (const id of [...wn.walk(ids, ['@', '@i'], 2), ...wn.walk(ids, ['~', '~i'], 2)]) for (const x of wn.words([id])) if (x !== w && frequent(x, id) && m.has(x)) return { rel: 'b', via: x };
  return null;
}

/** cause of one missed search @param {string} query @param {string} text */
function cause(query, text) {
  const m = matcher(text);
  const words = rankTerms(query);
  const missing = words.filter((w) => !m.has(w));
  const rels = missing.map((w) => ({ w, ...(relation(w, m) ?? { rel: 'e' }) }));
  m.close();
  let primary = 'r';
  if (missing.length) primary = ['c', 'd', 'a', 'b'].find((k) => rels.some((r) => r.rel === k)) ?? 'e';
  return { primary, words: words.length, missing: rels };
}

/**
 * How the paraphrase replaced the original's evidence words. For each original search word that the evidence contains and
 * the paraphrase does not (no paraphrase word with the same porter stem), the relation to each paraphrase word is checked
 * with the same rules (c, d, a, b). No relation to any paraphrase word: e (described with other words, or dropped).
 * @param {string} original @param {string} paraphrase @param {string} evidence
 */
function replaced(original, paraphrase, evidence) {
  const ev = matcher(evidence);
  const para = matcher(paraphrase);
  const lost = rankTerms(original).filter((w) => ev.has(w) && !para.has(w));
  const pWords = rankTerms(paraphrase);
  const out = lost.map((w) => {
    for (const k of ['c', 'd', 'a', 'b']) {
      for (const pw of pWords) {
        const one = matcher(pw);
        const r = relation(w, one);
        one.close();
        if (r?.rel === k) return { w, rel: k, via: pw };
      }
    }
    return { w, rel: 'e' };
  });
  ev.close();
  para.close();
  return out;
}

const shownIds = (text) => new Set([...text.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
const rows = [];
let n = 0;
for (const q of elements(opt.data)) {
  if (q.question_id.endsWith('_abs')) continue;
  if (opt.limit && n >= Number(opt.limit)) break;
  n++;
  const now = lmeDate(q.question_date);
  const store = new Store({ file: ':memory:', bank: 'lme', now: () => now });
  const { rows: evRows, meta } = haystackRows(q);
  const ids = store.importEvents(evRows);
  const answerTurns = ids.filter((_, i) => meta[i].hasAnswer);
  const evidenceText = q.haystack_sessions.flat().filter((t) => t.has_answer === true).map((t) => t.content).join('\n');
  // control: user turns of the non-evidence session closest in length to the evidence
  const evSessions = new Set(meta.filter((x) => x.hasAnswer).map((x) => x.session));
  let control = '';
  let best = Infinity;
  q.haystack_sessions.forEach((s, si) => {
    if (evSessions.has(String(q.haystack_session_ids[si]))) return;
    const t = s.filter((x) => x.role === 'user').map((x) => x.content).join('\n');
    const d = Math.abs(t.length - evidenceText.length);
    if (d < best) { best = d; control = t; }
  });
  const p = set.get(q.question_id);
  const arms = { A: q.question };
  if (p?.same) arms.B = p.paraphrase;
  const row = { question_id: q.question_id, question_type: q.question_type, kept: Boolean(p?.same) };
  for (const [k, text] of Object.entries(arms)) {
    const r = store.recall({ query: text, limit: 50, passages: true });
    const shown = shownIds(renderRecall(r, 'raw', BUDGET, store, { ledger: 'focus' }));
    const complete = answerTurns.every((id) => shown.has(id));
    const entered = answerTurns.some((id) => shown.has(id));
    row[k] = { complete, entered, ...(complete ? {} : { cause: cause(text, evidenceText), control: cause(text, control).primary }) };
    if (k === 'B') row.B.replaced = replaced(q.question, p.paraphrase, evidenceText);
  }
  store.close();
  rows.push(row);
  if (opt.out) fs.appendFileSync(opt.out, `${JSON.stringify(row)}\n`);
}

const LABEL = { c: 'c form', d: 'd number', a: 'a synonym', b: 'b broader/narrower', e: 'e other', r: 'r all words present' };
const pct = (x, t) => `${((100 * x) / t).toFixed(1)}%`;
function report(name, list, k) {
  const miss = list.filter((r) => !r[k].complete);
  console.log(`\n${name}: ${list.length} questions, ${miss.length} missed @${BUDGET / 1000}k (${pct(miss.length, list.length)}), of which ${miss.filter((r) => r[k].entered).length} entered the answer session`);
  console.log('| cause | missed | entered | control (unrelated session) |');
  console.log('|---|---|---|---|');
  for (const c of ['c', 'd', 'a', 'b', 'e', 'r']) {
    const g = miss.filter((r) => r[k].cause.primary === c);
    console.log(`| ${LABEL[c]} | ${g.length} | ${g.filter((r) => r[k].entered).length} | ${miss.filter((r) => r[k].control === c).length} |`);
  }
  const any = (c) => miss.filter((r) => r[k].cause.missing.some((x) => x.rel === c)).length;
  console.log(`any missing word with relation: c ${any('c')} · d ${any('d')} · a ${any('a')} · b ${any('b')}`);
  const words = miss.flatMap((r) => r[k].cause.missing);
  const wc = (c) => words.filter((x) => x.rel === c).length;
  console.log(`missing words (${words.length}): c ${wc('c')} · d ${wc('d')} · a ${wc('a')} · b ${wc('b')} · e ${wc('e')}`);
}
report('Original wording (all answerable)', rows, 'A');
const kept = rows.filter((r) => r.kept);
report('Original wording (430 kept)', kept, 'A');
report('Paraphrase (430 kept)', kept, 'B');

// how the paraphrase replaced the evidence words of the original (pairwise, no evidence-wide noise)
for (const [name, list] of [['missed @8k', kept.filter((r) => !r.B.complete)], ['complete @8k', kept.filter((r) => r.B.complete)]]) {
  const words = list.flatMap((r) => r.B.replaced);
  const wc = (c) => words.filter((x) => x.rel === c).length;
  const q = (c) => list.filter((r) => r.B.replaced.some((x) => x.rel === c)).length;
  const prim = (c) => list.filter((r) => (['c', 'd', 'a', 'b', 'e'].find((k) => r.B.replaced.some((x) => x.rel === k)) ?? 'none') === c).length;
  console.log(`\nParaphrase ${name} (${list.length}): replaced evidence words ${words.length} — c ${wc('c')} · d ${wc('d')} · a ${wc('a')} · b ${wc('b')} · e ${wc('e')}`);
  console.log(`  questions with at least one: c ${q('c')} · d ${q('d')} · a ${q('a')} · b ${q('b')} · e ${q('e')} · no evidence word lost ${list.filter((r) => r.B.replaced.length === 0).length}`);
  console.log(`  first of c, d, a, b, e: c ${prim('c')} · d ${prim('d')} · a ${prim('a')} · b ${prim('b')} · e ${prim('e')} · none ${prim('none')}`);
}
