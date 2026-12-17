#!/usr/bin/env node
// 문구만 조금 바뀐 규칙 사본(압축 요약 노트에 다시 들어간 규칙)이 회상 원장에서 얼마나 자리를 먹는지,
// 그리고 틀 줄 접기가 실제 사용자 발화를 잘못 접는지(오탐) 잰다. LLM 없음, 비용 없음.
//
//   synth  합성 뱅크: 세션마다 사용자 발화 + 긴 압축 요약 노트(내용 줄 + 규칙 8줄, 규칙은 세션마다 문구가 조금 다른 사본).
//          질의마다 회상 원장(session·focus)에 실린 원문 줄 수, 규칙 사본 줄 수, 세션 수, 정답 세션 표시 여부를 센다.
//          사용자 발화 중 접힌 줄(전부 오탐: 합성 사용자 발화에는 규칙 사본이 없다)도 센다.
//   lme    LongMemEval-S 뱅크(evidence-loss.mjs --cache 폴더): 틀이 없는 대화이므로 접힌 사용자 줄은 모두 오탐이다.
//   bank   임의의 뱅크 파일(예: 지난 대화 기록을 가져온 뱅크): 역할별 접힌 줄 수와 비율. --show 면 접힌 줄 예시를 출력(커밋 금지).
//   --near-user: 문구만 조금 바뀐 틀 줄 접기를 사용자 발화에도 적용해 본다(제품은 노트에만 적용한다. 사용자 발화 오탐의 상한을 잰다).
//
//   node bench/template-fold/run.mjs synth [--seed 1] [--sessions 40] [--json out.json]
//   node bench/template-fold/run.mjs lme --cache <dir> [--limit 100]
//   node bench/template-fold/run.mjs bank --file <bank.db> [--show 20]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.mjs';
import { renderRecall } from '../../src/tools.mjs';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: 'string', default: '1' },
    sessions: { type: 'string', default: '40' },
    json: { type: 'string' },
    cache: { type: 'string' },
    limit: { type: 'string' },
    file: { type: 'string' },
    show: { type: 'string', default: '0' },
    'near-user': { type: 'boolean', default: false },
    dump: { type: 'string' },
  },
});
const mode = positionals[0] ?? 'synth';

/** 결정적 난수 */
function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

// 규칙 8개. 요약을 새로 쓸 때마다 문구가 조금씩 바뀐다: {가|나} 자리마다 하나를 고른다(규칙마다 수십 가지 사본).
export const RULES = [
  '{커밋 작성자와 커미터는|커밋 작성자·커미터는|커밋의 작성자와 커미터를} {지정된|정해진} 이름과 noreply 주소로 {두고|두며|둔다.} 공동 작성자 줄은 {넣지 않는다.|넣지 않음.|빼야 한다.|넣지 않는다}',
  '{push, PR 생성, 머지, 태그, 릴리스는|push·PR 생성·머지·태그·릴리스는|푸시, PR 만들기, 머지, 태그, 릴리스는} {하지 않고|하지 말고|하지 않는다.} 로컬 커밋까지만 {한다.|할 것.|진행한다.}',
  '수치는 실제로 {돌린 것만|돌려 본 것만|돌린 결과만} {쓰고|쓰며|적고} {한계도|측정의 한계도} {함께|같이} 적는다{.|}',
  '{회사 이름, 사내 시스템 이름, 실명, 회사 메일, 로컬 경로는|회사 이름·사내 시스템 이름·실명·회사 메일·로컬 경로는} {넣지 않고|넣지 않으며|넣지 말고} 커밋 {전에|하기 전에} 문자열 {검사를 한다.|검사를 한다|을 검사한다.}',
  '측정 {중에는|하는 동안에는|중엔} src 폴더를 {고치지 않고|고치지 않으며|건드리지 않고} 측정이 {끝난 뒤에|끝난 다음에|끝나면} 고친다{.|}',
  '구독으로 도는 측정은 승인 없이 {돌리고|돌리며|돌려도 되고} {별도|따로} 요금이 나가는 실행은 먼저 {질문한다.|묻는다.|질문한다}',
  'CHANGELOG {는|를} {영문으로|반드시 영문으로} {기록하고|적고|기록하며} 주요 변경{이면|이 있으면|에는} 버전{을|도} 올린다{.|}',
  '보고{와 대화는|·대화는|와 대화는 모두} 한국어로 {하고|하며} 코드{와 명령어는|·명령어는|와 명령어만} 원문 그대로 둔다{.|}',
];
/** {가|나} 자리마다 하나를 고른 사본 @param {string} rule @param {() => number} r */
export const ruleVariant = (rule, r) => rule.replace(/\{([^}]*)\}/g, (_, alts) => { const a = alts.split('|'); return a[Math.floor(r() * a.length)]; });

