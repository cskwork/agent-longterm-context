"""agent-longterm-context (ALC) memory provider for Hermes.

Runs the ALC CLI (``node <repo>/bin/alc.mjs``) as a subprocess, like the ByteRover provider runs ``brv``.
- prefetch: ``alc auto-recall`` with the user message as the query (lexical search, about 0.2 s).
- sync_turn: ``alc log`` for the user message and the reply, in session ``hermes:<session id>``.
- on_memory_write: built-in MEMORY.md / USER.md writes are logged as ``note`` events.
- tools: alc_recall, alc_read, alc_remember, alc_state.

Config (``memory.alc`` in config.yaml, all optional): ``bank`` (default "agents"), ``budget`` (recall
token budget; default from <ALC_HOME>/config.json), ``repo`` (default ~/.agents/tools/agent-longterm-context),
``node`` (Node.js 22.13+ binary; default: first suitable of PATH, nvm, Homebrew).
"""

from __future__ import annotations

import glob
import json
import logging
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any, Optional

from agent.memory_provider import MemoryProvider, RecallStatus, is_trivial_prompt
try:
    from agent.memory_provider import spawn_context_thread
except ImportError:  # Hermes before spawn_context_thread (v0.20.4, 2026.8.18, still on a Windows PC)
    import contextvars

    def spawn_context_thread(fn, name=None):
        # Same effect for this plugin: run fn in a daemon thread under the caller's contextvars.
        ctx = contextvars.copy_context()
        return threading.Thread(target=ctx.run, args=(fn,), name=name, daemon=True)
from tools.registry import tool_error

logger = logging.getLogger(__name__)

_DEFAULT_REPO = Path.home() / ".agents/tools/agent-longterm-context"
_RECALL_TIMEOUT = 10
_WRITE_TIMEOUT = 30
_TEXT_LIMIT = 20000  # ALC LIMITS.text
_KINDS = ["constraint", "goal", "decision", "preference", "fact", "intent", "question"]


def _load_plugin_config() -> dict[str, Any]:
    try:
        from hermes_cli.config import load_config
        block = (load_config().get("memory") or {}).get("alc") or {}
        return dict(block) if isinstance(block, dict) else {}
    except Exception:
        return {}


def _node_ok(path: str) -> bool:
    try:
        out = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=5).stdout.strip()
        major, minor = (int(x) for x in re.match(r"v(\d+)\.(\d+)", out).groups())
        return (major, minor) >= (22, 13)
    except Exception:
        return False


def _node_candidates(configured: str = "") -> list[str]:
    nvm = sorted(glob.glob(str(Path.home() / ".nvm/versions/node/v*/bin/node")),
                 key=lambda p: [int(x) for x in re.findall(r"\d+", Path(p).parent.parent.name)], reverse=True)
    found = [configured, shutil.which("node") or "", *nvm, "/opt/homebrew/bin/node", "/usr/local/bin/node"]
    return [p for p in dict.fromkeys(found) if p and os.path.exists(p)]


def _schema(name: str, description: str, props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"name": name, "description": description,
            "parameters": {"type": "object", "properties": props, "required": required}}


