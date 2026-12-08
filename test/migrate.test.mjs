// 다른 기억 옮겨 오기 (alc migrate)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseMemory } from '../src/migrate.mjs';
import { bankFile } from '../src/paths.mjs';
import { Store } from '../src/store.mjs';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { alcCli as alc, jsonl, ROOT, tmpHome } from './helpers.mjs';

/** 작업 폴더를 바꿔 CLI 실행(상대 경로 옵션 시험) */
function spawnRel(home, cwd, args) {
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  return spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env, cwd, encoding: 'utf8' }).stdout;
}

/** Windows 는 개발자 모드가 아니면 심볼릭 링크를 만들 수 없다(EPERM). 그때는 그 시험을 건너뛴다. */
function symlinkOrSkip(t, target, link) {
  try {
    fs.symlinkSync(target, link);
    return true;
  } catch (e) {
    if (e.code !== 'EPERM') throw e;
    t.skip('심볼릭 링크를 만들 권한이 없음(EPERM)');
    return false;
  }
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** 뱅크를 열어 fn 을 부른다 */
function withStore(home, bank, fn) {
  const s = new Store({ file: bankFile(home, bank), bank });
  try {
    return fn(s);
  } finally {
    s.close();
  }
}

/** 뱅크 main 의 활성 항목(확정 먼저) */
const activeItems = (home, bank) => withStore(home, bank, (s) => s.state().items);
const events = (home, bank) => withStore(home, bank, (s) => s.db.prepare('SELECT role, text FROM events ORDER BY id').all().map((r) => ({ ...r })));

/** 작업 폴더 둘(연결된 proj, 연결 안 된 other)과 Claude 프로젝트 폴더를 만든다 */
function fixture(t) {
  const home = tmpHome(t);
  const work = path.join(home, 'work');
  const proj = path.join(work, 'proj');
  const other = path.join(work, 'other');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  const real = fs.realpathSync(work);
  write(path.join(home, 'config.json'), JSON.stringify({ banks: { [path.join(real, 'proj')]: 'p' } }));
  const claude = path.join(home, 'claude');
  const codex = path.join(home, 'codex');
  return { home, proj: path.join(real, 'proj'), other: path.join(real, 'other'), claude, codex };
}

test('parseMemory: 앞머리의 name·description·type(metadata 아래 포함)과 본문', () => {
  const { meta, body } = parseMemory('---\nname: a\ndescription: "설명"\nmetadata:\n  type: feedback\n---\n\n본문');
  assert.deepEqual(meta, { name: 'a', description: '설명', type: 'feedback' });
  assert.equal(body, '본문');
  assert.deepEqual(parseMemory('그냥 글'), { meta: {}, body: '그냥 글' });
});

test('migrate claude-memory: 프로젝트 작업 폴더로 뱅크를 정하고, 다시 실행하면 그대로, 원본이 바뀌면 UPDATE', (t) => {
  const f = fixture(t);
  const mem = path.join(f.claude, '-proj', 'memory');
  write(path.join(f.claude, '-proj', 's1.jsonl'), jsonl([{ type: 'user', cwd: f.proj, entrypoint: 'cli', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'x' } }]));
  write(path.join(mem, 'MEMORY.md'), '- [a](a.md)');
  write(path.join(mem, 'a.md'), '---\nname: a\ndescription: 배포는 금요일에 하지 않는다\ntype: feedback\n---\n금요일 배포 금지.');
  write(path.join(mem, 'b.md'), '---\nname: b\ndescription: 저장소 구조\nmetadata:\n  type: project\n---\nsrc 아래에 있다.');
  write(path.join(mem, 'empty.md'), '---\nname: e\n---\n');
  // 대화 기록이 없고 연결된 폴더 밖인 프로젝트
  write(path.join(f.claude, '-elsewhere', 'memory', 'c.md'), '---\ntype: user\n---\n연결 안 됨');
  const args = ['migrate', 'claude-memory', '--claude-dir', f.claude];

  const dry = alc(f.home, args);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /기억 2개 \(건너뜀: unmapped 1, empty 1\)/);
  assert.match(dry.out, /p: 추가 2, 갱신 0, 그대로 0/);
  assert.ok(!fs.existsSync(bankFile(f.home, 'p')), '계획만 볼 때는 뱅크를 만들지 않는다');

  assert.equal(alc(f.home, [...args, '--apply']).code, 0);
  const items = activeItems(f.home, 'p');
  assert.deepEqual(items.map((i) => [i.kind, i.certainty, i.subject]), [
    ['constraint', 'confirmed', '배포는 금요일에 하지 않는다'],
    ['fact', 'inferred', '저장소 구조'],
  ]);
  assert.match(items[0].body, /^금요일 배포 금지\.\n\n\[source: claude memory -proj\/a\.md\]$/);

  assert.match(alc(f.home, [...args, '--apply']).out, /p: 추가 0, 갱신 0, 그대로 2/);

  write(path.join(mem, 'a.md'), '---\nname: a\ndescription: 배포는 금요일에 하지 않는다\ntype: feedback\n---\n금요일·토요일 배포 금지.');
  assert.match(alc(f.home, [...args, '--apply']).out, /p: 추가 0, 갱신 1, 그대로 1/);
  const after = activeItems(f.home, 'p');
  assert.equal(after.length, 2);
  assert.match(after.find((i) => i.kind === 'constraint').body, /금요일·토요일/);

  // 출처는 reason 이 아니라 연산 detail 에 남는다
  const origins = withStore(f.home, 'p', (s) => s.origins('migrated from '));
  assert.ok(origins.every((o) => o.origin?.key.endsWith('.md') && /^[0-9a-f]{16}$/.test(o.origin.sha)));
  assert.ok(origins.every((o) => o.reason === 'migrated from Claude Code memory'));

  // 사용자가 기각한 항목은 다시 넣지 않는다
  withStore(f.home, 'p', (s) => s.apply({ ops: [{ op: 'REJECT', id: after.find((i) => i.kind === 'fact').id, reason: '틀림' }] }));
  assert.match(alc(f.home, [...args, '--apply']).out, /p: 추가 0, 갱신 0, 그대로 1, 사용자가 바꿔 둠 1/);
  assert.equal(activeItems(f.home, 'p').length, 1);
});

