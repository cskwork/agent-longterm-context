# agent-longterm-context

> **English summary.** agent-longterm-context is a zero-dependency long-term context store for AI agents (Node 22 `node:sqlite`, MCP stdio server + CLI).
> Instead of re-reading the whole past, it carries forward a *current understanding state* (`C_t = f(C_(t-1), ΔH_t)`) updated by explicit, atomic state operations (`ADD / UPDATE / CONFIRM / REJECT / LINK / BRANCH / MERGE`), keeping user-confirmed instructions separate from agent inferences.
> Raw history is kept append-only for verification and lexical recall (Korean and English), and questions the state failed to answer can be stored as "probes" (failure-first index).
> v0.1 works and is tested, but the research claims behind it (better judgment at the same budget, novelty) are **not yet verified**. All docs are in Korean.

**한 줄 소개**: 과거를 모두 다시 읽지 않고, 대화로 만들어진 "현재 이해 상태"를 명시적 상태 연산으로 다음 세션에 이어 주는 AI 에이전트용 장기 맥락 저장소.

> [!] **현재 상태: v0.1 — 동작하는 구현이 있다. 연구 주장은 미검증이다.** 저장·상태 연산·검색·MCP 서버·CLI 는 구현되어 테스트(40개)를 통과한다. 그러나 이 방식이 실제 LLM·실제 장기 대화에서 판단 품질을 높이는지, 학술적으로 새로운지는 확인되지 않았다. 이 저장소의 실험 수치는 모두 합성 조건의 보고 결과이며 실제 벤치마크가 아니다.

---

## 빠른 설치

필요한 것: **Node.js 22.13 이상**. 외부 npm 패키지 없음(`npm install` 불필요).

### 에이전트에게 맡길 때

에이전트에게 이렇게 말한다.

```
https://github.com/<owner>/agent-longterm-context 를 clone 하고 AGENTS.md 의 설치 절차를 따라 설치해 줘. 뱅크 이름은 my-project.
```

에이전트용 절차(번호 매긴 명령, 확인 방법, 도구 사용 규칙)는 [AGENTS.md](AGENTS.md) 에 있다.

### 직접 설치할 때

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git agent-longterm-context
cd agent-longterm-context
node bin/alc.mjs doctor          # 마지막 줄 "모두 통과"
npm test                         # 선택

# Claude Code 에 등록 (이 프로젝트에서만)
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

Codex·Cursor 등 다른 클라이언트, 범위(scope), 세션 시작 자동 주입 훅은 [docs/clients.md](docs/clients.md).

CLI 만으로도 쓸 수 있다.

```sh
node bin/alc.mjs apply --bank my-project --event-role user --event-text "DB 는 SQLite 로 하자" \
  --ops '[{"op":"ADD","kind":"decision","subject":"저장소","body":"SQLite 를 쓴다","certainty":"confirmed"}]'
node bin/alc.mjs state  --bank my-project --budget 1500
node bin/alc.mjs recall --bank my-project "sqlite를"
```

---

## 해결하려는 문제

- 장기 대화의 기억을 매번 검색해 다시 읽으면(일반 RAG) 질문 시점마다 맥락을 재구성해야 하고, 최신 정정·충돌·조건이 검색 결과에서 빠질 수 있다.
- 기억이 쌓일수록 전체 색인이나 요약을 매번 읽는 것 자체가 다시 컨텍스트를 넘친다.
- 요약·압축은 "무엇을 잃었는지"를 남기지 않는다. 잃은 세부를 나중에 되찾을 단서가 없다.
- 에이전트가 **추론한 의도**와 사용자가 **명시적으로 확정한 지시**가 같은 기억 안에 섞이면, 잘못된 추론이 사실처럼 굳는다(상태 오염).

핵심 연구 질문: **같은 모델, 같은 컨텍스트 예산에서 경험을 통해 판단 품질을 높일 수 있는가?** 토큰 절감은 부수 효과이고, 목표는 새로운 상황에서의 판단 정확도·암묵적 의도 이해·사고 연속성이다. (미검증)

## 개념

### 1. 현재 이해 상태와 상태 연산
`C_t = f(C_(t-1), ΔH_t)`. 쓰기 시점에 상태를 증분 갱신하고, 읽기 시점에는 현재 상태를 먼저 쓴다. 상태 항목은 `constraint / goal / decision / preference / fact / intent / question` 중 하나이고, 결론만이 아니라 조건·기준·미해결 사항을 담는다.

