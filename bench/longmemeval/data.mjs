// Shared helpers for reading LongMemEval data.

import fs from 'node:fs';

/** "2023/05/20 (Sat) 02:21" → "2023-05-20T02:21:00.000Z" */
export function lmeDate(s) {
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) \(\w{3}\) (\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`unexpected LongMemEval date: ${JSON.stringify(s)}`);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z`;
}

export const EVENT_MAX = 20000;
export const SESSION_ID_SCHEME = 'anonymous-v1';

/**
 * Haystack → rows for Store.importEvents. Long turns are split into ≤EVENT_MAX chunks
 * (nothing dropped), empty turns are skipped. Only evaluator metadata keeps the
 * original session IDs, which can identify evidence and abstention questions.
 */
export function haystackRows(q) {
  const rows = [];
  const meta = [];
  const aliases = new Map();
  q.haystack_sessions.forEach((session, si) => {
    const ts = lmeDate(q.haystack_dates[si]);
    const sid = String(q.haystack_session_ids[si]);
    if (!aliases.has(sid)) aliases.set(sid, `S${String(aliases.size + 1).padStart(6, '0')}`);
    const alias = aliases.get(sid);
    session.forEach((turn, ti) => {
      for (let i = 0; i < turn.content.length; i += EVENT_MAX) {
        const text = turn.content.slice(i, i + EVENT_MAX);
        if (text.trim() === '') continue;
        rows.push({ ts, role: turn.role === 'user' ? 'user' : 'agent', session: alias, text });
        meta.push({ session: sid, turn: ti, hasAnswer: turn.has_answer === true });
      }
    });
  });
  return { rows, meta };
}

/**
 * Streams a JSON file that is one top-level array of objects, yielding each element parsed.
 * LongMemEval-M is 2.7 GB, past V8's maximum string length, so JSON.parse on the whole file cannot work.
 * @param {string} file
 */
export function* elements(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 22);
    /** @type {Buffer[]} */
    let parts = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let open = false; // inside a top-level element
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) {
      let from = open ? 0 : -1;
      for (let i = 0; i < n; i++) {
        const c = buf[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (c === 0x5c) escaped = true; // backslash
          else if (c === 0x22) inString = false; // "
        } else if (c === 0x22) inString = true;
        else if (c === 0x7b || c === 0x5b) {
          // { or [
          if (++depth === 2) {
            open = true;
            from = i;
          }
        } else if (c === 0x7d || c === 0x5d) {
          // } or ]
          if (--depth === 1) {
            parts.push(Buffer.from(buf.subarray(from, i + 1)));
            yield JSON.parse(Buffer.concat(parts).toString('utf8'));
            parts = [];
            open = false;
          }
        }
      }
      if (open) parts.push(Buffer.from(buf.subarray(from, n)));
    }
    if (depth !== 0 || open || inString) throw new Error(`${file}: the JSON ended in the middle of a value`);
  } finally {
    fs.closeSync(fd);
  }
}

/** question_id and question_type of every question, without keeping the haystacks in memory */
export function questionIndex(file) {
  const out = [];
  for (const q of elements(file)) out.push({ question_id: q.question_id, question_type: q.question_type });
  return out;
}
