# 커서: 지금 누가 고치는가

커서는 작업마다 지금 개념을 고치는 쪽이 누구인지를 하나로 정하는 장치다. 쥔 쪽은 사람 한 명, AI 대화 하나, 또는 아무도 아닌 빈 상태다. 커서를 쥔 쪽이 고치는 동안 다른 쪽은 화면이 읽기만 되고, 쓰려 하면 거절되면서 쥔 쪽에게 요청이 간다. 사람이 화면에서 하는 일을 AI 가 하나하나 알 필요는 없고, 커서가 넘어갈 때 한 번 맞춘다. 커서를 쓰는 쪽은 셋이다. 호스트 화면의 사람은 위쪽의 [고치기] 로 쥐고 [완료] 로 돌려주며, AI 가 쥔 커서는 띠의 [강제로 가져오기] 로 가져온다. AI 는 MCP 도구로 고치면서 커서를 쥐고 `done` 으로 돌려준다. 코어는 커서의 상태를 메모리에 두고 커서가 필요한 쓰기를 막거나 넘긴다. 플러그인은 커서를 직접 다루지 않고, 호스트가 주는 `capabilities().edit` 로 읽기만 하는 상태를 안다.

2026-12-01 부터 AI 는 참여자가 아니라 AI 대화(MCP 연결) 단위로 커서를 쥔다. 2026-12-06 부터 사람도 참여자(접속 구분자)마다 커서를 쥐고, 커서는 비어서 시작하며, 이 컴퓨터의 사람이 원격 사람과 AI 를 참여자로 더할 수 있다(032 47절). 이 문서는 그것까지 포함한 지금의 동작을 적는다. 옮기기 자체는 [instances-and-switching.md](instances-and-switching.md), 화면의 띠와 기다림 상자는 [host-screen.md](host-screen.md) 에도 있다.

## 1. 왜 커서를 두었나

- 처음에는 사람과 AI 가 각자의 history 에서 고치고, 사람이 다른 화면으로 옮길 때마다 AI 의 확인을 기다렸다. 사람이 누른 옮기기가 SQLite 에서 8초, 원격 DB 에서 16초 걸렸고 그 대부분이 AI 를 깨워 답을 받는 시간이었다. 같은 문제를 여러 번 다뤘기 때문에 rawdev 가 2026-11-22 에 "누가 고치는지는 커서로 정한다" 고 정했다.
- 커서는 데이터를 지키는 장치가 아니라 차례를 정하는 장치다. 요청마다의 기준 revision 검사(`STALE_BASE`)와 부딪힘(`CONFLICT`) 규칙은 커서와 따로 그대로 남아 있다.
- 한 작업에서는 한쪽만 고친다. 여러 사람과 AI 가 한 작업을 동시에 고치는 일은 하지 않는다. AIC 는 사람과 AI 가 같은 화면을 보며 이야기하는 도구라, 한쪽이 고치는 동안 다른 쪽이 그 변화를 보고 있어야 하기 때문이다(032 47절 1번).

## 2. 상태

1. **무엇을 두나.** 작업마다 커서를 쥔 쪽, 쥔 때, 쥔 쪽에게 온 요청을 둔다. 쥔 쪽은 사람 한 명(참여자), AI 대화 하나(참여자와 MCP 세션 번호), 또는 빈 상태다. 처음은 빈 상태다. 한 사람이 화면을 여럿 열어도 한 사람이다.
2. **메모리에만 둔다.** 커서는 지금 상태일 뿐 기록이 아니므로 AI 의 활동처럼 코어의 메모리에만 두고 저장하지 않는다. 코어를 다시 켜면 모든 작업의 커서가 빈 상태에서 시작한다(rawdev 2026-12-01 "aic를 시작할때 커서초기화도 넣어줘", AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83). 코어를 여러 프로세스로 돌리면 프로세스마다 따로이지만, 코어는 언제나 하나로 쓴다(rawdev 2026-12-01 "코어는 무조건 하나야", AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975).
3. **보이는 모양(`CursorView`).** 화면과 응답이 읽는 모양이다.

   | 칸 | 뜻 |
   | --- | --- |
   | `holder` | `"human"`, `"ai"`, 또는 빈 상태의 `null` |
   | `participant` | 쥔 참여자 id(사람과 AI 모두). 빈 상태면 null |
   | `since` | 지금 쥔 쪽이 쥔 때. 한 번도 넘어간 적이 없으면 null |
   | `name` | 쥔 사람의 보이는 이름. 사람이 쥐었을 때만 |
   | `requests` | 쥔 쪽에게 온 요청(`CursorRequestView`: `id`, `participant`, `kind`, `name`, AI 면 `label`, `at`). 온 차례다. 쥔 사람 자신이나 쥔 AI 대화 자신이 읽을 때만 |
   | `requested` | 읽는 쪽이 보내 놓고 답을 기다리는 요청(`id`, `at`). 요청한 쪽이 읽을 때만 |
   | `app` | 쥔 대화의 앱 이름(MCP `initialize` 의 `clientInfo.name`). AI 에게 있고 MCP 연결일 때만 |
   | `label` | 보이는 이름 `<앱 이름> (conversation <n>)`. MCP 연결일 때만 |
   | `ip` | 쥔 대화의 IP. 이 컴퓨터(loopback)가 아닐 때만 |

4. **어디서 읽나.** 호스트는 `GET /api/documents/:id/instances` 의 `cursor` 와 `presence` 칸으로 읽는다. 쥔 쪽이 바뀌거나 요청이 바뀌면 작업의 알림(SSE)에 종류 `cursor` 가 오고(id 는 쥔 쪽의 종류이고 빈 상태면 `empty`), 붙어 있는 참여자가 바뀌면 종류 `presence` 가 온다(11절). AI 에게는 `describe_document` 의 `cursor` 와 `presence`, 커서 때문에 거절된 응답의 `cursor` 와 `cursorRequest` 칸, 쥔 대화의 다음 응답의 `cursorRequests` 칸으로 간다.

## 3. 켜고 끄기

1. `aic start` 와 소스의 `main.ts` 가 부르는 `startCore` 는 커서를 켠다. 환경 변수 `AIC_CURSOR=off` 로 켜면 끈다.
2. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은 꺼진 채다. 기존 시험 수백 개가 AI 와 사람이 번갈아 고치는 모양이라서 엔진의 기본값을 끔으로 두었다.
3. 꺼져 있으면 아무 쓰기도 막지 않고, 커서는 늘 `{ holder: "human", participant: null, since: null }` 로 보인다. 화면은 이 모양이면 [고치기] 버튼과 붙어 있는 참여자 표시를 보이지 않는다. 화면의 커서 버튼 요청은 아무것도 바꾸지 않는다(`changed: false`). AI 의 `propose_switch` 는 예전처럼 사람의 동의를 기다린다. AI 가 고치는 중임을 사람에게 알릴 방법이 없기 때문이다.

## 4. 커서가 필요한 쓰기

개념을 바꾸는 쓰기만 커서가 필요하다.

| 커서가 필요하다 | 커서와 상관없다 |
| --- | --- |
| `apply_operation` 의 플러그인 조작(화면에서 사람이 고치는 것 포함. AI 가 `instance` 로 편집 인스턴스가 아닌 화면을 고쳐도 같다, rawdev 2026-12-11) | 메모와 작업 의도(`core.memo.*`, `core.intent.set` 만 든 `apply_operation`) |
| `restore`(되돌리기) | 읽기 모두(`read_concept`, `read_changes`, `read_link` 의 `refresh` 포함) |
| 옮기기(AI 의 `propose_switch`, 사람이 화면에서 고른 옮기기) | 생성(`begin_generation`, `finish_generation`) |
| 외부 연결의 갱신과 관찰(`update_representation`, `observe_representation`. 갱신의 `dry_run` 은 빼고) | 인스턴스 더하기, 이름 바꾸기 |
| 사람의 되돌리기와 다시 하기(화면의 Ctrl+Z, Ctrl+Shift+Z) | 열린 옮기기 제안에 대한 답(`answer_switch`, 띠의 [옮기기], [그대로 두기], [그만 기다리기], [취소]) |
| | 보고 처리(`settle_reports`), 작업 파일 더하기(`add_file`), 출력 파일 저장(`save_output`, 화면의 저장 버튼 포함) |
| | 화면 지우기와 되살리기(사람과 AI 가 한다. AI 는 `remove_instance`, `restore_instance`, rawdev 2026-12-12), 화면 그룹과 보관 작업으로 옮기기(사람만 한다) |
| | 사람 화면이 중개기에서 받은 결과를 적는 쓰기(`relay` 표시가 붙은 `apply_operation`. 그 화면이 10분 안에 그 중개기를 불러 성공했을 때만, 5절) |

- 조작이 섞인 `apply_operation` 은 플러그인 조작이 하나라도 있으면 커서가 필요하다. `relay` 표시는 요청 하나에 하나라서, 표시가 붙은 요청의 조작은 모두 중개기 결과의 쓰기로 본다.
- 외부 연결의 보내기(`send_artifact`)는 설계(032 33절 2번)와 GUIDE 에 커서가 필요한 쓰기로 적혀 있다. 그러나 지금 코드(`Links.send` 는 `editingLink` 로 편집 인스턴스만 보고 `requireCursor` 를 부르지 않는다)는 첫 보내기에서 커서를 보지 않는다. 같은 요청 id 로 다시 보낼 때(`Links.again`)만 커서를 본다. 설계와 코드 가운데 어느 쪽이 맞는지 확인이 필요하다.
- 메모와 작업 의도를 빼 둔 것은 다른 쪽이 고치는 동안에도 사람이 생각을 적을 수 있게 하려는 것이다. 화면의 띠도 "메모는 지금도 쓸 수 있습니다" 라고 알린다.
- 호스트는 AI 나 다른 사람이 커서를 쥔 동안 사람이 화면에서 작업 파일을 더하는 것을 막는다("AI 가 작업하는 동안에는 파일을 더하지 않습니다", "<이름> 님이 고치는 동안에는 파일을 더하지 않습니다"). 코어의 규칙이 아니라 호스트 화면의 동작이다.

## 5. 코어가 쓰기를 보는 차례

커서가 필요한 쓰기가 오면 코어(`Engine.requireCursor` 와 `cursorGate`)는 그 요청의 저장 작업 안에서 아래 차례로 본다. 사람인지 AI 인지는 그 작업의 참여자 줄의 종류로 가린다.

