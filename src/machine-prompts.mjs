/** 사용자 발화로 취급하지 않는 확인된 기계 프롬프트 접두사 */
const MACHINE_PROMPT_PREFIX = '<task-notification>';

/** @param {string} text */
export function isMachinePrompt(text) {
  return text.trim().startsWith(MACHINE_PROMPT_PREFIX);
}
