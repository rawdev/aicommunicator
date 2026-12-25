# 화면(플러그인 인스턴스)과 옮기기

AIC 의 작업 하나에는 화면이 여럿 있을 수 있다. 화면 하나는 플러그인 하나를 그 작업에 들인 것이고, 코드와 기록에서는 이것을 인스턴스라 부른다(`p1`, `p2` 같은 id). 예를 들어 소설 작업에 스토리 목록, 작업 트리, 마인드맵 화면을 함께 둘 수 있다. 사람은 한 번에 한 화면만 고치고, 다른 화면에서 일하려면 그 화면으로 옮긴다. AI 는 옮기지 않고도 활성 개념 화면 어디든 고칠 수 있다(2절 1번). 이 문서는 화면을 더하고, 이름을 바꾸고, 옮기고, 읽기만 하며 보고, 묶고, 지우고, 보관하는 방법을 적는다. 사람은 호스트 화면(브라우저)의 왼쪽 화면 목록으로, AI 는 MCP 도구로 이 일을 한다. 플러그인은 이 일에 관여하지 않는다.

누가 지금 고치는지(커서)는 [cursor.md](cursor.md) 에, 호스트 화면 전체의 구성은 [host-screen.md](host-screen.md) 에, MCP 도구 목록은 [ai-tools.md](ai-tools.md) 에 있다.

## 1. 인스턴스의 종류와 편집 인스턴스

1. **종류.** 인스턴스는 두 가지다.

   | 종류 | 패키지 | 논리가 도는 곳 | 소유한 record |
   | --- | --- | --- | --- |
   | 개념 플러그인 | `aic.story`, `aic.mindmap` 같은 패키지 | 격리 실행기(QuickJS) | 있다 |
   | 외부 연결 | `aic.link`. 코어에 들어 있다 | 코어(Node)의 MCP 클라이언트 | 없다 |

   외부 연결 인스턴스의 record 내용은 `{ package: "aic.link", version, dataVersion: 1, active: true, connection: "<연결 이름>", title }` 이다. 주소, 명령, 인증 정보는 record 에 넣지 않는다.
2. **인스턴스 record.** 인스턴스 record 는 코어가 소유하고 공통 history 에만 있다. 그래서 부딪힘(같은 record 를 둘이 다르게 고친 것)이 생기지 않는다. 인스턴스를 더하거나 이름을 바꾸거나 지우는 일은 모두 kind `instance` 인 공통 revision 하나로 바로 들어간다.
3. **편집 인스턴스.** 작업마다 지금 고치는 인스턴스가 하나 있다. 따로 저장하지 않고, 공통 history 의 마지막 `switch` revision 의 목적지로 정한다. `switch` 가 없으면 작업을 만들 때의 첫 인스턴스다. `restore`(되돌리기)는 `switch` 를 다시 실행하지 않으므로 편집 인스턴스를 옮기지 않는다. 내용만 되돌리고 화면은 그대로 두라는 결정 때문이다.

## 2. 편집 인스턴스와 상관있는 요청

1. **개념 record 를 쓰는 조작은 활성 개념 화면 어디로나 간다(rawdev 2026-12-11).** `apply_operation` 의 플러그인 조작은 `instance` 를 빼면 편집 인스턴스로 간다. `instance` 에 다른 활성 개념 화면의 id 를 주면 옮기지 않고 그 화면을 바로 고친다. `import_data` 의 실제 들이기도 `instance` 로 같게 고치고, `restore` 는 `instance` 칸 없이 모든 활성 화면의 record 를 되돌린다. 편집 인스턴스는 그대로이고 사람의 화면도 옮겨 가지 않는다. 편집 인스턴스가 아닌 화면을 고친 AI 의 응답에는 `edited`(화면마다 `{ id, title, package }`)와 한 줄의 `editedNote` 가 붙고, 화면 목록은 그 화면에 "AI 가 고침" 표시를 단다(7절 7번). 사람이 바뀐 곳을 보게 하려면 AI 는 그 화면의 record 로 `show_on_screen` 을 부른다(6절 6번). 그 화면의 조작 모양은 `describe_document` 에 `operations` 와 `instance` 를 함께 주어 받는다([ai-tools.md](ai-tools.md) 2.1절).
   - **거절하는 것.** 지운 화면은 `instance_inactive`, 보관 작업으로 옮긴 화면은 `moved` 로 거절한다. 외부 연결 화면을 `instance` 로 주면 고칠 개념이 없으므로 `INVALID_INPUT` 이다. 편집 인스턴스가 외부 연결인데 `instance` 를 빼면 `INVALID_STATE`, 이유 `not_editing_instance` 이고, 응답에 지금 편집 인스턴스(`editing`)를 담으며, 거절 글은 고칠 개념 화면의 id 를 `instance` 로 주라고 적는다.
   - **커서.** 다른 화면을 고쳐도 개념을 고치는 쓰기이므로 작업의 커서를 쥔다([cursor.md](cursor.md) 4절).
   - **사람.** 코어의 검사는 사람의 요청에도 같다. 다만 화면에서 사람이 고치는 곳은 주 화면(편집 인스턴스)뿐이고 보기 탭은 그대로 읽기만 된다(6절). `edited` 와 "AI 가 고침" 표시는 AI 의 쓰기에만 붙는다.
   - **까닭.** 예전에는 다른 화면을 가리킨 플러그인 조작을 `not_editing_instance` 로 거절하고, `propose_switch` 로 그 화면으로 옮긴 뒤 고치게 했다. rawdev 가 2026-12-11 에 이것을 바꾸었다. AI 가 플러그인을 옮겨 다니면 사람은 어차피 따라가지 못하므로 편집 인스턴스만 고친다는 규칙이 큰 의미가 없었고, AI 가 바로 고치고 고친 곳을 사람에게 보이는 편이 낫다는 판단이다. `propose_switch` 는 남아 있고, 사람에게 화면을 띄워 줄 때 쓴다(5.3절).
2. **어디서나 되는 것.** 메모, 링크, 작업 의도(`core.memo.*`, `core.link.*`, `core.intent.set`), 읽기(`read_concept`, `read_changes`, `read_selection`, `read_reports`, 결과물 읽기), 생성(`begin_generation`, `finish_generation`), 인스턴스 더하기와 이름 바꾸기, `restore`, 조작 없이 부딪힘만 푸는 요청이다. 스티커를 붙이고 떼는 것은 플러그인의 조작이라 1번을 따른다. 스티커를 붙일 record 가 있는 화면을 `instance` 로 주고, 빼면 편집 인스턴스로 간다.
3. **외부 연결 도구.** `send_artifact`, `update_representation`, `observe_representation` 과 `read_link` 의 `refresh` 는 그 외부 연결 인스턴스가 편집 인스턴스일 때만 된다. 아니면 `not_editing_instance` 이고, 글은 `propose_switch` 로 옮기라고 한다.
4. **옮긴 뒤 늦게 온 요청.** 기준 revision(`base`)을 받는 모든 쓰기 요청은 그 기준이 마지막 `switch` revision 보다 앞이면 `INVALID_STATE`, 이유 `switched_since_base` 로 거절한다. 응답에 그 `switch` 와 `editing` 을 담는다. 인스턴스가 같은지만 보면 p1 에서 p2 로 갔다가 p1 으로 돌아온 사이에 늦게 온 요청이 통과하므로, `switch` revision 을 구간의 경계로 쓴다. 같은 요청 id 로 다시 보낸 요청은 이 검사보다 먼저 원래 응답을 돌려준다.