1. 커서가 꺼져 있으면 그대로 지난다.
2. **사람의 요청, AI 가 쥔 때.** `INVALID_STATE`, 이유 `cursor_with_ai` 로 거절하고 그 AI 대화에 요청을 접수한다(7절).
3. **AI 의 요청, 다시 읽어야 하는 대화.** 사람이 [강제로 가져오기] 를 누른 뒤 이 대화가 아직 다시 읽지 않았으면 `cursor_taken` 으로 거절한다(9절). 요청은 접수하지 않는다.
4. **AI 의 요청, 다른 대화가 쥔 때.** 다른 AI 대화가 커서를 쥐고 있고 그 대화의 MCP 연결이 아직 코어에 열려 있으면 `cursor_with_other_ai` 로 거절한다(12절). 요청은 접수하지 않는다.
5. **다른 사람이 쥔 때.** 쥔 사람이 이 쪽의 앞 요청에 [지금은 안 됨] 을 눌렀으면 이번 한 번은 `cursor_request_declined` 로 거절하고 요청을 접수하지 않는다. 아니면 쥔 사람에게 요청을 접수하고, AI 는 `cursor_with_person`, 사람은 `cursor_with_other_person` 으로 거절한다(6절).
6. 어느 것도 아니면 이 쪽이 쥔다. 비어 있으면 쥐고, 이미 쥐고 있으면 바뀌는 것이 없다. 빈 커서는 AI 도 사람도 묻지 않고 바로 쥔다. 빈 커서를 AI 에게 주는 데 사람이 허락할 까닭이 없기 때문이다(032 47절 2번).

- 거절은 모두 아무것도 저장하지 않는다. 응답에 지금 편집 인스턴스(`editing`), 그 쪽에서 본 `cursor`, 요청을 접수했으면 그 요청(`cursorRequest`)을 담는다.
- 커서는 이 검사를 지나는 때에 넘어간다. 그래서 검사 뒤에 다른 까닭으로 거절된 요청도 빈 커서를 쥔다. 쓰는 쪽이 고쳐서 다시 보낼 것이기 때문이다. 사람도 AI 도 같다.
- 같은 요청 id 로 다시 보낸 요청은 이 검사 앞에서 저장한 원래 응답을 돌려준다.
- **중개기 결과의 쓰기(rawdev 2026-12-09).** 사람의 플러그인 화면이 `relay` 표시를 붙여 보낸 쓰기는 이 차례를 보지 않는다. 코어는 먼저 표시를 본다(사람 화면인지, manifest 에 그 이름의 중개기 항목이 있는지, `relayCauseOf`). 그리고 그 작업의 그 화면 인스턴스가 지난 10분(`RELAY_SEEN_MS`, 중개기 프로세스를 쉬게 두는 시간과 같다) 안에 그 항목의 연결을 불러 성공한 적이 있으면 커서 없이 저장하고 쥔 쪽을 바꾸지 않는다. 빈 커서는 빈 채로, AI 나 다른 사람이 쥔 커서는 그대로다. 기준 검사는 그대로 한다. 최근에 성공한 호출이 없으면 표시가 있어도 위의 차례를 그대로 따른다. 사람이 개념을 고친 것이 아니라 화면이 받아 온 바깥 데이터의 기록이기 때문이다. 예전에는 화면이 조회의 요청, 맡음, 실패를 조작으로 적을 때마다 빈 커서를 사람이 쥐어, 사람이 [완료] 를 누를 때까지 AI 가 고치지 못했다. 최근의 성공을 보는 것은 표시만으로 커서를 피하지 못하게 하려는 것이다. 표시를 다는 것은 사람 화면만이라 AI 의 표시는 커서를 보기 전에 `person_only` 로 거절된다([relay.md](relay.md) 2절 12번).

## 6. 사람이 쥔 커서와 요청

1. **사람이 쥐기.** 화면 위쪽의 [고치기] 를 누르거나, 커서가 비어 있을 때 화면에서 바로 고친다. 이 컴퓨터의 사람 한 명뿐이어도 같다.
2. **사람이 돌려주기.** 시간으로 돌려주지 않는다. 고치는 중에 고민하는 시간이 있기 때문이다(032 47절 5번). 세 경우에 빈 상태가 되거나 넘어간다.
   - [완료] 를 누른다. 커서가 빈 상태가 된다.
   - 요청에 [허락] 을 누른다. 커서가 요청한 쪽으로 넘어간다.
   - 그 사람의 화면(그 사람의 접속 구분자로 연 그 작업의 알림 연결)이 모두 닫히고 15초가 지나도 다시 열리지 않는다. 화면을 새로 고치는 동안 놓이지 않게 하려는 것이다. 시간은 환경 변수 `AIC_CURSOR_SCREEN_GRACE_MS`(밀리초)로 바꾸고 0 이면 화면이 닫혀도 돌려주지 않는다. 그 작업에 화면을 한 번도 연 적이 없는 사람(API 로만 쓰는 쪽)은 이 규칙으로 돌려주지 않는다. 요청한 사람의 화면이 모두 닫힌 뒤 [허락] 으로 그 사람에게 넘어온 커서도 같이 15초를 기다린다.
3. **다른 쪽이 쓰려 할 때.** AI 의 쓰기는 `cursor_with_person`, 다른 사람의 쓰기와 [고치기] 는 `cursor_with_other_person` 으로 거절하고 쥔 사람에게 요청을 접수한다. 쥔 사람의 커서는 누구도 강제로 가져오지 않는다. [강제로 가져오기] 도 `cursor_with_other_person` 으로 거절한다.
   - AI 에게 가는 글: `Tell your user now, in the chat, that you are waiting for <이름> to allow your edit (a request for the cursor was sent to <이름>'s screen). <이름> is editing this work on the screen and holds the cursor; this request changed nothing. Send again when it is allowed. If you end your turn, the watch of your conversation wakes you when it is allowed; then continue, or call done right away if nothing is left. Memos can be used even now`
   - 사람에게 알리라는 말이 맨 앞이다(rawdev 2026-12-10). 그 말이 요청 문장 뒤, watch 문장 앞에 있을 때 Codex 가 사람에게 알리지 않고 턴을 끝냈다. GUIDE 의 "Cursor and switching" 절에도 같은 규칙이 한 줄 있다.
   - **같은 대화가 다시 보낼 때(rawdev 2026-12-11).** 그 대화의 요청이 이미 쥔 사람에게 가 있는데 같은 대화가 다시 커서가 필요한 쓰기를 보내면, 이유는 그대로 `cursor_with_person` 이고 요청도 처음 것 하나 그대로지만 AI 에게 가는 글이 다르다(`Cursors.requestPending`). 글은 `Tell your user now, in the chat, that you are still waiting for <이름> to allow your edit, then end your turn. Your request for the cursor is already waiting on <이름>'s screen; this request changed nothing and sent nothing new. Do not send it again: sending again does not reach <이름> sooner. When it is allowed, the watch of your conversation wakes you; then continue, or call done right away if nothing is left. Memos can be used even now` 이다. 다시 보내도 요청은 하나라 사람에게 더 가는 것이 없는데, 허락을 기다리지 않고 되풀이해 보내는 AI 가 있었기 때문이다. 처음 글의 "Send again when it is allowed" 와 달리 다시 보내지 말고 사용자에게 알린 뒤 턴을 끝내라고 적는다.
   - 사람에게 가는 코어의 글: `<이름> is editing this work and holds the cursor. This request changed nothing. A request for the cursor was sent to <이름>; the cursor comes to you when <이름> allows it. Memos can be used even now`. 화면은 자기 글 "<이름> 님이 고치는 중입니다. <이름> 님에게 커서를 요청했고, 허락하면 커서가 옵니다. 메모는 지금도 쓸 수 있습니다" 를 보인다.
4. **요청.** 한 쪽(사람은 참여자, AI 는 대화)마다 하나다. 같은 쪽이 다시 시도해도 처음 요청을 그대로 둔다. 온 차례로 쥔 사람의 화면에 "<이름> 님이 커서를 요청합니다" 와 [허락] [지금은 안 됨] 이 뜬다. AI 대화의 요청은 그 대화의 보이는 이름으로 보인다. 시간 한도는 없다. 쥔 쪽이 바뀌면(돌려주기, 넘기기, 강제로 가져오기, 저절로 풀림) 그 작업의 요청은 모두 지운다.
5. **[허락].** 커서가 요청한 쪽으로 넘어간다. AI 면 그 대화가 쥐고, 그 대화의 다음 쓰기가 된다.
   - **받은 AI 대화를 깨운다(rawdev 2026-12-09).** `cursor_with_person` 으로 거절된 AI 는 턴을 끝냈을 수 있다. 그러면 허락을 모른 채 커서를 쥐고 있고, 5분이 지나 저절로 풀릴 때까지 아무도 고치지 못한다(8절 5번). 그래서 [허락] 으로 커서를 받은 대화를 그 대화의 watch 가 깨운다. 코어는 깨울 것을 메모리에 두고 대기 읽기(`/api/documents/:id/waiting` 과 `watch-waiting`)의 `cursor` 칸(`{ request, name, at }`)에 싣는다. 그 대화가 그 작업에 요청을 보내거나(어느 도구든) 쥔 쪽이 바뀌면 지운다.
   - 받는 대화만 깨운다. Codex 대화의 watcher 는 대화 번호(`thread`)가 커서를 받은 세션의 Codex 대화 번호와 같을 때만 받는다. 번호 없이 읽는 `aic watch`(Claude Code 같은 앱)는 받은 세션이 Codex 가 아니고, 그 AI 의 접속 구분자의 열린 MCP 세션 가운데 Codex 가 아닌 것이 그 하나뿐일 때만 받고 한 번 가져간다. 어느 watch 의 대화인지 가르지 못하면(Codex 가 아닌 대화가 둘 이상, 대화 번호를 모르는 Codex 대화, MCP 가 아닌 AI 의 접속 구분자) 아무도 깨우지 않는다. 그때는 예전처럼 그 대화의 다음 요청이나 5분의 저절로 풀림을 기다린다.
   - 깨우는 글(`aic watch`): `<이름> allowed your request for the cursor on work <작업>, so you now hold the cursor. Continue the change you were asked to make. If nothing is left to do, call any tool of this work with done: true right away so the person can edit. Then <다시 켜라는 글>`. Codex 에 넣는 글도 같은 뜻이다. 5분 규칙은 그대로다.
   - **새 MCP 세션으로 깨어난 Codex(rawdev 2026-12-11).** 깨운 Codex 는 새 MCP 세션으로 붙을 수 있다. 예전에는 코어가 새 세션을 다른 대화로 보아 [허락] 으로 옛 세션에 간 커서를 새 세션이 쓰지 못했다. 이제 코어가 같은 Codex 대화 번호를 알면 옛 세션의 커서와 깨우기를 새 세션이 이어받고, 깨우기는 새 세션이 그 작업에 요청을 보낼 때 지운다(12.8절).
