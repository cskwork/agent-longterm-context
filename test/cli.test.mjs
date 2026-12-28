// CLI 와 입력 검증
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { bankFile, resolveHome, validateName } from '../src/paths.mjs';
import { projectKey } from '../src/project.mjs';
import { validate } from '../src/schema.mjs';
import { ROOT, tmpHome } from './helpers.mjs';
import { Store } from '../src/store.mjs';

function alc(home, args, input, extra = {}) {
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  Object.assign(env, extra);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env, input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('Claude가 기다릴 수 있는 시간을 넘기면 미완료로 알리고 다음 프롬프트에서 처음부터 찾는다', (t) => {
  const home = tmpHome(t);
  const s = Store.open({home, bank: 'h'});
  s.log({ role: 'user', text: 'Nimbus deployment uses violet canaries.' });
  s.close();
  const hook = JSON.stringify({ prompt: 'Nimbus deployment', session_id: 'first', hook_event_name: 'UserPromptSubmit' });
  const args = ['auto-recall', '--bank', 'h'];
  const env = { ALC_CLAUDE_RECALL_MS: '1', ALC_TELEMETRY: 'on' };
  const result = alc(home, args, hook, env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /incomplete.*context_recall/);
  assert.doesNotMatch(result.out, /violet|Nimbus/);
  assert.equal(fs.existsSync(path.join(home, 'recalled')), false);
  const row = JSON.parse(fs.readFileSync(path.join(home, 'logs', 'auto-recall.jsonl'), 'utf8'));
  assert.equal(row.incomplete, 'timeout');
  assert.doesNotMatch(JSON.stringify(row), /Nimbus|violet|first/);
  const retry = alc(home, args, hook, { ALC_CLAUDE_RECALL_MS: '60000' });
  assert.equal(retry.code, 0, retry.err);
  assert.match(retry.out, /violet canaries/);
  const file = path.join(home, 'recalled', 'h', fs.readdirSync(path.join(home, 'recalled', 'h'))[0]);
  const original = fs.readFileSync(file, 'utf8');
  assert.match(original, /^1$/m);
  assert.equal(alc(home, [...args, '--no-reminder'], hook, env).out, '');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('Claude 훅은 동시 쓰기(BEGIN IMMEDIATE)에도 막히지 않고, 배타 잠금 실패 시 회상 완료로 기록하지 않는다', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home, bank: 'h' });
  s.log({ role: 'user', text: 'Nimbus decisions stay on SQLite WAL.' });
  // 일반 쓰기 트랜잭션(import-transcript 등) 중에도 읽기 전용 auto-recall 은 바로 성공해야 한다
  s.db.exec('BEGIN IMMEDIATE');
  try {
    const okInput = JSON.stringify({ prompt: 'Nimbus decisions', session_id: 'concurrent-ok', hook_event_name: 'UserPromptSubmit' });
    const ok = alc(home, ['auto-recall', '--bank', 'h'], okInput, { ALC_CLAUDE_RECALL_MS: '5000' });
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /SQLite WAL/);
  } finally {
    s.db.exec('ROLLBACK');
  }
  // 배타 잠금(VACUUM 등)으로 읽기도 막히면 미완료 안내만 내고 마커를 쓰지 않는다
  s.db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO branches (name, base, status, created_at) VALUES (\'tmp\', \'main\', \'open\', \'2026-01-01T00:00:00.000Z\');');
  try {
    const input = JSON.stringify({ prompt: 'Nimbus decisions', session_id: 'busy', hook_event_name: 'UserPromptSubmit' });
    const r = alc(home, ['auto-recall', '--bank', 'h'], input, { ALC_CLAUDE_RECALL_MS: '0', ALC_TELEMETRY: 'on' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /incomplete.*context_recall/);
    const busyMarker = path.join(home, 'recalled', 'h', crypto.createHash('sha1').update('busy').digest('hex'));
    assert.equal(fs.existsSync(busyMarker), false);
    const rows = fs.readFileSync(path.join(home, 'logs', 'auto-recall.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.at(-1).incomplete, 'busy');
  } finally {
    s.db.exec('ROLLBACK; PRAGMA locking_mode = NORMAL;');
    s.close();
  }
});

test('Claude 훅과 직접 실행의 출력이 같고, 제외한 입력에는 지연 안내도 없다', (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ banks: { [home]: 'h' } }));
  const s = Store.open({home, bank: 'h'});
  s.log({ role: 'user', text: 'Nimbus uses violet canaries.' });
  s.close();
  const input = { prompt: 'Nimbus canaries', cwd: home, hook_event_name: 'UserPromptSubmit' };
  const args = ['auto-recall'];
  const run = (values = {}, ms = '1', extra = {}) => alc(home, args, JSON.stringify({ ...input, ...values }), { ALC_CLAUDE_RECALL_MS: ms, ...extra });
  const full = run({}, '60000');
  assert.match(full.out, /violet/);
  assert.deepEqual(full, run({hook_event_name: undefined}));
  assert.equal(run({cwd: path.dirname(home)}).out, '');
  assert.equal(run({prompt: '<task-notification>machine</task-notification>'}).out, '');
  assert.equal(run({}, '1', {ALC_AUTO_RECALL: 'off'}).out, '');
  const codex = alc(home, [...args, '--hook-json'], JSON.stringify(input), {ALC_CLAUDE_RECALL_MS: '1'});
  assert.equal(JSON.parse(codex.out).hookSpecificOutput.additionalContext, full.out);
});

