// 한국어·영어 검색, probe 검색, 시간 범위
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { likePattern, queryTerms, stripJosa } from '../src/search.mjs';
import { add, manualClock, memStore } from './helpers.mjs';
import { isMachinePrompt } from '../src/machine-prompts.mjs';
import { renderRecall } from '../src/tools.mjs';

test('기계 프롬프트 판별은 확인된 접두사만 인식한다', () => {
  assert.equal(isMachinePrompt(' \n<task-notification>done</task-notification> '), true);
  for (const text of ['설명: <task-notification>', '<task-notification-extra>', '<other-notification>', '']) {
    assert.equal(isMachinePrompt(text), false);
  }
});

test('recall: 저장된 알림은 순위·같은 세션 원장에서 빠지고 직접 읽기는 유지된다', (t) => {
  const s = memStore(t);
  const texts = [' \n<task-notification>smoker</task-notification>', '<task-notification>unrelated</task-notification>', '<task-notification>smoker</task-notification>', 'smoker advice'];
  s.importEvents(texts.map((text, i) => ({ text, role: i === 2 ? 'tool' : i === 3 ? 'agent' : 'user', session: i === 2 ? undefined : 'shared', ts: '2026-01-01T00:00:00.000Z' })));
  const r = s.recall({ query: 'smoker', limit: 1 });
  assert.deepEqual(r.events.map((e) => [e.id, e.rank]), [[4, 0]]);
  assert.deepEqual(r.sessions.map((g) => g.turns.map((e) => e.id)), [[4]]);
  assert.doesNotMatch(renderRecall(r, 'raw', 4000, s), /task-notification/);
  assert.deepEqual(s.read({ ids: [1, 2, 3], around: 0 }).map((e) => e.text), texts.slice(0, 3));
  assert.equal(s.recall({ query: 'unrelated' }).events.length, 0);
});

function seeded(t, clock) {
  const s = memStore(t, clock);
  s.log({ role: 'user', text: '토큰은 글자 수로 근사해서 센다. 정확한 토크나이저는 안 쓴다.' });
  s.log({ role: 'user', text: 'We decided the Token Budget defaults to 1500 for session start.' });
  s.log({ role: 'agent', text: '결제 방식은 카드만 지원하기로 했다' });
  s.apply({ ops: [add('저장소', 'SQLite를 쓰고 외부 의존성은 0으로 유지한다'), add('API 설계', 'API는 JSON-RPC 2.0 stdio 로 한다', { kind: 'constraint' })] });
  return s;
}

test('조사 떼기: 남는 글자가 2자 미만이면 떼지 않는다', () => {
  assert.equal(stripJosa('토큰은'), '토큰');
  assert.equal(stripJosa('sqlite를'), 'sqlite');
  assert.equal(stripJosa('의존성은'), '의존성');
  assert.equal(stripJosa('방식으로'), '방식');
  assert.equal(stripJosa('나이'), '나이');
  assert.equal(stripJosa('budget'), 'budget');
  assert.deepEqual(queryTerms('토큰은 어떻게 세나요?'), ['토큰', '어떻게', '세나']);
  assert.throws(() => queryTerms('  '), /비어 있음/);
  assert.throws(() => queryTerms('?!...'), /낱말이 없음/);
});

test('한국어: 원문과 질의에 다른 조사가 붙어도 찾는다 (2글자 → LIKE)', (t) => {
  const s = seeded(t);
  for (const q of ['토큰', '토큰은', '토큰을', '토큰이 뭐지']) {
    const r = s.recall({ query: q });
    assert.ok(r.events.some((e) => e.text.startsWith('토큰은')), `질의 ${q}`);
  }
});

test('한국어: 3글자 이상(trigram)과 조사 붙은 질의', (t) => {
  const s = seeded(t);
  assert.equal(s.recall({ query: '토크나이저는' }).events.length, 1);
  assert.equal(s.recall({ query: '의존성을' }).items[0].subject, '저장소');
  assert.equal(s.recall({ query: '결제 방식이' }).events[0].text, '결제 방식은 카드만 지원하기로 했다');
});

test('영어: 대소문자 무시, 부분 문자열, 한영 혼합 낱말', (t) => {
  const s = seeded(t);
  assert.equal(s.recall({ query: 'token budget' }).events[0].id, 2);
  assert.equal(s.recall({ query: 'BUDGET' }).events.length, 1);
  assert.equal(s.recall({ query: 'sqlite를' }).items[0].subject, '저장소');
  assert.equal(s.recall({ query: 'API는' }).items[0].kind, 'constraint');
  assert.equal(s.recall({ query: 'rpc' }).items.length, 1);
});