test('migrate hindsight: 핵심 페이지만 추론 항목으로, --map 은 태그가 뱅크보다 앞선다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([
    { id: 'mm-1', bank_id: 'agents', name: 'Conventions', content: '## 규칙\n테스트 먼저', tags: ['knowledge:convention'], is_stale: false },
    { id: 'mm-2', bank_id: 'agents', name: 'Feature log', content: '긴 기능 기록', tags: ['knowledge:feature-work'] },
    { id: 'mm-3', bank_id: 'agents', name: 'Empty', content: null, tags: [] },
    { id: 'mm-4', bank_id: 'agents', name: 'Contracts', content: '도메인 키', tags: ['project:X'], is_stale: true },
    { id: 'mm-5', bank_id: 'hs-proj', name: 'Map', content: '구성', tags: ['knowledge:component', 'constructor'] },
    { id: 'mm-5', bank_id: 'hs-proj', name: 'Same id', content: '같은 뱅크로 가는 같은 id 는 처음 것만', tags: [] },
  ]));
  const args = ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'gen', '--map', 'project:X=x', '--map', 'hs-proj=p'];
  const r = alc(f.home, [...args, '--apply']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /페이지 6개 중 핵심 4개 \(건너뜀: empty 1, featureWork 1\)/);
  assert.deepEqual(activeItems(f.home, 'gen').map((i) => [i.kind, i.certainty, i.subject]), [['fact', 'inferred', 'Hindsight: Conventions (agents)']]);
  assert.deepEqual(activeItems(f.home, 'x').map((i) => i.subject), ['Hindsight (stale): Contracts (agents)']);
  assert.deepEqual(activeItems(f.home, 'p').map((i) => i.subject), ['Hindsight: Map (hs-proj)']);
  assert.match(activeItems(f.home, 'gen')[0].body, new RegExp(`\\[전문: ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} 의 id mm-1\\]$`));
  assert.match(alc(f.home, [...args, '--apply']).out, /gen: 추가 0, 갱신 0, 그대로 1/);
});

