// Optional live readers for public exported prompts. Scoring and frozen prediction replay are offline.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseLines, sha256 } from './core.mjs';

const { values: opt } = parseArgs({
  options: {
    provider: { type: 'string' },
    model: { type: 'string' },
    input: { type: 'string' },
    out: { type: 'string' },
    url: { type: 'string' },
  },
});
if (!opt.model || !opt.input || !opt.out || !['claude', 'openai-compatible'].includes(opt.provider))
  throw Error(
    'Use --provider claude|openai-compatible --model NAME --input prompts.jsonl --out predictions.jsonl',
  );
if (opt.provider === 'openai-compatible' && !opt.url)
  throw Error('Supply --url pointing to a chat/completions endpoint');
const prompts = parseLines(fs.readFileSync(opt.input, 'utf8'));
if (new Set(prompts.map((p) => p.id)).size !== prompts.length) throw Error('Duplicate input ID');
for (const p of prompts)
  if (p.inputHash !== sha256(p.system + '\0' + p.prompt)) throw Error('Input digest mismatch');
const existing = fs.existsSync(opt.out) ? parseLines(fs.readFileSync(opt.out, 'utf8')) : [];
const prior = new Map(existing.map((r) => [r.id, r]));
if (
  prior.size !== existing.length ||
  existing.some(
    (r) =>
      r.model !== opt.model ||
      r.provider !== opt.provider ||
      !prompts.some((p) => p.id === r.id && p.inputHash === r.inputHash),
  )
)
  throw Error('Output belongs to another run');
const queue = prompts.filter((p) => !prior.has(p.id));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-public-reader-'));

async function claude(p) {
  const args = [
    '-p',
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--max-turns',
    '1',
    '--output-format',
    'json',
    '--model',
    opt.model,
    '--system-prompt',
    p.system,
  ];
  const proc = spawn('claude', args, {
    cwd,
    env: { ...process.env, ALC_AUTO_RECALL: 'off' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let body = '';
  proc.stdout.setEncoding('utf8').on('data', (chunk) => {
    body += chunk;
  });
  const done = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', resolve);
  });
  const timer = setTimeout(() => proc.kill(), 125000);
  proc.stdin.on('error', () => {});
  proc.stdin.end(p.prompt);
  try {
    const code = await done;
    if (code !== 0) throw Error('CLI failed');
    const r = JSON.parse(body);
    if (r.is_error || r.subtype !== 'success' || typeof r.result !== 'string')
      throw Error('Incomplete response');
    return { text: r.result, served: Object.keys(r.modelUsage ?? {}).join(',') || opt.model };
  } finally {
    clearTimeout(timer);
  }
}

async function compatible(p) {
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.EVAL_API_KEY) headers.Authorization = 'Bearer ' + process.env.EVAL_API_KEY;
  const response = await fetch(opt.url, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({
      model: opt.model,
      temperature: 0,
      seed: 1848,
      max_tokens: 256,
      messages: [
        { role: 'system', content: p.system },
        { role: 'user', content: p.prompt },
      ],
    }),
  });
  if (!response.ok) throw Error('Reader HTTP ' + response.status);
  const body = await response.json();
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || body.choices[0].finish_reason !== 'stop')
    throw Error('Incomplete response');
  return { text, served: body.model ?? opt.model };
}

async function worker() {
  while (queue.length) {
    const p = queue.shift();
    const row = { id: p.id, inputHash: p.inputHash, model: opt.model, provider: opt.provider };
    try {
      const r = await (opt.provider === 'claude' ? claude(p) : compatible(p));
      row.served = r.served;
      row.raw = r.text;
      try {
        row.answer = JSON.parse(r.text.trim());
        row.status = 'completed';
      } catch {
        row.status = 'malformed';
      }
    } catch {
      row.status = 'reader_error';
    }
    fs.appendFileSync(opt.out, JSON.stringify(row) + '\n');
  }
}
try {
  await Promise.all(Array.from({ length: opt.provider === 'claude' ? 3 : 1 }, worker));
  console.log(`${prompts.length} public prompts accounted for in ${opt.out}`);
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
