# aicommunicator 설계: 저장소 없이 설치해 쓰기

- 작성일: 2026-11-09
- 작성: Claude(Opus 5.5), 설치 CLI 세션
- 근거: rawdev 의 지시 "AIC 설치 방법을 별도 세션에서 구현해 달라. 로컬 CLI 로 설치하는 것으로 생각한다"(2026-11-09). 설계의 뼈대는 Fable 이 정해 이 세션에 넘겼다. AI 와의 통신을 MCP 로 두는 결정은 999 4.1절의 마지막 줄(2026-11-09)에 있다.
- 범위: 설치 패키지, `aic` 명령, AI 대화창 등록, 함께 들어가는 플러그인, 빌드. npm 에 올리는 일과 Claude Code 스킬 넣기는 다루지 않는다(11절).

## 1. 무엇이 바뀌나

지금 AIC 는 저장소를 받아 `npm install` 뒤 `npm start` 로 소스를 바로 켠다. 데이터는 저장소의 `data/` 에 쌓이고, AI 대화창에 붙이려면 사람이 `data/mcp.json` 의 내용을 대화창 설정에 옮겨야 한다. 개발자가 아닌 사람, 예를 들어 소설 플러그인을 쓸 작가는 이 순서를 따라오기 어렵다.

이 설계는 AIC 를 npm 패키지 하나로 묶는다. 사람은 Node.js 22 이상만 있으면 아래 세 줄로 쓰기 시작한다.

```bash
npm i -g aicommunicator
```

```bash
aic setup claude-desktop
```

```bash
aic open
```

패키지 이름 `aicommunicator` 는 rawdev 가 2026-11-09 정했다(3절, 11절).

## 2. CLI 와 MCP 의 역할

AI 와 AIC 의 통신은 지금처럼 MCP 하나다(999 4.1절). CLI 는 AI 가 쓰는 통로가 아니라 사람의 컴퓨터에서 코어를 켜고, 화면을 열고, AI 대화창에 MCP 서버를 등록하는 도구다. 셸이 없는 대화창(Claude Desktop)에서도 AI 는 MCP 로 AIC 를 쓰고, 사람은 처음 한 번만 셸에서 `aic setup` 을 부른다.

하나만 다르다. `aic watch` 는 AI 가 백그라운드로 켜는 명령이다(2026-11-12). MCP 서버는 쉬고 있는 AI 를 다시 부를 수 없고, 그 일은 AI 를 돌리는 대화창만 할 수 있기 때문이다. 이 명령은 읽기만 하고, AI 의 요청과 답은 여전히 MCP 로만 간다(032 3.5절).

## 3. 패키지와 이름

새 workspace `packages/cli` 가 설치 패키지다. 다른 `@aic/*` 패키지는 TypeScript 소스를 그대로 내보내는 비공개 패키지이므로 npm 에 따로 올리지 않고, 설치 패키지를 만들 때 코어와 함께 JavaScript 파일 하나로 묶는다(8절).

2026-11-09 npm 에서 이름을 조회한 결과는 아래와 같다.

| 이름 | 결과 |
| --- | --- |
| `aicommunicator` | 비어 있다(404) |
| `aic` | 이미 있다. 1.0.0, 2022-04-11 이후 바뀌지 않았고 `unn` 이라는 명령을 둔다 |

`aic` 패키지가 이미 있으므로 패키지 이름은 `aicommunicator` 로 두고 명령 이름만 `aic` 로 한다. `npx` 로 바로 쓸 때는 `npx aicommunicator start` 처럼 패키지 이름을 적는다. 패키지가 실수로 올라가지 않도록 `packages/cli/package.json` 에는 `"private": true` 를 두었다. 이름은 rawdev 가 2026-11-09 `aicommunicator` 로 정했고(11절), 올리는 일은 rawdev 가 따로 말할 때 하며 그때 이 줄을 지운다.

## 4. 명령

| 명령 | 하는 일 |
| --- | --- |
| `aic start` | 코어(저장, 화면, MCP)를 켠다. 창을 닫거나 Ctrl+C 를 누르면 꺼진다. `--background` 를 주면 뒤에서 켜고 바로 돌아온다 |
| `aic stop` | 뒤에서 켠 코어를 끈다 |
| `aic open` | 화면 주소를 브라우저로 연다. 코어가 꺼져 있으면 뒤에서 켠 뒤 연다 |
| `aic status` | 켜져 있는지, 주소와 포트, 데이터 폴더, 올린 플러그인 목록을 보인다. `--json` 으로 기계가 읽는 모양을 낸다 |
| `aic setup <대화창>` | AI 대화창에 MCP 서버 `aic` 를 등록한다. `claude-code`, `claude-desktop`, `codex`, `gemini-cli` 를 받는다(6절) |
| `aic bridge` | 표준 입출력만 쓰는 대화창을 코어의 HTTP MCP 에 잇는다. 대화창이 부르는 명령이고 사람이 직접 부르지 않는다 |
| `aic watch` | AI 의 답이 필요한 옮기기 제안이나 AI 가 아직 읽지 않은 사람의 선택이 생기면 한 줄을 내고 끝난다(선택은 2026-11-18 부터). AI 가 백그라운드로 켜는 명령이고 코어를 켜지 않는다. `--document <작업 id>` 와 `--timeout <초>` 를 받는다. 끝나는 코드는 0(답할 제안이나 읽을 선택이 있음), 2(작업을 고르지 못함), 3(코어에 닿지 않음), 4(시간이 지났거나 멈춤)다(032 3.5절) |
| `aic export-sample <작업 id> --out <파일>` | 작업의 history 를 플러그인 예제 파일(`aic-sample/1`)로 내보낸다(037 5.2절, 2026-11-18). 켜진 코어의 호스트 API(`GET /api/documents/<작업 id>/sample`)를 사람 키로 부르고, 꺼져 있으면 `aic open` 처럼 뒤에서 켠다. 참여자 이름은 "사람", "AI" 로 바꾸고 외부 연결의 정의, 인증 값, 비밀값은 넣지 않는다. 플러그인 제작자가 쓰는 명령이다 |

모든 명령은 `--port`(기본 4320)와 `--data`(기본은 5절의 폴더)를 받는다. `start` 는 지금의 `main.ts` 처럼 `--db`, `--connections`, `--secrets` 도 받는다.

켜기와 등록의 논리는 명령 해석과 떨어진 함수로 `packages/cli/src/app.ts` 에 둔다. 이 함수들(`startHere`, `startDetached`, `runningCore`, `register`)은 인자를 읽지 않고, 프로세스를 끝내지 않으며, 글은 넘겨받은 `log` 로만 낸다. `aic` 명령(`aic.ts`)은 인자를 읽어 이 함수를 부르고 결과를 출력하는 일만 한다. 나중에 실행 파일이나 트레이 앱을 만들 때 같은 함수를 그대로 부르기 위해서다(999 4.1절, 12절).

`start` 는 켠 뒤 데이터 폴더에 `run.json`(프로세스 번호, 포트, 주소, 올린 플러그인)을 쓰고, 꺼질 때 지운다. `status`, `open`, `stop`, `bridge` 는 이 파일과 `/api/capabilities` 의 응답으로 코어가 켜져 있는지 확인한다. 같은 데이터 폴더로 이미 켜져 있으면 `start` 는 새로 켜지 않고 그 주소를 알린다.

## 5. 데이터 폴더

설치해 쓸 때 데이터는 사용자 폴더 아래에 둔다. 저장소의 `data/` 는 `npm start` 로 소스를 켤 때만 쓴다.

