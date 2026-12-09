// 범용 도구·로그 소음 정제 및 실패 에러 시그니처 추출(외부 의존성 0, 순수 JS).
//
// 1. ANSI 이스케이프 제거(색상·커서 제어)
// 2. \r 덮어쓰기 진행률·스피너 줄 정리
// 3. 거대한 data-URI / Base64 덩어리 치환
// 4. 8자 이상 동일 로그 줄이 3회 이상 연속 반복되면 "(×N)"으로 축약

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const DATA_URI_B64_RE = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{120,}/gi;
const B64_BLOB_RE = /(?<=^|[\s"'=:,({\[])[A-Za-z0-9+/]{200,}={0,2}(?=$|[\s"',;)}\]])/g;
const PURE_PROGRESS_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\\-=\[\]>#█▓▒░·.\s\d%()]+$/u;
const NOISE_FAST_RE = /[\x1b\r]|;base64,|[A-Za-z0-9+/]{200}/i;

const USER_DECISION_RE = /the user said:|user doesn't want to proceed|user has approved|have been answered:/i;
const BOILERPLATE_ERR_RE = /^(?:exit code \d+|command exited with (?:code|status) \d+|process exited with code \d+|output:)\s*$/i;
const ERROR_SIGNAL_RE = /\b(?:error|err|fail(?:ed|ure)?|exception|panic|fatal|denied|refused|timeout|timed out|enoent|econnrefused|eperm|eacces|p\d{4}|ts\d{4}|syntaxerror|typeerror|referenceerror|assertionerror|cannot find|not found|invalid|violation|conflict|constraint)\b/i;
const NODE_INTERNAL_FRAME_RE = /^at\s+.*\(node:/;

/**
 * 저장·색인 전 범용 터미널·로그 소음을 정리한다. 깨끗한 일반 문장은 바이트 단위로 그대로 돌려준다.
 * @param {string} input @returns {string}
 */
export function sanitizeText(input) {
  if (typeof input !== 'string' || !input) return input;
  const hasNoise = NOISE_FAST_RE.test(input);
  if (!hasNoise && !input.includes('\n')) return input;

  let s = input;
  if (hasNoise) {
    s = s.replace(ANSI_RE, '');
    s = s.replace(/\r\n/g, '\n');
    s = s.replace(DATA_URI_B64_RE, '<DATA_URI_BASE64>');
    s = s.replace(B64_BLOB_RE, (m) => (/\d/.test(m) && ((/[A-Z]/.test(m) && /[a-z]/.test(m)) || /[+/=]/.test(m)) ? '<BASE64_ELIDED>' : m));
  }

  const rawLines = s.split('\n');
  let changed = s !== input;
  /** @type {string[]} */
  const cleanedLines = [];
  for (const line of rawLines) {
    let cur = line;
    if (cur.includes('\r')) {
      const segs = cur.split('\r');
      let lastNonEmpty = '';
      for (let i = segs.length - 1; i >= 0; i--) {
        if (segs[i].trim() !== '') {
          lastNonEmpty = segs[i];
          break;
        }
      }
      cur = lastNonEmpty;
      changed = true;
    }
    const trimmed = cur.trim();
    if (trimmed !== '' && PURE_PROGRESS_RE.test(trimmed) && /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏█▓▒░%]/.test(trimmed)) {
      changed = true;
      continue;
    }
    cleanedLines.push(cur);
  }

  /** @type {string[]} */
  const deduped = [];
  let i = 0;
  while (i < cleanedLines.length) {
    const first = cleanedLines[i];
    const key = first.trim();
    if (key.length >= 8) {
      let j = i + 1;
      while (j < cleanedLines.length && cleanedLines[j].trim() === key) j++;
      const count = j - i;
      if (count >= 3) {
        deduped.push(`${first} (×${count})`);
        changed = true;
        i = j;
        continue;
      }
    }
    deduped.push(first);
    i++;
  }

  if (!changed) return input;
  const out = deduped.join('\n');
  return out.trim() === '' && input.trim() !== '' ? input : out;
}

/**
 * 실패한 도구 출력에서 검색 가능한 핵심 에러 시그니처(1~2줄, 200자 이내)만 뽑는다.
 * 사용자 결정·거절 문구는 에러가 아니므로 빈 문자열을 돌려준다.
 * @param {string} rawText @param {string} [toolName] @returns {string}
 */
export function extractErrorSignature(rawText, toolName = '') {
  if (typeof rawText !== 'string' || !rawText.trim()) return '';
  const cleaned = sanitizeText(rawText);
  if (USER_DECISION_RE.test(cleaned)) return '';

  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !BOILERPLATE_ERR_RE.test(l));
  if (lines.length === 0) return '';

  /** @type {string[]} */
  const picked = [];
  if (lines.some((l) => /^Traceback \(most recent call last\):/i.test(l))) {
    const last = lines.at(-1);
    const fileLine = [...lines].reverse().find((l) => /^File "/.test(l));
    if (last) picked.push(last);
    if (fileLine && fileLine !== last) picked.push(fileLine);
  } else {
    for (const l of lines) {
      if (NODE_INTERNAL_FRAME_RE.test(l)) continue;
      if (ERROR_SIGNAL_RE.test(l) && !picked.includes(l)) {
        picked.push(l);
        if (picked.length >= 2) break;
      }
    }
    if (picked.length === 0) {
      for (const l of lines) {
        if (!picked.includes(l)) picked.push(l);
        if (picked.length >= 2) break;
      }
    }
  }

  const prefix = toolName ? `${toolName}: ` : '';
  const full = `${prefix}${picked.join(' | ')}`.replace(/\s+/g, ' ').trim();
  return full.length > 200 ? `${full.slice(0, 199)}…` : full;
}
