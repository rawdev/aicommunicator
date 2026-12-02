# 커서: 지금 누가 고치는가

커서는 작업마다 지금 개념을 고치는 쪽이 누구인지를 하나로 정하는 장치다. 커서가 AI 에게 있으면 사람은 AI 가 끝날 때까지 기다리고(화면은 읽기만 된다), 커서가 사람에게 있으면 AI 의 고침이 기다린다. 사람이 화면에서 하는 일을 AI 가 하나하나 알 필요는 없고, 커서가 넘어갈 때 한 번 맞춘다. 커서를 쓰는 쪽은 셋이다. 호스트 화면의 사람은 띠를 보고 [가져오기] 를 누른다. AI 는 MCP 도구로 고치면서 커서를 쥐고 `done` 으로 돌려준다. 코어는 커서의 상태를 메모리에 두고 커서가 필요한 쓰기를 막거나 넘긴다. 플러그인은 커서를 직접 다루지 않고, 호스트가 주는 `capabilities().edit` 로 읽기만 하는 상태를 안다.

2026-12-01 부터 커서는 AI 참여자가 아니라 AI 대화(MCP 연결) 단위로 쥔다. 이 문서는 그것까지 포함한 지금의 동작을 적는다. 옮기기 자체는 [instances-and-switching.md](instances-and-switching.md), 화면의 띠와 기다림 상자는 [host-screen.md](host-screen.md) 에도 있다.

## 1. 왜 커서를 두었나

- 처음에는 사람과 AI 가 각자의 history 에서 고치고, 사람이 다른 화면으로 옮길 때마다 AI 의 확인을 기다렸다. 사람이 누른 옮기기가 SQLite 에서 8초, 원격 DB 에서 16초 걸렸고 그 대부분이 AI 를 깨워 답을 받는 시간이었다. 같은 문제를 여러 번 다뤘기 때문에 rawdev 가 2026-11-22 에 "누가 고치는지는 커서로 정한다" 고 정했다.
- 커서는 데이터를 지키는 장치가 아니라 차례를 정하는 장치다. 요청마다의 기준 revision 검사(`STALE_BASE`)와 부딪힘(`CONFLICT`) 규칙은 커서와 따로 그대로 남아 있다.

## 2. 상태

1. **무엇을 두나.** 작업마다 커서를 쥔 쪽과 쥔 때를 둔다. 처음에는 사람에게 있다. 사람 쪽은 하나다. 사람의 화면이 여럿이어도 모두 한쪽이다.
2. **메모리에만 둔다.** 커서는 지금 상태일 뿐 기록이 아니므로 AI 의 활동처럼 코어의 메모리에만 두고 저장하지 않는다. 코어를 다시 켜면 모든 작업의 커서가 사람에게서 시작한다(rawdev 2026-12-01 "aic를 시작할때 커서초기화도 넣어줘" 에 대해 이미 그렇다고 확인하고 시험을 더했다, AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83). 코어를 여러 프로세스로 돌리면 프로세스마다 따로이지만, 코어는 언제나 하나로 쓴다(rawdev 2026-12-01 "코어는 무조건 하나야", AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975).
3. **보이는 모양(`CursorView`).** 화면과 응답이 읽는 모양이다.

   | 칸 | 뜻 |
   | --- | --- |
   | `holder` | `"human"` 또는 `"ai"` |
   | `participant` | 쥔 AI 참여자 id. 사람에게 있으면 null |
   | `since` | 지금 쥔 쪽이 쥔 때. 한 번도 넘어간 적이 없으면 null |
   | `app` | 쥔 대화의 앱 이름(MCP `initialize` 의 `clientInfo.name`). AI 에게 있고 MCP 연결일 때만 |
   | `label` | 보이는 이름 `<앱 이름> (conversation <n>)`. MCP 연결일 때만 |
   | `ip` | 쥔 대화의 IP. 이 컴퓨터(loopback)가 아닐 때만 |

4. **어디서 읽나.** 호스트는 `GET /api/documents/:id/instances` 의 `cursor` 칸으로 읽고, 쥔 쪽이 바뀌면 작업의 알림(SSE)에 종류 `cursor` 가 온다. AI 에게는 커서 때문에 거절된 응답의 `cursor` 칸으로 간다.

## 3. 켜고 끄기

