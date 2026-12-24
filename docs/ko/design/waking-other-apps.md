# 다른 AI 앱 깨우기: Grok Build 와 Antigravity

> 2026-12-24 rawdev 결정. "내가 grok이 없어. 이 내용은 문서에 남기기로 하자. 필요한 누군가가 개발하게". 아직 만들지 않았다. 이 문서는 만들 사람을 위한 조사 결과와 할 일이다.

AIC 는 쉬고 있는 Claude Code 와 Codex 대화를 스스로 깨운다. 다른 AI 앱도 MCP 로 붙어 작업을 읽고 고칠 수 있지만, 사람이 화면에서 보낸 것이나 토론의 차례로 깨어나지는 못한다. 여기에는 Grok Build 와 Google Antigravity 를 붙이는 데 필요한 것을 적는다.

**확인한 정도.** 2026-12-24 에 공식 문서, 공개된 소스, 이슈를 읽기만 했다. 두 앱에서 실제로 돌려 보지 않았다. 두 앱은 자주 바뀌므로 만들기 전에 아래 "먼저 확인할 것" 부터 해 본다.

## 1. 지금 깨우는 방법

| 앱 | 방법 | 코드 |
|---|---|---|
| Claude Code 2.1.327 이상 | `aic bridge` 가 대화의 받은 편지함에 짧은 글을 넣는다 | `packages/cli/src/bridge-wake.ts`, `claude-inbox.ts` |
| Claude Code(예비) | AI 가 `aic watch` 를 배경에서 켜고, 명령이 끝나면 앱이 AI 를 다시 부른다 | `packages/cli/src/watch.ts` |
| Codex | 코어가 켠 watcher 가 `codex queue` 로 대화에 알림을 넣는다 | `packages/cli/src/watch-codex.ts` |

새 앱을 붙이려면 셋 가운데 하나와 같은 것이 그 앱에 있어야 한다. 밖에서 글을 넣는 방법이 있거나, 배경 명령이 끝났을 때 앱이 쉬던 AI 를 다시 부르면 된다. 깨우기의 규칙은 [번갈아 쓰기](turn-taking.md) 5절과 [AI 도구](ai-tools.md) 5절에 있다.

## 2. Grok Build

### 알아낸 것

- **밖에서 글을 넣는 문서화된 명령은 없다.** `codex queue` 같은 것을 찾지 못했다. `grok -p "..." -r <대화>` 는 대화를 다른 프로세스에서 이어서 돌리는 것이라, 열려 있는 창을 깨우는 것이 아니다.
- **배경 명령이 끝나면 쉬던 대화가 깨어난다.** 배경 명령과 하위 에이전트는 끝날 때, `monitor` 는 출력 한 줄마다, `/loop` 는 정한 때에 새 턴을 시작시킨다고 [배경 작업 문서](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/20-background-tasks.md)에 있다. `aic watch` 는 한 줄을 적고 끝나는 명령이라 그대로 맞는다.
- **대화를 가릴 수 있다.** Grok 은 자기가 켠 MCP 서버와 명령의 환경에 `GROK_SESSION_ID` 를 준다([소스](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-mcp/src/servers.rs)). Codex 의 `CODEX_THREAD_ID` 와 같은 구실을 할 수 있다.
- **MCP 의 앱 이름은 `grok-shell-<서버 이름>` 이다.** 서버를 `aic` 로 등록했으면 `grok-shell-aic` 다. 같은 소스에 있다.
- **Claude Code 의 MCP 등록을 함께 읽는다.** 기본값이면 `~/.claude.json` 의 서버도 켠다. Claude Code 에 AIC 를 등록한 사람은 Grok 에서도 이미 도구가 보일 수 있다. `grok inspect` 로 확인한다.
- **여러 창이 한 대화를 함께 쓰는 구조가 소스에 있다.** leader 라는 프로세스 하나에 여러 클라이언트가 소켓으로 붙고, 한 창이 보낸 턴이 다른 창에도 보인다([소스](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/leader/mod.rs)). 여기에 붙으면 밖에서 글을 넣을 수 있을지 모른다. 다른 프로그램이 붙는 방법으로 문서화된 것은 아니어서 버전이 바뀌면 깨질 수 있다.

### 먼저 확인할 것

코드를 고치지 않고 할 수 있다.

