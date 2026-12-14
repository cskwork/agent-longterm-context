// 사용자 원장: 회상 결과를 세션별·날짜순으로 보여 주는 방식
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_FULL_CAP, bestWindow, dateLabel, daysBefore, packLedger } from '../src/ledger.mjs';
import { estimateTokens } from '../src/tokens.mjs';
import { renderRead, renderRecall } from '../src/tools.mjs';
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

test('원장: 전체 1위의 전문 상한·길이 표시·예산 생략은 에이전트·도구·시스템 발화에 적용된다', () => {
  for (const role of ['agent', 'tool', 'system']) {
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

test('긴 인계 노트의 검색 결과는 질의 대목과 원문 ID를 보존하고 주변의 무관한 대화는 싣지 않는다', (t) => {
  const s = memStore(t);
  const body = `${'routine detail '.repeat(650)}orion checkpoint is lilac. ${'closing detail '.repeat(320)}END_OF_NOTE`;
  const [, id] = session(s, 'notes', NOW, [['user', 'irrelevant conversation'], ['note', body], ['agent', 'unrelated answer']]);
  for (const ledger of ['session', 'hits', 'focus']) {
    const r = s.recall({ query: 'orion checkpoint', passages: ledger === 'focus' });
    const text = renderRecall(r, 'raw', 3000, s, { ledger });
    const line = text.split('\n').find((l) => l.startsWith(`▶ ev#${id} note`));
    assert.match(line, /orion checkpoint is lilac/);
    assert.match(line, /자 중 일부/);
    assert.ok(line.length < 230);
    assert.doesNotMatch(text, /irrelevant conversation|unrelated answer|END_OF_NOTE/);
  }
  const evs = s.read({ ids: [id], around: 0 });
  assert.equal(evs[0].text, body);
  assert.match(renderRead(evs, 5000), /END_OF_NOTE/);
});

test('일반 근거와 여러 긴 노트가 함께 걸리면 노트 발췌가 원장 예산을 독점하지 않는다', (t) => {
  const s = memStore(t);
  session(s, 'direct', NOW, [['user', 'checkpoint original decision violet']]);
  for (let i = 0; i < 14; i++) {
    session(s, `handoff-${i}`, NOW, [['note', `${'진행 기록 '.repeat(350)}checkpoint ${i} ${'인계 문구 '.repeat(80)}`]]);
  }
  for (const ledger of ['session', 'hits', 'focus']) {
    const r = s.recall({ query: 'checkpoint', passages: ledger === 'focus' });
    const out = renderRecall(r, 'raw', 3000, s, { ledger });
    assert.match(out, /checkpoint original decision violet/);
    const notes = out.split('\n').filter((l) => /^▶ ev#\d+ note/.test(l));
    assert.ok(notes.length > 0 && notes.length < 14, ledger);
    assert.ok(notes.reduce((sum, l) => sum + estimateTokens(l) + 1, 0) <= 300, ledger);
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
