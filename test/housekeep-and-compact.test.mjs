// 외부/contentless FTS5 색인, archive --compact --vacuum, 로그·커서·마커 정리(housekeep)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { housekeep, trimLogFile } from '../src/housekeep.mjs';
import { bankFile } from '../src/paths.mjs';
import { Store } from '../src/store.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

test('새 뱅크는 events_fts(외부 본문)와 events_words·pass_words·pass_ko(contentless)로 중복 _content 표를 만들지 않는다', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home, bank: 'compact-new' });
  t.after(() => store.close());

  store.log({ role: 'user', text: '결제 웹훅 재시도는 3회로 고정한다', session: 's1' });
  store.log({ role: 'user', text: '결제 웹훅 재시도는 3회로 고정한다', session: 's2' }); // 동일 패시지 중복
  store.log({ role: 'user', text: '결제 웹훅 재시도는 5회로 고정한다', session: 's3' }); // 같은 family_hash, 숫자만 변경

  const tables = new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  for (const redundant of ['events_fts_content', 'events_words_content', 'pass_words_content', 'pass_ko_content']) {
    assert.equal(tables.has(redundant), false, `${redundant} 는 생성되지 않아야 함`);
  }
  const ddls = Object.fromEntries(store.db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('events_fts','events_words','pass_words','pass_ko')").all().map((r) => [r.name, r.sql]));
  assert.match(ddls.events_fts, /content\s*=\s*'events'/);
  assert.match(ddls.events_words, /content\s*=\s*''/);
  assert.match(ddls.pass_words, /contentless_delete\s*=\s*1/);
  assert.match(ddls.pass_ko, /contentless_delete\s*=\s*1/);

  // 패시지·원문 검색 모두 정상 동작
  assert.ok(store.recall({ query: '웹훅 재시도', passages: true }).events.length >= 1);
  assert.ok(store.recall({ query: '웹훅 재시도', passages: false }).events.length >= 1);
});

test('archive --compact --vacuum 은 구형 중복 _content FTS5 표 4개를 모두 압축해 크기를 줄이고 검색 결과를 유지한다', (t) => {
  const home = tmpHome(t);
  const file = bankFile(home, 'legacy');
  const store = new Store({ file, bank: 'legacy' });
  // 구형 뱅크처럼 standalone FTS5 표 4개로 되돌린 뒤 데이터를 넣는다
  store.db.exec(`
    DROP TABLE events_fts;
    DROP TABLE events_words;
    DROP TABLE pass_words;
    DROP TABLE pass_ko;
    CREATE VIRTUAL TABLE events_fts USING fts5(text, tokenize = 'trigram');
    CREATE VIRTUAL TABLE events_words USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE pass_words USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE pass_ko USING fts5(text, tokenize = 'unicode61');
  `);
  for (let i = 0; i < 60; i++) {
    store.log({ role: 'user', text: `레거시 압축 시험 항목 ${i}: stripe webhook retry policy payload ${'data '.repeat(80)}`, session: `s${i}` });
  }
  const beforeKo = store.recall({ query: '레거시 압축 시험 항목 42', passages: true }).events.map((e) => e.id);
  const beforeEn = store.recall({ query: 'stripe webhook retry', passages: false }).events.map((e) => e.id);
  store.close();

  const beforeSize = fs.statSync(file).size;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'archive.mjs'), '--compact', '--vacuum'], {
    env: { ...process.env, ALC_HOME: home }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const afterSize = fs.statSync(file).size;
  assert.ok(afterSize < beforeSize, `압축 후 크기가 줄어야 함 (${beforeSize} -> ${afterSize})`);

  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name));
    for (const redundant of ['events_fts_content', 'events_words_content', 'pass_words_content', 'pass_ko_content']) {
      assert.equal(tables.has(redundant), false, `${redundant} 가 제거되어야 함`);
    }
  } finally { db.close(); }

  const reopened = new Store({ file, bank: 'legacy' });
  t.after(() => reopened.close());
  assert.deepEqual(reopened.recall({ query: '레거시 압축 시험 항목 42', passages: true }).events.map((e) => e.id), beforeKo);
  assert.deepEqual(reopened.recall({ query: 'stripe webhook retry', passages: false }).events.map((e) => e.id), beforeEn);

  // 두 번째 실행은 멱등(no-op)
  const r2 = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'archive.mjs'), '--compact'], {
    env: { ...process.env, ALC_HOME: home }, encoding: 'utf8',
  });
  assert.equal(r2.status, 0, r2.stderr);
});

