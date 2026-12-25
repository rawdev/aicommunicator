# 설치와 aic 명령

AIC 는 npm 패키지 `aicommunicator` 하나로 설치하고, 그 안의 `aic` 명령으로 코어를 켜고 끄며 AI 대화창에 연결을 등록한다. 사람은 처음 한 번 `aic setup` 으로 쓰는 AI 대화창에 등록하고, 그 뒤로는 AI 대화창에서 일을 시작한다. 대화창이 켜질 때 코어가 뒤에서 저절로 켜지고, AI 가 `start_work` 를 부르면 화면이 열린다. AI 와 AIC 의 통신은 언제나 MCP 이고, `aic` 명령은 사람의 컴퓨터에서 코어를 다루는 도구다. 이 문서는 설치 패키지의 모양, `aic` 명령, 대화창 등록과 코어가 켜지는 차례, 새 버전 알림을 적는다. 사람이 읽는 사용 안내는 영어로 된 `packages/cli/README.md` 에 있다.

## 1. 설치 패키지

- **이름.** 공개 패키지 이름은 `aicommunicator` 이고 명령 이름은 `aic` 다. npm 의 `aic` 라는 이름은 다른 패키지가 이미 쓰고 있기 때문이다. `npx` 로 바로 쓸 때는 `npx aicommunicator start` 처럼 패키지 이름을 적는다([035 3절, 11절](../history/035_install_design.md)).
- **설치.** Node.js 22.13 이상이 있으면 `npm i -g aicommunicator` 한 줄이다. 저장소를 받을 필요가 없다. npm 공개 패키지를 먼저 고른 것은 Node.js 가 있는 컴퓨터에 가장 싸게 배포하는 방법이기 때문이다. Node.js 를 모르는 사람을 위한 설치 프로그램과 트레이 앱은 나중에 만들되, 켜기와 등록 논리를 명령 해석과 떨어진 함수(`packages/cli/src/app.ts` 의 `startHere`, `startDetached`, `runningCore`, `register`)로 두어 그대로 감쌀 수 있게 했다([999 4.1절](../history/999_decisions.md)).
- **묶는 방법.** `npm run build` 가 플러그인을 빌드하고 `packages/cli/build.mjs` 가 설치 패키지를 `packages/cli/dist` 에 만든다. esbuild 가 CLI, 코어, `@aic/protocol`, `@aic/plugin-sdk`, `@aic/link-protocol` 을 `bin/aic.js` 하나로 묶어 설치한 쪽에서는 tsx 없이 돈다. 저장소의 `@aic/*` 패키지는 TypeScript 소스를 그대로 내보내는 비공개 패키지라 npm 에 따로 올리지 않는다.
- **묶지 않는 의존.** `better-sqlite3`, `pg`, `@resvg/resvg-js`, `quickjs-emscripten`, `@modelcontextprotocol/sdk`, `zod`, `ws` 는 의존으로 둔다. 네이티브 모듈이거나 자기 폴더의 파일(wasm)을 읽기 때문이다. `better-sqlite3` 는 Windows, macOS, Linux(glibc 와 musl)의 x64 와 arm64 빌드를 패키지 안에 두어, 설치할 때 C++ 빌드 도구가 필요 없다. 이 여덟 가지 밖의 환경에서는 설치는 되지만 켤 때 실패한다.
- **MySQL 과 SQL Server 드라이버.** 그대로 의존에 두면 설치 크기가 66MB 늘어나므로 `drivers/mysql2.cjs`, `drivers/mssql.cjs` 한 파일씩으로 묶어 넣는다. 그래서 SQL Server 의 Azure 로그인은 빠지고 SQL 로그인만 된다([999 3.3절](../history/999_decisions.md), [032 45절](../history/032_common_protocol_detail_design.md)).
- **함께 드는 것.** `bin/aic.js`, 호스트 화면(`host-ui/`), 플러그인(`plugins/plugin-*/`), 외부 연결 도구의 JSON Schema(`schema/`), 드라이버, `README.md`, `LICENSE` 다. 플러그인은 저장소의 `packages/plugin-*` 가운데 manifest 와 빌드가 있는 것이 모두 들고, 각 플러그인의 manifest, 빌드된 논리, `ui/`, `LICENSE`, 설명서와 예제 파일만 담는다. rawdev 가 만든 `aic.` 플러그인이 여기에 든다([999 4.2절](../history/999_decisions.md)).
- **올리기.** `packages/cli/package.json` 에는 실수로 올라가지 않게 `"private": true` 가 있고, rawdev 가 `packages/cli/dist` 에서 `npm publish` 로 올린다.
- **MCP 공식 목록.** [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io) 에는 `packages/cli/server.json` 을 올린다. 거기 적힌 명령은 `npx aicommunicator bridge` 이고, bridge 가 꺼진 코어를 켜므로 먼저 설치하거나 켤 것이 없다. `build.mjs` 는 이 파일의 이름을 설치 패키지의 `mcpName` 에 넣고(목록이 npm 패키지의 주인을 이것으로 확인한다), 버전이 `packages/cli/package.json` 과 다르면 멈춘다. 그래서 버전을 올릴 때 `server.json` 의 두 곳(`version`, `packages[0].version`)도 함께 올린다. 목록은 새 npm 버전을 스스로 따라오지 않으므로, npm 게시가 끝난 뒤 rawdev 가 `packages/cli` 에서 `mcp-publisher publish` 를 실행한다.

## 2. CLI 와 MCP 의 역할

AI 와 AIC 의 통신은 MCP 하나다. CLI 는 AI 가 쓰는 통로가 아니라 사람의 컴퓨터에서 코어를 켜고, 화면을 열고, AI 대화창에 MCP 서버를 등록하는 도구다. MCP 를 고른 것은 셸이 없는 AI 대화창(Claude Desktop)에서도 쓸 수 있어야 하고, 코어가 이미 MCP 로 만들어져 있으며, 도구 설명이 커진 문제는 통로가 아니라 안내 글을 도구 설명 밖으로 빼는 일이기 때문이다([999 4.1절](../history/999_decisions.md)).

예외는 AI 를 깨우는 일이다. MCP 서버는 쉬고 있는 AI 를 다시 부를 수 없고 그 일은 AI 를 돌리는 대화창만 할 수 있다. 그래서 Claude Code 2.1.327 부터는 `aic bridge` 가 그 대화의 받은 편지함에 글을 넣고, 그럴 수 없으면 AI 가 `aic watch` 명령을 백그라운드로 켜 두면 명령이 끝날 때 대화창이 AI 를 다시 부른다. 두 방법 모두 코어에서 읽기만 하고, AI 의 요청과 답은 여전히 MCP 로만 간다(6절).

## 3. 데이터 폴더와 포트

| 운영체제 | 기본 폴더 |
| --- | --- |
| Windows | `%USERPROFILE%\.aic`. 그 폴더가 없고 옛 기본 폴더 `%LOCALAPPDATA%\aic` 가 이미 있으면 옛 폴더를 그대로 쓴다(3.1절) |
| macOS | `~/.aic` |
| Linux | `$XDG_DATA_HOME/aic`, 그 변수가 없으면 `~/.aic` |

환경 변수 `AIC_HOME` 이나 `--data` 로 바꾼다. 소스로 켤 때(`npm start`, `packages/core/src/main.ts`)는 저장소의 `data/` 를 쓴다. 기본 포트는 4320 이고 `--port` 로 바꾼다.

| 파일 | 무엇 |
| --- | --- |
| `aic.sqlite` | 기본 저장소(이 컴퓨터의 SQLite). 화면에는 "로컬" 로 보인다 |
| `keys.json` | 사람의 접속 구분자. 소유자만 읽게 둔다. DB 에는 해시만 있다 |
| `run.json` | 켜진 코어의 프로세스 번호, 포트, 주소, 올린 플러그인. 꺼질 때 지운다 |
| `core.log` | 뒤에서 켠 코어의 기록 |
| `connections.json`, `secrets.json` | 외부 연결의 정의와 비밀값 |
| `settings.json` | 화면 언어와, AI 가 요청하면 커서를 넘기는 설정(`cursorToAi`, [커서](cursor.md) 6절 8번) |
| `turns.json` | 여러 AI 의 토론을 사람이 허락한 상태와 차례([번갈아 쓰기](turn-taking.md) 8절). DB 와 내보내기에는 넣지 않는다 |
| `questions.json` | 질문함의 질문을 어느 대화가 물었고 답이 전해졌는지([질문함](questions.md) 4절). 질문과 답의 글은 없다. DB 와 내보내기에는 넣지 않는다 |
| `receivers.json` | 작업마다 사람이 고른 받는 대화와, AI 가 스스로 등록한 이름, 대화마다 앞 토론에서 맡은 역할과 그 일([받는 대화](chat-receiver.md) 4절). 대화창의 제목은 두지 않는다. DB 와 내보내기에는 넣지 않는다 |
| `teams.json` | 사람이 저장한 토론 팀([맡은 일과 저장한 팀](discussion-teams.md) 2절). DB 와 내보내기에는 넣지 않는다 |
| `registry.json` | 등록 사이트의 주소와 올리기 키 |
| `update-check.json` | 새 버전 확인의 마지막 결과(7절) |
| `usage-stats.json` | 사용 통계를 켰는지, 아직 보내지 않은 날짜의 숫자, 마지막으로 보낸 보고(7절, [registry.md](registry.md) 6절). 처음에는 없다 |
| `phone/` | 휴대폰 앱의 연결(`phone-link.json`: 켜짐, 포트, 비밀 값, 받는 대화)과 휴대폰에서 온 부탁마다의 폴더([휴대폰 앱의 연결](phone-link.md) 3.4절). 처음에는 없다. DB 와 내보내기에는 넣지 않는다 |
| `plugins/` | 사람이 설치한 플러그인, 설치 기록 `installed.json`, 알림 `advisories.json`, 바꾸기 전의 옛 폴더 `.old/` |
| `watch-codex.log` | 코어가 켠 Codex 지켜보기의 기록 |

### 3.1 Microsoft Store 앱이 만드는 AppData 사본(Windows, 2026-12-08)

