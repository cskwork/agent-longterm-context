// Minimal reader for the Princeton WordNet 3.0 database files (WNDB format), for bench scripts only.
// Not shipped and not used by src/. The data is not in this repository: pass the folder that holds
// index.noun, data.noun, noun.exc, ... (for example the nltk_data "wordnet" corpus, unzipped).
// WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved. (WordNet license: https://wordnet.princeton.edu/license-and-commercial-use)

import fs from 'node:fs';
import path from 'node:path';

const POS = { n: 'noun', v: 'verb', a: 'adj', r: 'adv' };
// morphy detachment rules (WordNet morph.c)
const RULES = {
  n: [['s', ''], ['ses', 's'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y']],
  v: [['s', ''], ['ies', 'y'], ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', '']],
  a: [['er', ''], ['est', ''], ['er', 'e'], ['est', 'e']],
  r: [],
};

export class WordNet {
  /** @param {string} dir */
  constructor(dir) {
    /** lemma → pos → synset ids ("n:01234567"), most frequent sense first */
    this.index = new Map();
    /** synset id → {words, ptrs: [sym, id][], pos} */
    this.synsets = new Map();
    /** pos → inflected → base[] */
    this.exc = { n: new Map(), v: new Map(), a: new Map(), r: new Map() };
    /** lemma → pos → tagged sense count (SemCor frequency of the lemma) */
    this.tagCount = new Map();
    for (const [p, name] of Object.entries(POS)) {
      for (const line of fs.readFileSync(path.join(dir, `index.${name}`), 'utf8').split('\n')) {
        if (!line || line.startsWith(' ')) continue;
        const f = line.trim().split(' ');
        const lemma = f[0];
        const pCnt = Number(f[3]);
        const senseCnt = Number(f[4 + pCnt]);
        const tagged = Number(f[5 + pCnt]);
        const offs = f.slice(6 + pCnt, 6 + pCnt + senseCnt).map((o) => `${p}:${o}`);
        if (!this.index.has(lemma)) this.index.set(lemma, {});
        this.index.get(lemma)[p] = offs;
        if (!this.tagCount.has(lemma)) this.tagCount.set(lemma, {});
        this.tagCount.get(lemma)[p] = tagged;
      }
      for (const line of fs.readFileSync(path.join(dir, `data.${name}`), 'utf8').split('\n')) {
        if (!line || line.startsWith(' ')) continue;
        const body = line.split(' | ')[0].trim().split(' ');
        const off = body[0];
        const ssType = body[2] === 's' ? 'a' : body[2];
        const wCnt = parseInt(body[3], 16);
        const words = [];
        let i = 4;
        for (let k = 0; k < wCnt; k++, i += 2) words.push(body[i].toLowerCase().replace(/\(.*\)$/, ''));
        const pCnt = Number(body[i]);
        i++;
        const ptrs = [];
        for (let k = 0; k < pCnt; k++, i += 4) {
          const tp = body[i + 2] === 's' ? 'a' : body[i + 2];
          ptrs.push([body[i], `${tp}:${body[i + 1]}`, body[i + 3]]);
        }
        this.synsets.set(`${ssType}:${off}`, { words, ptrs, pos: ssType });
      }
      for (const line of fs.readFileSync(path.join(dir, `${name}.exc`), 'utf8').split('\n')) {
        const f = line.trim().split(' ');
        if (f.length < 2) continue;
        this.exc[p].set(f[0], f.slice(1));
      }
    }
  }

  /** base forms of a word for one part of speech (WordNet morphy) @param {string} w @param {string} p */
  morphy(w, p) {
    const out = new Set();
    const has = (x) => this.index.get(x)?.[p];
    for (const b of this.exc[p].get(w) ?? []) if (has(b)) out.add(b);
    if (has(w)) out.add(w);
    for (const [suf, rep] of RULES[p]) {
      if (w.length > suf.length + 1 && w.endsWith(suf)) {
        const b = w.slice(0, -suf.length) + rep;
        if (has(b)) out.add(b);
      }
    }
    return [...out];
  }

  /** every (lemma, pos) a surface word can be @param {string} w */
  lemmas(w) {
    const out = [];
    for (const p of Object.keys(POS)) for (const l of this.morphy(w.toLowerCase(), p)) out.push([l, p]);
    return out;
  }

  /** synset ids of a surface word, optionally only the first `senses` senses per pos @param {string} w @param {number} [senses] */
  synsetsOf(w, senses = Infinity) {
    const out = [];
    for (const [l, p] of this.lemmas(w)) for (const id of (this.index.get(l)[p] ?? []).slice(0, senses)) out.push(id);
    return out;
  }

  /** ids reachable over pointer symbols, up to `depth` steps @param {string[]} ids @param {string[]} syms @param {number} depth */
  walk(ids, syms, depth) {
    const seen = new Set();
    let frontier = ids;
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const id of frontier) {
        for (const [s, t] of this.synsets.get(id)?.ptrs ?? []) {
          if (syms.includes(s) && !seen.has(t)) {
            seen.add(t);
            next.push(t);
          }
        }
      }
      frontier = next;
    }
    return [...seen];
  }

  /**
   * derivationally related word forms of a lemma (lexical '+' pointers whose source is this lemma)
   * @param {string} lemma @param {string} p
   */
  derivations(lemma, p) {
    const out = new Set();
    for (const id of this.index.get(lemma)?.[p] ?? []) {
      const ss = this.synsets.get(id);
      if (!ss) continue;
      for (const [sym, t, st] of ss.ptrs) {
        if (sym !== '+' || st === '0000') continue;
        const src = parseInt(st.slice(0, 2), 16);
        const tgt = parseInt(st.slice(2), 16);
        if (ss.words[src - 1] !== lemma) continue;
        const w = this.synsets.get(t)?.words[tgt - 1];
        if (w) out.add(w.replaceAll('_', ' '));
      }
    }
    return out;
  }

  /** lemma words of synsets @param {Iterable<string>} ids */
  words(ids) {
    const out = new Set();
    for (const id of ids) for (const w of this.synsets.get(id)?.words ?? []) out.add(w.replaceAll('_', ' '));
    return out;
  }
}
