// Measure auto-recall injection on real prompts: how often it attaches, how much, and the match strength.
// Usage: node injection_cost.mjs <bank> <days> <budget>...
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const { Store } = await import(path.join(REPO, 'src/store.mjs'));
const { renderRecall } = await import(path.join(REPO, 'src/tools.mjs'));
const { parseClaude } = await import(path.join(REPO, 'src/transcript.mjs'));
const { resolveHome } = await import(path.join(REPO, 'src/paths.mjs'));
const { rankTerms } = await import(path.join(REPO, 'src/search.mjs'));

const [bank, days, ...budgets] = process.argv.slice(2);
const since = Date.now() - Number(days) * 86400e3;
const root = path.join(os.homedir(), '.claude/projects');
const sessions = [];
for (const dir of fs.readdirSync(root)) {
  if (!dir.startsWith('-Users-danny')) continue;
  for (const f of fs.readdirSync(path.join(root, dir))) {
    if (!f.endsWith('.jsonl')) continue;
    const p = path.join(root, dir, f);
    if (fs.statSync(p).mtimeMs < since) continue;
    const recs = fs.readFileSync(p, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } });
    const prompts = parseClaude(recs).turns.filter((t) => t.role === 'user' && Date.parse(t.ts) >= since).map((t) => t.text);
    if (prompts.length) sessions.push(prompts);
  }
}
const home = resolveHome();
const store = Store.open({ home, bank });
const rows = [];
for (const [si, prompts] of sessions.entries()) {
  for (const [pi, q] of prompts.entries()) {
    if (!rankTerms(q).length) { rows.push({ si, pi, weight: 0, chars: Object.fromEntries(budgets.map((b) => [b, 0])) }); continue; }
    const r = store.recall({ query: q.slice(0, 20000), limit: 30, passages: true });
    const hit = r.items.length + r.probes.length + r.events.length > 0;
    const chars = Object.fromEntries(budgets.map((b) => [b, hit ? renderRecall(r, 'raw', Number(b), store, { ledger: 'focus' }).length : 0]));
    rows.push({ si, pi, weight: r.signal?.bestWeight ?? 0, chars });
  }
}
store.close();
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.floor((a.length - 1) * p)] : 0;
console.log(JSON.stringify({ sessions: sessions.length, prompts: rows.length, attachRate: rows.filter((r) => r.chars[budgets[0]] > 0).length / rows.length,
  weight_p25_p50_p75: [0.25, 0.5, 0.75].map((p) => Math.round(pct(rows.map((r) => r.weight), p) * 10) / 10) }));
for (const b of budgets) {
  const per = rows.map((r) => r.chars[b]);
  const bySession = sessions.map((_, si) => rows.filter((r) => r.si === si).reduce((s, r) => s + r.chars[b], 0));
  const firstOnly = sessions.map((_, si) => rows.find((r) => r.si === si && r.pi === 0)?.chars[b] ?? 0);
  console.log(JSON.stringify({ budget: Number(b), median_chars_per_prompt: pct(per, 0.5), p90_chars_per_prompt: pct(per, 0.9),
    median_chars_per_session_every_prompt: pct(bySession, 0.5), p90_chars_per_session_every_prompt: pct(bySession, 0.9),
    median_chars_per_session_first_prompt_only: pct(firstOnly, 0.5) }));
}
fs.writeFileSync(path.join(os.tmpdir(), 'alc-injection-rows.json'), JSON.stringify(rows));
