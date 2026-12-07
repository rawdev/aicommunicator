# AiAkiv 과정 기록 설계

2026-11-18, Opus 정리. AIC 에서 일하는 중에 ak save 처럼 작업 과정을 AiAkiv 에 남긴다. AI 가 사람과 이야기해 정한 것과 그 까닭을 정리해 쓰고, 그 글을 외부 연결로 AiAkiv 에 보낸다. 이 일은 세 부분으로 나뉜다. AIC 의 새 플러그인 `aic.process-log`, 코어의 "사람이 고르는 연결 설정", AiAkiv MCP 서버의 도구 넷이다. AiAkiv 는 032 G 단계에서 정한 대로 제조사가 따라 할 첫 샘플 서버다(032 31.1절, link-tools.md 10절).

## 1. rawdev 가 정한 것

| 항목 | 결정 |
| --- | --- |
| 연결 방식 | AiAkiv MCP 서버에 `aic_describe`, `aic_send`, `aic_update`, `aic_observe` 를 더하고 AIC 는 지금의 외부 연결(`aic.link`)로 붙는다. 플러그인은 네트워크에 닿지 못하므로 인증과 전송은 코어가 맡는다(999 4.2절, 032 31.1절, 2026-11-17). |
| 인증 | OAuth 와 프로젝트에 묶인 API 키 둘 다 된다. OAuth 는 G 단계에서 AiAkiv 로 처음부터 끝까지, 토큰 만료 뒤와 401 뒤 다시 받기까지 확인했다(032 31.11절). AiAkiv 쪽에 인증 때문에 더 할 일은 없다. |
| 남기는 것 | 결과물 그 자체가 아니라 **AI 가 쓴 작업 과정 정리**다. 무엇을 정했고 왜 그랬는지, 필요하면 코드도 글로 담는다. 받는 형식은 글(`aic-text/1`) 하나다(2026-11-18). |
| 만드는 방법 | 과정 정리를 개념으로 갖는 AIC 플러그인을 만든다. AI 가 쓴 정리 글이 그 플러그인의 생성 결과물이 되고, 다른 결과물처럼 `send_artifact` 로 보낸다. 그래서 코어의 보내기 규칙을 바꾸지 않는다(2026-11-18). |
| 비용 | AiAkiv 는 `aic_describe` 의 `costs` 를 `send: "unknown"`, `update: "unknown"` 으로 밝힌다. 그래서 AI 는 남길 때마다 사람에게 확인하고 설명 번호를 함께 내야 보낼 수 있다(032 31.10절 1번). 사람과 이야기한 뒤에만 남긴다는 뜻이 이 규칙으로 지켜진다(2026-11-18). |
| 지원 범위 | 보내기, 갱신, 관찰을 모두 지원한다. 샘플 서버이므로 왕복 전체를 보인다. F 단계의 손 실험도 이것으로 한다(2026-11-18). |
| 저장 프로젝트 | AiAkiv 는 프로젝트를 고르게 한다. 고르지 않으면 지금처럼 Main 으로 간다. 고르는 것은 **사람만** 한다. 이를 위해 코어에 제조사가 정한 "사람이 고르는 설정" 을 더한다(4절, 2026-11-18). |
| 옮기기 | 보내려면 외부 연결 인스턴스가 편집 인스턴스여야 하므로(`links.ts` 의 `editingLink`) 한 번 남길 때 여러 번 옮긴다. 처음에는 옮길 때마다 사람의 동의가 들었으나, 커서를 켠 코어에서는 AI 의 `propose_switch` 가 동의 없이 바로 옮기게 되어(032 33절 11번, rawdev 2026-11-25) 이 부담이 없어졌다. 커서를 끈 코어에서는 예전처럼 동의가 든다(2026-11-18, 2026-11-25). |

## 2. 한 번 남기는 흐름

1. 사람과 AI 가 일하다가 남길 만한 결정이 생기면 AI 가 과정 기록 인스턴스로 옮긴다(`propose_switch`, 커서를 켠 코어에서는 동의 없이 바로 옮긴다).
2. AI 가 `apply_operation` 으로 과정 메모(3.2절)를 더한다. 사람도 화면에서 쓰고 고칠 수 있다.
3. AI 가 `begin_generation` 에 남길 메모의 id 목록을 scope 로 주고, 재료 글을 읽어 기록 글을 쓴 뒤 `finish_generation` 에 넣는다.
4. AI 가 AiAkiv 외부 연결 인스턴스로 옮긴다(1번과 같다).
5. AI 가 `read_link` 로 설명을 읽는다. 비용이 모름이므로 사람에게 "이것을 AiAkiv 에 남긴다" 를 확인하고 설명 번호를 받는다.
6. 그 작업의 첫 기록이면 `send_artifact`, 이미 표현이 있으면 `update_representation` 에 새 메모의 키를 `apply` 로 준다(5.3절).
7. 하던 인스턴스로 옮긴다.

- AiAkiv 연결 인스턴스는 사람이 과정 기록 화면 위쪽의 AiAkiv 막대에서 [Connect AiAkiv] 를 눌러 만든다(0.1.7, 3.4절). 연결이 이미 있으면 사람이나 AI 가 `add_instance` 로 더해도 된다.
- 남길 것을 정하는 일은 대화에서 한다. 플러그인과 코어는 AI 가 혼자 남기게 하는 기능을 두지 않는다.

