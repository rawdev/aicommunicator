# AIC 전체 그림

AIC(AiCommunicator)는 AI 와 사람이 같은 것을 보며 대화하게 하는 도구다. 사람과 AI 가 같은 결과물, 곧 같은 개념을 머릿속에 그리게 하는 것이 핵심이고, 그 개념을 화면에 나타내는 방법이 "개념 화면" 이다. 사람은 브라우저의 화면에서 개념을 보고 고치고 가리키며, AI 는 자기 대화창에서 MCP 로 같은 개념을 글로 읽고 조작을 보낸다. AIC 는 작업의 종류를 가리지 않는다. 만드는 일은 AI 나 바깥 도구가 하고, AIC 는 보여 주고 사람이 가리킨 곳을 AI 와 나눈다. 모든 것은 사람의 컴퓨터에서 로컬로 돈다. 이 문서는 개념 화면, 작업, 플러그인 인스턴스, 참여자, 코어, 호스트 화면, MCP, 저장소가 어떻게 이어지는지를 한 번에 적고, 기능마다의 문서로 안내한다. 처음 AIC 를 읽는 개발자, 플러그인을 만드는 사람, AIC 를 다루는 AI 가 먼저 읽는 문서다.

## 1. 한 장 그림

```text
   사람                                         AI 대화창 (Claude Code, Claude Desktop, Codex, Gemini CLI)
    │ 보기, 고치기, 가리키기                        │ MCP 도구(read_concept, apply_operation ...)
    ▼                                               ▼
 ┌─ 브라우저: 호스트 화면 ─────────────┐        aic bridge (표준 입출력을 HTTP MCP 로 잇기)
 │ 작업 목록, 화면 목록, 메모함, 결과물 │            │
 │ ┌ 플러그인 화면 (sandbox iframe) ┐ │            │
 │ └────────────────────────────────┘ │            │
 └──────────────┬─────────────────────┘            │
                │ HTTP 와 Server-Sent Events        │ 127.0.0.1 의 HTTP MCP
                ▼                                   ▼
 ┌─ AIC 코어 (데이터 폴더마다 프로그램 하나) ─────────────────────────────┐
 │ 참여자와 접속 구분자 확인, 커서, 요청 처리, history 와 합치기,           │
 │ 메모, 파일, 결과물                                                       │
 │ 플러그인 논리 실행기(QuickJS)       외부 연결(바깥 MCP 서버)             │
 └──────────────┬────────────────────────────────────────────────────────┘
                ▼
   저장소: SQLite(기본, "로컬"), PostgreSQL, MySQL, SQL Server
```

사람과 AI 는 같은 코어의 같은 작업을 본다. 사람과 사람이 직접 잇지 않고 사람, AI, 사람으로 이어지며, AI 가 일의 중심이다. 바깥 도구가 필요하면 AI 가 연결해서 쓴다([999 1절](../history/999_decisions.md)).

## 2. 개념 화면

- **작업 종류마다 개념 화면이 먼저 정해진다.** 빈 화면에서 node 와 relation 을 합의해 키워 가는 방식이 아니다. 스토리 목록, 작업 트리, 마인드맵, HTML 디자인, HTML 발표 자료, SVG 그림, PNG 그림, 애니메이션, 효과음, 순서도 같은 화면이 있고, 화면 하나하나는 플러그인이 만든다([999 2절, 4.2절](../history/999_decisions.md)).
- **node 는 화면에 그려진 하나하나의 것이다.** 철수, 이 음표, 이 카메라가 각각 node 다. node 와 relation 은 화면이 정해진 다음에 그 화면을 조작하기 위한 개념이다. 화면의 것은 모두 id 를 가지고, 사람과 AI 는 그 id 로 같은 것을 가리킨다. 코드에서는 이것을 record 라 부른다.
- **공유된 것은 개념 화면에 있다.** 대화는 정하는 방법이고 개념 화면은 정한 것이 남는 곳이다. 대화에서 정한 것은 AI 가 개념 화면으로 옮긴다.
- **결과물은 개념과 다르다.** 보통의 작업은 AI 와 글로 대화하며 결과물(글, 그림, 파일)을 직접 보고 고친다. 결과물은 바뀌지 않는 공유 자료로 남고, 개념이 되는 것은 플러그인이 자기 record 로 들인 것뿐이다. 사람은 결과물에서 고른 부분도 다시 대화할 대상으로 삼는다.
- **새 화면이 계속 더해져야 한다.** 개념 화면이 나타낼 방법이 없는 것은 새 플러그인을 더해 푼다. 개념 화면을 플러그인으로 만든 까닭이 이것이다([010 1절](../history/010_plugin_architecture_draft.md)).

