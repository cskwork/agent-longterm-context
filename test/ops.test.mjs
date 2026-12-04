// 상태 연산의 의미
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, manualClock, memStore } from './helpers.mjs';

const ids = (st) => st.items.map((i) => i.id).sort((a, b) => a - b);

test('ADD 는 active 항목을 만들고 상태에 나타난다', (t) => {
  const s = memStore(t);
  const r = s.apply({ ops: [add('저장소', 'SQLite 를 쓴다')] });
  assert.deepEqual(r.results, [{ op: 'ADD', item: 1 }]);
  const st = s.state();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].status, 'active');
  assert.equal(st.items[0].certainty, 'confirmed');
  assert.equal(st.items[0].branch, 'main');
});

test('UPDATE 는 새 버전을 만들고 이전 버전을 superseded 로 돌린다', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('저장소', 'SQLite 를 쓴다')] });
  const r = s.apply({ ops: [{ op: 'UPDATE', id: 1, body: 'SQLite + WAL', certainty: 'confirmed', reason: '사용자 정정' }] });
  assert.deepEqual(r.results[0], { op: 'UPDATE', item: 2, from: 1, superseded: true });
  assert.equal(s.item(1).status, 'superseded');
  const v2 = s.item(2);
  assert.equal(v2.prev_id, 1);
  assert.equal(v2.subject, '저장소', '바꾸지 않은 필드는 이어받는다');
  assert.deepEqual(ids(s.state()), [2]);
  // 대체된 버전은 더 바꿀 수 없고, 오류가 현재 버전을 알려 준다
  assert.throws(() => s.apply({ ops: [{ op: 'UPDATE', id: 1, body: 'x', certainty: 'confirmed' }] }), /superseded.*현재 버전: #2/);
});

test('UPDATE 에 바꿀 내용이 없으면 오류', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('a', 'b')] });
  assert.throws(() => s.apply({ ops: [{ op: 'UPDATE', id: 1, certainty: 'confirmed' }] }), /바꿀 내용/);
});

test('CONFIRM 은 inferred 를 confirmed 로 바꾸고 이미 확정이면 오류', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('의도', '빠른 설치를 원하는 듯', { kind: 'intent', certainty: 'inferred' })] });
  assert.equal(s.state().items[0].certainty, 'inferred');
  s.apply({ ops: [{ op: 'CONFIRM', id: 1 }], event: { role: 'user', text: '맞아, 설치가 빨라야 해' } });
  const it = s.state().items[0];
  assert.equal(it.certainty, 'confirmed');
  assert.deepEqual(it.sources, [1], 'CONFIRM 근거 발언이 출처로 남는다');
  assert.throws(() => s.apply({ ops: [{ op: 'CONFIRM', id: 1 }] }), /이미 confirmed/);
});

test('REJECT 는 항목을 rejected 로 돌리고 상태에서 뺀다. reason 필수', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('의도', '다크 모드를 원함', { kind: 'intent', certainty: 'inferred' })] });
  assert.throws(() => s.apply({ ops: [{ op: 'REJECT', id: 1 }] }), /reason/);
  s.apply({ ops: [{ op: 'REJECT', id: 1, reason: '사용자가 아니라고 함' }] });
  assert.equal(s.item(1).status, 'rejected');
  assert.equal(s.state().items.length, 0);
  assert.throws(() => s.apply({ ops: [{ op: 'CONFIRM', id: 1 }] }), /rejected/);
});

test('LINK: ref 로 같은 호출의 새 항목을 가리키고, 중복·자기 연결은 오류', (t) => {
  const s = memStore(t);
  const r = s.apply({
    ops: [
      add('원인', '요약이 세부를 잃었다', { kind: 'fact', ref: 'cause' }),
      add('결정', '원문 검색을 함께 쓴다', { ref: 'eff' }),
      { op: 'LINK', from: '$cause', to: '$eff', rel: 'causes' },
    ],
  });
  assert.deepEqual(r.refs, { cause: 1, eff: 2 });
  assert.deepEqual(r.results[2], { op: 'LINK', link: 1, from: 1, to: 2, rel: 'causes' });
  assert.throws(() => s.apply({ ops: [{ op: 'LINK', from: 1, to: 2, rel: 'causes' }] }), /이미 있음/);
  assert.throws(() => s.apply({ ops: [{ op: 'LINK', from: 1, to: 1, rel: 'related' }] }), /자기 자신/);
  assert.throws(() => s.apply({ ops: [{ op: 'LINK', from: '$nope', to: 1, rel: 'related' }] }), /ref \$nope/);
  const h = s.history(2);
  assert.equal(h.links.length, 1);
});