## 3. 화면 더하기

1. **AI 가 더한다.** MCP 도구 `add_instance` 의 입력은 `document`, `request_id`, `base_revision`, 그리고 `package`(개념 플러그인) 또는 `connection`(외부 연결), 선택 칸 `title`, `group` 이다. `title` 을 빼면 플러그인 이름이나 연결 이름이 된다. 성공 응답의 `aiGuide` 가 더한 화면의 사용법이다.
2. **사람도 화면에서 더한다(rawdev 2026-12-19).** 왼쪽 화면 목록 제목 줄의 [화면 추가] 아이콘(화면 모양에 + 그림)을 누르면 제목 줄 바로 아래에 이 컴퓨터에 설치한 개념 플러그인 목록이 열린다. 알림으로 막은 플러그인, 이 운영체제에서 돌지 않는 플러그인, 외부 연결은 목록에서 빠진다. 고르면 플러그인 이름으로 빈 화면을 더한다. 지금 고치는 화면이 그룹에 있으면 새 화면을 같은 그룹에 넣고, 새 화면으로 옮긴다. AI 에게 말해서 더할 수도 있다("마인드맵을 더해 줘").
   - **요청.** `POST /api/documents/<id>/instance-add` 이고 입력은 `{ requestId, base, package, title?, group? }` 이다. 같은 주소의 `GET` 은 고를 수 있는 목록을 준다. 사람 키만 받고 AI 키는 403 이다. `group` 은 있는 그룹의 id 만 받는다.
   - **커서.** AI 나 다른 사람이 커서를 쥐었으면 다른 사람의 쓰기처럼 거절하고 요청을 접수한다. 커서가 비어 있어도 쥐지 않는다. 쥐면 사람이 [완료] 를 누를 때까지 AI 가 새 화면을 채우지 못하기 때문이다.
   - **운영체제.** 코어는 운영체제를 이유로 막지 않고, 목록에서만 뺀다.
3. **처리.** 다른 요청과 같이 요청자가 본 기준까지 합친 뒤, 인스턴스 record 와 그 플러그인의 처음 record(`initialize`)를 kind `instance` 인 revision 하나로 공통 history 에 바로 넣는다. 더한다고 옮겨지지 않는다.
4. **외부 연결.** `connection` 은 이 컴퓨터의 연결 정의 파일에 있는 이름이어야 하고, 없으면 `TARGET_NOT_FOUND` 다. AI 는 연결을 만들지 못하고 있는 것을 고를 뿐이다.
5. **새 플러그인.** 코어는 켤 때 한 번 플러그인 폴더를 읽는다. 새로 설치한 플러그인은 코어를 다시 켠 뒤에야 `list_plugins` 에 나오고 더할 수 있다.
6. **AI 의 할 일.** GUIDE 는 다른 플러그인이 더 맞아 보이면 사람에게 무엇을 할 수 있는지 말하고, 동의를 받은 뒤 더하라고 적는다. 묻지 않고 더하지 않는다.
7. **AI 가 아는 방법(rawdev 2026-12-19).** 다른 참여자가 더한 개념 화면은 `read_changes` 의 그 줄 끝에 `Read how to use the new screen <id> with describe_document guides: ["<패키지>"]` 가 붙는다. AI 가 스스로 더한 화면과 외부 연결 화면에는 붙지 않는다.

## 4. 이름 바꾸기

한 작업에 같은 플러그인의 화면을 여럿 두면 이름으로 쓰임을 구별해야 한다. 그래서 더한 뒤에도 사람과 AI 모두 이름을 바꿀 수 있다.

1. **요청.** `{ requestId, base, instance, title }`. `title` 은 앞뒤 공백을 지우고 비어 있지 않아야 하며 80자까지다(`INSTANCE_TITLE_MAX`). 지금 이름과 같으면 `INVALID_INPUT`, 이 작업의 인스턴스가 아니면 `TARGET_NOT_FOUND` 다.
2. **처리.** 기준까지 합친 뒤 인스턴스 record 의 `title` 만 바꾸는 kind `instance` revision 을 공통 history 에 바로 넣는다. cause 는 `renameInstance: { instance, from, title }` 이다. 편집 인스턴스가 아니어도 되고, 옮기지 않으며, 커서와 상관없다.
3. **AI.** MCP 도구 `rename_instance`(document, request_id, base_revision, instance, title). GUIDE 는 같은 플러그인의 화면이 여럿이면 쓰임을 알 수 있는 이름을 사람에게 권하라고 적는다.
4. **사람.** 왼쪽 화면 목록의 줄마다 [이름] 버튼이 있고, 누르면 그 줄이 입력칸과 [저장], [취소] 로 바뀐다. Enter 는 저장, Esc 는 취소다. 호스트 API 는 `POST /api/documents/:id/instance-title` 이다(`requestId` 는 빼면 코어가 만든다). 기준은 화면이 아는 마지막 revision 이다. 이름 바꾸기는 사람이 AI 의 변경을 보았다고 확인하는 일이 아니라서 그린 기준을 요구하지 않는다.

## 5. 옮기기

옮기기는 편집 인스턴스를 바꾸는 일이다. 제안 하나에서 시작해 commit 이나 취소로 끝난다. 제안은 개념이 아니라 진행 기록이므로 `switch_proposals` 표에 두고(과정은 `switch_proposal_events` 에 쌓는다), commit 만 history 에 `switch` revision 으로 남는다. `switch` revision 은 바뀐 record 가 없는 제어 기록이고, cause 에 `{ proposal, from, to, mode, proposedBy, pendingHuman, reason? }` 을 적는다.

### 5.1 옮기는 방식

| mode | 누가 | 언제 |
| --- | --- | --- |
| `direct` | 사람 | 사람이 화면 목록에서 목적지를 고르면 AI 의 확인 없이 그 요청 하나로 옮긴다 |
| `ai_direct` | AI | 커서를 쓰는 코어에서 AI 가 `propose_switch` 를 보내면 사람의 동의 없이 그 요청 하나로 옮긴다 |
| `agreed` | 사람의 동의 | AI 의 제안이 열려 있을 때 사람이 띠의 [옮기기] 를 누른다 |
| `without_ai` | 사람 | AI 의 확인을 기다리던 제안에서 사람이 [그만 기다리기] 를 누른다 |

### 5.2 사람의 옮기기(`direct`)

