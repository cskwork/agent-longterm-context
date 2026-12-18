# 구현 사양 (v0.2)

> 이 문서는 지금 코드가 **실제로 하는 일**을 적는다. 연구 주장(판단 품질 향상, 신규성)은 여기서 다루지 않으며 여전히 미검증이다. 설계 배경은 [context-state-engine.md](context-state-engine.md).

## 1. 구성

| 파일 | 역할 |
|---|---|
| `src/store.mjs` | 저장 계층(SQLite), 상태 연산, 상태·시점 복원·차이·이력·검색·probe |
| `src/search.mjs` | 검색어 분해(불용어·조사), LIKE/FTS 질의 조각, 순위 합치기(RRF) |
| `src/ledger.mjs` | 회상 결과의 원문을 세션별·날짜순으로 보여 주는 사용자 원장 |
| `src/clock.mjs` | 표시 시간대(`ALC_TZ`). 저장 시각은 UTC, 출력의 날짜·시각만 이 시간대로 |
| `src/tokens.mjs` | 근사 토큰 계산과 예산 안 출력 조립 |
| `src/schema.mjs` | 도구 입력 JSON Schema 검증기(작은 부분집합) |
| `src/tools.mjs` | 도구 8개 정의·검증·출력(MCP 와 CLI 공용) |
| `src/mcp.mjs` | MCP stdio 서버 |
| `src/doctor.mjs` | 설치 점검 |
| `bin/alc.mjs` | CLI (`auto-recall` 훅 명령 포함) |

외부 의존성 없음. `node:sqlite`(DatabaseSync)는 Node 22.13 이상에서 플래그 없이 동작한다. Node 22 는 이 모듈을 불러올 때 `ExperimentalWarning` 을 내는데, `src/sqlite.mjs` 가 **SQLite 실험 기능 경고 한 종류만** 걸러 MCP stdout·훅 출력이 깨끗하게 유지되게 한다(다른 경고는 그대로 나간다). `--no-warnings` 를 쓰지 않은 이유: 모든 경고를 끄고, `#!/usr/bin/env node` 줄에 인자를 넣는 방법이 운영체제마다 다르기 때문.

## 2. 데이터 모델

저장 위치 `ALC_HOME/banks/<bank>.db` (WAL 모드, `busy_timeout` 5초, 외래 키 켬). 스키마 버전은 `PRAGMA user_version`(현재 4)이다. 기존 뱅크(스키마 1~3)는 처음 열 때 기존 원문을 읽어 패시지와 발화별 등장 위치·식별자 색인을 새 표(`passages_next` 등)에 만든다. 원문 1,000건마다 커밋하고 진행 위치를 `schema_upgrade` 표에 남기므로, 프로세스가 끊겨도 다음에 연 프로세스가 이어 간다. 마지막 덩어리를 넣는 트랜잭션에서 옛 색인을 지우고 새 표 이름을 바꾼 뒤 `user_version` 을 4로 올린다. 훅(auto-recall 약 4초, import-transcript 20초, `ALC_UPGRADE_MS` 로 바꿈)은 그 시간만 갱신하고, 끝나지 않았으면 회상 대신 안내 한 줄을 붙인다. 갱신 중에 들어온 원문은 갱신이 이어서 색인한다. 다른 명령(CLI, MCP 서버)은 끝까지 갱신한다. 갱신 전 뱅크를 백업하고, 갱신 후에는 모든 MCP·훅에서 같은 버전을 사용한다.

