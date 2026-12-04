// 설치 점검: Node 버전, node:sqlite, FTS5 trigram·porter, 저장 위치 쓰기 권한.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from './sqlite.mjs';
import { listBanks, resolveDefaultBank, resolveHome } from './paths.mjs';

const MIN_NODE = [22, 13, 0];

/** @returns {{ok: boolean, lines: string[]}} */
export function doctor(env = process.env) {
  /** @type {{name: string, ok: boolean, detail: string}[]} */
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  const v = process.versions.node.split('.').map(Number);
  const nodeOk = v[0] > MIN_NODE[0] || (v[0] === MIN_NODE[0] && (v[1] > MIN_NODE[1] || (v[1] === MIN_NODE[1] && v[2] >= MIN_NODE[2])));
  add('Node 버전', nodeOk, `${process.versions.node} (필요: ${MIN_NODE.join('.')} 이상, node:sqlite 가 플래그 없이 동작하는 버전)`);

  const mem = new DatabaseSync(':memory:');
  const sqliteVersion = /** @type {any} */ (mem.prepare('SELECT sqlite_version() AS v').get()).v;
  add('node:sqlite', true, `SQLite ${sqliteVersion}`);

  let ftsOk = false;
  let ftsDetail = '';
  try {
    mem.exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize = 'trigram')");
    mem.prepare('INSERT INTO t (rowid, x) VALUES (1, ?)').run('토큰은 근사로 센다');
    const hit = mem.prepare('SELECT rowid FROM t WHERE t MATCH ?').all('"토큰은"');
    ftsOk = hit.length === 1;
    ftsDetail = ftsOk ? 'FTS5 trigram 사용 가능 (한국어 부분 문자열 확인)' : 'FTS5 trigram 이 한국어 부분 문자열을 찾지 못함';
  } catch (err) {
    ftsDetail = `FTS5 trigram 을 만들 수 없음: ${err instanceof Error ? err.message : String(err)}`;
  }
  add('FTS5 trigram', ftsOk, ftsDetail);

  // 순위 검색(스키마 2): porter 어간 + bm25
  let rankOk = false;
  let rankDetail = '';
  try {
    mem.exec("CREATE VIRTUAL TABLE w USING fts5(x, tokenize = 'porter unicode61 remove_diacritics 2')");
    mem.prepare('INSERT INTO w (rowid, x) VALUES (1, ?)').run('I tried three new cuisines');
    const hit = mem.prepare('SELECT rowid, bm25(w) AS s FROM w WHERE w MATCH ?').all('"cuisine"');
    rankOk = hit.length === 1;
    rankDetail = rankOk ? 'FTS5 porter + bm25 사용 가능 (어간 일치 확인)' : 'FTS5 porter 가 어간이 다른 낱말을 찾지 못함';
  } catch (err) {
    rankDetail = `FTS5 porter 색인을 만들 수 없음: ${err instanceof Error ? err.message : String(err)}`;
  }
  mem.close();
  add('FTS5 porter bm25', rankOk, rankDetail);

  let home = '';
  let homeOk = false;
  let homeDetail = '';
  try {
    home = resolveHome(env);
    fs.mkdirSync(path.join(home, 'banks'), { recursive: true });
    const probe = path.join(home, `.doctor-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
    homeOk = true;
    homeDetail = `${home} (ALC_HOME ${env.ALC_HOME === undefined ? '미설정 → 기본값' : '설정됨'}), 뱅크 ${listBanks(home).length}개`;
  } catch (err) {
    homeDetail = `${home || '(ALC_HOME 해석 실패)'}: ${err instanceof Error ? err.message : String(err)}`;
  }
  add('저장 위치 쓰기', homeOk, homeDetail);

  let bankOk = false;
  let bankDetail = '';
  try {
    bankDetail = resolveDefaultBank(env);
    bankOk = true;
  } catch (err) {
    bankDetail = err instanceof Error ? err.message : String(err);
  }
  add('기본 뱅크', bankOk, bankDetail);

  const ok = checks.every((c) => c.ok);
  const lines = checks.map((c) => `[${c.ok ? '통과' : '실패'}] ${c.name}: ${c.detail}`);
  lines.push(ok ? '모두 통과' : '실패 항목이 있음');
  return { ok, lines };
}
