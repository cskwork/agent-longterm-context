// Replay one real request per code identifier against a local copy of a bank.
// Run this same file with each checkout. Only aggregate ranks leave the process.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from '../../src/sqlite.mjs';

const [snapshot, checkout] = process.argv.slice(2);
if (!snapshot || !checkout) throw new Error('Usage: node state-navigation.mjs <bank.db> <checkout>');
const { Store } = await import(pathToFileURL(path.resolve(checkout, 'src/store.mjs')));
const hash = (text) => createHash('sha256').update(text).digest('hex');
const identifier = /(?<![A-Za-z\d_-])(?:[A-Z][A-Z\d]{1,10}-\d+|[a-z][a-z\d]+(?:-[a-z][a-z\d]+){1,5}|[a-zA-Z][A-Za-z\d]+(?:_[A-Za-z\d]+)+|[A-Z]?[a-z]{2,}(?:[A-Z][A-Za-z\d]{2,})+)(?![A-Za-z\d_-])/g;
const names = (text) => new Set((text.match(identifier) ?? []).map(w => w.toLowerCase()));

function cases(db) {
  const titles = new Map();
  for (const { id, subject } of db.prepare("SELECT id, subject FROM items WHERE status = 'active'").all()) {
    for (const name of names(subject)) {
      if (!titles.has(name)) titles.set(name, new Set());
      titles.get(name).add(id);
    }
  }
  const chosen = new Map();
  const prompts = db.prepare("SELECT DISTINCT text FROM events WHERE role = 'user' AND length(text) BETWEEN 25 AND 400");
  for (const { text } of prompts.iterate()) {
    if (/^[<#{/]/.test(text) || text.includes('\n') || text.trim().split(/\s+/).length < 5) continue;
    const match = [...names(text)].filter(name => titles.has(name));
    if (match.length !== 1) continue;
    const [name] = match;
    const key = hash(text);
    if (!chosen.has(name) || key < chosen.get(name).key) {
      chosen.set(name, { key, group: hash(name), query: text, gold: titles.get(name) });
    }
  }
  return [...chosen.values()].sort((a, b) => a.group.localeCompare(b.group));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-navigation-'));
let store;
try {
  const file = path.join(dir, 'copy.db');
  const source = new DatabaseSync(snapshot, { readOnly: true });
  try {
    source.prepare('VACUUM INTO ?').run(file);
  } finally {
    source.close();
  }
  store = new Store({ file, bank: 'eval' });
  const groups = { development: [], heldOut: [] };
  for (const [i, trial] of cases(store.db).entries()) {
    const result = store.recall({ query: trial.query, limit: 30, passages: true, status: 'active' });
    const rank = result.items.findIndex(item => trial.gold.has(item.id)) + 1;
    groups[i % 4 === 0 ? 'development' : 'heldOut'].push(rank);
  }
  for (const [split, ranks] of Object.entries(groups)) {
    const hits = (k) => ranks.filter(r => r > 0 && r <= k).length;
    const mrr = ranks.length ? ranks.reduce((sum, r) => sum + (r ? 1 / r : 0), 0) / ranks.length : null;
    console.log(JSON.stringify({ split, n: ranks.length, top1: hits(1), top3: hits(3), top10: hits(10), mrr }));
  }
} finally {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
