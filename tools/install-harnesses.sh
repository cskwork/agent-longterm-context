#!/usr/bin/env bash
# Wire this ALC checkout into every agent harness found in $HOME.
# Harnesses: Claude Code, Codex CLI, Antigravity CLI (agy), Hermes, pi, shared skills.
# Idempotent: re-run after every `git pull`. Missing harnesses are skipped.
# Files that change are backed up next to the original as <file>.bak-alc-<timestamp>.
#
# Usage: tools/install-harnesses.sh [--dry-run]
set -euo pipefail

REPO_RAW="$(cd "$(dirname "$0")/.." && pwd)"
HAVE_CYGPATH=0
if command -v cygpath >/dev/null 2>&1; then
  HAVE_CYGPATH=1
  REPO="$(cygpath -m "$(cd "$(dirname "$0")/.." && pwd -P)")"
else
  REPO="$REPO_RAW"
fi
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
STAMP="$(date +%Y%m%d-%H%M%S)"
MCP="$REPO/src/mcp.mjs"
ALC="$REPO/bin/alc.mjs"
changed=0; skipped=0

PYTHON=""
for py in python3 python; do
  if command -v "$py" >/dev/null 2>&1 && "$py" -I -c "import sys" >/dev/null 2>&1; then
    PYTHON="$py"; break
  fi
done
[ -n "$PYTHON" ] || { echo "python3/python not found"; exit 1; }

PYTHON_IS_WIN32=0
if "$PYTHON" -I -c "import sys; raise SystemExit(0 if sys.platform == 'win32' else 1)" >/dev/null 2>&1; then
  PYTHON_IS_WIN32=1
fi

to_python_path() {
  if [ "$HAVE_CYGPATH" = 1 ] && [ "$PYTHON_IS_WIN32" = 1 ]; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

say() { printf '%-8s %s\n' "$1" "$2"; }

backup() { [ -e "$1" ] && [ "$DRY" = 0 ] && cp -p "$1" "$1.bak-alc-$STAMP"; return 0; }

# Copy src to dst only when the content differs.
sync_file() {
  local src="$1" dst="$2" label="$3"
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then say ok "$label"; return; fi
  if [ "$DRY" = 1 ]; then say would "$label: copy $src -> $dst"; return; fi
  mkdir -p "$(dirname "$dst")"; backup "$dst"; cp "$src" "$dst"
  say updated "$label"; changed=$((changed + 1))
}

# Point a symlink at target unless it already does.
sync_link() {
  local target="$1" link="$2" label="$3" cur cur_r tgt_r
  cur="$(readlink "$link" 2>/dev/null || true)"
  if [ "$cur" = "$target" ]; then say ok "$label"; return; fi
  if [ -L "$link" ] && [ -d "$link" ] && [ -d "$target" ]; then
    cur_r="$(cd "$link" 2>/dev/null && pwd -P || true)"
    tgt_r="$(cd "$target" 2>/dev/null && pwd -P || true)"
    if [ -n "$cur_r" ] && [ "$cur_r" = "$tgt_r" ]; then say ok "$label"; return; fi
  fi
  if [ -e "$link" ] && [ ! -L "$link" ]; then say skip "$label: $link exists and is not a symlink"; skipped=$((skipped + 1)); return; fi
  if [ "$DRY" = 1 ]; then say would "$label: link $link -> $target"; return; fi
  mkdir -p "$(dirname "$link")"; ln -sfn "$target" "$link"
  say updated "$label"; changed=$((changed + 1))
}

# Run a JSON edit in python. The script prints "changed" or "ok".
json_edit() {
  local file="$1" label="$2" code="$3" out target
  target="$(to_python_path "$file")"
  out="$(DRY="$DRY" "$PYTHON" -I -c "$code" "$target" "$MCP" "$ALC")"
  out="${out%$'\r'}"
  if [ "$out" = changed ]; then
    if [ "$DRY" = 1 ]; then say would "$label"; else say updated "$label"; changed=$((changed + 1)); fi
  else
    say ok "$label"
  fi
}

PY_PRE='
import json, os, shutil, sys, tempfile, time
path, mcp, alc = os.path.realpath(sys.argv[1]), sys.argv[2], sys.argv[3]
def current():
    if not os.path.exists(path):
        return None
    with open(path, "rb") as f:
        return f.read()
original = current()
data = json.loads(original) if original else {}
before = json.dumps(data, sort_keys=True)
'
PY_POST='
if json.dumps(data, sort_keys=True) == before:
    print("ok")
else:
    if os.environ.get("DRY") != "1":
        os.umask(0o077)
        tmp = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=os.path.dirname(path), delete=False)
        try:
            with tmp:
                json.dump(data, tmp, indent=2, ensure_ascii=False); tmp.write("\n")
            if original is not None:
                shutil.copymode(path, tmp.name)
                backup = path + ".bak-alc-" + time.strftime("%Y%m%d-%H%M%S")
                if os.path.lexists(backup):
                    backup += "-" + str(os.getpid())
                with open(backup, "xb") as f:
                    f.write(original)
            if current() != original:
                raise RuntimeError("Settings changed during installation: " + path)
            os.replace(tmp.name, path)
        finally:
            if os.path.exists(tmp.name):
                os.unlink(tmp.name)
    print("changed")
'

command -v node >/dev/null || { echo "node not found (needs Node.js 22.13+)"; exit 1; }
echo "ALC repo: $REPO ($(node -e "console.log(require(process.argv[1]).version)" "$REPO/package.json"))"