1. Grok 에서 AIC 의 도구가 보이는지 확인하고 작업 하나를 읽게 한다.
2. AI 에게 `aic watch --document <작업 id>` 를 `background: true` 로 켜고 턴을 끝내라고 한다.
3. AIC 화면에서 선택을 보낸다. Grok 이 새 턴을 시작해 `read_selection` 을 부르면 이 방법으로 만들 수 있다.
4. 5분, 30분을 쉰 뒤에도 깨어나는지, 턴이 도는 동안 보내면 어떻게 되는지 본다.

### 만드는 순서

1. **대화를 알아본다.** `aic bridge` 가 `GROK_SESSION_ID` 를 코어에 알리고, 코어는 이 컴퓨터의 연결일 때만 믿는다. 대화 번호의 앞 글자는 `grok:` 처럼 새로 정한다.
2. **`aic watch` 로 깨운다.** `start_work` 의 `wake` 가 Claude Code 처럼 명령을 주고, AI 가 배경에서 켠다. 여기까지면 사람이 보낸 선택과 질문함이 닿는다.
3. **토론에 넣는다.** 4절의 목록을 고쳐 참가자, 받는 대화, 질문함이 새 종류의 대화를 알게 한다.
4. **AI 가 명령을 켤 일을 없앤다.** leader 에 붙는 방법은 여기까지 된 뒤에 따져 본다.

## 3. Antigravity

### 알아낸 것

