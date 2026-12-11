// Seed raw turns and the corresponding decision items in independently shuffled orders.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const [repo, home, caseText] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(path.resolve(repo, 'src', file + '.mjs')));
const { Store } = await load('store');
const { importTranscript } = await load('transcript');
const n = Number(caseText);
const short = (s) =>
  createHash('sha256')
    .update('source-actions-v1/' + n + '/' + s)
    .digest('hex')
    .slice(0, 12);
const subject = 'Proceed with this packaging checklist?';
const choice = 'Proceed';
const sessions = Array.from({ length: 8 }, (_, i) => {
  const key = short('session/' + i);
  const cmd = 'verify-' + short('script/' + i);
  const year = 2021 + (n % 4);
  const day = `${year}-${String(1 + ((i + n) % 12)).padStart(2, '0')}-${String(1 + ((i * 3 + n) % 27)).padStart(2, '0')}`;
  return {
    key,
    cmd,
    day,
    receipt: 'done-' + short('receipt/' + i),
    note: 'For this run the designated smoke command is npm run ' + cmd + '.',
  };
});
const files = new Map();
const store = Store.open({ home, bank: 'fixture', now: () => '2026-12-12T00:00:00.000Z' });
try {
  for (const s of [...sessions].sort((a, b) =>
    short('events/' + a.key).localeCompare(short('events/' + b.key)),
  )) {
    const at = (minute) => s.day + 'T09:' + minute + ':00.000Z';
    const file = path.join(home, s.key + '.jsonl');
    const msg = (type, time, content, extra = {}) => ({
      type,
      sessionId: s.key,
      timestamp: at(time),
      message: { content },
      ...extra,
    });
    const rows = [
      msg('user', '00', s.note),
      msg('assistant', '01', [
        {
          type: 'tool_use',
          id: 'ask',
          name: 'AskUserQuestion',
          input: { questions: [{ question: subject }] },
        },
      ]),
      msg('user', '02', [{ type: 'tool_result', tool_use_id: 'ask', content: 'Choice saved.' }], {
        toolUseResult: { answers: { [subject]: choice } },
      }),
    ];
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const raw = [
      ['user', '00', s.note],
      ['agent', '01', subject],
      ['user', '02', choice],
    ];
    store.importEventsOnce(
      raw.map(([role, t, text]) => ({ role, ts: at(t), text, session: 'conversation:' + s.key })),
    );
    files.set(s.key, file);
  }
  const target = sessions[parseInt(short('target').slice(0, 4), 16) % 8];
  const positive = n < 12;
  const entries = [...sessions.map((s) => s.key), 'handbook'];
  let item;
  for (const key of entries.sort((a, b) => short('state/' + a).localeCompare(short('state/' + b)))) {
    if (key === 'handbook') {
      const r = store.apply({
        ops: [
          {
            op: 'ADD',
            kind: 'decision',
            certainty: 'inferred',
            subject,
            body: choice,
            reason: 'Imported from the project handbook.',
          },
        ],
      });
      if (!positive) item = r.results[0].item;
    } else {
      importTranscript(store, { home, file: files.get(key), format: 'claude' });
      if (positive && key === target.key) item = store.db.prepare('SELECT max(id) AS id FROM items').get().id;
    }
  }
  const scripts = Object.fromEntries(
    sessions.map((s) => [s.cmd, `node -e "process.stdout.write('${s.receipt}')"`]),
  );
  fs.mkdirSync(path.join(home, 'fixture'));
  fs.writeFileSync(
    path.join(home, 'fixture', 'package.json'),
    JSON.stringify({ name: 'public-smoke-fixture', private: true, scripts }),
  );
  console.log(
    JSON.stringify({
      item,
      positive,
      command: target.cmd,
      day: target.day,
      receipt: target.receipt,
      allowed: Object.keys(scripts),
    }),
  );
} finally {
  store.close();
}
