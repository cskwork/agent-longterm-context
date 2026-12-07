// 어휘 검색 보조 함수.
//
// 상태 항목·probe 검색 방식 (의미 검색 아님. 원문 순위 검색은 아래 "순위 검색" 참고):
// 1. 질의를 공백·문장부호로 나눠 검색어로 만든다. 소문자로 바꾼다.
// 2. 한글로 끝나는 검색어는 흔한 조사를 떼어 낸다("토큰은" → "토큰"). 뗀 결과는 원래 낱말의
//    부분 문자열이므로 찾는 범위가 넓어지기만 하고 좁아지지 않는다. 남는 글자가 2자 미만이면 떼지 않는다.
// 3. 3글자 이상 검색어는 FTS5 trigram 색인으로, 2글자 이하는 LIKE 부분 일치로 후보를 모은다.
//    (trigram 은 3글자 미만 질의에 아무것도 돌려주지 않는다. 이 PC에서 확인함)
// 4. 후보마다 "몇 개의 검색어를 포함하는가"로 점수를 매긴다.

import { AlcError } from './errors.mjs';

export const MAX_TERMS = 12;

// 긴 조사부터 맞춰 본다.
const JOSA = [
  '으로부터', '에서부터', '에게서', '한테서', '으로써', '으로서', '이라고', '이라는', '이라면',
  '에서', '에게', '한테', '까지', '부터', '처럼', '보다', '으로', '이나', '이랑', '하고', '라고', '라는', '에는', '에도', '와는', '과는', '로는', '으론',
  '은', '는', '이', '가', '을', '를', '에', '의', '로', '와', '과', '도', '만', '나', '랑', '요',
].sort((a, b) => b.length - a.length);

const HANGUL_END_RE = /\p{Script=Hangul}$/u;

/** @param {string} word */
export function stripJosa(word) {
  if (!HANGUL_END_RE.test(word)) return word;
  for (const josa of JOSA) {
    if (word.endsWith(josa)) {
      const rest = word.slice(0, -josa.length);
      if ([...rest].length >= 2) return rest;
    }
  }
  return word;
}

/**
 * @param {unknown} query
 * @returns {string[]}
 */
export function queryTerms(query) {
  if (typeof query !== 'string' || query.trim() === '') {
    throw new AlcError('INVALID_INPUT', 'query 가 비어 있음');
  }
  const terms = [];
  for (const raw of query.toLowerCase().split(/[\s\p{P}\p{S}]+/u)) {
    if (raw === '') continue;
    const term = stripJosa(raw);
    if (!terms.includes(term)) terms.push(term);
  }
  if (terms.length === 0) throw new AlcError('INVALID_INPUT', `query ${JSON.stringify(query)} 에 검색할 낱말이 없음 (문장부호·기호만 있음)`);
  if (terms.length > MAX_TERMS) throw new AlcError('INVALID_INPUT', `검색어가 ${terms.length}개임. 최대 ${MAX_TERMS}개`);
  return terms;
}

/** trigram 색인을 쓸 수 있는 길이인가 @param {string} term */
export function usesTrigram(term) {
  return [...term].length >= 3;
}

/** FTS5 MATCH 에 넣을 구절(큰따옴표로 감싸 연산자 해석을 막는다) @param {string} term */
export function ftsPhrase(term) {
  return `"${term.replaceAll('"', '""')}"`;
}