1. `aic start` 와 소스의 `main.ts` 가 부르는 `startCore` 는 커서를 켠다. 환경 변수 `AIC_CURSOR=off` 로 켜면 끈다.
2. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은 꺼진 채다. 기존 시험 수백 개가 AI 와 사람이 번갈아 고치는 모양이라서 엔진의 기본값을 끔으로 두었다.
3. 꺼져 있으면 아무 쓰기도 막지 않고, 커서는 늘 사람에게 있는 것으로 보인다. AI 의 `propose_switch` 는 예전처럼 사람의 동의를 기다린다. AI 가 고치는 중임을 사람에게 알릴 방법이 없기 때문이다.

## 4. 커서가 필요한 쓰기

개념을 바꾸는 쓰기만 커서가 필요하다.

| 커서가 필요하다 | 커서와 상관없다 |
| --- | --- |
| `apply_operation` 의 플러그인 조작(화면에서 사람이 고치는 것 포함) | 메모와 작업 의도(`core.memo.*`, `core.intent.set` 만 든 `apply_operation`) |
| `restore`(되돌리기) | 읽기 모두(`read_concept`, `read_changes`, `read_link` 의 `refresh` 포함) |
| 옮기기(AI 의 `propose_switch`, 사람이 화면에서 고른 옮기기) | 생성(`begin_generation`, `finish_generation`) |
| 외부 연결의 갱신과 관찰(`update_representation`, `observe_representation`. 갱신의 `dry_run` 은 빼고) | 인스턴스 더하기, 이름 바꾸기 |
| 사람의 되돌리기와 다시 하기(화면의 Ctrl+Z, Ctrl+Shift+Z) | 열린 옮기기 제안에 대한 답(`answer_switch`, 띠의 [옮기기], [그대로 두기], [그만 기다리기], [취소]) |
| | 보고 처리(`settle_reports`), 작업 파일 더하기(`add_file`), 출력 파일 저장(`save_output`, 화면의 저장 버튼 포함) |
| | 화면 지우기와 되살리기, 화면 그룹, 보관 작업으로 옮기기(모두 사람만 한다) |

- 조작이 섞인 `apply_operation` 은 플러그인 조작이 하나라도 있으면 커서가 필요하다.
- 외부 연결의 보내기(`send_artifact`)는 설계(032 33절 2번)와 GUIDE 에 커서가 필요한 쓰기로 적혀 있다. 그러나 지금 코드(`Links.send` 는 `editingLink` 로 편집 인스턴스만 보고 `requireCursor` 를 부르지 않는다)는 첫 보내기에서 커서를 보지 않는다. 같은 요청 id 로 다시 보낼 때(`Links.again`)만 커서를 본다. 설계와 코드 가운데 어느 쪽이 맞는지 확인이 필요하다.
- 메모와 작업 의도를 빼 둔 것은 AI 가 일하는 동안에도 사람이 생각을 적을 수 있게 하려는 것이다. 화면의 띠도 "메모는 지금도 쓸 수 있습니다" 라고 알린다.
- 호스트는 AI 가 커서를 쥔 동안 사람이 화면에서 작업 파일을 더하는 것을 막는다("AI 가 작업하는 동안에는 파일을 더하지 않습니다"). 코어의 규칙이 아니라 호스트 화면의 동작이다.

## 5. 코어가 쓰기를 보는 차례

커서가 필요한 쓰기가 오면 코어(`Engine.requireCursor`)는 그 요청의 저장 작업 안에서 아래 차례로 본다.

1. 커서가 꺼져 있으면 그대로 지난다.
2. **사람의 요청.** 커서가 AI 에게 없으면 지난다. AI 에게 있으면 `INVALID_STATE`, 이유 `cursor_with_ai` 로 거절한다(6절).
3. **AI 의 요청, 다시 읽어야 하는 대화.** 사람이 커서를 가져간 뒤 이 대화가 아직 다시 읽지 않았으면 `INVALID_STATE`, 이유 `cursor_taken` 으로 거절한다(9절).
4. **AI 의 요청, 다른 대화가 쥔 때.** 다른 AI 대화가 커서를 쥐고 있고 그 대화의 MCP 연결이 아직 코어에 열려 있으면 `INVALID_STATE`, 이유 `cursor_with_other_ai` 로 거절한다(10절).
5. 어느 것도 아니면 이 대화가 커서를 쥔다. 이미 쥐고 있으면 바뀌는 것이 없다.

