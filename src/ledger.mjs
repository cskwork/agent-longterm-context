// 사용자 원장(ledger): 회상 결과를 보여 주는 단위.
//
// mode 'hits'(코딩 에이전트용): 세션의 사용자 발화를 전부 싣지 않고 일치 발화와 그 바로 앞뒤 사용자 발화만 싣는다.
//   코딩 세션은 길고 사용자 발화 대부분이 "진행", 승인 응답 같은 짧은 지시라, 전부 실으면 예산을 다 먹는다
//   (실무 기록 69문항 실측: 4k 문맥의 사용자 줄 1,363 대 에이전트 줄 131).
//
// 검색에 걸린 원문을 한 건씩 발췌하면 증거가 잘린다(LongMemEval-S 실측: 오답의 61% 가 "정답 발화가 표시되지 않음").
// 그래서 세션 단위로 보여 준다.
//   - 사용자 발화는 그 세션 것을 전부, 원문 그대로 싣는다. 사용자가 직접 한 말이 가장 믿을 근거이고(확정/추론 구분과 같은 원리),
//     분량은 전체의 일부다(같은 데이터에서 정답 발화의 94% 가 사용자 발화, 글자 수로는 전체의 13%).
//   - 에이전트·도구 발화는 검색에 걸린 것만 싣는다. 전체 상위권의 사용자 외 최상위 발화 하나는 전문(상한까지), 짧은 답도 전문, 나머지는 검색어가 가장 많이 모인 대목이다.
//   - 세션은 날짜순으로 놓고 "기준 시각으로부터 며칠 전"을 적는다. 날짜 계산을 모델에게 맡기지 않는다.
//   - 예산에 못 실은 세션은 숨기지 않고 끝에 적는다. 무엇이 빠졌는지 알아야 모델이 더 찾는다.

import { localDay, localParts } from './clock.mjs';
import { isMachinePrompt } from './machine-prompts.mjs';
import { estimateTokens } from './tokens.mjs';

/** 사용자 발화 한 건에서 보여 주는 글자 수 */
export const USER_CAP = 600;
/** 에이전트 일치 발화에서 보여 주는 대목 길이(기본). 순위가 높은 일치는 AGENT_WINDOW_TIERS 만큼 더 길게 보여 준다. */
export const AGENT_WINDOW = 300;
/** 전체 상위권의 사용자 외 최상위 발화에 대해 전문을 보여 주는 글자 수 상한 */
export const AGENT_FULL_CAP = 12000;
/** 전문 후보의 전체 순위 상한(미포함) */
export const AGENT_FULL_TOP = 3;
/** 짧은 답을 전문으로 보여 주는 구간 길이 배수 */
export const AGENT_SHORT_RATIO = 1.5;
/** [전체 순위 상한, 대목 길이]: 순위가 높을수록 답이 들어 있을 가능성이 크므로 길게 */
export const AGENT_WINDOW_TIERS = [[3, 1500], [10, 600]];
/** 한 세션에서 싣는 에이전트 일치 발화 수. 순위가 AGENT_WINDOW_TIERS 안에 드는 일치는 이 제한과 무관하게 싣는다. */
export const AGENT_HITS_PER_SESSION = 2;
/** 한 세션이 예산에서 차지할 수 있는 최대 몫. 넘으면 일치 발화와 그 앞뒤만 싣는다(긴 세션이 통째로 빠지지 않게). */
export const SESSION_SHARE = 0.4;
/** 미표시 세션을 끝에 나열하는 최대 개수 */
const OMITTED_LISTED = 12;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const DAY_MS = 86400000;
const flat = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * 검색어가 가장 많이(서로 다른 낱말 기준) 모인 대목을 고른다. 첫 일치가 아니라 가장 촘촘한 곳.
 * @param {string} text @param {string[]} terms @param {number} width
 */
