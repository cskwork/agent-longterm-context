// 코딩 에이전트 대화 기록(Claude Code·Codex JSONL)을 원문 사건으로 바꿔 넣는다.
//
// 자동 회상 훅의 --log 는 사용자 프롬프트만 남긴다. 그러면 에이전트가 보고한 결과·원인·결정이 기억에 없다.
// 이 모듈은 Stop 훅에서 대화 기록 파일을 읽어 기억할 가치가 있는 것만 넣는다(essentials).
//   - 사람이 쓴 글: 프롬프트, 선택지 질문의 답, 계획 승인, 도구 거절 때 남긴 말
//   - 그 글의 앞 맥락: 사람 글 바로 앞의 에이전트 최종 답(선택지 질문·계획 본문 포함). 사람 글은 이것 없이는 뜻을 모른다
//   - 대화 압축 요약(role note)
//   도구 실행·에이전트 중간 발화·기계가 보낸 프롬프트는 넣지 않는다(실측: 대화 기록 글자의 70% 이상).
//   - 뱅크·파일별 진행 위치(줄 수)를 <home>/cursors/ 에 남겨 다음 Stop 에서는 새 줄만 읽는다(속도용).
//   - 겹침 방지는 진행 위치가 아니라 저장소가 맡는다: 세션·시각·역할·본문이 같은 원문은 넣지 않는다(Store.importEventsOnce).
//     그래서 진행 위치가 깨지거나 없어도, 두 훅이 동시에 돌아도, 다른 경로로 먼저 들어간 기록이 있어도 겹치지 않는다.
//   - 세션 이름은 conversation:<세션 id> (Hindsight 문서 id 와 같은 꼴이라 옮겨 온 기록과 이어진다).

import { constants as bufferConstants } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AlcError } from './errors.mjs';
import { isMachinePrompt } from './machine-prompts.mjs';
import { projectKey, sessionKind } from './project.mjs';
import { extractErrorSignature, sanitizeText } from './sanitize.mjs';
import { LIMITS } from './store.mjs';

/** 도구 실행 요약에서 대상(명령·경로 등)을 보여 주는 글자 수 */
export const ACTION_TARGET_CAP = 100;
/** 한 번에 읽을 청크 크기(1 MiB) */
const READ_CHUNK = 1024 * 1024;
/** 증분 커서 경계 지문 창 크기(64 KiB; <= 192 KiB 파일은 전체를 해시) */
const SAMPLE_WINDOW = 64 * 1024;
/** 커서 체크포인트 크기 상한(초과 시 전체 스트리밍 스캔으로 자동 폴백) */
const MAX_CKPT_TOOLS = 500;
const MAX_CKPT_DECISIONS = 500;
const MAX_CKPT_USERS = 5000;
/** 단일 줄 UTF-8 디코딩 상한(V8 문자열 최대 길이) */
const MAX_LINE_BYTES = bufferConstants.MAX_STRING_LENGTH;
/** SHA-1 문자열 해시 */
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
/** 빈 문자열의 SHA-1 (줄 수 0 의 prefix 해시) */
const EMPTY_SHA1 = sha1('');
/** 도구 입력에서 대상으로 쓸 키(앞쪽이 우선) */
const TARGET_KEYS = ['command', 'cmd', 'file_path', 'path', 'pattern', 'url', 'query', 'question', 'skill', 'description', 'prompt'];
/** 사용자 발화로 넣지 않는 주입 글(시스템이 만든 것) */
const INJECTED_PREFIXES = ['<local-command-caveat>', '<local-command-stdout>', '# AGENTS.md instructions', '<environment_context>', '<user_instructions>', '<turn_aborted>', '[Request interrupted'];

/**
 * @typedef {{role: 'user'|'agent'|'tool'|'note', text: string, ts: string}} Turn
 * @typedef {{kind: 'ask'|'plan'|'reject', subject: string, body: string, source: Turn}} Decision
 */

/** auto-recall --log 가 남기는 사용자 발화 길이 상한(bin/alc.mjs 와 같아야 한다) */
export const LOGGED_PROMPT_CHARS = 20000;

