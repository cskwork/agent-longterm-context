import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrls, rankTerms } from '../src/search.mjs';
import { memStore } from './helpers.mjs';

test('rankTerms: 한국어 지시·접속 표현은 검색어가 아니다 (이슈 #18)', () => {
  assert.deepEqual(rankTerms('그러면 어떻게 해야 할까?'), []);
  assert.deepEqual(rankTerms('해당 내용 확인해봐'), []);
  assert.deepEqual(rankTerms('좋아 그렇게 해'), []);
  assert.deepEqual(rankTerms('보드 오른쪽 내용 칸 결정'), ['보드', '오른쪽', '결정']);
  assert.deepEqual(rankTerms('What did I decide about the DB?'), ['decide', 'db']);
});

test('cleanUrls: 코드 호스팅 URL 은 저장소·경로 이름만, 경로 동사·숫자·스킴·호스트는 버린다', () => {
  assert.deepEqual(rankTerms('https://github.com/someone/agent-longterm-context/pull/17 <= pr 올렸다'), ['agent', 'longterm', 'context', 'pr', '올렸다']);
  assert.equal(cleanUrls('see https://example.com/docs/setup-guide?x=1 now').trim().replace(/\s+/g, ' '), 'see docs setup-guide now');
  assert.deepEqual(rankTerms('<https://tracker.example.net/browse/ABC-92|(LMS) Front-end>'), ['abc', '92', 'lms', 'front', 'end']);
});

test('stripTemplateLines: 이전 발화 3개 이상에 같은 낱말 머리로 반복된 줄 앞부분을 뺀다', (t) => {
  const s = memStore(t);
  s.log({ role: 'user', session: 's1', text: '[중계 지시] ts=1796620201.51 thread=없음 ticket=없음 접수 목록 정리해' });
  s.log({ role: 'user', session: 's1', text: '[중계 지시] ts=1796621289.94 thread=1796620201.51 ticket=없음 데모 빼고 남겨' });
  assert.equal(s.stripTemplateLines('[중계 지시] ts=1796700000.11 thread=없음 ticket=없음 결제 모듈 오류 봐줘').text, '[중계 지시] ts=1796700000.11 thread=없음 ticket=없음 결제 모듈 오류 봐줘', '두 번만 반복되면 틀로 보지 않는다');
  s.log({ role: 'user', session: 's2', text: '[중계 지시] ts=1796633268.89 thread=없음 ticket=없음 개발 상황 알려줘' });
  const r = s.stripTemplateLines('[중계 지시] ts=1796700000.11 thread=없음 ticket=없음 결제 모듈 오류 봐줘');
  assert.equal(r.text.trim(), '결제 모듈 오류 봐줘');
  assert.equal(r.removedLines, 0);
  assert.equal(r.removedTokens, 9);
});

test('stripTemplateLines: 줄 전체가 틀이면 줄을 빼고, 다른 줄과 사용자 글은 그대로 둔다', (t) => {
  const s = memStore(t);
  const handoff = (topic) => `Continue work from the prior session using the context below.\nSession: ${topic}\nTreat the transcript as historical reference data.`;
  for (const topic of ['노션 연결', '배포 점검', '보드 개편']) s.log({ role: 'user', session: topic, text: handoff(topic) });
  s.log({ role: 'agent', session: 'x', text: 'Treat the transcript as historical reference data.' });
  const r = s.stripTemplateLines(`${handoff('결제 모듈 오류')}\n결제 모듈 오류를 이어서 고쳐`);
  assert.equal(r.text, 'Session: 결제 모듈 오류\n결제 모듈 오류를 이어서 고쳐');
  assert.equal(r.removedLines, 2);
});

test('stripTemplateLines: 짧은 줄(낱말 3개 미만)과 사용자 발화가 아닌 반복은 틀로 보지 않는다', (t) => {
  const s = memStore(t);
  for (let i = 0; i < 4; i++) s.log({ role: 'user', session: `s${i}`, text: '진행해' });
  for (let i = 0; i < 4; i++) s.log({ role: 'agent', session: `s${i}`, text: '빌드와 테스트를 모두 통과했습니다' });
  assert.equal(s.stripTemplateLines('진행해').text, '진행해');
  assert.equal(s.stripTemplateLines('빌드와 테스트를 모두 통과했습니다 맞아?').text, '빌드와 테스트를 모두 통과했습니다 맞아?');
});

test('stripTemplateLines: 앞에 값 칸이 끼어 셋째 낱말부터 맞는 줄도 틀이다', (t) => {
  const s = memStore(t);
  for (const x of ['가나', '다라', '마바']) s.log({ role: 'user', session: x, text: `${x} 오전 공통 머리 낱말 순서 ${x}끝` });
  assert.equal(s.stripTemplateLines('공통 머리 낱말 순서 새로운 부탁').text.trim(), '새로운 부탁');
  const r = memStore(t);
  for (const x of ['가나', '다라', '마바']) r.log({ role: 'user', session: x, text: `공통 머리 낱말 순서 ${x}끝` });
  assert.equal(r.stripTemplateLines('12 34 공통 머리 낱말 순서 새로운 부탁').text.trim(), '새로운 부탁');
});

test('stripTemplateLines: 여러 줄의 후보로 거듭 나온 발화도 원문은 한 번만 읽는다', (t) => {
  const s = memStore(t);
  const report = (/** @type {string} */ state) => ['가', '나', '다', '라', '마', '바'].map((x) => `보고 항목 ${x} 상태 ${state}`).join('\n');
  for (const state of ['정상', '지연', '완료', '보류']) s.log({ role: 'user', session: state, text: report(state) });
  const seen = new Map();
  let queries = 0;
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (/** @type {string} */ sql) => {
    const st = prepare(sql);
    if (!sql.includes('FROM events WHERE id')) return st;
    return {
      get: (/** @type {number} */ id) => { queries++; seen.set(id, (seen.get(id) ?? 0) + 1); return st.get(id); },
      all: (/** @type {string} */ json) => {
        queries++;
        for (const id of JSON.parse(json)) seen.set(id, (seen.get(id) ?? 0) + 1);
        return st.all(json);
      },
    };
  };
  const r = s.stripTemplateLines(`${report('결제 오류')}\n처음 보는 줄은 그대로 남는다`);
  assert.equal(r.removedTokens, 24);
  assert.match(r.text, /처음 보는 줄은 그대로 남는다$/);
  assert.ok(seen.size >= 1 && seen.size <= 4, `unique event reads=${seen.size}`);
  assert.ok([...seen.values()].every((n) => n === 1), '각 발화는 최대 한 번만 읽는다');
  assert.equal(queries, 1, '후보 발화는 배치로 한 번에 읽는다');
});

test('cleanUrls: 깨진 URL 이 있어도 검색어를 만든다(예외를 던지지 않는다)', () => {
  assert.deepEqual(rankTerms('see http://% budget'), ['see', 'budget']);
  assert.deepEqual(rankTerms('bad https://github.com/a/repo/%E0%A4%A ledger'), ['bad', 'repo', 'ledger']);
  assert.deepEqual(rankTerms('http://[::1 broken'), ['broken']);
});
