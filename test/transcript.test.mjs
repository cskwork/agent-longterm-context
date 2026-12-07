// 대화 기록 가져오기(import-transcript), 작업 폴더 → 뱅크 연결, 코딩용 회상 튜닝
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { bankFile } from '../src/paths.mjs';
import { Store } from '../src/store.mjs';
import { actionLine, cleanUserText, importTranscript, parseClaude, parseCodex } from '../src/transcript.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

const jsonl = (recs) => `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`;

const claudeLines = [
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '배포 브랜치가 뭐야?' } },
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:01Z', isMeta: true, message: { role: 'user', content: 'meta' } },
  { type: 'assistant', sessionId: 's1', timestamp: '2026-12-01T00:00:02Z', message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: '심사계는 aidt-stg 로 배포합니다.' }, { type: 'tool_use', name: 'Bash', input: { command: 'git log --oneline\nsecond line' } }] } },
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } },
  { type: 'assistant', sessionId: 's1', timestamp: '2026-12-01T00:00:04Z', isSidechain: true, message: { content: [{ type: 'text', text: '하위 에이전트 글' }] } },
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:05Z', message: { role: 'user', content: '<command-name>/model</command-name>\n<command-args>opus</command-args>' } },
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:06Z', message: { role: 'user', content: '<local-command-stdout>Set model</local-command-stdout>' } },
  { type: 'attachment', sessionId: 's1', timestamp: '2026-12-01T00:00:07Z', attachment: { type: 'queued_command', prompt: '작업 중에 보낸 질문', origin: { kind: 'human' }, timestamp: '2026-12-01T00:00:07Z' } },
  { type: 'attachment', sessionId: 's1', timestamp: '2026-12-01T00:00:08Z', attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', origin: { kind: 'task' } } },
  { type: 'user', sessionId: 's1', timestamp: '2026-12-01T00:00:09Z', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued...' } },
];

test('parseClaude: 사용자·에이전트 글과 도구 한 줄 요약만, 메타·하위 에이전트·도구 결과는 뺀다', () => {
  const { session, turns } = parseClaude(claudeLines);
  assert.equal(session, 's1');
  assert.deepEqual(turns.map((t) => [t.role, t.text]), [
    ['user', '배포 브랜치가 뭐야?'],
    ['agent', '심사계는 aidt-stg 로 배포합니다.'],
    ['tool', 'Bash git log --oneline'],
    ['user', '/model opus'],
    ['user', '작업 중에 보낸 질문'],
  ]);
});

test('parseCodex: 응답 항목만 읽고(완료 이벤트는 무시) 지시문 주입은 빼며, exec 코드에서 명령을 꺼낸다', () => {
  const recs = [
    { type: 'session_meta', timestamp: '2026-12-01T00:00:00Z', payload: { id: 'c1', cwd: '/p' } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\n...' }] } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:01Z', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'system' }] } },
    { type: 'event_msg', timestamp: '2026-12-01T00:00:02Z', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'CPU 줄여 줘' }] } } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:02Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'CPU 줄여 줘' }] } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:03Z', payload: { type: 'custom_tool_call', name: 'exec', input: 'await Promise.allSettled([tools.exec_command({cmd:"rg cpu src"}),tools.exec_command({cmd:"git status"})])' } },
    { type: 'event_msg', timestamp: '2026-12-01T00:00:03Z', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'rg cpu src'] } } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:04Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '재정렬 후보를 100으로 줄였습니다.' }] } },
  ];
  const { session, turns } = parseCodex(recs);
  assert.equal(session, 'c1');
  assert.deepEqual(turns.map((t) => [t.role, t.text]), [
    ['user', 'CPU 줄여 줘'],
    ['tool', 'exec rg cpu src (+1)'],
    ['agent', '재정렬 후보를 100으로 줄였습니다.'],
  ]);
});

