// 사용자 원장: 회상 결과를 세션별·날짜순으로 보여 주는 방식
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestWindow, dateLabel, daysBefore, packLedger } from '../src/ledger.mjs';
import { estimateTokens } from '../src/tokens.mjs';
import { renderRecall } from '../src/tools.mjs';
import { manualClock, memStore } from './helpers.mjs';

// 이 파일의 기대값은 UTC 날짜로 썼다. 시간대 변환은 clock.test.mjs 에서 본다.
process.env.ALC_TZ = 'UTC';

const NOW = '2023-05-30T09:00:00.000Z';
const filler = (n, word = 'lorem') => Array.from({ length: n }, () => word).join(' ');

/** 세션 하나를 가져온다 @returns {number[]} 원문 id */
const session = (store, id, ts, turns) => store.importEvents(turns.map(([role, text]) => ({ ts, role, session: id, text })));

test('bestWindow: 첫 일치가 아니라 검색어가 가장 많이 모인 대목을 고른다', () => {
  const text = `The smoker was on sale. ${filler(200)} I bought the smoker on Tuesday for grilling ribs. ${filler(200)}`;
  const w = bestWindow(text, ['smoker', 'bought', 'ribs'], 120);
  assert.match(w, /bought the smoker on Tuesday for grilling ribs/);
  assert.ok(w.startsWith('…') && w.endsWith('…'), '앞뒤가 잘렸으면 표시한다');
  assert.ok(w.length <= 122);
});

test('bestWindow: 짧은 글은 그대로, 일치가 없으면 앞부분', () => {
  assert.equal(bestWindow('short  text\nhere', ['zzz'], 100), 'short text here');
  assert.equal(bestWindow(filler(100), ['zzz'], 20), `${filler(100).slice(0, 20)}…`);
});

test('daysBefore·dateLabel: 달력 날짜(UTC) 차이와 요일', () => {
  assert.equal(daysBefore(NOW, '2023-05-20T23:59:00.000Z'), 10, '시각이 아니라 날짜로 센다');
  assert.equal(daysBefore(NOW, '2023-05-30T00:01:00.000Z'), 0);
  assert.equal(dateLabel(NOW, '2023-05-20T14:09:00.000Z'), '2023-05-20(토) 14:09 · 10일 전');
  assert.equal(dateLabel(NOW, '2023-05-30T08:00:00.000Z'), '2023-05-30(화) 08:00 · 오늘');
  assert.equal(dateLabel(NOW, '2023-06-01T08:00:00.000Z'), '2023-06-01(목) 08:00 · 2일 뒤');
});

