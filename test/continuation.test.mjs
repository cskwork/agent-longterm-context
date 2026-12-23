// 이어하기: 세션 메타(프로젝트·종류), 같은 프로젝트 직전 사람 세션의 끝부분, 자동 회상 첫 프롬프트에 붙이기
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { projectKey, sessionKind } from '../src/project.mjs';
import { Store } from '../src/store.mjs';
import { estimateTokens } from '../src/tokens.mjs';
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

test('projectKey: 이미 지운 형제 워크트리(<저장소>-<이름>)는 그 저장소로 묶고, 맞는 저장소가 없으면 폴더 그대로', (t) => {
  // 저장소 밖 임시 폴더(저장소 안이면 상위 저장소로 먼저 묶인다)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-pk-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'app', '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, 'app-web', '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, 'notrepo'), { recursive: true });
  assert.equal(projectKey(path.join(home, 'app-1234')), norm(path.join(home, 'app')));
  // 가장 긴 이름이 이긴다
  assert.equal(projectKey(path.join(home, 'app-web-1234')), norm(path.join(home, 'app-web')));
  // 저장소가 아닌 형제, 지우지 않은 폴더는 묶지 않는다
  assert.equal(projectKey(path.join(home, 'notrepo-x')), norm(path.join(home, 'notrepo-x')));
  fs.mkdirSync(path.join(home, 'app-live'));
  assert.equal(projectKey(path.join(home, 'app-live')), norm(path.join(home, 'app-live')));
});

test('continuation: 한 줄도 예산보다 길면 예산 안으로 줄인다', (t) => {
  const s = new Store({ file: ':memory:', bank: 'c' });
  t.after(() => s.close());
  put(s, 'a', [['user', '요청'], ['agent', '가'.repeat(5000)]], '2026-12-02T00:00:00Z');
  s.noteSession({ session: 'a', project: 'p', kind: 'main', lastTs: '2026-12-02T00:01:00Z' });
  const c = s.continuation({ project: 'p', budget: 150 });
  assert.ok(c);
  assert.ok(estimateTokens(c.text) <= 150, String(estimateTokens(c.text)));
});

test('import-transcript: 작업자 지시문으로 시작한 세션은 걸러 낸 뒤에도 worker 라 이어하기가 고르지 않는다(리뷰: #23+#24 합친 뒤)', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const write = (name, recs) => {
    const file = path.join(home, name);
    fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
    assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  };
  write('human.jsonl', [
    { type: 'user', sessionId: 'human', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '로그인 고쳐줘' } },
    { type: 'assistant', sessionId: 'human', cwd: repo, timestamp: '2026-12-01T00:01:00Z', message: { content: [{ type: 'text', text: '사람 세션의 마지막 답' }] } },
  ]);
  write('worker.jsonl', [
    { type: 'user', sessionId: 'worker', cwd: repo, timestamp: '2026-12-02T00:00:00Z', message: { role: 'user', content: '<system-reminder>x</system-reminder>You are working inside Orca, a multi-agent IDE. Task: 테스트' } },
    { type: 'assistant', sessionId: 'worker', cwd: repo, timestamp: '2026-12-02T00:01:00Z', message: { content: [{ type: 'text', text: '작업자 보고' }] } },
  ]);
  const out = alc(home, ['auto-recall', '--bank', 'h'], JSON.stringify({ prompt: '계속', session_id: 'next', cwd: repo })).out;
  assert.match(out, /사람 세션의 마지막 답/);
  assert.doesNotMatch(out, /작업자 보고/);
});

test('auto-recall: 이어하기 칸과 검색 결과를 합쳐 budget 을 넘지 않고, 칸에 실린 발화를 검색 원장에 다시 싣지 않는다(리뷰 #24)', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'prev.jsonl');
  const recs = [
    { type: 'user', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '결제 모듈 리팩터링 시작' } },
    { type: 'assistant', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:01:00Z', message: { content: [{ type: 'text', text: '결제 모듈 첫 단계 완료' }] } },
    { type: 'user', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:02:00Z', message: { role: 'user', content: '결제 모듈 다음 단계 진행' } },
    { type: 'assistant', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:03:00Z', message: { content: [{ type: 'text', text: `결제 모듈 마무리 ${'나'.repeat(400)}` }] } },
  ];
  fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  const hook = (session, budget) => alc(home, ['auto-recall', '--bank', 'h', '--budget', String(budget)], JSON.stringify({ prompt: '결제 모듈', session_id: session, cwd: repo }));
  const big = hook('n1', 8000);
  assert.equal(big.code, 0, big.err);
  assert.match(big.out, /<previous session/);
  for (const line of ['결제 모듈 다음 단계 진행', '결제 모듈 첫 단계 완료']) assert.equal(big.out.split(line).length - 1, 1, line);
  const small = hook('n2', 200);
  assert.equal(small.code, 0, small.err);
  assert.ok(estimateTokens(small.out) <= 200 + 20, String(estimateTokens(small.out)));
});