| 운영체제 | 기본 폴더 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\aic` |
| macOS | `~/.aic` |
| Linux | `$XDG_DATA_HOME/aic`, 그 변수가 없으면 `~/.aic` |

환경 변수 `AIC_HOME` 이나 `--data` 로 바꿀 수 있다. 폴더 안의 파일은 지금과 같다(`aic.sqlite`, `keys.json`, `mcp.json`, `connections.json`, `secrets.json`). 더해지는 것은 `run.json`, 뒤에서 켤 때의 기록 `core.log`, 사람이 더 넣는 플러그인 폴더 `plugins/` 다.

## 6. AI 대화창 등록

`aic setup` 은 키를 사람에게 보이지 않고 직접 넣는다. 데이터 폴더에 `keys.json` 이 아직 없으면 저장소를 열어 키를 먼저 만든다. 각 대화창의 설정 방법은 아래 출처로 확인했다.

| 대화창 | 통로 | 등록 방법 | 키가 있는 곳 |
| --- | --- | --- | --- |
| Claude Code | HTTP | `claude mcp add --transport http --scope user aic <주소> --header "Authorization: Bearer <AI 키>"`. 이미 있으면 같은 범위에서 `claude mcp remove` 뒤 다시 더한다 | `~/.claude.json` 의 `mcpServers.aic` |
| Claude Desktop | 표준 입출력 | `claude_desktop_config.json` 의 `mcpServers.aic` 에 `{ command, args: [..., "bridge"] }` 를 쓴다. 다른 서버 항목과 다른 칸은 그대로 둔다 | 설정 파일에는 없다. `aic bridge` 가 데이터 폴더의 `keys.json` 에서 읽는다 |
| Codex CLI | 표준 입출력 | `codex mcp add aic -- <node> <aic.js> bridge` | Claude Desktop 과 같다 |
| Gemini CLI | HTTP | `gemini mcp add --scope user --transport http --header "Authorization: Bearer <AI 키>" aic <주소>` | `~/.gemini/settings.json` 의 `mcpServers.aic` |

- Claude Code 의 범위는 `--scope` 로 바꾼다. 기본은 모든 프로젝트에서 쓰는 `user` 다.
- Claude Desktop 설정 파일은 Windows 에서 `%APPDATA%\Claude\claude_desktop_config.json`, macOS 에서 `~/Library/Application Support/Claude/claude_desktop_config.json` 이다. Microsoft Store 로 설치한 Claude 는 `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\` 아래에 같은 파일이 있을 수 있어서, 그 파일이 있으면 그쪽을 쓴다. Linux 용 Claude Desktop 은 없으므로 설정 내용을 출력하고 멈춘다. 파일을 쓰기 전에 원래 파일을 `claude_desktop_config.json.aic-bak` 으로 남긴다. 등록 뒤 Claude Desktop 을 다시 켜야 한다.
- 대화창이 부를 명령은 `aic` 라는 이름 대신 Node 실행 파일과 설치된 `aic.js` 의 절대 경로로 적는다. Windows 의 전역 설치 명령은 `aic.cmd` 이고, 대화창마다 PATH 와 `.cmd` 를 다루는 방법이 달라서다. `npx` 로 부른 경우에는 그 경로가 npm 의 임시 저장소라 지워질 수 있으므로, 전역 설치를 권하는 글을 함께 낸다.
- `claude`, `codex`, `gemini` 명령을 찾지 못하면 사람이 실행할 명령을 출력하고 멈춘다.
- 처음 고른 두 대화창(Claude Code, Claude Desktop)에서 HTTP 와 표준 입출력을 하나씩 쓰는 것은 그 대화창이 받는 통로에 따른 것이다. Claude Desktop 의 설정 파일은 표준 입출력 서버만 받는다.

확인한 출처:

- Claude Code: code.claude.com 의 MCP 문서(`claude mcp add --transport http` 와 `--header`, 범위별 저장 위치)와 이 컴퓨터의 `claude mcp add --help`(2.1.319).
- Codex CLI: openai/codex 저장소의 `codex-rs/config/src/mcp_types.rs`(`[mcp_servers.<이름>]` 의 `command`, `args`, `env`, `url`, `bearer_token_env_var`)와 이 컴퓨터의 `codex mcp add --help`(0.163.0). HTTP 로 등록하면 키를 환경 변수로만 줄 수 있어서 표준 입출력으로 등록한다.
- Gemini CLI: google-gemini/gemini-cli 저장소의 `docs/tools/mcp-server.md`(`httpUrl`, `headers`, `gemini mcp add` 의 `--scope`, `--header`)와 이 컴퓨터의 `gemini mcp add --help`(0.49.0).
- Claude Desktop: Anthropic 이 낸 공식 문서에서는 파일 위치를 이번에 다시 확인하지 못했고, 여러 안내 글과 이 컴퓨터의 실제 파일(`%APPDATA%\Claude\claude_desktop_config.json`, `mcpServers` 아래 `command`, `args`, `env`)로 확인했다.

## 7. 플러그인

코어는 플러그인 폴더 두 곳을 차례로 본다. 첫째는 설치 패키지 안에 함께 들어간 플러그인(스토리 `aic.story`, 작업 트리 `aic.plan`)이고, 둘째는 데이터 폴더의 `plugins/` 다. 두 곳 모두 지금처럼 `plugin-` 으로 시작하는 폴더에서 `manifest.json` 과 빌드가 있는 것만 올린다. 두 곳에 같은 패키지 id 가 있으면 지금 한 폴더 안의 규칙과 같이 코어를 켜지 않고 그 까닭을 알린다. 설치된 플러그인을 사람이 새 버전으로 바꾸고 싶을 때 어떻게 할지는 플러그인 등록 사이트의 설계와 함께 정한다(11절).

설치 패키지에는 각 플러그인의 `manifest.json`, `dist/logic.js`, `ui/` 만 들어간다. 소스로 켤 때는 지금처럼 저장소의 `packages/plugin-*` 를 본다.

## 8. 빌드와 배포

- `npm run build` 가 플러그인을 빌드하고(`scripts/build-plugins.mjs`), `packages/cli/build.mjs` 로 설치 패키지를 만든다. `npm pack -w packages/cli` 도 `prepack` 으로 같은 빌드를 먼저 부른다.
- esbuild 가 CLI 와 코어와 `@aic/protocol`, `@aic/plugin-sdk`, `@aic/link-protocol` 을 `dist/aic.js` 하나로 묶는다. 설치한 쪽에서는 tsx 없이 Node 22.13 이상에서 돈다.
- 묶지 않고 의존으로 두는 것은 넷이다. `better-sqlite3`(네이티브 모듈), `quickjs-emscripten`(wasm 파일을 자기 폴더에서 읽음), `@modelcontextprotocol/sdk`, `zod`. 버전은 코어의 `package.json` 과 같게 맞춘다.
- `better-sqlite3` 13 은 Windows, macOS, Linux(glibc 와 musl)의 x64 와 arm64 용 빌드를 패키지 안에 넣어 두고 설치 스크립트가 없다. 그래서 설치할 때 C++ 빌드 도구가 필요 없다. 이 여덟 가지 밖의 환경(32비트, FreeBSD 등)에서는 설치는 되지만 켤 때 실패한다.
- 패키지에 함께 들어가는 파일: `dist/aic.js`, `dist/host-ui/`(호스트 화면), `dist/plugins/plugin-*/`(7절), `schema/`(외부 연결 도구의 JSON Schema. `@aic/link-protocol` 이 묶인 파일의 위치에서 `../schema/` 를 읽기 때문이다), `README.md`, `LICENSE`.

## 9. 코어에서 바꾼 곳

- `packages/core/src/start.ts` 를 새로 두고 `main.ts` 가 하던 켜는 일을 `startCore()` 함수로 옮겼다. `main.ts` 는 인자를 읽어 이 함수를 부르고 같은 글을 출력한다. 소스로 켤 때의 기본값(저장소 `data/`, `packages/` 의 `plugin-*`)과 출력은 그대로다.
- `startCoreServer` 가 선택 칸 `hostUiDir` 를 받는다. 빼면 지금 경로 그대로다.
- 코어 세션에 이 두 변경을 먼저 알렸다.

## 10. 시험과 확인한 것

### 10.1 `npm test` 에 들어간 시험

`packages/cli/src/cli.test.ts` 의 열 가지다.

1. 기본 데이터 폴더가 운영체제와 `AIC_HOME`, `XDG_DATA_HOME` 에 따라 5절대로 나온다.
2. Claude Desktop 설정을 합칠 때 다른 서버와 다른 칸을 그대로 두고 `aic` 만 더하거나 바꾼다. 빈 파일, BOM 이 붙은 파일을 읽고, JSON 이 아니거나 `mcpServers` 가 객체가 아니면 거절한다.
3. `setup claude-desktop` 이 실제 파일에 `{ command, args: [..., "bridge"] }` 를 쓰고, 원래 파일을 `.aic-bak` 으로 남기며, 키를 넣지 않고, 두 번 불러도 항목이 하나이며, 고장 난 파일은 고치지 않는다.
4. Claude Desktop 설정 파일의 위치(macOS, Windows 보통 설치, Microsoft Store 설치, Linux 는 출력만).
5. `setup claude-code` 가 같은 범위에서 지운 뒤 HTTP 주소와 키 머리글로 더한다. 실패하면 그 까닭을 알리고, `claude` 가 없으면 명령을 출력하고 멈춘다.
6. `setup codex` 가 `aic bridge` 를 표준 입출력 서버로 더하고, `codex` 가 없으면 TOML 을 출력한다.
7. `setup gemini-cli` 가 user 범위에 HTTP 로 더하고, `gemini` 가 없으면 JSON 을 출력한다.
8. 플러그인 폴더 두 곳 가운데 없는 폴더는 건너뛰고, 폴더 사이에 같은 id 가 있으면 켜지 않는다.
9. 소스로 켠 `aic` 로 `start --background`, `status --json`(플러그인 둘), 표준 입출력 MCP 클라이언트가 띄운 `aic bridge` 로 `create_document` 와 `describe_document`, 이미 켜져 있을 때의 `start`, `stop` 을 차례로 돌린다.

10. 명령 해석 없이 `app.ts` 의 함수로 켜고(`startHere`), 켜진 코어를 찾고(`runningCore`), 켜진 코어의 포트로 Claude Desktop 과 Claude Code 에 등록하고(`register`), 끈다. 키가 아직 없는 데이터 폴더에서도 등록이 된다.

대화창 명령(`claude`, `codex`, `gemini`)을 부르는 부분은 시험에서 가짜로 바꿔 넣고 인자만 확인한다. 사람의 설정 파일은 건드리지 않는다.

`packages/cli/src/watch.test.ts` 의 일곱 가지는 `aic watch` 의 시험이다(2026-11-12). 깨울 제안을 고르는 조건, 내는 한 줄의 모양, AI 에게 알리는 명령 한 줄의 모양, 실제 코어에서 사람의 제안에 끝나고 AI 가 반대한 제안과 AI 가 시작한 제안에는 끝나지 않는 것, 닿지 않는 주소, MCP 지침에 "옮기기 지켜보기" 가 들어가는 것, 소스로 켠 `aic watch --timeout 1` 을 본다.

### 10.2 손으로 확인한 것

2026-11-09, Windows 11, Node 22.15.0, npm 10.9.2 에서 확인했다.

- **설치 패키지(완료 기준 ㄱ).** `npm run build` 뒤 `npm pack ./packages/cli/dist` 로 만든 `aicommunicator-0.1.0.tgz`(약 228KB, 파일 23개)를 임시 폴더에 `npm i -g --prefix <임시 폴더>` 로 설치했다. 의존 105개가 5초 만에 설치되었고 C++ 빌드는 없었다. 저장소 밖 폴더에서 `aic start --background --port 4392 --data <임시 데이터>` 로 켜자 `aic status` 가 `aic.plan 0.1.0 (작업 트리), aic.story 0.3.0 (스토리 목록)` 을 보였다. 화면(`/`, `/host.js`, 스토리 플러그인 화면)이 모두 200 으로 답했고, 브라우저에서 호스트 화면이 오류 없이 그려졌다.
- **Claude Code(완료 기준 ㄴ).** 임시 프로젝트 폴더에서 설치된 `aic setup claude-code --scope local` 로 등록하자 `claude mcp get aic` 가 연결됨으로 보였다. `claude -p`(Claude Code 2.1.319)에 `create_document` 로 작업을 만든 뒤 `describe_document` 를 부르라고 하고 두 도구만 허락했다. 답은 "availablePlugins의 패키지 id는 aic.plan과 aic.story이고, instances는 aic.plan이 0개, aic.story가 1개(p1)입니다" 였고, 코어의 작업 목록에 AI 가 만든 "설치 시험" 이 있었다. 확인 뒤 `claude mcp remove aic -s local` 로 등록을 지웠다.
- **Claude Desktop(완료 기준 ㄷ).** 다른 서버 하나와 다른 칸이 있는 임시 설정 파일에 설치된 `aic setup claude-desktop --config <파일>` 을 불렀다. 다른 항목은 그대로였고 `aic` 항목은 Node 실행 파일과 설치된 `bin/aic.js`, `bridge`, `--port`, `--data` 였다. 그 항목의 명령을 표준 입출력 MCP 클라이언트로 띄우자 도구 20개가 보였고 `describe_document` 가 오류 없이 답했다. 코어를 `aic stop` 으로 끈 뒤 같은 일을 하자 `aic bridge` 가 코어를 뒤에서 켜고 같은 답을 냈다.
- **`aic watch`(2026-11-12, Claude 데스크톱 앱의 Code 탭).** 소스로 켠 코어(포트 4391, 임시 데이터 폴더)의 MCP 지침에 나온 명령을 그대로 백그라운드로 켜고 AI 의 차례를 끝냈다. 45초 뒤 사람 키로 `POST /api/documents/doc-1/switch` 를 보내자 명령이 "옮기기 제안 sw1 이 AI 의 확인을 기다린다" 한 줄을 내고 코드 0 으로 끝났고, 대화창이 사람의 입력 없이 AI 를 다시 불렀다. 설치 패키지로 부르는 것, PowerShell 에서 그 한 줄을 그대로 실행하는 것, 코어가 꺼졌다 켜질 때 다시 잇는 것은 확인하지 않았다.

### 10.3 확인하지 못한 것

- 실제 Claude Desktop 앱에서 다시 켜 쓰는 것은 하지 않았다. 사람의 실제 설정 파일을 고치지 않으려고 임시 파일로만 확인했다.
- Codex 와 Gemini CLI 에 실제로 등록하는 것은 하지 않았다. 사람의 설정 파일이 바뀌기 때문이고, 인자는 시험으로만 확인했다.
- macOS 와 Linux 에서는 돌려 보지 않았다.
- `npm run typecheck` 는 다른 세션이 고치는 중인 `tests/conformance/link-update.test.ts` 에서 오류가 나온다. 이번에 더하거나 고친 파일에서는 오류가 없다.

## 11. rawdev 가 정한 것

이 절의 여섯 가지는 구현 뒤 rawdev 에게 물은 것이고, rawdev 가 2026-11-09 모두 추천대로 정했다(999 4.1절).

1. **공개 패키지 이름은 `aicommunicator` 이고 명령 이름은 `aic` 다.** npm 의 `aic` 는 다른 패키지가 이미 쓰고 있다(3절). 올리는 일은 rawdev 가 따로 말할 때 하고, 그때 `"private": true` 를 지운다.
2. **설치 때 Claude Code 스킬을 함께 넣는 일은 나중으로 미룬다.** 999 의 "MCP 와 스킬도 로컬에서 지원한다"(2026-11-09)를 위해 `aic setup claude-code` 가 스킬(예: AIC 를 쓰는 법)을 `~/.claude/skills/` 에 넣는 일은 이번에 만들지 않았다.
3. **Claude Desktop 과 Codex 에는 키를 설정 파일에 넣지 않는다.** `aic bridge` 가 데이터 폴더의 `keys.json` 에서 키를 읽고, `AIC_KEY` 환경 변수를 주면 그것을 먼저 쓴다. 같은 컴퓨터의 같은 사람이 부르는 명령이라 읽을 수 있고, 키가 설정 파일에 한 벌 더 복사되지 않으며, 키를 다시 만들어도 설정을 고칠 필요가 없기 때문이다. 처음 뼈대는 키를 환경 변수로 설정 파일에 넣는 것이었다.
4. **`aic bridge` 는 코어가 꺼져 있으면 뒤에서 켠다.** 셸이 없는 작가가 매번 `aic start` 를 부를 수는 없기 때문이다. 그 코어는 Claude Desktop 을 닫아도 남고 `aic stop` 으로 끈다. 컴퓨터를 켤 때 코어를 자동으로 켜는 방법(Windows 작업 스케줄러, macOS launchd)은 만들지 않았다.
5. **`aic stop` 은 지금처럼 프로세스를 끝낸다.** Windows 에서는 정리 과정 없이 끝나므로, SQLite 는 기록 방식(WAL) 덕분에 데이터를 잃지 않지만 진행 중이던 외부 연결 실행은 다음에 켤 때 결과 불명이 된다. 정리하며 끄는 요청을 받는 HTTP 입구는 코어 쪽 일로 넘긴다.
6. **사람이 플러그인을 더 설치하는 방법은 플러그인 등록 사이트(034 6절)의 설계와 함께 정한다.** 지금은 데이터 폴더의 `plugins/` 에 빌드된 폴더를 복사하는 것뿐이다.

## 12. 나중에 할 것

- **실행 파일 배포.** Node.js 를 모르는 사람(작가)을 위한 설치 프로그램과 트레이 앱은 npm 패키지 뒤에 만든다(999 4.1절, 2026-11-09). Node 단일 실행 파일이나 트레이 앱 껍데기가 `app.ts` 의 `startHere`, `register` 를 그대로 부르면 된다. 이때 `better-sqlite3` 의 네이티브 모듈과 `quickjs-emscripten` 의 wasm 파일, 호스트 화면과 플러그인 파일을 실행 파일과 함께 두는 방법을 정해야 한다.

## 13. 두 컴퓨터에서 번갈아 쓰기(동기화 폴더, rawdev 2026-11-15)

**2026-11-25 에 없앴다(032 35.5절, rawdev "동기화 폴더는 지우자", "사용자가 직접 공유하는 것으로 하자").** 코드와 시험을 지웠고 아래는 지난 기록이다. 지금은 작업 하나 내보내기나 저장소 전체 내보내기로 만든 파일을 사람이 직접 옮긴다.

rawdev 가 데스크톱과 노트북에서 같은 작업을 번갈아 하려고 정한 방법이다. R2 와 구글 드라이브를 견준 뒤 이미 쓰는 구글 드라이브로 정했다.

1. **DB 는 늘 이 컴퓨터의 data 폴더에서 돈다.** 동기화 폴더(예: `D:\sync\aic`)에서 바로 쓰지 않는다. 구글 드라이브는 SQLite 의 본 파일과 WAL 파일을 따로, 다른 때에 올려 짝이 어긋난 파일을 받을 수 있고, 두 컴퓨터가 함께 쓰면 충돌 사본을 만들어 한쪽 작업이 사라진다. 이 컴퓨터의 G: 는 가상 드라이브라 SQLite 의 잠금도 믿기 어렵다.
2. **동기화 폴더에 두는 것.** `aic.sqlite`(SQLite 백업으로 뜬 한 파일, WAL 없음), `state.json`(내용 지문, 파일 sha256, 크기, 올린 컴퓨터와 때, 사람이 읽는 버전), `keys.json`, `active.json`(켜 있는 컴퓨터와 마지막 소식, 끈 때), `daily/aic-날짜.sqlite`(날마다 마지막 것, 30개). 키는 DB 에 해시로 들어 있어 DB 와 짝이 맞는 keys.json 을 함께 옮겨야 한다. 파일은 다른 이름으로 다 쓴 뒤 이름을 바꾸고, 파일을 먼저 지문을 나중에 쓴다.
3. **켤 때(저장소를 열기 전).**
   - 동기화 폴더가 없으면 켜지 않는다(구글 드라이브가 꺼져 있을 때 옛 데이터로 일하지 않게).
   - 다른 컴퓨터가 켜 있다고 적혀 있고 마지막 소식이 15분 안이면 켜지 않는다. 그 컴퓨터가 멈춘 것이 확실하면 `--sync-force`.
   - 마지막으로 맞춘 지문(`data/sync-state.json`)과 견주어, 동기화 폴더만 바뀌었으면 가져온다. 가져오기 전에 이 컴퓨터의 DB 와 키를 `data/backups/<때>-before-restore/` 에 남긴다(10개).
   - 동기화 폴더의 파일 sha256 이 state.json 과 다르면 동기화가 덜 끝난 것으로 보고 가져오지 않는다. 가져온 파일의 내용 지문도 다시 본다.
   - 이 컴퓨터만 바뀌었으면 그대로 켜고 첫 올리기에서 올린다.
   - 두 쪽이 모두 바뀌었으면 켜지 않는다. `--sync-take remote`(동기화 폴더의 것, 이 컴퓨터의 것은 data/backups 에 남는다)나 `--sync-take local`(이 컴퓨터의 것으로 덮어쓴다, 덮인 것은 daily 에 남는다)로 고른다.
4. **켜 있는 동안과 끌 때.** 켠 뒤 바로 한 번, 그 뒤 5분마다 바뀐 것이 있으면 올린다(파일 크기와 시각이 그대로면 읽지 않는다). Ctrl+C, 창 닫기(SIGHUP, SIGBREAK), SIGTERM 으로 끄면 저장소를 닫은 뒤 한 번 더 올리고 꺼졌다고 적는다. 켜 있는 동안 동기화 폴더의 것이 다른 컴퓨터가 바꾼 것이면 덮어쓰지 않고 알린다.
5. **내용 지문.** 모든 표의 모든 줄로 낸 sha256 이다. 파일 바이트(페이지 배치, 저널 방식)가 달라도 내용이 같으면 같다. 사람이 읽는 버전은 `doc-2 h161, story-1 h8 / fp 3f2a9c01b7de` 처럼 작업마다의 마지막 revision 과 지문 앞 12자다.
6. **AiAkiv 로 버전 확인.** 코어는 AiAkiv 키를 갖지 않는다. 컴퓨터를 바꿀 때 개발 세션(Claude)이 `scripts/sync-status.mjs --json` 의 버전을 AiAkiv 에 남기고, 다른 컴퓨터의 세션이 그 버전과 동기화 폴더, 가져온 DB 의 버전을 견준다. 셋이 같으면 구글 드라이브 동기화가 끝난 것이다.
7. **어디서 정하나.** 동기화 폴더는 `--sync` 인자, 환경 변수 `AIC_SYNC_DIR`, `data/sync.json` 의 `{"dir": ...}` 순서로 본다. 셋 다 없으면 동기화하지 않는다(지금까지와 같다). `--db` 를 준 때는 쓰지 않는다. sync.json 은 컴퓨터마다 따로 둔다.
8. **켜는 명령.** `scripts/server.ps1`(코어, `-Take`, `-Force`), `scripts/novel-ai.ps1`(작업 AI, `-Document`, `-Title`), `scripts/sync-status.mjs`(버전 견주기). 모두 저장소의 위치에서 경로를 셈하므로 노트북의 어느 경로에 두어도 된다. ps1 은 Windows PowerShell 5.1 에서도 한글이 깨지지 않게 BOM 을 붙였다. 저장소 경로에 빈칸이 있으면 watch 명령의 허용 규칙이 맞지 않아 novel-ai.ps1 이 멈춘다.
9. **확인.** `tests/storage/folder-sync.test.ts` 9개가 두 컴퓨터를 data 폴더 둘로 흉내 내어 위 규칙을 본다(실제 코어를 켜고 끄며 가져온 DB 와 키로 화면에 들어오는 것까지). 켜 있는 컴퓨터 검사, 덜 끝난 동기화, 두 쪽 바뀜, 덮어쓰기 막기, 키 가져오기, 가져오기 전 사본, 꺼짐 표시를 하나씩 빼면 시험이 실패함을 확인했다.
10. **설치 패키지.** `aic start`(app.ts)는 아직 동기화 옵션을 넘기지 않는다. 소스로 켜는 `main.ts` 와 위 스크립트만 쓴다.

## 14. 시작할 때 새 버전 알리기(rawdev 2026-12-01)

rawdev 의 요청: "aic를 시작할때 업데이트 체크 가능해?", 알릴 곳과 플러그인은 "둘 다 넣어줘". 그래서 터미널과 화면 둘 다에서 알리고, 설치 패키지와 플러그인을 함께 본다.

1. **확인하는 것.**
   - 설치 패키지 `aicommunicator` 는 npm 의 최신 버전 번호(`https://registry.npmjs.org/aicommunicator/latest` 의 `version`)를 읽는다.
   - 플러그인은 사이트(`aic plugin list` 가 쓰는 것)에서 설치된 플러그인의 최신 버전을 읽는다. 사이트에서 받은 플러그인만 본다. 설치 패키지에 든 플러그인은 설치 패키지가 새 버전이 되면 함께 바뀌므로 따로 알리지 않는다.