6. **[지금은 안 됨].** 요청을 지운다. 요청한 쪽의 다음 시도 한 번은 `cursor_request_declined` 로 거절되고(`<이름> declined the request for the cursor. This request changed nothing. Trying again sends a new request. Memos can be used even now`, AI 에게 가는 글은 `Tell your user now, in the chat, that <이름> declined your request for the cursor.` 로 시작한다), 그 뒤의 시도는 새 요청이 된다.
7. **요청한 사람.** 화면의 띠가 "<이름> 님의 허락을 기다립니다" 와 [요청 취소] 가 된다. [요청 취소] 는 자기 요청을 거둔다.

## 7. AI 가 쥔 커서와 요청

1. **AI 가 쥐기.** AI 가 커서가 필요한 쓰기를 보내면, 커서가 비어 있을 때 그 AI 대화가 쥔다. 사람이 쥐고 있으면 6절 3번처럼 요청이 된다.
2. **사람이 쓰려 할 때.** 커서가 AI 에게 있는 동안 사람의 커서가 필요한 쓰기와 [고치기] 는 `cursor_with_ai` 로 거절되고, 그 AI 대화에 요청이 접수된다. 코어의 글은 `The AI is working. <label> is editing. The cursor comes back when it finishes. A request for the cursor was sent to the AI; it sees the request in its next response and gives the cursor back with done. To not wait, press [Force take back]. To stop the work, stop the AI in the AI chat. Memos can be used even now` 이다(이름이 없으면 둘째 문장이 빠진다). 호스트는 자기 글 "<label> 작업 중입니다. AI 에게 커서를 요청했고, AI 가 끝내면 커서가 비어 고칠 수 있습니다. 기다리지 않으려면 [강제로 가져오기] 를 누르고, 작업을 중지하려면 그 AI 대화창에서 AI 를 중지시킵니다. 메모는 지금도 쓸 수 있습니다" 를 보인다. 되돌리기 버튼이 거절되면 "작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [강제로 가져오기] 를 누르세요" 다.
3. **AI 에게 요청을 싣기.** 접수한 요청은 그 대화의 다음 응답(작업을 받는 어느 도구든)에 한 번 실린다. 응답의 `cursorRequests` 칸(`document`, `participant`, `name`, `at`, `text` 의 목록)과 글 한 줄 `<이름> asked for the cursor on work <작업 id>. Finish what you are doing and call done, or ask your user.` 이다. 그 대화가 그 응답에서 `done` 을 적었으면 커서를 이미 돌려주어 요청도 지워졌으므로 싣지 않는다. 한 번 실은 요청은 다시 싣지 않지만, 기다리는 동안 그 대화의 `describe_document` 의 `cursor.requests` 에는 남는다.
4. **수락은 `done` 이다.** AI 는 버튼을 누를 수 없으므로 하던 일을 마무리하고 `done` 을 부르는 것이 수락이다. 커서는 빈 상태가 되고, 요청한 사람은 [고치기] 나 바로 고치기로 쥔다. 사람이 대화창에서 반납하라고 말해도 AI 가 `done` 을 부른다.
5. **AI 를 멈추는 방법을 따로 알린다.** AIC 는 AI 의 턴을 멈추지 못하고, [강제로 가져오기] 는 AI 의 다음 쓰기를 거절할 뿐이다. 그래서 화면은 작업을 멈추려면 AI 대화창에서 AI 를 중지시키라고 적는다(rawdev 2026-11-25).

## 8. 돌려주기(`done`)와 저절로 돌려주기

1. 작업을 받는 MCP 도구(`document` 칸이 있는 도구)마다 선택 칸 `done` 이 있다. 따로 도구를 두지 않은 것은 AI 가 한 번 더 부르면 그만큼 느려지기 때문이다(`doing` 과 같은 까닭).
2. AI 는 그 턴의 개념 고침이 끝나는 요청에 `done: true` 를 적는다. 요청이 거절되지 않았으면(응답이 오류가 아니고 `ok: false` 가 아니면) 그 요청을 처리한 뒤 커서가 빈 상태가 된다. 거절된 요청은 AI 가 다시 보낼 것이므로 돌려주지 않는다.
3. 읽기 도구에 적어도 된다. GUIDE 는 마지막 고침에 적지 못했으면 아무 도구나 한 번 `done: true` 로 부르라고(`read_changes` 도 된다), 사람의 답을 기다리려고 턴을 끝낼 때도 돌려주라고 적는다.
4. 커서를 쥔 대화가 적을 때만 돌려준다. 같은 AI 참여자의 다른 대화가 쥔 커서는 그대로다. 쥐고 있지 않으면 아무 일도 없다.
5. AI 는 `done` 을 잊을 수 있다. 커서를 쥔 대화의 요청(어느 작업 도구든)이 5분 동안 없으면 커서가 저절로 빈 상태가 된다. 쥔 대화가 작업 도구를 부를 때마다 5분을 처음부터 다시 잰다. 시간은 환경 변수 `AIC_CURSOR_IDLE_MS`(밀리초)로 바꾸고, 0 이면 저절로 돌려주지 않는다. 사람이 가져간 것이 아니므로 AI 가 일을 이으면 다시 읽지 않고도 다시 쥔다. 이 타이머와 6절 2번의 15초 타이머는 코어 프로세스를 붙잡지 않는다.

## 9. [강제로 가져오기]

1. AI 가 쥔 커서만 가져온다. 그 작업의 사람 참여자 누구나(원격 사람도) 띠의 [강제로 가져오기] 를 누를 수 있다. AI 작업은 사람이 언제든 멈출 수 있어야 하기 때문이다. 화면은 먼저 확인 창("AI 에게서 커서를 강제로 가져옵니다", 줄 둘: AI 는 하던 일을 멈추고 다시 읽은 뒤에야 다시 쓴다, 누가 가져왔는지 코어의 기록과 AI 에게 가는 글에 남는다)을 띄우고, [강제로 가져오기] 를 누를 때만 보낸다.
2. 호스트 API 는 `POST /api/documents/:id/cursor`, 본문 `{ action: "take" }` 이다. 저장하지 않는 상태라 기준 revision 을 받지 않는다. AI 의 접속 구분자로 보내면 `PERMISSION_DENIED`("The person takes the cursor on the screen. The AI gives it back by writing done on its last request")다. 응답은 `{ ok: true, cursor, taken }` 이고, 비어 있거나 이미 자기가 쥐었으면 `taken` 이 false 다. 다른 사람이 쥐었으면 `cursor_with_other_person`(`... A cursor held by a person is not taken back by force. Press [Edit] to send a request`)으로 거절한다.
3. 가져온 사람이 커서를 쥔다. 다 고치면 [완료] 로 돌려준다.
4. **누가 가져왔는지.** 코어의 기록(`aic start` 의 출력)에 한 줄 `Cursor: <이름> (<참여자 id>) pressed Force take back on work <작업 id>; <label> had the cursor` 를 남기고, 그 AI 의 `cursor_taken` 거절 글에 `(<이름> pressed Force take back)` 를 넣는다. 작업 기록(revision)에는 남기지 않는다. 커서는 저장하지 않는 상태이기 때문이다(2절 2번).
5. 가져오면 쥐고 있던 대화와, 코어를 켠 뒤 그 작업에 요청을 보낸 모든 AI 대화가 다시 읽기 전까지 커서가 필요한 쓰기를 하지 못한다(`cursor_taken`). 쥐고 있던 대화 하나만 막으면 다른 대화가 바로 커서를 가져가기 때문이다. 그 대화가 `read_changes` 나 `read_concept` 로 다시 읽으면 풀린다. 다시 읽는 대화의 것만 푼다. 이 표시가 없으면 하던 일을 잇는 AI 의 다음 요청이 커서를 다시 가져간다.
6. `cursor_taken` 의 글은 `The person took the cursor (<이름> pressed Force take back). This request changed nothing. Stop what you were doing, read what the person changed with read_changes, then tell the person how far you got. Send again only when the person tells you to continue` 이다. GUIDE 도 같은 말을 적는다.
7. 사람이 아무 때나 묻지 않고 AI 의 커서를 가져오는 방법은 두지 않았다. AI 가 여러 대 붙으면 그 AI 가 하던 일을 중간에 끊기 때문이다(032 47절 6-1번). 지금까지의 [가져오기] 가 확인 창을 거치는 [강제로 가져오기] 로 바뀌었다.

## 10. 화면의 커서 버튼(호스트 API)

`POST /api/documents/:id/cursor` 의 `action` 이다. 그 작업의 사람 참여자만 보낸다(AI 의 접속 구분자는 `PERMISSION_DENIED`). 저장하지 않는 상태라 기준 revision 을 받지 않는다. 응답은 `{ ok: true, cursor, changed }` 이고 `changed` 는 무엇이 바뀌었는지다.

| action | 버튼 | 하는 일 |
| --- | --- | --- |
| `take` | [강제로 가져오기] | 9절 |
| `edit` | [고치기] | 비어 있으면 쥔다. 다른 쪽이 쥐고 있으면 가져오지 않고, 쓰기와 같이 거절하며 요청을 접수한다(5절의 차례) |
| `done` | [완료] | 자기가 쥐고 있으면 빈 상태로 돌린다 |
| `allow` | [허락] | 쥔 사람이 `request`(요청 id)의 요청을 수락한다. 요청한 쪽이 쥔다 |
| `decline` | [지금은 안 됨] | 쥔 사람이 `request` 의 요청을 거절한다 |
| `cancel` | [요청 취소] | 자기가 보낸 요청을 거둔다 |

- `allow` 와 `decline` 의 요청이 없으면(이미 거두었거나 쥔 쪽이 바뀜) `cursor_request_unknown` 으로 거절한다. 화면은 "그 요청이 이미 없습니다. 화면을 다시 읽습니다" 를 보인다.
- 그 밖의 `action` 은 `INVALID_INPUT`("action is take, edit, done, allow, decline or cancel")이다.

## 11. 붙어 있는 참여자

