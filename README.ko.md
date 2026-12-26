# agent-longterm-context

**0.9.1** 100·120 같은 작은 `context_state` 예산도 예산 안의 짧은 상태를 돌려준다 · [0.9.0: OpenCode 2 수집, 보관, 백업 검증과 Herdr 지표](docs/maintenance.md)

[English README](README.md) · [변경 기록](CHANGELOG.md)

**SQLite 파일 하나로 된 AI 에이전트용 장기 기억. 저장할 때 LLM 호출 없음, 임베딩 없음, 서버 없음, 외부 의존성 0.**

[LongMemEval-S](https://github.com/xiaowu0162/LongMemEval) 500문항 전체에서 Claude Haiku 5.5 가 이 기억으로 **92.6%** 를 맞혔고, 답변 비용은 **문항당 $0.0065** 였다. 같은 모델에 대화 전체를 프롬프트로 넣으면 50문항 표본에서 92.0%, 문항당 $0.25 였다.

Node 22 내장 `node:sqlite` 위에서 MCP 서버(stdio)나 CLI 로 돈다. 원문은 덧붙이기만 하는 방식으로 보존하고 어휘로 검색한다. 그 위에 "현재 이해 상태"를 두고 명시적인 원자 연산(`ADD / UPDATE / CONFIRM / REJECT / LINK / BRANCH / MERGE`)으로 갱신하며, 사용자가 확정한 지시와 에이전트가 추론한 것을 따로 둔다.

> **0.8.5 변경 사항.** Node만으로 공개 평가를 재현할 수 있습니다. 실제 개발 이슈 80건, LongMemEval-S, 결정 출처, 두 모델의 답을 문항별로 확인합니다. [실측 결과](bench/portable/RESULTS.md) · [오프라인 평가 묶음](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.5/portable-eval-v0.8.5.zip)

> **0.8.4 변경 사항.** 대화에서 자동 저장한 결정에 실제 사용자 발화의 원문 ID를 연결합니다. 같은 제목의 결정에서 에이전트가 올바른 점검 명령과 승인 날짜를 복원한 결과는 0/12에서 12/12로 올랐습니다. [평가 결과](bench/decision-sources/README.md)

> **0.8.3 변경 사항.** ID로 원문을 다시 읽으면 들여쓰기·탭·연속 공백을 보존합니다. 모델이 복원한 파일이 기대대로 동작한 경우는 12개 중 3개에서 11개로 늘었습니다. 첫 검색부터 질문과 관련 검색어를 함께 보냅니다. 후속 요청에서는 파일명·식별자가 맞는 항목을 우선해 본문을 최대 3개 표시합니다. [비교 평가](bench/coding-values/README.md)

> **0.8.1 변경 사항.** 드문 검색어와 제목 일치에 가중치를 주어 프로젝트의 결정을 찾기 쉬워졌습니다. 앞선 응답의 길이 제한으로 생략된 결정도 다음 질문에서 다시 찾을 수 있습니다. 별도로 남겨둔 식별자 질문 33개에서 첫 결과 적중이 11개에서 21개로 늘었습니다. [평가 결과](bench/migrated-history/state-navigation.md)

> **0.8.0 새 소식:** 도메인 특화 코딩 메모리 전면 개선(`camelCase`·한영 복합어·코딩 별칭 회상 80→100%, 전역 뱅크 프로젝트 오염 60.5→0%, 확정 제약 자동 주입, 범용 로그 소음 정제, 실패 `tool_result` 에러 시그니처, `inferred` 노후화 배지, `focus @8k` 기본값 적용). 전체 실측 보고서(LongMemEval-S 470문항 + Haiku 5.5 + `gpt-6-luna` + 도메인 코딩 EXP-1..10): [docs/domain-coding-benchmark.ko.md](docs/domain-coding-benchmark.ko.md) · [변경 기록](CHANGELOG.md).

## 왜 쓰는가

- **Hindsight 에 근접, 문맥은 4분의 1, 저장에 LLM 없음.** 같은 모델(Haiku 5.5)이 같은 프롬프트로 읽고 같은 채점으로 LongMemEval-S 500문항 전부를 매겼다. 이 기억 89.2%, Hindsight 90.6%(유의한 차이 아님, p = 0.35), 임베딩 기준선 74.6%. 읽힌 문맥은 1.27만 토큰 대 4.64만 토큰. 500문항 기록을 저장하는 데 여기서는 약 1분, Hindsight 공개 실행은 8.4시간 걸렸다. [자세히](#비교-hindsight--일반-rag--agent-longterm-context)
- **대화 전체를 넣은 것과 같은 정확도, 비용은 일부.** 같은 LongMemEval-S 50문항에서 Sonnet 5.5 는 이 기억으로 94.0%, 대화 전체를 프롬프트에 넣고 94.0% 였고, 비용은 문항당 $0.086 대 $0.744 였다. Haiku 5.5 는 94.0% 대 92.0%, $0.0065 대 $0.254 였다.
- **가장 작은 모델로도 강하다.** Haiku 5.5 로 500문항 전체 92.6%(95% 신뢰구간 90.0–94.6), 지금 코드로 다시 돌려 92.0%. 같은 모델에 정답 세션만 골라 줘도 94.8% 가 천장이다.
- **저장은 공짜이고 즉시 끝난다.** 메시지를 저장할 때 LLM 도 임베딩도 부르지 않는다. 메시지 약 490개가 0.36초에 들어간다. 모델이 결과를 읽기 전까지 아무것도 이 컴퓨터 밖으로 나가지 않는다.
- **컨텍스트 창을 넘는 기록에서도 된다.** 문항당 약 150만 토큰인 LongMemEval-M 100문항 표본에서 Haiku 5.5 가 32k 원장으로 87.0% 를 맞혔다.
- **띄울 것이 없다.** 뱅크마다 SQLite 파일 하나, Node 22 내장 `node:sqlite`, npm 의존성 0, 서버·벡터 DB 없음. MCP 서버와 CLI.
- **못 보여 준 것을 말한다.** 원장 끝에 예산에 못 실은 세션을 적고, 잘린 메시지에는 전체 길이를 붙인다. 그래서 모델이 짐작하지 않고 더 찾아본다.
- **사용자가 말한 것과 에이전트가 짐작한 것을 나눈다.** 모든 상태 항목은 `confirmed` 아니면 `inferred` 이고, 바뀐 내용은 버전으로 남고, 원문은 덧붙이기만 하며, 과거 어느 시점의 상태든 복원할 수 있다.
- **모든 수치를 검증할 수 있다.** 모든 실행의 모든 답을 공개했고, 검색 지표는 LLM 없이 무료로 돌린다.

## 벤치마크: LongMemEval

![LongMemEval-S: 정확도와 문항당 답변 비용, 이 기억 대 대화 전체를 프롬프트에 넣기](bench/longmemeval/chart.svg)

[LongMemEval](https://github.com/xiaowu0162/LongMemEval)(ICLR 2025)은 사용자의 지난 대화 세션에 대해 500개 질문을 한다. S 세트는 질문마다 세션 약 48개(메시지 약 490개, 약 115k 토큰)가 붙는다. 모든 메시지를 원문 그대로 저장했고 이때 **LLM 을 부르지 않았다**. 답할 때는 질문 문장으로 먼저 검색하고, 그 결과인 16k 토큰짜리 "기억 원장"을 프롬프트에 붙인다. 함께 들어 있는 `UserPromptSubmit` 훅이 하는 일과 같다. 모델은 도구 두 개로 더 찾거나 펼쳐 볼 수 있다.

### 결과

| LongMemEval-S, 최종 구성 | Haiku 5.5, **500문항 전체** | Sonnet 5.5, 50문항 표본 |
|---|---|---|
| **정확도** | **92.6%** (463/500) | **94.0%** (47/50) |
| 95% 신뢰구간 | 90.0–94.6 | 83.8–97.9 |
| single-session-user | 96.9% (62/64) | 100% (6/6) |
| single-session-assistant | 100% (56/56) | 100% (5/5) |
| single-session-preference | 86.7% (26/30) | 66.7% (2/3) |
| multi-session | 85.1% (103/121) | 91.7% (11/12) |
| knowledge-update | 100% (72/72) | 100% (7/7) |
| temporal-reasoning | 92.1% (117/127) | 92.3% (12/13) |
| 답 없음(abstention) | 90.0% (27/30) | 100% (4/4) |
| 문항당 평균 답변 비용(정가) | **$0.0065** | $0.086 |
| 문항당 입력 토큰(중앙값) | 31.5k | 31.4k |
| 지연(중앙값) | 7.6초 | 4.7초 |
| 메시지 약 490개 저장에 쓴 LLM 호출 | **0** (중앙값 0.36초) | **0** |

**대화 전체를 프롬프트에 넣었을 때와 비교** (같은 50문항, 같은 답변 모델, 같은 채점 모델):

| | agent-longterm-context | 대화 전체를 프롬프트에 |
|---|---|---|
| Sonnet 5.5 | 94.0% (47/50), $0.086 | 94.0% (47/50), $0.744 |
| Haiku 5.5 | 94.0% (47/50), $0.0065 | 92.0% (46/50), $0.254 |
| 입력 토큰(중앙값) | 31k | 168k |

정확도는 50문항의 잡음 범위에서 같고, 답변 비용은 Sonnet 에서 8.6분의 1, Haiku 에서 39분의 1 이다. 대화 전체 기준선에는 아래의 답변 규칙을 넣지 않았다. 또 이 방식은 기록이 컨텍스트 창을 넘으면 쓸 수 없다.

### 점수가 만들어진 과정

첫 줄을 빼면 모두 Haiku 5.5 로 500문항 전체를 돌린 실측이다.

| 단계 | 정확도 | 바뀐 것 |
|---|---|---|
| v0.1 | 68.0% (50문항) | 에이전트가 직접 검색. 결과는 140자 발췌, 일치한 낱말 수로 점수 |
| 순위 검색 + 자동 회상 | 84.2% | BM25 와 "희귀도 가중 낱말 포함 점수"를 융합. 질문 문장 자체가 검색어라 모델이 검색어를 고를 필요가 없다 |
| **사용자 원장** | 90.0% | 걸린 세션의 사용자 쪽 발화를 통째로, 날짜순으로, 세션마다 "N일 전"을 붙여 보여 준다 |
| **답변 규칙** | **92.6%** | 기억으로 답할 때의 규칙 여섯 개. skill 로 함께 제공한다. 이 실행에는 90.0% 실행 뒤에 넣은 작은 원장 변경 두 가지도 들어 있다 |
| 천장: 정답 세션만 넣기 | 규칙 없이 91.4%, 규칙 넣고 94.8% | 검색이 완벽한 경우. 남는 차이는 기억이 아니라 읽는 모델의 몫이다 |

최종 구성에서 답이 있는 470문항 가운데 460문항은 원장에 정답 발화가 **전부** 실렸고, 모델은 그중 94.1% 를 맞혔다. 일부라도 빠진 10문항에서는 30% 였다.

**원장을 4k 로 줄이면**(0.7.0 전 훅 기본 예산) 같은 구성이 두 번의 실행에서 **88.0%, 89.2%** 였다. 답이 있는 470문항 중 403문항은 원장에 정답 발화가 전부 실렸고, 모델은 그중 94~96% 를 맞혔다. 나머지 67문항에서는 48~49% 였다. 4k 에서는 오답 대부분이 예산에 못 실린 근거에서 나오고, 16k 에서는 읽기에서 나온다. 이 두 실행은 세션을 데이터셋의 세션 이름이 아니라 중립 별칭으로 저장했다([자세히](bench/longmemeval/README.md#the-4k-ledger-2026-12-07)).

### 기억이 기여하는 몫 (LLM 없이 측정)

**증거 완전성**은 주어진 토큰 예산의 회상 출력에 정답 발화가 전부 실린 문항의 비율이다. 모델도 비용도 필요 없고 전체 세트를 몇 분에 돌린다: `node bench/longmemeval/retrieval.mjs`.

| 원장의 토큰 예산 | 4k | 8k | 16k | 24k | 32k | 48k |
|---|---|---|---|---|---|---|
| **S**: 문항당 세션 약 48개, 메시지 약 490개 | 86.6% | 94.3% | 97.9% | | | |
| **M**: 문항당 세션 약 475개, 메시지 약 4,900개 | 71.7% | 83.6% | 88.5% | 91.7% | 93.4% | 95.1% |

M 세트는 문항당 약 150만 토큰으로, 여기서 쓴 모델의 컨텍스트 창보다 크다. 그래서 대화 전체 기준선이 없다. M 기록 하나를 저장하는 데 약 3초(LLM 호출 없음), 검색 한 번에 약 0.2초가 든다.

**LongMemEval-M 을 LLM 으로 돌린 결과** (유형 비율을 맞춘 100문항 표본, Haiku 5.5, 같은 답변 규칙):

| 원장 예산 | 정확도 | 95% 신뢰구간 | multi-session | 입력 토큰(중앙값) | 문항당 답변 비용 |
|---|---|---|---|---|---|
| 16k | 82.0% (82/100) | 73.3–88.3 | 50.0% (12/24) | 32.2k | $0.0075 |
| 32k | 87.0% (87/100) | 79.0–92.2 | 62.5% (15/24) | 53.9k | $0.0139 |

같은 100문항은 S 에서 16k 로 91/100 이었다. 기록이 10배가 되면서 16k 에서 잃은 9문항 중 7문항이 multi-session 이다. 세션 하나만 빠져도 개수가 틀리는 유형이다. 세션 단위 순위가 이 차이를 줄이려고 만든 것인데, 실제 원장에서 재 보니 기대보다 효과가 작았다(아래).

### 세 가지 아이디어

1. **임베딩 없는 순위 어휘 검색.** 두 순위를 RRF 로 융합한다. 하나는 Porter 어간 낱말 색인에 대한 SQLite FTS5 BM25, 다른 하나는 메시지에 들어 있는 검색어의 희귀도 가중치 합이다. 한국어는 조사가 명사에 붙기 때문에 trigram 색인을 거친다. S 에서 정답 세션이 상위 10개 안에 든 문항은 90.9% 다. v0.1 은 31.9% 였다.
2. **사용자 원장.** 일치한 메시지를 한 건씩 발췌해 보여 주면 증거가 잘린다. 발췌 방식에서는 오답 74개 중 45개가 "정답 발화가 화면에 없었던" 경우였다. 원장은 걸린 세션을 통째로 보여 준다. 사용자 발화는 전부 싣고(정답 발화의 94% 가 사용자 발화이고 글자 수로는 전체의 13% 다), 에이전트 답변은 검색에 걸린 대목만 싣는다. 세션은 날짜순이고 요일과 "N일 전"이 붙으며, 마지막 줄에 못 실은 것을 적는다.
3. **답변 규칙.** 증거가 완벽해도 Haiku 는 500개 중 43개를 틀렸다. 대부분 개수를 단정하지 않고 얼버무리거나, 추천 질문에 일반론으로 답하거나, "언급된 적 없음"을 0 으로 답한 경우다. 규칙 여섯 개가 그 43개 중 17개를 되찾았다. 규칙은 [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) 에 있다.

### 한계와 주의할 점

- **Sonnet 수치는 50문항 표본이다.** 한 문항이 2%p 를 움직인다. 규칙의 이전 문구로 Sonnet 을 222문항까지 돌린 부분 실행은 92.3% 였고, 같은 222문항에서 Haiku 는 89.6% 였다.
- **답변 규칙은 이 벤치마크의 오답을 읽고 썼다.** 따로 떼어 둔 검증 세트가 아니다. 그 뒤 문구를 두 번 고쳐 봤지만 점수가 더 낮아 버렸다. 답은 실행마다 달라지기도 한다. Sonnet 오답 17개를 그대로 다시 돌렸더니 12개가 정답이 되었다. 2%p 미만의 차이는 잡음으로 본다. 최종 구성으로 500문항 전체를 세 번 돌린 결과는 92.6%, 90.8%, 92.0% 였고 그사이 원장을 조금씩 고쳤다. 그중 두 실행에서 원장이 똑같았던 339문항 가운데 16문항은 그래도 판정이 바뀌었다.
- **채점 모델은 Claude Sonnet 5.5** 이고 프롬프트는 LongMemEval 공식 채점 프롬프트다. 논문은 GPT-4o 를 썼다. 문항마다 한 번씩만 실행했다.
- **어휘 검색은 다른 낱말로 쓴 것을 못 찾는다.** 답이 있는 S 470문항 중 6문항은 정답 세션과 질문이 검색어를 하나도 공유하지 않는다("siblings" 대 "my brother"). 질문은 범주 이름을 쓰고 기록에는 그 범주에 속한 것의 이름만 있을 때도 마찬가지다. 모델이 다른 낱말로 다시 찾을 수는 있지만 의미 검색은 없다.
- **기록이 길어지면 예산이 더 필요하다.** M 행이 보여 주는 대로다. 오프라인 실험(M 118문항, 원장을 단순화한 모형)에서는 세션 순위에 세션 단위 BM25 를 더하면 8k 증거 완전성이 87.3% → 93.2% 로 오를 것으로 보였다. 지금 원장에 구현해(스키마 변경 없음) M 의 답 있는 470문항 전체로 재 보니 사전 등록한 기준에 못 미쳤다: 8k 83.4% → 84.9%(p = 0.12), 16k 88.3% → 89.1%. 4k 에서는 70.2% → 73.2%(p = 0.024)로 올랐지만 4k 는 사전 등록한 지표가 아니었다. 넣지 않았다([#7](https://github.com/kimseungdae/agent-longterm-context/issues/7)).
- **토큰 예산은 글자 수 기반 추정이다.** 이 데이터에서 실제 토큰은 추정의 약 1.4배였고, Claude Code CLI 가 호출마다 약 1만 토큰을 더 쓴다(기준선도 같다).
- **다른 시스템은 각자의 수치를 발표한다.** 예를 들어 Hindsight 는 기술 보고서(arXiv 2512.12818)에서 답변 모델에 따라 83.6~91.4%, 공개 페이지에서 94.6% 를 보고한다. 답변 모델과 채점 모델이 달라 위 표와 직접 비교할 수 없다.
- 이 벤치마크는 원문 회상만 쓴다. 상태 연산은 쓰이지 않았다.

재현 방법, 채점 프롬프트, 모든 실행의 모든 답: [bench/longmemeval/](bench/longmemeval/).

---

## 빠른 설치

SQLite FTS5를 내장한 Node.js가 필요합니다. 공식 **Node 22 LTS는 22.16 이상**, 또는 **Node 24 LTS**를 사용하세요. 외부 npm 의존성은 없습니다.

### 에이전트에게 맡길 때

에이전트에게 이렇게 말한다.

```
https://github.com/cskwork/agent-longterm-context 를 clone 하고 AGENTS.md 의 설치 절차를 따라 설치해 줘. 뱅크 이름은 my-project.
```

에이전트용 절차(번호 매긴 명령, 확인 방법, 도구 사용 규칙)는 [AGENTS.md](AGENTS.md) 에 있다.

### 코딩 환경 고정 권장 설정 (v0.8.0)

[examples/config.json](examples/config.json) 을 `~/.agent-longterm-context/config.json` 으로 복사하고 경로만 본인 홈이나 프로젝트 폴더로 바꿉니다(`auto-recall` 은 설정 파일이 없어도 아래 기본값으로 동작합니다).

```json
{
  "banks": { "/ABSOLUTE/PATH/TO/YOUR/HOME": "agents" },
  "recall": {
    "ledger": "focus",
    "budget": 8000,
    "laterBudget": 8000,
    "maxChars": 9500,
    "projectScope": "prefer",
    "injectConfirmed": true,
    "laterMode": "pointers"
  }
}
```

- **정밀도 게이트**(0.10.5, 기본 켬): 자동 회상은 질의의 흔한 낱말로만 걸린 상태 항목·원문 세션·작업 흔적을 붙이지 않고, 제목만 한 줄(`Possible matches (weak, not attached)`)로 남긴다. 모두 약하면 `context_recall` 을 부르라는 짧은 `<memory pointer>` 만 붙인다. 강하게 맞은 기억은 전처럼 붙는다. 끄려면 `recall` 에 `"gate": false`, 또는 `ALC_RECALL_GATE=off`, `--no-gate`. 기준을 고정하려면 `"gate": {"minSupport": 5, "minTermWeight": 2.5}`.
- **일상 코딩 기본 모델**: Codex CLI 에서는 벤치마크 실측 기준인 `gpt-6-luna` (`model_reasoning_effort = "low"`)를 권장합니다(`focus @6k` 88.0%, `multi-session` 84.6%). Claude Code 가 주력 환경이면 `claude-haiku-5-5` (CLI 기본 effort)를 기본 모델로 권장합니다(`focus @6k` 86.0%, 응답 중앙값 4.2~4.4초, `temporal-reasoning` 92.9%).
- **수동 승격**: 대규모 아키텍처 설계나 고난도 버그 분석일 때만 `gpt-6.2-sol` 또는 `claude-opus-5-5`(필요 시 `session @16k`)로 올립니다.

### 직접 설치할 때

```sh
git clone https://github.com/cskwork/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # 마지막 줄 "모두 통과"
npm test                         # 선택
```

**설치 범위를 한 가지만 선택한다.**

- **사용자 계정 전체에 설치할 때**는 먼저 [폴더마다 쓸 뱅크](examples/config.json)를 지정한다. `bash tools/install-harnesses.sh --dry-run`으로 변경 범위를 확인하고 `bash tools/install-harnesses.sh`로 감지된 모든 하네스에 설치한다. Claude Code에는 [프롬프트 훅과 Stop 훅](docs/clients.md)이 함께 설치된다. 검색이 10초 안에 끝나지 않으면 프롬프트 훅이 회상을 마치지 못했다고 알린다. 아래 프로젝트 설정은 건너뛴다.
- **한 프로젝트에만 설치할 때**는 전역 설치 스크립트를 실행하지 않고 MCP 서버와 훅에 같은 뱅크를 지정한다. 아래 벤치마크 예시는 `--log`로 직접 저장하므로 내부 시간 제한이 없다. 시간 제한을 적용하려면 아래 단일 훅 대신 [프롬프트 훅과 Stop 훅](docs/clients.md)을 함께 쓰고 양쪽에 같은 `--bank`를 지정한다.

```sh
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

벤치마크와 같은 설정을 쓰려면 프로젝트의 `.claude/settings.json`에 다음 항목을 추가한다.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank my-project --log --budget 8000" } ] }
    ]
  }
}
```

사용자가 보내는 글마다 먼저 검색해 원장을 붙이고, `--log` 는 그 글을 저장해 다음 세션에서 찾을 수 있게 한다. 첫 프롬프트 예산 기본값은 8,000 이다(0.7.0 전에는 4,000). 4k~32k 를 재 보면 8k 에서 토큰당 이득이 꺾인다. 답 있는 LongMemEval 문항 중 근거가 원장에 전부 실린 비율은 4k→8k 에서 85.7%→94.0%(S), 70.2%→83.4%(M)로 오르고, 그 뒤로는 토큰당 약 4분의 1 속도로 오른다(16k 에서 S 98.1%, M 88.3%). 4k 의 답변 정확도는 88.0~89.2%, 16k 는 92.0~92.6% 였다. 벤치마크는 16,000 을 썼다. 다른 클라이언트(Codex, Cursor), 범위(scope), 세션 시작 때 상태를 넣는 SessionStart 훅은 [docs/clients.md](docs/clients.md). 0.6.0 부터 훅은 세션마다 첫 프롬프트에서 한 번 크게 회상한다(`recall.firstPromptOnly`, 기본 켬). 그 뒤 프롬프트는 다시 검색하지만, 이 대화에 없는 새 기억이 강하게 맞을 때만(가중치 `laterMinWeight` 10 이상) `laterBudget`(기본 8000)으로 붙이고, 아니면 `context_recall` 을 쓰라는 한 줄 안내만 붙인다. 실제 세션에서 매 메시지 회상보다 약 72% 적게 붙인다. 붙일 때의 정확도는 LongMemEval(92.0% 대 93.8%)과 다중 턴 LoCoMo(92.0% 대 92.0%)에서 매 메시지 회상과 같다. 매 메시지 크게 회상하려면 `<ALC_HOME>/config.json` 에 `"firstPromptOnly": false` 를 넣거나 `--every-prompt` 를 준다. 첫 프롬프트에는 질의와 상관없이 같은 git 프로젝트의 직전 사람 세션 끝부분(마지막 요청과 최종 답, 최대 `continuationBudget` 1,400 토큰)도 먼저 붙는다. 실제 대화 기록을 재생해 보니 첫 프롬프트 검색은 이어 가던 작업을 한 번도 찾지 못했고, 이 칸은 9세션 중 8세션에서 찾았다. 끄려면 `"continuation": false`. 모든 평가: [bench/session-recall/README.md](bench/session-recall/README.md).

CLI 만으로도 쓸 수 있다.

```sh
node bin/alc.mjs log    --bank my-project --role user --text "DB 는 SQLite 로 하자" --session s1
node bin/alc.mjs recall --bank my-project "DB 뭐로 하기로 했지?"
node bin/alc.mjs apply  --bank my-project --event-role user --event-text "DB 는 SQLite 로 하자" \
  --ops '[{"op":"ADD","kind":"decision","subject":"저장소","body":"SQLite 를 쓴다","certainty":"confirmed"}]'
node bin/alc.mjs state  --bank my-project --budget 1500
```

### 쓰던 기억 옮겨 오기

`alc migrate` 는 이미 쌓인 기억을 옮긴다. `--apply` 가 없으면 계획만 보여 주고, 다시 실행해도 새로 넣는 것이 없다.

```sh
node bin/alc.mjs migrate all                       # 계획: Claude Code 기억 파일, Hindsight, 지난 대화 기록
node bin/alc.mjs migrate claude-memory --apply     # ~/.claude/projects/*/memory/*.md → 상태 항목
node bin/alc.mjs migrate hindsight --apply --map project:WEB=web   # Hindsight 핵심 페이지 → 추론 상태 항목
node bin/alc.mjs migrate transcripts --apply       # 사람이 직접 연 Claude Code·Codex 대화 → 원문
```

- **claude-memory**: `feedback`·`user` 기억은 확정 항목, `project`·`reference` 기억은 추론 항목이 된다. 뱅크는 그 프로젝트의 작업 폴더로 정한다.
- **hindsight**: 핵심 페이지(구성·개념·관례·결정)만 추론 `fact` 항목으로 옮긴다. 기능 작업 페이지는 실제 코딩 질문 69개에서 정답률을 11.6%(기억 없음)에서 15.9%로만 올려 옮기지 않는다. 페이지 전문은 `<ALC_HOME>/migrate/` 에 저장한다. `--map` 으로 Hindsight 뱅크나 태그를 뱅크에 연결한다.
- **transcripts**: 사람이 직접 연 대화만 옮긴다(Claude Code CLI·데스크톱·IDE, Codex TUI·CLI). SDK 실행(`claude -p`, entrypoint `sdk-*`), `codex exec` 실행, Codex 하위 에이전트는 사용자 발화가 없고 부모 대화에 이미 있는 내용을 되풀이하므로 `--include-automated` 일 때만 넣는다.
- 뱅크는 훅과 같은 규칙을 따른다: `--bank` > `ALC_BANK` > `config.json` 의 작업 폴더 연결(연결이 있으면 연결된 폴더만) > `default`. 원본이 바뀌면 새로 넣지 않고 그 항목을 갱신하고, 사용자가 기각·대체·확정한 항목은 그대로 둔다. 다른 뱅크에 이미 옮긴 상태 항목은 그 뱅크에 두고 거기서 갱신한다(`다른 뱅크에 있음`). 다른 뱅크를 읽지 못하면 아무것도 쓰지 않는다.
- **`--apply` 전에**: `config.json` 에 프로젝트 폴더와 뱅크를 먼저 연결한다. 훅에 프로젝트마다 `--bank` 만 적어 두면 migrate 는 폴더의 뱅크를 모르므로 모두 `default` 로 간다. 대화 기록 가져오기는 뱅크마다 따로 기록하므로, 가져온 뒤 연결을 바꾸면 새 뱅크로 다시 가져온다. 훅이 질문을 이미 기록하고 있으면(`auto-recall --log`) 옮긴 대화 기록과 질문이 겹친다.

---

## 개념

### 1. 원문 보존, 순위 검색, 원장

원문(`events`)은 덧붙이기만 한다(수정·삭제를 트리거로 막는다). `context_recall` 은 상태 항목·probe·원문을 함께 검색하고, 원문은 원장으로 돌려준다(위 "세 가지 아이디어"). `context_read` 는 메시지 전문과 같은 세션의 앞뒤 발화를 펼친다. 검색은 한국어·영어 어휘 검색이고 의미(임베딩) 검색은 아니다. 한국어 조사가 붙어도 찾는다("토큰은" ↔ "토큰을").

**과거 기록 검색 (0.10.0, 원본 v0.9.5).** 같은 문장이 여러 프로젝트나 날짜에 등장해도 `focus`는 지정한 기간·프로젝트·제외 세션 안의 원문을 찾는다. 배포 기록에서 커밋만 달라진 경우 옛 커밋으로도 검색할 수 있다. 업데이트 전에 뱅크를 백업하고 MCP 클라이언트를 재시작한다. 기존 뱅크를 처음 열면 원문으로 패시지 색인을 다시 만든다(스키마 4). 489 MB 뱅크 복사본에서 19.9초 걸렸으므로, 큰 뱅크는 훅을 실행하기 전에 `node bin/alc.mjs state --bank <BANK>` 로 한 번 연다. 갱신은 한 방향이다. 스키마 4 뱅크는 이전 버전이 열지 못하므로, 되돌리려면 백업한 뱅크 파일을 복원한다.

### 2. 현재 이해 상태와 상태 연산

쓰기 시점에 상태를 증분 갱신하고, 읽기 시점에는 현재 상태를 먼저 쓴다. 상태 항목은 `constraint / goal / decision / preference / fact / intent / question` 중 하나이고, 결론만이 아니라 조건·기준·미해결 사항을 담는다.

| 연산 | 동작 |
|---|---|
| `ADD` | 새 항목 |
| `UPDATE` | 새 버전을 만들고 이전 버전은 `superseded` (이력이 이어진다) |
| `CONFIRM` | 추론(`inferred`)을 사용자 확인(`confirmed`)으로 |
| `REJECT` | 항목 기각 또는 분기 폐기, 이유 필수. 지우지 않는다 |
| `LINK` | 항목 간 관계(`causes` `depends_on` `supports` `contradicts` `related`) |
| `BRANCH` / `MERGE` | 대안을 분기에서 검토하고 main 에 합침. 분기 이후 main 이 바뀌었으면 충돌로 거부 |

한 번의 호출에 담긴 연산은 **원자적**으로 적용된다. 하나라도 실패하면 전부 되돌린다. 모든 연산은 기록(`ops`)으로 남아 과거 시점의 상태(`STATE at`)와 두 시점의 차이(`DIFF`)를 복원할 수 있다. → [docs/context-state-engine.md](docs/context-state-engine.md), [docs/implementation.md](docs/implementation.md)

### 3. 확정과 추론의 구분

모든 항목에 `certainty`(`confirmed` | `inferred`)가 기본값 없이 붙는다. 상태 출력은 확정과 추론을 다른 섹션으로 보여 주고, 추론은 "확인 전이므로 사실로 단정하지 말 것"으로 표시한다.

**출처 검사 (0.10.0, 원본 v0.9.3).** 확정 항목은 세션마다 첫머리에 자동으로 붙는다. 그래서 에이전트가 도구 결과나 웹 페이지에서 읽은 글이 사용자의 확정 규칙으로 저장되면 안 된다. 자동 회상 훅(`--log`)과 대화 기록 가져오기는 자기가 남긴 사용자 발화를 신뢰 원문으로 표시한다(`event_trust`). 포크에서는 훅(`--log`)이 남긴 신뢰 사용자 발화가 뱅크에 하나라도 있을 때만 검사를 켠다. 대화 기록 가져오기는 턴이 끝난 뒤에 표시하므로, 그것만 있으면 같은 턴에 사용자 말을 그대로 인용한 기록도 낮아지기 때문이다. 한 번이라도 훅이 남긴 발화가 있으면 그 뱅크를 쓰는 모든 클라이언트에서 검사가 계속 켜진다. 그래서 같은 뱅크를 쓰는 클라이언트는 모두 `--log` 를 쓰거나 모두 쓰지 않는다. 섞어 쓰거나 나중에 `--log` 를 뺐다면 `<ALC_HOME>/config.json` 에 `"provenance": "off"` 를 넣어 검사를 끄고, MCP 클라이언트를 다시 시작한다(MCP 서버는 시작할 때 설정을 읽는다). 검사가 켜지면 `context_apply` 로 넣는 confirmed `ADD`·`UPDATE` 는 사용자가 실제로 친 말을 출처로 가져야 한다. 출처는 `events` 로 준 신뢰 원문 id 이거나, 모든 줄이 신뢰 사용자 발화 안에 그대로 있는 `event` 다. 대조할 때 따옴표·공백·대소문자·앞머리 `[꼬리표]` 는 무시한다. 출처가 확인되지 않으면 `inferred` 로 저장해 자동 주입에서 빠지고, 결과 글에 그 사실을 알린다. 이런 출처 없는 `CONFIRM` 은 거절한다. `context_log`·`context_apply` 로 들어온 원문은 신뢰하지 않는다. 대화 기록 가져오기가 자동 포착하는 결정(0.8.4)은 검사하지 않는다. 이 검사는 인용한 말이 사용자에게서 나왔다는 것만 확인한다. 0.10.0 이전에 남은 발화, OpenCode 수집 발화, Pi·Hermes 연동이 `alc log` 로 남긴 발화는 신뢰 원문으로 표시되지 않는다. 그래서 검사가 켜진 공유 뱅크에서는 Pi·Hermes 의 confirmed 기록이 inferred 로 낮아진다.

**기계 프롬프트 (0.10.4, 훅 형태 0.10.7).** 사용자 줄 가운데 사람이 아니라 도구가 쓴 글이 있다. Claude Code 하위 에이전트 보고와 다른 세션이 보낸 메시지, `<task-notification>`, Orca·Herdr 가 보내는 프롬프트다. 앞뒤 공백을 뺀 글이 `<agent-message`·`<cross-session-message`·`<task-notification` 으로 시작하면 보고로 본다(UserPromptSubmit 훅이 받는 형태). 앞에 대화 기록의 머리 문장 `Another Claude session sent a message:` 이 있어도 된다. 사람이 친 글 중간에 인용한 태그는 보고로 보지 않는다. 자동 회상은 이 글에 돌지 않고, 대화 기록 가져오기는 저장하지 않으며, 원장에도 넣지 않는다. 직접 쓰는 자동화 도구가 보내는 프롬프트는 `<ALC_HOME>/config.json` 에 접두어로 더한다.

```json
"machinePrompts": [ { "prefix": "Work only the assigned item", "kind": "worker" } ]
```

접두어로 시작하는 사용자 줄(앞 공백 무시)도 같게 다룬다. `kind`(`worker` 또는 `automation`)를 주면 이어하기도 그 글로 시작한 세션을 고르지 않는다. 바꾼 뒤에는 MCP 클라이언트를 다시 시작한다.

### 4. 실패 우선 색인 (probe)

상태로 답하지 못했거나 틀렸던 질문을 probe 로 남기고, 답이 실제로 있던 항목·원문을 연결한다. 비슷한 질문이 오면 검색에서 그곳을 가리킨다. → [docs/failure-first-index.md](docs/failure-first-index.md)

### 5. 해상도 단계와 토큰 예산

필요한 해상도까지만 싣는다: 항목 요약 → 변경 이력 → 원문. 출력은 토큰 예산 안에서 우선순위대로 채우고, 못 실은 것은 말없이 버리지 않고 알린다. → [docs/associative-memory.md](docs/associative-memory.md)

### 6. 범위 원칙

- 반드시 지켜야 할 제약은 검색에 맡기지 않고 세션 시작 상태에 싣는다(확정 → 제약이 맨 앞).
- 가상 판단(가설)은 실제 사용자 지시와 분리한다(분기 또는 `inferred`).
- 뱅크(`bank`)로 사용자·프로젝트 단위를 격리한다.

## 도구 (MCP · CLI 공통)

| 도구 | 하는 일 |
|---|---|
| `context_recall` | 상태 항목·probe·원문 순위 검색. 원문은 원장으로 돌려준다. 시간 범위, 예산. `queries` 로 에이전트가 고른 낱말 묶음(동의어·상위어·관련 고유명사)을 더하고, `skip_sessions` 로 이미 본 세션을 뺀다 |
| `context_read` | 원문 전문과 같은 세션의 앞뒤 발화 |
| `context_log` | 원문만 남기기 |
| `context_state` | 현재(또는 `at` 시점) 이해 상태를 토큰 예산 안에서 |
| `context_apply` | 상태 연산 여러 개를 원자 적용, 근거 발언(`event`)을 출처로 연결 |
| `context_history` | 한 항목의 모든 버전·연산·이유·관계·출처 |
| `context_probe` | 답하지 못한 질문 등록, 답 위치 연결 |
| `context_diff` | 두 시점 사이 상태 차이 |

CLI 에는 훅용 `alc auto-recall` 이 더 있다. 입력 형식은 [AGENTS.md](AGENTS.md) §3, 동작 세부는 [docs/implementation.md](docs/implementation.md).

---

## 비교: Hindsight · 일반 RAG · agent-longterm-context

### 실측: 같은 모델이 읽고, 기억만 바꿨을 때

답하는 모델이 다르면 공개된 정확도끼리는 비교할 수 없다. [Agent Memory Benchmark](https://github.com/vectorize-io/agent-memory-benchmark)(AMB)에 실린 Hindsight의 LongMemEval-S 94.6%는 Gemini 3.1 Pro가 답한 값이다. 그래서 여기서는 기억만 바꿨다. AMB는 문항마다 각 시스템이 실제로 꺼낸 문맥을 공개한다. 그 문맥과 이 저장소의 16k 원장을 AMB의 LongMemEval 답변 프롬프트(원문 그대로)에 넣어 Claude Haiku 5.5가 답하게 하고, LongMemEval 공식 채점 프롬프트와 Sonnet 5.5로 채점했다. LongMemEval-S 500문항 전부, 2026-12-07.

| | agent-longterm-context | Hindsight | hybrid-search (AMB 기준선) |
|---|---|---|---|
| **정확도** | **89.2%** (446/500) | **90.6%** (453/500) | **74.6%** (373/500) |
| 95% 신뢰구간 | 86.2–91.6 | 87.7–92.9 | 70.6–78.2 |
| 문항당 문맥 (평균, 글자 수 / 4) | **1.27만 토큰** | 4.64만 토큰 | 2.60만 토큰 |
| 저장할 때 하는 일 | SQLite 에 넣기만 함. LLM·임베딩 없음 | LLM 추출 | 밀집·희소 임베딩 |
| 500문항 기록 전체 저장 시간 | **1.1분** (여기서 실측, 노트북 한 대) | 8.4시간 (AMB 공개 실행) | 16.1시간 (AMB 공개 실행) |
| 문항당 검색 시간 (중앙값) | 22ms (프로세스 안) | 675ms (공개 값, HTTP) | 1,218ms (공개 값) |

- **Hindsight 와의 차이는 통계적으로 유의하지 않다.** 같은 500문항에서 Hindsight 만 맞힌 문항이 24개, 이 기억만 맞힌 문항이 17개다(정확 McNemar p = 0.35). 읽는 모델이 받은 글은 이 기억 쪽이 3.6배 적다.
- **임베딩 기준선과의 차이는 크고 유의하다.** 이 기억만 맞힌 문항 99개, hybrid-search 만 맞힌 문항 26개(p = 3.2 × 10⁻¹¹). 주로 시간 추론(92.9% 대 44.9%)과 정보 갱신(100% 대 70.8%)에서 갈렸다.
- **Hindsight 가 앞선 곳:** 단일 세션 선호(56.7% 대 36.7%, 30문항)와 여러 세션(86.0% 대 82.6%). Hindsight 가 뽑은 사실은 사용자의 취향을 요약해 두지만, 원장은 원문 메시지를 낱말로 찾아 보여 준다.
- **첫 실행 뒤 바뀐 것.** 0.2.0 원장으로 한 첫 비교는 88.2% 였다(Hindsight 대비 31 대 19, p = 0.12). 지금 원장은 가장 높은 순위의 어시스턴트 답과, 발췌 길이보다 조금 긴 어시스턴트 답을 전문으로 보여 준다. 단일 세션 어시스턴트 발화가 92.9% 에서 98.2% 로 올랐고, 전체로는 두 실행이 잡음 범위 안이다(15 대 10, p = 0.42).

주의할 점. Hindsight 자체 실행에서는 Gemini 가 Hindsight 회상 응답의 JSON 을 읽었고, 여기서는 AMB 가 저장한 `context` 문자열을 읽는다. 담긴 사실은 같고 배치가 다르다. 세 기억 모두 AMB 가 쓴 질문 날짜(UTC 자정)를 썼다. 저장·검색 시간은 같은 기계에서 잰 값이 아니다. AMB 의 범용 프롬프트 대신 이 저장소의 답변 규칙을 쓰면 같은 원장이 92.0–92.6%를 낸다(위 결과). 모든 답은 [bench/longmemeval/results/](bench/longmemeval/results/)에, 방법은 [bench/longmemeval/README.md](bench/longmemeval/README.md#same-reader-different-memory)에 있다.

### 설계 비교

[Hindsight](https://github.com/vectorize-io/hindsight)는 MIT 라이선스의 공개 에이전트 기억 시스템이다. 아래 Hindsight 열은 공개 문서 요약을 기준으로 적었으며, 이 저장소가 직접 검증한 것이 아니다.

| 관점 | 일반 RAG | Hindsight (공개 문서 기준) | agent-longterm-context |
|---|---|---|---|
| 저장할 때 LLM 호출 | 임베딩 호출 | 저장하는 메시지 묶음마다 LLM 추출 | **없음.** SQLite 에 그대로 넣는다 |
| 저장 단위 | 문서 조각 | 사실·시간·개체·관계, observation, mental model | 원문, 그리고 상태 항목(종류·주제·내용·확정도) |
| 검색 | 의미 검색 | 의미·BM25·그래프·시간 → 순위 융합 → cross-encoder 재정렬 | 어휘 검색만: BM25 + 희귀도 가중 포함 점수 융합 |
| 모델이 읽는 것 | 상위 조각 | 검색된 사실 | 원장: 걸린 세션의 사용자 쪽 전부, 날짜순 |
| 추론한 의도 대 확정한 지시 | 구분 없음 | 공개 요약에서 확인하지 못함 | `certainty` 필수, `CONFIRM` / `REJECT` 로 전환 |
| 변경 이력 | 덮어쓰기 또는 추가 | observation 에 근거·변경 이력 유지 | 버전 계보, 연산 기록, 원문 보존. 과거 시점 복원 |
| 실행 환경 | 벡터 DB | PostgreSQL + pgvector, MCP 엔드포인트 | 뱅크마다 SQLite 파일 하나, MCP stdio, 외부 의존성 0 |

## 현재 상태

| 구분 | 내용 |
|---|---|
| 구현 | SQLite 저장 계층(원문·항목·연산·관계·분기·probe), 순위 검색과 사용자 원장, 자동 회상 훅, 상태 연산 7종 원자 적용, 확정/추론 구분, 과거 시점 상태·차이, 한국어·영어 어휘 검색, 근사 토큰 예산, MCP stdio 서버(SDK 없이), CLI, 설치 점검 |
| 검증된 것 | 테스트 221개. LongMemEval-S 500문항 전체(Haiku 5.5), 50문항 표본(Sonnet 5.5), S 와 M 의 검색 지표 |
| 아직 검증하지 못한 것 | 상태 연산이 실제 장기 대화에서 원문 검색보다 판단을 더 낫게 하는지. 벤치마크는 원문만 저장했다 |
| 넣지 않은 것 | 의미 검색, 자동 추출, 여러 단계 CAUSE/EFFECT, 연산자 DSL, 중첩 분기, 원문 보존 기한 ([자세히](docs/implementation.md)) |

## 로드맵

1. **기본 예산 8k 의 답변 정확도**: 8k 에서 근거가 원장에 전부 실리는 비율은 94.0%(S)지만 답변 정확도는 아직 재지 않았다. 세션 단위 순위([#7](https://github.com/kimseungdae/agent-longterm-context/issues/7))는 사전 등록하지 않은 4k 에서만 올랐고, 기본 예산이 8k 로 바뀌어 보류한다.
2. **Sonnet 으로 500문항 전체**, 그리고 답변 규칙을 넣은 대화 전체 기준선.
3. **상태 연산을 벤치마크에**: 상태 + 원문 검색을 원문 검색 단독과 비교한다. 특히 지식 갱신·시간 추론 질문.
4. 영어 도구 출력, 같은 답변 모델·같은 기억 예산에서의 기준선 추가.
5. 기능 후보(평가에서 필요성이 확인되면): 의미 검색 경로, 여러 단계 관계 추적, 시점 복원 색인.

모든 결과는 실패·불리한 수치를 포함해 측정한 그대로 공개한다.

## 문서

- [docs/overview/alc-overview.pdf](docs/overview/alc-overview.pdf) — 구조·원리 다이어그램, 전체 실험 기록, 비교표(주요 릴리스마다 갱신)
- [CHANGELOG.md](CHANGELOG.md) — 변경 기록(영문)
- [AGENTS.md](AGENTS.md) — 에이전트용 설치 절차·도구 규칙
- [bench/longmemeval/](bench/longmemeval/) — 벤치마크 실행기, 채점 프롬프트, 원시 결과
- [docs/clients.md](docs/clients.md) — Claude Code·Codex·Cursor 연결, 훅
- [docs/implementation.md](docs/implementation.md) — 구현 사양(데이터 모델, 연산 의미, 검색, 원장, 예산, MCP)
- [docs/context-state-engine.md](docs/context-state-engine.md) — 맥락 상태 엔진 설계
- [docs/failure-first-index.md](docs/failure-first-index.md) — 실패 우선 색인
- [docs/associative-memory.md](docs/associative-memory.md) — 연상 기억·해상도 단계·질의 연산자
- [docs/experiments.md](docs/experiments.md) — 이전 합성 실험과 한계
- [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) — Claude Code skill: 도구 규칙과 답변 규칙

## 라이선스

MIT — [LICENSE](LICENSE). Copyright (c) 2026 kimseungdae