test('migrate hindsight: 서버가 없으면 hindsight 는 오류, all 은 건너뛰고 나머지를 한다', (t) => {
  const f = fixture(t);
  const url = 'http://127.0.0.1:9';
  const one = alc(f.home, ['migrate', 'hindsight', '--hindsight-url', url]);
  assert.equal(one.code, 1);
  assert.match(one.err, /Hindsight 서버에 연결할 수 없음/);
  // 주소를 직접 주지 않았을 때(기본 주소)만 all 이 건너뛴다
  const all = alc(f.home, ['migrate', 'all', '--claude-dir', f.claude, '--codex-dir', f.codex], undefined, { ALC_HINDSIGHT_URL: url });
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /hindsight: 건너뜀/);
  assert.match(all.out, /transcripts: 대화 0개/);
});

test('migrate transcripts: 사람이 연 대화만, 연결된 폴더만. --include-automated 면 자동 실행도', (t) => {
  const f = fixture(t);
  const claudeTurn = (session, entrypoint, cwd, text, extra = {}) => jsonl([
    { type: 'user', sessionId: session, cwd, entrypoint, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: text }, ...extra },
  ]);
  write(path.join(f.claude, '-proj', 'human.jsonl'), claudeTurn('h1', 'cli', f.proj, '사람이 연 대화'));
  write(path.join(f.claude, '-proj', 'sdk.jsonl'), claudeTurn('a1', 'sdk-cli', f.proj, '자동 실행 대화'));
  write(path.join(f.claude, '-proj', 'desktop.jsonl'), claudeTurn('d1', 'claude-desktop', f.proj, '데스크톱 대화'));
  // entrypoint 가 없던 예전 기록, 첫 레코드가 256KB 보다 큰 기록
  write(path.join(f.claude, '-proj', 'old.jsonl'), claudeTurn('n1', undefined, f.proj, '예전 대화'));
  write(path.join(f.claude, '-proj', 'big.jsonl'), claudeTurn('b1', 'cli', f.proj, '큰 첫 줄', { pasted: 'x'.repeat(400 * 1024) }));
  write(path.join(f.claude, '-other', 'away.jsonl'), claudeTurn('o1', 'cli', f.other, '연결 안 된 폴더'));
  const codexFile = (originator, text) => jsonl([
    { timestamp: '2026-12-01T00:00:00Z', type: 'session_meta', payload: { id: `c-${originator}`, cwd: f.proj, originator } },
    { timestamp: '2026-12-01T00:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
  ]);
  write(path.join(f.codex, '2026', '12', '01', 'tui.jsonl'), codexFile('codex-tui', 'codex 사람 대화'));
  write(path.join(f.codex, '2026', '12', '01', 'exec.jsonl'), codexFile('codex_exec', 'codex 자동 실행'));
  write(path.join(f.codex, '2026', '12', '01', 'sub.jsonl'), jsonl([
    { timestamp: '2026-12-01T00:00:00Z', type: 'session_meta', payload: { id: 'c-sub', cwd: f.proj, originator: 'codex-tui', source: { subagent: 'review' } } },
    { timestamp: '2026-12-01T00:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex 하위 에이전트' }] } },
  ]));
  write(path.join(f.codex, '2025', '08', '01', 'old.jsonl'), jsonl([{ id: 'old', timestamp: '2025-08-01T00:00:00Z' }]));
  const args = ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex];

  assert.match(alc(f.home, args).out, /대화 5개 \(건너뜀: automated 3, unmapped 1, unknown 1\)/);
  const r = alc(f.home, [...args, '--apply']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /p: 대화 5개, 원문 5개 추가/);
  assert.deepEqual(events(f.home, 'p').map((e) => e.text).sort(), ['codex 사람 대화', '데스크톱 대화', '사람이 연 대화', '예전 대화', '큰 첫 줄'].sort());
  assert.match(alc(f.home, [...args, '--apply']).out, /p: 대화 5개, 원문 0개 추가/);

  assert.match(alc(f.home, [...args, '--apply', '--include-automated']).out, /p: 대화 8개, 원문 3개 추가/);
  assert.equal(events(f.home, 'p').length, 8);
});

