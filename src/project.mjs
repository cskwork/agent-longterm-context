// 세션의 프로젝트와 종류. 이어하기(자동 회상의 "지난 세션" 칸)가 같은 프로젝트의 사람 세션만 고르게 한다.
import fs from 'node:fs';
import path from 'node:path';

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
  key = key.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

const WORKER_PREFIXES = ['You are working inside Orca'];
const AUTOMATION_PREFIXES = ["Name this chat from the user's first request", 'Generate a short git branch name'];

/**
 * 첫 사용자 발화로 세션 종류를 정한다: 사람이 연 세션(main), Orca 작업자(worker), 제목·브랜치 짓기 같은 자동화(automation).
 * @param {string|undefined} firstUserText @returns {'main'|'worker'|'automation'}
 */
export function sessionKind(firstUserText) {
  const t = (firstUserText ?? '').trim();
  if (WORKER_PREFIXES.some((p) => t.startsWith(p))) return 'worker';
  if (AUTOMATION_PREFIXES.some((p) => t.startsWith(p))) return 'automation';
  return 'main';
}
