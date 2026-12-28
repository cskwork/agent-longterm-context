// 사용자 원장: 회상 결과를 세션별·날짜순으로 보여 주는 방식
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_FULL_CAP, bestWindow, dateLabel, daysBefore, packFocus, packLedger } from '../src/ledger.mjs';
import { estimateTokens } from '../src/tokens.mjs';
import { renderRecall } from '../src/tools.mjs';
import { manualClock, memStore } from './helpers.mjs';

// 이 파일의 기대값은 UTC 날짜로 썼다. 시간대 변환은 clock.test.mjs 에서 본다.
process.env.ALC_TZ = 'UTC';

const NOW = '2023-05-30T09:00:00.000Z';
const filler = (n, word = 'lorem') => Array.from({ length: n }, () => word).join(' ');

/** 세션 하나를 가져온다 @returns {number[]} 원문 id */
const session = (store, id, ts, turns) => store.importEvents(turns.map(([role, text]) => ({ ts, role, session: id, text })));

test('원장: 전체 1위 답변은 긴 목록 끝까지, 다른 답변은 일치 구간만 표시한다', (t) => {
  const s = memStore(t, manualClock(NOW));
  const list = Array.from({ length: 100 }, (_, i) => `${i + 1}. paprika suggestion ${filler(5)}`).join('\n');
  session(s, 'list', NOW, [['agent', list]]);
  const r = s.recall({ query: 'paprika' });
  assert.equal(r.events[0].role, 'agent');
  const text = renderRecall(r, 'raw', 4000, s);
  assert.ok(text.includes(list.replace(/\s+/g, ' ')), '전체 목록을 싣는다');
  assert.doesNotMatch(text, /자 중 일부/);
  const lower = { ...r.sessions[0], hits: [{ ...r.sessions[0].hits[0], rank: 3 }] };
  const excerpt = packLedger({ sessions: [lower], terms: r.terms, budget: 4000, now: NOW }).lines.join('\n');
  assert.match(excerpt, /자 중 일부/);
  assert.doesNotMatch(excerpt, /100\. paprika/);
});