2. **언제.** `aic start` 가 코어를 켤 때와 켜진 코어가 처음 뜰 때 확인한다. 결과는 데이터 폴더의 `update-check.json` 에 두고, 하루(24시간)가 지나기 전에는 다시 묻지 않고 그것을 쓴다. 한 번의 확인은 2초 안에 끝나지 않으면 넘어가고, 확인이 실패해도 시작은 늦어지거나 멈추지 않는다.
3. **설치는 사람이 한다.** 알리기만 하고 받거나 바꾸지 않는다. 코어가 도는 중에 스스로 바꾸면 작업이 끊길 수 있기 때문이다.
4. **터미널.** `aic start` 가 시작 안내 앞에 한 줄씩 적는다. 새 설치 패키지가 있으면 지금 버전, 새 버전과 함께 `aic stop` 으로 끄고, 설치 명령(`npm i -g aicommunicator`)을 실행한 뒤, `aic start` 로 다시 켜라는 말을 이 차례로 적는다. Windows 에서는 켜진 코어가 올린 네이티브 파일을 지우거나 덮어쓸 수 없어 켠 채로 설치하면 실패할 수 있기 때문이다(22번, rawdev 2026-12-01 차례를 바꿈). 새 플러그인이 있으면 플러그인 id 와 두 버전을 적고 `aic plugin update` 를 안내한다. 이미 켜져 있어 `Already running` 일 때도 같은 줄을 적는다.
5. **화면.** 호스트 화면 위쪽에 작은 알림 한 줄을 보인다(설치 패키지, 새 플러그인 수). 누르면 명령을 복사할 수 있는 짧은 설명이 열린다. [닫기] 를 누르면 그 버전에 대해서는 다시 보이지 않는다(브라우저의 localStorage, 더 새 버전이 나오면 다시 보인다). 코어는 사람 키만 읽는 `GET /api/updates` 로 마지막 확인 결과를 준다. AI 에게는 보이지 않는다.
6. **보내는 것.** npm 에는 패키지 이름만, 사이트에는 지금 `aic plugin list` 가 보내는 것만 보낸다. 사용자, 작업, 키는 보내지 않는다.
7. **끄기.** 환경 변수 `AIC_NO_UPDATE_CHECK=1` 이면 확인하지 않는다. 시험은 이것을 켜거나, 가짜 주소(`AIC_UPDATE_REGISTRY`)를 쓴다.
8. **개발 저장소.** 소스로 도는 코어(설치 패키지가 아님)는 버전을 알 수 없으면 설치 패키지 확인을 건너뛴다.

