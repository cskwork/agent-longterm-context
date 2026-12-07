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
  read <원문 id>... [--around n] [--budget n]        원문 전문과 같은 세션의 앞뒤 발화
  auto-recall [--prompt 글] [--log] [--budget n]     자동 회상: 질문 문장으로 검색한 결과를 출력한다.
        --prompt 가 없으면 표준입력의 훅 JSON({"prompt": ...})을 읽는다(Claude Code UserPromptSubmit 훅).
        --log 는 검색 뒤 그 질문을 user 원문으로 남긴다(훅 JSON 의 session_id 가 세션이 된다). 검색할 낱말이 없거나 일치가 없으면 아무것도 출력하지 않는다.
        환경 변수 ALC_AUTO_RECALL=off 면 아무것도 출력하지도 남기지도 않는다(자동화 도구가 부르는 Claude 용).
        [--ledger session|hits] [--exclude-roles tool] [--hook-json] [--min-weight n]: 원장 방식, 후보에서 뺄 역할, Codex 용 JSON 출력,
        약한 일치 거르기(가장 잘 맞은 원문의 드문 낱말 가중치 합이 n 미만이면 붙이지 않음. 상태 항목·probe 가 걸리면 거르지 않는다).
        뱅크·예산·원장 기본값은 <ALC_HOME>/config.json 에서 읽는다(작업 폴더 연결이 있으면 연결된 폴더에서만 동작).
  import-transcript [--file 경로] [--format claude|codex] [--cwd 폴더] [--verbose]
        대화 기록(JSONL)의 새 줄을 원문으로 넣는다. --file 이 없으면 표준입력의 훅 JSON(transcript_path, cwd, session_id)을 읽는다(Stop 훅).
        사용자 발화도 여기서 들어가므로 auto-recall 의 --log 와 같이 쓰지 말 것(세션 이름이 달라 두 번 남는다).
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
  ALC_AUTO_RECALL  off 면 auto-recall 이 아무것도 하지 않음
  ALC_TZ     표시 시간대 (IANA 이름, 예: Asia/Seoul. 기본: 시스템 시간대). 저장은 언제나 UTC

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
  read: { around: { type: 'string' }, budget: { type: 'string' } },
  'auto-recall': { prompt: { type: 'string' }, log: { type: 'boolean' }, budget: { type: 'string' }, limit: { type: 'string' }, ledger: { type: 'string' }, 'exclude-roles': { type: 'string' }, 'hook-json': { type: 'boolean' }, 'min-weight': { type: 'string' } },
  'import-transcript': { file: { type: 'string' }, format: { type: 'string' }, cwd: { type: 'string' }, verbose: { type: 'boolean' } },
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
    case 'read':
      if (pos.length === 0) throw new AlcError('INVALID_INPUT', 'read: 원문 id 를 하나 이상 줄 것');
      return ['context_read', clean({ bank: v.bank, ids: pos.map((x) => int('id', x)), around: int('around', v.around), budget: int('budget', v.budget) })];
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