test('import-transcript: Codex 작업자 세션은 AGENTS.md·환경 정보 주입 뒤에 오는 작업자 지시문으로 worker 가 된다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const msg = (ts, text) => ({ timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  const write = (name, recs) => {
    const file = path.join(home, name);
    fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
    assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  };
  write('human.jsonl', [
    { timestamp: '2026-12-01T00:00:00Z', type: 'session_meta', payload: { id: 'ch', cwd: repo } },
    msg('2026-12-01T00:00:01Z', '# AGENTS.md instructions\n<INSTRUCTIONS>x</INSTRUCTIONS>'),
    msg('2026-12-01T00:00:02Z', '로그인 고쳐줘'),
    { timestamp: '2026-12-01T00:01:00Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '사람 세션의 Codex 답' }] } },
  ]);
  write('worker.jsonl', [
    { timestamp: '2026-12-02T00:00:00Z', type: 'session_meta', payload: { id: 'cw', cwd: repo } },
    msg('2026-12-02T00:00:01Z', '# AGENTS.md instructions\n<INSTRUCTIONS>x</INSTRUCTIONS>'),
    msg('2026-12-02T00:00:02Z', '<environment_context>\n<cwd>x</cwd>\n</environment_context>'),
    msg('2026-12-02T00:00:03Z', 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.'),
    { timestamp: '2026-12-02T00:01:00Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex 작업자 보고' }] } },
  ]);
  const out = alc(home, ['auto-recall', '--bank', 'h'], JSON.stringify({ prompt: '계속', session_id: 'next', cwd: repo })).out;
  assert.match(out, /사람 세션의 Codex 답/);
  assert.doesNotMatch(out, /Codex 작업자 보고/);
});

test('auto-recall --max-chars: 붙일 글 전체를 글자 상한 안에 맞추고(기본 9500, Claude Code 미리보기 한도 10,000자), 구조는 유지한다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'prev.jsonl');
  const recs = [];
  for (let i = 0; i < 40; i++) {
    recs.push({ type: 'user', sessionId: `s${i}`, cwd: repo, timestamp: `2026-12-01T00:${String(i).padStart(2, '0')}:00Z`, message: { role: 'user', content: `결제 모듈 배포 점검 ${i} ${'가'.repeat(300)}` } });
    recs.push({ type: 'assistant', sessionId: `s${i}`, cwd: repo, timestamp: `2026-12-01T00:${String(i).padStart(2, '0')}:30Z`, message: { content: [{ type: 'text', text: `결제 모듈 배포 결과 ${i} ${'나'.repeat(600)}` }] } });
  }
  fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  for (let i = 0; i < 40; i++) {
    const one = path.join(home, `s${i}.jsonl`);
    fs.writeFileSync(one, `${recs.slice(i * 2, i * 2 + 2).map((r) => JSON.stringify(r)).join('\n')}\n`);
    assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', one]).code, 0);
  }
  const hook = (session, extra) => alc(home, ['auto-recall', '--bank', 'h', '--ledger', 'session', '--budget', '16000', ...extra], JSON.stringify({ prompt: '배포 결과 모듈', session_id: session, cwd: repo }));
  const free = hook('a', ['--max-chars', '0']);
  assert.equal(free.code, 0, free.err);
  assert.ok(free.out.length > 9500, String(free.out.length));
  const def = hook('b', []);
  assert.equal(def.code, 0, def.err);
  assert.ok(def.out.length <= 9500 && def.out.length > 4000, String(def.out.length));
  assert.match(def.out, /<previous session/);
  assert.match(def.out, /<\/memory hits>\n$/);
  const small = hook('c', ['--max-chars', '3000']);
  assert.ok(small.out.length <= 3000, String(small.out.length));
});