export function bestWindow(text, terms, width) {
  const f = flat(text);
  if (f.length <= width) return f;
  const lower = f.toLowerCase();
  /** @type {[number, number][]} [위치, 검색어 번호] */
  const pos = [];
  terms.forEach((t, ti) => {
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) pos.push([i, ti]);
  });
  if (pos.length === 0) return `${f.slice(0, width)}…`;
  if (width <= 0) return '…';
  pos.sort((a, b) => a[0] - b[0]);
  const lead = Math.floor(width * 0.15);
  const counts = new Int32Array(terms.length);
  let distinct = 0;
  let right = 0;
  let bestStart = 0;
  let bestScore = -1;
  for (let i = 0; i < pos.length; i++) {
    const start = Math.max(0, pos[i][0] - lead);
    const limit = start + width;
    while (right < pos.length && pos[right][0] < limit) {
      if (counts[pos[right][1]]++ === 0) distinct++;
      right++;
    }
    if (distinct > bestScore) {
      bestScore = distinct;
      bestStart = start;
    }
    if (right > i && --counts[pos[i][1]] === 0) distinct--;
  }
  const end = Math.min(f.length, bestStart + width);
  return `${bestStart > 0 ? '…' : ''}${f.slice(bestStart, end)}${end < f.length ? '…' : ''}`;
}

/** 달력 날짜 차이(표시 시간대의 날짜 기준, clock.mjs) @param {string} now @param {string} ts */
export function daysBefore(now, ts) {
  return Math.round((Date.parse(`${localDay(now)}T00:00:00Z`) - Date.parse(`${localDay(ts)}T00:00:00Z`)) / DAY_MS);
}

/** "2023-05-20(토) 14:09 · 10일 전" @param {string} now @param {string} ts */
export function dateLabel(now, ts) {
  const d = daysBefore(now, ts);
  const rel = d === 0 ? '오늘' : d > 0 ? `${d}일 전` : `${-d}일 뒤`;
  const p = localParts(ts);
  return `${p.date}(${WEEKDAYS[p.weekday]}) ${p.time} · ${rel}`;
}

/**
 * @typedef {{id: number, ts: string, role: string, session: string|null, text: string, rank: number}} Ev  rank = 전체 검색 순위(0부터, 적중만)
 * @typedef {{session: string|null, ts: string, hits: Ev[], turns: Ev[]}} SessionHit  hits 는 순위순, turns 는 그 세션의 발화 전부(id 순)
 */

/**
 * 세션들을 순위대로 예산 안에 담고, 날짜순으로 늘어놓은 글을 만든다.
 * @param {{sessions: SessionHit[], terms: string[], budget: number, now: string, mode?: 'session'|'hits', userCap?: number, agentWindow?: number, agentTiers?: number[][], agentHits?: number}} o
 * @returns {{lines: string[], shown: number, omitted: number, usedTokens: number}}
 */
