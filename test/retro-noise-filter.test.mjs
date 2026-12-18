import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isMachinePrompt, machinePromptKind } from '../src/machine-prompts.mjs';

const ALC_BIN = path.resolve(import.meta.dirname, '../bin/alc.mjs');

test('machine-prompts filters Herdr envelopes, probes, and LongMemEval prompts', () => {
  assert.equal(isMachinePrompt('<hc from="t76">[Orchestrator t76] Run step 1'), true);
  assert.equal(machinePromptKind('<hc from="t76">[Orchestrator t76] Run step 1'), 'worker');

  assert.equal(isMachinePrompt('Reply with exactly: OK'), true);
  assert.equal(machinePromptKind('Reply with ONLY the word OK.'), 'automation');
  assert.equal(isMachinePrompt('Reply yes only.'), true);

  assert.equal(isMachinePrompt('Do not use any tools. List the absolute file paths of every CLAUDE.md'), true);
  assert.equal(isMachinePrompt('You are a personal assistant with long-term memory of your past chat sessions'), true);
  assert.equal(isMachinePrompt('Part 1 of 4 of the past chat session transcripts follows.'), true);

  // Real user prompts remain untouched
  assert.equal(isMachinePrompt('크몽 클라이언트 회신 초안 확인해줘'), false);
  assert.equal(machinePromptKind('fix rm-guard redirection bug'), null);
  assert.equal(isMachinePrompt('Reply with only the SQL query, no explanation'), false);
  assert.equal(isMachinePrompt('Reply with exactly 3 bullet points'), false);
});

test('import-transcript hook skips ephemeral /private/tmp/ctxprobe sessions', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-probe-test-'));
  try {
    const alcHome = path.join(tmpHome, 'alc');
    const transcript = path.join(tmpHome, 'session.jsonl');
    fs.writeFileSync(
      transcript,
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-18T10:00:00Z',
        message: { content: 'hello from probe' },
      }) + '\n',
    );
    const payload = JSON.stringify({
      transcript_path: transcript,
      cwd: '/private/tmp/ctxprobe-2fnrN6',
      session_id: 'probe-1',
    });
    execFileSync(process.execPath, [ALC_BIN, 'import-transcript'], {
      input: payload,
      env: { ...process.env, ALC_HOME: alcHome, ALC_BANK: 'testbank' },
      encoding: 'utf8',
    });
    assert.equal(fs.existsSync(path.join(alcHome, 'banks', 'testbank.db')), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