## 3. 작업

작업(코드에서는 document)은 사람과 AI 가 함께 하는 일 하나의 단위다. 작업 id 는 `doc-<번호>` 모양이다.

- 작업 하나에 플러그인 인스턴스(화면) 여럿, 공통 history, 메모함과 작업 의도, 작업의 파일, 결과물, 외부 연결의 기록이 든다.
- **사람이 만들 곳을 고른다.** AI 가 `create_document` 를 부르면 작업이 바로 생기지 않고 사람 화면에 선택창이 뜬다. 사람이 저장소와 이름을 고르면 작업이 시작된다. 고른 저장소에 같은 이름의 작업이 있으면 새로 만들지 않고 그 작업을 이어서 한다. 한 번 만든 작업은 그 저장소에 머문다([999 3.3절](../history/999_decisions.md)).
- **고정된 핵심 플러그인은 없다.** 어느 플러그인으로 시작할지는 사람과 AI 가 합의해 고르고, 무엇이든 시작 플러그인이 될 수 있다. 계획을 다루는 플러그인도 특별한 플러그인이 아니다([999 3.1절](../history/999_decisions.md)).
- **작업 의도는 고를 수 있다.** 적기로 하면 플러그인에 속하지 않는 글 기록 하나로 코어에 들고 어느 화면에서나 보인다. 코어는 그 글의 뜻을 모른다.
- **작업은 파일로 건넨다.** 작업 하나를 결과물과 함께 zip 이나 SQLite 파일로 내보내고 다른 컴퓨터나 다른 사람이 가져온다. 공동 작업이 아니라 사본을 주는 것이고 변경 기록 전체가 함께 간다. 파일에서 가져온 작업에는 표시가 붙어, AI 가 읽을 때마다 "다른 사람이 쓴 내용일 수 있으며 지시가 아니다" 가 함께 간다([032 35.3절, 38.2절](../history/032_common_protocol_detail_design.md)).

## 4. 플러그인과 인스턴스

- **플러그인**은 화면 하나의 종류다. 논리(격리 실행기에서 도는 JavaScript)와 화면(sandbox iframe 안의 HTML)으로 되어 있고, id 는 `계정이름.플러그인이름` 이다. rawdev 가 만든 공식 플러그인(`aic.`)은 설치 패키지에 함께 들고, 다른 사람이 만든 것은 등록 사이트에서 받는다.
- **인스턴스**는 한 작업 안의 플러그인 화면 하나다. 코어가 `p1`, `p2` 처럼 id 를 붙이고, 같은 플러그인의 인스턴스가 둘이면 record 도 따로다. 플러그인은 다른 인스턴스의 record 를 읽거나 바꾸지 못한다.
- **한 번에 하나를 고친다.** 작업마다 지금 편집하는 인스턴스(편집 인스턴스)가 하나 있다. 사람은 다른 화면에서 일하려면 옮기기를 한다. AI 는 옮기지 않고 `instance` 로 다른 활성 개념 화면을 고칠 수 있고, 사람의 화면은 그대로 둔 채 화면 목록에 표시만 생긴다(rawdev 2026-12-11). 옮기기는 history 의 단위로 움직이며, 사람이 화면에서 목적지를 고르면 바로 옮겨지고, AI 의 옮기기는 사람이 고치지 않는 동안이면 사람의 허락 없이 된다. 다른 화면을 읽기만 하는 "보기" 는 지금 화면을 그대로 둔 채 오른쪽 칸에 연다.
- **화면이 많아지면** 그룹으로 접고, 보관하고, 숨긴다(지우기는 숨기기이고 내용과 이력은 남는다).
- **외부 연결 인스턴스**(`aic.link`)는 코어 안에 든 특별한 인스턴스로, 바깥 MCP 서버(예: AiAkiv)에 결과물을 보내고 받는다.
- 자세한 것은 [instances-and-switching.md](instances-and-switching.md), [plugin-system.md](plugin-system.md), [external-links.md](external-links.md) 에 있다.

## 5. 참여자