/** Claude Code 가 대화를 압축한 뒤 이어 가는 세션의 첫 글(요약) */
const CONTINUATION_PREFIX = 'This session is being continued from a previous conversation';
/** 응답할 것이 없을 때 에이전트가 남기는 자리표시 글 */
const NO_RESPONSE = /^No response requested\.?$/i;
/** 도구 거절 때 사용자가 남긴 말 */
const USER_SAID = /^(?:the user (?:doesn't want to proceed with|rejected) this tool use|tool use rejected by (?:the )?user)\b[\s\S]*?\bthe user said:\s*([\s\S]+)$/i;

/** 선택지 질문 → 에이전트 발화 한 덩어리 @param {any} input */
function questionText(input) {
  const qs = Array.isArray(input?.questions) ? input.questions : [];
  return qs.map((q) => {
    const opts = Array.isArray(q?.options) ? q.options.map((o) => (typeof o === 'string' ? o : o?.label)).filter(Boolean) : [];
    return `${q?.question ?? q?.title ?? ''}${opts.length ? ` (선택지: ${opts.join(' / ')})` : ''}`.trim();
  }).filter(Boolean).join('\n');
}

/** 선택지 질문의 답 @param {any} answers @param {string} fallback */
function answerText(answers, fallback) {
  const list = answers && typeof answers === 'object' ? Object.entries(answers).filter(([, a]) => typeof a === 'string' && a.trim()) : [];
  if (list.length === 1) return list[0][1].trim();
  if (list.length > 1) return list.map(([q, a]) => `${q.slice(0, 80)} → ${a.trim()}`).join('\n');
  if (!/^(?:User has answered your questions|(?:Your |The )?questions? (?:has|have) been answered):\s*\S/i.test(fallback)) return '';
  return fallback.replace(/^.*?have been answered:\s*/s, '').trim();
}

/**
 * 기억할 것만 남긴다: 사람 글, 압축 요약, 그리고 사람 글(또는 끝) 바로 앞의 에이전트 최종 답.
 * 도구 실행 한 줄과, 뒤에 같은 차례의 에이전트 발화가 또 있는 중간 발화는 뺀다.
 * @param {Turn[]} turns @returns {Turn[]}
 */
export function essentials(turns) {
  const out = [];
  /** @type {Turn|null} */
  let pendingAgent = null;
  for (const t of turns) {
    if (t.role === 'tool') continue;
    if (t.role === 'agent') {
      pendingAgent = t;
      continue;
    }
    if (pendingAgent) {
      out.push(pendingAgent);
      pendingAgent = null;
    }
    if (t.role === 'user' || t.role === 'note') out.push(t);
  }
  if (pendingAgent) out.push(pendingAgent);
  return out;
}

/**
 * 세션 종류를 정할 첫 글 후보: 시스템 알림을 걷어 낸 글. 주입 블록(AGENTS.md 지시, 환경 정보 등 Codex 가 첫 사용자 메시지로 보내는 것)과
 * 빈 글은 후보가 아니다(null). 기계 프롬프트는 후보다(작업자 지시문으로 작업자 세션을 알아본다).
 * @param {string} text @returns {string|null}
 */
function kindText(text) {
  const t = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return t && !INJECTED_PREFIXES.some((p) => t.startsWith(p)) ? t : null;
}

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
  // 사용자에게 묻는 도구(request_user_input 등)는 질문 제목이 곧 내용이다
  const qs = input && typeof input === 'object' ? /** @type {any} */ (input).questions : undefined;
  if (!target && Array.isArray(qs)) target = qs.map((q) => (typeof q === 'string' ? q : q?.title ?? q?.question ?? '')).filter(Boolean).join(' / ');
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
 * 이전 줄들에서 tool_use id → 도구 이름과 이미 보여 준 계획 id 를 복원한다(증분 가져오기 커서 경계 보호).
 * @param {any[]} recs
 */
export function claudeToolState(recs) {
  const toolNames = new Map();
  const plansShown = new Set();
  const askTexts = new Map();
  const askLabels = new Map();
  const planTexts = new Map();
  for (const r of recs) {
    if (!r || r.isSidechain === true || r.isMeta === true || r.type !== 'assistant') continue;
    const content = r.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
      toolNames.set(b.id, b.name);
      if (b.name === 'AskUserQuestion' && questionText(b.input)) {
        askTexts.set(b.id, questionText(b.input));
        askLabels.set(b.id, (b.input.questions ?? []).map(q => q?.question ?? q?.title));
      }
      if (b.name === 'ExitPlanMode' && typeof b.input?.plan === 'string' && b.input.plan.trim()) {
        plansShown.add(b.id);
        planTexts.set(b.id, b.input.plan.trim());
      }
    }
  }
  return { toolNames, plansShown, askTexts, askLabels, planTexts };
}

/**
 * Claude Code 대화 기록 스트리밍 파서.
 * `collectFresh = false` 구간에서는 발화 배열을 쌓지 않고 세션 id·첫 발화·도구 상태·결정만 추적한다.
 * `essentialOnly = true` 면 도구 줄을 건너뛰고 중간 에이전트 발화를 바로 접어 메모리를 줄인다.
 * `pruneResolved = true` 면 `tool_result` 를 처리한 도구 상태를 비워 커서 체크포인트를 작게 유지한다.
 * @param {{toolNames?: Map<string, string>, plansShown?: Set<string>, askTexts?: Map<string, string>, askLabels?: Map<string, any>, planTexts?: Map<string, string>}} [prior]
 * @param {{essentialOnly?: boolean, pruneResolved?: boolean, checkpoint?: any}} [opts]
 */
function createClaudeParser(prior, { essentialOnly = false, pruneResolved = false, checkpoint } = {}) {
  /** @type {Turn[]} */
  const turns = [];
  /** @type {Turn|null} */
  let pendingAgent = null;
  /** @type {Decision[]} */
  const decisions = [];
  /** @type {Decision[]} */
  const freshDecisions = [];
  let session = checkpoint?.session ?? null;
  let freshSession = null;
  /** 첫 사용자 글(기계 프롬프트를 걸러 내기 전). 세션 종류를 정한다. @type {string|null} */
  let firstUser = checkpoint?.firstUser ?? null;
  /** @type {string|null} */
  let freshFirstUser = null;
  /** tool_use id → 도구 이름(사람의 답이 들어오는 도구 결과를 알아보려고) */
  const toolNames = new Map(checkpoint?.toolNames ?? prior?.toolNames ?? []);
  /** 도구 입력에 계획 본문이 있던 ExitPlanMode 호출 */
  const plansShown = new Set(checkpoint?.plansShown ?? prior?.plansShown ?? []);
  /** tool_use id → 질문/계획 텍스트(자동 상태 포착용) */
  const askTexts = new Map(checkpoint?.askTexts ?? prior?.askTexts ?? []);
  const askLabels = new Map(checkpoint?.askLabels ?? prior?.askLabels ?? []);
  const planTexts = new Map(checkpoint?.planTexts ?? prior?.planTexts ?? []);
  /** baseKey → { ts: number|null, th: string } | null (null 은 서로 다른 출처로 2회 이상 등장해 unique=false) */
  const decisionIndex = new Map(checkpoint?.decisions ?? []);

  /** @param {Decision} dec */
  const noteDecision = (dec, collectFresh) => {
    decisions.push(dec);
    if (collectFresh) freshDecisions.push(dec);
    const baseKey = decisionBaseKey(dec);
    const tsMs = Date.parse(dec.source.ts);
    const ts = Number.isNaN(tsMs) ? null : tsMs;
    const th = sha1(dec.source.text);
    const prev = decisionIndex.get(baseKey);
    if (prev === undefined) decisionIndex.set(baseKey, { ts, th });
    else if (prev !== null && (prev.ts === null || ts === null || prev.ts !== ts || prev.th !== th)) decisionIndex.set(baseKey, null);
  };

  /** @param {Turn} turn */
  const emitTurn = (turn) => {
    if (!essentialOnly) {
      turns.push(turn);
      return;
    }
    if (turn.role === 'tool') return;
    if (turn.role === 'agent') {
      pendingAgent = turn;
      return;
    }
    if (pendingAgent) {
      turns.push(pendingAgent);
      pendingAgent = null;
    }
    turns.push(turn);
  };

  /** @param {any} r @param {boolean} [collectFresh=true] */
  const push = (r, collectFresh = true) => {
    if (!r || r.isSidechain === true || r.isMeta === true) return;
    // 에이전트가 일하는 중에 보낸 사용자 메시지는 user 줄이 아니라 queued_command 첨부로 남는다
    const queued = r.type === 'attachment' && r.attachment?.type === 'queued_command' && r.attachment.origin?.kind === 'human' && typeof r.attachment.prompt === 'string';
    if (queued) {
      const k = kindText(r.attachment.prompt);
      firstUser ??= k;
      if (collectFresh) {
        freshFirstUser ??= k;
        const t = cleanUserText(r.attachment.prompt);
        if (t) emitTurn({ role: 'user', text: t, ts: r.attachment.timestamp ?? r.timestamp });
      }
      return;
    }
    if (r.type !== 'user' && r.type !== 'assistant') return;
    const sid = typeof r.sessionId === 'string' ? r.sessionId : null;
    session ??= sid;
    if (collectFresh) freshSession ??= sid;
    const ts = r.timestamp;
    const content = r.message?.content;
    if (r.type === 'user') {
      const raw = textOf(content, ['text']).trim();
      // 대화 압축 요약은 사용자 발화가 아니라 앞 대화의 요약이다
      if (r.isCompactSummary === true || raw.startsWith(CONTINUATION_PREFIX)) {
        if (collectFresh && raw) emitTurn({ role: 'note', text: raw, ts });
        return;
      }
      const k = kindText(raw);
      firstUser ??= k;
      if (collectFresh) {
        freshFirstUser ??= k;
        const t = cleanUserText(raw);
        if (t) emitTurn({ role: 'user', text: t, ts });
      }
      // 선택지 질문의 답·계획 승인·도구 거절 때 남긴 말은 도구 결과로 온다
      const toolResults = Array.isArray(content) ? content.filter(b => b?.type === 'tool_result') : [];
      if (!toolResults.length) return;
      const asks = toolResults.filter(b => toolNames.get(b.tool_use_id) === 'AskUserQuestion');
      const plans = toolResults.filter(b => toolNames.get(b.tool_use_id) === 'ExitPlanMode');
      for (const b of toolResults) {
        const name = toolNames.get(b.tool_use_id);
        if (!name) continue;
        const failed = b.is_error === true || r.toolUseResult?.is_error === true;
        if (name === 'AskUserQuestion' && !failed) {
          const res = textOf(b.content, ['text']);
          let answers = r.toolUseResult?.answers;
          if (answers && asks.length > 1) {
            // Batch metadata belongs to the message. Assign only a label unique to this call.
            answers = Object.fromEntries(Object.entries(answers).filter(([label]) => {
              const owners = asks.filter(result => askLabels.get(result.tool_use_id)?.includes(label));
              return owners.length === 1 && owners[0] === b;
            }));
          }
          const a = answerText(answers, res);
          if (a) {
            const source = { role: /** @type {const} */ ('user'), text: a, ts };
            if (collectFresh) emitTurn(source);
            const qFirst = Object.keys(answers ?? {})[0] ?? askTexts.get(b.tool_use_id) ?? '사용자 선택 결정';
            const subj = String(qFirst).replace(/\s+/g, ' ').trim().slice(0, 180) || '사용자 선택 결정';
            const dec = { kind: /** @type {const} */ ('ask'), subject: subj, body: a.slice(0, 3000), source };
            noteDecision(dec, collectFresh);
          }
        } else if (name === 'ExitPlanMode' && !failed) {
          const res = textOf(b.content, ['text']);
          if (!/^User has approved (?:your|the) plan\b/i.test(res)) continue;
          // 계획을 파일로 넘겨 도구 입력이 비었으면 결과에 실린 계획 본문을 앞 맥락으로 넣는다
          // planTexts 는 이미 앞뒤 공백을 제거한 문자열이므로 3,000자 절단 뒤 다시 trim() 하지 않는다(경계 공백 차이로 origin 해시가 바뀌지 않게)
          const plan = planTexts.get(b.tool_use_id) ?? (plans.length === 1 && typeof r.toolUseResult?.plan === 'string' ? r.toolUseResult.plan.trim() : undefined);
          if (collectFresh && !plansShown.has(b.tool_use_id) && typeof plan === 'string' && plan) emitTurn({ role: 'agent', text: plan, ts });
          const source = { role: /** @type {const} */ ('user'), text: '계획 승인', ts };
          if (collectFresh) emitTurn(source);
          if (typeof plan === 'string' && plan) {
            const firstLine = plan.split('\n')[0].replace(/^#+\s*/, '').slice(0, 180) || '승인된 작업 계획';
            const dec = { kind: /** @type {const} */ ('plan'), subject: firstLine, body: plan.slice(0, 3000), source };
            noteDecision(dec, collectFresh);
          }
        } else if (failed) {
          const res = textOf(b.content, ['text']);
          const said = USER_SAID.exec(res)?.[1];
          const u = said ? cleanUserText(said) : '';
          if (u) {
            const source = { role: /** @type {const} */ ('user'), text: u, ts };
            if (collectFresh) emitTurn(source);
            const dec = { kind: /** @type {const} */ ('reject'), subject: `도구 실행 제한 (${name})`, body: u.slice(0, 3000), source };
            noteDecision(dec, collectFresh);
          }
        }
      }
      if (pruneResolved) {
        for (const b of toolResults) {
          toolNames.delete(b.tool_use_id);
          plansShown.delete(b.tool_use_id);
          askTexts.delete(b.tool_use_id);
          askLabels.delete(b.tool_use_id);
          planTexts.delete(b.tool_use_id);
        }
      }
      return;
    }
    if (collectFresh) {
      const said = textOf(content, ['text']).trim();
      // 응답할 것이 없을 때 남는 자리표시 글은 결과가 아니다
      if (said && !NO_RESPONSE.test(said)) emitTurn({ role: 'agent', text: said, ts });
    }
    if (Array.isArray(content)) for (const b of content) {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
      toolNames.set(b.id, b.name);
      // 사람에게 묻는 질문과 승인받을 계획은 사람 답의 앞 맥락이다
      if (b.name === 'AskUserQuestion' && questionText(b.input)) {
        const qt = questionText(b.input);
        askTexts.set(b.id, qt);
        askLabels.set(b.id, (b.input.questions ?? []).map(q => q?.question ?? q?.title));
        if (collectFresh) emitTurn({ role: 'agent', text: qt, ts });
      } else if (b.name === 'ExitPlanMode') {
        // 계획 본문이 입력에 없으면(파일로 넘김) 승인 결과에 실린 본문을 쓴다
        if (typeof b.input?.plan === 'string' && b.input.plan.trim()) {
          const trimmed = b.input.plan.trim();
          plansShown.add(b.id);
          planTexts.set(b.id, pruneResolved ? trimmed.slice(0, 3000) : trimmed);
          if (collectFresh) emitTurn({ role: 'agent', text: trimmed, ts });
        }
      } else if (collectFresh && !essentialOnly) emitTurn({ role: 'tool', text: actionLine(b.name, b.input), ts });
    }
  };

  return {
    push,
    result: () => {
      if (pendingAgent) {
        turns.push(pendingAgent);
        pendingAgent = null;
      }
      return { session, turns, firstUser, decisions, freshSession, freshFirstUser, freshDecisions, decisionIndex };
    },
    checkpoint: () => {
      if (toolNames.size > MAX_CKPT_TOOLS || decisionIndex.size > MAX_CKPT_DECISIONS) return null;
      return {
        session,
        firstUser,
        toolNames: [...toolNames],
        plansShown: [...plansShown],
        askTexts: [...askTexts],
        askLabels: [...askLabels],
        planTexts: [...planTexts],
        decisions: [...decisionIndex],
      };
    },
  };
}

/**
 * Claude Code 대화 기록 줄들 → 발화. 하위 에이전트(isSidechain)와 메타 줄(isMeta)은 뺀다.
 * @param {any[]} recs @param {{toolNames?: Map<string, string>, plansShown?: Set<string>}} [prior]
 * @returns {{session: string|null, turns: Turn[], firstUser: string|null, decisions: Decision[]}}
 */
export function parseClaude(recs, prior) {
  const parser = createClaudeParser(prior);
  for (const r of recs) parser.push(r, true);
  const { session, turns, firstUser, decisions } = parser.result();
  return { session, turns, firstUser, decisions };
}

/**
 * Codex exec 도구의 입력(JS 코드)에서 실행한 명령·고친 파일을 꺼내 한 줄로 요약한다.
 * 예: tools.exec_command({cmd:"git status"}) 두 개 → "exec git status (+1)". 못 찾으면 코드 첫 줄.
 * @param {string} code
 */
export function codexExecLine(code) {
  const cmds = [...code.matchAll(/\bcmd\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g)].map((m) => {
    const q = m[1];
    try {
      return q.startsWith('"') ? JSON.parse(q) : q.slice(1, -1);
    } catch {
      return q.slice(1, -1);
    }
  });
  const files = [...code.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\n\\"]+)/g)].map((m) => m[1].trim());
  if (cmds.length) return `${actionLine('exec', cmds[0])}${cmds.length > 1 ? ` (+${cmds.length - 1})` : ''}`;
  if (files.length) return `${actionLine('edit', files.join(' '))}`;
  return actionLine('exec', code);
}

/** 파일 전체의 response_item 사용자 발화(정리한 본문) 집합 @param {any[]} recs */
export function codexItemUsers(recs) {
  const set = new Set();
  for (const r of recs) {
    const p = r?.payload;
    if (r?.type === 'response_item' && p?.type === 'message' && p.role === 'user') set.add(cleanUserText(textOf(p.content, ['input_text', 'text'])));
  }
  return set;
}

/**
 * Codex rollout 스트리밍 파서. `itemUsers` 를 넘기지 않으면 파일 전체를 지나며 해시 집합으로 모은 뒤
 * `result()` 에서 `response_item` 과 겹치는 `event_msg UserMessage` 를 빼서 1패스로 처리한다.
 * @param {{itemUsers?: Set<string>, dropTools?: boolean, checkpoint?: any}} [opts]
 */
function createCodexParser({ itemUsers, dropTools = false, checkpoint } = {}) {
  /** @type {Turn[]} */
  const turns = [];
  /** @type {Set<Turn>} */
  const eventMsgTurns = new Set();
  const seenUsers = itemUsers ?? new Set();
  const seenUserHashes = new Set(checkpoint?.itemUserHashes ?? []);
  const deferEventFilter = itemUsers === undefined;
  let headSession = checkpoint?.headSession ?? null;
  let allSession = checkpoint?.allSession ?? null;
  /** @type {string|null} */
  let headFirstUser = checkpoint?.headFirstUser ?? null;
  /** @type {string|null} */
  let freshFirstUser = null;

  /** @param {any} r @param {number} index @param {boolean} [collectFresh=true] */
  const push = (r, index, collectFresh = true) => {
    const p = r?.payload;
    if (!p || typeof p !== 'object') return;
    const ts = r.timestamp;
    const inHead = index < 50;
    if (r.type === 'session_meta') {
      const sid = typeof p.id === 'string' ? p.id : null;
      if (inHead) headSession ??= sid;
      allSession ??= sid;
      return;
    }
    if (r.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
      const raw = textOf(p.item.content, ['text', 'Text', 'input_text']);
      const k = kindText(raw);
      if (inHead) headFirstUser ??= k;
      if (collectFresh) {
        freshFirstUser ??= k;
        const t = cleanUserText(raw);
        if (t && (deferEventFilter || !seenUsers.has(t))) {
          const turn = { role: /** @type {const} */ ('user'), text: t, ts };
          turns.push(turn);
          if (deferEventFilter) eventMsgTurns.add(turn);
        }
      }
      return;
    }
    if (r.type !== 'response_item') return;
    if (p.type === 'message' && p.role === 'user') {
      const raw = textOf(p.content, ['input_text', 'text']);
      const t = cleanUserText(raw);
      if (deferEventFilter && t) seenUserHashes.add(sha1(t));
      const k = kindText(raw);
      if (inHead) headFirstUser ??= k;
      if (collectFresh) {
        freshFirstUser ??= k;
        if (t) turns.push({ role: 'user', text: t, ts });
      }
      return;
    }
    if (!collectFresh) return;
    if (p.type === 'message' && p.role === 'assistant' && p.phase !== 'analysis' && p.channel !== 'analysis') {
      const t = textOf(p.content, ['output_text', 'text']).trim();
      if (t) turns.push({ role: 'agent', text: t, ts });
    } else if (p.type === 'custom_tool_call' && p.name === 'exec' && typeof p.input === 'string') {
      if (!dropTools) turns.push({ role: 'tool', text: codexExecLine(p.input), ts });
    } else if ((p.type === 'function_call' || p.type === 'custom_tool_call') && typeof p.name === 'string') {
      const isAsk = /request_user_input/.test(p.name);
      if (dropTools && !isAsk) return;
      let input = p.type === 'function_call' ? p.arguments : p.input;
      if (typeof input === 'string' && p.type === 'function_call') {
        try {
          input = JSON.parse(input);
        } catch {
          // 인자가 JSON 이 아니면 글 그대로 요약한다
        }
      }
      // 사람에게 묻는 질문은 사람 답의 앞 맥락이다
      if (isAsk && questionText(input)) {
        turns.push({ role: 'agent', text: questionText(input), ts });
        return;
      }
      if (!dropTools) {
        const label = p.name === 'exec_command' || p.name === 'shell' || p.name === 'local_shell' ? 'exec' : p.name;
        turns.push({ role: 'tool', text: actionLine(label, input), ts });
      }
    }
  };

  return {
    push,
    result: () => {
      const filtered = deferEventFilter && eventMsgTurns.size ? turns.filter((t) => !eventMsgTurns.has(t) || !seenUserHashes.has(sha1(t.text))) : turns;
      return { session: headSession, freshSession: allSession, turns: dropTools ? essentials(filtered) : filtered, firstUser: headFirstUser, freshFirstUser, decisions: undefined, freshDecisions: undefined, decisionIndex: null };
    },
    checkpoint: () => {
      if (seenUserHashes.size > MAX_CKPT_USERS) return null;
      return { headSession, allSession, headFirstUser, itemUserHashes: [...seenUserHashes] };
    },
  };
}

/**
 * Codex rollout 줄들 → 발화. 사용자·에이전트 발화와 도구 호출은 모델 입출력 기록(response_item)에서 읽는다.
 * 완료 이벤트(event_msg item_completed)는 같은 일을 다른 시각·모양으로 한 번 더 남기므로 쓰지 않는다. 예외로 사용자 발화
 * 이벤트(UserMessage)는 같은 본문의 response_item 이 파일 어디에도 없을 때만 넣는다(실측 55건 중 1건, codex review 요청).
 * @param {any[]} recs @param {Set<string>} [itemUsers] 파일 전체의 response_item 사용자 발화(새 줄만 넘길 때 필요)
 * @returns {{session: string|null, turns: Turn[], firstUser: string|null}}
 */
export function parseCodex(recs, itemUsers = codexItemUsers(recs)) {
  const parser = createCodexParser({ itemUsers });
  for (let i = 0; i < recs.length; i++) parser.push(recs[i], i, true);
  const { freshSession, turns, freshFirstUser } = parser.result();
  return { session: freshSession, turns, firstUser: freshFirstUser };
}

/** 첫 줄로 형식을 고른다 @param {any[]} recs @returns {'claude'|'codex'} */
export function detectFormat(recs) {
  return recs.some((r) => r?.type === 'session_meta' || r?.type === 'response_item' || r?.type === 'event_msg') ? 'codex' : 'claude';
}

/** @param {string} home @param {string} bank @param {string} file */
function cursorFile(home, bank, file) {
  return path.join(home, 'cursors', `${crypto.createHash('sha1').update(`${bank}\0${path.resolve(file)}`).digest('hex')}.json`);
}

/** 진행 위치 읽기. 없거나 깨졌으면 null(처음부터 다시 읽어도 겹치지 않으므로 안전) @param {string} f */
function readCursor(f) {
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    return Number.isInteger(c?.lines) && c.lines >= 0 ? c : null;
  } catch {
    return null;
  }
}

/** 임시 파일에 쓴 뒤 이름을 바꿔 원자적으로 기록 @param {string} f @param {object} v */
function writeCursor(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, f);
}

/** @param {'claude'|'codex'} fmt @param {{pruneResolved?: boolean, checkpoint?: any}} [opts] */
function createArtifactCollector(fmt, { pruneResolved = false, checkpoint } = {}) {
  const files = new Set(checkpoint?.files ?? []);
  const commands = new Set(checkpoint?.commands ?? []);
  const errors = new Set(checkpoint?.errors ?? []);
  const toolNames = new Map(errors.size >= 15 ? [] : (checkpoint?.toolNames ?? []));
  const trivialCmd = /^(?:ls|pwd|echo|cat|head|tail|git\s+(?:status|diff|log|branch))\b/i;
  const pushCmd = (c) => {
    if (commands.size >= 30) return;
    const first = String(c ?? '').trim().split('\n')[0].trim();
    if (!first || trivialCmd.test(first)) return;
    commands.add(first.slice(0, 120));
  };
  const push = (r) => {
    if (!r || r.isSidechain === true || r.isMeta === true) return;
    if (fmt === 'claude' && r.type === 'assistant' && Array.isArray(r.message?.content)) {
      for (const b of r.message.content) {
        if (b?.type !== 'tool_use') continue;
        if (errors.size < 15 && typeof b.id === 'string' && typeof b.name === 'string') toolNames.set(b.id, b.name);
        if (!b.input || typeof b.input !== 'object') continue;
        if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) {
          if (files.size < 50) {
            const fp = b.input.file_path ?? b.input.path;
            if (typeof fp === 'string' && fp.trim()) files.add(fp.trim());
          }
        } else if (b.name === 'Bash' && typeof b.input.command === 'string') {
          pushCmd(b.input.command);
        }
      }
    } else if (fmt === 'claude' && r.type === 'user' && Array.isArray(r.message?.content)) {
      if (errors.size >= 15) {
        if (pruneResolved) toolNames.clear();
        return;
      }
      for (const b of r.message.content) {
        if (b?.type !== 'tool_result') continue;
        const isErr = b.is_error === true || r.toolUseResult?.is_error === true;
        if (isErr && errors.size < 15) {
          const name = toolNames.get(b.tool_use_id) ?? '';
          if (name !== 'AskUserQuestion' && name !== 'ExitPlanMode') {
            const res = textOf(b.content, ['text']) || (typeof r.toolUseResult?.stderr === 'string' ? r.toolUseResult.stderr : '');
            const sig = extractErrorSignature(res, name);
            if (sig) errors.add(sig);
          }
        }
        if (pruneResolved) toolNames.delete(b.tool_use_id);
      }
      if (pruneResolved && errors.size >= 15) toolNames.clear();
    } else if (fmt === 'codex' && r.type === 'response_item' && r.payload) {
      const p = r.payload;
      if (errors.size < 15 && typeof p.call_id === 'string' && typeof p.name === 'string') toolNames.set(p.call_id, p.name);
      if (p.type === 'custom_tool_call' && p.name === 'exec' && typeof p.input === 'string') {
        if (files.size < 50) {
          for (const m of p.input.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\n\\"]+)/g)) {
            files.add(m[1].trim());
            if (files.size >= 50) break;
          }
        }
        if (commands.size < 30) {
          for (const m of p.input.matchAll(/\bcmd\s*:\s*"((?:[^"\\]|\\.)*)"/g)) pushCmd(m[1]);
        }
      } else if ((p.type === 'function_call' || p.type === 'custom_tool_call') && typeof p.name === 'string') {
        if (commands.size < 30) {
          let inp = p.type === 'function_call' ? p.arguments : p.input;
          if (typeof inp === 'string') { try { inp = JSON.parse(inp); } catch { /* ignore */ } }
          if (inp && typeof inp === 'object' && typeof (inp.cmd ?? inp.command) === 'string') pushCmd(inp.cmd ?? inp.command);
        }
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        if (errors.size < 15) {
          const outStr = typeof p.output === 'string' ? p.output : textOf(p.output, ['text', 'output_text']);
          if (/Process exited with code [1-9]\d*|Command exited with code [1-9]\d*|Exit code:\s*[1-9]\d*/i.test(outStr)) {
            const sig = extractErrorSignature(outStr, toolNames.get(p.call_id) ?? 'exec');
            if (sig) errors.add(sig);
          }
        }
        if (pruneResolved) {
          toolNames.delete(p.call_id);
          if (errors.size >= 15) toolNames.clear();
        }
      }
    }
  };
  return {
    push,
    result: () => ({ files: [...files], commands: [...commands], errors: [...errors] }),
    checkpoint: () => {
      if (toolNames.size > MAX_CKPT_TOOLS) return null;
      return { files: [...files], commands: [...commands], errors: [...errors], toolNames: errors.size >= 15 ? [] : [...toolNames] };
    },
  };
}