**구현에서 정한 것(2026-12-01, 커밋 전).** rawdev 가 구현 도중 묻고 답하는 방식(yes/no 로 물은 뒤 설치)을 말했다가 "알람만 해" 로 되돌렸다. 그래서 위의 3번과 4번 그대로 알리기만 하고, AIC 는 `npm` 이나 `aic plugin update` 를 실행하지 않는다.

9. **함께 쓰는 모듈은 코어에 둔다.** `packages/core/src/registry/updates.ts` 의 `checkUpdates({ dataDir, currentVersion, plugins, now, fetch })` 를 켜진 코어(`start.ts` 의 `UpdateNotice`)와 `aic start`(`packages/cli/src/app.ts` 의 `checkStartUpdates`)가 함께 부르고, 데이터 폴더의 `update-check.json` 하나를 쓴다. 소스로 켜는 `main.ts` 도 같은 `startCore` 를 지나고, 화면이 읽는 `GET /api/updates` 가 코어에 있으며, `aic` 명령은 이미 코어의 등록 사이트 모듈을 가져다 쓰기 때문이다.
10. **`aic start` 는 코어를 켜기 전에 확인한다.** 이미 켜져 있으면 그 코어의 `run.json` 에 적힌 버전과 플러그인을 견주고, 아니면 이 `aic` 의 버전과 켜면 올라올 플러그인(`plannedPlugins`, 데이터 폴더의 것 가운데 설치 패키지에 같거나 높은 버전이 없는 것)을 견준다. `--background` 는 확인을 끝낸 뒤 코어를 켠다. 뒤에서 켜는 코어는 다른 프로세스라서, 먼저 끝내야 그 코어가 같은 것을 다시 묻지 않는다. 앞에서 켤 때는 확인과 코어 켜기를 함께 하고, 같은 프로세스 안의 확인은 데이터 폴더마다 한 번에 하나씩 돌아 코어의 확인이 `aic start` 가 쓴 파일을 읽는다. 그래서 켜기가 늦어지는 것은 `--background` 일 때 하루에 한 번, 길어야 2초다.
11. **파일에는 최신 버전만 둔다.** `{ npm: { registry, checkedAt, latest }, site: { registry, checkedAt, latest: { <플러그인 id>: <버전 또는 null> } } }` 이고, 지금 버전은 적지 않고 읽을 때마다 견준다. 그래서 사람이 새 버전을 설치하면 하루를 기다리지 않고 알림이 사라진다. 다시 묻는 것은 읽은 지 하루(24시간)가 지났을 때, 읽은 주소가 다를 때(`AIC_UPDATE_REGISTRY` 나 다른 등록 사이트), 견줄 플러그인이 파일에 없을 때(새로 설치함)다. 시계가 뒤로 가 앞날에 읽은 것으로 적혀 있으면 낡은 것으로 보고 다시 묻는다.
12. **읽지 못할 때.** npm 과 사이트의 요청을 함께 보내고 요청마다 2초(`UPDATE_TIMEOUT_MS`)가 지나면 그만둔다. 읽지 못하면 파일을 바꾸지 않고 마지막으로 읽은 것을 그대로 쓰며, 사람에게는 알리지 않는다. 인터넷에 닿지 않는 컴퓨터에서 켤 때마다 경고가 나오지 않게 하려는 것이다. 그런 컴퓨터에서는 켤 때마다 다시 묻지만, 닿지 않는 요청은 대개 바로 실패하고 길어도 2초다. `checkUpdates` 는 던지지 않는다.
13. **견주는 플러그인.** 올라온 플러그인 가운데 사람이 설치한 것(`origin` 이 `installed`)이고, 설치 기록에 사이트 주소(`registry`)와 `direct: true` 가 있으며, 기록의 버전이 올라온 버전과 같은 것만 견준다. 설치 패키지에 든 것, 손으로 넣은 폴더, 파일로 설치한 것은 빠진다. 의존으로 들어온 플러그인도 뺐다. `aic plugin update` 는 사람이 직접 설치한 것만 바꾸고 의존은 범위 안에서 따라 바뀌므로, 알려도 그 명령으로 알림이 사라지지 않기 때문이다. 묻는 사이트는 `aic plugin list` 와 같은 등록 사이트(`registryUrl`)이고, 최신 버전도 `aic plugin list` 처럼 사이트가 준 `latest` 다. 사이트에 없는 플러그인(`not_found`)은 알리지 않고 실패로도 보지 않는다.
14. **보내는 것.** npm 에는 `GET <npm 주소>/aicommunicator/latest` 하나, 사이트에는 견줄 플러그인마다 `GET /api/plugins/<id>` 하나다. `aic plugin list` 도 이 요청에는 키를 붙이지 않으므로, 사이트에 로그인한 키가 있어도 붙이지 않는다. 견줄 플러그인이 없으면 사이트에, 설치 패키지의 버전을 모르면 npm 에 묻지 않는다.
15. **버전 견주기.** 저장소에 있는 `compareVersions`(`packages/manifest/src/version.ts`, semver)를 쓴다. 0.10.0 은 0.9.0 보다 높고, 미리보기 버전은 숫자가 같은 정식 버전보다 낮다. 받은 값이 버전 모양이 아니면 쓰지 않는다.
16. **끄기.** `AIC_NO_UPDATE_CHECK` 가 비어 있지 않고 `0` 이 아니면 끈다. `aic start --no-update-check` 도 끄고, 뒤에서 켜는 코어에도 이 옵션을 넘긴다(2026-12-04 에 이 옵션을 없앴다. 26번). 끄면 묻지도, 파일을 읽거나 쓰지도 않고, 화면에는 알림이 나오지 않는다. npm 주소는 `AIC_UPDATE_REGISTRY` 가 바꾼다(빈 값은 주지 않은 것으로 본다).
17. **터미널의 줄.** 앞에서 켤 때, `--background`, `Already running` 모두 `Screen:` 줄 뒤, 시작 안내 앞에 적는다. 코어는 같은 줄을 기록에 남기지 않는다. 앞에서 켜면 같은 줄이 두 번 나오기 때문이다.

    ```text
    Update available: aicommunicator 0.4.0 (you have 0.3.17). To install it, run aic stop, then npm i -g aicommunicator, then aic start.
    Update available: plugin rawdev.tree 9.0.0 (you have 0.2.5).
    To update the plugins, run aic plugin update.
    ```