- 세 거절 모두 아무것도 저장하지 않는다. 응답에 지금 편집 인스턴스(`editing`)와 `cursor` 를 담는다.
- 커서는 이 검사를 지나는 때에 넘어간다. 그래서 검사 뒤에 다른 까닭으로 거절된 요청도 커서를 쥔다. AI 가 고쳐서 다시 보낼 것이기 때문이다.
- 같은 요청 id 로 다시 보낸 요청은 이 검사 앞에서 저장한 원래 응답을 돌려준다.

## 6. AI 로 넘어가기와 사람의 요청 거절

1. **AI 로 넘어간다.** AI 가 커서가 필요한 쓰기를 보내면 커서가 그 AI 대화로 넘어간다. 사람이 대화창에서 시킨 일이기 때문이다. 사람이 화면에서 고치는 중이어도 넘어간다. 커서를 AI 에게 보내는 버튼은 두지 않았다(rawdev 2026-11-22). 사람이 넘겨야만 AI 가 쓰게 할지는 지금 방식으로 써 본 뒤 정한다.
2. **사람의 요청은 거절된다.** 커서가 AI 에게 있는 동안 사람의 커서가 필요한 쓰기는 `cursor_with_ai` 로 거절된다. 코어의 글은 `The AI is working. <label> is editing. The cursor comes back when it finishes. To not wait, press [Take back]. To stop the work, stop the AI in the AI chat. Memos can be used even now` 이고(이름이 없으면 가운데 문장이 빠진다), 호스트는 이 이유를 받으면 자기 글 "<label> 작업 중입니다. 끝나면 커서가 돌아옵니다. 기다리지 않으려면 [가져오기] 를 누르고, 작업을 중지하려면 그 AI 대화창에서 AI 를 중지시킵니다. 메모는 지금도 쓸 수 있습니다" 를 보인다. 되돌리기 버튼이 거절되면 "작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [가져오기] 를 누르세요" 다.
3. **AI 를 멈추는 방법을 따로 알린다.** AIC 는 AI 의 턴을 멈추지 못하고, [가져오기] 는 AI 의 다음 쓰기를 거절할 뿐이다. 그래서 화면은 작업을 멈추려면 AI 대화창에서 AI 를 중지시키라고 적는다(rawdev 2026-11-25).

## 7. 돌려주기(`done`)

1. 작업을 받는 MCP 도구(`document` 칸이 있는 도구)마다 선택 칸 `done` 이 있다. 따로 도구를 두지 않은 것은 AI 가 한 번 더 부르면 그만큼 느려지기 때문이다(`doing` 과 같은 까닭).
2. AI 는 그 턴의 개념 고침이 끝나는 요청에 `done: true` 를 적는다. 요청이 거절되지 않았으면(응답이 오류가 아니고 `ok: false` 가 아니면) 그 요청을 처리한 뒤 커서가 사람에게 돌아간다. 거절된 요청은 AI 가 다시 보낼 것이므로 돌려주지 않는다.
3. 읽기 도구에 적어도 된다. GUIDE 는 마지막 고침에 적지 못했으면 아무 도구나 한 번 `done: true` 로 부르라고(`read_changes` 도 된다), 사람의 답을 기다리려고 턴을 끝낼 때도 돌려주라고 적는다.
4. 커서를 쥔 대화가 적을 때만 돌려준다. 같은 AI 참여자의 다른 대화가 쥔 커서는 그대로다. 쥐고 있지 않으면 아무 일도 없다.

## 8. 저절로 돌려주기

1. AI 는 `done` 을 잊을 수 있다. 커서를 쥔 대화의 요청(어느 작업 도구든)이 5분 동안 없으면 커서가 저절로 사람에게 돌아간다. 쥔 대화가 작업 도구를 부를 때마다 5분을 처음부터 다시 잰다.
2. 시간은 환경 변수 `AIC_CURSOR_IDLE_MS`(밀리초)로 바꾸고, 0 이면 저절로 돌려주지 않는다.
3. 사람이 가져간 것이 아니므로, AI 가 일을 이으면 다시 읽지 않고도 커서를 다시 쥔다.
4. 이 타이머는 코어 프로세스를 붙잡지 않는다.

## 9. 사람이 가져오기