1. 사람이 왼쪽 화면 목록에서 화면 이름을 누르면 옮긴다. 지금 고치는 화면과 지운 화면은 누를 수 없다. 호스트 API 는 `POST /api/documents/:id/switch` 에 `{ to, base }` 이고, `base` 는 화면이 마지막으로 다시 읽고 그린 revision 이다.
2. 저장 작업은 재전송 확인, 기준 검사, 요청의 기준까지 AI 의 변경 합치기, 화면의 기준까지의 AI 변경을 공통에 넣기, `switch` revision 더하기 차례다.
3. 사람의 아직 공통에 들지 않은 변경은 지우지 않고 사람의 몫으로 남겨 cause 의 `pendingHuman` 에 적는다. AI 의 다음 요청에서 공통에 든다.
4. 화면이 그린 기준 뒤에 AI 의 변경이 있으면 `stale_view` 로 거절하고 아무것도 저장하지 않는다. 사람이 아직 보지 못한 AI 변경을 확인한 것으로 치지 않기 위해서다. 화면은 다시 읽어 그린다.
5. 풀리지 않은 부딪힘이 있으면 옮기지 않고 제안을 `needs_resolution` 으로 남긴다(보류한 방식 `direct`). 부딪힘을 푼 뒤 사람이 띠의 [옮기기] 를 다시 누른다.
6. AI 가 아직 커서를 쥐고 있으면 사람의 옮기기는 `cursor_with_ai` 로 거절된다([cursor.md](cursor.md)).
7. **까닭.** 예전에는 사람의 옮기기도 AI 의 확인을 기다렸는데, 사람이 누른 뒤 옮김이 저장되기까지 SQLite 에서 8초에서 10초, 원격 PostgreSQL 에서 약 16초가 걸렸고 대부분이 AI 를 깨워 답을 받는 시간이었다. 사람의 작업을 AI 가 그때그때 알 필요는 없고 다음 요청에서 알면 된다고 rawdev 가 정했다(2026-11-22). 이 방식에서 AI 가 하던 일을 마칠 틈과 반대 이유를 말할 기회는 없어진다.

### 5.3 AI 의 옮기기(`ai_direct`)

1. AI 는 `propose_switch`(document, request_id, base_revision, to, reason)를 부른다. 요청의 기준까지 사람의 변경을 합치고, 커서를 쥐면 같은 요청에서 바로 commit 한다. 응답의 `switched` 가 true 면 옮겨진 것이다.
2. 사람이 [가져오기] 로 커서를 가져간 뒤라면 다른 쓰기와 같이 `cursor_taken` 으로 거절된다. 그래서 "사람이 고치지 않는 상태" 는 "AI 가 커서를 쥘 수 있는 때" 로 가린다.
3. `reason` 은 cause 의 `reason` 에 실린다. AI 가 읽는 옮김의 글은 `Switch: from p1 to p2 (switched by the AI, h40). Reason: ...` 이고, 호스트는 옮겨진 화면의 상태 줄에 "AI 가 이 화면으로 옮김(이유)" 를 적는다.
4. 풀리지 않은 부딪힘이 있으면 옮기지 않고 제안을 `needs_resolution`(보류한 방식 `ai_direct`)으로 남기며 `switched` 는 false 다. 푼 뒤 AI 가 `propose_switch` 를 다시 보내면 앞 제안을 `replaced` 로 닫고 바로 옮긴다. 사람이 띠의 [옮기기] 를 누르면 `agreed` 로 옮긴다.
5. 옮긴 뒤 사람의 화면은 AI 의 다른 고침과 같이 "AI 작업 중" 띠와 [가져오기] 를 보이고 읽기만 된다.
6. GUIDE 는 `propose_switch` 를 사람에게 화면을 띄워 줄 때만 쓰라고 적는다. 다른 화면을 고칠 때는 옮기지 않고 `instance` 를 준다(2절 1번, rawdev 2026-12-11). 그 전에는 사람이 시킨 일에 그 화면이 필요할 때만 옮기라고 적었다. 옮겨졌는지는 응답의 `switched` 로 안다(1번).
7. **까닭.** rawdev 가 2026-11-25 "사용자가 편집하지 않는 상태라면 ai 가 플러그인을 옮기는 것을 굳이 사용자의 허락을 받을 필요 없어" 라고 정했다. 예전에는 AI 의 옮기기도 사람의 동의를 기다렸다.

### 5.4 커서를 끈 코어의 옮기기

`AIC_CURSOR=off` 로 켠 코어와 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)에서는 AI 가 고치는 중임을 사람에게 알릴 방법이 없으므로 예전 방식이 남아 있다.

1. AI 의 `propose_switch` 는 제안 `waiting_human` 을 연다. 사람이 띠의 [옮기기] 를 누르면 `agreed` 로 commit 하고, [그대로 두기] 를 누르면 `declined` 로 닫는다. 동의는 사람이 화면에서만 한다. 대화의 말이나 AI 의 도구 호출만으로는 commit 하지 않는다.
2. `answer_switch`(document, request_id, base_revision, proposal, accept, reason)는 상태가 `waiting_ai` 인 제안에만 쓴다. AI 가 반대한 제안이나 옛 코어가 남긴 제안이다. AI 는 반대 이유를 남길 뿐 옮기기를 막지 못한다.
3. 사람이 [그만 기다리기] 를 누르면 화면의 기준까지 받은 AI 의 변경을 공통에 넣고 `without_ai` 로 commit 한다. AI 가 아직 보지 않은 사람의 변경은 남기고 "AI 확인 없이 옮김" 으로 보인다.
4. 화면이 보내는 답(`agree`, `stop_waiting`)은 그린 기준(`base`)을 담고, 그 뒤에 AI 의 변경이 있으면 commit 하지 않고 "새 AI 변경이 있습니다" 를 돌려준다. `decline` 과 `cancel` 은 본 것을 확인하는 답이 아니라서 그린 것이 없어도 보낸다.

### 5.5 열린 제안의 규칙

1. 열린 제안(`waiting_human`, `waiting_ai`, `needs_resolution`)은 작업마다 하나다. 사람이 새로 옮기면 열린 제안은 누가 시작했든 `replaced` 로 닫힌다. AI 의 제안이 열려 있을 때 AI 가 다시 제안해도 앞 제안이 `replaced` 다.
2. 사람의 제안이 열려 있을 때(부딪힘으로 보류) AI 가 `propose_switch` 를 부르면 `INVALID_STATE`, 이유 `switch_pending` 이다.
3. 제안은 만들 때의 편집 인스턴스와 마지막 `switch` 를 적는다. commit 할 때 둘 가운데 하나라도 바뀌었으면 commit 하지 않고 `cancelled` 로 닫는다.
4. 닫힌 제안(`replaced`, `cancelled`, `declined`, `committed`)에 대한 답은 `INVALID_STATE`, 이유 `proposal_closed` 다.
5. 잘못된 쪽의 답(사람이 `answer_switch` 를 부르거나 AI 의 접속 구분자로 화면 답을 보냄)은 `PERMISSION_DENIED` 다. 지금 편집 인스턴스로 옮기자는 제안은 `INVALID_INPUT`, 꺼진 인스턴스로는 `INVALID_STATE` 다.
6. 열린 제안에 대한 답(띠의 버튼과 `answer_switch`)은 커서와 상관없다.

### 5.6 AI 가 옮김을 아는 방법

