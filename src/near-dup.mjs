// 거의 같은 줄 찾기(MinHash LSH). 외부 패키지 없이.
//
// 압축 요약을 새로 쓸 때마다 규칙 줄의 문구가 조금씩 바뀐다(조사·어순·동의어·문장부호). 정확히 같은 줄만 세면 이런 사본은
// 틀로 잡히지 않는다. 줄을 정규화하고(소문자, 글자·숫자 밖은 지움) 글자 3-gram 집합의 Jaccard 유사도로 비교한다.
// 숫자는 그대로 둔다: 숫자를 같게 보면 "ts=… 티켓 PROJ-12 처리" 처럼 뼈대만 같고 내용이 다른 줄이 사본으로 잡힌다(실사용 기록 표본에서 확인).
// 모든 쌍을 비교하지 않도록 MinHash 서명을 띠(band)로 나눠, 띠 하나라도 같은 줄끼리만 후보로 보고 실제 유사도를 잰다.

const LETTER = /[\p{L}\p{N}]/u;

/**
 * 비교용 정규화: 소문자, 글자·숫자 밖은 지움. tokens 는 글자·숫자가 이어진 덩어리 수(낱말 수).
 * 훅이 노트 수천 줄을 매번 훑으므로 정규식 치환 대신 글자를 한 번 훑는다(ASCII·한글 음절은 바로 판정).
 * @param {string} line @returns {{key: string, tokens: number}}
 */
export function nearKey(line) {
  const s = line.toLowerCase();
  let key = '';
  let tokens = 0;
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const keep = (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 0xac00 && c <= 0xd7a3) || (c > 0x7f && LETTER.test(s[i]));
    if (keep) {
      key += s[i];
      if (!inWord) tokens++;
    }
    inWord = keep;
  }
  return { key, tokens };
}

/** 글자 3-gram 해시 집합(정렬, 중복 없음) @param {string} key @returns {Uint32Array} */
export function shingles(key) {
  const n = Math.max(0, key.length - 2);
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let h = 2166136261;
    for (let j = i; j < i + 3; j++) h = Math.imul(h ^ key.charCodeAt(j), 16777619);
    out[i] = h >>> 0;
  }
  out.sort();
  let m = 0;
  for (let i = 0; i < n; i++) if (i === 0 || out[i] !== out[i - 1]) out[m++] = out[i];
  return out.subarray(0, m);
}

/** 정렬된 두 집합의 Jaccard 유사도 @param {Uint32Array} a @param {Uint32Array} b */
export function jaccard(a, b) {
  if (a.length === 0 || b.length === 0) return 0;
  let i = 0;
  let j = 0;
  let inter = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      inter++;
      i++;
      j++;
    } else if (a[i] < b[j]) i++;
    else j++;
  }
  return inter / (a.length + b.length - inter);
}

// 서명 24개를 3개씩 띠 8개로: Jaccard 0.7 인 두 줄이 후보가 될 확률 1-(1-0.7^3)^8 ≈ 0.97, 0.3 이면 ≈ 0.2
const K = 24;
const ROWS = 3;
const SEEDS = Array.from({ length: K }, (_, i) => Math.imul(0x9e3779b1, i + 1) >>> 0);

/** MinHash 띠 열쇠들 @param {Uint32Array} sh @returns {string[]} */
export function bands(sh) {
  const mins = new Array(K).fill(0xffffffff);
  for (const x of sh) {
    for (let k = 0; k < K; k++) {
      let h = Math.imul(x ^ SEEDS[k], 0x85ebca6b);
      h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35) >>> 0;
      if (h < mins[k]) mins[k] = h;
    }
  }
  const out = [];
  for (let b = 0; b < K / ROWS; b++) out.push(`${b}:${mins.slice(b * ROWS, b * ROWS + ROWS).join(',')}`);
  return out;
}