test('trimLogFile 과 housekeep: 초과 로그 줄 경계 절단, 만료된 고아 커서·마커만 삭제하고 활성 파일은 보존한다', (t) => {
  const home = tmpHome(t);
  const now = Date.parse('2026-12-28T00:00:00Z');
  const oldDate = new Date(now - 40 * 86400000);
  const freshDate = new Date(now - 5 * 86400000);

  // 1. 로그 절단: 모든 남은 줄이 온전한 JSON 이어야 한다
  const logFile = path.join(home, 'logs', 'auto-recall.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({ seq: i, msg: 'x'.repeat(50) }));
  fs.writeFileSync(logFile, `${lines.join('\n')}\n`);
  const tr = trimLogFile(logFile, { maxBytes: 1000, keepBytes: 600 });
  assert.equal(tr.trimmed, true);
  assert.ok(tr.after <= 600 && tr.after > 0);
  const kept = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(kept.at(-1).seq, 39);
  assert.ok(kept[0].seq > 0);
  assert.equal(trimLogFile(logFile, { maxBytes: 1000, keepBytes: 600 }).trimmed, false);

  // 2. 커서·마커 정리
  const cursors = path.join(home, 'cursors');
  fs.mkdirSync(cursors, { recursive: true });
  const liveTranscript = path.join(home, 'still-here.jsonl');
  fs.writeFileSync(liveTranscript, '\n');

  const orphanOld = path.join(cursors, 'orphan-old.json');
  const orphanFresh = path.join(cursors, 'orphan-fresh.json');
  const liveOld = path.join(cursors, 'live-old.json');
  const opencodeOld = path.join(cursors, 'opencode-abc.json');
  fs.writeFileSync(orphanOld, JSON.stringify({ file: path.join(home, 'gone-1.jsonl'), lines: 10 }));
  fs.writeFileSync(orphanFresh, JSON.stringify({ file: path.join(home, 'gone-2.jsonl'), lines: 10 }));
  fs.writeFileSync(liveOld, JSON.stringify({ file: liveTranscript, lines: 10 }));
  fs.writeFileSync(opencodeOld, JSON.stringify({ file: path.join(home, 'gone-3.jsonl') }));
  for (const f of [orphanOld, liveOld, opencodeOld]) fs.utimesSync(f, oldDate, oldDate);
  fs.utimesSync(orphanFresh, freshDate, freshDate);

  const markerDir = path.join(home, 'recalled', 'b1');
  fs.mkdirSync(markerDir, { recursive: true });
  const markerOld = path.join(markerDir, 'm-old');
  const markerFresh = path.join(markerDir, 'm-fresh');
  fs.writeFileSync(markerOld, '1\n');
  fs.writeFileSync(markerFresh, '2\n');
  fs.utimesSync(markerOld, oldDate, oldDate);
  fs.utimesSync(markerFresh, freshDate, freshDate);

  // 로그를 다시 초과시켜 housekeep 가 한 번에 정리하는지 확인
  fs.writeFileSync(logFile, `${lines.join('\n')}\n`);
  const summary = housekeep(home, { now, maxLogBytes: 1000, keepLogBytes: 600, maxAgeDays: 30 });
  assert.deepEqual(summary, { logsTrimmed: 1, cursorsRemoved: 1, markersRemoved: 1 });
  assert.equal(fs.existsSync(orphanOld), false);
  assert.equal(fs.existsSync(orphanFresh), true);
  assert.equal(fs.existsSync(liveOld), true);
  assert.equal(fs.existsSync(opencodeOld), true);
  assert.equal(fs.existsSync(markerOld), false);
  assert.equal(fs.existsSync(markerFresh), true);
});
