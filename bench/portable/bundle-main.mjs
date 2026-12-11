// Copied to the root of the standalone evaluation archive by make-kit.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const capabilities = new DatabaseSync(':memory:');
try {
  if (!capabilities.prepare("SELECT 1 FROM pragma_module_list WHERE name = 'fts5'").get())
    throw new Error('This evaluation requires SQLite FTS5. Use an official Node 22.16+ LTS or 24 LTS build.');
} finally {
  capabilities.close();
}

const root = fileURLToPath(new URL('.', import.meta.url));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'kit.json'), 'utf8'));
for (const [relative, expected] of Object.entries(lock.files)) {
  const actual = createHash('sha256')
    .update(fs.readFileSync(path.join(root, relative)))
    .digest('hex');
  assert.equal(actual, expected, 'Bundle file changed: ' + relative);
}
const userArgs = process.argv.slice(2);
const supplied = new Set(userArgs.map((a) => a.split('=')[0]));
const defaults = [];
for (const name of ['baseline', 'candidate']) {
  if (!supplied.has('--' + name)) defaults.push('--' + name, path.join(root, name));
}
if (
  !['--seed', '--predictions', '--full-data', '--baseline', '--candidate', '--expect'].some((k) =>
    supplied.has(k),
  )
) {
  defaults.push('--expect', lock.reference);
}
const child = spawnSync(
  process.execPath,
  [path.join(root, 'candidate', 'bench', 'portable', 'run.mjs'), ...defaults, ...userArgs],
  { stdio: 'inherit' },
);
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