| 연산 | v0.1 동작 |
|---|---|
| `ADD` | 새 항목 |
| `UPDATE` | 새 버전을 만들고 이전 버전은 `superseded` (이력이 이어진다) |
| `CONFIRM` | 추론(`inferred`)을 사용자 확인(`confirmed`)으로 |
| `REJECT` | 항목 기각 또는 분기 폐기, 이유 필수. 지우지 않는다 |
| `LINK` | 항목 간 관계(`causes` `depends_on` `supports` `contradicts` `related`) |
| `BRANCH` / `MERGE` | 대안을 분기에서 검토하고 main 에 합침. 분기 이후 main 이 바뀌었으면 충돌로 거부 |

한 번의 호출에 담긴 연산은 **원자적**으로 적용된다. 하나라도 실패하면 전부 되돌린다. 모든 연산은 궤적(`ops`)으로 남아 과거 시점의 상태(`STATE at`)와 두 시점의 차이(`DIFF`)를 복원할 수 있다. → [docs/context-state-engine.md](docs/context-state-engine.md), [docs/implementation.md](docs/implementation.md)

### 2. 확정과 추론의 구분
모든 항목에 `certainty`(`confirmed` | `inferred`)가 기본값 없이 붙는다. 상태 출력은 확정과 추론을 다른 섹션으로 보여 주고, 추론은 "확인 전이므로 사실로 단정하지 말 것"으로 표시한다.

### 3. 원문 보존과 직접 검색
원문(`events`)은 append-only 로 보존한다(수정·삭제 금지 트리거). `context_recall` 은 상태 항목(과거 버전 포함)·probe·원문을 함께 어휘 검색해 출처 id 와 돌려준다. 한국어 조사가 붙어도 찾는다("토큰은" ↔ "토큰을"). 의미(임베딩) 검색은 아니다.

### 4. 실패 우선 색인 (probe)
상태로 답하지 못했거나 틀렸던 질문을 probe 로 남기고, 답이 실제로 있던 항목·원문을 연결한다. 비슷한 질문이 오면 검색에서 그곳을 가리킨다. 소규모 실험에서 "예상 중요도"보다 나았지만 **직접 원문 어휘 검색보다는 낮았다** — 그래서 v0.1 은 원문 직접 검색을 항상 함께 제공한다. → [docs/failure-first-index.md](docs/failure-first-index.md)

### 5. Memory LOD 와 토큰 예산
필요한 해상도까지만 싣는다: 항목 요약 → 변경 이력 → 원문. 출력은 토큰 예산 안에서 우선순위대로 채우고, 못 실은 것은 "N건 생략"으로 표시한다. **토큰 수는 글자 수 기반 근사**(ASCII 4글자 ≈ 1, 한글 1글자 ≈ 1)이며 실제 토크나이저와 크게 다를 수 있다. → [docs/associative-memory.md](docs/associative-memory.md)

### 6. 범위 원칙
- 일상 대화는 빼고 유의미한 지시·결정·기술 제약만 저장한다.
- 반드시 지켜야 할 제약은 검색에 맡기지 않고 세션 시작 상태에 싣는다(확정 → 제약이 맨 앞).
- 가상 판단(가설)은 실제 사용자 지시와 분리한다(분기 또는 `inferred`).
- 뱅크(`bank`)로 사용자·프로젝트 단위를 격리한다.

## 도구 (MCP · CLI 공통)

| 도구 | 질의 연산자 | 하는 일 |
|---|---|---|
| `context_state` | STATE | 현재(또는 `at` 시점) 이해 상태를 토큰 예산 안에서 |
| `context_apply` | — | 상태 연산 여러 개를 원자 적용, 근거 발언(`event`)을 출처로 연결 |
| `context_log` | — | 원문만 남기기 |
| `context_recall` | FIND | 상태 항목·probe·원문 어휘 검색, 시간 범위, 출처, 예산 |
| `context_history` | PREV / NEXT | 한 항목의 모든 버전·연산·이유·관계·출처 |
| `context_probe` | — | 답하지 못한 질문 등록, 답 위치 연결 |
| `context_diff` | DIFF | 두 시점 사이 상태 차이 |

`CAUSE / EFFECT / ASSOC` 는 관계 저장과 1단계 표시만 있다. 입력 형식은 [AGENTS.md](AGENTS.md) §3, 동작 세부는 [docs/implementation.md](docs/implementation.md).

---

