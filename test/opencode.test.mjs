import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from '../src/sqlite.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

function fixture(t) {
  const home = tmpHome();
  const file = path.join(home, 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(file));
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT,
      time_created INTEGER, time_updated INTEGER, data TEXT, UNIQUE(session_id, seq));
    CREATE TABLE message(id TEXT);
    INSERT INTO message VALUES ('PRIVATE_legacy');
  `);
  const root = path.join(home, 'work');
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ banks: { [root]: 'work', [root + '/nested']: 'nested' } }));
  const session = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)');
  session.run('ses_a', root, null);
  session.run('ses_b', root + '/nested/src', null);
  session.run('ses_c', root + '-elsewhere', null);
  session.run('ses_d', root, 'ses_a');
  function add(seq, type, data, id = 'ses_a') {
    const when = 1700000000000 + seq;
    db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)')
      .run(id + seq, id, seq, type, when, when, JSON.stringify(data));
  }
  function run(args = ['--db', file], status = 0) {
    const r = spawnSync(process.execPath, ['bin/opencode-import.mjs', ...args], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, ALC_HOME: home, ALC_BANK: 'wrong', XDG_DATA_HOME: home },
    });
    assert.doesNotMatch(r.stderr + r.stdout, /PRIVATE|ses_a|opencode\.db/);
    assert.equal(r.status, status, r.stderr);
    if (status) return;
    assert.equal(r.stderr, '');
    return JSON.parse(r.stdout);
  }
  function events(bank = 'work') {
    const out = new DatabaseSync(path.join(home, 'banks', bank + '.db'), { readOnly: true });
    try {
      return out.prepare('SELECT role, text FROM events ORDER BY ts').all().map(r => [r.role, r.text]);
    } finally { out.close(); }
  }
  return { home, file, config, db, add, run, events };
}

const final = { finish: 'stop', time: { completed: 1700000000123 }, content: [
  { type: 'reasoning', text: 'PRIVATE_thought' }, { type: 'text', text: 'PRIVATE_answer' },
  { type: 'tool', text: 'PRIVATE_tool' }, { type: 'text', synthetic: true, text: 'PRIVATE_fake' },
] };

test('OpenCode2 default path, scoped user/final only, sanitized output and read-only source', t => {
  const { add, run, events, home, file } = fixture(t);
  add(1, 'user', { text: '<system-reminder>PRIVATE_hidden</system-reminder>PRIVATE_prompt\nAPI_KEY=PRIVATE_key' });
  add(2, 'assistant', { ...final, finish: 'tool-calls' });
  add(3, 'assistant', { ...final, error: {} });
  add(4, 'synthetic', { text: 'PRIVATE_system' });
  add(5, 'assistant', final);
  add(6, 'user', { text: 'PRIVATE_nested' }, 'ses_b');
  add(7, 'user', { text: 'PRIVATE_outside' }, 'ses_c');
  add(8, 'user', { text: 'PRIVATE_child' }, 'ses_d');
  const before = fs.readFileSync(file);
  assert.equal(run([]).added, 3);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(events(), [['user', 'PRIVATE_prompt\nAPI_KEY=[REDACTED]'], ['agent', 'PRIVATE_answer']]);
  assert.deepEqual(events('nested'), [['user', 'PRIVATE_nested']]);
  assert.deepEqual(fs.readdirSync(path.join(home, 'banks')).filter(f => f.endsWith('.db')).sort(), ['nested.db', 'work.db']);
  assert.equal(run().scanned, 0);
});

test('pending completion in place, same time append, replay after cursor loss', t => {
  const { add, db, run, events, home } = fixture(t);
  add(0, 'user', { text: 'PRIVATE_first' });
  add(1, 'assistant', { content: [{ type: 'text', text: 'PRIVATE_stream' }] });
  add(2, 'user', { text: 'PRIVATE_second' });
  assert.equal(run().added, 2);
  db.prepare('UPDATE session_message SET data=? WHERE seq=1').run(JSON.stringify(final));
  add(3, 'user', { text: 'PRIVATE_third' });
  db.exec('UPDATE session_message SET time_created=1700000000002 WHERE seq=3');
  assert.deepEqual(run(), { scanned: 2, added: 2, skipped: 0, invalid: 0 });
  assert.equal(run().scanned, 0);
  const dir = path.join(home, 'cursors');
  const cursor = path.join(dir, fs.readdirSync(dir)[0]);
  assert.doesNotMatch(fs.readFileSync(cursor, 'utf8'), /PRIVATE|ses_a/);
  fs.unlinkSync(cursor);
  assert.equal(run().skipped, 4);
  assert.equal(events().length, 4);
});

test('missing DB, malformed config and unconfigured directories fail closed', t => {
  const { home, config, run, add } = fixture(t);
  const missing = path.join(home, 'PRIVATE_missing');
  run(['--db', missing], 1);
  assert.ok(!fs.existsSync(missing));
  add(1, 'user', { text: 'PRIVATE_prompt' });
  fs.writeFileSync(config, 'PRIVATE_bad');
  run([], 1);
  fs.unlinkSync(config);
  assert.equal(run().added, 0);
  assert.ok(!fs.existsSync(path.join(home, 'banks')));
});

test('fork history copied from another project stays out of the destination bank', t => {
  const { db, add, run, events } = fixture(t);
  db.exec(`
    ALTER TABLE session_v2 ADD COLUMN fork_session_id TEXT;
    ALTER TABLE session_v2 ADD COLUMN time_created INTEGER;
    UPDATE session_v2 SET fork_session_id='ses_c', time_created=1700000000002 WHERE id='ses_b';
  `);
  add(1, 'user', { text: 'PRIVATE_inherited' }, 'ses_b');
  add(2, 'user', { text: 'PRIVATE_new' }, 'ses_b');
  assert.equal(run().added, 1);
  assert.deepEqual(events('nested'), [['user', 'PRIVATE_new']]);
});

test('identical chunks keep their order, timestamp and conversation across cursor loss', t => {
  const { home, add, run, events } = fixture(t);
  const block = '가'.repeat(20000);
  const text = block + block + '나'.repeat(19999) + '🙂끝';
  add(1, 'user', { text });
  assert.equal(run().added, 4);
  assert.equal(events().map(([, body]) => body).join(''), text);
  const bank = new DatabaseSync(path.join(home, 'banks', 'work.db'), { readOnly: true });
  try {
    const rows = bank.prepare('SELECT DISTINCT session, ts FROM events').all();
    assert.deepEqual(rows.map(r => [r.session, r.ts]), [['conversation:ses_a', new Date(1700000000001).toISOString()]]);
  } finally { bank.close(); }
  fs.rmSync(path.join(home, 'cursors'), { recursive: true });
  assert.deepEqual(run(), { scanned: 1, added: 0, skipped: 4, invalid: 0 });
});

test('distinct same-time messages retain exact text even on incremental import and replay', t => {
  const { home, db, add, run, events } = fixture(t);
  const text = 'PRIVATE_same\nordinary text';
  add(1, 'user', { text });
  assert.equal(run().added, 1);
  add(2, 'user', { text });
  db.exec('UPDATE session_message SET time_created=1700000000001');
  assert.equal(run().added, 1);
  fs.rmSync(path.join(home, 'cursors'), { recursive: true });
  assert.deepEqual(run(), { scanned: 2, added: 0, skipped: 2, invalid: 0 });
  assert.deepEqual(events(), [['user', text], ['user', text]]);
});

test('legacy events are claimed only once and repaired JSON is retried past the cursor', t => {
  const { home, db, add, run, events } = fixture(t);
  const block = '한'.repeat(20000);
  add(1, 'user', { text: block });
  assert.equal(run().added, 1);
  // Simulate a legacy bank where the second identical chunk was lost.
  const bank = new DatabaseSync(path.join(home, 'banks', 'work.db'));
  try { bank.exec('DROP TABLE opencode_chunks'); } finally { bank.close(); }
  fs.rmSync(path.join(home, 'cursors'), { recursive: true });
  db.prepare('UPDATE session_message SET data=? WHERE seq=1').run(JSON.stringify({ text: block + block }));
  add(2, 'user', { text: 'PRIVATE_fixed' });
  db.exec("UPDATE session_message SET data='{' WHERE seq=2");
  assert.deepEqual(run(), { scanned: 2, added: 1, skipped: 1, invalid: 1 });
  db.prepare('UPDATE session_message SET data=? WHERE seq=2').run(JSON.stringify({ text: 'PRIVATE_fixed' }));
  assert.deepEqual(run(), { scanned: 1, added: 1, skipped: 0, invalid: 0 });
  assert.deepEqual(events(), [['user', block], ['user', block], ['user', 'PRIVATE_fixed']]);
});
