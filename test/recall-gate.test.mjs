// 자동 회상 정밀도 게이트(0.10.5): 약한 단위는 빼고 제목만 남기고, 강한 단위는 그대로 붙인다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { renderRecall } from '../src/tools.mjs';
import { bankFile } from '../src/paths.mjs';
import * as gate from '../src/recall-gate.mjs';
import { classifyUnits, contentTerms, gateThresholds, isFunctionForm, pruneRendered, support } from '../src/recall-gate.mjs';
import { ROOT, tmpHome } from './helpers.mjs';

function alc(home, args, env = {}) {
  const e = { ...process.env, ALC_HOME: home, ALC_TZ: 'UTC', ...env };
  delete e.ALC_BANK;
  delete e.ALC_AUTO_RECALL;
  if (!('ALC_RECALL_GATE' in env)) delete e.ALC_RECALL_GATE;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'alc.mjs'), ...args], { env: e, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/**
 * 40개 세션이 흔한 낱말 "deploy" 를 공유하고, 한 세션만 드문 낱말(zircon, falcon)을 담은 뱅크.
 * 상태 항목 둘: 드문 낱말을 담은 항목과 흔한 낱말만 담은 항목.
 */
function seedBank(home, bank = 'g') {
  const store = new Store({ file: bankFile(home, bank), bank });
  const events = [];
  for (let i = 0; i < 40; i++) {
    const session = `s${String(i).padStart(2, '0')}`;
    const ts = new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString();
    events.push({ role: 'user', session, ts, text: `deploy the service build number ${i} to staging and check the logs` });
    events.push({ role: 'agent', session, ts: new Date(Date.parse(ts) + 60000).toISOString(), text: `deploy ${i} finished; staging logs are clean` });
  }
  events.push({ role: 'user', session: 'strong', ts: '2026-12-01T10:00:00.000Z', text: 'zircon falcon migration must keep the old schema until the deploy freeze ends' });
  events.push({ role: 'agent', session: 'strong', ts: '2026-12-01T10:01:00.000Z', text: 'Recorded: zircon falcon migration keeps the old schema.' });
  store.importEvents(events);
  store.apply({ ops: [
    { op: 'ADD', kind: 'decision', certainty: 'confirmed', subject: 'zircon falcon schema rule', body: 'Keep the old schema during the zircon falcon migration.' },
    { op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'deploy note', body: 'Every deploy goes to staging first.' },
  ] });
  store.close();
}

test('한국어 활용형은 내용 낱말이 아니다', () => {
  for (const t of ['진행해서', '않나', '작성해줘', '검증해서', '있나', '하는']) assert.ok(isFunctionForm(t), t);
  for (const t of ['싱크', '하네스', '보고서', '상황판', '개선점', 'harness', 'a20-1664']) assert.ok(!isFunctionForm(t), t);
});

test('contentTerms: 가중치 기준 미만·활용형은 빼고, 원문에 없는 질의 낱말은 가장 드문 낱말로 본다', () => {
  const weights = new Map([['harness', 5.4], ['function', 1.2], ['진행해서', 9.0]]);
  assert.deepEqual(contentTerms(weights, 2.5, ['harness', 'cobalt'], 10), [['cobalt', 10], ['harness', 5.4]]);
});

test('support: 영어는 낱말 단위, 한국어·기호 낱말은 부분 문자열로 맞춘다', () => {
  const terms = [['harness', 5], ['싱크', 4], ['a20-1664', 6], ['art', 3]];
  const s = support('Harness 싱크를 마쳤다. ticket A20-1664 smart', terms);
  assert.deepEqual(s.matched.sort(), ['a20-1664', 'harness', '싱크']);
  assert.equal(s.weight, 15);
});

test('gateThresholds: 뱅크 크기에 맞추고, 설정 값이 있으면 그 값을 쓴다', () => {
  const th = gateThresholds(31237);
  assert.ok(th.minTermWeight > 2.4 && th.minTermWeight < 2.6, String(th.minTermWeight));
  assert.ok(th.minSupport > 4.9 && th.minSupport < 5.1, String(th.minSupport));
  assert.equal(gateThresholds(31237, { minSupport: 7 }).minSupport, 7);
});

test('pruneRendered: 약한 항목 줄·그 출처 줄·세션 묶음·작업 흔적 줄만 빼고, 빈 섹션 제목도 뺀다', () => {
  const text = [
    '# 회상: "q" (bank=b, 검색어 q)',
    '',
    '## 상태 항목',
    '- #1 [decision·확정] strong item: body',
    '- #2 [fact·추론] weak item: body',
    '',
    '## 항목의 출처 원문',
    '- ev#9 [user 2026-12-01 10:00] weak source (#2 의 출처)',
    '',
    '## 세션 작업 흔적 (수정 파일·명령·에러)',
    '- 세션 sw (2026-12-01): files: a.js',
    '',
    '## 원문 (세션별·날짜순)',
    '### 2026-12-01(화) 10:00 · 20일 전 · 세션 ss · 일치 1건',
    '▶ ev#10 user: strong hit',
    '',
    '### 2026-12-02(수) 10:00 · 19일 전 · 세션 sw · 일치 1건',
    '▶ ev#11 user: weak hit',
    '',
    '검색어에 걸린 묶음 2개 중 2개만 표시함(예산).',
  ].join('\n');
  const res = pruneRendered(text, { weakItems: new Set([2]), weakSessions: new Set(['sw']), weakArtifacts: new Set(['sw']) });
  assert.deepEqual(res.removed, { items: [2], sessions: ['sw'], artifacts: ['sw'] });
  assert.match(res.text, /- #1 \[/);
  assert.match(res.text, /세션 ss/);
  assert.doesNotMatch(res.text, /#2 |weak source|weak hit|세션 sw/);
  assert.doesNotMatch(res.text, /## 항목의 출처 원문|## 세션 작업 흔적/, '남은 줄이 없는 섹션 제목은 뺀다');
  // 약한 단위가 없으면 글이 바뀌지 않는다
  assert.equal(pruneRendered(text, { weakItems: new Set(), weakSessions: new Set(), weakArtifacts: new Set() }).text, text);
});

test('classifyUnits: 드문 낱말을 담은 단위는 강하고, 흔한 낱말만 담은 단위는 약하다', () => {
  const r = {
    items: [{ id: 1, subject: 'zircon rule', body: 'falcon' }, { id: 2, subject: 'deploy note', body: 'staging' }],
    sessions: [{ session: 'a', hits: [{ id: 5, session: 'a', text: 'zircon falcon' }] }, { session: 'b', hits: [{ id: 6, session: 'b', text: 'deploy staging' }] }],
    events: [],
    artifacts: [{ session: 'b', files: ['deploy.sh'], commands: [], errors: [] }],
    termWeights: new Map([['zircon', 4], ['falcon', 4], ['deploy', 0.7]]),
  };
  const u = classifyUnits(r, { minSupport: 5, minTermWeight: 2.5, maxWeight: 5 });
  assert.deepEqual([...u.weakItems], [2]);
  assert.deepEqual([...u.weakSessions], ['b']);
  assert.deepEqual([...u.weakArtifacts], ['b']);
});

test('auto-recall 첫 프롬프트: 강한 세션·항목은 붙이고, 흔한 낱말로만 걸린 세션·항목은 빼고 제목만 남긴다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon deploy status']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /<memory hits/);
  assert.match(on.out, /zircon falcon migration/, '강한 세션은 그대로');
  assert.match(on.out, /zircon falcon schema rule/, '강한 항목은 그대로');
  assert.doesNotMatch(on.out, /^- #\d+ \[fact·추론\] deploy note/m, '약한 항목은 본문으로 붙이지 않는다');
  assert.doesNotMatch(on.out, /세션 s\d\d ·/, '약한 세션 묶음은 붙이지 않는다');
  assert.match(on.out, /Possible matches \(weak, not attached\): .*#2 deploy note/, '약한 단위는 제목만 남긴다');

  // 게이트를 끄면 예전과 같다(약한 세션도 붙는다)
  const off = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon deploy status', '--no-gate']);
  assert.equal(off.code, 0, off.err);
  assert.match(off.out, /세션 s\d\d ·/);
  assert.doesNotMatch(off.out, /Possible matches \(weak/);
  const envOff = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon deploy status'], { ALC_RECALL_GATE: 'off' });
  assert.equal(envOff.out, off.out, 'ALC_RECALL_GATE=off 는 --no-gate 와 같다');
});

test('auto-recall: 강한 단위만 걸리면 게이트를 켜도 출력이 같다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon migration schema']);
  const off = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon migration schema', '--no-gate']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /zircon falcon/);
  assert.equal(on.out, off.out);
});

test('auto-recall: 약하게만 걸리면 기억 본문 없이 안내 한 줄만 붙인다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /<memory hits/);
  assert.match(on.out, /<memory pointer: past context may exist \(bank=g\) but every match was weak/);
  assert.match(on.out, /call context_recall/);
  assert.ok(on.out.length < 800, `안내는 짧아야 한다: ${on.out.length}자`);
  const off = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs', '--no-gate']);
  assert.match(off.out, /<memory hits/, '게이트가 없으면 예전처럼 붙인다');
});

