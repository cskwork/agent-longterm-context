// 표시 시간대: 저장은 UTC, 보여 줄 때만 ALC_TZ(또는 시스템 시간대)로 바꾼다
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayZone, localMinute, localParts } from '../src/clock.mjs';
import { dateLabel, daysBefore } from '../src/ledger.mjs';

/** ALC_TZ 를 잠시 바꿔 fn 을 돌린다 @param {string} zone @param {() => void} fn */
function inZone(zone, fn) {
  const before = process.env.ALC_TZ;
  process.env.ALC_TZ = zone;
  try {
    fn();
  } finally {
    if (before === undefined) delete process.env.ALC_TZ;
    else process.env.ALC_TZ = before;
  }
}

test('localParts: 같은 순간이 시간대마다 다른 날짜·시각·요일로 보인다', () => {
  const ts = '2026-12-06T23:33:00.000Z';
  assert.deepEqual(localParts(ts, 'UTC'), { date: '2026-12-06', time: '23:33', weekday: 0 });
  assert.deepEqual(localParts(ts, 'Asia/Seoul'), { date: '2026-12-07', time: '08:33', weekday: 1 });
  assert.deepEqual(localParts(ts, 'America/Los_Angeles'), { date: '2026-12-06', time: '15:33', weekday: 0 });
  assert.equal(localParts('2026-12-07T15:00:00.000Z', 'Asia/Seoul').time, '00:00', '자정은 24:00 이 아니라 00:00');
});

test('dateLabel·daysBefore: "오늘"·"N일 전" 은 표시 시간대의 달력으로 센다', () => {
  const now = '2026-12-07T01:00:00.000Z'; // 서울 12-07 10:00, UTC 12-07 01:00
  const ts = '2026-12-06T23:33:00.000Z'; // 서울 12-07 08:33, UTC 12-06 23:33
  inZone('Asia/Seoul', () => {
    assert.equal(daysBefore(now, ts), 0);
    assert.equal(dateLabel(now, ts), '2026-12-07(월) 08:33 · 오늘');
    assert.equal(localMinute(ts), '2026-12-07 08:33');
  });
  inZone('UTC', () => {
    assert.equal(daysBefore(now, ts), 1);
    assert.equal(dateLabel(now, ts), '2026-12-06(일) 23:33 · 1일 전');
  });
});

test('displayZone: ALC_TZ 가 없으면 시스템 시간대, 잘못된 이름은 CONFIG 오류', () => {
  const before = process.env.ALC_TZ;
  delete process.env.ALC_TZ;
  try {
    assert.equal(displayZone(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  } finally {
    if (before !== undefined) process.env.ALC_TZ = before;
  }
  assert.equal(displayZone({ ALC_TZ: 'Asia/Seoul' }), 'Asia/Seoul');
  assert.throws(() => displayZone({ ALC_TZ: 'Mars/Olympus' }), { code: 'CONFIG' });
});