1. **사람.** 그 사람의 접속 구분자로 그 작업의 알림(SSE)을 받는 화면이 하나 이상 있으면 붙어 있다. 화면이 몇 개인지는 보지 않는다(`cursor/presence.ts` 의 `Presence`).
2. **AI.** 코어를 켠 뒤 그 작업에 요청을 보냈고 MCP 연결이 열려 있는 대화 하나가 한 줄이다. MCP 가 아닌 AI 의 접속 구분자의 요청은 연결이 없으므로 넣지 않는다. 같은 Codex 대화가 새 세션으로 다시 붙었으면 옛 세션과 새 세션이 한 줄이다(12.8절).
   - **오래 요청이 없는 대화는 빠진다(rawdev 2026-12-11).** 그 작업에 5분 동안 요청이 없는 AI 대화는 이 목록에서 빠진다. 대화창이 MCP 세션을 닫지(DELETE) 않고 프로세스를 끝내면 코어는 대화가 끝난 것을 모르고, 그런 대화가 위쪽 줄에 쌓였기 때문이다. 그 대화가 다시 요청하면 다시 나오고, 자리는 처음 본 차례 그대로다. 커서를 쥔 대화와 쥔 쪽에게 보낸 요청이 기다리는 대화는 빠지지 않는다. 사람이 답할 때까지 그 대화는 기다리는 중이기 때문이다. 시간은 환경 변수 `AIC_PRESENCE_IDLE_MS`(밀리초)로 바꾸고, 0 이면 빼지 않는다. 기본값은 커서가 저절로 빈 상태가 되는 시간(8절 5번)과 같다. 이 타이머는 코어 프로세스를 붙잡지 않는다. 빠진 대화도 코어의 기록에서 지우지는 않으므로 [강제로 가져오기] 뒤에는 다시 읽어야 쓴다(9절 5번).
3. 커서를 쥔 쪽은 붙어 있지 않아도 넣는다. 사람이 먼저이고 id 차례, AI 대화는 처음 본 차례다. 코어의 메모리에만 둔다.
4. **모양(`PresenceView`).** `participant`, `kind`, `name`, AI 대화면 `label`, `holding`(커서를 쥐었는가), `self`(읽는 쪽 자신인가. AI 는 같은 MCP 연결), AI 가 `doing` 칸에 마지막으로 적은 한 줄 `doing`(`text`, `at`)이다. 주소와 접속 구분자는 싣지 않는다.
5. `GET /api/documents/:id/instances` 와 `describe_document` 의 `presence` 칸에 있다. 한 사람의 첫 화면이 열리거나 마지막 화면이 닫힐 때, 커서를 쥔 쪽이 바뀔 때, AI 대화가 그 작업에 처음 요청할 때, AI 대화가 오래 요청이 없어 빠지거나 다시 나올 때(2번), 같은 Codex 대화가 새 세션으로 이어질 때(12.8절) 알림 `presence` 가 간다.

## 12. 여러 AI 대화(2026-12-01)

### 12.1 왜 대화마다 나누나

모든 AI 는 참여자 `ai-1` 하나로 코어에 붙는다. 데이터 폴더의 `keys.json` 에는 사람의 접속 구분자(`human-1`)와 AI 의 접속 구분자(`ai-1`)가 하나씩만 있다(AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975). 그래서 rawdev 가 Claude 와 Codex 를 오가며 같은 작업을 고칠 때 코어는 둘을 같은 쪽으로 보았고, 한 대화가 쥔 커서를 다른 대화가 확인 없이 가져가 둘의 변경이 섞였다. rawdev 가 "커서를 통한 멀티 작업 방어를 넣는게 나을 것 같아", "커서에 ip+앱+세션 번호 를 기록하면 안돼?", "그대로 만들어" 라고 정했다. 그때는 참여자를 나누는 일을 크다고 보고 커서만 대화 단위로 나눴다. 2026-12-06 에 원격 참여자를 더하는 방법이 생겼지만(13절), 이 컴퓨터의 AI 는 지금도 `ai-1` 하나이고 대화로 가른다.

### 12.2 대화를 가리는 방법

1. Claude Code 는 대화마다 `aic bridge` 를 띄워 코어와 MCP 연결을 따로 열고, Codex 도 대화마다 연결을 따로 연다. 그래서 MCP 세션 번호(`Mcp-Session-Id`)가 대화 하나다. 다만 같은 Codex 대화가 새 MCP 세션으로 다시 붙을 수 있으므로, 코어가 그 Codex 대화 번호를 알면 번호가 같은 세션을 한 대화로 묶는다(12.8절, 2026-12-11).
2. 커서를 쥔 쪽에 참여자와 함께 세션 번호, 앱 이름, IP 를 적는다.
   - 앱 이름은 MCP `initialize` 의 `clientInfo.name` 에서 제어 문자를 빼고 60자로 자른 것이고, 비어 있으면 `AI` 다.
   - IP 는 그 MCP 연결을 연 요청의 주소다.
3. 같은 대화인지는 참여자와 세션 번호로만 가린다. 앱 이름과 IP 는 보여 주는 값이다. 앱 이름은 앱이 스스로 알리는 값이라 이 컴퓨터 안의 AI 끼리 차례를 지키는 데 쓰고 보안 장치로 쓰지 않는다.
4. 코어는 보통 127.0.0.1 에서만 받으므로 IP 가 늘 같다. 그래서 `CursorView` 에는 loopback 이 아닐 때만 `ip` 를 싣는다.
5. 세션 번호가 없는 AI 의 접속 구분자의 요청(MCP 가 아닌 호스트 API)은 참여자마다 대화 하나로 본다.

### 12.3 보이는 이름

세션 번호는 길고 뜻이 없어 보이지 않는다. 코어를 켠 뒤 앱마다 처음 본 차례로 번호를 붙여 `<앱 이름> (conversation <n>)` 로 보인다. 예를 들어 `Claude Code (conversation 2)` 다. 번호는 대화가 그 작업에 처음 요청을 보낼 때(또는 커서를 쥘 때) 붙고, 코어를 켠 동안 줄지 않으며, 세션이 닫히면 그 이름은 지운다. 같은 Codex 대화가 새 세션으로 이어지면 새 세션이 옛 세션의 이름을 그대로 쓰고, 옛 세션 번호로 온 요청도 그 이름이다(12.8절). 이어받은 새 세션이 닫히면 옛 세션은 따로인 대화가 되어, 다시 요청할 때 새 번호를 받는다. 이 이름은 `CursorView` 의 `label` 이고, 화면 띠의 "AI 작업 중" 은 "<label> 작업 중" 이 된다. 사람의 요청을 거절하는 글과 쥔 사람에게 보이는 요청에도 들어간다.

### 12.4 다른 대화의 쓰기

1. 커서를 쥔 대화가 아닌 AI 대화가 커서가 필요한 쓰기를 보내면, 쥔 대화의 연결이 아직 열려 있는 동안 `cursor_with_other_ai` 로 거절하고 아무것도 저장하지 않는다. 요청은 접수하지 않는다.
2. 글은 `Tell your user now, in the chat, that another AI conversation, <label>, is editing this work and holds the cursor, and that they can press [Force take back] on the screen if you should go on now. This request changed nothing. Wait until it finishes, or until the person has taken the cursor back, then send again. Memos can be used even now` 이다. 6절 3번처럼 사람에게 알리라는 말이 맨 앞이다(rawdev 2026-12-10).
3. 커서가 비었으면 먼저 쓰는 대화가 쥔다. 사람이 쥐었으면 6절 3번처럼 요청이 된다.
4. `done` 은 쥔 대화가 적을 때만 돌려준다(8절 4번).

### 12.5 커서가 풀리는 때

| 계기 | 결과 |
| --- | --- |
| 쥔 대화가 `done: true` 를 적은 요청이 성공 | 빈 상태가 된다 |
| 쥔 대화의 요청이 5분 없음 | 빈 상태가 된다. 다시 읽지 않아도 다시 쥘 수 있다 |
| 사람의 [강제로 가져오기] | 누른 사람이 쥔다. 그 작업에 요청을 보낸 모든 대화가 다시 읽어야 쓴다 |
| 쥔 대화의 MCP 세션이 코어에서 닫힘 | 빈 상태가 된다. 다시 읽으라는 표시는 붙이지 않는다 |
| 쥔 대화의 참여자를 뺌(13절) | 빈 상태가 된다 |

1. **세션이 닫히는 때.** 코어가 MCP 세션 닫기(HTTP DELETE)를 받거나, 참여자의 접속 구분자를 거두어 코어가 그 세션을 닫거나, 코어가 끝날 때다. 대화를 닫거나, 앱이 MCP 를 다시 붙이거나, bridge 가 다시 연결하면 생긴다. 다시 붙은 같은 대화가 "다른 대화가 고치는 중" 으로 막히지 않게 하려는 것이다.
2. 세션이 닫히면 그 대화의 기록(요청을 보낸 대화 목록, 다시 읽어야 하는 표시, 보이는 이름, 그 대화가 보낸 요청)도 지운다. 닫힌 세션은 요청을 다시 보내지 못하기 때문이다.
3. 쥔 대화의 연결이 이미 닫혔으면 다른 대화의 쓰기는 거절하지 않고 그 대화가 커서를 쥔다.
4. 연결이 끊긴 것을 코어가 모르면 5분과 [강제로 가져오기] 가 남는다.
5. 같은 Codex 대화가 새 세션으로 다시 붙은 것을 코어가 알면(12.8절) 옛 세션을 닫지 않고, 옛 세션이 쥔 커서는 풀리지 않고 새 세션이 이어서 쥔다. 새 세션이 닫히면 이어받은 커서도 그 대화의 것이므로 위 표의 "세션이 닫힘" 처럼 빈 상태가 된다.

### 12.6 aic bridge 가 끝날 때 세션을 닫는다

1. Claude Code 와 다른 대화창은 표준 입출력으로 `aic bridge` 를 띄우고, bridge 가 코어의 HTTP MCP 에 잇는다. 대화창은 닫을 때 표준 입력을 먼저 닫는다.
2. bridge 는 표준 입력이 끝나거나 닫히면, 또는 `SIGTERM`, `SIGINT`, `SIGHUP` 신호를 받으면 코어의 MCP 세션을 닫고(DELETE) 연결을 닫은 뒤 끝난다. DELETE 의 답은 1.5초까지 기다린다(`END_SESSION_TIMEOUT_MS`). MCP SDK 의 대화창 쪽이 표준 입력을 닫고 2초 뒤 프로세스를 끄기 때문에 그 안에 끝나도록 정했다. 코어가 꺼졌거나 세션을 모르면(404) 실패를 무시한다.
3. 그래서 대화창을 닫으면 그 대화가 쥔 커서가 바로 빈 상태가 된다. 예전에는 bridge 가 입력이 끝난 것을 알지 못해 정리 없이 끝났고, 다른 대화가 5분이나 사람의 [가져오기] 를 기다렸다.
4. Windows 의 강제 종료처럼 bridge 가 알 수 없게 끝나면 세션이 닫히지 않으므로 5분과 [강제로 가져오기] 가 남는다.

### 12.7 보낸 선택도 대화마다 맡는다(2026-12-07)