export function packLedger({ sessions, terms, budget, now, mode = 'session', userCap = USER_CAP, agentWindow = AGENT_WINDOW, agentTiers = AGENT_WINDOW_TIERS, agentHits: agentHitsPerSession = AGENT_HITS_PER_SESSION }) {
  const tokens = (/** @type {string[]} */ ls) => ls.reduce((n, l) => n + estimateTokens(l) + 1, 0);
  // 끝 안내문이 가장 길 때(미표시 세션을 최대로 나열)를 먼저 떼어 둔다. 그래야 전체가 예산을 넘지 않는다.
  const room = budget - tokens(footer(sessions.length, 0, sessions));
  const perSession = Math.floor(room * SESSION_SHARE);
  const topRank = Math.max(0, ...agentTiers.map(([top]) => top));
  const topAgentHit = sessions.flatMap((s) => s.hits)
    .filter((h) => h.role !== 'user')
    .reduce((best, h) => !best || h.rank < best.rank ? h : best, null);
  const fullAgentId = topAgentHit && topAgentHit.rank < AGENT_FULL_TOP ? topAgentHit.id : null;
  /** @type {{s: SessionHit, lines: string[], first: number}[]} */
  const blocks = [];
  /** @type {SessionHit[]} */
  const omitted = [];
  let used = 0;

  for (const s of sessions) {
    const hitIds = new Set(s.hits.map((h) => h.id));
    const rankOf = new Map(s.hits.map((h) => [h.id, h.rank]));
    const windowFor = (/** @type {number} */ id) => (agentTiers.find(([top]) => rankOf.get(id) < top) ?? [0, agentWindow])[1];
    // 에이전트 일치: 세션당 앞의 몇 건 + 전체 순위가 높은 것은 전부(답일 가능성이 가장 큰 발화가 세션당 제한에 밀리지 않게)
    const agentHits = new Set(s.hits.filter((h) => h.role !== 'user').filter((h, i) => i < agentHitsPerSession || h.rank < topRank).map((h) => h.id));
    /** @param {Ev} e */
    const line = (e) => {
      const hit = hitIds.has(e.id);
      const topAgent = e.role !== 'user' && e.id === fullAgentId;
      const window = windowFor(e.id);
      const shortAgent = e.role !== 'user' && flat(e.text).length <= window * AGENT_SHORT_RATIO;
      const width = e.role === 'user' ? userCap : topAgent ? AGENT_FULL_CAP : shortAgent ? flat(e.text).length : window;
      const body = hit && !topAgent && !shortAgent ? bestWindow(e.text, terms, width) : cap(e.text, width);
      // 잘렸으면 전체 길이를 적는다: 얼마나 가려졌는지 알아야 펼칠지 판단한다
      const full = flat(e.text).length;
      return `${hit ? '▶' : '-'} ev#${e.id} ${e.role}${full > width ? ` [${full}자 중 일부]` : ''}: ${body}`;
    };
    const users = s.turns.filter((e) => e.role === 'user').length;
    const build = (/** @type {Ev[]} */ turns) => {
      // 세션이 없는 원문은 머리줄 없이 한 줄로(날짜를 줄 안에 적는다)
      if (s.session === null) {
        const lines = turns.map((e) => line(e).replace(` ${e.role}`, ` ${e.role} [${dateLabel(now, e.ts)}]`));
        return { lines, cost: tokens(lines) };
      }
      const shownUsers = turns.filter((e) => e.role === 'user').length;
      const head = `### ${dateLabel(now, s.ts)} · 세션 ${s.session} · 일치 ${s.hits.length}건${shownUsers < users ? ` · 사용자 발화 ${users}건 중 ${shownUsers}건 표시` : ''}`;
      const lines = [head, ...turns.map(line)];
      return { lines, cost: tokens(lines) + 1 };
    };
    // 전체: 사용자 발화 전부 + 에이전트 일치 발화
    let block = build(s.turns.filter((e) => e.role === 'user' || agentHits.has(e.id)));
    if (mode === 'hits' || block.cost > Math.min(perSession, room - used)) {
      // 축소: 일치 발화와 그 바로 앞뒤 사용자 발화
      const keep = new Set();
      s.turns.forEach((e, i) => {
        if (!(e.role === 'user' ? hitIds.has(e.id) : agentHits.has(e.id))) return;
        keep.add(e.id);
        for (let j = i - 1; j >= 0; j--) if (s.turns[j].role === 'user') { keep.add(s.turns[j].id); break; }
        for (let j = i + 1; j < s.turns.length; j++) if (s.turns[j].role === 'user') { keep.add(s.turns[j].id); break; }
      });
      block = build(s.turns.filter((e) => keep.has(e.id)));
    }
    if (block.cost > room - used) {
      omitted.push(s);
      continue;
    }
    used += block.cost;
    blocks.push({ s, lines: block.lines, first: s.turns[0].id });
  }

  blocks.sort((a, b) => (a.s.ts < b.s.ts ? -1 : a.s.ts > b.s.ts ? 1 : a.first - b.first));
  // 세션이 있는 묶음 사이에는 빈 줄을 둔다(세션 없는 한 줄짜리는 붙여 쓴다)
  const lines = blocks.flatMap((b, i) => (i === 0 || (b.s.session === null && blocks[i - 1].s.session === null) ? b.lines : ['', ...b.lines]));
  if (sessions.length > 0) lines.push(...footer(sessions.length, blocks.length, omitted));
  return { lines, shown: blocks.length, omitted: omitted.length, usedTokens: tokens(lines) };
}