test('BRANCH: 분기 안의 UPDATE 는 main 을 바꾸지 않고 분기 시야에서만 대체한다', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('결제', '카드만'), add('배송', '택배')] });
  s.apply({ ops: [{ op: 'BRANCH', branch: 'alt-pay', reason: '계좌이체 검토' }] });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: '카드 + 계좌이체', certainty: 'inferred', branch: 'alt-pay' }, add('수수료', '이체 수수료는 판매자 부담', { branch: 'alt-pay', certainty: 'inferred' })] });
  assert.equal(s.item(1).status, 'active', 'main 항목은 그대로');
  assert.deepEqual(ids(s.state()), [1, 2]);
  assert.deepEqual(ids(s.state({ branch: 'alt-pay' })), [2, 3, 4], '분기 시야: #1 대신 #3, 분기 항목 #4');
  // 같은 분기에서 같은 main 항목을 두 번 대체하면 오류
  assert.throws(() => s.apply({ ops: [{ op: 'UPDATE', id: 1, body: 'y', certainty: 'inferred', branch: 'alt-pay' }] }), /이미 #3 로 대체됨/);
  assert.equal(s.state().branches.length, 1);
});

test('MERGE: 분기 항목을 main 에 합치고, 대체되던 main 항목은 superseded, 분기 항목은 merged', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('결제', '카드만'), add('배송', '택배')] });
  s.apply({ ops: [{ op: 'BRANCH', branch: 'alt-pay' }] });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: '카드 + 계좌이체', certainty: 'confirmed', branch: 'alt-pay' }, add('수수료', '판매자 부담', { branch: 'alt-pay' })] });
  const r = s.apply({ ops: [{ op: 'MERGE', branch: 'alt-pay', reason: '사용자 승인' }] });
  assert.deepEqual(r.results[0].items, [{ from: 3, to: 5 }, { from: 4, to: 6 }]);
  assert.deepEqual(r.results[0].superseded, [1]);
  assert.equal(s.item(1).status, 'superseded');
  assert.equal(s.item(3).status, 'merged');
  assert.equal(s.item(5).prev_id, 3);
  const st = s.state();
  assert.deepEqual(ids(st), [2, 5, 6]);
  assert.equal(st.branches.length, 0);
  assert.throws(() => s.state({ branch: 'alt-pay' }), /merged 상태/);
  // 계보는 main #1 → 분기 #3 → main #5 로 이어진다
  assert.deepEqual(s.history(5).lineage.map((v) => v.id), [1, 3, 5]);
});

test('MERGE 충돌: 분기 이후 main 에서 같은 항목이 바뀌었으면 거부하고 아무것도 바꾸지 않는다', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('결제', '카드만')] });
  s.apply({ ops: [{ op: 'BRANCH', branch: 'b1' }] });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: '분기안', certainty: 'confirmed', branch: 'b1' }] });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: 'main 에서 바뀜', certainty: 'confirmed' }] });
  assert.throws(() => s.apply({ ops: [{ op: 'MERGE', branch: 'b1' }] }), /CONFLICT|합칠 수 없음/);
  assert.equal(s.item(2).status, 'active');
  assert.equal(s.state({ branch: 'b1' }).branch, 'b1', '분기는 여전히 열려 있다');
});