## 3. AIC 플러그인 `aic.process-log`

`packages/plugin-process-log` 에 둔다. 플러그인 지침(`packages/cli/plugin-guide.md`)의 계약을 그대로 따르는 보통 플러그인이다. 네트워크와 AiAkiv 를 모른다.

### 3.1 manifest

- `id`: `aic.process-log`, `title`: "작업 과정 기록".
- `requires.external`: `[{ "name": "AiAkiv", "kind": "mcp", "account": "free", "install": false, "note": "...", "connect": { "connection": "aiakiv", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "link/aiakiv-messages.json" } }]`. 연결이 없어도 플러그인은 메모를 적고 기록 글을 만드는 데까지 쓴다. `connect` 는 0.1.7 에서 더했다(032 44.2절). `link/aiakiv-messages.json` 은 AiAkiv 서버의 메시지 표을 그대로 복사한 것이고 코어의 메시지 표 검사를 통과한다. AiAkiv 서버가 표를 바꾸면 여기도 복사해 버전을 올린다.
- `aiGuide` 에 적을 것: 남길 것은 사람과 이야기해 정한다. 메모 하나에는 정한 것 하나를 적는다. 기록 글은 ak save 처럼 무엇을, 왜, 다음에 할 일을 적고 대화 내용을 옮겨 적지 않는다. 비밀값(키, 토큰, 비밀번호)은 메모와 기록 글에 넣지 않는다.

### 3.2 개념

record 는 과정 메모 하나뿐이다.

| 칸 | 모양 | 뜻 |
| --- | --- | --- |
| `title` | 글, 200자까지 | 메모의 이름. 기록 글의 구간 이름(`label`)이 된다 |
| `decided` | 글, 4000자까지 | 정한 것이나 한 일 |
| `why` | 글, 4000자까지(선택) | 그렇게 정한 까닭 |
| `code` | 글, 20000자까지(선택) | 함께 남길 코드나 명령 |
| `order` | 정수 | 목록의 순서 |
| `sent` | 객체(선택) | AI 가 보낸 뒤 적은 표시 `{ to, representation, at?, changed? }`(0.1.9, 3.4절의 보낸 표시) |

- 시각은 칸으로 두지 않는다. 논리는 시각을 읽지 못하고, 언제 적었는지는 코어의 history 에 있다.
- 조작은 `log.add`, `log.update`, `log.remove`, `log.move` 넷과 0.1.9 의 `log.markSent` 다. 입력을 믿지 않고 칸마다 모양과 길이를 확인해 고치는 방법을 적어 거절한다.
- `project` 의 `text` 는 메모마다 id, 순서, 제목과 각 칸의 앞부분을 적는다. `scope` 로 메모 하나를 고르면 그 메모 전체를 적는다.

### 3.3 생성

- `prepareGeneration(state, scope, "text")` 는 scope 의 메모마다 구간 하나를 돌려준다. `key` 는 메모의 record id, `label` 은 `title`, `content` 는 그 메모의 칸을 이어 쓴 글이다.
- `material` 에는 메모 내용과 기록 글을 쓰는 규칙(3.1절의 `aiGuide` 와 같은 것)을 담는다. 재료 글은 기본으로 AiAkiv 에 가지 않는다(032 31.2절, `include_material` 기본 거짓).
- 한 번에 남길 메모는 scope 에 목록으로 주어 한 번에 만든다. 결과물 하나가 AiAkiv 에서 저장 한 번이 되므로(5.2절) 나눠 만들수록 하루 저장 한도를 더 사용한다.
- `interpretSelection` 은 결과물 글에서 고른 구간의 메모를 후보로 돌려준다. `renderOutput` 은 두지 않는다.

### 3.4 화면

- 메모 목록과 고치는 칸, 순서 바꾸기, 지우기가 있다. 사람의 고침은 다른 플러그인처럼 조작으로 들어간다.
- 화면은 어떤 메모를 AiAkiv 에 남겼는지 코어에게서 받지 않는다. 그것은 외부 연결의 기록이고 AI 는 `read_link` 와 `update_representation` 의 `dry_run` 으로 읽는다. 0.1.9 부터는 AI 가 보낸 뒤 적는 표시로 보인다(아래 "보낸 표시").
- 간결한 화면(rawdev 2026-11-24, 032 34절과 같은 방향). 메모 내용이 화면 폭을 다 쓰고, 늘 보일 필요가 없는 설명은 마우스를 올리면 보이는 글(`title`)로 둔다. 기능은 빼지 않는다.
  - 한눈에 보이게 두는 것: 메모의 차례와 제목, 정한 것, 까닭, 코드 앞 6줄, 다른 참여자가 바꾼 메모의 표시(새로 생김, 고침, 옮김, 부딪힘), 부딪힘 칸, AI 가 지운 메모, 알림, 읽기만 하는 화면이라는 안내, 지금 고치는 메모의 쓰는 칸.
  - 마우스를 올리면 보이는 것: 메모 id(차례 번호의 `title`), 표시의 뜻, 저장과 취소의 단축키. 메모의 ↑, ↓, 고치기(✎), 지우기(×) 버튼은 메모에 마우스를 올렸을 때 보이고 이름은 `title` 과 `aria-label` 에 둔다.
  - 뺀 것: "어느 메모를 AiAkiv 에 남겼는지는 화면에 나오지 않는다" 는 늘 보이던 줄(설명서에 있다). 비밀값 안내는 코드 칸의 안내 글(`placeholder`)로 옮겼다.
