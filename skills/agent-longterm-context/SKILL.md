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
| 상태만으로 답할 수 없음 | `context_recall` | 못 찾으면 낱말을 바꿔 다시 |
| 왜 바뀌었나, 전엔 뭐였나 | `context_history` | |
| 지난주 이후 무엇이 바뀌었나 | `context_diff` | |
| 상태로 답하지 못했거나 틀렸던 질문 | `context_probe` | 답이 있던 항목·원문 id 를 연결 |

## 지킬 것

- 일상 대화, 인사, 한 번 쓰고 버릴 정보는 저장하지 않는다. 다시 판단에 쓰일 지시·결정·제약·정정만.
- 한 턴에서 생긴 변경은 `context_apply` 한 번에 묶는다(원자적). 같은 호출 안에서 ADD 에 `ref` 를 붙이면 뒤 연산에서 `"$ref"` 로 가리킨다.
- `inferred` 항목은 사실처럼 말하지 않는다. 필요하면 사용자에게 확인하고 CONFIRM 또는 REJECT.
- 도구가 `isError` 로 돌아오면 메시지를 읽고 입력을 고친다. 같은 호출을 그대로 반복하지 않는다.
- 서로 다른 프로젝트는 다른 `bank` 를 쓴다.