test('auto-recall 이후 프롬프트: 약한 기억은 붙이지 않고 한 줄 안내에 제목을 남긴다', () => {
  const home = tmpHome();
  seedBank(home);
  const first = alc(home, ['auto-recall', '--bank', 'g', '--session', 'later', '--prompt', 'zircon falcon migration']);
  assert.equal(first.code, 0, first.err);
  const later = alc(home, ['auto-recall', '--bank', 'g', '--session', 'later', '--prompt', 'deploy staging logs', '--later-min-weight', '0.1']);
  assert.equal(later.code, 0, later.err);
  assert.doesNotMatch(later.out, /<memory hits/);
  assert.match(later.out, /<memory reminder>/);
  const laterOff = alc(home, ['auto-recall', '--bank', 'g', '--session', 'later-off', '--prompt', 'zircon falcon migration', '--no-gate']);
  assert.equal(laterOff.code, 0, laterOff.err);
  const again = alc(home, ['auto-recall', '--bank', 'g', '--session', 'later-off', '--prompt', 'deploy staging logs', '--later-min-weight', '0.1', '--no-gate']);
  assert.match(again.out, /<memory hits/, '게이트가 없으면 예전처럼 붙인다');
});

test('config recall.gate: false 로 끄고, 기준값 객체를 받고, 잘못된 기준값은 경고 뒤 기본값', () => {
  const home = tmpHome();
  seedBank(home);
  const write = (gate) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ recall: { gate } }));
  write(false);
  const off = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.match(off.out, /<memory hits/);
  write({ minSupport: 0, minTermWeight: 0 });
  const loose = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.match(loose.out, /<memory hits/, '기준 0 이면 모든 단위가 강하다');
  write({ minSupport: -1 });
  const bad = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.equal(bad.code, 0, '잘못된 기준값은 경고 뒤 기본값을 쓴다');
  assert.match(bad.err, /recall\.gate/);
  assert.match(bad.out, /<memory pointer/);
});