18. **화면.** 저장소 알림 바로 아래의 `#updateLine` 한 줄에 "새 버전이 있습니다: aicommunicator 0.4.0, 플러그인 1개" 처럼 보인다. 누르면 명령 네 줄(`aic stop`, `npm i -g aicommunicator`, `aic start`, `aic plugin update`)이 이 차례로 각각의 [복사] 와 함께 열리고, 켜진 AIC 가 설치할 파일을 쥐고 있으면 설치가 실패하므로 먼저 끈다는 설명이 붙는다. 설치하는 버튼은 두지 않았다. [닫기] 는 보인 버전들(`aicommunicator@0.4.0`, `rawdev.tree@9.0.0` 같은 것)을 이 브라우저의 localStorage `aic-updates-closed` 에 남기고 200개까지 둔다. 보일 버전이 모두 닫은 것이면 보이지 않고, 하나라도 새 것이면 모두 다시 보인다. localStorage 를 읽거나 쓰지 못해도 그 화면에서는 닫힌다. 화면은 알림 연결을 이을 때마다(처음 열 때와 코어를 다시 켰을 때) `GET /api/updates` 를 읽는다. 영어 글은 `lang-en.js` 에 있다.
19. **`GET /api/updates`.** 사람 키만 받고 AI 키는 403 이다. 켠 뒤의 확인이 아직 돌면 끝날 때까지 기다렸다 답한다. 답은 읽을 때마다 파일에서 다시 견준 것이라서, 켜진 코어 옆에서 `aic start` 가 파일을 새로 쓰면 다음 읽기에 따른다. 모양은 `{ ok, off, checkedAt, package: { current, latest } 또는 null, plugins: [{ id, current, latest, title }] }` 이고, 읽지 못한 까닭은 싣지 않는다.
20. **시험이 npm 에 닿지 않게.** `npm test` 는 `tests/test-env.mjs` 를 먼저 읽어 `AIC_NO_UPDATE_CHECK=1` 로 돈다(`package.json` 의 `test`). 시험 프로세스와 그 아래에서 켜는 `aic` 가 이 값을 물려받는다. 지금은 설치 패키지 모양으로 코어를 켜는 시험이 없어 끄지 않아도 npm 에는 닿지 않지만, 사이트에서 받은 플러그인을 둔 시험이 가짜 사이트에 요청을 더 보내지 않도록 모두 끈다. 새 버전 확인을 보는 시험은 그 값을 지우거나 `env` 를 따로 준다.
21. **시험과 확인한 것.**
    - `packages/core/src/registry/updates.test.ts` 11개: 보내는 요청과 파일의 모양, 하루 안에는 다시 묻지 않음과 하루가 지나면 다시 물음, 새로 설치한 플러그인이 있으면 사이트만 다시 물음, 2초 한도(실제 2초를 기다림), 닿지 않거나 답이 틀릴 때 마지막 것을 씀, 끄는 환경 변수, semver 견주기, 설치 패키지에 든 것과 의존과 손으로 넣은 것 빼기, 버전을 모르면 npm 에 묻지 않음, 켜기 전에 짐작한 플러그인, 한 번에 하나씩 돌기와 `UpdateNotice`.
    - `tests/e2e/updates.test.ts` 2개: 가짜 npm(`AIC_UPDATE_REGISTRY`)과 가짜 등록 사이트로 켠 코어의 `GET /api/updates`(사람 키는 결과, AI 키는 403), 사이트에는 `rawdev.tree` 하나만 묻고 키를 붙이지 않음, 다시 켜면 묻지 않음, 새 버전을 설치하면 알림이 사라짐, `updateCheck: false` 와 `AIC_NO_UPDATE_CHECK=1`, 버전을 모르는 코어.
    - `packages/cli/src/updates.test.ts` 2개: 소스로 켠 `aic start --background` 가 `Screen:` 뒤, 시작 안내 앞에 플러그인 줄을 적고 `Already running` 도 같은 줄을 적으며 `--no-update-check` 면 적지 않음, 뒤에서 켠 코어에도 `--no-update-check` 가 넘어감. 설치 패키지 모양의 Layout 으로 부른 `checkStartUpdates` 의 npm 줄과 켜진 코어의 버전.
    - 위 시험이 실제로 지키는지 코드를 한 군데씩 망가뜨려 확인했다. 하루 검사를 없애면 3개, `origin` 검사나 `direct` 검사를 없애면 1개, 끄는 환경 변수를 무시하면 1개, 견주기를 "다르면 알림" 으로 바꾸면 1개, npm 요청의 2초 한도를 없애면 1개, `Already running` 의 줄을 빼면 CLI 시험 1개가 실패했다. 확인한 뒤 모두 되돌렸다.
    - `npm test`: 시험 1572개 가운데 통과 1570, 실패 0, 건너뜀 2. `npx tsc -p . --noEmit` 는 이번 일과 상관없는 `packages/plugin-plan/src/screen.test.ts` 471, 474줄의 오류만 남았다.
    - `tests/browser/updates.check.mts`(headless Edge, 포트 4491, `npm test` 밖): 위쪽 알림 한 줄, 누르면 명령 네 줄과 [복사], 설치하는 버튼이 없음, [닫기] 뒤 다시 열어도 보이지 않음, 더 새 버전이 나오면 다시 보임, 영어 화면, 375px 좁은 창, 스크립트 오류 없음. 7단계 모두 통과했다.
    - 손으로: 임시 데이터 폴더와 포트 4492, 가짜 등록 사이트로 소스의 `aic start --background`, 이미 켜졌을 때의 `aic start`, `--no-update-check`, `aic stop` 을 차례로 불러 위 17번의 플러그인 줄이 나오고 사이트에는 `GET /api/plugins/rawdev.tree` 한 번만 간 것을 보았다.
