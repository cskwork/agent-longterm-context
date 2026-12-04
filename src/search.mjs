// 어휘 검색 보조 함수.
//
// 검색 방식 (v0.1, 의미 검색 아님):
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