// ── 리뷰 지적 회귀 시험 ──

test('리뷰 1a: 검색이 통째로 다룬 시각 값을 쪼갠 조각은 가장 드문 낱말로 치지 않는다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs 2026-11-20T10:00:00Z']);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /<memory hits/, '시각 조각(2026, 11, 20t10…)만 맞는 약한 세션은 붙이지 않는다');
  assert.match(on.out, /<memory pointer/);
});

test('리뷰 1b: 검색 상한(32개) 뒤의 낱말은 가장 드문 낱말로 치지 않는다', () => {
  const home = tmpHome();
  seedBank(home);
  const filler = Array.from({ length: 31 }, (_, i) => `quokka${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`).join(' ');
  const prompt = `deploy ${filler} staging logs check`;
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', prompt]);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /세션 s\d\d ·/, '상한 뒤 흔한 낱말로만 맞는 세션은 붙이지 않는다');
});

test('리뷰 2: 약한 항목의 변경 이력 줄도 빼서, 모두 약하면 안내만 붙인다', () => {
  const home = tmpHome();
  seedBank(home);
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const id = store.state({}).items.find((i) => i.subject === 'deploy note').id;
  store.apply({ ops: [{ op: 'UPDATE', id, certainty: 'inferred', body: 'Every deploy goes to staging first, then logs are checked.' }] });
  store.close();
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /계보:/);
  assert.doesNotMatch(on.out, /<memory hits/);
  assert.match(on.out, /<memory pointer/);
});