- `read_concept`, `read_changes` 의 첫 줄에 지금 편집 인스턴스를 적는다. `describe_document` 는 앞쪽의 `editing` 칸에 적고, 같은 내용의 글 줄(`editingText`)은 2026-12-10 부터 AI 가 받는 모양에서 뺐다([ai-tools.md](ai-tools.md) 1절 10번). 모든 쓰기 응답에 `editing` 칸이, 열린 제안이 있으면 `switch_proposal` 칸이 붙는다.
- `read_changes` 는 `switch` revision 을 `Switch: from p1 to p2 (switched by the person, h40)` 처럼 적는다. 괄호 안은 방식에 따라 `switched by the person`, `switched by the AI`, `agreed by the person`, `switched without AI confirmation`, 그리고 옛 기록의 `proposed by the person, agreed by the AI` 다. 남은 사람의 변경이 있으면 `Changes by the person the AI has not seen yet: ...` 을 붙인다.
- 옮긴 뒤 도착한 AI 의 요청은 `switched_since_base` 로 거절된다. AI 는 `read_changes` 로 옮김을 읽고 `read_concept` 로 새 기준을 얻어 다시 보낸다. 지난 응답 뒤 편집 인스턴스가 바뀌었으면 응답의 안내 글이 `instance` 를 뺀 플러그인 조작은 이제 새 편집 인스턴스로 간다고 적는다.
- `aic bridge` 와 `aic watch` 는 사람의 옮기기로 AI 를 깨우지 않는다. AI 의 답이 필요한 `waiting_ai` 제안만 깨운다.

### 5.7 화면의 띠와 기다림 표시

열린 제안은 위쪽 줄 아래의 띠로 보인다.

| 상태 | 띠의 글 | 버튼 |
| --- | --- | --- |
| `waiting_human`(AI 의 제안) | "AI 가 '<목적지>' 로 옮기자고 합니다. 이유: …" | [옮기기] [그대로 두기] |
| `waiting_human`(사람의 제안에 AI 가 동의, 그 사이 AI 변경 있음) | "AI 가 '<목적지>' 로 옮기는 데 동의했습니다. 그 사이의 AI 변경을 확인한 뒤 누르세요." | [옮기기] [취소] |
| `waiting_ai` | "'<목적지>' 로 옮기려고 AI 의 확인을 기다립니다." AI 가 반대했으면 그 이유 | [그만 기다리기] [취소] |
| `needs_resolution` | "부딪힘을 풀어야 옮길 수 있습니다." | [옮기기] [취소]. [옮기기] 는 부딪힘이 남아 있으면 누를 수 없다 |

사람이 목적지를 고르거나 [옮기기], [그만 기다리기] 를 누르면 "화면을 옮기는 중입니다. 저장소가 멀리 있거나 합칠 AI 변경이 많으면 몇 초 걸릴 수 있습니다" 를 띄운다. 0.5초 안에 끝나면 띄우지 않고, 옮겨지면 새 화면이 옮김의 revision 을 그릴 때까지(길어도 8초) 둔다. 이 동안 코어는 AI 를 기다리지 않는다. 걸리는 시간은 저장소와 문장을 주고받는 횟수와 합칠 AI 변경의 수에 따라 늘어난다. 옮긴 응답을 받으면 화면은 `/screen` 과 `/instances` 를 함께 읽는다.

## 6. 읽기만 하는 보기 탭

다른 화면의 내용을 옮기지 않고 보기만 할 수 있다. 사람의 주 화면이 바뀌는 것은 옮기기뿐이다.

1. 왼쪽 화면 목록에서 지금 주 화면이 아닌 줄의 [보기] 를 누르면 오른쪽 칸의 "보기" 탭에 그 화면이 열린다. 메모함, 결과물 탭과 나란히 있고 칸은 결과물 탭처럼 넓어진다. 탭은 보기를 연 동안만 보이고 [닫기] 로 닫는다. 숨겨 둔 오른쪽 칸은 [보기] 를 누르면 열리고, 보기를 닫으면 다시 숨는다.
2. 개념 인스턴스는 그 플러그인 화면을 두 번째 sandbox iframe 으로 띄우고 `capabilities()` 에 `{ edit: false, selection: false }` 를 준다. `applyOperation` 은 거절이다. 안내 글은 "플러그인의 내용을 보기만 합니다. 수정하려면 메인 화면에서 작업 플러그인을 옮겨야 합니다." 다.
3. 외부 연결 인스턴스의 보기는 호스트가 그린 기본 화면을 처리 버튼과 이유 칸 없이 보인다.
4. 작업을 바꾸면 보기를 닫는다. 보던 화면으로 옮겨 그것이 주 화면이 되면 닫고, 다른 화면으로 옮기면 보기를 다시 읽는다. 지운 화면도 [보기] 로 연다.
5. 한 번에 화면 하나만 볼 수 있다.
6. **AI 가 보인 곳으로 열기(rawdev 2026-12-11).** AI 가 `show_on_screen` 으로 사람이 보고 있지 않은 화면(주 화면도 아니고 보기 탭에 열린 화면도 아닌 것)의 record 를 보이면, 사람의 화면은 그 화면을 보기 탭으로 바로 열고 거기서 강조한다. 편집 인스턴스와 주 화면은 바뀌지 않는다. AI 가 `instance` 로 고친 화면을 사람에게 보이는 방법이다. 알림 연결을 다시 이을 때 읽은 지난 보여 주기는 열지 않고 띠의 [보기] 만 둔다([host-screen.md](host-screen.md) 5절 7번).

## 7. 왼쪽 화면 목록

