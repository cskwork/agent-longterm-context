# MCP 클라이언트 연결

서버 실행 명령은 어느 클라이언트든 같다.

```
node <REPO>/src/mcp.mjs [--bank <BANK>] [--home <절대 경로>]
```

- 전송: stdio, 한 줄에 JSON-RPC 메시지 하나.
- 기본 뱅크: `--bank` > 환경 변수 `ALC_BANK` > `default`. 도구 호출의 `bank` 인자가 있으면 그것이 우선한다.
- 저장 위치: `--home` > 환경 변수 `ALC_HOME` > `~/.agent-longterm-context`.
- 표시 시간대: 환경 변수 `ALC_TZ`(예: `Asia/Seoul`) > 시스템 시간대. 시각은 UTC 로 저장하고 출력의 날짜·시각·"N일 전"만 이 시간대로 보여 준다.
- `<REPO>` 는 절대 경로로 쓴다. Windows 에서도 `node` 를 바로 실행하면 된다(`cmd /c` 불필요).

> 이 저장소에서 실제로 시험한 클라이언트는 Claude Code(`claude -p`, 2.1.x)뿐이다. 나머지 형식은 각 클라이언트 문서에서 다시 확인할 것.

## Claude Code

```sh
# 이 프로젝트에서만 (기본 범위 local)
claude mcp add agent-longterm-context -- node <REPO>/src/mcp.mjs --bank <BANK>

# 저장소에 .mcp.json 으로 기록해 팀과 공유
claude mcp add --scope project agent-longterm-context -- node <REPO>/src/mcp.mjs --bank <BANK>

# 이 사용자의 모든 프로젝트 (뱅크를 나누려면 도구 호출마다 bank 인자)
claude mcp add --scope user agent-longterm-context -- node <REPO>/src/mcp.mjs

# 저장 위치 지정
claude mcp add agent-longterm-context -e ALC_HOME=<절대 경로> -- node <REPO>/src/mcp.mjs --bank <BANK>
```

확인: `claude mcp list`. 도구 이름은 `mcp__agent-longterm-context__context_state` 형태가 된다.

사용자 설정을 바꾸지 않고 한 번만 시험하려면:

```sh
claude -p "context_state 를 불러 보라" \
  --strict-mcp-config --mcp-config ./mcp.json \
  --allowedTools "mcp__agent-longterm-context__*"
```

`mcp.json` 은 [examples/mcp.json](../examples/mcp.json) 형식.

### SessionStart 훅

세션 시작 때 `alc state` 출력을 대화 맥락에 넣는다. 프로젝트 `.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" state --bank <BANK> --budget 1500" } ] }
    ]
  }
}
```

### UserPromptSubmit 훅 (자동 회상, 권장)