test('import-transcript: auto-recall --log 로 남긴 세션이면 그 세션 이름을 이어 쓰고 이미 남은 사용자 발화는 다시 넣지 않는다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  // 훅이 --log 로 남긴 프롬프트(훅의 session_id 그대로)
  assert.equal(alc(home, ['auto-recall', '--bank', 'h', '--log'], JSON.stringify({ prompt: '로그인 화면 고쳐줘', session_id: 'live', cwd: repo })).code, 0);
  const file = path.join(home, 'live.jsonl');
  fs.writeFileSync(file, `${[
    { type: 'user', sessionId: 'live', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '로그인 화면 고쳐줘' } },
    { type: 'assistant', sessionId: 'live', cwd: repo, timestamp: '2026-12-01T00:01:00Z', message: { content: [{ type: 'text', text: '버튼 색을 바꿨습니다' }] } },
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  const s = Store.open({ home, bank: 'h' });
  try {
    const rows = s.db.prepare('SELECT session, role, text FROM events ORDER BY id').all().map((r) => [r.session, r.role, r.text]);
    assert.deepEqual(rows, [['live', 'user', '로그인 화면 고쳐줘'], ['live', 'agent', '버튼 색을 바꿨습니다']]);
    assert.equal(s.db.prepare('SELECT session FROM session_meta').get().session, 'live');
  } finally {
    s.close();
  }
  // --log 없이 넣은 세션은 그대로 conversation: 이름
  const other = path.join(home, 'other.jsonl');
  fs.writeFileSync(other, `${JSON.stringify({ type: 'user', sessionId: 'fresh', cwd: repo, timestamp: '2026-12-02T00:00:00Z', message: { role: 'user', content: '새 일' } })}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', other]).code, 0);
  const s2 = Store.open({ home, bank: 'h' });
  try {
    assert.deepEqual(s2.db.prepare("SELECT session FROM events WHERE text = '새 일'").all().map((r) => r.session), ['conversation:fresh']);
  } finally {
    s2.close();
  }
});

test('stripQuotedLines: 이 세션의 에이전트 답을 붙여 넣은 줄은 서식·링크가 달라도 빼고, 짧은 줄과 새 글은 남긴다', (t) => {
  const s = new Store({ file: ':memory:', bank: 'c' });
  t.after(() => s.close());
  put(s, 'me', [['user', '어때?'], ['agent', '1. **8k 회상이 실제로는 2KB만 보였습니다. 가장 큰 문제입니다.** 이유는 `#1` 참고\n- 상태 항목 16개 중 관련은 4개였습니다']], '2026-12-02T00:00:00Z');
  put(s, 'other', [['agent', '다른 세션의 답: 새로 묻는 결제 모듈 이야기입니다']], '2026-12-01T00:00:00Z');
  const prompt = [
    '8k 회상이 실제로는 2KB만 보였습니다. 가장 큰 문제입니다. 이유는 [#1](https://example.com/issues/1) 참고',
    '상태 항목 16개 중 관련은 4개였습니다',
    '아쉬웠던 점',
    '다른 세션의 답: 새로 묻는 결제 모듈 이야기입니다',
    '이거 어떻게 개선하는게 좋을까?',
  ].join('\n');
  const r = s.stripQuotedLines(prompt, ['me', 'conversation:me']);
  assert.equal(r.removedLines, 2);
  assert.equal(r.text, '아쉬웠던 점\n다른 세션의 답: 새로 묻는 결제 모듈 이야기입니다\n이거 어떻게 개선하는게 좋을까?');
  assert.deepEqual(s.stripQuotedLines(prompt, ['none']), { text: prompt, removedLines: 0 });
});

