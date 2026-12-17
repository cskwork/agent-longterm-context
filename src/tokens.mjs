// 토큰 예산.
//
// 정확한 토크나이저를 쓰지 않는다(외부 의존성 0 원칙). 글자 수 기반 근사:
//   ASCII 글자 4개 ≈ 1토큰, 그 밖의 글자(한글 등) 1개 ≈ 1토큰.
// 실제 모델 토크나이저와 크게(±50% 이상) 다를 수 있다. "대략 이만큼 넘지 않게" 정도로만 쓴다.

import { AlcError } from './errors.mjs';

export const MIN_BUDGET = 100;
export const MAX_BUDGET = 50000;
/** compose 가 생략 안내 몫으로 남겨 두는 근사 토큰 */
export const FOOTER_RESERVE = 40;

/** @param {string} text */
export function estimateTokens(text) {
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if (/** @type {number} */ (ch.codePointAt(0)) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

/** 토큰 예산 안의 가장 긴 접두사를 코드포인트 경계에서 자른다(원본 v0.9.5). @param {string} text @param {number} budget */
export function tokenPrefix(text, budget) {
  const maxQuarters = 4 * Math.floor(budget);
  let quarters = 0;
  let end = 0;
  for (const ch of text) {
    quarters += /** @type {number} */ (ch.codePointAt(0)) < 128 ? 1 : 4;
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

/** 한 줄을 남은 예산에 맞게 자른다. @param {string} line @param {number} tokens */
function cutLine(line, tokens) {
  let out = '';
  for (const ch of line) {
    if (estimateTokens(out + ch + '…') > tokens) break;
    out += ch;
  }
  return out + '…';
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
  let used = estimateTokens(header.join('\n'));
  const total = budget - FOOTER_RESERVE;
  if (used > total) throw new AlcError('INVALID_INPUT', `budget ${budget} 이 머리말조차 담지 못함`);
  // 빈 섹션의 몫은 나머지 섹션이 나눠 쓴다(빈 섹션 몫이 버려지면 예산을 다 못 쓴다)
  const shareSum = sections.filter((x) => x.lines.length > 0).reduce((s, x) => s + x.share, 0);
  let carry = 0;
  /** @type {{title: string, size: number, lines: string[], costs: number[]}[]} */
  const blocks = [];
  for (const sec of sections) {
    if (sec.lines.length === 0) continue;
    let cap = Math.floor(((total - estimateTokens(header.join('\n'))) * sec.share) / shareSum) + carry;
    const titleCost = estimateTokens(sec.title) + 1;
    const block = { title: sec.title, size: sec.lines.length, lines: /** @type {string[]} */ ([]), costs: /** @type {number[]} */ ([]) };
    blocks.push(block);
    let secUsed = 0;
    for (const line of sec.lines) {
      const added = block.lines.length;
      const cost = estimateTokens(line) + 1 + (added === 0 ? titleCost : 0);
      const room = Math.min(cap - secUsed, total - used);
      if (cost <= room) {
        block.lines.push(line);
        block.costs.push(cost);
        secUsed += cost;
        used += cost;
      } else if (added === 0 && room - titleCost > 20) {
        // 첫 줄조차 넘치면 잘라서라도 하나는 싣는다(섹션 전체가 사라지지 않게).
        const cut = cutLine(line, room - titleCost - 1);
        const c = titleCost + estimateTokens(cut) + 1;
        block.lines.push(cut);
        block.costs.push(c);
        secUsed += c;
        used += c;
      } else {
        break;
      }
    }
    carry = Math.max(0, cap - secUsed);
  }
  // 생략 안내도 예산 안에 넣는다. 섹션별 안내 → 합계 안내 순으로 맞춰 보고, 그래도 넘치면 뒤 줄부터 빼서 생략 수에 더한다.
  // 맞는지는 실제로 이어 붙인 글로 잰다(줄마다 더한 used 는 실제보다 조금 크다).
  const render = (/** @type {string} */ n) => {
    const lines = [...header];
    for (const b of blocks) if (b.lines.length > 0) lines.push('', b.title, ...b.lines);
    if (n) lines.push('', n);
    return lines.join('\n');
  };
  let note = '';
  for (;;) {
    const omitted = blocks.reduce((n, b) => n + b.size - b.lines.length, 0);
    if (omitted === 0) break;
    const perSection = blocks.filter((b) => b.size > b.lines.length).map((b) => `${b.title.replace(/^#+\s*/, '')} ${b.size - b.lines.length}건`);
    const candidates = [
      `(예산 ${budget} 근사 토큰 초과로 생략: ${perSection.join(', ')}. ${footerHint})`,
      `(예산 ${budget} 근사 토큰 초과로 ${omitted}건 생략.${footerHint ? ` ${footerHint}` : ''})`,
    ];
    note = candidates.find((c) => estimateTokens(render(c)) <= budget) ?? '';
    if (note) break;
    const last = blocks.findLast((b) => b.lines.length > 0);
    if (!last) {
      note = `(${omitted}건 생략)`;
      break;
    }
    last.lines.pop();
    used -= /** @type {number} */ (last.costs.pop());
  }
  const omitted = blocks.reduce((n, b) => n + b.size - b.lines.length, 0);
  if (note) used += estimateTokens(note) + 2;
  return { text: render(note), usedTokens: used, omitted };
}
