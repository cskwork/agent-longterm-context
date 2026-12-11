import { fingerprint, now, order, sha256, shownIds, withBank } from './core.mjs';

export const noteText = (r) =>
  `Merged PR #${r.pr}. ${r.title}\nChanged implementation files: ${r.paths.join(', ')}`;
const lite = (r) => ({ pr: r.pr, title: r.title, paths: r.paths });
const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const readerInstruction =
  'Use only the listed change records. Select the historical fix for the issue and one changed implementation file. If no listed fix answers it, abstain. Return JSON only: {"pr":123,"path":"src/..."} or null.';

function readerTrial(repo, q, available, positive) {
  const key = repo + '/' + q.issue;
  const records = available.slice(0, 3).map(lite);
  const presented = [...records].sort((a, b) => order(sha256(key + '/' + a.pr), sha256(key + '/' + b.pr)));
  const prompt = JSON.stringify({ repository: repo, issue: q.query, changes: presented });
  const id = sha256(key + '/' + (positive ? 'with' : 'without')).slice(0, 20);
  return {
    id,
    key,
    positive,
    records,
    prompt,
    inputHash: sha256(readerInstruction + '\0' + prompt),
    gold: q.pr,
  };
}

export function engineeringPanel(target, projects, { readers = false, pathsOnly = false } = {}) {
  const rows = [],
    trials = [];
  for (const project of projects) {
    withBank(target, now, (db, recall) => {
      const records = [...project.history].sort((a, b) => order(a.merged, b.merged) || a.pr - b.pr);
      const bySession = new Map();
      const events = records.map((r, i) => {
        const session = 'S' + String(i + 1).padStart(6, '0');
        bySession.set(session, r);
        return { role: 'agent', ts: r.merged, session, text: noteText(pathsOnly ? { ...r, title: '' } : r) };
      });
      const ids = db.importEvents(events);
      const byPR = new Map(records.map((r, i) => [r.pr, { id: ids[i], record: r }]));
      for (const q of project.questions) {
        const result = recall({ query: q.query, limit: 10, budget: 4000, depth: 'raw' });
        // The API ranks sessions by relevance; the rendered ledger orders admitted sessions by date.
        const ranked = result.data.sessions.map((s) => bySession.get(s.session)).slice(0, 10);
        const visible = shownIds(result.text);
        const admitted = ranked.filter((r) => visible.has(byPR.get(r.pr).id));
        const rank = ranked.findIndex((r) => r.pr === q.pr) + 1;
        rows.push({
          id: project.repo + '#' + q.issue,
          repo: project.repo,
          expectedPR: q.pr,
          exactTitle: normalize(q.query) === normalize(byPR.get(q.pr).record.title),
          ranked: ranked.map((r) => r.pr),
          visible: admitted.map((r) => r.pr),
          rank: rank || null,
        });
        if (readers && project.repo === 'pallets/flask') {
          trials.push(readerTrial(project.repo, q, admitted, true));
          trials.push(
            readerTrial(
              project.repo,
              q,
              admitted.filter((r) => r.pr !== q.pr),
              false,
            ),
          );
        }
      }
    });
  }
  return { rows, trials };
}

export function conversationPanel(target, questions) {
  return Array.from(questions, (q) =>
    withBank(target, q.now, (db, recall) => {
      const ids = db.importEvents(q.rows);
      const gold = q.gold.map((index) => ids[index]);
      const observed = {};
      for (const budget of [4000, 8000]) {
        const { text } = recall({ query: q.question, limit: 50, budget, depth: 'raw' });
        const seen = shownIds(text);
        observed[budget] = gold.filter((id) => seen.has(id)).length;
      }
      return { id: q.id, type: q.type, required: gold.length, observed };
    }),
  );
}

export function readerExport(trials) {
  return trials.map((t) => ({
    id: t.id,
    inputHash: t.inputHash,
    system: readerInstruction,
    prompt: t.prompt,
  }));
}

export function inputFingerprint(trials) {
  return fingerprint(trials.map((t) => [t.id, t.inputHash]));
}
