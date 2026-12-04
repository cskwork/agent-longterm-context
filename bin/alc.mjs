#!/usr/bin/env node
// agent-longterm-context CLI. MCP 도구와 같은 정의·검증을 쓴다.

import fs from 'node:fs';
import { parseArgs } from 'node:util';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(`오류: Node ${process.versions.node} 는 지원하지 않음. Node 22.13 이상이 필요함(node:sqlite).\n`);
  process.exit(1);
}

const { AlcError } = await import('../src/errors.mjs');

const HELP = `alc — agent-longterm-context CLI

사용법: alc <명령> [옵션]

공통 옵션
  --bank <이름>     뱅크 (기본: ALC_BANK 또는 "default")
  --json            사람이 읽는 글 대신 JSON 출력

명령
  state [--branch b] [--at 시각] [--budget n]       현재(또는 그 시점) 상태. 훅에서 주입용
  apply (--ops '<JSON 배열>' | --file ops.json | --ops -)   상태 연산 적용 (- 는 표준입력)
        [--event-role user --event-text "근거 발언"]
  log --role <user|agent|tool|system|note> --text <글|-> [--session s]
  recall <질의> [--since t] [--until t] [--status active|all] [--depth items|history|raw] [--limit n] [--budget n]
  history <항목 id> [--budget n]
  probe --question <질문> [--note 메모] [--item id]... [--event id]...
  probe --id <probe id> [--item id]... [--event id]...
  diff --from <시각> [--to 시각] [--branch b] [--budget n]
  banks                                             뱅크 목록
  doctor                                            설치 점검
  mcp                                               MCP 서버(stdio) 실행 (src/mcp.mjs 와 같음)
  help

환경 변수
  ALC_HOME   저장 위치 (절대 경로, 기본 ~/.agent-longterm-context)
  ALC_BANK   기본 뱅크

예
  alc state --bank my-project --budget 1500
  alc apply --bank my-project --ops '[{"op":"ADD","kind":"decision","subject":"DB","body":"SQLite 를 쓴다","certainty":"confirmed"}]'
  alc recall --bank my-project "토큰 예산"
`;

const COMMON = { bank: { type: 'string' }, json: { type: 'boolean' } };
const SPECS = {
  state: { branch: { type: 'string' }, at: { type: 'string' }, budget: { type: 'string' } },
  apply: { ops: { type: 'string' }, file: { type: 'string' }, 'event-role': { type: 'string' }, 'event-text': { type: 'string' }, 'event-session': { type: 'string' } },
  log: { role: { type: 'string' }, text: { type: 'string' }, session: { type: 'string' } },
  recall: { since: { type: 'string' }, until: { type: 'string' }, status: { type: 'string' }, depth: { type: 'string' }, limit: { type: 'string' }, budget: { type: 'string' } },
  history: { budget: { type: 'string' } },
  probe: { id: { type: 'string' }, question: { type: 'string' }, note: { type: 'string' }, item: { type: 'string', multiple: true }, event: { type: 'string', multiple: true } },
  diff: { from: { type: 'string' }, to: { type: 'string' }, branch: { type: 'string' }, budget: { type: 'string' } },
};

/** 정수 옵션 (조용히 바꾸지 않고 잘못되면 오류) */
function int(name, v) {
  if (v === undefined) return undefined;
  if (!/^-?\d+$/.test(v)) throw new AlcError('INVALID_INPUT', `--${name} 는 정수여야 함: ${v}`);
  return Number(v);
}

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