1. **위치.** 주 화면 왼쪽의 칸 "이 작업의 화면" 이다. 기본 너비는 240px 이고, 오른쪽 끝의 손잡이를 끌거나 손잡이에 초점을 두고 왼쪽과 오른쪽 화살표로 160px 에서 480px 사이(창 너비의 절반까지)로 바꾼다. 두 번 누르면 처음 너비로 돌아간다. 고른 너비는 이 브라우저에만 기억한다(`localStorage` 의 `aic.instancePanel.width`). 창이 800px 이하로 좁으면 주 화면 위에 놓이고 손잡이는 숨는다.
2. **보이기와 숨기기.** 보인 채 시작한다. 칸 머리의 숨김 버튼(`instanceHide`)이나 위쪽 줄 맨 왼쪽의 버튼(`instanceToggle`)으로 숨기면 칸이 모두 사라진다. 숨긴 것은 `aic.instancePanel.collapsed`(숨기면 `1`)에 기억한다. 어느 화면을 쓰고 무엇으로 옮길 수 있는지는 한눈에 보여야 하는 정보라서 숨긴 채 시작하지 않는다(rawdev 2026-11-24).
3. **줄.** 화면마다 한 줄이고, 플러그인 아이콘(없으면 이름의 첫 글자), 이름(id), 플러그인 종류를 보인다. 지금 고치는 화면은 바탕색과 "지금 고치는 중" 으로 구별한다. 화면이 하나여도 목록은 보인다. 줄의 버튼은 [보기], [이름], [그룹], 휴지통 모양의 [지우기] 다. [지우기] 는 지금 고치는 화면과 남은 활성 화면이 하나일 때는 없다.
4. **[화면 추가] 아이콘(rawdev 2026-12-19).** "이 작업의 화면" 제목 줄에서 새 그룹, 고르기, 숨기기 아이콘 앞에 있다(3절 2번). 처음에는 목록 아래의 점선 버튼이었는데 같은 날 제목 줄의 아이콘으로 옮겼다. 제목 "이 작업의 화면" 은 한 줄로 고정되고, 칸이 좁으면 말줄임표로 줄어든다. AI 나 다른 사람이 커서를 쥔 동안, 앞의 요청을 보내는 중, 작업이 없을 때는 누르지 못하고, 툴팁이 그 까닭을 알린다.
5. **목록 아래의 접힌 칸.** "지운 화면 (n)" 과 "보관 작업으로 옮긴 화면 (n)" 이 있다. 해당 화면이 없으면 칸도 없다. "보관 작업으로 옮긴 화면" 의 줄에는 보관 작업을 여는 [열기] 가 있고, 그 보관 작업을 영구 삭제했으면 [열기] 대신 "영구 삭제됨" 을 보인다(10절 9번).
6. 예전의 위쪽 줄 [옮기기 ▾] 메뉴는 열어야만 무엇이 있는지 보여 왼쪽 목록으로 바꿨다(rawdev 2026-11-14). 줄의 아이콘과 플러그인 이름은 화면이 많아져 헷갈리지 않게 더했다(rawdev 2026-11-29).
7. **"AI 가 고침" 표시(rawdev 2026-12-11).** AI 가 편집 인스턴스가 아닌 화면을 고치면(2절 1번) 사람의 화면은 옮겨 가지 않고, 목록에서 그 화면의 이름 옆에 작은 표시 "AI 가 고침"(영어 화면은 "Changed by AI")을 단다. 풍선 도움말은 "AI 가 이 화면을 고쳤습니다. [보기] 로 열면 표시가 사라집니다" 다. 위쪽 줄의 화면 목록 버튼(`instanceToggle`)에도 점을 찍어, 목록을 숨겼을 때도 알 수 있게 한다.
   - **화면이 아는 방법.** 코어는 작업마다, 화면마다 AI 가 편집 인스턴스가 아닌 채로 고친 마지막 revision 을 메모리에만 두고(`aiEditedScreens`), `/instances` 읽기의 `aiEdited` 칸(화면 id 와 revision)으로 준다. 저장하지 않으므로 코어를 다시 켜면 비고 표시도 사라진다. 사람의 변경, 인스턴스와 그룹 record, 코어 record(메모, 링크)만 바꾼 쓰기는 넣지 않는다.
   - **표시가 사라지는 때.** 사람이 그 화면을 주 화면이나 보기 탭으로 보면 그 revision 을 본 것으로 적고 표시를 내린다. 본 것은 그 브라우저 탭의 `sessionStorage` 에 작업마다 둔다(`aic-ai-edit-seen:<작업 id>`). AI 가 그 화면을 다시 고치면 revision 이 바뀌므로 표시가 다시 생긴다. 지금 고치는 화면과 지운 화면에는 달지 않는다.

## 8. 화면 그룹

작업이 커지면 화면도 많아진다. 사람은 화면을 이름을 지은 그룹으로 묶고 접을 수 있다.

1. **record.** 공통 record 종류 `group`(id `g1`, `g2` …, owner 없음)이고 내용은 `{ name, order, suggested }` 다. 인스턴스 record 에 `group` 칸(그룹 id 또는 null)이 있다. 플러그인(`aic.story`)도 자기 record 에 type `group` 을 쓰므로, 코어는 owner 가 없는 것만 화면 그룹으로 보고 id 는 같은 번호를 이어 써서 겹치지 않게 한다.
2. **사람이 만든다.** 그룹을 만들고, 이름을 바꾸고, 풀고(그룹만 지우고 화면은 그룹 밖으로), 화면을 넣고 빼고, 그룹의 차례를 바꾼다. 화면은 줄의 [그룹] 메뉴(그룹 고르기, 그룹 밖으로, 새 그룹)나 끌어 놓기로 넣는다. 호스트 API 는 `POST /api/documents/:id/groups`(`{ requestId, base, action, ... }`, action 은 `add`, `rename`, `remove`, `move`, `confirm`, `order`)이고 사람의 접속 구분자만 받는다. 같은 이름의 그룹은 만들지 않는다(`group_name_taken`). 바꿀 때마다 kind `instance` revision 하나가 생긴다.
3. **AI 는 제안만 한다.** `add_instance` 의 `group` 에 있는 그룹의 id 나 같은 이름을 주면 그 그룹에 넣고, 새 이름이면 `suggested: true` 인 그룹을 만든다. 그룹 id 모양(`g3`)인데 없는 그룹이면 `group_unknown` 으로 거절한다. 화면은 제안된 그룹의 머리를 점선으로 그리고 "AI 가 제안한 그룹" 과 [확정], [풀기] 를 보인다. AI 는 그룹을 만들거나 바꾸는 다른 도구가 없다.
4. **접기.** 그룹 머리를 누르면 접고 편다. 머리에는 이름, 화면 수, [이름], [지우기], [옮기기], [풀기] 가 있다. 접은 상태는 이 브라우저에만 둔다(`aic.instancePanel.folded.<작업 id>`). 지금 고치는 화면이 든 그룹은 접혀 있어도 그 줄은 보인다. 그룹이 있으면 그룹 밖의 화면은 끝의 "그룹 밖" 아래에 나온다.
5. **고르기.** 목록 머리의 [고르기] 를 누르면 줄마다 고르는 상자가 생기고 아래 띠에 [지우기], [옮기기], [그룹으로] 가 나온다.

6. **겹쳐 넣는 폴더(설계, rawdev 2026-12-17, 만드는 중).** rawdev 는 한 작업에 화면을 많이 쓰고, 한 단계의 그룹으로는 모자라다. 그래서 그룹을 폴더 트리처럼 다른 폴더를 담을 수 있는 폴더로 바꾼다.
   - **record.** 그룹 record `{ name, order, suggested }` 에 `parent`(그룹 id, 맨 위면 null)가 더해진다. `parent` 가 없는 그룹은 맨 위 폴더이므로, 지금 있는 작업은 옮기는 작업 없이 그대로 열린다.
   - **깊이.** 폴더는 5단계까지 넣을 수 있다(rawdev 2026-12-17). 폴더가 5단계보다 깊어지게 하는 변경은 거절한다.
   - **사람.** 사람은 폴더 안에 폴더를 만들고, 끌어 놓기나 메뉴로 폴더를 다른 폴더에 옮기고, 이름을 바꾸고, 접고 편다. 폴더를 자기 안이나 자기 아래 폴더 안에 넣는 옮기기는 거절한다. 접은 상태는 4번처럼 이 브라우저에만 둔다.
   - **폴더 지우기.** 2번의 그룹 풀기와 같다. 폴더만 없어지고, 그 안의 화면과 아래 폴더는 한 단계 위로 올라간다. 화면은 지워지지 않는다.
   - **이름.** 폴더 이름은 작업 전체가 아니라 같은 부모 폴더 안의 폴더끼리만 겹치지 않으면 된다. 2번의 `group_name_taken` 규칙이 이렇게 바뀐다.
   - **AI 는 여전히 제안만 한다.** `add_instance` 의 `group` 은 `3D/Episode 1/cuts` 같은 경로도 받는다. 경로에 있는 폴더는 그대로 쓰고, 없는 폴더는 AI 가 제안한 폴더(`suggested: true`)로 만든다. `describe_document` 는 화면을 폴더 경로별로 보인다.
   - **화면.** 왼쪽 목록은 들여 쓴 트리가 된다. 지금 고치는 화면이 든 폴더는 접혀 있어도 그 줄이 보인다.
   - **메모리.** 화면이나 설치한 플러그인이 늘어도 늘 차지하는 메모리는 크게 늘지 않는다. 플러그인 계산은 부를 때마다 새 QuickJS 실행 환경에서 돌고 끝나면 버린다. 브라우저는 지금 고치는 화면과 보기 틀 하나만 읽어 들인다. 코어의 작업 캐시는 모두 합쳐 64MB 를 넘지 않고, 가장 오래 쓰지 않은 작업부터 내보낸다.

