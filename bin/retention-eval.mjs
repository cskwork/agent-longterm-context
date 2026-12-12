#!/usr/bin/env node
// node bin/retention-eval.mjs [--baseline /path/to/original/alc] [--compact]
// Only the baseline writes fixtures. Both candidate passes use that same bank.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal, parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { Store } from '../src/store.mjs';

const bank = 'default';
const day = 86400000;
const epoch = Math.floor(Date.now() / day) * day;
const now = () => new Date(epoch).toISOString();

function fixtures(store) {
  const cases = [];
  const cold = [];
  for (let i = 0; i < 64; i++) {
    const suffix = String(i).padStart(3, '0');
    const topic = 'route' + suffix;
    const original = 'amber' + suffix;
    const correction = 'indigo' + suffix;
    const note = 'memo' + suffix;
    const log = (age, text) => {
      const ts = new Date(epoch - age * day + i * 1000).toISOString();
      const input = { ts, session: 'session-' + age + '-' + suffix, role: 'user', text };
      return { ...input, id: store.log(input).id };
    };
    const first = log(730, `Decision for ${topic} use ${original}.`);
    // Uncited old events must also survive, even if cited sources stay hot.
    const raw = log(540, `Field note ${note} for the backup operator.`);
    cold.push(first, raw);
    const last = log(1, `Correction for ${topic} use ${correction} instead.`);
    const apply = (op, event) => store.apply({
      ops: [{ ...op, certainty: 'confirmed', body: event.text, events: [event.id] }],
    }).results[0].item;
    const prior = apply({ op: 'ADD', kind: 'decision', subject: topic }, first);
    const current = apply({ op: 'UPDATE', id: prior }, last);
    const add = (query, events, items, options = {}) =>
      cases.push({ input: { query, ...options }, events, items });
    add(original, [first], [prior]);
    add(correction, [last], [current]);
    add(note, [raw], [], { passages: i % 2 === 0 });
    add(topic, [first, last], [current], { status: 'active' });
    // Half are absent keys, half are genuine hits excluded by the time filter.
    if (i % 2) add('missing' + suffix, [], []);
    else add(note, [], [], { since: last.ts });
  }
  return { cases, cold };
}

function measure(store, cases, expected) {
  const metrics = { correct: 0, total: cases.length, fp: 0, fn: 0, identical: 0,
    readErrors: 0, sourceErrors: 0, examples: [] };
  const results = cases.map(({ input, events, items }, index) => {
    const result = store.recall(input);
    const matches = !expected || equal(result, expected[index]);
    if (matches) metrics.identical++;
    // Count unexpected and missing hits separately, including substitutions.
    let fp = 0, fn = 0;
    function compare(rows, ids) {
      const wanted = new Set(ids);
      for (const row of rows) if (!wanted.delete(row.id)) fp++;
      fn += wanted.size;
    }
    compare(result.events, events.map(e => e.id));
    compare(result.items, items);
    fp += result.probes.length + result.artifacts.length;
    metrics.fp += fp;
    metrics.fn += fn;

    let readOK = true;
    if (events.length) {
      try {
        const rows = store.read({ ids: events.map(e => e.id), around: 0 });
        readOK = equal(rows, events.map(e => ({ ...e, asked: true })));
      } catch (error) {
        if (error.code !== 'NOT_FOUND') throw error;
        readOK = false;
      }
    }
    const sourcesOK = items.every(id => {
      const item = result.items.find(row => row.id === id);
      const source = events.at(-1);
      return equal(item?.sources, [source.id]) && item.body === source.text;
    });
    if (!readOK) metrics.readErrors++;
    if (!sourcesOK) metrics.sourceErrors++;
    if (matches && !fp && !fn && readOK && sourcesOK) metrics.correct++;
    else if (metrics.examples.length < 3) {
      metrics.examples.push({ input, fp, fn, matches, readOK, sourcesOK });
    }
    return result;
  });
  return { metrics, results };
}

async function run(home) {
  const { values } = parseArgs({ options: { baseline: { type: 'string' }, compact: { type: 'boolean' } } });
  const Base = values.baseline
    ? (await import(pathToFileURL(resolve(values.baseline, 'src/store.mjs')).href)).Store
    : Store;
  function usingStore(Type, fn) {
    const store = Type.open({ home, bank, now });
    try { return fn(store); } finally { store.close(); }
  }
  const { cases, cold } = usingStore(Base, fixtures);
  const baseline = usingStore(Base, store => measure(store, cases));
  const evaluate = () => usingStore(Store, store => measure(store, cases, baseline.results).metrics);
  const before = evaluate();
  const args = [fileURLToPath(new URL('./archive.mjs', import.meta.url))];
  if (values.compact) args.push('--compact');
  const archive = spawnSync(process.execPath, args, {
    env: { ...process.env, ALC_HOME: home, ALC_BANK: bank }, encoding: 'utf8', timeout: 60000,
  });
  if (archive.error) throw archive.error;
  if (archive.status !== 0) throw new Error('archive failed: ' + (archive.stderr || archive.stdout || archive.signal));
  const after = evaluate();
  // A successful no-op would otherwise pass every recall check.
  const data = gunzipSync(readFileSync(join(home, 'archive', bank + '.jsonl.gz')));
  const rows = data.toString('utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const archiveOK = equal(rows, cold);
  const passed = archiveOK && [baseline.metrics, before, after].every(m => m.correct === cases.length);
  if (!passed) process.exitCode = 1;
  const reference = baseline.metrics;
  delete reference.identical;
  return { ...after, archived: rows.length, archiveOK, negative: cases.filter(c => !c.events.length).length, baseline: reference, before, passed };
}

try {
  const home = mkdtempSync(join(tmpdir(), 'alc-retention-'));
  try {
    process.env.ALC_HOME = home;
    console.log(JSON.stringify(await run(home)));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} catch (error) {
  process.exitCode = 1;
  console.log(JSON.stringify({ correct: 0, total: 0, fp: 0, fn: 0, passed: false, error: error.message }));
}
