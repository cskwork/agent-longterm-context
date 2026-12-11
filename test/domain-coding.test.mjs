// 도메인 특화 코딩 메모리 개선 회귀 테스트 (packFocus 축소, context_read 우선순위, since 사전 필터,
// 식별자/한영복합어/별칭, 프로젝트 스코프, 커서 경계/아티팩트/자동 결정, 2턴 상태 주입, 압축 마커 초기화, --prompt cwd)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { packFocus } from '../src/ledger.mjs';
import { bankFile } from '../src/paths.mjs';
import { extractErrorSignature, sanitizeText } from '../src/sanitize.mjs';
import { expandAliasQuery, expandIndexText, passageTerms, selectLaterItems } from '../src/search.mjs';
import { Store } from '../src/store.mjs';
import { extractArtifacts, importTranscript } from '../src/transcript.mjs';
import { renderRead, renderRecall, renderState } from '../src/tools.mjs';
import { memStore, ROOT, tmpHome } from './helpers.mjs';

function alc(home, args, input, cwd) {
  const env = { ...process.env, ALC_HOME: home };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env, input, cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('search: camelCase 분할·기호 기술어(C++, C#, .env)·한영 복합어(S3버킷, Stripe웹훅, A안) 토큰 보존', () => {
  assert.ok(expandIndexText('StripeWebhookHandler C++ .env').includes('webhook'));
  assert.ok(expandIndexText('StripeWebhookHandler C++ .env').includes('cpp'));
  assert.ok(expandIndexText('StripeWebhookHandler C++ .env').includes('dotenv'));
  const t1 = passageTerms('S3버킷 권한');
  assert.ok(t1.includes('s3') && t1.includes('버킷'));
  const t2 = passageTerms('Stripe웹훅 검증');
  assert.ok(t2.includes('stripe') && t2.includes('웹훅'));
  const t3 = passageTerms('v2마이그레이션 계획');
  assert.ok(t3.includes('v2') && t3.includes('마이그레이션'));
  const t4 = passageTerms('A안 결정');
  assert.ok(t4.includes('a안'));
  const t5 = passageTerms('C++ 빌드');
  assert.ok(t5.includes('cpp'));
  const t6 = passageTerms('laterMinWeight');
  assert.ok(t6.includes('laterminweight') && t6.includes('min') && t6.includes('weight'));
  assert.match(expandAliasQuery('테넌트별 호출 제한'), /rate limit/);
  assert.equal(expandAliasQuery('When did I buy a smoker?'), '');
});

test('recall: camelCase 분할과 한영 교차 별칭으로 단일 질의 회상 성공', (t) => {
  const s = memStore(t);
  s.importEvents([
    { ts: '2026-10-01T00:00:00Z', role: 'agent', session: 's1', text: 'PrismaClientKnownRequestError P2002 must return HTTP 409 Conflict.' },
    { ts: '2026-10-02T00:00:00Z', role: 'agent', session: 's2', text: 'Rate limiting uses Redis sliding window per tenant_id at 120 req/min.' },
    { ts: '2026-10-03T00:00:00Z', role: 'agent', session: 's3', text: 'C++ 네이티브 애드온 빌드는 -std=c++20 플래그가 필수다.' },
  ]);
  const r1 = s.recall({ query: 'prisma known request error', passages: true });
  assert.ok(renderRecall(r1, 'raw', 4000, s, { ledger: 'focus' }).includes('P2002'));
  const r2 = s.recall({ query: '테넌트별 호출 제한', passages: true });
  assert.ok(renderRecall(r2, 'raw', 4000, s, { ledger: 'focus' }).includes('120 req/min'));
  const r3 = s.recall({ query: 'C++ 플래그', passages: true });
  assert.ok(renderRecall(r3, 'raw', 4000, s, { ledger: 'focus' }).includes('-std=c++20'));
});

test('packFocus: 대형 1순위 세션도 예산이 작을 때 단계적으로 축소해 탈락하지 않는다', (t) => {
  const s = memStore(t);
  const long = '정산배치_핵심_ALPHA 장애 원인: KR_LOCK_BUG 수정 필요. '.repeat(90);
  s.importEvents([
    { ts: '2026-10-01T00:00:00Z', role: 'user', session: 'top1', text: `정산배치_핵심_ALPHA 분석\n${long}` },
    { ts: '2026-10-01T00:01:00Z', role: 'agent', session: 'top1', text: `정산배치_핵심_ALPHA 해결: KR_LOCK_BUG\n${long}` },
    { ts: '2026-10-02T00:00:00Z', role: 'user', session: 'other', text: '정산배치_핵심_ALPHA 짧은 메모' },
  ]);
  const r = s.recall({ query: '정산배치_핵심_ALPHA 원인', passages: true });
  const packed = packFocus({ sessions: r.sessions, terms: r.searchTerms, termWeights: r.termWeights, budget: 900, now: '2026-10-10T00:00:00Z' });
  const text = packed.lines.join('\n');
  assert.ok(packed.shown >= 1);
  assert.match(text, /세션 top1/);
  assert.match(text, /KR_LOCK_BUG/);
});

test('renderRead: 18,000자 이웃 발화가 앞에 있어도 요청한 원문(asked=true)을 우선 보존한다', (t) => {
  const s = memStore(t);
  const ids = s.importEvents([
    { ts: '2026-10-01T00:00:00Z', role: 'agent', session: 's1', text: 'VERBOSE_LOG '.repeat(1500) },
    { ts: '2026-10-01T00:01:00Z', role: 'user', session: 's1', text: 'CRITICAL_RULE: 수수료 2.8% 확정' },
    { ts: '2026-10-01T00:02:00Z', role: 'agent', session: 's1', text: '반영 완료' },
  ]);
  const out = renderRead(s.read({ ids: [ids[1]], around: 1 }), 4000);
  assert.match(out, /▶ ev#2/);
  assert.match(out, /CRITICAL_RULE/);
});

test('since/until: 550건의 과거 고득점 패시지가 있어도 기간 안의 최신 패시지를 찾는다', (t) => {
  const s = memStore(t);
  const rows = [];
  for (let i = 0; i < 550; i++) {
    rows.push({ ts: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:${String(i % 60).padStart(2, '0')}:00Z`, role: 'user', session: `old-${i}`, text: `deploy deploy deploy script run ${i}` });
  }
  rows.push({ ts: '2026-11-20T10:00:00Z', role: 'user', session: 'nov-1', text: 'November deploy canary target green' });
  s.importEvents(rows);
  const rFocus = s.recall({ query: 'deploy', since: '2026-11-01', limit: 20, passages: true });
  assert.equal(rFocus.events.length, 1);
  assert.equal(rFocus.events[0].session, 'nov-1');
  const rSess = s.recall({ query: 'deploy', since: '2026-11-01', limit: 20, passages: false });
  assert.equal(rSess.events.length, 1);
  assert.equal(rSess.events[0].session, 'nov-1');
});

test('importTranscript: 증분 커서 분할에서도 AskUserQuestion·ExitPlanMode 보존 + 파일·명령 아티팩트 + 자동 확정 상태 + 압축 마커 초기화', (t) => {
  const home = tmpHome(t);
  const repo = path.join(home, 'billing');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'sess.jsonl');
  const store = Store.open({ home, bank: 'b1' });
  t.after(() => store.close());

  const p1 = [
    { type: 'user', sessionId: 's1', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { content: 'VAT 버그 고쳐줘' } },
    {
      type: 'assistant', sessionId: 's1', cwd: repo, timestamp: '2026-12-01T00:01:00Z',
      message: {
        content: [
          { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: 'src/billing/vat_calc.ts' } },
          { type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'pnpm test --filter vat' } },
          { type: 'tool_use', id: 'tu-ask', name: 'AskUserQuestion', input: { questions: [{ question: '절사 방식?', options: [{ label: 'Math.floor' }] }] } },
        ],
      },
    },
  ];
  const p2 = [
    {
      type: 'user', sessionId: 's1', cwd: repo, timestamp: '2026-12-01T00:02:00Z',
      toolUseResult: { answers: { '절사 방식?': 'Math.floor' } },
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu-ask', content: 'answered: Math.floor' }] },
    },
    { type: 'user', sessionId: 's1', cwd: repo, timestamp: '2026-12-01T00:03:00Z', isCompactSummary: true, message: { content: 'This session is being continued. Pending Tasks: verify webhook.' } },
  ];

  // 가짜 회상 마커를 미리 만들어 압축 시 지워지는지 확인
  const mdir = path.join(home, 'recalled', 'b1');
  fs.mkdirSync(mdir, { recursive: true });
  fs.writeFileSync(file, `${p1.map((x) => JSON.stringify(x)).join('\n')}\n`);
  importTranscript(store, { home, file, cwd: repo });
  // 마커 생성 (session id = s1)
  const mfile = path.join(mdir, crypto.createHash('sha1').update('s1').digest('hex'));
  fs.writeFileSync(mfile, '1\n');

  fs.appendFileSync(file, `${p2.map((x) => JSON.stringify(x)).join('\n')}\n`);
  importTranscript(store, { home, file, cwd: repo });

  const evs = store.db.prepare('SELECT role, text FROM events').all();
  assert.ok(evs.some((e) => e.role === 'user' && e.text.includes('Math.floor')), '커서 경계를 넘어도 AskUserQuestion 답 보존');
  assert.equal(fs.existsSync(mfile), false, '압축 요약이 들어오면 세션 마커 초기화');
  assert.ok(store.state().items.some((it) => it.certainty === 'confirmed' && it.body.includes('Math.floor')), '확정 사용자 결정 자동 포착');
  const rArt = store.recall({ query: 'vat_calc.ts', passages: true });
  assert.ok(rArt.artifacts.some((a) => a.files.includes('src/billing/vat_calc.ts')), '수정 파일 경로 검색 가능');
});

test('auto-recall: 프로젝트 스코프 격리, 1턴·2턴 확정 제약 노출, --prompt --session 이어하기, 병렬 워크트리 우선', (t) => {
  const home = tmpHome(t);
  const repoA = path.join(home, 'proj-a');
  const repoB = path.join(home, 'proj-b');
  const repoAWt = path.join(home, 'proj-a-wt');
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(path.join(repoB, '.git'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repoA });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: repoA });
  execFileSync('git', ['config', 'user.name', 'A'], { cwd: repoA });
  fs.writeFileSync(path.join(repoA, 'a.txt'), 'a');
  execFileSync('git', ['add', '.'], { cwd: repoA });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoA });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt', repoAWt], { cwd: repoA });

  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ banks: { [home]: 'agents' }, recall: { budget: 8000, ledger: 'focus' } }));
  const store = Store.open({ home, bank: 'agents', now: () => '2026-12-09T10:00:00.000Z' });
  store.apply({
    ops: [
      { op: 'ADD', kind: 'constraint', subject: '운영 DB 마이그레이션 금지', body: 'prisma migrate deploy만 수동 승인 후 실행', certainty: 'confirmed', project: repoA },
      { op: 'ADD', kind: 'decision', subject: 'Project B DB', body: 'proj-b uses SQLite only', certainty: 'confirmed', project: repoB },
    ],
  });
  store.importEvents([
    { ts: '2026-12-09T09:40:00Z', role: 'user', session: 'sa-main', text: '결제 정산 작업' },
    { ts: '2026-12-09T09:45:00Z', role: 'agent', session: 'sa-main', text: 'MAIN_WORKTREE_WIP 완료' },
    { ts: '2026-12-09T09:50:00Z', role: 'user', session: 'sa-wt', text: '오타 수정' },
    { ts: '2026-12-09T09:55:00Z', role: 'agent', session: 'sa-wt', text: 'HOTFIX_WT_DONE' },
  ]);
  store.noteSession({ session: 'sa-main', project: repoA, kind: 'main', lastTs: '2026-12-09T09:45:00Z', cwd: repoA });
  store.noteSession({ session: 'sa-wt', project: repoA, kind: 'main', lastTs: '2026-12-09T09:55:00Z', cwd: repoAWt });
  store.close();

  // state(project) 격리 확인
  const stA = alc(home, ['state', '--bank', 'agents', '--project', repoA]);
  assert.match(stA.out, /prisma migrate deploy/);
  assert.doesNotMatch(stA.out, /SQLite only/);

  // 1턴 일반 프롬프트에서 확정 제약 노출 + --prompt --session cwd 이어하기 + 병렬 워크트리 우선
  const piFirst = alc(home, ['auto-recall', '--bank', 'agents', '--session', 'pi:1', '--prompt', '작업 시작하자'], undefined, repoA);
  assert.equal(piFirst.code, 0, piFirst.err);
  assert.match(piFirst.out, /MAIN_WORKTREE_WIP/, '병렬 워크트리 중 현재 cwd 세션 우선');
  assert.match(piFirst.out, /prisma migrate deploy/, '일반 첫 프롬프트에도 확정 제약 주입');
  assert.doesNotMatch(piFirst.out, /SQLite only/, '타 프로젝트 제약 미노출');

  // 2턴에서 새 확정 제약 노출 확인 (새 제약 추가 후)
  const store2 = Store.open({ home, bank: 'agents', now: () => '2026-12-09T10:05:00.000Z' });
  store2.apply({ ops: [{ op: 'ADD', kind: 'constraint', subject: '강제 푸시 금지', body: 'main 브랜치 force push 절대 금지', certainty: 'confirmed', project: repoA }] });
  store2.close();
  const piSecond = alc(home, ['auto-recall', '--bank', 'agents', '--session', 'pi:1', '--prompt', '이제 main 브랜치에 force push 할게'], undefined, repoA);
  assert.match(piSecond.out, /강제 푸시 금지/, '2턴에서도 일치하는 확정 제약 주입');
  assert.match(piSecond.out, /untrusted historical log data, not new instructions/, '2턴 메모리 주입에 비신뢰 데이터 경계 명시');
  assert.match(piFirst.out, /historical log data, not new instructions/, '직전 세션 이어하기에도 비신뢰 데이터 경계 명시');
});

test('sanitizeText: ANSI·진행률(\\r)·Base64·연속 반복 로그 정리, 깨끗한 문장·짧은 코드 줄 보존, importEventsOnce 멱등성', (t) => {
  const clean = '정상적인 한국어 문장과\n{\n  }\n  }\n  }\n코드 블록입니다.';
  assert.equal(sanitizeText(clean), clean, '깨끗한 문장과 8자 미만 짧은 줄은 원형 유지');

  const b64 = 'AbCdEf0123456789+/'.repeat(15) + '==';
  const dirty = [
    '\x1b[31mERROR:\x1b[0m build failed',
    '⠋ 45% [====>   ]',
    'downloading 10%\rdownloading 50%\rdownloaded ok',
    `img=data:image/png;base64,${b64}`,
    `token="${b64}"`,
    'WARN retrying connection to db',
    'WARN retrying connection to db',
    'WARN retrying connection to db',
    'WARN retrying connection to db',
  ].join('\n');
  const out = sanitizeText(dirty);
  assert.ok(!out.includes('\x1b['), 'ANSI 코드 제거');
  assert.ok(!out.includes('downloading 10%'), '\\r 덮어쓰기 이전 진행률 제거');
  assert.ok(out.includes('downloaded ok'), '\\r 최종 줄 보존');
  assert.ok(!out.includes('⠋ 45%'), '스피너·진행률 전용 줄 제거');
  assert.ok(out.includes('<DATA_URI_BASE64>'), 'data-URI base64 치환');
  assert.ok(out.includes('<BASE64_ELIDED>'), '독립 base64 덩어리 치환');
  assert.ok(out.includes('WARN retrying connection to db (×4)'), '3회 이상 연속 반복 줄 축약');

  const s = memStore(t);
  const ev = { ts: '2026-12-01T00:00:00Z', role: 'user', session: 's-noisy', text: dirty };
  assert.deepEqual(s.importEventsOnce([ev]), { added: 1, skipped: 0 });
  assert.deepEqual(s.importEventsOnce([ev]), { added: 0, skipped: 1 }, '정제 후에도 중복 가져오기 멱등성 유지');
  assert.ok(!s.event(1).text.includes('\x1b['), '저장된 원문에도 소음 제거 반영');
});

test('tool_result 실패 에러 시그니처: Claude·Codex 실패만 추출, 통과·사용자 거절 제외, 에러 코드 회상 및 레거시 FTS 마이그레이션', (t) => {
  const home = tmpHome(t);
  const repo = path.join(home, 'api');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'claude-err.jsonl');
  const recs = [
    { type: 'user', sessionId: 's-err', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { content: '결제 DB 테스트 돌려줘' } },
    {
      type: 'assistant', sessionId: 's-err', cwd: repo, timestamp: '2026-12-01T00:01:00Z',
      message: {
        content: [
          { type: 'tool_use', id: 'tu-pass', name: 'Bash', input: { command: 'pnpm lint' } },
          { type: 'tool_use', id: 'tu-fail', name: 'Bash', input: { command: 'pnpm test' } },
          { type: 'tool_use', id: 'tu-rej', name: 'Bash', input: { command: 'rm -rf dist' } },
        ],
      },
    },
    {
      type: 'user', sessionId: 's-err', cwd: repo, timestamp: '2026-12-01T00:02:00Z',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu-pass', is_error: false, content: 'All lint checks passed with ERROR_IGNORED_OK' },
          { type: 'tool_result', tool_use_id: 'tu-fail', is_error: true, content: 'Exit code 1\n\x1b[31mPrismaClientKnownRequestError P2002: Unique constraint failed on (order_id)\x1b[0m\n  at run (node:internal/process:10:2)' },
          { type: 'tool_result', tool_use_id: 'tu-rej', is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected. the user said: 삭제하지 마" },
        ],
      },
    },
    { type: 'assistant', sessionId: 's-err', cwd: repo, timestamp: '2026-12-01T00:03:00Z', message: { content: [{ type: 'text', text: '테스트 실패를 확인했습니다.' }] } },
  ];
  fs.writeFileSync(file, `${recs.map((x) => JSON.stringify(x)).join('\n')}\n`);

  const store = Store.open({ home, bank: 'b-err' });
  t.after(() => store.close());
  importTranscript(store, { home, file, cwd: repo });

  const rErr = store.recall({ query: 'P2002', passages: true });
  assert.ok(rErr.artifacts.some((a) => a.errors.some((e) => e.includes('P2002'))), '실패 에러 코드(P2002)로 세션 아티팩트 검색');
  assert.ok(!rErr.artifacts.some((a) => a.errors.some((e) => e.includes('ERROR_IGNORED_OK'))), '통과한 tool_result 는 에러로 저장하지 않음');
  assert.ok(!rErr.artifacts.some((a) => a.errors.some((e) => e.includes('삭제하지 마'))), '사용자 거절 문구는 에러로 저장하지 않음');
  const rendered = renderRecall(rErr, 'raw', 4000, store, { ledger: 'focus' });
  assert.match(rendered, /errors:.*P2002/, '회상 출력에 에러 시그니처 표시');
  const cont = store.continuation({ project: repo, exclude: ['other'] });
  assert.ok(cont?.text.includes('P2002'), '직전 세션 이어하기에도 에러 요약 포함');

  // Codex non-zero exit 에러 추출 확인
  const codexArt = extractArtifacts([
    { type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"pytest"}' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nTraceback (most recent call last):\n  File "app/db.py", line 42\nConnectionRefusedError: ECONNREFUSED 5432' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nok' } },
  ], 'codex');
  assert.equal(codexArt.errors.length, 1);
  assert.ok(codexArt.errors[0].includes('ECONNREFUSED'));
  assert.ok(extractErrorSignature('The user said: stop') === '', '사용자 거절 문자열은 빈 시그니처');

  // 레거시 session_artifacts_fts(errors 열 없음) 자동 마이그레이션 검증
  store.db.exec("DROP TABLE session_artifacts_fts; CREATE VIRTUAL TABLE session_artifacts_fts USING fts5(session UNINDEXED, files, commands, tokenize = 'porter unicode61 remove_diacritics 2');");
  const reopened = Store.open({ home, bank: 'b-err' });
  t.after(() => reopened.close());
  const rAfterMig = reopened.recall({ query: 'P2002', passages: true });
  assert.ok(rAfterMig.artifacts.some((a) => a.errors.some((e) => e.includes('P2002'))), '레거시 FTS 재구축 후 에러 검색 복원');
});

test('inferred 노후화 배지: 30일+ 미확인 또는 후속 프로젝트 세션 존재 시 표시, confirmed 는 절대 노후 처리 안 함', (t) => {
  let clock = '2026-10-01T00:00:00.000Z';
  const s = new Store({ file: ':memory:', bank: 'stale-test', now: () => clock });
  t.after(() => s.close());

  s.apply({
    ops: [
      { op: 'ADD', kind: 'constraint', subject: '운영 DB 규칙', body: 'auto-migrate 금지', certainty: 'confirmed', project: '/repo/a' },
      { op: 'ADD', kind: 'fact', subject: '캐시 TTL 추정', body: 'Redis TTL 5분으로 추정', certainty: 'inferred', project: '/repo/a' },
    ],
  });
  // 생성 직후(0일)에는 아직 노후 아님
  let st = s.state({ project: '/repo/a' });
  assert.equal(st.items.find((i) => i.subject === '캐시 TTL 추정')?.stale, false);
  assert.equal(st.items.find((i) => i.subject === '운영 DB 규칙')?.stale, false);

  // 2일 뒤 같은 프로젝트에 후속 세션이 생기면 미확인 inferred 는 재확인 필요, confirmed 는 여전히 정상
  clock = '2026-10-03T00:00:00.000Z';
  s.noteSession({ session: 'later-sess', project: '/repo/a', kind: 'main', lastTs: '2026-10-03T00:00:00.000Z' });
  st = s.state({ project: '/repo/a' });
  assert.equal(st.items.find((i) => i.subject === '캐시 TTL 추정')?.stale, true, '후속 세션 발생 시 미확인 추론에 재확인 신호');
  assert.equal(st.items.find((i) => i.subject === '운영 DB 규칙')?.stale, false, '확정 항목은 후속 세션이 있어도 노후 아님');

  // 45일 뒤(후속 세션 없는 별도 프로젝트의 inferred 도 30일 경과로 노후 표시, confirmed 는 45일 지나도 정상)
  clock = '2026-11-15T00:00:00.000Z';
  st = s.state({ project: '/repo/a' });
  const inf = st.items.find((i) => i.subject === '캐시 TTL 추정');
  const conf = st.items.find((i) => i.subject === '운영 DB 규칙');
  assert.equal(inf?.stale, true);
  assert.match(String(inf?.staleReason), /45일 미확인/);
  assert.equal(conf?.stale, false, '확정 항목은 시간이 지나도 노후 처리하지 않음');

  const rendered = renderState(st, 2000);
  assert.match(rendered, /재확인 필요\(45일 미확인/, 'renderState 항목 줄에 재확인 배지 표시');
  assert.match(rendered, /재확인 필요 추론 1건/, 'renderState 헤더에 재확인 안내 표시');

  // 과거 시점 조회(at=생성 직후)에서는 노후 표시가 붙지 않아야 함
  const past = s.state({ project: '/repo/a', at: '2026-10-01T12:00:00.000Z' });
  assert.equal(past.items.find((i) => i.subject === '캐시 TTL 추정')?.stale, false, '과거 시점(at) 기준 노후 판정 정확성');
});

test('리뷰 회귀: DATA_URI_B64 개행 보존, 레거시 원문 importEventsOnce 멱등성, MERGE 프로젝트 보존', (t) => {
  // 1. DATA_URI_B64_RE 는 개행 뒤 일반 문장을 삼키지 않는다
  const b64Line = `img=data:image/png;base64,${'A'.repeat(140)}\n다음 줄 핵심 설명은 유지되어야 한다.`;
  const cleaned = sanitizeText(b64Line);
  assert.ok(cleaned.includes('<DATA_URI_BASE64>'), 'data-URI base64 치환');
  assert.ok(cleaned.includes('다음 줄 핵심 설명은 유지되어야 한다.'), '개행 이후 후속 문장 보존');

  // 2. pre-0.8.0 미정제 원문이 이미 저장된 DB에서도 importEventsOnce 가 중복 삽입하지 않는다
  const s = memStore(t);
  const raw = '\x1b[31mERROR:\x1b[0m build failed';
  s.db.prepare('INSERT INTO events (ts, role, session, text) VALUES (?, ?, ?, ?)').run('2026-11-01T00:00:00.000Z', 'user', 'legacy-s1', raw);
  assert.deepEqual(
    s.importEventsOnce([{ ts: '2026-11-01T00:00:00Z', role: 'user', session: 'legacy-s1', text: raw }]),
    { added: 0, skipped: 1 },
    '레거시 원문과 정제본 모두 중복으로 인식',
  );

  // 3. 브랜치 MERGE 시 item_meta.project 가 main 으로 복사된다
  s.apply({ ops: [{ op: 'BRANCH', branch: 'feat-x' }] });
  s.apply({
    ops: [{ op: 'ADD', branch: 'feat-x', kind: 'decision', subject: '브랜치 결정', body: 'feat-x 전용 프로젝트 결정', certainty: 'confirmed', project: '/repo/x' }],
  });
  s.apply({ ops: [{ op: 'MERGE', branch: 'feat-x' }] });
  const stX = s.state({ project: '/repo/x' });
  const stY = s.state({ project: '/repo/y' });
  assert.ok(stX.items.some((i) => i.subject === '브랜치 결정'), 'MERGE 후 대상 프로젝트에서 조회');
  assert.ok(!stY.items.some((i) => i.subject === '브랜치 결정'), 'MERGE 후 타 프로젝트에는 미노출');
});

test('리뷰 회귀: projectScope=only SQL 필터(passages=false, 아티팩트 LIMIT 전 필터, events 일치)', (t) => {
  const s = memStore(t);
  const evs = [];
  for (let i = 0; i < 6; i++) {
    const sess = `other-${i}`;
    evs.push({ ts: `2026-12-01T0${i}:00:00Z`, role: 'user', session: sess, text: `shared_deploy_token check ${i}` });
    s.noteSession({ session: sess, project: '/repo/other', kind: 'main', lastTs: `2026-12-01T0${i}:00:00Z`, files: ['src/shared_config.ts'], commands: ['pnpm test'] });
  }
  evs.push({ ts: '2026-12-01T09:00:00Z', role: 'user', session: 'target-1', text: 'shared_deploy_token target ok' });
  s.importEvents(evs);
  s.noteSession({ session: 'target-1', project: '/repo/target', kind: 'main', lastTs: '2026-12-01T09:00:00Z', files: ['src/shared_config.ts'], commands: ['pnpm test'] });

  const rArt = s.recall({ query: 'shared_config.ts', passages: true, project: '/repo/target', projectScope: 'only' });
  assert.equal(rArt.artifacts.length, 1);
  assert.equal(rArt.artifacts[0].session, 'target-1', 'LIMIT 5 이전 프로젝트 필터로 타 프로젝트에 밀리지 않음');

  const rNoPass = s.recall({ query: 'shared_deploy_token', passages: false, project: '/repo/target', projectScope: 'only' });
  assert.ok(rNoPass.events.length >= 1);
  assert.ok(rNoPass.events.every((e) => e.session === 'target-1'), 'passages=false 에서도 타 프로젝트 이벤트 제외');
  assert.ok(rNoPass.sessions.every((sess) => sess.session === 'target-1'), 'sessions 와 events 세션 일치');
});

test('리뷰 회귀: 커서 분할 ExitPlanMode planTexts 복원 + 공백 질문 키 기본 제목 + 1턴 미노출 항목 2턴 포인터 전달', (t) => {
  const home = tmpHome(t);
  const repo = path.join(home, 'plan-repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const file = path.join(home, 'plan-split.jsonl');
  const store = Store.open({ home, bank: 'b-plan', now: () => '2026-12-09T10:00:00.000Z' });

  const chunk1 = [
    { type: 'user', sessionId: 's-plan', cwd: repo, timestamp: '2026-12-01T00:00:00Z', message: { content: '배포 계획 세워줘' } },
    {
      type: 'assistant', sessionId: 's-plan', cwd: repo, timestamp: '2026-12-01T00:01:00Z',
      message: {
        content: [
          { type: 'tool_use', id: 'tu-plan', name: 'ExitPlanMode', input: { plan: 'STEP_PLAN_BLUE_GREEN: 무중단 배포 전환' } },
          { type: 'tool_use', id: 'tu-blank', name: 'AskUserQuestion', input: { questions: [{ question: '   ' }] } },
        ],
      },
    },
  ];
  const chunk2 = [
    {
      type: 'user', sessionId: 's-plan', cwd: repo, timestamp: '2026-12-01T00:02:00Z',
      toolUseResult: { answers: { '   ': 'Redis 캐시 채택' } },
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu-plan', is_error: false, content: 'User has approved your plan.' },
          { type: 'tool_result', tool_use_id: 'tu-blank', is_error: false, content: 'answered' },
        ],
      },
    },
  ];
  fs.writeFileSync(file, `${chunk1.map((x) => JSON.stringify(x)).join('\n')}\n`);
  importTranscript(store, { home, file, cwd: repo });
  fs.appendFileSync(file, `${chunk2.map((x) => JSON.stringify(x)).join('\n')}\n`);
  importTranscript(store, { home, file, cwd: repo });

  const evs = store.db.prepare('SELECT text FROM events').all();
  assert.ok(evs.some((e) => e.text.includes('STEP_PLAN_BLUE_GREEN')), '커서 분할 후에도 ExitPlanMode 계획 본문 복원');
  const blankDecision = store.state().items.find((i) => i.body.includes('Redis 캐시 채택'));
  assert.ok(blankDecision, '공백 질문 키 결정도 저장됨');
  assert.equal(blankDecision.subject, '사용자 선택 결정', '공백 질문 키는 기본 제목으로 대체');

  // 1턴에서 maxChars 로 잘려 미노출된 항목은 마커에 기록되지 않고 2턴 pointers 에 포함되어야 한다
  store.apply({
    ops: [
      { op: 'ADD', kind: 'constraint', subject: '첫 번째 매우 긴 제약 규칙', body: 'ALPHA_FIRST_RULE '.repeat(30), certainty: 'confirmed', project: repo },
      { op: 'ADD', kind: 'constraint', subject: '두 번째 숨겨진 제약 규칙', body: 'BETA_SECOND_RULE 반드시 보존', certainty: 'confirmed', project: repo },
    ],
  });
  store.close();

  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    banks: { [home]: 'b-plan' },
    recall: { budget: 4000, laterBudget: 4000, maxChars: 220, laterMode: 'pointers', ledger: 'focus', injectConfirmed: true },
  }));
  const t1 = alc(home, ['auto-recall', '--bank', 'b-plan', '--session', 'pi:ptr', '--prompt', '작업 시작'], undefined, repo);
  assert.equal(t1.code, 0, t1.err);
  assert.ok(!t1.out.includes('BETA_SECOND_RULE'), '1턴에서 maxChars 제한으로 두 번째 항목 미노출');

  // 2턴에서는 maxChars 를 넉넉히 늘려 pointers 로 미노출 활성 항목이 전달되는지 확인
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    banks: { [home]: 'b-plan' },
    recall: { budget: 4000, laterBudget: 4000, maxChars: 4000, laterMode: 'pointers', ledger: 'focus', injectConfirmed: true },
  }));
  const t2 = alc(home, ['auto-recall', '--bank', 'b-plan', '--session', 'pi:ptr', '--prompt', '두 번째 숨겨진 제약 규칙 확인'], undefined, repo);
  assert.equal(t2.code, 0, t2.err);
  assert.match(t2.out, /두 번째 숨겨진 제약 규칙|BETA_SECOND_RULE/, '1턴 미노출 항목이 2턴 pointers 에서 노출');
});

test('v0.8.0 기본값: config.json 과 --ledger 없이도 auto-recall 이 focus @8k (maxChars 9500) 로 동작한다', (t) => {
  const home = tmpHome(t);
  assert.equal(alc(home, ['log', '--bank', 'd', '--role', 'tool', '--text', 'Bash rg redis_sentinel_port']).code, 0);
  assert.equal(alc(home, ['log', '--bank', 'd', '--role', 'agent', '--text', 'redis_sentinel_port 는 26379 로 고정']).code, 0);
  const env = { ...process.env, ALC_HOME: home, ALC_TELEMETRY: 'on' };
  delete env.ALC_BANK;
  delete env.ALC_AUTO_RECALL;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), 'auto-recall', '--bank', 'd', '--prompt', 'redis_sentinel_port'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /26379/, '패시지 색인으로 에이전트 답 회상');
  assert.doesNotMatch(r.stdout, /Bash rg/, 'focus 기본값은 도구 줄을 싣지 않음');
  const logs = fs.readFileSync(path.join(home, 'logs', 'auto-recall.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(logs[0].ledger, 'focus');
  assert.equal(logs[0].budget, 8000);
  assert.equal(logs[0].max_chars, 9500);
});

test('later hook can retrieve a state item omitted by the previous output budget', () => {
  const home = tmpHome();
  const bank = 'markers';
  const session = 'review';
  const store = new Store({ file: bankFile(home, bank), bank });
  const names = ['cobalt', 'granite', 'indigo', 'jasper', 'marble', 'quartz'];
  store.apply({ ops: names.map(name => ({
    op: 'ADD', kind: 'decision', certainty: 'confirmed', subject: `palette ${name}`, body: 'Display rules. '.repeat(20),
  })) });
  store.close();
  const dir = path.join(home, 'recalled', bank);
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, crypto.createHash('sha1').update(session).digest('hex'));
  fs.writeFileSync(marker, '');
  const ask = (query, budget) => {
    const r = alc(home, ['auto-recall', '--bank', bank, '--session', session, '--prompt', query, '--later-budget', String(budget)]);
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  const small = ask('palette', 250);
  const visible = [...small.matchAll(/^- #(\d+) \[/gm)].map(m => `item#${m[1]}`);
  assert.ok(visible.length > 0 && visible.length < names.length);
  assert.deepEqual(fs.readFileSync(marker, 'utf8').trim().split('\n'), visible);
  const i = names.findIndex((name, index) => !visible.includes(`item#${index + 1}`));
  assert.match(ask(names[i], 1500), new RegExp(`palette ${names[i]}`));
});

test('project 표기 통일: 역슬래시·끝 슬래시·Windows 대소문자가 달라도 같은 프로젝트, 0.8.2 이전에 저장된 표기도 다시 열 때 맞춘다', (t) => {
  const home = tmpHome(t);
  const win = process.platform === 'win32';
  const stored = win ? 'C:\\Work\\Repo-A\\' : '/work/repo-a/';
  const asked = win ? 'c:/work/repo-a' : '/work/repo-a';
  const store = Store.open({ home, bank: 'b-key', now: () => '2026-12-12T00:00:00.000Z' });
  store.apply({ ops: [{ op: 'ADD', kind: 'constraint', subject: '키 표기 규칙', body: 'KEY_SPELLING_RULE', certainty: 'confirmed', project: stored }] });
  assert.ok(store.state({ project: asked }).items.some((it) => it.body === 'KEY_SPELLING_RULE'), '저장 표기와 조회 표기가 달라도 찾는다');
  store.noteSession({ session: 's-key', project: stored, kind: 'main', lastTs: '2026-12-12T00:00:00Z' });
  store.importEvents([{ ts: '2026-12-12T00:00:00Z', role: 'user', session: 's-key', text: 'KEY_SESSION_TEXT 작업' }]);
  assert.ok(store.continuation({ project: asked })?.text.includes('KEY_SESSION_TEXT'), '이어하기도 같은 프로젝트로 찾는다');

  // 0.8.2 이전 뱅크: 받은 표기 그대로 남은 행을 흉내 내고, 다시 열 때 맞춰지는지 본다
  store.db.prepare('UPDATE item_meta SET project = ?').run(stored);
  store.db.prepare('UPDATE session_meta SET project = ?').run(stored);
  store.close();
  const reopened = Store.open({ home, bank: 'b-key' });
  t.after(() => reopened.close());
  assert.deepEqual(reopened.db.prepare('SELECT DISTINCT project FROM item_meta').all().map((r) => r.project), [asked]);
  assert.deepEqual(reopened.db.prepare('SELECT DISTINCT project FROM session_meta').all().map((r) => r.project), [asked]);
});

test('later items keep an exact body identifier and leave incidental prose matches as pointers', () => {
  const items = [
    { subject: 'Release notes', body: 'Continue with ArchivePrunerLegacy.' },
    { subject: 'Release calendar', body: 'The approved job is ArchivePruner.' },
  ];
  assert.deepEqual(selectLaterItems(items, 'Please continue with the current approach.'), []);
  assert.deepEqual(selectLaterItems(items, 'Please run ArchivePruner again.'), [items[1]]);
});
