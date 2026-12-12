#!/usr/bin/env node
// Keep event IDs, immutable source rows, and state links valid for old clients.
// Move cold history to portable gzip streams without removing online search.
import fs from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createGzip, createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';
import { DatabaseSync } from '../src/sqlite.mjs';
import { bankFile, listBanks, resolveHome, validateName } from '../src/paths.mjs';

process.umask(0o077);
const home = resolveHome();
const dir = join(home, 'archive');
const now = Date.now();
const cutoff = days => new Date(now - days * 86400000).toISOString();
const eligible = "(role='tool' AND ts < ?) OR (role IN ('user','agent') AND ts < ?)";
const args = [cutoff(30), cutoff(90)];

async function exportBank(db, bank) {
  const file = join(dir, bank + '.jsonl.gz');
  const tmp = file + '.' + randomUUID();
  const digest = createHash('sha256');
  let count = 0;
  function* rows() {
    for (const row of db.prepare('SELECT * FROM events WHERE ' + eligible + ' ORDER BY id').iterate(...args)) {
      const line = JSON.stringify(row) + '\n';
      digest.update(line);
      count++;
      yield line;
    }
  }
  try {
    await pipeline(rows(), createGzip(), fs.createWriteStream(tmp, { flags: 'wx', flush: true }));
    const check = createHash('sha256');
    await pipeline(fs.createReadStream(tmp), createGunzip(), async source => {
      for await (const block of source) check.update(block);
    });
    const sha256 = digest.digest('hex');
    if (check.digest('hex') !== sha256) throw Error('Archive verification failed');
    fs.renameSync(tmp, file);
    console.log(JSON.stringify({ bank, count, bytes: fs.statSync(file).size, sha256 }));
  } finally {
    fs.rmSync(tmp, {force:true});
  }
}

// events_fts previously stored a second copy of every raw message. SQLite can
// use the original as its content. Build in small transactions so active writers
// do not wait for the entire rebuild. A final writer lock covers the tail + swap.
function compact(db) {
  const ddl = name => db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name)?.sql;
  if (ddl('events_fts')?.includes("content='events'")) return;
  const name = 'alc_trigram_stage';
  if (ddl(name)) {
    if (!ddl(name).includes("content='events'") || !ddl('events_fts')) throw Error('Unexpected staging table');
    db.exec('DROP TABLE alc_trigram_stage');
  }
  db.exec("CREATE VIRTUAL TABLE alc_trigram_stage USING fts5(text, tokenize='trigram', content='events', content_rowid='id')");
  try {
    let last = 0;
    const add = db.prepare('INSERT INTO alc_trigram_stage(rowid,text) SELECT id,text FROM events WHERE id>? AND id<=?');
    const next = db.prepare('SELECT max(id) AS n FROM (SELECT id FROM events WHERE id>? ORDER BY id LIMIT 1000)');
    const end = db.prepare('SELECT max(id) AS n FROM events').get().n ?? 0;
    while (last < end) {
      const n = next.get(last).n;
      if (!n) throw Error('Event log changed');
      add.run(last, n);
      last = n;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO alc_trigram_stage(rowid,text) SELECT id,text FROM events WHERE id>?').run(last);
      db.exec("INSERT INTO alc_trigram_stage(alc_trigram_stage,rank) VALUES('integrity-check',1)");
      db.exec('DROP TABLE events_fts; ALTER TABLE alc_trigram_stage RENAME TO events_fts; COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    db.exec('DROP TABLE IF EXISTS alc_trigram_stage');
    throw err;
  }
}

async function main() {
  const [option, name, query] = process.argv.slice(2);
  if (option === '--find') {
    if (!query) throw Error('Supply bank and search text');
    const input = fs.createReadStream(join(dir, validateName('bank', name) + '.jsonl.gz'));
    const stream = createGunzip();
    input.on('error', e => stream.destroy(e)).pipe(stream);
    for await (const line of createInterface({ input: stream })) {
      if (JSON.parse(line).text.includes(query)) console.log(line);
    }
    return;
  }
  if (option && option !== '--compact') throw Error('Expected --compact or --find BANK QUERY');
  fs.mkdirSync(dir, {recursive:true,mode:0o700});
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Expected archive directory');
  const lock = new DatabaseSync(join(dir, '.lock'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    for (const bank of listBanks(home)) {
      const path = bankFile(home,bank);
      if (!fs.lstatSync(path).isFile()) throw Error('Expected regular bank');
      const db = new DatabaseSync(path, { readOnly: !option });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        await exportBank(db,bank);
        if (option === '--compact') compact(db);
      } finally { db.close(); }
    }
  } finally { lock.close(); }
}
await main();