test('원장: 전체 1위의 전문 상한·길이 표시·예산 생략은 사용자 외 역할 모두에 적용된다', () => {
  for (const role of ['agent', 'tool', 'system', 'note']) {
    for (const length of [AGENT_FULL_CAP, AGENT_FULL_CAP + 1]) {
      const body = 'x'.repeat(length - 6) + 'needle';
      const event = { id: 1, ts: NOW, role, session: null, text: body, rank: 0 };
      const sessions = [{ session: null, ts: NOW, hits: [event], turns: [event] }];
      const out = packLedger({ sessions, terms: ['needle'], budget: 5000, now: NOW });
      assert.equal(out.shown, 1);
      const line = out.lines[0];
      assert.ok(line.endsWith(body.slice(0, AGENT_FULL_CAP) + (length > AGENT_FULL_CAP ? '…' : '')));
      assert.equal(line.includes(`[${length}자 중 일부]`), length > AGENT_FULL_CAP);
      assert.ok(out.usedTokens <= 5000);
      const small = packLedger({ sessions, terms: ['needle'], budget: 500, now: NOW });
      assert.equal(small.shown, 0);
      assert.equal(small.omitted, 1);
      assert.ok(small.usedTokens <= 500);
      assert.doesNotMatch(small.lines.join('\n'), /ev#1/);
    }
  }
});

test('원장: 사용자 1위는 기존 상한을 유지하고 모든 세션에서 사용자 외 최상위 답 하나를 전문으로 표시한다', () => {
  const user = { id: 1, ts: NOW, role: 'user', session: 'first', text: `needle ${filler(500)}`, rank: 0 };
  const agent = { ...user, id: 2, role: 'agent', session: 'second', rank: 1 };
  const other = { ...agent, id: 3, session: 'third', rank: 2 };
  const sessions = [other, user, agent].map((e) => ({ session: e.session, ts: NOW, hits: [e], turns: [e] }));
  const out = packLedger({ sessions, terms: ['needle'], budget: 4000, now: NOW });
  const answer = out.lines.find((l) => l.includes('ev#2'));
  assert.ok(answer.endsWith(agent.text));
  assert.doesNotMatch(answer, /자 중 일부/);
  for (const e of [user, other]) {
    const line = out.lines.find((l) => l.includes(`ev#${e.id}`));
    assert.match(line, /자 중 일부/);
    assert.equal(line.split(': ')[1].length, (e.role === 'user' ? 600 : 1500) + 1);
  }
});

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
  assert.match(renderRecall(s.recall({ query: 'smoker' }), 'raw', 4000, s), /▶ ev#2 agent \[2023-05-30\(화\) 09:00 · 오늘\]: smoker/);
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


test('원장: 짧은 답은 공백 정리 후 구간 배수 경계까지 전문이고 경계 밖은 발췌한다', () => {
  for (const [rank, width] of [[2, 1500], [3, 600], [10, 300]]) {
    for (const length of [width + 1, width * 1.5, width * 1.5 + 1]) {
      const body = 'needle ' + 'x'.repeat(length - 11) + 'tail';
      const first = { id: 1, ts: NOW, role: 'agent', session: null, text: 'needle', rank: 0 };
      const answer = { ...first, id: 2, rank, text: body.replace(' ', ' \n  ') };
      const sessions = [answer, first].map((e) => ({ session: null, ts: NOW, hits: [e], turns: [e] }));
      const out = packLedger({ sessions, terms: ['needle'], budget: 5000, now: NOW });
      const line = out.lines.find((l) => l.includes('ev#2'));
      if (length <= width * 1.5) {
        assert.ok(line.endsWith(body));
        assert.doesNotMatch(line, /자 중 일부|…/);
      } else {
        assert.match(line, /자 중 일부/);
        assert.ok(!line.includes('tail'));
      }
    }
  }
});

test('recall until: 세션을 펼칠 때도 기준 시각 뒤 발화는 싣지 않는다', (t) => {
  const s = memStore(t, () => '2026-12-07T00:00:00.000Z');
  s.importEvents([
    { role: 'user', text: '캐시 만료 시간 정해 줘', ts: '2026-12-01T00:00:00Z', session: 's' },
    { role: 'user', text: '나중에 정한 값은 600초', ts: '2026-12-03T00:00:00Z', session: 's' },
  ]);
  const text = renderRecall(s.recall({ query: '캐시 만료', until: '2026-12-02T00:00:00Z' }), 'raw', 4000, s);
  assert.match(text, /캐시 만료 시간/);
  assert.doesNotMatch(text, /600초/);
});

test('recall excludeRoles·hits 원장: 도구 줄을 후보에서 빼고, 걸리지 않은 먼 사용자 발화는 싣지 않는다', (t) => {
  const s = memStore(t, () => '2026-12-02T00:00:00.000Z');
  const ts = '2026-12-01T00:00:00Z';
  s.importEvents([
    { role: 'user', text: '무관한 첫 질문', ts, session: 'a' },
    { role: 'user', text: '진행해 줘', ts, session: 'a' },
    { role: 'tool', text: 'Bash grep hostkeyalias', ts, session: 'a' },
    { role: 'agent', text: 'HostKeyAlias 를 env 파일에 넣었습니다', ts, session: 'a' },
    { role: 'user', text: '응 고마워', ts, session: 'a' },
    { role: 'user', text: '다음 작업은 내일', ts, session: 'a' },
  ]);
  assert.ok(s.recall({ query: 'hostkeyalias', limit: 30 }).events.some((e) => e.role === 'tool'));
  const r = s.recall({ query: 'hostkeyalias', limit: 30, excludeRoles: ['tool'] });
  assert.ok(r.events.every((e) => e.role !== 'tool'));
  assert.throws(() => s.recall({ query: 'hostkeyalias', excludeRoles: ['user'] }), /excludeRoles/);
  const full = renderRecall(r, 'raw', 4000, s);
  const hits = renderRecall(r, 'raw', 4000, s, { ledger: 'hits' });
  assert.match(full, /무관한 첫 질문/);
  assert.match(hits, /HostKeyAlias 를 env 파일에/);
  assert.match(hits, /진행해 줘/);
  assert.match(hits, /응 고마워/);
  assert.doesNotMatch(hits, /무관한 첫 질문|다음 작업은 내일/);
});

const dogBank = (t) => {
  const s = memStore(t, () => '2026-12-07T00:00:00.000Z');
  const ts = (d) => `2026-12-0${d}T00:00:00Z`;
  s.importEvents([
    { role: 'user', text: 'I adopted a puppy named Biscuit last week', ts: ts(1), session: 'a' },
    { role: 'user', text: 'The vet said my dog needs a dental cleaning', ts: ts(2), session: 'b' },
    { role: 'user', text: 'Unrelated note about taxes', ts: ts(3), session: 'c' },
    { role: 'user', text: 'My puppy and the older dog get along now', ts: ts(4), session: 'd' },
  ]);
  return s;
};

test('recall queries: 낱말이 다른 묶음으로 찾은 세션을 합치고, 여러 묶음에 걸린 원문이 앞선다', (t) => {
  const s = dogBank(t);
  const one = s.recall({ query: 'puppy', limit: 30 });
  assert.deepEqual(one.sessions.map((g) => g.session).sort(), ['a', 'd']);
  assert.deepEqual(s.recall({ query: 'puppy', limit: 30, queries: [] }), one);

  const r = s.recall({ query: 'puppy', limit: 30, queries: ['dog vet', 'canine'] });
  assert.deepEqual(r.sessions.map((g) => g.session).sort(), ['a', 'b', 'd']);
  assert.equal(r.sessions[0].session, 'd');
  assert.deepEqual(r.terms, ['puppy', 'dog', 'vet', 'canine']);
  assert.deepEqual(r.events.map((e) => e.rank), [0, 1, 2]);
  const text = renderRecall(r, 'raw', 4000, s);
  assert.match(text, /▶ ev#\d+ user: The vet said my dog/);
  assert.match(text, /▶ ev#\d+ user: I adopted a puppy/);
  assert.doesNotMatch(text, /taxes/);
});

test('recall queries: 한글 묶음, 낱말 없는 묶음은 건너뛰고, 잘못된 입력은 거절한다', (t) => {
  const s = memStore(t, () => '2026-12-07T00:00:00.000Z');
  s.importEvents([
    { role: 'user', text: '강아지 이름을 보리로 지었어', ts: '2026-12-01T00:00:00Z', session: 'a' },
    { role: 'user', text: '반려견 등록은 동물병원에서 했어', ts: '2026-12-02T00:00:00Z', session: 'b' },
  ]);
  assert.deepEqual(s.recall({ query: '강아지' }).sessions.map((g) => g.session), ['a']);
  assert.deepEqual(s.recall({ query: '강아지', queries: ['반려견 병원', 'the'] }).sessions.map((g) => g.session).sort(), ['a', 'b']);
  assert.throws(() => s.recall({ query: '강아지', queries: 'x' }), /queries/);
  assert.throws(() => s.recall({ query: '강아지', queries: [''] }), /queries/);
  assert.throws(() => s.recall({ query: '강아지', queries: Array(7).fill('반려견') }), /queries/);
  assert.throws(() => s.recall({ query: '강아지', skipSessions: Array(51).fill('a') }), /skipSessions/);
});

test('recall skipSessions: 이미 본 세션은 빼고, 뺀 수를 원장 끝에 적는다', (t) => {
  const s = dogBank(t);
  const r = s.recall({ query: 'puppy', limit: 30, queries: ['dog'], skipSessions: ['a', 'd', 'zzz'] });
  assert.deepEqual(r.sessions.map((g) => g.session), ['b']);
  assert.ok(r.events.every((e) => e.session === 'b'));
  assert.equal(r.skipped, 2);
  const text = renderRecall(r, 'raw', 4000, s);
  assert.match(text, /이미 본 세션 2개는 뺐다/);
  assert.doesNotMatch(text, /Biscuit/);
  assert.ok(estimateTokens(text) <= 4000);

  const none = s.recall({ query: 'puppy', skipSessions: ['a', 'd'] });
  assert.equal(none.sessions.length, 0);
  assert.match(renderRecall(none, 'raw', 4000, s), /이미 본 세션 2개는 뺐다/);
  assert.doesNotMatch(renderRecall(s.recall({ query: 'puppy' }), 'raw', 4000, s), /이미 본 세션/);
});

test('recall skipSessions: 뺀 세션이 후보를 다 차지해도 다른 세션이 나온다', (t) => {
  const s = memStore(t, () => '2026-12-07T00:00:00.000Z');
  const ts = '2026-12-01T00:00:00Z';
  const rows = [];
  for (const k of [0, 1, 2]) for (let i = 0; i < 180; i++) rows.push({ role: 'user', text: `deploy step ${k} ${i}`, ts, session: `long${k}` });
  rows.push({ role: 'user', text: 'one more deploy note', ts: '2026-12-02T00:00:00Z', session: 'other' });
  s.importEvents(rows);
  const r = s.recall({ query: 'deploy', limit: 30, skipSessions: ['long0', 'long1', 'long2'] });
  assert.deepEqual(r.sessions.map((g) => g.session), ['other']);
  assert.equal(r.skipped, 3);
});

test('recall queries: 검색어가 상한을 넘어도 각 묶음의 낱말이 강조에 남고, 패시지 원장도 묶음을 쓴다', (t) => {
  const s = dogBank(t);
  const long = Array.from({ length: 31 }, (_, i) => `word${i}`).join(' ');
  const r = s.recall({ query: `puppy ${long}`, queries: ['dog vet'] });
  assert.ok(r.terms.includes('dog') && r.terms.includes('vet'), r.terms.join(' '));
  assert.ok(r.terms.length <= 32);
  const p = s.recall({ query: 'puppy', queries: ['dog vet'], passages: true, skipSessions: ['a'] });
  assert.deepEqual(p.sessions.map((g) => g.session).sort(), ['b', 'd']);
  assert.match(renderRecall(p, 'raw', 4000, s, { ledger: 'focus' }), /The vet said my dog/);
});

test('recall skipSessions: 뺀 세션 후보가 검색 상한(영어 bm25·한글 trigram)을 넘어도 다른 세션이 나온다(리뷰 #16)', (t) => {
  const s = memStore(t, () => '2026-12-07T00:00:00.000Z');
  const rows = [{ role: 'user', text: 'one deploy note 배포 기록', ts: '2026-12-01T00:00:00Z', session: 'other' }];
  // 뺄 세션이 더 잘 맞고(낱말 반복) 더 최근이라 상한(영어 1000, 한글 1000)을 모두 차지한다
  for (let i = 0; i < 1100; i++) rows.push({ role: 'user', text: `deploy deploy ${i} 배포 배포`, ts: '2026-12-02T00:00:00Z', session: 'busy' });
  s.importEvents(rows);
  for (const query of ['deploy', '배포']) {
    const r = s.recall({ query, limit: 30, skipSessions: ['busy'] });
    assert.deepEqual(r.sessions.map((g) => g.session), ['other'], query);
    assert.equal(r.skipped, 1, query);
  }
});

test('recall lazySessions + packFocus fast-omit + multi-project scope: eager 출력과 바이트 단위로 일치한다', (t) => {
  const s = memStore(t, () => '2026-12-28T00:00:00.000Z');
  const rows = [];
  for (let i = 0; i < 24; i++) {
    const session = `sess-${String(i).padStart(2, '0')}`;
    const ts = `2026-12-${String(1 + (i % 20)).padStart(2, '0')}T09:00:00.000Z`;
    const body = i === 12
      ? `deploy pipeline note ${'x'.repeat(200)} short head`
      : i === 15
        ? `<task-notification>deploy pipeline automated report ${i}</task-notification>`
        : `deploy pipeline alpha beta gamma session ${i} ${'detail '.repeat(45)}`;
    rows.push({ role: 'user', session, ts, text: body });
    rows.push({ role: 'agent', session, ts: `2026-12-${String(1 + (i % 20)).padStart(2, '0')}T09:01:00.000Z`, text: `completed deploy pipeline step ${i}` });
  }
  // 중복 발췌(seenSigs) 세션도 포함
  rows.push({ role: 'user', session: 'sess-dup', ts: '2026-12-22T09:00:00.000Z', text: rows[0].text });
  s.importEvents(rows);
  for (let i = 0; i < 24; i++) {
    const session = `sess-${String(i).padStart(2, '0')}`;
    s.noteSession({ session, project: i < 20 ? '/repo/main' : '/repo/other', kind: 'main', lastTs: '2026-12-25T00:00:00.000Z' });
  }
  s.noteSession({ session: 'sess-dup', project: '/repo/main', kind: 'main', lastTs: '2026-12-25T00:00:00.000Z' });

  const opts = { query: 'deploy pipeline alpha', limit: 30, passages: true, project: '/repo/main', projectScope: 'prefer', aliases: true };
  const eager = s.recall({ ...opts, lazySessions: false });
  const lazy = s.recall({ ...opts, lazySessions: true });
  for (const budget of [400, 700, 1200, 2500]) {
    const outEager = renderRecall(eager, 'raw', budget, s, { ledger: 'focus' });
    const outLazy = renderRecall(lazy, 'raw', budget, s, { ledger: 'focus' });
    assert.equal(outLazy, outEager, `budget=${budget}`);
  }
  // 예산 400에서는 뒤쪽 미표시 지연 세션의 turns 가 모두 materialize 되지 않는다
  const freshLazy = s.recall({ ...opts, lazySessions: true });
  renderRecall(freshLazy, 'raw', 400, s, { ledger: 'focus' });
  const stillLazy = freshLazy.sessions.filter((g) => typeof Object.getOwnPropertyDescriptor(g, 'turns')?.get === 'function').length;
  assert.ok(stillLazy > 0, `expected unmaterialized lazy sessions, got ${stillLazy}`);
});

test('packFocus 지연 세션 차등 예산 스윕 + SQL 스파이: 모든 충돌·경계 시나리오에서 무지름길 eager 기준선과 바이트 동일', (t) => {
  const now = '2026-12-28T00:00:00.000Z';
  const s = memStore(t, () => now);
  // SQL 스파이: 지연 fast-omit 경로(eventStmt, prevUserStmt, earlierStmt)가 실제로 실행되는지 기계적으로 검증한다.
  let eventLookups = 0;
  let prevUserLookups = 0;
  let earlierLookups = 0;
  let earlierHits = 0;
  const origPrepare = s.db.prepare.bind(s.db);
  s.db.prepare = (/** @type {string} */ sql) => {
    const stmt = origPrepare(sql);
    if (sql === 'SELECT id, role, text FROM events WHERE id = ?') {
      const origGet = stmt.get.bind(stmt);
      stmt.get = (...a) => { eventLookups++; return origGet(...a); };
    } else if (sql === "SELECT id, text FROM events WHERE session = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1") {
      const origGet = stmt.get.bind(stmt);
      stmt.get = (...a) => { prevUserLookups++; return origGet(...a); };
    } else if (sql === 'SELECT 1 FROM events WHERE session = ? AND id < ? LIMIT 1') {
      const origGet = stmt.get.bind(stmt);
      stmt.get = (...a) => {
        earlierLookups++;
        const res = origGet(...a);
        if (res) earlierHits++;
        return res;
      };
    }
    return stmt;
  };

  // (a) level-1 seenSigs 충돌 전용: 짧은 filler 10개(rank 0..9)가 f0 의 shared600[:350] 을 seenSigs 에 올리고,
  // rank 10 인 target-l1 (w1=350) 은 sig1 만 충돌해 context turn('tiny ctx')만으로 예산에 들어간다.
  const shared600 = `alpha ${'A'.repeat(100)}L1_MARK_${'B'.repeat(160)}L0_MARK_${'C'.repeat(300)}`;
  const sA = memStore(t, () => now);
  sA.importEvents([
    { role: 'user', session: 'f0', ts: '2026-12-27T09:00:00.000Z', text: shared600.slice(0, 350) },
    ...Array.from({ length: 9 }, (_, i) => ({
      role: 'user',
      session: `f${i + 1}`,
      ts: `2026-12-${String(26 - i).padStart(2, '0')}T09:00:00.000Z`,
      text: `alpha s${i}`,
    })),
    { role: 'user', session: 'target-l1', ts: '2026-12-10T09:00:00.000Z', text: 'tiny ctx' },
    { role: 'user', session: 'target-l1', ts: '2026-12-10T09:01:00.000Z', text: shared600 },
  ]);
  for (let budget = 500; budget <= 780; budget += 20) {
    const eA = sA.recall({ query: 'alpha', limit: 30, passages: true, lazySessions: false });
    const lA = sA.recall({ query: 'alpha', limit: 30, passages: true, lazySessions: true });
    assert.equal(lA.sessions.findIndex((g) => g.session === 'target-l1'), 10);
    assert.equal(renderRecall(lA, 'raw', budget, sA, { ledger: 'focus' }), renderRecall(eA, 'raw', budget, sA, { ledger: 'focus' }), `sig1 budget=${budget}`);
  }

  // (b) level-0 sig0 만 충돌하는 비균일 2슬라이스(w0=550, w1=350, w2=280 의 서명이 모두 다름):
  // p1 에 'alpha beta', p2 에 'alpha' 만 넣어 hits[0]=p1, hits[1]=p2 순서를 고정한다.
  // f0 가 p1[:550] 만 seenSigs 에 올리고, target-slice2 는 짧은 둘째 슬라이스(p2)로 level-0 에 들어간다.
  const p1 = `alpha beta ${'가'.repeat(118)}S2_ONLY_${'나'.repeat(140)}S1_ONLY_${'다'.repeat(160)}S0_ONLY_${'라'.repeat(180)}`;
  const p2 = 'alpha tiny second slice';
  const multiText = `${p1}\n\n${'fillerword '.repeat(140)}\n\n${p2}`;
  const sB = memStore(t, () => now);
  sB.importEvents([
    { role: 'user', session: 'f0', ts: '2026-12-27T09:00:00.000Z', text: p1.slice(0, 550) },
    ...Array.from({ length: 9 }, (_, i) => ({
      role: 'user',
      session: `f${i + 1}`,
      ts: `2026-12-${String(26 - i).padStart(2, '0')}T09:00:00.000Z`,
      text: `alpha beta b${i}`,
    })),
    { role: 'user', session: 'target-slice2', ts: '2026-12-10T09:00:00.000Z', text: multiText },
  ]);
  for (let budget = 1100; budget <= 1850; budget += 25) {
    const eB = sB.recall({ query: 'alpha beta', limit: 30, passages: true, lazySessions: false });
    const lB = sB.recall({ query: 'alpha beta', limit: 30, passages: true, lazySessions: true });
    assert.equal(renderRecall(lB, 'raw', budget, sB, { ledger: 'focus' }), renderRecall(eB, 'raw', budget, sB, { ledger: 'focus' }), `sig0 budget=${budget}`);
  }

  // (c) 세션 내 localSigs 선점 + (d) 중간 기계 프롬프트(prevUserStmt bailout) + (e) l2Earlier + (f) s.hits.length===1 가드
  const mid100 = 'M'.repeat(100);
  const cheapPrev = `${'a'.repeat(45)}${mid100}${'b'.repeat(35)}`; // length=180, mid=45 -> sig=mid100
  const cheapPrevHit = `alpha ${'a'.repeat(39)}${mid100}${'b'.repeat(35)}`; // length=180, mid=45 -> sig=mid100
  const priceyHit = `alpha ${'한'.repeat(60)}${mid100}${'가'.repeat(98)}`; // length=264, mid=66 -> sig=mid100
  const priceyHitBeta = `alpha beta ${'한'.repeat(55)}${mid100}${'가'.repeat(98)}`; // length=264, mid=66 -> sig=mid100
  const priceyHitGamma = `alpha beta gamma ${'한'.repeat(49)}${mid100}${'가'.repeat(98)}`; // length=264, mid=66 -> sig=mid100
  const emojiText = `alpha ${'🚀'.repeat(40)}2026-12-28T01:02:03Z deadbeef1234 ${'한'.repeat(160)}`;

  // (c)+(d): cheapPrev 와 priceyHit 사이에 <task-notification> 이 끼어 있으면 prevUserStmt 가 bailout 해야 한다
  const sCD = memStore(t, () => now);
  let cPrevUserHits = 0;
  const origPrepareCD = sCD.db.prepare.bind(sCD.db);
  sCD.db.prepare = (/** @type {string} */ sql) => {
    const stmt = origPrepareCD(sql);
    if (sql === "SELECT id, text FROM events WHERE session = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1") {
      const origGet = stmt.get.bind(stmt);
      stmt.get = (...a) => { const r = origGet(...a); if (r) cPrevUserHits++; return r; };
    }
    return stmt;
  };
  sCD.importEvents([
    { role: 'user', session: 'target-local', ts: '2026-12-01T09:00:00.000Z', text: cheapPrev },
    { role: 'user', session: 'target-local', ts: '2026-12-01T09:01:00.000Z', text: priceyHit },
    { role: 'user', session: 'target-machine-gap', ts: '2026-12-02T09:00:00.000Z', text: cheapPrev },
    { role: 'user', session: 'target-machine-gap', ts: '2026-12-02T09:00:30.000Z', text: '<task-notification>ignored machine notice</task-notification>' },
    { role: 'user', session: 'target-machine-gap', ts: '2026-12-02T09:01:00.000Z', text: priceyHit },
    { role: 'user', session: 'short-first', ts: '2026-12-03T09:00:00.000Z', text: 'alpha ok' },
  ]);
  let localFitted = false;
  for (let budget = 220; budget <= 480; budget += 20) {
    const eCD = sCD.recall({ query: 'alpha', passages: true, lazySessions: false });
    const lCD = sCD.recall({ query: 'alpha', passages: true, lazySessions: true });
    assert.equal(lCD.sessions[0].session, 'short-first');
    const outEager = renderRecall(eCD, 'raw', budget, sCD, { ledger: 'focus' });
    const outLazy = renderRecall(lCD, 'raw', budget, sCD, { ledger: 'focus' });
    assert.equal(outLazy, outEager, `local/machine budget=${budget}`);
    if (budget <= 360 && outLazy.includes('target-machine-gap')) localFitted = true;
  }

  // (e) l2Earlier 가드: target-l2 가 rank >= 10 (w2=280, w1=350, w0=550).
  // alpha(0) 와 beta(570) 간격이 570자(> w0=550)이고 beta·delta 간격이 250자(230 < 250 < 287)라,
  // w2=280 은 alpha+mid100(ASCII, dupMinCost≈34)만 잡아 hits[1]에 선점되며,
  // w1=350/w0=550 은 뒤쪽 beta+delta(순한글 구간, dupMinCost≈109)를 잡아 need1=need0=false 가 되므로 l2Earlier 만이 생략을 막는다.
  const priceyL2 = `alpha ${'a'.repeat(64)}${mid100}${'한'.repeat(400)} beta ${'가'.repeat(245)} delta ${'나'.repeat(100)}`;
  const sE = memStore(t, () => now);
  sE.importEvents([
    ...Array.from({ length: 10 }, (_, i) => ({
      role: 'user',
      session: `le${i}`,
      ts: `2026-12-${String(27 - i).padStart(2, '0')}T09:00:00.000Z`,
      text: `alpha beta delta l${i}`,
    })),
    // beta·delta 의 df 를 alpha 보다 크게 만들어 w_alpha > w_beta=w_delta, w_beta+w_delta > w_alpha 로 고정
    ...Array.from({ length: 6 }, (_, i) => ({
      role: 'user',
      session: `noise-${i}`,
      ts: `2026-11-${String(10 + i).padStart(2, '0')}T09:00:00.000Z`,
      text: `beta delta filler ${i}`,
    })),
    { role: 'user', session: 'target-l2', ts: '2026-12-01T09:00:00.000Z', text: cheapPrevHit },
    { role: 'user', session: 'target-l2', ts: '2026-12-01T09:00:30.000Z', text: `context ${'중간긴발화'.repeat(60)}` },
    { role: 'user', session: 'target-l2', ts: '2026-12-01T09:01:00.000Z', text: priceyL2 },
  ]);
  for (let budget = 500; budget <= 820; budget += 15) {
    const eE = sE.recall({ query: 'alpha beta delta', limit: 30, passages: true, lazySessions: false });
    const lE = sE.recall({ query: 'alpha beta delta', limit: 30, passages: true, lazySessions: true });
    assert.equal(renderRecall(lE, 'raw', budget, sE, { ledger: 'focus' }), renderRecall(eE, 'raw', budget, sE, { ledger: 'focus' }), `l2Earlier budget=${budget}`);
  }

  // (f) s.hits.length === 1 가드: hits=[ev3(gamma,3어), ev4(beta,2어,id>ev3), ev1(alpha,1어,cheapPrevHit)]
  // hits[1].id > hits[0].id 라 l2Earlier 는 false 이고, 직전 user(ev2)는 무관하지만 ev1 이 hits 에 있어 level 0/1 에서 ev3 를 선점한다
  const sF = memStore(t, () => now);
  sF.importEvents([
    { role: 'user', session: 'target-h3', ts: '2026-12-01T09:00:00.000Z', text: cheapPrevHit },
    { role: 'user', session: 'target-h3', ts: '2026-12-01T09:00:20.000Z', text: 'unrelated middle user' },
    { role: 'user', session: 'target-h3', ts: '2026-12-01T09:00:40.000Z', text: priceyHitGamma },
    { role: 'user', session: 'target-h3', ts: '2026-12-01T09:01:00.000Z', text: 'alpha beta tiny after' },
    { role: 'user', session: 'lead-f', ts: '2026-12-02T09:00:00.000Z', text: 'alpha beta gamma lead' },
  ]);
  for (let budget = 240; budget <= 480; budget += 15) {
    const eF = sF.recall({ query: 'alpha beta gamma', passages: true, lazySessions: false });
    const lF = sF.recall({ query: 'alpha beta gamma', passages: true, lazySessions: true });
    assert.equal(lF.sessions[0].session, 'lead-f');
    assert.equal(lF.sessions[1].session, 'target-h3');
    assert.ok(lF.sessions[1].hits.length === 3 && lF.sessions[1].hits[1].id > lF.sessions[1].hits[0].id);
    assert.equal(renderRecall(lF, 'raw', budget, sF, { ledger: 'focus' }), renderRecall(eF, 'raw', budget, sF, { ledger: 'focus' }), `hitsEq1 budget=${budget}`);
  }

  // 종합 코퍼스 + 서로게이트/타임스탬프/긴 다중 턴 + 역순 since 경로(hasTimeRange + earlierStmt 가드) 검증
  s.importEvents([
    { role: 'user', session: 'tail-since', ts: '2026-12-15T09:00:00.000Z', text: cheapPrev },
    { role: 'user', session: 'tail-since', ts: '2026-12-01T09:00:00.000Z', text: 'out of order old user turn' },
    { role: 'user', session: 'tail-since', ts: '2026-12-15T09:01:00.000Z', text: priceyHit },
    ...Array.from({ length: 10 }, (_, i) => ({
      role: 'user',
      session: `tail-${i}`,
      ts: `2026-12-${String(26 - i).padStart(2, '0')}T09:00:00.000Z`,
      text: i === 5 ? emojiText : `alpha ${'긴한글본문내용'.repeat(40)} ${i}`,
    })),
    { role: 'user', session: 'tail-lead', ts: '2026-12-27T09:00:00.000Z', text: 'alpha lead' },
  ]);
  let maxStillLazy = 0;
  for (const budget of [180, 260, 360, 500, 700]) {
    const eager = s.recall({ query: 'alpha', limit: 30, passages: true, lazySessions: false });
    const lazy = s.recall({ query: 'alpha', limit: 30, passages: true, lazySessions: true });
    assert.equal(renderRecall(lazy, 'raw', budget, s, { ledger: 'focus' }), renderRecall(eager, 'raw', budget, s, { ledger: 'focus' }), `tail budget=${budget}`);
    const stillLazy = lazy.sessions.filter((g) => typeof Object.getOwnPropertyDescriptor(g, 'turns')?.get === 'function').length;
    if (stillLazy > maxStillLazy) maxStillLazy = stillLazy;
  }
  for (let budget = 220; budget <= 480; budget += 20) {
    const eagerS = s.recall({ query: 'alpha', limit: 30, passages: true, since: '2026-12-04T00:00:00.000Z', lazySessions: false });
    const lazyS = s.recall({ query: 'alpha', limit: 30, passages: true, since: '2026-12-04T00:00:00.000Z', lazySessions: true });
    assert.equal(renderRecall(lazyS, 'raw', budget, s, { ledger: 'focus' }), renderRecall(eagerS, 'raw', budget, s, { ledger: 'focus' }), `since budget=${budget}`);
  }

  assert.ok(eventLookups > 0, `expected fast-omit eventStmt > 0, got ${eventLookups}`);
  assert.ok(prevUserLookups > 0, `expected prevUserStmt > 0, got ${prevUserLookups}`);
  assert.ok(earlierLookups > 0 && earlierHits > 0, `expected earlierStmt exercised (${earlierLookups}/${earlierHits})`);
  assert.ok(cPrevUserHits > 0 && localFitted, `expected target-local/machine prevUserStmt (${cPrevUserHits}) and fit (${localFitted})`);
  assert.ok(maxStillLazy > 0, `expected unmaterialized lazy sessions > 0, got ${maxStillLazy}`);
  // bestWindow(width <= 0) 가 음수 카운트로 언더플로하지 않는다
  assert.equal(bestWindow('alpha beta gamma', ['alpha'], 0), '…');
});
