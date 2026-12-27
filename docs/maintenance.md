# Local maintenance

Requires Node 22.16+ or 24. Run from the installed ALC checkout. Keep its path stable. Collection and scheduling are opt-in. No new provider credentials are required.

1. Set explicit directory mappings in `ALC_HOME/config.json` (default `~/.agent-longterm-context`). A mapping for the entire home includes **all** matching OpenCode workspaces, including existing sessions. Use narrower mappings to limit scope. Set `recall.adaptiveBudget` to true to select 2k, 4k, 6k or 8k estimated tokens. The smaller cap must reproduce the full answer exactly. This does not guarantee shorter output. Explicit CLI caps win.
2. Run `node bin/snapshot.mjs` before ingestion. Keep a separate off-device backup for disaster recovery. A rolling snapshot alone cannot recover a lost disk.
3. Run `node bin/maintain.mjs --daily`. It reads the local OpenCode 2 database if present. Override its path with ALC_OPENCODE_DB. Only mapped root sessions, human messages and final answers are imported. Cursor replay is idempotent. Automatic redaction cannot guarantee every secret is removed. Treat all bank, archive and snapshot files as sensitive. No transcript is sent to another service by these commands.
4. Inspect `node bin/schedule.mjs preview`, then `node bin/schedule.mjs install` on macOS or Windows with the default paths. This installs one user task every five minutes. Run `node bin/schedule.mjs remove` to disable it. For custom Windows paths or Linux schedule `node /absolute/path/to/bin/maintain.mjs` yourself with the same environment. Reinstall after moving Node or ALC.

## Preservation and recovery

Every 24 hours maintenance evaluates a temporary fixture, rotates a verified SQLite snapshot, exports gzip JSONL per bank, trims oversized `logs/*.jsonl` files (> 5 MiB → ~2 MiB on line boundaries), and prunes > 30-day-old recall markers and orphan transcript cursors whose source JSONL no longer exists (preserving live and `opencode-*` cursors). Tool rows older than 30 days and conversation rows older than 90 days are included. Archive exports are rebuilt from the append-only source and checked by round-trip SHA-256. The original rows remain searchable online. No TTL deletes source evidence, decisions, revisions or corrections. Search an export locally with `node bin/archive.mjs --find default keyword`. This prints matching private rows. Keep sensitive queries out of shell history.

Optional `node bin/archive.mjs --compact` rebuilds `events_fts` using external content (`content='events'`) and `events_words`, `pass_words`, `pass_ko` using contentless FTS5 (`content=''`) instead of duplicating message bodies. Take a snapshot first, allow extra disk space for staging, and run during a quiet period. The final integrity check and atomic swap can block writers. Freed SQLite pages are reused; pass `--compact --vacuum` to run `VACUUM` and return freed pages to the OS immediately. The scheduler never runs VACUUM.

To recover, stop writers, compare each snapshot bank with its SHA-256 in snapshot/manifest.json, copy the complete snapshot/banks directory into a **new** ALC_HOME, copy the intended config separately, and verify recall there before switching clients. Do not mix stale WAL files into the restore. Each bank is consistent independently. A missing bank blocks automatic rotation.

## Measurement

`node bin/retention-eval.mjs --compact --baseline /path/to/old/checkout` compares the same input and reports false positives, false negatives, source accuracy and archive recovery. This is a synthetic preservation check, not a measure of real task success. The scheduled check compares against the same version before archive. A failed daily check prevents rotation. The Herdr dashboard reads metrics.json only. Size counts main bank files, excluding WAL, snapshots and archives. Growth uses hourly samples up to 31 days and needs an hour of history. p95 uses the last day of auto-recall telemetry (up to 4 MiB); without telemetry it is unavailable. OpenCode ingestion does not itself inject a recall result.

Each stdio client keeps its own protocol state, at most one open bank and a 60-second idle timeout (ALC_MCP_IDLE_MS). Existing clients pick this up on their next start.