/** 정의되지 않은 키를 뺀다 (스키마의 additionalProperties 검사 대상에서 undefined 제외) */
function clean(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

/** @param {string} cmd @param {Record<string, any>} v @param {string[]} pos */
function toolArgs(cmd, v, pos) {
  const needPos = (n, what) => {
    if (pos.length !== n) throw new AlcError('INVALID_INPUT', `${cmd}: ${what} 를 ${n}개 줄 것 (받은 위치 인자 ${pos.length}개)`);
  };
  switch (cmd) {
    case 'state':
      needPos(0, '위치 인자');
      return ['context_state', clean({ bank: v.bank, branch: v.branch, at: v.at, budget: int('budget', v.budget) })];
    case 'apply': {
      needPos(0, '위치 인자');
      if ((v.ops === undefined) === (v.file === undefined)) throw new AlcError('INVALID_INPUT', 'apply: --ops 와 --file 중 정확히 하나를 줄 것');
      const raw = v.file !== undefined ? fs.readFileSync(v.file, 'utf8') : v.ops === '-' ? readStdin() : v.ops;
      let ops;
      try {
        ops = JSON.parse(raw);
      } catch (err) {
        throw new AlcError('INVALID_INPUT', `apply: 연산 JSON 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
      let event;
      if (v['event-text'] !== undefined || v['event-role'] !== undefined) {
        if (v['event-text'] === undefined || v['event-role'] === undefined) throw new AlcError('INVALID_INPUT', 'apply: --event-role 과 --event-text 는 함께 줄 것');
        event = clean({ role: v['event-role'], text: v['event-text'], session: v['event-session'] });
      }
      return ['context_apply', clean({ bank: v.bank, ops, event })];
    }
    case 'log':
      needPos(0, '위치 인자');
      return ['context_log', clean({ bank: v.bank, role: v.role, text: v.text === '-' ? readStdin() : v.text, session: v.session })];
    case 'recall':
      if (pos.length === 0) throw new AlcError('INVALID_INPUT', 'recall: 질의를 줄 것');
      return ['context_recall', clean({ bank: v.bank, query: pos.join(' '), since: v.since, until: v.until, status: v.status, depth: v.depth, limit: int('limit', v.limit), budget: int('budget', v.budget) })];
    case 'history':
      needPos(1, '항목 id');
      return ['context_history', clean({ bank: v.bank, id: int('id', pos[0]), budget: int('budget', v.budget) })];
    case 'probe':
      needPos(0, '위치 인자');
      return ['context_probe', clean({ bank: v.bank, id: int('id', v.id), question: v.question, note: v.note, items: v.item?.map((x) => int('item', x)), events: v.event?.map((x) => int('event', x)) })];
    case 'diff':
      needPos(0, '위치 인자');
      return ['context_diff', clean({ bank: v.bank, from: v.from, to: v.to, branch: v.branch, budget: int('budget', v.budget) })];
  }
  throw new AlcError('INVALID_INPUT', `알 수 없는 명령: ${cmd}`);
}

async function main(argv) {
  const cmd = argv[0];
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === 'doctor') {
    const { doctor } = await import('../src/doctor.mjs');
    const r = doctor();
    process.stdout.write(`${r.lines.join('\n')}\n`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'mcp') {
    const { main: mcpMain } = await import('../src/mcp.mjs');
    mcpMain(argv.slice(1));
    return null;
  }
  if (cmd === 'banks') {
    const { listBanks, resolveHome } = await import('../src/paths.mjs');
    const home = resolveHome();
    const banks = listBanks(home);
    process.stdout.write(banks.length ? `${banks.join('\n')}\n` : `(뱅크 없음: ${home})\n`);
    return 0;
  }
  if (!(cmd in SPECS)) throw new AlcError('INVALID_INPUT', `알 수 없는 명령: ${cmd} (alc help 참고)`);
  const { values, positionals } = parseArgs({ args: argv.slice(1), options: { ...COMMON, ...SPECS[/** @type {keyof typeof SPECS} */ (cmd)] }, allowPositionals: true, strict: true });
  const [tool, args] = toolArgs(cmd, values, positionals);
  const { createContext, runTool } = await import('../src/tools.mjs');
  const ctx = createContext();
  try {
    const { data, text } = runTool(tool, args, ctx);
    process.stdout.write(values.json ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`);
  } finally {
    ctx.close();
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (err) => {
    if (err instanceof AlcError) process.stderr.write(`오류 [${err.code}] ${err.message}\n`);
    else if (err && /** @type {any} */ (err).code?.startsWith?.('ERR_PARSE_ARGS')) process.stderr.write(`오류 [INVALID_INPUT] ${err.message} (alc help 참고)\n`);
    else process.stderr.write(`오류 [INTERNAL] ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exitCode = 1;
  },
);