1. **무엇이 일어났나.** Microsoft Store 에서 설치한 앱(MSIX, Claude 데스크톱 같은 것)과 그 앱이 띄운 프로세스(대화창이 켜는 `aic bridge`, bridge 가 뒤에서 켠 코어)는 `%USERPROFILE%\AppData` 아래에 쓰는 파일을 실제 폴더가 아니라 앱 전용 사본(`%LOCALAPPDATA%\Packages\<패키지>\LocalCache\Local`, Roaming 은 `LocalCache\Roaming`)에 쓴다. 읽을 때는 사본에 있는 파일은 사본에서, 없는 파일은 실제 폴더에서 읽는다. 다른 PC 에서 옛 기본 폴더 `%LOCALAPPDATA%\aic` 가 이렇게 갈라졌다. Store 에서 설치한 Claude 쪽은 사본의 `aic.sqlite` 와 `keys.json` 을 실제 폴더의 `run.json` 과 WAL 파일과 함께 읽었고, 그 때문에 DB 가 깨진 것으로 보인다. 그 bridge 는 실제 폴더의 `run.json` 이 가리키는 코어에 사본의 접속 구분자로 붙다가 401 을 받았다.
2. **기본 폴더를 AppData 밖으로 옮겼다.** 차례는 `AIC_HOME`, 이미 있는 `%USERPROFILE%\.aic`, 이미 있는 옛 `%LOCALAPPDATA%\aic`, 둘 다 없으면 `%USERPROFILE%\.aic` 다(`paths.ts` 의 `defaultDataDir`). 옛 폴더를 저절로 옮기지 않는다. Store 앱 안에서 옮기면 사본과 실제 폴더가 섞인 내용을 옮기게 되기 때문이다. 옮기기는 사람이 한다.
3. **갈라진 사본을 알린다.** 데이터 폴더가 `%LOCALAPPDATA%` 나 `%APPDATA%` 아래이면 `Packages\*\LocalCache\Local`(`%APPDATA%` 면 `Roaming`) 아래에 같은 상대 경로의 폴더가 있는지 본다. Packages 를 읽지 못하면 사본이 없는 것으로 본다. 사본이 있으면 데이터 폴더에 표시 파일 `.aic-virt-probe-<프로세스 번호>` 를 써 보고, 그 파일이 사본 쪽에 나타나는지로 이 프로세스가 사본에 쓰는지 본 뒤 지운다. 사본이 없으면 표시 파일을 쓰지 않는다. 사본에 쓰는 프로세스라면 그 쓰기가 사본 폴더를 새로 만들기 때문이다. 이 확인이 실패해도 코어는 그대로 켜진다.
   - 사본이 있으면 코어 시작 로그(한 줄), `aic status`(`--json` 은 `dataFolderWarning`), `start_work` 의 `data_folder_warning`, bridge 와 `aic open` 이 코어를 켜지 못했을 때의 글에 같은 영어 안내를 적는다. 안내는 무엇이 문제인지 한 문장과 고치는 차례다. 시작 메뉴에서 연 PowerShell(대화창 안의 터미널이 아닌 것)에서 `aic stop` 을 부르고, 데이터 폴더와 사본 폴더를 백업하고, 데이터 폴더를 `%USERPROFILE%\.aic` 로 옮기거나 `AIC_HOME` 을 AppData 밖의 폴더로 정하고, 대화창 앱을 모두 다시 켠다.
   - 사본은 없고 옛 폴더를 쓰는 중이면 코어 시작 로그와 `aic status` 에만 옮기기를 권하는 짧은 글을 적는다.
   - 화면은 바꾸지 않았다.
4. **접속 구분자가 거절되면 코어를 새로 켜지 않는다.** `run.json` 의 주소(없으면 그 포트)에서 코어가 답하는데 이 데이터 폴더의 접속 구분자를 거절하면(401, 403) 꺼진 것으로 보지 않는다. 다른 데이터 폴더로 켠 코어이거나, Store 앱이 사본의 접속 구분자를 읽은 것일 수 있다. 그대로 새 코어를 켜면 한 데이터 폴더에 코어가 둘이 되거나 사본의 DB 를 열게 된다.
   - `aic status` 는 켜졌다고도 꺼졌다고도 하지 않고 그 까닭을 적는다(`--json` 은 `refused`).
   - `aic start`, `aic open`, `aic bridge` 는 코어를 켜지 않고 까닭을 적은 오류로 끝난다. bridge 가 이미 대화창과 붙은 뒤 다시 붙을 때도 켜지 않고 그 글을 JSON-RPC 오류로 돌려준다. 사본이 있으면 3번의 안내를 붙인다.
   - `aic stop` 은 그 코어에 끄는 요청을 보내지 않고 `run.json` 도 남긴다. 왜 끄지 않았는지 적고 끝 코드 1 로 끝난다.
5. **AppData 아래 폴더는 SQLite 저장소로 고르지 못한다(rawdev 2026-12-08).** 같은 사본 문제가 생기기 때문이다([storage.md](storage.md) 4절 9번의 `appdata_folder`, 5절). 이미 AppData 아래로 등록한 저장소와 `--db sqlite:<AppData 아래 경로>` 는 막지 않고, 코어 시작 로그와 `aic status`(`--json` 은 `storageFolderWarnings`)에 알린다. `--db` 는 `run.json` 에 남지 않아 시작 로그에만 적는다.
6. **시험.** 이 PC 에는 MSIX 로 켠 프로세스가 없어 실제 사본 쓰기는 확인하지 못했다. 시험은 임시 폴더에 LOCALAPPDATA 와 Packages 아래의 사본을 만들어 흉내 낸다(`packages/cli/src/appdata.test.ts`).

## 4. 명령

모든 명령은 `--port` 와 `--data` 를 받는다. 도움말은 `aic help` 이고 버전은 `aic --version` 이다. `aic` 명령의 출력과 오류 글은 영어다. 오픈소스로 공개한 뒤 쓰는 사람 대부분이 한국어를 읽지 못하기 때문이다([999 4.2절](../history/999_decisions.md)).

| 명령 | 하는 일 |
| --- | --- |
| `aic start [--background]` | 코어(저장, 화면, MCP)를 켠다. 창을 닫거나 Ctrl+C 를 누르면 꺼진다. `--background` 면 뒤에서 켜고 바로 돌아온다. 같은 데이터 폴더로 이미 켜져 있으면 새로 켜지 않고 주소를 알린다. `--db <DSN>`, `--connections <파일>`, `--secrets <파일>`, `--lan`(내부망 연결을 켠 채로 시작, 12절)을 받는다 |
| `aic stop` | 뒤에서 켠 코어에 끄는 요청(`POST /api/stop`, 사람의 접속 구분자)을 보낸다. 코어가 저장소를 닫고 스스로 끝나며, WAL 이 본 파일에 합쳐져 `aic.sqlite` 가 혼자 열리는 파일이 된다. 요청을 받지 않는 옛 코어는 신호로 끈다 |
| `aic lan on`, `aic lan off` | 켜진 코어의 내부망 연결을 켜고 끈다(12절). 이 컴퓨터의 연결은 끊기지 않고, AIC 를 끄고 다시 시작하면 꺼진다 |
| `aic open [--print]` | 화면을 브라우저로 연다. 코어가 꺼져 있으면 뒤에서 켠다. `--print` 면 주소만 낸다 |
| `aic status [--json]` | 켜져 있는지, 주소, 데이터 폴더, 올린 플러그인과 버전(사람이 설치한 것은 `[installed]`)을 보인다. 답해야 할 플러그인 알림이 있으면 끝에 적는다 |
| `aic setup <대화창>` | AI 대화창에 MCP 서버 `aic` 를 등록한다(5절) |
| `aic bridge` | 표준 입출력 대화창을 코어의 HTTP MCP 에 잇는다. 대화창이 부르는 명령이다(6절). Claude Code 대화는 스스로 깨우기도 한다(6.3절) |
| `aic watch [--document <id>] [--timeout <초>]` | AI 가 백그라운드로 켜는 명령이다(6.3절). bridge 가 스스로 깨우는 대화에서는 켜지 않는다. AIC 가 AI 에게 주는 명령에는 `--chat <번호>` 와 `--window <값>` 이, 토론의 차례를 알리고 끝나며 적는 명령에는 `--seen-turn` 도 들어 있다. AIC 가 쓰는 값이라 지어내지 않는다 |
| `aic watch --thread <UUID>` | Codex 대화에 AIC 알림을 넣고 계속 기다린다. 보통은 코어가 켠다 |
| `aic watch --check-codex [--thread <UUID>]` | Codex 공유 서버와 대화를 읽기만 하는 점검. AIC 데이터와 접속 구분자가 필요 없다 |
| `aic check-link <연결> [--yes]` | 외부 연결의 서버가 aic-link 규칙을 따르는지 점검한다(제조사용, [external-links.md](external-links.md)) |
| `aic export-sample <작업 id> --out <파일>` | 작업의 history 를 플러그인 예제 파일(`aic-sample/1`)로 내보낸다(제작자용, [plugin-system.md](plugin-system.md) 10절) |
| `aic copy-db --to <DSN> [--from <DSN>]` | 저장소의 모든 표를 빈 DB 로 옮기고 표마다 줄 수와 바이트를 확인한다. 큰 파일의 원본도 함께 옮긴다. 그 데이터 폴더의 코어가 켜져 있으면 하지 않는다([storage.md](storage.md)) |
| `aic export --out <파일> [--storage <이름>]` | 저장소 전체를 SQLite 파일 하나로 내보낸다(화면의 [전체 내보내기]) |
| `aic export <작업 id> --out <파일> [--originals]` | 작업 하나를 결과물과 함께 내보낸다. 이름이 `.zip` 으로 끝나면 화면의 작업 내보내기와 같은 zip 묶음이다 |
| `aic import <파일> [--storage <이름>] [--yes]` | 내보낸 파일(SQLite 나 zip)의 작업을 저장소에 더한다. 먼저 무엇을 할지 보이고 묻는다 |
| `aic export <작업 id> --handoff --out <파일>` | 같은 사람이 다른 컴퓨터에서 같은 작업을 이어 하도록 작업 폴더 전체와 비밀번호를 뺀 저장소 정보를 묶음 하나로 만든다. 다른 옵션과 함께 쓰지 않는다([storage.md](storage.md) 9절 7번) |
| `aic import <이어 하기 묶음> [--folder <폴더>] [--yes]` | 그 묶음으로 작업을 이어 한다. 먼저 저장소, 작업, 풀 폴더와 파일 수를 보이고 묻는다. 저장소가 이 컴퓨터에 등록되어 있지 않으면 비밀번호를 터미널에서 숨긴 입력으로 묻는다. `--folder` 가 없으면 이 컴퓨터에 정해진 그 작업의 작업 폴더에 푼다. `--folder` 는 이 묶음에만 쓴다(9절 8번) |
| `aic login`, `aic logout` | 등록 사이트의 키를 받거나 지운다([registry.md](registry.md) 2절) |
| `aic plugin new <id> [폴더]` | 시작 틀로 새 플러그인 폴더를 만든다. `--title` 로 이름을 준다 |
| `aic plugin guide` | 플러그인 지침서를 보인다 |
| `aic plugin pack [폴더]` | 폴더를 검사해 묶음 파일을 만든다. `build.mjs` 가 있으면 먼저 돌린다 |
| `aic plugin publish [폴더]` | 묶음을 만들어 사이트에 올린다. `build.mjs` 를 먼저 돌린다 |
| `aic plugin search <글>` | 사이트에서 찾는다 |
| `aic plugin install <id>[@버전] \| <묶음 파일이나 주소> \| <폴더>` | 받아 설치한다. 의존도 함께 받는다. 폴더는 검사하고 묶은 뒤 설치한다 |
| `aic plugin inspect <id>[@버전] \| <묶음 파일이나 주소> [--out <폴더>]` | 설치하지 않고 받아 폴더에 풀기만 한다(설치 전 보안 검사) |
| `aic plugin update [id]` | 사람이 직접 설치한 플러그인을 새 버전으로 바꾼다 |
| `aic plugin remove <id>` | 설치한 플러그인을 지운다. 작업 데이터는 남는다 |
| `aic plugin list` | 설치한 플러그인과 사이트의 최신 버전, 알림을 보인다 |
| `aic plugin state` | 지금 구성의 상태 id 를 보이고 사이트에 올린다(`--no-upload`) |
| `aic plugin sync <상태 id>` | 이 컴퓨터의 구성을 그 상태와 같게 맞춘다(`--exact` 면 목록에 없는 것을 지운다) |

