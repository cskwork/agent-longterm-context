// MCP 왕복: 실제 서버 프로세스를 띄워 줄 단위 JSON-RPC 를 주고받는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { once } from 'node:events';
import fs from 'node:fs';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';

/** 정리는 startServer 가 서버 종료 뒤에 한다 */
function newHome() {
  const base = path.join(ROOT, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'mcp-'));
}

function startServer(t, home = newHome(), args = ['--bank', 'mcp-test']) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp.mjs'), ...args], { env: { ...process.env, ALC_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  /** @type {any[]} */
  const inbox = [];
  /** @type {((m: any) => void)[]} */
  const waiters = [];
  const stdoutLines = [];
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    stdoutLines.push(line);
    const msg = JSON.parse(line); // stdout 은 JSON 만이어야 한다
    const w = waiters.shift();
    if (w) w(msg);
    else inbox.push(msg);
  });
  // stdin 을 닫으면 서버가 DB 를 닫고 스스로 끝난다(정상 종료 경로 확인). 끝난 뒤 임시 폴더를 지운다.
  t.after(async () => {
    if (child.exitCode === null) {
      child.stdin.end();
      await once(child, 'exit');
    }
    assert.equal(child.exitCode, 0, 'stdin 종료 뒤 정상 종료');
    fs.rmSync(home, { recursive: true, force: true });
  });
  let nextId = 1;
  const recv = () =>
    new Promise((resolve, reject) => {
      if (inbox.length) return resolve(inbox.shift());
      const timer = setTimeout(() => reject(new Error(`응답 없음. stderr: ${stderr}`)), 10000);
      waiters.push((m) => {
        clearTimeout(timer);
        resolve(m);
      });
    });
  return {
    child,
    stdoutLines,
    get stderr() {
      return stderr;
    },
    sendRaw: (line) => child.stdin.write(`${line}\n`),
    async request(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      const res = await recv();
      assert.equal(res.id, id);
      return res;
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    recv,
  };
}

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } };

test('initialize → tools/list → tools/call 왕복', async (t) => {
  const srv = startServer(t);

  const init = await srv.request('initialize', INIT);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'agent-longterm-context');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  srv.notify('notifications/initialized');

  assert.deepEqual((await srv.request('ping')).result, {});

  const list = await srv.request('tools/list', {});
  const names = list.result.tools.map((x) => x.name).sort();
  assert.deepEqual(names, ['context_apply', 'context_diff', 'context_history', 'context_log', 'context_probe', 'context_read', 'context_recall', 'context_state']);
  for (const tool of list.result.tools) assert.equal(tool.inputSchema.type, 'object');

  const applied = await srv.request('tools/call', {
    name: 'context_apply',
    arguments: {
      event: { role: 'user', text: '배포는 목요일에 한다. 금요일 배포는 금지.' },
      ops: [
        { op: 'ADD', kind: 'constraint', subject: '배포 요일', body: '금요일 배포 금지', certainty: 'confirmed', ref: 'c' },
        { op: 'ADD', kind: 'decision', subject: '배포 일정', body: '목요일 배포', certainty: 'confirmed', ref: 'd' },
        { op: 'LINK', from: '$c', to: '$d', rel: 'causes' },
      ],
    },
  });
  assert.equal(applied.result.isError, false);
  assert.match(applied.result.content[0].text, /ADD → #1[\s\S]*LINK #1 -causes-> #2/);

  const state = await srv.request('tools/call', { name: 'context_state', arguments: { budget: 800 } });
  assert.equal(state.result.isError, false);
  assert.match(state.result.content[0].text, /bank=mcp-test/);
  assert.match(state.result.content[0].text, /#1 \[constraint·확정\] 배포 요일: 금요일 배포 금지/);

  const recall = await srv.request('tools/call', { name: 'context_recall', arguments: { query: '금요일에' } });
  assert.match(recall.result.content[0].text, /ev#1/);

  const other = await srv.request('tools/call', { name: 'context_state', arguments: { bank: 'other' } });
  assert.match(other.result.content[0].text, /저장된 상태 없음/, '뱅크 격리');
});

test('도구 오류는 isError 결과, 프로토콜 오류는 JSON-RPC error', async (t) => {
  const srv = startServer(t);

  const early = await srv.request('tools/list', {});
  assert.equal(early.error.code, -32002, '초기화 전 호출');

  await srv.request('initialize', INIT);
  srv.notify('notifications/initialized');

  // 입력 스키마 위반 → isError (모델이 읽고 고칠 수 있게)
  const bad = await srv.request('tools/call', { name: 'context_apply', arguments: { ops: [{ op: 'ADD', kind: 'opinion', subject: 's', body: 'b', certainty: 'confirmed' }] } });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /INVALID_INPUT[\s\S]*\$\.ops\[0\]\.kind/);

  const badOp = await srv.request('tools/call', { name: 'context_apply', arguments: { ops: [{ op: 'DROP' }] } });
  assert.match(badOp.result.content[0].text, /\$\.ops\[0\]\.op: "ADD" \| "UPDATE"/);

  const extra = await srv.request('tools/call', { name: 'context_state', arguments: { budgett: 100 } });
  assert.match(extra.result.content[0].text, /알 수 없는 속성/);

  const badBank = await srv.request('tools/call', { name: 'context_state', arguments: { bank: '../etc' } });
  assert.equal(badBank.result.isError, true);

  // 상태 충돌 → isError
  const missing = await srv.request('tools/call', { name: 'context_apply', arguments: { ops: [{ op: 'CONFIRM', id: 42 }] } });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /NOT_FOUND.*#42/);

  // 프로토콜 오류
  assert.equal((await srv.request('tools/call', { name: 'no_such_tool', arguments: {} })).error.code, -32602);
  assert.equal((await srv.request('tools/call', { arguments: {} })).error.code, -32602);
  assert.equal((await srv.request('resources/list', {})).error.code, -32601);
  srv.sendRaw('{not json');
  assert.equal((await srv.recv()).error.code, -32700);
  srv.sendRaw('[{"jsonrpc":"2.0","id":99,"method":"ping"}]');
  assert.equal((await srv.recv()).error.code, -32600);

  // 오류 뒤에도 서버는 계속 동작
  assert.deepEqual((await srv.request('ping')).result, {});
});

test('프로토콜 버전 협상: 모르는 버전이면 서버가 지원하는 최신 버전을 제시', async (t) => {
  const srv = startServer(t);
  const r = await srv.request('initialize', { ...INIT, protocolVersion: '1999-01-01' });
  assert.equal(r.result.protocolVersion, '2025-06-18');
  const srv2 = startServer(t);
  const r2 = await srv2.request('initialize', { ...INIT, protocolVersion: '2024-11-05' });
  assert.equal(r2.result.protocolVersion, '2024-11-05');
  assert.equal((await srv2.request('initialize', {})).error.code, -32602);
});

test('stdout 에는 JSON-RPC 메시지만 나간다 (실험 기능 경고가 섞이지 않음)', async (t) => {
  const srv = startServer(t);
  await srv.request('initialize', INIT);
  await srv.request('tools/list', {});
  for (const line of srv.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
  assert.doesNotMatch(srv.stderr, /ExperimentalWarning/);
});

test('낱말 묶음 안내와 도구 호출 계측: 켜져 있을 때 묶음 수만 남기고 질의 원문은 남기지 않는다', async (t) => {
  const home = newHome();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ telemetry: true }));
  const srv = startServer(t, home);
  const init = await srv.request('initialize', INIT);
  assert.match(init.result.instructions, /always also pass 2-3 different keyword sets in queries/);
  srv.notify('notifications/initialized');
  const recallTool = (await srv.request('tools/list', {})).result.tools.find((x) => x.name === 'context_recall');
  assert.match(recallTool.description, /on every call also pass 2-3 keyword sets in queries/);
  assert.match(recallTool.inputSchema.properties.queries.description, /Pass 2-3 sets on every call \(from the first call\)/);

  await srv.request('tools/call', { name: 'context_log', arguments: { events: [{ role: 'user', text: '강아지 보리를 동물병원에 데려갔다' }] } });
  const ok = await srv.request('tools/call', { name: 'context_recall', arguments: { query: '반려견 진료', queries: ['강아지 보리', '동물병원 수의사'], skip_sessions: ['s9'] } });
  assert.equal(ok.result.isError, false);
  const bad = await srv.request('tools/call', { name: 'context_recall', arguments: { query: '반려견', queries: Array(7).fill('개') } });
  assert.equal(bad.result.isError, true);

  const lines = fs.readFileSync(path.join(home, 'logs', 'tool-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const recalls = lines.filter((r) => r.tool === 'context_recall');
  assert.deepEqual(recalls.map((r) => [r.queries, r.skip_sessions, r.ok]), [[2, 1, true], [7, 0, false]]);
  assert.equal(lines.find((r) => r.tool === 'context_log').queries, 0);
  for (const r of lines) assert.equal(typeof r.ms, 'number');
  assert.doesNotMatch(JSON.stringify(lines), /반려견|강아지|동물병원/, '질의 원문은 남기지 않는다');
});

test('계측이 꺼져 있으면 도구 호출 기록을 만들지 않는다', async (t) => {
  const home = newHome();
  const srv = startServer(t, home);
  await srv.request('initialize', INIT);
  srv.notify('notifications/initialized');
  await srv.request('tools/call', { name: 'context_recall', arguments: { query: '아무거나', queries: ['다른 말'] } });
  if (process.env.ALC_TELEMETRY !== 'on') assert.equal(fs.existsSync(path.join(home, 'logs', 'tool-calls.jsonl')), false);
});

test('MCP 왕복: 배열의 배열 queries 는 받고, 빈 context_read 는 다음 할 일을 알려 준다', async (t) => {
  const srv = startServer(t);
  await srv.request('initialize', INIT);
  srv.notify('notifications/initialized');
  await srv.request('tools/call', { name: 'context_log', arguments: { role: 'user', text: '숫자 키패드의 삭제 키가 안 눌린다' } });
  const nested = await srv.request('tools/call', { name: 'context_recall', arguments: { query: '키패드 삭제 키', queries: [['키패드', '숫자'], ['삭제 키', '터치']] } });
  assert.equal(nested.result.isError, false);
  const asJson = await srv.request('tools/call', { name: 'context_recall', arguments: { query: '키패드 삭제 키', queries: '[["키패드","숫자"],["삭제 키","터치"]]' } });
  assert.equal(asJson.result.isError, false);
  const empty = await srv.request('tools/call', { name: 'context_read', arguments: {} });
  assert.equal(empty.result.isError, true);
  assert.match(empty.result.content[0].text, /먼저 context_recall 로 찾은 뒤/);
  const one = await srv.request('tools/call', { name: 'context_read', arguments: { id: '#1' } });
  assert.equal(one.result.isError, false);
  assert.match(one.result.content[0].text, /삭제 키/);
});