test('리뷰 3: 세션 없는 원문도 약하면 뺀다', () => {
  const home = tmpHome();
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const events = [];
  for (let i = 0; i < 40; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString();
    events.push({ role: 'user', ts, text: `deploy the service build number ${i} to staging and check the logs` });
  }
  events.push({ role: 'user', ts: '2026-12-01T10:00:00.000Z', text: 'zircon falcon migration must keep the old schema until the deploy freeze ends' });
  store.importEvents(events);
  store.close();
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon deploy status']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /zircon falcon migration/, '강한 원문은 그대로');
  assert.doesNotMatch(on.out, /^[▶-] ev#\d+ user: \[[^\]]*\] deploy the service/m, '약한 세션 없는 원문은 붙이지 않는다');
  const off = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircon falcon deploy status', '--no-gate']);
  assert.match(off.out, /^[▶-] ev#\d+ user: \[[^\]]*\] deploy the service/m, '게이트가 없으면 붙는다(시험 전제)');
});

test('리뷰 4: recall.gate 와 ALC_RECALL_GATE 의 문자열 on/off 를 받고, 그 밖의 값은 경고 뒤 기본값을 쓴다', () => {
  const home = tmpHome();
  seedBank(home);
  const write = (gate) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ recall: { gate } }));
  for (const gate of ['off', 'false', '0', 0]) {
    write(gate);
    const r = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /<memory hits/, `gate ${JSON.stringify(gate)} 는 끈다`);
  }
  for (const gate of ['on', 'true', '1', 1]) {
    write(gate);
    const r = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /<memory pointer/, `gate ${JSON.stringify(gate)} 는 켠다`);
  }
  write('maybe');
  const bad = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.equal(bad.code, 0, '잘못된 값은 오류로 멈추지 않는다');
  assert.match(bad.err, /recall\.gate/);
  assert.match(bad.out, /<memory pointer/, '기본값(켬)을 쓴다');
  assert.equal(alc(home, ['state', '--bank', 'g']).code, 0, '다른 명령도 동작한다');
  write(true);
  for (const v of ['false', '0', 'off']) {
    const r = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs'], { ALC_RECALL_GATE: v });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /<memory hits/, `ALC_RECALL_GATE=${v} 는 끈다`);
  }
  const envBad = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs'], { ALC_RECALL_GATE: 'maybe' });
  assert.equal(envBad.code, 0);
  assert.match(envBad.err, /ALC_RECALL_GATE/);
  assert.match(envBad.out, /<memory pointer/);
});

test('리뷰 5: 약한 일치 안내는 Hermes 도구 이름도 알려 준다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs']);
  assert.match(on.out, /<memory pointer[\s\S]*Hermes: alc_recall/);
});

// ── 2차 리뷰 회귀 시험 ──

test('2차 1: 약하게 걸린 확정 제약도 확정 블록에 그대로 붙는다', () => {
  const home = tmpHome();
  seedBank(home);
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  store.apply({ ops: [{ op: 'ADD', kind: 'constraint', certainty: 'confirmed', subject: 'deploy rule', body: 'Never deploy on Friday afternoons.' }] });
  store.close();
  const on = alc(home, ['auto-recall', '--bank', 'g', '--session', 'c1', '--prompt', 'how do I deploy today']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /Never deploy on Friday afternoons/);
  assert.doesNotMatch(on.out, /Possible matches[^\n]*deploy rule/, '붙인 확정 항목을 약한 제목 목록에 넣지 않는다');
});

test('2차 2: 영어 낱말 변형(복수형 등)도 같은 낱말로 센다', () => {
  const home = tmpHome();
  seedBank(home);
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'zircons falcons migrations']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /zircon falcon migration must keep/);
});

test('2차 3: 흔한 낱말의 별칭은 원래 낱말보다 무겁게 치지 않는다', () => {
  const home = tmpHome();
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const events = [];
  for (let i = 0; i < 60; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString();
    events.push({ role: 'user', session: `s${i}`, ts, text: `check the env value number ${i} for the service settings` });
  }
  store.importEvents(events);
  store.apply({ ops: [{ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: '비밀 보관 위치', body: '환경변수 원본은 금고 앱에만 둔다.' }] });
  store.close();
  const on = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'check env']);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /^- #\d+ \[[^\]]*\] 비밀 보관 위치/m, '별칭으로만 걸린 항목은 본문으로 붙이지 않는다');
});

test('2차 4: 이후 프롬프트의 후보 안내 줄은 원문 섹션이 다 빠져도 남고, 한 번만 나온다', () => {
  const home = tmpHome();
  seedBank(home);
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  store.apply({ ops: [
    { op: 'ADD', kind: 'decision', certainty: 'inferred', subject: 'quasar beacon rule', body: 'quasar beacon keeps two replicas.' },
    { op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'logs retention', body: 'keep for a week' },
  ] });
  store.close();
  assert.equal(alc(home, ['auto-recall', '--bank', 'g', '--session', 'p4', '--prompt', 'zircon falcon migration', '--no-gate']).code, 0);
  const later = alc(home, ['auto-recall', '--bank', 'g', '--session', 'p4', '--prompt', 'quasar beacon deploy staging logs', '--later-min-weight', '0.1']);
  assert.equal(later.code, 0, later.err);
  assert.match(later.out, /quasar beacon rule/);
  const lines = later.out.split('\n').filter((l) => /Possible matches/.test(l));
  assert.equal(lines.length, 1, later.out);
  assert.match(lines[0], /logs retention/);
});