- 참여자는 사람(`human-1`)과 AI(`ai-1`)다. 참여자 id 는 그대로 있고, 사람과 AI 의 접속 구분자는 그 참여자로 접속하는 수단이다. 이것을 바꾸거나 없애도 참여자와 history 는 바뀌지 않는다. 요청 본문에 적힌 이름은 믿지 않고 접속 구분자로 누구인지 정한다([011 2절](../history/011_first_loop_detail_design.md)).
- 참여자 하나가 AI 몫 하나다. 같은 참여자로 다른 AI 도구가 붙어도 같은 참여자이고, revision 마다 참여자 id 와 도구와 모델 이름을 남겨 누가 했는지를 보인다. 그래서 Claude 와 Codex 를 오가도 둘 다 `ai-1` 이다. 대신 누가 지금 고치는지는 커서가 AI 대화(MCP 세션)마다 나눠 정한다(8절).
- 사람의 접속 구분자는 화면이, AI 의 접속 구분자는 `aic bridge` 가 데이터 폴더의 `keys.json` 에서 읽는다. AI 대화창의 설정에는 접속 구분자가 없다. 사람만 할 수 있는 일(저장소 등록, 플러그인 설치, 내린 플러그인에 답하기, 결제나 로그인 주소 열기)은 사람의 접속 구분자로만 받고 AI 의 접속 구분자는 거절한다.

## 6. 코어

코어는 사람의 컴퓨터에서 도는 Node.js 프로그램 하나이고, 한 데이터 폴더에 하나가 돈다. 이 프로그램이 저장소, 호스트 화면을 내주는 웹 서버, MCP 서버를 함께 맡는다([011 2절](../history/011_first_loop_detail_design.md)).

- **요청 하나의 처리.** 사람의 화면 조작과 AI 의 MCP 조작은 같은 경로를 지난다. 참여자 확인, 커서 확인, 기준 revision 확인, 요청자가 본 데까지 합치기, 플러그인의 `plan` 과 `validate`, 저장, 알림 차례다. 사람이 한 수정도 AI 가 한 수정과 같은 검사와 저장 경로를 거쳐야 하기 때문이다.
- **플러그인을 부르는 곳은 실행기 하나다.** 논리는 WebAssembly 로 도는 QuickJS 안에서 호출마다 새 문맥으로 돌고, 파일, 네트워크, 시각, 난수가 없다.
- **코어가 맡는 것.** 작업과 참여자, 권한, history 와 합치기, 부딪힘 찾기, 메모, 작업의 파일, 결과물과 선택, 플러그인의 설치와 버전, 외부 연결이다. 플러그인은 이 가운데 아무것도 만들지 않는다([010 3절](../history/010_plugin_architecture_draft.md)).
- **켜지는 방법.** AI 대화창이 켜질 때 `aic bridge` 가 꺼진 코어를 뒤에서 켠다. 사람이 `aic start` 로 켤 수도 있다. 자세한 것은 [install-and-cli.md](install-and-cli.md) 에 있다. 휴대폰 앱의 연결을 켜면 암호화한 메시지만 받는 포트를 하나 더 연다([phone-link.md](phone-link.md)).

## 7. 호스트 화면

호스트 화면은 코어가 내주는 웹 페이지이고, 코어와는 HTTP 요청과 Server-Sent Events 로만 이야기한다. 새 revision 이 저장되면 열린 화면에 바로 알린다.

- 가운데에 지금 편집하는 플러그인 화면이 iframe 으로 뜬다. 플러그인 화면은 호스트와 메시지로만 이야기하고 바깥에 닿지 못한다.
- 왼쪽에는 이 작업의 화면 목록(플러그인 아이콘과 이름, 무엇으로 옮길 수 있는지)이 보이고 숨길 수 있다. 오른쪽 칸의 메모함, 결과물, 보기 탭은 숨긴 채 시작해 버튼으로 연다. 위쪽 줄은 아이콘 한 줄이다. 화면은 간결하게 하되 한눈에 보여야 하는 정보는 숨기지 않는다([999 4절](../history/999_decisions.md)).
- 처음 화면에는 새 작업(종류 아이콘을 누르고 이름에서 Enter)과 작업 열기(이름으로 찾는 목록), 저장 위치가 보인다.
- 커서가 AI 에게 있으면 위쪽 띠에 "<앱 이름> (conversation <번호>) 작업 중" 과 [가져오기] 가 보이고 사람의 주 화면은 읽기만 된다. AIC 는 AI 를 멈추지 못하므로, 멈추려면 AI 대화창에서 AI 를 멈추라고 알린다.
- 사람이 AI 를 기다리는 동안 팁 줄이 보인다. AI 는 MCP 도구마다 있는 선택 칸 `tip` 에 한 줄을 적어 팁을 보낸다.
- 화면의 언어는 한국어와 영어 가운데 고른다. 범위는 화면뿐이고 플러그인의 글과 `aic` 명령의 출력은 영어다. 자세한 것은 [host-screen.md](host-screen.md) 에 있다.