사용자가 글을 보낼 때마다 그 문장으로 기억을 먼저 검색해 결과를 맥락에 붙인다. 모델이 검색을 잊거나 검색어를 잘못 고르는 일을 막는다. LongMemEval-S 에서 Haiku 가 직접 검색할 때 68%(50문항)였던 것이, 이 방식에 예산 16,000 과 답변 규칙을 더해 500문항 92.6% 가 되었다(README 벤치마크). `--log` 는 그 글을 원문으로 남겨 다음 세션에서 찾을 수 있게 한다.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank <BANK> --log --budget 8000" } ] }
    ]
  }
}
```

검색할 낱말이 없거나(인사 등) 일치가 없으면 아무것도 붙이지 않는다. 붙는 결과의 발화가 잘렸으면(`[N자 중 일부]` 표시) 모델이 `context_read` 로 펼친다.

`--budget` 은 붙이는 결과의 토큰 예산(글자 수 기반 추정, 실제 토큰은 약 1.4배)이다. 크게 줄수록 정답 발화가 빠짐없이 실리지만 매 턴 입력이 늘어난다. LongMemEval 에서 "정답 발화가 전부 실린 문항" 비율은 다음과 같았다.

| 예산 | 4,000 | 8,000 | 12,000 | 16,000 | 32,000 |
|---|---|---|---|---|---|
| 세션 약 48개(S) | 85.7% | 94.0% | 96.8% | 98.1% | |
| 세션 약 475개(M) | 70.2% | 83.4% | 86.6% | 88.3% | 93.4% |

답 있는 470문항, LLM 없이 `bench/longmemeval/retrieval.mjs` 로 잰 값(2026-12-08). 8,000 까지는 1k 토큰당 S 1.3~2.9%p, M 3.3%p 오르고, 그 뒤로는 M 0.2~0.8%p 로 줄어든다. 그래서 기본값은 8,000 이다(0.7.0 부터, 전에는 4,000). v0.8.0 부터 `auto-recall` 은 설정 파일이 없어도 `focus @8k` (`maxChars: 9500`, `projectScope: "prefer"`, `injectConfirmed: true`, `laterMode: "pointers"`)를 기본으로 쓰며, 전체 권장 설정 예시는 [examples/config.json](../examples/config.json) 에 있다. Claude Code 가 주력 환경이면 일상 코딩 기본 모델로 `claude-haiku-5-5` 를 권장한다(대규모 아키텍처·고난도 버그만 `claude-opus-5-5` 로 수동 승격). 첫 프롬프트에만 크게 붙으므로(`firstPromptOnly`) 예산을 올려도 세션당 한 번만 늘어난다. 지난 일을 자주 묻는 용도에는 16,000 이상을 권한다.

같은 설정으로 Claude 를 부르는 자동화 도구(리뷰어, 보고서 생성기 등)는 그 프로세스에 `ALC_AUTO_RECALL=off` 를 주어 끈다. 그러지 않으면 기계가 만든 프롬프트가 사용자 발화로 쌓이고, 지난 대화가 그 프롬프트에 붙는다.

훅 명령은 Claude Code 를 띄운 환경 변수를 물려받는다. `ALC_HOME` 을 따로 쓴다면 MCP 서버와 같은 값을 쓰도록 맞춘다(다르면 서로 다른 저장소를 본다).

### Stop 훅 (대화 기록 가져오기, 코딩 에이전트용)

`--log` 는 사용자 글만 남긴다. 코딩 작업에서는 에이전트가 찾아낸 원인·결정·결과가 더 자주 다시 필요하다. Stop 훅에서 `import-transcript` 를 부르면 응답이 끝날 때마다 대화 기록 파일의 새 줄에서 기억할 것만 넣는다. 사람이 쓴 글(프롬프트, 선택지 질문의 답, 계획 승인, 도구 거절 때 남긴 말)과 그 바로 앞의 에이전트 최종 답(사람 글은 이것 없이는 뜻을 모른다, 선택지 질문·계획 본문 포함), 그리고 대화 압축 요약(role `note`)이다. 한 세션은 "사용자 발화 → {에이전트 결과 | 사용자 응답}… → 에이전트 마무리" 로 남는다. 도구 실행, 에이전트 중간 발화, 도구 결과·추론·하위 에이전트 대화, Orca 같은 도구가 사람 대신 보낸 프롬프트는 넣지 않는다. 같은 원문(세션·시각·역할·본문이 모두 같음)은 두 번 넣지 않으므로 훅이 겹쳐 돌거나 처음부터 다시 읽어도 안전하다.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank <BANK> --budget 8000" } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" import-transcript --bank <BANK>" } ] }
    ]
  }
}
```

이때 `auto-recall` 의 `--log` 는 필요 없다(Stop 훅이 사용자 글도 넣는다). `--log` 로 이미 쌓인 뱅크에 넣어도 가져오기가 훅이 쓴 세션 이름을 이어 쓰고 이미 남은 사용자 글은 다시 넣지 않으므로, 옮기는 중에 두 훅이 같이 돌아도 겹치지 않는다. 지난 기록 파일을 한꺼번에 넣으려면 `alc import-transcript --bank <BANK> --file <경로>` 를 파일마다 부른다.

**Claude Code에서 회상이 늦을 때** (0.10.9 이상)