# --- Shared skill links --------------------------------------------------------
SKILL="$REPO_RAW/skills/agent-longterm-context"
[ -d "$HOME/.agents/skills" ] && sync_link "$SKILL" "$HOME/.agents/skills/agent-longterm-context" "skill ~/.agents"
[ -d "$HOME/.claude/skills" ] && sync_link "$SKILL" "$HOME/.claude/skills/agent-longterm-context" "skill ~/.claude"

# --- Claude Code: user MCP server + UserPromptSubmit/Stop hooks -----------------
if [ -d "$HOME/.claude" ]; then
  json_edit "$HOME/.claude.json" "claude mcp (user scope)" "$PY_PRE
servers = data.setdefault('mcpServers', {})
want = {'type': 'stdio', 'command': 'node', 'args': [mcp], 'env': {}}
cur = servers.get('agent-longterm-context')
if not cur or cur.get('args', [None])[0] != mcp:
    servers['agent-longterm-context'] = want
$PY_POST"
  json_edit "$HOME/.claude/settings.json" "claude hooks" "$PY_PRE
hooks = data.setdefault('hooks', {})
def ensure(event, sub, timeout):
    groups = hooks.setdefault(event, [])
    found = False
    for g in groups:
        for h in g.get('hooks', []):
            if 'alc.mjs' in h.get('command', '') and sub in h['command']:
                found = True
                if sub == 'auto-recall' and h == {'type': 'command', 'command': 'node \"%s\" auto-recall' % alc, 'timeout': 15}:
                    h['timeout'] = timeout
    if found:
        return
    groups.append({'hooks': [{'type': 'command', 'command': 'node \"%s\" %s' % (alc, sub), 'timeout': timeout}]})
ensure('UserPromptSubmit', 'auto-recall', 30)
ensure('Stop', 'import-transcript', 60)
$PY_POST"
else
  say skip "Claude Code: ~/.claude not found"; skipped=$((skipped + 1))
fi

# --- Codex CLI: [mcp_servers.agent-longterm-context] in config.toml --------------
CODEX="$HOME/.codex/config.toml"
if [ -d "$HOME/.codex" ]; then
  if grep -q '^\[mcp_servers\.agent-longterm-context\]' "$CODEX" 2>/dev/null; then
    if grep -qF "\"$MCP\"" "$CODEX"; then say ok "codex mcp"
    else say skip "codex mcp: section exists with another path, edit $CODEX by hand"; skipped=$((skipped + 1)); fi
  elif [ "$DRY" = 1 ]; then say would "codex mcp: append section"
  else
    backup "$CODEX"
    printf '\n[mcp_servers.agent-longterm-context]\ncommand = "node"\nargs = ["%s"]\n' "$MCP" >> "$CODEX"
    say updated "codex mcp"; changed=$((changed + 1))
  fi
  json_edit "$HOME/.codex/hooks.json" "codex hooks" "$PY_PRE
hooks = data.setdefault('hooks', {})
def ensure(event, sub, timeout):
    groups = hooks.setdefault(event, [])
    found = False
    for g in groups:
        for h in g.get('hooks', []):
            if 'alc.mjs' in h.get('command', '') and sub.split()[0] in h['command']:
                found = True
                if sub == 'auto-recall --hook-json' and h == {'type': 'command', 'command': 'node \"%s\" %s' % (alc, sub), 'timeout': 15}:
                    h['timeout'] = timeout
    if found:
        return
    groups.append({'hooks': [{'type': 'command', 'command': 'node \"%s\" %s' % (alc, sub), 'timeout': timeout}]})
ensure('UserPromptSubmit', 'auto-recall --hook-json', 30)
ensure('Stop', 'import-transcript', 60)
$PY_POST"
else
  say skip "Codex: ~/.codex not found"; skipped=$((skipped + 1))
fi

# --- Antigravity CLI (agy): ~/.gemini/config/mcp_config.json --------------------
# agy loads MCP servers from ~/.gemini/config, not from ~/.gemini/antigravity-cli.
AGY="$HOME/.gemini/config"
if [ -d "$HOME/.gemini/antigravity-cli" ] && [ -d "$AGY" ]; then
  json_edit "$AGY/mcp_config.json" "agy mcp" "$PY_PRE
servers = data.setdefault('mcpServers', {})
want = {'command': 'node', 'args': [mcp]}
if servers.get('agent-longterm-context') != want:
    servers['agent-longterm-context'] = want
$PY_POST"
else
  say skip "agy: $AGY not found"; skipped=$((skipped + 1))
fi

# --- Hermes: memory provider plugin --------------------------------------------
if [ -d "$HOME/.hermes" ]; then
  for f in __init__.py plugin.yaml; do
    sync_file "$REPO_RAW/integrations/hermes/alc/$f" "$HOME/.hermes/plugins/alc/$f" "hermes plugin $f"
  done
  if ! grep -qE '^\s*provider:\s*alc\s*$' "$HOME/.hermes/config.yaml" 2>/dev/null; then
    say warn "hermes: set memory.provider: alc and enable plugin alc in ~/.hermes/config.yaml"
  fi
else
  say skip "Hermes: ~/.hermes not found"; skipped=$((skipped + 1))
fi

# --- pi: extension ---------------------------------------------------------------
if [ -d "$HOME/.pi/agent" ]; then
  sync_file "$REPO_RAW/integrations/pi/alc-memory.ts" "$HOME/.pi/agent/extensions/alc-memory.ts" "pi extension"
else
  say skip "pi: ~/.pi/agent not found"; skipped=$((skipped + 1))
fi

echo "done: $changed changed, $skipped skipped$([ "$DRY" = 1 ] && echo ' (dry run)')"
echo "Start new agent sessions to load the new version."
