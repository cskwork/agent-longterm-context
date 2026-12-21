// 사용자 설정 파일 <ALC_HOME>/config.json (선택).
//
// {
//   "banks":  { "/abs/project/path": "my-project" },   // 작업 폴더 → 뱅크. 하위 폴더(워크트리 포함)도 같은 뱅크. 가장 긴 경로가 이긴다.
//   "recall": { "ledger": "focus", "budget": 8000, "laterBudget": 8000, "maxChars": 9500, "projectScope": "prefer", "injectConfirmed": true, "laterMode": "pointers" }  // v0.8.0 코딩 환경 고정 권장 기본값
//   ledger: focus(기본, 스키마 3 패시지 검색 + 걸린 대목·에이전트 답. 도구 줄은 색인에 없어 excludeRoles 와 무관) | session(세션의 사용자 발화 전부) | hits(걸린 발화와 앞뒤)
//   adaptiveBudget: 자동 회상 전용. 기본 false. 첫·이후 예산이 8000이고 해당 CLI 예산을 지정하지 않았을 때만
//     2000 단위로 줄여 본다. 출력이 달라지거나 글자 상한을 넘으면 기존 8000 경로를 쓴다.
//   firstPromptOnly: 자동 회상 전용. 기본 true. 세션(훅 JSON 의 session_id)마다 회상 결과를 처음 붙인 한 번만 붙인다. false 면 매 프롬프트 회상.
//   laterMinWeight, laterBudget: 자동 회상 전용. 기본 10, 8000. firstPromptOnly 일 때 이후 프롬프트도 다시 검색해, 이 대화에 없고
//     아직 붙이지 않은 기억의 가중치가 laterMinWeight 이상이면 laterBudget 으로 붙인다. laterBudget 0 이면 다시 검색하지 않는다.
//   reminder: 자동 회상 전용. 기본 true. 이후 프롬프트에 붙일 기억이 없으면 기억 도구를 쓰라는 한 줄 안내를 붙인다.
//   minWeight: 자동 회상 전용. 가장 잘 맞은 원문의 드문 낱말 가중치 합(signal.bestWeight)이 이보다 낮으면 아무것도 붙이지 않는다.
//   maxChars: 자동 회상 전용. 기본 9500, 0 이면 없음. 붙일 글 전체의 글자 상한. Claude Code 는 훅 출력이 10,000자를 넘으면
//     파일로 빼고 앞 2KB 미리보기만 대화에 넣는다(2026-12-09 실측). 넘으면 예산을 줄여 다시 조립한다.
//   gate: 자동 회상 전용. 기본 true. 정밀도 게이트: 질의의 드문 내용 낱말(희귀도 가중치 minTermWeight 이상, 한국어 활용형 제외)을
//     거의 담지 않은(가중치 합 minSupport 미만) 상태 항목·세션 묶음·작업 흔적을 붙이지 않고 제목만 한 줄로 남긴다. 다 약하면 안내 한 줄만.
//     false 면 끈다. {"minSupport": 5, "minTermWeight": 2.5} 처럼 기준을 고정할 수 있다(기본은 뱅크 크기에 맞춤:
//     ln(1 + 패시지 수) 의 0.48배·0.24배). 환경 변수 ALC_RECALL_GATE=off|on 이 이 값보다 우선한다. ledger 가 focus 일 때만 동작.
//   continuation, continuationBudget: 자동 회상 전용. 기본 true, 1400. 첫 프롬프트에 같은 프로젝트(git 저장소, 워크트리 포함)의
//     직전 사람 세션 끝부분(마지막 요청·최종 답·압축 요약의 남은 일)을 질의와 상관없이 먼저 붙인다. 이 토큰은 budget 안에서 쓴다.
//   "machinePrompts": [ { "prefix": "Work only the assigned item", "kind": "worker" } ]
//   machinePrompts: 이 PC 의 자동화 도구가 사람 대신 보내는 프롬프트의 접두어(앞 공백 무시). 이 글로 시작하는 사용자 줄은
//     자동 회상을 부르지 않고, 대화 기록 가져오기가 사용자 발화로 남기지 않는다. kind(worker|automation)를 주면 그 글로 시작한
//     세션을 이어하기가 사람 세션으로 고르지 않는다. MCP 서버는 시작할 때 한 번 읽는다.
// }
//
// banks 가 하나라도 있으면 "옵트인" 모드다: 훅(auto-recall, import-transcript)은 연결된 폴더에서만 동작하고
// 그 밖에서는 아무것도 하지 않는다. 파일이 없으면 예전처럼 --bank / ALC_BANK / "default" 를 쓴다.