- **앱(Antigravity App)에는 방법이 하나 있다.** 앱이 켜 주는 배경 프로그램인 sidecar 는 `agentapi send-message <conversation_id> <prompt>` 로 있는 대화에 글을 보낼 수 있다([sidecar 문서](https://antigravity.google/docs/sidecars/)). 쉬거나, 돌거나, 닫힌 대화에 보내면 어떻게 되는지는 문서에 없다.
- 플러그인에 든 sidecar 는 플러그인이 켜져 있는 동안 돌고, 사용자의 폴더에 따로 둔 것은 사람이 켜야 돈다. 작업 폴더의 플러그인(`.agents/plugins/`)에 든 sidecar 는 돌지 않는다.
- **sidecar 밖에서 쓰는 것은 지원하지 않는다.** `agentapi` 는 앱 안의 일이고 직접 부르라고 만든 것이 아니라는 답이 [이슈 1303](https://github.com/google-antigravity/antigravity-cli/issues/1303) 에 인용되어 있다. 밖에서 글을 보내는 공식 기능은 [이슈 2000](https://github.com/google-antigravity/antigravity-cli/issues/2000) 이 요청하고 있고 아직 열려 있다. 이것이 생기면 그쪽이 가장 단순하다.
- **CLI(`agy`)는 sidecar 를 돌리지 않는다.** CLI 에서 숨은 명령으로 보내면 답이 보낸 쪽으로 돌아오고 대화의 기록이 갈라졌다는 보고가 있다([이슈 2252](https://github.com/google-antigravity/antigravity-cli/issues/2252)). 쓰지 않는다.
- 배경 명령이 끝나도 CLI 의 대화가 깨어나지 않는다는 보고가 열려 있다([이슈 977](https://github.com/google-antigravity/antigravity-cli/issues/977)). `aic watch` 방식이 되는지는 버전마다 확인해야 한다.
- 대화의 번호는 hook 이 받는 `conversationId` 와 환경 변수 `ANTIGRAVITY_CONVERSATION_ID` 에 있다. MCP 서버에도 주는지는 확인하지 못했다.
- 다른 공개 프로젝트가 같은 방법을 만들었다. [agent-bus 의 waker sidecar](https://github.com/scottbaggett/agent-bus/pull/110) 는 앱의 토큰을 밖으로 꺼내지 않고 sidecar 안에서 보낸다.

### 먼저 확인할 것

1. 가장 작은 sidecar 로 쉬는 대화에 한 줄을 보내 새 턴이 시작되는지 본다.
2. 턴이 도는 대화, 창을 닫은 대화, 지운 대화에 보냈을 때의 종료 코드와 결과를 적는다.
3. 앱이 `aic bridge` 의 환경에 대화 번호를 주는지 본다. 주지 않으면 hook 으로 알리는 방법이 필요하다.

### 만드는 순서

1. sidecar 가 든 Antigravity 플러그인을 만든다. sidecar 는 코어의 알림을 듣고, 이 앱의 대화에 온 것만 `agentapi send-message` 로 넣는다. 논리는 `watch-codex.ts` 와 같고 보내는 부분만 다르다.
2. 대화 번호의 앞 글자를 정하고 4절의 목록을 고친다.
3. 플러그인을 까는 일은 사람이 한다. `aic setup` 이 넣더라도 무엇을 켜는지 먼저 보이고 묻는다.

## 4. AIC 에서 고칠 곳

지금은 "Codex 이거나 Claude Code" 라고 정해 둔 곳이 여럿이다. 새 앱을 넣으면 함께 고친다.

| 파일 | 고칠 것 |
|---|---|
| `packages/core/src/cursor/cursor.ts` | `appKind`, `appTitle`: MCP 의 앱 이름으로 앱의 종류를 정한다 |
| `packages/core/src/host/server.ts` | `turnChatOf`: 대화 번호(`codex:...`, `claude:...`)를 만든다. `isCodexChat` 과 `turns.unreachable`: 그 대화를 지금 깨울 수 있는지 정한다 |
| `packages/core/src/host/start-guide.ts` | `WORK_CLIENTS`, `GUIDE_CLIENTS`, `wakeFor`: `start_work` 가 주는 깨우기 방법. 대화 번호를 알리는 머리글(`CHAT_HEADER`, `CODEX_THREAD_HEADER`) |
| `packages/core/src/activity/receivers.ts` | `receiverApp` 과 `receivers.json` 을 읽을 때 받는 번호의 모양 |
| `packages/core/src/questions/delivery.ts` | 질문을 읽은 앱의 이름 |
| `packages/core/src/turns/`, `packages/core/src/mcp/` | 번호를 모르는 대화를 거절하는 글과 `join_work` 의 조건 |
| `packages/cli/src/bridge.ts` | 환경의 대화 번호를 읽어 머리글로 알린다 |
| `packages/cli/src/setup.ts` | `CLIENTS`: `aic setup <앱>` 으로 등록하기 |

앱이 하나 늘 때마다 이 목록을 다시 고치지 않게, 앱마다 이름, 번호의 앞 글자, 깨우는 방법을 한곳에 적는 표를 먼저 만드는 것을 권한다.

## 5. 지킬 것

- **깨우는 글은 이미 있는 것을 쓴다.** 차례는 `turnWakeText`, 질문함은 `questionWakeText`, 선택은 `selectionWakeText` 다. 다른 AI 의 글은 깨우는 글에 싣지 않고 `read_changes` 로 읽게 한다.
- **알림 하나로 한 번만 깨운다.** 넣기 바로 앞에 아직 유효한지 코어에 다시 묻는다. 넣었는지 모르면 다시 보내지 않는다.
- **대화가 쉴 때 넣는다.** 턴이 도는 중에 넣은 글이 일을 끊는 앱이면 쉴 때까지 기다린다.
- **넣은 직후에 경고하지 않는다.** Codex 는 몇 초에서 십몇 초 뒤에 가져갔다. 60초를 기다린 뒤에 알린다([번갈아 쓰기](turn-taking.md) 5절 4번).
- **앱의 권한 확인을 끄지 않는다.** Grok 의 `--always-approve` 나 Antigravity 의 허락을 AIC 가 대신 켜지 않는다.
- **토큰과 접속 구분자를 밖으로 내지 않는다.** 앱의 로컬 토큰은 그 앱의 프로그램 안에서만 쓰고, AIC 의 파일, 로그, 화면에 적지 않는다.
- **깨울 수 없으면 그렇다고 말한다.** 깨울 수 있는지 모르는 대화를 화면에 받는 대화로 보이지 않는다.

## 6. 다 되었는지 확인하기

- 화면에서 보낸 선택, 질문함의 답, [허락] 으로 넘긴 커서, 토론의 차례가 쉬는 대화에 닿는다.
- 같은 알림으로 두 번 깨어나지 않는다. 코어를 다시 켠 뒤에도 그렇다.
- 같은 앱의 대화 둘을 열었을 때 받을 대화만 깨어난다.
- Claude Code 나 Codex 와 함께 3회 토론을 끝까지 돌린다.
- 앱을 끄면 화면이 깨울 수 없다고 알린다.
- 자동 시험은 실제 앱 없이 돈다. `packages/cli/src/watch.test.ts` 가 가짜 Codex 를 만드는 방법을 따른다.

만들려는 사람은 겹치지 않게 GitHub 의 [Discussions](https://github.com/rawdev/aicommunicator/discussions) 에 먼저 알려 주면 좋다. 실제로 돌려 본 결과만 알려 주는 것도 도움이 된다. 결과는 이 문서에 더한다.
