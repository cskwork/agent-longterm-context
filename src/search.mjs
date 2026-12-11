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
export const MAX_SEARCH_TERMS = 32;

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

// 한국어 지시·접속·대명 표현. 작은 한국어 뱅크에서는 이런 말이 희귀어로 계산돼 "그러면 어떻게 해야 할까?" 같은 이어지는
// 질문이 엉뚱한 기록과 강하게 맞았다(이슈 #18). 조사를 뗀 형태(rankTerms 가 만드는 형태)로도 넣는다.
const KO_STOPWORDS = `해당 내용 이거 저거 그거 이것 저것 그것 이건 그건 여기 거기 저기 이번 그러면 그럼 그리고 그래서 근데 그런데 그냥 일단 지금 이제 다시 먼저 바로 계속 전부 모두 같이 한번
어떻게 어떤 어떠 이렇게 그렇게 저렇게 이런 그런 저런 뭐야 뭐지 왜 혹시 아마 정말 진짜 솔직히 너라면 좋아 좋다 같아 같다
해 해줘 해봐 해라 해요 해야 하자 하고 해도 해서 하니깐 하는데 했는데 했어 했지 됐어 됐지 할까 할게 합니다 주세요 부탁 알려줘 말해 봐 봐줘 봐봐 보자
확인 확인해 확인해봐 확인해줘 진행 진행해 진행해줘 처리해 처리해줘 있어 없어 있는 없는`.split(/\s+/);
for (const w of KO_STOPWORDS) {
  STOPWORDS.add(w);
  STOPWORDS.add(stripJosa(w));
}

// URL 에서 검색어로 쓸 것만 남긴다: 스킴·호스트·쿼리·소유자(코드 호스팅)·경로 동사·숫자는 버리고 저장소·경로 이름만(이슈 #18).
const CODE_HOSTS = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org)$/i;
const ROUTE_WORDS = new Set(['pull', 'pulls', 'issues', 'issue', 'blob', 'tree', 'commit', 'commits', 'compare', 'releases', 'tag', 'tags', 'browse', 'wiki', 'main', 'master', 'edit', 'view', 'files', 'actions', 'runs', 'www']);

/** 글 안의 URL 을 저장소·경로 이름만 남긴 글로 바꾼다 @param {string} text */
export function cleanUrls(text) {
  return text.replace(/\bhttps?:\/\/[^\s<>"')\]]+/gi, (url) => {
    // 사용자가 붙여 넣은 글이라 깨진 URL 도 온다. 해석하지 못하면 그 URL(또는 그 경로 조각)은 검색어로 쓰지 않는다.
    let u;
    try {
      u = new URL(url);
    } catch {
      return ' ';
    }
    const decode = (/** @type {string} */ x) => {
      try {
        return decodeURIComponent(x);
      } catch {
        return '';
      }
    };
    let segs = u.pathname.split('/').filter(Boolean).map(decode);
    if (CODE_HOSTS.test(u.hostname)) segs = segs.slice(1);
    return ` ${segs.filter((x) => !ROUTE_WORDS.has(x.toLowerCase()) && !/^\d+$/.test(x)).join(' ')} `;
  });
}

