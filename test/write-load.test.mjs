// 다른 세션이 계속 쓰는 동안의 회상: 틀 줄 캐시 고정과 WAL 크기 상한
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.mjs';
import { tmpHome } from './helpers.mjs';

test('freezeTemplates: 고정하면 새 원문이 들어와도 틀 줄 캐시를 그대로 쓰고, 풀면 다시 센다', () => {
  const s = Store.open({ home: tmpHome(), bank: 'h' });
  try {
    const line = 'relay header from the automation tool says hello';
    for (let i = 0; i < 2; i++) s.log({ role: 'user', text: `${line}\nquestion ${i} about something`, session: 's' });
    s.freezeTemplates(true);
    assert.equal(s.templateLineSet().size, 0);
    s.log({ role: 'user', text: `${line}\nquestion 2 about something`, session: 's' });
    assert.equal(s.templateLineSet().size, 0, '고정 중에는 새 원문으로 캐시를 비우지 않는다');
    s.freezeTemplates(false);
    assert.equal(s.templateLineSet().size, 1, '풀면 마지막 원문 id 가 바뀐 것을 보고 다시 센다');
  } finally {
    s.close();
  }
});

test('WAL: 체크포인트로 다시 쓰일 때 64MB 로 줄이도록 journal_size_limit 를 건다', () => {
  const s = Store.open({ home: tmpHome(), bank: 'h' });
  try {
    assert.equal(/** @type {any} */ (s.db.prepare('PRAGMA journal_size_limit').get()).journal_size_limit, 64 * 1024 * 1024);
    s.log({ role: 'user', text: 'one write goes through tx and the WAL size check', session: 's' });
  } finally {
    s.close();
  }
});
