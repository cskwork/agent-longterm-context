// 다른 기억에서 옮겨 오기 (alc migrate). 기본은 계획만 보여 주고, apply 일 때만 쓴다.
//
//   claude-memory  Claude Code 파일 기억(~/.claude/projects/*/memory/*.md) → 상태 항목
//   hindsight      Hindsight 핵심 페이지(mental model 중 knowledge:feature-work 가 아닌 것) → 상태 항목(추론)
//   transcripts    Claude Code·Codex 대화 기록 → 원문. 사람이 직접 연 대화만(자동 실행은 includeAutomated)
//
// 다시 실행해도 겹치지 않는다. 상태 항목은 연산 detail 의 origin({key, sha})으로 이미 옮긴 것을 알아보고,
// 원본이 바뀌었으면 새로 ADD 하지 않고 UPDATE 한다. 사용자가 기각·대체한 항목은 건드리지 않는다.
// 원문은 import-transcript 의 진행 위치와 멱등 가져오기를 그대로 쓴다.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bankFor } from './config.mjs';
import { AlcError } from './errors.mjs';
import { listBanks, validateName } from './paths.mjs';
import { LIMITS } from './store.mjs';
import { importTranscript } from './transcript.mjs';

export const MIGRATE_SOURCES = ['claude-memory', 'hindsight', 'transcripts'];
const DEFAULT_HINDSIGHT_URL = 'http://127.0.0.1:8888';
/** origin 이 생기기 전 수동 가져오기가 남긴 reason: "migrated from <key>" (해시 없음, 같은 것으로 본다) */
const LEGACY_REASON = 'migrated from ';

/** Claude 기억 type → 상태 항목. feedback·user 는 사용자가 한 말, project·reference 는 에이전트가 쓴 기록이다. */
const MEMORY_KINDS = { feedback: ['constraint', 'confirmed'], user: ['preference', 'confirmed'], project: ['fact', 'inferred'], reference: ['fact', 'inferred'] };
/** 사람이 직접 연 Codex 대화가 아닌 것(codex exec, Claude 가 띄운 Codex) */
const AUTOMATED_CODEX = new Set(['codex_exec', 'Claude Code']);

export function defaultDirs(home = os.homedir()) {
  return { claude: path.join(home, '.claude', 'projects'), codex: path.join(home, '.codex', 'sessions') };
}

/** 코드 포인트 단위로 자른다(서로게이트 쌍을 가르지 않는다) @param {string} s @param {number} n */
const cut = (s, n) => {
  const a = [...s];
  return a.length <= n ? s : a.slice(0, n).join('');
};

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * 파일 앞부분의 JSONL 레코드 (큰 대화 기록 전체를 읽지 않는다). until 을 만족하는 레코드가 나오거나 max 줄·파일 끝·64MB 에
 * 닿을 때까지 읽는 범위를 늘린다(첫 질문에 붙여 넣은 이미지처럼 큰 줄이 있어도 cwd 를 찾는다).
 * @param {string} file @param {number} max @param {(r: any) => boolean} [until]
 */
function headRecords(file, max = 50, until = () => false) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let buf = Buffer.alloc(Math.min(256 * 1024, Math.max(size, 1)));
    let n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (;;) {
      const lines = buf.subarray(0, n).toString('utf8').split('\n');
      if (n < size) lines.pop(); // 잘린 마지막 줄
      const out = [];
      for (const line of lines.slice(0, max)) {
        try {
          if (line.trim()) out.push(JSON.parse(line));
        } catch {
          // 깨진 줄은 건너뛴다
        }
      }
      if (n >= size || out.some(until) || lines.length >= max || buf.length >= 64 * 1024 * 1024) return out;
      const next = Buffer.alloc(Math.min(buf.length * 2, size, 64 * 1024 * 1024));
      buf.copy(next, 0, 0, n);
      const got = fs.readSync(fd, next, n, next.length - n, n);
      buf = next;
      if (got === 0) return out; // 읽는 사이 파일이 줄었다
      n += got;
    }
  } finally {
    fs.closeSync(fd);
  }
}

