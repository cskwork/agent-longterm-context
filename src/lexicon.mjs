// 질의 쪽 낱말 넓히기. 색인과 저장 데이터는 바꾸지 않는다(외부 의존성 0, 저장할 때 호출 0).
// 규칙과 통과 기준: bench/longmemeval/paraphrase-fixes.md (코드보다 먼저 커밋해 고정함).
//
// 1. koreanForms: 한국어 서술어 어미 정규화. "배포하기" → "배포", "고치기" → "고치" + "고쳐"·"고쳤".
//    한글 2자 묶음 색인은 조사는 떼지만 다른 어미는 맞추지 못한다("배포하기" 는 "배포했어요" 와 안 맞는다).
// 2. synonymQuery: 영어 동의어 표로 질의 낱말의 동의어를 모은 보조 질의. 기본 경로에는 넣지 않았다: 사전 등록 기준에서
//    바꿔 쓴 질문 +1.6%p(기준 +5), 원래 질문 −1.9%p(기준 −0.5 이내)로 떨어졌다. 표는 저장소에 없고(tools/build-en-lexicon.mjs 로
//    WordNet 에서 만든다), recall({ lexicon }) 으로 표를 넘길 때만 쓴다(측정 재현용).

import fs from 'node:fs';
import { rankTerms } from './search.mjs';

// ───────────────────────── 한국어 서술어 ─────────────────────────

// 하다·되다·시키다 서술어: 명사 뒤의 이 꼬리를 떼고 명사로 바꾼다(가장 긴 꼬리부터)
const HADA_TAILS = [
  '하기', '하는', '하던', '하고', '하면', '하며', '하지', '하게', '하자', '하여', '하려고', '하려', '한', '할', '함', '해', '해서', '해야', '해도',
  '했', '했던', '했다', '했고', '했어', '했지', '했는데', '했을', '합니다', '했습니다', '해요', '했어요',
  '되기', '되는', '되던', '되고', '되면', '된', '될', '됨', '돼', '돼서', '됐', '됐던', '됐다', '됐어', '되었', '되어',
  '시키기', '시키는', '시킨', '시킬', '시켰',
  // K1b: 조사 떼기가 "하는"·"되는" 의 "는" 을 조사로 보고 떼면 "설치하"·"생성되" 가 남는다
  '하', '되',
].sort((a, b) => b.length - a.length);
// 그 밖의 서술어: 이 꼬리를 뗀 어간과 그 줄임꼴을 더한다
const VERB_TAILS = ['기', '던', '고', '면', '며', '지', '게', '자', '기로', '기를', '는데', '니까', '려고', '려면', '었', '았', '었던', '았던'].sort((a, b) => b.length - a.length);
// 끝 음절 모음 → 어/아 와 줄어든 모음(ㅣ→ㅕ, ㅜ→ㅝ, ㅗ→ㅘ, ㅡ→ㅓ, ㅚ→ㅙ). ㅏ·ㅓ·ㅐ·ㅔ 는 모음 그대로(ㅆ 만 붙는다)
const CONTRACT = new Map([[20, 6], [13, 14], [8, 9], [18, 4], [11, 10], [0, 0], [4, 4], [1, 1], [5, 5]]);
const JONG_N = 4;
const JONG_L = 8;
const JONG_SS = 20;
/** 한국어 낱말 하나에서 더하는 낱말 수 상한(검색 하나 전체) */
export const MAX_KO_ADDED = 4;

const syl = (/** @type {string} */ ch) => {
  const c = ch.codePointAt(0) - 0xac00;
  return c >= 0 && c < 11172 ? { cho: Math.floor(c / 588), jung: Math.floor((c % 588) / 28), jong: c % 28 } : null;
};
const compose = (/** @type {number} */ cho, /** @type {number} */ jung, /** @type {number} */ jong) => String.fromCodePoint(0xac00 + cho * 588 + jung * 28 + jong);
const allHangul = (/** @type {string} */ w) => /^[가-힣]+$/.test(w);

/** 받침 없는 끝 음절의 어간 → [어간, 줄임꼴(받침 없음), 줄임꼴+ㅆ] @param {string} stem */
function stemForms(stem) {
  const out = [stem];
  const last = syl(stem.at(-1));
  if (!last || last.jong !== 0 || !CONTRACT.has(last.jung)) return out;
  const head = stem.slice(0, -1);
  const v = CONTRACT.get(last.jung);
  const plain = head + compose(last.cho, v, 0);
  if (plain !== stem) out.push(plain);
  out.push(head + compose(last.cho, v, JONG_SS));
  return out;
}

