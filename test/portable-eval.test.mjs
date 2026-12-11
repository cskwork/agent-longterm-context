import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeOne, gradePredictions } from '../bench/portable/grade.mjs';
import { paired } from '../bench/portable/metrics.mjs';
import { sourceVerdict } from '../bench/portable/trace.mjs';

const trial = {
  id: 'q',
  inputHash: 'abc',
  positive: true,
  gold: 17,
  records: [{ pr: 17, paths: ['src/click/core.py'] }],
};
const correct = { id: 'q', inputHash: 'abc', answer: { pr: 17, path: 'src/click/core.py' } };

test('reader accuracy requires visible PR and path; abstention, missing and false claims have different verdicts', () => {
  assert.equal(gradeOne(trial, correct), 'correct');
  assert.equal(
    gradeOne(trial, { answer: { ...correct.answer, path: 'src/click/unrelated.py' } }),
    'wrong_path',
  );
  assert.equal(gradeOne({ ...trial, records: [] }, correct), 'unsupported');
  assert.equal(gradeOne({ ...trial, positive: false }, correct), 'false_claim');
  assert.equal(gradeOne({ ...trial, positive: false }, { answer: null }), 'correct_abstention');
  assert.equal(gradeOne(trial, undefined), 'missing');
  assert.equal(gradeOne(trial, { answer: 'null' }), 'malformed');
  assert.equal(gradeOne(trial, { status: 'reader_error' }), 'reader_error');
});

test('input binding and paired denominators reject stale, duplicate and unpaired observations', () => {
  assert.throws(() => gradePredictions([trial], [{ ...correct, inputHash: 'stale' }]), /different input/);
  assert.throws(() => gradePredictions([trial], [correct, correct]), /Duplicate prediction/);
  assert.throws(() => paired([{ id: 1 }], [], () => false), /Unpaired/);
  assert.equal(gradePredictions([trial], []).counts.supported.missing, 1);
});

test('an identical reply from another session or minute is a wrong source', () => {
  const original = { role: 'user', session: 'conversation:a', ts: '2025-10-01T00:00:00Z', text: 'Proceed' };
  assert.equal(sourceVerdict(original, [{ ...original }]), 'correct');
  assert.equal(sourceVerdict(original, [{ ...original, session: 'conversation:b' }]), 'wrong_source');
  assert.equal(sourceVerdict(original, [{ ...original, ts: '2025-10-01T00:01:00Z' }]), 'wrong_source');
  assert.equal(sourceVerdict(original, [original, original]), 'extra_sources');
  assert.equal(sourceVerdict(original, []), 'missing_source');
});