| 표 | 내용 | 불변성 |
|---|---|---|
| `events` | 원문 로그: `ts` `role`(user/agent/tool/system/note) `session` `text` | 수정·삭제 금지 트리거 |
| `items` | 상태 항목: `kind` `subject` `body` `certainty` `status` `branch` `prev_id` `created_at` `updated_at` `created_op` | 내용(`kind/subject/body`)은 바뀌지 않는다. 바뀌는 것은 `status`·`certainty` 뿐 |
| `ops` | 모든 상태 연산 = 궤적: `batch`(한 호출) `op` `item_id` `from_item_id` `branch` `reason` `detail` | 수정·삭제 금지 트리거 |
| `op_sources` | 연산 ↔ 출처 원문 | |
| `item_changes` | 항목의 `status`·`certainty` 변화(이전 값·새 값·시각·연산) | |
| `links` | 항목 간 관계(`causes` `depends_on` `supports` `contradicts` `related`), 같은 (from,to,rel) 중복 금지 | |
| `branches` | 분기: `open` / `merged` / `abandoned` | |
| `probes`, `probe_targets` | 실패 질문, 답이 있던 항목·원문 | |
| `*_fts` | FTS5 trigram 색인(항목·원문·probe) | 원본과 같은 트랜잭션에서 넣는다 |
| `events_words` | 원문 낱말 색인: FTS5 `porter unicode61`(영어 어간, 발음 부호 제거). bm25 순위에 쓴다 | 같음 |
| `events_session` | `events(session, id)` 색인: 한 세션의 발화를 순서대로 읽는다 | |

항목 출처 = 그 항목을 만든 연산의 출처 + 그 항목을 대상으로 한 연산(예: CONFIRM)의 출처.

## 3. 상태 연산

`context_apply` 한 번 = SQLite 트랜잭션 하나(`BEGIN IMMEDIATE`). 연산 하나라도 실패하면 같은 호출의 앞 연산과 `event` 원문까지 모두 되돌린다. 오류 메시지는 `ops[i] OP: 이유 (이 호출의 연산은 하나도 반영되지 않음)`.

| 연산 | 조건 | 결과 |
|---|---|---|
| `ADD` | 분기가 열려 있음 | 새 항목(`active`) |
| `UPDATE` | 대상이 `active`, 바꿀 내용 1개 이상, `certainty` 명시 | 새 행(`prev_id`=대상). 같은 분기면 대상 → `superseded`. main 항목을 분기 이름과 함께 UPDATE 하면 대상은 main 에 그대로 두고 분기 시야에서만 가린다. 같은 분기에서 같은 main 항목을 두 번 대체하면 충돌 |
| `CONFIRM` | 대상이 `active` 이고 `inferred` | `certainty` → `confirmed` |
| `REJECT` | `reason` 필수, `id` 와 `branch` 중 하나 | 항목 → `rejected`, 또는 분기 → `abandoned` + 분기 활성 항목 → `rejected` |
| `LINK` | 두 항목 존재, 자기 자신 아님, 중복 아님 | 관계 추가. 특정 버전을 가리킨다(UPDATE 로 따라가지 않는다. 이력에서는 계보 전체의 관계를 보여 준다) |
| `BRANCH` | 이름이 새것 | main 에서 분기 |
| `MERGE` | 분기가 열려 있음 | 분기 활성 항목마다 main 에 새 행(`prev_id`=분기 항목). 분기 항목이 대체하던 main 조상은 `superseded`, 분기 항목은 `merged`. 그 main 조상이 이미 `active` 가 아니면(분기 뒤 main 에서 바뀜) **충돌로 전체 거부** |

판단한 것:
- **`certainty` 를 기본값 없이 필수로 했다.** 기본값을 두면 에이전트가 생각 없이 넘긴 값이 사실(confirmed)로 굳거나, 반대로 확정 지시가 추론으로 묻힌다.
- **`REJECT` 에 이유를 필수로 했다.** 기각 이력은 나중에 "왜 안 하기로 했나"의 유일한 근거다.
- **대체된 항목은 다시 바꿀 수 없고**, 오류가 현재 버전 id 를 알려 준다(조용히 최신 버전으로 넘기지 않는다).
- **분기는 main 에서만** 만든다(중첩 분기 없음). 분기 안 REJECT 도 전역으로 적용된다(분기 한정 기각 없음).

## 4. 상태 시야와 시점 복원

- `state(branch)`: main 의 `active` 항목 + (분기면) 분기 `active` 항목. 분기 항목의 조상 사슬에 있는 main 항목은 뺀다.
- `state(at)`: `created_at <= at` 인 항목에 `item_changes` 중 `ts <= at` 인 변화를 순서대로 다시 적용해 그 시점의 `status`·`certainty` 를 만든다. 분기는 그 시점에 열려 있던 것만.
- `diff(from, to)`: 두 시점 시야를 비교해 추가(이전 버전 id 표시) · 빠짐(지금 상태) · 확정도 변화.
- 출력 순서: 확정 → 미해결 질문(`question`) → 추론 → 열린 분기 → 답 못 찾은 probe. 같은 묶음 안에서는 `constraint → goal → decision → preference → fact → intent`, 최신 먼저.
- v0.1 의 시점 복원은 항목 전체를 읽는다(항목 수에 비례). 큰 뱅크용 색인·스냅샷은 로드맵.