test('2차 5: 강한 항목의 출처 원문은 약한 세션 묶음·약한 항목과 겹쳐도 남는다', () => {
  const r = {
    items: [{ id: 1, subject: 'zircon rule', body: 'falcon', sources: [6] }, { id: 2, subject: 'deploy note', body: 'staging', sources: [6] }],
    sessions: [{ session: 'b', hits: [{ id: 6, session: 'b', text: 'deploy staging' }] }],
    events: [],
    artifacts: [],
    termWeights: new Map([['zircon', 4], ['falcon', 4], ['deploy', 0.7]]),
  };
  const u = classifyUnits(r, { minSupport: 5, minTermWeight: 2.5, maxWeight: 5 });
  assert.deepEqual([...u.weakItems], [2]);
  assert.ok(!u.weakSessions.has('b'), '강한 항목의 출처가 걸린 세션 묶음은 빼지 않는다');
  const text = ['## 상태 항목', '- #1 [decision·확정] zircon rule: falcon', '- #2 [fact·추론] deploy note: staging', '', '## 항목의 출처 원문', '- ev#7 [user 2026-12-01 10:00] shared (#2 의 출처)'].join('\n');
  const pruned = pruneRendered(text, { ...u, strongSources: new Set([7]) });
  assert.match(pruned.text, /ev#7/, '강한 항목과 함께 쓰는 출처 줄은 남긴다');
});

test('2차: --no-gate 가 ALC_RECALL_GATE=on 보다 우선한다', () => {
  const home = tmpHome();
  seedBank(home);
  const r = alc(home, ['auto-recall', '--bank', 'g', '--prompt', 'deploy staging logs', '--no-gate'], { ALC_RECALL_GATE: 'on' });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /<memory hits/);
});

// ── 3차 리뷰 회귀 시험 ──

test('3차 1: adaptiveBudget 의 이후 프롬프트 안내 줄은 고른 예산과 짝이 맞고, 게이트를 끄면 0.10.4 와 같다', () => {
  const home = tmpHome();
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const filler = Array.from({ length: 124 }, (_, i) => `word${i}x`).join(' ');
  const events = [];
  for (let i = 0; i < 30; i++) events.push({ role: 'user', session: `bg${i}`, ts: new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString(), text: `routine check ${i} of the staging server` });
  for (let k = 0; k < 8; k++) events.push({ role: 'user', session: `old${k % 4}`, ts: `2026-12-0${1 + (k % 4)}T10:0${k}:00.000Z`, text: `ZirconFalcon migration plan ${k}: ${filler.replaceAll('word', `w${k}`)}` });
  events.push({ role: 'agent', session: 'old0', ts: '2026-12-01T10:09:00.000Z', text: 'ZirconFalcon done.' });
  store.importEvents(events);
  const ops = [{ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'ZirconFalcon 이전 계획', body: 'ZirconFalcon 은 다음 주에 옮긴다.' }];
  for (let i = 0; i < 6; i++) ops.push({ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: `배포 절차 메모 ${i} 가나다라마바사아자차카타파하 가나다라마바사아자차`, body: `배포 때 확인할 것 ${i}` });
  store.apply({ ops });
  store.close();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ recall: { adaptiveBudget: true, gate: false } }));
  // 첫 프롬프트를 이미 지난 세션(빈 표시 파일)
  const marker = path.join(home, 'recalled', 'g', crypto.createHash('sha1').update('sess1').digest('hex'));
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, '');
  const r = alc(home, ['auto-recall', '--bank', 'g', '--session', 'sess1', '--cwd', home, '--prompt', 'ZirconFalcon 배포 상황 알려줘']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\n\nPossible matches: #7 /, r.out);
  assert.doesNotMatch(r.out, /Other matched items/);
});

test('3차 2: 작은 예산으로 내용 줄이 없는 글도, 게이트가 뺀 것이 없으면 게이트를 끈 것과 같다', () => {
  const home = tmpHome();
  seedBank(home);
  for (const budget of ['200', '250']) {
    const on = alc(home, ['auto-recall', '--bank', 'g', '--budget', budget, '--prompt', 'zircon falcon migration schema']);
    const off = alc(home, ['auto-recall', '--bank', 'g', '--budget', budget, '--prompt', 'zircon falcon migration schema', '--no-gate']);
    assert.equal(on.code, 0, on.err);
    assert.ok(off.out.length > 0);
    assert.equal(on.out, off.out, `budget ${budget}`);
  }
  const text = ['# 회상', '', '## 원문 (세션별)', '(0개만 표시함(예산))'].join('\n');
  assert.equal(pruneRendered(text, { weakItems: new Set(), weakSessions: new Set(), weakArtifacts: new Set() }).text, text);
});

