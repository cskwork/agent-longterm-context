// No-LLM diagnostic: for every LoCoMo question (categories 1-4), recall with the question as the query, render the
// ledger at --budget, and count how many of the question's evidence turns appear in what would be attached.
// Reports evidence recall per category: all evidence present, and the mean fraction present.
// Usage: node bench/locomo/evidence_recall.mjs --data locomo10.json [--budget 8000] [--ledger focus] [--home /tmp/x]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { bankFile } from '../../src/paths.mjs';
import { renderRecall } from '../../src/tools.mjs';

const { values: opt } = parseArgs({ options: { data: { type: 'string' }, budget: { type: 'string', default: '8000' }, ledger: { type: 'string', default: 'focus' }, home: { type: 'string' }, json: { type: 'string' } } });
const data = JSON.parse(fs.readFileSync(opt.data, 'utf8'));
const home = opt.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'locomo-ev-'));

function locomoDate(s) {
  const m = s.match(/(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+(\w+),\s*(\d{4})/i);
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') h += 12;
  return new Date(`${m[5]} ${m[4]}, ${m[6]} ${String(h).padStart(2, '0')}:${m[2]}:00 UTC`).toISOString();
}

const out = [];
for (const s of data) {
  const c = s.conversation;
  const file = bankFile(path.join(home, s.sample_id), 'locomo');
  const fresh = !fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const store = new Store({ file, bank: 'locomo' });
  const byDia = new Map();
  const rows = [];
  for (const k of Object.keys(c).filter((x) => /^session_\d+$/.test(x))) {
    for (const t of c[k]) {
      const text = `${t.speaker}: ${t.text}${t.blip_caption ? ` [shares a photo: ${t.blip_caption}]` : ''}`;
      byDia.set(t.dia_id, t.text);
      rows.push({ ts: locomoDate(c[`${k}_date_time`]), role: 'user', session: `locomo:${k}`, text });
    }
  }
  if (fresh) store.importEvents(rows);
  for (const q of s.qa) {
    if (q.category === 5) continue;
    const ev = (q.evidence ?? []).flatMap((e) => String(e).split(/[;,]\s*/)).map((e) => e.trim()).filter((e) => byDia.has(e));
    if (!ev.length) continue;
    let text = '';
    try {
      const r = store.recall({ query: q.question, limit: 50, passages: opt.ledger === 'focus' });
      text = renderRecall(r, 'raw', Number(opt.budget), store, { ledger: opt.ledger });
    } catch { /* no search terms */ }
    const norm = (x) => x.replace(/\s+/g, ' ').trim();
    const hay = norm(text);
    // a turn counts as present when a 40-char piece of it is in the ledger (long turns are shown as excerpts)
    const present = ev.filter((d) => {
      const t = norm(byDia.get(d));
      const probes = [t.slice(0, 40), t.slice(Math.max(0, Math.floor(t.length / 2) - 20), Math.floor(t.length / 2) + 20), t.slice(-40)].filter((p) => p.length >= 15);
      return probes.length === 0 ? hay.includes(t) : probes.some((p) => hay.includes(p));
    }).length;
    out.push({ sample: s.sample_id, category: q.category, n: ev.length, present, chars: text.length, question: q.question });
  }
  store.close();
}
const cats = [...new Set(out.map((r) => r.category))].sort();
console.log(`budget ${opt.budget}, ledger ${opt.ledger}, ${out.length} questions`);
for (const cat of [...cats, 'all']) {
  const rs = out.filter((r) => cat === 'all' || r.category === cat);
  const all = rs.filter((r) => r.present === r.n).length;
  const frac = rs.reduce((a, r) => a + r.present / r.n, 0) / rs.length;
  const med = rs.map((r) => r.chars).sort((a, b) => a - b)[Math.floor(rs.length / 2)];
  console.log(`cat ${cat}: n=${rs.length} all-evidence ${(100 * all / rs.length).toFixed(1)}%  mean-fraction ${(100 * frac).toFixed(1)}%  median chars ${med}`);
}
if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(out));
