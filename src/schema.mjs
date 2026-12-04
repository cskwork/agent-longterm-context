// 작은 JSON Schema 검증기 (도구 입력 검증용).
// 지원 키워드: type, enum, const, required, properties, additionalProperties(false), items,
// minLength, maxLength, pattern, minimum, maximum, minItems, maxItems, oneOf.
// oneOf 의 모든 갈래가 같은 속성에 const 를 두면 그 속성으로 갈래를 고른다(판별자) — 오류 문구를 읽기 쉽게 하려는 것.
// 지원하지 않는 키워드는 무시하지 않고 오류를 낸다(스키마 작성 실수를 숨기지 않기 위해).

const KNOWN = new Set([
  'type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'items',
  'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'minItems', 'maxItems', 'oneOf',
  'description', 'default', 'title', 'examples',
]);

/** @param {unknown} v */
function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/**
 * @param {Record<string, any>} schema
 * @param {unknown} value
 * @returns {string[]} 오류 목록 (비어 있으면 통과)
 */
export function validate(schema, value) {
  /** @type {string[]} */
  const errors = [];
  check(schema, value, '$', errors);
  return errors;
}

/** @param {Record<string, any>} s @param {any} v @param {string} at @param {string[]} errs */
function check(s, v, at, errs) {
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`스키마 ${at} 에 지원하지 않는 키워드 ${k}`);
  if (s.oneOf) return checkOneOf(s.oneOf, v, at, errs);
  const t = typeOf(v);
  if (s.type && !(s.type === t || (s.type === 'number' && t === 'integer'))) {
    errs.push(`${at}: ${s.type} 이어야 함 (받은 형식: ${t})`);
    return;
  }
  if ('const' in s && v !== s.const) errs.push(`${at}: ${JSON.stringify(s.const)} 이어야 함 (받은 값: ${JSON.stringify(v)})`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${at}: ${s.enum.map((x) => JSON.stringify(x)).join(' | ')} 중 하나여야 함 (받은 값: ${JSON.stringify(v)})`);
  if (t === 'string') {
    const len = [...v].length;
    if (s.minLength !== undefined && len < s.minLength) errs.push(`${at}: 최소 ${s.minLength}자 (받은 길이 ${len})`);
    if (s.maxLength !== undefined && len > s.maxLength) errs.push(`${at}: 최대 ${s.maxLength}자 (받은 길이 ${len})`);
    if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) errs.push(`${at}: 형식 ${s.pattern} 에 맞지 않음 (받은 값: ${JSON.stringify(v)})`);
  }
  if (t === 'integer' || t === 'number') {
    if (s.minimum !== undefined && v < s.minimum) errs.push(`${at}: ${s.minimum} 이상이어야 함 (받은 값: ${v})`);
    if (s.maximum !== undefined && v > s.maximum) errs.push(`${at}: ${s.maximum} 이하여야 함 (받은 값: ${v})`);
  }
  if (t === 'array') {
    if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${at}: 최소 ${s.minItems}개 (받은 개수 ${v.length})`);
    if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${at}: 최대 ${s.maxItems}개 (받은 개수 ${v.length})`);
    if (s.items) v.forEach((x, i) => check(s.items, x, `${at}[${i}]`, errs));
  }
  if (t === 'object') {
    for (const r of s.required ?? []) if (!(r in v)) errs.push(`${at}.${r}: 필수 값이 없음`);
    const props = s.properties ?? {};
    for (const [k, x] of Object.entries(v)) {
      if (k in props) check(props[k], x, `${at}.${k}`, errs);
      else if (s.additionalProperties === false) errs.push(`${at}.${k}: 알 수 없는 속성 (허용: ${Object.keys(props).join(', ')})`);
    }
  }
}

/** @param {Record<string, any>[]} branches @param {any} v @param {string} at @param {string[]} errs */
function checkOneOf(branches, v, at, errs) {
  const disc = discriminator(branches);
  if (disc !== null && typeOf(v) === 'object') {
    const allowed = branches.map((b) => b.properties[disc].const);
    const chosen = branches.find((b) => b.properties[disc].const === v[disc]);
    if (!chosen) {
      errs.push(`${at}.${disc}: ${allowed.map((x) => JSON.stringify(x)).join(' | ')} 중 하나여야 함 (받은 값: ${JSON.stringify(v[disc])})`);
      return;
    }
    check(chosen, v, at, errs);
    return;
  }
  const results = branches.map((b) => {
    /** @type {string[]} */
    const e = [];
    check(b, v, at, e);
    return e;
  });
  const ok = results.filter((e) => e.length === 0).length;
  if (ok === 1) return;
  if (ok > 1) errs.push(`${at}: 허용 형식 여러 개에 동시에 맞음`);
  else errs.push(`${at}: 허용 형식 어느 것에도 맞지 않음 (${results.map((e) => e[0]).join(' / ')})`);
}

/** @param {Record<string, any>[]} branches */
function discriminator(branches) {
  if (!branches.every((b) => b.type === 'object' && b.properties)) return null;
  const keys = Object.keys(branches[0].properties).filter((k) => branches.every((b) => b.properties[k] && 'const' in b.properties[k]));
  return keys.length ? keys[0] : null;
}