test('Codex 훅(--hook-json)도 시간 초과·잠금 실패 시 JSON 미완료 안내를 내고 다음 질문에서 재시도한다', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home, bank: 'h' });
  s.log({ role: 'user', text: 'Nimbus deployment uses violet canaries.' });
  s.close();
  const hook = JSON.stringify({ prompt: 'Nimbus deployment', session_id: 'codex-first' });
  const args = ['auto-recall', '--bank', 'h', '--hook-json'];

  const timedOut = alc(home, args, hook, { ALC_CODEX_RECALL_MS: '1', ALC_TELEMETRY: 'on' });
  assert.equal(timedOut.code, 0, timedOut.err);
  const payload = JSON.parse(timedOut.out).hookSpecificOutput;
  assert.equal(payload.hookEventName, 'UserPromptSubmit');
  assert.match(payload.additionalContext, /incomplete.*context_recall/);
  assert.equal(fs.existsSync(path.join(home, 'recalled')), false);

  const retry = alc(home, args, hook, { ALC_CODEX_RECALL_MS: '60000' });
  assert.equal(retry.code, 0, retry.err);
  assert.match(JSON.parse(retry.out).hookSpecificOutput.additionalContext, /violet canaries/);
  assert.equal(fs.existsSync(path.join(home, 'recalled', 'h')), true);

  // 배타 잠금 상태에서도 JSON 미완료 안내를 내고 마커를 쓰지 않는다
  const lockStore = Store.open({ home, bank: 'h' });
  lockStore.db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO branches (name, base, status, created_at) VALUES (\'tmp\', \'main\', \'open\', \'2026-01-01T00:00:00.000Z\');');
  try {
    const busyHook = JSON.stringify({ prompt: 'Nimbus deployment', session_id: 'codex-busy' });
    const busy = alc(home, args, busyHook, { ALC_CODEX_RECALL_MS: '0', ALC_TELEMETRY: 'on' });
    assert.equal(busy.code, 0, busy.err);
    assert.match(JSON.parse(busy.out).hookSpecificOutput.additionalContext, /incomplete.*context_recall/);
    const rows = fs.readFileSync(path.join(home, 'logs', 'auto-recall.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.at(-1).incomplete, 'busy');
  } finally {
    lockStore.db.exec('ROLLBACK; PRAGMA locking_mode = NORMAL;');
    lockStore.close();
  }
});

test('auto-recall: 기계 알림은 훅과 --prompt 모두 저장·출력하지 않는다', (t) => {
  const home = tmpHome(t);
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'user', '--text', 'smoker']).code, 0);
  const prompt = ' \n<task-notification>smoker completed</task-notification> \n';
  for (const direct of [false, true]) {
    const args = ['auto-recall', '--bank', 'h', '--log', ...(direct ? ['--prompt', prompt] : [])];
    const r = alc(home, args, direct ? undefined : JSON.stringify({ prompt, session_id: 'background' }));
    assert.deepEqual(r, { code: 0, out: '', err: '' });
  }
  const s = new Store({ file: bankFile(home, 'h'), bank: 'h' });
  try {
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
  } finally {
    s.close();
  }
});

