#!/usr/bin/env node
// The single hook (auto-recall) while another session keeps writing (no LLM, no cost).
//
// The first --events events of LongMemEval-S's distinct sessions (as scale.mjs) go into one bank, restored from a
// pristine copy at every start. A writer process logs a chat-sized line (300 chars) through Store.log every --write-ms
// ms for the whole run, with the code of --code (default: this checkout). Then the single hook of each code in --code
// runs on --queries question texts, each on a new session (first prompt), codes alternating prompt by prompt.
// Reported per code: wall time p50/p95/max, and the largest WAL file seen (sampled every second).
//
//   node bench/perf/write-load.mjs --data longmemeval_s_cleaned.json --home <dir> --queries 100 \
//     [--code <dir with bin/ and src/ of another commit>]... [--per-call-ms 900000] --out write-load.json

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { elements, lmeDate, EVENT_MAX } from '../longmemeval/data.mjs';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: opt } = parseArgs({
  options: {
    data: { type: 'string' },
    events: { type: 'string', default: '50000' },
    queries: { type: 'string', default: '100' },
    'write-ms': { type: 'string', default: '10' },
    code: { type: 'string', multiple: true },
    'per-call-ms': { type: 'string', default: '900000' },
    home: { type: 'string' },
    out: { type: 'string' },
  },
});
if (!opt.data) throw new Error('--data is required');
const BANK = 'perf';
const codes = [ROOT, ...(opt.code ?? []).map((c) => path.resolve(c))];

const sessions = new Map();
const questions = [];
for (const q of elements(opt.data)) {
  questions.push(q.question);
  q.haystack_sessions.forEach((s, i) => {
    const sid = String(q.haystack_session_ids[i]);
    if (!sessions.has(sid)) sessions.set(sid, { ts: lmeDate(q.haystack_dates[i]), turns: s });
  });
}
const rows = [];
let n = 0;
for (const [, s] of [...sessions].sort((a, b) => a[1].ts.localeCompare(b[1].ts))) {
  const alias = `S${String(++n).padStart(6, '0')}`;
  for (const t of s.turns)
    for (let i = 0; i < t.content.length; i += EVENT_MAX) {
      const text = t.content.slice(i, i + EVENT_MAX);
      if (text.trim()) rows.push({ ts: s.ts, role: t.role === 'user' ? 'user' : 'agent', session: alias, text });
    }
}
const home = path.resolve(opt.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'alc-write-load-')));
const file = bankFile(home, BANK);
const target = Number(opt.events);
const orig = `${file}.orig`;
if (!fs.existsSync(orig)) {
  fs.rmSync(file, { force: true });
  const store = Store.open({ home, bank: BANK });
  for (let i = 0; i < target; i += 5000) store.importEvents(rows.slice(i, Math.min(target, i + 5000)));
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  store.close();
  fs.copyFileSync(file, orig);
}
for (const x of ['-wal', '-shm']) fs.rmSync(`${file}${x}`, { force: true });
fs.copyFileSync(orig, file);
fs.rmSync(path.join(home, 'recalled'), { recursive: true, force: true });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ banks: { [path.parse(home).root]: BANK } }));

// writer: chat-sized lines (whole LongMemEval answers every 10 ms grew the WAL past 10 GB and measured the disk)
const sample = rows.slice(target, target + 2000).map((r) => ({ role: r.role, text: r.text.slice(0, 300) }));
const rowsFile = path.join(home, 'writer-rows.json');
fs.writeFileSync(rowsFile, JSON.stringify(sample.length ? sample : rows.slice(0, 2000).map((r) => ({ role: r.role, text: r.text.slice(0, 300) }))));
const run = Date.now().toString(36);
const src = `
  import { Store } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/store.mjs')).href)};
  const rows = JSON.parse((await import('node:fs')).readFileSync(process.argv[1], 'utf8'));
  const s = Store.open({ home: process.env.ALC_HOME, bank: ${JSON.stringify(BANK)} });
  let i = 0;
  setInterval(() => { const r = rows[i++ % rows.length]; s.log({ role: r.role, text: r.text, session: 'writer-${run}' }); }, ${Number(opt['write-ms'])});
`;
const writer = spawn(process.execPath, ['--input-type=module', '-e', src, rowsFile], { env: { ...process.env, ALC_HOME: home }, stdio: 'inherit', windowsHide: true });
await new Promise((r) => setTimeout(r, 500));

let walMax = 0;
const sampleWal = () => {
  try {
    walMax = Math.max(walMax, fs.statSync(`${file}-wal`).size);
  } catch {
    // no WAL file yet
  }
};
const walTimer = setInterval(sampleWal, 1000);

/** one single-hook call of the code in dir; null when it did not finish within --per-call-ms */
function hook(dir, prompt, session) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const env = { ...process.env, ALC_HOME: home, ALC_AUTO_RECALL: 'on' };
    delete env.ALC_BANK;
    const child = spawn(process.execPath, [path.join(dir, 'bin/alc.mjs'), 'auto-recall', '--bank', BANK], { env, cwd: home, windowsHide: true });
    const timer = setTimeout(() => child.kill(), Number(opt['per-call-ms']));
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && err) console.error(err.slice(0, 300));
      resolve(code === 0 ? performance.now() - t0 : null);
    });
    child.stdin.end(JSON.stringify({ prompt, session_id: session, cwd: home }));
  });
}

const ms = codes.map(() => /** @type {number[]} */ ([]));
const unfinished = codes.map(() => 0);
try {
  for (const [i, q] of questions.slice(0, Number(opt.queries)).entries()) {
    const order = codes.map((_, c) => c);
    if (i % 2 === 1) order.reverse();
    for (const c of order) {
      const t = await hook(codes[c], q, `wl-${run}-${c}-${i}`);
      if (t === null) unfinished[c]++;
      else ms[c].push(t);
      console.log(`prompt ${i + 1} code ${c}: ${t === null ? 'unfinished' : `${Math.round(t)} ms`}`);
    }
  }
} finally {
  writer.kill();
  clearInterval(walTimer);
  sampleWal();
}
const pctl = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const result = {
  node: process.version,
  platform: `${os.platform()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model,
  events: target,
  writeMs: Number(opt['write-ms']),
  walMaxMB: Math.round(walMax / 1048576),
  codes: codes.map((c, i) => ({
    code: i === 0 ? 'this checkout' : path.basename(c),
    calls: ms[i].length,
    unfinished: unfinished[i],
    p50: ms[i].length ? Math.round(pctl(ms[i], 50)) : null,
    p95: ms[i].length ? Math.round(pctl(ms[i], 95)) : null,
    max: ms[i].length ? Math.round(Math.max(...ms[i])) : null,
  })),
};
console.log(JSON.stringify(result, null, 2));
if (opt.out) fs.writeFileSync(opt.out, `${JSON.stringify(result, null, 2)}\n`);
