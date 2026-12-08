// Store every LoCoMo conversation in a Hindsight server, one bank per conversation (locomo-<sample_id>),
// one retain document per LoCoMo session, with the session date as the timestamp. Hindsight extracts facts with
// its configured LLM. Idempotent per document id. Waits until every operation has finished.
// Usage: node bench/locomo/hindsight_ingest.mjs --data locomo10.json [--api http://127.0.0.1:8888] [--concurrency 4]
import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { data: { type: 'string' }, api: { type: 'string', default: 'http://127.0.0.1:8888' }, concurrency: { type: 'string', default: '4' }, samples: { type: 'string' } } });
const data = JSON.parse(fs.readFileSync(opt.data, 'utf8'));
const base = (bank) => `${opt.api}/v1/default/banks/${encodeURIComponent(bank)}`;

function locomoDate(s) {
  const m = s.match(/(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+(\w+),\s*(\d{4})/i);
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') h += 12;
  return new Date(`${m[5]} ${m[4]}, ${m[6]} ${String(h).padStart(2, '0')}:${m[2]}:00 UTC`).toISOString();
}

const jobs = [];
for (const s of data) {
  if (opt.samples && !opt.samples.split(',').includes(s.sample_id)) continue;
  const c = s.conversation;
  for (const k of Object.keys(c).filter((x) => /^session_\d+$/.test(x))) {
    const content = c[k].map((t) => `${t.speaker}: ${t.text}${t.blip_caption ? ` [shares a photo: ${t.blip_caption}]` : ''}`).join('\n');
    jobs.push({ bank: `locomo-${s.sample_id}`, doc: k, ts: locomoDate(c[`${k}_date_time`]), content, context: `chat between ${c.speaker_a} and ${c.speaker_b}` });
  }
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

async function retain(j) {
  const r = await post(`${base(j.bank)}/memories`, { items: [{ content: j.content, context: j.context, document_id: j.doc, timestamp: j.ts }], async: true });
  const op = r.operation_id;
  for (let i = 0; i < 360; i++) {
    const st = await (await fetch(`${base(j.bank)}/operations/${op}`)).json();
    if (st.status === 'completed') return;
    if (st.status === 'failed' || st.status === 'error') throw new Error(`${j.bank}/${j.doc}: ${JSON.stringify(st).slice(0, 300)}`);
    await new Promise((res) => setTimeout(res, 5000));
  }
  throw new Error(`${j.bank}/${j.doc}: timeout`);
}

let next = 0;
let done = 0;
const failed = [];
await Promise.all(Array.from({ length: Number(opt.concurrency) }, async () => {
  while (next < jobs.length) {
    const j = jobs[next++];
    try { await retain(j); } catch (e) { failed.push(e.message); }
    if (++done % 20 === 0) console.log(`${done}/${jobs.length}`);
  }
}));
console.log(`done ${done - failed.length}/${jobs.length}, failed ${failed.length}`);
for (const f of failed) console.log(`  ${f}`);
