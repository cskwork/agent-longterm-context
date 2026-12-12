// Compare against the last standalone generation. Never open a missing bank
// for writing: OpenCode ingestion can otherwise recreate it under the same name.
import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from './sqlite.mjs';
import { bankFile } from './paths.mjs';

export const format = 'alc-snapshot-v1';
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

export function readManifest(dir) {
  const info = stat(dir);
  if (!info) return null;
  const file = join(dir, 'manifest.json');
  if (info.isDirectory() && stat(file)?.isFile()) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.format === format && Array.isArray(data.banks) && data.banks.length) return data;
  }
  throw Error('Unknown snapshot directory: ' + dir);
}

export function bankIdentity(file) {
  const s = fs.lstatSync(file, { bigint: true });
  if (!s.isFile() || !s.size) throw Error('Expected regular nonempty bank');
  return [s.dev, s.ino, s.birthtimeNs].join('/');
}

function checkLog(db, table, quick, name) {
  // Older synthetic snapshots may have neither log. An existing log, even
  // when empty, must still exist in the replacement.
  const columns = db.prepare('PRAGMA prior.table_info(' + table + ')').all();
  if (!columns.length) return;
  const match = columns.map(({ name }) => {
    const col = '"' + name.replaceAll('"', '""') + '"';
    return 'a.' + col + ' IS b.' + col + ' COLLATE BINARY';
  }).join(' AND ');
  // Both ALC logs are append-only, with INTEGER PRIMARY KEY ids. Probe the
  // saved endpoints by key on normal ticks. During rotation verify every
  // saved row, including nullable fields, allowing new rows in the candidate.
  const guarded = quick && db.prepare(`SELECT count(*) AS n FROM main.sqlite_schema
    WHERE type='trigger' AND tbl_name=? AND name IN (?,?)`)
    .get(table, table + '_no_delete', table + '_no_update').n === 2;
  const range = guarded ? 'WHERE a.id IN ((SELECT min(id) FROM prior.' + table +
    '), (SELECT max(id) FROM prior.' + table + ')) AND' : 'WHERE';
  const lost = db.prepare(`SELECT 1 FROM prior.${table} a ${range}
    NOT EXISTS (SELECT 1 FROM main.${table} b WHERE b.id = a.id AND ${match}) LIMIT 1`).get();
  if (lost) throw Error('Bank regression: ' + name + ' ' + table);
}

export function checkPreservation(home, candidate = home) {
  let dir = join(home, 'snapshot');
  let prior = readManifest(dir);
  if (!prior) {
    dir = join(home, '.snapshot-previous');
    prior = readManifest(dir);
  }
  if (!prior) return;
  for (const root of [candidate, dir]) {
    if (!stat(join(root, 'banks'))?.isDirectory()) throw Error('Missing regular banks directory');
  }
  for (const bank of prior.banks) {
    const file = bankFile(candidate, bank.name);
    const saved = bankFile(dir, bank.name);
    const identity = bankIdentity(file);
    const info = stat(saved);
    if (!info?.isFile() || info.size !== bank.bytes) throw Error('Invalid snapshot bank: ' + bank.name);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
      db.prepare('ATTACH DATABASE ? AS prior').run(pathToFileURL(saved).href + '?mode=ro');
      db.exec('BEGIN');
      // Recreated banks, changed schemas and legacy manifests require the
      // complete comparison. A staged copy always gets the complete check.
      const quick = candidate === home && identity === bank.sourceIdentity &&
        db.prepare('PRAGMA main.schema_version').get().schema_version === bank.sourceSchema;
      for (const table of ['events', 'ops']) checkLog(db, table, quick, bank.name);
    } finally { db.close(); }
  }
}
