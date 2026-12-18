#!/usr/bin/env node
// Korean predicate forms: does a search find a sentence when the query's verb has another ending? No LLM, no cost.
//
// probes.jsonl: 30 "ending" probes, where the query's predicate is written with another ending than in the target
// sentence ("배포하기" vs "배포했어요", "고치기" vs "고쳤습니다"), and 10 "same" probes, where the query words occur
// in the target as written (a control: these must not get worse). Each query also has one common noun that the
// 40 filler sentences (fillers.txt) share, so the predicate decides the ranking.
// Every probe sentence and every filler is its own session in one bank. The focus ledger's search (recall with
// passages, limit 10) runs per query; a probe is found @k when its sentence is among the first k events.
//
//   node bench/korean-forms/run.mjs [--root <checkout of another version>] [--out results.jsonl]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({ options: { root: { type: 'string', default: path.resolve(HERE, '../..') }, out: { type: 'string' } } });
const { Store } = await import(pathToFileURL(path.join(path.resolve(opt.root), 'src/store.mjs')).href);

const probes = fs.readFileSync(path.join(HERE, 'probes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const fillers = fs.readFileSync(path.join(HERE, 'fillers.txt'), 'utf8').split('\n').filter((l) => l.trim());
const store = new Store({ file: ':memory:', bank: 'ko', now: () => '2026-12-01T00:00:00.000Z' });
const texts = [...fillers, ...probes.map((p) => p.doc)];
const ids = store.importEvents(texts.map((text, i) => ({ ts: '2026-11-01T00:00:00.000Z', role: 'user', session: `s${i}`, text })));
const target = new Map(probes.map((p, i) => [p.id, ids[fillers.length + i]]));

const rows = [];
let ms = 0;
for (const p of probes) {
  const t0 = performance.now();
  const r = store.recall({ query: p.query, limit: 10, passages: true });
  ms += performance.now() - t0;
  const rank = r.events.findIndex((e) => e.id === target.get(p.id)) + 1;
  rows.push({ id: p.id, kind: p.kind, query: p.query, rank });
}
store.close();
if (opt.out) fs.writeFileSync(opt.out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
for (const kind of ['ending', 'same']) {
  const g = rows.filter((r) => r.kind === kind);
  const at = (k) => g.filter((r) => r.rank >= 1 && r.rank <= k).length;
  console.log(`${kind} (${g.length}): @1 ${at(1)} · @3 ${at(3)} · @10 ${at(10)}`);
}
console.log(`misses @3: ${rows.filter((r) => !(r.rank >= 1 && r.rank <= 3)).map((r) => `${r.id} "${r.query}" (${r.rank || '-'})`).join(', ') || 'none'}`);
console.log(`recall time: ${(ms / rows.length).toFixed(1)} ms per query (mean)`);