/**
 * 한국어 검색어(조사를 뗀 뒤) 하나를 정규화한다.
 * - 하다류: { replace: 명사 } (명사로 바꾼다. 원래 낱말과 맞던 패시지는 명사와도 맞는다)
 * - 그 밖: { add: [어간, 줄임꼴…] } (원래 낱말은 그대로 둔다)
 * - 끝 받침 ㄴ/ㄹ("고친"·"미룬"): { addIfUnseen: [...] } (그 낱말이 뱅크에 한 번도 없을 때만 더한다. "토큰"·"버전" 보호)
 * @param {string} word @returns {{replace?: string, add?: string[], addIfUnseen?: string[]} | null}
 */
export function koreanForms(word) {
  if (!allHangul(word)) return null;
  const n = [...word].length;
  for (const t of HADA_TAILS) {
    if (word.endsWith(t) && n - t.length >= 2) return { replace: word.slice(0, -t.length) };
  }
  for (const t of VERB_TAILS) {
    if (word.endsWith(t) && n - t.length >= 2) return { add: stemForms(word.slice(0, -t.length)) };
  }
  const last = syl(word.at(-1));
  if (last && (last.jong === JONG_N || last.jong === JONG_L) && n >= 2) {
    const stem = word.slice(0, -1) + compose(last.cho, last.jung, 0);
    if ([...stem].length >= 2) return { addIfUnseen: stemForms(stem) };
  }
  return null;
}

/**
 * 검색어 목록에 한국어 서술어 정규화를 적용한다. 더하는 낱말은 MAX_KO_ADDED 개까지, 검색어 뒤에.
 * @param {string[]} terms @param {(w: string) => boolean} unseen 그 낱말과 맞는 패시지가 뱅크에 없는가
 * @returns {string[]}
 */
export function expandKoreanTerms(terms, unseen) {
  const base = [];
  const added = [];
  for (const t of terms) {
    const f = koreanForms(t);
    if (f?.replace) {
      if (!base.includes(f.replace)) base.push(f.replace);
      continue;
    }
    if (!base.includes(t)) base.push(t);
    const extra = f?.add ?? (f?.addIfUnseen && unseen(t) ? f.addIfUnseen : []);
    for (const x of extra) if (x !== t && !added.includes(x)) added.push(x);
  }
  return [...base, ...added.filter((x) => !base.includes(x)).slice(0, MAX_KO_ADDED)];
}

// ───────────────────────── 영어 동의어 표 ─────────────────────────

/** 동의어 한 낱말에서 쓰는 관련 낱말 수, 보조 질의 전체 낱말 수 */
export const SYNONYMS_PER_WORD = 3;
export const MAX_SYNONYM_WORDS = 16;
/** 표 파일 → Map(표제어 → 관련 낱말들) @param {string | URL} file */
export function loadLexicon(file) {
  const m = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [head, ...rest] = line.trim().split(' ');
    if (rest.length) m.set(head, rest);
  }
  return m;
}

/** 표에서 찾을 기본형 후보: 낱말 그대로, 그다음 -ies→-y, -es, -s, -ed, -ed→-e, -ing, -ing→-e, 겹받침 자음 하나 빼기 @param {string} w */
function baseForms(w) {
  const out = [w];
  if (w.endsWith('ies')) out.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('es')) out.push(w.slice(0, -2));
  if (w.endsWith('s')) out.push(w.slice(0, -1));
  if (w.endsWith('ed')) out.push(w.slice(0, -2), `${w.slice(0, -2)}e`);
  if (w.endsWith('ing')) out.push(w.slice(0, -3), `${w.slice(0, -3)}e`);
  for (const suf of ['ed', 'ing']) {
    const s = w.slice(0, -suf.length);
    if (w.endsWith(suf) && s.length >= 3 && s.at(-1) === s.at(-2)) out.push(s.slice(0, -1));
  }
  return out;
}

/**
 * 질의의 영어 낱말마다 표에서 관련 낱말을 모아 보조 질의 문자열을 만든다. 없으면 빈 문자열.
 * @param {string} query @param {Map<string, string[]>} table
 */
export function synonymQuery(query, table) {
  if (typeof query !== 'string' || !query.trim()) return '';
  let words;
  try {
    words = rankTerms(query);
  } catch {
    return '';
  }
  const own = new Set(words);
  const out = [];
  for (const w of words) {
    if (!/^[a-z]{3,}$/.test(w)) continue;
    const hit = baseForms(w).find((b) => table.has(b));
    if (!hit) continue;
    let k = 0;
    for (const x of table.get(hit)) {
      if (k >= SYNONYMS_PER_WORD || out.length >= MAX_SYNONYM_WORDS) break;
      if (own.has(x) || out.includes(x)) continue;
      out.push(x);
      k++;
    }
    if (out.length >= MAX_SYNONYM_WORDS) break;
  }
  return out.join(' ');
}