- 메모 고르기와 보내기(0.1.4, rawdev 2026-11-25 "특정 노드를 선택하던지 작업 영역을 선택하면 ai에게 보내는 창이 나타나게 해"). 메모를 누르면 고르고, Ctrl(맥은 Cmd)을 누른 채 누르면 더하거나 뺀다. 고른 메모가 있을 때만 화면 위 가운데에 말 칸 하나와 [Send] 가 뜨고, 칸이 메모를 가리지 않게 목록을 그만큼 내린다. 처음에는 마인드맵 0.1.4 의 `#quickTalk` 처럼 아래에 두었으나 rawdev 가 "화면 하단에 있어서 잘 안보여. 가능하면 상단에 둬" 라고 해 위로 옮겼다(2026-11-25). Enter 나 [Send] 로 `shareSelection`(role 은 change)을 보내고, 고르기만 한 것은 `setPick` 으로 알린다. 모양은 `aic.process-log/selection-1`(`rev`, 고른 차례의 `logs`, 그때 보인 제목 `labels`)이고 논리의 `describeSelection` 이 AI 가 읽을 글로 옮긴다. 메모를 쓰거나 고치는 중, 읽기만 하는 화면, 선택을 받지 않는 호스트에서는 고르지 않는다.
- 화면 글의 언어(0.1.5, rawdev 2026-11-25 "넣기", "시작", 코어 세션이 전함. plugin-guide 3.7절과 4.4절). 화면이 처음에 읽는 `capabilities().language` 가 "ko" 면 화면 글을 한국어로 보이고, 다른 값이거나 없으면 영어다. 영어 글이 원문이고 `t('English', { name })` 를 지나 index.html 안의 사전 `KO` 에서 한국어를 찾는다. 한국어 글은 영어로 옮기기 전(46a996f 앞)의 화면 글을 썼다. 논리가 낸 글(요약, 거절 문장), 호스트의 오류 글, 설명서, aiGuide 는 영어 그대로다. 사전이 빠지지 않는지는 src/lang.test.ts 가 본다.
- AiAkiv 막대(0.1.7, rawdev 2026-12-01 "process log 플러그인의 경우, 추가하면 바로 로그인과 프로젝트 선택이 있어야 해", "플러그인화면에서 해야하지 않을까?", 032 44절). 메모 목록 위에 한 줄짜리 막대(`#ext`)를 두어 메모가 화면 폭을 다 쓰게 한다. 화면이 시작할 때와 호스트의 `external` 알림마다 `externalState({ name: "AiAkiv" })` 를 읽고 이렇게 보인다.
  - 연결이 없거나 이 작업에 인스턴스가 없으면 "연결 안 됨" 과 [Connect AiAkiv]. 누르면 `connectExternal` 이고, 호스트가 확인 창, 로그인 창을 그린다.
  - `approval` 이 `needed` 면 "로그인이 필요합니다" 와 [Log in]. 이것도 `connectExternal` 이고 호스트가 로그인 작은 창을 띄운다.
  - 그 밖에는 사람이 고르는 칸 `project` 의 `chosenLabel`(없으면 고른 값, 고르지 않았으면 "Main project")과 [Change]. 누르면 `chooseExternalOption({ name: "AiAkiv", field: "project" })` 이고 목록 창은 호스트가 그린다. `project` 칸이 없으면(주소나 키로 프로젝트가 정해짐, 또는 설명을 아직 읽지 않음) "Connected" 만 보인다.
  - 세 부름은 사람의 클릭에서만 부르고, 답을 기다리는 동안 버튼을 막는다. 사람이 취소하면(`cancelled`) 알리지 않고 다른 거절은 호스트의 `summary` 를 알림으로 보인다. 제조사의 글(`chosenLabel`)은 글자로만 넣는다.
  - `capabilities().external` 이 없는 옛 호스트는 "연결 정의 파일로 만든다" 는 짧은 안내만, 읽기만 하는 보기(`connect: false`)는 "주 화면에서 한다" 는 안내만 보이고 아무것도 부르지 않는다.
  - aiGuide 는 연결이나 로그인이 필요하면 사람에게 막대의 버튼을 누르게 하고, 키나 토큰을 묻지 않고 연결 정의 파일을 고치라고 하지 않는다고 적는다.
  - 로그아웃(0.1.8, rawdev 2026-12-01 "db 단위가 힘들다면 로그아웃 버튼을 두는것도좋아", 코어 015be14, 032 46절). 로그인은 작업이 있는 저장소(SQLite 폴더, PostgreSQL, MySQL, SQL Server 연결)마다다. `externalState` 의 `signedIn` 이 참이고 `capabilities().external.disconnect` 가 참이면 연결된 줄 끝에 [Log out] 을 둔다. 누르면 `disconnectExternal({ name: "AiAkiv" })` 이고 확인 창은 호스트가 띄운다(이름만 넘기고 instance 는 호스트가 붙인다). 코어는 로그아웃 뒤 `approval` 을 "none" 으로 두고 API 키 연결도 `signedIn` 이 거짓이라 상태만으로는 로그아웃을 알 수 없어서, 화면은 이 화면에서 로그아웃한 것을 기억해 "Logged out" 과 [Log in] 을 보인다. 다시 로그인해 `signedIn` 이 참이 되거나 화면을 새로 열면 잊는다. `disconnect` 를 모르는 호스트에서는 [Log out] 이 없다. 막대에 저장소 이름은 보이지 않는다. 호스트의 확인 창과 로그인 창이 저장소를 보인다.
  - 확인한 것: src/screen.test.ts 의 막대 시험 셋(가짜 호스트), 그리고 임시 코어(포트 4471, 임시 데이터 폴더)와 가짜 승인 서버, 가짜 MCP 서버로 headless Edge 에서 확인 창 [취소], [연결] 뒤 새 창의 로그인과 메시지 표 복사, 막대의 "Main project", 목록 창에서 고른 프로젝트가 막대와 외부 연결 화면에 같이 보이는 것. 실제 AiAkiv 계정으로는 해 보지 않았다.
