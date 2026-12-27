#!/usr/bin/env node
// Run from a per-user scheduler. No persistent polling process or external calls.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from '../src/sqlite.mjs';
import { resolveHome, listBanks, bankFile } from '../src/paths.mjs';
import { importOpenCode, defaultDB } from '../src/opencode.mjs';
import { checkPreservation } from '../src/preservation.mjs';
import { housekeep } from '../src/housekeep.mjs';
import { createInterface } from 'node:readline';

process.umask(0o077);
const home = resolveHome();
const day = 86400000;
const now = Date.now();
const updatedAt = new Date(now).toISOString();
const metrics = path.join(home, 'metrics.json');
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const run = (name, ...args) => execFileSync(process.execPath,
  [fileURLToPath(new URL(name + '.mjs', import.meta.url)), ...args],
  { encoding:'utf8', timeout: 900000, stdio:['ignore','pipe','pipe'] });
const size = file => fs.statSync(file, {throwIfNoEntry:false})?.size ?? 0;
async function latency() {
  const file = path.join(home, 'logs/auto-recall.jsonl');
  if (!fs.existsSync(file)) return null;
  const samples = [];
  // Bound the read even when telemetry has been enabled for years.
  const input = fs.createReadStream(file, {start: Math.max(0, size(file) - 4194304)});
  for await (const line of createInterface({input})) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (Date.parse(row?.ts) > now-day && Number.isFinite(row.ms) && row.ms >= 0) samples.push(row.ms);
  }
  samples.sort((a,b) => a-b);
  return samples[Math.ceil(samples.length * .95)-1] ?? null;
}
async function maintain() {
  checkPreservation(home);
  const old = read(metrics);
  const errors = [];
  const db = process.env.ALC_OPENCODE_DB || defaultDB();
  let ingestion = null;
  if (fs.existsSync(db)) {
    try { ingestion = importOpenCode(db); } catch { errors.push('import'); }
  }
  const names = listBanks(home);
  if (!names.length) throw Error('No banks');
  const bytes = names.reduce((sum,n) => sum + size(bankFile(home,n)),0);
  const history = (old.history ?? []).filter(p => p.time >= now-31*day && p.time < now && Number.isFinite(p.bytes));
  const first = history.find(p => p.time <= now - day/24);
  const growthBytesPerDay = first ? Math.round((bytes-first.bytes)*day/(now-first.time)) : null;
  if (!history.length || now-history.at(-1).time >= day/24) history.push({time:now,bytes});
  let lastMaintenance = old.lastMaintenance ?? null;
  let recall = old.recall ?? null;
  let housekeeping = old.housekeeping ?? null;
  if (!lastMaintenance || now - Date.parse(lastMaintenance) >= day || process.argv.includes('--daily')) {
    try {
      const score = JSON.parse(run('retention-eval','--compact'));
      recall = {correct:score.correct,total:score.total,fp:score.fp,fn:score.fn,label:'synthetic',measuredAt:updatedAt};
      if (!score.passed || !(score.correct/score.total > .99)) throw Error('Evaluation');
      run('snapshot');
      run('archive');
      housekeeping = housekeep(home, { now });
      lastMaintenance = updatedAt;
    } catch (error) {
      if (error.stdout) {
        try {
          const failed = JSON.parse(error.stdout);
          if (failed.passed === false) recall = {correct:failed.correct,total:failed.total,label:'synthetic',measuredAt:updatedAt};
        } catch { /* invalid subprocess output */ }
      }
      errors.push('daily');
    }
  }
  const value = {updatedAt,bytes,growthBytesPerDay,history,latencyP95Ms:await latency(),recall,ingestion,housekeeping,lastMaintenance,errors};
  const tmp = metrics + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(tmp,metrics);
  console.log(JSON.stringify({...value,history:undefined}));
  if (errors.length) process.exitCode = 1;
}
const lock = new DatabaseSync(path.join(home,'.maintenance.lock'));
try {
  lock.exec('BEGIN IMMEDIATE');
  await maintain();
} finally { lock.close(); }