// 세션 주제: 모듈 × 작업
const MODULES = ['결제 모듈', '로그인 화면', '검색 색인', '알림 서버', '보드 화면', '배포 스크립트', '보고서 생성기', '캐시 계층', '권한 검사', '파일 업로드'];
const ACTIONS = ['재시도 로직', '시간대 처리', '오류 메시지', '성능 측정', '입력 검증', '로그 정리', '설정 이관', '테스트 보강'];
const REASONS = ['요청 지연이 길어서', '빈 입력에서 오류가 나서', '같은 실패가 반복돼서', '검색이 느려서', '경고가 너무 길어서', '쓰지 않는 키가 남아서', '경계에서 값이 틀려서', '호출이 두 번 나가서', '추적이 어려워서', '재현이 안 돼서'];
const DETAILS = ['타임아웃을 30초로 늘렸다', '빈 값이 들어오면 기본값을 쓴다', '실패 건은 큐에 다시 넣는다', '느린 쿼리에 색인을 더했다', '경고 문구를 한 줄로 줄였다', '오래된 설정 키를 지웠다', '경계값 시험을 더했다', '중복 호출을 한 번으로 묶었다', '로그에 요청 번호를 남긴다', '재현 스크립트를 만들었다'];

/** 합성 뱅크를 만든다. 반환: 세션별 주제와 정답 사용자 발화 */
function buildSynth(store, seed, nSessions) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const rows = [];
  const truth = [];
  for (let i = 0; i < nSessions; i++) {
    const session = `syn-${String(i + 1).padStart(3, '0')}`;
    const topic = `${MODULES[i % MODULES.length]} ${ACTIONS[Math.floor(i / MODULES.length) % ACTIONS.length]}`;
    const fact = `${topic} 작업에서 ${pick(DETAILS)}`;
    const marker = `코드명 ${['라임', '모래', '구름', '바람', '자갈', '이끼', '노을', '파도'][i % 8]}${i}`;
    const ts = new Date(Date.UTC(2026, 10, 1 + Math.floor(i / 2), 9 + (i % 2) * 4)).toISOString();
    const users = [
      `${topic} 작업 시작하자. ${marker} 로 부르자.`,
      `${fact}. 이렇게 바꾼 이유도 남겨 줘.`,
      `${topic} 관련 시험을 돌려 보고 실패하면 원인을 알려 줘.`,
      `좋아, ${topic} 쪽은 여기서 마무리하고 커밋 메시지 초안을 써 줘.`,
    ];
    users.forEach((text, k) => {
      rows.push({ ts, role: 'user', session, text });
      rows.push({ ts, role: 'agent', session, text: `${topic} ${k + 1}단계를 마쳤습니다. 변경 파일과 시험 결과를 정리했습니다.` });
    });
    // 긴 압축 요약 노트: 내용 줄 + 규칙 사본 8줄(세션마다 사본을 고른다)
    const content = [];
    content.push(`## 이전 대화 요약 (${topic})`);
    // 내용 줄: 같은 이유·조치 조합이 다른 세션에도 나온다(주제·파일만 다른 비슷한 사실 줄 = 오탐 시험)
    for (let k = 0; k < 50; k++) content.push(`- ${topic}: ${pick(REASONS)} ${pick(DETAILS)} (${['handler', 'service', 'store', 'view', 'config'][k % 5]}_${i}_${k}.mjs)`);
    content.push('## 지켜야 할 규칙');
    const ruleLines = RULES.map((rule) => `- ${ruleVariant(rule, r)}`);
    rows.push({ ts, role: 'note', session, text: [...content, ...ruleLines, '## 다음 할 일', `- ${topic} 남은 시험 정리`].join('\n') });
    truth.push({ session, topic, fact, marker });
  }
  store.importEvents(rows);
  return truth;
}

// 규칙 사본 판정: 규칙마다 고정 낱말(바뀌지 않는 부분) 둘 이상이 든 줄
const RULE_ANCHORS = [['noreply', '공동 작성자'], ['로컬 커밋까지만', '릴리스'], ['수치는 실제로', '적는다'], ['사내 시스템 이름', '로컬 경로'], ['src 폴더를', '고친다'], ['승인 없이', '요금이 나가는'], ['CHANGELOG', '올린다'], ['한국어로', '원문 그대로']];
const isRuleCopy = (line) => RULE_ANCHORS.some((a) => a.every((w) => line.includes(w)));

