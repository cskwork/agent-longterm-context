import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from '../src/sqlite.mjs';
import { Store } from '../src/store.mjs';
import { memStore, tmpHome } from './helpers.mjs';

const earlier = '2026-11-01T12:00:00.000Z';
const later = '2026-11-02T12:00:00.000Z';
const policy = 'Nimbus snapshot retention policy requires seven days.';
const recall = (s, query, options = {}) => s.recall({ query, passages: true, ...options });
const ids = (r) => r.events.map((e) => e.id);

function addPair(s, oldText = policy, newText = policy) {
  // 과거 세션을 나중에 가져와도 발화 시각과 원래 세션 귀속을 보존해야 한다.
  const [newId, oldId] = s.importEvents([
    { ts: later, role: 'agent', session: 'new', text: newText },
    { ts: earlier, role: 'user', session: 'old', text: oldText },
  ]);
  s.noteSession({ session: 'old', project: '/repo/old', kind: 'main', lastTs: earlier });
  s.noteSession({ session: 'new', project: '/repo/new', kind: 'main', lastTs: later });
  return { oldId, newId };
}

test('focus 중복 발화는 무필터로 한 번 표시하고 기간·프로젝트·제외 세션을 적용하면 해당 원문을 찾는다', (t) => {
  const s = memStore(t);
  const { oldId, newId } = addPair(s);
  const query = 'Nimbus snapshot retention';
  assert.deepEqual(ids(recall(s, query)), [newId]);
  for (const options of [
    { since: earlier, until: earlier },
    { project: '/repo/old', projectScope: 'only' },
    { skipSessions: ['new'] },
  ]) {
    const r = recall(s, query, options);
    assert.deepEqual(ids(r), [oldId], JSON.stringify(options));
    assert.deepEqual(r.events.map((e) => [e.ts, e.role, e.session]), [[earlier, 'user', 'old']]);
    assert.deepEqual(r.sessions.map((g) => g.session), ['old']);
  }
  assert.deepEqual(ids(recall(s, query, { skipSessions: ['new', 'old'] })), []);
  assert.deepEqual(ids(recall(s, query, { until: earlier, project: '/repo/new', projectScope: 'only' })), []);
});

test('focus 프로젝트 우선 모드는 다른 프로젝트의 같은 발화가 더 최근이어도 현재 프로젝트를 먼저 보여 준다', (t) => {
  const s = memStore(t);
  const { oldId } = addPair(s);
  const r = recall(s, 'snapshot', { project: '/repo/old', projectScope: 'prefer' });
  assert.equal(r.sessions[0]?.session, 'old');
  assert.equal(r.sessions[0].hits[0].id, oldId);
});

test('프로젝트 우선 순위를 정한 뒤 남긴 세션만 펼친다', (t) => {
  const s = memStore(t);
  for (const session of ['currentA', 'currentB', 'remoteA', 'remoteB', 'remoteC', 'untagged']) {
    s.log({ role: 'user', text: 'A detail before the match.', session, ts: earlier });
    s.log({ role: 'agent', text: `Nimbus snapshot ${session}`, session, ts: later });
    if (session !== 'untagged') s.noteSession({ session, project: session.startsWith('remote') ? '/remote' : '/current', kind: 'main', lastTs: later });
  }
  const loaded = [];
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => {
    const stmt = prepare(sql);
    if (sql.startsWith('SELECT * FROM events WHERE session = ?')) {
      const all = stmt.all.bind(stmt);
      stmt.all = (session) => { loaded.push(session); return all(session); };
    }
    return stmt;
  };
  for (const passages of [true, false]) {
    loaded.length = 0;
    const r = s.recall({ query: 'Nimbus', passages, project: '/current', projectScope: 'prefer', recency: { halfLifeDays: 2, weight: 1 } });
    assert.deepEqual(r.sessions.map((g) => g.session).sort(), ['currentA', 'currentB', 'untagged']);
    assert.deepEqual(loaded.sort(), ['currentA', 'currentB', 'untagged']);
    for (const group of r.sessions) {
      assert.equal(group.ts, earlier);
      assert.deepEqual(group.turns.map((e) => e.role), ['user', 'agent']);
    }
  }
});