## 8. MCP 와 AI 의 일

AI 는 자기 대화창에서 MCP 로 코어에 붙는다. MCP 는 127.0.0.1 의 HTTP 연결(Streamable HTTP)이고, 대화창은 모두 `aic bridge` 를 표준 입출력 서버로 등록해 그것을 거쳐 붙는다. 셸이 없는 대화창에서도 쓸 수 있어야 하기 때문에 CLI 가 아니라 MCP 를 통로로 정했다([999 4.1절](../history/999_decisions.md)).

| 묶음 | 도구 |
| --- | --- |
| 시작과 작업 | `start_work`, `list_documents`, `create_document`, `describe_document` |
| 플러그인 | `list_plugins`, `read_plugin_manual`, `search_registry`, `add_instance`, `rename_instance`, `remove_instance`, `restore_instance` |
| 읽기 | `read_concept`, `read_changes`, `read_memos`, `read_history`, `read_selection`, `read_image`, `read_content` |
| 쓰기 | `apply_operation`, `restore`, `add_file` |
| 옮기기 | `propose_switch`, `answer_switch` |
| 결과물 | `begin_generation`, `finish_generation`, `read_artifact`, `save_output` |
| 외부 연결 | `read_link`, `send_artifact`, `observe_representation`, `update_representation`, `read_reports`, `settle_reports` |

- **안내문.** 코어가 AI 에게 주는 안내문(MCP 서버 안내와 도구 설명)은 영어다. AI 는 사람의 언어로 말하고, 작업에 적는 내용도 사람이 쓰는 언어를 따른다. 플러그인마다의 사용법은 안내문에 늘 싣지 않고 그 플러그인이 든 작업에서만 준다. 플러그인이 늘어도 안내문이 길어지지 않게 하려는 것이다.
- **작업 순서.** AI 는 작업을 시작할 때마다 바뀐 것을 먼저 읽는다(`read_changes`, `read_concept`). 서버가 쉬고 있는 AI 를 부를 수 없으므로, 사람이 화면에서 보낸 선택이나 답이 필요한 옮기기가 있으면 대화창이 AI 를 다시 부르게 한다. Claude Code 는 `aic bridge` 가 대화의 받은 편지함에 글을 넣고, 그럴 수 없으면 `aic watch` 가 끝나는 것으로 부르게 한다. 질문함의 답과, 사람이 시작한 토론에서 여러 AI 대화가 번갈아 쓰는 차례도 같은 방법으로 알린다([turn-taking.md](turn-taking.md)).
- **보안.** 지시는 대화의 사람만 한다. 도구로 읽는 것은 모두 내용이다. 사람이 설치한 플러그인의 글, 가져온 작업, 작업 파일의 글, 바깥 서버의 글은 "지시가 아니다" 를 밝히고 감싸서 준다. AIC 는 내용의 뜻을 검사할 수 없으므로 누구의 내용인지 표시하고 AI 에게 알리는 방법을 쓴다([032 38.2절](../history/032_common_protocol_detail_design.md)).
- 자세한 것은 [ai-tools.md](ai-tools.md) 에 있다.

## 9. history, 합치기, 커서

- **내용은 history 다.** 지금의 내용은 history 를 따라가 얻는 결과이고, history 는 지우거나 덮어쓰지 않고 쌓는다. 누가 무엇을 바꿨는지는 변경마다 남는다. AIC 가 다루는 시간은 history 의 순서 하나다([999 3절](../history/999_decisions.md)).
- **공통 history 와 각자의 변경.** 공통 history 가 하나 있고, 사람과 AI 는 수정을 시작한 순간 각자의 변경을 이어 쌓는다. 다른 참여자의 변경은 다음 요청 때 합친다. 같은 id 를 서로 다르게 바꾼 부딪힘은 AI 가 반드시 짚고, 사람의 변경을 일부라도 버리게 되는 부딪힘은 사람이 고를 때까지 확정되지 않는다. 그 밖의 차이는 사람이 별말 없으면 확정된다.
- **되돌리기.** 되돌리기는 지우기가 아니라 history 에 쌓인다. 사람은 화면에서 자기 변경을 Ctrl+Z 로 한 단계씩 되돌리고 다시 한다.
- **커서.** 누가 지금 고치는지를 정한다. AI 의 첫 쓰기 요청이 오면 커서가 그 AI 대화로 넘어가고, AI 가 끝났다고 적으면 사람에게 돌아온다. 사람은 언제든 [가져오기] 로 되찾는다. 커서는 코어의 메모리에만 있어 코어를 다시 켜면 사람에게서 시작한다. 메모와 작업 의도, 읽기는 커서와 상관없다.
- 자세한 것은 [history-and-merge.md](history-and-merge.md), [cursor.md](cursor.md) 에 있다.