- 보낸 표시(0.1.9, rawdev 2026-12-01 "막대에 아직 안 보냄/저장완료 표시 방법 정리해 줘", "코어는 가능하면 플러그인의 흐름과 연관이 없어야 해", "그대로 만들어 줘"). 코어가 보낸 상태를 화면에 주는 방법(호스트 기능 하나)도 견주었으나, 코어가 플러그인의 흐름을 알게 되므로 플러그인만으로 한다.
  - 메모의 선택 칸 `sent: { to, representation, at?, changed? }`. 새 조작 `log.markSent { logs, representation, to?, at? }` 가 적고, `representation: null` 은 잘못 적은 표시를 지운다. AI 는 `send_artifact` 나 `update_representation` 이 성공했다고 답한 뒤에만 부른다(aiGuide 6번). 시각은 논리가 읽지 못하므로 AI 가 보낸 결과에서 옮긴 글로만 둔다.
  - `log.update` 가 표시가 있는 메모의 칸(제목, 정한 것, 까닭, 코드)을 바꾸면 논리가 `changed: true` 를 켠다. 다시 적으면 꺼진다. 옮기기는 표시를 그대로 둔다. 표시는 생성 재료(`fullText`)에 넣지 않아 표시만 바뀐 메모는 결과물에서 바뀐 것이 아니다.
  - 화면: 메모마다 테두리만 있는 작은 표(AiAkiv 저장됨 초록, 저장 뒤 고침 주황, AiAkiv 안 보냄 회색). 다른 참여자의 변경 표시(채운 색)와 헷갈리지 않게 했다. "안 보냄" 은 이 작업에 AiAkiv 연결 화면이 있을 때만 보인다. 막대에 수("저장 2, 안 보냄 1, 저장 뒤 고침 1")를 적고, 남길 메모가 있고 고르기를 보낼 수 있으면 [안 보낸 메모 AiAkiv 에 남기기] 를 둔다. 이 버튼은 그 메모들을 `shareSelection`(role change, "이 메모들을 AiAkiv 에 남겨 줘.")으로 AI 에게 보낼 뿐이고, 보내기와 비용 확인은 AI 가 한다.
  - 한계: 표시는 AI 가 적은 것이라 잊으면 "안 보냄" 으로 남는다. 참은 외부 연결의 기록이고 AI 는 어긋나면 표시를 고친다. 누가 적었는지는 history 에 있다.
  - 같은 날 rawdev 가 "process log로 저장하는 것과, aiakiv에 저장하라는 말을 ai가 구분하기 어렵네" 라고 해, aiGuide 앞쪽에 두 요청을 나눠 적었다. 메모 쓰기(이 작업에만 남음)와 AiAkiv 저장(생성, 확인, 보내기, 표시까지)이고, 모호하면 메모를 쓰고 AiAkiv 에 저장할지 묻는다. 보내기가 성공하기 전에는 AiAkiv 에 저장됐다고 말하지 않고, AI 가 따로 가진 AiAkiv 기억 도구(save_memory)로 이 메모를 저장하지 않는다(막대의 프로젝트와 비용 확인을 건너뛰고 화면이 모르기 때문).
- 엔티티(0.1.10, 2026-12-01). AiAkiv 홍보 세션이 /aic 로 저장한 기록에 엔티티가 하나도 없다고 알렸다. AiAkiv 서버의 `_save` 가 `entities=[]` 로 고정해 넘기고 options 에 칸이 없었기 때문이다. rawdev "그대로 고쳐 줘": AiAkiv 의 options 에 `entities`(`[{ name, type }]`, save_memory 와 같은 이름 규칙)를 더하고, `aic_update` 에서 빠지면 앞 기록의 엔티티 이름을 잇는다(AiAkiv 서버). 서버가 글에서 뽑는 방법은 저장마다 언어 모델을 부르고 철자가 기존 엔티티와 어긋날 수 있어 쓰지 않았다. aiGuide 4번에 ak save 처럼 summary 와 entities 를 넣으라고 적었다. AIC 코어는 options 를 그대로 넘기므로 고치지 않았다.
- 읽는 방법(0.1.6, rawdev 2026-11-26 "그대로 넣기", 코어 5952746 과 plugin-guide 3.7절). 이 화면은 그림을 만들지 않고 readContent 도 없어서, aiGuide 에 "Read this screen as text with read_concept. It has no picture, so read_image and read_content do not apply here." 를 더했다.

