import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandKoreanTerms, koreanForms, MAX_KO_ADDED, synonymQuery } from '../src/lexicon.mjs';
import { Store } from '../src/store.mjs';

test('koreanForms: 하다·되다 서술어는 명사로 바꾼다', () => {
  assert.deepEqual(koreanForms('배포하기'), { replace: '배포' });
  assert.deepEqual(koreanForms('배포했어요'), { replace: '배포' });
  assert.deepEqual(koreanForms('정리한'), { replace: '정리' });
  assert.deepEqual(koreanForms('중단된'), { replace: '중단' });
  // 조사 떼기 뒤에 남는 "하"·"되"("설치하는" → "설치하")
  assert.deepEqual(koreanForms('설치하'), { replace: '설치' });
  assert.deepEqual(koreanForms('생성되'), { replace: '생성' });
  // 남는 글자가 2자 미만이면 명사로 바꾸지 않는다(끝 받침 규칙만 남고, 그것은 뱅크에 그 낱말이 없을 때만 쓴다)
  assert.equal(koreanForms('대한').replace, undefined);
  assert.deepEqual(expandKoreanTerms(['대한'], () => false), ['대한']);
});

test('koreanForms: 그 밖의 서술어는 어간과 줄임꼴을 더한다', () => {
  assert.deepEqual(koreanForms('고치기'), { add: ['고치', '고쳐', '고쳤'] });
  assert.deepEqual(koreanForms('미루기'), { add: ['미루', '미뤄', '미뤘'] });
  assert.deepEqual(koreanForms('보내기'), { add: ['보내', '보냈'] });
  assert.deepEqual(koreanForms('뒤집기'), { add: ['뒤집'] });
  // 어간이 1자면 그대로
  assert.equal(koreanForms('끄기'), null);
});

test('koreanForms: 끝 받침 ㄴ/ㄹ 은 그 낱말이 뱅크에 없을 때만', () => {
  assert.deepEqual(koreanForms('고친'), { addIfUnseen: ['고치', '고쳐', '고쳤'] });
  assert.deepEqual(expandKoreanTerms(['토큰'], () => false), ['토큰']);
  assert.deepEqual(expandKoreanTerms(['고친'], () => true), ['고친', '고치', '고쳐', '고쳤']);
  assert.deepEqual(koreanForms('cache'), null);
});

test('expandKoreanTerms: 더하는 낱말은 검색어 뒤에, 상한까지', () => {
  const out = expandKoreanTerms(['서버', '배포하기', '고치기', '미루기'], () => false);
  assert.deepEqual(out.slice(0, 4), ['서버', '배포', '고치기', '미루기']);
  assert.equal(out.length, 4 + MAX_KO_ADDED);
});

test('recall: 어미가 다른 한국어 서술어도 찾는다, 끄면 예전과 같다', () => {
  const s = new Store({ file: ':memory:', bank: 'ko', now: () => '2026-12-01T00:00:00.000Z' });
  const ids = s.importEvents([
    { ts: '2026-11-01T00:00:00.000Z', role: 'user', session: 's1', text: '어제 서버에 새 버전을 배포했어요.' },
    { ts: '2026-11-01T00:00:00.000Z', role: 'user', session: 's2', text: '결제 모듈에서 반올림 오류를 고쳤습니다.' },
    { ts: '2026-11-01T00:00:00.000Z', role: 'user', session: 's3', text: '점심 메뉴 이야기.' },
  ]);
  const top = (q, o = {}) => s.recall({ query: q, limit: 5, passages: true, ...o }).events[0]?.id;
  assert.equal(top('배포하기'), ids[0]);
  assert.equal(top('고치기'), ids[1]);
  assert.equal(top('고친'), ids[1]);
  assert.equal(top('배포하기', { koreanForms: false }), undefined);
  s.close();
});

test('synonymQuery: 표를 넘길 때만, 질의 낱말은 빼고 낱말당 3개까지', () => {
  const table = new Map([['wedding', ['nuptials', 'marriage', 'ceremony', 'rite']], ['shoe', ['footwear']]]);
  assert.equal(synonymQuery('my sister wedding shoes', table), 'nuptials marriage ceremony footwear');
  assert.equal(synonymQuery('marriage wedding', table), 'nuptials ceremony rite');
  assert.equal(synonymQuery('nothing here', table), '');
});
