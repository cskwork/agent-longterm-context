// 토큰 예산.
//
// 정확한 토크나이저를 쓰지 않는다(외부 의존성 0 원칙). 글자 수 기반 근사:
//   ASCII 글자 4개 ≈ 1토큰, 그 밖의 글자(한글 등) 1개 ≈ 1토큰.
// 실제 모델 토크나이저와 크게(±50% 이상) 다를 수 있다. "대략 이만큼 넘지 않게" 정도로만 쓴다.

import { AlcError } from './errors.mjs';

export const MIN_BUDGET = 100;
export const MAX_BUDGET = 50000;

/** 코드포인트 하나의 비용을 1/4 토큰 단위로 센다. @param {string} ch */
function tokenQuarters(ch) {
  return ch.charCodeAt(0) < 128 ? 1 : 4;
}

/** @param {string} text */
export function estimateTokens(text) {
  let quarters = 0;
  for (const ch of text) quarters += tokenQuarters(ch);
  return Math.ceil(quarters / 4);
}

/** 토큰 예산 안의 가장 긴 접두사를 코드포인트 경계에서 자른다. @param {string} text @param {number} budget */
export function tokenPrefix(text, budget) {
  const maxQuarters = 4 * Math.floor(budget);
  let quarters = 0;
  let end = 0;
  for (const ch of text) {
    quarters += tokenQuarters(ch);
    if (quarters > maxQuarters) break;
    end += ch.length;
  }
  return text.slice(0, end);
}

/** @param {unknown} budget */
export function checkBudget(budget) {
  if (!Number.isInteger(budget) || /** @type {number} */ (budget) < MIN_BUDGET || /** @type {number} */ (budget) > MAX_BUDGET) {
    throw new AlcError('INVALID_INPUT', `budget 은 ${MIN_BUDGET}~${MAX_BUDGET} 사이 정수여야 함: ${JSON.stringify(budget)}`);
  }
  return /** @type {number} */ (budget);
}

/**
 * 섹션별 몫(share)을 두고 예산 안에서 줄을 채운다.
 * 앞 섹션이 쓰지 않은 몫은 뒤 섹션으로 넘어간다. 섹션 안에서는 줄 순서(=우선순위)대로 채우고,
 * 들어가지 못한 줄은 "N건 생략"으로 표시한다(숨기지 않는다).
 *
 * @param {{header: string[], sections: {title: string, lines: string[], share: number}[], budget: number, footerHint: string}} o
 * @returns {{text: string, usedTokens: number, omitted: number}}
 */
export function compose({ header, sections, budget, footerHint }) {
  const FOOTER_RESERVE = 40;
  const out = [...header];
  let used = estimateTokens(header.join('\n'));
  const total = budget - FOOTER_RESERVE;
  if (used > total) throw new AlcError('INVALID_INPUT', `budget ${budget} 이 머리말조차 담지 못함`);
  // 빈 섹션의 몫은 나머지 섹션이 나눠 쓴다(빈 섹션 몫이 버려지면 예산을 다 못 쓴다)
  const shareSum = sections.filter((x) => x.lines.length > 0).reduce((s, x) => s + x.share, 0);
  let carry = 0;
  let omitted = 0;
  /** @type {string[]} */
  const omittedNotes = [];
  for (const sec of sections) {
    if (sec.lines.length === 0) continue;
    let cap = Math.floor(((total - estimateTokens(header.join('\n'))) * sec.share) / shareSum) + carry;
    const titleCost = estimateTokens(sec.title) + 1;
    let secUsed = 0;
    let added = 0;
    for (const line of sec.lines) {
      const cost = estimateTokens(line) + 1 + (added === 0 ? titleCost : 0);
      const room = Math.min(cap - secUsed, total - used);
      if (cost <= room) {
        if (added === 0) out.push('', sec.title);
        out.push(line);
        secUsed += cost;
        used += cost;
        added++;
      } else if (added === 0 && room - titleCost > 20) {
        // 첫 줄조차 넘치면 잘라서라도 하나는 싣는다(섹션 전체가 사라지지 않게).
        const lineBudget = room - titleCost - 1;
        const cut = tokenPrefix(line, lineBudget - estimateTokens('…')) + '…';
        out.push('', sec.title, cut);
        const c = titleCost + estimateTokens(cut) + 1;
        secUsed += c;
        used += c;
        added++;
      } else {
        break;
      }
    }
    const skipped = sec.lines.length - added;
    if (skipped > 0) {
      omitted += skipped;
      omittedNotes.push(`${sec.title.replace(/^#+\s*/, '')} ${skipped}건`);
    }
    carry = Math.max(0, cap - secUsed);
  }
  if (omitted > 0) {
    const note = `(예산 ${budget} 근사 토큰 초과로 생략: ${omittedNotes.join(', ')}. ${footerHint})`;
    out.push('', note);
    used += estimateTokens(note) + 2;
  }
  return { text: out.join('\n'), usedTokens: used, omitted };
}