1. 사람은 화면 띠의 [가져오기] 로 언제든 커서를 도로 가져온다. 호스트 API 는 `POST /api/documents/:id/cursor`, 본문 `{ action: "take" }` 이다. 저장하지 않는 상태라 기준 revision 을 받지 않는다. 그 작업의 사람 참여자만 할 수 있고, AI 키로 보내면 `PERMISSION_DENIED`("The person takes the cursor on the screen. The AI gives it back by writing done on its last request")다. 응답은 `{ ok: true, cursor, taken }` 이고, 이미 사람에게 있었으면 `taken` 이 false 다.
2. 가져오면 쥐고 있던 대화와, 코어를 켠 뒤 그 작업에 요청을 보낸 모든 AI 대화가 다시 읽기 전까지 커서가 필요한 쓰기를 하지 못한다(`cursor_taken`). 쥐고 있던 대화 하나만 막으면 다른 대화가 바로 커서를 가져가기 때문이다.
3. 그 대화가 `read_changes` 나 `read_concept` 로 다시 읽으면 풀린다. 다시 읽는 대화의 것만 푼다.
4. 이 표시가 없으면 하던 일을 잇는 AI 의 다음 요청이 커서를 바로 다시 가져간다. 그래서 다시 읽기를 조건으로 둔다.
5. `cursor_taken` 의 글은 `The person took the cursor. This request changed nothing. Stop what you were doing, read what the person changed with read_changes, then tell the person how far you got. Send again only when the person tells you to continue` 이다. GUIDE 도 같은 말을 적는다.

## 10. 여러 AI 대화(2026-12-01)

### 10.1 왜 대화마다 나누나

모든 AI 는 참여자 `ai-1` 하나로 코어에 붙는다. 데이터 폴더의 `keys.json` 에는 사람 키(`human-1`)와 AI 키(`ai-1`)가 하나씩만 있다(AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975). 그래서 rawdev 가 Claude 와 Codex 를 오가며 같은 작업을 고칠 때 코어는 둘을 같은 쪽으로 보았고, 한 대화가 쥔 커서를 다른 대화가 확인 없이 가져가 둘의 변경이 섞였다. rawdev 가 "커서를 통한 멀티 작업 방어를 넣는게 나을 것 같아", "커서에 ip+앱+세션 번호 를 기록하면 안돼?", "그대로 만들어" 라고 정했다. 참여자를 나누는 일(채팅 앱마다 키, 옛 작업에 새 참여자의 branch, 두 AI branch 의 합치기 시험)은 크므로 하지 않고 커서만 대화 단위로 나눈다. 작업 기록은 지금처럼 AI 한 줄이다.

### 10.2 대화를 가리는 방법

1. Claude Code 는 대화마다 `aic bridge` 를 띄워 코어와 MCP 연결을 따로 열고, Codex 도 대화마다 연결을 따로 연다. 그래서 MCP 세션 번호(`Mcp-Session-Id`)가 대화 하나다.
2. 커서를 쥔 쪽에 참여자와 함께 세션 번호, 앱 이름, IP 를 적는다.
   - 앱 이름은 MCP `initialize` 의 `clientInfo.name` 에서 제어 문자를 빼고 60자로 자른 것이고, 비어 있으면 `AI` 다.
   - IP 는 그 MCP 연결을 연 요청의 주소다.
3. 같은 대화인지는 참여자와 세션 번호로만 가린다. 앱 이름과 IP 는 보여 주는 값이다. 앱 이름은 앱이 스스로 알리는 값이라 이 컴퓨터 안의 AI 끼리 차례를 지키는 데 쓰고 보안 장치로 쓰지 않는다.
4. 코어는 127.0.0.1 에서만 받으므로 지금은 IP 가 늘 같다. 그래서 `CursorView` 에는 loopback 이 아닐 때만 `ip` 를 싣는다.
5. 세션 번호가 없는 AI 키의 요청(MCP 가 아닌 호스트 API)은 참여자마다 대화 하나로 본다.

### 10.3 보이는 이름