1. 사람이 보낸 선택은 같은 AI 의 접속 구분자의 대화 가운데 `read_selection` 으로 먼저 읽은 대화가 맡는다. 다른 대화는 "이미 다른 대화가 맡았다" 는 한 줄만 받는다. 대화를 가리는 단위는 12.2절과 같은 MCP 세션이다. rawdev 의 말은 "“고치는 방법(제안) : 먼저 읽은 대화가 맡습니다.” 으로 수정" 이다.
2. 맡은 대화의 세션이 코어에서 닫히면(12.5절 1번, 12.6절) 다음에 읽는 대화가 맡는다. 커서처럼 5분으로 풀리지는 않는다. 선택은 커서와 달리 그 선택을 적지 않은 쓰기를 막지 않으므로 다른 대화를 기다리게 하지 않기 때문이다.
3. 자세한 동작과 한계는 [ai-tools.md](ai-tools.md) 5.6절에 있다.
4. `apply_operation` 이나 `import_data` 의 `selection` 에 선택 id 를 적은 대화도 읽은 대화처럼 그 선택을 맡고, 다른 대화가 맡은 선택을 적은 쓰기는 아무것도 바꾸지 않고 같은 한 줄로 거절된다(rawdev 2026-12-09).
5. 같은 Codex 대화가 새 세션으로 이어지면(12.8절) 코어는 옛 세션을 닫힌 것으로 보고 2번처럼 다음에 읽는 대화가 맡는다. 그래서 새 세션은 옛 세션이 맡은 선택을 이어서 읽는다. 예전에는 새 세션이 다른 대화로 보여 "이미 다른 대화가 맡았다" 는 한 줄만 받았다(rawdev 2026-12-11). 커서와 달리 맡은 것을 새 세션으로 옮기지는 않으므로, 새 세션보다 같은 AI 의 다른 대화가 먼저 읽으면 그 대화가 맡는다.

### 12.8 같은 Codex 대화의 새 세션(2026-12-11)

1. **왜.** 깨운 Codex 는 새 MCP 프로세스로 붙고, 옛 프로세스는 세션을 닫지(DELETE) 않고 끝날 수 있다. 코어는 옛 세션을 다른 대화로 보았으므로, 사람이 [허락] 으로 옛 세션에 넘긴 커서를 새 세션이 쓰지 못했고, 위쪽 줄의 붙어 있는 표시가 깨울 때마다 늘었다. 대화를 참여자, IP, 앱 이름으로 가리는 방법은 같은 앱의 두 대화를 가리지 못해 하지 않았고, 세션 번호로 가리는 방법(12.2절)을 그대로 둔 채 Codex 대화 번호가 같은 세션만 묶는다([999 3.1절](../history/999_decisions.md)의 커서 결정, rawdev 2026-12-11).
2. **대화 번호를 아는 곳.** 코어가 MCP 세션의 Codex 대화 번호를 아는 곳은 셋이다. 번호를 알게 된 세션은 같은 AI 의 접속 구분자의 다른 세션 가운데 같은 번호를 가진 세션의 대화 상태를 이어받는다.
   - **`aic bridge` 의 머리글.** bridge 는 자기 환경에 `CODEX_THREAD_ID` 가 있고 그 값이 대화 번호(UUID)의 모양이면 코어로 가는 요청에 머리글 `x-aic-codex-thread` 로 소문자로 싣는다(`bridgeHeaders`). 모양이 아니거나 줄바꿈이 들었으면 싣지 않는다. 코어는 이 컴퓨터(loopback)의 연결일 때만 이 머리글을 믿고 세션을 열 때 적는다. 다른 컴퓨터의 연결이 같은 번호를 보내 이 컴퓨터의 대화 상태를 가져가지 않게 하려는 것이다. 대화창이 등록한 bridge 는 Codex 가 환경 변수를 넘기지 않아 번호가 없고([install-and-cli.md](install-and-cli.md) 12절 7번), Codex 의 셸에서 손으로 켠 bridge 는 셸의 `CODEX_THREAD_ID` 를 가진다.
   - **`start_work` 의 `codex_thread`.** 이미 열린 세션에서 받으므로 그때 이어받는다.
   - **Codex 셸의 `aic watch`.** watcher 가 `POST /api/codex-watch` 로 대화 번호를 알리면, 코어는 그 번호를 가진 연결이 없을 때 대화 번호를 모르는 이 컴퓨터의 Codex 연결이 꼭 하나면 그 연결에 잇는다(`linkCodexThread`, [ai-tools.md](ai-tools.md) 5.5절). 이때 5분(`AIC_PRESENCE_IDLE_MS`) 동안 요청이 없는 연결은 후보에서 뺀다. 세션을 닫지 않고 끝난 MCP 프로세스의 낡은 연결 때문에 후보가 여럿이 되어 잇지 못했기 때문이다. 이 방법은 그 번호를 가진 연결이 아직 없을 때만 잇는 것이라 그 자리에서 이어받을 옛 세션은 없고, 뒤에 같은 번호로 붙는 새 세션이 이 연결을 이어받는다.
3. **이어받는 것(`Cursors.reconnected`).** 옛 세션의 대화 상태를 모든 작업에서 새 세션으로 옮긴다. 붙어 있는 표시(처음 본 차례는 앞의 것, 마지막 요청은 늦은 것), 쥔 커서, 쥔 쪽에게 보낸 요청(둘 다 있으면 먼저 온 하나), 사람이 거절한 표시, 다시 읽을 표시, `doing` 의 한 줄, [허락] 의 깨우기, 보이는 이름이다. 새 세션이 그 작업에 이미 요청을 보냈으면 다시 읽을 표시와 `doing` 은 새 세션의 것이 새것이라 그대로 둔다. 옮긴 것이 있는 작업마다 `presence` 알림이 간다. 보낸 선택은 옮기지 않고 12.7절 5번을 따른다.
4. **옛 세션은 닫지 않는다.** 닫으면 옛 프로세스가 아직 살아 있을 때 그 bridge 가 다시 붙어 대화 상태를 다시 옮기며 두 세션 사이를 오갈 수 있기 때문이다. 옛 세션 번호로 온 요청도 같은 대화(새 세션)의 것으로 본다. 여러 번 이어져도 옛 세션은 모두 지금 세션을 가리킨다. 붙어 있는 표시는 옮긴 뒤 한 줄이다. 이어진 옛 세션은 선택을 맡은 연결이 열려 있는지와 그 AI 의 지켜보기가 대화창을 깨울 수 있는지 가를 때 세는 열린 대화 수(`wakesOf`)에서 닫힌 것으로 본다(`liveSession`).
5. **새 세션이 닫히면.** 이어받기를 풀고, 옛 세션은 따로인 대화가 된다. 옛 세션이 다시 요청하면 새 보이는 이름을 받는다.
6. **코어의 기록.** Codex 의 연결이 열릴 때와 대화 번호를 알게 될 때 `aic start` 의 출력에 한 줄을 남긴다. 깨울 때 새 세션이 생기는지, 대화 번호를 알았는지를 rawdev 가 기록으로 보기 위한 것이다. 접속 구분자와 세션 번호는 적지 않는다.
   - 대화 번호를 알았을 때: `MCP: Codex conversation <대화 번호> of a connection from app "<앱 이름>" is known <어디서>`. `<어디서>` 는 `from the bridge (CODEX_THREAD_ID)`, `from start_work`, `from aic watch in Codex's shell` 가운데 하나다. 이어받았으면 뒤에 `; it continues the earlier connection of the same conversation (<옛 대화의 보이는 이름>)` 이 붙고, 옛 세션이 아직 작업을 쓰지 않아 이름이 없으면 이름 대신 `a connection that had not used a work yet` 이다. 같은 번호를 다시 알렸고 옮긴 것이 없으면(`start_work` 를 다시 부름) 적지 않는다.
   - 이 컴퓨터의 연결이고 앱 이름에 `codex` 가 들었는데 머리글이 없을 때: `MCP: a new connection from app "<앱 이름>"; its Codex conversation is not known yet (the bridge did not send CODEX_THREAD_ID)`.
7. **번호를 모르는 대화.** 대화창이 등록한 bridge 로 붙고 `start_work` 에 `codex_thread` 를 넘기지 않은 Codex 대화와 다른 앱의 대화는 지금처럼 세션마다 다른 대화다. 옛 세션이 닫히지 않으면 붙어 있는 표시에서는 5분 뒤 빠진다(11절 2번).

## 13. 원격 참여자(2026-12-06)

1. **누가 더하나.** 이 컴퓨터의 사람이 전체 설정의 "참여자" 칸에서 사람이나 AI 를 더한다. 작업자가 스스로 붙는 방법은 없다. AIC 를 다시 켜지 않는다.
2. **어디서 되나.** 참여자 API 는 이 컴퓨터의 사람(`human-1`)의 접속 구분자로, 이 컴퓨터(loopback)에서 연결했고, `Host` 와 `Origin` 이 있으면 이 코어의 `127.0.0.1` 이나 `localhost` 주소일 때만 받는다(`--lan` 으로 켜도 같다)(`auth/participants.ts` 의 `participantsRefusal`). 원격 사람과 AI 의 접속 구분자, 이 컴퓨터 AI 의 접속 구분자, 다른 주소는 403 이다.
3. **API.**

   | 요청 | 하는 일 |
   | --- | --- |
   | `GET /api/participants` | 목록. 줄마다 `id`, `kind`, `name`, `local`(기본 참여자), `active`(거두지 않은 접속 구분자가 있음) |
   | `POST /api/participants` `{ kind, name }` | 더하고 첫 접속 구분자를 낸다. 응답에 `participant` 와 `key` |
   | `POST /api/participants/<id>/key` | 옛 접속 구분자를 모두 거두고 새 접속 구분자를 낸다. 뺀 참여자도 다시 쓸 수 있게 된다 |
   | `POST /api/participants/<id>/remove` | 접속 구분자를 모두 거둔다. 참여자 줄은 기록을 위해 남긴다 |

   - id 는 `remote-<n>` 이고, 열린 모든 저장소에서 쓰지 않은 다음 번호다. 뺀 참여자의 번호도 다시 쓰지 않는다.
   - 이름은 제어 문자를 빈칸으로 바꾸고 이어진 빈칸을 하나로 줄여 앞뒤를 자른 뒤 1자에서 40자까지다. 틀리면 `{ ok: false, error: "INVALID_INPUT" }` 이다. 기본 참여자(`human-1`, `ai-1`)는 새 접속 구분자와 빼기를 하지 못한다. 그 접속 구분자는 데이터 폴더의 `keys.json` 이 갖는다.
