import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { createContext } from '../src/tools.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

const tmpHomes = [];
// Windows 는 열린 DB 파일을 지우지 못한다. t.after 는 등록한 순서대로 돌기 때문에, tmpHome 다음에 등록한
// store.close() 보다 폴더 삭제가 먼저 돈다. 그래서 임시 폴더는 테스트 파일이 끝날 때(모든 after 뒤) 지운다.
process.once('exit', () => {
  for (const dir of tmpHomes) fs.rmSync(dir, { recursive: true, force: true });
});

/** 저장소 안 .tmp 아래에 임시 ALC_HOME 을 만든다 (저장소 밖에 쓰지 않는다). 테스트 파일이 끝나면 지운다. */
export function tmpHome() {
  const base = path.join(ROOT, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'home-'));
  tmpHomes.push(dir);
  return dir;
}

/** 임시 home 의 도구 실행 맥락. 끝나면 DB 를 닫은 뒤 폴더를 지운다(Windows 는 열린 파일을 못 지움) */
export function toolCtx(t, defaultBank = 'b') {
  const base = path.join(ROOT, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const home = fs.mkdtempSync(path.join(base, 'home-'));
  const ctx = createContext({ home, defaultBank });
  t.after(() => {
    ctx.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return ctx;
}

/** 손으로 움직이는 시계 */
export function manualClock(start = '2026-01-01T00:00:00.000Z') {
  let ms = Date.parse(start);
  const clock = () => new Date(ms).toISOString();
  clock.set = (iso) => {
    ms = Date.parse(iso);
  };
  clock.tick = (sec = 1) => {
    ms += sec * 1000;
  };
  return clock;
}

/** 메모리 DB 저장소 */
export function memStore(t, now = manualClock()) {
  const s = new Store({ file: ':memory:', bank: 'test', now });
  t?.after(() => s.close());
  return s;
}

/** 간단한 ADD 연산 */
export const add = (subject, body, extra = {}) => ({ op: 'ADD', kind: 'decision', subject, body, certainty: 'confirmed', ...extra });

/** JSONL 본문 */
export const jsonl = (recs) => `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** bin/alc.mjs 를 임시 home 으로 실행한다. 뱅크·자동 회상 환경 변수는 지운다. */
export function alcCli(home, args, input, extra = {}) {
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  delete env.ALC_HINDSIGHT_URL;
  Object.assign(env, extra);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env, input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
