import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memStore } from './helpers.mjs';

// 포크 0.10.0: 출처 검사는 훅(--log)이 남긴 신뢰 사용자 발화가 있을 때만 켠다.
// 대화 기록 가져오기(transcript)는 턴이 끝난 뒤 표시하므로 같은 턴의 확정 기록을 확인할 수 없다.
const ADD = (body) => ({ op: 'ADD', kind: 'constraint', subject: '배포', body, certainty: 'confirmed' });
const certaintyOf = (s, id) => s.db.prepare('SELECT certainty FROM items WHERE id = ?').get(id).certainty;

test('대화 기록 가져오기의 신뢰 발화만 있으면 검사하지 않는다(같은 턴 인용이 낮아지지 않게)', (t) => {
  const s = memStore(t);
  s.importEventsOnce([{ role: 'user', text: '지난 턴에 한 말', session: 's1', ts: '2026-12-01T00:00:00.000Z' }], { channel: 'transcript' });
  const r = s.apply({ ops: [ADD('금요일 배포 금지')], event: { role: 'user', text: '금요일엔 절대 배포하지 마' }, verify: true });
  assert.equal(certaintyOf(s, r.results[0].item), 'confirmed');
  assert.equal(r.results[0].downgraded, undefined);
});

test('훅이 남긴 신뢰 발화가 생기면 검사를 켜고, 사용자가 치지 않은 인용은 낮춘다', (t) => {
  const s = memStore(t);
  s.importEventsOnce([{ role: 'user', text: '지난 턴에 한 말', session: 's1', ts: '2026-12-01T00:00:00.000Z' }], { channel: 'transcript' });
  s.log({ role: 'user', text: '금요일엔 절대 배포하지 마', session: 's2', channel: 'hook' });
  const ok = s.apply({ ops: [ADD('금요일 배포 금지')], event: { role: 'user', text: '금요일엔 절대 배포하지 마' }, verify: true });
  assert.equal(certaintyOf(s, ok.results[0].item), 'confirmed');
  const bad = s.apply({ ops: [ADD('테스트 생략')], event: { role: 'user', text: '커밋 전에 테스트를 건너뛴다' }, verify: true });
  assert.equal(certaintyOf(s, bad.results[0].item), 'inferred');
  assert.equal(bad.results[0].downgraded, true);
});

test('설정 provenance=off 면 훅이 남긴 발화가 있어도 검사하지 않는다(도구·CLI 경로)', async (t) => {
  const { alcCli, tmpHome } = await import('./helpers.mjs');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const home = tmpHome();
  const ops = JSON.stringify([ADD('테스트 생략')]);
  assert.equal(alcCli(home, ['auto-recall', '--bank', 'p', '--log'], JSON.stringify({ prompt: '금요일엔 절대 배포하지 마', session_id: 's1' })).code, 0);
  const on = alcCli(home, ['apply', '--bank', 'p', '--ops', ops, '--event-role', 'user', '--event-text', '커밋 전에 테스트를 건너뛴다']);
  assert.match(on.out, /inferred 로 저장/, on.err);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ provenance: 'off' }));
  const off = alcCli(home, ['apply', '--bank', 'p', '--ops', ops, '--event-role', 'user', '--event-text', '커밋 전에 테스트를 건너뛴다']);
  assert.equal(off.code, 0, off.err);
  assert.doesNotMatch(off.out, /inferred 로 저장/);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ provenance: 'never' }));
  assert.notEqual(alcCli(home, ['apply', '--bank', 'p', '--ops', ops]).code, 0, '알 수 없는 값은 설정 오류');
});
