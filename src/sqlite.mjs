// node:sqlite 를 불러온다.
// Node 22 에서 node:sqlite 는 불러올 때 ExperimentalWarning 을 stderr 로 찍는다.
// MCP stdio 서버와 훅 출력이 지저분해지지 않도록 "SQLite 실험 기능 경고" 한 종류만 거르고,
// 다른 경고는 원래 처리기로 그대로 넘긴다(전체 경고를 끄는 --no-warnings 보다 좁은 범위).

const original = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && /sqlite/i.test(warning.message)) return;
  for (const listener of original) listener(warning);
});

const sqlite = await import('node:sqlite');

/** @type {typeof import('node:sqlite').DatabaseSync} */
export const DatabaseSync = sqlite.DatabaseSync;