## 5. 검색 (`context_recall`, FIND)

의미(임베딩) 검색이 아니라 **어휘 검색**이다. 질문 문장을 그대로 넣어도 된다.

### 5.1 검색어

1. 질의를 글자·숫자 묶음으로 나누고 소문자로 바꾼다. 개수 제한은 없다.
2. 불용어(the, did, how 같은 영어 기능어와 "remember", "mentioned" 같은 질문 투의 낱말)와 한 글자 낱말을 뺀다. 남는 낱말이 없으면 결과 없음.
3. 한글로 끝나는 낱말은 흔한 조사(은/는/이/가/을/를/에서/으로 …)를 뗀다. 남는 글자가 2자 미만이면 떼지 않는다.

### 5.2 상태 항목·probe

후보는 trigram 색인(3글자 이상)과 `LIKE`(2글자 이하)로 모으고, 점수는 포함한 검색어 수다. 같은 점수면 항목은 `active` → 확정 → 최신 순. `status: all`(기본)은 대체·기각된 과거 버전도 돌려주고 현재 버전 id 를 함께 표시한다.

### 5.3 원문 순위

원문은 두 순위를 만들어 RRF(K=60)로 합친다.

| 순위 | 만드는 법 | 잡아내는 것 |
|---|---|---|
| bm25 | `events_words` 에 검색어를 OR 로 물어 `bm25()` 순 | 드문 낱말, 낱말 빈도, 글 길이. 영어는 어간이 같으면 일치(cuisine = cuisines) |
| 가중 커버리지 | 후보마다 포함한 검색어의 `ln(1 + 전체 원문 수 / 그 낱말이 든 원문 수)` 합 | 검색어를 여러 개, 특히 드문 것을 함께 포함한 글 |

- 한글 낱말은 낱말 색인으로 못 찾으므로(조사가 붙는다) trigram/`LIKE` 로 후보를 모은다. 이런 후보는 bm25 목록에 없으니 목록 뒤에 커버리지 순으로 잇는다(한글 질의가 순위 하나를 통째로 잃지 않게).
- 동점은 커버리지 가중치로 가른다. `since`/`until` 은 원문 `ts` 에 적용한다.
- 저장할 때 LLM·임베딩 호출이 없다. 색인은 원문과 같은 트랜잭션에서 SQLite 가 만든다.

