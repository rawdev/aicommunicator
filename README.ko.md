# AiCommunicator (AIC)

[English](README.md)

AIC 는 AI 와 사람이 작업의 같은 그림을 함께 보며 일하는 도구입니다. 이 그림을 **개념 화면**이라고 부릅니다.
이야기는 사실과 장면의 목록으로, 계획은 작업 트리로, 디자인은 실제 HTML 화면으로, 소리는 층과 곡선으로
나타납니다. 사람은 브라우저에서 화면을 보고 가리키며, AI 는 MCP 로 같은 화면을 읽고 고칩니다. 둘이 같은 것을
고치므로, 결과물을 만들기 전에 서로 같은 것을 생각하는지 확인할 수 있습니다.

모든 것이 내 컴퓨터에서 돕니다. 작업은 이 컴퓨터의 데이터베이스(기본은 SQLite 이고 PostgreSQL, MySQL,
SQL Server 도 됩니다)에 저장됩니다. 개념 화면은 플러그인이므로 누구나 새 화면을 만들어 플러그인 등록 사이트에서
나눌 수 있습니다.

## 어떻게 움직이나

- **코어**(`packages/core`): 이 컴퓨터에서 도는 서버입니다. 작업마다 변경 기록을 쌓고, 사람과 AI 의 변경을
  합치고, 플러그인의 논리를 격리된 곳에서 돌리고, AI 가 부르는 MCP 도구를 냅니다.
- **호스트 화면**(`packages/host-ui`): 브라우저 화면입니다. 플러그인 화면, 메모함, 결과물, 기록을 보여 주고
  한 작업 안의 여러 화면을 오가게 합니다.
- **플러그인**(`packages/plugin-*`): 하나하나가 자기 record, 조작, 화면, AI 안내문을 가진 개념 화면입니다.
  한 작업이 여러 플러그인을 쓰고 그 사이를 옮겨 다닐 수 있습니다.
- **AI** 는 `aic` MCP 서버로 붙습니다. 화면을 읽고 조작을 보내고 사람이 가리킨 것에 답합니다. 커서가 한 번에
  한쪽만 고치게 합니다.
- **외부 연결**: 플러그인은 결과를 다른 서비스(예: AiAkiv)로 보낼 수 있습니다. 그 서비스가 MCP 도구 넷을
  구현하면 되고, 규격은 [link-tools.md](docs/ko/plugins/link-tools.md) 에 있습니다.

기능별 설계는 [docs/ko/design](docs/ko/design/overview.md) 에 있습니다.

## 설치와 사용

Node.js 22.13 이상이 필요합니다.

```bash
npm i -g aicommunicator
aic setup claude-desktop   # 또는 claude-code, codex, gemini-cli
```

AI 대화 앱을 다시 켜고 AI 에게 "AIC 로 발표 자료를 만들자" 처럼 말하면 AI 가 브라우저에 화면을 엽니다.
`aic` 명령 전체를 담은 사용자 안내는 [packages/cli/README.md](packages/cli/README.md)(영어)에 있습니다.

## 소스에서 돌리기

```bash
npm ci
npm start        # 소스로 코어를 켭니다(포트 4320)
npm test         # 플러그인을 빌드한 뒤 모든 시험을 돌립니다
npm run typecheck
```

`npm run build` 는 `packages/cli/dist` 에 설치 패키지를 만듭니다.

## 플러그인 만들기

`aic plugin new` 로 시작 틀을 만들고 [플러그인 만들기 안내](docs/ko/guide/plugin-guide.md)를 읽습니다.
`aic plugin guide` 는 같은 글의 영어 원본([packages/cli/plugin-guide.md](packages/cli/plugin-guide.md))을 보입니다. manifest, 코어에서 도는 논리,
화면, AI 안내문, 시험, 등록 사이트 [aic.aiakiv.net](https://aic.aiakiv.net) 에 올리기까지 다룹니다.
`packages/plugin-*` 의 공식 플러그인이 완성된 예이고, 플러그인마다의 설계는
[docs/ko/plugins](docs/ko/plugins/README.md) 에 있습니다.

## 저장소의 구성

| 경로 | 무엇이 있나 |
| --- | --- |
| `packages/` | 코어, 호스트 화면, `aic` 명령, 플러그인 SDK 와 manifest 검사, 외부 연결 규격, 공식 플러그인 |
| `tests/` | 규칙, 처음부터 끝까지, 저장소, 브라우저 시험 |
| `docs/ko/`, `docs/en/` | 같은 파일 이름의 한국어와 영어 문서. `guide/` 는 사용자용, `design/` 은 기능별 지금 설계, `plugins/` 는 플러그인마다의 설계, `history/` 는 번호 붙은 설계 논의와 결정 기록 `999_decisions.md` |
| `records/` | 실험 기록과 리뷰 보고서. 쓴 그대로 둡니다(한국어만) |
| `proto/` | 처음 만든 버릴 화면 시제품 |
| `scripts/` | 개발 도우미 |

설계 문서는 한국어로 먼저 씁니다. 두 언어가 다르면 한국어 파일을 따릅니다.

## 기여와 보안

[CONTRIBUTING.ko.md](CONTRIBUTING.ko.md) 를 봅니다. 보안 문제는 공개 이슈로 올리지 말고
[SECURITY.ko.md](SECURITY.ko.md) 대로 알려 주세요.

## 라이선스

코드는 [Apache License 2.0](LICENSE) 입니다. 패키지마다 `LICENSE` 파일이 있습니다. 문서와 예제는
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ko) 입니다. 다른 사람이 만든 플러그인은 자기
manifest 에 라이선스를 밝힙니다.