test('점수: 더 많은 검색어를 포함한 결과가 먼저, 없는 낱말은 결과 없음', (t) => {
  const s = seeded(t);
  const r = s.recall({ query: '토큰 근사 1500' });
  assert.equal(r.events[0].id, 1, '토큰·근사 둘 다 포함');
  assert.equal(r.events[0].score, 2);
  const none = s.recall({ query: '양자컴퓨터' });
  assert.equal(none.items.length + none.probes.length + none.events.length, 0);
});

test('기호는 검색어에서 빠지고, LIKE 패턴은 % _ \\ 를 이스케이프한다', (t) => {
  const s = memStore(t);
  s.log({ role: 'note', text: '진행률 50% 달성' });
  s.log({ role: 'note', text: '진행률 5x0 정도' });
  assert.deepEqual(queryTerms('50%'), ['50']);
  assert.deepEqual(s.recall({ query: '50%' }).events.map((e) => e.id), [1]);
  assert.throws(() => s.recall({ query: '%' }), /낱말이 없음/);
  assert.equal(likePattern('a%b_c\\d'), '%a\\%b\\_c\\\\d%');
});

test('상태 필터: status=active 는 대체된 과거 버전을 뺀다. all 은 현재 버전을 표시', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('배포', '금요일 배포')] });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: '목요일 배포', certainty: 'confirmed' }] });
  const all = s.recall({ query: '배포' });
  assert.deepEqual(all.items.map((i) => i.id), [2, 1], 'active 가 먼저');
  assert.deepEqual(all.items[1].heads, [2]);
  assert.deepEqual(s.recall({ query: '배포', status: 'active' }).items.map((i) => i.id), [2]);
});

test('시간 범위 since/until', (t) => {
  const clock = manualClock('2026-05-01T00:00:00.000Z');
  const s = memStore(t, clock);
  s.log({ role: 'user', text: '회의 메모 하나' });
  clock.set('2026-05-10T00:00:00.000Z');
  s.log({ role: 'user', text: '회의 메모 둘' });
  assert.deepEqual(s.recall({ query: '회의', since: '2026-05-05' }).events.map((e) => e.id), [2]);
  assert.deepEqual(s.recall({ query: '회의', until: '2026-05-05' }).events.map((e) => e.id), [1]);
  assert.throws(() => s.recall({ query: '회의', since: '어제' }), /시각으로 읽을 수 없음/);
  assert.throws(() => s.recall({ query: '회의', since: '2026-05-10', until: '2026-05-01' }), /늦음/);
});

test('probe: 실패 질문으로 검색하면 답이 있던 항목·원문을 가리킨다', (t) => {
  const s = seeded(t);
  // 상태만으로 "세션 시작 예산이 얼마?"에 답하지 못했고, 답은 ev#2 에 있었다
  const p = s.probe({ question: '세션 시작 때 싣는 예산은 몇 토큰?', note: '상태 항목에 기본값이 없었음', events: [2] });
  assert.equal(p.id, 1);
  const r = s.recall({ query: '시작 예산은' });
  assert.equal(r.probes.length, 1);
  assert.equal(r.probes[0].events[0].id, 2);
  // 답을 못 찾은 probe 는 상태에 "열린 probe"로 보이고, 연결하면 사라진다
  const open = s.probe({ question: '배포 승인권자는 누구?' });
  assert.deepEqual(s.state().openProbes.map((x) => x.id), [open.id]);
  s.probe({ id: open.id, items: [1] });
  assert.deepEqual(s.state().openProbes, []);
  assert.throws(() => s.probe({ id: open.id, items: [1] }), /이미 연결됨/);
  assert.throws(() => s.probe({ question: 'x', events: [999] }), /ev#999/);
  assert.throws(() => s.probe({ id: open.id, question: 'x', items: [2] }), /바꿀 수 없음/);
});

test('state recall favors a distinctive repository over incidental release vocabulary', (t) => {
  const store = memStore(t);
  store.apply({ ops: [
    add('cedar-sync', 'The approved channel is canary.'),
    ...['atlas', 'harbor', 'cairn', 'kite'].map(name =>
      add(name, 'Review the release report with the latest version, package checks and usage.')),
  ] });
  const { items } = store.recall({ query: 'cedar-sync latest release report package checks usage' });
  assert.equal(items[0].subject, 'cedar-sync');
  assert.ok(items[0].score < items[1].score, 'the public matched-term count retains its gate semantics');
});
