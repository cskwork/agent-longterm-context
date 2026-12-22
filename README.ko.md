# agent-longterm-context

[![Glama MCP server](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context/badge)](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context)

[English README](README.md) · [변경 기록](CHANGELOG.md)

[Glama](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context) 에 등록되어 있다. 그곳에서 도구 목록과 품질 점수를 보고, MCP Inspector 로 서버를 온라인에서 시험해 볼 수 있다. Docker 로는 `docker build -t alc . && docker run -i --rm -v alc-data:/data alc` 로 실행한다(stdio, 뱅크 `default`, 데이터는 `alc-data` 볼륨에 남는다).

**SQLite 파일 하나로 된 AI 에이전트용 장기 기억. 저장할 때 LLM 호출 없음, 임베딩 없음, 서버 없음, 외부 의존성 0.**

[LongMemEval-S](https://github.com/xiaowu0162/LongMemEval) 500문항 전체(v0.9.7, 2026-12-17 재측정)에서 Claude Haiku 5.5 가 16k 토큰 기억 원장으로 3회 **90.6~91.4%** 를 맞혔다. 같은 모델에 대화 전체를 넣었을 때(2회 92.6%, 92.4%)보다 입력 토큰을 **5분의 1** 만 읽었다. 기록을 저장할 때 **LLM 을 부르지 않았다**. 이 수치는 원장을 그대로 붙인 것이고, Claude Code 훅은 이보다 적게 붙인다([약한 곳](#약한-곳-실측)).

Node 22 내장 `node:sqlite` 위에서 MCP 서버(stdio)나 CLI 로 돈다. 원문은 덧붙이기만 하는 방식으로 보존하고 어휘로 검색한다. 그 위에 "현재 이해 상태"를 두고 명시적인 원자 연산(`ADD / UPDATE / CONFIRM / REJECT / LINK / BRANCH / MERGE`)으로 갱신하며, 사용자가 확정한 지시와 에이전트가 추론한 것을 따로 둔다.

## 이런 느낌입니다

에이전트는 세션이 끝나면 다 잊습니다. ALC를 쓰면 몇 주 전에 말한 것도
그대로 남아 있습니다. 내 컴퓨터의 SQLite 파일 하나에, 저장할 때 LLM 호출도
임베딩도 없이요.

> **3주 전:** "이 프로젝트는 커밋 전에 항상 테스트부터 돌려. 커밋 메시지는 짧게."
>
> **오늘, 새 세션:** "이 수정 커밋해줘."
>
> 에이전트가 두 지시를 먼저 떠올리고 움직입니다. 직접 *확인해준* 것과
> 에이전트가 *추측한* 것을 구분해서, 추측이 몰래 규칙이 되는 일도 없습니다.

*(실제 세션 캡처가 아니라 회상 흐름을 보여주는 예시입니다.)*

## 빠른 설치

필요한 것: **Node.js 22.13 이상**. 외부 npm 패키지 없음(`npm install` 불필요).

에이전트에게 이렇게 말한다.

```
https://github.com/kimseungdae/agent-longterm-context 를 clone 하고 AGENTS.md 의 설치 절차를 따라 설치해 줘. 뱅크 이름은 my-project.
```

직접 설치할 때:

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # 마지막 줄 "모두 통과"
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

코딩 환경 권장 설정, 자동 회상 훅, 다른 클라이언트 연결은 [빠른 설치 자세히](#빠른-설치-자세히)를 본다.

## 핵심 수치 (v0.9.7, 2026-12-17 측정)

아래 수치는 모두 2026-12-17 에 v0.9.7 로 잰 것이다. 따로 적지 않으면 LongMemEval-S 500문항 전부를 Claude Haiku 5.5 가 답하고, Claude Sonnet 5.5 가 공식 LongMemEval 프롬프트로 채점했다. 링크는 결과 파일이며, 문항마다 질문·정답·모델 답·판정이 들어 있다.

| 측정한 것 | 결과 | 파일 |
|---|---|---|
| 질문에 16k 토큰 원장을 붙임 | **91.4%, 90.6%, 90.8%** (3회), 입력 토큰 중앙값 3.26만 | [r1](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r2-haiku-5-5.jsonl) · [r3](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r3-haiku-5-5.jsonl) |
| 8k 토큰 원장 (기본 `recall.budget`) | **90.6%, 90.0%, 89.2%** (3회), 입력 토큰 중앙값 2.23만 | [r1](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r2-haiku-5-5.jsonl) · [r3](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r3-haiku-5-5.jsonl) |
| 대화 전체를 프롬프트에 넣음 (같은 모델·규칙·채점) | 92.6%, 92.4% (2회), 입력 토큰 중앙값 **16.85만** | [r1](bench/longmemeval/results/v0.9.7/s500-full-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-full-guide-r2-haiku-5-5.jsonl) |
| GPT (`gpt-6.2-sol`, Codex CLI) + 16k / 8k 원장, 채점은 같은 Sonnet | **91.4%, 91.0%** / 91.2%, 91.2% (각 2회, 8k 2회차는 499문항) | [자세히](#gpt-로-같은-측정-codex-cli) |
| Sonnet 5.5 + 16k 원장, 층화 표본 100문항 | **97.0%** (97/100) | [파일](bench/longmemeval/results/v0.9.7/s100-ledger16k-guide-sonnet-5-5.jsonl) |
| 같은 모델이 읽고 기억만 바꿈: 이 저장소 / Hindsight / 임베딩 기준선 | **89.2%, 90.8%** / 89.6%, 91.0% / 73.0%, 문맥 중앙값 **1.48만** / 4.64만 / 2.60만 토큰 | [자세히](#실측-같은-모델이-읽고-기억만-바꿨을-때) |
| 메시지를 저장할 때 LLM·임베딩 호출 | **0** | |
| 실제 대화 메시지 199,508개(1.98억 자, 파일 2.0 GB)를 담은 뱅크 하나에서 회상 | `recall` 한 번 중앙값 **83 ms**, 8k 원장 조립까지 134 ms (노트북 한 대, 1회) | [자세히](bench/perf/README.md) |
| 메시지 1만 개 뱅크에서 회상, v0.9.7 대 v0.9.6 대 v0.8.0 | 중앙값 **33 ms** 대 181 ms 대 237 ms | [자세히](bench/perf/README.md) |

## 왜 쓰는가

- **저장할 때 아무것도 돌지 않는다.** LLM 호출도, 임베딩도, 백그라운드 작업도 없다. 메시지는 SQLite 행 하나와 전문 색인 항목이 된다. Mem0, Zep/Graphiti, Letta, LangMem, Hindsight 는 모두 기억을 뽑거나 고칠 때 LLM 을 부른다([비교](#다른-기억-도구와-비교)).
- **LLM 으로 사실을 뽑는 기억과 같은 정확도, 문맥은 3분의 1.** 같은 모델·프롬프트·채점에서 이 저장소는 2회 89.2%·90.8%, Hindsight 는 89.6%·91.0% 였다. 네 가지 짝 비교 모두 유의하지 않았고(정확 McNemar p = 0.20~1.0), GPT 가 읽을 때도 88.0% 대 88.2%(p = 1.0) 였다. 모델이 읽은 문맥은 중앙값 1.48만 토큰 대 4.64만 토큰이었다. 임베딩 기준선(73.0%)과는 약 17%p 차이가 났고 유의했다.
- **대화 전체에 가까운 정확도, 토큰은 5분의 1.** 16k 원장 90.6~91.4% 대 대화 전체 92.4~92.6%. 여섯 짝 비교 모두 대화 전체가 1.0~2.0%p 앞섰지만 어느 것도 유의하지 않았다(p = 0.12~0.51). GPT 도 같은 원장으로 16k 91.0~91.4% 를 맞혔다. 기록이 컨텍스트 창에 들어가지 않으면 대화 전체를 넣는 방법은 쓸 수 없지만, 이 기억은 계속 동작한다(문항당 약 150만 토큰인 LongMemEval-M 100문항: 16k 84.0%, 32k 86.0%).
- **띄울 것이 없다.** 뱅크마다 SQLite 파일 하나, Node 22 내장 `node:sqlite`, npm 의존성 0, 서버·벡터 DB·API 키 없음. MCP 서버, CLI, 그리고 모델이 답하기 전에 검색하는 `UserPromptSubmit` 훅.
- **못 보여 준 것을 말한다.** 원장 끝에 예산에 못 실은 세션을 적고, 잘린 메시지에는 전체 길이를 붙인다. 그래서 모델이 짐작하지 않고 더 찾아본다.
- **사용자가 말한 것과 에이전트가 짐작한 것을 나눈다.** 모든 상태 항목은 `confirmed` 아니면 `inferred` 다. 0.9.3 부터는 사용자 발화를 남기는 뱅크에서, 인용이 사용자가 실제로 친 말과 맞을 때만 `confirmed` 로 저장한다. 바뀐 내용은 버전으로 남고, 원문은 덧붙이기만 하며, 과거 어느 시점의 상태든 복원할 수 있다.
- **모든 수치를 검증할 수 있다.** 모든 실행의 모든 답을 공개했고, 검색 지표는 LLM 없이 무료로 돌린다.

## 약한 곳 (실측)

- **Claude Code 훅은 위 수치보다 작은 원장을 붙인다.** Claude Code 는 훅 출력이 10,000자를 넘으면 파일로 빼므로 `auto-recall` 은 출력을 9,500자(`recall.maxChars`)로 제한한다. 영어 대화에서는 8,000토큰이 아니라 약 2,300토큰이다. 출시된 훅 명령을 기본값 그대로 써서 같은 500문항을 같은 날(2026-12-21) 네 번 돌리면 v0.9.9 은 **81.4%, 83.4%**, v0.9.7 은 76.8%, 77.4% 였다(짝 비교 p = 0.019, 0.0011; [v0.9.9 r1](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.9-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.9-r2-haiku-5-5.jsonl), [v0.9.7 r1](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.7-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.7-r2-haiku-5-5.jsonl)). 8k 원장을 그대로 붙였을 때는 89.2~90.6% 다(2026-12-17). 같은 훅 출력도 날에 따라 80.6~85.2% 로 달라서 같은 날 실행끼리만 비교한다([자세히](bench/longmemeval/README.md#v099-against-v097-on-the-same-day-2026-12-21)). v0.9.7 에서 오답 대부분은 근거를 찾았지만 상한 때문에 잘린 경우였다. 그래서 v0.9.9 은 상한에 걸릴 때 에이전트 답 발췌를 좁히고, 근거 메시지가 모두 실린 문항이 답할 수 있는 470문항 중 308 에서 380 으로 늘었다([자세히](bench/longmemeval/README.md#v099-where-the-evidence-is-lost-and-the-hook-path-2026-12-17)). 근거가 모두 실린 문항은 약 95% 를 맞혔다. 이 경로에서는 multi-session 이 여전히 가장 약하다(2026-12-21 에 64.0%). 여러 세션이 필요한 질문은 `context_recall` 을 더 큰 `budget` 으로 부른다. 9,500자 상한은 훅에만 걸린다.
- **여러 턴 대화(LoCoMo)는 단일 질문보다 낮고, 여기서도 상한 때문에 손해를 본다.** 이어지는 세션 30개, 300문항에서 매 프롬프트 회상은 2회 74.0%·72.0%, 기본 이후 프롬프트 방식은 72.7%·74.0% 였다. 9,500자 상한을 끄면 같은 문항에서 80.0%·77.0% 였고(매 프롬프트 회상의 짝 비교 p = 0.003), 상한을 넣기 전에 잰 79.7% 와 맞는다. [r1](bench/locomo/results/v0.9.7-r1-haiku-5-5.jsonl) · [r2](bench/locomo/results/v0.9.7-r2-haiku-5-5.jsonl)
- **선호 질문.** single-session-preference 가 가장 약하다. 위 6회에서 63~77% 였고, 대화 전체는 83% 였다. 같은 모델로 기억만 바꾼 비교에서는 Hindsight 를 포함해 모든 기억이 47~53% 였다.
- **어휘 검색만 한다.** 근거의 낱말을 피해서 바꿔 쓴 질문 430개에서 8k 원장이 근거를 모두 보여 준 비율은 52.6% 였다(원래 질문 90.9%). `queries` 에 낱말 묶음을 함께 주면 87.7% 로 돌아온다([자세히](bench/longmemeval/paraphrase-preregistration.md)). 함께 들어 있는 훅으로 Haiku 5.5 가 맞힌 비율은 바꿔 쓴 질문 63.5%, 같은 430문항의 원래 질문 84.9%·85.8% 였고, 바꿔 쓴 질문의 68% 에서는 모델이 다시 검색했다. 바꿔 쓰면서 사라진 근거 낱말의 약 3분의 2 는 다른 말로 풀어 쓴 것이고, 4분의 1 은 상위어·하위어, 10분의 1 은 동의어였다. 그래서 동의어 사전이 닿을 수 있는 것은 많아야 3분의 1 이다. WordNet 동의어 표를 넣어 보니 바꿔 쓴 질문은 1.6%p 올랐지만 원래 질문은 1.9%p 떨어져서 넣지 않았다. 훅 원장 끝에 "낱말 묶음으로 다시 찾으라"는 안내 한 줄을 붙여 보았지만 이것도 나아지지 않았다(62.3% 대 63.5%)([원인과 후보](bench/longmemeval/paraphrase-fixes.md)).
- **예전 대표 수치는 조금 높았다.** 2026-12-04 와 12-07 의 92.6%·92.0% 실행은 세션을 데이터셋 원래 이름으로 저장했고 예전 코드였다. v0.9.7 실행은 중립 이름을 쓴다. v0.9.7 첫 실행과 짝지어 비교하면 차이는 유의하지 않았고(p = 0.31, 0.68), Codex 짝 비교에서도 이름은 점수에 잴 수 있는 차이를 만들지 않았다([자세히](bench/longmemeval/README.md#paired-codex-evaluation)). 인용할 수치는 v0.9.7 이다.

## 벤치마크: LongMemEval

![LongMemEval-S: 정확도와 문항당 답변 비용, 이 기억 대 대화 전체를 프롬프트에 넣기](bench/longmemeval/chart.svg)

[LongMemEval](https://github.com/xiaowu0162/LongMemEval)(ICLR 2025)은 사용자의 지난 대화 세션에 대해 500개 질문을 한다. S 세트는 질문마다 세션 약 48개(메시지 약 490개, 약 115k 토큰)가 붙는다. 모든 메시지를 원문 그대로 저장했고 이때 **LLM 을 부르지 않았다**. 답할 때는 질문 문장으로 먼저 검색하고, 그 결과인 16k 토큰짜리 "기억 원장"을 프롬프트에 붙인다. 함께 들어 있는 `UserPromptSubmit` 훅도 같은 검색을 하지만, Claude Code 에서는 출력이 9,500자로 제한된다([약한 곳](#약한-곳-실측)). 모델은 도구 두 개로 더 찾거나 펼쳐 볼 수 있다.

### v0.9.7 재측정 (2026-12-17)

S 500문항 전부, Haiku 5.5 가 답변 규칙과 함께 답하고 Sonnet 5.5 가 채점했다. 세션은 중립 이름(`S000001` …)으로 저장했다. 실행마다 [results/v0.9.7/](bench/longmemeval/results/v0.9.7/) 에 파일 하나씩 있다.

| LongMemEval-S, Haiku 5.5 | 16k 원장, 3회 | 8k 원장, 3회 | 훅 명령(9,500자), 2회 | 대화 전체, 2회 |
|---|---|---|---|---|
| **정확도** | **91.4 / 90.6 / 90.8%** | **90.6 / 90.0 / 89.2%** | 78.4 / 77.4% | 92.6 / 92.4% |
| single-session-user | 95.3–98.4% | 95.3–96.9% | 90.6–93.8% | 95.3% |
| single-session-assistant | 96.4–98.2% | 98.2% | 96.4–100% | 100% |
| single-session-preference | 63.3–70.0% | 73.3–76.7% | 60.0% | 83.3% |
| multi-session | 82.6–86.0% | 80.2–83.5% | 56.2–57.0% | 84.3% |
| knowledge-update | 100% | 95.8–98.6% | 91.7–93.1% | 100% |
| temporal-reasoning | 90.6–91.3% | 88.2–91.3% | 74.8–75.6% | 92.9% |
| 기권(abstention) | 93.3% | 86.7–93.3% | 86.7–93.3% | 96.7% |
| 근거 메시지가 원장에 모두 실림 (답할 수 있는 470문항 중) | 461 | 442 | 308 | (전부) |
| 문항당 입력 토큰 중앙값 | 3.26만 | 2.23만 | 1.49만 | 16.85만 |
| 저장할 때 LLM 호출 | 0 | 0 | 0 | |

- **v0.9.9 훅 명령:** 81.4 / 83.4%, 같은 날(2026-12-21) v0.9.7 은 76.8 / 77.4% (짝 비교 p = 0.019, 0.0011; multi-session 64.0%, temporal-reasoning 82.3%). 답할 수 있는 470문항 중 380 문항에서 근거 메시지가 모두 실렸다([자세히](bench/longmemeval/README.md#v099-against-v097-on-the-same-day-2026-12-21)). 위 표의 훅 열은 2026-12-17 의 v0.9.7 수치다. 같은 v0.9.9 훅 출력이 2026-12-17 에는 84.0 / 85.2%, 2026-12-18 에는 80.6% 였다.
- **실행 간 잡음.** 같은 구성을 두 번 돌리면 24~35문항의 판정이 바뀌었다. 같은 구성끼리는 어느 두 실행도 유의하게 다르지 않았다(p ≥ 0.50).
- **16k 대 8k:** 평균 1%p 차이이고, 아홉 가지 짝 비교 어디에서도 유의하지 않았다(p = 0.09~1.0). 8k 는 문항당 입력 토큰이 1만 개 적다.
- **대화 전체와 비교:** 여섯 짝 비교 모두 16k 가 1.0~2.0%p 뒤졌고(p = 0.12~0.51), 입력 토큰은 5.2분의 1 이었다. 대화 전체 열의 유형별 수치는 1회차다.
- **이후 프롬프트**(질문이 세션의 이후 프롬프트로 들어온 경우, `laterBudget` 8000): 87.2%, 85.2%([r1](bench/longmemeval/results/v0.9.7/s500-later-w10-b8000-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.7/s500-later-w10-b8000-r2-haiku-5-5.jsonl)). 2026-12-08 에는 85.8% 였다.
- **LongMemEval-M** 100문항 표본: 16k 84.0%, 32k 86.0%([16k](bench/longmemeval/results/v0.9.7/m100-ledger16k-guide-haiku-5-5.jsonl), [32k](bench/longmemeval/results/v0.9.7/m100-ledger32k-guide-haiku-5-5.jsonl)). 2026-12-04 에는 82.0%, 87.0% 였다.
- **Sonnet 5.5**, 16k, 100문항 표본: 97.0%([파일](bench/longmemeval/results/v0.9.7/s100-ledger16k-guide-sonnet-5-5.jsonl)). 같은 100문항에서 Haiku 는 첫 16k 실행에서 89개를 맞혔다.

### GPT 로 같은 측정 (Codex CLI)

같은 S 500문항을 GPT 가 Codex CLI(`codex exec`, 0.178.0, 모델 `gpt-6.2-sol`, reasoning effort `low`, 구독 로그인)로 답하고, 채점은 **위와 같은 Sonnet 5.5** 가 했다. 그래서 위 Claude 결과와 나란히 놓을 수 있다. 모델은 같은 시스템 글, 질문, 원장, 기억 도구를 받았다([run.mjs](bench/longmemeval/run.mjs), [swap.mjs](bench/longmemeval/swap.mjs) 의 `--reader codex`). 파일은 [results/v0.9.7/](bench/longmemeval/results/v0.9.7/) 의 `gpt-…` 이다.

| LongMemEval-S, 500문항 | GPT (`gpt-6.2-sol`, low) | Claude Haiku 5.5 (위) |
|---|---|---|
| 16k 원장 | **91.4%, 91.0%** | 91.4%, 90.6%, 90.8% |
| 8k 원장 | **91.2%, 91.2% (455/499, 1문항은 계속 응답 없음)** | 90.6%, 90.0%, 89.2% |
| 대화 전체를 프롬프트에 | 93.4%, 88.6% | 92.6%, 92.4% |
| 같은 모델, 기억만 바꿈: 이 저장소 / Hindsight / hybrid-search | **88.0%** / 88.2% / 69.3% (500문항 중 287문항에서 멈춤, 같은 287문항에서 이 기억 83.3%, p < 0.001) | 89.2%, 90.8% / 89.6%, 91.0% / 73.0% |

- **원장의 결과는 다른 모델 계열에서도 유지된다.** GPT 는 16k 원장으로 91.0~91.4%, 8k 로 두 번 모두 91.2% 를 맞혔다. Haiku 는 90.6~91.4%, 89.2~90.6% 였다. 원장 구성의 GPT 실행끼리는 어느 짝도 유의하지 않았다(p ≥ 0.88).
- **GPT 가 읽을 때 Hindsight 와 비교:** 이 기억만 맞힌 문항 21개, Hindsight 만 맞힌 문항 22개(p = 1.0). 문맥은 중앙값 1.48만 토큰 대 4.64만 토큰이었다.
- **GPT 의 대화 전체 조건은 불안정했다.** 같은 조건 두 실행이 93.4% 와 88.6% 로 유의하게 달랐다(35 대 11, p = 0.001). 2회차에는 "model is at capacity" 오류가 났고 답변 시간 중앙값이 7.8초에서 15.0초로 늘었다. 서비스 쪽이 바뀌었는지는 알 수 없다. 16k 원장과 비교하면 1회차는 앞섰고(p = 0.08, 0.09) 2회차는 뒤졌으며(p = 0.06, 0.10), 모두 유의하지 않았다.
- **주의할 점.** 이 PC 의 Codex 는 전역 지침 파일(`~/.codex/AGENTS.md`)을 읽는데, 이 파일이 한국어 답변을 요구한다. 그래서 GPT 는 한국어로 답했고 채점은 한국어 답과 영어 정답을 비교했다. Codex 에는 `--max-turns 12` 같은 턴 제한이 없다. Codex 는 입력 토큰을 다르게 센다(8k 두 실행의 중앙값이 5.69만, 1.78만). 그래서 토큰 수는 비교하지 않는다. 예전 Codex 평가는 GPT 가 직접, 다른 프롬프트로 채점해 16k 원장 93.6% 였다([Paired Codex evaluation](bench/longmemeval/README.md#paired-codex-evaluation)). Sonnet 채점으로는 첫 16k 실행이 91.4% 였으므로(17 대 6, p = 0.035), 채점 모델만 바꿔도 점수가 약 2%p 움직인다.

### 2026-12-04 결과 (데이터셋 세션 이름)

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

2026-12-17 에 v0.9.7 로 다시 재면 S 는 4k / 8k / 16k 에서 85.7% / 94.0% / 98.1%, M 은 8k / 16k / 32k 에서 83.4% / 88.3% / 93.2% 로, 위 표와 0.9%p 안에서 같다([S](bench/longmemeval/results/v0.9.7/retrieval-s.jsonl), [M](bench/longmemeval/results/v0.9.7/retrieval-m.jsonl), 문항마다 한 줄).

M 세트는 문항당 약 150만 토큰으로, 여기서 쓴 모델의 컨텍스트 창보다 크다. 그래서 대화 전체 기준선이 없다. M 기록 하나를 저장하는 데 약 3초(LLM 호출 없음), 검색 한 번에 약 0.2초가 든다.

**LongMemEval-M 을 LLM 으로 돌린 결과** (유형 비율을 맞춘 100문항 표본, Haiku 5.5, 같은 답변 규칙):

| 원장 예산 | 정확도 | 95% 신뢰구간 | multi-session | 입력 토큰(중앙값) | 문항당 답변 비용 |
|---|---|---|---|---|---|
| 16k | 82.0% (82/100) | 73.3–88.3 | 50.0% (12/24) | 32.2k | $0.0075 |
| 32k | 87.0% (87/100) | 79.0–92.2 | 62.5% (15/24) | 53.9k | $0.0139 |

같은 100문항은 S 에서 16k 로 91/100 이었다. 기록이 10배가 되면서 16k 에서 잃은 9문항 중 7문항이 multi-session 이다. 세션 하나만 빠져도 개수가 틀리는 유형이다. 세션 단위 순위가 이 차이를 줄이려고 만든 것인데, 실제 원장에서 재 보니 기대보다 효과가 작았다(아래).

### 세 가지 아이디어

1. **임베딩 없는 순위 어휘 검색.** 두 순위를 RRF 로 융합한다. 하나는 Porter 어간 낱말 색인에 대한 SQLite FTS5 BM25, 다른 하나는 메시지에 들어 있는 검색어의 희귀도 가중치 합이다. 한국어는 조사가 명사에 붙기 때문에 trigram 색인을 거치고, 질의의 서술어 어미는 정규화한다("배포하기" 로 "배포했어요" 를 찾는다). S 에서 정답 세션이 상위 10개 안에 든 문항은 90.9% 다. v0.1 은 31.9% 였다.
2. **사용자 원장.** 일치한 메시지를 한 건씩 발췌해 보여 주면 증거가 잘린다. 발췌 방식에서는 오답 74개 중 45개가 "정답 발화가 화면에 없었던" 경우였다. 원장은 걸린 세션을 통째로 보여 준다. 사용자 발화는 전부 싣고(정답 발화의 94% 가 사용자 발화이고 글자 수로는 전체의 13% 다), 에이전트 답변은 검색에 걸린 대목만 싣는다. 세션은 날짜순이고 요일과 "N일 전"이 붙으며, 마지막 줄에 못 실은 것을 적는다.
3. **답변 규칙.** 증거가 완벽해도 Haiku 는 500개 중 43개를 틀렸다. 대부분 개수를 단정하지 않고 얼버무리거나, 추천 질문에 일반론으로 답하거나, "언급된 적 없음"을 0 으로 답한 경우다. 규칙 여섯 개가 그 43개 중 17개를 되찾았다. 규칙은 [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) 에 있다.

### 한계와 주의할 점

- **Sonnet 수치는 50문항 표본이다.** 한 문항이 2%p 를 움직인다. 규칙의 이전 문구로 Sonnet 을 222문항까지 돌린 부분 실행은 92.3% 였고, 같은 222문항에서 Haiku 는 89.6% 였다.
- **답변 규칙은 이 벤치마크의 오답을 읽고 썼다.** 따로 떼어 둔 검증 세트가 아니다. 그 뒤 문구를 두 번 고쳐 봤지만 점수가 더 낮아 버렸다. 답은 실행마다 달라지기도 한다. Sonnet 오답 17개를 그대로 다시 돌렸더니 12개가 정답이 되었다. 2%p 미만의 차이는 잡음으로 본다. 최종 구성으로 500문항 전체를 세 번 돌린 결과는 92.6%, 90.8%, 92.0% 였고 그사이 원장을 조금씩 고쳤다. 그중 두 실행에서 원장이 똑같았던 339문항 가운데 16문항은 그래도 판정이 바뀌었다.
- **채점 모델은 Claude Sonnet 5.5** 이고 프롬프트는 LongMemEval 공식 채점 프롬프트다. 논문은 GPT-4o 를 썼다. 문항마다 한 번씩만 실행했다.
- **어휘 검색은 다른 낱말로 쓴 것을 못 찾는다.** 답이 있는 S 470문항 중 6문항은 정답 세션과 질문이 검색어를 하나도 공유하지 않는다("siblings" 대 "my brother"). 질문은 범주 이름을 쓰고 기록에는 그 범주에 속한 것의 이름만 있을 때도 마찬가지다. 모델이 다른 낱말로 다시 찾을 수는 있지만 의미 검색은 없다. 이 6문항은 검색을 다듬는 데 쓴 문항에서 센 것이고, LongMemEval 질문은 대개 사용자가 쓴 낱말을 그대로 쓴다. 따로 만든 바꿔 말한 질문 430개에서는 8k 원장에 근거가 모두 실린 비율이 49.5% 였다(원래 질문 90.9%). 에이전트가 쓴 낱말 묶음(`queries`)으로 한 번 더 찾으면 91.6% 로 돌아왔고, 토큰은 두 배 들었다. 사전 등록한 후속 실험에서는 검색 전에 쓴 낱말 묶음 2~3개를 첫 호출에 함께 보냈다. 바꿔 말한 질문은 87.7% 였고, 원래 질문도 90.9% 에서 93.7% 로 올랐다. 8k 원장 하나로 잰 결과이고 근거를 잃지도 않았다. 그래서 모든 `context_recall` 호출에 `queries` 를 넣는 것이 맞다. 모델 없이 훅이 상위 결과의 낱말로 검색을 넓히는 방법(의사 적합도 피드백)은 기각했다. 바꿔 말한 질문에서 +3.7%p, 원래 질문에서 −1.9%p 였다. 바꿔 말한 질문은 근거의 낱말을 일부러 피해 썼으므로 스트레스 시험이며, 재검색 모델은 원래 낱말을 자주 되짚어 냈다. 실제 에이전트가 다시 찾는 비율은 아직 재지 않았다([방법과 결과](bench/longmemeval/paraphrase-preregistration.md)). 0.9.9 에서 원인을 나눠 보니 영어 낱말의 형태 변화와 숫자 표기는 거의 원인이 아니었다(porter 어간 처리가 이미 맞춘다). WordNet 동의어 표는 상위어·하위어 한 단계를 더한 것까지 시험했으나, 원래 질문에서 답이 든 발화를 8k 원장 밖으로 밀어내서 기각했다([원인과 후보](bench/longmemeval/paraphrase-fixes.md)).
- **한국어 서술어 어미는 질의 쪽에서만 맞춘다.** 0.9.9 부터 질의의 한국어 서술어를 정규화한다("배포하기" → "배포", "고치기" → "고치"·"고쳐"·"고쳤"). 그래서 "배포했어요"·"고쳤습니다" 를 찾는다. 시험 질의 30개에서 목표 문장이 상위 3위 안에 든 경우가 11개에서 29개로 늘었다([시험 문항](bench/korean-forms/)). 색인은 바뀌지 않는다. `focus` 원장의 검색(훅 기본값, 그리고 권장 설정 `"ledger": "focus"` 의 `context_recall`)에만 적용하고, `session`·`hits` 원장과 상태 항목 검색에는 적용하지 않는다. 어간이 한 글자인 경우("빼기")와 어간 모양이 바뀌는 불규칙 동사("만들다" → "만든")는 다루지 못한다. 시험 문항은 이 변경을 위해 만든 것이고, 독립된 한국어 벤치마크는 없다.
- **기록이 길어지면 예산이 더 필요하다.** M 행이 보여 주는 대로다. 오프라인 실험(M 118문항, 원장을 단순화한 모형)에서는 세션 순위에 세션 단위 BM25 를 더하면 8k 증거 완전성이 87.3% → 93.2% 로 오를 것으로 보였다. 지금 원장에 구현해(스키마 변경 없음) M 의 답 있는 470문항 전체로 재 보니 사전 등록한 기준에 못 미쳤다: 8k 83.4% → 84.9%(p = 0.12), 16k 88.3% → 89.1%. 4k 에서는 70.2% → 73.2%(p = 0.024)로 올랐지만 4k 는 사전 등록한 지표가 아니었다. 넣지 않았다([#7](https://github.com/kimseungdae/agent-longterm-context/issues/7)).
- **토큰 예산은 글자 수 기반 추정이다.** 이 데이터에서 실제 토큰은 추정의 약 1.4배였고, Claude Code CLI 가 호출마다 약 1만 토큰을 더 쓴다(기준선도 같다).
- **다른 시스템은 각자의 수치를 발표한다.** 예를 들어 Hindsight 는 기술 보고서(arXiv 2512.12818)에서 답변 모델에 따라 83.6~91.4%, 공개 페이지에서 94.6% 를 보고한다. 답변 모델과 채점 모델이 달라 위 표와 직접 비교할 수 없다.
- 이 벤치마크는 원문 회상만 쓴다. 상태 연산은 쓰이지 않았다.

재현 방법, 채점 프롬프트, 모든 실행의 모든 답: [bench/longmemeval/](bench/longmemeval/).

---

## 빠른 설치 자세히

필요한 것: **Node.js 22.13 이상**. 외부 npm 패키지 없음(`npm install` 불필요).

### 에이전트에게 맡길 때

에이전트에게 이렇게 말한다.

```
https://github.com/kimseungdae/agent-longterm-context 를 clone 하고 AGENTS.md 의 설치 절차를 따라 설치해 줘. 뱅크 이름은 my-project.
```

에이전트용 절차(번호 매긴 명령, 확인 방법, 도구 사용 규칙)는 [AGENTS.md](AGENTS.md) 에 있다.

### 코딩 환경 권장 설정 (v0.8.0)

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

- **정밀도 게이트**(기본 켬): 자동 회상은 질의의 흔한 낱말로만 걸린 상태 항목·원문 세션·작업 흔적을 붙이지 않고, 제목만 한 줄(`Possible matches (weak, not attached)`, 이후 프롬프트는 기존의 약하게 맞은 항목 줄)로 남긴다. 모두 약하면 `context_recall` 을 부르라는 짧은 `<memory pointer>` 만 붙인다. 강하게 맞은 기억은 전처럼 붙는다. 끄려면 `recall` 에 `"gate": false`, 또는 `ALC_RECALL_GATE=off`, `--no-gate`. 기준을 고정하려면 `"gate": {"minSupport": 5, "minTermWeight": 2.5}`.

ALC 자체는 **LLM을 전혀 호출하지 않고** 현재 클라이언트에서 사용 중인 모델(Opus·Sonnet·`gpt-6.2-sol` 등)에 이 기억 원장을 붙여 줍니다. 경량 모델 기준 LongMemEval-S 50문항 `focus @6k` 실측에서도 `gpt-6-luna` (`low`) 88.0%, `claude-haiku-5-5` 86.0%를 기록했습니다.

### 직접 설치할 때

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # 마지막 줄 "모두 통과"
npm test                         # 선택

# Claude Code 에 등록 (이 프로젝트에서만)
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

이어서 자동 회상 훅을 건다. 벤치마크가 측정한 구성이 이것이다. 프로젝트의 `.claude/settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank my-project --log --budget 8000" } ] }
    ]
  }
}
```

사용자가 보내는 글마다 먼저 검색해 원장을 붙이고, `--log` 는 그 글을 저장해 다음 세션에서 찾을 수 있게 한다. 첫 프롬프트 예산 기본값은 8,000 이다(0.7.0 전에는 4,000). 4k~32k 를 재 보면 8k 에서 토큰당 이득이 꺾인다. 답 있는 LongMemEval 문항 중 근거가 원장에 전부 실린 비율은 4k→8k 에서 85.7%→94.0%(S), 70.2%→83.4%(M)로 오르고, 그 뒤로는 토큰당 약 4분의 1 속도로 오른다(16k 에서 S 98.1%, M 88.3%). 4k 의 답변 정확도는 88.0~89.2%, 16k 는 92.0~92.6% 였다. 벤치마크는 16,000 을 썼다. 다른 클라이언트(Codex, Cursor), 범위(scope), 세션 시작 때 상태를 넣는 SessionStart 훅은 [docs/clients.md](docs/clients.md). 0.6.0 부터 훅은 세션마다 첫 프롬프트에서 한 번 크게 회상한다(`recall.firstPromptOnly`, 기본 켬). 그 뒤 프롬프트는 다시 검색하지만, 이 대화에 없는 새 기억이 강하게 맞을 때만(가중치 `laterMinWeight` 이상. 기본값은 뱅크 크기에 따라 4.5~20) `laterBudget`(기본 8000)으로 붙이고, 아니면 `context_recall` 을 쓰라는 한 줄 안내만 붙인다. 이후 프롬프트에서 상태 항목은 프롬프트와 서로 다른 낱말이 2개 이상 맞을 때만 본문으로 붙고, 한 프롬프트에 3개까지다. 나머지 일치 항목은 한 줄 포인터(`#id 제목`)로 5개까지 보이고, 그 뒤는 `+N more` 로 건수만 적는다. 같은 포인터는 세션에 한 번만 보인다. 실제 프롬프트 150개를 시점 차단으로 재생하니 본문 항목이 252개에서 114개로(33.0k 에서 15.3k 토큰) 줄었고, 포인터나 건수 없이 빠진 일치 항목은 167건에서 0건이 됐다([CHANGELOG](CHANGELOG.md#091--2026-12-11)). 실제 세션에서 매 메시지 회상보다 약 72% 적게 붙인다. 붙일 때의 정확도는 LongMemEval(92.0% 대 93.8%)과 다중 턴 LoCoMo(92.0% 대 92.0%)에서 매 메시지 회상과 같다. 매 메시지 크게 회상하려면 `<ALC_HOME>/config.json` 에 `"firstPromptOnly": false` 를 넣거나 `--every-prompt` 를 준다. 첫 프롬프트에는 질의와 상관없이 같은 git 프로젝트의 직전 사람 세션 끝부분(마지막 요청과 최종 답, 최대 `continuationBudget` 1,400 토큰)도 먼저 붙는다. 실제 대화 기록을 재생해 보니 첫 프롬프트 검색은 이어 가던 작업을 한 번도 찾지 못했고, 이 칸은 9세션 중 8세션에서 찾았다. 끄려면 `"continuation": false`. 모든 평가: [bench/session-recall/README.md](bench/session-recall/README.md).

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

도구 정의(제목·설명·입력 스키마)와 MCP 서버 안내문은 영어로 쓰고, 도구 출력 본문은 한국어로 쓴다(구역 제목과 `10일 전` 같은 라벨). 벤치마크는 이 라벨로 돌렸다.

---

## 개념

### 1. 원문 보존, 순위 검색, 원장

원문(`events`)은 덧붙이기만 한다(수정·삭제를 트리거로 막는다). `context_recall` 은 상태 항목·probe·원문을 함께 검색하고, 원문은 원장으로 돌려준다(위 "세 가지 아이디어"). `context_read` 는 메시지 전문과 같은 세션의 앞뒤 발화를 펼친다. 검색은 한국어·영어 어휘 검색이고 의미(임베딩) 검색은 아니다. 한국어 조사가 붙어도 찾는다("토큰은" ↔ "토큰을"). `focus` 원장에서는 서술어 어미가 달라도 찾는다("배포하기" ↔ "배포했어요").

**티켓 이어하기와 인계 노트 (0.9.6).** 보드가 첫 프롬프트 머리에 `[티켓 세션 DEMO-42]`를 붙이면 자동 회상의 이전 세션 칸은 같은 프로젝트·티켓의 기록에서 고른다. 같은 티켓의 이력이 없으면 이 칸을 생략한다. 일반 세션은 일반 세션을 이어간다. 검색 결과에 실린 긴 인계 노트는 일치 대목을 읽고, 더 필요하면 표시된 발화 ID를 `context_read`로 펼칠 수 있다.

**과거 기록 검색 (0.9.5).** 같은 문장이 여러 프로젝트나 날짜에 등장해도 `focus`는 지정한 범위 안의 원문을 찾는다. 배포 기록에서 커밋만 달라진 경우 옛 커밋으로도 검색할 수 있다. 업데이트 전에 뱅크를 백업하고 MCP 클라이언트를 재시작한다. 기존 뱅크를 처음 열면 원문으로 패시지 색인을 다시 만든다(스키마 4). 489 MB 뱅크 복사본에서는 9.4~19.9초가 걸려 훅 제한 시간(`examples/claude-settings.json` 의 `UserPromptSubmit` 15초, Pi·Hermes 연동의 회상 10초)보다 길었다. 0.9.9부터는 원문 1,000건마다 커밋하고 멈춘 곳에서 이어 간다. 훅은 갱신에 약 4초(대화 기록 가져오기는 20초)까지만 쓰고, 기억을 찾지 않았다는 안내 한 줄을 붙인 뒤 끝난다. 다음 프롬프트들이 이어서 갱신하고, 프로세스가 강제로 끝나도 잃는 것은 진행 중이던 한 덩어리뿐이다. 한 번에 끝내려면 훅 밖에서 뱅크를 연다(`node bin/alc.mjs state --bank <BANK>`). `alc doctor` 가 갱신이 남은 뱅크를 알려 준다([측정](bench/perf/README.md#schema-upgrade-on-a-large-bank-2026-12-18)). 갱신은 한 방향이다. 이전 버전은 스키마 4 뱅크를 열지 못하므로, 되돌리려면 백업을 복원한다.

**틀 줄 (0.9.4).** 중계기·보드가 붙이는 머리말과 세션 안내처럼 사용자 발화마다 같은 모양으로 반복되는 줄은 내용이 아니다. 자동 회상 훅은 이전 사용자 발화 3개 이상에 같은 낱말 머리로 있는 줄을 검색어에서 뺀다. 그런 줄 바로 옆 줄(빈 줄 건너뜀)은 두 번만 반복됐거나 "사용자 의견:" 같은 짧은 이름표여도 뺀다. 회상 결과에 원문을 실을 때는 최근 사용자 발화·노트 400개 중 3개 이상에 있는 5낱말 이상 줄을 `[틀 N줄 접음]` 한 줄로 접고, 틀 줄에만 걸린 발화는 싣지 않는다. 접고 나서 남는 글이 없는 발화는 접지 않는다. 저장된 원문은 그대로이고 `context_read` 로 전문을 본다. 숫자는 같은 낱말로 보므로 시각·id·티켓 번호만 다른 줄도 같은 틀이다.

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

**출처 검사 (0.9.3).** 확정 항목은 세션마다 첫머리에 자동으로 붙는다. 그래서 에이전트가 도구 결과나 웹 페이지에서 읽은 글이 사용자의 확정 규칙으로 저장되면 안 된다. 자동 회상 훅(`--log`)과 대화 기록 가져오기는 자기가 남긴 사용자 발화를 신뢰 원문으로 표시한다(`event_trust`). 검사는 훅(`--log`)이 남긴 신뢰 사용자 발화가 뱅크에 있을 때 켜진다. 대화 기록 가져오기는 턴이 끝난 뒤에 표시하므로, 그것만 있으면 같은 턴에 사용자 말을 그대로 인용한 기록도 낮아지기 때문이다. 한 번이라도 훅이 남긴 발화가 있으면 그 뱅크를 쓰는 모든 클라이언트에서 검사가 계속 켜진다. 그래서 같은 뱅크를 쓰는 클라이언트는 모두 `--log` 를 쓰거나 모두 쓰지 않는다. 섞어 쓰거나 나중에 `--log` 를 뺐다면 `<ALC_HOME>/config.json` 에 `"provenance": "off"` 를 넣고 MCP 클라이언트를 다시 시작한다(MCP 서버는 시작할 때 설정을 읽는다). 검사가 켜지면 `context_apply` 로 넣는 confirmed `ADD`·`UPDATE` 는 사용자가 실제로 친 말을 출처로 가져야 한다. 출처는 `events` 로 준 신뢰 원문 id 이거나, 모든 줄이 신뢰 사용자 발화 안에 그대로 있는 `event` 다. 대조할 때 따옴표·공백·대소문자·앞머리 `[꼬리표]` 는 무시한다. 출처가 확인되지 않으면 `inferred` 로 저장해 자동 주입에서 빠지고, 결과 글에 그 사실을 알린다. 이런 출처 없는 `CONFIRM` 은 거절한다. `context_log`·`context_apply` 로 들어온 원문은 신뢰하지 않는다. 이 검사는 인용한 말이 사용자에게서 나왔다는 것만 확인한다. 항목 본문이 그 말을 옳게 옮겼는지는 이력에서 출처와 나란히 보고 판단한다. 훅이 남긴 발화가 없는 뱅크는 검사하지 않는다. 0.9.3 이전에 남은 발화와 Pi·Hermes 연동이 `alc log` 로 남긴 발화는 신뢰 원문으로 표시되지 않아, 검사가 켜지면 그 confirmed 기록은 inferred 로 저장된다. 지은이 뱅크에서 잰 결과는 이렇다. 이 검사 전에 에이전트가 남긴 confirmed 연산 44건 중 21건이 통과하고 23건은 inferred 로 저장됐을 것이다. 23건 가운데 8건은 사용자 말을 인용한 뒤 같은 인용에 에이전트 설명을 덧붙였다(이제 설명은 `reason` 에 쓴다). 10건은 질문 도구의 답으로, 대화 기록 가져오기가 이미 confirmed 로 포착한다. 4건은 발화 기록을 켜기 전 것이고, 1건은 에이전트 자신의 메모를 출처로 댔다.

**기계 프롬프트.** 사용자 줄 가운데 사람이 아니라 도구가 쓴 글이 있다. Claude Code 하위 에이전트 보고와 다른 세션이 보낸 메시지(훅에는 `<agent-message …>`·`<cross-session-message …>` 로 시작해 들어오고, 대화 기록에는 앞에 `Another Claude session sent a message:` 가 붙는다), `<task-notification>`, Orca 가 보내는 프롬프트다. 자동 회상은 이 글에 돌지 않고, 대화 기록 가져오기는 저장하지 않으며, 원장에도 넣지 않는다. 글 맨 앞만 보므로, 사람이 글 중간에 이 태그를 인용한 프롬프트는 그대로 회상한다. 직접 쓰는 자동화 도구가 보내는 프롬프트는 `<ALC_HOME>/config.json` 에 접두어로 더한다.

```json
"machinePrompts": [ { "prefix": "Work only the assigned item", "kind": "worker" } ]
```

접두어로 시작하는 사용자 줄(앞 공백 무시)도 같게 다룬다. `kind`(`worker` 또는 `automation`)를 주면 이어하기도 그 글로 시작한 세션을 고르지 않는다. 쓸 때의 패시지 색인은 코드에 넣은 목록만 보므로 설정한 접두어가 색인을 바꾸지 않는다. 바꾼 뒤에는 MCP 클라이언트를 다시 시작한다.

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
| `context_recall` | 상태 항목·probe·원문 순위 검색. 원문은 원장으로 돌려준다. 시간 범위, 예산. `queries` 로 에이전트가 고른 낱말 묶음(동의어·상위어·하위어·구체적 이름)을 더한다. 0.9.2 부터 도구 설명·서버 안내·훅 알림이 첫 호출부터 매번 2~3개를 함께 주라고 안내한다([측정](bench/longmemeval/paraphrase-preregistration.md#follow-up-results-2026-12-11)). `skip_sessions` 로 이미 본 세션을 뺀다 |
| `context_read` | 원문 전문과 같은 세션의 앞뒤 발화 |
| `context_log` | 원문만 남기기 |
| `context_state` | 현재(또는 `at` 시점) 이해 상태를 토큰 예산 안에서 |
| `context_apply` | 상태 연산 여러 개를 원자 적용, 근거 발언(`event`)을 출처로 연결 |
| `context_history` | 한 항목의 모든 버전·연산·이유·관계·출처 |
| `context_probe` | 답하지 못한 질문 등록, 답 위치 연결 |
| `context_diff` | 두 시점 사이 상태 차이 |

CLI 에는 훅용 `alc auto-recall` 이 더 있다. 입력 형식은 [AGENTS.md](AGENTS.md) §3, 동작 세부는 [docs/implementation.md](docs/implementation.md).

---

## 다른 기억 도구와 비교

### 한눈에 보기

각 프로젝트의 공식 문서를 2026-12-17 에 읽고 정리했다. 여기서 직접 확인한 것은 왼쪽 열뿐이고, 나머지 열은 링크한 문서의 요약이다.

| | agent-longterm-context | [Mem0](https://github.com/mem0ai/mem0) (오픈 소스) | [Zep](https://www.getzep.com/) / [Graphiti](https://github.com/getzep/graphiti) | [Letta](https://github.com/letta-ai/letta) (MemGPT) | [LangMem](https://github.com/langchain-ai/langmem) | [Hindsight](https://github.com/vectorize-io/hindsight) | [Claude Code 기억](https://code.claude.com/docs/en/memory) |
|---|---|---|---|---|---|---|---|
| 저장할 때 LLM 호출 | **없음** | 있음: 사실 추출([quickstart](https://docs.mem0.ai/open-source/python-quickstart), 기본 `gpt-5-mini`) | 있음: "You supply the graph database, LLM, and embedder" | 있음: 에이전트가 도구 호출로 기억 블록을 고친다 | 있음: 백그라운드 관리자가 "extracts, consolidates, and updates" | 있음: "retain uses an LLM to extract key facts" | 모델이 직접 마크다운 파일을 쓴다 |
| 임베딩 | **없음** (어휘 검색: BM25 + 희귀도 가중 포함도) | 있음 (기본 `text-embedding-3-small`) | 있음 | 보관 기억(archival)이 벡터 저장소 | LangGraph 저장소의 색인으로 | 있음 (의미 + BM25 + 그래프 + 시간) | 없음 |
| 띄워야 하는 것 | **뱅크마다 SQLite 파일 하나**, Node 22 내장, npm 의존성 0 | Python, 기본 Qdrant + SQLite, 기본 OpenAI 키 | Python 3.11+, 그래프 DB(Neo4j, FalkorDB, Neptune, Relate 중 하나) | Letta 서버 | Python, LangGraph 저장소(메모리 또는 Postgres) | PostgreSQL + pgvector, 또는 Docker 안의 내장 Postgres | Claude Code 에 내장 |
| 원문 보존 | **모든 메시지, 덧붙이기만 함** | 뽑은 사실과 변경 이력 | 확인하지 않음 | 지난 메시지(recall memory) | 뽑은 기억 | 뽑은 사실과 관찰 | 모델이 적어 둔 것만 |
| 모델이 답하기 전 회상 | **`UserPromptSubmit` 훅, LLM 호출 0** | API 호출 | API 호출 또는 참조용 MCP 서버 | 에이전트가 도구로 검색 | 에이전트가 도구로 검색 | 훅 또는 API | 시작할 때 `CLAUDE.md` 와 `MEMORY.md` 앞 200줄·25 KB 를 읽음, 검색 없음 |
| 확정과 추론 구분 | **모든 상태 항목에 필수, `confirmed` 는 사용자 발화와 대조** | 문서에 없음 | 문서에 없음 | 문서에 없음 | 문서에 없음 | 문서에 없음 | 문서에 없음 |
| 라이선스 | MIT | Apache-2.0 | Apache-2.0 | Apache-2.0 | MIT | MIT | Anthropic 약관 (Claude Code 일부) |

"문서에 없음"은 위에 링크한 문서에서 언급을 찾지 못했다는 뜻이며, 그 기능이 없다는 뜻은 아니다.

### 다른 프로젝트가 공개한 수치 (직접 비교 불가)

프로젝트마다 답변 모델, 채점 모델, 측정 방식이 달라서 이 수치끼리, 또는 이 저장소 수치와 순위를 매길 수 없다. 조건을 읽을 수 있도록 출처와 함께 적는다.

| 프로젝트 | 공개 수치 | 공개된 조건 |
|---|---|---|
| Mem0 | LongMemEval 94.4% (472/500), LoCoMo 92.5% | Mem0 플랫폼, top-200 검색([memory-benchmarks](https://github.com/mem0ai/memory-benchmarks), [연구 페이지](https://mem0.ai/research-3)). 플랫폼 표에는 답변·채점 모델이 적혀 있지 않다. 오픈 소스를 직접 띄우고 GPT-5 로 추출·답변·채점한 결과는 91.0% |
| Zep | LongMemEval-S 유형별 수치, 예: temporal reasoning 62.4% (대화 전체 45.1%) | GPT-4o 답변, 이름을 밝히지 않은 LLM 채점, 2025년([블로그](https://www.getzep.com/blog/state-of-the-art-agent-memory/), [논문](https://arxiv.org/abs/2501.13956)) |
| Hindsight | LongMemEval-S 94.6% | Gemini 3.1 Pro 답변, Agent Memory Benchmark([AMB](https://github.com/vectorize-io/agent-memory-benchmark)) |
| Letta | LongMemEval 수치를 찾지 못했다. LoCoMo 파일 시스템 실험 글은 여기서 읽지 못했다(HTTP 403) | |
| LangMem, Claude Code 기억 | 공개한 벤치마크 수치 없음 | |
| **이 저장소** | LongMemEval-S 90.6~91.4% (3회) | Haiku 5.5 답변, Sonnet 5.5 가 공식 프롬프트로 채점, 16k 원장을 그대로 붙임([위](#핵심-수치-v097-2026-12-17-측정)) |

같은 조건으로 비교할 수 있었던 것은 Hindsight 뿐이다. AMB 가 문항마다 Hindsight 가 찾아 준 문맥을 그대로 공개하기 때문이다. Mem0, Zep, Letta, LangMem 은 500문항 기록을 저장하려면 LLM 이 필요하고(Mem0 와 Zep 은 기본값이 OpenAI 키), 그래서 돌리지 않았다.

### 실측: 같은 모델이 읽고, 기억만 바꿨을 때

답변 모델이 다르면 공개 정확도를 비교할 수 없다. 그래서 기억만 바꿨다. AMB 는 문항마다 각 시스템이 찾아 준 문맥을 공개한다. 그 문맥과 이 저장소의 16k 원장을 AMB 의 LongMemEval 답변 프롬프트(그대로 복사)에 넣어 Claude Haiku 5.5 가 답하고, 공식 LongMemEval 채점 프롬프트로 Sonnet 5.5 가 매겼다. LongMemEval-S 500문항 전부, 2026-12-17 v0.9.7 로 기억마다 2회(hybrid-search 는 1회).

| | agent-longterm-context | Hindsight | hybrid-search (AMB 기준선) |
|---|---|---|---|
| **정확도, 1회 / 2회** | **89.2% / 90.8%** | **89.6% / 91.0%** | **73.0%** |
| 95% 신뢰구간, 1회 | 86.2–91.6 | 86.6–92.0 | 68.9–76.7 |
| 문항당 문맥 (중앙값, 글자 / 4) | **1.48만 토큰** | 4.64만 토큰 | 2.60만 토큰 |
| 저장할 때 하는 일 | SQLite 삽입, LLM·임베딩 없음 | LLM 추출 | 밀집 + 희소 임베딩 |
| 500문항 기록 전부 저장 시간 | **1.1분** (2026-12-07 실행, 노트북 한 대) | 8.4시간 (AMB 공개 실행) | 16.1시간 (AMB 공개 실행) |
| 문항당 검색 시간 (중앙값) | 22 ms (2026-12-07 실행, 프로세스 안) | 675 ms (공개, HTTP) | 1,218 ms (공개) |

파일: [alc r1](bench/longmemeval/results/v0.9.7/swap-s500-alc-r1-haiku-5-5.jsonl) · [alc r2](bench/longmemeval/results/v0.9.7/swap-s500-alc-r2-haiku-5-5.jsonl) · [Hindsight r1](bench/longmemeval/results/v0.9.7/swap-s500-hindsight-r1-haiku-5-5.jsonl) · [Hindsight r2](bench/longmemeval/results/v0.9.7/swap-s500-hindsight-r2-haiku-5-5.jsonl) · [hybrid-search](bench/longmemeval/results/v0.9.7/swap-s500-hybrid-search-r1-haiku-5-5.jsonl)

- **Hindsight 와는 잴 수 있는 차이가 없다.** 2회씩 돌린 네 가지 짝에서 한쪽만 맞힌 문항은 19 대 21, 15 대 24, 23 대 17, 16 대 17 이었다(정확 McNemar p = 0.88, 0.20, 0.43, 1.0). 같은 기억을 같은 모델로 두 번 돌려도 24문항의 판정이 바뀌었으므로, 실행 간 잡음이 차이만큼 크다. 모델이 이 기억에서 받은 글은 Hindsight 의 약 3분의 1 이었다.
- **임베딩 기준선과는 차이가 크고 유의하다.** 이 기억만 맞힌 문항이 97·100개, hybrid-search 만 맞힌 문항이 16·11개였다(p < 10⁻¹¹). 주로 temporal reasoning(89.8~92.9% 대 44.1%)과 knowledge update(98.6~100% 대 70.8%)에서 났다.
- **유형별로는 서로 앞서는 곳이 다르다.** 이 기억은 knowledge update(98.6~100% 대 95.8~97.2%)와 기권 문항(93.3% 대 86.7%)에서, Hindsight 는 single-session user(98.4~100% 대 95.3~96.9%)와 temporal reasoning(92.1~94.5% 대 89.8~92.9%)에서 앞섰다. single-session preference 는 둘 다 47~53% 였다.
- **GPT 가 읽을 때**(`gpt-6.2-sol`, Codex CLI, 같은 채점): 이 기억 88.0%, Hindsight 88.2%, 한쪽만 맞힌 문항 21 대 22(p = 1.0)([자세히](#gpt-로-같은-측정-codex-cli)).
- **예전 실행.** 2026-12-07 의 같은 비교에서는 이 기억(당시 코드) 89.2%, Hindsight 90.6%, 0.2.0 은 88.2% 였다([파일](bench/longmemeval/results/)).

주의할 점. Hindsight 자체 실행에서는 Gemini 가 Hindsight recall 응답의 JSON 을 읽었다. 여기서는 AMB 가 저장한 `context` 문자열을 읽으며, 같은 사실이 다른 배치로 들어 있다. 세 기억 모두 AMB 가 쓴 질문 날짜(UTC 자정)를 썼다. 저장·검색 시간은 같은 컴퓨터에서 잰 것이 아니다. 22 ms 는 LongMemEval 기록(문항당 대화 세션 약 50개) 기준이고, 메시지 199,508개 뱅크 하나에서는 `recall` 중앙값이 83 ms 였다([bench/perf](bench/perf/README.md)). 작성자의 실제 코딩 뱅크(메시지 2,663개, 긴 붙여넣기 출력이 많음, 구절 3,791개)에서 최근 사용자 프롬프트 293개로 같은 `recall` 을 부르면 중앙값 470 ms, 95분위 1.6초, 99분위 2.0초였다(프로세스 안, 노트북 한 대, 2회, v0.9.7 이전). AMB 의 일반 프롬프트 대신 이 저장소의 답변 규칙을 쓰면 같은 원장이 90.6~91.4% 다(위 참고). 방법은 [bench/longmemeval/README.md](bench/longmemeval/README.md#same-reader-different-memory).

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
| 검증된 것 | 테스트 235개. LongMemEval-S 500문항 전체를 Haiku 5.5 로: 16k·8k 원장, 출시 훅 명령, 대화 전체를 각 2~3회. GPT(Codex CLI) 500문항, Sonnet 5.5 100문항 표본, 같은 답변 모델로 Hindsight·임베딩 기준선과 비교, LongMemEval-M 100문항, 여러 턴 대화 LoCoMo, LLM 없는 S·M 검색 지표. 메시지 199,508개까지의 회상 시간, 메시지 18.2만 개 뱅크의 스키마 갱신 |
| 아직 검증하지 못한 것 | 상태 연산이 실제 장기 대화에서 원문 검색보다 판단을 더 낫게 하는지. 벤치마크는 원문만 저장했다 |
| 넣지 않은 것 | 의미 검색, 자동 추출, 여러 단계 CAUSE/EFFECT, 연산자 DSL, 중첩 분기, 원문 보존 기한 ([자세히](docs/implementation.md)) |

## 로드맵

1. **훅 경로가 전체 원장보다 낮다.** 출시 훅 명령(예산 8k, 9,500자 상한)은 81.4%·83.4%(2026-12-21)로, 상한 없는 8k 원장(89.2~90.6%, 2026-12-17)보다 낮다. 상한 때문에 답할 수 있는 470문항 중 90문항에서 근거가 빠지고, 여러 턴 대화 LoCoMo 는 3~8점을 잃는다. 훅 출력을 여러 훅으로 나눠 실으면 근거가 모두 실린 문항이 380 에서 428 로 늘었지만, 프롬프트마다 훅 프로세스 4개를 띄우는 지연이 사전 등록 기준을 넘어 넣지 않았다([기록](bench/perf/results/hook-parts-v0.9.9/README.md)). 다음은 첫 프롬프트 원장의 나머지를 도구로 이어 읽게 하는 것(resume)이다.
2. **선호 질문**은 여전히 가장 약한 유형이다(훅 60~63%, 8k·16k 원장 63~77%, 대화 전체 77~83%). 16k 원장에서는 오답 모두 근거가 모델 앞에 있었다([분석](bench/longmemeval/advice-rule-preregistration.md)).
3. **Sonnet 으로 500문항 전체.** 지금은 100문항 표본(97.0%)만 돌렸다.
4. **상태 연산을 벤치마크에**: 상태 + 원문 검색을 원문 검색 단독과 비교한다. 특히 지식 갱신·시간 추론 질문.
5. **실제 세션의 검색 놓침.** 바꿔 말하기 스트레스 시험은 마쳤다(한계와 주의할 점 참고). 남은 일: 실제 세션의 이후 프롬프트 50~60개에 필요한 상태 항목을 표시해 포인터와 놓친 항목을 짝으로 보고하고, 도구가 매 호출에 `queries` 를 요구하게 된 뒤 에이전트가 실제로 묶음을 보내는 비율을 잰다. 계측을 켜면 도구 호출마다 `<ALC_HOME>/logs/tool-calls.jsonl` 에 낱말 묶음 수가 남는다(질의 원문은 남기지 않음).
6. **큰 뱅크에서 이후 프롬프트 관문.** 회상 시간은 메시지 199,508개까지 쟀지만(중앙값 83 ms), 그 크기에서 관문이 얼마나 자주 붙이는지는 재지 않았다. 관문은 패시지 약 4.4만 개에서 상한 20에 닿는다.
7. 영어 도구 출력.
8. 기능 후보(평가에서 필요성이 확인되면): 의미 검색 경로, 여러 단계 관계 추적, 시점 복원 색인.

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