### 3.5 데이터 옮기기 (2026-12-07, 코어의 데이터 넘기기 둘째 묶음)

과정 기록은 메모의 목록을 내보내고 목록을 받는다. 데이터 넘기기 초안(draft_plugin_exchange.md)의 표에는 과정 기록이 아무것도 받지 않는다고 적혀 있으나, 이 묶음에서 목록 받기를 더했다. 받을 때는 `log.add` 와 `log.update` 를 plan 처럼 차례로 불러 쓴다. 그래서 칸의 검사, 한도, 줄바꿈 맞추기(3.2절)가 조작으로 만든 것과 같다. aiGuide 에도 이 내용을 한 문장으로 더했다.

- **내보내는 것.** 목록의 차례로 메모마다 `id`, `title`, `decided`, `why`, `code` 이고 빈 칸은 뺀다. 보낸 표시(`sent`)는 이 기록에서 AiAkiv 로 보낸 일이라 내보내지 않고, `notIncluded` 에 표시가 있는 메모의 수만 적는다. 범위는 전체, `records`(메모 id), 사람이 보낸 선택(`logs`)이다. 메모가 없으면 내보낼 것이 없다고 거절한다.
- **받는 것.** `title` 과 `decided`(둘 다 꼭 있어야 함), `why`, `code` 를 가진 목록이다. 넣는 방법은 `append`(목록 끝) 하나다. 들인 메모에는 보낸 표시가 없다. 이 기록에서 보낸 적이 없기 때문이다. 들인 메모를 AiAkiv 에 남기려면 2절의 3번부터 하던 대로 기록 글을 만들어 보낸다. 한 줄이어야 하는 제목에 줄바꿈이 있거나 한도를 넘은 항목은 `log.add` 의 거절 글 앞에 "Item <항목 id>:" 를 붙여 들이기 전체를 거절한다.
- **다시 들이기.** 같은 원본 화면에서 다시 들이면 앞서 만든 메모를 `log.update` 로 고치고 새로 만들지 않는다. 칸이 하나도 바뀌지 않으면 변경을 만들지 않고, 자리는 그대로 둔다. 칸이 바뀐 메모에 보낸 표시가 있었으면 `log.update` 가 하던 대로 "보낸 뒤 고침"(`changed: true`)이 되고, 요약이 그 수를 알린다. 데이터에 없는 칸(`why`, `code`)은 지우지 않는다. 비운 칸과 AI 가 `drop` 으로 뺀 칸을 데이터로는 가를 수 없어서, 적은 글을 지우지 않는 쪽을 골랐다.
- **빠르기.** 들이기의 상태(`stepper`)가 목록의 차례(`LISTS`)를 들고 변경을 얹을 때마다 함께 고친다. 그래서 `log.add` 가 메모마다 모든 record 를 다시 정렬하지 않는다. 코어가 넘긴 상태에는 이것이 없어 전처럼 정렬한다. 이것을 두기 전에는 1000 메모가 있는 기록에 1000 항목을 더 들이면 실행기의 한도(2초)를 넘었고, 빈 기록에 1000 항목은 0.9초쯤이었다. 지금은 따로 돌려 둘 다 0.1초쯤이다.
- **확인.** `src/exchange.test.ts`(6개): 선언과 aiGuide, 내보내기의 차례와 범위(`records`, 선택), 보낸 표시의 수, 지운 메모만 고른 범위와 빈 선택의 거절, 다른 과정 기록으로 넘기기와 다시 들이기(보낸 메모가 "보낸 뒤 고침" 이 되는 것, 데이터에서 뺀 칸과 옮긴 자리가 남는 것), 다른 화면의 목록을 `map` 으로 받기와 `decided` 가 없을 때 코어의 거절, 줄바꿈 제목과 긴 제목과 빈 칸의 거절, 들이기의 변경과 같은 조작을 하나씩 `plan` 에 보낸 변경이 같은 것(순서 값을 모두 다시 매기는 때 포함), 실행기의 기본 한도 안에서 1000 항목을 들이고 `validate` 를 통과하는 것과 1000 메모가 있는 기록에 1000 항목을 더 들이거나 모두 고치는 것(목록의 차례를 고치지 않으면 실패한다).

### 3.6 AI 가 보인 곳 (2026-12-07, show_on_screen 첫 단계)

AI 가 `show_on_screen` 으로 메모를 보이면 화면이 그 메모를 AI 강조색으로 칠한다(`draft_ai_show_on_screen.md`, 플러그인 시스템 6.2절 5번). 화면은 `ready` 에 `supports: ["show"]` 를 싣는다.