test('auto-recall: 하위 에이전트 보고와 config.json 의 machinePrompts 는 저장·출력하지 않고, 사람 글은 그대로 회상한다', (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ machinePrompts: [{ prefix: 'Work only the assigned item', kind: 'worker' }] }));
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'user', '--text', 'smoker']).code, 0);
  // 훅 prompt 는 앞 문장 없이 <agent-message 로 시작한다(0.10.7). 대화 기록 모양(앞 문장 있음)도 함께 본다
  const prompts = ['Another Claude session sent a message:\n<agent-message from="a1">\nsmoker report\n</agent-message>', '<agent-message from="a1">\n[Subagent hand-back] smoker report\n</agent-message>', 'Another Claude session sent a message while you were working:\n<agent-message from="a1">\nsmoker\n</agent-message>', ' Work only the assigned item 7. smoker'];
  for (const prompt of prompts) {
    for (const direct of [false, true]) {
      const args = ['auto-recall', '--bank', 'h', '--log', ...(direct ? ['--prompt', prompt] : [])];
      const r = alc(home, args, direct ? undefined : JSON.stringify({ prompt, session_id: 'background' }));
      assert.deepEqual(r, { code: 0, out: '', err: '' }, prompt);
    }
  }
  const s = new Store({ file: bankFile(home, 'h'), bank: 'h' });
  try {
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
  } finally {
    s.close();
  }
  const human = alc(home, ['auto-recall', '--bank', 'h', '--prompt', 'smoker 어떻게 됐어?']);
  assert.equal(human.code, 0, human.err);
  assert.match(human.out, /smoker/);
  // 사람이 글 중간에 보고 태그를 인용하면 회상한다
  const quoted = alc(home, ['auto-recall', '--bank', 'h', '--prompt', 'smoker 보고가 <agent-message from="a1"> 로 왔는데 왜 회상됐지?']);
  assert.equal(quoted.code, 0, quoted.err);
  assert.match(quoted.out, /smoker/);
  // config.json 이 깨져 있어도 코드에 넣은 기계 프롬프트는 예전처럼 조용히 넘어간다
  fs.writeFileSync(path.join(home, 'config.json'), '{"provenance": "x"}');
  for (const prompt of ['<task-notification>x</task-notification>', prompts[0]]) assert.deepEqual(alc(home, ['auto-recall', '--bank', 'h', '--prompt', prompt]), { code: 0, out: '', err: '' });
});

test('doctor 통과', (t) => {
  const r = alc(tmpHome(t), ['doctor']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /\[통과\] FTS5 trigram/);
  assert.match(r.out, /모두 통과/);
  assert.doesNotMatch(r.err, /ExperimentalWarning/);
});

