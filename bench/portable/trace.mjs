import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fingerprint, now, order, sha256 } from './core.mjs';

function sessions(seed) {
  const key = (label) => sha256(seed + '/' + label).slice(0, 12);
  return Array.from({ length: 8 }, (_, i) => {
    const id = 'session-' + key('identity/' + i);
    const day = 1 + (Number.parseInt(key('time/' + i).slice(0, 6), 16) % 26);
    const date = '2025-10-' + String(day).padStart(2, '0');
    const at = (minute) => date + 'T14:' + String(minute).padStart(2, '0') + ':00.000Z';
    const msg = (type, minute, content, extra = {}) => ({
      type,
      sessionId: id,
      timestamp: at(minute),
      message: { content },
      ...extra,
    });
    const use = (minute, name, toolId, input) =>
      msg('assistant', minute, [{ type: 'tool_use', id: toolId, name, input }]);
    const result = (minute, toolId, content, extra = {}, isError = false) =>
      msg('user', minute, [{ type: 'tool_result', tool_use_id: toolId, content, is_error: isError }], extra);
    const choice = i % 2 ? '진행 ✓' : 'Proceed';
    const question = i % 2 ? '이 체크리스트를 승인할까요?' : 'Use this release checklist?';
    const plan = '# Release checklist\nPreserve the current workspace.';
    const denied = 'Keep the current layout ' + key('feedback/' + i);
    const incidental = 'suggested output ' + key('note/' + i);
    const rows = [
      msg('user', 0, choice),
      use(1, 'AskUserQuestion', 'choice', { questions: [{ question }] }),
      result(2, 'choice', 'Recorded the response.', { toolUseResult: { answers: { [question]: choice } } }),
      use(3, 'ExitPlanMode', 'plan', { plan }),
      result(4, 'plan', 'User has approved your plan.'),
      use(5, 'Write', 'write', {}),
      result(
        6,
        'write',
        "The user doesn't want to proceed with this tool use. The user said: " + denied,
        {},
        true,
      ),
      use(7, 'AskUserQuestion', 'cancel', { questions: [{ question: 'Unanswered question' }] }),
      result(8, 'cancel', 'Question cancelled.', {}, true),
      use(9, 'Read', 'quote', {}),
      result(10, 'quote', 'The log reports the user said: ' + incidental),
      use(11, 'AskUserQuestion', 'empty', { questions: [{ question: 'Empty selection' }] }),
      result(12, 'empty', 'No option was selected.'),
      msg('user', 13, choice),
    ];
    const supported = [
      { family: 'choice', subject: question, body: choice, text: choice, ts: at(2) },
      { family: 'plan', subject: 'Release checklist', body: plan, text: '계획 승인', ts: at(4) },
      { family: 'reject', subject: '도구 실행 제한 (Write)', body: denied, text: denied, ts: at(6) },
    ];
    const controls = [
      { family: 'cancelled', subject: 'Unanswered question', body: 'Question cancelled.' },
      { family: 'quoted-log', subject: '도구 실행 제한 (Read)', body: incidental },
      { family: 'empty', subject: 'Empty selection', body: 'No option was selected.' },
    ];
    return {
      id,
      rows,
      supported,
      controls,
      document: 'Untimed handbook note ' + key('doc/' + i),
      split: i % 2 === 0,
    };
  }).sort((a, b) => order(key(a.id), key(b.id)));
}

export function sourceVerdict(gold, actual) {
  if (!actual.length) return 'missing_source';
  if (actual.length > 1) return 'extra_sources';
  const [r] = actual;
  return r.role === 'user' && r.ts === gold.ts && r.session === gold.session && r.text === gold.text
    ? 'correct'
    : 'wrong_source';
}

async function wire(root, env, work) {
  const proc = spawn(process.execPath, [path.join(root, 'src', 'mcp.mjs'), '--bank', 'eval'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let errorText = '';
  proc.stderr.setEncoding('utf8').on('data', (chunk) => {
    errorText = (errorText + chunk).slice(-1000);
  });
  const ended = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', resolve);
  });
  const replies = readline.createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  const request = async (method, params) => {
    const id = ++seq;
    proc.stdin.write(JSON.stringify({ id, jsonrpc: '2.0', method, params }) + '\n');
    const timer = setTimeout(() => proc.kill(), 30000);
    try {
      const next = await replies.next();
      if (next.done) throw Error('MCP closed: ' + errorText);
      const reply = JSON.parse(next.value);
      assert.equal(reply.id, id);
      if (reply.error || reply.result?.isError) throw Error('MCP ' + method + ' failed');
      return reply.result;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'portable-eval', version: '1' },
    });
    return await work(
      async (name, args) => (await request('tools/call', { name, arguments: args })).content[0].text,
    );
  } finally {
    proc.stdin.end();
    await ended;
  }
}

