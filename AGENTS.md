# AGENTS.md — 에이전트용 설치·사용 절차

이 문서는 AI 에이전트(Claude Code, Codex, Cursor 등)가 그대로 따라 하도록 쓴 것이다. 사람용 설명은 [README.md](README.md).

## 0. 전제

- Node.js **22.13 이상** (`node:sqlite` 를 플래그 없이 쓰는 버전). 외부 npm 패키지는 없다. `npm install` 이 필요 없다.
- 저장 위치: 환경 변수 `ALC_HOME`(절대 경로). 없으면 `~/.agent-longterm-context`. 그 아래 `banks/<뱅크>.db`.
- 뱅크 = 사용자·프로젝트 단위 격리 단위. 이름은 소문자 영문·숫자로 시작, 소문자 영문·숫자·`.` `_` `-`, 64자 이하.

## 1. 설치 (번호 순서대로 실행)

아래에서 `<REPO>` 는 이 저장소를 clone 한 **절대 경로**, `<BANK>` 는 프로젝트 이름(예: `my-project`)이다.

1. 저장소 받기
   ```sh
   git clone https://github.com/kimseungdae/agent-longterm-context.git agent-longterm-context
   cd agent-longterm-context
   ```
2. 절대 경로 확인 — 이후 명령의 `<REPO>` 에 넣는다.
   ```sh
   node -e "console.log(process.cwd())"
   ```
3. 환경 점검 — 마지막 줄이 `모두 통과` 여야 한다. `[실패]` 가 있으면 그 줄을 사용자에게 보고하고 멈춘다.
   ```sh
   node bin/alc.mjs doctor
   ```
4. (선택) 테스트 — `fail 0` 이어야 한다.
   ```sh
   npm test
   ```
5. MCP 서버 등록 — 사용하는 클라이언트에 맞게 하나를 고른다. **사용자 설정을 바꾸는 단계이므로 사용자에게 먼저 확인한다.**
   - Claude Code (이 프로젝트에서만, 기본 범위 `local`):
     ```sh
     claude mcp add agent-longterm-context -- node <REPO>/src/mcp.mjs --bank <BANK>
     ```
     범위(`--scope`): `local`(기본, 이 프로젝트·이 사용자만), `project`(저장소의 `.mcp.json` 에 기록되어 팀과 공유), `user`(이 사용자의 모든 프로젝트). `user` 로 등록하면 `--bank` 하나를 모든 프로젝트가 같이 쓰게 되므로, 프로젝트마다 뱅크를 나누려면 `local`/`project` 를 쓰거나 도구 호출마다 `bank` 인자를 준다.
     저장 위치를 바꾸려면 서버 이름 뒤, `--` 앞에 `-e ALC_HOME=<절대 경로>` 를 넣는다.
   - Codex·Cursor·기타 MCP 클라이언트: [docs/clients.md](docs/clients.md) 의 설정 조각을 쓴다.
6. (Claude Code, 권장) 자동 회상 — 프로젝트의 `.claude/settings.json` 에 UserPromptSubmit 훅 추가. 사용자가 글을 보낼 때마다 그 문장으로 기억을 먼저 검색해 결과(원장)를 맥락에 붙이고, `--log` 는 그 글을 원문으로 저장한다. 벤치마크가 측정한 구성이 이것이다. 예: [examples/claude-settings.json](examples/claude-settings.json)
   ```json
   { "hooks": { "UserPromptSubmit": [ { "hooks": [ { "type": "command",
     "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank <BANK> --log --budget 4000" } ] } ] } }
   ```
7. (Claude Code, 선택) 세션 시작 때 상태 자동 주입 — 같은 파일에 SessionStart 훅 추가.
   ```json
   { "hooks": { "SessionStart": [ { "hooks": [ { "type": "command",
     "command": "node \"<REPO>/bin/alc.mjs\" state --bank <BANK> --budget 1500" } ] } ] } }
   ```
8. (Claude Code, 권장) 사용 규칙 skill 복사 — `skills/agent-longterm-context/SKILL.md` 를 프로젝트의 `.claude/skills/agent-longterm-context/SKILL.md` 로 복사한다.

