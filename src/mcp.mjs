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
import { telemetry } from './telemetry.mjs';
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
  'Long-term context store. At session start, read the current understanding state with context_state.',
  'When a decision, constraint, correction, preference, goal or open question comes up, record it with context_apply (said by the user = confirmed, inferred by the agent = inferred).',
  'When the user confirms an inference, CONFIRM it; when the user says it is wrong, REJECT it; when the content changes, UPDATE it.',
  'When the state cannot answer, use context_recall (a question sentence works as the query; always also pass 2-3 different keyword sets in queries), context_read when an excerpt is cut, and context_probe to record questions you finally could not answer or got wrong.',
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
        const t0 = performance.now();
        // 계측(켜져 있을 때만): 도구 이름, 낱말 묶음·뺀 세션 수, 성공 여부, 시간. 질의 원문은 남기지 않는다.
        const record = (ok) => telemetry(ctx, 'tool-calls', { tool: name, queries: Array.isArray(args.queries) ? args.queries.length : 0, skip_sessions: Array.isArray(args.skip_sessions) ? args.skip_sessions.length : 0, ok, ms: Math.round(performance.now() - t0) });
        try {
          const { text } = runTool(name, args, ctx);
          record(true);
          return reply(id, { content: [{ type: 'text', text }], isError: false });
        } catch (err) {
          record(false);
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
  const server = createServer({ ctx, write: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => server.handleLine(line));
  rl.on('close', () => ctx.close());
  process.stderr.write(`[alc-mcp] ${PKG.name} ${PKG.version} 시작 (home=${ctx.home}, 기본 bank=${ctx.defaultBank})\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
