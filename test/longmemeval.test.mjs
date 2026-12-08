import assert from 'node:assert/strict';
import { test } from 'node:test';
import { haystackRows } from '../bench/longmemeval/data.mjs';
import { renderRecall, runTool } from '../src/tools.mjs';
import { toolCtx } from './helpers.mjs';

test('LongMemEval hides dataset session IDs in the initial ledger and follow-up tools', (t) => {
  const question = {
    haystack_dates: Array(3).fill('2023/05/20 (Sat) 02:21'),
    haystack_session_ids: ['answer_trip_abs_1', 'distractor_trip', 'answer_trip_abs_1'],
    haystack_sessions: [
      [
        { role: 'user', content: 'I planned a trip to Kyoto.', has_answer: true },
        { role: 'assistant', content: 'Your Kyoto trip is in July.' },
      ],
      [{ role: 'user', content: 'The Berlin trip is in June.' }],
      [{ role: 'user', content: 'The Kyoto trip starts Monday.' }],
    ],
  };
  const { rows, meta } = haystackRows(question);
  assert.deepEqual(rows.map((r) => r.session), ['S000001', 'S000001', 'S000002', 'S000001']);
  assert.deepEqual(meta.filter((m) => m.hasAnswer).map((m) => m.session), ['answer_trip_abs_1']);
  const renamed = { ...question, haystack_session_ids: ['source-a', 'source-b', 'source-a'] };
  assert.deepEqual(haystackRows(renamed).rows, rows);

  const ctx = toolCtx(t);
  const store = ctx.store();
  const ids = store.importEvents(rows);
  const query = 'trip';
  const ledger = renderRecall(store.recall({ query, limit: 50 }), 'raw', 16000, store);
  const recall = runTool('context_recall', { query }, ctx).text;
  const read = runTool('context_read', { ids, around: 0 }, ctx).text;
  for (const text of [ledger, recall, read]) {
    assert.match(text, /S000001/);
    assert.match(text, /S000002/);
    assert.doesNotMatch(text, /answer_trip_abs_1|distractor_trip/);
  }
});