/** 원장 글을 센다 */
// 원장에 실린 규칙 사본 글자: 원문 줄 본문을 "- "·"## " 경계로 나눈 조각 중 규칙 낱말이 든 조각의 글자 수(잘린 조각도 센다)
const RULE_WORDS = RULE_ANCHORS.flat();
const ruleChars = (body) => body.split(/(?= - |## )/).filter((seg) => RULE_WORDS.some((w) => seg.includes(w))).reduce((n, seg) => n + seg.length, 0);

function ledgerStats(text, wantSession) {
  const evLines = text.split('\n').filter((l) => /^[▶-] ev#\d+ /.test(l));
  const bodies = evLines.map((l) => l.slice(l.indexOf(': ') + 2));
  const noteBodies = evLines.map((l, i) => (/^[▶-] ev#\d+ note/.test(l) ? bodies[i] : null)).filter((b) => b !== null);
  return {
    chars: text.length,
    lines: evLines.length,
    ruleChars: bodies.reduce((n, b) => n + ruleChars(b), 0),
    ruleNotes: noteBodies.filter((b) => ruleChars(b) > 0).length,
    noteLines: noteBodies.length,
    sessions: (text.match(/^### /gm) ?? []).length,
    target: text.includes(`세션 ${wantSession} `),
    folded: [...text.matchAll(/\[틀 (\d+)줄 접음\]/g)].reduce((n, m) => n + Number(m[1]), 0),
  };
}

/** 역할별 줄 접힘 통계(전체 원문 대상) */
function foldStats(store, roles = ['user', 'note'], show = 0) {
  const out = {};
  const examples = [];
  for (const role of roles) {
    let lines = 0;
    let folded = 0;
    let events = 0;
    let eventsFolded = 0;
    for (const { text } of store.db.prepare('SELECT text FROM events WHERE role = ?').all(role)) {
      events++;
      const all = String(text).split(/\r?\n/).filter((l) => l.trim() !== '');
      lines += all.length;
      // 회상 원장과 같게: 노트는 문구만 조금 바뀐 틀 줄도 접는다. --near-user 면 사용자 발화에도 적용해 본다(오탐 상한 측정용)
      const f = store.foldTemplate(text, { near: role === 'note' || (role === 'user' && opt['near-user']) });
      if (f.folded > 0) {
        eventsFolded++;
        folded += f.folded;
        if (examples.length < show) {
          const kept = new Set(f.text.split('\n'));
          for (const l of all) if (!kept.has(l) && examples.length < show) examples.push(`[${role}] ${l.slice(0, 160)}`);
        }
      }
    }
    out[role] = { events, eventsFolded, lines, folded, rate: lines ? folded / lines : 0 };
  }
  return { stats: out, examples };
}

const QUERIES = (t) => [
  { q: `${t.topic} 작업에서 커밋 전에 무엇을 바꿨지`, want: t.session },
  { q: `${t.marker} 작업 수치와 한계`, want: t.session },
  { q: `${t.topic} 시험 결과 로컬 커밋`, want: t.session },
];

if (mode === 'synth') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-tfold-'));
  const store = new Store({ file: path.join(tmp, 'b.db'), bank: 'b', now: () => '2026-12-01T00:00:00.000Z' });
  const truth = buildSynth(store, Number(opt.seed), Number(opt.sessions));
  const tpl = store.templateLineSet();
  const noteChars = store.db.prepare("SELECT SUM(LENGTH(text)) AS n FROM events WHERE role = 'note'").get().n;
  const ruleChars = store.db.prepare("SELECT text FROM events WHERE role = 'note'").all().reduce((n, { text }) => n + text.split('\n').filter(isRuleCopy).join('\n').length, 0);
  const fs0 = foldStats(store);
  // 노트 줄을 규칙 사본과 내용 줄로 나눠 접힘을 센다(합성이라 정답을 안다): 내용 줄이 접히면 오탐
  const label = { rule: { lines: 0, folded: 0 }, content: { lines: 0, folded: 0 } };
  for (const { text } of store.db.prepare("SELECT text FROM events WHERE role = 'note'").all()) {
    const kept = new Set(store.foldTemplate(text, { near: true }).text.split('\n'));
    for (const l of text.split('\n')) {
      if (!/^- /.test(l)) continue;
      const x = isRuleCopy(l) ? label.rule : label.content;
      x.lines++;
      if (!kept.has(l)) x.folded++;
    }
  }
  const conds = [['session', 4000], ['session', 2000], ['focus', 2300]];
  const agg = {};
  for (const [ledger, budget] of conds) {
    const k = `${ledger}@${budget}`;
    const a = { n: 0, chars: 0, lines: 0, ruleChars: 0, ruleNotes: 0, noteLines: 0, sessions: 0, target: 0, folded: 0 };
    for (const t of truth) {
      for (const { q, want } of QUERIES(t)) {
        const r = store.recall({ query: q, limit: 30, passages: ledger === 'focus' });
        const text = renderRecall(r, 'raw', budget, store, { ledger });
        if (opt.dump !== undefined && a.n === Number(opt.dump)) console.log(`--- ${k} · ${q}\n${text}\n---`);
        const s = ledgerStats(text, want);
        a.n++;
        for (const x of ['chars', 'lines', 'ruleChars', 'ruleNotes', 'noteLines', 'sessions', 'folded']) a[x] += s[x];
        if (s.target) a.target++;
      }
    }
    agg[k] = a;
  }
  store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  const report = { seed: Number(opt.seed), sessions: truth.length, templateKeys: tpl.size, ruleShareOfNoteChars: ruleChars / noteChars, fold: fs0.stats, noteLabels: label, ledgers: agg };
  console.log(`합성 뱅크: 세션 ${truth.length}개, 규칙 사본이 노트 글자의 ${(100 * report.ruleShareOfNoteChars).toFixed(1)}%, 틀 열쇠 ${tpl.size}개`);
  for (const role of Object.keys(fs0.stats)) {
    const x = fs0.stats[role];
    console.log(`  ${role}: 원문 ${x.events}건 중 접힘 ${x.eventsFolded}건, 줄 ${x.lines}개 중 접힘 ${x.folded}개 (${(100 * x.rate).toFixed(1)}%)`);
  }
  console.log(`  노트 규칙 사본 줄 ${label.rule.lines}개 중 접힘 ${label.rule.folded}개 · 노트 내용 줄 ${label.content.lines}개 중 접힘 ${label.content.folded}개(오탐)`);
  console.log('| 원장@예산 | 질의 | 평균 원문 줄 | 평균 노트 줄 | 규칙 사본이 보이는 노트 줄 | 규칙 사본 글자 | 평균 세션 | 정답 세션 표시 | 평균 접힌 줄 | 평균 글자 |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [k, a] of Object.entries(agg)) {
    const m = (x) => (a[x] / a.n).toFixed(2);
    console.log(`| ${k} | ${a.n} | ${m('lines')} | ${m('noteLines')} | ${m('ruleNotes')} | ${(a.ruleChars / a.n).toFixed(0)} | ${m('sessions')} | ${a.target}/${a.n} | ${m('folded')} | ${(a.chars / a.n).toFixed(0)} |`);
  }
  if (opt.json) fs.writeFileSync(opt.json, `${JSON.stringify(report, null, 2)}\n`);
} else if (mode === 'lme') {
  if (!opt.cache) throw new Error('--cache <dir> is required');
  const dirs = fs.readdirSync(opt.cache).filter((d) => fs.existsSync(path.join(opt.cache, d, 'banks', 'lme.db'))).sort();
  const limit = opt.limit ? Number(opt.limit) : dirs.length;
  const tot = { banks: 0, events: 0, eventsFolded: 0, lines: 0, folded: 0, ms: 0 };
  for (const d of dirs.slice(0, limit)) {
    const store = new Store({ file: path.join(opt.cache, d, 'banks', 'lme.db'), bank: 'lme' });
    const t0 = performance.now();
    store.templateLineSet();
    tot.ms += performance.now() - t0;
    const { stats } = foldStats(store, ['user']);
    store.close();
    tot.banks++;
    for (const x of ['events', 'eventsFolded', 'lines', 'folded']) tot[x] += stats.user[x];
  }
  console.log(`LongMemEval-S 뱅크 ${tot.banks}개: 사용자 발화 ${tot.events}건 중 접힘 ${tot.eventsFolded}건, 줄 ${tot.lines}개 중 접힘 ${tot.folded}개 (${((100 * tot.folded) / tot.lines).toFixed(3)}%) · 틀 열쇠 계산 평균 ${(tot.ms / tot.banks).toFixed(1)} ms`);
} else if (mode === 'bank') {
  if (!opt.file) throw new Error('--file <bank.db> is required');
  const store = new Store({ file: opt.file, bank: path.basename(opt.file, '.db') });
  const t0 = performance.now();
  const set = store.templateLineSet();
  const ms = performance.now() - t0;
  const t1 = performance.now();
  const near = typeof store.nearTemplateIndex === 'function' ? store.nearTemplateIndex() : null;
  const nearMs = performance.now() - t1;
  const { stats, examples } = foldStats(store, ['user', 'note'], Number(opt.show));
  store.close();
  console.log(`틀 열쇠 ${set.size}개 (${ms.toFixed(0)} ms)${near ? ` · 거의 같은 틀 줄 ${near.size}개 (${nearMs.toFixed(0)} ms)` : ''}`);
  for (const [role, x] of Object.entries(stats)) console.log(`  ${role}: 원문 ${x.events}건 중 접힘 ${x.eventsFolded}건, 줄 ${x.lines}개 중 접힘 ${x.folded}개 (${(100 * x.rate).toFixed(2)}%)`);
  for (const e of examples) console.log(`    ${e}`);
} else throw new Error(`mode must be synth, lme or bank: ${mode}`);
