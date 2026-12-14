// 세션의 프로젝트와 종류. 이어하기(자동 회상의 "지난 세션" 칸)가 같은 프로젝트의 사람 세션만 고르게 한다.
import fs from 'node:fs';
import path from 'node:path';
import { machinePromptKind } from './machine-prompts.mjs';

/**
 * 작업 폴더 → 프로젝트 키. git 저장소면 공용 저장소 폴더(워크트리는 원래 저장소로 묶인다), 아니면 작업 폴더.
 * `git` 을 띄우지 않고 `.git` 을 직접 읽는다(훅 지연). Windows 는 대소문자를 접는다.
 * @param {string|null|undefined} cwd @returns {string|null}
 */
export function projectKey(cwd) {
  if (!cwd) return null;
  const start = path.resolve(cwd);
  let key = start;
  for (let d = start; ; d = path.dirname(d)) {
    const g = path.join(d, '.git');
    let st;
    try {
      st = fs.statSync(g);
    } catch {
      if (path.dirname(d) === d) break;
      continue;
    }
    if (st.isDirectory()) key = d;
    else {
      // 워크트리: "gitdir: <저장소>/.git/worktrees/<이름>"
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
      const dir = m ? path.resolve(d, m[1].trim()) : d;
      key = /[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.test(dir) ? dir.replace(/[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/, '') : d;
    }
    break;
  }
  // 이미 지운 폴더는 .git 을 읽을 수 없다. 형제 폴더로 만든 워크트리(<저장소>-<이름>)를 지운 경우가 대부분이라
  // 같은 부모 아래 이름이 "<저장소>-" 로 시작하는 git 저장소가 있으면 그 저장소로 묶는다(대화 기록을 나중에 가져올 때).
  if (key === start && !fs.existsSync(start)) key = removedSiblingRepo(start) ?? start;
  return normalizeProjectKey(key);
}

/**
 * 프로젝트 키의 글자 모양만 맞춘다(`.git` 은 읽지 않는다). 절대 경로면 구분자를 `/` 로, 끝 `/` 를 빼고,
 * Windows 는 드라이브까지 풀어 소문자로 접는다. 경로가 아닌 이름(`web` 등)은 그대로.
 * `projectKey` 가 만든 키에 다시 써도 같은 값이다. 에이전트가 `context_apply` 에 넘긴 `C:\Repo\x` 와
 * 훅이 만든 `c:/repo/x` 가 같은 프로젝트로 묶이게, 뱅크에 쓰고 비교하는 모든 곳에서 거친다.
 * @template {string|null|undefined} T @param {T} p @returns {T}
 */
export function normalizeProjectKey(p) {
  if (typeof p !== 'string') return p;
  const win = process.platform === 'win32';
  if (!(path.isAbsolute(p) || (win && /^[A-Za-z]:/.test(p)))) return p;
  const key = (win ? path.resolve(p) : p).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  return /** @type {T} */ (win ? key.toLowerCase() : key);
}

/**
 * 지운 폴더 이름이 "<이름>-" 으로 시작하는 형제 git 저장소(.git 이 폴더인 본 저장소). 여럿이면 가장 긴 이름. 없으면 null.
 * @param {string} start @returns {string|null}
 */
function removedSiblingRepo(start) {
  const parent = path.dirname(start);
  if (parent === start || !fs.existsSync(parent)) return null;
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const base = fold(path.basename(start));
  let best = null;
  for (const e of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!e.isDirectory() || !base.startsWith(`${fold(e.name)}-`)) continue;
    const g = path.join(parent, e.name, '.git');
    if (!fs.existsSync(g) || !fs.statSync(g).isDirectory()) continue;
    if (best === null || e.name.length > path.basename(best).length) best = path.join(parent, e.name);
  }
  return best;
}

/**
 * 첫 사용자 발화로 세션 종류를 정한다: 사람이 연 세션(main), Orca 작업자(worker), 제목·브랜치 짓기 같은 자동화(automation).
 * 기계 프롬프트를 걸러 내기 전의 원문을 넣어야 한다(걸러 낸 뒤에는 작업자 지시문이 사라져 main 이 된다).
 * @param {string|undefined} firstUserText @returns {'main'|'worker'|'automation'}
 */
export function sessionKind(firstUserText) {
  return machinePromptKind(firstUserText ?? '') ?? 'main';
}

/** 보드가 프롬프트 맨 앞에 붙인 세션 표식. 본문에서 언급하거나 인용한 티켓은 세션을 바꾸지 않는다. */
export function ticketFromPrompt(text = '') {
  return /^\[(?:티켓 세션|ticket session) ([a-z0-9]+-\d+)\]/i.exec(text)?.[1].toUpperCase() ?? null;
}
