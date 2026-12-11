import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const here = fileURLToPath(new URL('.', import.meta.url));
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const now = '2026-01-01T00:00:00.000Z';
export const publicDir = path.join(here, 'fixtures');
export const ROOT = path.resolve(here, '../..');

export function parseLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export function fixtures() {
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'manifest.json'), 'utf8'));
  const engineering = fs.readFileSync(path.join(publicDir, 'engineering.json'));
  const conversation = gunzipSync(fs.readFileSync(path.join(publicDir, 'longmemeval.jsonl.gz')));
  assert.equal(sha256(engineering), manifest.engineering.sha256, 'Engineering fixture changed');
  assert.equal(sha256(conversation), manifest.conversation.sha256, 'Conversation fixture changed');
  const projects = JSON.parse(engineering);
  const questions = parseLines(conversation.toString('utf8'));
  assert.equal(questions.length, 48);
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
  for (const q of questions) {
    assert(q.gold.length && q.gold.every((i) => Number.isInteger(i) && q.rows[i]), 'Invalid source label');
  }
  assert.equal(projects.length, 2);
  for (const project of projects) {
    const prs = new Set(project.history.map((r) => r.pr));
    assert.equal(prs.size, project.history.length);
    assert(project.questions.every((q) => prs.has(q.pr) && q.query));
    assert.equal(new Set(project.questions.map((q) => q.issue)).size, project.questions.length);
  }
  return { manifest, projects, questions };
}

export async function implementation(location) {
  const root = fs.realpathSync(location);
  const load = (name) => import(pathToFileURL(path.join(root, 'src', name)));
  const { Store } = await load('store.mjs');
  const { runTool } = await load('tools.mjs');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const hash = createHash('sha256');
  for (const folder of ['bin', 'src']) {
    for (const name of fs
      .readdirSync(path.join(root, folder))
      .filter((f) => f.endsWith('.mjs'))
      .sort(order)) {
      hash.update(folder + '/' + name + '\0');
      hash.update(fs.readFileSync(path.join(root, folder, name), 'utf8').replace(/\r\n/g, '\n'));
      hash.update('\0');
    }
  }
  return { root, Store, runTool, identity: { version: pkg.version, runtimeSha256: hash.digest('hex') } };
}

export function withBank(target, asOf, work) {
  const db = new target.Store({ file: ':memory:', bank: 'eval', now: () => asOf });
  const context = { store: () => db, config: { recall: { ledger: 'focus' } } };
  try {
    return work(db, (args) => target.runTool('context_recall', args, context));
  } finally {
    db.close();
  }
}

export function shownIds(text) {
  return new Set([...text.matchAll(/^[▶-] ev#(\d+) /gm)].map((m) => Number(m[1])));
}

export function fingerprint(rows) {
  return sha256(JSON.stringify(rows));
}