/** 세션 도구 호출에서 수정 파일 경로, 핵심 명령, 실패 에러 시그니처를 추출한다 @param {any[]} recs @param {'claude'|'codex'} fmt */
export function extractArtifacts(recs, fmt) {
  const collector = createArtifactCollector(fmt);
  for (const r of recs) collector.push(r);
  return collector.result();
}

/**
 * offset 앞 구간의 경계 지문을 O(1) I/O 로 계산한다(<= 192 KiB 는 전체, 그 이상은 앞·중간·끝 각 64 KiB).
 * 파일이 축소되거나 경계 밖으로 잘리면 null 을 돌려 전체 스캔으로 폴백하게 한다.
 * @param {number} fd @param {number} offset @returns {string|null}
 */
function sampleHash(fd, offset) {
  if (offset <= 0) return EMPTY_SHA1;
  const hash = crypto.createHash('sha1');
  hash.update(`${offset}\0`);
  const readRange = (start, len) => {
    const buf = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, start + got);
      if (n === 0) return false;
      got += n;
    }
    hash.update(buf);
    return true;
  };
  if (offset <= SAMPLE_WINDOW * 3) {
    if (!readRange(0, offset)) return null;
  } else {
    const mid = Math.floor((offset - SAMPLE_WINDOW) / 2);
    if (!readRange(0, SAMPLE_WINDOW)) return null;
    if (!readRange(mid, SAMPLE_WINDOW)) return null;
    if (!readRange(offset - SAMPLE_WINDOW, SAMPLE_WINDOW)) return null;
  }
  return hash.digest('hex');
}