/** 끝 안내문: 무엇이 빠졌는지 숨기지 않는다 @param {number} total @param {number} shown @param {SessionHit[]} omitted */
function footer(total, shown, omitted) {
  if (omitted.length === 0) return ['', `검색어에 걸린 묶음 ${total}개를 모두 표시함. 다른 낱말로 말한 내용은 여기 없을 수 있다(낱말을 바꿔 context_recall).`];
  const listed = omitted.slice(0, OMITTED_LISTED).map((s) => `${localDay(s.ts)}(일치 ${s.hits.length})`).join(', ');
  return [
    '',
    `검색어에 걸린 묶음 ${total}개 중 ${shown}개만 표시함(예산). 미표시 ${omitted.length}개: ${listed}${omitted.length > OMITTED_LISTED ? ` 외 ${omitted.length - OMITTED_LISTED}개` : ''}.`,
    '개수를 세거나 합산하는 질문이면 미표시 묶음이 답을 바꿀 수 있다: budget 을 늘리거나 since/until 로 좁혀 context_recall 을 다시 부를 것.',
  ];
}

/** @param {string} text @param {number} n */
function cap(text, n) {
  const f = flat(text);
  return f.length > n ? `${f.slice(0, n)}…` : f;
}

// ───────────────────────── 원장 'focus' (패시지 검색용) ─────────────────────────
// 2026-12-07 실무 기록 평가에서 Gemini 4 Neon 이 제안·시제품화한 방식. hits 원장과 다른 점:
// - 걸린 발화는 순위별 폭(상위 3: 1,500자, 10위까지 800자, 그 밖 550자), 최상위 하나는 3,600자. 사용자 발화도 같은 폭.
// - 긴 원문은 걸린 패시지 둘레를 잘라 보이고(같은 원문에서 패시지 2개까지), 발췌 위치는 드문 낱말 가중치 합이 큰 곳.
// - 사용자 적중 뒤 다음 사용자 발화 전까지의 마지막 에이전트 답을 함께 싣는다(질문과 결과를 한 쌍으로).
// - 같은 발췌(공백·시각·hex 무시)는 한 번만 싣는다.
const FOCUS_TIERS = [[3, 1500], [10, 800]];
const FOCUS_DEFAULT = 550;
const FOCUS_FULL = 3600;
const FOCUS_CONTEXT = 450;
const FOCUS_RESERVE = 120;

/**
 * 드문 낱말 가중치 합이 가장 큰 대목을 고른다. @param {string} text @param {string[]} terms
 * @param {Map<string, number>} weights @param {number} width
 */
export function bestWindowWeighted(text, terms, weights, width) {
  const f = flat(text);
  if (f.length <= width) return f;
  const lower = f.toLowerCase();
  /** @type {[number, number, number][]} [위치, 검색어 번호, 가중치] */
  const pos = [];
  terms.forEach((t, ti) => {
    const w = weights.get(t) ?? 1;
    if (w <= 0) return;
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) pos.push([i, ti, w]);
  });
  if (pos.length === 0) return `${f.slice(0, width)}…`;
  pos.sort((a, b) => a[0] - b[0]);
  const lead = Math.floor(width * 0.18);
  let bestStart = 0;
  let bestScore = -1;
  // 원래 합산 순서를 보존해 부동소수 동점 위치까지 바이트 단위로 동일하게 유지한다(단, 새 Set 대신 tick 배열 재사용).
  const seen = new Int32Array(terms.length);
  for (let i = 0; i < pos.length; i++) {
    const start = Math.max(0, pos[i][0] - lead);
    const limit = start + width;
    const tick = i + 1;
    let score = 0;
    for (let j = i; j < pos.length && pos[j][0] < limit; j++) {
      const ti = pos[j][1];
      if (seen[ti] === tick) continue;
      seen[ti] = tick;
      score += pos[j][2];
    }
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }
  const end = Math.min(f.length, bestStart + width);
  return `${bestStart > 0 ? '…' : ''}${f.slice(bestStart, end)}${end < f.length ? '…' : ''}`;
}

