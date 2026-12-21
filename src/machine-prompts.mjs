/**
 * 사용자 발화로 취급하지 않는 확인된 기계 프롬프트.
 * Orca 는 대화 제목·브랜치 이름을 짓거나, 재시작 뒤 작업을 잇거나, 작업자에게 지시를 보내거나, 작업자 보고를 코디네이터에게
 * 전할 때 사람 대신 프롬프트를 보낸다.
 * 실측(2026-12-08, 사용자 발화 450개): 이 글들이 사용자 발화 글자의 약 27%였다.
 * kind 는 그 프롬프트로 시작한 세션의 종류(이어하기가 사람 세션만 고르게 한다). null 은 세션 종류를 정하지 않는 것.
 * @typedef {{kind: 'worker'|'automation'|null, test: (t: string) => boolean}} MachinePrompt
 * @type {MachinePrompt[]}
 */
/** 하위 에이전트 보고·다른 세션 메시지(앞 문장은 있어도 없어도 된다). 태그 이름 뒤는 공백·> 만(<agent-message-x> 는 아님) */
const AGENT_MESSAGE = /^(?:Another Claude session sent a message(?: while you were working)?:\s*)?<(?:agent-message|cross-session-message)(?=[\s>/])/;

const MACHINE_PROMPTS = [
  { kind: null, test: (t) => /^<task-notification(?=[\s>/])/.test(t) },
  // Claude Code 가 하위 에이전트 보고·다른 세션 메시지를 사용자 줄로 넣는 글. 사람이 친 글이 아니다.
  // 실측(2026-12-12~18, 대화 기록 307개): 25개 세션에 372번, 평균 4,012자. 보고마다 자동 회상이 돌았다.
  // 대화 기록에는 "Another Claude session sent a message:" 한 줄이 앞에 붙지만, UserPromptSubmit 훅의 prompt 는
  // `<agent-message from="…">` 로 바로 시작한다(0.10.7). 작업 중에 온 메시지는 "… sent a message while you were working:" 이다.
  // 글 맨 앞에서만 본다: 사람이 글 중간에 태그를 인용한 프롬프트는 회상한다.
  { kind: null, test: (t) => AGENT_MESSAGE.test(t) },
  { kind: 'automation', test: (t) => t.startsWith("Name this chat from the user's first request") },
  // Orca 가 만드는 글 그대로(첫 줄과 둘째 줄). 사람이 "Generate a short git branch name …" 으로 묻는 글은 사용자 발화로 남긴다.
  { kind: 'automation', test: (t) => /^Generate a short git branch name that summarizes the (?:coding task|code changes) described below\.\r?\nOutput ONLY the branch name on a single line, nothing else\./.test(t) },
  { kind: null, test: (t) => t.startsWith('Orca restarted.') },
  { kind: 'worker', test: (t) => t.startsWith('You are working inside Orca') },
  // 작업자가 코디네이터에게 보낸 보고·질문(코디네이터 세션에 사용자 줄로 들어온다)
  { kind: null, test: (t) => t.startsWith('──── From:') },
  // Herdr 오케스트레이터·워커 봉투 및 합성 벤치마크·프로브 프롬프트
  { kind: 'worker', test: (t) => t.startsWith('<hc from=') },
  { kind: 'automation', test: (t) => /^Reply with (?:exactly|ONLY)(?::\s*|\s+the word\s+)(?:OK|YES|READY|ACK)\b/i.test(t) || /^Reply yes only\.?$/i.test(t) },
  { kind: 'automation', test: (t) => /^Do not use any tools\.\s*List the absolute file paths/i.test(t) },
  { kind: 'automation', test: (t) => t.startsWith('You are a personal assistant with long-term memory of your past chat sessions') || /^Part \d+ of \d+ of the past chat session transcripts\b/.test(t) },
];

/**
 * config.json 의 machinePrompts: 이 PC 의 자동화 도구가 보내는 프롬프트 접두어. loadConfig 가 읽을 때마다 통째로 바꾼다.
 * @type {MachinePrompt[]}
 */
let configured = [];

/** @param {{prefix: string, kind?: 'worker'|'automation'}[]} list */
export function setConfiguredMachinePrompts(list) {
  configured = list.map(({ prefix, kind }) => {
    const p = prefix.trim();
    return { kind: kind ?? null, test: (t) => t.startsWith(p) };
  });
}

/** @param {string} t 앞뒤 공백을 지운 글 */
function find(t) {
  return MACHINE_PROMPTS.find((p) => p.test(t)) ?? configured.find((p) => p.test(t));
}

/**
 * 코드에 넣은 기계 프롬프트만 본다. 쓸 때 정해져 되돌릴 수 없는 일(패시지 색인)은 바뀔 수 있는 설정에 기대지 않는다.
 * @param {string} text
 */
export function isBuiltInMachinePrompt(text) {
  const t = text.trim();
  return MACHINE_PROMPTS.some((p) => p.test(t));
}

/** @param {string} text */
export function isMachinePrompt(text) {
  return find(text.trim()) !== undefined;
}

/**
 * 기계 프롬프트가 정하는 세션 종류. 기계 프롬프트가 아니거나 종류를 정하지 않으면 null.
 * @param {string} text @returns {'worker'|'automation'|null}
 */
export function machinePromptKind(text) {
  return find(text.trim())?.kind ?? null;
}
