import assert from 'node:assert/strict';

export function ranks(rows) {
  const n = rows.length;
  return {
    n,
    top1: rows.filter((r) => r.rank === 1).length,
    top3: rows.filter((r) => r.rank !== null && r.rank <= 3).length,
    present10: rows.filter((r) => r.rank !== null).length,
    mrr10: n ? Number((rows.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n).toFixed(5)) : null,
    exactTitles: rows.filter((r) => r.exactTitle).length,
  };
}

export function coverage(rows, budget) {
  return {
    n: rows.length,
    complete: rows.filter((r) => r.observed[budget] === r.required).length,
    partial: rows.filter((r) => r.observed[budget] > 0 && r.observed[budget] < r.required).length,
    none: rows.filter((r) => r.observed[budget] === 0).length,
  };
}

export function traceCounts(rows) {
  const counts = { n: rows.length };
  for (const r of rows) counts[r.verdict] = (counts[r.verdict] ?? 0) + 1;
  return counts;
}

export function summarize(engineering, ablation, bm25, conversation, trace) {
  const code = {};
  for (const repo of new Set(engineering.map((r) => r.repo))) {
    const selected = engineering.filter((r) => r.repo === repo);
    code[repo] = {
      normal: ranks(selected),
      bm25: ranks(
        bm25
          .filter((r) => r.repo === repo)
          .map((r) => ({ ...r, exactTitle: selected.find((v) => v.id === r.id).exactTitle })),
      ),
      vsBm25Top3: paired(
        bm25.filter((r) => r.repo === repo),
        selected,
        (r) => r.rank !== null && r.rank <= 3,
      ),
      pathsOnly: ranks(ablation.filter((r) => r.repo === repo)),
      differentTitles: ranks(selected.filter((r) => !r.exactTitle)),
      titleEffect: {
        top1: paired(
          ablation.filter((r) => r.repo === repo),
          selected,
          (r) => r.rank === 1,
        ),
        top3: paired(
          ablation.filter((r) => r.repo === repo),
          selected,
          (r) => r.rank !== null && r.rank <= 3,
        ),
      },
    };
  }
  const byType = {};
  for (const type of new Set(conversation.map((r) => r.type))) {
    const selected = conversation.filter((r) => r.type === type);
    byType[type] = { at4k: coverage(selected, 4000), at8k: coverage(selected, 8000) };
  }
  return {
    engineering: code,
    conversation: { at4k: coverage(conversation, 4000), at8k: coverage(conversation, 8000), byType },
    trace: {
      supported: traceCounts(trace.rows.filter((r) => r.positive)),
      nonDecisions: traceCounts(trace.rows.filter((r) => !r.positive && r.family !== 'document')),
      documents: traceCounts(trace.rows.filter((r) => r.family === 'document')),
      unexpected: trace.unexpected.length,
    },
  };
}

export function paired(before, after, pass) {
  const prev = new Map(before.map((r) => [r.id, pass(r)])),
    next = new Map(after.map((r) => [r.id, pass(r)]));
  assert.equal(prev.size, before.length, 'Duplicate baseline case');
  assert.equal(next.size, after.length, 'Duplicate candidate case');
  assert.deepEqual([...prev.keys()].sort(), [...next.keys()].sort(), 'Unpaired case universe');
  const result = { total: prev.size, gained: 0, lost: 0, bothPassed: 0, bothFailed: 0 };
  for (const [id, a] of prev) {
    const b = next.get(id);
    result[a ? (b ? 'bothPassed' : 'lost') : b ? 'gained' : 'bothFailed']++;
  }
  return result;
}

export function compare(a, b) {
  const trace = (r, pos) => r.trace.rows.filter((x) => x.positive === pos);
  assert.equal(a.trace.inputHash, b.trace.inputHash, 'Different trace inputs');
  return {
    engineeringTop1: paired(a.engineering, b.engineering, (r) => r.rank === 1),
    engineeringTop3: paired(a.engineering, b.engineering, (r) => r.rank !== null && r.rank <= 3),
    lme4k: paired(a.conversation, b.conversation, (r) => r.observed[4000] === r.required),
    lme8k: paired(a.conversation, b.conversation, (r) => r.observed[8000] === r.required),
    source: paired(trace(a, true), trace(b, true), (r) => r.verdict === 'correct'),
    controls: paired(trace(a, false), trace(b, false), (r) => r.verdict === 'correct_ignore'),
  };
}