22. **하지 않은 것과 확인하지 못한 것.**
    - 실제 npm(`registry.npmjs.org`)과 실제 등록 사이트에는 묻지 않았다. 모두 가짜 주소로만 돌렸다.
    - `build.mjs` 로 만든 설치 패키지로 `aic start` 를 켜서 npm 줄을 본 것은 하지 않았다. 소스로 켠 `aic` 는 버전을 모르므로 npm 줄은 설치 패키지 모양의 Layout 으로 함수를 불러 확인했다.
    - Windows 에서 코어가 켜진 채로 `npm i -g aicommunicator` 를 하면 실패할 수 있어서 안내의 차례를 `aic stop`, `npm i -g aicommunicator`, `aic start` 로 바꿨다(rawdev 2026-12-01). 이 컴퓨터에서 `better-sqlite3` 의 네이티브 파일을 한 프로세스가 올린 채로 두고 다른 프로세스에서 시험하자, 폴더 이름 바꾸기는 되었지만 그 파일 지우기는 EPERM, 덮어쓰기는 EBUSY 로 실패했다. 바꾼 곳은 4번, `updateLines`, 화면의 글과 명령 차례, `lang-en.js`, `packages/cli/README.md` 다. 켠 채로 설치할 때 npm 이 실제로 어떻게 되는지는 전역 설치를 건드리지 않으려고 돌려 보지 않았다. Claude Desktop 같은 대화창이 띄운 `aic bridge` 는 저장소를 열지 않으므로 그 파일을 올리지 않는다고 보았지만, 실제로 확인하지는 않았다.
    - 켜진 코어는 켠 뒤 한 번만 확인한다. 며칠 켜 둔 코어의 화면은 그때의 결과를 보이고, `aic start` 를 다시 부르면(`Already running`) 파일이 새로 써져 화면도 따른다. (2026-12-04 에 바꿨다. 26번)
    - 새로 설치한 `aic` 와 켜진 코어의 버전이 다른 경우(설치한 뒤 다시 켜지 않음)를 따로 알리지 않는다. `Already running` 은 켜진 코어의 버전으로 견주므로 새 버전 줄과 `aic stop`, `aic start` 안내가 그대로 나온다.
    - `run.json` 에 `origin` 이 없는 옛 코어가 켜져 있으면 `Already running` 에서 플러그인 줄이 나오지 않는다.