/**
 * 열린 JSONL 파일 디스크립터를 청크 단위로 읽어 완성된 줄(`\n`으로 끝나는 줄)마다 콜백을 부른다.
 * 파일 전체 문자열이나 전체 줄 배열을 메모리에 올리지 않으므로 V8 문자열 상한(0x1fffffe8)을 넘는 파일도 처리한다.
 * prefix 해시는 `parts.slice(0, n).join('\n')` 의 SHA-1 과 같다(마지막 미완성 줄은 빼고, 줄 사이 `\n` 만 넣는다).
 * @param {number} fd
 * @param {(rec: any, index: number, cursorPrefix: string|null) => boolean|void} onRecord
 * @param {{cursorLines?: number, startOffset?: number, startIndex?: number, chunkSize?: number, maxLineBytes?: number, hashPrefix?: boolean}} [opts]
 * @returns {{complete: number, endOffset: number, prefix: string, cursorPrefix: string|null, aborted: boolean}}
 */
function scanJsonlFd(fd, onRecord, { cursorLines, startOffset = 0, startIndex = 0, chunkSize = READ_CHUNK, maxLineBytes = MAX_LINE_BYTES, hashPrefix = true } = {}) {
  const remaining = Math.max(0, fs.fstatSync(fd).size - startOffset);
  const buf = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(remaining, 4096)));
  let hash = hashPrefix ? crypto.createHash('sha1') : null;
  /** @type {string|null} */
  let cursorPrefix = hashPrefix && cursorLines === 0 ? EMPTY_SHA1 : null;
  let complete = startIndex;
  let endOffset = startOffset;
  let aborted = false;
  /** 청크 경계를 넘는 한 줄의 앞 조각들 @type {Buffer[]} */
  let parts = [];
  let lineBytes = 0;
  /** 단일 줄이 maxLineBytes 를 넘으면 본문 버퍼는 버리고 해시 복사본으로만 줄 끝까지 추적한다 */
  let oversized = false;
  /** @type {crypto.Hash|null} */
  let oversizedHash = null;

  const parseSlice = (slice) => {
    if (slice.length === 0 || slice.length > maxLineBytes) return null;
    try {
      const s = slice.toString('utf8');
      return s.trim() ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };

  const emitLine = (tail) => {
    const index = complete;
    let rec = null;
    if (oversized) {
      if (oversizedHash) {
        if (tail.length) oversizedHash.update(tail);
        hash = oversizedHash;
      }
      oversized = false;
      oversizedHash = null;
    } else {
      const total = lineBytes + tail.length;
      if (hash) {
        if (index > 0) hash.update('\n');
        for (const p of parts) hash.update(p);
        if (tail.length) hash.update(tail);
      }
      if (total > 0 && total <= maxLineBytes) {
        const lineBuf = parts.length === 0 ? tail : Buffer.concat([...parts, tail], total);
        rec = parseSlice(lineBuf);
      }
    }
    parts = [];
    lineBytes = 0;
    complete++;
    const cp = hash && cursorLines === complete ? (cursorPrefix = hash.copy().digest('hex')) : null;
    if (onRecord(rec, index, cp) === false) {
      aborted = true;
      return false;
    }
    return true;
  };

  let pos = startOffset;
  outer: for (;;) {
    const chunkStart = pos;
    const n = fs.readSync(fd, buf, 0, buf.length, chunkStart);
    if (n === 0) break;
    pos = chunkStart + n;
    const chunk = buf.subarray(0, n);
    let off = 0;
    while (off < n) {
      const nl = chunk.indexOf(10, off);
      if (nl !== -1) {
        endOffset = chunkStart + nl + 1;
        if (!emitLine(chunk.subarray(off, nl))) break outer;
        off = nl + 1;
        continue;
      }
      const tail = chunk.subarray(off, n);
      if (oversized) {
        if (oversizedHash) oversizedHash.update(tail);
      } else if (lineBytes + tail.length > maxLineBytes) {
        oversized = true;
        if (hash) {
          oversizedHash = hash.copy();
          if (complete > 0) oversizedHash.update('\n');
          for (const p of parts) oversizedHash.update(p);
          oversizedHash.update(tail);
        }
        parts = [];
        lineBytes = 0;
      } else {
        parts.push(Buffer.from(tail));
        lineBytes += tail.length;
      }
      break;
    }
  }
  return { complete, endOffset, prefix: hash ? hash.digest('hex') : '', cursorPrefix, aborted };
}

