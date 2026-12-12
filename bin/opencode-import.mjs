#!/usr/bin/env node
// One poll per invocation. The scheduler owns the interval.
import { parseArgs } from 'node:util';
import { importOpenCode } from '../src/opencode.mjs';

try {
  const { values } = parseArgs({ options: { db: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) console.log('node bin/opencode-import.mjs [--db FILE]');
  else console.log(JSON.stringify(importOpenCode(values.db)));
} catch {
  // SQLite, JSON and config errors can include private text or paths.
  console.error('오류 [OPENCODE_IMPORT] OpenCode2 DB, 뱅크 설정 및 저장 권한을 확인하세요.');
  process.exitCode = 1;
}