test('focus 과거 커밋의 정확한 식별자는 해당 원문만 검색하고 범위 밖 식별자를 다른 원문에 귀속시키지 않는다', (t) => {
  const s = memStore(t);
  const deploy = (sha) => `Nimbus deployment commit ${sha} entered staging.`;
  const { oldId, newId } = addPair(s, deploy('a17c5e9f'), deploy('bc4129ea'));
  assert.deepEqual(ids(recall(s, 'a17c5e9f')), [oldId]);
  assert.deepEqual(ids(recall(s, 'bc4129ea')), [newId]);
  assert.equal(recall(s, 'Nimbus deploy A17C5E9F').events[0]?.id, oldId);
  assert.deepEqual(ids(recall(s, 'a17c5e9f', { since: later })), []);
  assert.deepEqual(ids(recall(s, 'bc4129ea', { project: '/repo/old', projectScope: 'only' })), []);
});

test('focus 발화 본문에 있는 과거 ISO 시각은 그 시각을 기록한 원문으로 연결된다', (t) => {
  const s = memStore(t);
  const { oldId, newId } = addPair(s, `Nimbus observed ${earlier}`, `Nimbus observed ${later}`);
  assert.deepEqual(ids(recall(s, earlier)), [oldId]);
  assert.deepEqual(ids(recall(s, later)), [newId]);
  assert.deepEqual(ids(recall(s, earlier, { skipSessions: ['old'] })), []);
});

test('focus 대체 검색어와 두 커밋을 묻는 질의에서 명시한 커밋의 출처가 합쳐지지 않는다', (t) => {
  const s = memStore(t);
  const { oldId, newId } = addPair(s, 'Nimbus deploy a17c5e9f', 'Nimbus deploy bc4129ea');
  assert.ok(ids(recall(s, 'Nimbus', { queries: ['a17c5e9f'] })).includes(oldId));
  assert.deepEqual(new Set(ids(recall(s, 'a17c5e9f bc4129ea'))), new Set([oldId, newId]));
  assert.deepEqual(new Set(ids(recall(s, 'Nimbus', { queries: ['a17c5e9f', 'bc4129ea'] }))), new Set([oldId, newId]));
  assert.deepEqual(ids(recall(s, 'Nimbus')), [newId]);
});

test('focus 근거 구간은 해당 발화의 절대 위치와 공백을 그대로 가리킨다', (t) => {
  const s = memStore(t);
  const prefix = (count) => Array.from({ length: count }, (_, i) => `memo${i}`).join(' ');
  const oldPassage = policy.replace('snapshot ', 'snapshot   ');
  const { oldId } = addPair(s, `${prefix(230)}\n\n${oldPassage}`, `${prefix(250)}\n\n${policy}`);
  const result = recall(s, 'Nimbus', { until: earlier });
  assert.deepEqual(ids(result), [oldId]);
  const [hit] = result.events;
  const body = s.event(oldId).text;
  assert.equal(hit.start_pos, body.indexOf(oldPassage));
  assert.equal(hit.end_pos, hit.start_pos + oldPassage.length);
  assert.equal(hit.passageText, body.slice(hit.start_pos, hit.end_pos));
});

test('스키마 3 뱅크를 두 번 열어도 최신 패시지에서 빠졌던 원문·커밋을 복구하고 발화 ID를 유지한다', (t) => {
  const file = path.join(tmpHome(t), 'v3.db');
  const open = () => new Store({ file, bank: 'legacy' });
  const initial = open();
  const { oldId, newId } = addPair(initial, 'Nimbus deploy a17c5e9f', 'Nimbus deploy bc4129ea');
  initial.close();
  const raw = new DatabaseSync(file);
  try {
    raw.exec(`
      DROP TABLE IF EXISTS passage_literals;
      DROP TABLE IF EXISTS passage_occurrences;
      ALTER TABLE passages RENAME COLUMN family_hash TO hash;
      PRAGMA user_version = 3;
    `);
    // v0.9.4는 서로 다른 커밋이 같은 해시라서 최신 본문만 패시지 색인에 남긴다.
    assert.deepEqual(raw.prepare('SELECT event_id FROM passages').all().map((r) => r.event_id), [newId]);
    assert.equal(raw.prepare('SELECT count(*) AS n FROM pass_words WHERE pass_words MATCH ?').get('a17c5e9f').n, 0);
  } finally {
    raw.close();
  }
  for (let i = 0; i < 2; i++) {
    const reopened = open();
    try {
      assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 4);
      assert.deepEqual(ids(recall(reopened, 'Nimbus')), [newId]);
      assert.deepEqual(ids(recall(reopened, 'a17c5e9f')), [oldId]);
      assert.deepEqual(ids(recall(reopened, 'Nimbus', { until: earlier })), [oldId]);
      assert.equal(reopened.stats().events, 2);
    } finally {
      reopened.close();
    }
  }
});