4. **접속 구분자.** 응답에 한 번만 싣고, 파일과 기록에 쓰지 않는다. 저장소에는 해시만 둔다(`Auth.issue`). 화면은 접속 구분자를 한 번 보이고, 설정 창을 닫으면 버린다.
5. **거두면 곧바로 끊는다.** [새 접속 구분자] 와 [빼기] 는 그 참여자의 열린 알림 연결과 MCP 세션을 곧바로 닫는다. 알림 연결은 요청을 다시 보내지 않으므로, 끊지 않으면 거둔 접속 구분자로 연 화면이 알림을 계속 받기 때문이다. 다음 요청은 접속 구분자 확인에서 401 로 거절된다.
6. **빼면.** 그 참여자의 붙어 있는 표시, 요청, 대화 기록을 곧바로 지운다. 그 참여자의 AI 대화가 쥔 커서는 곧바로 빈 상태가 되고, 그 사람이 쥔 커서는 화면이 닫힌 것과 같이 15초 뒤 빈 상태가 된다. 다른 사람이 쥔 커서를 덮어쓰는 방법은 이것뿐이다.
7. **저장소.** 참여자 줄은 기본 저장소와 열린 모든 저장소에 넣고, 나중에 열리는 저장소는 열 때 기본 저장소의 줄을 받는다. 접속 구분자의 해시는 기본 저장소에만 둔다(032 47.1절 2번).
8. **작업의 갈래.** 원격 참여자가 이미 있는 작업에 처음 요청하면 공통 history 의 끝에서 그 참여자의 갈래를 만든다(`Engine.joinWork`, 032 47.1절 1번). 참여자 화면에서 더한 `remote-<n>` 만 들인다. 10번이 이것을 바꿔, 작업의 목록에 있는 참여자에게만 갈래를 만든다.
9. **이 컴퓨터에서만 하는 일(032 47절 9번, draft_participant_cursor.md 2.3절).** 코어를 켠 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 일은 이 컴퓨터의 참여자만 한다.
   - **판단.** 기본 참여자(`human-1`, `ai-1`)이고 연결이 이 컴퓨터(loopback)에서 온 것이 이 컴퓨터의 참여자다(`onThisComputer`). 원격 참여자의 접속 구분자는 이 컴퓨터에서 연결해도 원격이고, `--lan` 으로 다른 컴퓨터에서 `human-1` 이나 `ai-1` 의 접속 구분자로 붙어도 원격이다. HTTP 는 소켓의 주소, MCP 는 세션을 열 때의 주소를 본다. 주소를 모르는 연결도 원격이다.
   - **거절.** HTTP 는 `403 { ok: false, error: "PERMISSION_DENIED", reason: "local_only", summary }` 이고, MCP 도구는 같은 `error`, `reason`, `summary` 로 거절한다.
     - MCP: `add_file`, `set_work_folder`, `save_output` 의 `to_folder: true` 와 `output`(이미 저장한 결과물을 폴더에 쓰기). 그냥 `save_output` 은 된다.
     - 참여자: `/api/participants` 와 그 아래 전부(2번).
     - 플러그인: `POST /api/plugins/install`, `/api/plugins/sync`, `/api/plugins/remove`, 알림의 [계속 쓰기](`POST /api/plugins/advisories/keep`).
     - 저장소: `GET /api/folders`, `POST /api/storages`(더하기), `/api/storages/test`, `/api/storages/databases`, `/api/storages/<이름>/` 의 `export`, `import`, `open-folder`, `dsn`, `login`, `reopen`, `remove`.
     - 작업 폴더: `/api/documents/<id>/folder`(읽기 포함)와 그 아래 `resolve`, `export-files`, `open`, `save`, `pick`, `default`.
     - 중개기: 확인 창 읽기(`GET /api/documents/<id>/relay`)와 [연결](`POST .../relay` 의 `approve`). 이미 허락한 중개기의 호출과 [끊기] 는 둔다.
     - 이 컴퓨터의 일: `/api/start-guide`, `/api/codex-server`, `/api/stop`, `/api/usage-stats`, `/api/process`.
   - **답에서 빼는 것.** 원격에게는 거절하지 않고 이 컴퓨터의 경로만 뺀다.
     - `/api/home`: `local: false`, 저장소의 `folder` 없음, `features` 의 `stop`, `openFolder`, `workFolder`, `pickFolder` 는 false. `/api/whoami` 도 `local` 을 싣는다.
     - `GET /api/storages`: 저장소의 `folder` 와 `login` 없음, `canAdd: false`.
     - `GET /api/plugins`: `canInstall: false`. 알림 목록(플러그인 창, `GET /api/plugins/advisories`, 화면을 막은 알림)에서 묻는 칸(`question` 은 false, `pending` 과 `askSerial` 은 null).
     - 시작의 결과(`/api/starts` 와 그 아래, `/api/waiting`, `/api/watch-waiting`, 작업의 `waiting`)의 `workFolder`.
     - `GET /api/updates`: 새 버전과 설치 명령(`package` 는 null, `plugins` 는 빈 목록, `removed` 없음). 등록 사이트의 소식과 글(`site`)은 원격 화면도 받는다(rawdev 2026-12-16, [install-and-cli.md](install-and-cli.md) 7절).
     - 작업 폴더를 바꾼 알림(MCP `read_changes`, 화면의 `/changes`), 작업 폴더가 없다는 거절(`folder_missing`)의 경로와 `details`.
     - MCP: `describe_document` 의 `work_folder` 와 화면마다의 `screen_folder`, `list_documents` 의 시작의 `work_folder`, `add_instance` 의 `work_folder`, `save_output` 의 `full_path`(큰 결과물을 작업 폴더에 써도 결과물 탭에서 받으라는 줄을 싣는다), MCP 지침과 `start_work` 의 `aic watch` 명령, `start_work` 의 코어 기록 파일과 업데이트. 원격 AI 의 `start_work` 는 화면을 열지 않고, `describe_document` 와 `add_instance` 는 기본 폴더도 정하지 않는다.
   - **원격에게 두는 것.** 새 작업(시작 열기, 고르기, 취소), 작업 목록과 읽기, 플러그인 화면과 그 일(조작, 화면의 저장, 작업 파일 받기, 외부 연결, 이미 허락한 중개기의 호출), 고르기와 선택 보내기, 메모, 커서, 작업 내보내기, 플러그인 목록과 찾기, 소개, 설명서, 언어 바꾸기.
   - **화면.** `/api/home` 의 `local` 이 false 면 전체 설정에는 언어 칸과 안내 한 줄("저장소, 참여자, 플러그인 설치는 코어를 켠 컴퓨터에서 다룹니다.")만 있고, 처음 화면의 저장 위치와 [사본 저장], 가져오기 버튼과 끌어다 놓기, 위쪽 줄의 AI 연결과 사용 통계 버튼, 업데이트 알림, 작업 폴더 버튼을 숨긴다. 플러그인 창은 `canInstall` 이 false 면 [설치] 와 `aic plugin sync` 안내 대신 "플러그인 설치, 업데이트, 지우기는 코어를 켠 컴퓨터에서 합니다." 를 보인다. 숨기기는 막는 방법이 아니고 막는 것은 코어다. 코어가 `local_only` 로 거절하면 화면은 고른 언어의 까닭을 보인다.

10. **원격 참여자가 들어갈 수 있는 작업(설계, rawdev 2026-12-17, 아직 만들지 않음).** 지금은 원격 참여자가 코어의 모든 작업에 들어갈 수 있다. 작업 목록(`/api/home`, MCP `list_documents`)이 작업마다 `Engine.joinWork` 를 불러 작업마다 갈래가 생기기 때문이다. rawdev 는 누가 들어갈지를 작업마다 정하기로 했다.
    - **작업마다 목록.** 작업마다 들어올 수 있는 원격 참여자의 목록을 둔다. 목록은 그 작업의 저장소에 두므로, 같은 데이터베이스를 함께 쓰는 다른 코어도 같은 목록을 본다. `human-1` 과 `ai-1` 은 언제나 모든 작업에 들어가고 목록에 넣지 않는다. 원격 참여자가 작업을 만들면 그 작업의 목록에 들어간다. 보관 작업(`archiveOf`)은 원래 작업의 목록을 따른다.
    - **켜기 전에는 들어가지 못한다.** 새로 더한 원격 참여자는 사람이 작업마다 켜기 전에는 어느 작업에도 들어가지 못한다. 이것을 내놓을 때 지금 있는 원격 참여자는 이미 갈래가 있는 작업까지 모든 작업에서 막히고, 사람이 작업마다 다시 켠다. 그들의 갈래와 기록은 history 에 남는다.
    - **코어는 갈래가 아니라 목록을 본다.** `joinWork` 는 목록에 있는 참여자에게만 갈래를 만들고, 아니면 `PERMISSION_DENIED` 로 거절한다. 작업의 목록에서 빠진 참여자는 갈래가 있어도 곧바로 거절되고, 그 작업의 열린 알림 연결과 MCP 세션은 지울 때처럼(5번) 끊긴다.
    - **작업 목록.** `/api/home` 과 `list_documents` 는 원격 참여자에게 들어갈 수 있는 작업만 보인다.
    - **바꾸는 사람.** 이 컴퓨터의 `human-1` 만 바꾼다. 참여자 API 와 같은 규칙이다(2번).
    - **화면.** 연 작업의 위쪽 줄에 [참여자] 버튼을 두고, 누르면 원격 참여자 목록이 켜고 끄는 체크 상자와 함께 열린다. 전체 설정의 참여자 줄에는 들어갈 수 있는 작업의 수만 보인다(예: "작업 2개").
    - **이번에 넣지 않는 것.** 읽기만 같은 역할. 들어갈 수 있거나 없거나 둘뿐이다.

## 14. 화면