test('원장: 걸린 세션의 사용자 발화는 전부, 에이전트 발화는 걸린 것만 싣는다', (t) => {
  const s = memStore(t, manualClock(NOW));
  session(s, 'a', '2023-05-20T14:09:00.000Z', [
    ['user', 'I bought a smoker for grilling ribs'],
    ['agent', 'Nice choice, enjoy the barbecue'],
    ['user', 'It cost me 250 dollars by the way'],
    ['agent', 'A smoker at that price is a good deal'],
  ]);
  const text = renderRecall(s.recall({ query: 'When did I buy the smoker?' }), 'raw', 4000, s);
  assert.match(text, /### 2023-05-20\(토\) 14:09 · 10일 전 · 세션 a · 일치 2건/);
  assert.match(text, /▶ ev#1 user: I bought a smoker/, '걸린 발화는 ▶');
  assert.match(text, /- ev#3 user: It cost me 250 dollars/, '안 걸린 사용자 발화도 싣는다(답이 여기 있을 수 있다)');
  assert.match(text, /▶ ev#4 agent: A smoker at that price/);
  assert.doesNotMatch(text, /ev#2/, '안 걸린 에이전트 발화는 싣지 않는다');
  assert.match(text, /묶음 1개를 모두 표시함/);
});

test('원장: 세션은 검색 순위가 아니라 날짜순으로 놓인다', (t) => {
  const s = memStore(t, manualClock(NOW));
  session(s, 'late', '2023-05-25T10:00:00.000Z', [['user', 'The smoker smoker smoker arrived, ribs tonight with the smoker']]);
  session(s, 'early', '2023-03-01T10:00:00.000Z', [['user', 'Thinking about a smoker']]);
  const r = s.recall({ query: 'smoker ribs' });
  assert.equal(r.sessions[0].session, 'late', '순위는 late 가 앞');
  const text = renderRecall(r, 'raw', 4000, s);
  assert.ok(text.indexOf('세션 early') < text.indexOf('세션 late'), '출력은 오래된 것부터');
  assert.match(text, /90일 전 · 세션 early/);
});

test('원장: 세션 없는 원문은 머리줄 없이 한 줄, 날짜는 줄 안에', (t) => {
  const clock = manualClock('2023-05-28T09:00:00.000Z');
  const s = memStore(t, clock);
  s.log({ role: 'user', text: 'I bought a smoker' });
  clock.set(NOW);
  const text = renderRecall(s.recall({ query: 'smoker' }), 'raw', 4000, s);
  assert.match(text, /▶ ev#1 user \[2023-05-28\(일\) 09:00 · 2일 전\]: I bought a smoker/);
  s.log({ role: 'agent', text: `smoker ${filler(400)}` });
  assert.match(renderRecall(s.recall({ query: 'smoker' }), 'raw', 4000, s), /▶ ev#2 agent \[2023-05-30\(화\) 09:00 · 오늘\] \[\d+자 중 일부\]: smoker/);
  assert.doesNotMatch(text, /###/);
});

test('원장: 예산을 넘지 않고, 못 실은 세션은 끝에 날짜와 함께 적는다', (t) => {
  const s = memStore(t, manualClock(NOW));
  for (let i = 1; i <= 20; i++) {
    const day = String(i).padStart(2, '0');
    session(s, `s${i}`, `2023-04-${day}T10:00:00.000Z`, [['user', `smoker note ${i}: ${filler(60, `word${i}`)}`]]);
  }
  const r = s.recall({ query: 'smoker' });
  for (const budget of [300, 500, 1000, 3000]) {
    const text = renderRecall(r, 'raw', budget, s);
    assert.ok(estimateTokens(text) <= budget, `budget ${budget}: 실제 ${estimateTokens(text)}`);
  }
  const text = renderRecall(r, 'raw', 1000, s);
  assert.match(text, /묶음 20개 중 \d+개만 표시함\(예산\)\. 미표시 \d+개: 2023-04-\d\d\(일치 1\)/);
  assert.match(text, /개수를 세거나 합산하는 질문이면 미표시 묶음이 답을 바꿀 수 있다/);
});

test('원장: 긴 세션은 통째로 빠지지 않고, 걸린 발화와 앞뒤 사용자 발화만 싣는다', () => {
  /** @param {number} id @param {string} role @param {string} text */
  const ev = (id, role, text, rank = -1) => ({ id, ts: '2023-05-20T10:00:00.000Z', role, session: 'long', text, rank });
  const turns = [];
  for (let i = 1; i <= 41; i++) turns.push(ev(i, i % 2 ? 'user' : 'agent', i === 21 ? 'I bought a smoker today' : `unrelated chatter ${filler(80, `w${i}`)}`));
  const hit = { ...turns[20], rank: 0 };
  const out = packLedger({ sessions: [{ session: 'long', ts: turns[0].ts, hits: [hit], turns }], terms: ['smoker'], budget: 1500, now: NOW });
  const text = out.lines.join('\n');
  assert.equal(out.shown, 1, '세션이 빠지지 않는다');
  assert.match(text, /사용자 발화 21건 중 3건 표시/);
  assert.match(text, /- ev#19 user/);
  assert.match(text, /▶ ev#21 user: I bought a smoker today/);
  assert.match(text, /- ev#23 user/);
  assert.doesNotMatch(text, /ev#1 user/);
  assert.ok(out.usedTokens <= 1500);
});

test('원장: 순위가 높은 에이전트 일치는 더 긴 대목을 보여 준다', () => {
  const long = `${filler(150)} the recipe uses smoked paprika and brown sugar ${filler(400)}`;
  const mk = (rank) => {
    const turns = [
      { id: 1, ts: '2023-05-20T10:00:00.000Z', role: 'user', session: 'r', text: 'any rub recipe?', rank: -1 },
      { id: 2, ts: '2023-05-20T10:00:00.000Z', role: 'agent', session: 'r', text: long, rank },
    ];
    return packLedger({ sessions: [{ session: 'r', ts: turns[0].ts, hits: [turns[1]], turns }], terms: ['paprika'], budget: 4000, now: NOW }).lines.find((l) => l.includes('ev#2'));
  };
  assert.ok(mk(0).length > mk(5).length && mk(5).length > mk(50).length, '순위 0 > 순위 5 > 순위 50');
  assert.match(mk(50), /^▶ ev#2 agent \[\d+자 중 일부\]: /, '잘렸으면 전체 길이를 적는다');
});

test('원장: 순위가 높은 에이전트 일치는 세션당 제한에 밀리지 않는다', () => {
  const ts = '2023-05-20T10:00:00.000Z';
  const turns = [{ id: 1, ts, role: 'user', session: 'r', text: 'tell me about paprika', rank: -1 }];
  // 세션 안 순서로는 5번째지만 전체 순위 4위인 일치(id 6)와, 순위가 낮은 일치(id 7)
  const ranks = [20, 21, 22, 23, 4, 40];
  ranks.forEach((rank, i) => turns.push({ id: i + 2, ts, role: 'agent', session: 'r', text: `paprika fact ${i}`, rank }));
  const hits = turns.slice(1).sort((a, b) => (a.id === 6 ? 1 : b.id === 6 ? -1 : a.rank - b.rank)); // id 6 을 세션 안 마지막에 둔다
  const text = packLedger({ sessions: [{ session: 'r', ts, hits, turns }], terms: ['paprika'], budget: 4000, now: NOW }).lines.join('\n');
  assert.match(text, /▶ ev#6 agent: paprika fact 4/, '전체 순위 10 안이면 싣는다');
  assert.equal((text.match(/▶ ev#\d+ agent/g) ?? []).length, 3, '세션당 2건 + 순위 높은 1건');
});