test('REJECT branch: 분기를 폐기하고 분기 항목을 rejected 로', (t) => {
  const s = memStore(t);
  s.apply({ ops: [{ op: 'BRANCH', branch: 'try' }, add('실험', '대안 A', { branch: 'try' })] });
  const r = s.apply({ ops: [{ op: 'REJECT', branch: 'try', reason: '대안 A 기각' }] });
  assert.deepEqual(r.results[0], { op: 'REJECT', branch: 'try', rejectedItems: [1] });
  assert.equal(s.item(1).status, 'rejected');
  assert.throws(() => s.apply({ ops: [add('x', 'y', { branch: 'try' })] }), /abandoned/);
  assert.throws(() => s.apply({ ops: [{ op: 'REJECT', id: 1, branch: 'try', reason: 'x' }] }), /정확히 하나/);
});

test('STATE at / DIFF: 과거 시점 상태를 연산 기록으로 복원한다', (t) => {
  const clock = manualClock('2026-03-01T00:00:00.000Z');
  const s = memStore(t, clock);
  s.apply({ ops: [add('결제', '카드만'), add('추측', '모바일 우선', { kind: 'intent', certainty: 'inferred' })] });
  clock.set('2026-03-05T00:00:00.000Z');
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: '카드 + 계좌이체', certainty: 'confirmed' }, { op: 'CONFIRM', id: 2 }] });
  clock.set('2026-03-10T00:00:00.000Z');

  const past = s.state({ at: '2026-03-02' });
  assert.deepEqual(ids(past), [1, 2]);
  assert.equal(past.items.find((i) => i.id === 2).certainty, 'inferred', '그 시점엔 아직 추론');
  assert.equal(past.items.find((i) => i.id === 1).status, 'active');
  assert.deepEqual(ids(s.state({ at: '2026-02-01' })), [], '생성 전');
  assert.deepEqual(ids(s.state()), [2, 3]);

  const d = s.diff({ from: '2026-03-02', to: '2026-03-06' });
  assert.deepEqual(d.added.map((i) => [i.id, i.replaces]), [[3, [1]]]);
  assert.deepEqual(d.removed.map((i) => [i.id, i.statusNow]), [[1, 'superseded']]);
  assert.deepEqual(d.certaintyChanged.map((i) => i.id), [2]);
  assert.throws(() => s.diff({ from: '2026-03-06', to: '2026-03-02' }), /늦음/);
});

test('출처: event 를 주면 같은 트랜잭션에 원문이 남고 연산의 출처가 된다', (t) => {
  const s = memStore(t);
  const e1 = s.log({ role: 'user', text: '먼저 남긴 원문' });
  const r = s.apply({ ops: [add('a', 'b'), add('c', 'd', { events: [e1.id] })], event: { role: 'user', text: '이걸로 하자' } });
  assert.equal(r.event, 2);
  const src = s.sourcesFor([1, 2]);
  assert.deepEqual(src.get(1), [2]);
  assert.deepEqual(src.get(2), [1], 'events 를 명시하면 그것만');
  assert.throws(() => s.apply({ ops: [add('x', 'y', { events: [999] })] }), /ev#999/);
});

test('history: 계보 전체(PREV/NEXT), 연산, 출처 원문', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('저장소', 'SQLite')], event: { role: 'user', text: 'SQLite 로' } });
  s.apply({ ops: [{ op: 'UPDATE', id: 1, body: 'SQLite + WAL', certainty: 'confirmed', reason: '동시 접근' }] });
  s.apply({ ops: [{ op: 'UPDATE', id: 2, body: 'SQLite + WAL + busy_timeout', certainty: 'confirmed' }] });
  for (const id of [1, 2, 3]) {
    const h = s.history(id);
    assert.deepEqual(h.lineage.map((v) => v.id), [1, 2, 3], `#${id} 에서 시작해도 같은 계보`);
  }
  const h = s.history(2);
  assert.deepEqual(h.ops.map((o) => o.op), ['ADD', 'UPDATE', 'UPDATE']);
  assert.equal(h.ops[1].reason, '동시 접근');
  assert.deepEqual(h.events.map((e) => e.text), ['SQLite 로']);
  assert.throws(() => s.history(99), /#99 가 없음/);
});