test('cleanUserText·actionLine: 주입 블록 제거, 대상 100자 상한', () => {
  assert.equal(cleanUserText('<system-reminder>x</system-reminder>\n  질문  '), '질문');
  assert.equal(cleanUserText('<task-notification>done</task-notification>'), '');
  assert.equal(actionLine('Read', { file_path: 'a'.repeat(150) }), `Read ${'a'.repeat(100)}…`);
  assert.equal(actionLine('TodoWrite', { todos: [] }), 'TodoWrite');
});

/** 임시 home 과 그 안의 뱅크 저장소. 끝나면 저장소를 모두 닫은 뒤 폴더를 지운다(Windows 는 열린 파일을 못 지움) */
function bankHome(t) {
  const home = tmpHome();
  const stores = [];
  t.after(() => {
    for (const s of stores) s.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const open = (bank) => {
    const s = new Store({ file: bankFile(home, bank), bank });
    stores.push(s);
    return s;
  };
  return { home, open };
}

test('importTranscript: 새 줄만 넣고, 쓰는 중인 마지막 줄은 다음에 읽는다', (t) => {
  const { home, open } = bankHome(t);
  const file = path.join(home, 'session.jsonl');
  fs.writeFileSync(file, jsonl(claudeLines.slice(0, 3)));
  const store = open('p');
  assert.deepEqual(importTranscript(store, { home, file }), { added: 3, lines: 3, session: 'conversation:s1', skipped: 0 });
  // 다음 줄 하나와, 줄바꿈 없는 반쪽 줄
  fs.appendFileSync(file, `${JSON.stringify(claudeLines[5])}\n{"type":"user","sess`);
  assert.equal(importTranscript(store, { home, file }).added, 1);
  assert.equal(importTranscript(store, { home, file }).added, 0);
  const n = /** @type {any} */ (store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE session = 'conversation:s1'").get()).n;
  assert.equal(n, 4);
});

test('importTranscript: 이미 있는 원문만 건너뛰고 그 앞의 빠진 원문은 넣는다', (t) => {
  const { home, open } = bankHome(t);
  const file = path.join(home, 'session.jsonl');
  fs.writeFileSync(file, jsonl(claudeLines));
  const store = open('p');
  // 마지막 발화만 다른 경로로 먼저 들어간 경우
  store.importEvents([{ role: 'user', text: '작업 중에 보낸 질문', ts: '2026-12-01T00:00:07Z', session: 'conversation:s1' }]);
  const r = importTranscript(store, { home, file });
  assert.deepEqual([r.added, r.skipped], [4, 1]);
});

test('importTranscript: 진행 위치가 깨지거나 없어져도, 뱅크가 달라도 겹치지도 빠지지도 않는다', (t) => {
  const { home, open } = bankHome(t);
  const file = path.join(home, 'session.jsonl');
  fs.writeFileSync(file, jsonl(claudeLines));
  const a = open('a');
  const b = open('b');
  assert.equal(importTranscript(a, { home, file }).added, 5);
  // 다른 뱅크는 자기 진행 위치를 쓴다
  assert.equal(importTranscript(b, { home, file }).added, 5);
  // 진행 위치를 지우거나 깨뜨린 뒤 다시 가져와도 겹치지 않는다
  for (const f of fs.readdirSync(path.join(home, 'cursors'))) fs.writeFileSync(path.join(home, 'cursors', f), '{broken');
  assert.deepEqual(importTranscript(a, { home, file }), { added: 0, lines: 10, session: 'conversation:s1', skipped: 5 });
  const n = /** @type {any} */ (a.db.prepare('SELECT COUNT(*) AS n FROM events').get()).n;
  assert.equal(n, 5);
});

test('importTranscript: Codex 는 완료 이벤트가 다른 시각·모양으로 와도 한 번만 넣고, 이벤트 없는 발화·도구 호출도 남긴다', (t) => {
  const { home, open } = bankHome(t);
  const file = path.join(home, 'rollout.jsonl');
  const first = [
    { type: 'session_meta', timestamp: '2026-12-01T00:00:00Z', payload: { id: 'c2' } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '로그 확인해 줘' }] } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:02Z', payload: { type: 'custom_tool_call', name: 'exec', input: 'tools.exec_command({cmd:"tail app.log"})' } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:03Z', payload: { type: 'function_call', name: 'send_message', arguments: '{"target":"review","message":"검토"}' } },
  ];
  const second = [
    { type: 'event_msg', timestamp: '2026-12-01T00:00:04Z', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '로그 확인해 줘' }] } } },
    { type: 'event_msg', timestamp: '2026-12-01T00:00:05Z', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'tail app.log'] } } },
    { type: 'response_item', timestamp: '2026-12-01T00:00:06Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '이벤트 없이 남은 질문' }] } },
  ];
  const store = open('p');
  fs.writeFileSync(file, jsonl(first));
  importTranscript(store, { home, file });
  fs.appendFileSync(file, jsonl(second));
  importTranscript(store, { home, file });
  const rows = store.db.prepare('SELECT role, text FROM events ORDER BY id').all().map((r) => `${r.role}:${r.text}`);
  assert.deepEqual(rows, ['user:로그 확인해 줘', 'tool:exec tail app.log', 'tool:send_message', 'user:이벤트 없이 남은 질문']);
});

