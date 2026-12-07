// Replay real Claude Code sessions to measure what first-prompt-only recall leaves out.
// For each session: recall on the first prompt (the attached set F). For each later prompt: recall again and keep
// only the session blocks that are not this session (already in the conversation) and not wholly inside F.
// Recall is limited to events before the prompt (until = prompt time), so later history does not leak in.
// Usage: node session_recall_extract.mjs <bank> <days> <budget>[,<later budget>] <out.jsonl>
// With two budgets, the first prompt renders at the first and later prompts at the second.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const { Store } = await import(path.join(REPO, 'src/store.mjs'));
const { renderRecall } = await import(path.join(REPO, 'src/tools.mjs'));
const { parseClaude } = await import(path.join(REPO, 'src/transcript.mjs'));
const { resolveHome } = await import(path.join(REPO, 'src/paths.mjs'));
const { rankTerms } = await import(path.join(REPO, 'src/search.mjs'));
const { isMachinePrompt } = await import(path.join(REPO, 'src/machine-prompts.mjs'));

const [bank, days, budgets, out] = process.argv.slice(2);
const [budget, laterBudget = budget] = budgets.split(',');
const since = Date.now() - Number(days) * 86400e3;
const root = path.join(os.homedir(), '.claude/projects');
const home = resolveHome();
const store = Store.open({ home, bank });
const sessionOf = (ids) => {
  if (!ids.length) return new Map();
  const rows = store.db.prepare(`SELECT id, session FROM events WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return new Map(rows.map((r) => [r.id, r.session]));
};
const evIds = (s) => [...s.matchAll(/ev#(\d+)/g)].map((m) => Number(m[1]));

// Split a focus render into its header and per-session blocks ("### ..." lines start a block).
function blocks(text) {
  const parts = text.split(/\n(?=### )/);
  return { head: parts[0], blocks: parts.slice(1) };
}

const rows = [];
let sessions = 0;
for (const dir of fs.readdirSync(root)) {
  if (!dir.startsWith('-Users-danny')) continue;
  for (const f of fs.readdirSync(path.join(root, dir))) {
    if (!f.endsWith('.jsonl')) continue;
    const p = path.join(root, dir, f);
    if (fs.statSync(p).mtimeMs < since) continue;
    const recs = fs.readFileSync(p, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } });
    const turns = parseClaude(recs).turns.filter((t) => t.role !== 'tool' && Date.parse(t.ts) >= since);
    const conv = `conversation:${f.replace(/\.jsonl$/, '')}`;
    const prompts = turns.map((t, i) => ({ ...t, i })).filter((t) => t.role === 'user' && !isMachinePrompt(t.text) && rankTerms(t.text).length > 0);
    if (prompts.length < 2) continue;
    sessions++;
    let firstIds = null;
    for (const [k, t] of prompts.entries()) {
      const until = new Date(Date.parse(t.ts) - 1000).toISOString();
      let r;
      try { r = store.recall({ query: t.text.slice(0, 20000), until, limit: 30, passages: true }); } catch { continue; }
      if (r.items.length + r.probes.length + r.events.length === 0) { if (firstIds === null) continue; }
      const text = r.events.length + r.items.length + r.probes.length ? renderRecall(r, 'raw', Number(firstIds === null ? budget : laterBudget), store, { ledger: 'focus' }) : '';
      const { blocks: bs } = blocks(text);
      const ids = evIds(text);
      const sess = sessionOf(ids);
      const prev = turns.slice(Math.max(0, t.i - 4), t.i).map((x) => `${x.role}: ${x.text.slice(0, 600)}`).join('\n');
      if (firstIds === null) {
        // the first prompt that attached something: this is what first-prompt-only recall injects
        firstIds = new Set(ids);
        const own = bs.filter((b) => !evIds(b).some((id) => sess.get(id) === conv));
        rows.push({ conv, k, kind: 'first', prompt: t.text.slice(0, 3000), prev, weight: r.signal?.bestWeight ?? 0, chars: text.length, recall: own.join('\n') });
        continue;
      }
      const fresh = bs.filter((b) => {
        const bi = evIds(b);
        if (bi.some((id) => sess.get(id) === conv)) return false; // already in this conversation
        return bi.some((id) => !firstIds.has(id)); // not already attached at the first prompt
      });
      // the match strength of the fresh part only: an event from another session that was not attached at the first prompt
      const qw = r.signal?.queryWeight ?? 0;
      const freshWeight = Math.max(0, ...r.events.filter((e) => e.session !== conv && !firstIds.has(e.id)).map((e) => e.coverage * qw));
      rows.push({ conv, k, kind: 'later', prompt: t.text.slice(0, 3000), prev, weight: r.signal?.bestWeight ?? 0, fresh_weight: freshWeight, chars: text.length, fresh_chars: fresh.join('\n').length, recall: fresh.join('\n') });
    }
  }
}
store.close();
fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const later = rows.filter((r) => r.kind === 'later');
const withFresh = later.filter((r) => r.fresh_chars > 0);
console.log(JSON.stringify({ sessions, first: rows.length - later.length, later: later.length, later_with_fresh: withFresh.length,
  share: Math.round((withFresh.length / later.length) * 1000) / 10 }));