## 비교: 일반 RAG · Hindsight · agent-longterm-context

[Hindsight](https://github.com/vectorize-io/hindsight)는 MIT 라이선스의 공개 에이전트 기억 시스템이다. 아래 Hindsight 항목은 공개 문서 요약을 기준으로 적었으며, 이 저장소가 직접 검증한 것이 아니다. agent-longterm-context 항목은 **v0.1 구현 기준**이다.

| 관점 | 일반 RAG | Hindsight (공개 문서 기준) | agent-longterm-context v0.1 | 관계 |
|---|---|---|---|---|
| 처리 시점 | 읽기 시 재구성 | 쓰기 시 LLM 추출(retain) + 읽기 시 검색(recall) | 쓰기 시 에이전트가 상태 연산을 명시 적용 + 읽기 시 현재 상태 우선, 원문은 보조 조회 | **Hindsight와 겹침**. RAG와는 다름 |
| 저장 단위 | 문서 조각 | 사실·시간·개체·관계, observation(통합된 믿음), mental model | 상태 항목(종류·주제·내용·확정도) + 원문 | 부분 겹침 (observation ↔ 상태) |
| 변경 이력 | 없음(덮어쓰기/추가) | observation에 근거·변경 이력 유지 | 버전 계보(`prev_id`) + 연산 궤적 + 원문 보존, 과거 시점 복원 | **겹침** |
| 갱신 방식 | 해당 없음 | 백그라운드 통합·중복 제거 | 명시적 연산 `ADD/UPDATE/CONFIRM/REJECT/LINK/BRANCH/MERGE`, 원자 적용 | 다름 (연산 단위로 추적·검증하려는 설계) |
| 추론된 의도 vs 확정 지시 | 구분 없음 | 공개 요약에서 확인하지 못함 | `certainty` 필수, `CONFIRM`/`REJECT` 로 전환 | 차별점 후보 |
| 압축 손실 대비 | 없음 | 공개 요약에서 확인하지 못함 | probe(답하지 못한 질문 → 답 위치), 자동 생성은 없음 | 차별점 후보 (실험상 직접 검색보다 낮음) |
| 검색 | 의미 검색 | 의미·BM25·그래프·시간 4경로 병렬 → 순위 결합 → cross-encoder 재정렬 | 어휘 검색만(FTS5 trigram + LIKE, 한국어 조사 처리), 시간 범위 | **Hindsight가 훨씬 성숙함** |
| 적재량 조절 | top-k | 토큰 예산으로 자름 | 근사 토큰 예산 + 해상도 단계(항목 → 이력 → 원문) | 목적 겹침, 방식 다름 |
| 추론 루프 | 없음 | reflect: 기억 뱅크 대상 에이전트 루프, 인용 ID | 없음 (질의 연산자 일부를 개별 도구로) | 다름 |
| 격리 | 인덱스 단위 | 뱅크 단위 | 뱅크 단위(파일 하나) | 겹침 |
| 저장소 | 벡터 DB | PostgreSQL + pgvector, MCP 엔드포인트 | SQLite(`node:sqlite`), MCP stdio, 외부 의존성 0 | 다름 (규모 목표가 다름) |
| 공개 성능 | 다양 | LongMemEval-S 94.6% (자체 발표, 공개 페이지 기준)* | **없음** (합성 시뮬레이션만) | 비교 불가 상태 |

\* Hindsight 기술 보고서(arXiv 2512.12818)는 답변 모델에 따라 LongMemEval 83.6%~91.4%를 보고한다. 공개 페이지의 94.6% 와 차이가 있다. 수치는 버전·답변 모델에 따라 다르므로 비교할 때는 같은 답변 모델로 직접 재실행한다.

### Hindsight와 함께 쓰는 길

이 저장소는 Hindsight를 대체하려는 것이 아니다. 두 가지 길을 열어 둔다.

1. **얹기**: Hindsight를 저장·검색 계층으로 두고, 그 위에 상태 연산 계층(확정/추론 구분, `REJECT`·`BRANCH` 기록)과 probe 를 추가 메타데이터로 얹는다. 원문 보조 조회는 Hindsight recall 이 맡는다.
2. **기준선**: LongMemEval-S 에서 Hindsight 를 기준선으로 두고 같은 답변 모델·같은 기억 토큰 예산으로 비교한다.

두 길 모두 아직 시도하지 않았다.

---

## 현재 상태

| 구분 | 내용 |
|---|---|
| 구현 (v0.1) | SQLite 저장 계층(원문·항목·연산·관계·분기·probe), 상태 연산 7종 원자 적용, 확정/추론 구분, 과거 시점 상태·차이, 한국어·영어 어휘 검색, 근사 토큰 예산, MCP stdio 서버(SDK 없이), CLI, 설치 점검 |
| 검증된 것 | 테스트 40개 통과(연산 의미, 원자성, 한국어·영어 검색, 예산 자르기, probe, MCP 왕복, 잘못된 입력). Claude Code(`claude -p`)가 MCP 로 결정·제약을 저장하고 상태를 불러온 시험 1회, SessionStart 훅 주입 시험 1회 |
| 확정 원칙 | 과거 전체 재적재보다 현재 이해 상태와 최종 의도의 지속이 중요하다. 과거 기록은 검증·복원 수단이다. 목표는 토큰 절감이 아니라 같은 모델·예산에서의 판단 품질이다 |
| 보고된 결과 | 소규모 합성 실험 3건 (→ [docs/experiments.md](docs/experiments.md)). 독립 재실행하지 않음. v0.1 로 측정한 수치 없음 |
| 미검증 가설 | 실제 LLM·실제 장기 대화에서의 판단 정확도, 지연, 비용, 학술적 신규성 |
| v0.1 에서 뺀 것 | 의미 검색, 자동 추출, 압축·검사 질문 자동 생성, 기억 집합·시냅스·Inertia, 여러 단계 CAUSE/EFFECT, 연산자 DSL, 중첩 분기, 원문 삭제 정책 (→ [docs/implementation.md §9](docs/implementation.md#9-v01-에서-뺀-것)) |

## 로드맵

1. **LongMemEval-S 평가**: 전체 점수와 질문 유형별 점수(단일 세션 사실, 다중 세션 종합, 시간 추론, 지식 갱신, 답변 보류 등)를 따로 낸다. 특히 지식 갱신·시간 추론에서 상태 연산이 도움이 되는지 본다. 대화에서 상태 연산을 뽑는 단계(에이전트 또는 별도 추출기)의 오류도 함께 기록한다.
2. **기준선 비교**: 같은 답변 모델, 같은 기억 토큰 예산(실제 토크나이저로 측정)에서
   - 전체 원문(상한), 일반 RAG, 시간 인식 RAG, 단순 상태 요약
   - Hindsight (기준선)
   - 상태 단독, 상태 + 원문 직접 검색(v0.1), 상태 + Hindsight recall
3. **추가 측정**: 조건·정정·충돌 반영, 근거 추적 가능성, 상태 갱신 누락·오류율, 총 토큰, p50/p95 지연.
4. **실패 우선 색인 재검증**: probe + 직접 검색 결합이 직접 검색 단독보다 나은지, 원시 응답 교차표로 확인한다.
5. **기능 후보**(평가에서 필요성이 확인되면): 의미 검색 경로, 여러 단계 관계 추적(CAUSE/EFFECT), 연산자 조합 질의, 시점 복원 색인, 원문 보존 기한·삭제, 중첩 분기.

모든 결과는 실패·불리한 수치를 포함해 그대로 공개한다.

## 문서

- [AGENTS.md](AGENTS.md) — 에이전트용 설치 절차·도구 규칙
- [docs/clients.md](docs/clients.md) — Claude Code·Codex·Cursor 연결, SessionStart 훅
- [docs/implementation.md](docs/implementation.md) — v0.1 구현 사양(데이터 모델, 연산 의미, 검색, 예산, MCP)
- [docs/context-state-engine.md](docs/context-state-engine.md) — 맥락 상태 엔진 설계
- [docs/failure-first-index.md](docs/failure-first-index.md) — 실패 우선 색인
- [docs/associative-memory.md](docs/associative-memory.md) — 연상 기억·LOD·질의 연산자
- [docs/experiments.md](docs/experiments.md) — 보고된 실험 결과와 한계
- [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) — Claude Code skill (선택)

## 표기 규칙

설계 문서는 내용을 네 가지로 구분해 적는다.

- **확정 원칙**: 연구 방향으로 정한 것
- **설계 후보**: 검토 중인 설계, 바뀔 수 있음
- **보고된 결과**: 실험 보고서에 적힌 수치 (재실행 여부 함께 표시)
- **미검증 가설**: 아직 근거가 없는 기대

## 라이선스

MIT — [LICENSE](LICENSE). Copyright (c) 2026 kimseungdae
