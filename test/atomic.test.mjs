// 원자성과 append-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.mjs';
import { add, memStore, tmpHome } from './helpers.mjs';

test('연산 하나가 실패하면 같은 호출의 앞 연산과 event 까지 모두 되돌린다', (t) => {
  const s = memStore(t);
  s.apply({ ops: [add('기존', '그대로 있어야 함')] });
  const before = s.stats();
  assert.throws(
    () =>
      s.apply({
        event: { role: 'user', text: '되돌려져야 할 원문' },
        ops: [
          add('새 항목', '들어가면 안 됨'),
          { op: 'UPDATE', id: 1, body: '바뀌면 안 됨', certainty: 'confirmed' },
          { op: 'CONFIRM', id: 999 },
        ],
      }),
    (err) => {
      assert.match(err.message, /ops\[2\] CONFIRM: 항목 #999 가 없음/);
      assert.match(err.message, /하나도 반영되지 않음/);
      return true;
    },
  );
  assert.deepEqual(s.stats(), before);
  assert.equal(s.item(1).status, 'active');
  assert.equal(s.recall({ query: '되돌려져야' }).events.length, 0, 'FTS 색인도 되돌려진다');
  // 실패 뒤에도 정상 동작
  s.apply({ ops: [add('다음', '정상')] });
  assert.equal(s.state().items.length, 2);
});

test('잘못된 값(형식)도 트랜잭션 안에서 거부되고 롤백된다', (t) => {
  const s = memStore(t);
  assert.throws(() => s.apply({ ops: [add('a', 'b'), { op: 'ADD', kind: 'opinion', subject: 'x', body: 'y', certainty: 'confirmed' }] }), /kind 는 constraint/);
  assert.throws(() => s.apply({ ops: [add('a', 'b', { certainty: 'maybe' })] }), /certainty/);
  assert.throws(() => s.apply({ ops: [{ op: 'DELETE', id: 1 }] }), /op 는 ADD/);
  assert.throws(() => s.apply({ ops: [] }), /1개 이상/);
  assert.throws(() => s.apply({ ops: [add('', 'b')] }), /subject/);
  assert.equal(s.stats().items, 0);
});

test('events 와 ops 는 append-only (수정·삭제 트리거)', (t) => {
  const s = memStore(t);
  s.log({ role: 'user', text: '원문' });
  s.apply({ ops: [add('a', 'b')] });
  assert.throws(() => s.db.exec("UPDATE events SET text = 'x'"), /append-only/);
  assert.throws(() => s.db.exec('DELETE FROM events'), /append-only/);
  assert.throws(() => s.db.exec("UPDATE ops SET reason = 'x'"), /append-only/);
  assert.throws(() => s.db.exec('DELETE FROM ops'), /append-only/);
});

test('파일 뱅크: 다시 열어도 상태가 유지되고, 뱅크끼리 섞이지 않는다', (t) => {
  const home = tmpHome(t);
  const a = Store.open({ home, bank: 'proj-a' });
  a.apply({ ops: [add('a', '프로젝트 A 결정')] });
  a.close();
  const b = Store.open({ home, bank: 'proj-b' });
  assert.equal(b.state().items.length, 0);
  b.close();
  const a2 = Store.open({ home, bank: 'proj-a' });
  assert.equal(a2.state().items[0].body, '프로젝트 A 결정');
  a2.close();
});