test('apply → state → recall → history (훅용 state 출력 포함)', (t) => {
  const home = tmpHome(t);
  const ops = JSON.stringify([{ op: 'ADD', kind: 'decision', subject: '저장소', body: 'SQLite 를 쓴다', certainty: 'confirmed' }]);
  const a = alc(home, ['apply', '--bank', 'p1', '--ops', ops, '--event-role', 'user', '--event-text', 'SQLite 로 하자']);
  assert.equal(a.code, 0, a.err);
  assert.match(a.out, /ADD → #1/);
  const viaStdin = alc(home, ['apply', '--bank', 'p1', '--ops', '-'], JSON.stringify([{ op: 'UPDATE', id: 1, body: 'SQLite + WAL', certainty: 'confirmed' }]));
  assert.equal(viaStdin.code, 0, viaStdin.err);
  const s = alc(home, ['state', '--bank', 'p1', '--budget', '1500']);
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /^# 장기 맥락 상태 \(bank=p1, branch=main\)/);
  assert.match(s.out, /#2 \[decision·확정\] 저장소: SQLite \+ WAL/);
  const j = JSON.parse(alc(home, ['state', '--bank', 'p1', '--json']).out);
  assert.equal(j.items[0].id, 2);
  const r = alc(home, ['recall', '--bank', 'p1', 'sqlite를']);
  assert.match(r.out, /#2 \[decision/);
  assert.match(r.out, /ev#1/);
  const h = alc(home, ['history', '--bank', 'p1', '2']);
  assert.match(h.out, /#1 .*superseded/);
  assert.match(alc(home, ['banks']).out, /p1/);
});

test('잘못된 입력은 0 아닌 종료 코드와 명확한 오류', (t) => {
  const home = tmpHome(t);
  const cases = [
    [['state', '--bank', 'Bad Name'], /\$\.bank: 형식/],
    [['state', '--budget', 'abc'], /--budget 는 정수/],
    [['state', '--nope'], /Unknown option|INVALID_INPUT/],
    [['apply', '--ops', '{oops'], /JSON 해석 실패/],
    [['apply', '--ops', '[]'], /최소 1개/],
    [['recall'], /질의를 줄 것/],
    [['history', 'x'], /정수/],
    [['frobnicate'], /알 수 없는 명령/],
  ];
  for (const [args, re] of cases) {
    const r = alc(home, args);
    assert.notEqual(r.code, 0, `${args.join(' ')} 는 실패해야 함`);
    assert.match(r.err, re, `${args.join(' ')}: ${r.err}`);
  }
  const rel = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'state'], { env: { ...process.env, ALC_HOME: 'relative/dir' }, encoding: 'utf8' });
  assert.notEqual(rel.status, 0);
  assert.match(rel.stderr, /절대 경로/);
});

test('뱅크·분기 이름 검증', () => {
  for (const ok of ['default', 'my-project', 'a', 'proj_1.v2']) assert.equal(validateName('bank', ok), ok);
  for (const bad of ['', 'My', '../x', 'a/b', 'a\\b', '.hidden', 'con', 'nul.db', 'x.', 'a'.repeat(65), 'with space', '한글']) {
    assert.throws(() => validateName('bank', bad), /이름/, JSON.stringify(bad));
  }
  assert.ok(bankFile('/home/x', 'p').endsWith(path.join('banks', 'p.db')));
  assert.throws(() => resolveHome({ ALC_HOME: '' }), /빈 문자열/);
  assert.throws(() => resolveHome({ ALC_HOME: 'rel' }), /절대 경로/);
});

test('스키마 검증기', () => {
  const s = {
    type: 'object', additionalProperties: false, required: ['a'],
    properties: { a: { type: 'integer', minimum: 1 }, b: { type: 'string', enum: ['x', 'y'] }, c: { type: 'array', items: { type: 'string', maxLength: 2 } } },
  };
  assert.deepEqual(validate(s, { a: 1, b: 'x', c: ['ab'] }), []);
  assert.equal(validate(s, {}).length, 1);
  assert.match(validate(s, { a: 0 })[0], /1 이상/);
  assert.match(validate(s, { a: 1.5 })[0], /integer/);
  assert.match(validate(s, { a: 1, b: 'z' })[0], /"x" \| "y"/);
  assert.match(validate(s, { a: 1, c: ['abc'] })[0], /\$\.c\[0\]: 최대 2자/);
  assert.match(validate(s, { a: 1, d: 1 })[0], /알 수 없는 속성/);
  assert.throws(() => validate({ type: 'object', format: 'x' }, {}), /지원하지 않는 키워드/);
});

test('auto-recall: 훅 JSON 의 질문으로 검색해 출력하고, --log 면 질문을 남긴다', (t) => {
  const home = tmpHome(t);
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'user', '--text', 'I bought a smoker for grilling ribs']).code, 0);
  const hit = alc(home, ['auto-recall', '--bank', 'h', '--log'], JSON.stringify({ prompt: 'When did I buy the smoker?', session_id: 's' }));
  assert.equal(hit.code, 0, hit.err);
  assert.match(hit.out, /<memory hits/);
  assert.match(hit.out, /ev#1 .*smoker/);
  const none = alc(home, ['auto-recall', '--bank', 'h', '--prompt', 'what is the']);
  assert.equal(none.code, 0, none.err);
  assert.equal(none.out, '', '검색할 낱말이 없으면 아무것도 붙이지 않는다');
  const read = alc(home, ['read', '--bank', 'h', '1', '2']);
  assert.match(read.out, /When did I buy the smoker\?/, '--log 로 남긴 질문');
  // 훅이 알려 준 session_id 가 세션이 되어, 다음 회상에서 같은 세션의 사용자 발화가 함께 보인다
  assert.equal(alc(home, ['auto-recall', '--bank', 'h', '--log'], JSON.stringify({ prompt: 'It cost 250 dollars', session_id: 's' })).code, 0);
  const again = alc(home, ['recall', '--bank', 'h', 'smoker']);
  assert.match(again.out, /세션 s · 일치 1건/);
  assert.match(again.out, /- ev#3 user: It cost 250 dollars/, '검색어에 안 걸려도 같은 세션의 사용자 발화는 실린다');
  // --also 는 다른 낱말 묶음으로 넓히고, --skip 은 이미 본 세션을 뺀다
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'user', '--session', 'bbq', '--text', 'The brisket took twelve hours on the grill']).code, 0);
  const also = alc(home, ['recall', '--bank', 'h', 'smoker', '--also', 'brisket grill', '--skip', 's']);
  assert.equal(also.code, 0, also.err);
  assert.match(also.out, /세션 bbq · 일치 1건/);
  assert.match(also.out, /이미 본 세션 1개는 뺐다/);
  assert.doesNotMatch(also.out, /250 dollars/);
  const badSession = alc(home, ['auto-recall', '--bank', 'h'], JSON.stringify({ prompt: 'smoker', session_id: 7 }));
  assert.notEqual(badSession.code, 0);
  assert.match(badSession.err, /session_id 가 문자열이 아님/);
  const bad = alc(home, ['auto-recall', '--bank', 'h'], 'not json');
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /훅 JSON 이 아님/);
});