const hasCwd = (r) => typeof r?.cwd === 'string';
const isSessionMeta = (r) => r?.type === 'session_meta';

/** Claude 프로젝트 폴더의 대화 기록과 그 작업 폴더·실행 방식 @param {string} dir */
function claudeSessions(dir) {
  return fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort().map((f) => {
    const file = path.join(dir, f);
    try {
      const recs = headRecords(file, 50, hasCwd);
      return { file, cwd: /** @type {string|null} */ (recs.find(hasCwd)?.cwd ?? null), entrypoint: recs.find((r) => typeof r?.entrypoint === 'string')?.entrypoint, unreadable: false };
    } catch {
      return { file, cwd: null, entrypoint: undefined, unreadable: true };
    }
  });
}

/**
 * 대화 기록이 지워진 Claude 프로젝트(보관 기간이 지나면 흔하다)의 뱅크를 폴더 이름으로 찾는다. Claude 는 작업 폴더 경로의
 * 영문·숫자가 아닌 글자를 - 로 바꿔 폴더 이름을 만든다. 되돌릴 수 없는 변환이라(/a/b-c 와 /a/b/c 가 같다) 연결된 폴더와
 * 같은 이름이거나 그 이름 + "-" 로 시작할 때만, 가장 긴 연결을 쓴다. 같은 부모 아래 이름이 겹치는 폴더(proj-old)가 있으면 정하지 않는다.
 * 다른 깊이의 겹침(/a/b-proj 와 /a/b/proj)과 이미 지워진 형제 폴더는 알아볼 수 없다.
 * @param {import('./config.mjs').Config} config @param {string} project
 */
function bankForProjectName(config, project) {
  const encode = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
  const fits = (root) => project === encode(root) || project.startsWith(`${encode(root)}-`);
  // Claude 는 적은 경로(심볼릭 링크 그대로)로 이름을 만든다: 적은 경로와 실제 경로를 모두 비교한다
  const matches = config.banks
    .flatMap(([real, bank, written]) => [...new Set([written ?? real, real])].filter(fits).map((root) => /** @type {[string, string]} */ ([root, bank])))
    .sort((x, y) => y[0].length - x[0].length);
  if (!matches.length) return null;
  // 가장 긴 연결만 본다. 그것이 모호하면 더 짧은 연결로 내려가지 않고 정하지 않는다.
  const [root, bank] = matches[0];
  const parent = path.dirname(root);
  let entries = [];
  try {
    // 같은 곳을 가리키는 이름(연결한 심볼릭 링크와 그 대상)은 형제로 보지 않는다
    const same = (e) => {
      try {
        return fs.realpathSync(path.join(parent, e)) === fs.realpathSync(root);
      } catch {
        return false;
      }
    };
    entries = fs.readdirSync(parent).filter((e) => e !== path.basename(root) && !same(e));
  } catch {
    // 부모 폴더를 못 읽으면 형제 폴더가 없는 것으로 본다
  }
  const ambiguous = entries.some((e) => {
    const other = encode(path.join(parent, e));
    return project === other || project.startsWith(`${other}-`);
  });
  return ambiguous ? null : bank;
}

/** 프로젝트 폴더에서 작업 폴더를 처음 찾은 대화 기록의 cwd (찾으면 멈춘다) @param {string} dir */
function firstCwd(dir) {
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
    let cwd;
    try {
      cwd = headRecords(path.join(dir, f), 50, hasCwd).find(hasCwd)?.cwd;
    } catch {
      continue; // 읽을 수 없는 대화 기록은 건너뛰고 다음 것을 본다
    }
    if (cwd) return /** @type {string} */ (cwd);
  }
  return null;
}