1. **위쪽 줄.** 작업을 열면 위쪽 상태 줄에 [고치기] 버튼이 있다. 이 컴퓨터의 사람 한 명뿐이어도 보인다. 자기가 쥐면 [완료] 로 바뀐다. 버튼의 설명은 비었을 때 "커서를 쥐고 고칩니다", 다른 쪽이 쥐었을 때 "커서를 쥔 쪽에게 요청을 보냅니다", 쥐었을 때 "커서를 돌려줍니다. 기다리는 쪽이 고칠 수 있습니다" 다.
2. **붙어 있는 참여자 표시.** 같은 줄의 외부 연결 불빛 앞에 참여자마다 이름의 첫 글자를 담은 동그라미가 있다(AI 는 대화 이름의 첫 글자). 쥔 쪽은 테두리가 굵고, 쥔 AI 는 "AI 작업 중" 의 점처럼 깜빡인다(움직임을 줄인 설정에서는 깜빡이지 않는다). 마우스를 올리면 이름과 종류(자기 자신은 "나"), 쥔 때부터 흐른 시간, AI 가 적은 하는 일이 보인다. 이 화면의 사람 말고 아무도 없으면 숨긴다.
3. **주 화면은 읽기만 한다.** 플러그인은 화면을 올릴 때 `capabilities()` 를 한 번 묻는다. 그래서 호스트는 AI 나 다른 사람이 커서를 쥐었는지가 바뀌어 플러그인이 받은 편집 가능 여부와 달라지면 주 화면을 다시 올리고, 다른 쪽이 쥐었으면 `edit: false` 를 준다. 이때 개념 화면 선택(`conceptSelection`)도 끄므로 화면에서 고르기와 선택 보내기도 하지 않는다. 플러그인을 고치지 않고 모든 플러그인에 같게 적용된다. 다시 올리는 동안 스크롤 위치와 펼친 상태가 처음으로 돌아간다.
4. **AI 가 쥔 때의 띠.** 열린 옮기기 제안이 없으면 위쪽 줄 아래의 띠 맨 앞에 깜박이는 점과 굵은 글 "AI 작업 중"(이름이 있으면 "<label> 작업 중")이, 이어서 "끝나면 다시 고칠 수 있습니다. 작업을 중지하려면 AI 대화창에서 AI 를 중지시키세요. 메모는 지금도 쓸 수 있습니다." 와 [강제로 가져오기] 버튼이 나온다. 이 사람이 요청을 보냈으면 가운데 글이 "커서를 요청했습니다. AI 가 다음 응답에서 요청을 보고, 끝내면 커서가 비어 고칠 수 있습니다. 작업을 중지하려면 AI 대화창에서 AI 를 중지시키세요." 가 된다. 열린 제안이 있으면 제안의 띠가 먼저다.
5. **사람이 쥔 때의 띠.** 다른 사람이 쥐었으면 "<이름> 님이 고치는 중" 과 "고치려면 [고치기] 를 눌러 <이름> 님에게 커서를 요청합니다. 메모는 지금도 쓸 수 있습니다." 가, 요청을 보냈으면 "<이름> 님의 허락을 기다립니다" 와 [요청 취소] 가 나온다. 이 사람이 쥐고 요청을 받았으면 요청마다 "<이름> 님이 커서를 요청합니다" 와 [허락] [지금은 안 됨] 이 온 차례로 나온다. 요청이 없으면 띠는 없다.
6. **기다림 상자.** 커서가 AI 에게 있는 동안 띠 아래에 기다림 상자가 열린다. "AI 가 작업한 시간"(커서가 AI 에게 간 때부터), AI 의 마지막 요청(도구를 사람의 말로 적은 것), AI 가 `doing` 칸에 적은 한 줄을 보인다. AI 의 요청이 2분 넘게 없으면 "AI 의 요청이 2분 넘게 없습니다. 끝난 것 같으면 [강제로 가져오기] 를 누릅니다" 를 보인다. 사람이 쥔 때는 열지 않는다.
7. **팁 줄.** 사람이 AI 를 기다리는 동안이므로 팁 줄이 다시 열린다. 내장 팁 가운데 둘이 커서와 관련 있다("AI 가 작업하는 동안에도 메모는 쓸 수 있습니다.", "AI 가 작업하는 동안 기다리지 않고 지금 고치려면 위쪽 띠의 [강제로 가져오기] 를 누르세요.").
8. **알림.** 화면은 알림 `cursor` 와 `presence` 를 받으면 `/instances` 를 다시 읽는다.
9. **참여자 칸.** 전체 설정에 "참여자" 칸이 있다. 줄마다 이름, id, 종류(기본 참여자는 "이 컴퓨터", 뺀 참여자는 "뺌")와 원격 참여자의 [새 접속 구분자] [빼기] 가 있고, 아래에 [+ 사람] [+ AI] 가 있다. 더하거나 새 접속 구분자를 내면 접속 구분자가 한 번 보인다(읽기만 하는 칸, 누르면 모두 선택). [새 접속 구분자] 와 [빼기] 는 확인 창을 먼저 띄운다.
10. **영어 화면.** 화면의 글은 한국어 원문을 열쇠로 두고 영어 글은 `lang-en.js` 에 있다. [고치기] 는 "Edit", [완료] 는 "Done", [강제로 가져오기] 는 "Force take back", "<이름> 님이 커서를 요청합니다" 는 "<name> requests write access", [허락] 은 "Allow", [지금은 안 됨] 은 "Not now", "<이름> 님의 허락을 기다립니다" 는 "Waiting for <name>", [요청 취소] 는 "Cancel", 자기 자신은 "You" 다. 앞에서 [가져오기] 는 파일의 [가져오기] 와 다른 영어로 옮기려고 문맥 `cursor` 를 붙여 찾았지만, [강제로 가져오기] 는 두 뜻이 아니므로 문맥 없이 찾는다.
11. **커서를 쥐고 있다는 줄(2026-12-07).** 이 사람이 연 작업의 커서를 쥐고 있는 동안 팁 줄 바로 아래에 "지금 이 작업의 커서를 쥐고 있습니다. 쥐고 있는 동안 AI 는 고칠 수 없고, 커서는 저절로 AI 에게 넘어가지 않습니다. 다 고쳤으면 [완료] 를 누르세요." 를 한 줄로 보인다. 팁 줄이 닫혀 있어도 같은 곳에 나온다. [완료] 는 1번 버튼의 실제 이름을 넣고, 영어 화면에서는 "You hold the cursor of this work. While you hold it, the AI cannot edit, and the cursor does not pass to the AI by itself. Press [Done] when you finish." 다. 닫기 버튼은 없고, [완료] 로 돌려주거나 [허락] 으로 넘기거나 참여자를 빼서(13절 6번) 이 사람이 쥐지 않게 되면 사라진다. 5번의 요청 띠가 함께 나와도 둘 다 둔다. 사람의 커서는 시간으로 돌려주지 않는데(6절 2번) 1번의 [완료] 만으로는 쥐고 있는 줄 알아채기 어려워서, rawdev 가 08:50 부터 09:20 까지 모르고 쥐고 있다가 Codex 의 쓰기로 요청 띠가 떴다. rawdev 의 말은 "현재 팁보여주는 화면 바로 밑에 현재 편집권를 쥐고 있고 자동으로 ai에게 넘어가지 않는다고 말해주는게 좋을 것 같아" 다. 자세한 모양은 [host-screen.md](host-screen.md) 5절 6번에 있다.

## 15. AI 의 안내문

GUIDE 의 "Cursor" 단락이 AI 에게 알리는 것은 다섯이다.

- 한 번에 한쪽만 개념을 고친다. 아무도 커서를 쥐지 않았을 때 개념을 고치는 요청(플러그인 조작, restore, propose_switch, 외부 연결의 보내기, 갱신, 관찰)을 보내면 커서가 AI 에게 오고, 그동안 화면의 사람은 개념을 고치거나 화면을 옮기지 못하고 기다린다. 메모, 작업 의도, 읽기, 생성은 커서와 상관없다.
- 그 턴의 개념 고침이 끝나면 마지막 요청에 `done: true` 를 적는다. 적지 못했으면 아무 도구나 `done: true` 로 한 번 부른다. 돌려주지 않으면 사람이 [Force take back] 을 누르거나 약 5분이 지날 때까지 화면이 읽기만 된다. 사람의 답을 기다리려고 턴을 끝낼 때도 돌려준다.
- 응답에 `cursorRequests` 가 있으면 사람이 AI 가 쥔 커서를 요청한 것이다. 하던 일을 마무리하고 `done` 을 부르거나 사용자에게 묻는다. `done` 이 수락이다.
- `cursor_with_person` 으로 거절되면 화면의 사람이 커서를 쥔 것이다. 그 사람에게 요청이 갔으므로 사용자에게 그 사람의 허락을 기다린다고 말한다. 허락되면 커서가 AI 에게 오고, 그 대화의 watch(`aic watch` 나 Codex 의 watcher)가 켜져 있으면 깨운다. 그렇게 받은 커서를 쓰지 않고 두지 않는다. 하던 고침을 잇거나, 할 것이 없으면 곧바로 아무 도구나 `done: true` 로 부른다(rawdev 2026-12-09). `cursor_request_declined` 면 그 사람이 지금은 안 된다고 한 것이므로 사용자에게 말한다. 거절된 요청은 아무것도 바꾸지 않았다.
- `cursor_taken` 으로 거절되면 하던 일을 멈추고 `read_changes` 로 사람의 변경을 읽은 뒤 어디까지 했는지 사람에게 말한다. 사람이 이어 하라고 할 때만 다시 보낸다.

`cursor_with_other_ai` 를 받았을 때의 행동은 GUIDE 에 따로 없고 거절 글이 알린다(기다리거나 사람에게 [Force take back] 을 부탁한 뒤 다시 보낸다). `describe_document` 의 설명은 `cursor` 에 쥔 사람의 이름이나 AI 대화의 이름이, `presence` 에 붙어 있는 참여자가 있다고 적는다.

## 16. 남은 것과 한계

