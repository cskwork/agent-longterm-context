import fs from 'node:fs';

export function completedQuestions(file, settings) {
  const done = new Set();
  if (!fs.existsSync(file)) return done;
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.session_id_scheme === undefined) {
      if (row.mode === 'full') row.session_id_scheme = 'transcript-ordinal';
      else if (row.memory !== undefined && row.ingest_ms === null) row.session_id_scheme = 'published-context';
      else row.session_id_scheme = 'dataset';
    }
    for (const [key, expected] of Object.entries(settings)) {
      if (row[key] !== expected) {
        throw new Error(`${file}: ${row.question_id} has ${key}=${row[key]}, expected ${expected}. Use a separate --out directory.`);
      }
    }
    done.add(row.question_id);
  }
  return done;
}
