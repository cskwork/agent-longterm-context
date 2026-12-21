// 0.9.9: 글자 상한이 있는 훅 원장(focus compact)과 겹친 패시지 발췌의 회귀 시험
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packFocus } from '../src/ledger.mjs';
import { memStore } from './helpers.mjs';

test('packFocus compact: 에이전트 발췌만 좁히고 사용자 발화 폭은 그대로 둔다', (t) => {
  const s = memStore(t);
  const userText = `배포 일정 결정: ${'목요일 오후 점검 시간에 맞춰 배포한다. '.repeat(20)}`;
  const agentText = `배포 일정 정리: ${'점검 시간과 배포 순서를 표로 정리했습니다. '.repeat(200)}`;
  s.importEvents([
    { ts: '2026-11-01T00:00:00Z', role: 'user', session: 's1', text: userText },
    { ts: '2026-11-01T00:01:00Z', role: 'agent', session: 's1', text: agentText },
  ]);
  const r = s.recall({ query: '배포 일정 점검', passages: true });
  const args = { sessions: r.sessions, terms: r.searchTerms, termWeights: r.termWeights, budget: 12000, now: '2026-11-10T00:00:00Z' };
  const body = (lines, role) => lines.filter((l) => l.includes(` ${role}`)).map((l) => l.split(': ').slice(1).join(': ')).join('').length;
  const wide = packFocus(args).lines;
  const narrow = packFocus({ ...args, compact: true }).lines;
  assert.equal(body(narrow, 'user'), body(wide, 'user'));
  assert.ok(body(narrow, 'agent') < body(wide, 'agent') * 0.5, `${body(narrow, 'agent')} vs ${body(wide, 'agent')}`);
});

test('packFocus: 같은 원문의 두 패시지 발췌가 겹치면 한 번만 싣는다', (t) => {
  const s = memStore(t);
  // 패시지(약 1,100자, 150자 겹침) 두 개에 검색어가 모두 있고, 발췌 폭이 패시지보다 넓어 두 발췌 범위가 겹친다
  const text = `${'캐시 계층 만료 정책 검토. '.repeat(70)}`;
  s.importEvents([{ ts: '2026-11-01T00:00:00Z', role: 'agent', session: 's1', text }]);
  const r = s.recall({ query: '캐시 만료 정책', passages: true });
  const lines = packFocus({ sessions: r.sessions, terms: r.searchTerms, termWeights: r.termWeights, budget: 4000, now: '2026-11-10T00:00:00Z' }).lines;
  assert.equal(lines.filter((l) => /^▶ ev#\d+ agent/.test(l)).length, 1);
});
