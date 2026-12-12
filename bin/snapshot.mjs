#!/usr/bin/env node
// One offline generation. SQLite provides a consistent read per bank.
import fs from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { bankFile, listBanks, resolveHome } from '../src/paths.mjs';
import { bankIdentity, checkPreservation, format, readManifest } from '../src/preservation.mjs';

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

async function copyBank(home, stage, name) {
  const source = bankFile(home, name);
  const target = bankFile(stage, name);
  const sourceIdentity = bankIdentity(source);
  let sourceSchema;
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    sourceSchema = db.prepare('PRAGMA schema_version').get().schema_version;
    await backup(db, target);
    if (bankIdentity(source) !== sourceIdentity) throw Error('Bank replaced during snapshot: ' + name);
  } finally {
    db.close();
  }

  fs.chmodSync(target, 0o600);
  const copy = new DatabaseSync(target);
  try {
    // Leave a standalone file even when committed source pages were in WAL.
    const mode = copy.prepare('PRAGMA journal_mode=DELETE').get();
    const rows = copy.prepare('PRAGMA integrity_check').all();
    if (mode.journal_mode !== 'delete' || rows.length !== 1 || rows[0].integrity_check !== 'ok') {
      throw new Error('Snapshot integrity check failed: ' + name);
    }
  } finally {
    copy.close();
  }
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(target)) hash.update(chunk);
  return { name, sourceIdentity, sourceSchema, file: 'banks/' + name + '.db', bytes: fs.statSync(target).size,
    sha256: hash.digest('hex'), integrity_check: 'ok' };
}

async function rotate(home) {
  const current = join(home, 'snapshot');
  const previous = join(home, '.snapshot-previous');
  // A process may have stopped between the two renames.
  if (readManifest(previous)) {
    if (!readManifest(current)) fs.renameSync(previous, current);
    else fs.rmSync(previous, { recursive: true });
  }
  const replacing = readManifest(current);
  const names = listBanks(home);
  if (!names.length || !fs.lstatSync(join(home, 'banks')).isDirectory()) {
    throw new Error('No regular banks directory with banks');
  }
  checkPreservation(home);
  const stage = fs.mkdtempSync(join(home, '.snapshot-stage-'));
  try {
    fs.mkdirSync(join(stage, 'banks'), { mode: 0o700 });
    const banks = [];
    for (const name of names) banks.push(await copyBank(home, stage, name));
    if (JSON.stringify(listBanks(home)) !== JSON.stringify(names)) {
      throw new Error('Bank list changed during snapshot');
    }
    checkPreservation(home, stage);
    const manifest = { format, createdAt: new Date().toISOString(), banks };
    fs.writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n',
      { mode: 0o600, flag: 'wx', flush: true });

    if (replacing) fs.renameSync(current, previous);
    try {
      fs.renameSync(stage, current);
    } catch (err) {
      if (replacing) fs.renameSync(previous, current);
      throw err;
    }
    if (replacing) fs.rmSync(previous, { recursive: true });
    console.log(JSON.stringify({ snapshot: current, banks: banks.length }));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  process.umask(0o077);
  const home = resolveHome();
  // SQLite releases this writer lock on process death. Never lock a bank.
  const file = join(home, '.snapshot.lock');
  const info = stat(file);
  if (info && !info.isFile()) throw new Error('Invalid snapshot lock');
  const lock = new DatabaseSync(file);
  try {
    lock.exec('BEGIN IMMEDIATE');
    await rotate(home);
  } finally {
    lock.close();
  }
} catch (err) {
  console.error('오류 [SNAPSHOT] ' + err.message);
  process.exitCode = 1;
}