## 2. 설치 확인

1. CLI 로 쓰고 읽기 (임시 뱅크 `alc-check` 사용):
   ```sh
   node <REPO>/bin/alc.mjs apply --bank alc-check --ops "[{\"op\":\"ADD\",\"kind\":\"fact\",\"subject\":\"설치 확인\",\"body\":\"설치 확인용 항목\",\"certainty\":\"confirmed\"}]"
   node <REPO>/bin/alc.mjs state --bank alc-check
   ```
   두 번째 명령 출력에 `#1 [fact·확정] 설치 확인` 이 보이면 저장 계층은 정상이다. 확인 뒤 `<ALC_HOME>/banks/alc-check.db*` 파일은 지워도 된다.
2. MCP 연결: 클라이언트를 다시 시작하고 도구 목록에 `context_state` 등 8개가 보이는지 본다. Claude Code 는 `claude mcp list` 에서 `agent-longterm-context` 가 연결됨(Connected)인지 확인한다.
3. 도구 한 번 호출: `context_state` 를 부르면 `# 장기 맥락 상태 (bank=<BANK>, branch=main)` 로 시작하는 글이 돌아와야 한다.

## 3. 도구

| 도구 | 하는 일 | 주요 입력 |
|---|---|---|
| `context_state` | 현재(또는 `at` 시점) 이해 상태. 확정 → 미해결 질문 → 추론 → 열린 분기 → 답 못 찾은 probe 순, 토큰 예산 안 | `bank?` `branch?` `at?` `budget?`(기본 1500) |
| `context_apply` | 상태 연산 여러 개를 원자 적용 | `ops[]`(1~50), `event?{role,text}` |
| `context_log` | 원문만 남기기(상태 불변) | `role` `text` `session?` |
| `context_recall` | 상태 항목·probe·원문 순위 검색. 원문은 원장(걸린 세션의 사용자 발화 전부 + 에이전트 발화는 걸린 대목, 날짜순)으로 돌려준다 | `query` `since?` `until?` `status?` `depth?` `limit?` `budget?` |
| `context_read` | recall 이 보여 준 원문의 전문 + 같은 세션 앞뒤 발화 | `ids` `around?` `budget?` |
| `context_history` | 한 항목의 모든 버전·연산·관계·출처 | `id` |
| `context_probe` | 답하지 못한 질문 등록 / 답 위치 연결 | `question` `note?` `items?` `events?` 또는 `id`+연결 |
| `context_diff` | 두 시점 사이 상태 차이 | `from` `to?` `branch?` |

연산(`ops[].op`):

| op | 필수 | 의미 |
|---|---|---|
| `ADD` | `kind` `subject` `body` `certainty` | 새 항목. `branch` 를 주면 그 분기에 |
| `UPDATE` | `id` `certainty` + `subject`/`body`/`kind` 중 하나 이상 | 새 버전 생성, 같은 분기의 이전 버전은 `superseded`. main 항목에 `branch` 를 주면 그 분기 안에서만 대체 |
| `CONFIRM` | `id` | `inferred` → `confirmed` |
| `REJECT` | `reason` + (`id` 또는 `branch`) | 항목 기각, 또는 분기 폐기(분기 항목 모두 `rejected`) |
| `LINK` | `from` `to` `rel` | 관계: `causes` `depends_on` `supports` `contradicts` `related` |
| `BRANCH` | `branch` | main 에서 대안 분기 |
| `MERGE` | `branch` | 분기 항목을 main 에 새 버전으로 합침. 대체되던 main 항목은 `superseded`, 분기 항목은 `merged`. 분기 이후 main 쪽이 바뀌었으면 충돌 오류 |

`kind`: `constraint` `goal` `decision` `preference` `fact` `intent` `question`. `certainty`: `confirmed` `inferred`.
모든 연산에 `reason`(궤적에 남음), `events`(출처 원문 id 목록)를 줄 수 있다. ADD/UPDATE 의 `ref` 로 같은 호출 안의 뒤 연산이 `"$ref"` 로 새 항목을 가리킨다.