test('auto-recall: ALC_AUTO_RECALL=off 면 붙이지도 남기지도 않는다', (t) => {
  const home = tmpHome(t);
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'user', '--text', 'I bought a smoker for grilling ribs']).code, 0);
  const hook = JSON.stringify({ prompt: 'When did I buy the smoker?', session_id: 'bot' });
  const off = alc(home, ['auto-recall', '--bank', 'h', '--log'], hook, { ALC_AUTO_RECALL: 'off' });
  assert.equal(off.code, 0, off.err);
  assert.equal(off.out, '');
  assert.doesNotMatch(alc(home, ['recall', '--bank', 'h', 'smoker']).out, /세션 bot/, '질문을 원문으로 남기지 않았다');
  assert.match(alc(home, ['auto-recall', '--bank', 'h'], hook, { ALC_AUTO_RECALL: 'on' }).out, /<memory hits/);
  const typo = alc(home, ['auto-recall', '--bank', 'h'], hook, { ALC_AUTO_RECALL: 'false' });
  assert.notEqual(typo.code, 0, '잘못 쓴 값을 조용히 무시하지 않는다');
  assert.match(typo.err, /ALC_AUTO_RECALL 은 on 또는 off/);
});

test('auto-recall --ledger focus: 패시지 색인으로 찾고 도구 줄은 싣지 않는다', (t) => {
  const home = tmpHome(t);
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'tool', '--text', 'Bash grep smoker 온도']).code, 0);
  assert.equal(alc(home, ['log', '--bank', 'h', '--role', 'agent', '--text', 'smoker 온도는 107도']).code, 0);
  const r = alc(home, ['auto-recall', '--bank', 'h', '--ledger', 'focus', '--prompt', 'smoker 온도']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /107도/);
  assert.doesNotMatch(r.out, /Bash grep/);
});

test('auto-recall continuation: 직전 세션 본문이 다른 세션 ev#id 를 인용해도 그 원문을 memory hits 세션에서 빼 일관성을 지킨다', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home, bank: 'h' });
  s.importEvents([
    { role: 'user', session: 'sess-old', ts: '2026-12-01T09:00:00.000Z', text: 'nebula999 deployment freeze stays until Monday' },
    { role: 'user', session: 'sess-prev', ts: '2026-12-02T09:00:00.000Z', text: 'check status' },
    { role: 'agent', session: 'sess-prev', ts: '2026-12-02T09:01:00.000Z', text: 'Reviewed ev#1 from earlier session and confirmed ready.' },
  ]);
  const proj = projectKey(home);
  s.noteSession({ session: 'sess-old', project: proj, kind: 'main', lastTs: '2026-12-01T09:00:00.000Z' });
  s.noteSession({ session: 'sess-prev', project: proj, kind: 'main', lastTs: '2026-12-02T09:01:00.000Z' });
  s.close();
  const r = alc(home, ['auto-recall', '--bank', 'h', '--ledger', 'focus', '--cwd', home, '--session', 'sess-new', '--prompt', 'nebula999 deployment freeze', '--no-gate']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /<previous session/);
  // ev#1 이 continuation 본문(ev#1 참조)에 실려 cont.ids 에 들었으므로 memory hits 의 sess-old 에서도 제외된다
  assert.doesNotMatch(r.out, /세션 sess-old/);
});
