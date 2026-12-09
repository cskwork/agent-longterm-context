// 이어하기: 세션 메타(프로젝트·종류), 같은 프로젝트 직전 사람 세션의 끝부분, 자동 회상 첫 프롬프트에 붙이기
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { projectKey, sessionKind } from '../src/project.mjs';
import { Store } from '../src/store.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

const norm = (p) => {
  const k = path.resolve(p).replace(/\\/g, '/');
  return process.platform === 'win32' ? k.toLowerCase() : k;
};

test('projectKey: git 저장소 폴더, 하위 폴더, 워크트리는 원래 저장소로 묶인다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'Repo');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'w1'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
  const wt = path.join(home, 'wt');
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'w1')}\n`);
  assert.equal(projectKey(repo), norm(repo));
  assert.equal(projectKey(path.join(repo, 'src', 'deep')), norm(repo));
  assert.equal(projectKey(wt), norm(repo));
  assert.equal(projectKey(undefined), null);
});

test('sessionKind: Orca 작업자 브리프와 제목·브랜치 짓기는 사람 세션이 아니다', () => {
  assert.equal(sessionKind('배포 브랜치가 뭐야?'), 'main');
  assert.equal(sessionKind('You are working inside Orca, a multi-agent IDE.'), 'worker');
  assert.equal(sessionKind("Name this chat from the user's first request"), 'automation');
  assert.equal(sessionKind(undefined), 'main');
});

/** @param {Store} s @param {string} session @param {[string, string][]} turns @param {string} t0 */
function put(s, session, turns, t0) {
  const base = Date.parse(t0);
  s.importEvents(turns.map(([role, text], i) => ({ role, text, session, ts: new Date(base + i * 60000).toISOString() })));
}

test('continuation: 같은 프로젝트의 가장 최근 사람 세션 끝부분 — 마지막 요청 2개와 그 직전 최종 답, 마지막 최종 답', (t) => {
  const s = new Store({ file: ':memory:', bank: 'c' });
  t.after(() => s.close());
  put(s, 'old', [['user', '예전 작업'], ['agent', '예전 답']], '2026-12-01T00:00:00Z');
  put(s, 'prev', [
    ['user', '첫 요청'], ['agent', '첫 답'],
    ['user', '둘째 요청'], ['agent', '중간 메시지'], ['tool', 'Bash npm test'], ['agent', '둘째 최종 답'],
    ['user', '셋째 요청'], ['agent', '셋째 최종 답: 다음은 배포'],
  ], '2026-12-02T00:00:00Z');
  put(s, 'worker', [['user', 'You are working inside Orca'], ['agent', '작업자 결과']], '2026-12-03T00:00:00Z');
  put(s, 'other', [['user', '다른 프로젝트 일']], '2026-12-04T00:00:00Z');
  s.noteSession({ session: 'old', project: 'p', kind: 'main', lastTs: '2026-12-01T00:01:00Z' });
  s.noteSession({ session: 'prev', project: 'p', kind: 'main', lastTs: '2026-12-02T00:07:00Z' });
  s.noteSession({ session: 'worker', project: 'p', kind: 'worker', lastTs: '2026-12-03T00:01:00Z' });
  s.noteSession({ session: 'other', project: 'q', kind: 'main', lastTs: '2026-12-04T00:00:00Z' });
  s.noteSession({ session: 'now', project: 'p', kind: 'main', lastTs: '2026-12-05T00:00:00Z' });

  const c = s.continuation({ project: 'p', exclude: ['now'] });
  assert.ok(c);
  assert.equal(c.session, 'prev');
  for (const x of ['첫 답', '둘째 요청', '둘째 최종 답', '셋째 요청', '셋째 최종 답: 다음은 배포']) assert.ok(c.text.includes(x), x);
  for (const x of ['첫 요청', '중간 메시지', 'npm test', '작업자 결과', '다른 프로젝트', '예전 작업']) assert.ok(!c.text.includes(x), x);
  assert.ok(!c.text.includes('other sessions of this project'));
  assert.equal(c.ids.length, 5);

  // 마지막 활동 시각은 늦은 쪽을 남긴다
  s.noteSession({ session: 'prev', project: 'p', kind: 'main', lastTs: '2026-12-01T00:00:00Z' });
  assert.equal(s.continuation({ project: 'p', exclude: ['now'] })?.session, 'prev');
  assert.equal(s.continuation({ project: 'none' }), null);
});

test('continuation: 예산을 넘으면 오래된 것부터 빼고, 30분 안에 같이 돌던 세션을 알린다', (t) => {
  const s = new Store({ file: ':memory:', bank: 'c' });
  t.after(() => s.close());
  put(s, 'a', [['user', '요청 A'], ['agent', `긴 답 ${'가'.repeat(3000)} 끝`], ['user', '마지막 요청 A'], ['agent', '마지막 답 A']], '2026-12-02T00:00:00Z');
  put(s, 'b', [['user', '같이 돌던 일']], '2026-12-02T00:00:00Z');
  s.noteSession({ session: 'a', project: 'p', kind: 'main', lastTs: '2026-12-02T00:30:00Z' });
  s.noteSession({ session: 'b', project: 'p', kind: 'main', lastTs: '2026-12-02T00:20:00Z' });
  const c = s.continuation({ project: 'p', budget: 300 });
  assert.ok(c);
  assert.ok(c.text.includes('마지막 답 A'));
  assert.ok(!c.text.includes('요청 A]') && !c.text.includes('] 요청 A'));
  assert.ok(c.text.includes('other sessions of this project were active within 30 min'));
});

test('continuation: 압축 요약은 남은 일·현재 작업 절부터 싣는다', (t) => {
  const s = new Store({ file: ':memory:', bank: 'c' });
  t.after(() => s.close());
  put(s, 'a', [['user', '요청'], ['note', `1. Primary Request: 앞부분 ${'x'.repeat(50)}\n7. Pending Tasks:\n- 배포 남음\n8. Current Work:\n테스트 중`], ['agent', '답']], '2026-12-02T00:00:00Z');
  s.noteSession({ session: 'a', project: 'p', kind: 'main', lastTs: '2026-12-02T00:02:00Z' });
  const c = s.continuation({ project: 'p' });
  assert.ok(c?.text.includes('Pending Tasks:\n- 배포 남음'));
  assert.ok(!c?.text.includes('Primary Request'));
});

function alc(home, args, input) {
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env, input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('import-transcript 가 세션 메타를 남기고, auto-recall 첫 프롬프트가 질의와 상관없이 직전 세션 끝부분을 붙인다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'prev.jsonl');
  const recs = [
    { type: 'user', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '로그인 화면 고쳐줘' } },
    { type: 'assistant', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:01:00Z', message: { content: [{ type: 'text', text: '로그인 버튼 색을 바꿨습니다. 다음은 회원가입 화면입니다.' }] } },
  ];
  fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);

  const hook = (prompt, session, cwd) => alc(home, ['auto-recall', '--bank', 'h'], JSON.stringify({ prompt, session_id: session, cwd }));
  const first = hook('계속', 'next', repo);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /<previous session in this project/);
  assert.match(first.out, /다음은 회원가입 화면입니다/);
  // 같은 세션의 다음 프롬프트에는 다시 붙이지 않는다
  assert.doesNotMatch(hook('계속', 'next', repo).out, /previous session/);
  // 지난 세션 자신, 작업 폴더를 모르는 호출, 다른 프로젝트에는 붙이지 않는다
  assert.doesNotMatch(hook('계속', 'prev', repo).out, /previous session/);
  assert.doesNotMatch(alc(home, ['auto-recall', '--bank', 'h', '--prompt', '로그인']).out, /previous session/);
  const elsewhere = path.join(home, 'elsewhere');
  fs.mkdirSync(elsewhere);
  assert.doesNotMatch(hook('계속', 'third', elsewhere).out, /previous session/);
});