/** 순위 검색용 낱말 목록: 소문자, 불용어·한 글자 제외, 중복 제거 @param {string} query */
export function rankTerms(query) {
  if (typeof query !== 'string' || query.trim() === '') throw new AlcError('INVALID_INPUT', 'query 가 비어 있음');
  const out = [];
  for (const m of cleanUrls(query).toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = HANGUL_END_RE.test(m[0]) ? stripJosa(m[0]) : m[0];
    if ([...w].length < 2 || STOPWORDS.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

/**
 * Select up to three full state items for a later turn. Match code names literally.
 * Ordinary words need independent support in the title or body. Weak candidates
 * remain available to the caller for pointers and explicit recall.
 * @template {{subject: string, body: string}} T
 * @param {T[]} items unseen active items in recall order
 * @param {string} query the cleaned prompt
 */
export function selectLaterItems(items, query) {
  if (!items.length) return [];
  const words = rankTerms(query).slice(0, MAX_SEARCH_TERMS);
  const tokens = query.match(/\.?[a-zA-Z][a-zA-Z0-9]*(?:[._/-][a-zA-Z0-9]+)*(?:\+\+|#)?/g) ?? [];
  const names = tokens.filter(t => /[._/+#-]|[a-z][A-Z]|[A-Z]{2,}[a-z]|^[A-Z]{2,}\d*$/.test(t)).slice(0, MAX_SEARCH_TERMS);
  const nameMatch = names.length ? new RegExp(
    '(?<![a-zA-Z0-9_])(?:' + [...new Set(names)].map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![a-zA-Z0-9_])', 'i',
  ) : null;
  const matches = [];
  for (const item of items) {
    let priority = 0;
    if (nameMatch?.test(item.subject)) priority = 3;
    else if (nameMatch?.test(item.body)) priority = 2;
    else {
      const titleWords = new Set(passageTerms(item.subject));
      const inTitle = words.some(w => titleWords.has(w));
      const bodyWords = new Set(item.body.trim() ? passageTerms(item.body) : []);
      const matched = words.filter(w => titleWords.has(w) || bodyWords.has(w)).length;
      const topicMatch = inTitle && (matched >= 2 || words.length === 1);
      const bodyMatch = matched >= 3 && matched >= words.length / 2;
      if (topicMatch || bodyMatch) priority = 1;
    }
    if (priority) matches.push({ item, priority });
  }
  // Stable sort preserves the recall ranking within each evidence tier.
  return matches.sort((a, b) => b.priority - a.priority).slice(0, 3).map(m => m.item);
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
 * 기호 포함 기술 용어 정규화(색인·질의 양쪽 동일 적용). @param {string} text
 */
function symbolTokens(text) {
  const out = [];
  if (/(?:^|[^\p{L}\p{N}])c\+\+(?:$|[^\p{L}\p{N}])/iu.test(text)) out.push('cpp');
  if (/(?:^|[^\p{L}\p{N}])c#(?:$|[^\p{L}\p{N}])/iu.test(text)) out.push('csharp');
  if (/(?:^|[^\p{L}\p{N}])\.env(?:\b|[._-])/iu.test(text)) out.push('dotenv');
  if (/\bnode\.js\b/i.test(text)) out.push('nodejs');
  if (/\bnext\.js\b/i.test(text)) out.push('nextjs');
  return out;
}

/**
 * camelCase / PascalCase 식별자를 하위 낱말로 분할한다.
 * 예: StripeWebhookHandler -> ['stripe', 'webhook', 'handler'], getHTTPResponse -> ['get', 'http', 'response']
 * @param {string} word @returns {string[]}
 */
export function splitCamelParts(word) {
  if (!/[a-z][A-Z]|[A-Z]{2,}[a-z]/.test(word)) return [];
  const spaced = word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return spaced
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 2);
}

/**
 * FTS5 낱말 색인(pass_words, events_words, items_words)에 넣기 전 텍스트 확장.
 * 원문을 유지하면서 camelCase/PascalCase 분할 토큰과 C++/C#/.env 정규화 토큰을 뒤에 덧붙인다.
 * @param {string} text @returns {string}
 */
export function expandIndexText(text) {
  if (typeof text !== 'string' || !text) return text;
  const extra = new Set(symbolTokens(text));
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]{2,}/g)) {
    for (const part of splitCamelParts(m[0])) extra.add(part);
  }
  return extra.size ? `${text} ${[...extra].join(' ')}` : text;
}

/** 한글 꼬리에서 조사만 뗀다(남는 글자가 2자 이상일 때) @param {string} word */
function stripHangulTailJosa(word) {
  for (const j of JOSA_Q) {
    if (!word.endsWith(j)) continue;
    const rest = word.slice(0, -j.length);
    if ([...rest].length >= 2) return rest;
    if (j === '으로') return word;
  }
  return word;
}

/**
 * 조사 떼기(패시지 질의용). 영숫자+한글("dev에선", "S3버킷", "Stripe웹훅", "A안")에서
 * 한글 꼬리가 조사면 영숫자만(단 1자 영숫자는 원형 유지), 조사 아니면 영숫자와 한글 명사를 모두 살린다.
 * @param {string} word @returns {string[]}
 */
function stripJosaQueryTokens(word) {
  if (!HANGUL_END_RE.test(word)) return [word];
  const mixed = word.match(/^([a-z0-9]+)([가-힣]+)$/i);
  if (mixed) {
    const [, head, tail] = mixed;
    if (JOSA_Q.includes(tail)) return head.length >= 2 ? [head] : [word];
    const cleanTail = stripHangulTailJosa(tail);
    const res = [];
    if (head.length >= 2) res.push(head);
    if ([...cleanTail].length >= 2) res.push(cleanTail);
    else res.push(word);
    return res.length ? res : [word];
  }
  return [stripHangulTailJosa(word)];
}

/**
 * 패시지 검색어: 하이픈 식별자("wait-for", "lms-sse-api"), 기호 기술어(C++/C#/.env),
 * camelCase 분할 낱말, 한영 복합어("S3버킷", "Stripe웹훅")를 손실 없이 뽑는다.
 * @param {string} query @returns {string[]}
 */
export function passageTerms(query) {
  if (typeof query !== 'string' || query.trim() === '') throw new AlcError('INVALID_INPUT', 'query 가 비어 있음');
  const out = [];
  const push = (w) => {
    if ([...w].length < 2 || STOPWORDS.has(w) || out.includes(w)) return;
    out.push(w);
  };
  const cleaned = cleanUrls(query);
  for (const s of symbolTokens(cleaned)) push(s);
  const lower = cleaned.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]+(?:-[a-z0-9]+)+/g)) if (!out.includes(m[0])) out.push(m[0]);
  for (const m of cleaned.matchAll(/[\p{L}\p{N}]+/gu)) {
    const raw = m[0];
    const low = raw.toLowerCase();
    for (const w of stripJosaQueryTokens(low)) push(w);
    for (const part of splitCamelParts(raw)) push(part);
  }
  return out;
}

// 도메인 코딩 기본 한영·약어 별칭 묶음(외부 의존성 0, 비코딩 질의에는 반응하지 않음)
const DEFAULT_ALIAS_GROUPS = [
  ['pg', 'postgresql', 'postgres'],
  ['k8s', 'kubernetes', '쿠버네티스'],
  ['auth', 'authentication', '인증'],
  ['env', 'environment', '환경변수'],
  ['pr', 'pull request', '풀 리퀘스트'],
  ['db', 'database', '데이터베이스'],
  ['ttl', '만료시간', 'expiration'],
  ['rate limit', '호출 제한', '속도 제한'],
  ['idempotency', '멱등성'],
  ['migration', '마이그레이션'],
  ['auto-migrate', 'auto migration', '자동 마이그레이션'],
  ['manual approval', '수동 승인'],
  ['circuit breaker', '서킷 브레이커'],
  ['settlement', '정산'],
  ['batch', '배치'],
  ['schedule', '스케줄', '일정'],
  ['webhook', '웹훅'],
  ['bucket', '버킷'],
  ['lock', '락'],
  ['rounding', '반올림', '절사'],
  ['rollback', '롤백'],
  ['deploy', '배포'],
  ['cache', '캐시'],
  ['timeout', '타임아웃'],
  ['retry', '재시도'],
  ['backoff', '백오프'],
  ['schema', '스키마'],
  ['partition', 'partitioning', '파티셔닝'],
  ['payment', '결제'],
  ['logging', '로깅'],
  ['middleware', '미들웨어'],
  ['tenant', '테넌트'],
  ['production', '운영'],
  ['staging', '스테이징'],
  ['refactor', '리팩토링'],
  ['worktree', '워크트리'],
  ['compaction', '압축'],
];

/** @param {string} haystack @param {string} alias */
function hasAlias(haystack, alias) {
  if (/^[a-z0-9]{2,4}$/.test(alias)) {
    return new RegExp(`(?:^|[^a-z0-9])${alias}(?:$|[^a-z0-9])`, 'i').test(haystack);
  }
  return haystack.includes(alias);
}

/**
 * 도메인 코딩 약어·한영 교차 별칭을 확장한 보조 질의 문자열을 만든다.
 * 일치하는 코딩 별칭이 없으면 빈 문자열을 돌려주어 일반 질의에 영향을 주지 않는다.
 * @param {string} query @param {Record<string, string[]>} [customAliases] @returns {string}
 */
export function expandAliasQuery(query, customAliases) {
  if (typeof query !== 'string' || !query.trim()) return '';
  const lower = query.toLowerCase();
  const groups = [...DEFAULT_ALIAS_GROUPS];
  if (customAliases && typeof customAliases === 'object') {
    for (const [k, vals] of Object.entries(customAliases)) {
      if (Array.isArray(vals) && vals.length) groups.push([k.toLowerCase(), ...vals.map((v) => String(v).toLowerCase())]);
    }
  }
  const added = [];
  for (const grp of groups) {
    if (!grp.some((a) => hasAlias(lower, a))) continue;
    for (const a of grp) {
      if (!hasAlias(lower, a) && !added.includes(a)) added.push(a);
    }
  }
  return added.slice(0, 16).join(' ');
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