- **칠하는 것.** 메모 카드의 테두리와 바탕을 칠한다. 색은 화면의 CSS 값(`--ai-show`, 밝은 화면은 `#c2255c`, 어두운 화면은 `#f06595`)이고 사람의 고른 것과 다른 색이다. 사람의 고른 것은 건드리지 않아 고른 것을 AI 에게 알리는 일(`setPick`)도 다시 하지 않는다. 고른 메모를 AI 가 보이면 테두리는 고른 것의 색이고 바탕은 AI 강조색이다.
- **보이게 하기.** 칠한 메모 가운데 목록에서 맨 위의 것으로 한 번 스크롤한다. 목록이라 확대가 없어 `zoom` 은 쓰지 않는다.
- **지우는 때.** 사람이 화면에서 칠하지 않은 곳을 누르면 지운다. 칠한 메모 안을 누르는 것은 그대로 둔다. 띠를 닫으면 오는 `show-clear` 와 다음 `show` 도 지운다. 사람이 눌러 지웠을 때는 화면이 호스트에 `{ event: "show-clear", id }` 를 보내 띠도 함께 닫힌다. 위쪽의 AiAkiv 막대와 말을 적는 칸은 화면(`stage`) 밖이라 눌러도 지우지 않는다.
- **아직 모르는 메모.** 화면이 아직 읽지 않은 메모면 다음 변경을 읽은 뒤에 칠하고 스크롤한다.
- **공통 글.** 메시지 읽기는 `@aic/plugin-sdk/show` 의 글을 `build.mjs` 가 화면 파일에 넣는다. 그래서 이 플러그인의 `build.mjs` 가 논리를 묶은 뒤 그 글도 넣게 되었다.
- **확인.** `src/screen.test.ts` 의 첫 시험(`ready` 의 `supports`)과 보인 곳의 시험 하나: 칠하기와 목록 차례의 맨 위로 한 번만 스크롤하는 것, 사람의 고른 것과 작업이 그대로인 것, 같은 id 를 무시하는 것, 칠한 메모 안을 누를 때와 다른 메모나 빈 곳을 누를 때, `show-clear`, 아직 모르는 메모.

## 4. 코어: 사람이 고르는 연결 설정

AiAkiv 는 저장 위치를 사람만 바꾸게 한다. AI 가 프롬프트 인젝션으로 저장 위치를 옮기지 못하게 하기 위해서다. 지금의 `options` 는 AI 가 보낼 때마다 정하므로 이 원칙과 맞지 않는다. 그래서 제조사가 `options` 의 칸 일부를 "사람이 고르는 설정" 으로 표시하게 하고, 그 값은 코어가 사람의 화면에서만 받는다. AiAkiv 만을 위한 기능이 아니고 모든 제조사가 쓴다. 032 와 link-tools.md 에 한 절씩 더한다.

### 4.1 제조사가 밝히는 방법

`aic_describe` 의 `options` 스키마 안에서, 맨 위 `properties` 의 칸에 `x-aic-chosenBy: "person"` 을 붙인다.

```json
"options": {
  "type": "object",
  "properties": {
    "project": {
      "type": "string",
      "enum": ["p-3f9a1c", "p-77b02e"],
      "x-aic-chosenBy": "person",
      "x-aic-labels": { "p-3f9a1c": "AiCommunicator", "p-77b02e": "contents:novel:scratch" },
      "description": "Where saves go. Unset means the account's Main project."
    },
    "summary": { "type": "string", "maxLength": 300 }
  }
}
```

- 첫 버전은 `type: "string"` 과 `enum` 이 있는 칸만 사람이 고르는 설정이 된다. 그 밖의 칸에 표시가 붙으면 화면에서 고르게 하지 않고 서버에 보내지도 않는다. 그래도 AI 가 그 칸을 넣으면 거절한다. 제조사가 사람만 고르게 하려고 붙인 표시이므로 모양이 틀렸다고 AI 의 칸으로 돌리지 않는다. 사람의 화면과 AI 의 읽기에 그 까닭이 보이고 점검 도구는 실패로 적는다(rawdev 2026-11-18, 032 32.1절).
- `enum` 값은 선택 키 모양(`^[A-Za-z0-9_-]{1,64}$`)이어야 한다. 사람에게 보일 이름은 `x-aic-labels` 에 둔다. 이름은 바깥 글이므로 화면에 글자로만 보이고 200자에서 자른다.
- 사람이 고르는 칸은 `required` 에 넣지 않는다. 고르지 않은 상태가 늘 있을 수 있기 때문이다. 넣으면 모양이 틀린 표시와 같이 다룬다. 고르지 않았을 때 무엇을 하는지는 제조사가 `description` 과 `guide` 에 밝힌다.

### 4.2 코어가 하는 일

- **화면.** 외부 연결 기본 화면에 사람이 고르는 칸마다 목록 상자를 보인다. 첫 항목은 "고르지 않음" 이다. 사람이 고르면 그 인스턴스에 저장한다. AI 참여자의 화면 읽기와 도구에는 바꾸는 방법이 없다.
- **저장.** 고른 값은 외부 연결 인스턴스의 내용에 `chosen: { "<칸 이름>": "<값>" }` 으로 둔다. 사람의 변경으로 history 에 남는다. 연결의 지문에는 넣지 않는다. 값을 바꿔도 `connection_changed` 가 아니고 설명을 다시 읽지 않는다.
- **보낼 때.** `send_artifact` 와 `update_representation` 에서 코어가 고른 값을 `options` 에 넣는다. AI 가 낸 `options` 에 사람이 고르는 칸이 있으면 실행 기록 없이 `INVALID_INPUT`, 이유 `person_option` 으로 거절한다. 고르지 않은 칸은 보내지 않는다.
- **값이 목록에서 빠졌을 때.** 설명을 다시 읽어 고른 값이 `enum` 에 없으면 보내지 않고 `INVALID_STATE`, 이유 `person_option_stale` 로 끝낸다. 화면은 "고른 값이 제조사 목록에 없다. 다시 골라야 한다" 를 보인다. 조용히 "고르지 않음" 으로 보내지 않는다. 그러면 저장 위치가 사람 모르게 바뀌기 때문이다.
- **AI 가 읽는 것.** `read_link` 와 `describe_document` 의 외부 연결 요약에 칸 이름과 고른 값(선택 키), 고르지 않았으면 그 사실을 적는다. 사람이 값을 바꾸면 다음 읽기에서 AI 가 안다.
- **비용 확인과의 관계.** 고른 값은 설명 번호(032 31.10절 1번)와 따로다. 사람이 값을 바꾼 뒤에도 같은 설명 번호로 보낼 수 있다. 사람이 직접 고른 것이므로 다시 확인받지 않는다.
- **데이터 버전.** `aic.link` 인스턴스 내용에 칸이 하나 늘어나므로 `aic.link` 의 버전 올리기와 033 의 규칙을 따른다. 정확한 버전은 구현할 때 정한다.
- **점검 도구.** `check:link` 는 표시가 붙은 칸이 4.1절의 모양인지, 그 칸을 `options` 에 넣어 보냈을 때 서버가 받는지 본다.