## 9. 화면 지우기

1. **지우기는 숨기기다.** 지우면 인스턴스 record 의 `active` 만 `false` 로 바꾸고 그 화면의 record 는 그대로 둔다. 언제든 되살리고, 되살리면 지우기 전과 같은 화면이 돌아온다. record 를 실제로 지우면 그 화면을 고치던 때의 이력 읽기, `restore`, 합치기 뒤의 플러그인 검사, 참조 목록 다시 만들기가 그 인스턴스를 찾다가 실패하기 때문이다.
2. **사람과 AI 가 지우고 되살린다(rawdev 2026-12-12).** 그전에는 둘 다 사람만 했다. AI 는 사람이 시켰거나 동의했을 때만 한다. GUIDE 와 두 도구의 설명이 그렇게 적는다.
   - **사람.** `POST /api/documents/:id/instance-active`, 본문 `{ requestId, base, instance, active }`(여러 화면은 `instances`, 지우기에만)이다. 사람의 접속 구분자만 받고 AI 의 접속 구분자는 403 이다.
   - **AI 의 지우기.** MCP 도구 `remove_instance`(document, request_id, base_revision, instances, close_generations)다. 화면 하나도 여럿도 `instances` 목록으로 주고 revision 하나로 지운다. 거절은 사람의 여러 화면 지우기와 같다(4번). 지금 고치는 화면은 먼저 `propose_switch` 로 옮긴 뒤 지운다.
   - **AI 의 되살리기.** MCP 도구 `restore_instance`(document, request_id, base_revision, instance)다. 한 번에 화면 하나이고, id 는 `describe_document { archived: true }` 의 `archived` 에 있다. 앞 revision 의 내용으로 돌아가는 `restore` 와 다른 도구다. 거절 글이 AI 에게 이 도구를 알리되 사람이 되살리기를 원할 때만 쓰라고 적는다. AI 가 거절을 지나려고 스스로 되살리지 않게 하려는 것이다.
   - **되살리지 않는 경우.** 지운 화면이 아니면 `INVALID_INPUT`, 보관 작업으로 옮긴 화면이면 `moved`, 사람이 목록에서 뺀 화면이면 `unlisted`(8번), 그 화면의 플러그인이 코어에 없거나 데이터 버전이 다르면 `INCOMPATIBLE_VERSION` 이다. 사람과 AI 가 같다.
   - **커서와 기준.** 커서는 보지 않는다([cursor.md](cursor.md) 4절). AI 의 요청은 다른 요청처럼 기준까지 사람의 변경을 먼저 합친다. 그래서 기준 앞에 사람이 그 화면에서 고친 것은 지운 화면에 함께 남고, 기준 뒤에 고친 것이 있으면 `pending_changes` 로 거절한다.
   - **AI 가 방금 고친 화면.** AI 의 변경은 보통 사람의 다음 요청에서 공통에 든다. 지울 화면에 그 AI 의 아직 합치지 않은 변경이 있으면 지우기가 AI 의 변경을 먼저 공통에 합치고 지운다(`mergeOwnOf`). 사람이 화면에서 지울 때 그 요청이 AI 의 변경을 합치는 것과 같다. 합치기는 순서대로 하므로 그 AI 가 다른 화면에서 고친 것도 함께 공통에 든다. 부딪히면 `open_conflicts` 로 거절하고 합치기도 남기지 않는다.
   - **플러그인이 없는 화면(2026-12-25).** 플러그인을 이 컴퓨터에서 뺀 화면도 지운다. 합치기가 들인 변경의 플러그인을 찾는 검사에서 이번에 지울 화면은 뺀다(`checkMergedPlugins` 의 `leaving`). 빼지 않으면 AI 의 합치지 않은 변경이 있는 화면을 지울 수 없고, 사람의 다른 요청도 계속 거절된다. 내용은 남고, 되살릴 때는 그 플러그인이 있어야 한다.
3. **revision.** 지우기와 되살리기는 kind `instance` revision 하나다. cause 는 `deactivateInstance`(여러 화면이면 `deactivateInstances`)와 `activateInstance` 다. AI 는 다른 변경처럼 `read_changes` 와 알림으로 안다. 화면의 변경 요약은 누가 했든 같은 글이고 참여자로 구별한다. `aic bridge` 와 `aic watch` 는 이것으로 깨우지 않는다.
4. **지우지 않는 경우.** `INVALID_STATE` 와 아래 이유로 거절한다. `last_instance` 를 `editing_instance` 보다 먼저 보고, 나머지는 표의 차례다.

   | 이유 | 경우 |
   | --- | --- |
   | `last_instance` | 남은 활성 화면이 이것뿐이다 |
   | `editing_instance` | 지금 고치는 화면이다. 먼저 다른 화면으로 옮긴다 |
   | `pending_changes` | 누구든 아직 공통에 들지 않은 변경이 이 화면의 record 를 바꾼다 |
   | `open_conflicts` | 풀리지 않은 부딪힘이 있다 |
   | `switch_pending` | 이 화면으로 옮기거나 이 화면에서 옮기는 제안이 열려 있다 |
   | `generation_open` | AI 가 이 화면에서 시작하고 끝내지 않은 생성이 있고 `closeGenerations: true` 가 없다 |
   | `transmission_running` | 외부 연결 화면이고 보낸 요청이 아직 끝나지 않았다 |
   | `linked_from` | 남는 활성 화면의 record 에서 시작한 링크가 이 화면의 record 를 가리킨다(rawdev 2026-12-13, [메모, 결과물, 작업의 파일](memos-and-files.md) 1절 9번). 아직 공통에 들지 않은 링크도 본다. 함께 지우는 화면끼리의 링크는 막지 않는다. 링크의 목록 `links` 는 `details` 에, 여러 화면이면 `details.refused` 의 그 화면에 있다. 보관 작업으로 옮기기에는 이 까닭이 없다 |

   여러 화면을 함께 지울 때 하나라도 걸리면 아무것도 바꾸지 않고 `instances_refused` 와 `details.refused: [{ instance, reason }]` 를 돌려준다. 지금 고치는 화면을 지우면서 저절로 옮기지 않는 것은 옮기기 절차를 지우기가 건너뛰지 않게 하려는 것이다.