`queries`(낱말 묶음, 최대 6개)를 주면 `query` 와 묶음마다 위 순위를 따로 만들고, 그 목록들을 다시 RRF 로 합쳐 상위 200건을 쓴다. 묶음을 한 질의로 이어 붙이지 않는 이유는 흔한 낱말이 많은 묶음이 드문 낱말 하나짜리 묶음을 밀어내기 때문이다. 어떤 낱말로 바꿀지는 호출자(에이전트)가 정한다. 규칙으로 넓히는 방법(1차 결과의 공통 주제어로 재검색)은 LongMemEval-S 에서 근거 완전성을 올리지 못했다([#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)). `skip_sessions` 의 세션은 순위에서 빼고 그 자리를 다음 후보로 채운다(후보를 500건까지 본다).

상대 시간 표현("two weeks ago")으로 검색 구간을 좁히는 기능은 넣었다가 뺐다. LongMemEval-S 에서 구간 표현이 있는 21문항의 정답 세션 48개 중 구간 안에 있던 것은 20개뿐이어서 오히려 정답을 걸러냈다.

### 5.4 사용자 원장 (원문을 보여 주는 방식)

검색에 걸린 원문을 한 건씩 발췌해 보여 주면 증거가 잘린다. 이전 방식으로 LongMemEval-S 를 돌렸을 때 오답 74개 중 45개가 "정답 발화가 화면에 없었음"이었다. 그래서 세션 단위로 보여 준다.

1. 순위 상위 200건을 세션별로 묶는다. 세션 순서는 그 세션의 첫 일치 순위다.
2. 걸린 세션마다 **사용자 발화는 전부** 싣는다(한 건 600자까지). 사용자가 직접 한 말이 가장 믿을 근거이고 분량은 작다(같은 데이터에서 정답 발화의 94% 가 사용자 발화, 글자 수로는 전체의 13%).
3. 사용자 외 발화는 **검색에 걸린 것만** 싣는다. 모든 세션의 검색 결과에서 사용자 외 최상위 발화 하나가 전체 상위권에 들면 공백을 정리한 전문을 상한까지 싣는다. 공백 정리 후 길이가 해당 구간 길이에 정해진 배수를 곱한 값 이하인 짧은 답도 잘림 표시 없이 전문을 싣는다. 나머지는 검색어가 가장 많이 모인 대목만 싣고, 대목 길이는 전체 순위 3위 안 1,500자, 10위 안 600자, 그 밖 300자다. 세션당 2건까지 싣되 순위 10위 안은 제한 없이 싣는다. 전문에도 같은 예산 규칙을 적용하므로, 축소 후에도 예산에 못 들어가는 세션은 생략한다.
4. 세션을 **날짜순**으로 놓고 머리줄에 날짜·요일과 "기준 시각으로부터 N일 전"을 적는다. 날짜 계산을 모델에게 맡기지 않는다.
5. 세션 하나가 예산의 40% 를 넘으면 걸린 발화와 그 앞뒤 사용자 발화만 싣는다(긴 세션이 통째로 빠지지 않게).
6. 잘린 발화는 `[N자 중 일부]` 로 전체 길이를 적는다. 예산에 못 실은 세션은 끝에 날짜와 일치 수를 적는다. 무엇이 빠졌는지 알아야 모델이 더 찾는다.

줄 형식: `▶ ev#12 user: …`(검색에 걸린 발화), `- ev#13 user: …`(같은 세션의 다른 사용자 발화). 세션이 없는 원문은 머리줄 없이 한 줄로 나오고 날짜가 줄 안에 붙는다.

기준 시각은 보통 현재 시각이다. 환경 변수 `ALC_NOW`(ISO 시각)로 고정할 수 있다(과거 대화 재생·평가용).

날짜·요일·"N일 전"은 표시 시간대의 달력으로 계산한다. 표시 시간대는 `ALC_TZ`(IANA 이름) > 시스템 시간대다. 저장 시각은 언제나 UTC 이고, `since`·`until`·`at` 입력도 ISO 시각으로 읽는다(날짜만 주면 UTC 자정). 벤치마크는 데이터셋 날짜와 맞추려고 `ALC_TZ=UTC` 로 고정한다.

### 5.5 펼쳐 보기와 자동 회상

- `context_read(ids, around?, budget?)`: 원문 id 로 전문과 같은 세션의 앞뒤 발화를 읽는다. 원장에서 잘린 대목을 펼칠 때 쓴다.
- 앞뒤 공백을 제거한 본문이 `<task-notification>`으로 시작하면 기계 프롬프트다. 자동 회상은 저장·출력 없이 성공 종료하고, 이미 저장된 사건은 검색 순위와 원장에서 제외한다. 원문은 보존하며 `context_read`로 직접 읽을 수 있다.
- `alc auto-recall`: 사용자가 보낸 문장 그대로 검색해 원장을 출력한다(Claude Code `UserPromptSubmit` 훅). 모델이 검색을 잊거나 검색어를 잘못 고르는 일을 막는다. `--log` 는 그 문장을 원문으로 남기고 훅이 알려 준 `session_id` 를 세션으로 쓴다. 설정은 [clients.md](clients.md).

알려진 한계: 동의어·다른 표현은 못 찾는다(질문은 "siblings", 기록은 "my brother"). LongMemEval-S 470문항 중 6문항이 이 이유로 정답 세션이 검색에 전혀 걸리지 않았다. 조사 목록은 일부다. 대소문자 무시는 ASCII 와 SQLite 가 접는 범위까지.

## 6. 토큰 예산과 Memory LOD

- **근사다.** ASCII 4글자 ≈ 1토큰, 그 밖의 글자(한글 등) 1글자 ≈ 1토큰. 실제 모델 토크나이저와 크게 다를 수 있다. LongMemEval(영어 대화)을 Claude 5 모델로 돌렸을 때 실제 입력 토큰은 이 추정의 약 1.4배였다.
- 출력은 섹션별 몫을 두고 우선순위 순으로 줄을 채운다. 몫은 내용이 있는 섹션끼리만 나누고, 앞 섹션이 남긴 몫은 뒤로 넘어간다. 못 실은 줄은 `(예산 … 초과로 생략: 섹션 N건 …)` 으로 **표시**한다.
- 상태 항목 본문은 280자까지 보여 주고 넘으면 `(전문: context_history <id>)` 를 붙인다.
- `context_recall` 의 `depth`: `items`(항목 요약) < `history`(+계보) < `raw`(+원문, 기본). 원문(원장)은 상태 항목 쪽이 쓰고 남은 예산을 모두 받는다. 상태 항목 쪽은 많아도 예산의 절반까지만 쓴다.

## 7. 질의 연산자 구현 현황

| 연산자 | v0.1 | 어디서 |
|---|---|---|
| `FIND` | 구현 (어휘 검색) | `context_recall` |
| `PREV` / `NEXT` | 구현 (버전 계보) | `context_history` |
| `STATE` | 구현 (현재·과거 시점) | `context_state` (`at`) |
| `DIFF` | 구현 (두 시점) | `context_diff` |
| `CAUSE` / `EFFECT` | 부분: 관계 저장과 1단계 표시만. 여러 단계 추적 없음 | `LINK`, `context_history` |
| `ASSOC` | 부분: `related` 관계 1단계 표시만. 자동 연상 없음 | 같음 |
| 연산자 조합 질의(DSL) | 없음 | 로드맵 |

## 8. MCP 서버

- stdio, 한 줄에 JSON-RPC 2.0 메시지 하나. stdout 에는 메시지만, 진단은 stderr.
- `initialize`: 요청한 `protocolVersion` 이 `2025-06-18` / `2025-03-26` / `2024-11-05` 중 하나면 그대로, 아니면 `2025-06-18` 을 제시. `capabilities.tools.listChanged = false`. `instructions` 에 사용 규칙 요약.
- `notifications/initialized`, `ping`, `tools/list`, `tools/call`. 초기화 전 `tools/*` 는 `-32002`.
- 오류 구분
  - JSON-RPC 오류: 해석 불가 `-32700`, 잘못된 요청·일괄(batch) 요청 `-32600`, 없는 메서드 `-32601`, 잘못된 params·없는 도구 `-32602`.
  - 도구 실행 오류(`result.isError: true`): 입력 스키마 위반, 없는 항목, 상태 충돌, 내부 오류. **입력 검증 실패를 isError 로 돌려주는 것은 판단이다** — 모델이 오류 문구를 읽고 스스로 고칠 수 있게 하려는 것.
- 도구 입력은 JSON Schema 로 선언하고 서버에서 같은 스키마로 검증한다(지원 키워드: type, enum, const, required, properties, additionalProperties, items, minLength, maxLength, pattern, minimum, maximum, minItems, maxItems, oneOf).
- 동시 접근: 한 뱅크를 MCP 서버와 CLI(훅)가 함께 열 수 있다(WAL + busy_timeout). 여러 쓰기 프로세스의 대량 동시성은 시험하지 않았다.

## 9. 넣지 않은 것

- 의미(임베딩) 검색, 재정렬 모델, 자동 추출(대화에서 연산을 자동으로 뽑는 LLM 단계)
- 압축·검사 질문 자동 생성(실패 우선 색인의 자동 절차). probe 는 에이전트가 직접 등록한다
- 기억 집합·공간 좌표, Memory Inertia, 외부 시냅스(강화·억제), 활성화 확산
- 여러 단계 CAUSE/EFFECT 추적, 연산자 DSL
- 중첩 분기, 분기 한정 기각
- Markdown 내보내기, 뱅크 간 복사·병합, 원문 보존 기한·삭제(개인정보 삭제 요청 대응 포함)
- 정확한 토크나이저