`plugin` 명령의 공통 옵션은 `--registry <주소>`, `--yes`(묻지 않고 함), `--restart`(켜진 코어를 묻지 않고 다시 켬), `--force`(낮은 버전 허용)다. 코어는 켤 때만 플러그인을 읽으므로, 설치, 바꾸기, 지우기 뒤에 코어가 켜져 있으면 다시 켤지 묻는다. 설치 규칙과 사이트의 약속은 [registry.md](registry.md) 6절에 있다.

## 5. AI 대화창 등록: `aic setup`

`aic setup` 은 네 대화창(`claude-code`, `claude-desktop`, `codex`, `gemini-cli`)을 모두 `aic bridge` 를 부르는 표준 입출력 MCP 서버로 등록한다([032 35.1절 1번](../history/032_common_protocol_detail_design.md)).

| 대화창 | 등록하는 방법 |
| --- | --- |
| Claude Code | `claude mcp add --scope <범위> aic -- <node> <aic.js> bridge ...`. 범위는 `--scope`(기본 `user`)로 바꾸고, 이미 있으면 같은 범위에서 지운 뒤 다시 더한다 |
| Claude Desktop | `claude_desktop_config.json` 의 `mcpServers.aic` 에 `{ command, args: [..., "bridge"] }` 를 쓴다. 다른 항목은 그대로 두고, 쓰기 전에 원래 파일을 `.aic-bak` 으로 남긴다. `--config` 로 파일을 고른다. 등록 뒤 Claude Desktop 을 다시 켜야 한다 |
| Codex | `codex mcp add aic -- <node> <aic.js> bridge ...` |
| Gemini CLI | `gemini mcp add --scope user aic <node> -- <aic.js> bridge ...` |

- **대화창 설정에는 접속 구분자와 주소가 없다.** `aic bridge` 가 데이터 폴더의 `keys.json` 과 `run.json` 에서 읽는다(환경 변수 `AIC_KEY`, `AIC_URL` 이 있으면 그것이 먼저다). 같은 컴퓨터의 같은 사람이 부르는 명령이라 읽을 수 있고, 접속 구분자가 설정 파일에 한 벌 더 복사되지 않으며, 접속 구분자를 다시 만들어도 설정을 고칠 필요가 없기 때문이다([999 4.1절](../history/999_decisions.md)). 예전에는 Claude Code 와 Gemini CLI 에 주소와 AI 의 접속 구분자를 적었으나, 코어가 꺼져 있으면 연결이 실패하고 AI 가 MCP 안내문을 읽지 못해 모두 bridge 로 바꿨다.
- 대화창이 부를 명령은 `aic` 라는 이름 대신 Node 실행 파일과 설치된 `aic.js` 의 절대 경로로 적는다. Windows 의 전역 명령은 `aic.cmd` 이고 대화창마다 PATH 와 `.cmd` 를 다루는 방법이 다르기 때문이다. `npx` 로 부른 경우에는 그 경로가 지워질 수 있어 전역 설치를 권한다.
- Claude Desktop 설정 파일은 Windows 에서 `%APPDATA%\Claude\claude_desktop_config.json`, macOS 에서 `~/Library/Application Support/Claude/claude_desktop_config.json` 이다. Microsoft Store 로 설치한 Claude 는 `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\` 아래의 파일이 있으면 그쪽을 쓴다. Linux 용 Claude Desktop 은 없으므로 설정 내용을 출력하고 멈춘다.
- `claude`, `codex`, `gemini` 명령을 찾지 못하면 사람이 실행할 명령이나 설정 글을 출력하고 멈춘다.
- 설치 때 Claude Code 스킬을 함께 넣는 일은 나중으로 미뤘다.

## 6. 코어가 켜지는 차례

### 6.1 AI 대화창이 켜질 때

작업은 AI 대화창에서 시작한다. 예전에는 사람이 코어를 따로 켜고 화면에서 긴 글을 복사해 AI 에게 보냈으나, 그 순서를 없앴다([999 4절](../history/999_decisions.md), [032 35.1절](../history/032_common_protocol_detail_design.md)).

1. **대화창이 켜지면 bridge 가 코어를 켠다.** 대화창이 `aic bridge` 를 부르고, bridge 는 코어가 꺼져 있으면 뒤에서 켠다. 셸이 없는 사람이 매번 `aic start` 를 부를 수 없기 때문이다. 그 코어는 대화창을 닫아도 남고 `aic stop` 으로 끈다. 컴퓨터를 켤 때 코어를 저절로 켜는 방법(작업 스케줄러, launchd)은 만들지 않았다. bridge 가 켠 코어에는 `aic start` 에 주었던 `--db`, `--connections`, `--secrets`, `--lan` 이 없다. `--db` 로 켰던 코어를 끈 뒤 bridge 가 켜면 기본 저장소가 열려 그 작업이 보이지 않고, 기본 저장소가 `keys.json` 의 접속 구분자를 모르면 연결도 되지 않는다. 그때는 `aic stop` 으로 끄고(접속 구분자를 거절해 꺼지지 않으면 그 코어의 프로세스를 끝내고) 같은 옵션으로 `aic start` 를 부른다.
2. **bridge 는 스스로 다시 붙는다.** 코어가 다시 켜지면(플러그인 설치, `aic stop` 뒤) 예전 MCP 세션을 모른다(404). 코어가 꺼져 있으면 연결을 받지 않는다. bridge 는 이 둘일 때만 주소를 다시 구하고(꺼져 있으면 뒤에서 켠다), 대화창이 처음 보낸 initialize 와 initialized 를 다시 보낸 뒤 그 요청을 한 번 더 보낸다. 보내는 도중에 끊긴 요청은 코어가 이미 처리했을 수 있어 다시 보내지 않는다. `run.json` 이 없어도 그 포트가 이 데이터 폴더의 접속 구분자로 답하면(소스로 켠 코어) 그 코어에 붙는다. 그 코어가 이 데이터 폴더의 접속 구분자를 거절하면 새 코어를 켜지 않는다(3.1절 4번).
3. **대화창이 닫히면 bridge 가 세션을 닫는다.** 표준 입력이 끝나거나 신호를 받으면 코어의 MCP 세션을 닫고(DELETE, 1.5초 한도) 끝난다. 코어는 세션이 닫히면 그 대화가 쥔 커서를 사람에게 돌려준다. 닫지 않으면 다른 대화가 5분이나 사람의 [가져오기] 를 기다리기 때문이다([cursor.md](cursor.md)). 1.5초는 대화창이 표준 입력을 닫고 2초 뒤 프로세스를 끄기 전에 끝나게 하려는 값이다.
4. **사람이 AIC 로 일하자고 하면 AI 가 `start_work` 를 부른다.** MCP 안내문의 "시작할 때" 첫 줄이다. 사람이 AIC 를 말하지 않은 대화에서는 부르지 않는다. 화면이 갑자기 열리면 사람이 놀라기 때문이다. 코어는 사람의 접속 구분자의 알림 연결(`/api/events`)이 하나도 없을 때만 화면을 브라우저로 연다(`screen`: `opened`, `already_open`, `not_opened`). `aic watch` 의 연결은 AI 의 접속 구분자라 화면으로 보지 않는다. 환경 변수 `AIC_NO_BROWSER` 가 있으면 화면을 열지 않는다.
5. **깨우는 방법은 `start_work` 의 응답(`wake`)이 준다.** 대화창마다 다르기 때문이다. `aic bridge` 가 스스로 깨우는 Claude Code 대화는 켤 것이 없다는 말(`how: "inbox"`)을 받는다. 그 밖의 Claude Code 는 백그라운드로 켤 `aic watch` 명령을 받는다. 명령에는 이 대화를 가리키는 `--chat <번호>` 가 들어 있다. Codex 는 셸의 `CODEX_THREAD_ID` 를 `codex_thread` 로 넘겨 `start_work` 를 다시 부르고, 코어가 `aic watch --thread` 를 자식 프로세스로 켠다(대화마다 하나).
6. **사람이 AI 에게 보낼 글은 한 줄이다.** 화면은 AI 가 연결하지 않았을 때만 "AIC 작업을 시작해 주세요. MCP 서버 aic 의 start_work 를 먼저 불러 주세요." 에 해당하는 영어 한 줄을 보인다. 위쪽 줄의 말풍선 버튼이 AI 가 연결했는지를 보인다.
7. **한 데이터 폴더에 코어 하나.** 한 PC 의 한 데이터 폴더에 코어 하나가 돌고 대화창들은 그 코어에 붙는다. 코어가 대화창의 수를 막지는 않는다. 여러 대화가 같은 작업을 고칠 때의 순서는 커서가 정한다.
8. **함께 켜도 켜는 프로세스는 하나다(2026-12-25).** PC 를 켠 직후에는 Claude 와 Codex 의 bridge 여럿이 한꺼번에 코어를 켜려고 한다. 코어는 켜기를 마친 뒤에야 포트를 열므로 전에는 코어 여럿이 플러그인과 저장소를 함께 올렸고, 준비에 36초가 걸려 Claude Code 가 30초에 연결을 그만두었다. 이제 코어를 켜는 프로세스는 무거운 일보다 먼저 데이터 폴더에 `start.lock`(프로세스 번호)을 만들고 `run.json` 을 쓴 뒤 지운다. 그 파일이 있으면 다른 프로세스는 켜지 않고 그 코어를 3분까지 기다리며, 그 프로세스가 켜지 못하고 끝나면 기다리던 쪽이 한 번 켜 본다. 막 켜진 코어가 바빠서 답이 늦으면 또 켜지 않고 기다린다. 터미널의 `aic start` 도 기다린 뒤 이미 켜져 있다고 알린다. 적힌 프로세스가 없거나, 컴퓨터를 켜기 전에 적었거나, 적은 지 10분이 지난 파일은 버린다. 폴더에 파일을 만들지 못하거나 이 파일을 모르는 옛 버전과 함께 켜면 전처럼 포트를 먼저 연 코어 하나만 남는다(`packages/cli/src/start-lock.ts`).
9. **열리지 않는 작업 찾기는 서버를 연 뒤에 한다(2026-12-25).** 모든 작업을 읽어 `core.log` 에 한 줄씩 적기만 하는 일이라, 원격 저장소에서 대화창을 그만큼 기다리게 하지 않는다.

### 6.2 `aic start`

`aic start` 와 소스의 `main.ts` 는 같은 `startCore` 를 부른다. `aic start` 는 터미널에 화면 주소와 짧은 시작 안내를 적는다. Codex 가 설치되어 있으면 Codex 공유 서버도 확인한다. 닿는 서버가 있으면 그대로 쓰고, 없으면 `codex app-server --listen unix://` 를 AIC 의 자식으로 켠다. `aic stop` 은 이 AIC 가 켠 서버만 끈다. Codex 가 없거나 켜지 못해도 AIC 는 그대로 켜지고, `AIC_NO_CODEX_SERVER=1` 이면 이 일을 하지 않는다. Codex 쪽의 자세한 운영 방법은 `packages/cli/README.md` 에 있다([032 35.7절](../history/032_common_protocol_detail_design.md)).