세션 번호는 길고 뜻이 없어 보이지 않는다. 코어를 켠 뒤 앱마다 처음 본 차례로 번호를 붙여 `<앱 이름> (conversation <n>)` 로 보인다. 예를 들어 `Claude Code (conversation 2)` 다. 번호는 대화가 그 작업에 처음 요청을 보낼 때(또는 커서를 쥘 때) 붙고, 코어를 켠 동안 줄지 않으며, 세션이 닫히면 그 이름은 지운다. 이 이름은 `CursorView` 의 `label` 이고, 화면 띠의 "AI 작업 중" 은 "<label> 작업 중" 이 된다. 사람의 요청을 거절하는 글에도 들어간다.

### 10.4 다른 대화의 쓰기

1. 커서를 쥔 대화가 아닌 AI 대화가 커서가 필요한 쓰기를 보내면, 쥔 대화의 연결이 아직 열려 있는 동안 `cursor_with_other_ai` 로 거절하고 아무것도 저장하지 않는다.
2. 글은 `Another AI conversation, <label>, is editing this work and holds the cursor. This request changed nothing. Wait until it finishes, or ask the person to press [Take back] on the screen, then send again. Memos can be used even now` 이다.
3. 커서가 사람에게 있거나 풀렸으면 먼저 쓰는 대화가 쥔다.
4. `done` 은 쥔 대화가 적을 때만 돌려준다(7절 4번).

### 10.5 커서가 풀리는 때

| 계기 | 결과 |
| --- | --- |
| 쥔 대화가 `done: true` 를 적은 요청이 성공 | 사람에게 돌아간다 |
| 쥔 대화의 요청이 5분 없음 | 사람에게 돌아간다. 다시 읽지 않아도 다시 쥘 수 있다 |
| 사람의 [가져오기] | 사람에게 돌아간다. 그 작업에 요청을 보낸 모든 대화가 다시 읽어야 쓴다 |
| 쥔 대화의 MCP 세션이 코어에서 닫힘 | 사람에게 돌아간다. 다시 읽으라는 표시는 붙이지 않는다 |

1. **세션이 닫히는 때.** 코어가 MCP 세션 닫기(HTTP DELETE)를 받거나 코어가 끝날 때다. 대화를 닫거나, 앱이 MCP 를 다시 붙이거나, bridge 가 다시 연결하면 생긴다. 다시 붙은 같은 대화가 "다른 대화가 고치는 중" 으로 막히지 않게 하려는 것이다.
2. 세션이 닫히면 그 대화의 기록(요청을 보낸 대화 목록, 다시 읽어야 하는 표시, 보이는 이름)도 지운다. 닫힌 세션은 요청을 다시 보내지 못하기 때문이다.
3. 쥔 대화의 연결이 이미 닫혔으면 다른 대화의 쓰기는 거절하지 않고 그 대화가 커서를 쥔다.
4. 연결이 끊긴 것을 코어가 모르면 5분과 [가져오기] 가 남는다.

### 10.6 aic bridge 가 끝날 때 세션을 닫는다

1. Claude Code 와 다른 대화창은 표준 입출력으로 `aic bridge` 를 띄우고, bridge 가 코어의 HTTP MCP 에 잇는다. 대화창은 닫을 때 표준 입력을 먼저 닫는다.
2. bridge 는 표준 입력이 끝나거나 닫히면, 또는 `SIGTERM`, `SIGINT`, `SIGHUP` 신호를 받으면 코어의 MCP 세션을 닫고(DELETE) 연결을 닫은 뒤 끝난다. DELETE 의 답은 1.5초까지 기다린다(`END_SESSION_TIMEOUT_MS`). MCP SDK 의 대화창 쪽이 표준 입력을 닫고 2초 뒤 프로세스를 끄기 때문에 그 안에 끝나도록 정했다. 코어가 꺼졌거나 세션을 모르면(404) 실패를 무시한다.
3. 그래서 대화창을 닫으면 그 대화가 쥔 커서가 바로 사람에게 돌아간다. 예전에는 bridge 가 입력이 끝난 것을 알지 못해 정리 없이 끝났고, 다른 대화가 5분이나 사람의 [가져오기] 를 기다렸다.
4. Windows 의 강제 종료처럼 bridge 가 알 수 없게 끝나면 세션이 닫히지 않으므로 5분과 [가져오기] 가 남는다.

### 10.7 바꾸지 않은 것

사람 쪽(사람의 화면은 모두 한쪽), `AIC_CURSOR=off`, 엔진만 만들어 쓰는 곳, 커서가 필요한 쓰기의 목록, 작업 기록의 참여자는 그대로다.

## 11. 화면