test('migrate: 출처가 없거나 --map 이 잘못되면 오류', (t) => {
  const home = tmpHome(t);
  assert.match(alc(home, ['migrate']).err, /출처 하나를 줄 것/);
  assert.match(alc(home, ['migrate', 'nope']).err, /출처 하나를 줄 것/);
  assert.match(alc(home, ['migrate', 'hindsight', '--map', 'novalue']).err, /--map 은/);
});

test('migrate claude-memory: origin 이 생기기 전 "migrated from <경로>" 로 넣은 항목은 같은 것으로 본다', (t) => {
  const f = fixture(t);
  const file = path.join(f.claude, '-proj', 'memory', 'a.md');
  write(path.join(f.claude, '-proj', 's1.jsonl'), jsonl([{ type: 'user', cwd: f.proj, entrypoint: 'cli', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'x' } }]));
  write(file, '---\ntype: feedback\n---\n규칙');
  withStore(f.home, 'p', (s) => s.apply({ ops: [{ op: 'ADD', kind: 'constraint', certainty: 'confirmed', subject: '규칙', body: '규칙', reason: `migrated from ${file}` }] }));
  assert.match(alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude, '--apply']).out, /p: 추가 0, 갱신 0, 그대로 1/);
  assert.equal(activeItems(f.home, 'p').length, 1);
});

test('migrate transcripts: ALC_BANK 는 Stop 훅과 같이 폴더 연결보다 앞선다', (t) => {
  const f = fixture(t);
  write(path.join(f.claude, '-other', 'away.jsonl'), jsonl([{ type: 'user', sessionId: 'o1', cwd: f.other, entrypoint: 'cli', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '연결 안 된 폴더' } }]));
  const r = alc(f.home, ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex], undefined, { ALC_BANK: 'env' });
  assert.match(r.out, /env: 후보 대화 1개/);
});

test('migrate claude-memory: 대화 기록이 지워진 프로젝트는 폴더 이름으로 연결된 뱅크를 찾는다', (t) => {
  const f = fixture(t);
  const name = f.proj.replace(/[^A-Za-z0-9]/g, '-');
  write(path.join(f.claude, name, 'memory', 'a.md'), '---\ntype: user\n---\n선호');
  write(path.join(f.claude, `${name}-sub`, 'memory', 'b.md'), '---\ntype: user\n---\n하위 폴더');
  write(path.join(f.claude, `${name}x`, 'memory', 'c.md'), '---\ntype: user\n---\n다른 폴더');
  const r = alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude]);
  assert.match(r.out, /기억 2개 \(건너뜀: unmapped 1\)/);
  assert.match(r.out, /p: 추가 2/);
});

test('migrate: 옮긴 뒤 사용자가 확정한 항목은 원본이 바뀌어도 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  const page = (content) => JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content, tags: ['knowledge:convention'] }]);
  write(file, page('첫 판'));
  const args = ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'h', '--apply'];
  alc(f.home, args);
  const [item] = activeItems(f.home, 'h');
  withStore(f.home, 'h', (s) => s.apply({ ops: [{ op: 'CONFIRM', id: item.id }] }));
  write(file, page('바뀐 판'));
  assert.match(alc(f.home, args).out, /h: 추가 0, 갱신 0, 그대로 0, 사용자가 바꿔 둠 1/);
  const [after] = activeItems(f.home, 'h');
  assert.equal(after.certainty, 'confirmed');
  assert.match(after.body, /^첫 판/);
});