### 6.3 깨우기: `aic bridge` 와 `aic watch`

**Claude Code 대화는 `aic bridge` 가 스스로 깨운다(2026-12-23).** Claude Code 가 bridge 에 준 받은 편지함에 짧은 글을 넣으면 쉬는 대화에 새 턴이 시작된다. Claude Code 2.1.327 이상이고 bridge 와 코어가 같은 컴퓨터에 있을 때이고, 환경 변수 `AIC_WAKE=watch` 로 끈다. bridge 는 편지함의 주소와 토큰을 맨 먼저 읽고 환경에서 지운 뒤 코어를 켜며, 코어에 보내거나 출력하지 않는다. 편지함이 듣지 않으면 그만두고, 코어가 AI 에게 `aic watch` 를 켜라고 알린다. 자세한 것은 [번갈아 쓰기](turn-taking.md) 5절 10번부터 12번이다. 데스크톱 앱의 대화창 안에서 깨어나는 것은 확인하지 않았다.

이 방법을 쓸 수 없는 대화와 Codex 는 `aic watch` 를 쓴다. 아래는 그 이야기다.

`aic watch` 는 AI 가 AIC 의 변화를 알아채는 장치다. 옮기기 전용이 아니다([999 4절](../history/999_decisions.md)).

- **언제 끝나나.** 아래 가운데 하나가 생기면 알리는 글을 내고 끝난다. 함께 있으면 이 차례로 하나를 고른다. 여러 AI 의 토론에서 이 대화의 차례, 질문함에서 이 대화가 받을 답이나 사람의 질문, 사람이 [허락] 으로 넘긴 커서, AI 의 답이 필요한 옮기기 제안, AI 가 `create_document` 로 연 시작할 작업의 결과(사람이 고르거나 취소함), AI 가 아직 읽지 않은 사람의 선택(사람이 화면에서 가리키고 말을 보낸 것)이다. 앞의 둘은 `--chat` 이 붙은 명령과 Codex 대화의 watch 만 받는다. 토론의 차례만은 첫 번째로 깨울 때 Claude Code 의 받은 편지함에 글을 넣고 끝나지 않는다([번갈아 쓰기](turn-taking.md) 5절). 사람이 고르기만 하고 보내지 않은 것으로는 끝나지 않는다. AI 가 이미 읽은 선택으로도 다시 끝나지 않는다.
- **끝나는 코드.** 0 은 위의 깨울 일이 있음(bridge 가 이미 깨우는 대화면 `AIC already wakes this chat, so you do not need this command` 를 내고 역시 0), 2 는 작업을 고르지 못함, 3 은 코어에 닿지 않거나 코어가 AI 의 접속 구분자를 받지 않음, 4 는 시간이 지났거나 멈춤이다([035 4절](../history/035_install_design.md)). 코어에 닿지 않으면 바로 끝나지 않고 약 3분 동안 다시 이어 보며, 그때마다 코어의 주소를 다시 읽는다. 코어를 다시 켜거나 새 버전으로 바꾸는 동안 watch 가 꺼지지 않게 하려는 것이다. Codex 대화의 watch 는 약 10초다. 접속 구분자가 틀리면 바로 끝난다(2026-12-23).
- **작업 하나를 지켜본다(2026-12-07).** 명령 하나는 작업 하나를 지켜보므로 AI 는 일하는 작업마다 `--document <작업 id>` 를 붙여 하나씩 켜 둔다. 다른 작업에서 일을 시작하면 그 작업의 명령도 켠다. `--document` 없이 켜면 작업이 하나일 때는 그 작업을, 여럿일 때는 사람이 화면에서 마지막으로 연 작업을 지켜보고, 지켜보는 동안 사람이 다른 작업을 열어도 그 작업에 머문다(2026-12-09). 끝나며 내는 줄은 그 작업을 적고 `--document` 와 그 작업 id 로 다시 켜라고 한다. 화면에서 연 작업이 하나도 없을 때만 코드 2 와 고를 목록으로 끝난다. `--document` 로 정한 명령은 옮기지 않는다.
- **코어가 대신 켜지 않는다.** watch 는 AI 의 대화창이 켠 명령이 끝나는 것으로 AI 를 깨우므로, 서버가 켠 명령은 아무도 깨우지 않는다. 대신 AI 가 그 작업에서 한 번도 watch 를 켜지 않았으면 코어가 연결과 작업마다 작업 도구의 첫 응답에 한 번, 그 작업의 id 를 넣은 명령을 켜라고 알린다(2026-12-07 전에는 연결마다 한 번이었다). 켰다가 꺼진 AI 에게는 응답마다 `--document` 를 붙여 다시 켜라고 알린다. `start_work` 로 대화 번호를 알린 Codex 대화와 bridge 가 스스로 깨우는 대화에는 이 알림을 붙이지 않는다. Codex 는 예외로, 코어가 켠 `aic watch --thread` 가 Codex 의 대화 대기열에 알림을 넣는다.
- **Codex 의 watch.** 그 대화의 AI 가 일하는 작업을 따라간다. 같은 대화에서 다른 작업으로 옮기면 프로세스는 그대로 두고 지켜볼 작업만 바꾼다. 그 대화의 AI 가 아직 작업 도구를 부르지 않았으면 사람이 화면에서 마지막으로 연 작업을 지켜본다. 다른 AI 대화가 `create_document` 로 연 작업은 건너뛴다. AI 가 작업 도구를 부르면 그 작업이 먼저이고, 그 뒤로는 사람이 화면에서 다른 작업을 열어도 옮기지 않는다(2026-12-07). 화면에서 작업을 고른 watch 도 옮기지 않고, AI 가 작업 도구를 부를 때만 옮긴다(2026-12-09). 예외로, 그 대화에 토론의 차례가 왔거나 질문함에서 받을 것이 있으면 그 작업으로 먼저 옮긴다(2026-12-23). AI 의 작업은 메모리에만 두므로 코어를 다시 켜면 watch 는 마지막에 지켜본 작업을 그대로 지켜본다. 연결을 점검하기 전에는 알림을 대기열에 넣지 않고, 결과를 모르는 알림은 저절로 다시 보내지 않는다(`--retry-pending` 으로 사람이 다시 보낸다). 옛 이름 `aic watch-codex` 는 같은 일을 하도록 남겼다.
- **자기 코어로 보낸 선택에만 깨운다(rawdev 2026-12-14).** 선택은 DB 에 저장되므로 코어 둘이 같은 DB 를 쓰면 서로의 선택이 읽힌다. 코어는 자기에게 들어온 마지막 선택의 id 를 작업마다 메모리에 두고, 그 선택일 때만 watch 를 깨운다. 그래서 다른 코어로 보낸 선택과 코어를 다시 켜기 전의 선택으로는 깨우지 않는다. AI 의 답을 기다리는 옮기기 제안은 가르지 않는다.
- **사람이 알 수 있게.** 화면 위쪽 줄의 받는 대화 버튼이 화면에서 보낸 것을 어느 AI 대화가 받는지, 받을 대화가 없는지, 깨울 수 없는지를 보인다([받는 대화](chat-receiver.md) 6절, 2026-12-24). 원격 화면에서는 눈 아이콘이 AI 가 지금 작업의 알림을 받는지(bridge 나 watch 가 지켜보는지)를 켜짐, 다른 작업을 지켜보는 중(그 작업의 이름과 함께), 잠시 꺼짐(AI 가 일하는 중), 꺼짐으로 보인다. 꺼짐은 그 AI 의 bridge 나 watch 가 어느 작업도 지켜보지 않는다는 뜻이다(2026-12-07). 선택을 보낸 뒤 상태 줄에는 받는 대화가 나오고, 받을 대화가 없으면 저장했다는 것과 할 일이 나온다. 누가 받는지 모르는 화면에는 "반응이 없으면 대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요" 가 줄이지 않고 보인다.

