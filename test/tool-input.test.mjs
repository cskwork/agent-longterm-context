// 도구 입력을 너그럽게 받기: 의도가 분명한데 형식만 어긋난 입력은 맞게 바꾸고, 제한은 그대로 지킨다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeReadInput, normalizeRecallInput, runTool, toolList } from '../src/tools.mjs';
import { toolCtx } from './helpers.mjs';

function seed(t) {
  const ctx = toolCtx(t);
  const ids = [
    runTool('context_log', { role: 'user', text: '주문 화면의 숫자 키패드에서 삭제 키가 안 눌린다', session: 's1' }, ctx).data.id,
    runTool('context_log', { role: 'agent', text: '키패드 삭제 키의 터치 영역을 넓혔다', session: 's1' }, ctx).data.id,
    runTool('context_log', { role: 'user', text: '디자인 시안의 버튼 색을 바꿔 달라', session: 's2' }, ctx).data.id,
  ];
  return { ctx, ids };
}

test('context_recall: queries 원소가 배열이면 공백으로 이은 문자열 하나로 받는다', (t) => {
  const { ctx } = seed(t);
  const nested = runTool('context_recall', { query: '키패드 삭제 키 확인', queries: [['키패드', '숫자', 'T-100'], ['삭제 키', '터치 영역']] }, ctx);
  const flat = runTool('context_recall', { query: '키패드 삭제 키 확인', queries: ['키패드 숫자 T-100', '삭제 키 터치 영역'] }, ctx);
  assert.equal(nested.text, flat.text);
  assert.match(nested.text, /삭제 키/);
  assert.deepEqual(normalizeRecallInput({ query: 'x', queries: [['a', ['b']], 'c', [1, 'd']] }).queries, ['a b', 'c', '1 d']);
});

test('context_recall: JSON 배열을 담은 문자열과 단일 문자열도 받는다', (t) => {
  const { ctx } = seed(t);
  const flat = runTool('context_recall', { query: '키패드 삭제 키 확인', queries: ['키패드 숫자 T-100', '삭제 키 터치 영역'] }, ctx);
  const asJson = runTool('context_recall', { query: '키패드 삭제 키 확인', queries: JSON.stringify([['키패드', '숫자', 'T-100'], ['삭제 키', '터치 영역']]) }, ctx);
  assert.equal(asJson.text, flat.text);
  assert.deepEqual(normalizeRecallInput({ query: 'x', queries: '["a b", "c"]' }).queries, ['a b', 'c']);
  assert.deepEqual(normalizeRecallInput({ query: 'x', queries: '강아지 반려견' }).queries, ['강아지 반려견']);
  assert.deepEqual(normalizeRecallInput({ query: 'x', queries: '[깨진 JSON' }).queries, ['[깨진 JSON']);
  assert.equal('queries' in normalizeRecallInput({ query: 'x', queries: null }), false);
  runTool('context_recall', { query: '키패드', queries: '터치 영역' }, ctx);
});

test('context_recall: 바꾼 뒤에도 개수·길이 제한은 지킨다', (t) => {
  const { ctx } = seed(t);
  assert.throws(() => runTool('context_recall', { query: '키패드', queries: Array.from({ length: 7 }, () => ['개']) }, ctx), /INVALID_INPUT|최대 6개/);
  assert.throws(() => runTool('context_recall', { query: '키패드', queries: JSON.stringify(Array(7).fill('개')) }, ctx), /최대 6개/);
  assert.throws(() => runTool('context_recall', { query: '키패드', queries: [Array(80).fill('낱말')] }, ctx), /최대 200자/);
  assert.throws(() => runTool('context_recall', { query: '키패드', queries: [[]] }, ctx), /최소 1자/);
  assert.throws(() => runTool('context_recall', { query: '키패드', queries: [{ a: 1 }] }, ctx), /string 이어야 함/);
});

test('context_read: ids 가 없으면 context_recall 로 먼저 찾으라고 알려 준다', (t) => {
  const { ctx } = seed(t);
  assert.throws(() => runTool('context_read', {}, ctx), (e) => {
    assert.equal(e.code, 'INVALID_INPUT');
    assert.match(e.message, /먼저 context_recall 로 찾은 뒤/);
    assert.match(e.message, /"ids": \[123\]/);
    return true;
  });
  assert.throws(() => runTool('context_read', { ids: [] }, ctx), /먼저 context_recall/);
});

test('context_read: id 단수 정수, "#123"·"ev#123" 문자열, 쉼표로 이은 문자열도 받는다', (t) => {
  const { ctx, ids } = seed(t);
  const [a, b] = ids;
  const base = runTool('context_read', { ids: [a], around: 0 }, ctx);
  assert.equal(runTool('context_read', { id: a, around: 0 }, ctx).text, base.text);
  assert.equal(runTool('context_read', { ids: `#${a}`, around: 0 }, ctx).text, base.text);
  assert.equal(runTool('context_read', { ids: [`ev#${a}`], around: 0 }, ctx).text, base.text);
  assert.equal(runTool('context_read', { ids: a, around: 0 }, ctx).text, base.text);
  const two = runTool('context_read', { ids: [a, b], around: 0 }, ctx).text;
  assert.equal(runTool('context_read', { ids: `${a}, #${b}`, around: 0 }, ctx).text, two);
  assert.equal(runTool('context_read', { ids: JSON.stringify([a, b]), around: 0 }, ctx).text, two);
  assert.deepEqual(normalizeReadInput({ id: 5, ids: [5, '#6'] }).ids, [5, 6]);
});

test('context_read: 알아볼 수 없는 id 와 개수 초과는 여전히 거절한다', (t) => {
  const { ctx } = seed(t);
  assert.throws(() => runTool('context_read', { ids: ['abc'] }, ctx), /integer 이어야 함/);
  assert.throws(() => runTool('context_read', { ids: [0] }, ctx), /1 이상/);
  assert.throws(() => runTool('context_read', { ids: Array.from({ length: 21 }, (_, i) => i + 1) }, ctx), /최대 20개/);
});

test('도구 설명과 스키마에 올바른 입력 예시가 있다', () => {
  const tools = Object.fromEntries(toolList().map((x) => [x.name, x]));
  assert.match(tools.context_recall.inputSchema.properties.queries.description, /Correct example: \["dog puppy pet"/);
  assert.match(tools.context_read.description, /Search with context_recall first/);
  assert.match(tools.context_read.description, /\{"ids": \[123, 130\]\}/);
  assert.equal(tools.context_read.inputSchema.properties.id.type, 'integer');
});

test('도구 정의는 영어이고 모든 입력 속성에 설명이 있다', () => {
  for (const t of toolList()) {
    assert.doesNotMatch(t.title, /[가-힣]/, `${t.name} title`);
    // 한국어 예시(조사 검색, 원장 머리줄의 "세션")만 허용한다
    const desc = t.description.replace(/토큰은|토큰을/g, '');
    assert.doesNotMatch(desc, /[가-힣]/, `${t.name} description`);
    for (const [k, p] of Object.entries(t.inputSchema.properties)) {
      if (k === 'ops') continue;
      assert.ok(typeof p.description === 'string' && p.description.length > 0, `${t.name}.${k} description`);
      assert.doesNotMatch(p.description.replace(/"세션"/g, ''), /[가-힣]/, `${t.name}.${k} description`);
    }
  }
});
