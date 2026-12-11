// Direct FTS5 reference: the same public documents, default BM25, no parameter fitting.
import { DatabaseSync } from 'node:sqlite';
import { noteText } from './retrieval.mjs';

export function bm25Panel(projects) {
  const rows = [];
  for (const project of projects) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec("CREATE VIRTUAL TABLE notes USING fts5(text, tokenize='porter unicode61')");
      const add = db.prepare('INSERT INTO notes(rowid,text) VALUES (?,?)');
      for (const r of project.history) add.run(r.pr, noteText(r));
      const search = db.prepare(
        'SELECT rowid AS pr FROM notes WHERE notes MATCH ? ORDER BY rank,rowid LIMIT 10',
      );
      for (const q of project.questions) {
        const tokens = [...new Set(q.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
        const match = tokens.map((t) => '"' + t + '"').join(' OR ');
        const ranked = match ? search.all(match).map((r) => r.pr) : [];
        const index = ranked.indexOf(q.pr);
        rows.push({
          id: project.repo + '#' + q.issue,
          repo: project.repo,
          expectedPR: q.pr,
          ranked,
          rank: index < 0 ? null : index + 1,
        });
      }
    } finally {
      db.close();
    }
  }
  return rows;
}