## 7. 새 버전 알림

`aic start` 와 켜진 코어는 하루에 한 번 npm 의 `aicommunicator` 최신 버전과 등록 사이트의 플러그인 최신 버전을 확인해 알리기만 한다. 설치는 사람이 알린 명령으로 한다. 코어가 도는 중에 스스로 바꾸면 작업이 끊길 수 있기 때문이다. rawdev 가 구현 도중 묻고 설치하는 방식을 말했다가 "알람만 해" 로 되돌렸다([035 14절](../history/035_install_design.md)).

- **확인하는 것.** npm 의 `https://registry.npmjs.org/aicommunicator/latest` 의 `version` 과, 사이트의 `GET /api/plugins/<id>` 다. 플러그인은 사람이 사이트에서 직접 설치한 것(`origin` 이 `installed`, 설치 기록에 사이트 주소와 `direct: true`)만 본다. 설치 패키지에 든 것은 설치 패키지가 새 버전이 되면 함께 바뀌고, 의존으로 들어온 것은 `aic plugin update` 로 알림이 사라지지 않기 때문에 뺀다.
- **언제.** `aic start` 가 코어를 켜기 전과 켜진 코어가 처음 뜰 때다. 결과는 데이터 폴더의 `update-check.json` 에 두고 24시간이 지나기 전에는 다시 묻지 않는다. 켜진 채로 하루가 지나면 화면이나 AI 가 결과를 읽을 때 코어가 다시 확인하고, AI 가 `start_work` 를 부르면 읽은 지 한 시간이 지났을 때 다시 묻는다. 부팅할 때 켜져 며칠 도는 코어가 그 뒤에 나온 버전을 알리지 않은 일이 있었기 때문이다(rawdev 2026-12-04). 파일에는 최신 버전만 두고 지금 버전과는 읽을 때마다 견주므로, 사람이 새 버전을 설치하면 하루를 기다리지 않고 알림이 사라진다.
- **오래 걸리지 않는다.** 요청마다 2초가 지나면 그만두고, 실패해도 시작은 늦어지거나 멈추지 않으며 사람에게 알리지 않는다. 인터넷에 닿지 않는 컴퓨터에서 켤 때마다 경고가 나오지 않게 하려는 것이다.
- **보내는 것.** npm 에는 패키지 이름만, 사이트에는 플러그인 id 만 보낸다. 아래의 사이트 소식 요청(`GET /api/home`)은 아무 값도 보내지 않는다. 사이트에 로그인한 키가 있어도 붙이지 않는다. 사용자, 작업, 키는 보내지 않는다. 플러그인 묶음을 받을 때 붙이는 `X-AIC-Client` 머리글(aic 버전, 운영체제, AI 앱 이름, 받는 까닭)은 사람이 화면에서 사용 통계를 켠 동안에만 보내고, 사용 통계는 처음에 꺼져 있다([registry.md](registry.md) 6절).
- **사용 보고(aicommunicator 1.2.0).** 새 버전 확인과 따로, 사람이 화면 위쪽 줄의 [사용 통계 보내기] 버튼으로 켠 동안에만 하루에 한 번 등록 사이트에 사용 보고를 보낸다. 처음에는 꺼져 있고, 켜기 전에 다음에 보낼 보고의 JSON 그대로를 보인다. 꺼져 있으면 코어를 켤 때마다 처음 화면에 켜 달라는 안내 띠가 나오고([나중에] 는 그 코어가 켜진 동안만 닫고, [다시 보지 않기] 는 다시 보이지 않는다), 띠의 버튼만으로는 켜지지 않는다. 보고는 UTC 날짜, aicommunicator 버전, 운영체제, 그날 연결한 AI 앱 이름, 그날 화면을 연 플러그인마다의 id, 버전, 연 횟수뿐이다. 등록 사이트에서 받았거나 설치 패키지에 든 플러그인만 적는다. 작업의 내용, 문서와 파일의 이름, 경로, 작업 id, 컴퓨터 id, 설치 id, 계정, 키는 보내지 않는다. 날짜가 끝난 날만 보내고, 보내지 못하면 다음에 다시 보내며, 7일보다 오래된 날짜는 버린다. 아직 보내지 않은 숫자와 마지막으로 보낸 보고는 데이터 폴더의 `usage-stats.json` 에 있고, 화면이 그 경로를 보인다. `AIC_NO_STATS=1` 이면 화면에서 켰어도 모으지도 보내지도 않는다. 자세한 것은 [registry.md](registry.md) 6절에 있다.
- **터미널.** `Screen:` 줄 뒤, 시작 안내 앞에 적는다. 새 설치 패키지가 있으면 `aic stop`, `npm i -g aicommunicator`, `aic start` 차례로 하라고 적는다. Windows 에서는 켜진 코어가 쥔 네이티브 파일을 지우거나 덮어쓸 수 없어 켠 채로 설치하면 실패할 수 있기 때문이다. 새 플러그인이 있으면 `aic plugin update` 를 안내한다.
- **화면.** 호스트 화면 위쪽에 한 줄이 있고, 새 버전이 있으면 "새 버전이 있습니다" 를 적는다. 누르면 명령 네 줄과 [복사] 가 열린다. 설치하는 버튼은 두지 않았다. [닫기] 를 누르면 그 버전들은 이 브라우저에서 다시 보이지 않고, 더 새 버전이 나오면 다시 보인다. 화면은 사람의 접속 구분자만 읽는 `GET /api/updates` 로 결과를 받는다. AI 의 접속 구분자는 403 이고 AI 에게는 보이지 않는다. 원격 화면(다른 컴퓨터의 사람)에는 코어가 새 버전과 설치 명령을 싣지 않고 아래의 사이트 소식과 글만 싣는다. 새 버전은 코어를 켠 컴퓨터에 설치한 것의 이야기이고, 설치도 그 컴퓨터의 사람이 하기 때문이다. 펼친 목록에서 이 컴퓨터가 쓰는 등록 사이트에서 설치한 플러그인은 사이트의 그 플러그인 쪽(`<사이트>/plugins/<id>`, 새 창)으로 가는 링크다. 다른 곳에서 설치한 플러그인에는 링크가 없다. aicommunicator 자체에도 링크를 두지 않았다. 버전 사이에 무엇이 바뀌었는지 적은 쪽이 없고, npm 쪽은 설치 명령을 되풀이할 뿐이기 때문이다.
- **위쪽 줄의 흐름과 링크(rawdev 2026-12-16).** rawdev 가 "main 화면 상단에 marquee로 보여야해" 라고 정해, 보일 새 버전, 새 플러그인, 글이 하나라도 있으면 줄의 글이 오른쪽에서 왼쪽으로 늘 흐른다. 빠르기는 초당 40px 쯤이다. rawdev 가 너무 빠르지 않게 하라고 했기 때문이다. 이 컴퓨터가 움직임을 줄이는 설정(`prefers-reduced-motion: reduce`)이어도 흐르는데, 이것도 rawdev 가 정한 것이다. 마우스를 올리거나 키보드 포커스가 줄 안에 있으면 멈춘다. 글은 한 번만 넣어 화면 낭독기가 한 번 읽고, 누르면 지금처럼 자세한 내용이 펼쳐진다. 줄의 오른쪽 끝, 흐르는 글 밖에는 새 창으로 여는 작은 링크 셋이 늘 있다. "플러그인 더 찾기"(사이트 처음 화면), "커뮤니티"(GitHub Discussions), "모든 소식"(사이트의 글 목록, 사이트가 그 주소를 줄 때만)이다. 보일 것이 없거나 모두 닫았어도 사이트 소식을 주는 코어면 줄은 링크 셋으로 남는다. 사이트 소식이 없으면(확인을 껐거나 아직 읽지 못함) 예전처럼 줄을 숨긴다. 좁은 창(560px 이하)에서는 흐르는 글이 한 줄을 다 쓰고 [닫기] 와 링크는 다음 줄로 간다.
- **전체 설정의 버전(rawdev 2026-12-16).** `GET /api/home` 이 코어의 aicommunicator 버전을 `version` 으로 싣는다. 새 버전 확인이 견주는 설치 패키지의 버전과 같은 값이고, 소스로 켠 코어는 그 버전을 모르므로 `null` 이다. 원격 화면에도 싣는다. 전체 설정 창의 제목 바로 아래 한 줄에 "AIC 1.24.0" 처럼 보이고, 새 버전 알림이 더 새 버전을 알렸으면 "AIC 1.24.0, 새 버전 1.25.0 있음" 으로 적는다. `null` 이면 "소스에서 실행 중" 이라고 적는다. `version` 을 주지 않는 옛 코어면 그 줄이 없다.
- **등록 사이트 소식(rawdev 2026-12-15).** 같은 하루 한 번의 확인에서 켜진 코어는 등록 사이트의 `GET /api/home` 도 읽는다. 물음표 뒤의 값, 키, 쿠키를 싣지 않고, 다른 곳으로 옮겨 가는 응답은 따르지 않는다. 응답의 `recent` 와 `popular` 목록(공식 플러그인 포함)에서 플러그인마다 id, 이름, 때 하나만 골라 `update-check.json` 에 둔다. 그 때는 플러그인을 처음 올린 때(`firstPublishedAt`, 첫 버전을 올린 때)다. 새 버전만 올린 플러그인은 새 플러그인이 아니기 때문이다(rawdev 2026-12-16). 항목에 `firstPublishedAt` 이 없거나 64자까지의 읽을 수 있는 때가 아니면(옛 사이트) 최신 버전을 올린 때(`publishedAt`)를 둔다. 응답은 믿지 않는 입력으로 본다. 256KB 를 넘거나 목록 하나가 50개를 넘으면 응답 전체를 쓰지 않고, id 가 플러그인 id 모양이 아니거나 `publishedAt` 을 읽을 수 없거나 사이트가 일시 중지한 항목은 버리며, 이름은 제어 글자와 보이지 않는 글자를 지우고 100자까지 자른다. 링크 주소는 응답의 주소가 아니라 코어가 등록 사이트 주소와 id 로 만든다. `start_work` 가 한 시간마다 확인해도 소식은 하루가 지나야 다시 읽고, 코어가 켜진 동안 읽지 못한 소식은 하루 동안 다시 묻지 않는다. 새 버전 확인처럼 이 컴퓨터가 쓰는 등록 사이트를 읽되, 화면이 링크로 열 수 있는 주소(https 나 이 컴퓨터 안의 http)일 때만 읽는다. 터미널의 `aic start` 는 읽지 않는다.
- **소식이 가는 곳.** 사람의 `GET /api/updates` 에만 `site: { checkedAt, home, items: [{ id, title, url, publishedAt }] }` 로 싣는다. `publishedAt` 은 위에서 고른 때, 곧 플러그인을 처음 올린 때이고, `firstPublishedAt` 을 주지 않는 옛 사이트면 최신 버전을 올린 때다. 화면은 이것으로 최근 것을 고른다. `start_work` 의 `updates` 와 `view()`, `cached()` 에는 싣지 않아 다른 사람이 쓴 이름이 AI 에게 가지 않는다. 알림 줄은 처음 올린 지 14일 안인 플러그인을 "등록 사이트의 새 플러그인: 이름, 이름" 으로 보인다. 그 사이에 새 버전만 올린 플러그인은 보이지 않는다(rawdev 2026-12-16). 올린 때가 이 컴퓨터의 시계보다 하루까지 앞선 것도 최근 것으로 보고, 올린 때를 읽지 못하면 보이지 않는다. 펼치면 이름마다 사이트의 그 플러그인 쪽 링크와 사이트 처음 화면 링크가 새 창으로 열리고, 이름은 글로만 넣는다. [닫기] 는 그때 줄에 보인 id 만 이 브라우저의 localStorage(`aic-site-news-closed`, 200개까지)에 남기고, 그 뒤 새 플러그인이 올라오면 그것이 다시 흐른다. 예전에는 브라우저가 소식을 처음 읽으면 그때의 것을 모두 본 것으로 두어 줄이 거의 보이지 않았다(rawdev 2026-12-16 "안나오는 것 같아"). 이제는 읽기만 해서는 아무것도 남기지 않는다. 예전에 쓰던 localStorage 의 `aic-site-news-seen` 과 `aic-site-posts-seen` 은 사람이 닫지 않은 것까지 담고 있어 읽지 않는다. 플러그인 창의 설치한 목록 아래에도 작은 링크 둘, "플러그인 더 찾기"(사이트 처음 화면)와 "커뮤니티"(GitHub Discussions)가 있다. 어느 링크에도 `?from=aic` 처럼 사람이나 컴퓨터를 가리는 값을 붙이지 않는다.
- **사이트의 글: 새소식과 공지(rawdev 2026-12-16, aic-registry 의 `docs/news-plan.ko.md` 4절).** 같은 `GET /api/home` 응답에는 사이트의 관리자가 쓴 글의 목록 `news` 도 들어 있다. 10개까지이고 고정된 공지가 앞이다. 이것을 읽으려고 요청을 더하지 않는다. 글마다 `{ id, kind, title, publishedAt, pinnedUntil }` 만 골라 `update-check.json` 의 `posts` 에 둔다(그 파일의 `news` 는 이미 플러그인 소식의 이름이다). 목록도 믿지 않는 입력으로 본다. id 가 양의 안전한 정수가 아니거나, kind 가 `news` 나 `notice` 가 아니거나, 제목이 글이 아니거나 플러그인 이름과 같은 정리(제어 글자와 보이지 않는 글자를 지우고 100자까지 자름) 뒤에 비거나, 올린 때를 읽을 수 없거나, `pinnedUntil` 이 null 도 읽을 수 있는 때도 아니면 그 글을 버린다. `news` 칸이 없으면(글을 주기 전의 사이트) 글이 없을 뿐 다른 것은 그대로다. `news` 가 목록이 아니거나 20개를 넘으면 그 칸만 쓰지 않고 글이 없는 것으로 두며, 플러그인 소식은 그대로 쓴다. 파일의 글도 읽을 때마다 다시 검사한다. 주소는 코어가 `<사이트>/news/<id>` 와 `<사이트>/news` 로 만들고 응답의 주소는 쓰지 않는다. 글이 생기기 전에 쓴 파일(`news` 는 있고 `posts` 는 없음)이면 하루를 기다리지 않고 바로 다시 읽는다.
- **글이 가는 곳.** 사람의 `GET /api/updates` 에만 `site.posts: [{ id, kind, title, url, pinned, publishedAt }]` 와 `site.newsPage` 로 싣는다. `pinned` 는 공지이고 `pinnedUntil` 이 화면이 읽는 때보다 뒤인 것이고, 고정된 것이 앞이다. `start_work` 와 `view()`, `cached()` 에는 싣지 않아 제목이 AI 에게 가지 않는다. 공지라도 같다. AI 에게 알려야 할 보안 문제는 지금처럼 플러그인 내림 알림으로 간다. 알림 줄은 고정된 공지를 고정된 동안 보이고, 다른 글(새소식과 고정이 끝난 공지)은 올린 지 14일 안일 때 보인다. 글이 하나면 그 제목("등록 사이트 소식: ..." 이나 "등록 사이트 공지: ...")을, 여럿이면 공지를 앞에 두고 제목들을 " | " 로 이어 보이며 공지에는 "[공지]" 를 붙인다. 펼치면 제목마다 그 글 쪽 링크와 글 목록 쪽 "모든 소식" 링크가 새 창으로 열리고, 제목은 글로만 넣으며, 공지에는 "공지" 표시를 붙인다. [닫기] 는 그때 줄에 보인 글 번호만 이 브라우저의 localStorage 에 따로(`aic-site-posts-closed`, 200개까지) 남기고, 그 뒤 새 글이 올라오면 그것이 다시 흐른다. [닫기] 하나가 그때 보인 새 버전, 새 플러그인, 글을 함께 닫는다.
- **끌 수 없다.** 새 버전 확인은 사람이 끄지 못한다. 예전에 있던 `aic start --no-update-check` 는 rawdev 가 2026-12-04 에 없앴다. 다른 컴퓨터의 부팅 때 켜기처럼 옛 시작 명령이 멈추지 않도록 이 옵션을 받기는 하지만 쓰지 않고, "The --no-update-check option was removed; AIC checks for new versions." 한 줄을 적은 뒤 평소처럼 확인한다. 뒤에서 켜는 코어에도 넘기지 않는다. 소스로 도는 코어는 설치 패키지의 버전을 모르므로 npm 확인을 건너뛴다.