test('migrate claude-memory: 이름이 겹치는 형제 폴더(proj-old)가 있으면 폴더 이름으로 뱅크를 정하지 않는다', (t) => {
  const f = fixture(t);
  fs.mkdirSync(`${f.proj}-old`);
  const name = f.proj.replace(/[^A-Za-z0-9]/g, '-');
  write(path.join(f.claude, `${name}-old`, 'memory', 'a.md'), '---\ntype: user\n---\n형제 폴더');
  assert.match(alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude]).out, /기억 0개 \(건너뜀: unmapped 1\)/);
});

test('migrate claude-memory: 빈 설명·프로토타입 이름 type 도 처리하고, 상대 경로 --claude-dir 도 같은 출처로 본다', (t) => {
  const f = fixture(t);
  const mem = path.join(f.claude, '-proj', 'memory');
  write(path.join(f.claude, '-proj', 's1.jsonl'), jsonl([{ type: 'user', cwd: f.proj, entrypoint: 'cli', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'x' } }]));
  write(path.join(mem, 'blank.md'), '---\nname: blank-name\ndescription: " "\ntype: constructor\n---\n본문');
  const r = alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude, '--apply']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(activeItems(f.home, 'p').map((i) => [i.kind, i.certainty, i.subject]), [['fact', 'inferred', 'blank-name']]);
  const rel = spawnRel(f.home, path.dirname(f.claude), ['migrate', 'claude-memory', '--claude-dir', path.basename(f.claude)]);
  assert.match(rel, /p: 추가 0, 갱신 0, 그대로 1/);
});

test('migrate: 열 수 없는 뱅크는 실패로 남기고 아무것도 쓰지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([
    { id: 'mm-1', bank_id: 'a', name: 'A', content: 'a', tags: [] },
    { id: 'mm-2', bank_id: 'b', name: 'B', content: 'b', tags: [] },
  ]));
  fs.mkdirSync(bankFile(f.home, 'broken'), { recursive: true }); // 파일 자리에 폴더: 열 수 없다
  const r = alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--map', 'a=broken', '--map', 'b=ok', '--apply']);
  assert.equal(r.code, 1);
  assert.match(r.out, /실패: broken: /);
  // 열 수 없는 뱅크가 있으면 두 벌이 될 수 있어 어느 뱅크에도 쓰지 않는다
  assert.match(r.out, /아무것도 쓰지 않았다/);
  assert.equal(fs.existsSync(bankFile(f.home, 'ok')), false);
});

test('migrate hindsight: 제목·stale 이 바뀌면 갱신하고, LINK 는 사용자 변경으로 보지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  const page = (extra) => JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content: '같은 본문', tags: [], ...extra }]);
  write(file, page({}));
  const args = ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'h', '--apply'];
  alc(f.home, args);
  const [item] = activeItems(f.home, 'h');
  withStore(f.home, 'h', (s) => s.apply({ ops: [{ op: 'ADD', kind: 'fact', certainty: 'confirmed', subject: '다른 항목', body: 'x', ref: 'o' }, { op: 'LINK', from: item.id, to: '$o', rel: 'related' }] }));
  write(file, page({ is_stale: true }));
  assert.match(alc(f.home, args).out, /h: 추가 0, 갱신 1/);
  assert.ok(activeItems(f.home, 'h').some((i) => i.subject === 'Hindsight (stale): Rules (a)'));
});

test('migrate hindsight: 키에 Hindsight 뱅크가 들어가 같은 id 도 따로 옮기고, 예전 키(id 만)로 넣은 항목은 알아본다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([
    { id: 'mm-1', bank_id: 'a', name: 'Rules', content: '규칙', tags: [] },
    { id: 'mm-1', bank_id: 'b', name: 'Map', content: '구성', tags: [] },
    { id: 'mm-2', bank_id: 'a', name: 'Old', content: '예전', tags: [] },
  ]));
  withStore(f.home, 'h', (s) => s.apply({ ops: [{ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'Hindsight: Old (a)', body: '예전', reason: 'migrated from Hindsight mental model mm-2' }] }));
  const r = alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'h', '--apply']);
  assert.match(r.out, /h: 추가 2, 갱신 0, 그대로 1/);
  assert.equal(activeItems(f.home, 'h').length, 3);
});

