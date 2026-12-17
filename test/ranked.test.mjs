// 순위 검색(스키마 2), 가져오기, 원문 펼쳐 보기, 스키마 1 → 2 이전
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from '../src/sqlite.mjs';
import { rankTerms, rrf } from '../src/search.mjs';
import { MAX_SEARCH_TERMS, Store } from '../src/store.mjs';
import { packFocus } from '../src/ledger.mjs';
import { memStore, tmpHome } from './helpers.mjs';

test('rankTerms: 질문 문장 그대로, 불용어·한 글자 제외, 조사 떼기, 개수 제한 없음', () => {
  assert.deepEqual(rankTerms('How many days ago did I buy a smoker?'), ['days', 'buy', 'smoker']);
  assert.deepEqual(rankTerms('토큰은 어떻게 세나요?'), ['토큰', '세나'], '어떻게: 한국어 불용어(이슈 #18)');
  const long = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron';
  assert.equal(rankTerms(long).length, 15, 'v0.1 의 12개 제한이 없다');
  assert.deepEqual(rankTerms('what is the'), []);
  assert.throws(() => rankTerms('  '), /비어 있음/);
});

test('rrf: 두 목록에서 모두 앞선 항목이 이긴다', () => {
  const s = rrf([[1, 2, 3], [2, 1, 3]]);
  assert.equal(s.get(1), s.get(2));
  assert.ok(s.get(1) > s.get(3));
});

test('search: 드문 낱말이 흔한 낱말보다 중요하다 (bm25)', (t) => {
  const s = memStore(t);
  for (let i = 0; i < 20; i++) s.log({ role: 'user', text: `I bought groceries again, round ${i}` });
  s.log({ role: 'user', text: 'I bought a smoker for grilling ribs' });
  const r = s.search({ query: 'When did I buy the smoker?' });
  assert.equal(r.events[0].text, 'I bought a smoker for grilling ribs');
});

test('search: 영어 어간이 달라도 찾는다 (porter)', (t) => {
  const s = memStore(t);
  s.log({ role: 'user', text: 'I tried three new cuisines this spring' });
  s.log({ role: 'user', text: 'Unrelated message about the weather' });
  const r = s.search({ query: 'which cuisine did I try?' });
  assert.equal(r.events[0].text, 'I tried three new cuisines this spring');
  assert.equal(r.events.length, 1);
});

test('search: 한글·영어가 섞인 질의에서도 검색어를 더 많이 포함한 원문이 앞', (t) => {
  const s = memStore(t);
  s.log({ role: 'user', text: '토큰은 글자 수로 근사해서 센다' });
  s.log({ role: 'user', text: 'budget 1500' });
  const r = s.search({ query: '토큰 근사 1500' });
  assert.equal(r.events[0].text, '토큰은 글자 수로 근사해서 센다');
  assert.equal(r.events[0].score, 2);
});

test('importEvents: 원래 시각으로 한 번에 넣고, 하나라도 잘못되면 전부 되돌린다', (t) => {
  const s = memStore(t);
  const ids = s.importEvents([
    { ts: '2023-05-20T02:21:00Z', role: 'user', session: 's1', text: 'first' },
    { ts: '2023-05-21T09:00:00Z', role: 'agent', session: 's1', text: 'second' },
  ]);
  assert.equal(ids.length, 2);
  assert.equal(s.event(ids[0]).ts, '2023-05-20T02:21:00.000Z');
  assert.throws(() => s.importEvents([{ ts: '2023-05-22T00:00:00Z', role: 'user', text: 'ok' }, { role: 'user', text: 'no ts' }]), /ts 가 없음/);
  assert.equal(s.stats().events, 2, '실패한 가져오기는 아무것도 남기지 않는다');
  assert.equal(s.search({ query: 'second' }).events[0].id, ids[1], '가져온 원문도 낱말 색인에 들어간다');
});

test('read: 원문 전문과 같은 세션의 앞뒤 발화를 시간 순으로', (t) => {
  const s = memStore(t);
  const ids = s.importEvents([
    { ts: '2023-01-01T00:00:00Z', role: 'user', session: 'a', text: 'a1' },
    { ts: '2023-01-01T00:00:00Z', role: 'agent', session: 'a', text: 'a2' },
    { ts: '2023-01-02T00:00:00Z', role: 'user', session: 'b', text: 'b1' },
    { ts: '2023-01-01T00:00:00Z', role: 'user', session: 'a', text: 'a3' },
  ]);
  const r = s.read({ ids: [ids[1]], around: 1 });
  assert.deepEqual(r.map((e) => e.text), ['a1', 'a2', 'a3'], '다른 세션(b1)은 건너뛴다');
  assert.deepEqual(r.map((e) => e.asked), [false, true, false]);
  assert.deepEqual(s.read({ ids: [ids[2]], around: 0 }).map((e) => e.text), ['b1']);
  assert.throws(() => s.read({ ids: [] }), /ids/);
  assert.throws(() => s.read({ ids: [999] }), /없음/);
});