## 8. 내린 플러그인 알림

등록 사이트가 신고로 일시 중지하거나 내린 플러그인을 이미 설치한 컴퓨터에 알린다. 지우는 것은 언제나 사람이 고른다. 가장 무거운 긴급 수준도 동의 없이 빼지 않고, 사람이 답할 때까지 그 플러그인을 막고 심각한 경고와 함께 지울지 묻는다. 답은 사람만 화면에서 하고 AI 에게는 답하는 도구가 없으며, 셸을 쓰는 AI 가 부를 수 있으므로 [계속 쓰기] 를 남기는 `aic` 명령도 두지 않는다([999 4절](../history/999_decisions.md)).

`aic` 명령 쪽에서는 `aic plugin list`, `install`, `update` 가 사이트의 `GET /api/advisories` 를 5초까지 기다려 읽고, `aic status` 와 `aic plugin list` 가 끝에 답할 것의 수와 까닭을 보이며, 화면에서 답하거나 `aic plugin remove <id>` 로 지우라고 적는다. 켜진 코어는 켠 뒤 한 번, 그 뒤 6시간마다 읽는다. 수준마다의 처리와 알림 목록의 모양은 [registry.md](registry.md) 8절에 있다.

## 9. 환경 변수

| 이름 | 하는 일 |
| --- | --- |
| `AIC_HOME` | 데이터 폴더 |
| `AIC_KEY`, `AIC_URL` | `bridge`, `watch`, `export-sample` 이 쓰는 AI 의 접속 구분자와 코어 주소. 없으면 데이터 폴더에서 읽는다 |
| `AIC_WAKE` | `watch` 면 `aic bridge` 가 Claude Code 의 받은 편지함을 쓰지 않고, AI 가 `aic watch` 를 켜는 방식으로 돌아간다. 대화창이 `aic bridge` 를 켜는 환경에 넣는다 |
| `AIC_REGISTRY` | 등록 사이트 주소 |
| `AIC_NO_UPDATE_CHECK` | 새 버전 확인과 등록 사이트 소식과 사이트의 글 끄기(비어 있지 않고 `0` 이 아니면) |
| `AIC_UPDATE_REGISTRY` | 새 버전 확인에 쓰는 npm 주소(시험용) |
| `AIC_NO_STATS` | 사용 통계 끄기(비어 있지 않고 `0` 이 아니면). 화면에서 켜 두었어도 묶음 받기에 `X-AIC-Client` 머리글을 보내지 않고, 사용 보고를 모으지도 보내지도 않으며, 화면에서 켜지 않는다 |
| `AIC_NO_BROWSER` | 화면을 브라우저로 열지 않는다(시험, 화면이 없는 컴퓨터) |
| `AIC_NO_CODEX_SERVER` | Codex 공유 서버를 다루지 않는다 |
| `AIC_CODEX_BIN` | Codex 실행 파일 |
| `AIC_LANG` | 화면 언어를 정하지 않았을 때의 언어 |
| `AIC_CURSOR`, `AIC_CURSOR_IDLE_MS` | 커서 끄기와 저절로 돌아오는 시간([cursor.md](cursor.md)) |
| `AIC_CURSOR_QUIET_MS` | 도는 AI 토론에서 두고 간 커서를 거두는 시간([cursor.md](cursor.md) 6절 9번) |
| `AIC_CODEX_PICKUP_MS` | 넣은 알림을 Codex 가 가져가기를 기다렸다가 경고하는 시간([turn-taking.md](turn-taking.md) 5절 4번) |
| `AIC_PRESENCE_IDLE_MS` | 붙어 있는 AI 대화가 그 작업에 이만큼(밀리초) 요청이 없으면 위쪽 줄의 표시에서 빠진다. 기본 5분이고 0 이면 빼지 않는다. 대화 번호를 모르는 Codex 연결을 `aic watch` 에 이을 때도 이만큼 요청이 없는 연결은 후보에서 뺀다([cursor.md](cursor.md) 11절 2번, 12.8절) |

