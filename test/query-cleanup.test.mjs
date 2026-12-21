import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrls, rankTerms } from '../src/search.mjs';
import { memStore, toolCtx } from './helpers.mjs';
import { runTool } from '../src/tools.mjs';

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

test('cleanUrls: 깨진 URL 이 있어도 검색어를 만든다(예외를 던지지 않는다)', () => {
  assert.deepEqual(rankTerms('see http://% budget'), ['see', 'budget']);
  assert.deepEqual(rankTerms('bad https://github.com/a/repo/%E0%A4%A ledger'), ['bad', 'repo', 'ledger']);
  assert.deepEqual(rankTerms('http://[::1 broken'), ['broken']);
});

// 보드 지시처럼 틀 묶음 안에 단계마다 바뀌는 줄과 짧은 이름표 줄이 섞인 글
const boardPrompt = (stage, ask, body) => [
  '[티켓 세션 ME-1] 이 세션은 ME-1 지시만 맡는다. 메인 세션과 다른 티켓 세션이 같은 PC에서 동시에 돈다.',
  '- 이 티켓의 앞선 맥락은 보드 기록과 오늘 기록 파일에서 찾는다.',
  `질문: ${ask}`,
  '가능한 버튼: 작업 완료, 보류, 폐기',
  '',
  '사용자 의견:',
  body,
].join('\n');

test('stripTemplateLines: 강한 틀 줄 바로 옆의 두 번 반복된 줄과 이름표 줄도 뺀다', (t) => {
  const s = memStore(t);
  s.log({ role: 'user', session: 'a', text: boardPrompt('결정', '진행할지 정해 주세요', '배포 일정 잡아 줘') });
  s.log({ role: 'user', session: 'b', text: boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', '노션 연결 확인') });
  s.log({ role: 'user', session: 'c', text: boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', '빌드 오류 확인') });
  const r = s.stripTemplateLines(boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', '결제 모듈 오류 봐줘'));
  assert.equal(r.text.trim(), '결제 모듈 오류 봐줘');
});

test('stripTemplateLines: 틀 옆이 아닌 줄은 두 번 반복돼도, 이름표 모양이어도 그대로 둔다', (t) => {
  const s = memStore(t);
  for (const x of ['가', '나']) s.log({ role: 'user', session: x, text: '결제 모듈 오류를 다시 봐줘' });
  for (const x of ['가', '나', '다']) s.log({ role: 'user', session: x, text: `사용자 의견:\n${x} 확인` });
  assert.equal(s.stripTemplateLines('결제 모듈 오류를 다시 봐줘').text, '결제 모듈 오류를 다시 봐줘');
  assert.equal(s.stripTemplateLines('사용자 의견:\n결제 확인').text, '사용자 의견:\n결제 확인');
});

test('foldTemplate: 3건 이상 반복된 긴 줄을 접고, 빈 줄로 나뉜 묶음은 한 표시로 합친다', (t) => {
  const s = memStore(t);
  for (const x of ['배포 일정', '노션 연결', '빌드 오류']) s.log({ role: 'user', session: x, text: boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', x) });
  const f = s.foldTemplate(boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', '결제 모듈 오류 봐줘'));
  assert.equal(f.text, '[틀 4줄 접음]\n사용자 의견:\n결제 모듈 오류 봐줘');
  assert.equal(f.folded, 4);
});

test('foldTemplate: 접고 나면 남는 글이 없거나 짧은 명령 줄이면 접지 않는다', (t) => {
  const s = memStore(t);
  for (let i = 1; i <= 4; i++) s.log({ role: 'user', session: `s${i}`, text: `배포 일정 논의 ${i}: 목요일 오후 점검 시간 확인` });
  for (let i = 1; i <= 4; i++) s.log({ role: 'user', session: `t${i}`, text: `PROJ-${i} dev 반영해\n다른 것도 봐줘 ${i}` });
  assert.equal(s.foldTemplate('배포 일정 논의 9: 목요일 오후 점검 시간 확인').folded, 0, '발화 전체가 틀 모양이면 그대로');
  assert.equal(s.foldTemplate('PROJ-9 dev 반영해\n결제도 봐줘').folded, 0, '5낱말 미만 줄은 접지 않는다');
});

test('context_recall: 틀 줄에만 걸린 사용자 발화는 빼고, 실린 발화의 틀 줄은 접는다', (t) => {
  const ctx = toolCtx(t);
  const topics = ['노션 연결 확인', '빌드 오류 확인', '결제 모듈 오류 봐줘', '보드 화면 정리'];
  topics.forEach((x, i) => runTool('context_log', { role: 'user', session: `s${i}`, text: boardPrompt('작업', '작업을 지시하거나 직접 진행한 뒤 알려 주세요', x) }, ctx));
  const text = runTool('context_recall', { query: '결제 모듈 보류 폐기 버튼', budget: 3000 }, ctx).text;
  assert.match(text, /\[틀 4줄 접음\]\n?.*결제 모듈 오류 봐줘|\[틀 4줄 접음\] 사용자 의견: 결제 모듈 오류 봐줘/);
  assert.doesNotMatch(text, /노션 연결 확인|빌드 오류 확인|보드 화면 정리/, '틀 줄("보류, 폐기")에만 걸린 발화는 싣지 않는다');
  assert.doesNotMatch(text, /가능한 버튼/);
});
