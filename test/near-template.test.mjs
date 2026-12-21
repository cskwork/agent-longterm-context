// 0.9.9: 문구만 조금 바뀐 틀 줄(노트의 규칙 사본) 접기의 회귀 시험
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNearIndex, jaccard, nearKey, shingles } from '../src/near-dup.mjs';
import { renderRecall } from '../src/tools.mjs';
import { memStore } from './helpers.mjs';

// 요약을 새로 쓸 때마다 문구가 조금씩 바뀐 같은 규칙
const RULE_COPIES = [
  '- 커밋 작성자와 커미터는 지정된 이름과 noreply 주소로 두고 공동 작성자 줄은 넣지 않는다.',
  '- 커밋 작성자·커미터는 지정된 이름과 noreply 주소로 두며, 공동 작성자 줄은 넣지 않는다.',
  '- 커밋 작성자와 커미터는 지정된 이름과 noreply 주소로 두고 공동 작성자 줄은 넣지 않음.',
  '- 커밋 작성자와 커미터는 정해진 이름과 noreply 주소로 두고 공동 작성자 줄은 넣지 않는다',
];
const FACTS = {
  '결제 모듈': '- 결제 모듈은 타임아웃을 30초로 늘렸고 실패 건은 큐에 다시 넣는다.',
  '로그인 화면': '- 로그인 화면은 빈 아이디가 들어오면 안내 문구를 한 줄로 보여 준다.',
  '검색 색인': '- 검색 색인은 느린 쿼리 두 개에 복합 색인을 더해 응답을 줄였다.',
  '알림 서버': '- 알림 서버는 같은 알림이 두 번 나가던 중복 호출을 한 번으로 묶었다.',
};
const note = (topic, rule) => [
  `## 이전 대화 요약 (${topic})`,
  FACTS[topic],
  `- ${topic} 관련 시험 12건을 더했고 모두 통과했다.`,
  '## 지켜야 할 규칙',
  rule,
].join('\n');

test('nearKey·jaccard: 문장부호·공백·대소문자는 무시하고 숫자는 남긴다', () => {
  assert.deepEqual(nearKey('- Push, PR 생성은 하지 않는다!'), { key: 'pushpr생성은하지않는다', tokens: 5 });
  assert.equal(jaccard(shingles(nearKey('티켓 PROJ-12 처리').key), shingles(nearKey('티켓 PROJ-12 처리').key)), 1);
  assert.ok(jaccard(shingles(nearKey('티켓 PROJ-101 댓글 3107 처리').key), shingles(nearKey('티켓 PROJ-245 댓글 3192 처리').key)) < 0.7, '숫자가 다르면 다른 줄');
});

test('buildNearIndex: 거의 같은 줄이 서로 다른 원문 3개 이상에 있어야 틀이다', () => {
  const opts = { threshold: 0.7, minChars: 25, minTokens: 6, minEvents: 3 };
  const two = buildNearIndex(RULE_COPIES.slice(0, 2).map((l, i) => ({ id: i + 1, lines: [l] })), opts);
  assert.equal(two.size, 0, '두 번은 틀이 아니다');
  const three = buildNearIndex(RULE_COPIES.slice(0, 3).map((l, i) => ({ id: i + 1, lines: [l] })), opts);
  assert.ok(three.size >= 3);
  assert.ok(three.has(RULE_COPIES[3]), '처음 보는 사본도 거의 같으면 틀');
  assert.equal(three.has('- 결제 모듈 작업에서 타임아웃을 30초로 늘렸고 실패 건은 큐에 다시 넣는다.'), false);
  const same = buildNearIndex([1, 2, 3].map((id) => ({ id, lines: [RULE_COPIES[0], RULE_COPIES[0]] })), opts);
  assert.ok(same.has(RULE_COPIES[0]), '같은 줄이 세 원문에 있으면 틀');
});

test('foldTemplate near: 노트의 규칙 사본은 문구가 달라도 접고, 내용 줄과 사용자 발화는 그대로 둔다', (t) => {
  const s = memStore(t);
  const topics = ['결제 모듈', '로그인 화면', '검색 색인'];
  topics.forEach((x, i) => s.log({ role: 'note', session: `n${i}`, text: note(x, RULE_COPIES[i]) }));
  const exact = s.foldTemplate(note('알림 서버', RULE_COPIES[3]));
  assert.doesNotMatch(exact.text, /\[틀 \d줄 접음\]\n?$/, '정확히 같은 줄만 보면 바뀐 사본은 남는다');
  assert.match(exact.text, /noreply/);
  const near = s.foldTemplate(note('알림 서버', RULE_COPIES[3]), { near: true });
  assert.doesNotMatch(near.text, /noreply/);
  assert.match(near.text, /알림 서버는 같은 알림이 두 번/, '내용 줄은 접지 않는다');
  // 사용자 발화는 near 를 쓰지 않는다(foldSessions 는 노트에만 near)
  s.log({ role: 'user', session: 'u1', text: RULE_COPIES[3] });
  assert.equal(s.foldTemplate(`${RULE_COPIES[3]}\n결제 모듈 오류 봐줘`).folded, 0);
});

test('context_recall: 문구만 바뀐 규칙 사본에만 걸린 긴 노트는 원장에 싣지 않는다', (t) => {
  const s = memStore(t);
  const filler = (x) => Array.from({ length: 30 }, (_, k) => `- ${x} 단계 ${k}: 설정 파일 정리와 시험 결과 기록을 마쳤다.`).join('\n');
  const topics = ['결제 모듈', '로그인 화면', '검색 색인', '알림 서버'];
  topics.forEach((x, i) => s.importEvents([
    { ts: `2026-11-0${i + 1}T00:00:00Z`, role: 'user', session: `s${i}`, text: `${x} 작업 시작하자` },
    { ts: `2026-11-0${i + 1}T01:00:00Z`, role: 'note', session: `s${i}`, text: `${note(x, RULE_COPIES[i])}\n${filler(x)}` },
  ]));
  s.importEvents([{ ts: '2026-11-09T00:00:00Z', role: 'user', session: 'q', text: '공동 작성자 줄 없이 noreply 주소로 커밋하는 설정을 바꿨다' }]);
  for (const ledger of ['session', 'focus']) {
    const r = s.recall({ query: 'noreply 공동 작성자 커밋', limit: 30, passages: ledger === 'focus' });
    const text = renderRecall(r, 'raw', 3000, s, { ledger });
    assert.match(text, /세션 q /, ledger);
    assert.doesNotMatch(text, /note/, `${ledger}: 규칙 사본에만 걸린 노트는 싣지 않는다`);
  }
});