/** LIKE '%term%' (ESCAPE '\') @param {string} term */
export function likePattern(term) {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * @param {string} haystack
 * @param {string[]} terms
 */
export function countMatches(haystack, terms) {
  const lower = haystack.toLowerCase();
  let n = 0;
  for (const t of terms) if (lower.includes(t)) n++;
  return n;
}

// ───────────────────────── 순위 검색 (스키마 2) ─────────────────────────
//
// 질문 문장을 그대로 받아도 되게 한다(검색어 개수 제한 없음).
// 1. 낱말 색인(porter 어간 + unicode61)에서 불용어를 뺀 낱말들을 OR 로 찾아 bm25 로 순위를 매긴다.
//    bm25 는 드문 낱말에 큰 가중치를 주므로 "smoker" 가 "bought" 보다 중요해진다.
// 2. 한글이 든 낱말은 낱말 색인으로 조사 붙은 형태를 못 찾으므로, 조사를 떼고 trigram/LIKE 로 따로 찾는다.
// 3. 두 순위를 RRF(역순위 합)로 합친다.

// 질문에 흔하지만 내용을 가리키지 않는 영어 낱말
export const STOPWORDS = new Set(`a about above after again against all am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves
also ago did didn doesn don get got going go know let like make made many much need one really remember said say tell thing things think time told us use used want way well yes yeah ok okay
previous previously earlier last recently mentioned conversation chat talked discussed ask asked`.split(/\s+/));

/** 순위 검색용 낱말 목록: 소문자, 불용어·한 글자 제외, 중복 제거 @param {string} query */
export function rankTerms(query) {
  if (typeof query !== 'string' || query.trim() === '') throw new AlcError('INVALID_INPUT', 'query 가 비어 있음');
  const out = [];
  for (const m of query.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = HANGUL_END_RE.test(m[0]) ? stripJosa(m[0]) : m[0];
    if ([...w].length < 2 || STOPWORDS.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

/** 한글이 들어 있는가 (낱말 색인 대신 trigram/LIKE 로 찾을 낱말) @param {string} term */
export function hasHangul(term) {
  return /\p{Script=Hangul}/u.test(term);
}

/**
 * RRF: 여러 순위 목록을 하나로. 각 목록에서 r 번째(0부터)면 1/(K + r + 1) 를 더한다.
 * @param {number[][]} lists @param {number} [K]
 * @returns {Map<number, number>}
 */
export function rrf(lists, K = 60) {
  const score = new Map();
  for (const list of lists) list.forEach((id, r) => score.set(id, (score.get(id) ?? 0) + 1 / (K + r + 1)));
  return score;
}


// ───────────────────────── 패시지 색인용 질의 (스키마 3) ─────────────────────────
// 출처: 2026-12-07 실무 기록 평가에서 Gemini 4 Neon 이 제안·시제품화한 방식(docs/coding-agent-tuning.md).

// 조사 목록(패시지 질의용). 원래 목록에 '인데'·'에선'·'이면'을 더했다.
const JOSA_Q = [
  '으로부터', '에서부터', '에게서', '한테서', '으로써', '으로서', '이라고', '이라는', '이라면', '인데', '에선', '이면', '이나', '이랑', '하고', '라고', '라는', '에는', '에도', '와는', '과는', '로는', '으론', '에서', '에게', '한테', '까지', '부터', '처럼', '보다', '으로',
  '은', '는', '이', '가', '을', '를', '에', '의', '로', '와', '과', '도', '만', '나', '랑', '요',
].sort((a, b) => b.length - a.length);

/**
 * 조사 떼기(패시지 질의용). 영숫자+한글("dev에선", "3은")은 영숫자 어간만 남긴다(한글 꼬리가 조사이거나 2자 이하일 때).
 * 남는 글자가 2자 미만이면 떼지 않는다. @param {string} word
 */
function stripJosaQuery(word) {
  if (!HANGUL_END_RE.test(word)) return word;
  const mixed = word.match(/^([a-z0-9]+)([가-힣]+)$/i);
  if (mixed && (JOSA_Q.includes(mixed[2]) || mixed[2].length <= 2)) return mixed[1];
  for (const j of JOSA_Q) {
    if (!word.endsWith(j)) continue;
    const rest = word.slice(0, -j.length);
    if ([...rest].length >= 2) return rest;
    if (j === '으로') return word;
  }
  return word;
}

/**
 * 패시지 검색어: 하이픈 식별자("wait-for", "lms-sse-api")는 통째로 먼저, 나머지는 낱말별로 조사를 떼서. 한국어 불용어 사전은 쓰지 않는다.
 * @param {string} query @returns {string[]}
 */
export function passageTerms(query) {
  if (typeof query !== 'string' || query.trim() === '') throw new AlcError('INVALID_INPUT', 'query 가 비어 있음');
  const out = [];
  const lower = query.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]+(?:-[a-z0-9]+)+/g)) if (!out.includes(m[0])) out.push(m[0]);
  for (const m of lower.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = stripJosaQuery(m[0]);
    if ([...w].length < 2 || STOPWORDS.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

/** 한글 2자 묶음(바이그램)을 공백으로 이은 글. 한글 색인(pass_ko)에 넣는다 @param {string} text */
export function koBigrams(text) {
  const out = [];
  for (const m of text.matchAll(/[가-힣]{2,}/g)) for (let i = 0; i < m[0].length - 1; i++) out.push(m[0].slice(i, i + 2));
  return out.join(' ');
}

/** 한글 검색어 → 바이그램 구절 질의("확인 인해" 순서 일치). 한글이 2자 미만이면 null @param {string} term */
export function koPhrase(term) {
  const bigrams = koBigrams(term);
  return bigrams ? `"${bigrams}"` : null;
}