import fs from 'node:fs';
import path from 'node:path';
import { AlcError } from './errors.mjs';
import { setConfiguredMachinePrompts } from './machine-prompts.mjs';
import { resolveDefaultBank, validateName } from './paths.mjs';
import { ROLES } from './store.mjs';
import { MAX_BUDGET, MIN_BUDGET } from './tokens.mjs';

export const LEDGER_MODES = ['session', 'hits', 'focus'];
export const PROJECT_SCOPES = ['prefer', 'only', 'all'];
export const LATER_MODES = ['pointers', 'reminder'];
export const PROVENANCE_MODES = ['auto', 'off'];
export const MACHINE_PROMPT_KINDS = ['worker', 'automation'];

/**
 * @typedef {{budget?: number, adaptiveBudget?: boolean, ledger?: 'session'|'hits'|'focus', excludeRoles?: string[], minWeight?: number, firstPromptOnly?: boolean, reminder?: boolean, laterMinWeight?: number, laterBudget?: number, recency?: {halfLifeDays: number, weight: number}, continuation?: boolean, continuationBudget?: number, maxChars?: number, projectScope?: 'prefer'|'only'|'all', laterMode?: 'pointers'|'reminder', injectConfirmed?: boolean, aliases?: boolean|Record<string, string[]>, gate?: boolean|{minSupport?: number, minTermWeight?: number}}} RecallDefaults
 * @typedef {{prefix: string, kind?: 'worker'|'automation'}} MachinePromptRule
 * @typedef {{banks: [string, string, string?][], recall: RecallDefaults, telemetry: boolean, provenance: 'auto'|'off', machinePrompts: MachinePromptRule[], file: string|null}} Config
 */

/** 설정을 읽고, 그 machinePrompts 를 기계 프롬프트 판정에 반영한다(없으면 비운다). @param {string} home @returns {Config} */
export function loadConfig(home) {
  setConfiguredMachinePrompts([]); // 읽다가 실패해도 앞서 읽은 설정의 접두어가 남지 않게
  const config = readConfig(home);
  setConfiguredMachinePrompts(config.machinePrompts);
  return config;
}