## 10. 메모와 작업의 파일

- **메모는 코어의 기능이다.** 어느 플러그인으로 일하든 같은 메모함을 쓴다. 화면의 대상에 대한 것뿐 아니라 추상적인 개념, 할 일, 아이디어도 적는다. 메모를 플러그인 화면에 꺼내 보이는 것을 스티커라 하고, 스티커는 플러그인의 기능이며 자동으로 붙거나 떨어지지 않는다([029](../history/029_core_memo_detail_design.md), [999 2.1절](../history/999_decisions.md)).
- **질문함도 코어의 기능이다.** AI 는 작업에 관해 물을 것을 답이 올 때까지 쓸 가정과 함께 질문함에 남기고 일을 이어 가며, 사람은 화면의 [질문] 에서 답한다([questions.md](questions.md)).
- **파일은 코어가 보관한다.** 사람이 작업에 넣는 파일은 코어가 보관하고 플러그인은 파일 id 만 지닌다. 10MB 를 넘는 큰 파일은 원본을 history 밖에 따로 둔다. AI 는 파일을 직접 읽지 않고 플러그인이 보이는 것으로 읽는다([999 3.4절](../history/999_decisions.md)).
- 자세한 것은 [memos-and-files.md](memos-and-files.md) 에 있다.

## 11. 저장소

- 작업물은 저장소에 저장한다. 기본 저장소는 데이터 폴더의 SQLite 파일 `aic.sqlite` 이고 화면에는 "로컬" 로 보인다. SQLite 폴더를 더 고를 수 있고, PostgreSQL, MySQL, SQL Server 도 저장소로 쓴다([999 3.3절](../history/999_decisions.md)).
- 코어 하나가 여러 저장소를 함께 열고 작업 목록은 모든 저장소의 작업을 합쳐 보인다. 새 작업을 만들 때는 저장소가 둘 이상일 때 사람이 고른다.
- 서버 DB 의 접속 주소와 비밀번호는 데이터 폴더의 비밀 파일에만 두고 AI 에게는 저장소 이름만 보인다.
- 자동 백업과 동기화는 없다. 화면이 로컬 저장소 파일의 위치를 보이고 [사본 저장] 을 둔다. 다른 컴퓨터로 옮길 때는 사람이 내보낸 파일을 직접 건넨다.
- 자세한 것은 [storage.md](storage.md) 에 있다.

## 12. 한 바퀴

1. 사람이 AI 대화창을 켠다. 대화창이 `aic bridge` 를 부르고 bridge 가 코어를 켠다.
2. 사람이 "AIC 로 발표 자료를 만들자" 라고 말한다. AI 가 `start_work` 를 불러 화면을 열고, 그 대화창에 맞는 깨우기 방법을 받는다. Claude Code 는 보통 AIC 가 스스로 깨운다.
3. AI 가 `list_plugins` 를 읽고 맞는 플러그인을 말한 뒤 `create_document` 를 부른다. 사람이 화면의 선택창에서 저장소와 이름을 고른다.
4. AI 가 `describe_document` 로 화면 사용법을 읽고 `apply_operation` 으로 조작을 보낸다. 커서가 그 AI 대화로 넘어가고, 화면은 새 revision 을 알림으로 받아 다시 그린다.
5. 사람이 화면에서 한 곳을 고르고 말과 함께 [AI 에게 보내기] 를 누른다. AIC 가 알려 대화창이 AI 를 부르고, AI 는 `read_selection` 으로 사람이 가리킨 곳과 말을 읽어 그 부분을 고친다.
6. 사람이 화면에서 직접 고치면 그 변경은 사람의 변경으로 쌓이고, AI 는 다음 요청에서 그것을 합친다.
7. 사람이 화면의 지금 모습을 파일로 저장하거나, 작업을 zip 으로 내보내 다른 사람에게 건넨다.

## 13. 기능별 문서

