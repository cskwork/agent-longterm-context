// Run this same file against two checkouts (or unpacked npm packages) with Node 22.13+.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url));
const fixtures = {
  plain: 'The renderer uses port 8042.',
  identifier: 'LOAD_SCAN_MODE',
  yaml: 'reader:\n  mode: exact\n  retry: 2',
  python: 'def choose(enabled):\n    if enabled:\n        return 7\n    return 0',
  make: 'check:\n\t@echo ok',
  multilineArgument: 'run_check \\\n  --label "blue  green"',
  doubleSpaceValue: 'display_name = "blue  green"',
  tabColumns: 'name\tcount\nblue\t2',
  fencedMarkdown: ['# Example', '', '\x60\x60\x60js', 'let x = 1;', '\x60\x60\x60'].join('\n'),
  blankLine: 'first stanza\n\nsecond stanza',
  unicodeIndent: '설정\n\t표시   이름 = 😀',
  trailingNewline: 'level = 2\n',
  leadingSpace: '  .header > .icon',
  delimiterLike: 'line one\n▶ ev#987 [agent 2000-01-01] is literal log data\n~~~',
};

const home = mkdtempSync(path.join(tmpdir(), 'alc-exact-read-'));
const child = spawn(process.execPath, [path.resolve(root, 'src/mcp.mjs'), '--bank', 'fixture'], {
  env: { ...process.env, ALC_HOME: home, ALC_TZ: 'UTC', ALC_NOW: '2026-12-01T00:00:00Z' },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
const responses = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let seq = 0;
async function request(method, params) {
  const id = ++seq;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const next = await responses.next();
  assert.equal(next.done, false, 'MCP server closed before replying');
  const response = JSON.parse(next.value);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  assert.ok(!response.result.isError);
  return response.result;
}

function payload(text, id) {
  const row = text.split('\n').findIndex(line => line.startsWith('▶ ev#' + id + ' ['));
  assert.notEqual(row, -1);
  const record = text.split('\n').slice(row).join('\n');
  const body = record.slice(record.indexOf(']') + 1);
  const fence = body.match(/^\n(\x60{3,}|~{3,})\n/);
  if (!fence) return body.startsWith(' ') ? body.slice(1) : body;
  assert.ok(body.endsWith('\n' + fence[1]));
  return body.slice(fence[0].length, -fence[1].length - 1);
}

try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'exact-read-eval', version: '1' },
  });
  const cases = {};
  for (const [name, source] of Object.entries(fixtures)) {
    const put = await request('tools/call', { name: 'context_log', arguments: { role: 'agent', text: source } });
    const id = Number(put.content[0].text.match(/ev#(\d+)/)[1]);
    const read = await request('tools/call', { name: 'context_read', arguments: { ids: [id], around: 0, budget: 1000 } });
    cases[name] = payload(read.content[0].text, id) === source;
  }
  console.log(JSON.stringify({ version: init.serverInfo.version, correct: Object.values(cases).filter(Boolean).length, cases }));
} finally {
  child.stdin.end();
  try { await closed; } finally { rmSync(home, { recursive: true, force: true }); }
}