test('migrate: 다른 분기에서 대체한 항목은 원본이 바뀌어도 main 에서 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  const page = (content) => JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content, tags: [] }]);
  write(file, page('첫 판'));
  const args = ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'h', '--apply'];
  alc(f.home, args);
  const [item] = activeItems(f.home, 'h');
  withStore(f.home, 'h', (s) => s.apply({ ops: [{ op: 'BRANCH', branch: 'exp' }, { op: 'UPDATE', id: item.id, branch: 'exp', certainty: 'confirmed', body: '분기에서 고침' }] }));
  write(file, page('바뀐 판'));
  assert.match(alc(f.home, args).out, /h: 추가 0, 갱신 0, 그대로 0, 사용자가 바꿔 둠 1/);
});

test('migrate claude-memory: 정확히 같은 이름이라도 같은 이름이 되는 형제 폴더가 있으면, 또 가장 긴 연결이 모호하면 짧은 연결로 내려가지 않는다', (t) => {
  const f = fixture(t);
  const work = path.dirname(f.proj);
  // /work/my.app 연결, 형제 /work/my-app 존재 → -work-my-app 은 모호
  fs.mkdirSync(path.join(work, 'my.app'));
  fs.mkdirSync(path.join(work, 'my-app'));
  fs.mkdirSync(`${f.proj}-old`);
  write(path.join(f.home, 'config.json'), JSON.stringify({ banks: { [work]: 'w', [path.join(work, 'my.app')]: 'a', [f.proj]: 'p' } }));
  const enc = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
  write(path.join(f.claude, enc(path.join(work, 'my-app')), 'memory', 'a.md'), '---\ntype: user\n---\n모호한 정확 일치');
  write(path.join(f.claude, `${enc(f.proj)}-old`, 'memory', 'b.md'), '---\ntype: user\n---\n모호한 가장 긴 연결');
  assert.match(alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude]).out, /기억 0개 \(건너뜀: unmapped 2\)/);
});

test('migrate transcripts: 작업 폴더를 모르는 대화는 --bank 를 주면 그 뱅크로, 깨진 링크는 unreadable 로 센다', (t) => {
  const f = fixture(t);
  write(path.join(f.codex, '2025', '08', '01', 'old.jsonl'), jsonl([{ id: 'old', timestamp: '2025-08-01T00:00:00Z' }]));
  fs.mkdirSync(f.claude, { recursive: true });
  if (!symlinkOrSkip(t, path.join(f.home, 'nowhere'), path.join(f.claude, 'dangling'))) return;
  const plain = alc(f.home, ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex]);
  assert.equal(plain.code, 0, plain.err);
  assert.match(plain.out, /unknown 1, unreadable 1/);
  assert.match(alc(f.home, ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex, '--bank', 'x']).out, /x: 후보 대화 1개/);
});

test('migrate transcripts: 작은 레코드 뒤 큰 첫 질문(256KB 넘음)에서도 cwd 를 찾고, 프로젝트의 깨진 대화 하나만 unreadable 로 센다', (t) => {
  const f = fixture(t);
  const dir = path.join(f.claude, '-proj');
  write(path.join(dir, 'big.jsonl'), jsonl([
    { type: 'queue-operation', timestamp: '2026-12-01T00:00:00Z' },
    { type: 'user', sessionId: 'b1', cwd: f.proj, entrypoint: 'cli', timestamp: '2026-12-01T00:00:01Z', message: { role: 'user', content: '이미지 붙임' }, pasted: 'x'.repeat(600 * 1024) },
  ]));
  if (!symlinkOrSkip(t, path.join(f.home, 'nowhere.jsonl'), path.join(dir, 'broken.jsonl'))) return;
  const r = alc(f.home, ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /대화 1개 \(건너뜀: unreadable 1\)/);
});