## 10. 없앤 것과 나중에 할 것

- **동기화 폴더는 없앴다.** 구글 드라이브 같은 폴더로 기본 저장소를 옮기던 기능(`--sync`, `AIC_SYNC_DIR`)은 2026-11-25 에 지웠다. 두 컴퓨터 사이와 다른 사람에게는 사람이 내보낸 파일을 직접 건넨다. 대신 화면이 로컬 저장소 파일의 위치를 보이고, 자동 백업이 없다고 알리며, [사본 저장] 버튼을 둔다([032 35.5절](../history/032_common_protocol_detail_design.md), [999 4절](../history/999_decisions.md)).
- **바탕 화면 아이콘과 관리 창은 없앴다.** `aic app` 명령과 함께 공개하기 전인 2026-12-25 에 지웠다. 까닭과 대신 쓰는 방법은 [new-chat.md](new-chat.md) 첫머리와 [999 4절](../history/999_decisions.md)에 있다.
- **실행 파일 배포.** Node.js 를 모르는 사람을 위한 설치 프로그램과 트레이 앱은 npm 패키지 뒤에 만든다. 그때 `better-sqlite3` 의 네이티브 모듈, `quickjs-emscripten` 의 wasm 파일, 화면과 플러그인 파일을 실행 파일과 함께 두는 방법을 정해야 한다.
- **Claude Code 스킬.** 설치 때 스킬을 넣는 일은 미뤘다.

## 11. 코드의 위치

| 무엇 | 파일 |
| --- | --- |
| 명령 해석과 도움말 | `packages/cli/src/aic.ts` |
| 켜기와 등록 논리 | `packages/cli/src/app.ts`, `run.ts`, `paths.ts` |
| AppData 사본 알리기(3.1절) | `packages/cli/src/appdata.ts` |
| 대화창 등록 | `packages/cli/src/setup.ts` |
| 표준 입출력 연결 | `packages/cli/src/bridge.ts`(`packages/stdio-bridge` 와 같은 일). 스스로 깨우기는 `packages/cli/src/bridge-wake.ts` 이고 `packages/stdio-bridge` 에는 없다 |
| 지켜보기 | `packages/cli/src/watch.ts`, `watch-codex.ts`, `codex-server.ts`, `claude-inbox.ts`(Claude Code 의 받은 편지함) |
| 플러그인 명령 | `packages/cli/src/plugins.ts` |
| 내보내기와 가져오기 | `packages/cli/src/transfer.ts` |
| 코어 켜기 | `packages/core/src/start.ts`(`startCore`), `packages/core/src/main.ts`(소스로 켤 때) |
| 작업 시작(`start_work`) | `packages/core/src/workstart/workstart.ts` |
| 새 버전 확인 | `packages/core/src/registry/updates.ts` |
| 설치 패키지 만들기 | `packages/cli/build.mjs` |
| 사람이 읽는 안내 | `packages/cli/README.md` |

## 12. 내부망 연결(`aic lan on`, `aic start --lan`)

rawdev 2026-12-02: "aic를 시작하면 로컬만 접속가능하게 했어. 이것을 로컬 + 192..로 시작하는 내부망까지 접속가능하게 바꿀 수 있어?", "옵션으로 만들어", "aic 시작할때 옵션을 기능을 넣어". 같은 집의 다른 컴퓨터나 휴대폰에서 화면을 열고, 다른 컴퓨터의 AI 를 붙이기 위한 것이다.

1. **켜고 끄는 방법.** 코어를 켜면 내부망 연결은 꺼져 있고, 코어가 도는 동안 사람이 화면의 휴대폰 창(8번)이나 `aic lan on`, `aic lan off` 로 켜고 끈다(rawdev 2026-12-25). 전에는 `aic start --lan` 으로 다시 켜야 해서, 휴대폰으로 한 번 보려면 이 컴퓨터의 화면과 AI 대화까지 끊어야 했다. 늘 켜 두지 않는 까닭은 코어가 http 라서 접속 구분자가 암호화 없이 오가기 때문이다. 같은 망의 다른 사람이 접속 구분자를 보면 작업을 모두 읽고 고칠 수 있고, 카페나 회사 와이파이도 `192.168` 을 쓴다.
   - **AIC 를 끄고 다시 시작하면 꺼진다.** 켠 것을 설정에 적지 않는다. 다른 망으로 옮긴 노트북에서 전에 켜 둔 것이 사람이 모르는 채 열리지 않게 하기 위해서다. `aic start --lan`(`--background` 와 함께 써도 된다)은 켠 채로 시작하라는 뜻이다. 화면에서 플러그인을 설치해 코어가 같은 프로세스에서 스스로 다시 시작할 때와, 명령으로 플러그인을 바꾼 뒤(`aic plugin install`, `update`, `remove`, `sync`) 코어를 다시 켤 때는 그 전의 상태를 그대로 둔다. 사람이 AIC 를 끈 것이 아닌데 쓰던 휴대폰이 끊긴 채로 남지 않게 하기 위해서다(rawdev 2026-12-25).
   - **이 컴퓨터의 연결은 끊기지 않는다.** 이 컴퓨터의 것을 받는 서버는 그대로 두고 내부망의 서버만 따로 열고 닫기 때문이다(2번). 화면, MCP, `aic bridge`, 알림 연결이 모두 그대로 이어진다.
   - **끄면 바로 끊는다.** 내부망으로 들어온 연결은 답을 만들던 요청, 쉬는 연결, 알림 연결(HTTP 와 웹소켓)까지 모두 곧바로 끊고, 새 연결도 받지 않는다. 연결만 끊고 접속 구분자는 그대로이므로, 다시 켜면 열려 있던 휴대폰 화면이 스스로 다시 잇는다. 코어를 끌 때는 전처럼 도는 요청이 끝나기를 기다린다.
   - **누가 하나.** 이 컴퓨터의 사람만 한다. `POST /api/network` `{ on }` 은 참여자 API 와 같은 조건으로([커서](cursor.md) 13절 2번) `human-1` 의 접속 구분자, 이 컴퓨터(loopback)의 연결, 이 컴퓨터의 `Host` 와 `Origin` 일 때만 받는다(`lanSwitchRefusal`). AI 의 접속 구분자, 다른 기기의 화면, 이 컴퓨터에서 왔지만 `192.168` 주소로 연 화면은 거절한다. MCP 도구는 두지 않는다. AI 가 읽은 글이 시켜서 코어를 망에 여는 일을 줄이기 위해서다. 대화 앱이 이 컴퓨터의 명령 실행을 허용한 AI 는 `aic lan on` 도 실행할 수 있고, 이것은 `aic start --lan` 과 같다.
   - **명령.** `aic lan on` 은 4번의 글을 보이고, 이미 켜져 있으면 그렇다고 알리며 같은 글을 보인다. 꺼진 코어는 켜지 않고 `aic start --lan` 을 알린다. 실행 중에 켜고 끄지 못하는 옛 코어면 `aic stop` 뒤에 다시 켜라고 알린다. 켰지만 어느 주소도 열지 못했으면 까닭을 보이고 끝 코드 1 로 끝난다.
