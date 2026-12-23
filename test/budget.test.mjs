// 토큰 예산 자르기
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderRead, runTool } from '../src/tools.mjs';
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

test('context_state: project 와 작은 예산(100·120)도 오류 없이 예산 안 개수·확정/추론 구분을 낸다', (t) => {
  const ctx = toolCtx(t);
  const project = '/work/repo';
  const ops = [];
  for (let i = 0; i < 6; i++) ops.push(add(`결정 ${i}`, `내용 ${i}`, { project }));
  for (let i = 0; i < 3; i++) ops.push(add(`추론 ${i}`, `짐작 ${i}`, { kind: 'intent', certainty: 'inferred', project }));
  runTool('context_apply', { ops }, ctx);
  for (const budget of [100, 120]) {
    const r = runTool('context_state', { project, budget }, ctx);
    assert.ok(estimateTokens(r.text) <= budget, `budget ${budget}: ${estimateTokens(r.text)}\n${r.text}`);
    assert.match(r.text, /확정 6=따를 것/);
    assert.match(r.text, /추론 3=미확인/);
    assert.match(r.text, /생략/);
    assert.equal(r.data.items.length, 9, '데이터는 줄이지 않는다');
  }
  const r120 = runTool('context_state', { project, budget: 120 }, ctx).text;
  assert.match(r120, /^- #\d+ \[decision·확정\]/m, '120 에서는 확정 항목을 하나 이상 싣는다');
  const shown = (r120.match(/^- #/gm) ?? []).length;
  const omitted = [...r120.slice(r120.lastIndexOf('(예산')).matchAll(/(\d+)건/g)].reduce((n, m) => n + Number(m[1]), 0);
  assert.equal(shown + omitted, 9, `보인 줄 + 생략 수 = 전체 항목\n${r120}`);
});

test('context_state: 긴 뱅크·분기 이름과 큰 뱅크에서도 작은 예산은 예산 안, 큰 예산 글은 그대로', (t) => {
  const bank = `b${'x'.repeat(63)}`;
  const branch = `alt-${'y'.repeat(60)}`;
  const ctx = toolCtx(t, bank);
  const ops = [];
  for (let i = 0; i < 300; i++) ops.push(add(`결정 ${i}`, `내용 ${'나'.repeat(60)} ${i}`));
  for (let i = 0; i < 100; i++) ops.push(add(`추론 ${i}`, `짐작 ${i}`, { kind: 'intent', certainty: 'inferred' }));
  for (let i = 0; i < 20; i++) ops.push(add(`질문 ${i}`, `무엇 ${i}`, { kind: 'question', certainty: 'inferred' }));
  for (let start = 0; start < ops.length; start += 50) runTool('context_apply', { ops: ops.slice(start, start + 50) }, ctx);
  runTool('context_apply', { ops: [{ op: 'BRANCH', branch, reason: '대안' }] }, ctx);
  runTool('context_apply', { ops: [add('분기 결정', '분기 내용', { branch })] }, ctx);
  runTool('context_probe', { question: '아직 모르는 질문' }, ctx);
  for (const br of ['main', branch]) {
    for (const budget of [100, 101, 120, 137, 150, 200, 250, 400]) {
      const text = runTool('context_state', { branch: br, budget }, ctx).text;
      assert.ok(estimateTokens(text) <= budget, `${br} budget ${budget}: ${estimateTokens(text)}\n${text}`);
      assert.match(text, /확정/);
      assert.match(text, /추론/);
      assert.match(text, /생략/);
    }
  }
  const big = runTool('context_state', { budget: 50000 }, ctx).text;
  assert.ok(big.startsWith(`# 장기 맥락 상태 (bank=${bank}, branch=main)\n`), '큰 예산은 기본 머리말 그대로');
  assert.doesNotMatch(big, /생략/);
  assert.match(big, /활성 항목 420 \(확정 300, 추론 100, 질문 20\)/);
});

test('compose: 생략 안내가 길어도 예산을 넘지 않는다', () => {
  const sections = Array.from({ length: 5 }, (_, s) => ({ title: `## 아주 긴 섹션 제목 ${s} ${'가'.repeat(20)}`, lines: Array.from({ length: 30 }, (_, i) => `- ${s}.${i} ${'x'.repeat(40)}`), share: 1 }));
  for (const budget of [100, 150, 300, 1000]) {
    const r = compose({ header: ['# 머리'], sections, budget, footerHint: 'context_recall 로 찾을 것' });
    assert.ok(estimateTokens(r.text) <= budget, `budget ${budget}: ${estimateTokens(r.text)}`);
    assert.ok(r.usedTokens <= budget);
    assert.match(r.text, /생략/);
  }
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

test('context_read: 요청 원문의 공백·줄바꿈을 그대로 두고, 잘린 원문도 울타리를 닫는다', (t) => {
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

// 안내의 요청 원문 수는 본문에 없는 요청 원문 수와 같고, 적힌 id 와 '외 N건' 을 더하면 그 수가 된다.
function checkReadNote(text, ids, budget) {
  assert.ok(estimateTokens(text) <= budget, text);
  const shown = new Set([...text.matchAll(/^▶ ev#(\d+)/gm)].map((m) => Number(m[1])));
  const note = /요청 원문 (\d+)건(?:\(([^)]*)\))?/.exec(text);
  const missing = ids.filter((id) => !shown.has(id));
  assert.equal(note ? Number(note[1]) : 0, missing.length, text);
  const listed = note?.[2] ? [...note[2].matchAll(/ev#(\d+)/g)].map((m) => Number(m[1])) : [];
  const more = Number(/ 외 (\d+)건\)/.exec(text)?.[1] ?? 0);
  if (listed.length) assert.equal(listed.length + more, missing.length);
  assert.deepEqual(listed, missing.slice(0, listed.length));
  return { shown, listed };
}

test('context_read: 작은 예산을 여러 원문이 나누면 못 실은 요청 원문을 알리고, 자리가 남으면 id 를 적는다', (t) => {
  const ctx = toolCtx(t);
  const ids = Array.from({ length: 20 }, (_, i) =>
    runTool('context_log', { role: 'agent', text: `record ${i}\n  value = "  🌿"\n`.repeat(20) }, ctx).data.id);
  for (const budget of [120, 300, 1500]) {
    const { text } = runTool('context_read', { ids, around: 0, budget }, ctx);
    const { shown, listed } = checkReadNote(text, ids, budget);
    assert.ok(shown.size > 0);
    if (budget === 300) assert.ok(listed.length > 0, text);
    if (budget === 1500) assert.equal(shown.size, ids.length);
  }
});

test('context_read: 최소 예산에 요청 원문이 많아도 예산을 지키고 개수를 맞게 알린다', () => {
  const ids = Array.from({ length: 24 }, (_, i) => 4821000 + i * 7);
  const evs = ids.map((id) => ({ id, ts: '2026-12-01T00:00:00.000Z', role: 'user', session: 's', text: '짧은 질문', asked: true }));
  for (const budget of [100, 101, 120]) checkReadNote(renderRead(evs, budget), ids, budget);
});

test('context_recall: 머리말은 긴 질문·검색어를 줄이고 작은 예산에도 맞춘다. 짧은 질문은 그대로', (t) => {
  const ctx = toolCtx(t);
  ctx.store().log({ role: 'user', session: 'old', text: 'quartzite 결제 오류' });
  ctx.store().apply({ ops: [{ op: 'ADD', kind: 'fact', subject: 'quartzite 결제 오류', body: '시간대 변환이 원인', certainty: 'inferred' }] });
  const query = `quartzite ${Array.from({ length: 60 }, (_, i) => `낱말${i}`).join(' ')}`;
  const head = runTool('context_recall', { query }, ctx).text.split('\n')[0];
  assert.match(head, /^# 회상: "quartzite 낱말0 .*…" \(bank=b, 검색어 quartzite .*…\)$/);
  assert.ok(estimateTokens(head) < 200, `머리말 ${estimateTokens(head)}`);
  assert.match(runTool('context_recall', { query: 'quartzite 결제' }, ctx).text, /^# 회상: "quartzite 결제" \(bank=b, 검색어 quartzite 결제\)/);
  const short = (/** @type {number} */ budget) => runTool('context_recall', { query, budget }, ctx).text.split('\n')[0];
  assert.equal(short(100), '# 회상 (bank=b)');
  assert.equal(short(160), '# 회상 (bank=b)');
  assert.match(short(300), /^# 회상: "quartzite 낱말0 [^"]{1,12}…" \(bank=b, 검색어 quartzite [^)]{1,16}…\)$/);
});
