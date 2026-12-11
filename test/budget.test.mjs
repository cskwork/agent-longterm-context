// 토큰 예산 자르기
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTool } from '../src/tools.mjs';
import { compose, estimateTokens } from '../src/tokens.mjs';
import { add, toolCtx } from './helpers.mjs';

test('근사 토큰: ASCII 4글자 ≈ 1, 한글 1글자 ≈ 1', () => {
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('한글'), 2);
  assert.equal(estimateTokens('ab한'), 2);
  assert.equal(estimateTokens(''), 0);
});

test('compose: 예산을 넘지 않고, 넘친 줄 수를 생략 표시로 남긴다', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `- 항목 ${i} ${'가'.repeat(30)}`);
  const r = compose({ header: ['# 머리'], sections: [{ title: '## 목록', lines, share: 1 }], budget: 300, footerHint: '더 보려면 검색' });
  assert.ok(r.usedTokens <= 300, `사용 ${r.usedTokens}`);
  assert.ok(estimateTokens(r.text) <= 300);
  assert.ok(r.omitted > 0);
  assert.match(r.text, /생략: 목록 \d+건/);
  assert.ok(r.text.includes('- 항목 0 '), '우선순위가 높은(앞) 줄부터 싣는다');
});

test('compose: 뒤 섹션도 몫을 받는다 (앞 섹션이 예산을 다 먹지 않음)', () => {
  const many = Array.from({ length: 200 }, (_, i) => `- a${i} ${'x'.repeat(80)}`);
  const r = compose({ header: ['#'], sections: [{ title: '## A', lines: many, share: 1 }, { title: '## B', lines: ['- 원문 한 줄'], share: 1 }], budget: 400, footerHint: '' });
  assert.ok(r.text.includes('- 원문 한 줄'));
});

test('context_state: 예산이 작으면 확정 항목부터 싣고 나머지는 생략 표시', (t) => {
  const ctx = toolCtx(t);
  const ops = [];
  for (let i = 0; i < 40; i++) ops.push(add(`결정 ${i}`, `내용 ${'나'.repeat(40)} ${i}`));
  for (let i = 0; i < 10; i++) ops.push(add(`추론 ${i}`, `짐작 ${i}`, { kind: 'intent', certainty: 'inferred' }));
  runTool('context_apply', { ops }, ctx);
  const small = runTool('context_state', { budget: 400 }, ctx).text;
  const big = runTool('context_state', { budget: 20000 }, ctx).text;
  assert.ok(estimateTokens(small) <= 400, `small ${estimateTokens(small)}`);
  assert.match(small, /생략/);
  assert.match(small, /## 확정/);
  assert.doesNotMatch(big, /생략/);
  assert.equal((big.match(/^- #/gm) ?? []).length, 50);
  assert.throws(() => runTool('context_state', { budget: 10 }, ctx), /budget|100 이상/);
});

test('context_recall: 예산 안에서 항목·원문을 모두 싣는다', (t) => {
  const ctx = toolCtx(t);
  for (let i = 0; i < 30; i++) runTool('context_log', { role: 'user', text: `배포 일정 논의 ${i}: ${'다'.repeat(100)}` }, ctx);
  runTool('context_apply', { ops: [add('배포', '목요일 배포')] }, ctx);
  const text = runTool('context_recall', { query: '배포', budget: 500, limit: 30 }, ctx).text;
  assert.ok(estimateTokens(text) <= 500, `${estimateTokens(text)}`);
  assert.match(text, /## 상태 항목/);
  assert.match(text, /## 원문/);
  assert.match(text, /개만 표시함\(예산\)\. 미표시 \d+개/, '못 실은 원문은 숨기지 않고 적는다');
});

test('context_recall diagnostics(#9): 글은 그대로 두고 표시·미표시 세션과 쓴 토큰을 data 에 담는다', (t) => {
  const ctx = toolCtx(t);
  for (let i = 0; i < 30; i++) runTool('context_log', { role: 'user', text: `배포 일정 논의 ${i}: ${'다'.repeat(100)}`, session: `s${i}` }, ctx);
  const r = runTool('context_recall', { query: '배포', budget: 500, limit: 30 }, ctx);
  const d = r.data.diagnostics;
  assert.equal(d.sessions, 30);
  assert.equal(d.shownSessions + d.omittedSessions, 30);
  assert.ok(d.omittedSessions > 0);
  assert.equal(d.usedTokens, estimateTokens(r.text));
  assert.equal(d.budget, 500);
  assert.doesNotMatch(r.text, /diagnostics|seedHits/);
});

test('context_recall queries·skip_sessions: 묶음으로 넓히고 본 세션을 빼며, 뺀 수는 diagnostics 에도 담는다', (t) => {
  const ctx = toolCtx(t);
  runTool('context_log', { role: 'user', text: 'I adopted a puppy named Biscuit', session: 'a' }, ctx);
  runTool('context_log', { role: 'user', text: 'The vet said my dog needs a dental cleaning', session: 'b' }, ctx);
  const one = runTool('context_recall', { query: 'puppy' }, ctx);
  assert.doesNotMatch(one.text, /dental/);
  assert.equal(one.data.diagnostics.skippedSessions, 0);
  const r = runTool('context_recall', { query: 'puppy', queries: ['dog vet'], skip_sessions: ['a'] }, ctx);
  assert.match(r.text, /▶ ev#2 user: The vet said my dog/);
  assert.doesNotMatch(r.text, /Biscuit/);
  assert.match(r.text, /이미 본 세션 1개는 뺐다/);
  assert.equal(r.data.diagnostics.skippedSessions, 1);
  assert.throws(() => runTool('context_recall', { query: 'puppy', queries: Array(7).fill('dog') }, ctx), /최대 6개/);
});

test('context_read preserves significant whitespace and keeps clipped text inside a closed fence', (t) => {
  const ctx = toolCtx(t);
  const source = ['viewer:', '\tname: "blue  green"', '', '\x60\x60\x60', '~~~', '  레이블 😀', ''].join('\n');
  const { data: entry } = runTool('context_log', { role: 'agent', text: source }, ctx);
  const { text } = runTool('context_read', { ids: [entry.id], around: 0 }, ctx);
  assert.ok(text.includes('\n\x60\x60\x60\x60\n' + source + '\n\x60\x60\x60\x60'));

  const long = source + '  메모 😀\n'.repeat(150);
  const { data: longer } = runTool('context_log', { role: 'agent', text: long }, ctx);
  const { text: clipped } = runTool('context_read', { ids: [longer.id], budget: 180, around: 0 }, ctx);
  assert.ok(estimateTokens(clipped) <= 180);
  assert.match(clipped, /\n\x60{4}\n… \[\d+자 중 일부\]$/);
});

test('context_read reports unshown requests when many IDs share a small budget', (t) => {
  const ctx = toolCtx(t);
  const ids = Array.from({ length: 20 }, (_, i) =>
    runTool('context_log', { role: 'agent', text: `record ${i}\n  value = "  🌿"\n`.repeat(20) }, ctx).data.id);
  const { text } = runTool('context_read', { ids, around: 0, budget: 120 }, ctx);
  assert.ok(estimateTokens(text) <= 120);
  assert.match(text, /생략: 요청 원문 [1-9]\d*건/);
});
