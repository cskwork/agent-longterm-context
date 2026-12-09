(function () {
  'use strict';
  var doc = document.documentElement;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var lang = function () { return doc.dataset.lang === 'ko' ? 'ko' : 'en'; };
  var listeners = [];

  /* ---------- language ---------- */
  function setLang(l) {
    doc.dataset.lang = l; doc.lang = l;
    try { localStorage.setItem('alc-lang', l); } catch (e) {}
    $$('[data-set-lang]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.setLang === l)); });
    var input = $('#q');
    if (input) input.placeholder = l === 'ko' ? '예: 금요일 배포 괜찮아?' : 'e.g. Which database are we using?';
    listeners.forEach(function (fn) { fn(l); });
  }
  $$('[data-set-lang]').forEach(function (b) { b.addEventListener('click', function () { setLang(b.dataset.setLang); }); });

  /* ---------- copy buttons ---------- */
  $$('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var src = $(btn.dataset.copy);
      if (!src) return;
      var text = src.innerText.trim();
      var done = function () {
        btn.dataset.state = 'done';
        var label = btn.querySelector('[data-label]') || btn;
        var keep = label.innerHTML;
        label.textContent = lang() === 'ko' ? '복사됨' : 'Copied';
        setTimeout(function () { btn.dataset.state = ''; label.innerHTML = keep; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { selectText(src); });
      } else { selectText(src); }
    });
  });
  function selectText(el) {
    var r = document.createRange(); r.selectNodeContents(el);
    var s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }

  /* ---------- the cabinet wall ---------- */
  var wall = $('[data-wall]');
  if (wall) {
    var banks = ['agents.db', 'web.db', 'api.db', 'docs.db', 'default.db', 'infra.db', 'mobile.db', 'research.db', 'billing.db', 'search.db', 'auth.db', 'design.db'];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 81; i++) {
      var d = document.createElement('div');
      d.className = 'drawer';
      d.style.setProperty('--gx', (-(i * 137) % 700) + 'px');
      d.style.setProperty('--gy', (-(i * 61) % 500) + 'px');
      d.innerHTML = '<span class="holder"><span>' + banks[(i * 5) % banks.length] + '</span></span><span class="pull"></span>' +
        (i % 3 === 0 ? '<span class="sticker">' + String(6880 + i).padStart(5, '0') + '</span>' : '');
      frag.appendChild(d);
    }
    wall.appendChild(frag);
  }

  /* ---------- pipeline tabs ---------- */
  var tablist = $('[data-tabs]');
  if (tablist) {
    var tabs = $$('[role="tab"]', tablist);
    var select = function (tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        $('#' + t.getAttribute('aria-controls')).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { select(t); });
      t.addEventListener('keydown', function (e) {
        var n = null;
        if (e.key === 'ArrowRight') n = tabs[(i + 1) % tabs.length];
        if (e.key === 'ArrowLeft') n = tabs[(i - 1 + tabs.length) % tabs.length];
        if (e.key === 'Home') n = tabs[0];
        if (e.key === 'End') n = tabs[tabs.length - 1];
        if (n) { e.preventDefault(); select(n, true); }
      });
    });
  }

  /* ---------- synthetic demo bank ---------- */
  var DAY = 86400000;
  var now = new Date();
  var SESSIONS = [
    { id: 's1', ago: 41, time: [10, 12], ev: [
      [1, 'user', "Let's use SQLite for the database. No Postgres for this project."],
      [2, 'agent', 'OK. node:sqlite, WAL mode, one file per bank.']] },
    { id: 's2', ago: 33, time: [16, 40], ev: [
      [3, 'user', '배포는 금요일 오후에는 하지 말자. 주말 장애 대응이 어렵다.'],
      [4, 'agent', '알겠습니다. 금요일 오후 배포는 막아 두겠습니다.']] },
    { id: 's3', ago: 26, time: [11, 5], ev: [
      [5, 'user', 'The login token expires too fast. Users get kicked out after 10 minutes.'],
      [6, 'agent', 'Raised the access token TTL to 60 minutes. Refresh tokens stay at 14 days.']] },
    { id: 's4', ago: 19, time: [14, 22], ev: [
      [7, 'user', 'Keep diffs small please. One concern per PR.'],
      [8, 'agent', "Understood. I'll split the migration into two PRs."]] },
    { id: 's5', ago: 12, time: [9, 48], ev: [
      [9, 'user', '토큰 만료 시간 다시 30분으로 줄여 줘. 보안팀 요청이야.'],
      [10, 'agent', 'access token TTL 을 30분으로 바꿨습니다. refresh token 은 그대로 14일입니다.']] },
    { id: 's6', ago: 6, time: [15, 30], ev: [
      [11, 'user', 'Benchmark recall at the 8k budget before we change the default.'],
      [12, 'agent', 'At 8k the ledger showed every evidence message for 94.3% of LongMemEval-S questions.']] },
    { id: 's7', ago: 2, time: [10, 2], ev: [
      [13, 'user', 'Why did we drop Postgres again? Someone asked in review.'],
      [14, 'agent', 'You chose SQLite in the kickoff session: one file per bank, no server to run.']] },
    { id: 's8', ago: 0, time: [9, 15], ev: [
      [15, 'user', 'Add Korean particle stripping to the search tokenizer.'],
      [16, 'agent', 'Added. 토큰은 and 토큰을 now both match 토큰.']] }
  ];
  var ITEMS = [
    { id: 1, kind: 'decision', cert: '확정', subject: 'storage', body: 'Use SQLite, no Postgres', src: 1 },
    { id: 2, kind: 'constraint', cert: '확정', subject: 'deploy', body: '금요일 오후 배포 금지', src: 3 },
    { id: 4, kind: 'preference', cert: '추론', subject: 'style', body: 'Prefers small, single-concern PRs', src: 7 },
    { id: 5, kind: 'fact', cert: '확정', subject: 'auth', body: 'access token TTL 30분', src: 9 }
  ];
  var EVENTS = [];
  SESSIONS.forEach(function (s) {
    var t = new Date(now.getTime() - s.ago * DAY); t.setHours(s.time[0], s.time[1], 0, 0);
    s.ts = t;
    s.ev.forEach(function (e) { EVENTS.push({ id: e[0], role: e[1], text: e[2], session: s }); });
  });

  var STOP = ('a an and are as at be but by can did do does for from had has have how i in is it its me my of on or our please ' +
    'so that the their them then there these they this to was we were what when where which who why will with you your again ' +
    'remember mentioned said tell about any some just 뭐 뭐야 어떻게 언제 왜 무엇 우리 그거 이거 다시').split(' ');
  var JOSA = ['에서는', '으로는', '에게서', '에서', '으로', '에게', '한테', '부터', '까지', '처럼', '은', '는', '이', '가', '을', '를', '에', '로', '와', '과', '도', '만', '의'];
  var HANGUL = /[가-힣]/;

  function words(text) { return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []); }
  function stripJosa(w) {
    if (!HANGUL.test(w)) return w;
    for (var i = 0; i < JOSA.length; i++) {
      var j = JOSA[i];
      if (w.length - j.length >= 2 && w.slice(-j.length) === j) return w.slice(0, -j.length);
    }
    return w;
  }
  function stem(w) {
    if (HANGUL.test(w) || w.length < 3) return w;
    return w.replace(/(ing|ed|es|e|s)$/, '') || w;
  }
  function queryTerms(q) {
    var out = [];
    words(q).forEach(function (w) {
      w = stripJosa(w);
      if (w.length < 2 || STOP.indexOf(w) >= 0) return;
      if (out.indexOf(w) < 0) out.push(w);
    });
    return out;
  }
  function matches(term, text) {
    if (HANGUL.test(term)) return text.indexOf(term) >= 0;
    var st = stem(term);
    return words(text).some(function (w) { return stem(w) === st; });
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  var WD = ['일', '월', '화', '수', '목', '금', '토'];
  function day(t) { return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); }
  function stamp(t) { return day(t) + '(' + WD[t.getDay()] + ') ' + pad(t.getHours()) + ':' + pad(t.getMinutes()); }
  function agoKo(n) { return n === 0 ? '오늘' : n + '일 전'; }
  function esc(s) { return s.replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function mark(text, terms) {
    var out = esc(text);
    terms.forEach(function (t) {
      if (HANGUL.test(t)) {
        out = out.split(t).join('\u0001' + t + '\u0002');
      } else {
        out = out.replace(/[\p{L}\p{N}]+/gu, function (w) { return stem(w.toLowerCase()) === stem(t) ? '\u0001' + w + '\u0002' : w; });
      }
    });
    return out.replace(/\u0001/g, '<span class="hit">').replace(/\u0002/g, '</span>');
  }

  var SESSION_BUDGET = 3;

  function recall(q) {
    var terms = queryTerms(q);
    var N = EVENTS.length;
    var df = {};
    terms.forEach(function (t) { df[t] = EVENTS.filter(function (e) { return matches(t, e.text); }).length; });
    var scored = {};
    EVENTS.forEach(function (e) {
      var s = 0, hit = [];
      terms.forEach(function (t) { if (df[t] && matches(t, e.text)) { s += Math.log(1 + N / df[t]); hit.push(t); } });
      if (s > 0) scored[e.id] = s;
    });
    var bySession = SESSIONS.map(function (s) {
      var hits = s.ev.filter(function (e) { return scored[e[0]]; });
      var score = hits.reduce(function (a, e) { return a + scored[e[0]]; }, 0);
      return { s: s, hits: hits, score: score };
    }).filter(function (x) { return x.hits.length; });
    var ranked = bySession.slice().sort(function (a, b) { return b.score - a.score; });
    var shown = ranked.slice(0, SESSION_BUDGET);
    var omitted = ranked.slice(SESSION_BUDGET);
    shown.sort(function (a, b) { return a.s.ts - b.s.ts; });
    var items = ITEMS.filter(function (it) { return terms.some(function (t) { return matches(t, it.subject + ' ' + it.body); }); });
    return { terms: terms, shown: shown, omitted: omitted, total: bySession.length, items: items, scored: scored };
  }

  function render(q, r) {
    var L = [];
    L.push('<span class="h"># 회상: "' + esc(q) + '" (bank=demo, 검색어 ' + esc(r.terms.join(' ')) + ')</span>');
    if (!r.terms.length) {
      L.push('', '<span class="dim">검색할 낱말이 없음 (불용어만 남음).</span>');
      return L.join('\n');
    }
    if (r.items.length) {
      L.push('', '<span class="h">## 상태 항목</span>');
      r.items.forEach(function (it) {
        var src = EVENTS.filter(function (e) { return e.id === it.src; })[0];
        var line = '- #' + it.id + ' [' + it.kind + '·' + it.cert + '] ' + it.subject + ': ' + mark(it.body, r.terms) + ' (출처 ev#' + it.src + '; ' + day(src.session.ts) + ')';
        L.push(it.cert === '추론' ? '<span class="inf">' + line + '</span>' : line);
      });
    }
    if (!r.total) {
      L.push('', '<span class="dim">검색어에 걸린 원문 없음. 다른 낱말로 말한 내용은 여기 없을 수 있다(낱말을 바꿔 context_recall).</span>');
      return L.join('\n');
    }
    L.push('', '<span class="h">## 원문</span> <span class="dim">(세션별·날짜순. ▶ = 검색에 걸린 발화. 펼치기: context_read)</span>');
    r.shown.forEach(function (x) {
      var s = x.s;
      L.push('<span class="h">### ' + stamp(s.ts) + ' · ' + agoKo(s.ago) + ' · 세션 ' + s.id + ' · 일치 ' + x.hits.length + '건</span>');
      var prevUserHit = false;
      s.ev.forEach(function (e) {
        var hit = !!r.scored[e[0]];
        var show = e[1] === 'user' || hit || prevUserHit;
        if (show) L.push((hit ? '<span class="mark">▶</span> ' : '  ') + 'ev#' + e[0] + ' ' + e[1] + ': ' + mark(e[2], r.terms));
        prevUserHit = e[1] === 'user' && hit;
      });
      L.push('');
    });
    if (!r.omitted.length) {
      L.push('검색어에 걸린 묶음 ' + r.total + '개를 모두 표시함. 다른 낱말로 말한 내용은 여기 없을 수 있다(낱말을 바꿔 context_recall).');
    } else {
      L.push('<span class="mark">검색어에 걸린 묶음 ' + r.total + '개 중 ' + r.shown.length + '개만 표시함(예산). 미표시 ' + r.omitted.length + '개: ' +
        r.omitted.map(function (x) { return day(x.s.ts) + '(일치 ' + x.hits.length + ')'; }).join(', ') + '.</span>');
    }
    return L.join('\n');
  }

  var edges = $('[data-edges]');
  var ledger = $('[data-ledger]');
  var hitcount = $('[data-hitcount]');
  var lastQuery = null;

  function drawEdges(r) {
    if (!edges) return;
    var hitIds = r ? r.shown.concat(r.omitted).map(function (x) { return x.s.id; }) : [];
    var shownIds = r ? r.shown.map(function (x) { return x.s.id; }) : [];
    edges.innerHTML = SESSIONS.map(function (s) {
      var cls = 'edge' + (r ? (shownIds.indexOf(s.id) >= 0 ? ' is-hit' : ' is-dim') : '');
      var when = lang() === 'ko' ? agoKo(s.ago) : (s.ago === 0 ? 'today' : s.ago + 'd ago');
      var tag = hitIds.indexOf(s.id) >= 0 && shownIds.indexOf(s.id) < 0 ? (lang() === 'ko' ? '미표시' : 'not shown') : '';
      return '<li class="' + cls + '"><span class="when">' + s.id + ' · ' + when + '</span><span class="gist">' + esc(s.ev[0][2]) + '</span>' +
        '<span class="sticker hit">' + (tag || (lang() === 'ko' ? '일치' : 'match')) + '</span></li>';
    }).join('');
    if (hitcount) {
      if (!r) hitcount.textContent = lang() === 'ko' ? '세션 8개' : '8 sessions';
      else hitcount.textContent = lang() === 'ko' ? ('걸린 세션 ' + r.total + '개') : (r.total + (r.total === 1 ? ' session matched' : ' sessions matched'));
    }
  }

  function run(q) {
    q = (q || '').trim();
    if (!q) return;
    lastQuery = q;
    var r = recall(q);
    drawEdges(r);
    ledger.innerHTML = render(q, r);
  }

  var TRIES = ['Which database are we using?', 'When do login tokens expire?', '금요일 배포 괜찮아?', '토큰 만료 시간', 'Why did we drop Postgres?'];
  var tries = $('[data-tries]');
  if (tries) {
    tries.innerHTML = TRIES.map(function (t) { return '<li><button type="button">' + esc(t) + '</button></li>'; }).join('');
    $$('button', tries).forEach(function (b) {
      b.addEventListener('click', function () { $('#q').value = b.textContent; run(b.textContent); });
    });
  }
  var form = $('[data-query-form]');
  if (form) form.addEventListener('submit', function (e) { e.preventDefault(); run($('#q').value); });
  drawEdges(null);
  listeners.push(function () { if (lastQuery) drawEdges(recall(lastQuery)); else drawEdges(null); });

  /* ---------- item lineage ---------- */
  var LINEAGE = {
    ADD: { id: '#3 · fact · auth', cert: ['inferred', '추론'], body: ['Access token TTL is probably 60 min', '액세스 토큰 TTL 은 아마 60분'], inferred: true,
      see: ['ADD · source ev#6 · the agent read it from its own reply', 'ADD · 출처 ev#6 · 에이전트가 자기 답에서 읽음'], stamp: null },
    CONFIRM: { id: '#3 · fact · auth', cert: ['confirmed', '확정'], body: ['Access token TTL: 60 min', '액세스 토큰 TTL: 60분'],
      see: ['CONFIRM · the user said "yes, 60 minutes"', 'CONFIRM · 사용자가 "응, 60분" 이라고 답함'], stamp: ['Confirmed', '확정'], ok: true },
    UPDATE: { id: '#5 · fact · auth  (prev #3)', cert: ['confirmed', '확정'], body: ['Access token TTL: 30 min', '액세스 토큰 TTL: 30분'],
      see: ['UPDATE · #3 is now superseded, its lineage kept · source ev#9', 'UPDATE · #3 은 superseded, 계보 유지 · 출처 ev#9'], stamp: null },
    LINK: { id: '#5 · fact · auth  (prev #3)', cert: ['confirmed', '확정'], body: ['Access token TTL: 30 min', '액세스 토큰 TTL: 30분'],
      see: ['See also: #6 [constraint] security team owns the TTL · supports', '함께 볼 것: #6 [constraint] TTL 은 보안팀 소관 · supports'], stamp: null },
    REJECT: { id: '#5 · fact · auth  (prev #3)', cert: ['confirmed', '확정'], body: ['Access token TTL: 30 min', '액세스 토큰 TTL: 30분'],
      see: ['REJECT · reason: TTL moved to the API gateway config. The card stays filed.', 'REJECT · 이유: TTL 을 API 게이트웨이 설정으로 옮김. 카드는 그대로 남는다.'], stamp: ['Withdrawn', '기각'] }
  };
  var current = 'ADD';
  function drawLineage() {
    var c = LINEAGE[current], k = lang() === 'ko' ? 1 : 0;
    var box = $('[data-lineage]'); if (!box) return;
    $('[data-l-id]', box).textContent = c.id;
    $('[data-l-cert]', box).textContent = c.cert[k];
    var body = $('[data-l-body]', box);
    body.textContent = c.body[k];
    body.className = 'body' + (c.inferred ? ' inferred' : '');
    $('[data-l-see]', box).textContent = c.see[k];
    var st = $('[data-l-stamp]', box);
    st.className = 'stamp';
    st.textContent = c.stamp ? c.stamp[k] : '';
    if (c.stamp) { void st.offsetWidth; st.className = 'stamp on' + (c.ok ? ' ok' : ''); }
  }
  $$('[data-op]').forEach(function (b) {
    b.addEventListener('click', function () {
      current = b.dataset.op;
      $$('[data-op]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      drawLineage();
    });
  });
  listeners.push(drawLineage);

  setLang(lang());
})();