/** 훅 JSON(표준입력). 프롬프트·세션·작업 폴더·대화 기록 경로를 꺼낸다. @param {string} cmd */
function readHook(cmd) {
  const raw = readStdin();
  try {
    const hook = JSON.parse(raw);
    if (hook === null || typeof hook !== 'object') throw new Error('객체가 아님');
    return hook;
  } catch (err) {
    throw new AlcError('INVALID_INPUT', `${cmd}: 표준입력이 훅 JSON 이 아님: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 훅이 쓸 뱅크. --bank > ALC_BANK > config.json 의 작업 폴더 연결 > "default".
 * config.json 에 연결이 하나라도 있는데 이 폴더가 연결되지 않았으면 null(아무것도 하지 않음).
 * @param {any} v @param {ReturnType<import('../src/config.mjs').loadConfig>} config @param {string|undefined} cwd
 */
async function hookBank(v, config, cwd) {
  if (v.bank !== undefined) return v.bank;
  const { resolveDefaultBank } = await import('../src/paths.mjs');
  if (process.env.ALC_BANK !== undefined) return resolveDefaultBank();
  const { bankForCwd } = await import('../src/config.mjs');
  const mapped = bankForCwd(config, cwd ?? process.cwd());
  if (mapped) return mapped;
  return config.banks.length ? null : resolveDefaultBank();
}

/** 계측 한 줄을 <home>/logs/<name>.jsonl 에 덧붙인다. config.json 의 "telemetry": true 또는 ALC_TELEMETRY=on 일 때만(실패해도 훅은 계속).
 * @param {{home: string, config: {telemetry: boolean}}} ctx @param {string} name @param {object} rec */
function telemetry({ home, config }, name, rec) {
  if (!config.telemetry && process.env.ALC_TELEMETRY !== 'on') return;
  try {
    const dir = `${home}/logs`;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(`${dir}/${name}.jsonl`, `${JSON.stringify({ ts: new Date().toISOString(), ...rec })}\n`);
  } catch {
    // 계측 실패는 회상 결과에 영향을 주지 않는다
  }
}

/** 자동 회상 (UserPromptSubmit 훅). 출력이 그대로 모델 맥락에 붙는다. @param {string[]} args */
async function autoRecall(args) {
  const t0 = performance.now();
  const c0 = process.cpuUsage();
  const { values: v, positionals } = parseArgs({ args, options: { ...COMMON, ...SPECS['auto-recall'] }, allowPositionals: true, strict: true });
  if (positionals.length) throw new AlcError('INVALID_INPUT', 'auto-recall: 위치 인자는 받지 않음 (--prompt 또는 표준입력)');
  // 자동화 도구(리뷰어·보고서 생성기 등)가 같은 설정으로 Claude 를 부를 때 끈다: 기계 프롬프트가 기억에 쌓이지 않고, 지난 대화가 그 프롬프트에 붙지 않는다.
  const switchValue = process.env.ALC_AUTO_RECALL;
  if (switchValue !== undefined && switchValue !== 'on' && switchValue !== 'off') throw new AlcError('CONFIG', `ALC_AUTO_RECALL 은 on 또는 off: ${JSON.stringify(switchValue)}`);
  if (switchValue === 'off') return 0;
  let prompt = v.prompt;
  /** @type {string|undefined} 훅이 알려 준 세션. --log 로 남기는 원문에 붙는다(회상 결과가 세션 단위로 묶인다). */
  let session;
  /** @type {string|undefined} */
  let cwd;
  if (prompt === undefined) {
    const hook = readHook('auto-recall');
    if (typeof hook.prompt !== 'string') throw new AlcError('INVALID_INPUT', 'auto-recall: 훅 JSON 에 prompt(문자열)가 없음');
    if (hook.session_id !== undefined && typeof hook.session_id !== 'string') throw new AlcError('INVALID_INPUT', 'auto-recall: 훅 JSON 의 session_id 가 문자열이 아님');
    prompt = hook.prompt;
    session = hook.session_id;
    cwd = typeof hook.cwd === 'string' ? hook.cwd : undefined;
  }
  const { isMachinePrompt } = await import('../src/machine-prompts.mjs');
  if (isMachinePrompt(prompt)) return 0;
  const { rankTerms } = await import('../src/search.mjs');
  const { createContext, renderRecall } = await import('../src/tools.mjs');
  const { checkBudget } = await import('../src/tokens.mjs');
  const { LEDGER_MODES } = await import('../src/config.mjs');
  const ctx = createContext({ cwd });
  try {
    const bank = await hookBank(v, ctx.config, cwd);
    if (bank === null) return 0;
    const d = ctx.config.recall;
    const ledger = v.ledger ?? d.ledger ?? 'session';
    if (!LEDGER_MODES.includes(ledger)) throw new AlcError('INVALID_INPUT', `--ledger 는 ${LEDGER_MODES.join('|')} 중 하나: ${ledger}`);
    const excludeRoles = v['exclude-roles'] !== undefined ? v['exclude-roles'].split(',').map((x) => x.trim()).filter(Boolean) : d.excludeRoles ?? [];
    const budget = checkBudget(int('budget', v.budget) ?? d.budget ?? 4000);
    const minWeight = v['min-weight'] !== undefined ? Number(v['min-weight']) : d.minWeight ?? 0;
    if (!(minWeight >= 0)) throw new AlcError('INVALID_INPUT', `--min-weight 는 0 이상 숫자: ${v['min-weight']}`);
    const store = ctx.store(bank);
    let out = '';
    let gated = false;
    /** @type {any} */
    let signal = null;
    if (prompt.trim() !== '' && rankTerms(prompt).length > 0) {
      const r = store.recall({ query: prompt, limit: int('limit', v.limit) ?? 30, excludeRoles, recency: d.recency, passages: ledger === 'focus' });
      signal = r.signal;
      gated = minWeight > 0 && r.items.length + r.probes.length === 0 && r.signal.bestWeight < minWeight;
      if (!gated && r.items.length + r.probes.length + r.events.length > 0) {
        out = `<memory hits: past context found for this message; expand with context_read>
${renderRecall(r, 'raw', budget, store, { ledger })}
</memory hits>
`;
      }
    }
    if (out) process.stdout.write(v['hook-json'] ? `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: out } })}\n` : out);
    if (v.log && prompt.trim() !== '') store.log({ role: 'user', text: prompt.slice(0, 20000), session });
    const cpu = process.cpuUsage(c0);
    telemetry(ctx, 'auto-recall', { bank, budget, ledger, gated, best_weight: signal ? Math.round(signal.bestWeight * 10) / 10 : null, prompt_chars: prompt.length, out_chars: out.length, ms: Math.round(performance.now() - t0), cpu_ms: Math.round((cpu.user + cpu.system) / 1000) });
  } finally {
    ctx.close();
  }
  return 0;
}

/** 대화 기록 가져오기 (Stop 훅). 새 줄만 넣고 아무것도 출력하지 않는다(--verbose 면 요약). @param {string[]} args */
async function importTranscriptCmd(args) {
  const t0 = performance.now();
  const c0 = process.cpuUsage();
  const { values: v, positionals } = parseArgs({ args, options: { ...COMMON, ...SPECS['import-transcript'] }, allowPositionals: true, strict: true });
  if (positionals.length) throw new AlcError('INVALID_INPUT', 'import-transcript: 위치 인자는 받지 않음 (--file 또는 표준입력의 훅 JSON)');
  if (process.env.ALC_AUTO_RECALL === 'off') return 0;
  let file = v.file;
  /** @type {string|undefined} */
  let cwd = v.cwd;
  /** @type {string|undefined} */
  let sessionId;
  if (file === undefined) {
    const hook = readHook('import-transcript');
    if (typeof hook.transcript_path !== 'string' || !hook.transcript_path) return 0;
    file = hook.transcript_path;
    cwd = typeof hook.cwd === 'string' ? hook.cwd : cwd;
    sessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
  }
  if (v.format !== undefined && v.format !== 'claude' && v.format !== 'codex') throw new AlcError('INVALID_INPUT', `--format 은 claude 또는 codex: ${v.format}`);
  const { createContext } = await import('../src/tools.mjs');
  const { importTranscript } = await import('../src/transcript.mjs');
  const ctx = createContext({ cwd });
  try {
    const bank = await hookBank(v, ctx.config, cwd);
    if (bank === null) return 0;
    const r = importTranscript(ctx.store(bank), { home: ctx.home, file, format: /** @type {any} */ (v.format), sessionId });
    const cpu = process.cpuUsage(c0);
    telemetry(ctx, 'import', { bank, file, ...r, ms: Math.round(performance.now() - t0), cpu_ms: Math.round((cpu.user + cpu.system) / 1000) });
    if (v.verbose) process.stdout.write(`${JSON.stringify({ bank, ...r })}\n`);
  } finally {
    ctx.close();
  }
  return 0;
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
  if (cmd === 'auto-recall') return autoRecall(argv.slice(1));
  if (cmd === 'import-transcript') return importTranscriptCmd(argv.slice(1));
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