1. 커서를 쥔 쪽이 바뀔 때 주 화면을 다시 올리므로 스크롤 위치와 펼친 상태가 처음으로 돌아간다. 다시 올리지 않으려면 플러그인에 편집 가능 여부를 도중에 알리는 계약이 있어야 한다.
2. 커서가 넘어갈 때 받는 쪽이 앞 쪽의 변경을 모두 읽었는지는 따로 보지 않는다. 지금의 합치기가 요청의 기준까지 합친다.
3. `answer_switch`, [그만 기다리기], `aic watch` 의 옮기기 깨우기는 커서를 끈 코어와 옛 코어가 남긴 제안을 위해 남아 있다.
4. 같은 앱의 같은 대화라도 MCP 연결이 다르면(다시 붙음) 다른 대화로 본다. 그래서 다시 붙을 때 세션을 닫아 커서를 풀도록 했다. Codex 대화 번호를 코어가 아는 Codex 대화만 새 세션이 옛 세션을 이어받는다(12.8절, 2026-12-11). 번호를 모르는 Codex 대화와 다른 앱은 그대로이고, 옛 세션이 닫히지 않으면 붙어 있는 표시에서 5분 뒤 빠질 뿐 커서는 5분이나 [강제로 가져오기] 를 기다린다. 대화를 참여자, IP, 앱 이름으로 가리는 방법은 같은 앱의 두 대화를 가리지 못해 하지 않았다.
5. 실제 Claude Code 와 Codex 를 오가는 상황으로는 아직 써 보지 않았다. 시험은 MCP 클라이언트 둘과 실제 bridge 자식 프로세스로 했다(AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83).
6. **원격 참여자의 권한(보안 단계에서 정함).** 이 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 일은 13절 9번으로 막았다. 원격 참여자는 모든 작업을 볼 수 있고, 작업 목록이나 첫 화면을 읽으면 읽은 작업마다 갈래가 생긴다. 접속 구분자를 안전하게 건네는 방법, 연결 암호화, 접속 구분자의 기한도 정하지 않았다. 다른 컴퓨터는 지금처럼 `--lan` 으로 켰을 때만 붙는다.
7. 원격 참여자의 번호는 열린 저장소에서만 찾는다. `remote-<n>` 을 가진 저장소가 열리지 않은 때 더하면 그 번호를 다시 쓸 수 있다.
8. 사람의 15초 규칙은 그 작업에 화면을 연 적이 있는 사람에게만 쓴다. 화면 없이 API 로만 쥔 사람은 [완료] 나 [허락] 이나 빼기로만 돌려준다.
9. 사람이 몇 개의 화면을 열었는지(`screens`)는 원격 사람의 화면도 함께 센 수다. 중개기가 이것으로 "사람의 화면이 열려 있는가" 를 본다.
10. 플러그인의 설명서 몇 개(`packages/plugin-plan`, `packages/plugin-png`, `packages/plugin-process-log` 의 `docs/manual.md`)는 아직 [가져오기](Take back)라고 적는다.
11. **이 컴퓨터에서만 하는 일의 한계.** 원격 참여자는 파일을 넣지 못한다. 경로 대신 내용을 보내는 방법은 나중에 정한다(draft 2.3절 5번). AI 의 안내문(GUIDE)은 원격 AI 에게도 작업 폴더와 `add_file` 을 설명하고, 원격 AI 가 그 도구를 부르면 거절 글이 까닭을 알린다. 외부 연결 시작은 플러그인 화면의 일로 보고 원격에게 두었는데, 확인하면 이 컴퓨터의 연결 정의 파일에 manifest 의 연결을 더한다. 그 OAuth 승인이 원격 사람의 브라우저에서 끝나는지는 확인하지 않았다. 언어 바꾸기는 코어 전체의 설정이지만 원격에게 두었다. 화면은 처음 화면을 읽기 전과 `local` 을 주지 않는 옛 코어에서는 이 컴퓨터의 화면으로 그린다.
12. **[허락] 의 깨우기가 닿지 않는 대화(rawdev 2026-12-09).** 6절 5번처럼 코어가 어느 watch 의 대화인지 가르지 못하면 깨우지 않는다. Claude Code 대화 둘이 같은 AI 의 접속 구분자로 붙어 있으면 둘 다 깨지 않고, 커서를 받은 대화의 다음 요청이나 5분을 기다린다. 다른 대화를 깨우지 않으려고 고른 것이다. `aic watch` 가 대화를 알리는 방법(대화 번호나 세션)이 생기면 풀린다.

## 17. 코드 위치

- `packages/core/src/cursor/cursor.ts`: 커서 상태(`Cursors`), 대화를 가리는 열쇠, 보이는 이름, 5분 타이머(`CURSOR_IDLE_MS`, `cursorIdleMs`), 15초 타이머(`CURSOR_SCREEN_GRACE_MS`, `screensClosed`, `screensOpened`), 요청(`request`, `allow`, `decline`, `cancelRequest`, `deliver`), [허락] 의 깨우기(`allowed`, `allowedWake`), [강제로 가져오기](`takeBack`), 세션 닫힘(`closed`), 참여자 빼기(`dropParticipant`), 같은 대화의 새 세션이 이어받기(`reconnected`, `carry`, `sessionNow`), 이미 사람에게 간 요청(`requestPending`), 오래 요청이 없는 대화 빼기(`PRESENCE_IDLE_MS`, `presenceIdleMs`, `watchIdle`, `keeps`, `conversations`).
- `packages/core/src/cursor/presence.ts`: 사람의 화면 수(`Presence`).
- `packages/core/src/auth/participants.ts`: 원격 참여자(`Participants`), 이름 검사(`participantName`), 참여자 API 를 받는 조건(`participantsRefusal`), 이 컴퓨터의 참여자인가(`onThisComputer`), `local_only` 의 글(`LOCAL_ONLY_TEXT`), 원격에게 가는 거절에서 폴더 경로 빼기(`withoutFolderPath`).
- `packages/core/src/engine/engine.ts`: 쓰기 검사(`requireCursor`, `cursorGate`, 같은 대화가 다시 보낸 쓰기의 거절 글 포함), 중개기 결과의 쓰기(`apply` 의 `relayCallSeen`), 화면의 커서 버튼(`cursorAction`), [강제로 가져오기](`takeCursorBack`, `cursorLog`), 붙어 있는 참여자(`presenceRows`), 원격 참여자의 갈래(`joinWork`), 켜고 끄는 값(`cursorOn`).
- `packages/core/src/start.ts`: `AIC_CURSOR` 를 읽어 켜고, `cursorLog` 를 코어의 기록으로 보낸다.
- `packages/core/src/activity/activity.ts`: 보낸 선택을 맡은 대화(`claimSelection`, `CLAIMS_KEPT`).
- `packages/core/src/mcp/mcp.ts`: 대화 정보(`connection`), `done` 처리(`releaseCursor`), 요청 싣기(`cursorRequests`), 요청마다 `touch`, 원격 AI 의 거절과 빼기(`local`, `localOnlyError`, `remoteReply`).
- `packages/core/src/reads/reads.ts`: `read_concept` 와 `read_changes` 의 다시 읽기(`reread`), `/instances` 와 `describe_document` 의 `cursor` 와 `presence` 칸.
- `packages/core/src/switch/switch.ts`, `packages/core/src/undo/undo.ts`, `packages/core/src/link/links.ts`: 옮기기, 사람의 되돌리기, 외부 연결 갱신과 관찰의 커서 검사(`Links.requireEditing`).
- `packages/core/src/host/server.ts`: `POST /api/documents/:id/cursor`, 대기 읽기의 `cursor` 칸과 받는 대화 가르기(`cursorOwner`), 참여자 API(`handleParticipants`), 접속 구분자를 거둘 때 연결 끊기(`cutConnections`), 알림 연결의 붙어 있는 표시, MCP 세션이 닫힐 때 `cursors.closed`, 세션이 열려 있는지(`connectionOpen`, `liveSession`), Codex 대화 번호를 적고 이어받기(`noteThread`, `linkCodexThread`, `idleSession`, `x-aic-codex-thread` 머리글 읽기), 원격의 거절과 빼기(`localCaller`, `localOnly`, `startFor`, `remoteAdvisory`, `forRemote`).
- `packages/core/src/store/routing.ts`: 열린 모든 저장소의 참여자(`allParticipants`), 접속 구분자 거두기(`revokeKeysOf`), 접속 구분자가 있는 참여자(`keyedParticipants`).
- `packages/cli/src/watch.ts`, `packages/cli/src/watch-codex.ts`: [허락] 의 깨우는 글(`cursorWakeLine`, `codexWakeMessage` 의 `cursor`).
- `packages/core/src/link/relay.ts`: 그 화면의 최근 성공한 호출(`callSeen`, `RELAY_SEEN_MS`).
- `packages/core/src/host/start-guide.ts`: 머리글 이름과 대화 번호 모양 검사(`CODEX_THREAD_HEADER`, `codexThreadOf`).
- `packages/cli/src/bridge.ts`: 끝날 때 세션 닫기(`endSession`, `END_SESSION_TIMEOUT_MS`), 대화 번호 머리글(`bridgeHeaders`).
- `packages/protocol/src/index.ts`: `CursorView`, `CursorRequestView`, `PresenceView`, `WaitingCursor`.
- `packages/host-ui/src/host.js`: 위쪽 줄의 버튼과 표시(`renderCursorTop`), 커서를 쥐고 있다는 줄(`renderCursorNote`), 띠(`renderBand`, `personBandParts`), 기다림 상자(`renderWaitBox`), [강제로 가져오기](`takeCursor`), 커서 버튼(`sendCursorAction`), 참여자 칸(`participantsView`), 주 화면 다시 올리기, 원격 화면에서 숨기기(`localScreen`, `applyLocalScreen`).
- 시험: `tests/conformance/cursor.test.ts`, `tests/conformance/cursor-people.test.ts`, `tests/e2e/cursor.test.ts`, `tests/e2e/participants.test.ts`, `tests/e2e/local-only.test.ts`(이 컴퓨터에서만 하는 일), `tests/e2e/host-lang.test.ts`(화면의 글), `tests/e2e/selection-claim.test.ts`(보낸 선택을 맡는 대화), `packages/cli/src/bridge.test.ts`, `tests/browser/tips.check.mjs`(커서를 쥐고 있다는 줄), `packages/cli/src/watch.test.ts`([허락] 의 깨우기), `tests/conformance/relay.test.ts`(중개기 결과의 쓰기), `tests/conformance/cursor-sessions.test.ts` 와 `tests/e2e/cursor-sessions.test.ts`(같은 Codex 대화의 새 세션, 오래 요청이 없는 대화, 다시 보낸 쓰기의 거절 글).

## 결정 기록

- [032 33절 커서](../history/032_common_protocol_detail_design.md)(1번부터 12번까지)
- [032 47절 참여자를 하나하나 구분하는 커서](../history/032_common_protocol_detail_design.md)와 47.1절(구현에서 정한 것), [draft_participant_cursor.md](../history/draft_participant_cursor.md)
- [032 3.4절 옮기기 제안, 답, commit](../history/032_common_protocol_detail_design.md)
- [032 22절 9번 사람의 옮기기는 요청 하나](../history/032_common_protocol_detail_design.md)
- [032 40절 팁](../history/032_common_protocol_detail_design.md)
- [032 42절 사람의 되돌리기와 다시 하기](../history/032_common_protocol_detail_design.md)
- [999 3.1절 여러 플러그인과 history transaction](../history/999_decisions.md)
- AiAkiv evt_c5cebb7dc0d8432fb755822ed71351e6(2026-11-22, 커서 개념과 첫 단계), evt_6e8a17d1eb424d1cac5bfbda4132296e(2026-11-22, 둘째 단계), evt_5345804c57b84947a970c991fd8379d6(2026-11-22, 나머지), evt_4a7b81246f07400ba527847df0fda190(2026-11-25, AI 의 옮기기), evt_08ba3c564d62477db9c11fdee232825d(2026-11-25, "AI 작업 중" 띠), evt_55b40fcb04b1476f92ad163faf3e1975(2026-12-01, 여러 AI 검토), evt_1e5205aacf804655b6ea22b1a6a0cc83(2026-12-01, 대화마다 나누기), evt_34d1d9c078a1475d842b8a33b475ad1f(2026-12-06, 한 작업에서는 한쪽만 고친다)
