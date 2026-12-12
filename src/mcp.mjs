#!/usr/bin/env node
// MCP 서버 (stdio, JSON-RPC 2.0, 한 줄에 메시지 하나). SDK 없이 직접 구현한다.
//
// 지원: initialize(프로토콜 버전 협상) · notifications/initialized · ping · tools/list · tools/call
// 오류 구분:
//   프로토콜 오류(JSON-RPC error)  : 해석 불가(-32700), 잘못된 요청(-32600), 없는 메서드(-32601),
//                                    잘못된 params·없는 도구(-32602), 초기화 전 호출(-32002)
//   도구 실행 오류(result.isError) : 입력 스키마 위반, 없는 항목, 상태 충돌 등. 모델이 읽고 고칠 수 있게
//                                    결과로 돌려준다. (입력 검증 오류를 isError 로 돌려주는 것은 판단: 모델이 스스로 고칠 수 있다)
// stdout 에는 JSON-RPC 메시지만 쓴다. 진단은 stderr.

import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { AlcError } from './errors.mjs';
import { resolveHome, validateName } from './paths.mjs';
import { createContext, hasTool, runTool, toolList } from './tools.mjs';

export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const PKG = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const NOT_INITIALIZED = -32002;

const INSTRUCTIONS = [
  '장기 맥락 저장소. 세션 시작에 context_state 로 현재 이해 상태를 읽는다.',
  '결정·제약·정정·선호·목표·미해결 질문이 생기면 context_apply 로 기록한다(사용자가 말함 = confirmed, 에이전트 추론 = inferred).',
  '사용자가 추론을 확인하면 CONFIRM, 틀렸다고 하면 REJECT, 내용이 바뀌면 UPDATE.',
  '상태로 답할 수 없으면 context_recall 에 원래 질문과 대체 검색어 묶음 2~3개(queries)를 함께 보낸다. 근거 발췌가 잘렸으면 context_read 로 펼치고, 끝내 못 찾았거나 틀렸던 질문은 context_probe 로 남긴다.',
].join(' ');

/**
 * @param {{ctx: ReturnType<typeof createContext>, write: (msg: object) => void, log?: (s: string) => void}} o
 */
export function createServer({ ctx, write, log = (s) => process.stderr.write(`${s}\n`) }) {
  let initialized = false;

  const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => write({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });

  /** @param {any} msg */
  function dispatch(msg) {
    const isRequest = 'id' in msg;
    const { id, method, params } = msg;
    if (!isRequest) {
      // 알림: 응답하지 않는다.
      if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
      log(`[alc-mcp] 처리하지 않는 알림 무시: ${method}`);
      return;
    }
    if (typeof id !== 'string' && typeof id !== 'number') return fail(null, INVALID_REQUEST, 'id 는 문자열 또는 숫자여야 함');
    if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) return fail(id, INVALID_PARAMS, 'params 는 객체여야 함');

    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        if (typeof requested !== 'string') return fail(id, INVALID_PARAMS, 'initialize 에 protocolVersion(문자열)이 없음');
        const version = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
        initialized = true;
        return reply(id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: PKG.name, title: 'agent-longterm-context', version: PKG.version },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        if (!initialized) return fail(id, NOT_INITIALIZED, '초기화(initialize) 전에는 호출할 수 없음');
        return reply(id, { tools: toolList() });
      case 'tools/call': {
        if (!initialized) return fail(id, NOT_INITIALIZED, '초기화(initialize) 전에는 호출할 수 없음');
        const name = params?.name;
        if (typeof name !== 'string') return fail(id, INVALID_PARAMS, 'tools/call 에 name(문자열)이 없음');
        if (!hasTool(name)) return fail(id, INVALID_PARAMS, `없는 도구: ${name}`);
        const args = params.arguments ?? {};
        if (typeof args !== 'object' || args === null || Array.isArray(args)) return fail(id, INVALID_PARAMS, 'arguments 는 객체여야 함');
        try {
          const { text } = runTool(name, args, ctx);
          return reply(id, { content: [{ type: 'text', text }], isError: false });
        } catch (err) {
          if (err instanceof AlcError) return reply(id, { content: [{ type: 'text', text: `오류 [${err.code}] ${err.message}` }], isError: true });
          // 예상하지 못한 오류(버그·DB 오류)도 도구 실행 오류로 알리되, 스택은 stderr 에 남긴다.
          log(`[alc-mcp] 도구 ${name} 내부 오류: ${err instanceof Error ? err.stack : String(err)}`);
          return reply(id, { content: [{ type: 'text', text: `오류 [INTERNAL] ${err instanceof Error ? err.message : String(err)}` }], isError: true });
        }
      }
      default:
        return fail(id, METHOD_NOT_FOUND, `지원하지 않는 메서드: ${method}`);
    }
  }

  return {
    /** @param {string} line */
    handleLine(line) {
      if (line.trim() === '') return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        return fail(null, PARSE_ERROR, `JSON 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (Array.isArray(msg)) return fail(null, INVALID_REQUEST, 'JSON-RPC 일괄(batch) 요청은 지원하지 않음');
      if (msg === null || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        // 응답 메시지(서버가 보낸 요청에 대한 답)는 이 서버가 요청을 보내지 않으므로 오지 않아야 한다.
        return fail(msg && typeof msg === 'object' && 'id' in msg ? msg.id : null, INVALID_REQUEST, 'jsonrpc "2.0" 과 method 가 있는 객체여야 함');
      }
      try {
        dispatch(msg);
      } catch (err) {
        log(`[alc-mcp] 처리 중 오류: ${err instanceof Error ? err.stack : String(err)}`);
        if ('id' in msg) fail(msg.id, INTERNAL_ERROR, err instanceof Error ? err.message : String(err));
      }
    },
  };
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { bank: { type: 'string' }, home: { type: 'string' } }, strict: true });
  const ctx = createContext({ home: values.home === undefined ? undefined : resolveHome({ ALC_HOME: values.home }), defaultBank: values.bank === undefined ? undefined : validateName('bank', values.bank) });
  // stdio 클라이언트마다 초기화 상태와 설정은 유지하고 SQLite 연결만 회수한다.
  const ms = Number(process.env.ALC_MCP_IDLE_MS);
  const idleMs = Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 60_000;
  let activeBank;
  let timer;
  function release() {
    clearTimeout(timer);
    timer = undefined;
    ctx.close(); // stores 맵도 비우므로 다음 store() 가 다시 연다.
    activeBank = undefined;
  }
  // 도구는 동기적으로 한 뱅크만 쓴다. 요청이 계속 와도 다른 뱅크를 쌓아 두지 않는다.
  const session = {
    ...ctx,
    store(bank = ctx.defaultBank) {
      if (activeBank !== undefined && activeBank !== bank) release();
      const store = ctx.store(bank);
      activeBank = bank;
      clearTimeout(timer);
      timer = undefined;
      return store;
    },
  };
  const server = createServer({ ctx: session, write: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    server.handleLine(line);
    // 실제 뱅크 접근이 끝난 뒤부터 센다. ping 등은 유휴 시간을 연장하지 않는다.
    if (activeBank !== undefined && !timer) {
      timer = setTimeout(() => {
        try {
          release();
        } catch (err) {
          process.stderr.write(`[alc-mcp] 유휴 뱅크 닫기 실패: ${err}\n`);
        }
      }, idleMs).unref();
    }
  });
  rl.on('close', release);
  process.stderr.write(`[alc-mcp] ${PKG.name} ${PKG.version} 시작 (home=${ctx.home}, 기본 bank=${ctx.defaultBank})\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
