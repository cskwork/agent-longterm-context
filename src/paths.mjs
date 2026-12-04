import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AlcError } from './errors.mjs';

/** 뱅크·분기 이름: 소문자 영문·숫자로 시작, 소문자 영문·숫자·. _ - 만, 64자 이하. */
export const NAME_PATTERN = '^[a-z0-9][a-z0-9._-]{0,63}$';
const NAME_RE = new RegExp(NAME_PATTERN);
// Windows 예약 장치 이름은 파일 이름으로 쓸 수 없다.
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/;

/**
 * @param {'bank'|'branch'} what
 * @param {unknown} name
 * @returns {string}
 */
export function validateName(what, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || RESERVED_RE.test(name) || name.endsWith('.')) {
    throw new AlcError(
      'INVALID_INPUT',
      `${what} 이름 ${JSON.stringify(name)} 이 잘못됨: 소문자 영문·숫자로 시작하고 소문자 영문·숫자·. _ - 만 쓸 수 있으며 64자 이하 (Windows 예약 이름 금지)`,
    );
  }
  return name;
}

/**
 * 저장 위치. ALC_HOME 이 있으면 그 값(절대 경로여야 함), 없으면 ~/.agent-longterm-context
 * @param {NodeJS.ProcessEnv} env
 */
export function resolveHome(env = process.env) {
  const value = env.ALC_HOME;
  if (value === undefined) return path.join(os.homedir(), '.agent-longterm-context');
  if (value.trim() === '') throw new AlcError('CONFIG', 'ALC_HOME 이 빈 문자열임. 지우거나 절대 경로를 넣을 것');
  if (!path.isAbsolute(value)) throw new AlcError('CONFIG', `ALC_HOME 은 절대 경로여야 함: ${value}`);
  return value;
}

/**
 * 기본 뱅크. ALC_BANK 가 있으면 그 값, 없으면 "default".
 * @param {NodeJS.ProcessEnv} env
 */
export function resolveDefaultBank(env = process.env) {
  return validateName('bank', env.ALC_BANK ?? 'default');
}

/** @param {string} home @param {string} bank */
export function bankFile(home, bank) {
  validateName('bank', bank);
  return path.join(home, 'banks', `${bank}.db`);
}

/** @param {string} home */
export function listBanks(home) {
  const dir = path.join(home, 'banks');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.db'))
    .map((f) => f.slice(0, -3))
    .sort();
}
