import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { add, alcCli, toolCtx } from './helpers.mjs';
import { estimateTokens } from '../src/tokens.mjs';

function fixture(t) {
  const ctx = toolCtx(t);
  const store = ctx.store();
  const config = path.join(ctx.home, 'config.json');
  const log = path.join(ctx.home, 'logs', 'auto-recall.jsonl');
  function run(prompt, recall = {}, ...flags) {
    fs.writeFileSync(config, JSON.stringify({ telemetry: true, recall: { continuation: false, ...recall } }));
    const r = alcCli(ctx.home, ['auto-recall', '--bank', 'b', '--prompt', prompt, ...flags]);
    assert.equal(r.code, 0, r.err);
    const record = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1));
    return { out: r.out, selected: record.selected_budget };
  }
  return { store, run, home: ctx.home, config };
}

test('synthetic prompts vs fixed 8000: identical evidence at each selected cap', (t) => {
  const { store, run } = fixture(t);
  for (const [prompt, count, expected] of [['violet', 1, 2000], ['cobalt', 5, 4000], ['bronze', 9, 6000], ['indigo', 18, 8000]]) {
    for (let i = 0; i < count; i++) {
      store.log({ role: 'user', session: prompt + i, text: prompt + ' proof' + i + ' ' + String.fromCharCode(0xac00 + i).repeat(480) });
    }
    const baseline = run(prompt, { ledger: 'session' }, '--budget', '8000');
    const adaptive = run(prompt, { ledger: 'session', adaptiveBudget: true, budget: 8000 });
    assert.match(baseline.out, /proof/);
    assert.equal(adaptive.out, baseline.out);
    t.diagnostic(`${prompt} fixed=8000 selected=${adaptive.selected} outputTokens=${estimateTokens(adaptive.out)} identical=true`);
    assert.equal(adaptive.selected, expected);
  }
});

test('state share overflow restores 8000 even when total fits 2000', (t) => {
  const { store, run } = fixture(t);
  store.apply({ ops: Array.from({ length: 7 }, (_, i) => add('quartz ' + i, '근'.repeat(170))) });
  store.log({ role: 'user', text: 'quartz evidence', session: 'prior' });
  const fixed = run('quartz');
  assert.equal(fixed.selected, undefined);
  assert.ok(estimateTokens(fixed.out) < 2000);
  const small = run('quartz', { adaptiveBudget: true }, '--budget', '2000');
  assert.equal(small.selected, 2000);
  assert.notEqual(small.out, fixed.out);
  assert.deepEqual(run('quartz', { adaptiveBudget: true }), { out: fixed.out, selected: 8000 });
});

test('explicit caps, character limit and boolean validation', (t) => {
  const { store, run, home, config } = fixture(t);
  store.log({ role: 'user', text: 'marble ' + 'abc '.repeat(200), session: 'old' });
  const opt = { adaptiveBudget: true };
  assert.equal(run('marble', opt, '--budget', '8000').selected, 8000);
  assert.equal(run('marble', { ...opt, budget: 1200 }).selected, 1200);
  const fixed = run('marble', { maxChars: 600 });
  assert.ok(fixed.out.length <= 600);
  assert.deepEqual(run('marble', { ...opt, maxChars: 600 }), { out: fixed.out, selected: 8000 });
  fs.writeFileSync(config, JSON.stringify({ recall: { adaptiveBudget: 'true' } }));
  assert.match(alcCli(home, ['auto-recall', '--prompt', 'marble']).err, /CONFIG.*adaptiveBudget/);
});

test('later prompts retain evidence, marker deduplication and explicit later budget', (t) => {
  const { store, run } = fixture(t);
  for (const text of ['saffron', 'topaz']) store.log({ role: 'user', text, session: text });
  function pair(session, adaptiveBudget, ...flags) {
    const recall = { adaptiveBudget, laterMinWeight: 0 };
    const args = ['--session', session, ...flags];
    assert.match(run('saffron', recall, ...args).out, /ev#/);
    const later = run('topaz', recall, ...args);
    assert.doesNotMatch(run('topaz', recall, ...args).out, /ev#/);
    return later;
  }
  const fixed = pair('fixed', false, '--later-budget', '8000');
  assert.match(fixed.out, /ev#/);
  assert.deepEqual(pair('adaptive', true), { out: fixed.out, selected: 2000 });
  assert.deepEqual(pair('explicit', true, '--later-budget', '8000'), { out: fixed.out, selected: 8000 });
  assert.doesNotMatch(pair('disabled', true, '--later-budget', '0').out, /ev#/);
});
