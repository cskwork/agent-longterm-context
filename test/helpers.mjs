import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { createContext } from '../src/tools.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 저장소 안 .tmp 아래에 임시 ALC_HOME 을 만든다 (저장소 밖에 쓰지 않는다) */
export function tmpHome(t) {
  const base = path.join(ROOT, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'home-'));
  t?.after(() => fs.rmSync(dir, { recursive: true, force: true }));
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