/**
 * JSONL 파일을 청크 단위로 읽어 완성된 줄마다 콜백을 부른다.
 * @param {string} file
 * @param {(rec: any, index: number, cursorPrefix: string|null) => boolean|void} onRecord
 * @param {{cursorLines?: number, chunkSize?: number, maxLineBytes?: number, hashPrefix?: boolean}} [opts]
 */
export function scanJsonl(file, onRecord, opts) {
  const fd = fs.openSync(file, 'r');
  try {
    return scanJsonlFd(fd, onRecord, opts);
  } finally {
    fs.closeSync(fd);
  }
}

/** 열린 대화 기록의 첫 50줄로 형식을 고른다 @param {number} fd @returns {'claude'|'codex'} */
function detectFormatFd(fd) {
  /** @type {'claude'|'codex'} */
  let fmt = 'claude';
  scanJsonlFd(
    fd,
    (rec, index) => {
      if (rec?.type === 'session_meta' || rec?.type === 'response_item' || rec?.type === 'event_msg') {
        fmt = 'codex';
        return false;
      }
      if (index >= 49) return false;
    },
    { hashPrefix: false },
  );
  return fmt;
}

/** Produce the same event identity during import and subsequent source repair. */
function transcriptRows(turn, session) {
  if (typeof turn.ts !== 'string' || Number.isNaN(Date.parse(turn.ts))) return [];
  const ts = new Date(turn.ts).toISOString();
  const rows = [];
  for (let start = 0; start < turn.text.length;) {
    let end = Math.min(start + LIMITS.text, turn.text.length);
    if (end < turn.text.length && /[\uD800-\uDBFF]/.test(turn.text[end - 1])) end--;
    const text = turn.text.slice(start, end);
    if (text.trim()) rows.push({ role: turn.role, text, ts, ...(session ? { session } : {}) });
    start = end;
  }
  return rows;
}

