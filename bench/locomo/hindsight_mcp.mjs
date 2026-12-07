// Minimal stdio MCP server that gives the model Hindsight's retrieval as a tool, for the LoCoMo `hindsight`
// condition. One tool, hindsight_recall(query): POST /memories/recall on the bank, returns the facts with dates.
// Usage (as an MCP server): node hindsight_mcp.mjs --bank locomo-conv-26 [--api http://127.0.0.1:8888] [--max-tokens 4096]
import readline from 'node:readline';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { bank: { type: 'string' }, api: { type: 'string', default: 'http://127.0.0.1:8888' }, 'max-tokens': { type: 'string', default: '4096' } } });
const TOOL = {
  name: 'hindsight_recall',
  description: 'Search long-term memory (facts extracted from the past conversations). Returns matching facts with their dates. Use short keyword queries; search again with other words if needed.',
  inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'what to look for' } }, required: ['query'] },
};

async function recall(query) {
  const r = await fetch(`${opt.api}/v1/default/banks/${encodeURIComponent(opt.bank)}/memories/recall`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, max_tokens: Number(opt['max-tokens']), budget: 'mid' }),
  });
  if (!r.ok) return `recall failed: ${r.status}`;
  const j = await r.json();
  const rows = (j.results ?? []).map((x) => {
    const when = x.occurred_start ?? x.mentioned_at ?? '';
    return `- ${when ? `[${String(when).slice(0, 10)}] ` : ''}${(x.text ?? '').replace(/\s+/g, ' ').trim()}`;
  });
  return rows.length ? rows.join('\n') : 'no matching memory';
}

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notifications
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'hindsight-bench', version: '0.1.0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [TOOL] } });
  if (m.method === 'tools/call') {
    const text = m.params?.name === TOOL.name ? await recall(String(m.params?.arguments?.query ?? '')) : `unknown tool ${m.params?.name}`;
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } });
  }
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
});