/** 같은 발췌 판정용 서명(80자 미만은 판정 안 함) @param {string} body */
function snippetSig(body) {
  const s = body
    .replace(/^…|…$/g, '')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<T>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<H>')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length < 80) return null;
  const mid = Math.floor(s.length / 4);
  return s.slice(mid, mid + 100);
}

/**
 * 패시지 검색 결과를 예산 안에 담는다(세션 순위대로, 표시는 날짜순).
 * 한 세션이 남은 예산이나 세션당 상한을 넘으면 발췌 폭·앞뒤 맥락을 단계적으로 줄여 1순위 세션이 통째로 빠지지 않게 한다.
 * @param {{sessions: any[], terms: string[], termWeights: Map<string, number>, budget: number, now: string, store?: any}} o
 * @returns {{lines: string[], shown: number, omitted: number, usedTokens: number}}
 */
export function packFocus({ sessions, terms, termWeights, budget, now, store, hasTimeRange = false }) {
  const tokens = (/** @type {string[]} */ ls) => ls.reduce((n, l) => n + estimateTokens(l) + 1, 0);
  const room = Math.max(0, budget - FOCUS_RESERVE);
  const perSession = sessions.length > 1 ? Math.max(250, Math.floor(room * 0.5)) : room;
  const topHit = sessions.flatMap((s) => s.hits).reduce((b, h) => (!b || h.rank < b.rank ? h : b), null);
  const fullId = topHit && topHit.rank < 3 ? topHit.id : null;
  const blocks = [];
  const omitted = [];
  const seenSigs = new Set();
  /** @type {Map<string, string>} 반복 flat() 회피 */
  const flatCache = new Map();
  const flatCached = (/** @type {string} */ text) => {
    let f = flatCache.get(text);
    if (f === undefined) {
      f = flat(text);
      flatCache.set(text, f);
    }
    return f;
  };
  const sliceBody = (/** @type {any} */ e, /** @type {any} */ sl, /** @type {any} */ h, /** @type {number} */ w) => {
    let src = e.text;
    if (sl?.passageText && e.text.length > w) {
      const margin = Math.max(0, Math.floor((w - sl.passageText.length) / 2));
      src = e.text.slice(Math.max(0, sl.start_pos - margin), Math.min(e.text.length, sl.end_pos + margin));
    }
    const f = src === e.text ? flatCached(src) : flat(src);
    return f.length <= w ? f : h ? bestWindowWeighted(src, terms, termWeights, w) : `${f.slice(0, w)}…`;
  };
  const eventStmt = store?.db ? store.db.prepare('SELECT id, role, text FROM events WHERE id = ?') : null;
  const earlierStmt = store?.db ? store.db.prepare('SELECT 1 FROM events WHERE session = ? AND id < ? LIMIT 1') : null;
  const prevUserStmt = store?.db ? store.db.prepare("SELECT id, text FROM events WHERE session = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1") : null;
  /**
   * 같은 세션 안의 앞선 발화가 snippetSig(body) 와 같은 서명으로 h0 를 중복 제거하더라도,
   * 그 앞선 발화 자체가 반드시 출력되어 소비하는 최소 토큰 하한.
   * snippetSig 는 길이를 늘리지 않으며(타임스탬프·해시 축약, 공백 압축, 앞쪽 mid>=20 코드유닛 절단),
   * 서로게이트 쌍 분할 여유(8 quarter)까지 빼도 항상 실제 토큰 이하이다.
   * @param {string} sig
   */
  const dupMinCost = (sig) => {
    let q = 22; // 최소 접두사('- ev#1 a: ' = 10) + 앞쪽 절단 최소 20 - 서로게이트 여유 8
    for (const ch of sig) q += /** @type {number} */ (ch.codePointAt(0)) < 128 ? 1 : 4;
    return Math.ceil(q / 4) + 1;
  };
  let used = 0;

  /**
   * 세션을 지정된 압축 수준(0=기본, 1=중간 축소, 2=적중만, 3=최상위 1건 강제 맞춤)으로 렌더링한다.
   * @param {any} s @param {number} level @param {number} maxTok
   */
  const renderLevel = (s, level, maxTok) => {
    /** @type {Map<number, any[]>} */
    const hitsByEv = new Map();
    for (const h of s.hits) {
      if (!hitsByEv.has(h.id)) hitsByEv.set(h.id, []);
      hitsByEv.get(h.id).push(h);
    }
    const nonUserHits = new Set(s.hits.filter((h) => h.role !== 'user').filter((h, i) => i < 3 || h.rank < 10).map((h) => h.id));
    const keep = new Set();
    const turns = s.turns;
    if (level <= 1) {
      turns.forEach((e, i) => {
        if (!(e.role === 'user' ? hitsByEv.has(e.id) : nonUserHits.has(e.id))) return;
        keep.add(e.id);
        for (let j = i - 1; j >= 0; j--) if (turns[j].role === 'user') { keep.add(turns[j].id); break; }
        let lastAgent = null;
        for (let j = i + 1; j < turns.length; j++) {
          if (turns[j].role === 'user') break;
          if (turns[j].role === 'agent') lastAgent = turns[j].id;
        }
        if (lastAgent !== null) keep.add(lastAgent);
        for (let j = i + 1; j < turns.length; j++) if (turns[j].role === 'user') { keep.add(turns[j].id); break; }
      });
    } else if (level === 2) {
      for (const h of s.hits.slice(0, 2)) keep.add(h.id);
    } else {
      if (s.hits[0]) keep.add(s.hits[0].id);
    }
    const localSigs = new Set(seenSigs);
    const rendered = [];
    const tiers = level === 0 ? FOCUS_TIERS : [[3, 800], [10, 500]];
    const defW = level === 0 ? FOCUS_DEFAULT : level === 1 ? 350 : 280;
    const ctxW = level === 0 ? FOCUS_CONTEXT : 220;
    const maxSlices = level === 0 ? 2 : 1;
    for (const e of turns) {
      if (!keep.has(e.id)) continue;
      const hs = hitsByEv.get(e.id);
      const h = hs?.[0];
      let w = h && level === 0 && e.id === fullId ? FOCUS_FULL : h ? (tiers.find(([top]) => h.rank < top) ?? [0, defW])[1] : ctxW;
      if (level === 3) w = Math.max(80, Math.min(w, Math.floor(maxTok * 1.1)));
      const slices = hs && hs.length > 1 && e.text.length > w && maxSlices > 1 ? hs.slice(0, maxSlices) : [h];
      const full = flatCached(e.text).length;
      for (const sl of slices) {
        const body = sliceBody(e, sl, h, w);
        const sig = snippetSig(body);
        if (sig && localSigs.has(sig)) continue;
        if (sig) localSigs.add(sig);
        rendered.push(`${h ? '▶' : '-'} ev#${e.id} ${e.role}${full > body.length ? ` [${full}자 중 일부]` : ''}: ${body}`);
      }
    }
    if (rendered.length === 0) return null;
    const lines = s.session === null ? rendered.map((l) => l.replace(/^(\S+ ev#\d+ \S+)/, `$1 [${dateLabel(now, s.ts)}]`)) : [`### ${dateLabel(now, s.ts)} · 세션 ${s.session} · 일치 ${s.hits.length}건`, ...rendered];
    return { lines, cost: tokens(lines) + 1, sigs: localSigs };
  };

  const isLazySession = (/** @type {any} */ s) => typeof Object.getOwnPropertyDescriptor(s, 'turns')?.get === 'function';

  /**
   * 남은 예산이 머리줄 + 최소 1줄보다 작아 어느 압축 수준도 들어갈 수 없을 때(지연 세션 전용),
   * 첫 적중 원문 1건만으로 level 0 이 null 이 아님을 확인하고 불확실하면 renderLevel(s, 0) 에 맡긴다.
   * @param {any} s
   */
  const hasNonDedupedLevel0 = (s) => {
    const h0 = s.hits[0];
    if (eventStmt && h0) {
      const ev = /** @type {{id: number, role: string, text: string}|undefined} */ (eventStmt.get(h0.id));
      if (ev && ev.role !== 'tool' && !isMachinePrompt(String(ev.text))) {
        const hs = s.hits.filter((x) => x.id === h0.id);
        const w = ev.id === fullId ? FOCUS_FULL : (FOCUS_TIERS.find(([top]) => h0.rank < top) ?? [0, FOCUS_DEFAULT])[1];
        const slices = hs.length > 1 && ev.text.length > w ? hs.slice(0, 2) : [h0];
        for (const sl of slices) {
          const sig = snippetSig(sliceBody(ev, sl, h0, w));
          if (!sig || !seenSigs.has(sig)) return true;
        }
      }
    }
    return renderLevel(s, 0, 0) !== null;
  };

  /**
   * 남은 예산이 작을 때 지연 세션을 전부 읽지 않고 첫 적중 원문 1건의 수준별 비용 하한만으로
   * "어느 압축 수준(0·1·2)도 들어갈 수 없고 level 0 도 null 이 아님" 을 엄밀하게 판정한다.
   * seenSigs 충돌(level 0/1/2 어느 것이든)이 있으면 즉시 false 로 일반 경로에 맡긴다.
   * 지연 세션(isLazySession) + store 가 있을 때만 호출되므로 eager 세션은 순수 무지름길 기준선으로 남는다.
   * @param {any} s @param {number} avail @param {number} minHeadCost
   */
  const canFastOmit = (s, avail, minHeadCost) => {
    const h0 = s.hits[0];
    if (!h0 || !eventStmt) return false;
    const ev = /** @type {{id: number, role: string, text: string}|undefined} */ (eventStmt.get(h0.id));
    if (!ev || ev.role === 'tool' || isMachinePrompt(String(ev.text))) return false;
    const full = flatCached(ev.text).length;
    const lineCost = (/** @type {string} */ body) => estimateTokens(`▶ ev#${ev.id} ${ev.role}${full > body.length ? ` [${full}자 중 일부]` : ''}: ${body}`) + 1;
    const w2 = ([[3, 800], [10, 500]].find(([top]) => h0.rank < top) ?? [0, 280])[1];
    const body2 = sliceBody(ev, h0, h0, w2);
    const sig2 = snippetSig(body2);
    if (sig2 && seenSigs.has(sig2)) return false;
    const l2Earlier = s.hits.length > 1 && s.hits[1].id < h0.id;
    const min2 = l2Earlier && sig2 ? Math.min(lineCost(body2), dupMinCost(sig2)) : lineCost(body2);
    if (minHeadCost + min2 <= avail) return false;

    const w1 = ([[3, 800], [10, 500]].find(([top]) => h0.rank < top) ?? [0, 350])[1];
    const body1 = w1 === w2 ? body2 : sliceBody(ev, h0, h0, w1);
    const sig1 = w1 === w2 ? sig2 : snippetSig(body1);
    if (sig1 && seenSigs.has(sig1)) return false;
    if (minHeadCost + lineCost(body1) <= avail) return false;

    const w0 = ev.id === fullId ? FOCUS_FULL : (FOCUS_TIERS.find(([top]) => h0.rank < top) ?? [0, FOCUS_DEFAULT])[1];
    const body0 = w0 === w1 ? body1 : sliceBody(ev, h0, h0, w0);
    const sig0 = w0 === w1 ? sig1 : snippetSig(body0);
    if (sig0 && seenSigs.has(sig0)) return false;
    if (minHeadCost + lineCost(body0) <= avail) return false;

    // dupMinCost 하한만으로는 avail 초과를 보장할 수 없는 좁은 구간에서만 앞선 발화 SQL 조회를 수행한다.
    const need1 = Boolean(sig1 && minHeadCost + dupMinCost(sig1) <= avail);
    const need0 = Boolean(sig0 && minHeadCost + dupMinCost(sig0) <= avail);
    if (need1 || need0) {
      if (!hasTimeRange && s.hits.length === 1 && prevUserStmt) {
        const prev = /** @type {{id: number, text: string}|undefined} */ (prevUserStmt.get(s.session, h0.id));
        if (prev) {
          if (isMachinePrompt(String(prev.text))) return false;
          const pf = flatCached(String(prev.text));
          const p0 = pf.length > FOCUS_CONTEXT ? `${pf.slice(0, FOCUS_CONTEXT)}…` : pf;
          const p1 = pf.length > 220 ? `${pf.slice(0, 220)}…` : pf;
          if ((need0 && snippetSig(p0) === sig0) || (need1 && snippetSig(p1) === sig1)) return false;
        }
      } else if (earlierStmt && earlierStmt.get(s.session, h0.id)) {
        return false;
      }
    }
    return true;
  };

  for (const s of sessions) {
    const avail = room - used;
    const targetMax = blocks.length === 0 ? avail : Math.min(perSession, avail);
    // 지연 세션은 머리줄 + 최소 비용만으로 생략이 확정되면 전체 turns 조회와 level 0/1/2 렌더링을 건너뛴다.
    if (blocks.length > 0 && s.session !== null && eventStmt && isLazySession(s)) {
      const minHeadCost = estimateTokens(`### 2000-01-01(월) 00:00 · 오늘 · 세션 ${s.session} · 일치 ${s.hits.length}건`) + 2;
      if (avail < minHeadCost + 5) {
        if (hasNonDedupedLevel0(s)) omitted.push(s);
        continue;
      }
      if (avail < 900 && canFastOmit(s, avail, minHeadCost)) {
        omitted.push(s);
        continue;
      }
    }
    let chosen = renderLevel(s, 0, targetMax);
    if (chosen === null) continue;
    if (chosen.cost > targetMax) {
      for (const lvl of blocks.length === 0 ? [1, 2, 3] : [1, 2]) {
        const alt = renderLevel(s, lvl, Math.max(60, avail - 20));
        if (alt && alt.cost <= targetMax) {
          chosen = alt;
          break;
        }
        if (alt && blocks.length === 0 && alt.cost <= avail) {
          chosen = alt;
          break;
        }
      }
    }
    if (chosen.cost > avail) {
      omitted.push(s);
      continue;
    }
    for (const sig of chosen.sigs) seenSigs.add(sig);
    used += chosen.cost;
    blocks.push({ s, lines: chosen.lines, first: s.turns[0].id });
  }
  blocks.sort((a, b) => (a.s.ts < b.s.ts ? -1 : a.s.ts > b.s.ts ? 1 : a.first - b.first));
  const lines = blocks.flatMap((b, i) => (i === 0 ? b.lines : ['', ...b.lines]));
  if (omitted.length) lines.push('', `검색어에 걸린 묶음 ${blocks.length + omitted.length}개 중 ${blocks.length}개만 표시함(예산). 미표시: ${omitted.slice(0, OMITTED_LISTED).map((s) => localDay(s.ts)).join(', ')}${omitted.length > OMITTED_LISTED ? ` 외 ${omitted.length - OMITTED_LISTED}개` : ''}.`);
  return { lines, shown: blocks.length, omitted: omitted.length, usedTokens: tokens(lines) };
}