function decisionBaseKey(decision) {
  const sha = sha1(`${decision.subject}\0${decision.body}`);
  return `${decision.kind}:${sha.slice(0, 12)}`;
}

function decisionKey(decision, session) {
  const sha = sha1(`${decision.subject}\0${decision.body}`);
  return { key: `transcript:${decision.kind}:${session ?? 'nosess'}:${sha.slice(0, 12)}`, sha };
}

/** Old cursors may predate source links. Only a unique occurrence can identify an old creation. */
function captureDecisions(store, all, fresh, session, project, decisionIndex = null) {
  const entries = new Map();
  if (decisionIndex !== null) {
    // 증분 체크포인트 경로: 커서 앞 결정은 이전 실행에서 이미 처리되었으므로 새 결정만 다룬다
    for (const decision of fresh) {
      const origin = decisionKey(decision, session);
      if (entries.has(origin.key)) continue;
      const unique = decisionIndex.get(decisionBaseKey(decision)) !== null;
      entries.set(origin.key, { origin, decision, unique, fresh: true });
    }
  } else {
    for (const decision of all) {
      const origin = decisionKey(decision, session);
      const entry = entries.get(origin.key);
      if (entry) {
        if (Date.parse(entry.decision.source.ts) !== Date.parse(decision.source.ts) || entry.decision.source.text !== decision.source.text) entry.unique = false;
      } else {
        entries.set(origin.key, { origin, decision, unique: true, fresh: false });
      }
    }
    for (const decision of fresh) {
      const entry = entries.get(decisionKey(decision, session).key);
      if (entry && !entry.fresh) {
        entry.fresh = true;
        entry.decision = decision;
      }
    }
  }
  const batch = [];
  for (const entry of entries.values()) {
    const { kind, subject, body, source } = entry.decision;
    const rows = transcriptRows(source, session);
    if (!rows.length) continue;
    batch.push({ origin: entry.origin, fresh: entry.fresh, unique: entry.unique, rows,
      kind: kind === 'reject' ? 'constraint' : 'decision', subject, body, project });
  }
  return batch.length ? store.captureTranscriptDecisions(batch) : 0;
}

