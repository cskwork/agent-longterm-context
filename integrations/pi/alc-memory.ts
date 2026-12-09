// agent-longterm-context (ALC) long-term memory for Pi.
// - before_agent_start: `alc auto-recall` with the prompt; matches are added as a hidden message
//   (once per session when recall.firstPromptOnly is on in <ALC_HOME>/config.json).
// - agent_end: the user prompt and the assistant text of the run are stored with `alc log` (session pi:<id>).
// The bank comes from <ALC_HOME>/config.json (folder mapping), the same as the Claude Code and Codex hooks.
// Set ALC_AUTO_RECALL=off to turn both off. Override the checkout with ALC_REPO.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const REPO = process.env.ALC_REPO || join(homedir(), ".agents", "tools", "agent-longterm-context");
const CLI = join(REPO, "bin", "alc.mjs");
const TEXT_LIMIT = 20000;

function alc(args: string[], cwd: string, input?: string, timeout = 10000): Promise<string> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { cwd, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? "" : String(stdout));
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p: any) => p && p.type === "text" && typeof p.text === "string")
    .map((p: any) => p.text)
    .join("\n");
}

export default function (pi: ExtensionAPI) {
  if (!existsSync(CLI)) {
    pi.on("session_start", (_event, ctx) => ctx.ui.notify(`ALC memory is off: ${CLI} not found`, "warning"));
    return;
  }
  const off = () => process.env.ALC_AUTO_RECALL === "off";

  pi.on("before_agent_start", async (event: any, ctx) => {
    if (off() || event.messageType !== "user" || typeof event.prompt !== "string" || !event.prompt.trim()) return;
    const session = `pi:${ctx.sessionManager.getSessionId()}`;
    const out = (await alc(["auto-recall", "--session", session, "--cwd", ctx.cwd, "--max-chars", "0", "--prompt", event.prompt.slice(0, TEXT_LIMIT)], ctx.cwd)).trim();
    if (!out) return;
    return { message: { customType: "alc-memory", content: out, display: false } };
  });

  pi.on("agent_end", async (event, ctx) => {
    if (off()) return;
    const session = `pi:${ctx.sessionManager.getSessionId()}`;
    for (const m of event.messages as any[]) {
      const role = m?.role === "user" ? "user" : m?.role === "assistant" ? "agent" : null;
      const text = role ? textOf(m.content).trim() : "";
      for (let i = 0; i < text.length; i += TEXT_LIMIT) {
        await alc(["log", "--role", role as string, "--text", "-", "--session", session, "--cwd", ctx.cwd], ctx.cwd, text.slice(i, i + TEXT_LIMIT), 30000);
      }
    }
  });
}
