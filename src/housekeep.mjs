// 로그 크기 제한과 만료된 커서·회상 마커 정리(주기 유지보수·계측 안전망).
// 대화 원문이나 뱅크 DB 는 건드리지 않는다.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;
export const DEFAULT_KEEP_LOG_BYTES = 2 * 1024 * 1024;
export const DEFAULT_STALE_DAYS = 30;
const DAY_MS = 86400000;

/**
 * JSONL 로그 파일이 maxBytes 를 넘으면 끝쪽 keepBytes 안의 온전한 줄만 남겨 원자 교체한다.
 * @param {string} file @param {{maxBytes?: number, keepBytes?: number}} [opts]
 * @returns {{trimmed: boolean, before: number, after: number}}
 */
export function trimLogFile(file, { maxBytes = DEFAULT_MAX_LOG_BYTES, keepBytes = DEFAULT_KEEP_LOG_BYTES } = {}) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size <= maxBytes) return { trimmed: false, before: st?.size ?? 0, after: st?.size ?? 0 };
  const keep = Math.min(keepBytes, st.size);
  const start = st.size - keep;
  const buf = Buffer.allocUnsafe(keep);
  const fd = fs.openSync(file, 'r');
  let got = 0;
  try {
    while (got < keep) {
      const n = fs.readSync(fd, buf, got, keep - got, start + got);
      if (n === 0) break;
      got += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const slice = buf.subarray(0, got);
  // 중간에 잘린 첫 줄을 건너뛰어 항상 줄 경계부터 남긴다
  const nl = start > 0 ? slice.indexOf(10) : -1;
  const tail = start > 0 ? (nl === -1 ? Buffer.alloc(0) : slice.subarray(nl + 1)) : slice;
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, tail, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* renamed or never created */ }
  }
  return { trimmed: true, before: st.size, after: tail.length };
}

/**
 * <home> 아래 로그 크기 제한, 사라진 대화 기록의 오래된 커서 삭제, 오래된 회상 마커 삭제.
 * @param {string} home @param {{now?: number, maxLogBytes?: number, keepLogBytes?: number, maxAgeDays?: number}} [opts]
 * @returns {{logsTrimmed: number, cursorsRemoved: number, markersRemoved: number}}
 */
export function housekeep(home, { now = Date.now(), maxLogBytes = DEFAULT_MAX_LOG_BYTES, keepLogBytes = DEFAULT_KEEP_LOG_BYTES, maxAgeDays = DEFAULT_STALE_DAYS } = {}) {
  const cutoff = now - maxAgeDays * DAY_MS;
  let logsTrimmed = 0;
  let cursorsRemoved = 0;
  let markersRemoved = 0;

  const logsDir = path.join(home, 'logs');
  if (fs.existsSync(logsDir)) {
    for (const name of fs.readdirSync(logsDir)) {
      if (!name.endsWith('.jsonl')) continue;
      try {
        if (trimLogFile(path.join(logsDir, name), { maxBytes: maxLogBytes, keepBytes: keepLogBytes }).trimmed) logsTrimmed++;
      } catch { /* 로그 정리 실패는 무시 */ }
    }
  }

  const cursorsDir = path.join(home, 'cursors');
  if (fs.existsSync(cursorsDir)) {
    for (const name of fs.readdirSync(cursorsDir)) {
      if (!name.endsWith('.json') || name.startsWith('opencode-')) continue;
      const full = path.join(cursorsDir, name);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.mtimeMs >= cutoff) continue;
        const c = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (typeof c?.file === 'string' && c.file.length > 0 && !fs.existsSync(c.file)) {
          fs.unlinkSync(full);
          cursorsRemoved++;
        }
      } catch { /* 깨지거나 잠긴 커서는 건드리지 않는다 */ }
    }
  }

  const recalledDir = path.join(home, 'recalled');
  if (fs.existsSync(recalledDir)) {
    for (const bank of fs.readdirSync(recalledDir)) {
      const bdir = path.join(recalledDir, bank);
      try {
        if (!fs.lstatSync(bdir).isDirectory()) continue;
        for (const name of fs.readdirSync(bdir)) {
          const full = path.join(bdir, name);
          try {
            const st = fs.lstatSync(full);
            if (st.isFile() && st.mtimeMs < cutoff) {
              fs.unlinkSync(full);
              markersRemoved++;
            }
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }

  return { logsTrimmed, cursorsRemoved, markersRemoved };
}