test('3차 3: 뺀 작업 흔적도 안내 제목이 된다', () => {
  assert.equal(typeof gate.removedHints, 'function');
  assert.deepEqual(gate.removedHints([], ['s1', 's2']), ['work trace s1', 'work trace s2']);
  assert.deepEqual(gate.removedHints(['#1 a', '#2 b', '#3 c', '#4 d'], ['s1', 's2']), ['#1 a', '#2 b', '#3 c', '#4 d', 'work trace s1']);
});

test('3차 4: Porter 어간은 FTS5 porter unicode61 remove_diacritics 2 와 같다(숫자·악센트 포함)', () => {
  const cases = { '500s': '500', v2s: 'v2', abc123s: 'abc123', '1tests': '1test', 'cafés': 'cafe', 'naïve': 'naiv', 'résumé': 'resum', 'straße': 'straß', ies: 'ie', sses: 'sse', eed: 'e', '2026': '2026', falcons: 'falcon', relational: 'relat' };
  for (const [w, want] of Object.entries(cases)) assert.equal(gate.porterStem(w), want, w);
  assert.deepEqual(support('the cafe opened', [['cafés', 5]]).matched, ['cafés']);
  assert.deepEqual(support('node v2 shipped', [['v2s', 5]]).matched, ['v2s']);
});