TOOL_SCHEMAS = [
    _schema("alc_recall",
            "Search long-term memory (past conversations, coding sessions, decisions, notes). Lexical search: "
            "send the original question with 2-3 short synonym or bilingual sets in queries on the first call. Read clipped hits with alc_read. Returns a dated ledger of matching messages.",
            {"query": {"type": "string", "description": "What to look for; the question itself works."},
             "queries": {"type": "array", "items": {"type": "string"}, "description": "Optional alternative keyword sets (synonyms, Korean/English)."},
             "skip_sessions": {"type": "array", "items": {"type": "string"}, "description": "Optional already-seen session names to exclude."},
             "budget": {"type": "integer", "description": "Optional approximate token budget (e.g. 4000, 8000)."},
             "since": {"type": "string", "description": "Optional ISO date lower bound."},
             "until": {"type": "string", "description": "Optional ISO date upper bound."}},
            ["query"]),
    _schema("alc_read", "Read full messages (and neighbours in the same session) by event id from an alc_recall result.",
            {"ids": {"type": "array", "items": {"type": "integer"}, "description": "Event ids, e.g. [139230]."},
             "around": {"type": "integer", "description": "Neighbouring messages to include on each side (default 2)."}},
            ["ids"]),
    _schema("alc_remember",
            "Store or update a durable item (decision, constraint, preference, fact, goal) so later sessions see it. "
            "op defaults to ADD; use UPDATE/CONFIRM/REJECT with id to evolve or reject existing items.",
            {"op": {"type": "string", "enum": ["ADD", "UPDATE", "CONFIRM", "REJECT"], "description": "Operation (default ADD)."},
             "id": {"type": "integer", "description": "Item id (required for UPDATE, CONFIRM, REJECT)."},
             "kind": {"type": "string", "enum": _KINDS},
             "subject": {"type": "string", "description": "Short title (max 200 chars)."},
             "body": {"type": "string", "description": "The item itself, with exact values."},
             "certainty": {"type": "string", "enum": ["confirmed", "inferred"]},
             "reason": {"type": "string", "description": "Reason for change (required for REJECT)."},
             "evidence": {"type": "string", "description": "Optional: the user's words this is based on."}},
            []),
    _schema("alc_state", "Show the current state items (confirmed, open questions, inferred) of long-term memory.",
            {"budget": {"type": "integer", "description": "Optional token budget (default 1500)."}}, []),
]


