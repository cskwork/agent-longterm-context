# v0.1 구현 사양

> 이 문서는 v0.1 코드가 **실제로 하는 일**을 적는다. 연구 주장(판단 품질 향상, 신규성)은 여기서 다루지 않으며 여전히 미검증이다. 설계 배경은 [context-state-engine.md](context-state-engine.md).

## 1. 구성

| 파일 | 역할 |
|---|---|
| `src/store.mjs` | 저장 계층(SQLite), 상태 연산, 상태·시점 복원·차이·이력·검색·probe |
| `src/search.mjs` | 검색어 분해, 한국어 조사 떼기, LIKE/FTS 질의 조각 |
| `src/tokens.mjs` | 근사 토큰 계산과 예산 안 출력 조립 |
| `src/schema.mjs` | 도구 입력 JSON Schema 검증기(작은 부분집합) |
| `src/tools.mjs` | 도구 7개 정의·검증·출력(MCP 와 CLI 공용) |
| `src/mcp.mjs` | MCP stdio 서버 |
| `src/doctor.mjs` | 설치 점검 |
| `bin/alc.mjs` | CLI |

외부 의존성 없음. `node:sqlite`(DatabaseSync)는 Node 22.13 이상에서 플래그 없이 동작한다. Node 22 는 이 모듈을 불러올 때 `ExperimentalWarning` 을 내는데, `src/sqlite.mjs` 가 **SQLite 실험 기능 경고 한 종류만** 걸러 MCP stdout·훅 출력이 깨끗하게 유지되게 한다(다른 경고는 그대로 나간다). `--no-warnings` 를 쓰지 않은 이유: 모든 경고를 끄고, `#!/usr/bin/env node` 줄에 인자를 넣는 방법이 운영체제마다 다르기 때문.

## 2. 데이터 모델

저장 위치 `ALC_HOME/banks/<bank>.db` (WAL 모드, `busy_timeout` 5초, 외래 키 켬). 스키마 버전은 `PRAGMA user_version`(현재 1). 모르는 버전이면 열지 않고 오류.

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

의미(임베딩) 검색이 아니라 **어휘 검색**이다.

1. 질의를 공백·문장부호·기호로 나누고 소문자로 바꾼다(최대 12개).
2. 한글로 끝나는 낱말은 흔한 조사(은/는/이/가/을/를/에서/으로 …)를 뗀다. 남는 글자가 2자 미만이면 떼지 않는다. 뗀 결과는 원래 낱말의 부분 문자열이므로 찾는 범위가 넓어질 뿐 좁아지지 않는다.
3. 후보 모으기: 3글자 이상 검색어는 FTS5 `trigram` 색인, 2글자 이하는 `LIKE '%…%'`. (trigram 은 3글자 미만 질의에 결과를 내지 않고, `unicode61` 은 낱말 단위라 "토큰은" 안의 "토큰"을 못 찾는다 — 이 PC 에서 확인.) 검색어당 후보 상한 1000.
4. 점수 = 포함한 검색어 수. 같은 점수면 항목은 `active` → 확정 → 최신 순, 원문·probe 는 최신 순.
5. `since`/`until` 은 항목 `created_at`, 원문 `ts`, probe `created_at` 에 적용.
6. `status: all`(기본)은 대체·기각된 과거 버전도 돌려주고 현재 버전 id 를 함께 표시한다. 실험 C(현재 상태만으로는 과거 질문에 못 답함)를 반영한 선택.

알려진 한계: 동의어·다른 표현은 못 찾는다. 조사 목록은 일부다. 대소문자 무시는 ASCII 와 SQLite 가 접는 범위까지.

## 6. 토큰 예산과 Memory LOD

- **근사다.** ASCII 4글자 ≈ 1토큰, 그 밖의 글자(한글 등) 1글자 ≈ 1토큰. 실제 모델 토크나이저와 크게(±50% 이상) 다를 수 있다.
- 출력은 섹션별 몫을 두고 우선순위 순으로 줄을 채운다. 앞 섹션이 남긴 몫은 뒤로 넘어간다. 못 실은 줄은 `(예산 … 초과로 생략: 섹션 N건 …)` 으로 **표시**한다.
- 상태 항목 본문은 280자까지 보여 주고 넘으면 `(전문: context_history <id>)` 를 붙인다.
- `context_recall` 의 `depth`: `items`(항목 요약) < `history`(+계보) < `raw`(+원문 발췌, 기본). 원문 섹션에 몫을 따로 둔 이유: 실험 A 에서 직접 원문 검색이 가장 높았다.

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

## 9. v0.1 에서 뺀 것

- 의미(임베딩) 검색, 재정렬, 자동 추출(대화에서 연산을 자동으로 뽑는 LLM 단계)
- 압축·검사 질문 자동 생성(실패 우선 색인의 자동 절차). v0.1 의 probe 는 에이전트가 직접 등록한다
- 기억 집합·공간 좌표, Memory Inertia, 외부 시냅스(강화·억제), 활성화 확산
- 여러 단계 CAUSE/EFFECT 추적, 연산자 DSL
- 중첩 분기, 분기 한정 기각
- Markdown 내보내기, 뱅크 간 복사·병합, 원문 보존 기한·삭제(개인정보 삭제 요청 대응 포함)
- 정확한 토크나이저
