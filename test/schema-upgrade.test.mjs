import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

// 스키마 1~3 → 4 갱신(패시지 색인 재생성)은 1,000건씩 따로 커밋하고, 시간 상한(upgradeMs)이 지나면 멈춘다.
// 어떻게 끊기고 이어 가든 끝난 색인은 처음부터 스키마 4로 만든 뱅크와 같아야 한다.

const N = 2600;
/** 결정적인 원문: 중복 조각, 도구 줄, 한글, 커밋 해시(정규화 전 식별자), 여러 조각으로 나뉘는 긴 글 */
function rows(n = N, from = 0) {
  const out = [];
  for (let i = from; i < from + n; i++) {
    const role = i % 11 === 0 ? 'tool' : i % 2 ? 'agent' : 'user';
    let text = `message ${i % 37} about topic ${i % 53}: deploy ${(i * 2654435761 >>> 0).toString(16).padStart(8, '0')} 회의 ${i % 7}번`;
    if (i % 5 === 0) text = 'the same repeated line for every fifth message';
    if (i % 97 === 0) text = `${'long paragraph about hiking and weekend plans. '.repeat(60)} end ${i}`;
    out.push({ role, text, session: `s${Math.floor(i / 20)}`, ts: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() });
  }
  return out;
}

/** 패시지 색인의 내용(행 id 는 빼고 비교) @param {string} file */
function snapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = (sql) => db.prepare(sql).all().map((r) => JSON.stringify(r)).sort();
    return {
      version: db.prepare('PRAGMA user_version').get().user_version,
      tables: db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_data' AND name NOT LIKE '%_idx' AND name NOT LIKE '%_content' AND name NOT LIKE '%_docsize' AND name NOT LIKE '%_config' ORDER BY name").all().map((r) => r.name),
      passages: all('SELECT event_id, ts, role, session, start_pos, end_pos, family_hash, dup_count, text FROM passages'),
      occurrences: all('SELECT p.family_hash, o.event_id, o.start_pos, o.end_pos FROM passage_occurrences o JOIN passages p ON p.id = o.passage_id'),
      literals: all('SELECT l.literal, o.event_id, o.start_pos FROM passage_literals l JOIN passage_occurrences o ON o.id = l.occurrence_id'),
      words: all('SELECT p.family_hash, w.text FROM pass_words w JOIN passages p ON p.id = w.rowid'),
      ko: all('SELECT p.family_hash, k.text FROM pass_ko k JOIN passages p ON p.id = k.rowid'),
      fk: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

/** 스키마 4 뱅크를 만들고 옛 스키마(3 또는 2)로 되돌린다. 옛 패시지 표 내용은 갱신이 버리므로 상관없다 */
function legacyBank(t, version, list = rows()) {
  const file = path.join(tmpHome(t), 'banks', 'b.db');
  const s = new Store({ file, bank: 'b' });
  s.importEvents(list);
  s.close();
  const raw = new DatabaseSync(file);
  raw.exec('DROP TABLE passage_literals; DROP TABLE passage_occurrences;');
  if (version === 2) raw.exec('DROP TABLE passages; DROP TABLE pass_words; DROP TABLE pass_ko;');
  else raw.exec('ALTER TABLE passages RENAME COLUMN family_hash TO hash;');
  raw.exec(`PRAGMA user_version = ${version}`);
  raw.close();
  return file;
}

/** 같은 원문을 처음부터 스키마 4로 넣은 뱅크의 색인 */
function reference(t, list = rows()) {
  const file = path.join(tmpHome(t), 'ref.db');
  const s = new Store({ file, bank: 'b' });
  s.importEvents(list);
  s.close();
  return snapshot(file);
}

const version = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
};

test('스키마 갱신: 시간 상한 0 으로 한 덩어리씩 이어 가도 처음부터 만든 색인과 같고, 갱신 중에는 패시지 회상을 거절한다', (t) => {
  const ref = reference(t);
  for (const v of [3, 2]) {
    const file = legacyBank(t, v);
    let steps = 0;
    for (;;) {
      const s = new Store({ file, bank: 'b', upgradeMs: 0 });
      steps++;
      const pending = s.upgradePending;
      if (pending) {
        assert.equal(s.passagesReady(), false);
        assert.ok(pending.done > 0 && pending.done < pending.total, JSON.stringify(pending));
        assert.equal(pending.total, N);
        assert.throws(() => s.recall({ query: 'hiking', passages: true }), /색인 갱신이 끝나지 않음/);
        // 원문 검색(passages 아님)과 상태는 갱신 중에도 쓴다
        assert.ok(s.recall({ query: 'hiking' }).sessions.length > 0);
      }
      s.close();
      if (!pending) break;
      assert.equal(version(file), v, '갱신이 끝나기 전에는 스키마 버전이 그대로');
    }
    assert.equal(steps, Math.ceil(N / 1000) + (N % 1000 === 0 ? 1 : 0));
    assert.deepEqual(snapshot(file), ref, `스키마 ${v}`);
  }
});

