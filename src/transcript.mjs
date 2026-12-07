// 코딩 에이전트 대화 기록(Claude Code·Codex JSONL)을 원문 사건으로 바꿔 넣는다.
//
// 자동 회상 훅의 --log 는 사용자 프롬프트만 남긴다. 그러면 에이전트가 보고한 결과·원인·결정이 기억에 없다.
// 이 모듈은 Stop 훅에서 대화 기록 파일을 읽어 사용자·에이전트 발화와 도구 실행 한 줄 요약을 넣는다.
//   - 파일별 진행 위치(줄 수)를 <home>/cursors/ 에 남겨 다음 Stop 에서는 새 줄만 읽는다.
//   - 진행 위치가 없는 첫 가져오기는 그 세션에서 이미 넣은 가장 늦은 시각 이후만 넣는다(다른 경로로 먼저 들어간 기록과 겹치지 않게).
//   - 세션 이름은 conversation:<세션 id> (Hindsight 문서 id 와 같은 꼴이라 옮겨 온 기록과 이어진다).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AlcError } from './errors.mjs';
import { isMachinePrompt } from './machine-prompts.mjs';
import { LIMITS } from './store.mjs';

/** 도구 실행 요약에서 대상(명령·경로 등)을 보여 주는 글자 수 */
export const ACTION_TARGET_CAP = 100;
/** 도구 입력에서 대상으로 쓸 키(앞쪽이 우선) */
const TARGET_KEYS = ['command', 'cmd', 'file_path', 'path', 'pattern', 'url', 'query', 'skill', 'description', 'prompt'];
/** 사용자 발화로 넣지 않는 주입 글(시스템이 만든 것) */
const INJECTED_PREFIXES = ['<local-command-caveat>', '<local-command-stdout>', '# AGENTS.md instructions', '<environment_context>', '<user_instructions>', '<turn_aborted>', '[Request interrupted'];

/**
 * @typedef {{role: 'user'|'agent'|'tool', text: string, ts: string}} Turn
 */

/** 사용자 글에서 주입된 블록을 걷어 낸다. 남는 것이 없으면 '' @param {string} text */
export function cleanUserText(text) {
  let t = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  const cmd = t.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (cmd) {
    const args = t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim() ?? '';
    t = `${cmd[1].trim()}${args ? ` ${args}` : ''}`;
  }
  t = t.trim();
  if (!t || isMachinePrompt(t) || INJECTED_PREFIXES.some((p) => t.startsWith(p))) return '';
  return t;
}

/** 도구 호출 한 줄 요약: "Bash git status…" @param {string} tool @param {unknown} input */
export function actionLine(tool, input) {
  let target = '';
  if (input && typeof input === 'object') {
    for (const k of TARGET_KEYS) {
      let v = /** @type {any} */ (input)[k];
      if (Array.isArray(v)) v = v.at(-1);
      if (typeof v === 'string' && v.trim()) {
        target = v.trim().split('\n')[0];
        break;
      }
    }
  } else if (typeof input === 'string') {
    target = input.trim().split('\n')[0];
  }
  if (target.length > ACTION_TARGET_CAP) target = `${target.slice(0, ACTION_TARGET_CAP)}…`;
  return target ? `${tool} ${target}` : tool;
}

/** @param {unknown} content @param {string[]} types */
function textOf(content, types) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && types.includes(b.type) && typeof b.text === 'string').map((b) => b.text).join('\n');
}

/**
 * Claude Code 대화 기록 줄들 → 발화. 하위 에이전트(isSidechain)와 메타 줄(isMeta)은 뺀다.
 * @param {any[]} recs @returns {{session: string|null, turns: Turn[]}}
 */
export function parseClaude(recs) {
  /** @type {Turn[]} */
  const turns = [];
  let session = null;
  for (const r of recs) {
    if (!r || r.isSidechain === true || r.isMeta === true) continue;
    // 에이전트가 일하는 중에 보낸 사용자 메시지는 user 줄이 아니라 queued_command 첨부로 남는다
    const queued = r.type === 'attachment' && r.attachment?.type === 'queued_command' && r.attachment.origin?.kind === 'human' && typeof r.attachment.prompt === 'string';
    if (queued) {
      const t = cleanUserText(r.attachment.prompt);
      if (t) turns.push({ role: 'user', text: t, ts: r.attachment.timestamp ?? r.timestamp });
      continue;
    }
    // 대화 압축 요약은 사용자 발화가 아니다
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isCompactSummary === true) continue;
    session ??= typeof r.sessionId === 'string' ? r.sessionId : null;
    const ts = r.timestamp;
    const content = r.message?.content;
    if (r.type === 'user') {
      const t = cleanUserText(textOf(content, ['text']));
      if (t) turns.push({ role: 'user', text: t, ts });
      continue;
    }
    const said = textOf(content, ['text']).trim();
    if (said) turns.push({ role: 'agent', text: said, ts });
    if (Array.isArray(content)) for (const b of content) if (b?.type === 'tool_use' && typeof b.name === 'string') turns.push({ role: 'tool', text: actionLine(b.name, b.input), ts });
  }
  return { session, turns };
}

/**
 * Codex rollout 줄들 → 발화. 사용자·도구는 완료 이벤트(item_completed)를 우선 쓰고, 없으면 response_item 으로 대신한다.
 * @param {any[]} recs @returns {{session: string|null, turns: Turn[]}}
 */
