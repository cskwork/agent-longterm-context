---
name: agent-longterm-context
description: 장기 맥락 저장소(agent-longterm-context MCP) 사용 규칙. 세션 시작에 현재 이해 상태를 읽고, 대화에서 결정·제약·정정·선호·목표·미해결 질문이 나오거나 사용자가 추론을 확인·부정할 때, 지난 결정이나 이유를 물을 때 사용한다.
---

# agent-longterm-context 사용 규칙

도구 이름은 MCP 클라이언트에 따라 앞에 접두어가 붙는다(Claude Code: `mcp__agent-longterm-context__context_state` 등).

## 언제 무엇을 부르나

| 상황 | 도구 | 비고 |
|---|---|---|
| 세션 시작, 작업 주제 전환 | `context_state` | SessionStart 훅이 이미 주입했다면 생략 |
| 사용자가 결정·제약·선호·목표를 말함 | `context_apply` ADD, `certainty: "confirmed"` | 근거 발언을 `event`(role=user)로 함께 남긴다 |
| 에이전트가 사용자 의도를 짐작함 | `context_apply` ADD, `certainty: "inferred"` | 짐작을 confirmed 로 적지 않는다 |
| 사용자가 짐작을 맞다고 함 | `context_apply` CONFIRM | 확인 발언을 `event` 로 |
| 사용자가 틀렸다고 함 / 안 하기로 함 | `context_apply` REJECT (`reason` 필수) | 지우지 않는다. 기각 이력이 남는다 |
| 내용이 바뀜·정정 | `context_apply` UPDATE | 새 버전이 생기고 이전 버전은 superseded |
| 대안을 따로 검토 | BRANCH → (분기 안에서 ADD/UPDATE) → MERGE 또는 REJECT branch | |
| 원인·의존 관계 | LINK (`causes`, `depends_on`, `supports`, `contradicts`, `related`) | |
| 상태만으로 답할 수 없음 | `context_recall` | 질문 문장 그대로 가능. 못 찾으면 `queries` 에 다른 낱말 묶음을 넣어 다시 |
| 발췌가 잘림·앞뒤 맥락 필요 | `context_read` | 원문 id 로 전문과 앞뒤 발화 |
| 왜 바뀌었나, 전엔 뭐였나 | `context_history` | |
| 지난주 이후 무엇이 바뀌었나 | `context_diff` | |
| 상태로 답하지 못했거나 틀렸던 질문 | `context_probe` | 답이 있던 항목·원문 id 를 연결 |

## 지킬 것

- 일상 대화, 인사, 한 번 쓰고 버릴 정보는 저장하지 않는다. 다시 판단에 쓰일 지시·결정·제약·정정만.
- 한 턴에서 생긴 변경은 `context_apply` 한 번에 묶는다(원자적). 같은 호출 안에서 ADD 에 `ref` 를 붙이면 뒤 연산에서 `"$ref"` 로 가리킨다.
- `inferred` 항목은 사실처럼 말하지 않는다. 필요하면 사용자에게 확인하고 CONFIRM 또는 REJECT.
- 도구가 `isError` 로 돌아오면 메시지를 읽고 입력을 고친다. 같은 호출을 그대로 반복하지 않는다.
- 서로 다른 프로젝트는 다른 `bank` 를 쓴다.

## 기억으로 답할 때

회상 결과(자동 회상 훅이 붙인 것이든 `context_recall` 이든)로 답할 때 지킨다. 벤치마크의 `--guide` 가 쓰는 지침(bench/longmemeval/run.mjs 의 `GUIDE`)과 같은 내용이다.

- 하나의 답을 단정해서 말한다. 합리적으로 읽어 근거가 되면 그대로 답하고, "A일 수도 B일 수도"로 흐리지 않는다. 세부가 글자 그대로 반복되지 않았다고 답을 거절하지 않는다.
- 먼저 질문이 가리키는 바로 그 대상이 기록에 있는지 확인한다. 비슷한 것만 있으면 "기록에 없음"이라고 말하고, 대신 무엇이 있었는지 덧붙인다. 기록에 없는 것은 "모름"이지 "0"이나 "없음"이 아니다.
- 조언·추천을 구하면 기록에 있는 사용자의 선호·경험·가진 것에 맞춘다. 일반론으로 답하거나 이미 아는 것을 되묻지 않는다.
- 세거나 더하거나 비교하는 질문은 모든 세션에서 해당 사례를 날짜와 함께 먼저 나열한 뒤 계산한다. 같은 것은 한 번만 세고, 지나가듯 말한 것도 포함한다. 숫자 하나로 답한다.
- 시간 질문은 세션 날짜로 계산한다. 세션 안의 상대 표현("지난달", "2주 전")은 오늘이 아니라 그 세션 날짜가 기준이다.
- 값이 바뀐 사실은 가장 최근 세션이 현재 값이다.
- 필요한 대목이 잘렸거나(`[N자 중 일부]`) 미표시 묶음이 있으면 사용자에게 묻지 말고 `context_read`·`context_recall` 을 바로 부른다.
- 미표시 묶음이 있거나 질문이 가리키는 대상이 결과에 안 보이면 `context_recall` 을 한 번 더 부른다. 같은 것을 다르게 부르는 낱말 묶음(동의어·상위어·관련 고유명사) 3~5개를 `queries` 에, 이미 본 세션 이름을 `skip_sessions` 에, `budget` 은 8000 으로 넣는다. `skip_sessions` 없이 다시 부르면 같은 세션이 다시 나오고 빠졌던 세션은 계속 빠진다. 낱말 하나씩 여러 번 부르지 않는다.