/**
 * 거의 같은 줄 묶음 색인. lines: 원문 id 와 줄 목록. 서로 유사도 threshold 이상으로 이어진 줄 묶음이
 * minEvents 개 이상의 서로 다른 원문에 나오면 그 묶음의 줄을 모두 틀 후보로 둔다.
 * @param {{id: number, lines: string[]}[]} events
 * @param {{threshold: number, minChars: number, minTokens: number, minEvents: number}} o
 */
export function buildNearIndex(events, { threshold, minChars, minTokens, minEvents }) {
  /** 비교 대상 줄의 열쇠. 짧은 줄(글자 minChars 미만, 낱말 minTokens 미만)은 null @param {string} line */
  const keyOf = (line) => {
    if (line.length < minChars) return null;
    const { key, tokens } = nearKey(line);
    return key.length >= minChars && tokens >= minTokens ? key : null;
  };
  /** @type {Map<string, {sh: Uint32Array, ev: Set<number>}>} */
  const lines = new Map();
  for (const { id, lines: ls } of events) {
    for (const l of ls) {
      const k = keyOf(l);
      if (k === null) continue;
      let x = lines.get(k);
      if (!x) lines.set(k, (x = { sh: shingles(k), ev: new Set() }));
      x.ev.add(id);
    }
  }
  const keys = [...lines.keys()];
  const parent = keys.map((_, i) => i);
  const find = (/** @type {number} */ i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  /** @type {Map<string, number[]>} */
  const buckets = new Map();
  keys.forEach((k, i) => {
    for (const b of bands(/** @type {any} */ (lines.get(k)).sh)) {
      const a = buckets.get(b);
      if (a) a.push(i);
      else buckets.set(b, [i]);
    }
  });
  for (const a of buckets.values()) {
    // 띠 하나에 줄이 지나치게 많이 몰리면(아주 흔한 짧은 꼴) 쌍 비교를 건너뛴다
    if (a.length < 2 || a.length > 64) continue;
    for (let i = 0; i < a.length; i++) {
      for (let j = i + 1; j < a.length; j++) {
        const p = find(a[i]);
        const q = find(a[j]);
        if (p !== q && jaccard(/** @type {any} */ (lines.get(keys[a[i]])).sh, /** @type {any} */ (lines.get(keys[a[j]])).sh) >= threshold) parent[p] = q;
      }
    }
  }
  /** @type {Map<number, {keys: string[], ev: Set<number>}>} */
  const groups = new Map();
  keys.forEach((k, i) => {
    const r = find(i);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = { keys: [], ev: new Set() }));
    g.keys.push(k);
    for (const e of /** @type {any} */ (lines.get(k)).ev) g.ev.add(e);
  });
  /** @type {{key: string, sh: Uint32Array}[]} */
  const members = [];
  /** @type {Map<string, number[]>} */
  const index = new Map();
  for (const g of groups.values()) {
    if (g.ev.size < minEvents) continue;
    for (const key of g.keys) {
      const sh = /** @type {any} */ (lines.get(key)).sh;
      const m = members.push({ key, sh }) - 1;
      for (const b of bands(sh)) {
        const a = index.get(b);
        if (a) a.push(m);
        else index.set(b, [m]);
      }
    }
  }
  const memberKeys = new Set(members.map((m) => m.key));
  /** @type {Map<string, boolean>} 판정해 둔 줄 열쇠 */
  const seenKeys = new Map();
  /** 이 줄이 틀 후보 묶음의 줄과 거의 같은가 @param {string} line */
  const has = (line) => {
    if (members.length === 0) return false;
    const k = keyOf(line);
    if (k === null) return false;
    if (memberKeys.has(k)) return true;
    const known = seenKeys.get(k);
    if (known !== undefined) return known;
    const sh = shingles(k);
    const seen = new Set();
    let found = false;
    for (const b of bands(sh)) {
      for (const m of index.get(b) ?? []) {
        if (seen.has(m)) continue;
        seen.add(m);
        if (jaccard(sh, members[m].sh) >= threshold) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (seenKeys.size < 20000) seenKeys.set(k, found);
    return found;
  };
  return { size: members.length, has };
}
