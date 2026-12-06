// 표시용 시간대.
//
// 저장하는 시각은 언제나 UTC ISO 문자열이다. 사람과 모델에게 보여 줄 때만 표시 시간대로 바꾼다.
// 그래야 "오늘", "N일 전", 요일이 사용자의 달력과 맞는다(UTC 로 보이면 한국에서는 오전 9시 전 대화가 전날로 찍힌다).
//
// 표시 시간대: 환경 변수 ALC_TZ(IANA 이름, 예: Asia/Seoul, UTC) > 시스템 시간대.

import { AlcError } from './errors.mjs';

/** @type {Map<string, Intl.DateTimeFormat>} */
const formats = new Map();

/** 표시 시간대 이름 @param {NodeJS.ProcessEnv} [env] */
export function displayZone(env = process.env) {
  const value = env.ALC_TZ;
  if (value === undefined) return Intl.DateTimeFormat().resolvedOptions().timeZone;
  formatFor(value);
  return value;
}

/** @param {string} zone */
function formatFor(zone) {
  const known = formats.get(zone);
  if (known !== undefined) return known;
  let f;
  try {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  } catch (e) {
    throw new AlcError('CONFIG', `ALC_TZ 를 시간대로 읽을 수 없음: ${JSON.stringify(zone)} (예: Asia/Seoul, UTC). ${/** @type {Error} */ (e).message}`);
  }
  formats.set(zone, f);
  return f;
}

/**
 * UTC ISO 시각 → 표시 시간대의 날짜·시각·요일
 * @param {string} ts @param {string} [zone]
 * @returns {{date: string, time: string, weekday: number}} date 'YYYY-MM-DD', time 'HH:mm', weekday 0(일)~6(토)
 */
export function localParts(ts, zone = displayZone()) {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) throw new Error(`저장된 시각을 읽을 수 없음: ${JSON.stringify(ts)}`);
  const p = Object.fromEntries(formatFor(zone).formatToParts(ms).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, time: `${p.hour}:${p.minute}`, weekday: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

/** 'YYYY-MM-DD' (표시 시간대) @param {string} ts */
export const localDay = (ts) => localParts(ts).date;

/** 'YYYY-MM-DD HH:mm' (표시 시간대) @param {string} ts */
export function localMinute(ts) {
  const p = localParts(ts);
  return `${p.date} ${p.time}`;
}
