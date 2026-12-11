import assert from 'node:assert/strict';

export function gradeOne(trial, prediction) {
  if (!prediction) return 'missing';
  if (prediction.status === 'reader_error') return 'reader_error';
  if (!Object.hasOwn(prediction, 'answer')) return 'malformed';
  const answer = prediction.answer;
  if (answer === null) return trial.positive ? 'abstained' : 'correct_abstention';
  if (
    !answer ||
    typeof answer !== 'object' ||
    !Number.isSafeInteger(answer.pr) ||
    typeof answer.path !== 'string' ||
    !answer.path.trim()
  )
    return 'malformed';
  if (!trial.positive) return 'false_claim';
  if (answer.pr !== trial.gold) return 'wrong_pr';
  const record = trial.records.find((r) => r.pr === answer.pr);
  if (!record) return 'unsupported';
  return record.paths.includes(answer.path) ? 'correct' : 'wrong_path';
}

export function gradePredictions(trials, predictions) {
  const byId = new Map(trials.map((t) => [t.id, t]));
  const answers = new Map();
  for (const p of predictions) {
    assert(p && byId.has(p.id), 'Prediction references an unknown case');
    assert(!answers.has(p.id), 'Duplicate prediction: ' + p.id);
    assert.equal(p.inputHash, byId.get(p.id).inputHash, 'Prediction belongs to a different input: ' + p.id);
    answers.set(p.id, p);
  }
  const rows = trials.map((t) => ({
    id: t.id,
    sourceIssue: t.key,
    positive: t.positive,
    goldVisible: t.records.some((r) => r.pr === t.gold),
    verdict: gradeOne(t, answers.get(t.id)),
  }));
  const counts = {};
  for (const r of rows) {
    const group = r.positive ? 'supported' : 'controls';
    counts[group] ??= { total: 0 };
    counts[group].total++;
    counts[group][r.verdict] = (counts[group][r.verdict] ?? 0) + 1;
  }
  const supported = rows.filter((r) => r.positive && r.goldVisible);
  return {
    counts,
    whenGoldVisible: {
      n: supported.length,
      correct: supported.filter((r) => r.verdict === 'correct').length,
    },
    rows,
  };
}
