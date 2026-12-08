// Import a Hindsight export (hindsight_export.py output) into one ALC bank.
//
// Usage: node import_hindsight.mjs <export_dir> <bank> [--since-raw 2026-12-04] [--dry-run]
//
// Rules:
//   - conversation:<uuid> documents: if the raw Claude Code / Codex transcript for <uuid> is still on disk,
//     import the raw transcript (more detail, same format as the Stop hook). Otherwise convert the document.
//   - Raw transcripts changed on or after --since-raw that Hindsight never stored are imported too (gap fill).
//   - Hermes documents (JSON message list) go to session hermes:<session_id>.
//   - survey-baseline markers are skipped. Other documents become `note` events in session hindsight:<doc id>.
//   - Knowledge pages (kp-*.md from the pages export) become `note` events in session hindsight:page:<kp id>.
// Writes are idempotent (Store.importEventsOnce), so a rerun adds only what is new.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const { Store, LIMITS } = await import(path.join(REPO, 'src/store.mjs'));
const { importTranscript, cleanUserText } = await import(path.join(REPO, 'src/transcript.mjs'));
const { resolveHome } = await import(path.join(REPO, 'src/paths.mjs'));

const args = process.argv.slice(2);
const [exportDir, bank] = args;
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const sinceRaw = Date.parse(opt('--since-raw', '2026-12-04T00:00:00Z'));
const dryRun = args.includes('--dry-run');
if (!exportDir || !bank) throw new Error('usage: import_hindsight.mjs <export_dir> <bank> [--since-raw iso] [--dry-run]');

const home = resolveHome();
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'subagents') walk(p, out);
    } else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// uuid -> raw transcript file (Claude Code: <uuid>.jsonl, Codex: rollout-...-<uuid>.jsonl)
const raw = new Map();
for (const f of [...walk(path.join(os.homedir(), '.claude/projects')), ...walk(path.join(os.homedir(), '.codex/sessions'))]) {
  const m = path.basename(f).match(UUID);
  if (m) raw.set(m[1], f);
}

function chunks(text) {
  const out = [];
  for (let i = 0; i < text.length; i += LIMITS.text) {
    const c = text.slice(i, i + LIMITS.text);
    if (c.trim()) out.push(c);
  }
  return out;
}

function iso(ts, fallback) {
  const t = Date.parse(ts ?? '');
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

const ROLE = { user: 'user', assistant: 'agent', action: 'tool', tool: 'tool' };

function convertConversation(doc, session) {
  const rows = [];
  for (const line of (doc.original_text ?? '').split('\n')) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    const role = ROLE[r.role];
    if (!role || typeof r.content !== 'string') continue;
    const text = role === 'user' ? cleanUserText(r.content) : r.content.trim();
    if (!text) continue;
    for (const c of chunks(text)) rows.push({ role, text: c, ts: iso(r.timestamp, doc.created_at), session });
  }
  return rows;
}

function convertHermes(doc) {
  const md = doc.document_metadata ?? {};
  const session = `hermes:${md.session_id || doc.id}`.slice(0, LIMITS.session);
  let msgs;
  try {
    msgs = JSON.parse(doc.original_text);
  } catch {
    return [];
  }
  const rows = [];
  for (const m of msgs) {
    const role = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'agent' : null;
    if (!role || typeof m.content !== 'string') continue;
    const text = m.content.replace(/^(User|Assistant): /, '').trim();
    for (const c of chunks(text)) rows.push({ role, text: c, ts: iso(m.timestamp, doc.created_at), session });
  }
  return rows;
}

function convertNote(doc) {
  const session = `hindsight:${doc.id}`.slice(0, LIMITS.session);
  return chunks((doc.original_text ?? '').trim()).map((text) => ({ role: 'note', text, ts: iso(doc.created_at), session }));
}

const stats = { rawImported: 0, rawAdded: 0, rawFailed: 0, convDocs: 0, hermesDocs: 0, noteDocs: 0, skippedMarkers: 0, pages: 0, rows: 0, added: 0 };
const store = dryRun ? null : Store.open({ home, bank });
const usedRaw = new Set();
const rows = [];

function importRaw(uuid) {
  if (usedRaw.has(uuid)) return;
  usedRaw.add(uuid);
  if (dryRun) {
    stats.rawImported++;
    return;
  }
  try {
    const r = importTranscript(store, { home, file: raw.get(uuid) });
    stats.rawImported++;
    stats.rawAdded += r.added;
  } catch (e) {
    stats.rawFailed++;
    console.error('raw import failed', raw.get(uuid), String(e).slice(0, 200));
  }
}

const docFiles = fs.readdirSync(exportDir).filter((f) => f.endsWith('.docs.jsonl'));
for (const f of docFiles) {
  for (const line of fs.readFileSync(path.join(exportDir, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const doc = JSON.parse(line);
    const text = doc.original_text ?? '';
    if (doc.id.startsWith('survey-baseline:') || text.includes('Internal marker: no memories are extracted')) {
      stats.skippedMarkers++;
      continue;
    }
    if (doc.id.startsWith('conversation:')) {
      const uuid = doc.id.match(UUID)?.[1];
      if (uuid && raw.has(uuid)) {
        importRaw(uuid);
        continue;
      }
      stats.convDocs++;
      rows.push(...convertConversation(doc, doc.id.slice(0, LIMITS.session)));
    } else if (text.trimStart().startsWith('[{')) {
      stats.hermesDocs++;
      rows.push(...convertHermes(doc));
    } else {
      stats.noteDocs++;
      rows.push(...convertNote(doc));
    }
  }
}

// Knowledge pages: current page text; the time is the newest entry in the page's history log.
for (const f of fs.readdirSync(exportDir).filter((x) => x.endsWith('.pages.json'))) {
  const files = JSON.parse(fs.readFileSync(path.join(exportDir, f), 'utf8')).files ?? [];
  const byPath = new Map(files.map((x) => [x.path, x.content]));
  for (const { path: p, content } of files) {
    const m = p.match(/^(kp-[0-9a-f]+)\.md$/);
    if (!m || !content?.trim()) continue;
    const log = byPath.get(`${m[1]}.log.md`) ?? '';
    const ts = iso(log.match(/^## (\d{4}-\d{2}-\d{2}T[^\n]+)$/m)?.[1], new Date('2026-12-07T00:00:00Z').toISOString());
    stats.pages++;
    for (const text of chunks(`[Hindsight page ${m[1]}, synthesized by an LLM]\n${content.trim()}`)) rows.push({ role: 'note', text, ts, session: `hindsight:page:${m[1]}` });
  }
}

// Gap fill: raw transcripts changed since --since-raw that no Hindsight document covered.
for (const [uuid, file] of raw) {
  if (!usedRaw.has(uuid) && fs.statSync(file).mtimeMs >= sinceRaw) importRaw(uuid);
}

stats.rows = rows.length;
if (!dryRun) {
  for (let i = 0; i < rows.length; i += 2000) stats.added += store.importEventsOnce(rows.slice(i, i + 2000)).added;
  store.close();
}
console.log(JSON.stringify(stats));