test('parseCodex: response_item 에 없는 사용자 이벤트와 질문 도구의 질문 제목은 남긴다', () => {
  const ts = '2026-12-01T00:00:01Z';
  const { turns } = parseCodex([
    { type: 'event_msg', timestamp: ts, payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Review the current code changes' }] } } },
    { type: 'response_item', timestamp: ts, payload: { type: 'function_call', name: 'request_user_input_async', arguments: '{"questions":[{"title":"테스트 단언을 고칠까요?","options":["예","아니요"]}]}' } },
  ]);
  assert.deepEqual(turns.map((t) => [t.role, t.text]), [['user', 'Review the current code changes'], ['tool', 'request_user_input_async 테스트 단언을 고칠까요?']]);
});

test('importTranscript: 같은 경로의 파일이 다른 내용으로 바뀌면 처음부터 다시 읽는다', (t) => {
  const { home, open } = bankHome(t);
  const file = path.join(home, 'session.jsonl');
  const store = open('p');
  fs.writeFileSync(file, jsonl(claudeLines.slice(0, 3)));
  assert.equal(importTranscript(store, { home, file }).added, 3);
  const other = claudeLines.slice(0, 3).map((r, i) => ({ ...r, sessionId: 's9', timestamp: `2026-12-02T00:00:0${i}Z` }));
  fs.writeFileSync(file, jsonl(other));
  assert.equal(importTranscript(store, { home, file }).added, 3);
  // 첫 줄과 줄 수가 같아도 읽은 구간이 바뀌면 다시 읽는다
  const edited = [other[0], other[1], { ...other[2], message: { content: [{ type: 'text', text: '바뀐 답' }] } }];
  fs.writeFileSync(file, jsonl(edited));
  assert.equal(importTranscript(store, { home, file }).added, 1);
});

test('CLI import-transcript: Stop 훅 JSON 으로 새 줄만 넣고, transcript_path 가 없으면 아무것도 하지 않는다', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const home = tmpHome(t);
  const file = path.join(home, 't.jsonl');
  fs.writeFileSync(file, jsonl(claudeLines));
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  const run = (input) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'import-transcript', '--bank', 'p', '--verbose'], { env, input, encoding: 'utf8' });
  const first = run(JSON.stringify({ transcript_path: file, session_id: 's1' }));
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).added, 5);
  assert.equal(JSON.parse(run(JSON.stringify({ transcript_path: file, session_id: 's1' })).stdout).added, 0);
  assert.deepEqual([run('{}').status, run('{}').stdout], [0, '']);
});
