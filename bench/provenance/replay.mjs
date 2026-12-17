#!/usr/bin/env node
// Replays the 0.9.3 provenance check on a copy of a real bank (upstream kimseungdae CHANGELOG 0.9.3, "Measured"; this fork ships it in 0.10.0).
// Time-blocked: each operation may only use trusted user messages stored before its source.
// Messages logged before 0.9.3 carry no trust mark, so trust is approximated: a user message with a session
// that is not the event of a context_apply call (stored within 1 s of an operation that cites it).
// Use a copy (VACUUM INTO), never the live bank.
//
//   node bench/provenance/replay.mjs <bank-copy.db>
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2], { readOnly: true });
const norm = (s) => s.replace(/\s+/g, ' ').trim().replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, '').trim().toLowerCase();
const ops = db.prepare(`SELECT o.id, o.op, o.ts, o.item_id, o.reason FROM ops o WHERE o.op IN ('ADD','UPDATE','CONFIRM') ORDER BY o.id`).all();
const srcOf = db.prepare('SELECT e.id, e.role, e.ts, e.session, e.text FROM op_sources s JOIN events e ON e.id = s.event_id WHERE s.op_id = ?');
const certAtCreate = db.prepare(`SELECT certainty FROM items WHERE id = ?`);
const confirmOp = db.prepare(`SELECT 1 FROM ops WHERE op='CONFIRM' AND item_id = ?`);
// 도구가 넣은 원문 = 어떤 연산의 출처이면서 그 연산과 1초 안에 생긴 원문
const applyEv = new Set(db.prepare(`SELECT e.id FROM op_sources s JOIN ops o ON o.id = s.op_id JOIN events e ON e.id = s.event_id WHERE abs(julianday(e.ts) - julianday(o.ts)) * 86400 < 1`).all().map((r) => r.id));
const trustedRows = db.prepare(`SELECT id, text FROM events WHERE role = 'user' AND session IS NOT NULL ORDER BY id`).all().filter((r) => !applyEv.has(r.id)).map((r) => ({ id: r.id, t: norm(r.text) }));
const res = { pass: 0, fail: 0, skipAuto: 0, list: [] };
for (const o of ops) {
  if (o.reason === '대화 기록에서 확정된 사용자 결정 자동 포착') { res.skipAuto++; continue; }
  const confirmed = o.op === 'CONFIRM' || (certAtCreate.get(o.item_id).certainty === 'confirmed' && !confirmOp.get(o.item_id));
  if (!confirmed) continue;
  const srcs = srcOf.all(o.id);
  let ok = false;
  for (const e of srcs) {
    if (e.role !== 'user') continue;
    if (!applyEv.has(e.id) && e.session) { ok = true; break; }
    const parts = e.text.split(/\n|\s\/\s/).map((p) => norm(norm(p).replace(/^(\[[^\]\n]{0,80}\]\s*)+/, ""))).filter((p) => [...p].length >= 2);
    const avail = trustedRows.filter((r) => r.id < e.id);
    if (parts.length && parts.every((p) => avail.some((r) => r.t.includes(p)))) { ok = true; break; }
  }
  if (ok) res.pass++; else { res.fail++; res.list.push(`#${o.item_id} ${o.op} src=${srcs.map((e) => `${e.role}:${e.text.slice(0, 60).replace(/\s+/g, ' ')}`).join(' | ') || '(없음)'}`); }
}
console.log(`trusted user events ${trustedRows.length}, tool-inserted events ${applyEv.size}`);
console.log(`confirmed ops by agent: pass ${res.pass}, would be downgraded ${res.fail}; auto-capture (unchecked) ${res.skipAuto}`);
for (const l of res.list) console.log('  ' + l);
// 실패 분류: (a) 사용자 발화 전체가 인용문 안에 들어 있음(에이전트가 덧붙인 설명·질문 때문에 실패) (b) 긴 공통 구간만 있음 (c) 뱅크에 없음
const cat = { a: 0, b: 0, c: 0 }; const ex = { a: [], b: [], c: [] };
for (const l of res.list) {
  const id = Number(l.match(/^#(\d+)/)[1]);
  const o = ops.find((x) => x.item_id === id && x.op !== 'CONFIRM');
  const e = srcOf.all(o.id).find((x) => x.role === 'user'); if (!e) { cat.c++; ex.c.push(l.slice(0, 80)); continue; }
  const t = norm(e.text); const avail = trustedRows.filter((r) => r.id < e.id && r.t.length >= 2);
  const full = avail.find((r) => t.includes(r.t));
  if (full) { cat.a++; ex.a.push(`${l.slice(0, 50)}  ⊃ "${full.t.slice(0, 40)}"`); continue; }
  const long = avail.find((r) => { for (let i = 0; i + 15 <= t.length; i += 3) if (r.t.includes(t.slice(i, i + 15))) return true; return false; });
  if (long) { cat.b++; ex.b.push(`${l.slice(0, 50)}  ~ "${long.t.slice(0, 40)}"`); } else { cat.c++; ex.c.push(l.slice(0, 80)); }
}
console.log('\n분류', cat); for (const k of ['a', 'b', 'c']) { console.log(k); for (const x of ex[k]) console.log('   ' + x); }