/** v2 커서 state 구조 검증(손상된 커서면 안전하게 전체 스캔으로 폴백) @param {any} st @param {'claude'|'codex'} fmt */
function isValidCheckpoint(st, fmt) {
  if (!st || typeof st !== 'object') return false;
  const p = st.parser;
  const a = st.artifacts;
  if (!p || typeof p !== 'object' || !a || typeof a !== 'object') return false;
  if (!Array.isArray(a.files) || !Array.isArray(a.commands) || !Array.isArray(a.errors) || !Array.isArray(a.toolNames)) return false;
  if (fmt === 'claude') {
    return Array.isArray(p.toolNames) && Array.isArray(p.plansShown) && Array.isArray(p.askTexts)
      && Array.isArray(p.askLabels) && Array.isArray(p.planTexts) && Array.isArray(p.decisions);
  }
  return Array.isArray(p.itemUserHashes);
}

/**
 * 대화 기록 파일의 새 줄을 뱅크에 넣는다.
 * @param {import('./store.mjs').Store} store
 * 세션 메타(프로젝트·종류·마지막 활동·작업 폴더·수정 파일·명령)도 남긴다. 작업 폴더는 기록 안의 cwd, 없으면 훅이 준 cwd.
 * @param {{home: string, file: string, format?: 'claude'|'codex', sessionId?: string, cwd?: string, autoState?: boolean, sourcesOnly?: boolean}} o
 * @returns {{added: number, lines: number, session: string|null, skipped: number, repaired?: number}}
 */