export function parseCodex(recs) {
  /** @type {(Turn & {via: 'event'|'item'})[]} */
  const turns = [];
  let session = null;
  let userEvents = false;
  let toolEvents = false;
  for (const r of recs) {
    const p = r?.payload;
    if (!p || typeof p !== 'object') continue;
    const ts = r.timestamp;
    if (r.type === 'session_meta') {
      session ??= typeof p.id === 'string' ? p.id : null;
      continue;
    }
    if (r.type === 'event_msg' && p.type === 'item_completed' && p.item) {
      const it = p.item;
      if (it.type === 'UserMessage') {
        userEvents = true;
        const t = cleanUserText(textOf(it.content, ['text', 'Text', 'input_text']));
        if (t) turns.push({ role: 'user', text: t, ts, via: 'event' });
      } else if (it.type === 'CommandExecution') {
        toolEvents = true;
        turns.push({ role: 'tool', text: actionLine('exec', { command: it.command }), ts, via: 'event' });
      } else if (it.type === 'FileChange' && it.changes && typeof it.changes === 'object') {
        toolEvents = true;
        turns.push({ role: 'tool', text: actionLine('edit', { path: Object.keys(it.changes).join(' ') }), ts, via: 'event' });
      }
      continue;
    }
    if (r.type !== 'response_item') continue;
    if (p.type === 'message' && p.role === 'assistant' && p.phase !== 'analysis' && p.channel !== 'analysis') {
      const t = textOf(p.content, ['output_text', 'text']).trim();
      if (t) turns.push({ role: 'agent', text: t, ts, via: 'item' });
    } else if (p.type === 'message' && p.role === 'user') {
      const t = cleanUserText(textOf(p.content, ['input_text', 'text']));
      if (t) turns.push({ role: 'user', text: t, ts, via: 'item' });
    } else if ((p.type === 'function_call' || p.type === 'custom_tool_call') && typeof p.name === 'string') {
      let input = p.type === 'function_call' ? p.arguments : p.input;
      if (typeof input === 'string' && p.type === 'function_call') {
        try {
          input = JSON.parse(input);
        } catch {
          // 인자가 JSON 이 아니면 글 그대로 요약한다
        }
      }
      turns.push({ role: 'tool', text: actionLine(p.name, input), ts, via: 'item' });
    }
  }
  const out = turns.filter((t) => !(t.via === 'item' && ((t.role === 'user' && userEvents) || (t.role === 'tool' && toolEvents))));
  return { session, turns: out.map(({ via: _via, ...t }) => t) };
}

/** 첫 줄로 형식을 고른다 @param {any[]} recs @returns {'claude'|'codex'} */
export function detectFormat(recs) {
  return recs.some((r) => r?.type === 'session_meta' || r?.type === 'response_item' || r?.type === 'event_msg') ? 'codex' : 'claude';
}

/** @param {string} home @param {string} file */
function cursorFile(home, file) {
  return path.join(home, 'cursors', `${crypto.createHash('sha1').update(path.resolve(file)).digest('hex')}.json`);
}

/**
 * 대화 기록 파일의 새 줄을 뱅크에 넣는다.
 * @param {import('./store.mjs').Store} store
 * @param {{home: string, file: string, format?: 'claude'|'codex', sessionId?: string}} o
 * @returns {{added: number, lines: number, session: string|null, skipped: number}}
 */
export function importTranscript(store, { home, file, format, sessionId }) {
  if (!fs.existsSync(file)) throw new AlcError('INVALID_INPUT', `대화 기록 파일이 없음: ${file}`);
  const cfile = cursorFile(home, file);
  const cursor = fs.existsSync(cfile) ? JSON.parse(fs.readFileSync(cfile, 'utf8')) : null;
  const raw = fs.readFileSync(file, 'utf8');
  const parts = raw.split('\n');
  // 마지막 조각은 줄바꿈으로 끝나면 빈 문자열이고, 아니면 아직 쓰는 중인 줄이다: 어느 쪽이든 다음에 읽는다
  const complete = parts.length - 1;
  const start = cursor?.lines ?? 0;
  const all = parts.slice(0, complete).map((l) => {
    try {
      return l.trim() ? JSON.parse(l) : null;
    } catch {
      return null;
    }
  });
  const fmt = format ?? detectFormat(all.slice(0, 50));
  // 세션 id 는 앞부분(session_meta·첫 줄)에 있으므로 전체에서 찾고, 넣는 것은 새 줄만
  const whole = fmt === 'codex' ? parseCodex(all) : parseClaude(all);
  const fresh = fmt === 'codex' ? parseCodex([...all.slice(0, start).filter((r) => r?.type === 'session_meta'), ...all.slice(start)]) : parseClaude(all.slice(start));
  const id = sessionId ?? whole.session ?? fresh.session;
  const session = id ? `conversation:${id}`.slice(0, LIMITS.session) : null;
  const after = cursor === null && session ? store.lastEventTs(session) : null;
  const rows = [];
  let skipped = 0;
  for (const t of fresh.turns) {
    if (typeof t.ts !== 'string' || Number.isNaN(Date.parse(t.ts))) {
      skipped++;
      continue;
    }
    const ts = new Date(t.ts).toISOString();
    if (after !== null && ts <= after) {
      skipped++;
      continue;
    }
    for (let i = 0; i < t.text.length; i += LIMITS.text) rows.push({ role: t.role, text: t.text.slice(i, i + LIMITS.text), ts, ...(session ? { session } : {}) });
  }
  if (rows.length) store.importEvents(rows);
  fs.mkdirSync(path.dirname(cfile), { recursive: true });
  fs.writeFileSync(cfile, JSON.stringify({ file: path.resolve(file), lines: complete, session, format: fmt }));
  return { added: rows.length, lines: complete - start, session, skipped };
}
