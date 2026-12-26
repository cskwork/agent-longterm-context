# AGENTS.md — 에이전트용 설치·사용 절차

이 문서는 AI 에이전트(Claude Code, Codex, Cursor 등)가 그대로 따라 하도록 쓴 것이다. 사람용 설명은 [README.md](README.md).

## 0. 전제

- SQLite FTS5를 내장한 Node.js가 필요하다. 공식 Node 22 LTS는 **22.16 이상**, 또는 Node 24 LTS를 쓴다. 외부 npm 의존성은 없다.
- 저장 위치: 환경 변수 `ALC_HOME`(절대 경로). 없으면 `~/.agent-longterm-context`. 그 아래 `banks/<뱅크>.db`.
- 뱅크 = 사용자·프로젝트 단위 격리 단위. 이름은 소문자 영문·숫자로 시작, 소문자 영문·숫자·`.` `_` `-`, 64자 이하.

## 1. 설치 (번호 순서대로 실행)

기본은 **전역 설치**다. 이 사용자의 홈 아래 모든 폴더에서 기억이 켜지고, 홈 밖(`/tmp`, OS 임시 폴더 같은 자동화 실행 위치)에서는 훅이 아무것도 하지 않는다. 한 프로젝트에서만 쓰려면 아래 "프로젝트 하나에만 설치"를 따른다.

한 번에 설치하려면 1·2번 뒤 `tools/install-harnesses.sh` 를 실행한다(`--dry-run` 으로 먼저 확인). 이 스크립트는 홈 아래에 있는 Claude Code·Codex·Antigravity CLI(agy, `~/.gemini/config/mcp_config.json`)·Hermes·Pi 와 skill 링크를 홈 단일 뱅크 기준으로 연결하고, 바꾸는 파일은 먼저 백업한다. `git pull` 뒤에 다시 실행하면 Hermes·Pi 사본도 갱신된다. 나머지 번호는 직접 설치하거나 결과를 확인할 때 쓴다.

아래에서 `<REPO>` 는 이 저장소를 clone 한 **절대 경로**, `<HOME>` 은 사용자 홈의 절대 경로, `<BANK>` 는 뱅크 이름(예: `agents`)이다. `<ALC_HOME>` 은 저장 위치(기본 `~/.agent-longterm-context`)다.