test('3차 5: 예산에 잘려 출처 꼬리가 없는 출처 줄도 약한 항목 것이면 뺀다', () => {
  const r = {
    items: [{ id: 1, subject: 'zircon rule', body: 'falcon', sources: [5] }, { id: 2, subject: 'deploy note', body: 'staging', sources: [9] }],
    sessions: [],
    events: [],
    artifacts: [],
    termWeights: new Map([['zircon', 4], ['falcon', 4], ['deploy', 0.7]]),
  };
  const u = classifyUnits(r, { minSupport: 5, minTermWeight: 2.5, maxWeight: 5 });
  const text = ['## 상태 항목', '- #1 [decision·확정] zircon rule: falcon', '- #2 [fact·추론] deploy note: staging', '', '## 항목의 출처 원문', '- ev#5 [user 2026-12-01 10:00] zircon (#1 의 출처)', '- ev#9 [user 2026-12-01 10:00] a very long deploy line that was cut…'].join('\n');
  const pruned = pruneRendered(text, u);
  assert.match(pruned.text, /ev#5/);
  assert.doesNotMatch(pruned.text, /ev#9/);
});

// ── 4차 리뷰 회귀 시험 ──

test('4차 1: 상태 줄이 예산에 잘린 약한 항목의 변경 이력·출처 줄도 뺀 항목으로 센다', () => {
  const r = {
    items: [{ id: 1, subject: 'zircon rule', body: 'falcon', sources: [5] }, { id: 2, subject: 'deploy note', body: 'staging', sources: [9] }, { id: 3, subject: 'deploy plan', body: 'staging', sources: [11] }],
    sessions: [],
    events: [],
    artifacts: [],
    termWeights: new Map([['zircon', 4], ['falcon', 4], ['deploy', 0.7]]),
  };
  const u = classifyUnits(r, { minSupport: 5, minTermWeight: 2.5, maxWeight: 5 });
  // 약한 것이 변경 이력 줄 하나뿐
  const only = ['## 상태 항목', '- #1 [decision·확정] zircon rule: falcon', '', '## 변경 이력', '- #2 계보: #2(active) staging'].join('\n');
  const a = pruneRendered(only, u);
  assert.deepEqual(a.removed.items, [2]);
  assert.ok(a.touched > 0);
  assert.doesNotMatch(a.text, /계보/);
  // 꼬리가 잘린 출처 줄의 주인도 센다
  const cut = ['## 상태 항목', '- #1 [decision·확정] zircon rule: falcon', '', '## 항목의 출처 원문', '- ev#11 [user 2026-12-01 10:00] deploy plan text that was cut…'].join('\n');
  assert.deepEqual(pruneRendered(cut, u).removed.items, [3]);
});

test('5차 1: 섹션을 빼며 남긴 예산 안내 줄과 다음 섹션 제목 사이에 빈 줄이 남는다', () => {
  const u = { weakItems: new Set([2]), weakSessions: new Set(), weakArtifacts: new Set() };
  const mid = ['# 회상: "q"', '', '## 상태 항목', '- #2 [fact·추론] weak item: body', '', '(예산 10 근사 토큰 초과로 생략: 상태 항목 3건.)', '', '## 원문 (세션별·날짜순)', '▶ ev#10 user: hit'].join('\n');
  const a = pruneRendered(mid, u).text;
  assert.match(a, /\(예산 [^\n]*\)\n\n## 원문/);
  assert.doesNotMatch(a, /\n\n\n/);
  // 뺀 섹션이 마지막이면 끝에 빈 줄을 남기지 않는다
  const last = ['# 회상: "q"', '', '## 원문 (세션별·날짜순)', '▶ ev#10 user: hit', '', '## 상태 항목', '- #2 [fact·추론] weak item: body', '', '(예산 10 근사 토큰 초과로 생략: 상태 항목 3건.)'].join('\n');
  const b = pruneRendered(last, u).text;
  assert.ok(b.endsWith('(예산 10 근사 토큰 초과로 생략: 상태 항목 3건.)'), JSON.stringify(b.slice(-40)));
  // 6차 1: 원문의 마지막 묶음을 빼도 끝에 빈 줄이 남지 않는다
  const tail = ['# 회상: "q"', '', '## 원문 (세션별·날짜순)', '### 2026-12-01(화) 10:00 · 세션 ss · 일치 1건', '▶ ev#1 user: strong', '', '### 2026-12-02(수) 10:00 · 세션 sw · 일치 1건', '▶ ev#2 user: weak'].join('\n');
  const c = pruneRendered(tail, { weakItems: new Set(), weakSessions: new Set(['sw']), weakArtifacts: new Set() }).text;
  assert.ok(c.endsWith('▶ ev#1 user: strong'), JSON.stringify(c.slice(-30)));
});

test('4차 2: 강한 항목이 예산에 잘려 다 빠지면 "모두 약함"이라 하지 않고 강한 항목 제목을 먼저 적는다', () => {
  const home = tmpHome();
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const events = [];
  for (let i = 0; i < 60; i++) events.push({ role: 'user', session: `bg${i}`, ts: new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString(), text: `deploy build ${i} to staging` });
  store.importEvents(events);
  const ops = [{ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: 'weekly deploy', body: `deploy happens weekly ${'and more words here '.repeat(8)}` }];
  for (let i = 0; i < 12; i++) ops.push({ op: 'ADD', kind: 'fact', certainty: 'inferred', subject: `zircon note ${i}`, body: `zircon ${'lorem ipsum dolor sit amet '.repeat(10)} ${i}` });
  store.apply({ ops });
  store.close();
  const r = alc(home, ['auto-recall', '--bank', 'g', '--budget', '400', '--prompt', 'zircon deploy']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /<memory pointer/);
  assert.doesNotMatch(r.out, /every match was weak/);
  assert.match(r.out, /did not fit/);
  assert.match(r.out, /Possible matches: #\d+ zircon note/);
});

// ── 0.10.6: 게이트 안내를 표시 파일(ptr#·ptrev#)에 남겨 이후 프롬프트에서 다시 내지 않는다 ──

/** 흔한 낱말 원문 둘(deploy), 드문 낱말 원문 하나(zircon), 작업 흔적 하나(art1). 첫 프롬프트를 지난 세션 sess1 의 표시 파일을 만든다 */
function seedPointers(home, markerText = '') {
  const store = new Store({ file: bankFile(home, 'g'), bank: 'g' });
  const events = [];
  for (let i = 0; i < 60; i++) events.push({ role: 'user', session: `bg${i}`, ts: new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i)).toISOString(), text: i < 2 ? `deploy build ${i} to staging` : `routine filler ${i} note` });
  events.push({ role: 'user', session: 'strong', ts: '2026-12-05T10:00:00.000Z', text: 'zircon rollout plan for the quarter' });
  store.importEvents(events);
  store.noteSession({ session: 'art1', project: 'proj-x', kind: 'main', lastTs: '2026-12-06T10:00:00.000Z', files: ['scripts/deploy.sh'], commands: ['bash scripts/deploy.sh'] });
  store.close();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ recall: { gate: { minTermWeight: 3.6, minSupport: 3 } } }));
  const marker = path.join(home, 'recalled', 'g', crypto.createHash('sha1').update('sess1').digest('hex'));
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, markerText);
  return marker;
}
const laterPrompt = (home, prompt) => alc(home, ['auto-recall', '--bank', 'g', '--session', 'sess1', '--cwd', '/tmp', '--later-min-weight', '1', '--prompt', prompt]);
const pointerIds = (/** @type {string} */ out) => [...out.matchAll(/(?:^|[\s:·])((?:ev)?#\d+) /g)].map((m) => m[1]);

test('0.10.6: 게이트 안내는 이후 프롬프트 3개에 걸쳐 같은 #id·ev#id 를 다시 내지 않는다', () => {
  const home = tmpHome();
  seedPointers(home);
  const seen = new Set();
  let first = true;
  for (const p of ['zircon deploy', 'quarter rollout zircon deploy again', 'zircon deploy rollout']) {
    const r = laterPrompt(home, p);
    assert.equal(r.code, 0, r.err);
    const hintIds = (r.out.match(/Possible matches[^\n<]*/g) ?? []).flatMap(pointerIds);
    if (first) assert.ok(hintIds.some((h) => h.startsWith('ev#')), r.out);
    for (const h of hintIds) assert.ok(!seen.has(h), `${h} 를 다시 냄: ${r.out}`);
    hintIds.forEach((h) => seen.add(h));
    first = false;
  }
});

test('0.10.6: 표시 파일 줄은 모두 id 형식이고, 작업 흔적 안내는 남기지 않는다', () => {
  const home = tmpHome();
  const marker = seedPointers(home);
  const r = laterPrompt(home, 'zircon deploy');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /work trace art1/);
  laterPrompt(home, 'quarter rollout zircon deploy again');
  const lines = fs.readFileSync(marker, 'utf8').split('\n').filter(Boolean);
  for (const l of lines) assert.match(l, /^(\d+|item#\d+|ptr#\d+|ptrev#\d+)$/, `표시 파일 줄: ${JSON.stringify(l)}`);
  assert.ok(lines.some((l) => l.startsWith('ptrev#')), lines.join(','));
});

test('0.10.6: ptr 줄이 없는 0.10.5 표시 파일도 읽고, ptrev 줄이 있으면 그 제목은 다시 내지 않는다', () => {
  // 0.10.5 형식: 붙인 원문 id 와 item#id 만. 붙인 원문(61 = zircon 원문)은 다시 붙이지 않는다
  const old = tmpHome();
  seedPointers(old, '61\nitem#999\n');
  const r1 = laterPrompt(old, 'zircon deploy');
  assert.equal(r1.code, 0, r1.err);
  assert.doesNotMatch(r1.out, /ev#61 /);
  assert.match(r1.out, /ev#2 /);
  // 새 형식: ptrev#2 가 있으면 ev#2 제목은 다시 내지 않는다
  const neu = tmpHome();
  seedPointers(neu, '61\nptrev#2\n');
  const r2 = laterPrompt(neu, 'zircon deploy');
  assert.equal(r2.code, 0, r2.err);
  assert.doesNotMatch(r2.out, /ev#2 /);
  assert.match(r2.out, /ev#1 /);
});

test('classifyUnits onlySessions: 표시된 세션(이름·세션 없음 모두)만 판정해도 pruneRendered 와 removedEvents 가 전체 판정과 같다', () => {
  const home = tmpHome();
  seedBank(home, 'g');
  const s = Store.open({ home, bank: 'g' });
  // 세션 없는 원문도 추가해 ev:<id> 경로를 함께 검증한다
  s.log({ role: 'user', text: 'deploy checklist without session name' });
  const r = s.recall({ query: 'zircon falcon deploy', limit: 30, passages: true });
  const text = renderRecall(r, 'raw', 1600, s, { ledger: 'focus' });
  const th = gateThresholds(s.passageCount());
  const full = classifyUnits(r, th, r.searchTerms);
  const shown = new Set([...text.matchAll(/· 세션 (\S+) ·/g)].map((m) => m[1]));
  for (const m of text.matchAll(/^[▶-] ev#(\d+) /gm)) shown.add(`ev:${m[1]}`);
  const scoped = classifyUnits(r, th, r.searchTerms, { onlySessions: shown });
  const prunedFull = pruneRendered(text, full);
  const prunedScoped = pruneRendered(text, scoped);
  assert.deepEqual(prunedScoped, prunedFull);
  const fullEvs = full.weakSessionEvents.filter((e) => prunedFull.removed.sessions.includes(e.session ?? `ev:${e.id}`)).map((e) => e.id);
  const scopedEvs = scoped.weakSessionEvents.filter((e) => prunedScoped.removed.sessions.includes(e.session ?? `ev:${e.id}`)).map((e) => e.id);
  assert.deepEqual(scopedEvs, fullEvs);
  s.close();
});
