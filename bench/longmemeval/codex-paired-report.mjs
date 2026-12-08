#!/usr/bin/env node
// Compare matched Codex judgments against the published LongMemEval-S question set.
// Usage: node bench/longmemeval/codex-paired-report.mjs <run-directory>
import fs from 'node:fs';
import path from 'node:path';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length || !fs.statSync(directory).isDirectory()) {
  throw new Error('Usage: codex-paired-report.mjs <run-directory>');
}

const read = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const baseline = read(new URL('./results/s500-ledger-guide-rerun-haiku-5-5.jsonl', import.meta.url));
const expected = new Map(baseline.map((row) => [row.question_id, row]));
if (baseline.length !== 500 || expected.size !== 500) throw new Error('Expected 500 distinct reference questions');

const fields = ['mode', 'guide', 'auto_budget', 'model', 'judge_model', 'effort', 'judge_effort'];
let settings;
function load(name, scheme) {
  const file = path.join(directory, name, 'results.jsonl');
  const rows = new Map();
  if (!fs.existsSync(file)) return rows;
  for (const row of read(file)) {
    const id = row.question_id;
    const reference = expected.get(id);
    if (!reference || rows.has(id)) throw new Error(`${file}: unknown or repeated question ${id}`);
    for (const key of ['question', 'gold', 'question_type', 'abstention']) {
      if (row[key] !== reference[key]) throw new Error(`${file}: ${id} differs from S500 on ${key}`);
    }
    const verdict = /^(yes|no)[.!]?$/i.exec(row.judge_response?.trim() ?? '');
    if (row.session_id_scheme !== scheme || !verdict || row.correct !== (verdict[1].toLowerCase() === 'yes') || !row.hypothesis?.trim()) {
      throw new Error(`${file}: invalid session ID scheme, judgment, or answer for ${id}`);
    }
    if (!['auto', 'ledger-only'].includes(row.mode) || row.guide !== true || row.auto_budget !== 16000 ||
        !row.model || !row.judge_model || !row.effort || !row.judge_effort) {
      throw new Error(`${file}: invalid run configuration for ${id}`);
    }
    settings ??= Object.fromEntries(fields.map((key) => [key, row[key]]));
    for (const key of fields) {
      if (row[key] !== settings[key]) throw new Error(`${file}: ${id} has inconsistent ${key}`);
    }
    rows.set(id, row);
  }
  return rows;
}

function wilson(count, n) {
  const z = 1.959963984540054;
  const p = count / n;
  const denominator = 1 + z ** 2 / n;
  const center = (p + z ** 2 / (2 * n)) / denominator;
  const half = z * Math.sqrt(p * (1 - p) / n + z ** 2 / (4 * n ** 2)) / denominator;
  return `${(100 * Math.max(0, center - half)).toFixed(1)}–${(100 * Math.min(1, center + half)).toFixed(1)}%`;
}

function exactMcNemar(improved, regressed) {
  const n = improved + regressed;
  let mass = 0.5 ** n;
  let tail = mass;
  for (let k = 1; k <= Math.min(improved, regressed); k++) {
    mass *= (n - k + 1) / k;
    tail += mass;
  }
  return Math.min(1, 2 * tail);
}

const raw = load('raw', 'dataset');
const anon = load('anonymous', 'anonymous-v1');
const pairs = baseline.filter((q) => raw.has(q.question_id) && anon.has(q.question_id));
const complete = pairs.length === expected.size;
console.log('# Codex 세션 ID 익명화 전후 비교\n');
console.log(`**${complete ? '완료' : '미완료'}** · 원본 ${raw.size}/500 · 익명 ${anon.size}/500 · 같은 문항의 양쪽 채점 ${pairs.length}/500`);
if (settings) console.log(`\n답변 모델 \`${settings.model}\` · 채점 모델 \`${settings.judge_model}\` · 추론 강도 \`${settings.effort ?? 'default'}\` · 모드 \`${settings.mode}\` · 검색 예산 16k`);
if (!complete) {
  console.log('\n전체 500문항의 비교는 미완료입니다. 아래 수치는 양쪽 채점이 끝난 문항 기준입니다.');
  process.exitCode = 2;
}
if (!pairs.length) process.exit(process.exitCode);

const correct = (run, sample) => sample.filter((q) => run.get(q.question_id).correct).length;
const pct = (count, n) => `${count}/${n} (${(100 * count / n).toFixed(1)}%)`;
const delta = (count, n) => `${count > 0 ? '+' : ''}${(100 * count / n).toFixed(1)}%p`;
const before = correct(raw, pairs);
const after = correct(anon, pairs);
const n = pairs.length;
console.log('\n| 지표 | 원본 | 익명 | 변화 |\n|---|---:|---:|---:|');
console.log(`| 정확도 | ${pct(before, n)} | ${pct(after, n)} | ${delta(after - before, n)} |`);
console.log(`| 오답률 | ${pct(n - before, n)} | ${pct(n - after, n)} | ${delta(before - after, n)} |`);
console.log(`| 정확도 95% Wilson 신뢰구간 | ${wilson(before, n)} | ${wilson(after, n)} | |`);

const improved = pairs.filter((q) => !raw.get(q.question_id).correct && anon.get(q.question_id).correct);
const regressed = pairs.filter((q) => raw.get(q.question_id).correct && !anon.get(q.question_id).correct);
console.log(`\n양쪽 정답 ${before - regressed.length}건 · 양쪽 오답 ${n - before - improved.length}건 · 오답→정답 ${improved.length}건 · 정답→오답 ${regressed.length}건`);
if (complete) console.log(`\n양측 정확 McNemar 검정 p = ${exactMcNemar(improved.length, regressed.length).toPrecision(4)}`);

const typeOf = (q) => q.abstention ? 'abstention' : q.question_type;
console.log('\n| 유형 | 완료 / 전체 | 원본 정확도 | 익명 정확도 | 변화 |\n|---|---:|---:|---:|---:|');
for (const type of new Set(baseline.map(typeOf))) {
  const total = baseline.filter((q) => typeOf(q) === type).length;
  const sample = pairs.filter((q) => typeOf(q) === type);
  if (!sample.length) {
    console.log(`| ${type} | 0/${total} | — | — | — |`);
    continue;
  }
  const a = correct(raw, sample);
  const b = correct(anon, sample);
  console.log(`| ${type} | ${sample.length}/${total} | ${pct(a, sample.length)} | ${pct(b, sample.length)} | ${delta(b - a, sample.length)} |`);
}

const ids = (rows) => rows.map((q) => `\`${q.question_id}\``).join(', ') || '없음';
console.log(`\n오답→정답 문항 · ${ids(improved)}\n\n정답→오답 문항 · ${ids(regressed)}`);
