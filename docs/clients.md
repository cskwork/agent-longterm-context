# MCP 클라이언트 연결

서버 실행 명령은 어느 클라이언트든 같다.

```
node <REPO>/src/mcp.mjs [--bank <BANK>] [--home <절대 경로>]
```

- 전송: stdio, 한 줄에 JSON-RPC 메시지 하나.
- 기본 뱅크: `--bank` > 환경 변수 `ALC_BANK` > `default`. 도구 호출의 `bank` 인자가 있으면 그것이 우선한다.
- 저장 위치: `--home` > 환경 변수 `ALC_HOME` > `~/.agent-longterm-context`.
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

훅 명령은 Claude Code 를 띄운 환경 변수를 물려받는다. `ALC_HOME` 을 따로 쓴다면 MCP 서버와 같은 값을 쓰도록 맞춘다(다르면 서로 다른 저장소를 본다).

### skill (선택)

[skills/agent-longterm-context/SKILL.md](../skills/agent-longterm-context/SKILL.md) 를 `.claude/skills/agent-longterm-context/SKILL.md` 로 복사하면 언제 어떤 도구를 부를지 규칙이 함께 실린다.

## Codex CLI

`~/.codex/config.toml` 예 ([examples/codex-config.toml](../examples/codex-config.toml)):

```toml
[mcp_servers.agent-longterm-context]
command = "node"
args = ["<REPO>/src/mcp.mjs", "--bank", "<BANK>"]
# env = { ALC_HOME = "<절대 경로>" }
```

형식은 Codex 문서에서 확인할 것. 세션 시작 주입 훅이 없다면 AGENTS.md 에 "세션 시작 때 context_state 를 부른다"는 규칙을 적어 둔다.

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