2. **받는 주소.** 코어는 `127.0.0.1` 에서 받고, 내부망 연결을 켜면 이 컴퓨터의 `192.168` 주소마다 같은 포트로 서버를 하나씩 더 연다(`packages/core/src/host/lan.ts`). 전에는 `0.0.0.0` 하나로 받았는데, 그러면 켜고 끌 때 이 컴퓨터의 연결도 함께 끊어야 하고, 이 컴퓨터의 다른 망 주소도 열렸다. 내부망 서버는 상대 주소가 이 컴퓨터(`127.0.0.0/8`, `::1`, `::ffff:127.x`)나 `192.168.0.0/16`(`::ffff:192.168.x` 포함)이 아니면 곧바로 끊는다. 그 밖의 `192.x` 는 인터넷 주소이고, `10.x` 와 `172.16~31.x` 는 이번에 열지 않는다.
3. **Host 와 Origin.** 다른 사이트가 이름을 바꿔치기해 들어오는 것을 막는 확인(`checkLocalRequest`)은 그대로 두고, 내부망 연결이 켜져 있는 동안에만 `192.168.0.0/16` 의 IP 글자 그대로인 Host 와 Origin(`192.168.a.b:<포트>`)을 더 받는다. 요청이 올 때마다 그때의 상태로 확인하므로 끄면 곧바로 받지 않는다. 이름(도메인)은 받지 않는다. 외부 연결 로그인의 돌아오는 주소는 지금처럼 `127.0.0.1` 만 받으므로 외부 연결 로그인은 코어가 도는 컴퓨터의 브라우저에서 한다.
4. **알리는 글.** `aic start --lan` 과 `aic lan on` 은 연결을 받는 `192.168` 주소마다 화면 주소(`http://192.168.a.b:<포트>/#key=...`)를 보이고, "이 연결은 암호화되지 않는다, 이 망에서 접속 구분자를 본 사람은 작업을 읽고 고칠 수 있다, 믿을 수 있는 망에서만 쓴다" 를 한 줄로 알린다. 끄는 명령과 AIC 를 끄고 다시 시작하면 꺼진다는 것도 알린다. 다른 컴퓨터의 AI 는 그 컴퓨터에서 `AIC_URL=http://192.168.a.b:<포트>/mcp`(bridge 는 이 주소를 MCP 주소로 그대로 쓴다) 와 `AIC_KEY`(이 컴퓨터 `keys.json` 의 AI 의 접속 구분자)를 주고 `aic bridge` 로 붙는다고 알린다. AI 의 접속 구분자 값은 출력하지 않는다. 처음 켤 때 Windows 방화벽이 node.exe 의 연결 허용을 묻고, 개인 네트워크만 허용하면 된다.
5. **상태.** 켜고 끌 때마다 `run.json` 의 `lan` 을 고친다. 새 파일을 써서 이름을 바꾸므로 읽는 쪽이 쓰다 만 파일을 보지 않고, 파일의 프로세스 번호와 켠 때가 이 코어의 것일 때만 고치므로 다른 코어의 파일을 덮지 않는다. `aic status` 는 켜진 코어에 직접 물어 "Network: this computer and 192.168.x.x" 나 "Network: this computer only" 를 보이고, 열지 못한 주소가 있으면 까닭도 보인다. `--json` 에는 `lan` 이 있고, 켜져 있으면 `lanAddresses` 와 `lanProblems` 가 더해진다. 이 컴퓨터의 도구가 쓰는 주소(`run.json` 의 `url`)는 그대로 `127.0.0.1` 이다. 이미 켜진 코어의 내부망 연결이 꺼져 있으면 `aic start --lan` 은 `aic lan on` 을 알린다.
6. **바꾸지 않는 것.** 접속 구분자와 참여자(같은 사람의 접속 구분자를 가진 기기는 모두 사람, AI 의 접속 구분자는 모두 AI), 커서(다른 컴퓨터의 AI 대화는 화면 띠에 IP 가 붙는다, [커서](cursor.md)), bridge 가 뒤에서 켜는 코어(늘 이 컴퓨터만).
7. **다른 컴퓨터의 AI 를 깨우는 일은 아직 되지 않는다(rawdev 2026-12-08).** 다른 컴퓨터의 AI 는 도구를 부를 수 있지만, 쉬고 있을 때 코어가 깨우지 못한다. Codex 는 코어가 자기 컴퓨터에서 `aic watch --thread` 를 켜고, 그것은 코어 컴퓨터의 Codex 공유 서버에 접속한다. Codex 연결 파일(`~/.codex/app-server-control/app-server-control.sock`)은 같은 컴퓨터 안에서만 쓰기 때문이다. `aic bridge` 의 스스로 깨우기도 bridge 와 코어가 같은 컴퓨터에 있을 때만 된다(2026-12-23). Claude Code 는 `start_work` 가 주는 `aic watch` 명령에 코어 컴퓨터의 경로가 들어 있고 코어 주소가 없다. 다른 컴퓨터의 대화창에서 사람이 말을 걸면 AI 가 `read_selection` 으로 고른 것을 읽고 이어서 일한다. 살펴본 고치는 방법은 AI 쪽 컴퓨터의 `aic bridge` 가 그곳에서 깨우는 프로세스를 켜고 코어는 연결을 받기만 하는 것이다. 아직 쓰는 사람이 없는 경우를 위해 모든 대화창이 거치는 bridge 를 바꾸게 되므로 미뤘다. Codex 는 `aic bridge` 같은 stdio MCP 서버를 Windows 샌드박스 밖에서 사람의 계정으로 켜고, `CODEX_THREAD_ID` 와 `CODEX_HOME` 은 넘기지 않는다(openai/codex c4bb39d, `codex-rs/rmcp-client/src/stdio_server_launcher.rs`, `codex-rs/rmcp-client/src/utils.rs`). 그래서 대화창이 등록한 bridge 는 대화 번호를 모르고, 코어는 대화 번호를 `start_work` 의 `codex_thread` 로 받는다. Codex 의 셸에서 사람이나 Codex 가 손으로 켠 `aic bridge` 는 셸의 `CODEX_THREAD_ID` 를 가지므로, bridge 는 그 값을 코어로 가는 요청의 머리글 `x-aic-codex-thread` 로 싣는다(2026-12-11). 코어는 같은 Codex 대화가 새 MCP 세션으로 다시 붙은 것을 이 번호로 하나로 묶는다([cursor.md](cursor.md) 12.8절). 이 머리글은 이 컴퓨터(loopback)의 연결일 때만 믿으므로, 다른 컴퓨터의 bridge 가 보낸 번호는 쓰지 않는다.
8. **휴대폰에서 접속하기(rawdev 2026-12-21, 스위치는 2026-12-25).** 화면의 위쪽 줄에 휴대폰 버튼(`phoneOpen`)을 두고, 누르면 작은 창이 열린다. 휴대폰은 화면 주소를 손으로 치기 어렵기 때문이다. 브라우저는 이 컴퓨터의 내부망 주소를 알 수 없으므로 코어가 `GET /api/network` 로 `{ lan, port, addresses, problems }` 를 알린다. 이 컴퓨터의 사람 키로만 읽고(AI 키는 403, 원격 참여자는 `local_only`), `addresses` 는 지금 연결을 받는 `192.168` 주소, `problems` 는 열지 못한 주소와 까닭이다(9번). 키는 싣지 않는다. 창의 맨 위에는 1번의 경고가 늘 보이고 그 아래에 "휴대폰 접속 허용" 스위치가 있다. 켜기 전에 경고를 읽게 하기 위해서다. 켜져 있고 주소가 있으면 창은 `http://192.168.a.b:<포트>/#key=<사람의 접속 구분자>` 의 QR 코드, 같은 주소의 글과 [복사], 주소가 여럿이면 고르는 칸을 보인다. 스위치를 켜면 창을 다시 열지 않아도 이것들이 나오고, 끄면 사라진다. QR 코드는 화면 파일 `qr.js` 가 브라우저 안에서 만든다. 주소에 접속 구분자가 들어 있어 바깥의 QR 서비스에 보내지 않기 때문이다. 창이 열린 동안만 보이고 아무 데도 적지 않는다. 꺼져 있으면 지금은 이 컴퓨터만 접속할 수 있다고 알린다. 켰는데 `192.168` 주소가 없거나 포트를 열지 못했으면 그 까닭을 보인다. 켜짐, 주소, 까닭이 바뀌면 코어가 `network` 알림을 보내고, 창이 열려 있는 화면은 다시 읽어 맞춘다. 그래서 다른 창이나 명령으로 켜고 꺼도 창이 따라간다. 원격 화면에서는 버튼을 숨긴다. `tests/e2e/phone-connect.test.ts` 와 `tests/browser/phone-connect.check.mjs` 가 본다.
9. **주소가 바뀌거나 열지 못할 때(rawdev 2026-12-25).** 내부망 쪽의 문제로 코어가 켜지지 않거나 멈추지 않는다. 켠 동안 주소가 없거나 다른 프로그램이 그 주소의 포트를 쓰고 있으면 켜진 채로 두고, 까닭을 휴대폰 창, `aic lan on`, `aic start --lan`, `aic status`, 코어의 기록에 보인다. 그리고 5초마다 주소를 다시 보고, 새로 생긴 주소와 열지 못했던 주소를 열고, 없어진 주소의 서버와 연결을 닫는다. 와이파이를 바꾸거나 컴퓨터를 재웠다 깨운 뒤에 사람이 다시 켜지 않아도 되게 하기 위해서다. 꺼져 있을 때는 주소를 보지 않는다. 시험은 `packages/core/src/host/lan.test.ts`, `tests/e2e/lan-switch.test.ts`, `tests/e2e/lan.test.ts`, `packages/cli/src/lan.test.ts` 다.
10. **휴대폰 앱의 포트는 다른 것이다(rawdev 2026-12-25).** 휴대폰 앱은 이 절의 내부망 연결을 쓰지 않는다. 화면과 MCP 가 없는 포트(4330 부터 4349 가운데 하나)를 따로 열고 메시지를 암호화한다. 그래서 켜고 끄는 것도 따로이고, 켜 둔 것은 AIC 를 다시 시작해도 남는다. 8번의 창에서는 "휴대폰 앱" 과 "휴대폰 브라우저"(이 절의 연결) 두 탭으로 나뉜다. 정한 것은 [phone-link.md](phone-link.md) 에 있다.

## 13. 코어 프로세스의 메모리

코어의 메모리는 플러그인이나 작업, 호출의 수가 아니라 가장 무거운 플러그인 호출 하나를 따라 커진다([plugin-system.md](plugin-system.md) 4절의 "이 숫자들의 근거"). 모든 플러그인 호출이 최대 2GB 인 메모리 하나를 함께 쓰고, 이 메모리는 코어가 도는 동안 줄지 않는다. 큰 표를 들이거나 큰 3D 페이지를 만드는 것 같은 무거운 호출 뒤에는 코어 프로세스가 약 0.5~1.4GB, 드물게 약 2GB 로 남을 수 있다. 다음 호출들은 그 메모리를 다시 쓰므로 계속 커지지는 않는다. 메모리를 돌려받으려면 코어를 멈췄다가 다시 켠다(백그라운드로 켠 코어는 `aic stop`, `aic start` 로 켠 코어는 그 창을 닫는다). 2GB 에 닿은 호출은 `RESOURCE_LIMIT` 로 끝나고, 다음 호출은 정상으로 돈다.

## 결정 기록

- [999 4.1절](../history/999_decisions.md): 내부망 연결은 사람이 켤 때만, 실행 중에 켜고 끄기, 끄고 다시 시작하면 꺼짐(12절)

- [999 4.1절](../history/999_decisions.md): MCP 와 CLI 의 역할, npm 먼저, 패키지 이름, 접속 구분자를 설정 파일에 넣지 않음, bridge 가 코어를 켬, 새 버전 알림
- [999 4절](../history/999_decisions.md): 작업은 AI 대화창에서 시작, aic watch 의 역할과 표시, Codex 의 watch, 동기화 폴더 없앰, 내린 플러그인 알림
- [999 4.2절](../history/999_decisions.md): 명령 출력의 영어
- [다른 컴퓨터에서 이어 하기 묶음 초안](../history/draft_work_handoff.md): `aic export --handoff` 와 그 묶음의 `aic import`
- [035](../history/035_install_design.md): 3절(패키지와 이름), 4절(명령), 5절(데이터 폴더), 6절(대화창 등록), 8절(빌드), 11절(rawdev 가 정한 것), 14절(새 버전 알리기)
- [032 35.1절, 35.5절, 35.7절](../history/032_common_protocol_detail_design.md): 시작하는 차례, 동기화 폴더 없앰, Codex 전달 연결
- [032 33절 12번](../history/032_common_protocol_detail_design.md): 대화창이 닫힐 때 세션 닫기
- [036 6절, 20절](../history/036_plugin_registry_design.md): `aic plugin` 명령, 내린 플러그인 알림의 처리
- [번갈아 쓰기](turn-taking.md) 5절, [질문함](questions.md) 4절: `aic watch` 가 토론의 차례와 질문함의 답으로도 깨움, `aic bridge` 가 Claude Code 대화를 스스로 깨움(2026-12-23)
