// 패시지(스키마 3): 긴 원문을 약 1,100자 조각으로 나누고, 같은 내용(공백·ISO 시각·긴 hex 무시)이 반복되면 최신 1건만 색인한다.
// 이유: 실무 코딩 기록에서 사용자 글자의 85%가 1만~2만 자짜리 반복 프롬프트였고, 원문 한 건 단위 색인은 서로 다른 단락의
// 낱말이 우연히 겹친 원문을 올리고 같은 단락을 여러 번 싣는다(2026-12-07 평가, docs/coding-agent-tuning.md).
import { createHash } from 'node:crypto';

export const PASSAGE_TARGET = 1100;
const PASSAGE_OVERLAP = 150;

/**
 * 긴 글을 자연 경계(\n---, 마크다운 제목, 빈 줄)에서 약 target 자 조각으로. 짧은 글(target+300 이하)은 통째로 한 조각.
 * 경계 없이 너무 긴 덩어리는 overlap 을 두고 잘라 나눈다.
 * @param {string} text @returns {{start: number, end: number, text: string}[]}
 */
export function chunkText(text, target = PASSAGE_TARGET, overlap = PASSAGE_OVERLAP) {
  if (text.length <= target + 300) return [{ start: 0, end: text.length, text }];
  const spans = [];
  let last = 0;
  for (const m of text.matchAll(/\n---+\n|\n(?=#{1,3} )|\n\n+/g)) {
    if (/** @type {number} */ (m.index) > last) spans.push([last, m.index]);
    last = /** @type {number} */ (m.index) + m[0].length;
  }
  if (last < text.length) spans.push([last, text.length]);
  const chunks = [];
  /** @type {number|null} */ let cs = null;
  /** @type {number|null} */ let ce = null;
  const flush = () => {
    if (cs === null || ce === null) return;
    chunks.push({ start: cs, end: ce, text: text.slice(cs, ce) });
    cs = null;
    ce = null;
  };
  for (const [s, e] of spans) {
    if (e - s > target + 400) {
      flush();
      for (let pos = s; pos < e; pos += target - overlap) {
        const end = Math.min(e, pos + target);
        chunks.push({ start: pos, end, text: text.slice(pos, end) });
        if (end >= e) break;
      }
      continue;
    }
    if (cs === null) {
      cs = s;
      ce = e;
    } else if (e - cs <= target) ce = e;
    else {
      flush();
      cs = s;
      ce = e;
    }
  }
  flush();
  return chunks.length ? chunks : [{ start: 0, end: text.length, text }];
}

const TIMESTAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g;
const HEX = /\b[0-9a-f]{8,}\b/gi;
// FTS도 밑줄을 낱말 경계로 본다. build_<SHA>처럼 해시 정규화가 적용되지 않는 식별자도 찾는다.
const SEARCH_LITERAL = /(?<![a-z0-9])(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?|[0-9a-f]{8,})(?![a-z0-9])/gi;

/** 반복 판정에서 생략한 값은 실제 발생 위치를 정확히 찾는 검색 키로 보관한다. */
export function passageLiterals(text) {
  return [...new Set(Array.from(text.matchAll(SEARCH_LITERAL), ([value]) => value.toLowerCase()))];
}

/** 정확한 식별자는 발생 위치 색인에서, 나머지 질의는 기존 FTS에서 찾는다. */
export function withoutPassageLiterals(text) {
  return text.replace(SEARCH_LITERAL, ' ');
}

/** 반복 판정용 해시: 공백을 줄이고 ISO 시각·8자 이상 hex 를 자리표시로 바꾼 글의 sha1 @param {string} s */
export function passageHash(s) {
  const norm = s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TIMESTAMP, '<TS>')
    .replace(HEX, '<HEX>');
  return createHash('sha1').update(norm).digest('hex');
}