test('migrate claude-memory: 읽을 수 없는 기억 파일은 건너뛰고, 심볼릭 링크로 적은 연결 폴더도 프로젝트 이름으로 찾는다', (t) => {
  const f = fixture(t);
  const link = path.join(f.home, 'linked');
  if (!symlinkOrSkip(t, f.proj, link)) return;
  write(path.join(f.home, 'config.json'), JSON.stringify({ banks: { [link]: 'p' } }));
  const name = link.replace(/[^A-Za-z0-9]/g, '-');
  write(path.join(f.claude, name, 'memory', 'a.md'), '---\ntype: user\n---\n링크로 연 프로젝트');
  fs.mkdirSync(path.join(f.claude, name, 'memory', 'dir.md'));
  const r = alc(f.home, ['migrate', 'claude-memory', '--claude-dir', f.claude]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /기억 1개 \(건너뜀: unreadable 1\)/);
  assert.match(r.out, /p: 추가 1/);
});

test('migrate hindsight: 예전 키 하나는 한 페이지만 차지한다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([
    { id: 'conventions', bank_id: 'a', name: 'A', content: 'a', tags: [] },
    { id: 'conventions', bank_id: 'b', name: 'B', content: 'b', tags: [] },
  ]));
  withStore(f.home, 'h', (s) => s.apply({ ops: [{ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'old', body: 'a', reason: 'migrated from Hindsight mental model conventions' }] }));
  assert.match(alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'h', '--apply']).out, /h: 추가 1, 갱신 0, 그대로 1/);
});

test('migrate transcripts: 읽을 수 없는 Codex 폴더는 unreadable, 심볼릭 링크 .jsonl 은 가져온다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, (t) => {
  const f = fixture(t);
  const day = path.join(f.codex, '2026', '12', '01');
  const real = path.join(f.home, 'real.jsonl');
  write(real, jsonl([
    { timestamp: '2026-12-01T00:00:00Z', type: 'session_meta', payload: { id: 'c-l', cwd: f.proj, originator: 'codex-tui' } },
    { timestamp: '2026-12-01T00:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '링크 대화' }] } },
  ]));
  fs.mkdirSync(day, { recursive: true });
  fs.symlinkSync(real, path.join(day, 'linked.jsonl'));
  const locked = path.join(f.codex, '2026', '11');
  fs.mkdirSync(locked, { recursive: true });
  fs.chmodSync(locked, 0o000);
  const r = alc(f.home, ['migrate', 'transcripts', '--claude-dir', f.claude, '--codex-dir', f.codex]);
  fs.chmodSync(locked, 0o755);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /대화 1개 \(건너뜀: unreadable 1\)/);
});

test('migrate hindsight: 서버가 limit 을 줄이거나 offset 을 무시해도 모든 페이지를 한 번씩 읽는다', async (t) => {
  const f = fixture(t);
  const pages = Array.from({ length: 5 }, (_, i) => ({ id: `mm-${i}`, bank_id: 'a', name: `P${i}`, content: `본문 ${i}`, tags: [] }));
  const serve = (ignoreOffset) => http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (o) => res.end(JSON.stringify(o));
    if (u.pathname === '/v1/default/banks') return send({ banks: [{ bank_id: 'a' }] });
    if (u.pathname === '/v1/default/banks/a/mental-models') {
      const off = ignoreOffset ? 0 : Number(u.searchParams.get('offset'));
      return send({ items: pages.slice(off, off + 2).map(({ id }) => ({ id })) }); // limit 을 2 로 줄이는 서버
    }
    const id = decodeURIComponent(u.pathname.split('/').pop());
    return send(pages.find((p) => p.id === id));
  });
  for (const ignoreOffset of [false, true]) {
    const server = serve(ignoreOffset);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
    const out = await new Promise((resolve) => {
      const env = { ...process.env, ALC_HOME: f.home };
      delete env.ALC_BANK;
      const c = spawn(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'migrate', 'hindsight', '--hindsight-url', url, '--bank', 'h'], { env });
      let buf = '';
      c.stdout.on('data', (d) => (buf += d));
      c.on('close', () => resolve(buf));
    });
    server.close();
    assert.match(String(out), ignoreOffset ? /페이지 2개 중 핵심 2개/ : /페이지 5개 중 핵심 5개/);
  }
});

