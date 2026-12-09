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
import { expandAliasQuery, expandIndexText, passageTerms } from '../src/search.mjs';
import { Store } from '../src/store.mjs';
import { importTranscript } from '../src/transcript.mjs';
import { renderRead, renderRecall } from '../src/tools.mjs';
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
});
