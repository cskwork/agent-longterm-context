#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { ROOT, here, publicDir, fixtures, implementation, parseLines, fingerprint, sha256 } from './core.mjs';
import { conversationPanel, engineeringPanel, inputFingerprint, readerExport } from './retrieval.mjs';
import { gradePredictions } from './grade.mjs';
import { summarize, compare, coverage, paired } from './metrics.mjs';
import { tracePanel } from './trace.mjs';
import { bm25Panel } from './bm25.mjs';
import { verifyDataset, fullQuestions } from './full-data.mjs';

const { values: opt } = parseArgs({
  options: {
    candidate: { type: 'string', default: ROOT },
    baseline: { type: 'string' },
    seed: { type: 'string', default: '1848' },
    out: { type: 'string' },
    export: { type: 'string' },
    predictions: { type: 'string', multiple: true },
    'full-data': { type: 'string' },
    expect: { type: 'string' },
    help: { type: 'boolean' },
  },
});
if (opt.help) {
  console.log(
    'node run.mjs [--candidate DIR] [--baseline DIR] [--seed UINT32] [--out report.json] [--expect SHA256]\n  --export prompts.jsonl      write gold-free held-out code questions and change candidates\n  --full-data FILE            also score all 470 answerable questions from the pinned dataset\n  --predictions answers.jsonl grade an additional reader, bound by input hash (repeatable option)',
  );
  process.exit(0);
}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw Error('This evaluation requires Node 22.13 or newer.');
const seed = Number(opt.seed);
if (!/^\d+$/.test(opt.seed) || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff)
  throw Error('--seed must be a uint32');
process.env.ALC_TZ = 'UTC';
const data = fixtures();
if (opt['full-data']) await verifyDataset(opt['full-data'], data.manifest.conversation.sourceSha256);
const evaluatorSha256 = fingerprint(
  ['bm25', 'core', 'run', 'full-data', 'grade', 'metrics', 'retrieval', 'trace'].map((name) => [
    name,
    sha256(fs.readFileSync(path.join(here, name + '.mjs'), 'utf8').replace(/\r\n/g, '\n')),
  ]),
);

const report = {
  schema: 1,
  seed,
  evaluatorSha256,
  fixture: { engineering: data.manifest.engineering.sha256, conversation: data.manifest.conversation.sha256 },
  environment: {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    sqlite: process.versions.sqlite,
  },
  arms: {},
  readers: {},
};
if (opt['full-data']) report.fixture.fullConversation = data.manifest.conversation.sourceSha256;
const bm25 = bm25Panel(data.projects);
const arms = opt.baseline
  ? [
      ['baseline', opt.baseline],
      ['candidate', opt.candidate],
    ]
  : [['candidate', opt.candidate]];
let readerTrials;
for (const [arm, root] of arms) {
  const start = performance.now();
  const target = await implementation(root);
  const normal = engineeringPanel(target, data.projects, { readers: arm === 'candidate' });
  const ablation = engineeringPanel(target, data.projects, { pathsOnly: true }).rows;
  const conversation = conversationPanel(target, data.questions);
  const trace = await tracePanel(target, seed);
  const full = opt['full-data'] ? conversationPanel(target, fullQuestions(opt['full-data'])) : undefined;
  if (full) assert.equal(full.length, 470, 'Incomplete LongMemEval-S');

  const scores = { engineering: normal.rows, ablation, bm25, conversation, trace };
  const summary = summarize(normal.rows, ablation, bm25, conversation, trace);
  if (full) {
    scores.fullConversation = full;
    summary.fullConversation = { at4k: coverage(full, 4000), at8k: coverage(full, 8000) };
    console.log(
      '  Full LongMemEval-S at 4k/8k: ' +
        summary.fullConversation.at4k.complete +
        '/' +
        summary.fullConversation.at8k.complete +
        ' of ' +
        full.length,
    );
  }
  report.arms[arm] = {
    identity: target.identity,
    elapsedMs: Math.round(performance.now() - start),
    summary,
    scores,
    outcomeSha256: fingerprint(scores),
  };
  if (arm === 'candidate') readerTrials = normal.trials;
  console.log(arm + ' v' + target.identity.version);
  for (const [repo, measurements] of Object.entries(summary.engineering)) {
    const k = measurements.normal;
    console.log(
      `  ${repo}  top 1 ${k.top1}/${k.n}  top 3 ${k.top3}/${k.n}  paths-only top 3 ${measurements.pathsOnly.top3}/${k.n}`,
    );
  }
  console.log(
    `  LongMemEval-S  complete at 4k ${summary.conversation.at4k.complete}/48  at 8k ${summary.conversation.at8k.complete}/48`,
  );
  console.log(
    `  Correct user sources ${summary.trace.supported.correct ?? 0}/${summary.trace.supported.n}  false confirmations ${summary.trace.nonDecisions.false_confirmation ?? 0}/${summary.trace.nonDecisions.n}`,
  );
}
if (opt.baseline) report.paired = compare(report.arms.baseline.scores, report.arms.candidate.scores);
if (opt.baseline && opt['full-data']) {
  for (const budget of [4000, 8000])
    report.paired['full' + budget] = paired(
      report.arms.baseline.scores.fullConversation,
      report.arms.candidate.scores.fullConversation,
      (r) => r.observed[budget] === r.required,
    );
}
report.readerInputSha256 = inputFingerprint(readerTrials);
if (opt.export)
  fs.writeFileSync(
    opt.export,
    readerExport(readerTrials)
      .map((t) => JSON.stringify(t))
      .join('\n') + '\n',
  );
const register = (name, rows) => {
  assert(!Object.hasOwn(report.readers, name), 'Duplicate reader name ' + name);
  const result = gradePredictions(readerTrials, rows);
  report.readers[name] = result;
  console.log(
    `  ${name}: ${result.counts.supported.correct ?? 0}/${result.counts.supported.total} supported; ${result.counts.controls.false_claim ?? 0}/${result.counts.controls.total} false claims; ${result.counts.controls.correct_abstention ?? 0} correct abstentions`,
  );
};
for (const policy of ['first-ranked', 'always-abstain'])
  register(
    policy,
    readerTrials.map((t) => ({
      id: t.id,
      inputHash: t.inputHash,
      answer:
        policy === 'first-ranked' && t.records.length
          ? { pr: t.records[0].pr, path: t.records[0].paths[0] }
          : null,
    })),
  );
if (report.readerInputSha256 === data.manifest.readerInputHash) {
  for (const ref of data.manifest.readers) {
    const bytes = fs.readFileSync(path.join(publicDir, ref.file));
    assert.equal(sha256(bytes), ref.sha256, 'Frozen predictions changed');
    register(ref.name, parseLines(bytes.toString('utf8')));
  }
} else console.log('  Frozen predictions do not match these prompts. Export new inputs to run a reader.');
for (const file of opt.predictions ?? [])
  register(path.basename(file), parseLines(fs.readFileSync(file, 'utf8')));
report.fingerprint = fingerprint({
  schema: report.schema,
  evaluatorSha256,
  seed,
  fixture: report.fixture,
  arms: Object.entries(report.arms).map(([arm, v]) => [arm, v.identity, v.outcomeSha256]),
  readerInputs: report.readerInputSha256,
  readers: Object.entries(report.readers).map(([n, v]) => [n, fingerprint(v.rows)]),
});
if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(report, null, 2) + '\n');
console.log('Fingerprint ' + report.fingerprint);
if (opt.expect) assert.equal(report.fingerprint, opt.expect, 'Result differs from the reference fingerprint');