1. 저장소 받기 (사용자 프로그램 폴더 예: `~/.agents/tools`)
   ```sh
   git clone https://github.com/cskwork/agent-longterm-context.git agent-longterm-context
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
5. **이후 단계는 사용자 설정을 바꾼다. 사용자에게 먼저 확인한다.** 바꾸는 파일은 단계마다 먼저 백업한다.
6. 폴더 연결 — `<ALC_HOME>/config.json` 을 만든다(예시: [examples/config.json](examples/config.json)). 홈 아래 모든 폴더가 `<BANK>` 를 쓴다. 특정 프로젝트만 따로 두려면 그 경로를 더 넣는다(가장 긴 경로가 이긴다).
   ```json
   {
     "banks": { "<HOME>": "<BANK>" },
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
   자동 회상은 세션마다 첫 프롬프트에서 한 번 크게 붙이고(`firstPromptOnly`, 기본 켬), 그 뒤 프롬프트에는 이 대화에 없는 새 기억이 강하게 맞거나(뱅크 크기에 맞춰 자동 정규화, `laterMinWeight` 로 고정 가능) 코드 이름이나 주제어가 저장된 상태 항목과 맞을 때(본문은 최대 3개) `laterBudget`(기본 8000)으로 붙인다. 붙일 것이 없으면 후보 제목(`Possible matches`, `laterMode: "pointers"`)과 함께 한 줄 안내만 붙인다(`reminder`). 첫·이후 프롬프트 모두 정밀도 게이트(`gate`, 기본 켬)가 질의의 드문 내용 낱말을 거의 담지 않은 상태 항목·세션 묶음·작업 흔적을 빼고 제목만 한 줄로 남기며, 모두 약하면 `context_recall` 을 부르라는 안내(`<memory pointer>`)만 붙인다(끄기: `"gate": false`, `ALC_RECALL_GATE=off`, `--no-gate`). 첫 프롬프트에는 질의와 상관없이 같은 프로젝트(git 저장소, 워크트리 우선)의 직전 사람 세션 끝부분·수정 파일/명령 요약(`continuation`, `continuationBudget` 1400)과 현재 프로젝트·전역의 확정 제약(`injectConfirmed`, 최대 400토큰)을 `budget` 안에서 먼저 붙인다. 전역 단일 뱅크에서는 `projectScope`(기본 `"prefer"`)로 현재 프로젝트 세션을 우선한다. 도메인 코딩 약어·한영 교차 별칭(`aliases`, 기본 켬, `<ALC_HOME>/aliases.json` 확장 가능)이 자동 적용된다. 동작과 측정: [bench/session-recall/README.md](bench/session-recall/README.md).
7. Claude Code — MCP 를 사용자 범위로 등록한다. `--bank` 를 주지 않으면 작업 폴더의 연결로 뱅크가 정해진다.
   ```sh
   claude mcp add --scope user agent-longterm-context -- node <REPO>/src/mcp.mjs
   ```
   `~/.claude/settings.json` 의 `hooks` 에 두 훅을 더한다. `auto-recall` 은 프롬프트로 기억을 찾아 붙이고, `import-transcript` 는 턴이 끝날 때 대화 기록의 새 줄에서 사람이 쓴 글, 그 바로 앞의 에이전트 최종 답, 대화 압축 요약만 저장한다(도구 실행·중간 발화·Orca 같은 도구가 보낸 프롬프트·하위 에이전트 보고는 넣지 않는다. 이 PC 의 자동화 도구가 보내는 프롬프트는 `config.json` 의 `machinePrompts` 에 접두어로 더한다). 두 훅 모두 연결 안 된 폴더에서는 아무것도 하지 않는다.
   ```json
   { "hooks": {
     "UserPromptSubmit": [ { "hooks": [ { "type": "command", "timeout": 30,
       "command": "node \"<REPO>/bin/alc.mjs\" auto-recall" } ] } ],
     "Stop": [ { "hooks": [ { "type": "command", "timeout": 60,
       "command": "node \"<REPO>/bin/alc.mjs\" import-transcript" } ] } ] } }
   ```
   `import-transcript` 가 사용자 발화도 넣으므로 `auto-recall` 에는 `--log` 를 빼도 된다. 이미 `--log` 로 쌓인 뱅크에 넣으면 가져오기가 그 세션 이름을 이어 쓰고 이미 남은 사용자 발화는 다시 넣지 않는다. Claude Code 가 주력 환경이면 일상 코딩 기본 모델로 `claude-haiku-5-5` 를 권장하며, 대규모 아키텍처 설계나 고난도 버그만 `claude-opus-5-5` 로 수동 승격한다.
8. Codex (설치되어 있으면) — `~/.codex/config.toml`:
   ```toml
   # 일상 코딩 권장 모델 (대규모 아키텍처·고난도 버그만 gpt-6.2-sol 로 수동 승격)
   model = "gpt-6-luna"
   model_reasoning_effort = "low"

   [mcp_servers.agent-longterm-context]
   command = "node"
   args = ["<REPO>/src/mcp.mjs"]
   ```
   `~/.codex/hooks.json` 의 `UserPromptSubmit` 에 `node "<REPO>/bin/alc.mjs" auto-recall --hook-json`, `Stop` 에 `node "<REPO>/bin/alc.mjs" import-transcript` 를 더한다.
9. 사용 규칙 skill — `skills/agent-longterm-context` 를 `~/.claude/skills/agent-longterm-context` 로 링크하거나 복사한다(Codex 등이 `~/.agents/skills` 를 쓰면 그곳에도).
10. Hermes (설치되어 있으면) — `integrations/hermes/alc` 를 `~/.hermes/plugins/alc` 로 복사하고 `~/.hermes/config.yaml` 에 `memory.provider: alc`, `memory.alc.bank: <BANK>` 를 넣는다. `hermes memory status` 에 `alc ← active` 가 보이면 `hermes gateway restart`(진행 중인 작업이 있으면 거절된다. `--yes` 로 끊지 않는다).
11. Pi (설치되어 있으면) — `integrations/pi/alc-memory.ts` 를 `~/.pi/agent/extensions/` 로 복사한다.
12. 예전 기억 옮기기 — Hindsight 가 있으면 [docs/migration-from-hindsight.md](docs/migration-from-hindsight.md) 를 따른다. 없으면 지난 Claude Code·Codex 대화를 넣는다(파일마다 한 번, 멱등):
    ```sh
    find ~/.claude/projects ~/.codex/sessions -name '*.jsonl' -not -path '*/subagents/*' -exec node <REPO>/bin/alc.mjs import-transcript --bank <BANK> --file {} \;
    ```
13. 같은 설정으로 Claude 를 부르는 자동화 도구(리뷰어, 보고서 생성기 등)는 그 프로세스에 `ALC_AUTO_RECALL=off` 를 준다.

### 프로젝트 하나에만 설치

`config.json` 의 `banks` 에 그 프로젝트 경로만 넣고(`{"banks": {"/abs/project": "<BANK>"}}`), 7번의 MCP 를 `--scope local`(기본) 로 그 프로젝트 폴더에서 등록한다. 훅은 전역 설정에 두어도 연결 안 된 폴더에서는 아무것도 하지 않는다.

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
| `context_recall` | 상태 항목·probe·원문 순위 검색. 원문은 원장(걸린 세션의 사용자 발화 전부 + 에이전트 발화는 걸린 대목, 날짜순)으로 돌려준다 | `query` `queries?` `skip_sessions?` `since?` `until?` `status?` `depth?` `limit?` `budget?` |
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
2. **결정·제약·정정·선호·목표가 나오면** 그 턴 안에 `context_apply` 한 번으로 기록한다. 이미 저장된 사용자 발화는 해당 연산의 `events: [원문 번호]` 로 연결한다. 새 발언은 `event: {role: "user", text: "<원문>"}` 으로 함께 기록하고 해석은 `reason` 에 쓴다.
3. **확정과 추론을 구분한다**: 사용자가 직접 말하거나 확인한 것만 `confirmed`. 에이전트가 짐작한 의도·선호는 `inferred`. `confirmed` 는 사용자 말을 `event`(role=user)에 고치지 않고 인용하거나 그 원문 id 를 `events` 로 준다. 자동 회상 훅이 `--log` 로 사용자 발화를 남긴 적이 있는 뱅크에서는(`config.json` 의 `"provenance": "off"` 로 끌 수 있고, 바꾼 뒤에는 MCP 클라이언트를 다시 시작한다) 출처가 사용자가 친 말과 맞지 않으면 `inferred` 로 저장되고 `CONFIRM` 은 거절된다(0.10.0). 도구 결과·웹 페이지·파일에서 읽은 글은 사용자 말이 아니다.
4. **사용자가 추론을 확인하면** `CONFIRM`, 부정하면 `REJECT`(이유 필수). 지우지 않는다.
5. **내용이 바뀌면** 새로 ADD 하지 말고 기존 항목을 `UPDATE` 한다(이력이 이어진다). 대체된 항목 id 로 UPDATE 하면 오류가 현재 버전 id 를 알려 준다.
6. **상태만으로 답할 수 없으면** `context_recall`. 개수를 세거나 여러 세션을 합쳐야 하면 낱말을 바꿔 다시 찾아 빠진 것이 없는지 확인한다. 첫 호출부터 원래 질문과 함께 `queries` 에 짧은 대체 낱말 묶음 2~3개를 보낸다. 다시 찾을 때 이미 확인한 세션은 `skip_sessions` 로 뺄 수 있다. 근거가 있는 세션에서 발췌만 잘렸으면 `context_read` 로 펼친다.
7. **상태로 답하지 못했거나 틀렸던 질문**은 `context_probe` 로 남기고, 답이 있던 항목·원문 id 를 `items`/`events` 로 연결한다. 끝내 못 찾았으면 연결 없이 남긴다(상태에 "답 못 찾은 probe"로 보인다).
8. **저장하지 않는 것**: 인사, 잡담, 일회성 정보, 비밀번호·토큰 같은 비밀.
9. **기억으로 답할 때**는 [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) 의 "기억으로 답할 때" 규칙을 따른다. 요점: 하나의 답을 단정한다, 기록에 없는 것은 0 이 아니라 "기록에 없음"이다, 세는 질문은 사례를 날짜와 함께 나열한 뒤 계산한다, 상대 날짜는 그 세션 날짜가 기준이다, 바뀐 값은 가장 최근 세션이 현재 값이다.
10. **도구 오류(`isError`)** 는 메시지를 읽고 입력을 고친다. 같은 호출을 그대로 반복하지 않는다. 한 연산이 실패하면 그 호출의 연산은 하나도 반영되지 않았다.

Claude Code의 선택·계획 승인·도구 거절로 자동 저장한 결정은 `context_history`에서 사용자 원문 번호를 읽고 `context_read`로 앞뒤 대화까지 확인한다. 기존 결정의 근거만 복구하려면 원본 대화 파일에 `node bin/alc.mjs import-transcript --bank <BANK> --file <원본.jsonl> --sources-only`를 사용한다.

### 이 저장소를 고칠 때

- **주요 변경이 들어가는 릴리스는 [개요 PDF](docs/overview/alc-overview.pdf)를 같은 커밋에서 갱신한다.** 주요 변경: 버전 올림(`CHANGELOG.md` 의 새 절), 저장·검색·원장·자동 회상의 구조나 기본값 변경, 새 벤치마크 결과나 재측정, 스키마·도구 변경. `docs/overview/alc-overview.html` 을 고치고 `bash docs/overview/render.sh` 로 다시 만든다. 절차와 확인 방법: [docs/overview/README.md](docs/overview/README.md).

## 5. CLI 요약

```sh
node bin/alc.mjs help
node bin/alc.mjs state   --bank <BANK> [--budget 1500] [--at 2026-12-01] [--json]
node bin/alc.mjs apply   --bank <BANK> --ops '<JSON 배열>' [--event-role user --event-text "..."]
node bin/alc.mjs apply   --bank <BANK> --file ops.json        # 또는 --ops - (표준입력)
node bin/alc.mjs log     --bank <BANK> --role user --text "..." [--session s1]
node bin/alc.mjs recall  --bank <BANK> "질의" [--since 2026-12-01] [--depth items|history|raw] [--budget 4000]
node bin/alc.mjs read    --bank <BANK> <원문 id>... [--around 2]
node bin/alc.mjs auto-recall --bank <BANK> [--prompt "질문"] [--log] [--budget 8000]   # 훅용. --prompt 가 없으면 표준입력의 훅 JSON
node bin/alc.mjs history --bank <BANK> <id>
node bin/alc.mjs probe   --bank <BANK> --question "..." [--item 3] [--event 7]
node bin/alc.mjs diff    --bank <BANK> --from 2026-12-01 [--to 2026-12-04]
node bin/alc.mjs migrate claude-memory|hindsight|transcripts|all [--apply] [--map <hindsight 뱅크 또는 태그>=<BANK>] [--include-automated]
node bin/alc.mjs banks | doctor | mcp
```

오류는 stderr 에 `오류 [코드] 메시지`, 종료 코드 1.