test('스키마 갱신: 갱신 중에 넣은 원문은 갱신이 이어서 색인하고, 다른 프로세스가 갱신을 끝내면 열린 저장소도 패시지 회상을 쓴다', (t) => {
  const base = rows();
  const extra = rows(5, N);
  const file = legacyBank(t, 3, base);
  const hook = new Store({ file, bank: 'b', upgradeMs: 0 });
  assert.ok(hook.upgradePending);
  hook.importEvents(extra.slice(0, 3));
  // 다른 프로세스(훅 밖의 CLI)가 끝까지 갱신한다
  const cli = new Store({ file, bank: 'b' });
  assert.equal(cli.upgradePending, null);
  assert.equal(version(file), 4);
  // 갱신 중으로 열었던 저장소: 이제 색인을 쓰고, 새 원문도 바로 색인한다
  assert.equal(hook.passagesReady(), true);
  hook.importEvents(extra.slice(3));
  assert.ok(hook.recall({ query: 'hiking', passages: true }).sessions.length > 0);
  hook.close();
  cli.close();
  assert.deepEqual(snapshot(file), reference(t, [...base, ...extra]));
  // 갱신 뒤 새 패시지 id 가 옛 id 와 겹치지 않는다(AUTOINCREMENT 순번이 표 이름과 함께 옮겨졌다)
  const db = new DatabaseSync(file, { readOnly: true });
  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'passages'").get();
  const max = db.prepare('SELECT max(id) AS m FROM passages').get().m;
  db.close();
  assert.ok(seq && seq.seq >= max, JSON.stringify({ seq, max }));
});

test('스키마 갱신: 갱신하던 프로세스를 강제로 끝내도 다시 열면 이어서 끝내고 색인이 같다', async (t) => {
  const file = legacyBank(t, 3);
  const ref = reference(t);
  // 갱신 도중(첫 덩어리 커밋 뒤) 강제 종료
  const child = spawn(process.execPath, ['-e', `
    import('${new URL('../src/store.mjs', import.meta.url).href}').then(({ Store }) => {
      const s = new Store({ file: ${JSON.stringify(file)}, bank: 'b', upgradeMs: 0 });
      process.stdout.write('step\\n');
      s.close();
      setInterval(() => new Store({ file: ${JSON.stringify(file)}, bank: 'b' }), 1);
    });
  `]);
  await new Promise((resolve) => child.stdout.once('data', resolve));
  child.kill('SIGKILL');
  await new Promise((resolve) => child.once('exit', resolve));
  const s = new Store({ file, bank: 'b' });
  s.close();
  assert.deepEqual(snapshot(file), ref);
});

test('스키마 갱신: 0.9.5~0.9.8 이 갱신 중인 뱅크를 처음부터 다시 만들어 스키마 4로 올렸으면 남은 _next 표를 지운다', (t) => {
  const file = legacyBank(t, 3);
  new Store({ file, bank: 'b', upgradeMs: 0 }).close();
  // 이전 버전의 갱신 흉내: 옛 표를 지우고 새로 만든 뒤 user_version 4(_next 표와 진행 표는 모른다)
  const fresh = path.join(tmpHome(t), 'fresh.db');
  new Store({ file: fresh, bank: 'b' }).close();
  const raw = new DatabaseSync(file);
  const src = new DatabaseSync(fresh, { readOnly: true });
  const ddl = src.prepare("SELECT sql FROM sqlite_master WHERE name IN ('passages', 'pass_words', 'pass_ko', 'passage_occurrences', 'passage_literals', 'passages_event', 'occurrence_passage') ORDER BY rowid").all().map((r) => r.sql);
  src.close();
  raw.exec('DROP TABLE pass_words; DROP TABLE pass_ko; DROP TABLE passages;');
  for (const sql of ddl) raw.exec(sql);
  raw.exec('PRAGMA user_version = 4');
  raw.close();
  const s = new Store({ file, bank: 'b' });
  const names = s.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_next%' OR name = 'schema_upgrade'").all();
  s.close();
  assert.deepEqual(names, []);
});

test('스키마 갱신: auto-recall 훅은 상한 안에 못 끝내면 회상 대신 한 줄 안내를 붙이고, 다음 훅들이 이어서 끝낸다', (t) => {
  const file = legacyBank(t, 3);
  const home = path.dirname(path.dirname(file));
  const env = { ...process.env, ALC_HOME: home, ALC_UPGRADE_MS: '0', ALC_TZ: 'UTC' };
  delete env.ALC_AUTO_RECALL;
  const hook = (extra = []) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'auto-recall', '--bank', 'b', '--prompt', 'weekend hiking plans', '--every-prompt', ...extra], { env, encoding: 'utf8' });
  const first = hook(['--hook-json']);
  assert.equal(first.status, 0, first.stderr);
  const ctx = JSON.parse(first.stdout).hookSpecificOutput.additionalContext;
  assert.match(ctx, /^Memory \(bank=b\) is rebuilding its search index after an update \(1,000 of 2,600 events, 38%\), so memory was not searched/);
  assert.match(ctx, /state --bank b\n$/);
  assert.equal(version(file), 3);
  let out = '';
  for (let i = 0; i < 5 && version(file) === 3; i++) out = hook().stdout;
  assert.equal(version(file), 4);
  assert.doesNotMatch(out, /rebuilding its search index/);
  assert.match(out, /hiking/);
});

test('스키마 갱신: doctor 는 갱신이 남은 뱅크와 끝내는 명령을 알리고, 실패로 보지 않는다', (t) => {
  const file = legacyBank(t, 3, rows(30));
  const home = path.dirname(path.dirname(file));
  const doctor = () => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'doctor'], { env: { ...process.env, ALC_HOME: home }, encoding: 'utf8' });
  const before = doctor();
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /\[통과\] 뱅크 스키마: 갱신이 남은 뱅크 b: .*state --bank b/);
  new Store({ file, bank: 'b' }).close();
  assert.match(doctor().stdout, /\[통과\] 뱅크 스키마: 갱신이 남은 뱅크 없음/);
});