## 4. 사용 규칙 (에이전트가 지킬 것)

1. **세션 시작**: `context_state` 를 읽는다(훅이 주입했으면 생략). 확정 항목은 사용자 지시로 따른다. 추론 항목은 사실로 단정하지 않는다.
2. **결정·제약·정정·선호·목표가 나오면** 그 턴 안에 `context_apply` 한 번으로 기록한다. 근거 발언은 `event: {role: "user", text: "<발언>"}` 으로 같이 남긴다.
3. **확정과 추론을 구분한다**: 사용자가 직접 말하거나 확인한 것만 `confirmed`. 에이전트가 짐작한 의도·선호는 `inferred`.
4. **사용자가 추론을 확인하면** `CONFIRM`, 부정하면 `REJECT`(이유 필수). 지우지 않는다.
5. **내용이 바뀌면** 새로 ADD 하지 말고 기존 항목을 `UPDATE` 한다(이력이 이어진다). 대체된 항목 id 로 UPDATE 하면 오류가 현재 버전 id 를 알려 준다.
6. **상태만으로 답할 수 없으면** `context_recall`. 질문 문장을 그대로 넣어도 된다(bm25 순위). 발췌가 잘렸거나 앞뒤 맥락이 필요하면 `context_read` 로 펼친다. 개수를 세거나 여러 세션을 합쳐야 하면 낱말을 바꿔 다시 찾아 빠진 것이 없는지 확인한다.
7. **상태로 답하지 못했거나 틀렸던 질문**은 `context_probe` 로 남기고, 답이 있던 항목·원문 id 를 `items`/`events` 로 연결한다. 끝내 못 찾았으면 연결 없이 남긴다(상태에 "답 못 찾은 probe"로 보인다).
8. **저장하지 않는 것**: 인사, 잡담, 일회성 정보, 비밀번호·토큰 같은 비밀.
9. **기억으로 답할 때**는 [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) 의 "기억으로 답할 때" 규칙을 따른다. 요점: 하나의 답을 단정한다, 기록에 없는 것은 0 이 아니라 "기록에 없음"이다, 세는 질문은 사례를 날짜와 함께 나열한 뒤 계산한다, 상대 날짜는 그 세션 날짜가 기준이다, 바뀐 값은 가장 최근 세션이 현재 값이다.
10. **도구 오류(`isError`)** 는 메시지를 읽고 입력을 고친다. 같은 호출을 그대로 반복하지 않는다. 한 연산이 실패하면 그 호출의 연산은 하나도 반영되지 않았다.

## 5. CLI 요약

```sh
node bin/alc.mjs help
node bin/alc.mjs state   --bank <BANK> [--budget 1500] [--at 2026-12-01] [--json]
node bin/alc.mjs apply   --bank <BANK> --ops '<JSON 배열>' [--event-role user --event-text "..."]
node bin/alc.mjs apply   --bank <BANK> --file ops.json        # 또는 --ops - (표준입력)
node bin/alc.mjs log     --bank <BANK> --role user --text "..." [--session s1]
node bin/alc.mjs recall  --bank <BANK> "질의" [--since 2026-12-01] [--depth items|history|raw] [--budget 4000]
node bin/alc.mjs read    --bank <BANK> <원문 id>... [--around 2]
node bin/alc.mjs auto-recall --bank <BANK> [--prompt "질문"] [--log] [--budget 4000]   # 훅용. --prompt 가 없으면 표준입력의 훅 JSON
node bin/alc.mjs history --bank <BANK> <id>
node bin/alc.mjs probe   --bank <BANK> --question "..." [--item 3] [--event 7]
node bin/alc.mjs diff    --bank <BANK> --from 2026-12-01 [--to 2026-12-04]
node bin/alc.mjs migrate claude-memory|hindsight|transcripts|all [--apply] [--map <hindsight 뱅크 또는 태그>=<BANK>] [--include-automated]
node bin/alc.mjs banks | doctor | mcp
```

오류는 stderr 에 `오류 [코드] 메시지`, 종료 코드 1.