/** 기억 파일의 앞머리(name, description, type; metadata 아래 type 포함)와 본문 @param {string} text */
export function parseMemory(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  /** @type {Record<string, string>} */
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*(name|description|type)\s*:\s*(.*)$/.exec(line);
    if (kv && !(kv[1] in meta)) meta[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { meta, body: m[2].trim() };
}

/** 본문 끝에 출처를 붙이되 길이 제한 안으로 자른다 */
function withSource(body, source) {
  const tail = `\n\n${source}`;
  const room = LIMITS.body - [...tail].length;
  return [...body].length <= room ? body + tail : `${cut(body, room - 1)}…${tail}`;
}

/**
 * @typedef {{bank: string, key: string, legacyKey?: string, sha: string, op: {kind: string, certainty: string, subject: string, body: string, reason: string}}} PlanItem
 * @typedef {{items: PlanItem[], skipped: Record<string, number>}} ItemPlan
 */

/**
 * Claude Code 파일 기억. 뱅크는 그 프로젝트 대화 기록의 작업 폴더(cwd)로 정한다. 대화 기록이 없어 작업 폴더를 모르면
 * 폴더 연결이 있을 때 unmapped 로 센다(--bank 를 주면 그 뱅크로).
 * @param {{dir: string, bank?: string, config: import('./config.mjs').Config}} o @returns {ItemPlan}
 */
export function planClaudeMemory({ dir: rawDir, bank, config }) {
  // 출처 키가 --claude-dir 를 쓴 방식(상대 경로 등)에 따라 달라지지 않게
  const dir = path.resolve(rawDir);
  const items = [];
  const skipped = { unmapped: 0, empty: 0, unreadable: 0 };
  if (!fs.existsSync(dir)) return { items, skipped };
  for (const project of fs.readdirSync(dir).sort()) {
    const memDir = path.join(dir, project, 'memory');
    let files;
    let cwd;
    try {
      if (!fs.existsSync(memDir) || !fs.statSync(memDir).isDirectory()) continue;
      files = fs.readdirSync(memDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort();
      if (!files.length) continue;
      cwd = firstCwd(path.join(dir, project));
    } catch {
      skipped.unreadable++;
      continue;
    }
    const target = bankFor({ bank, config, cwd }) ?? (cwd ? null : bankForProjectName(config, project));
    for (const f of files) {
      const file = path.join(memDir, f);
      let raw;
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch {
        skipped.unreadable++;
        continue;
      }
      const { meta, body } = parseMemory(raw);
      if (!body) skipped.empty++;
      else if (!target) skipped.unmapped++;
      else {
        const [kind, certainty] = Object.hasOwn(MEMORY_KINDS, meta.type) ? MEMORY_KINDS[meta.type] : ['fact', 'inferred'];
        const subject = (meta.description?.trim() || meta.name?.trim() || f.replace(/\.md$/, '').trim() || project);
        const op = { kind, certainty, subject: cut(subject, LIMITS.subject), body: withSource(body, `[source: claude memory ${project}/${f}]`), reason: 'migrated from Claude Code memory' };
        items.push({ bank: target, key: file, sha: sha(raw), op });
      }
    }
  }
  return { items, skipped };
}

/**
 * Hindsight mental model 전부(본문 포함). file 이 있으면 그 내보내기 JSON, 아니면 실행 중인 서버 API.
 * @param {{url?: string, file?: string}} o
 */
export async function loadHindsight({ url = DEFAULT_HINDSIGHT_URL, file }) {
  if (file !== undefined) {
    const pages = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(pages)) throw new AlcError('INVALID_INPUT', `${file}: mental model 배열이 아님`);
    return pages;
  }
  const base = `${url.replace(/\/$/, '')}/v1/default/banks`;
  let reached = false;
  const get = async (p) => {
    let res;
    try {
      res = await fetch(base + p, { signal: AbortSignal.timeout(60000) });
    } catch (err) {
      const e = new AlcError('CONFIG', `Hindsight 서버에 연결할 수 없음 (${url}): ${err instanceof Error ? err.message : String(err)}. 서버를 켜거나 --hindsight-file 을 줄 것`);
      // 서버가 아예 없음(첫 요청부터 연결 실패): migrate all 은 이것만 건너뛴다
      if (!reached) Object.assign(e, { unreachable: true });
      throw e;
    }
    reached = true;
    if (!res.ok) throw new AlcError('CONFIG', `Hindsight API ${p} → HTTP ${res.status}`);
    return res.json();
  };
  const pages = [];
  for (const b of (await get('')).banks ?? []) {
    const id = encodeURIComponent(b.bank_id);
    const seen = new Set();
    for (let offset = 0; ; ) {
      const raw = (await get(`/${id}/mental-models?limit=500&offset=${offset}`)).items ?? [];
      const list = raw.filter((m) => !seen.has(m.id));
      for (const m of list) {
        seen.add(m.id);
        const full = await get(`/${id}/mental-models/${encodeURIComponent(m.id)}`);
        pages.push({ id: full.id, bank_id: full.bank_id, name: full.name, content: full.content, tags: full.tags, is_stale: full.is_stale, last_refreshed_at: full.last_refreshed_at });
      }
      // 빈 쪽이거나 새 id 가 없으면(끝, 또는 offset 을 무시하는 서버) 멈춘다. 서버가 limit 을 줄여도 다음 쪽을 읽는다.
      if (!list.length) break;
      offset += raw.length;
    }
  }
  return pages;
}

/** 서버에서 읽은 Hindsight 페이지 전문을 남길 파일 @param {string} home */
export function hindsightSnapshotPath(home) {
  return path.join(home, 'migrate', `hindsight-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
}

/** 중간에 끊겨도 반쪽 파일이 남지 않게 쓴다 @param {string} file @param {unknown} data */
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

/**
 * Hindsight 핵심 페이지 → 상태 항목(fact, 추론: Hindsight 가 LLM 으로 쓴 요약이다). 기능 작업 페이지(knowledge:feature-work)는
 * 회상 정답률을 거의 올리지 못해(기억 없음 11.6% → 15.9%) 옮기지 않는다. 전문은 snapshot 파일을 가리킨다.
 * 뱅크: map 의 태그 연결 > map 의 Hindsight 뱅크 연결 > --bank > 기본 뱅크.
 * @param {any[]} pages @param {{snapshot: string, bank?: string, map?: Record<string, string>}} o @returns {ItemPlan}
 */
export function planHindsight(pages, { snapshot, bank, map = {} }) {
  const fallback = /** @type {string} */ (bankFor({ bank, config: { banks: [], recall: {}, telemetry: false, file: null } }));
  const items = [];
  const skipped = { empty: 0, featureWork: 0 };
  for (const p of pages) {
    const text = String(p.content ?? '').trim();
    const tags = p.tags ?? [];
    if (!text) skipped.empty++;
    else if (tags.includes('knowledge:feature-work')) skipped.featureWork++;
    else {
      const stale = p.is_stale ? ' (stale)' : '';
      items.push({
        bank: [...tags, p.bank_id].filter((k) => Object.hasOwn(map, k)).map((k) => map[k])[0] ?? fallback,
        key: `Hindsight mental model ${p.bank_id}/${p.id}`,
        legacyKey: `Hindsight mental model ${p.id}`,
        sha: sha(`${p.name}\n${stale}\n${text}`),
        op: { kind: 'fact', certainty: 'inferred', subject: cut(`Hindsight${stale}: ${p.name} (${p.bank_id})`, LIMITS.subject), body: withSource(text, `[전문: ${snapshot} 의 id ${p.id}]`), reason: 'migrated from Hindsight' },
      });
    }
  }
  return { items, skipped };
}

/** 뱅크에 이미 옮긴 항목: 출처 키 → 가장 최근 항목 @param {import('./store.mjs').Store} store */
function originIndex(store) {
  /** @type {Map<string, {item: number, status: string, sha: string|null, touched: boolean}>} */
  const index = new Map();
  for (const r of store.origins(LEGACY_REASON)) {
    const key = r.origin?.key ?? r.reason?.slice(LEGACY_REASON.length);
    if (key !== undefined && !index.has(key)) index.set(key, { item: r.item, status: r.status, sha: r.origin?.sha ?? null, touched: r.touched });
  }
  return index;
}

/**
 * 계획한 상태 항목을 넣는다(apply=false 면 세기만). 처음이면 ADD, 원본이 바뀌었으면 UPDATE, 같으면 그대로,
 * 사용자가 기각·대체·확정한 항목이면 둔다(kept). 이미 다른 뱅크로 옮긴 출처는 그 뱅크에서 이어서 다룬다(연결을 바꿔도 두 벌이 되지 않는다).
 * 뱅크마다 한 트랜잭션이고, 실패한 뱅크는 failed 에 남기고 다음 뱅크를 한다. 다른 뱅크를 읽지 못하면 두 벌이 될 수 있으므로 아무것도 쓰지 않는다.
 * @param {{home: string, store: (bank: string) => import('./store.mjs').Store}} ctx @param {PlanItem[]} items @param {boolean} apply
 */
export function applyItems(ctx, items, apply) {
  /** @type {Record<string, {add: number, update: number, same: number, kept: number, elsewhere: number}>} */
  const byBank = {};
  /** @type {string[]} */
  const failed = [];
  // 있는 뱅크마다 이미 옮긴 출처. 이름 규칙에 맞지 않는 파일은 뱅크가 아니다.
  /** @type {Map<string, ReturnType<typeof originIndex>>} */
  const indexes = new Map();
  const isBank = (n) => {
    try {
      validateName('bank', n);
      return true;
    } catch {
      return false;
    }
  };
  for (const b of listBanks(ctx.home).filter(isBank)) {
    try {
      indexes.set(b, originIndex(ctx.store(b)));
    } catch (err) {
      failed.push(`${b}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const writable = apply && !failed.length;
  if (apply && failed.length) failed.push('다른 뱅크를 읽지 못해 아무것도 쓰지 않았다(두 벌이 되지 않게)');
  // 출처 키(새 형식)가 이미 있는 뱅크. 예전 키(뱅크 없는 Hindsight id)는 계획한 뱅크 안에서만 본다.
  const home = (it) => {
    if (indexes.get(it.bank)?.has(it.key)) return it.bank;
    for (const [b, index] of indexes) if (index.has(it.key)) return b;
    return it.bank;
  };
  const counts = (b) => (byBank[b] ??= { add: 0, update: 0, same: 0, kept: 0, elsewhere: 0 });
  for (const [bank, list] of Map.groupBy(items, home)) {
    try {
      const index = indexes.get(bank) ?? new Map();
      const ops = [];
      const seen = new Set();
      const claimed = new Set();
      const c = { add: 0, update: 0, same: 0, kept: 0 };
      for (const it of list) {
        // 같은 키가 두 번 나오면 처음 것만(뒤의 것은 그대로로 센다)
        if (seen.has(it.key)) {
          c.same++;
          continue;
        }
        seen.add(it.key);
        // 계획과 다른 뱅크에 있는 출처는 계획한 뱅크 쪽에 "다른 뱅크에 있음"으로도 알린다
        if (it.bank !== bank) counts(it.bank).elsewhere++;
        let prev = index.get(it.key);
        if (!prev && it.legacyKey !== undefined && !claimed.has(it.legacyKey)) {
          prev = index.get(it.legacyKey);
          if (prev) claimed.add(it.legacyKey);
        }
        const origin = { key: it.key, sha: it.sha };
        if (!prev) {
          c.add++;
          ops.push({ op: 'ADD', ...it.op, origin });
        } else if (prev.status !== 'active' || prev.touched) c.kept++;
        else if (prev.sha === null || prev.sha === it.sha) c.same++;
        else {
          c.update++;
          ops.push({ op: 'UPDATE', id: prev.item, ...it.op, origin });
        }
      }
      if (writable && ops.length) ctx.store(bank).apply({ ops });
      const t = counts(bank);
      for (const k of /** @type {const} */ (['add', 'update', 'same', 'kept'])) t[k] += c[k];
    } catch (err) {
      // 이 뱅크는 아무것도 쓰지 않았다(한 트랜잭션). 세던 수는 버리고 실패만 남긴다.
      failed.push(`${bank}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { byBank, failed };
}

/** dir 아래 .jsonl 전부(심볼릭 링크 파일 포함). 읽을 수 없는 폴더는 onError 로 알리고 건너뛴다. @param {string} dir @param {() => void} onError */
function walkJsonl(dir, onError) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const d = /** @type {string} */ (stack.pop());
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      onError();
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.endsWith('.jsonl') && (e.isFile() || e.isSymbolicLink())) out.push(p);
    }
  }
  return out.sort();
}

/**
 * 가져올 대화 기록. Claude 는 SDK 실행(entrypoint sdk-*)이 아닌 것, Codex 는 codex exec·하위 에이전트·Claude 가 띄운 것이 아닌 것만(includeAutomated 면 전부).
 * 뱅크는 대화의 작업 폴더로 정한다.
 * @param {{claudeDir: string, codexDir: string, bank?: string, config: import('./config.mjs').Config, includeAutomated?: boolean}} o
 */
export function planTranscripts({ claudeDir, codexDir, bank, config, includeAutomated = false }) {
  /** @type {{file: string, format: 'claude'|'codex', bank: string}[]} */
  const files = [];
  const skipped = { automated: 0, unmapped: 0, unknown: 0, unreadable: 0 };
  const take = (file, format, cwd, automated) => {
    // 작업 폴더를 모르면 --bank 로 정한 뱅크에만 넣는다
    if (cwd === null && bank === undefined) return void skipped.unknown++;
    if (automated && !includeAutomated) return void skipped.automated++;
    const b = bankFor({ bank, config, cwd });
    if (b) files.push({ file, format, bank: b });
    else skipped.unmapped++;
  };
  if (fs.existsSync(claudeDir)) {
    for (const project of fs.readdirSync(claudeDir).sort()) {
      const dir = path.join(claudeDir, project);
      try {
        // 자동 실행은 SDK(sdk-cli, sdk-py, sdk-ts …). cli·데스크톱·IDE, 그리고 entrypoint 가 없던 예전 기록은 사람이 연 대화다.
        if (fs.statSync(dir).isDirectory()) {
          for (const s of claudeSessions(dir)) {
            if (s.unreadable) skipped.unreadable++;
            else take(s.file, 'claude', s.cwd, s.entrypoint?.startsWith('sdk') ?? false);
          }
        }
      } catch {
        // 깨진 링크·읽을 수 없는 폴더
        skipped.unreadable++;
      }
    }
  }
  for (const file of walkJsonl(codexDir, () => skipped.unreadable++)) {
    let head;
    try {
      head = headRecords(file, 5, isSessionMeta);
    } catch {
      skipped.unreadable++;
      continue;
    }
    const meta = head.find((r) => r?.type === 'session_meta')?.payload ?? {};
    // 하위 에이전트(source.subagent)도 사람이 연 대화가 아니다
    const subagent = meta.source !== null && typeof meta.source === 'object' && 'subagent' in meta.source;
    take(file, 'codex', typeof meta.cwd === 'string' ? meta.cwd : null, AUTOMATED_CODEX.has(meta.originator) || meta.source === 'exec' || subagent);
  }
  return { files, skipped };
}

/**
 * 대화 기록을 넣는다(apply=false 면 뱅크별 파일 수만 센다).
 * @param {{home: string, store: (bank: string) => import('./store.mjs').Store}} ctx
 * @param {{file: string, format: 'claude'|'codex', bank: string}[]} files @param {boolean} apply
 */
export function importFiles(ctx, files, apply) {
  /** @type {Record<string, {files: number, added: number}>} */
  const byBank = {};
  const failed = [];
  for (const f of files) {
    const c = (byBank[f.bank] ??= { files: 0, added: 0 });
    if (!apply) {
      c.files++;
      continue;
    }
    try {
      c.added += importTranscript(ctx.store(f.bank), { home: ctx.home, file: f.file, format: f.format }).added;
      c.files++;
    } catch (err) {
      failed.push(`${f.file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { byBank, failed };
}
