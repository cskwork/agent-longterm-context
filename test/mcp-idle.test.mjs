import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { ROOT, tmpHome } from './helpers.mjs';

function client(t, home, bank, idleMs) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp.mjs'), '--bank', bank], {
    env: { ...process.env, ALC_HOME: home, ALC_MCP_IDLE_MS: String(idleMs) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  return async (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    const msg = JSON.parse((await lines.next()).value);
    assert.equal(msg.id, id);
    return msg;
  };
}

const init = { protocolVersion: '2025-06-18' };
const state = { name: 'context_state' };
// Each synthetic bank has a single connection. SQLite removes its WAL on last close.
const wal = (home, bank) => fs.existsSync(path.join(home, 'banks', bank + '.db-wal'));

test('idle stdio releases SQLite despite pings and reopens with persisted state', { timeout: 10000 }, async (t) => {
  const home = tmpHome();
  const rpc = client(t, home, 'idle', 250);
  await rpc('initialize', init);
  await rpc('tools/list');
  assert.equal(wal(home, 'idle'), false);
  const ops = [{ op: 'ADD', kind: 'fact', subject: 'idle-marker', body: 'synthetic', certainty: 'confirmed' }];
  const applied = await rpc('tools/call', { name: 'context_apply', arguments: { ops } });
  assert.equal(applied.result.isError, false);
  assert.ok(wal(home, 'idle'));
  for (let i = 0; i < 40 && wal(home, 'idle'); i++) {
    await wait(40);
    assert.deepEqual((await rpc('ping')).result, {});
  }
  assert.equal(wal(home, 'idle'), false);
  const reopened = await rpc('tools/call', state);
  assert.match(reopened.result.content[0].text, /idle-marker/);
  assert.ok(wal(home, 'idle'));
});

test('bank switches bound open handles and preserve independent stdio sessions', { timeout: 10000 }, async (t) => {
  const home = tmpHome();
  const a = client(t, home, 'alpha', 60000);
  const b = client(t, home, 'beta', 60000);
  await a('initialize', init);
  assert.equal((await b('tools/call', state)).error.code, -32002);
  await b('initialize', init);
  for (const [rpc, bank] of [[a, 'alpha'], [b, 'beta']]) {
    assert.ok((await rpc('tools/call', state)).result.content[0].text.includes('bank=' + bank));
    assert.ok(wal(home, bank));
  }
  await a('tools/call', { ...state, arguments: { bank: 'other' } });
  assert.equal(wal(home, 'alpha'), false);
  assert.ok(wal(home, 'other'));
  assert.ok(wal(home, 'beta'));
  assert.match((await a('tools/call', state)).result.content[0].text, /bank=alpha/);
  assert.equal(wal(home, 'other'), false);
});
