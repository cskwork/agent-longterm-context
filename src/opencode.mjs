import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bankForCwd, loadConfig } from './config.mjs';
import { bankFile, resolveHome } from './paths.mjs';
import { projectKey } from './project.mjs';
import { sanitizeText } from './sanitize.mjs';
import { DatabaseSync } from './sqlite.mjs';
import { LIMITS, Store } from './store.mjs';
import { cleanUserText } from './transcript.mjs';

const hash = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

export function defaultDB() {
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(data, 'opencode', 'opencode.db');
}

function redact(text) {
  return sanitizeText(text)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/(\b(?:[\w-]*token|[\w-]*password|passwd|[\w-]*secret|[\w-]*api[_-]?key|authorization|cookie)["']?\s*[:=]\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}/g, '[REDACTED]')
    .trim();
}

function messageText(type, data) {
  if (!data || data.synthetic || data.ignored || data.error || data.retry) return '';
  if (type === 'user') return typeof data.text === 'string' ? cleanUserText(data.text) : '';
  if (type !== 'assistant' || data.finish !== 'stop' || !data.time?.completed || !Array.isArray(data.content)) return '';
  return data.content
    .filter(p => p?.type === 'text' && !p.synthetic && !p.ignored && typeof p.text === 'string')
    .map(p => p.text).join('\n');
}

function readCursor(file) {
  try {
    return new Map(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError || err instanceof TypeError) return new Map();
    throw err;
  }
}

// Store.importEvents owns a transaction. Join the outer BEGIN IMMEDIATE here
// so indexes, event rows and replay identities commit or roll back together.
class OpenCodeStore extends Store {
  tx(fn) {
    return this.db.isTransaction ? fn() : super.tx(fn);
  }

  importChunks(events) {
    return this.tx(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS opencode_chunks (
        event_id INTEGER PRIMARY KEY REFERENCES events(id),
        chunk_key TEXT NOT NULL UNIQUE
      )`);
      const seen = this.db.prepare('SELECT 1 FROM opencode_chunks WHERE chunk_key = ?');
      const record = this.db.prepare('INSERT INTO opencode_chunks(event_id, chunk_key) VALUES (?, ?)');
      // Adopt each pre-identity event at most once. A repeated chunk missing
      // from an old import then gets its own event on the first rescan.
      const legacy = this.db.prepare(`SELECT id FROM events e
        WHERE session = ? AND ts = ? AND role = ? AND text = ?
          AND NOT EXISTS (SELECT 1 FROM opencode_chunks WHERE event_id = e.id)
        ORDER BY id LIMIT 1`);
      let added = 0;
      for (const e of events) {
        if (seen.get(e.key)) continue;
        let id = legacy.get(e.session, e.ts, e.role, sanitizeText(e.text))?.id;
        if (id == null) {
          [id] = this.importEvents([e]);
          added++;
        }
        record.run(id, e.key);
      }
      return { added, skipped: events.length - added };
    });
  }
}

// OpenCode2 assigns seq on append, then completes streaming answers in place.
// Revisit those sequence numbers even when newer messages have arrived.
function collect(messages, session, previous, stats, forkStart) {
  let seq = previous?.seq ?? -1;
  const pending = [];
  const events = [];
  for (const row of messages.iterate(session, seq, session, JSON.stringify(previous?.pending ?? []))) {
    stats.scanned++;
    seq = Math.max(seq, row.seq);
    // Match OpenCode2's own boundary for inherited fork history.
    if (forkStart != null && row.time_created < forkStart) continue;
    let data;
    try { data = JSON.parse(row.data); } catch { stats.invalid++; pending.push(row.seq); continue; }
    if (row.type === 'assistant' && !data?.time?.completed && !data?.error) pending.push(row.seq);
    const text = redact(messageText(row.type, data));
    if (!text) continue;
    const ts = new Date(row.time_created).toISOString();
    const role = row.type === 'user' ? 'user' : 'agent';
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + LIMITS.text, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const chunk = text.slice(start, end);
      if (chunk.trim()) events.push({
        key: hash(session, row.message_id ?? row.seq, start),
        session: 'conversation:' + session, role, ts, text: chunk,
      });
      start = end;
    }
  }
  return { events, cursor: { seq, pending } };
}

export function importOpenCode(file = defaultDB()) {
  const home = resolveHome();
  const config = loadConfig(home);
  const source = fs.realpathSync(file);
  const cursorFile = path.join(home, 'cursors', 'opencode-' + hash(source) + '.json');
  const previous = readCursor(cursorFile);
  const next = new Map();
  const stats = { scanned: 0, added: 0, skipped: 0, invalid: 0 };
  const stores = new Map();
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 5000; BEGIN');
    // Both legacy and v2 tables coexist after migration. Only read v2.
    const columns = new Set(db.prepare('PRAGMA table_info(session_v2)').all().map(c => c.name));
    const forkStart = columns.has('fork_session_id') && columns.has('time_created')
      ? 'CASE WHEN fork_session_id IS NOT NULL THEN time_created END' : 'NULL';
    const sessions = db.prepare(`SELECT id, directory, ${forkStart} AS start FROM session_v2 WHERE parent_id IS NULL`);
    const messageId = db.prepare('PRAGMA table_info(session_message)').all().some(c => c.name === 'id')
      ? 'id' : 'NULL';
    const messages = db.prepare(`
      SELECT ${messageId} AS message_id, seq, type, time_created, data FROM session_message
      WHERE session_id = ? AND seq > ? AND type IN ('user', 'assistant')
      UNION ALL
      SELECT ${messageId} AS message_id, seq, type, time_created, data FROM session_message
      WHERE session_id = ? AND seq IN (SELECT value FROM json_each(?)) AND type IN ('user', 'assistant')
      ORDER BY seq`);
    for (const { id, directory, start } of sessions.iterate()) {
      if (!path.isAbsolute(directory) || !/^[\w.-]{1,187}$/.test(id)) continue;
      // Automatic ingestion requires an explicit mapping. Never inherit launchd's cwd or ALC_BANK.
      const bank = bankForCwd(config, directory);
      if (!bank) continue;
      // Rescan once when upgrading from cursors that predate chunk identities.
      const key = hash('chunks-v1', bank, id);
      const { events, cursor } = collect(messages, id, previous.get(key), stats, start);
      next.set(key, cursor);
      if (!events.length) continue;
      if (!stores.has(bank)) {
        const target = bankFile(home, bank);
        if (fs.existsSync(target) && fs.realpathSync(target) === source) throw new Error('Source is a bank');
        stores.set(bank, new OpenCodeStore({ file: target, bank }));
      }
      const store = stores.get(bank);
      const result = store.importChunks(events);
      stats.added += result.added;
      stats.skipped += result.skipped;
      const last = events.at(-1);
      store.noteSession({ session: last.session, project: projectKey(directory), cwd: directory, kind: 'main', lastTs: last.ts });
    }
  } finally {
    db.close();
    for (const store of stores.values()) store.close();
  }
  // Publish only after all bank writes succeed. Replaying after a crash is idempotent.
  if (JSON.stringify([...previous]) !== JSON.stringify([...next])) {
    fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
    const tmp = cursorFile + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify([...next]), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, cursorFile);
  }
  return stats;
}