1. **주 화면은 읽기만 한다.** 플러그인은 화면을 올릴 때 `capabilities()` 를 한 번 묻는다. 그래서 호스트는 커서를 쥔 쪽이 바뀌어 플러그인이 받은 편집 가능 여부와 달라지면 주 화면을 다시 올리고, 커서가 AI 에게 있으면 `edit: false` 를 준다. 이때 개념 화면 선택(`conceptSelection`)도 끄므로 화면에서 고르기와 선택 보내기도 하지 않는다. 플러그인을 고치지 않고 모든 플러그인에 같게 적용된다. 다시 올리는 동안 스크롤 위치와 펼친 상태가 처음으로 돌아간다.
2. **띠.** 커서가 AI 에게 있고 열린 옮기기 제안이 없으면 위쪽 줄 아래의 띠 맨 앞에 깜박이는 점과 굵은 글 "AI 작업 중"(이름이 있으면 "<label> 작업 중")이, 이어서 "끝나면 다시 고칠 수 있습니다. 작업을 중지하려면 AI 대화창에서 AI 를 중지시키세요. 메모는 지금도 쓸 수 있습니다." 와 [가져오기] 버튼이 나온다. 버튼의 설명은 "AI 를 기다리지 않고 지금 고칩니다. AI 는 하던 일을 멈추고 다시 읽습니다" 다. 열린 제안이 있으면 제안의 띠가 먼저다.
3. **기다림 상자.** 커서가 AI 에게 있는 동안 띠 아래에 기다림 상자가 열린다. "AI 가 작업한 시간"(커서가 AI 에게 간 때부터), AI 의 마지막 요청(도구를 사람의 말로 적은 것), AI 가 `doing` 칸에 적은 한 줄을 보인다. AI 의 요청이 2분 넘게 없으면 "AI 의 요청이 2분 넘게 없습니다. 끝난 것 같으면 [가져오기] 를 누릅니다" 를 보인다.
4. **팁 줄.** 사람이 AI 를 기다리는 동안이므로 팁 줄이 다시 열린다. 내장 팁 가운데 둘이 커서와 관련 있다("AI 가 작업하는 동안에도 메모는 쓸 수 있습니다.", "AI 가 작업하는 동안 기다리지 않고 지금 고치려면 위쪽 띠의 [가져오기] 를 누르세요.").
5. 화면의 [가져오기] 는 영어 사전에서 파일의 [가져오기] 와 다른 말로 옮기려고 문맥 `cursor` 를 붙여 찾는다(`tIn('cursor', '가져오기')`).

## 12. AI 의 안내문

GUIDE 의 "Cursor" 단락이 AI 에게 알리는 것은 셋이다.

- 한 번에 한쪽만 개념을 고친다. 개념을 고치는 요청(플러그인 조작, restore, propose_switch, 외부 연결의 보내기, 갱신, 관찰)을 보내면 커서가 AI 에게 오고 그동안 사람은 화면에서 고치거나 옮기지 못하고 기다린다. 메모, 작업 의도, 읽기, 생성은 커서와 상관없다.
- 그 턴의 개념 고침이 끝나면 마지막 요청에 `done: true` 를 적는다. 적지 못했으면 아무 도구나 `done: true` 로 한 번 부른다. 돌려주지 않으면 사람이 [가져오기] 를 누르거나 약 5분이 지날 때까지 사람의 화면이 읽기만 된다. 사람의 답을 기다리려고 턴을 끝낼 때도 돌려준다.
- `cursor_taken` 으로 거절되면 하던 일을 멈추고 `read_changes` 로 사람의 변경을 읽은 뒤 어디까지 했는지 사람에게 말한다. 사람이 이어 하라고 할 때만 다시 보낸다.

`cursor_with_other_ai` 를 받았을 때의 행동은 GUIDE 에 따로 없고 거절 글이 알린다(기다리거나 사람에게 [가져오기] 를 부탁한 뒤 다시 보낸다).

## 13. 남은 것과 한계

