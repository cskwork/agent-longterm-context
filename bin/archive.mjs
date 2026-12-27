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
import { expandIndexText, koBigrams } from '../src/search.mjs';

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

// FTS5 tables previously stored duplicate copies of every raw message/passage
// (about 37% of a large bank). Rebuild them in small batches using external
// content (events_fts) or contentless FTS5 (events_words, pass_words, pass_ko)
// so active writers do not wait for the entire rebuild; a final writer lock
// covers the tail and atomic swap.
function rebuildFts(db, { target, stage, sourceTable, createSql, hasOpt, transform, skipEmpty = false, checkIntegrity = false }) {
  const ddl = name => db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)?.sql;
  const cur = ddl(target);
  if (!cur || hasOpt.test(cur)) return false;
  if (ddl(stage)) {
    if (!hasOpt.test(ddl(stage))) throw Error('Unexpected staging table: ' + stage);
    db.exec(`DROP TABLE ${stage}`);
  }
  db.exec(createSql);
  try {
    const beforeMaxEvent = sourceTable === 'passages' ? (db.prepare('SELECT max(id) AS n FROM events').get().n ?? 0) : 0;
    let last = 0;
    const select = db.prepare(`SELECT id, text FROM ${sourceTable} WHERE id>? AND id<=? ORDER BY id`);
    const selectTail = db.prepare(`SELECT id, text FROM ${sourceTable} WHERE id>? ORDER BY id`);
    const insert = db.prepare(`INSERT INTO ${stage}(rowid, text) VALUES (?, ?)`);
    const del = sourceTable === 'passages' ? db.prepare(`DELETE FROM ${stage} WHERE rowid=?`) : null;
    const next = db.prepare(`SELECT max(id) AS n FROM (SELECT id FROM ${sourceTable} WHERE id>? ORDER BY id LIMIT 1000)`);
    const end = db.prepare(`SELECT max(id) AS n FROM ${sourceTable}`).get().n ?? 0;
    const feed = (rows, replace = false) => {
      for (const r of rows) {
        if (replace && del) del.run(r.id);
        const t = transform ? transform(String(r.text)) : String(r.text);
        if (!skipEmpty || t !== '') insert.run(r.id, t);
      }
    };
    while (last < end) {
      const n = next.get(last).n;
      if (!n) throw Error(`${sourceTable} log changed`);
      db.exec('BEGIN IMMEDIATE');
      try {
        feed(select.all(last, n));
        db.exec('COMMIT');
      } catch (err) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw err;
      }
      last = n;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      feed(selectTail.all(last));
      if (sourceTable === 'passages') {
        const updated = db.prepare('SELECT id, text FROM passages WHERE id<=? AND event_id>? ORDER BY id').all(last, beforeMaxEvent);
        feed(updated, true);
      }
      if (checkIntegrity) db.exec(`INSERT INTO ${stage}(${stage}, rank) VALUES('integrity-check', 1)`);
      db.exec(`DROP TABLE ${target}; ALTER TABLE ${stage} RENAME TO ${target}; COMMIT`);
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
    return true;
  } catch (err) {
    db.exec(`DROP TABLE IF EXISTS ${stage}`);
    throw err;
  }
}

function compact(db, { vacuum = false } = {}) {
  let changed = false;
  changed = rebuildFts(db, {
    target: 'events_fts',
    stage: 'alc_trigram_stage',
    sourceTable: 'events',
    createSql: "CREATE VIRTUAL TABLE alc_trigram_stage USING fts5(text, tokenize='trigram', content='events', content_rowid='id')",
    hasOpt: /\bcontent\s*=\s*'events'/,
    transform: null,
    checkIntegrity: true,
  }) || changed;
  changed = rebuildFts(db, {
    target: 'events_words',
    stage: 'alc_words_stage',
    sourceTable: 'events',
    createSql: "CREATE VIRTUAL TABLE alc_words_stage USING fts5(text, tokenize='porter unicode61 remove_diacritics 2', content='')",
    hasOpt: /\bcontent\s*=\s*''/,
    transform: expandIndexText,
  }) || changed;
  changed = rebuildFts(db, {
    target: 'pass_words',
    stage: 'alc_pass_words_stage',
    sourceTable: 'passages',
    createSql: "CREATE VIRTUAL TABLE alc_pass_words_stage USING fts5(text, tokenize='porter unicode61 remove_diacritics 2', content='', contentless_delete=1)",
    hasOpt: /\bcontent\s*=\s*''/,
    transform: expandIndexText,
  }) || changed;
  changed = rebuildFts(db, {
    target: 'pass_ko',
    stage: 'alc_pass_ko_stage',
    sourceTable: 'passages',
    createSql: "CREATE VIRTUAL TABLE alc_pass_ko_stage USING fts5(text, tokenize='unicode61', content='', contentless_delete=1)",
    hasOpt: /\bcontent\s*=\s*''/,
    transform: koBigrams,
    skipEmpty: true,
  }) || changed;
  if (vacuum && (changed || db.prepare('PRAGMA freelist_count').get().freelist_count > 0)) db.exec('VACUUM');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--find') {
    const [, name, query] = argv;
    if (!query) throw Error('Supply bank and search text');
    const input = fs.createReadStream(join(dir, validateName('bank', name) + '.jsonl.gz'));
    const stream = createGunzip();
    input.on('error', e => stream.destroy(e)).pipe(stream);
    for await (const line of createInterface({ input: stream })) {
      if (JSON.parse(line).text.includes(query)) console.log(line);
    }
    return;
  }
  const allowed = new Set(['--compact', '--vacuum']);
  if (argv.some(a => !allowed.has(a))) throw Error('Expected [--compact] [--vacuum] or --find BANK QUERY');
  const doCompact = argv.includes('--compact');
  const doVacuum = argv.includes('--vacuum');
  if (doVacuum && !doCompact) throw Error('--vacuum requires --compact');
  fs.mkdirSync(dir, {recursive:true,mode:0o700});
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Expected archive directory');
  const lock = new DatabaseSync(join(dir, '.lock'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    for (const bank of listBanks(home)) {
      const path = bankFile(home,bank);
      if (!fs.lstatSync(path).isFile()) throw Error('Expected regular bank');
      const db = new DatabaseSync(path, { readOnly: !doCompact });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        await exportBank(db,bank);
        if (doCompact) compact(db, { vacuum: doVacuum });
      } finally { db.close(); }
    }
  } finally { lock.close(); }
}
await main();