test('스키마 1 뱅크를 열면 낱말 색인을 만들고 기존 원문을 채운다', (t) => {
  const file = path.join(tmpHome(t), 'v1.sqlite');
  const v2 = new Store({ file, bank: 'v1' });
  v2.log({ role: 'user', text: 'legacy smoker note' });
  v2.close();
  // 스키마 1 상태로 되돌린다: 낱말 색인·세션 색인 없음, user_version 1
  const raw = new DatabaseSync(file);
  raw.exec('DROP TABLE events_words; DROP INDEX events_session; DROP TABLE passage_literals; DROP TABLE passage_occurrences; DROP TABLE passages; DROP TABLE pass_words; DROP TABLE pass_ko; PRAGMA user_version = 1;');
  raw.close();
  const reopened = new Store({ file, bank: 'v1' });
  try {
    assert.equal(reopened.search({ query: 'smoker' }).events[0].text, 'legacy smoker note');
    assert.equal(/** @type {any} */ (reopened.db.prepare('PRAGMA user_version').get()).user_version, 4);
    assert.equal(reopened.searchPassages({ query: 'smoker' }).events[0].text, 'legacy smoker note');
  } finally {
    reopened.close(); // Windows 는 열린 파일을 못 지우므로 임시 폴더 정리 전에 닫는다
  }
});

test('search·recall: 긴 붙여넣기는 앞쪽 MAX_SEARCH_TERMS 개 검색어만 쓴다', (t) => {
  const s = memStore(t);
  s.importEvents([{ ts: '2023-05-20T00:00:00Z', role: 'user', text: '낱말1 캐시 만료 정책' }]);
  const long = Array.from({ length: MAX_SEARCH_TERMS + 40 }, (_, i) => `낱말${i + 1}`).join(' ');
  assert.equal(s.search({ query: long }).terms.length, MAX_SEARCH_TERMS);
  assert.equal(s.recall({ query: long }).terms.length, MAX_SEARCH_TERMS);
  assert.equal(s.search({ query: long }).events[0]?.text, '낱말1 캐시 만료 정책', '앞쪽 검색어로는 여전히 찾는다');
});

test('스키마 2 뱅크를 열면 패시지 색인을 만들고, 도구 줄·기계 프롬프트는 빼며, 반복 단락은 최신 1건만 남긴다', (t) => {
  const file = path.join(tmpHome(t), 'v2.sqlite');
  const s0 = new Store({ file, bank: 'v2' });
  const para = (n) => `## 배포 절차\n${'캐시 만료 시간은 600초로 정한다. '.repeat(40)}\n실행 토큰 0123abcd${n}ef 와 시각 2026-12-0${n}T00:00:00Z`;
  s0.importEvents([
    { ts: '2026-12-01T00:00:00Z', role: 'user', text: para(1), session: 'a' },
    { ts: '2026-12-03T00:00:00Z', role: 'user', text: para(3), session: 'b' },
    { ts: '2026-12-02T00:00:00Z', role: 'tool', text: 'Bash 캐시 만료 확인', session: 'a' },
    { ts: '2026-12-02T00:00:01Z', role: 'agent', text: '만료는 600초로 바꿨습니다.', session: 'a' },
  ]);
  s0.close();
  const raw = new DatabaseSync(file);
  raw.exec('DROP TABLE passage_literals; DROP TABLE passage_occurrences; DROP TABLE passages; DROP TABLE pass_words; DROP TABLE pass_ko; PRAGMA user_version = 2;');
  raw.close();
  const s = new Store({ file, bank: 'v2' });
  t.after(() => s.close());
  const rows = /** @type {any[]} */ (s.db.prepare('SELECT event_id, role, dup_count FROM passages ORDER BY id').all());
  assert.ok(rows.every((r) => r.role !== 'tool'), '도구 줄은 색인하지 않는다');
  const dup = rows.find((r) => r.dup_count === 2);
  assert.equal(s.event(dup.event_id).session, 'b', '반복 단락은 늦은 원문(세션 b)이 남는다');
  const hit = s.searchPassages({ query: '만료 600초' }).events;
  assert.ok(hit.some((e) => e.role === 'agent'));
});

test('recall passages + 원장 focus: 사용자 적중 뒤 에이전트 답을 함께 싣는다', (t) => {
  const s = memStore(t);
  s.importEvents([
    { ts: '2026-12-01T00:00:00Z', role: 'user', text: '로그 보존 기간이 얼마야?', session: 'x' },
    { ts: '2026-12-01T00:00:01Z', role: 'tool', text: 'Bash grep retention', session: 'x' },
    { ts: '2026-12-01T00:00:02Z', role: 'agent', text: 'Airflow 로그는 약 16일만 보관됩니다.', session: 'x' },
    { ts: '2026-12-01T00:00:03Z', role: 'user', text: '고마워', session: 'x' },
  ]);
  const r = s.recall({ query: '로그 보존 기간', passages: true });
  assert.ok(r.termWeights.size > 0);
  const out = packFocus({ sessions: r.sessions, terms: r.searchTerms, termWeights: r.termWeights, budget: 2000, now: '2026-12-07T00:00:00Z' }).lines.join('\n');
  assert.match(out, /16일만 보관/);
  assert.doesNotMatch(out, /Bash grep/);
});