23. **AI 가 시작할 때 알린다(rawdev 2026-12-03).** rawdev 가 대화에서 "aic 시작해" 라고 하면 알림이 저절로 보이기를 바랐다. 그래서 `start_work` 의 응답에 `updates: { package?, plugins, lines }` 를 싣는다. `lines` 는 터미널의 줄(17번)과 같고 설치 명령이 들어 있다. 켠 뒤의 확인이 아직 돌면 2초(`START_UPDATE_WAIT_MS`)까지만 기다린다. 새 버전이 없거나, 확인을 껐거나, 읽지 못했거나, 2초 안에 끝나지 않으면 이 칸을 빼고, 확인 때문에 `start_work` 가 실패하지 않는다. 키, 경로, 읽지 못한 까닭은 싣지 않는다. GUIDE 의 "When you start" 와 `start_work` 설명은 AI 에게 `updates` 가 있으면 사람에게 한 번, 한두 문장으로 새 버전과 `lines` 의 명령을 알리고, 스스로 설치하거나 명령을 실행하지 말고, 하던 대로 이어 가라고 말한다. 화면의 알림 한 줄과 `aic start` 의 줄은 그대로다. 시험은 `tests/e2e/updates.test.ts` 에 5개를 더했다. (2026-12-04 에 읽은 지 한 시간이 지났으면 다시 묻고, 2초 안에 끝나지 않으면 파일의 마지막 결과를 싣도록 바꿨다. 26번)
24. **묶음 받기의 X-AIC-Client 머리글(rawdev 2026-12-03, aicommunicator 1.2.0).** 새 버전 확인과 따로, 사람이 화면에서 사용 통계를 켠 동안에만 플러그인 묶음을 받을 때 `X-AIC-Client: aic=1.2.0; os=win32; ai=claude-code; via=install` 머리글 하나를 보낸다. 사용 통계는 처음에 꺼져 있고 켜는 버튼은 화면에 따로 만든다. 칸의 뜻, `ai` 를 정하는 방법, `via` 의 값은 [registry.md](../design/registry.md) 6절에 있다. 켜져 있는지는 데이터 폴더의 `usage-stats.json` 이 `{ "on": true }` 인지로 본다(`usageStatsOn`, `packages/core/src/registry/usage-stats.ts`). 환경 변수 `AIC_NO_STATS` 가 비어 있지 않고 `0` 이 아니면 `AIC_NO_UPDATE_CHECK` 처럼 파일과 상관없이 끈다. 키, 사용자 이름, 작업 id, 경로, 컴퓨터 이름은 보내지 않는다. 시험은 `packages/cli/src/client-header.test.ts` 6개다.
25. **사용 통계 켜기와 사용 보고(rawdev 2026-12-03, aicommunicator 1.2.0).** rawdev 는 받은 횟수만이 아니라 사람들이 실제로 어떤 플러그인을 쓰는지 알고 싶어 했다. 그래서 호스트 화면 위쪽 줄에 [사용 통계 보내기] 아이콘 버튼을 두고, 사람이 켠 동안에만 하루에 한 번 등록 사이트에 사용 보고를 보낸다. 자세한 규칙은 [registry.md](../design/registry.md) 6절에 있다.
    - **처음에는 꺼져 있다.** 켜는 것은 사람이 화면에서 누를 때뿐이다. 꺼져 있을 때 버튼을 누르면 다음에 보낼 보고의 JSON 그대로와 [보내기], [취소] 가 보이고, [보내기] 를 눌러야 켜진다. 켜져 있으면 마지막으로 보낸 보고(보낸 때와 JSON), 다음 보고, [끄기] 가 보인다. 끄기는 [끄기] 한 번이다. 읽기와 켜고 끄기는 사람 키만 받는 `GET`, `POST /api/usage-stats` 이고 AI 키는 403 이다. 켜는 MCP 도구, 명령 옵션, 환경 변수는 두지 않았다.
    - **처음 화면의 안내(rawdev 2026-12-03 "aic page를 처음 실행할때 통계 보내기 꺼진채로 page 띄워줘. 켜면 유지보수에 도움된다는 코멘트도 달아줘. 안켜면 다시 처음 실행할때 보이게 하고, 다시 안보이기 버튼도 달아줘").** 꺼져 있으면 코어를 켠 뒤 처음 연 화면의 위쪽 줄 아래에 얇은 띠를 보인다. 작업을 가리는 창으로 만들지 않은 것은 처음 화면에서 하려던 일을 막지 않으려는 것이다. 띠에는 꺼진 스위치 모양, 켜 주면 AIC 와 플러그인을 유지하고 고치는 데 도움이 된다는 글, 보내는 것과 보내지 않는 것, [켜기], [나중에], [다시 보지 않기] 가 있다. [켜기] 는 위쪽 줄의 버튼과 같은 창을 열 뿐이라 JSON 을 보고 [보내기] 를 눌러야 켜진다. [나중에] 와 [켜기] 는 그 코어가 켜진 동안만 닫고(화면을 다시 읽어도 나오지 않는다), 다음에 코어를 켜면 다시 보인다. 같은 프로세스에서 플러그인을 설치해 코어를 다시 켤 때는 닫은 것을 이어받는다(`StartOptions.usagePrompt`, `main.ts` 와 `aic start` 가 프로세스마다 하나 만든다). [다시 보지 않기] 는 `usage-stats.json` 에 `"dontAsk": true` 를 적는다. 켜 둔 동안과 켰다가 끈 뒤에도 보이지 않는다. 켰다가 끈 것은 사람이 이미 정한 것이라 다시 묻지 않기로 했다.
    - **연 횟수를 더하는 곳.** 사람의 화면이 플러그인 화면을 올리기 전에 읽는 `GET /api/documents/<id>/screen` 을 사람 키로 부를 때다(`server.ts`). 작업을 열 때, 편집하는 화면을 옮길 때, [보기] 가 그렇다. AI 키의 읽기, 외부 연결 화면, 알림으로 막은 화면은 넣지 않는다. 플러그인 화면 파일(`/plugin/<id>/ui/index.html`)은 키 없이 나가므로 그곳에서는 더하지 않았다.
    - **적는 플러그인.** 설치 패키지에 든 `aic.` 플러그인과, 보고를 보내는 그 사이트에서 받아 설치한 그 버전뿐이다(`countsPlugin`). 손으로 넣거나 파일로 설치하거나 다른 사이트에서 받은 플러그인의 id 는 남에게 알리지 않은 이름일 수 있어 적지 않는다. AI 앱 이름은 그날 MCP 로 연결하거나 부른 대화의 `clientInfo.name` 을 머리글과 같은 규칙으로 걸러 10개까지 적는다.
    - **보내기.** 보고는 `{ day, aic, os, ai, plugins: [{ id, version, opens }] }` 이고 `POST <등록 사이트>/api/usage` 로 키와 쿠키 없이 보낸다. 코어가 켜질 때와 켜진 동안 한 시간마다 보고, 마지막으로 보낸 뒤 24시간이 지났으면 날짜가 끝난 UTC 날짜만 보낸다. 보내지 못하면 남겨 다음에 보내고, 사이트가 받지 않는다고 답한 날짜(400, 413, 422)와 7일보다 오래된 날짜는 버린다. 요청 하나는 5초를 넘으면 그만두고, 코어 켜기를 기다리게 하거나 던지지 않는다. 소스로 켠 코어는 버전을 모르므로 `aic` 를 뺀다.
    - **파일.** 데이터 폴더의 `usage-stats.json` 에 `on`, `onAt`, `dontAsk`, 아직 보내지 않은 날짜(`pending`, 그 숫자를 모은 사이트 주소와 함께), 마지막으로 보낸 보고(`lastSent`)를 둔다. 화면이 경로를 보인다. 24번의 머리글도 같은 파일의 `on` 을 본다.
    - **강제로 끄기.** `AIC_NO_STATS` 가 비어 있지 않고 `0` 이 아니면 모으기, 보내기, 머리글, 처음 화면의 안내가 모두 없고 화면에서도 켜지 않는다.
    - **시험.** `packages/core/src/registry/usage-stats.test.ts` 11개(모으는 플러그인, 끝난 날만 보내기, 하루에 한 번, 실패와 거절, 7일, 다른 사이트, 한도, 끄는 환경 변수, 요청의 모양, 처음 화면의 안내)와 `tests/e2e/usage-stats.test.ts` 6개(켠 코어의 사람 키와 AI 키, 처음에는 꺼짐, 켠 동안만 적기, 보고의 칸, 가짜 사이트로 끝난 날만 보내기, 실패 뒤 다시 보내기, 처음 화면의 안내와 다시 켜기, `AIC_NO_STATS`, 머리글이 켜고 끄기를 따름)다.