## 5. AiAkiv 서버의 도구 넷

AiAkiv 저장소에서 만든다. 아래는 AIC 쪽에서 본 약속이고 AiAkiv 의 내부 구조는 그쪽 설계가 정한다.

### 5.1 주소

- aic 도구는 AiAkiv 의 기억 도구와 다른 주소에 둔다(예: `https://mcp.aiakiv.com/aic`). 그 주소에는 도구 넷만 있다. 보통의 AI 대화창이 AiAkiv 에 붙을 때 aic 도구가 보이면 AI 가 그 도구를 직접 부를 수 있어 AIC 의 비용 확인과 사람의 동의를 거치지 않기 때문이다.
- 인증은 지금의 MCP 주소와 같은 승인 서버와 같은 API 키를 쓴다. resource metadata 는 그 주소에 맞게 내고, OAuth resource 는 `<base>/aic` 다(AIC 가 쓰는 MCP SDK 가 resource 와 연결 주소가 맞는지 검사하기 때문). 운영에서는 승인 서버(WorkOS)에 이 resource 를 등록해야 OAuth 로 붙고, 등록 전에는 API 키 연결만 된다(AiAkiv 서버에서 확인, 2026-11-18).
- 연결 정의의 예: `{ "aiakiv": { "transport": "http", "url": "https://mcp.aiakiv.com/aic", "messages": "aiakiv-messages.json" } }`. 주소에 `?project=` 를 붙이거나 프로젝트에 묶인 API 키를 쓴 연결은 프로젝트가 고정이다. 이때 서버는 `options` 에서 `project` 칸을 빼고 밝힌다.

### 5.2 표현과 조각

| AIC 의 말 | AiAkiv 에서 |
| --- | --- |
| 표현 | AIC 의 과정 기록 인스턴스 하나에서 보낸 기록의 묶음. AiAkiv 에서는 `prev_event_id` 로 이어진 기록(thread) 하나다. `externalId` 는 서버가 만든 `r-` 와 hex 다. |
| 저장 한 번 | `aic_send` 한 번, 또는 `apply` 가 비지 않은 `aic_update` 한 번이 AiAkiv 기록(event) 하나가 된다. 하루 저장 한도를 한 번 사용한다. 새 기록은 그 표현의 마지막 기록 뒤에 이어 붙인다. AiAkiv 에는 저장한 기록의 본문을 고치는 기능이 없기 때문이다(`update_memory`: "the stored content is never modified"). |
| 조각 | 꾸러미의 구간 하나(메모 하나). 조각 id 는 서버가 만든 `p-` 와 hex 로 키마다 그대로이고, 가장 나중에 그 키를 담은 기록을 가리킨다. `label` 은 구간 이름이다. `link` 는 싣지 않는다(AiAkiv 콘솔에 기록 하나를 여는 주소가 없다). 대응은 언제나 `whole` 이다. |
| 기록의 본문 | 구간마다 `## <label>` 과 글을 차례로 이은 것이다. 키와 조각 id 는 본문에 적지 않고 서버의 표에 둔다. |
| 기록의 요약 | AI 가 `options.summary` 에 적으면 그것을, 없으면 서버가 `title` 과 구간 이름으로 만든다. AiAkiv 의 요약 규칙과 길이를 따른다. |
| 버전 | 그 표현에 속한 기록들의 id 와 본문 해시로 만든 해시다. AiAkiv 에서 누가 기록을 숨기거나 뒤에 이어 붙이면 바뀐다. |
| 프로젝트 | 갱신은 언제나 첫 기록의 프로젝트에 이어 붙인다(기록 이음은 한 저장 위치 안에서만 된다). 사람이 그 사이 고른 `project` 를 바꾸면 새 보내기부터 쓰인다. |

### 5.3 도구마다