test('auto-recall 이후 프롬프트: 이 세션의 답을 인용한 줄로는 지난 기억을 붙이지 않는다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  // 오래된 세션: 인용될 낱말(결제 정산 배치 재시도)이 들어 있다. 직전 세션(이어하기 칸에 실림)은 무관한 일이라
  // 첫 프롬프트에 오래된 세션이 붙지 않는다.
  const write = (name, recs) => {
    const file = path.join(home, `${name}.jsonl`);
    fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
    assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  };
  write('older', [
    { type: 'user', sessionId: 'older', cwd: repo, timestamp: '2026-11-01T00:00:00Z', message: { role: 'user', content: '결제 정산 배치 재시도 로직 점검 타임아웃 원인' } },
    { type: 'assistant', sessionId: 'older', cwd: repo, timestamp: '2026-11-01T00:01:00Z', message: { content: [{ type: 'text', text: '결제 정산 배치 재시도 로직 점검 결과 타임아웃 원인' }] } },
  ]);
  write('prev', [
    { type: 'user', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '로그인 화면 색 바꿔' } },
    { type: 'assistant', sessionId: 'prev', cwd: repo, timestamp: '2026-12-01T00:01:00Z', message: { content: [{ type: 'text', text: '버튼 색을 바꿨습니다' }] } },
  ]);
  // 작은 뱅크는 낱말 가중치가 낮아 기본 관문(10)을 넘지 못한다: 인용 빼기만 보려고 관문을 낮춘다
  const hook = (prompt) => alc(home, ['auto-recall', '--bank', 'h', '--log', '--later-min-weight', '1'], JSON.stringify({ prompt, session_id: 'now', cwd: repo }));
  assert.equal(hook('오늘 할 일 정리').code, 0);
  // 이 세션의 에이전트 답이 Stop 훅으로 들어온다
  const now = path.join(home, 'now.jsonl');
  const answer = '결제 정산 배치 재시도 로직 점검 타임아웃 원인 분석을 마쳤습니다';
  fs.writeFileSync(now, `${[
    { type: 'user', sessionId: 'now', cwd: repo, timestamp: '2026-12-02T00:00:00Z', message: { role: 'user', content: '오늘 할 일 정리' } },
    { type: 'assistant', sessionId: 'now', cwd: repo, timestamp: '2026-12-02T00:01:00Z', message: { content: [{ type: 'text', text: answer }] } },
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', now]).code, 0);
  const quoted = hook(`${answer}\n이거 어떻게 생각해?`);
  assert.equal(quoted.code, 0, quoted.err);
  assert.doesNotMatch(quoted.out, /<memory hits/);
  assert.match(quoted.out, /<memory reminder>/);
  // 인용이 아닌 같은 낱말은 그대로 검색한다
  assert.match(hook('결제 정산 배치 재시도 로직 점검 타임아웃 원인 다시').out, /<memory hits/);
});

test('auto-recall: 긴 질문(머리말이 예산보다 김)에서도 이어하기·확정 규칙·찾은 원문을 싣는다', () => {
  const home = tmpHome();
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'prev.jsonl');
  const at = (sessionId, ts, role, text) => ({ type: role, sessionId, cwd: repo, timestamp: ts, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } });
  fs.writeFileSync(file, `${[
    at('older', '2026-11-20T00:00:00Z', 'user', 'quartzite 결제 오류의 원인은 시간대 변환이었다'),
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  fs.writeFileSync(file, `${[
    at('prev', '2026-12-01T00:00:00Z', 'user', '로그인 화면 고쳐줘'),
    at('prev', '2026-12-01T00:01:00Z', 'assistant', '다음은 회원가입 화면입니다.'),
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.equal(alc(home, ['import-transcript', '--bank', 'h', '--file', file]).code, 0);
  assert.equal(alc(home, ['apply', '--bank', 'h', '--ops', JSON.stringify([{ op: 'ADD', kind: 'constraint', subject: '배포 규칙', body: '금요일에는 배포하지 않는다', certainty: 'confirmed' }, { op: 'ADD', kind: 'fact', subject: 'quartzite 결제 오류', body: '서머타임 규칙이 빠져 있었다', certainty: 'inferred' }])]).code, 0);
  const long = `quartzite 결제 ${Array.from({ length: 1200 }, (_, i) => `낱말${i}`).join(' ')}`;
  for (const budget of [700, 1000, 3000]) {
    const r = alc(home, ['auto-recall', '--bank', 'h', '--budget', String(budget)], JSON.stringify({ prompt: long, session_id: `n${budget}`, cwd: repo }));
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /INVALID_INPUT/, `budget ${budget}`);
    assert.match(r.out, /다음은 회원가입 화면입니다/, `이어하기 (budget ${budget})`);
    assert.match(r.out, /금요일에는 배포하지 않는다/, `확정 규칙 (budget ${budget})`);
    assert.match(r.out, /서머타임 규칙이 빠져 있었다/, `상태 항목 (budget ${budget})`);
    assert.match(r.out, /시간대 변환이었다/, `찾은 원문 (budget ${budget})`);
    assert.ok(estimateTokens(r.out) <= budget + 60, `budget ${budget}: ${estimateTokens(r.out)}`);
    assert.doesNotMatch(r.out, /낱말200/, '질문을 다시 싣지 않는다');
  }
});