test('migrate: 연결을 바꿔 다시 돌려도 다른 뱅크에 이미 있는 출처는 새로 넣지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content: '규칙', tags: [] }]));
  alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'first', '--apply']);
  const r = alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--map', 'a=second', '--apply']);
  assert.match(r.out, /second: 추가 0, 갱신 0, 그대로 0, 사용자가 바꿔 둠 0, 다른 뱅크에 있음 1/);
  assert.equal(fs.existsSync(bankFile(f.home, 'second')) ? activeItems(f.home, 'second').length : 0, 0);
});

test('migrate all: --hindsight-url 을 직접 주면 서버 오류를 건너뛰지 않는다', (t) => {
  const f = fixture(t);
  const r = alc(f.home, ['migrate', 'all', '--claude-dir', f.claude, '--codex-dir', f.codex, '--hindsight-url', 'http://127.0.0.1:9']);
  assert.notEqual(r.code, 0);
});

test('migrate: 연결을 바꾼 뒤 원본이 바뀌면 원래 뱅크에서 갱신하고, 이름 규칙에 맞지 않는 파일은 뱅크로 보지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  const page = (content) => JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content, tags: [] }]);
  write(file, page('첫 판'));
  alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'first', '--apply']);
  write(path.join(f.home, 'banks', 'Old Backup.db'), '');
  write(file, page('바뀐 판'));
  const r = alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--map', 'a=second', '--apply']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /first: 추가 0, 갱신 1/);
  assert.match(r.out, /second: .*다른 뱅크에 있음 1/);
  assert.match(activeItems(f.home, 'first')[0].body, /바뀐 판/);
});

test('migrate: 다른 뱅크를 열 수 없으면 아무것도 쓰지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  write(file, JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content: '규칙', tags: [] }]));
  fs.mkdirSync(bankFile(f.home, 'broken'), { recursive: true });
  const r = alc(f.home, ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'ok', '--apply']);
  assert.equal(r.code, 1);
  assert.match(r.out, /아무것도 쓰지 않았다/);
  assert.equal(fs.existsSync(bankFile(f.home, 'ok')), false);
});

test('migrate all: 주소를 준 Hindsight 가 실패하면 아무것도 쓰기 전에 멈춘다', (t) => {
  const f = fixture(t);
  write(path.join(f.claude, '-proj', 's1.jsonl'), jsonl([{ type: 'user', cwd: f.proj, entrypoint: 'cli', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'x' } }]));
  write(path.join(f.claude, '-proj', 'memory', 'a.md'), '---\ntype: user\n---\n기억');
  const r = alc(f.home, ['migrate', 'all', '--apply', '--claude-dir', f.claude, '--codex-dir', f.codex, '--hindsight-url', 'http://127.0.0.1:9']);
  assert.notEqual(r.code, 0);
  assert.equal(fs.existsSync(bankFile(f.home, 'p')), false);
});

test('migrate: 같은 출처가 백업 뱅크에도 있으면 계획한 뱅크에서 갱신하고, 뱅크가 될 수 없는 파일(aux.db)은 무시한다', (t) => {
  const f = fixture(t);
  const file = path.join(f.home, 'hs.json');
  const page = (content) => JSON.stringify([{ id: 'mm-1', bank_id: 'a', name: 'Rules', content, tags: [] }]);
  write(file, page('첫 판'));
  const args = ['migrate', 'hindsight', '--hindsight-file', file, '--bank', 'live', '--apply'];
  alc(f.home, args);
  fs.copyFileSync(bankFile(f.home, 'live'), path.join(f.home, 'banks', 'backup-live.db'));
  write(path.join(f.home, 'banks', 'aux.db'), '');
  write(file, page('바뀐 판'));
  const r = alc(f.home, args);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /live: 추가 0, 갱신 1/);
  assert.match(activeItems(f.home, 'live')[0].body, /바뀐 판/);
});