export function importTranscript(store, { home, file, format, sessionId, cwd, autoState = true, sourcesOnly = false }) {
  if (!fs.existsSync(file)) throw new AlcError('INVALID_INPUT', `대화 기록 파일이 없음: ${file}`);
  const cfile = cursorFile(home, store.bank, file);
  const cursor = readCursor(cfile);
  const expectedStart = cursor && cursor.lines > 0 ? cursor.lines : 0;
  let fmt;
  let pass;
  let nextSample = null;
  const fd = fs.openSync(file, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    // v2 커서 고속 경로: 파일 앞·중간·끝 64 KiB 지문이 맞으면 바이트 오프셋으로 곧바로 건너뛰어 새 줄만 읽는다
    const canFastResume = !sourcesOnly
      && cursor?.v === 2
      && Number.isInteger(cursor.offset) && cursor.offset > 0 && cursor.offset <= fileSize
      && typeof cursor.sample === 'string'
      && (cursor.format === 'claude' || cursor.format === 'codex')
      && (format === undefined || format === cursor.format)
      && (!autoState || cursor.autoState === true)
      && isValidCheckpoint(cursor.state, cursor.format)
      && sampleHash(fd, cursor.offset) === cursor.sample;

    if (canFastResume) {
      fmt = cursor.format;
      const st = cursor.state;
      const claude = fmt === 'claude' ? createClaudeParser(undefined, { essentialOnly: true, pruneResolved: true, checkpoint: st.parser }) : null;
      const codex = fmt === 'codex' ? createCodexParser({ dropTools: true, checkpoint: st.parser }) : null;
      const artifacts = createArtifactCollector(fmt, { pruneResolved: true, checkpoint: st.artifacts });
      let recCwd = st.recCwd;
      let sawCwdHolder = Boolean(st.sawCwdHolder);
      let lastTs = typeof st.lastTs === 'string' ? st.lastTs : '';

      const meta = scanJsonlFd(
        fd,
        (rec, index) => {
          if (claude) claude.push(rec, true);
          else if (codex) codex.push(rec, index, true);
          if (!sawCwdHolder) {
            if (fmt === 'codex') {
              if (rec?.type === 'session_meta') {
                recCwd = rec.payload?.cwd;
                sawCwdHolder = true;
              }
            } else if (typeof rec?.cwd === 'string') {
              recCwd = rec.cwd;
              sawCwdHolder = true;
            }
          }
          if (typeof rec?.timestamp === 'string' && !Number.isNaN(Date.parse(rec.timestamp)) && rec.timestamp > lastTs) {
            lastTs = rec.timestamp;
          }
          artifacts.push(rec);
        },
        { startOffset: cursor.offset, startIndex: cursor.lines, hashPrefix: false },
      );

      const pCkpt = claude ? claude.checkpoint() : codex.checkpoint();
      const aCkpt = artifacts.checkpoint();
      const checkpoint = pCkpt && aCkpt ? { parser: pCkpt, artifacts: aCkpt, recCwd, sawCwdHolder, lastTs } : null;
      nextSample = checkpoint ? (meta.endOffset === cursor.offset ? cursor.sample : sampleHash(fd, meta.endOffset)) : null;
      pass = {
        fast: true,
        start: cursor.lines,
        complete: meta.complete,
        endOffset: meta.endOffset,
        prefix: null,
        parsed: claude ? claude.result() : codex.result(),
        recCwd,
        lastTs,
        artifacts: artifacts.result(),
        checkpoint,
      };
    } else {
      fmt = format ?? detectFormatFd(fd);
      const scan = (assumedStart) => {
        const prune = !sourcesOnly;
        const claude = fmt === 'claude' ? createClaudeParser(undefined, { essentialOnly: true, pruneResolved: prune }) : null;
        const codex = fmt === 'codex' ? createCodexParser({ dropTools: true }) : null;
        const artifacts = !sourcesOnly ? createArtifactCollector(fmt, { pruneResolved: true }) : null;
        let recCwd;
        let sawCwdHolder = false;
        let lastTs = '';
        let mismatch = false;
        const v1Check = assumedStart > 0 && typeof cursor?.prefix === 'string';

        const meta = scanJsonlFd(
          fd,
          (rec, index, cursorPrefix) => {
            // 이미 읽은 구간이 바뀌었으면(파일 교체·재작성) 즉시 멈추고 처음부터 다시 읽는다. 겹침은 저장소가 거른다.
            if (v1Check && index + 1 === assumedStart && cursorPrefix !== cursor.prefix) {
              mismatch = true;
              return false;
            }
            const isFresh = !sourcesOnly && index >= assumedStart;
            if (claude) claude.push(rec, isFresh);
            else if (codex) codex.push(rec, index, isFresh);
            if (!sourcesOnly) {
              if (!sawCwdHolder) {
                if (fmt === 'codex') {
                  if (rec?.type === 'session_meta') {
                    recCwd = rec.payload?.cwd;
                    sawCwdHolder = true;
                  }
                } else if (typeof rec?.cwd === 'string') {
                  recCwd = rec.cwd;
                  sawCwdHolder = true;
                }
              }
              if (typeof rec?.timestamp === 'string' && !Number.isNaN(Date.parse(rec.timestamp)) && rec.timestamp > lastTs) {
                lastTs = rec.timestamp;
              }
              artifacts.push(rec);
            }
          },
          { cursorLines: v1Check ? assumedStart : undefined },
        );

        if (mismatch || (v1Check && (meta.complete < assumedStart || meta.cursorPrefix !== cursor.prefix))) {
          return null;
        }
        const pCkpt = !sourcesOnly ? (claude ? claude.checkpoint() : codex.checkpoint()) : null;
        const aCkpt = artifacts ? artifacts.checkpoint() : null;
        const checkpoint = pCkpt && aCkpt ? { parser: pCkpt, artifacts: aCkpt, recCwd, sawCwdHolder, lastTs } : null;
        return {
          fast: false,
          start: assumedStart,
          complete: meta.complete,
          endOffset: meta.endOffset,
          prefix: meta.prefix,
          parsed: claude ? claude.result() : codex.result(),
          recCwd,
          lastTs,
          artifacts: artifacts ? artifacts.result() : null,
          checkpoint,
        };
      };
      // v1 커서(prefix 있음)는 prefix 검증으로 업그레이드하고, v2 커서가 지문 불일치·autoState 전환으로 여기 왔으면 곧바로 0부터 다시 읽는다
      const tryV1 = expectedStart > 0 && typeof cursor?.prefix === 'string' && (sourcesOnly || !autoState || cursor.autoState !== false);
      pass = (tryV1 ? scan(expectedStart) : null) ?? scan(0);
      if (!sourcesOnly && pass.checkpoint) nextSample = sampleHash(fd, pass.endOffset);
    }
  } finally {
    fs.closeSync(fd);
  }

  const { fast, start, complete, endOffset, prefix, parsed, recCwd, lastTs, artifacts, checkpoint } = pass;
  const freshSession = sourcesOnly ? parsed.session : parsed.freshSession;
  const id = sessionId ?? parsed.session ?? freshSession;
  // auto-recall --log 가 이 세션의 사용자 발화를 훅의 session_id 그대로 이미 남겼으면, 그 세션 이름을 이어 쓰고
  // 이미 남은 사용자 발화는 다시 넣지 않는다(--log 를 쓰던 뱅크에 대화 기록을 넣어도 같은 발화가 두 세션 이름으로 겹치지 않게).
  const logged = id ? store.userTexts(id.slice(0, LIMITS.session)) : null;
  const rawSession = id ? id.slice(0, LIMITS.session) : null;
  const transcriptSession = id ? `conversation:${id}`.slice(0, LIMITS.session) : null;
  const sameCursor = start > 0 && (cursor.session === rawSession || cursor.session === transcriptSession);
  const session = sameCursor ? cursor.session : logged ? rawSession : transcriptSession;
  if (sourcesOnly) {
    let repaired = 0;
    for (const name of new Set([rawSession, transcriptSession])) {
      if (name) repaired += captureDecisions(store, parsed.decisions ?? [], [], name, null);
    }
    return { added: 0, lines: 0, session, skipped: 0, repaired };
  }
  const decisionTurns = new Set((parsed.freshDecisions ?? []).map(d => d.source));
  const rows = [];
  let bad = 0;
  let alreadyLogged = 0;
  for (const t of parsed.turns) {
    if (typeof t.ts !== 'string' || Number.isNaN(Date.parse(t.ts))) {
      bad++;
      continue;
    }
    if (session === rawSession && logged && t.role === 'user' && !decisionTurns.has(t) && (logged.has(t.text.trim()) || logged.has(sanitizeText(t.text).trim()) || logged.has(t.text.slice(0, LOGGED_PROMPT_CHARS).trim()) || logged.has(sanitizeText(t.text.slice(0, LOGGED_PROMPT_CHARS)).trim()))) {
      alreadyLogged++;
      continue;
    }
    rows.push(...transcriptRows(t, session));
  }
  const r = store.importEventsOnce(rows, { channel: 'transcript' });
  const effCwd = typeof recCwd === 'string' ? recCwd : cwd;
  const project = projectKey(effCwd);
  const fastNoop = fast && complete === start && cursor.session === session && (typeof recCwd === 'string' || !cwd);
  if (session && project && lastTs && !fastNoop) {
    // 종류는 기계 프롬프트를 걸러 내기 전의 첫 글로 정한다(걸러 낸 뒤에는 작업자 지시문이 사라진다)
    store.noteSession({ session, project, kind: sessionKind(parsed.firstUser ?? parsed.freshFirstUser ?? undefined), lastTs, cwd: effCwd ?? null, files: artifacts.files, commands: artifacts.commands, errors: artifacts.errors });
  }
  // 대화 압축 요약(role=note)이 새로 들어오면 이 세션의 회상 마커를 초기화해 압축 뒤 핵심 결정을 다시 붙일 수 있게 한다
  if (session && parsed.turns.some((t) => t.role === 'note')) {
    for (const sName of new Set([session, session.replace(/^conversation:/, '')])) {
      const mfile = path.join(home, 'recalled', store.bank, crypto.createHash('sha1').update(sName).digest('hex'));
      try { fs.unlinkSync(mfile); } catch { /* ignore ENOENT */ }
    }
  }
  if (autoState && fmt === 'claude') {
    if (fast) {
      if (parsed.freshDecisions?.length) captureDecisions(store, [], parsed.freshDecisions, session, project, parsed.decisionIndex);
    } else if (parsed.decisions?.length) {
      captureDecisions(store, parsed.decisions, parsed.freshDecisions, session, project);
    }
  }
  if (!fast || complete > start || cursor.session !== session) {
    const nextCursor = {
      file: path.resolve(file),
      bank: store.bank,
      lines: complete,
      ...(prefix !== null ? { prefix } : {}),
      session,
      format: fmt,
      ...(checkpoint && nextSample ? { v: 2, offset: endOffset, sample: nextSample, autoState: Boolean(autoState), state: checkpoint } : {}),
    };
    writeCursor(cfile, nextCursor);
  }
  return { added: r.added, lines: complete - start, session, skipped: r.skipped + bad + alreadyLogged };
}
