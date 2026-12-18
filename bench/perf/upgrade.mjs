#!/usr/bin/env node
// Schema upgrade time on a large bank (no LLM, no cost).
//
// 1. build: store N LongMemEval-S messages (date order, each cut to --chars characters) in one bank with the code of
//    another version (--root, e.g. a v0.9.4 checkout = schema 3).
//      node bench/perf/upgrade.mjs build --data longmemeval_s_cleaned.json --root <v0.9.4 checkout> --events 182000 --db old.db
// 2. time: copy the bank and open the copy with this checkout's CLI, the way a user or a hook would.
//      node bench/perf/upgrade.mjs time --db old.db --runs 3 --out result.json [--repo <checkout of another version>]
//    Per run: `alc state` (full upgrade, no time limit) on a fresh copy, then on another fresh copy the auto-recall hook
//    repeatedly (one hook process per prompt) until the bank is upgraded, recording each hook's wall time and output.
//
// `git archive v0.9.4 src package.json | tar -x -C <dir>` gives a checkout to pass as --root.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string' },
    root: { type: 'string' },
    events: { type: 'string', default: '182000' },
    chars: { type: 'string', default: '400' },
    db: { type: 'string' },
    runs: { type: 'string', default: '3' },
    'max-hooks': { type: 'string', default: '40' },
    out: { type: 'string' },
    // time: the checkout whose CLI opens the copies (default: this one)
    repo: { type: 'string', default: REPO },
  },
});
const mode = positionals[0];
if (!opt.db) throw new Error('--db is required');

if (mode === 'build') {
  if (!opt.data || !opt.root) throw new Error('build needs --data and --root');
  process.env.ALC_TZ = 'UTC';
  const { elements, lmeDate } = await import('../longmemeval/data.mjs');
  const { Store } = await import(pathToFileURL(path.join(path.resolve(opt.root), 'src/store.mjs')).href);
  const sessions = new Map();
  for (const q of elements(opt.data)) {
    q.haystack_sessions.forEach((s, i) => {
      const sid = String(q.haystack_session_ids[i]);
      if (!sessions.has(sid)) sessions.set(sid, { ts: lmeDate(q.haystack_dates[i]), turns: s });
    });
  }
  const max = Number(opt.events);
  const cut = Number(opt.chars);
  const rows = [];
  let n = 0;
  for (const [, s] of [...sessions].sort((a, b) => a[1].ts.localeCompare(b[1].ts))) {
    const alias = `S${String(++n).padStart(6, '0')}`;
    for (const t of s.turns) {
      const text = t.content.slice(0, cut);
      if (text.trim() && rows.length < max) rows.push({ ts: s.ts, role: t.role === 'user' ? 'user' : 'agent', session: alias, text });
    }
    if (rows.length >= max) break;
  }
  fs.rmSync(opt.db, { force: true });
  const store = new Store({ file: opt.db, bank: 'upgrade' });
  const t0 = performance.now();
  for (let i = 0; i < rows.length; i += 5000) store.importEvents(rows.slice(i, i + 5000));
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  store.close();
  const v = new DatabaseSync(opt.db).prepare('PRAGMA user_version').get().user_version;
  console.log(JSON.stringify({ events: rows.length, chars: rows.reduce((s, r) => s + r.text.length, 0), schema: v, mb: Math.round(fs.statSync(opt.db).size / 1e5) / 10, build_s: Math.round((performance.now() - t0) / 100) / 10 }));
} else if (mode === 'time') {
  const cli = path.join(path.resolve(opt.repo), 'bin/alc.mjs');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-upgrade-'));
  const home = path.join(work, 'home');
  fs.mkdirSync(path.join(home, 'banks'), { recursive: true });
  const bankDb = path.join(home, 'banks', 'upgrade.db');
  const fresh = () => {
    for (const f of fs.readdirSync(path.join(home, 'banks'))) fs.rmSync(path.join(home, 'banks', f), { force: true });
    fs.copyFileSync(opt.db, bankDb);
  };
  const version = () => {
    const db = new DatabaseSync(bankDb, { readOnly: true });
    try {
      return db.prepare('PRAGMA user_version').get().user_version;
    } finally {
      db.close();
    }
  };
  const env = { ...process.env, ALC_HOME: home, ALC_TZ: 'UTC' };
  const run = (args, input) => {
    const t = performance.now();
    const r = spawnSync(process.execPath, [cli, ...args], { env, input, encoding: 'utf8', timeout: 600000 });
    return { ms: Math.round(performance.now() - t), status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const pkg = JSON.parse(fs.readFileSync(path.join(path.resolve(opt.repo), 'package.json'), 'utf8')).version;
  const result = { version: pkg, code: path.resolve(opt.repo) === REPO ? 'this checkout' : path.basename(path.resolve(opt.repo)), node: process.version, cpu: os.cpus()[0]?.model, db_mb: Math.round(fs.statSync(opt.db).size / 1e5) / 10, runs: [] };
  try {
    for (let i = 0; i < Number(opt.runs); i++) {
      fresh();
      const before = version();
      const state = run(['state', '--bank', 'upgrade', '--budget', '200']);
      const full = { before, after: version(), ms: state.ms, status: state.status, err: state.err.slice(0, 300) };
      fresh();
      const hooks = [];
      for (let h = 0; h < Number(opt['max-hooks']); h++) {
        const r = run(['auto-recall', '--bank', 'upgrade', '--prompt', 'What did I say about my weekend hiking trip?', '--every-prompt']);
        hooks.push({ ms: r.ms, status: r.status, out_chars: r.out.length, first_line: r.out.split('\n')[0].slice(0, 200), err: r.err.slice(0, 300), schema: version() });
        if (hooks.at(-1).schema !== before) break;
      }
      result.runs.push({ full, hooks });
      console.log(JSON.stringify({ run: i + 1, full, hooks: hooks.map((x) => [x.ms, x.schema, x.out_chars]) }));
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2) + '\n');
} else {
  throw new Error('mode: build | time');
}
