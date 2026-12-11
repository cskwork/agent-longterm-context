import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { elements, haystackRows, lmeDate } from '../longmemeval/data.mjs';

export async function verifyDataset(file, expected) {
  const hash = createHash('sha256');
  for await (const block of fs.createReadStream(file)) hash.update(block);
  assert.equal(hash.digest('hex'), expected, 'Full dataset differs from the pinned LongMemEval-S revision');
}

export function* fullQuestions(file) {
  for (const q of elements(file)) {
    if (q.question_id.endsWith('_abs')) continue;
    const { rows, meta } = haystackRows(q);
    const gold = meta.flatMap((v, i) => (v.hasAnswer ? [i] : []));
    assert(gold.length, 'Answerable question lacks a gold turn: ' + q.question_id);
    yield {
      id: q.question_id,
      type: q.question_type,
      now: lmeDate(q.question_date),
      question: q.question,
      rows,
      gold,
    };
  }
}