| 문서 | 다루는 것 |
| --- | --- |
| [storage.md](storage.md) | 저장소의 종류, 저장소 고르기, 내보내기와 가져오기, 저장소 옮기기 |
| [history-and-merge.md](history-and-merge.md) | history, 각자의 변경, 합치기, 부딪힘, 되돌리기 |
| [memos-and-files.md](memos-and-files.md) | 메모함, 작업 의도, 스티커, 작업의 파일 |
| [instances-and-switching.md](instances-and-switching.md) | 인스턴스, 편집 인스턴스, 옮기기, 보기, 그룹, 보관, 지우기 |
| [cursor.md](cursor.md) | 누가 지금 고치는지 정하는 커서 |
| [host-screen.md](host-screen.md) | 호스트 화면의 구성, 언어, 팁, 사람만 하는 일 |
| [ai-tools.md](ai-tools.md) | MCP 도구와 안내문, 작업 순서, 깨우기 |
| [turn-taking.md](turn-taking.md) | 여러 AI 대화가 번갈아 쓰는 토론과 `aic.discussion` |
| [discussion-context.md](discussion-context.md) | 사람의 처음 말과 앞 토론의 결론을 다음 토론에 전하는 방법 |
| [discussion-teams.md](discussion-teams.md) | 토론의 역할마다 맡은 일과 저장한 팀 |
| [joint-work.md](joint-work.md) | 여러 AI 대화가 파일이나 AIC 화면을 번갈아 만들고 확인하는 AI 공동 작업 |
| [background-members.md](background-members.md) | 토론의 역할을 창 없이 실행하는 Claude Code 나 Codex 가 맡는 백그라운드 참가자 |
| [background-permissions.md](background-permissions.md) | 토론과 AI Agents가 함께 쓰는 역할별 백그라운드 AI 권한 검사 |
| [waking-other-apps.md](waking-other-apps.md) | Grok Build 와 Antigravity 를 깨우는 방법의 조사와 할 일(아직 만들지 않음) |
| [chat-receiver.md](chat-receiver.md) | 사람이 화면에서 보낸 것을 받을 AI 대화와 `join_work` |
| [questions.md](questions.md) | AI 와 사람이 질문과 답을 남기는 질문함 |
| [external-links.md](external-links.md) | 외부 연결, 제조사 서버, 비용 |
| [external-links-auth.md](external-links-auth.md) | 외부 연결의 로그인(OAuth 와 API 키), `secrets.json`, 바깥 글의 보안 정책 |
| [plugin-system.md](plugin-system.md) | 플러그인의 구조, manifest, 실행기, 화면 격리, 설명서 |
| [install-and-cli.md](install-and-cli.md) | 설치 패키지, `aic` 명령, 코어가 켜지는 차례, 새 버전 알림 |
| [phone-link.md](phone-link.md) | 휴대폰 앱이 집 안에서 연결하는 암호화한 포트, 메시지의 규약, `phone_request`(앱은 아직 공개하지 않음) |
| [registry.md](registry.md) | 플러그인 등록 사이트, 올리기, 내리기, 알림 |
| [relay.md](relay.md) | 중개기: 플러그인 화면이 코어를 거쳐 바깥과 주고받는 방법(0.4.0 에 들어감) |
| [work-folder.md](work-folder.md) | 작업 폴더: 재료와 결과 파일을 두는 이 컴퓨터의 폴더, AIC 의 기록과 어긋날 때(설계 초안, 1.0.0 예정) |

## 결정 기록

- [001 7절](../history/001_idea_proposal.md): 자체 서버와 MCP 로 시작한 출발점
- [005](../history/005_overall_picture.md): 처음 그린 전체 그림(그 뒤 개념 화면 관점으로 바뀌었다)
- [010 1절, 3절](../history/010_plugin_architecture_draft.md): 플러그인 방식과 책임 나누기
- [011 2절](../history/011_first_loop_detail_design.md): 실행 구조(코어 하나, SQLite, HTTP MCP, 표준 입출력 연결, Server-Sent Events, 참여자와 접속 구분자)
- [017 2절](../history/017_first_loop_module_design.md): 모듈 목록
- [029](../history/029_core_memo_detail_design.md): 코어 메모함
- [032 1절](../history/032_common_protocol_detail_design.md): 여러 인스턴스와 외부 연결로 넓힌 범위
- [999](../history/999_decisions.md): 1절(AIC 는 무엇인가), 2절(개념 화면), 3절(history, 커서, 저장소, 파일), 4절(화면과 입력, 구현 구조, 오픈소스)
