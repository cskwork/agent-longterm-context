// Optional maintainer step. The evaluator itself uses the frozen, compressed subset.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { elements, haystackRows, lmeDate } from '../../longmemeval/data.mjs';

const file = process.argv[2];
if (!file) throw Error('Provide longmemeval_s_cleaned.json from the pinned dataset revision.');
const hash = createHash('sha256');
for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
assert.equal(hash.digest('hex'), 'd6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442');
const grouped = new Map();
for (const q of elements(file)) {
  if (q.question_id.endsWith('_abs')) continue;
  const key = createHash('sha256')
    .update('portable-lme-v1/' + q.question_id)
    .digest('hex');
  if (!grouped.has(q.question_type)) grouped.set(q.question_type, []);
  grouped.get(q.question_type).push({ id: q.question_id, key });
}
const ids = new Set();
for (const list of grouped.values()) {
  list.sort((a, b) => (a.key < b.key ? -1 : 1));
  list.slice(0, 8).forEach((q) => ids.add(q.id));
}
assert.equal(ids.size, 48);
const cases = [];
for (const q of elements(file)) {
  if (!ids.has(q.question_id)) continue;
  const { rows, meta } = haystackRows(q);
  const gold = meta.flatMap((r, i) => (r.hasAnswer ? [i] : []));
  assert(gold.length > 0);
  cases.push({
    id: q.question_id,
    type: q.question_type,
    question: q.question,
    now: lmeDate(q.question_date),
    rows,
    gold,
  });
}
cases.sort((a, b) => (a.id < b.id ? -1 : 1));
const bytes = Buffer.from(cases.map((c) => JSON.stringify(c)).join('\n') + '\n');
fs.writeFileSync(new URL('../fixtures/longmemeval.jsonl.gz', import.meta.url), gzipSync(bytes, { level: 9 }));
console.log(
  cases.length,
  'questions;',
  bytes.length,
  'logical bytes;',
  createHash('sha256').update(bytes).digest('hex'),
);