- **`aic_describe`.** `formats: ["aic-text/1"]`, `support: { update: true, observe: true, conditionalUpdate: true, remove: false, jobs: false, idempotentRequests: true }`, `costs: { send: "unknown", update: "unknown" }`, `limits` 는 AiAkiv 의 본문 한도에 맞춘다. `options` 는 4.1절의 `project`(사람이 고름, 그 계정에서 저장할 수 있는 프로젝트만)와 `summary`, `tags` 다. `guide` 는 2000자 안에서 영어로 "한 번 보내면 AiAkiv 기록 하나가 되고 하루 한도를 사용한다, 지운 메모는 AiAkiv 에서 지우지 않는다" 를 적는다.
- **`aic_send`.** 새 표현을 만들고 첫 기록을 저장한다. 같은 `requestId` 는 24시간 동안 같은 결과를 돌려준다(link-tools.md 2절).
- **`aic_update`.**
  - `apply` 의 키를 새 키와 이미 보낸 키 모두 새 기록 하나에 담아 그 표현의 마지막 기록 뒤에 이어 붙인다. AiAkiv 는 기록 본문을 고치지 않으므로 이미 보낸 키를 고쳐도 새 기록이 되고 하루 한도를 한 번 사용한다. 앞 기록은 이력으로 남는다(AiAkiv 서버 구현, 2026-11-18).
  - `expectedVersion` 이 지금 버전과 다르면 아무것도 하지 않고 `conflict` 와 그 사이의 보고를 돌려준다. 확인과 쓰기는 서버 안에서 한 번에 한다.
  - `remove` 는 `support.remove: false` 이므로 `UNSUPPORTED` 로 거절한다. 과정 기록은 지우지 않는다. 지우려면 사람이 AiAkiv 에서 숨긴다.
  - 여러 기록을 고치다 일부만 되면 `partial` 과 키마다의 결과를 돌려준다.
- **`aic_observe`.** 서버가 마지막으로 쓴 본문과 지금 기록을 견준다. AiAkiv 에서 본문을 고칠 수 없으므로 `edited` 는 생기지 않는다. 기록이 숨겨졌으면 `removed`, 누가 그 표현의 기록 뒤에 `prev_event_id` 로 새 기록을 이었으면 `created`(대응 없는 조각)로 보고한다. `source` 는 AiAkiv 가 아는 만큼 적고 모르면 `unknown` 이다. 보고 id 는 조각 id 와 바뀐 뒤 본문 해시로 만든다.

### 5.4 오류와 메시지 표

AiAkiv 는 메시지 표 파일(`aic-link-messages/1`, 032 31.3절)을 내놓고, 사람이 연결 정의의 `messages` 칸에 등록한다. 서버의 자유 글 `message` 는 AI 에게 가지 않으므로 AI 에게 알릴 까닭은 모두 표의 id 로 보낸다.

| 경우 | 오류 | 메시지 id(예) |
| --- | --- | --- |
| 하루 저장 한도에 닿음 | `RATE_LIMITED`, `retryAfter` 는 한도가 다시 열리기까지의 초 | `daily_limit`: "Daily save limit reached. Saves resume on {date}." |
| 요금제 때문에 그 메모리가 새 저장을 받지 않음 | `PAYMENT_REQUIRED`, `payment.reason: "plan_unsupported"`, `url` 은 AiAkiv 의 결제 화면 | `memory_closed` |
| 메모리의 전체 한도에 닿음 | `PAYMENT_REQUIRED`, `plan_unsupported` | `memory_full` |
| 본문이 한도를 넘음 | `TOO_LARGE` | `too_long` |
| 사람이 고른 프로젝트가 없어졌거나 저장할 수 없음 | `INVALID_REQUEST` | `project_unavailable` |
| 저장은 되었고 남은 한도가 적음 | 성공 응답의 `messageId` | `quota_low`: "Only {count} saves remain today." |

- 메시지 글은 영어, 200자까지, 주소를 넣지 않는다(032 31.3절의 검사). 결제 화면 주소는 `payment.url` 로만 보내고 AIC 가 사람의 화면에만 보인다.
- AiAkiv 의 한도 글은 지금 기억 도구의 응답(`quota` 칸)과 같은 사실을 같은 때에 알린다.

## 6. 만드는 순서

1. 코어: 사람이 고르는 연결 설정(4절). 032 와 link-tools.md 의 절, 시험(표시가 있는 칸의 화면과 저장, AI 의 `person_option` 거절, `person_option_stale`, 보낼 때 넣기, 지문에 들지 않음), `check:link` 항목.
2. AIC 플러그인 `aic.process-log`(3절). 플러그인 시험과 화면 확인.
3. AiAkiv 서버의 도구 넷과 메시지 표(5절). AiAkiv 저장소에서 한다.
4. `check:link` 로 AiAkiv 를 점검하고, F 단계 손 실험을 한다(실제 작업 하나에서 메모 셋을 남기고, AiAkiv 에서 하나를 숨긴 뒤 관찰로 보고 받기, 프로젝트 고르기와 바꾸기).

1번과 2번은 서로 기다리지 않는다. 3번은 1번의 표시 모양이 정해진 뒤 시작한다.

## 7. 정하지 않은 것

AiAkiv 기록 고치기와 하루 한도, 주소 이름(`/aic`)은 AiAkiv 서버 구현(2026-11-18)에서 정해져 5절에 반영했다.

- 과정 기록 인스턴스와 AiAkiv 연결 인스턴스 사이를 옮기는 동의가 여러 번 드는 것(1절)은 커서를 켠 코어에서 AI 가 동의 없이 옮기게 되어(032 33절 11번, 2026-11-25) 풀렸다. 커서를 끈 코어에서는 남아 있다.
- 기록에 붙는 AiAkiv 의 tag 와 entity 를 AI 가 정하게 할지(`options.tags`), 서버가 정할지.