5. **끝나지 않은 생성.** `generation_open` 이면 거절 답에 `openGenerations: [{ id, participant, startedAt }]` 를 싣는다. 화면은 확인 창에서 함께 닫힌다고 알리고, 사람이 확인하면 `closeGenerations: true` 로 다시 보낸다. AI 는 `close_generations: true` 로 보내고, AI 가 받는 거절에서 `openGenerations` 는 `details.refused` 의 그 화면에 있다. 같은 저장 작업에서 생성을 `closed` 로 바꾸고 지운다. 닫힌 생성에 `finish_generation` 을 보내면 `generation_closed` 로 거절하고, 화면을 되살려도 닫힌 생성은 다시 열지 않는다. 생성을 닫는 다른 방법이 없어 그런 화면을 영영 지울 수 없었기 때문이다.
6. **지운 화면을 읽고 쓰는 규칙.** 쓰기(`apply_operation`, `begin_generation`, 외부 연결 보내기, 옮기기)는 `instance_inactive` 로 거절한다. 읽기(`read_concept`, `read_image`, `read_content` 에 `instance` 로 줌, `read_history`)는 되고, 읽기의 머리 줄에 `removed screen` 이라고 적는다. `restore` 는 지운 화면의 record 를 지금 그대로 두고 요약에 그렇다고 적는다.
7. **화면.** 줄의 휴지통 버튼은 확인 창 "화면 '이름' 을 지웁니다. 화면의 내용은 지워지지 않고 아래 '지운 화면' 에 남아 언제든 되살릴 수 있습니다" 를 띄운다. 접힌 칸 "지운 화면" 의 줄에 [보기] 와 [되살리기] 가 있고, 되살리기는 묻지 않는다. history 까지 완전히 지우는 기능은 없다.
8. **목록에서 빼기(rawdev 2026-12-19).** 다시 볼 일이 없는 지운 화면이 "지운 화면" 칸에 쌓이지 않게 사람이 목록에서 뺀다. 인스턴스 record 에 `unlisted: true` 만 달고 그 화면의 record 와 history 는 그대로 둔다. 1번의 까닭대로 그때의 이력 읽기, `restore`, 합치기 뒤의 검사, 참조 목록 다시 만들기가 그 인스턴스를 찾아야 하기 때문이다. 그래서 7번의 "완전히 지우는 기능은 없다" 는 그대로다.
   - **사람만 한다.** `POST /api/documents/:id/instance-unlist`, 본문 `{ requestId, base, instances }` 이고 화면 하나도 여럿도 revision 하나로 뺀다. 사람의 접속 구분자만 받고 AI 의 접속 구분자는 403 이며 엔진도 사람인지 다시 본다(`person_only`). AI 의 도구는 없다. AI 가 지운 화면을 스스로 감추지 않게 하려는 것이다.
   - **revision.** kind `instance` 이고 cause 는 `unlistInstances: { instances }` 다. 화면의 변경 요약은 "지운 화면 n개를 목록에서 뺌" 이다.
   - **빼지 않는 경우.** 화면마다 지우지 않은 화면이면 `instance_active`, 보관 작업으로 옮긴 화면이면 `moved`, 이미 뺀 화면이면 `unlisted` 다. 하나라도 걸리면 아무것도 바꾸지 않고 `INVALID_STATE`, `instances_refused`, `details.refused: [{ instance, reason }]` 를 돌려준다. 없는 id 는 `TARGET_NOT_FOUND` 다.
   - **뺀 화면.** 되살리지 않는다(사람과 AI 모두 `unlisted` 로 거절, 2번). `describe_document` 의 `archivedCount` 와 `archived` 에 들지 않는다. 읽기(`read_history`, `instance` 로 준 `read_concept`, `read_content`)는 지운 화면처럼 된다. 호스트의 `/instances` 는 그 화면을 `unlisted: true` 와 함께 싣고 화면이 목록에서 뺀다. `restore` 와 되돌리기는 인스턴스 record 를 되돌리지 않으므로 뺀 화면을 되돌리지 않는다.
   - **화면.** "지운 화면" 칸의 줄마다 [목록에서 빼기] 아이콘이, 칸 머리에 [모두 빼기] 가 있다. 둘 다 확인 창 "목록에서만 빠집니다. 화면의 내용과 작업 기록은 남지만, 되살리기는 할 수 없게 됩니다" 를 띄우고 뺄 화면을 적는다. 남은 지운 화면이 없으면 칸이 없어진다.

## 10. 보관 작업으로 옮기기

다시 쓰지는 않지만 버리지도 못하는 화면을 작업 밖으로 옮겨 작업을 가볍게 한다(rawdev 2026-11-30).

1. **보관 작업.** 작업마다 하나이고 처음 옮길 때 만든다. 이름은 "<원래 이름> (archive)" 이고 `documents.archive_of` 에 원래 작업 id 를 적는다. 기본 저장소는 원래 작업과 같은 곳이다. 같은 저장소면 그림 바이트를 digest 로 함께 써서 복사가 없기 때문이다. 처음 옮길 때 사람이 다른 저장소를 고를 수 있다. 보관 작업은 보통의 작업이라 열어 읽고 고칠 수 있다.
2. **사람만 옮긴다.** `POST /api/documents/:id/archive`, 본문 `{ requestId, base, instances, moveId, storage? }`. 거절 조건은 여러 화면 지우기와 같고, 남는 화면의 record 가 옮길 record 를 가리키면 `referenced_by`, 보관 작업의 화면이면 `archive_work`, 외부 연결 화면이면 `link_instance`, 플러그인이 없거나 데이터 버전이 다르면 `plugin_missing` 이다. 휴지통 밖에 보관 작업이 없고 그 작업의 보관 작업이 휴지통에 있으면 새 보관 작업을 만들지 않고 `archive_in_trash` 로 거절한다(9번). 1.1.0 까지 있던 `folder_files`(서버 DB 저장소의 보관 작업으로 작업 폴더의 파일을 쓰는 화면을 옮기지 않음)는 작업 폴더가 저장소 종류와 상관없게 되어 없앴다(8번, [작업 폴더](work-folder.md) 15절 8번). 끝나지 않은 생성이 있는 화면은 먼저 지우기로 닫는다.
3. **두 단계.** 먼저 보관 작업에 옮길 화면의 인스턴스 record, 그 화면 record 의 지금 내용, 그룹을 새 id 로 넣는다(cause `archiveIn`, 옛 id 와 새 id 의 짝 `idMap`). 옛 편집 과정은 옮기지 않는다. 다음으로 원래 작업에서 그 화면의 record 를 지우고 인스턴스 record 를 `{ active: false, movedTo }` 표시로 남긴다(cause `archiveOut`). 둘째 단계가 실패하면 같은 `moveId` 로 다시 부르면 이어서 한다. 그 사이 화면이 바뀌었으면 `changed_during_move` 로 거절한다.
   - **링크의 사본(rawdev 2026-12-11).** 링크([메모, 결과물, 작업의 파일](memos-and-files.md) 1절 9번)는 출발 record 와 대상 하나 이상이 함께 옮겨질 때만 첫 단계에서 보관 작업에 사본을 넣는다. 사본은 새 `lnk` id 를 받고 출발과 대상을 새 id 로 바꾸며, 함께 옮기지 않은 대상은 뺀다. 메모의 표시는 보관 작업에 없는 대상을 글로 바꿀 수 있지만 링크의 대상은 글로 바꿀 수 없기 때문이다. 원래 작업의 링크는 지우지 않고 그대로 두므로, 원래 작업에서는 옮긴 record 가 지워진 대상으로 읽힌다. 링크는 무른 참조라 남는 화면의 링크가 옮길 record 를 가리켜도 `referenced_by` 로 거절하지 않는다.