1. 커서를 쥔 쪽이 바뀔 때 주 화면을 다시 올리므로 스크롤 위치와 펼친 상태가 처음으로 돌아간다. 다시 올리지 않으려면 플러그인에 편집 가능 여부를 도중에 알리는 계약이 있어야 한다.
2. 사람이 화면에서 고치는 중에도 AI 의 요청이 오면 커서가 넘어간다. 사람이 넘겨야만 AI 가 쓰게 하는 방식과, 사람의 마지막 고침에서 얼마 지나지 않았으면 기다리게 하는 방식은 써 본 뒤 정한다.
3. 커서가 넘어갈 때 AI 가 사람의 변경을 모두 읽었는지는 따로 보지 않는다. 지금의 합치기가 요청의 기준까지 합친다.
4. `answer_switch`, [그만 기다리기], `aic watch` 의 옮기기 깨우기는 커서를 끈 코어와 옛 코어가 남긴 제안을 위해 남아 있다.
5. 같은 앱의 같은 대화라도 MCP 연결이 다르면(다시 붙음) 다른 대화로 본다. 그래서 다시 붙을 때 세션을 닫아 커서를 풀도록 했다.
6. 실제 Claude Code 와 Codex 를 오가는 상황으로는 아직 써 보지 않았다. 시험은 MCP 클라이언트 둘과 실제 bridge 자식 프로세스로 했다(AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83).

## 14. 코드 위치

- `packages/core/src/cursor/cursor.ts`: 커서 상태(`Cursors`), 대화를 가리는 열쇠, 보이는 이름, 5분 타이머(`CURSOR_IDLE_MS`, `cursorIdleMs`), 세션 닫힘(`closed`).
- `packages/core/src/engine/engine.ts`: 쓰기 검사(`requireCursor`), 사람의 가져오기(`takeCursorBack`), 켜고 끄는 값(`cursorOn`).
- `packages/core/src/start.ts`: `AIC_CURSOR` 를 읽어 켠다.
- `packages/core/src/mcp/mcp.ts`: 대화 정보(`connection`), `done` 처리(`releaseCursor`), 요청마다 `touch`.
- `packages/core/src/reads/reads.ts`: `read_concept` 와 `read_changes` 의 다시 읽기(`reread`), `/instances` 의 `cursor` 칸.
- `packages/core/src/switch/switch.ts`, `packages/core/src/undo/undo.ts`, `packages/core/src/link/links.ts`: 옮기기, 사람의 되돌리기, 외부 연결 갱신과 관찰의 커서 검사(`Links.requireEditing`).
- `packages/core/src/host/server.ts`: `POST /api/documents/:id/cursor`, MCP 세션이 닫힐 때 `cursors.closed`, 세션이 열려 있는지(`connectionOpen`).
- `packages/cli/src/bridge.ts`: 끝날 때 세션 닫기(`endSession`, `END_SESSION_TIMEOUT_MS`).
- `packages/protocol/src/index.ts`: `CursorView`.
- `packages/host-ui/src/host.js`: 띠(`renderBand`), 기다림 상자(`renderWaitBox`), [가져오기] 버튼(`takeCursor`), 주 화면 다시 올리기.
- 시험: `tests/conformance/cursor.test.ts`, `tests/e2e/cursor.test.ts`, `packages/cli/src/bridge.test.ts`.

## 결정 기록

- [032 33절 커서](../history/032_common_protocol_detail_design.md)(1번부터 12번까지)
- [032 3.4절 옮기기 제안, 답, commit](../history/032_common_protocol_detail_design.md)
- [032 22절 9번 사람의 옮기기는 요청 하나](../history/032_common_protocol_detail_design.md)
- [032 40절 팁](../history/032_common_protocol_detail_design.md)
- [032 42절 사람의 되돌리기와 다시 하기](../history/032_common_protocol_detail_design.md)
- [999 3.1절 여러 플러그인과 history transaction](../history/999_decisions.md)
- AiAkiv evt_c5cebb7dc0d8432fb755822ed71351e6(2026-11-22, 커서 개념과 첫 단계), evt_6e8a17d1eb424d1cac5bfbda4132296e(2026-11-22, 둘째 단계), evt_5345804c57b84947a970c991fd8379d6(2026-11-22, 나머지), evt_4a7b81246f07400ba527847df0fda190(2026-11-25, AI 의 옮기기), evt_08ba3c564d62477db9c11fdee232825d(2026-11-25, "AI 작업 중" 띠), evt_55b40fcb04b1476f92ad163faf3e1975(2026-12-01, 여러 AI 검토), evt_1e5205aacf804655b6ea22b1a6a0cc83(2026-12-01, 대화마다 나누기)
