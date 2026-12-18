#!/usr/bin/env node
// Builds src/data/en-lexicon.txt, the small English synonym table used to widen recall queries (see src/lexicon.mjs).
// Source: Princeton WordNet 3.0 database files (not in this repository; pass their folder, for example the nltk_data
// "wordnet" corpus, unzipped). WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved. The WordNet
// license allows copying and redistribution with its notice; the notice is written at the top of the output file.
//
// Rules (fixed in bench/longmemeval/paraphrase-fixes.md before the measurement):
//   headword   one lowercase word of letters, 3+ letters, not a search stopword, tagged at least once in SemCor
//              (WordNet's sense-frequency counts), i.e. a word people actually use
//   synonyms   the other words of the headword's MOST FREQUENT sense, per part of speech (noun, verb, adjective) that is
//              itself tagged at least once in SemCor (so the verb "cat" does not lead to "whip");
//              a synonym counts only if that sense is also among its own 3 most frequent senses
//              (so "receive" does not lead to "have"), and only single words of letters, 3+ letters
//   --related  also the most frequent sense's direct hypernyms (one step up) and, when it has at most 8, its direct
//              hyponyms (one step down), with the same frequent-sense test ("sibling" → "brother", "sister")
//   skipped    a headword that is a plural of another noun lemma ("shoes"): the recall side looks up the base form
//   cap        at most 6 words per headword, in the order found
//
//   node tools/build-en-lexicon.mjs --wordnet <dir> [--related] [--out src/data/en-lexicon.txt]

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { STOPWORDS } from '../src/search.mjs';
import { WordNet } from '../bench/longmemeval/wordnet.mjs';

const { values: opt } = parseArgs({ options: { wordnet: { type: 'string' }, related: { type: 'boolean', default: false }, out: { type: 'string', default: 'src/data/en-lexicon.txt' } } });
if (!opt.wordnet) throw new Error('--wordnet <dir> is required');
const wn = new WordNet(opt.wordnet);
const CAP = 6;
const SENSES = 3;
const word = (/** @type {string} */ w) => /^[a-z]{3,}$/.test(w) && !STOPWORDS.has(w);
const frequent = (/** @type {string} */ w, /** @type {string} */ id) => wn.synsetsOf(w, SENSES).includes(id);

const lines = [];
for (const [lemma, byPos] of [...wn.index].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  if (!word(lemma)) continue;
  // an inflected form that WordNet also lists as a lemma ("shoes" = "situation") is looked up through its base form instead
  if (wn.morphy(lemma, 'n').some((b) => b !== lemma)) continue;
  const tagged = Object.values(wn.tagCount.get(lemma) ?? {}).reduce((a, b) => a + b, 0);
  if (tagged < 1) continue;
  const out = [];
  const add = (/** @type {string} */ w, /** @type {string} */ id) => {
    if (out.length < CAP && w !== lemma && word(w) && !out.includes(w) && frequent(w, id)) out.push(w);
  };
  for (const p of ['n', 'v', 'a']) {
    const first = byPos[p]?.[0];
    if (!first || !(wn.tagCount.get(lemma)?.[p] >= 1)) continue;
    for (const w of wn.synsets.get(first)?.words ?? []) add(w, first);
    if (opt.related) {
      for (const id of wn.walk([first], ['@'], 1)) for (const w of wn.synsets.get(id)?.words ?? []) add(w, id);
      const down = wn.walk([first], ['~'], 1);
      if (down.length <= 8) for (const id of down) for (const w of wn.synsets.get(id)?.words ?? []) add(w, id);
    }
  }
  if (out.length) lines.push(`${lemma} ${out.join(' ')}`);
}
const head = `# English synonym table for agent-longterm-context recall (${opt.related ? 'synonyms + one step broader/narrower' : 'synonyms'}), built by tools/build-en-lexicon.mjs.
# Derived from WordNet 3.0. WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved.
# THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED. BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF MERCHANTABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.
# License: https://wordnet.princeton.edu/license-and-commercial-use
# Format: one line per headword: "<headword> <related word> ...".
`;
fs.writeFileSync(opt.out, head + lines.join('\n') + '\n');
console.log(`${lines.length} headwords, ${lines.reduce((n, l) => n + l.split(' ').length - 1, 0)} related words, ${fs.statSync(opt.out).size} bytes → ${opt.out}`);