export async function tracePanel(target, seed) {
  const cases = sessions(seed);
  // Exercise non-ASCII and special characters on every OS.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alc eval #기록-'));
  const env = {
    ...process.env,
    ALC_HOME: home,
    ALC_BANK: 'eval',
    ALC_AUTO_RECALL: 'on',
    ALC_NOW: now,
    ALC_TZ: 'UTC',
    ALC_TELEMETRY: 'off',
  };
  const cli = (...args) => {
    const r = spawnSync(
      process.execPath,
      [path.join(target.root, 'bin', 'alc.mjs'), ...args, '--bank', 'eval'],
      { env, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
    );
    if (r.error || r.status !== 0)
      throw Error('CLI ' + args[0] + ' failed: ' + (r.error?.message ?? r.stderr));
    return r.stdout;
  };
  const items = () => JSON.parse(cli('state', '--json')).items;
  const rows = [],
    unexpected = [];
  try {
    await wire(target.root, env, async (call) => {
      for (const c of cases) {
        const before = new Set(items().map((x) => x.id));
        const file = path.join(home, c.id + '.jsonl');
        const lines = c.rows.map((r) => JSON.stringify(r) + '\n');
        if (c.split) {
          fs.writeFileSync(file, lines.slice(0, 2).join(''));
          cli('import-transcript', '--file', file, '--format', 'claude');
        }
        fs.writeFileSync(file, lines.join(''));
        cli('import-transcript', '--file', file, '--format', 'claude');
        const fresh = items().filter((it) => !before.has(it.id));
        const seen = new Set();
        for (const expected of [...c.supported, ...c.controls]) {
          const positive = Object.hasOwn(expected, 'ts');
          const matched = fresh.filter((it) => it.subject === expected.subject && it.body === expected.body);
          matched.forEach((it) => seen.add(it.id));
          let verdict;
          let sources = [];
          if (!positive) verdict = matched.length ? 'false_confirmation' : 'correct_ignore';
          else if (!matched.length) verdict = 'missing_item';
          else if (matched.length !== 1) verdict = 'duplicate_item';
          else if (matched[0].certainty !== 'confirmed') verdict = 'wrong_certainty';
          else {
            const id = matched[0].id;
            const history = JSON.parse(cli('history', String(id), '--json'));
            const created = history.ops.find((o) => o.op === 'ADD' && o.item_id === id);
            assert(created, 'Missing creation operation');
            const visible = await call('context_history', { id, budget: 8000 });
            const eventIds = created.sources;
            if (eventIds.length) {
              sources = JSON.parse(cli('read', ...eventIds.map(String), '--around', '0', '--json'));
              for (const e of sources) {
                const original = await call('context_read', { ids: [e.id], around: 0, budget: 8000 });
                if (!original.includes(e.text) || !visible.includes('ev#' + e.id))
                  verdict = 'unreadable_source';
              }
            }
            verdict ??= sourceVerdict({ ...expected, session: 'conversation:' + c.id }, sources);
          }
          rows.push({
            id: c.id + '/' + expected.family,
            family: expected.family,
            positive,
            verdict,
            expected: positive
              ? fingerprint(['user', 'conversation:' + c.id, expected.ts, expected.text])
              : null,
            observed: sources.map((e) => fingerprint([e.role, e.session, e.ts, e.text])),
          });
        }
        for (const extra of fresh.filter((it) => !seen.has(it.id))) {
          unexpected.push({
            session: c.id,
            subject: extra.subject,
            body: extra.body,
            certainty: extra.certainty,
          });
        }
        const add = JSON.parse(
          cli(
            'apply',
            '--ops',
            JSON.stringify([
              {
                op: 'ADD',
                kind: 'decision',
                certainty: 'inferred',
                subject: c.document,
                body: 'Proceed',
                reason: 'Imported from the handbook.',
              },
            ]),
            '--json',
          ),
        );
        const history = JSON.parse(cli('history', String(add.results[0].item), '--json'));
        rows.push({
          id: c.id + '/document',
          family: 'document',
          positive: false,
          verdict: history.events.length ? 'wrong_source' : 'correct_ignore',
        });
      }
      const snapshot = () =>
        items()
          .map((i) => [i.id, i.subject, i.body, i.sources ?? []])
          .sort((a, b) => a[0] - b[0]);
      const previous = snapshot();
      for (const c of cases)
        cli('import-transcript', '--format', 'claude', '--file', path.join(home, c.id + '.jsonl'));
      assert.deepEqual(snapshot(), previous, 'Repeat import changed decisions or sources');
    });
    return { seed, inputHash: fingerprint(cases), rows, unexpected };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