26. **켜 둔 코어와 start_work 의 다시 확인, `--no-update-check` 없앰(rawdev 2026-12-04).** 다른 컴퓨터의 aicommunicator 1.3.1 코어에 "aic 시작해" 라고 했는데 그날 나온 1.4.0 과 1.4.1 을 알리지 않았다. 부팅할 때 켜진 코어는 켠 뒤 한 번만 확인했고(22번), `checkUpdates` 는 읽은 지 하루가 지나기 전에는 다시 묻지 않았기 때문이다.
    - **start_work.** 읽은 지 한 시간(`START_RECHECK_MS`, `packages/core/src/mcp/mcp.ts`)이 지난 곳은 다시 묻는다. 이때만 `checkUpdates` 에 `maxAgeMs` 로 한 시간을 주어 하루 기준을 건너뛴다. 요청마다 2초 한도와 던지지 않는 것은 그대로다. 2초(`START_UPDATE_WAIT_MS`) 안에 끝나지 않으면 파일의 마지막 결과를 싣는다. 23번에서는 이때 칸을 뺐지만, 다시 묻느라 이미 알던 새 버전이 빠지지 않게 바꿨다. 끝나지 않은 확인은 뒤에서 계속 돌아 파일을 채우고, 다음 `start_work` 가 그것을 쓴다. 실패한 확인은 파일을 바꾸지 않으므로 인터넷에 닿지 않는 컴퓨터에서는 `start_work` 를 부를 때마다 다시 묻는다. 닿지 않는 요청은 대개 바로 실패한다.
    - **켜 둔 코어.** `UpdateNotice.view`(화면의 `GET /api/updates` 와 `start_work`)는 마지막 확인이 알려 준 것이 하루가 지났으면 뒤에서 다시 확인한다. 알려 준 것의 때는, 그 확인이 묻지 않고 파일의 것을 썼으면 파일에 적힌 읽은 때이고, 묻다가 실패했으면 확인이 끝난 때다. 그래서 켤 때 23시간 된 파일을 쓴 코어는 한 시간 뒤에 다시 묻고, 닿지 않는 컴퓨터에서는 화면을 열 때마다 묻지 않고 하루를 기다린다.
    - **한 번에 하나.** 도는 확인의 기준이 같거나 짧으면 그것을 함께 기다린다. 켠 뒤의 확인(하루 기준)이 도는 중에 `start_work` 가 오면 한 시간 기준의 확인을 그 뒤에 이어 돌리고, 뒤의 것은 앞의 것이 쓴 파일을 읽는다. 함께 불린 `start_work` 둘은 npm 과 사이트에 한 번씩만 묻는다.
    - **`--no-update-check` 없앰.** 사람이 새 버전 확인을 끄지 못하게 했다. `aic start` 는 옛 시작 명령(다른 컴퓨터의 부팅 때 켜기 같은 것)이 멈추지 않도록 이 옵션을 받기만 하고, "The --no-update-check option was removed; AIC checks for new versions." 한 줄을 적은 뒤 평소처럼 확인한다. 뒤에서 켜는 코어에는 넘기지 않는다. 도움말의 설명, `StartExtra.noUpdateCheck`, `StartOptions.updateCheck`, `UpdateNotice` 의 `enabled` 를 뺐다. 환경 변수 `AIC_NO_UPDATE_CHECK` 는 시험이 npm 에 닿지 않게 하려고(20번) 남겼고, 사람이 읽는 안내(README, install-and-cli.md, 도움말)에는 적지 않는다.
    - **시험.** `packages/core/src/registry/updates.test.ts` 에 5개(한 시간 기준, `start_work` 가 두 시간 된 파일이면 다시 묻고 10분이면 묻지 않음, 켜 둔 코어의 하루마다 다시 확인, 함께 불린 `start_work`, 2초 안에 끝나지 않을 때 파일의 것)를, `tests/e2e/updates.test.ts` 에 3개(두 시간 된 파일과 npm 의 1.4.1, 10분 된 파일, 함께 불린 `start_work`)를 더했다. `--no-update-check` 를 보던 시험(`packages/cli/src/updates.test.ts`)은 옵션을 받고 한 줄을 적은 뒤 평소처럼 확인하는지, 뒤에서 켠 코어의 `core.log` 에 그 옵션이 없는지 보도록 고쳤다.
