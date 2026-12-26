import test from 'node:test';
import { Store } from '../src/store.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'alc-synthetic-'));
  let db;
  t.after(() => {
    // Windows keeps the bank and WAL locked while the connection is open.
    db?.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(join(home, 'banks'));
  db = new DatabaseSync(join(home, 'banks/a.db'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE data(x); INSERT INTO data VALUES (1)');
  function run(status = 0, script = 'snapshot') {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/' + script + '.mjs', import.meta.url))],
      { env: { ...process.env, ALC_HOME: home, HOME: home, ALC_OPENCODE_DB: join(home, 'source.db') }, encoding: 'utf8', timeout: 60000 });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    return result;
  }
  return { home, db, run, dir: join(home, 'snapshot') };
}

test('snapshot includes committed WAL and exact SHA-256 for each private standalone bank', t => {
  const { home, db, run, dir } = fixture(t);
  const other = new DatabaseSync(join(home, 'banks/b.db'));
  other.exec('CREATE TABLE extra(y)');
  other.close();
  fs.mkdirSync(join(home, 'backup-legacy'));
  run();
  const manifest = join(dir, 'manifest.json');
  const { banks } = JSON.parse(fs.readFileSync(manifest));
  assert.deepEqual(banks.map(b => b.name), ['a', 'b']);
  for (const { name, file, sha256, integrity_check } of banks) {
    assert.equal(file, 'banks/' + name + '.db');
    assert.equal(integrity_check, 'ok');
    assert.equal(createHash('sha256').update(fs.readFileSync(join(dir, file))).digest('hex'), sha256);
  }
  if (process.platform !== 'win32') {
    for (const path of [dir, join(dir, 'banks'), manifest, ...banks.map(b => join(dir, b.file))]) {
      const s = fs.statSync(path);
      assert.equal(s.mode & 0o777, s.isDirectory() ? 0o700 : 0o600);
    }
  }
  function values() {
    const copy = new DatabaseSync(join(dir, 'banks/a.db'), { readOnly: true });
    try { return copy.prepare('SELECT x FROM data ORDER BY x').all().map(r => r.x); }
    finally { copy.close(); }
  }
  assert.deepEqual(values(), [1]);
  db.exec('INSERT INTO data VALUES (2)');
  run();
  assert.deepEqual(values(), [1, 2]);
  fs.unlinkSync(join(home, 'banks/b.db'));
  run(1);
  assert.deepEqual(fs.readdirSync(join(dir, 'banks')).sort(), ['a.db','b.db']);
  assert.ok(fs.existsSync(join(home, 'backup-legacy')));
  assert.deepEqual(fs.readdirSync(home).filter(f => f.startsWith('.snapshot-')), []);
});

test('failed copy preserves prior snapshot and recovers an interrupted swap', t => {
  const { home, run, dir } = fixture(t);
  run();
  const file = join(dir, 'manifest.json');
  const before = fs.readFileSync(file);
  fs.writeFileSync(join(home, 'banks/z.db'), 'corrupt');
  run(1);
  assert.deepEqual(fs.readFileSync(file), before);
  fs.renameSync(dir, join(home, '.snapshot-previous'));
  run(1);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(home).filter(f => f.startsWith('.snapshot-')), []);
});

function protectedBank(t) {
  const { home, run, dir } = fixture(t);
  const file = join(home, 'banks/work.db');
  {
    const store = new Store({ file, bank: 'work' });
    try {
      for (let i = 1; i <= 3; i++) {
        store.apply({
          event: { role: 'user', text: 'event ' + i },
          ops: [{ op: 'ADD', kind: 'fact', subject: 'fact ' + i, body: 'body', certainty: 'confirmed' }],
        });
      }
    } finally { store.close(); }
  }
  fs.writeFileSync(join(home, 'metrics.json'), JSON.stringify({ lastMaintenance: new Date().toISOString() }));
  fs.writeFileSync(join(home, 'config.json'), JSON.stringify({ banks: { [home]: 'work' } }));
  const source = new DatabaseSync(join(home, 'source.db'));
  try {
    source.exec(`
      CREATE TABLE session_v2(id TEXT, directory TEXT, parent_id TEXT);
      CREATE TABLE session_message(session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, data TEXT);
      INSERT INTO session_message VALUES ('s',1,'user',1700000000000,'{"text":"new message"}');
    `);
    source.prepare("INSERT INTO session_v2 VALUES ('s',?,NULL)").run(home);
  } finally { source.close(); }
  run();
  const manifest = join(dir, 'manifest.json');
  const before = fs.readFileSync(manifest);
  function refuse(pattern) {
    assert.match(run(1, 'maintain').stderr, pattern);
    assert.equal(fs.existsSync(join(home, 'cursors')), false);
    assert.match(run(1).stderr, pattern);
    assert.deepEqual(fs.readFileSync(manifest), before);
  }
  return { home, file, run, dir, refuse };
}

test('maintenance refuses missing banks before import, including interrupted swaps', t => {
  const { home, file, dir, refuse } = protectedBank(t);
  fs.renameSync(dir, join(home, '.snapshot-previous'));
  fs.unlinkSync(file);
  refuse(/ENOENT/);
  assert.equal(fs.existsSync(file), false);
});

test('recreated bank with identical ids and altered interior event blocks ingestion and rotation', t => {
  const { file, dir, refuse } = protectedBank(t);
  fs.unlinkSync(file);
  fs.copyFileSync(join(dir, 'banks/work.db'), file);
  const db = new DatabaseSync(file);
  try {
    db.exec("INSERT OR REPLACE INTO events SELECT id,ts,role,session,'other' FROM events WHERE id=2");
  } finally { db.close(); }
  refuse(/Bank regression: work events/);
});

test('ops regression blocks maintenance even when events remain intact', t => {
  const { file, refuse } = protectedBank(t);
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA foreign_keys=OFF; DROP TRIGGER ops_no_delete; DELETE FROM ops WHERE id=2'); }
  finally { db.close(); }
  refuse(/Bank regression: work ops/);
});

test('routine import allows appends and staged verification catches interior changes under the same ids', t => {
  const { file, run, dir } = protectedBank(t);
  assert.equal(JSON.parse(run(0, 'maintain').stdout).ingestion.added, 1);
  run();
  const before = fs.readFileSync(join(dir, 'manifest.json'));
  const db = new DatabaseSync(file);
  try {
    db.exec(`INSERT OR REPLACE INTO ops
      SELECT id,batch,ts,op,item_id,from_item_id,branch,'changed',detail FROM ops WHERE id=2`);
  } finally { db.close(); }
  assert.match(run(1).stderr, /Bank regression: work ops/);
  assert.deepEqual(fs.readFileSync(join(dir, 'manifest.json')), before);
});