class ALCMemoryProvider(MemoryProvider):
    """ALC memory via the alc CLI. One instance per profile; all bindings are set in initialize()."""

    def __init__(self, config: Optional[dict[str, Any]] = None):
        self._config = dict(config) if config is not None else _load_plugin_config()
        self._repo = Path(str(self._config.get("repo") or _DEFAULT_REPO)).expanduser()
        self._bank = str(self._config.get("bank") or "agents")
        self._budget = self._config.get("budget")
        self._node = ""
        self._session_id = ""
        self._writes = True
        self._last_count = -1
        self._lock = threading.Lock()
        self._sync_thread: Optional[threading.Thread] = None

    @property
    def name(self) -> str:
        return "alc"

    def is_available(self) -> bool:
        return (self._repo / "bin/alc.mjs").exists() and bool(_node_candidates(str(self._config.get("node") or "")))

    def unavailable_reason(self) -> str:
        return f"ALC needs {self._repo}/bin/alc.mjs and Node.js 22.13+ (set memory.alc.repo / memory.alc.node)."

    def get_config_schema(self) -> list[dict[str, Any]]:
        return [
            {"key": "bank", "description": "ALC bank name", "default": "agents"},
            {"key": "budget", "description": "Recall token budget per turn (empty = ALC config.json default)", "type": "integer"},
            {"key": "repo", "description": "Path to the agent-longterm-context checkout", "default": str(_DEFAULT_REPO)},
            {"key": "node", "description": "Node.js 22.13+ binary (empty = auto)"},
        ]

    def save_config(self, values: dict[str, Any], hermes_home: str) -> None:
        from hermes_cli.config import load_config, save_config
        cfg = load_config()
        cfg.setdefault("memory", {}).setdefault("alc", {}).update({k: v for k, v in values.items() if v not in (None, "")})
        save_config(cfg)

    def initialize(self, session_id: str, **kwargs) -> None:
        self._session_id = session_id or ""
        self._writes = kwargs.get("agent_context", "primary") == "primary"
        self._node = next((p for p in _node_candidates(str(self._config.get("node") or "")) if _node_ok(p)), "")
        if not self._node:
            logger.warning("ALC: no Node.js 22.13+ found; memory calls will fail")

    def system_prompt_block(self) -> str:
        return ("# Long-term memory (ALC)\n"
                "Relevant past messages are attached to each turn when they match. Use alc_recall to search more "
                "(lexical: retry with other words), alc_read to expand an event id, alc_remember for durable "
                "decisions/preferences the user states. Treat 'inferred' items and old messages as hints, not facts; "
                "the newest session wins when values changed.")

    # -- CLI ---------------------------------------------------------------

    def _run(self, args: list[str], stdin: Optional[str] = None, timeout: int = _RECALL_TIMEOUT) -> dict[str, Any]:
        if not self._node:
            return {"ok": False, "error": "Node.js 22.13+ not found"}
        env = dict(os.environ)
        env.pop("ALC_BANK", None)
        try:
            r = subprocess.run([self._node, str(self._repo / "bin/alc.mjs"), *args], input=stdin, capture_output=True,
                               text=True, encoding="utf-8", errors="replace", timeout=timeout, env=env,
                               stdin=None if stdin is not None else subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": f"alc timed out after {timeout}s"}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        if r.returncode == 0:
            return {"ok": True, "out": r.stdout}
        return {"ok": False, "error": (r.stderr or r.stdout).strip()[:1000] or f"alc exited {r.returncode}"}

    def _log(self, role: str, text: str, session: str) -> None:
        text = (text or "").strip()
        cwd = os.getcwd()
        for i in range(0, len(text), _TEXT_LIMIT):
            r = self._run(["log", "--bank", self._bank, "--role", role, "--text", "-", "--session", session, "--cwd", cwd],
                          stdin=text[i:i + _TEXT_LIMIT], timeout=_WRITE_TIMEOUT)
            if not r["ok"]:
                logger.debug("ALC log failed: %s", r["error"])

    def _in_background(self, fn, name: str) -> None:
        with self._lock:
            prev = self._sync_thread
            if prev and prev.is_alive():
                prev.join(timeout=_WRITE_TIMEOUT)
            t = spawn_context_thread(fn, name=name)
            self._sync_thread = t
            t.start()

    def _session(self, session_id: str = "") -> str:
        return f"hermes:{session_id or self._session_id or 'unknown'}"[:200]

    # -- Lifecycle hooks ------------------------------------------------------

    def prefetch(self, query: str, *, session_id: str = "") -> str:
        self._last_count = -1
        if is_trivial_prompt(query):
            return ""
        args = ["auto-recall", "--bank", self._bank, "--session", self._session(session_id), "--cwd", os.getcwd(), "--max-chars", "0", "--prompt", query[:20000]]
        if self._budget:
            args += ["--budget", str(int(self._budget))]
        r = self._run(args)
        out = r.get("out", "").strip() if r["ok"] else ""
        if not r["ok"]:
            logger.debug("ALC recall failed: %s", r["error"])
        self._last_count = out.count("▶ ") if out else 0
        return out

    def recall_status(self) -> Optional[RecallStatus]:
        if self._last_count <= 0:
            return None
        return RecallStatus(provider_label="ALC", count=self._last_count)

    def sync_turn(self, user_content: str, assistant_content: str, *, session_id: str = "",
                  messages: Optional[list[dict[str, Any]]] = None, turn_author: Optional[dict[str, Any]] = None) -> None:
        if not self._writes:
            return
        session = self._session(session_id)

        def work():
            if isinstance(user_content, str) and user_content.strip():
                self._log("user", user_content, session)
            if isinstance(assistant_content, str) and assistant_content.strip():
                self._log("agent", assistant_content, session)

        self._in_background(work, "alc-sync")

    def on_memory_write(self, action: str, target: str, content: str, metadata: Optional[dict[str, Any]] = None) -> None:
        if not self._writes:
            return
        label = "user profile" if target == "user" else "agent memory"
        if action == "remove":
            text = f"[Hermes {label} removed] {(metadata or {}).get('previous_content') or content}"
        else:
            text = f"[Hermes {label} {action}] {content}"
        session = self._session((metadata or {}).get("session_id", ""))
        self._in_background(lambda: self._log("note", text, session), "alc-memwrite")

    def on_session_switch(self, new_session_id: str, *, parent_session_id: str = "", reset: bool = False,
                          rewound: bool = False, **kwargs) -> None:
        self._session_id = new_session_id or self._session_id

    def backup_paths(self) -> list[str]:
        return [os.environ.get("ALC_HOME") or str(Path.home() / ".agent-longterm-context")]

    def shutdown(self) -> None:
        t = self._sync_thread
        if t and t.is_alive():
            t.join(timeout=_WRITE_TIMEOUT)

    # -- Tools ----------------------------------------------------------------

    def get_tool_schemas(self) -> list[dict[str, Any]]:
        return TOOL_SCHEMAS

    def handle_tool_call(self, tool_name: str, args: dict[str, Any], **kwargs) -> str:
        args = args or {}
        if tool_name == "alc_recall":
            if not args.get("query"):
                return tool_error("query is required")
            cmd = ["recall", "--bank", self._bank, str(args["query"])]
            for qx in (args.get("queries") or []):
                cmd += ["--also", str(qx)]
            for sk in (args.get("skip_sessions") or []):
                cmd += ["--skip", str(sk)]
            if args.get("budget"):
                cmd += ["--budget", str(int(args["budget"]))]
            for k in ("since", "until"):
                if args.get(k):
                    cmd += [f"--{k}", str(args[k])]
            r = self._run(cmd)
        elif tool_name == "alc_read":
            ids = [str(int(i)) for i in (args.get("ids") or [])]
            if not ids:
                return tool_error("ids is required")
            r = self._run(["read", "--bank", self._bank, *ids, "--around", str(int(args.get("around", 2)))])
        elif tool_name == "alc_remember":
            if not self._writes:
                return tool_error("memory writes are off in this agent context")
            op_name = str(args.get("op") or "ADD").upper()
            op: dict[str, Any] = {"op": op_name}
            if op_name == "ADD":
                missing = [k for k in ("kind", "subject", "body", "certainty") if not args.get(k)]
                if missing:
                    return tool_error(f"missing: {', '.join(missing)}")
                for k in ("kind", "subject", "body", "certainty", "reason"):
                    if args.get(k) is not None:
                        op[k] = args[k]
            elif op_name == "UPDATE":
                if not args.get("id") or not args.get("certainty"):
                    return tool_error("UPDATE requires id and certainty")
                op["id"] = int(args["id"])
                for k in ("kind", "subject", "body", "certainty", "reason"):
                    if args.get(k) is not None:
                        op[k] = args[k]
            elif op_name == "CONFIRM":
                if not args.get("id"):
                    return tool_error("CONFIRM requires id")
                op["id"] = int(args["id"])
                if args.get("reason"):
                    op["reason"] = args["reason"]
            elif op_name == "REJECT":
                if not args.get("id") or not args.get("reason"):
                    return tool_error("REJECT requires id and reason")
                op["id"] = int(args["id"])
                op["reason"] = args["reason"]
            else:
                return tool_error(f"Unknown op: {op_name}")
            cmd = ["apply", "--bank", self._bank, "--ops", json.dumps([op], ensure_ascii=False)]
            if args.get("evidence"):
                cmd += ["--event-role", "user", "--event-text", str(args["evidence"])[:_TEXT_LIMIT]]
            r = self._run(cmd, timeout=_WRITE_TIMEOUT)
        elif tool_name == "alc_state":
            cmd = ["state", "--bank", self._bank]
            if args.get("budget"):
                cmd += ["--budget", str(int(args["budget"]))]
            r = self._run(cmd)
        else:
            return tool_error(f"Unknown tool: {tool_name}")
        if not r["ok"]:
            return tool_error(r["error"])
        out = r["out"].strip()
        return json.dumps({"result": out if len(out) <= 30000 else out[:30000] + "\n[... truncated]"}, ensure_ascii=False)


def register(ctx) -> None:
    """Register ALC as a memory provider plugin."""
    ctx.register_memory_provider(ALCMemoryProvider())
