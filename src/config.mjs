// 사용자 설정 파일 <ALC_HOME>/config.json (선택).
//
// {
//   "banks":  { "/abs/project/path": "my-project" },   // 작업 폴더 → 뱅크. 하위 폴더(워크트리 포함)도 같은 뱅크. 가장 긴 경로가 이긴다.
//   "recall": { "budget": 8000, "ledger": "hits", "excludeRoles": ["tool"] }  // 자동 회상·context_recall 기본값
// }
//
// banks 가 하나라도 있으면 "옵트인" 모드다: 훅(auto-recall, import-transcript)은 연결된 폴더에서만 동작하고
// 그 밖에서는 아무것도 하지 않는다. 파일이 없으면 예전처럼 --bank / ALC_BANK / "default" 를 쓴다.

import fs from 'node:fs';
import path from 'node:path';
import { AlcError } from './errors.mjs';
import { validateName } from './paths.mjs';
import { ROLES } from './store.mjs';

export const LEDGER_MODES = ['session', 'hits'];

/**
 * @typedef {{budget?: number, ledger?: 'session'|'hits', excludeRoles?: string[]}} RecallDefaults
 * @typedef {{banks: [string, string][], recall: RecallDefaults, file: string|null}} Config
 */

/** @param {string} home @returns {Config} */
export function loadConfig(home) {
  const file = path.join(home, 'config.json');
  if (!fs.existsSync(file)) return { banks: [], recall: {}, file: null };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AlcError('CONFIG', `${file} 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new AlcError('CONFIG', `${file}: 최상위는 객체여야 함`);
  const banks = Object.entries(raw.banks ?? {}).map(([dir, bank]) => {
    if (!path.isAbsolute(dir)) throw new AlcError('CONFIG', `${file}: banks 의 경로는 절대 경로여야 함: ${dir}`);
    return /** @type {[string, string]} */ ([path.resolve(dir), validateName('bank', bank)]);
  });
  return { banks, recall: checkRecall(raw.recall ?? {}, file), file };
}

/** @param {any} r @param {string} file @returns {RecallDefaults} */
function checkRecall(r, file) {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new AlcError('CONFIG', `${file}: recall 은 객체여야 함`);
  if (r.budget !== undefined && !Number.isInteger(r.budget)) throw new AlcError('CONFIG', `${file}: recall.budget 은 정수여야 함`);
  if (r.ledger !== undefined && !LEDGER_MODES.includes(r.ledger)) throw new AlcError('CONFIG', `${file}: recall.ledger 는 ${LEDGER_MODES.join('|')} 중 하나`);
  if (r.excludeRoles !== undefined && (!Array.isArray(r.excludeRoles) || r.excludeRoles.some((x) => !ROLES.includes(x) || x === 'user'))) {
    throw new AlcError('CONFIG', `${file}: recall.excludeRoles 는 ${ROLES.filter((x) => x !== 'user').join('|')} 의 배열`);
  }
  return { budget: r.budget, ledger: r.ledger, excludeRoles: r.excludeRoles };
}

/**
 * 작업 폴더에 연결된 뱅크. 연결된 경로 자신이나 그 하위면 해당 뱅크, 여럿이면 가장 긴 경로.
 * @param {Config} config @param {string|undefined} cwd @returns {string|null}
 */
export function bankForCwd(config, cwd) {
  if (!cwd) return null;
  const dir = path.resolve(cwd);
  let best = null;
  for (const [root, bank] of config.banks) {
    if ((dir === root || dir.startsWith(root + path.sep)) && (!best || root.length > best[0].length)) best = [root, bank];
  }
  return best ? best[1] : null;
}
