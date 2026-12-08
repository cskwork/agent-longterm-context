import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mcpServer = fileURLToPath(new URL('../../src/mcp.mjs', import.meta.url));
const memoryTools = ['context_recall', 'context_read'];

function codexBinary() {
  if (process.env.ALC_BENCH_CODEX_BIN) return process.env.ALC_BENCH_CODEX_BIN;
  if (process.platform !== 'win32') return 'codex';
  const arch = process.arch;
  const target = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const packageDir = path.join(dir, 'node_modules', '@openai', 'codex');
    const native = path.join(target, 'bin', 'codex.exe');
    for (const file of [
      path.join(dir, 'codex.exe'),
      path.join(packageDir, 'node_modules', '@openai', `codex-win32-${arch}`, 'vendor', native),
      path.join(packageDir, 'vendor', native),
    ]) {
      if (fs.existsSync(file)) return file;
    }
  }
  throw new Error('Codex executable not found. Set ALC_BENCH_CODEX_BIN to the native codex.exe path.');
}

function callError(message) {
  let code = 'CLI';
  if (/usage.limit|insufficient.quota|out of credits|quota.exceeded|quota has been exceeded|credit balance/i.test(message)) code = 'QUOTA';
  else if (/unauthorized|authentication|not logged in|sign in|401\b/i.test(message)) code = 'AUTH';
  else if (/rate.limit|429\b|overloaded|timed out|temporarily unavailable|connection reset/i.test(message)) code = 'TEMPORARY';
  return Object.assign(new Error(message.slice(0, 1200)), { code });
}

export async function runCodex({ model, effort, prompt, memory, signal }) {
  const executable = codexBinary();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-reader-'));
  try {
    const args = ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--skip-git-repo-check', '--sandbox', 'read-only', '--json', '--color', 'never',
      '--model', model, '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
      '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
      '-c', 'skills.include_instructions=false', '-c', 'include_apps_instructions=false',
      '--enable', 'skip_host_skill_discovery'];
    for (const feature of ['shell_tool', 'view_image', 'image_generation', 'apps', 'plugins', 'memories',
      'hooks', 'multi_agent', 'multi_agent_v2', 'browser_use', 'computer_use', 'goals']) {
      args.push('--disable', feature);
    }
    if (memory) {
      args.push('-c', `mcp_servers.alc.command=${JSON.stringify(process.execPath)}`,
        '-c', `mcp_servers.alc.args=${JSON.stringify([mcpServer, '--bank', memory.bank ?? 'lme'])}`,
        '-c', `mcp_servers.alc.enabled_tools=${JSON.stringify(memoryTools)}`,
        '-c', `mcp_servers.alc.env.ALC_HOME=${JSON.stringify(path.resolve(memory.home))}`,
        '-c', `mcp_servers.alc.env.ALC_NOW=${JSON.stringify(memory.now)}`, '-c', 'mcp_servers.alc.env.ALC_TZ="UTC"',
        '-c', 'mcp_servers.alc.required=true');
    }
    args.push('-');
    return await new Promise((resolve, reject) => {
      const child = spawn(executable, args, { cwd, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-6000); });
      child.on('error', reject);
      child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') reject(error); });
      child.on('close', (code) => {
        try {
          const events = stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
          const finalTurn = events.findLast((e) => e.type === 'turn.completed');
          if (code !== 0 || !finalTurn) {
            const failure = events.findLast((e) => e.type === 'turn.failed' || e.type === 'error');
            throw callError(failure?.error?.message || failure?.message || stderr || `Codex exited with code ${code}`);
          }
          const completed = events.filter((e) => e.type === 'item.completed').map((e) => e.item);
          const unexpected = completed.find((item) => {
            if (item.type === 'mcp_tool_call') return !memory || item.server !== 'alc' || !memoryTools.includes(item.tool);
            return ['command_execution', 'file_change', 'web_search', 'collab_tool_call'].includes(item.type);
          });
          if (unexpected) throw new Error(`Unexpected tool in benchmark: ${unexpected.type} ${unexpected.tool ?? ''}`);
          const answer = completed.findLast((item) => item.type === 'agent_message')?.text?.trim();
          if (!answer) throw new Error('Codex completed without a final message');
          resolve({ text: answer, usage: finalTurn.usage, toolCalls: completed.filter((item) => item.type === 'mcp_tool_call').length });
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(prompt, 'utf8');
    });
  } finally {
    fs.rmdirSync(cwd);
  }
}