4. **옮긴 화면.** 원래 작업에서는 쓰기, 읽기, 옮기기, 이름 바꾸기, 지우기, 그룹이 모두 `moved` 로 거절된다. `read_history` 는 거절하지 않고 옮겨 간 곳을 앞에 적는다.
5. **AI 가 보는 것.** `describe_document` 의 화면 목록은 활성 화면만 그룹별로 싣고, 끝에 지운 화면 수(`archivedCount`)와 옮긴 화면 수(`moved`)를 적는다. 2026-12-10 부터 AI 가 받는 모양은 그런 화면이 없으면 두 칸을 싣지 않는다. `describe_document { archived: true }` 는 지운 화면과 옮긴 화면을 싣는다. 사람이 목록에서 뺀 지운 화면은 수와 목록에 들지 않는다(9절 8번). `list_documents` 의 보관 작업에는 `archiveOf` 가 있다.
6. **내보내기.** 원래 작업을 내보낼 때 화면이 보관 작업도 함께 담을지 묻는다(`?bundle=1&archive=1`). 다른 저장소의 보관 작업은 담지 않는다. 작업 폴더의 파일도 넣기로 고르면(`&folder=1`) 보관 작업이 기록한 폴더의 파일도 같은 `folder/` 에 들고, 보관 작업의 결과 파일도 `outputs/` 에 든다([작업 폴더](work-folder.md) 10절 1번, 12절).
7. **아직 없는 것.** 옮긴 화면의 옛 이력 비우기, 보관 작업에서 원래 작업으로 되가져오기, 보관 작업 여럿.
8. **작업 폴더(rawdev 2026-12-03 2단계 지시).** 보관 작업은 제 작업 폴더가 없고 원래 작업의 폴더를 그 작업의 일부로 쓴다([작업 폴더](work-folder.md) 12절). 그래서 한 폴더에 한 작업만 둔다는 거절은 작업과 그 보관 작업 사이에는 없다. 옮긴 화면이 쓰는 폴더 파일의 줄은 경로 그대로 보관 작업으로 옮겨 가 원래 작업의 폴더에서 읽히고, 보관 작업에 새로 넣는 파일과 결과 파일도 원래 작업의 폴더에 쓴다. 어긋남은 작업마다 그 작업의 record 가 가리키는 파일을 지켜본다. 보관 작업에 폴더를 정하면 원래 작업의 폴더가 정해진다. 보관 작업이 작업 폴더를 쓰지 않는 저장소(서버 DB)에 있으면 폴더 파일을 쓰는 화면은 옮기지 않는다(`folder_files`). 그 저장소의 작업은 폴더의 파일을 읽지 못하기 때문이다.
9. **휴지통과 영구 삭제(rawdev 2026-12-11 "휴지통에 두기").** 작업을 휴지통으로 옮길 때 보관 작업은 함께 옮기는 것이 기본이고, 원래 작업을 되살리면 함께 옮긴 보관 작업도 되살아난다([storage.md](storage.md) 4절 10번).
   - **보관 작업이 휴지통에 있을 때.** 화면을 보관 작업으로 옮기려 하면 새 보관 작업을 만들지 않고 `archive_in_trash` 로 거절한다. 나중에 휴지통의 보관 작업을 되살렸을 때 보관 작업이 둘이 되지 않게 하려는 것이다. 사람은 휴지통에서 보관 작업을 되살리거나 영구 삭제한 뒤 다시 옮긴다.
   - **보관 작업을 영구 삭제했을 때.** 원래 작업의 인스턴스 record 에 남은 `movedTo` 는 그대로 두고, 화면에 줄 때 그 보관 작업이 영구 삭제되었으면 `movedTo` 에 `purged: true` 를 붙인다. 화면은 "보관 작업으로 옮긴 화면" 칸의 그 줄에 [열기] 대신 "영구 삭제됨" 을 보인다(7절 4번). 영구 삭제한 작업의 id 는 다시 쓰이지 않으므로 `movedTo` 가 다른 새 작업을 가리키는 일은 없다.
   - 원래 작업은 휴지통 밖에 보관 작업이 있는 동안 영구 삭제하지 않는다(`archive_live`). 보관 작업의 원래 작업(`archive_of`)이 바뀌지 않는다는 약속을 지키려는 것이다.

## 11. 코드 위치

- `packages/core/src/engine/engine.ts`: 인스턴스 더하기(`addInstance`, 사람의 더하기는 `byPerson`, 고를 수 있는 목록은 `addablePlugins`), 이름 바꾸기(`renameInstance`), 지우기와 되살리기(`setInstanceActive`, 여러 화면과 AI 의 지우기는 `deactivateInstances`), 목록에서 빼기(`unlistInstances`), 쓰기가 가는 화면의 검사(`target`, `writeTarget`), 편집 인스턴스가 아닌 화면을 고친 응답(`editedScreens`, `editedNote`)과 그 메모리 기록(`aiEditedScreens`), `switchText`.
- `packages/core/src/switch/switch.ts`: 옮기기 제안, 답, commit(`Switches.propose`, `answer`, `act`).
- `packages/core/src/switch/editing.ts`: 편집 인스턴스, 화면 그룹 record 가리기(`isGroupRecord`).
- `packages/core/src/groups/groups.ts`: 그룹 바꾸기.
- `packages/core/src/archive/archive.ts`: 보관 작업으로 옮기기.
- `packages/core/src/reads/reads.ts`: AI 의 화면 목록, `/instances` 읽기, 다른 참여자가 더한 화면의 안내(`addedScreenGuide`).
- `packages/core/src/mcp/mcp.ts`: `add_instance`, `rename_instance`, `remove_instance`, `restore_instance`, `propose_switch`, `answer_switch`.
- `packages/host-ui/src/host.js`: 왼쪽 화면 목록, 띠, 보기 탭, 그룹, 지우기 확인 창, "AI 가 고침" 표시(`aiEditedMarks`, `markAiSeen`), [화면 추가] 아이콘(`toggleScreenAdd`, `addScreen`, `screenAddBlock`).
- 시험: `tests/conformance/switch.test.ts`, `tests/e2e/switch.test.ts`, `tests/e2e/host-ai-edited.test.ts`, `tests/e2e/instance-remove.test.ts`, `tests/e2e/instance-unlist.test.ts`, `tests/e2e/instance-groups.test.ts`, `tests/e2e/archive-move.test.ts`, `tests/e2e/instance-add.test.ts`, `tests/browser/instance-list.check.mjs`.

## 결정 기록

- [032 3절 인스턴스와 옮기기](../history/032_common_protocol_detail_design.md)
- [032 21절 1번 보기 탭](../history/032_common_protocol_detail_design.md)
- [032 22절 9번 사람의 옮기기는 요청 하나](../history/032_common_protocol_detail_design.md)
- [032 24절 인스턴스 이름 바꾸기](../history/032_common_protocol_detail_design.md)
- [032 27절 왼쪽의 화면 목록](../history/032_common_protocol_detail_design.md)
- [032 33절 10번과 11번 AI 의 제안과 AI 의 옮기기](../history/032_common_protocol_detail_design.md)
- [032 34절 9번 옮기기의 기다림 표시](../history/032_common_protocol_detail_design.md)
- [032 41절 화면 지우기](../history/032_common_protocol_detail_design.md)
- [032 43절 화면 그룹과 보관](../history/032_common_protocol_detail_design.md)
- [999 3.1절 여러 플러그인과 history transaction](../history/999_decisions.md)
- [999 4절 화면과 입력](../history/999_decisions.md)