/** @param {string} home @returns {Config} */
function readConfig(home) {
  const file = path.join(home, 'config.json');
  if (!fs.existsSync(file)) return { banks: [], recall: {}, telemetry: false, provenance: 'auto', machinePrompts: [], file: null };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AlcError('CONFIG', `${file} 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new AlcError('CONFIG', `${file}: 최상위는 객체여야 함`);
  const banks = Object.entries(raw.banks ?? {}).map(([dir, bank]) => {
    if (!path.isAbsolute(dir)) throw new AlcError('CONFIG', `${file}: banks 의 경로는 절대 경로여야 함: ${dir}`);
    // [실제 경로, 뱅크, 적은 경로]. 적은 경로는 심볼릭 링크를 풀기 전 이름(Claude 프로젝트 폴더 이름 비교용)
    return /** @type {[string, string, string]} */ ([realDir(dir), validateName('bank', bank), path.resolve(dir)]);
  });
  if (raw.telemetry !== undefined && typeof raw.telemetry !== 'boolean') throw new AlcError('CONFIG', `${file}: telemetry 는 true/false`);
  // 포크: 확정 항목 출처 검사. auto = 훅(--log)이 사용자 발화를 남긴 적이 있는 뱅크에서 켬, off = 끔(공유 뱅크의 클라이언트마다 --log 가 다르거나 --log 를 뺀 경우)
  if (raw.provenance !== undefined && !PROVENANCE_MODES.includes(raw.provenance)) throw new AlcError('CONFIG', `${file}: provenance 는 ${PROVENANCE_MODES.join(' / ')}`);
  return { banks, recall: checkRecall(raw.recall ?? {}, file), telemetry: raw.telemetry === true, provenance: raw.provenance ?? 'auto', machinePrompts: checkMachinePrompts(raw.machinePrompts ?? [], file), file };
}

/** @param {any} list @param {string} file @returns {MachinePromptRule[]} */
function checkMachinePrompts(list, file) {
  const bad = `${file}: machinePrompts 는 {"prefix": 비어 있지 않은 글, "kind"?: ${MACHINE_PROMPT_KINDS.join('|')}} 의 배열`;
  if (!Array.isArray(list)) throw new AlcError('CONFIG', bad);
  return list.map((r) => {
    if (r === null || typeof r !== 'object' || Array.isArray(r) || typeof r.prefix !== 'string' || !r.prefix.trim()) throw new AlcError('CONFIG', bad);
    if (r.kind !== undefined && !MACHINE_PROMPT_KINDS.includes(r.kind)) throw new AlcError('CONFIG', bad);
    return r.kind === undefined ? { prefix: r.prefix } : { prefix: r.prefix, kind: r.kind };
  });
}

/** 심볼릭 링크를 풀어 비교한다(없는 경로는 그대로) @param {string} dir */
function realDir(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** @param {any} r @param {string} file @returns {RecallDefaults} */
function checkRecall(r, file) {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new AlcError('CONFIG', `${file}: recall 은 객체여야 함`);
  if (r.budget !== undefined && !(Number.isInteger(r.budget) && r.budget >= MIN_BUDGET && r.budget <= MAX_BUDGET)) throw new AlcError('CONFIG', `${file}: recall.budget 은 ${MIN_BUDGET}~${MAX_BUDGET} 정수여야 함`);
  if (r.adaptiveBudget !== undefined && typeof r.adaptiveBudget !== 'boolean') throw new AlcError('CONFIG', `${file}: recall.adaptiveBudget 는 true/false`);
  if (r.ledger !== undefined && !LEDGER_MODES.includes(r.ledger)) throw new AlcError('CONFIG', `${file}: recall.ledger 는 ${LEDGER_MODES.join('|')} 중 하나`);
  if (r.excludeRoles !== undefined && (!Array.isArray(r.excludeRoles) || r.excludeRoles.some((x) => !ROLES.includes(x) || x === 'user'))) {
    throw new AlcError('CONFIG', `${file}: recall.excludeRoles 는 ${ROLES.filter((x) => x !== 'user').join('|')} 의 배열`);
  }
  if (r.minWeight !== undefined && !(typeof r.minWeight === 'number' && Number.isFinite(r.minWeight) && r.minWeight >= 0)) throw new AlcError('CONFIG', `${file}: recall.minWeight 는 0 이상 숫자`);
  if (r.firstPromptOnly !== undefined && typeof r.firstPromptOnly !== 'boolean') throw new AlcError('CONFIG', `${file}: recall.firstPromptOnly 는 true/false`);
  if (r.reminder !== undefined && typeof r.reminder !== 'boolean') throw new AlcError('CONFIG', `${file}: recall.reminder 는 true/false`);
  if (r.laterMinWeight !== undefined && !(typeof r.laterMinWeight === 'number' && r.laterMinWeight >= 0)) throw new AlcError('CONFIG', `${file}: recall.laterMinWeight 는 0 이상 숫자`);
  if (r.laterBudget !== undefined && !(Number.isInteger(r.laterBudget) && r.laterBudget >= 0)) throw new AlcError('CONFIG', `${file}: recall.laterBudget 는 0 이상 정수`);
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  if (r.recency !== undefined && !(r.recency && num(r.recency.halfLifeDays) && num(r.recency.weight) && r.recency.halfLifeDays > 0 && r.recency.weight >= 0)) throw new AlcError('CONFIG', `${file}: recall.recency 는 {halfLifeDays > 0, weight >= 0}`);
  if (r.maxChars !== undefined && !(Number.isInteger(r.maxChars) && r.maxChars >= 0)) throw new AlcError('CONFIG', `${file}: recall.maxChars 는 0 이상 정수`);
  if (r.continuation !== undefined && typeof r.continuation !== 'boolean') throw new AlcError('CONFIG', `${file}: recall.continuation 은 true/false`);
  if (r.continuationBudget !== undefined && !(Number.isInteger(r.continuationBudget) && r.continuationBudget >= MIN_BUDGET && r.continuationBudget <= MAX_BUDGET)) throw new AlcError('CONFIG', `${file}: recall.continuationBudget 은 ${MIN_BUDGET}~${MAX_BUDGET} 정수여야 함`);
  if (r.projectScope !== undefined && !PROJECT_SCOPES.includes(r.projectScope)) throw new AlcError('CONFIG', `${file}: recall.projectScope 는 ${PROJECT_SCOPES.join('|')} 중 하나`);
  if (r.laterMode !== undefined && !LATER_MODES.includes(r.laterMode)) throw new AlcError('CONFIG', `${file}: recall.laterMode 는 ${LATER_MODES.join('|')} 중 하나`);
  if (r.injectConfirmed !== undefined && typeof r.injectConfirmed !== 'boolean') throw new AlcError('CONFIG', `${file}: recall.injectConfirmed 는 true/false`);
  if (r.aliases !== undefined && typeof r.aliases !== 'boolean' && !(r.aliases && typeof r.aliases === 'object' && !Array.isArray(r.aliases))) throw new AlcError('CONFIG', `${file}: recall.aliases 는 true/false 또는 별칭 객체`);
  const gate = checkGate(r.gate, file);
  return { budget: r.budget, ...(r.adaptiveBudget === undefined ? {} : {adaptiveBudget: r.adaptiveBudget}), ledger: r.ledger, excludeRoles: r.excludeRoles, minWeight: r.minWeight, firstPromptOnly: r.firstPromptOnly, reminder: r.reminder, laterMinWeight: r.laterMinWeight, laterBudget: r.laterBudget, recency: r.recency, continuation: r.continuation, continuationBudget: r.continuationBudget, maxChars: r.maxChars, projectScope: r.projectScope, laterMode: r.laterMode, injectConfirmed: r.injectConfirmed, aliases: r.aliases, ...(gate === undefined ? {} : { gate }) };
}

/** on/off 로 읽는 글·숫자(설정 파일과 ALC_RECALL_GATE 공통) */
const SWITCH_ON = new Set(['on', 'true', '1']);
const SWITCH_OFF = new Set(['off', 'false', '0']);

/**
 * 켜기/끄기 값을 읽는다. 알 수 없으면 undefined.
 * @param {unknown} v @returns {boolean|undefined}
 */
export function readSwitch(v) {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === 0) return v === 1;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return SWITCH_ON.has(s) ? true : SWITCH_OFF.has(s) ? false : undefined;
}

/**
 * recall.gate. 0.10.4 까지 없던 설정이라, 잘못된 값으로 다른 명령(가져오기 훅·MCP)까지 멈추지 않게 경고만 하고 기본값(켬)을 쓴다.
 * @param {unknown} g @param {string} file @returns {boolean|{minSupport?: number, minTermWeight?: number}|undefined}
 */
function checkGate(g, file) {
  if (g === undefined) return undefined;
  const sw = readSwitch(g);
  if (sw !== undefined) return sw;
  const okNum = (x) => x === undefined || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (g && typeof g === 'object' && !Array.isArray(g) && Object.keys(g).every((k) => k === 'minSupport' || k === 'minTermWeight') && okNum(/** @type {any} */ (g).minSupport) && okNum(/** @type {any} */ (g).minTermWeight)) {
    return /** @type {{minSupport?: number, minTermWeight?: number}} */ (g);
  }
  process.stderr.write(`경고 [CONFIG] ${file}: recall.gate 는 true/false(on/off) 또는 {minSupport?: 0 이상 숫자, minTermWeight?: 0 이상 숫자}. ${JSON.stringify(g)} 는 무시하고 기본값(켬)을 쓴다\n`);
  return undefined;
}

/**
 * 작업 폴더에 연결된 뱅크. 연결된 경로 자신이나 그 하위면 해당 뱅크, 여럿이면 가장 긴 경로.
 * @param {Config} config @param {string|undefined} cwd @returns {string|null}
 */
export function bankForCwd(config, cwd) {
  if (!cwd) return null;
  const dir = realDir(cwd);
  let best = null;
  for (const [root, bank] of config.banks) {
    if ((dir === root || dir.startsWith(root + path.sep)) && (!best || root.length > best[0].length)) best = [root, bank];
  }
  return best ? best[1] : null;
}

/**
 * 훅·가져오기가 쓸 뱅크. bank(--bank) > ALC_BANK > config.json 의 작업 폴더 연결 > "default".
 * 연결이 하나라도 있는데 이 폴더가 연결되지 않았으면 null(아무것도 하지 않음).
 * @param {{bank?: string, config: Config, cwd?: string|null, env?: NodeJS.ProcessEnv}} o @returns {string|null}
 */
export function bankFor({ bank, config, cwd, env = process.env }) {
  if (bank !== undefined) return validateName('bank', bank);
  if (env.ALC_BANK !== undefined) return resolveDefaultBank(env);
  return bankForCwd(config, cwd ?? undefined) ?? (config.banks.length ? null : resolveDefaultBank(env));
}
