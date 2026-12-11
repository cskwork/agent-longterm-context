// Build a relocatable directory from the two checkouts or unpacked packages in a paired report.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { here, implementation, order, sha256 } from './core.mjs';

const { values: opt } = parseArgs({
  options: Object.fromEntries(
    ['baseline', 'candidate', 'reference', 'out'].map((k) => [k, { type: 'string' }]),
  ),
});
if (!opt.baseline || !opt.candidate || !opt.reference || !opt.out)
  throw Error('Use --baseline DIR --candidate DIR --reference report.json --out NEW_DIRECTORY');
const dest = path.resolve(opt.out);
assert(!fs.existsSync(dest), 'Choose a new bundle directory');
const reference = JSON.parse(fs.readFileSync(opt.reference, 'utf8'));
assert.equal(reference.seed, 1848, 'Use the default seed reference');
assert(!reference.fixture.fullConversation, 'Use the bundled subset for the default reference');
assert(/^[a-f0-9]{64}$/.test(reference.fingerprint));
fs.mkdirSync(path.dirname(dest), { recursive: true });
const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.alc-bundle-'));
try {
  for (const name of ['baseline', 'candidate']) {
    const target = await implementation(opt[name]);
    assert.deepEqual(target.identity, reference.arms[name].identity, 'Reference engine mismatch for ' + name);
    const sub = path.join(tmp, name);
    fs.mkdirSync(sub);
    for (const entry of ['bin', 'src', 'LICENSE', 'package.json'])
      fs.cpSync(path.join(target.root, entry), path.join(sub, entry), { recursive: true });
  }
  const candidate = path.join(tmp, 'candidate', 'bench');
  fs.mkdirSync(path.join(candidate, 'longmemeval'), { recursive: true });
  fs.copyFileSync(
    path.join(here, '..', 'longmemeval', 'data.mjs'),
    path.join(candidate, 'longmemeval', 'data.mjs'),
  );
  fs.cpSync(here, path.join(candidate, 'portable'), { recursive: true });
  fs.copyFileSync(path.join(here, 'bundle-main.mjs'), path.join(tmp, 'run.mjs'));
  fs.copyFileSync(path.join(here, 'STANDALONE.md'), path.join(tmp, 'README.md'));
  fs.copyFileSync(opt.reference, path.join(tmp, 'reference.json'));
  const files = {};
  function record(dir) {
    for (const name of fs.readdirSync(dir).sort(order)) {
      const file = path.join(dir, name);
      if (fs.statSync(file).isDirectory()) record(file);
      else files[path.relative(tmp, file).split(path.sep).join('/')] = sha256(fs.readFileSync(file));
    }
  }
  record(tmp);
  fs.writeFileSync(
    path.join(tmp, 'kit.json'),
    JSON.stringify({ schema: 1, reference: reference.fingerprint, files }, null, 2) + '\n',
  );
  fs.renameSync(tmp, dest);
  console.log('Bundled ' + Object.keys(files).length + ' verified files.');
} finally {
  if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
}