기본 설치에서는 <code>UserPromptSubmit</code> 훅이 30초 동안 기다린다. ALC는 프로세스를 시작하고 결과를 돌려줄 시간을 남기기 위해 검색에 10초를 배정한다. 이 시간이 지나거나 SQLite 잠금이 풀리지 않으면 회상을 마치지 못했다고 알리고 <code>context_state</code>와 <code>context_recall</code>로 다시 찾도록 안내한다. 다음 질문에서도 이전에 보여 준 기억 목록은 그대로다. <code>--no-reminder</code>를 쓰면 안내를 생략한다. 계측을 켰다면 <code>logs/auto-recall.jsonl</code>의 <code>incomplete</code> 값이 <code>timeout</code>인지 <code>busy</code>인지 확인한다.

같은 경로에서 <code>bash tools/install-harnesses.sh --dry-run</code>으로 변경 범위를 확인한 뒤 <code>bash tools/install-harnesses.sh</code>로 적용한다. 설치기는 기본 명령과 정확히 일치하는 기존 15초 설정(Claude 및 Codex <code>--hook-json</code>)만 30초로 바꾼다. 직접 작성한 훅에서는 <code>ALC_CLAUDE_RECALL_MS</code>(Claude) 또는 <code>ALC_CODEX_RECALL_MS</code>(Codex <code>--hook-json</code>, 0.10.11 이상)를 1~60000밀리초로 정하되 훅 제한 시간보다 짧게 잡는다. 0을 지정하면 내부 제한을 끈다. <code>--log</code>로 직접 저장하는 방식과 <code>--prompt</code>를 쓰는 CLI 호출에는 이 제한을 적용하지 않는다.

### skill (선택)

[skills/agent-longterm-context/SKILL.md](../skills/agent-longterm-context/SKILL.md) 를 `.claude/skills/agent-longterm-context/SKILL.md` 로 복사하면 언제 어떤 도구를 부를지 규칙이 함께 실린다.

## Codex CLI

`~/.codex/config.toml` 예 ([examples/codex-config.toml](../examples/codex-config.toml)). 일상 코딩 기본 모델은 벤치마크 실측 기준인 `gpt-6-luna` (`model_reasoning_effort = "low"`)를 권장하며, 대규모 아키텍처 설계나 고난도 버그만 `gpt-6.2-sol` 로 수동 승격한다.

```toml
# 일상 코딩 권장 모델
model = "gpt-6-luna"
model_reasoning_effort = "low"

[mcp_servers.agent-longterm-context]
command = "node"
args = ["<REPO>/src/mcp.mjs", "--bank", "<BANK>"]
# env = { ALC_HOME = "<절대 경로>" }
```

형식은 Codex 문서에서 확인할 것. 세션 시작 주입 훅이 없다면 AGENTS.md 에 "세션 시작 때 context_state 를 부른다"는 규칙을 적어 둔다.

Codex 훅(`~/.codex/hooks.json`)도 같은 명령을 쓴다. UserPromptSubmit 은 JSON 출력으로 맥락을 붙이므로 `auto-recall ... --hook-json` 을, Stop 에는 `import-transcript --bank <BANK>` 를 건다. Codex 는 바뀐 훅을 처음 실행할 때 신뢰 여부를 묻는다.

## Cursor

프로젝트 `.cursor/mcp.json` 또는 사용자 `~/.cursor/mcp.json` 예 ([examples/mcp.json](../examples/mcp.json)):

```json
{
  "mcpServers": {
    "agent-longterm-context": {
      "command": "node",
      "args": ["<REPO>/src/mcp.mjs", "--bank", "<BANK>"]
    }
  }
}
```

형식은 Cursor 문서에서 확인할 것.

## 그 밖의 MCP 클라이언트

stdio 서버를 `command` + `args` (+ `env`) 로 등록하는 형식이면 위와 같은 값을 넣는다. 서버가 지원하는 프로토콜 버전은 `2025-06-18`, `2025-03-26`, `2024-11-05` 이고, 그 밖의 버전을 요청하면 `2025-06-18` 을 제시한다. 기능은 `tools` 만 있다(resources·prompts 없음).
