# 메모, 결과물, 작업의 파일

작업에는 개념 화면의 record 말고도 사람과 AI 가 함께 쓰는 것이 셋 있다. 메모함의 메모, AI 가 개념에서 만든 결과물, 사람이 넣은 파일이다. 여기에 플러그인 화면이 저장하는 출력 파일과 움직이는 결과물을 만드는 재생 순서가 더해진다. 이 문서는 이 다섯이 지금 어떻게 동작하는지 적는다. 메모를 본떠 만든 코어 record 인 링크도 1절과 2절에 함께 적는다. 메모는 사람이 화면의 메모함에서, AI 가 MCP 의 코어 조작으로 쓴다. 결과물은 AI 가 MCP 로 만들고 사람은 결과물 탭에서 본다. 파일과 출력 파일은 사람이 플러그인 화면에서 다루고, 플러그인은 호스트 부름으로 코어에 맡긴다.

## 1. 메모함과 메모

1. **메모는 코어의 기능이다.** 어느 플러그인으로 일하든 같은 메모함을 쓴다. 메모에는 화면의 대상에 대한 것뿐 아니라 추상적인 생각, 할 일, 단순한 아이디어도 적는다. 사람이 묻고 AI 가 답하며 메모함을 함께 쓴다.
2. **기록의 모양.** 메모는 주인이 없는 코어 record 이고 종류는 `memo`, id 는 `memo1`, `memo2`, ... 다. 내용은 `{ text: CoreSegment[] }` 이고, 조각은 글이거나 `{ ref, text }`(대상을 가리키는 표시)다. 메모를 더하고 지운 것도 history 에 남는다.
3. **작업 의도.** 종류 `intent`, id `intent1` 인 코어 record 이고 작업마다 많아야 하나다. 내용은 평문이라 표시를 써도 참조가 되지 않는다. 적을지는 사람이나 AI 의 선택이고, 고르지 않은 작업에는 생기지 않는다. 어느 화면에서나 보이고, 고쳐도 플러그인을 옮기는 일이 아니며, 되돌리기 때 함께 돌아간다. `read_concept` 와 결과물의 재료 글 맨 앞에 나온다.
4. **표시 문법.** 메모 글에서 대상을 `[철수](n1)` 로 가리킨다. 표시 글자를 비우면(`[](n1)`) 그때 대상의 이름을 플러그인의 `resolveTarget` 으로 물어 채운다. 대괄호와 역슬래시를 글자로 쓰려면 `\[`, `\]`, `\\` 로 쓴다. 코어가 자기 파서로 읽어 조각으로 저장하고, AI 에게 내보낼 때도 같은 방식으로 감싸서 읽은 글을 고쳐 보내도 같은 조각으로 돌아온다.
5. **대상의 존재.** 표시가 가리키는 대상은 쓸 때 있어야 한다. 없는 id 면 `TARGET_NOT_FOUND` 다. 코어 record(메모, 의도, 인스턴스)는 가리킬 수 없다. 대상이 나중에 지워져도 메모는 그대로 남는다(무른 참조). 사람의 화면에는 "철수(지워진 node)" 처럼 보이고, AI 읽기에는 `[Alice](n1, deleted node)` 처럼 id 를 남긴 채 적힌다. 이 표시를 그대로 고쳐 보내면 대상이 없어 거절되므로, AI 는 표시를 보통 글로 바꾸거나 대상을 되살린 뒤 고친다. 지워진 대상을 가리키는 record 를 고칠 때 존재 검사를 면제하지 않는 것은 rawdev 의 결정이다(2026-11-06).
6. **메모는 지시가 아니다.** 메모의 생각을 작품에 넣을지는 대화에서 정하고, 정한 것은 개념 화면에 옮긴다. 메모가 미확정이라는 뜻도 주지 않는다.
7. **플러그인 없이 된다.** 메모와 의도는 지금 플러그인이 없거나 불러오지 못해도 읽고 고칠 수 있다. 코어 조작만 있는 요청은 플러그인을 불러오지 않고, 메모함 읽기(`readMemos`)도 플러그인을 부르지 않는다.
8. **작업 개요.** 종류 `brief`, id `brief1` 인 코어 record 이고 작업마다 많아야 하나다(draft_work_reading_note.md, rawdev 2026-12-10). AI 가 다음 대화의 AI 에게 이 작업을 어떻게 읽을지 남기는 평문이고 2,000자까지 받는다(넘으면 `RESOURCE_LIMIT`, 이유 `brief_too_long`). 작업 의도처럼 표시를 써도 참조가 되지 않고, 커서와 상관없이 쓰며, 작업 전체를 restore 하면 함께 돌아간다. 사람의 되돌리기(Ctrl+Z)는 그 화면의 record 만 보므로 작업 개요를 되돌리지 않는다. 결과물의 재료 글, 플러그인에 넘기는 상태(`export_data` 포함), 보관 작업으로 옮기는 것에는 들지 않고, 작업을 파일로 옮기면 함께 간다. 작업 개요만 바꾼 revision 은 `list_documents` 의 `lastChange` 가 건너뛴다. AI 는 `since` 없는 `read_changes` 의 맨 위에서 읽고([AI 도구](ai-tools.md)), 사람은 메모함 탭의 작업 의도 아래에서 접힌 칸으로 보고 고친다([호스트 화면](host-screen.md)).
9. **링크(rawdev 2026-12-11).** 한 화면의 record 하나가 같은 작업의 record 묶음을 가리키는 코어 record 다. 소설을 쓰며 트리, 작업 트리(계획), 마인드맵, 순서도의 가지가 다른 화면의 일부 내용을 가리키고, AI 가 그 부분만 토큰을 낭비하지 않고 빨리 읽게 하려고 두었다. 종류는 `link`, id 는 `lnk1`, `lnk2`, ... 이고 주인이 없다. 내용은 `{ from, targets, label? }` 이다. `from` 은 링크가 나가는 record, `targets` 는 가리키는 record 의 목록이고 여러 화면에 걸쳐도 된다. `label` 은 사람과 AI 가 보는 짧은 이름이다. 링크를 플러그인 record 가 아니라 코어 record 로 둔 것은 플러그인의 데이터를 바꾸지 않아 모든 화면에서 한 번에 되기 때문이다.
   - **가리킬 수 있는 것.** 같은 작업의 화면(플러그인)의 record 만이다. 메모의 표시처럼 코어 record, 화면(인스턴스), 화면 그룹은 가리키지 못한다(`INVALID_INPUT`, 이유 `link_core_record`). 대상마다 그 화면의 플러그인이 좁혀 읽기(`read_concept` 의 `scope`)로 읽을 수 있어야 한다. AI 가 `read_concept` 의 `link` 로 대상을 읽을 때 그 읽기를 쓰기 때문이다. 읽지 못하면 `INVALID_INPUT`, 이유 `link_target_unreadable` 이고 거절 글은 "... cannot be a link target, because its screen cannot read it in a narrowed read: ... Point to a record its screen reads with scope (for example the scene or node that holds it)" 다. 예를 들어 스토리의 줄은 가리키지 못하고 그 줄이 든 장면을 가리킨다. 그래서 링크를 만들거나 대상을 바꿀 때는 대상 화면의 플러그인을 부른다.
   - **대상 아래(subtree)는 두지 않았다.** 대상 아래의 record 까지 가리키는 방법은 코어가 플러그인의 계층을 일반적으로 알 방법이 없어 뺐다(rawdev 2026-12-11 "판단이 어려우면 생략해도 돼"). 트리, 마인드맵, 작업 트리는 좁혀 읽기가 그 노드 아래를 함께 싣으므로 노드 하나를 가리키면 그 아래도 읽힌다. 노드를 더하면 다음 읽기에 따라 나온다.
   - **대상의 존재.** 쓸 때 `from` 과 대상이 있어야 한다(없으면 `TARGET_NOT_FOUND`). 나중에 지워져도 링크는 남는다(무른 참조). 그때 링크에 `ref_target_removed` 알림이 오고, 읽기는 그 대상을 지워졌다고 적는다. 메모처럼 지워진 대상이 남은 링크는 이름만 바꾸어도 `TARGET_NOT_FOUND` 로 거절되고, 거절 글은 "... that link lnk1 points to does not exist. Leave it out of targets or restore it, then change the link" 다. `from` 이 지워진 링크는 `from` 을 바꿀 수 없으므로 지우거나 `from` 을 되살린다.
   - **링크의 대상은 지우지 못한다(rawdev 2026-12-13).** 다른 화면의 record 에서 시작한 링크가 가리키는 record 를 지우는 요청은 `INVALID_STATE`, 이유 `linked_from` 으로 거절하고 아무것도 바꾸지 않는다. 노드를 지울 때 함께 지워지는 아래 record 도 본다. 조작, 데이터 들이기, `restore`, 되돌리기와 다시 하기가 같고 사람과 AI 가 같다. 거절의 `details.links` 는 `[{ link, label?, from, screen, target }]` 다. 같은 화면에서 시작한 링크, `from` 이 지워진 링크, 지운 화면이나 보관 작업으로 옮긴 화면에서 시작한 링크는 막지 않는다. 요청을 마친 뒤의 상태로 보므로, 같은 요청에서 링크를 지우거나 대상에서 빼면 지울 수 있다. 화면을 지울 때도 같은 까닭으로 거절한다([인스턴스와 옮기기](instances-and-switching.md) 9절 4번). 그래서 대상이 지워진 링크는 막지 않는 경우와 이 규칙 앞에 만든 작업에만 있다.
   - **누가 만드나.** AI 가 코어 조작(2절)으로 만들고 고친다. 사람의 화면에는 만들고 지우는 버튼이 없고, 오른쪽 칸 위의 링크 칸에서 보이기만 한다([호스트 화면](host-screen.md) 3절 6번). 코어는 사람의 접속 구분자로 온 링크 조작도 받지만 화면에는 그것을 보내는 곳이 없다.
   - **history 와 옮기기.** 만들고 고치고 지운 것이 history 에 남고(요약은 `Link added (lnk1 "설치 장면": n2 -> s1, n3)` 모양), 작업 전체를 `restore` 하면 함께 돌아간다. 작업을 파일로 옮기면 함께 간다. 보관 작업으로 옮길 때의 사본 규칙은 [인스턴스와 옮기기](instances-and-switching.md) 10절 3번이다.
10. **링크 읽기.** AI 는 `read_concept { link }` 로 링크가 가리키는 record 만 화면마다 묶어 한 번에 읽고, `from` 이 있는 화면을 읽으면 개념 글 뒤에 "Links from this screen" 칸이 짧게 붙는다([AI 도구](ai-tools.md) 7절 10번). 링크를 따라 읽은 대상이 편집 인스턴스가 아닌 화면에 있어도, AI 는 옮기지 않고 `apply_operation` 의 `instance` 로 그 화면을 고치고 `show_on_screen` 으로 사람에게 보인다([인스턴스와 옮기기](instances-and-switching.md) 2절 1번, rawdev 2026-12-11). 사람의 화면은 고른 record 에서 나가는 링크와 그 record 를 가리키는 링크를 `GET /api/documents/:id/record-links?record=` 로 읽는다. 사람 화면과 같은 상태(`withOthers`)이고, 답은 `{ base, record, outgoing, incoming }` 이며 끝마다 화면과 이름(그 화면 플러그인의 `resolveTarget`)이 붙는다. 외부 연결의 `link-*` 주소와 헷갈리지 않게 `record-links` 로 이름 지었다.
11. **질문은 메모가 아니다(rawdev 2026-12-23).** AI 가 사람에게 물을 것과 사람이 AI 에게 물을 것은 메모가 아니라 질문함에 남긴다. 메모에는 답했는지, 누가 누구에게 물었는지, 답이 없을 때 무엇으로 이어 가는지가 없기 때문이다. 질문과 답도 주인이 없는 코어 record 이지만(`ask1`, `ans1`) 고치지 않고 더하기만 한다([질문함](questions.md)).
   - **파일로 옮길 때.** 질문과 답은 메모처럼 작업과 함께 간다. 어느 대화가 물었고 답이 전해졌는지(`questions.json`)와 여러 AI 의 토론을 사람이 허락한 상태(`turns.json`)는 데이터 폴더에만 있어 따라가지 않는다. 그래서 가져온 작업에서 토론이 저절로 이어지지 않고, 가져오기 전의 답은 이 컴퓨터의 사람이 한 답으로 치지 않는다.

## 2. 메모 조작과 스티커

1. **코어 조작.** `apply_operation` 에 플러그인 조작과 섞어 보낼 수 있고, 어느 인스턴스에서나 된다. 커서와 상관없이 쓴다. 질문함의 조작(`core.question.*`)만 다른 조작과 섞지 않고 따로 보낸다([질문함](questions.md) 3절).

    | 조작 | 입력 | 하는 일 |
    | --- | --- | --- |
    | `core.memo.add` | `text`, 선택 `external` | 메모를 만든다. 임시 이름(`as`)을 받는다 |
    | `core.memo.update` | `memo`, `text` | 글을 고친다. 외부 결과(4절)는 그대로 둔다 |
    | `core.memo.remove` | `memo`, 스티커가 있으면 `confirm` | 메모를 지운다 |
    | `core.intent.set` | `text` | 작업 의도를 적는다. 빈 글이면 지운다 |
    | `core.brief.set` | `text` | 작업 개요를 적는다. 빈 글이면 지운다. 2,000자까지다 |
    | `core.brief.edit` | `edits` | 작업 개요의 일부를 찾아 바꾼다. 모양은 `core.memo.edit` 와 같고 결과가 빈 글이면 지운다 |
    | `core.link.add` | `from`, `targets`, 선택 `label` | 링크를 만든다(1절 9번). 대상은 같은 id 를 하나로 줄여 100개까지이고(넘으면 `RESOURCE_LIMIT`, 이유 `link_targets_too_many`), 비었거나 `from` 이 들어 있으면 `link_targets_invalid` 다. 이름은 100자까지다(`link_label_too_long`). 임시 이름(`as`)을 받고, 같은 요청에서 만든 record 를 임시 이름으로 가리킨다 |
    | `core.link.update` | `link`, 선택 `targets`, 선택 `label` | 대상 목록 전체나 이름을 바꾼다. 빈 이름은 이름을 지운다. `from` 은 바꾸지 못한다(`link_from_not_editable`, 새 링크를 만들고 이 링크를 지운다) |
    | `core.link.remove` | `link` | 링크를 지운다. 가리키던 record 는 바뀌지 않는다 |

2. **스티커.** 메모를 플러그인 화면에 꺼내 보이는 것을 스티커라 한다. 스티커는 화면 기능이므로 그 플러그인의 record 이고(예: 스토리의 `sticker`), 메모의 글을 담지 않고 메모 id 로 코어에 물어 가져온다. 메모 하나에 스티커가 여럿일 수 있다. 스티커를 붙이고 떼는 조작은 그 플러그인의 조작이라 다른 플러그인 조작과 같은 규칙을 따른다. AI 는 편집 인스턴스가 아닌 화면에도 `instance` 로 그 화면을 주어 붙이고 뗀다([인스턴스와 옮기기](instances-and-switching.md) 2절 1번, rawdev 2026-12-11). 스티커로 둘지는 AI 가 사람에게 묻고 정한다. 스티커는 자동으로 붙거나 떨어지지 않는다.
3. **스티커가 있는 메모를 지울 때.** `core.memo.remove` 는 그 메모를 가리키는 살아 있는 스티커를 찾고, 하나라도 있는데 `confirm` 이 그 스티커 id 목록과 같지 않으면 `INVALID_STATE`, 이유 `memo_has_stickers` 로 거절한다. 응답의 `details` 에 스티커 목록이 든다. `confirm` 이 `true` 가 아니라 목록인 것은, 경고 뒤에 스티커가 늘거나 줄었으면 다시 경고하기 위해서다. AI 는 그 목록으로 사람에게 경고하고 확인을 받아 다시 보낸다. 사람의 화면은 같은 거절을 받아 경고창을 띄운다.
4. **지운 메모의 스티커.** 스티커 record 는 남고 화면에 보이지 않는다. 메모를 되돌리기로 되살리면 다시 보인다. 보이지 않는 스티커를 뗄지는 AI 와 사람이 정한다.
5. 악보의 연주 기호처럼 결과물 안에서 뜻을 가진 표시는 메모가 아니라 그 플러그인의 내용이다.

## 3. 메모 읽기, 번호, 찾기

1. **`read_concept` 의 메모 칸.** 플러그인의 개념 글 뒤에 코어가 메모를 붙인다. 질문함에 질문이 있으면 그 칸이 메모 앞에 온다. `memos: "all" | "scope" | "count"` 로 고르고, 빼면 범위가 있을 때 `scope`(범위의 record 를 가리키는 메모와 범위에 붙은 스티커의 메모), 없을 때 메모가 50개까지면 `all`, 넘으면 `count`(개수만)다. 큰 작업에서 메모 글이 AI 의 읽기를 다 차지해 그 뒤의 칸을 읽지 못한 일이 있었기 때문이다.
2. **`read_memos { document, ids?, query?, offset?, limit? }`.** 메모함을 쪽으로 나눠 읽거나 찾는다. `query` 는 공백으로 나눈 단어가 모두 든 메모를 대소문자 없이 고른다. 한 쪽은 기본 50개, 많아야 200개이고, 다음 쪽이 있으면 "다음 쪽: offset N" 을 적는다. 한 줄은 `read_concept` 의 메모 줄과 같다(id, 글, 붙은 스티커). `ids` 에는 질문의 id(`ask3`)도 줄 수 있고, 그러면 질문과 답 전체가 온다. `query` 는 메모만 찾는다.
3. **화면의 읽기.** 호스트 부름 `readMemos(ids?)` 와 `GET /api/documents/:id/memos` 가 사람 화면과 같은 상태(`withOthers`)에서 `{ base, memos }` 를 돌려준다. 메모마다 id, 글 조각, 지워졌는지, 대상과 그 대상이 지워졌는지, 마지막으로 고친 참여자가 있다. 화면은 지금 그리는 개념 읽기와 같은 `base` 의 응답만 쓴다. 메모 데이터 버전(`MEMO_DATA_VERSION`, 지금 2)이 응답과 `describe_document` 에 실린다. 호스트 화면의 메모함은 `?brief=1` 을 붙여 작업 개요(`brief`: 글, 마지막으로 쓴 참여자, revision, 때, 그 뒤의 변경 수)도 받는다. 플러그인 화면의 `readMemos` 에는 싣지 않는다.
4. **메모 번호.** 메모함은 메모마다 오른쪽 위에 번호(`memo12`)를 작게 보인다. 누르면 번호 전체가 골라져 복사하기 쉽다. AI 는 대화에서 메모를 번호로 가리키는데 사람이 그 메모를 찾을 수 없었기 때문이다.
5. **번호로 찾기.** 메모함 검색칸의 단어가 메모 번호와 똑같으면(대소문자 무시) 그 메모에 맞는다. 앞부분만으로는 맞추지 않는다. `memo1` 로 `memo10` 부터 `memo19` 까지 나오면 찾으려던 메모가 묻히기 때문이다.

## 4. 메모 고치기

1. 메모함에서 만들고, 고치고, 지운다. 메모마다 스티커 개수와 "마지막 편집" 이 보인다.
2. 플러그인 화면도 스티커 위치에서 메모 글을 고친다. 저장은 화면의 `applyOperation` 으로 `core.memo.update` 를 보낸다. 새 코어 계약은 없고, 기준과 부딪힘의 규칙도 다른 조작과 같다. 읽기만 하는 화면(`capabilities().edit` 가 false)에서는 고치기를 숨긴다.
3. 메모함에서 메모를 고치는 동안 검색어를 넣어도 고치는 메모는 목록에 남는다. 전에는 검색 결과에서 빠져 고치던 글이 사라졌다.
4. 메모의 부딪힘과 보정은 코어가 계산한다. 사람의 변경 보호 규칙은 다른 record 와 같다([history 와 합치기](history-and-merge.md) 6절).

## 5. 외부 결과 메모와 메모의 그림

1. 플러그인이 없는 바깥 도구(Midjourney 같은 것)의 결과는 메모로 남긴다. `core.memo.add` 의 `external: { tool, link?, image?: { mediaType, data }, note? }` 를 쓴다. `external` 이 있으면 글을 비워도 된다.
2. 그림은 png, jpeg, webp, gif 만, 2MB 까지 받고, 저장 전에 내용의 첫 바이트가 선언한 형식인지 본다. SVG 와 HTML 은 받지 않는다. 메모의 그림이 화면에서 무엇을 실행하는 통로가 되지 않게 하기 위해서다. 거절 이유는 `image_type_unsupported`, `image_content_mismatch`, `image_data_invalid`, `external_link_invalid`(http(s) 가 아닌 링크), `external_invalid`, `image_too_large`(`RESOURCE_LIMIT`)다. 도구 이름은 100자, 링크는 2048자까지다.
3. 그림은 바이트로 blob 에 넣고 메모 record 에는 `{ mediaType, digest, size }` 만 둔다. revision 의 원인에도 base64 대신 이 모양으로 적어, 그림 바이트가 history 에 남지 않는다.
4. `core.memo.update` 는 외부 결과를 바꾸지 않는다. `external` 을 주면 `external_not_editable` 이고, 바꾸려면 새 메모를 만들고 옛 메모를 지운다. 대응, 갱신, 보고가 없는 기록이라 고쳐 쓸 까닭이 없기 때문이다.
5. 사람은 메모함의 [+ 외부 결과] 로 도구 이름, 링크, 글, 그림(붙여 넣기나 파일 고르기)을 넣는다. 메모함은 "외부 결과: 도구 이름" 과 "대응, 갱신, 보고 없음" 을 적고 작은 그림을 보인다.
6. 그림 주소 `GET /api/documents/:id/blobs/:digest` 는 그 작업의 메모가 그 digest 를 가리킨 적이 있을 때만 내준다(지운 메모 포함). 다른 blob 은 404 다. 화면은 키를 머리글로 보내 받고 `blob:` 주소로 보인다.
7. AI 에게는 메모 줄 뒤에 "외부 결과: 도구, 링크, 그림 있음(형식, 크기)" 이 글로 붙는다. AI 는 그림을 보았다고 말하지 않는다.

## 6. 결과물(artifact)

1. **결과물이란.** AI 가 한 플러그인 인스턴스의 개념에서 만든 것이다. 개념이 아니므로 record 가 아니고 revision 을 만들지 않는다. 만든 뒤에는 바뀌지 않고, 다시 만들면 새 id 다. 사람, AI, AIC 가 공유하고, AI 는 결과물을 읽고 그것을 바탕으로 다음 일을 해도 된다. 그러나 결과물에서 AI 가 채운 것은 정한 것이 아니다. 정한 것으로 남는 곳은 개념 화면이다.
2. **만들기 시작(`begin_generation`).** 입력은 `request_id`, `base_revision`, `scope`(구간 id 목록, 스토리에서는 장면 id. 빼면 전체), `instance` 다. 다른 이벤트처럼 기준 검사와 합치기를 거친다. 결과물의 기준을 공통 끝과 요청자 끝 두 revision 으로 고정하고, 요청자의 아직 공통에 들지 않은 변경이 있으면 "확정 안 된 변경 포함" 을 적는다. 플러그인의 `prepareGeneration` 이 범위의 개념 글과 구간(`sections`)을 내고, 코어가 재료 글을 만든다. 생성은 개념을 쓰지 않으므로 편집 인스턴스가 아니어도 되지만, 외부 연결 인스턴스는 출발점이 될 수 없다. 플러그인 버전이 작업보다 낮으면 만들지 않는다.
3. **재료 글.** 작업 의도, 플러그인이 만든 범위의 개념, 참고 메모(범위에 닿은 메모만 "참고, 구속력 없음" 으로, 나머지는 개수만), 쓰는 형식 차례다. 재료 글은 blob 으로 저장해 결과물마다 무엇을 보고 만들었는지 남는다. 생성 중에 개념이 바뀌어도 재료 글은 그대로다. 메모를 넣는 것은 메모에 잘못 놓인 결정이 본문에서 조용히 빠진 실험 때문에 정했다.
4. **본문 넣기(`finish_generation`).** 본문의 각 구간은 `<<키>>` 한 줄로 시작한다. 키는 그 생성의 구간 키여야 하고, 같은 키가 두 번 나오거나 모르는 키가 있거나 표시 줄 앞에 글이 있으면 `INVALID_INPUT` 으로 거절하고 생성은 열린 채 둔다. 표시 줄을 뺀 글을 결과물로 저장하고 대응 `[{ key, label, start, end }]` 를 만든다. 위치는 LF 로 맞춘 글의 UTF-16 코드 단위다. 범위의 구간이 본문에 없으면 빠진 구간으로 적되 거절하지 않는다. 같은 본문을 다시 보내면 앞의 결과물을 돌려주고, 다른 본문이면 `INVALID_STATE` 다. 생성을 시작한 참여자만 넣을 수 있다.
5. **id 와 표.** 생성은 `gen1`, 결과물은 `art1`, 선택은 `sel1` 처럼 작업 안의 차례 번호다. 표는 `generations`, `artifacts`, `selections` 이고 글은 `blobs` 에 있다. 생성의 상태는 `open` 과 `done` 이다. 열린 채 남은 생성은 아무것도 바꾸지 않는다. 화면을 지울 때 그 화면의 열린 생성은 사람이 확인하면 함께 닫는다.
6. **읽기.** `read_artifact { document, artifact? }` 는 결과물 목록이나, 결과물 하나의 재료 글, 본문, 구간 대응, 빠진 구간, 만든 뒤 바뀐 것을 준다. 어느 인스턴스에서나 된다. 화면은 오른쪽 칸의 "결과물" 탭에서 본다(`GET /api/documents/:id/artifacts`, `.../artifacts/:aid`). 탭은 만든 참여자, 기준, 범위, 확정 안 된 변경 포함 표시, 만든 뒤 바뀐 것, 구간마다의 본문을 보인다. 사람이 누르는 만들기 버튼은 없다. 글은 AI 가 쓴다.
7. **만든 뒤 바뀐 것.** 결과물의 기준으로 다시 만든 그때의 상태와 지금 상태를 견주어 "구간이 바뀜" 과 "재료가 바뀜" 으로 나눠 알린다. 사람의 결과물 탭은 사람 화면과 같은 상태(`withOthers`)로, AI 는 자기 상태로 견준다. 바꿨다 되돌린 것은 바뀌지 않은 것으로 본다.
8. **고치기.** 사람이 결과물을 고쳐 달라고 하면 결과물의 글이 아니라 개념을 고친 뒤 다시 만든다. 사람은 결과물 탭에서 본문을 끌어 고르고 말을 남겨 선택으로 보낼 수 있다. AI 는 `read_selection` 으로 읽고, 그 선택을 원인으로 한 조작에 `selection` 을 적는다. 새 결과물에서 같은 구간은 구간 키로 찾고 옛 글자 위치는 쓰지 않는다.
9. **알림.** 결과물이 들어오면 화면에 `event: artifact` 알림을 보낸다. 결과물 탭이 닫혀 있으면 탭에 새 결과물 표시를 단다.
10. 지금 생성의 매체는 글(`text`) 하나다. 그림이나 파일 결과물은 8절과 9절의 작업의 파일과 출력 파일로 다룬다.

## 7. 공유 결과물과 들이기

1. **공유의 세 층.** 읽기(AI 가 결과물을 읽고 바탕으로 삼는다), 보관(AIC 가 저장하고 같은 것을 다시 찾게 한다), 들이기(이어 쓸 기준으로 정한 결과물을 플러그인이 자기 record 로 들인다)다. 공유한다고 개념이 되는 것은 아니고, 개념이 되는 것은 들인 것뿐이다.
2. **조작에 결과물 건네기.** `apply_operation` 의 `artifact: { id, keys? }` 로 결과물을 건넨다. `keys` 는 그 결과물을 만든 플러그인의 구간 키이고 빼면 모든 구간이다. 코어가 결과물을 읽어 플러그인의 `CallContext.artifact`(`{ id, unconfirmed, sections: [{ key, label, text }] }`)로 넘긴다. 플러그인 논리는 격리 실행기 안에 있어 저장소를 읽지 못하기 때문이다. 어느 조작이 결과물을 쓰는지는 플러그인의 `describe` 에 `usesArtifact: true` 로 적는다.
3. **검사와 원인.** 다른 작업의 결과물은 `TARGET_NOT_FOUND`, 본문에 없는 구간은 `artifact_key_missing`, 대응에 없는 키는 `artifact_key_unknown`, `resolves` 나 `take` 와 함께 보내면 `INVALID_INPUT` 이다. 건네는 글의 합은 1MB 까지이고 넘으면 `artifact_too_large`(keys 로 나눠 보낸다), 한 구간만으로 넘으면 `artifact_section_too_large` 다. revision 의 원인에 `cause.artifact = { id, keys }` 가 남는다. 이것은 건넨 사실이지 모두 들였다는 뜻이 아니다. 1MB 는 글을 이렇게 건넬 때만의 한도다. 화면 사이의 데이터(`export_data`, `import_data`)와 저장하는 출력(9절)은 이 한도를 쓰지 않는다. 세 방법의 비교는 [plugin-system.md](plugin-system.md) 4절에 있다.
4. **화면에서 들이기.** 플러그인 화면은 호스트 부름 `readArtifacts()`(목록)와 `readArtifacts({ artifact })`(구간으로 나눈 결과물 하나)로 읽고, 들이기는 보통의 조작 요청으로 보낸다. 같은 작업 안의 다른 인스턴스가 만든 결과물도 읽을 수 있다. 들이기는 개념 record 를 쓰는 플러그인 조작이므로 다른 플러그인 조작과 규칙이 같다. 사람은 주 화면(편집 인스턴스)에서 들이고, AI 는 `instance` 를 주면 편집 인스턴스가 아닌 화면에도 들인다([인스턴스와 옮기기](instances-and-switching.md) 2절 1번, rawdev 2026-12-11).
5. 구간 나누기는 `@aic/protocol` 의 `artifactSections` 한 함수가 하고, 엔진과 화면 읽기가 함께 쓴다. 두 곳이 위치를 다르게 해석하지 않게 하기 위해서다.

## 8. 작업의 파일

1. **누가 무엇을 지니는가.** 사람이 넣은 파일은 플러그인이 아니라 코어가 그 작업의 것으로 보관한다. 플러그인 record 에는 파일 id(`file-3`)만 글 값으로 둔다. 편집 화면은 줄인 그림을 쓰고, 저장하는 결과물 파일에는 코어가 원본을 넣는다. 그림만이 아니라 모든 파일을 받는다. 나중에 어떤 데이터가 엮일지 모르기 때문이다.
2. **표.** `files` 표에 형식, 종류, 바이트 수, 이름, 그림 크기, 줄인 모양, 큰 파일인지, 원본을 지운 때 같은 것을 둔다. id 는 작업 안의 차례 번호다.
3. **형식은 내용으로 가린다.** 파일 이름은 보이기만 하고 경로로 쓰지 않는다. PNG, JPEG, GIF, WebP 의 첫 바이트면 그림, 맨 위 요소가 `<svg` 인 UTF-8 글이면 SVG 그림, `%PDF-` 면 그 밖, 글로 읽히면 글, 나머지는 그 밖이다.
4. **SVG 검사.** SVG 는 합친 HTML 에 들어가 AIC 밖의 브라우저에서 열리므로 검사를 지나야 받는다. 스크립트, `foreignObject`, `iframe` 같은 요소, `on` 으로 시작하는 속성, 엔티티 선언, `javascript:`, 바깥 주소를 가리키는 `href`, `src`, CSS `url()` 과 `@import` 를 거절한다. `<style>`, `@keyframes`, SMIL 움직임은 받는다.
5. **작은 파일과 큰 파일.** 10MB 까지는 원본이 `blobs` 에 들어 history 와 함께 다닌다. 넘으면 큰 파일이고 원본을 history 밖에 둔다. history 가 지운 그림도 계속 보관해 작업 파일과 내보낸 파일이 커지기 때문이다. SQLite 저장소는 SQLite 파일 옆 `large-files` 폴더에 `<sha256>.<확장자>` 로, 서버 DB 는 `large_files` 표에 4MB 씩 나눠 둔다. 원본은 digest 하나에 하나이고 같은 저장소의 작업들이 함께 쓴다. 파일 하나는 1GB 까지, SVG 는 10MB 까지이고 SVG 는 큰 파일이 되지 않는다. 작업 폴더를 쓰는 작업(SQLite 저장소)도 10MB 까지의 원본은 `blobs` 에 넣고, 10MB 를 넘는 원본만 작업 폴더에 두며 DB 에는 사실과 줄인 모양만 둔다([작업 폴더](work-folder.md) 15절 1번과 2번). 이미 DB 에 있는 원본은 사람이 `aic folder <작업 id> --export-files` 로 작업 폴더의 `aic-files/` 에 사본을 쓸 수 있다. 파일은 그대로 DB 의 파일이고, 메모의 그림은 쓰지 않는다([작업 폴더](work-folder.md) 11절 2번).
6. **줄인 모양.** 받을 때 한 번 만든다. 그림은 가장 긴 변이 1024px 를 넘거나 큰 파일이면 가장 긴 변 1024px 의 PNG 를 만든다(원본 100MB 이하, WebP 는 만들지 못한다). 글은 2만 자를 넘으면 처음 2만 자다. 그 밖의 파일은 줄인 모양이 없고, 화면에 보일 때 코어가 이름, 형식, 크기를 적은 카드 그림을 그린다.
7. **AI 와 플러그인이 읽는 것.** AI 는 파일을 직접 읽지 않고 플러그인이 보이는 것으로 읽는다. 코어가 모르는 파일을 설명하는 것은 그 파일을 쓰는 플러그인의 일이기 때문이다. 코어는 플러그인 논리(`project`, `describeSelection`, `renderOutput`)에 넘기는 상태에 `files` 를 더한다. 그 인스턴스의 지금 record 가 가리키는 파일의 사실과 글 파일의 줄인 글이고, 한 번에 글 20만 자까지다. 바이트와 `data:` 주소는 넘기지 않는다. `plan` 은 글을 뺀 사실만 받는다(조작이 그림 크기를 알아야 하므로). MCP 의 `read_content` 는 플러그인이 고른 글, 그림, 파일 조각을 주고, 파일 조각에는 줄인 모양만 붙는다.
8. **화면의 부름.** 모두 사람의 접속 구분자로만 받고 AI 의 접속 구분자는 403 이다.
   - `capabilities().files`: `maxBytes`, `largeBytes`, `addFile`, `download`.
   - `pickFile({ accept? })`: 사람이 파일을 고른다. `addFile({ name?, data })`: 끌어다 놓기나 붙여 넣기로 받은 바이트를 올린다. 둘 다 사람이 고칠 수 있는 주 화면에서만 된다.
   - `readFile({ file, original? })`: 그림은 줄인 그림(없으면 작은 원본)의 `dataUrl`, 글은 `text` 와 `card`, 그 밖은 `card`. `original: true` 는 큰 파일이 아닐 때만 된다. 작업 폴더의 파일은 크기와 상관없이 원본을 `blob` 으로 준다([작업 폴더](work-folder.md) 9절 1번). AI 가 커서를 쥔 동안과 보기 화면에서도 된다. 화면은 바깥으로 보내지 못하므로 같은 작업의 파일이면 다른 인스턴스의 것도 읽는다.
   - `downloadFile({ file, fileName? })`: 원본을 사람의 컴퓨터로 내려받는다. 바이트가 나가므로 그 인스턴스의 지금 record 가 가리키는 파일만 주고(`file_not_used`), 줄인 모양으로 대신하지 않는다(원본이 없으면 `original_removed`). 확장자는 보지 않는다. 작업 폴더를 쓰는 코어에서는 브라우저로 내려받지 않고 작업 폴더의 `aic-outputs/` 에 쓰고, 폴더가 없으면 먼저 정하게 한다([작업 폴더](work-folder.md) 12절 31번).
   - API 는 `POST /api/documents/<id>/files?name=`, `GET .../files`, `GET .../files/<파일>`(`?reduced=1`), `.../card`, `.../remove`, `.../keep`, `.../download?instance=&name=` 이고, 내용에는 `nosniff`, `attachment`, sandbox CSP 를 붙인다.
9. **AI 가 파일 넣기(`add_file { document, path, name? }`).** AI 참여자가 이 컴퓨터의 파일 경로로 넣는다. 이 컴퓨터에 작업 폴더가 정해져 있고 그 안의 파일이면 형식을 가리지 않고 받는다. 10MB 까지는 바이트를 DB 로 가져오고, 넘으면 복사 없이 그 자리에서 넣는다([작업 폴더](work-folder.md) 9절 2번, 15절 1번, 2번). 그 밖의 경로는 PNG, JPEG, GIF, WebP 만 받고 SVG, 글, 네트워크 경로(UNC)는 거절한다. 어느 쪽이든 비밀 파일(`.env`, 키 파일, `.git` 이나 `.ssh` 같은 폴더 안의 파일)은 거절한다. AI 가 키나 설정 같은 비밀 파일을 작업에 넣어 내보내지 못하게 하려는 것이다. 사람이 넣어 달라고 한 파일만 넣는다. 답은 파일 id 와 사실뿐이고 바이트와 경로는 없다. 같은 그림을 다시 넣으면 같은 파일 id(`existed: true`)다. record 를 바꾸지 않으므로 커서를 쥐지 않는다. AI 는 받은 id 를 `apply_operation` 으로 record 에 넣는다.
10. **뺄 때 묻는다.** 원본이 있는 큰 파일이 지금 record 에서 쓰이지 않게 되면 화면 위쪽 띠가 원본을 완전히 지울지 남길지 묻는다. [지우기] 는 되돌리기로도 되살릴 수 없다고 한 번 더 묻고 원본만 지운다. 줄인 그림은 남는다. [남기기] 는 다시 쓰였다 빠질 때까지 묻지 않는다. 쓰이는 파일을 지우려 하면 `file_in_use` 다. 작은 파일은 history 의 일부라 묻지도 지우지도 않는다. 같은 바이트를 다시 올리면 지운 원본이 되살아난다. 사람이 직접 지울 때만 내용을 지운다는 999 3.2절과 같은 규칙이다.
11. **결과물에 넣기.** `renderOutput` 이 `assets` 에 `{ key, file: "file-3" }` 을 적고 글에는 `asset:<key>` 를 둔다. 저장한 출력에는 플러그인의 글과 파일 목록만 두고, 내려받을 때와 묶음에 넣을 때 코어가 원본의 `data:` 주소를 흘려 넣는다. 그 인스턴스의 record 가 가리키지 않는 파일은 거절한다(파일 id 는 짐작하기 쉽기 때문이다). 큰 원본을 지웠으면 줄인 그림이 들어간다. 합친 HTML 과 SVG 는 100MB 를 넘으면 만들지 않는다. 브라우저가 그보다 큰 파일을 제대로 열지 못하기 때문이다.
    - **플러그인 패키지의 고정 파일(rawdev 2026-12-15).** 3D 엔진처럼 큰 고정 스크립트를 논리 파일에 담으면 부를 때마다 그것을 읽고 돌려주는 값의 8MB 도 쓴다. 그래서 HTML 출력에서는 `assets` 에 `{ key, bundle: "ui/viewer.js" }` 도 적을 수 있다. 글에는 `<script>asset:viewer</script>` 를 꼭 한 번 두고, 코어가 그 한 곳을 파일의 글로 바꾼다. 작업의 글처럼 다른 곳에 든 `asset:viewer` 는 건드리지 않는다. `renderPart` 도 자기 부분의 스크립트에 같은 항목을 줄 수 있고(여기에는 작업의 파일을 적지 못한다), 다른 화면을 담는 쪽도 자기 스크립트(`page.script`)에 줄 수 있다.
    - 파일은 설치된 플러그인의 실제 폴더 안, `ui/` 바로 아래의 `.js` 파일이어야 한다. UTF-8 이고 CR 과 NUL 이 없어야 하며(브라우저가 쪽을 읽으며 바꾼다), `</script`, `<script`, `<!--`, 그리고 같은 출력의 작업 파일 키가 붙은 `asset:` 이 없어야 한다. 코어가 파일의 sha256 을 재어 쪽의 Content-Security-Policy(부분과 `page` 는 `hash`)와 견준다. 다르면 파일과 논리가 서로 다른 빌드이고 브라우저가 아무 말 없이 스크립트를 실행하지 않으므로, 그 까닭을 알리고 `PLUGIN_FAILURE` 로 저장을 거절한다.
    - 작업의 파일과 달리 읽을 때가 아니라 저장할 때 넣는다. 그래서 플러그인을 올리거나 지운 뒤에도 저장한 파일의 바이트가 그대로다. 작업의 파일은 작업의 것이라 작업과 함께 남지만 패키지의 파일은 그렇지 않다.
    - 1.18.4 까지의 AIC 는 이런 출력을 거절한다. 코드는 `packages/core/src/concept/bundled.ts` 다.

## 9. 출력 파일

1. **저장하기.** 플러그인 화면이 `saveOutput({ base, format, scale?, size?, view? })` 를 부르면 호스트가 `POST /api/documents/:doc/outputs` 로 보낸다. 코어는 `base` 가 지금 기준과 같을 때만(아니면 `STALE_BASE`) 화면이 그리는 상태로 플러그인의 `renderOutput(state, { format, revision, view })` 을 부르고, 받은 것을 AI 를 거치지 않고 바이트 그대로 `outputs` 표에 둔다. id 는 `out1` 처럼 차례 번호다. 지금 기준과 같아야 저장한 파일이 사람이 본 화면과 같기 때문이다. 저장할 때마다 새 줄이라 서로 덮어쓰지 않는다. AI 는 MCP `save_output { document, instance?, format?, view?, scale?, size? }` 로 같은 표에 같은 검사를 거쳐 저장한다(rawdev 2026-12-02). AI 는 기준을 주지 않고, 코어가 같은 저장 작업 안의 지금 기준으로 AI 의 상태(화면과 같이 다른 참여자의 변경을 얹은 것)를 그려 내므로 `STALE_BASE` 가 없다. 인스턴스는 `read_image` 와 같이 고르고 빼면 편집 인스턴스다. 저장은 개념을 바꾸지 않으므로 커서를 쥐지도 요구하지도 않는다. AI 는 디스크의 경로를 고르지 못하고, 코어는 사람이 정한 작업 폴더의 `aic-files/` 와 `aic-outputs/` 에만 쓴다. 출력 파일은 `outputs` 에 둔다. 바이트가 10MB 를 넘는 출력 파일만 `aic-outputs/` 에 쓰고 `outputs` 에는 경로, digest, 크기를 적는다. 사람이 파일로 원하면 결과물 탭의 [폴더에 저장] 이나 AI 의 `save_output` 의 `to_folder`, `output` 이 `aic-outputs/` 에 사본을 쓴다([작업 폴더](work-folder.md) 9절 3번, 15절 3번, 4번). 작업 폴더를 쓰는 코어에서 사람의 저장(`saveOutput`)은 결과물을 작업 폴더의 `aic-outputs/` 에도 쓰고, 결과물 탭의 "저장한 파일" 목록에는 [내려받기] 대신 [폴더에 저장] 이 있다([작업 폴더](work-folder.md) 12절 31번). 작업 폴더를 쓰지 않는 코어에서는 사람이 그 목록에서 내려받는다. 호스트는 AI 의 저장이 보낸 `output` 알림에 목록만 다시 읽을 뿐 저절로 내려받지 않는다. 답은 사람의 저장과 같은 칸(`output`, `fileName`, `bytes`, png 면 `width`, `height`, `reduced`)이고, 요약 끝에 파일이 그 목록에 있다고 사람에게 말하라는 한 줄이 붙는다.
2. **형식.** html, svg, png 다. PNG 는 플러그인이 만들지 않고 코어가 플러그인의 SVG 를 resvg 로 그린다. sandbox 화면은 내려받지 못하고 논리는 글만 내며, 사람 화면이 닫혀 있어도 AI 가 같은 그림을 받아야 하기 때문이다. `scale` 은 1, 2, 4, 8, `size` 는 가장 긴 변 16 에서 4096 픽셀이고 둘 가운데 하나만 준다. 저장 PNG 는 72MB, AI 가 읽는 그림은 8MB 까지다. 큰 원본도 조건이 맞으면(PNG, JPEG, GIF, 긴 변 4096 이하, 100MB 이하) 원본으로 그리고, 그리지 못한 수는 답의 `reduced` 에 싣는다. 그리기는 코어와 다른 프로세스에서 하고 저장 작업 밖에서 한다. 어떤 SVG 에서 resvg 가 멈추면 프로세스가 통째로 꺼지기 때문이다. 그때는 `renderer_crashed` 로 그 요청만 거절한다. 바깥 파일을 가리키는 SVG 는 그리지 않는다.
3. **거절.** 형식이 셋이 아니거나 플러그인에 `renderOutput` 이 없으면 `UNSUPPORTED_CAPABILITY`, 형식과 media type 이 다르면 `PLUGIN_FAILURE`, 빠진 자료는 `INVALID_STATE`, 넣을 수 없는 패키지의 고정 파일(8절 11번)은 `PLUGIN_FAILURE` 다. 크기의 한도는 둘이고 넘으면 `RESOURCE_LIMIT` 이다. 플러그인이 돌려주는 값은 8MB 까지, 완성된 HTML 과 SVG 는 합친 파일이 없어도 100MB 까지다. 거절하면 아무것도 남지 않는다. 글의 1MB 한도는 없앴다(rawdev 2026-12-15 "플러그인끼리의 데이터교환과 플러그인의 데이터를 분리하자. three.js로 게임도 만드는데 6mb은 못써"). 그 숫자는 조작에 결과물을 건넬 때(7절 3번)의 것이고, 그때는 글이 플러그인을 부르는 인자로 들어간다. 저장하는 출력은 그렇지 않다. 10MB 를 넘는 글은 10MB 를 넘는 다른 출력처럼 작업 폴더에 쓴다([작업 폴더](work-folder.md) 15절 3번).
4. **내려받기.** 호스트가 저장한 뒤 `GET .../outputs/:id/file` 로 받아 이 창에서 내려받고, 결과물 탭 위쪽 "저장한 파일" 목록에도 남긴다. 응답은 `attachment`, `nosniff`, sandbox CSP 이다. 뒤에 작업을 고쳐도 앞서 저장한 파일은 같은 바이트다.
5. **capabilities.** 편집 인스턴스의 화면에 플러그인이 `renderOutput` 을 가졌으면 `output: ["html", "svg"]` 가, 그 결과가 SVG 면 `"png"` 도 더해진다. 보기 조건을 저장할 수 있으면 `outputView: true` 다. 옛 호스트는 `view` 를 말없이 버리므로 화면은 이 표시가 있을 때만 보기를 저장하는 버튼을 켠다. 보기 탭(읽기만)에는 모두 없다.
6. **보기 조건(`view`).** 무엇을 어떻게 볼지 적는 JSON 객체이고 칸의 뜻은 플러그인이 정한다. 플러그인은 `describe()` 의 `views` 로 받는 칸을 밝힌다. 코어는 모양과 칸 이름만 본다: `view_not_object`, `view_too_large`(4,096 바이트), `view_unsupported`, `view_unknown_key`, `view_rejected`. 조용히 버리지 않는 것은, 버리면 AI 나 사람이 부분을 청하고 전체를 받고도 부분인 줄 알기 때문이다. AI 의 `read_image` 와 화면의 `saveOutput` 이 같은 검사를 쓴다.
7. **파일 이름.** 플러그인의 `renderOutput` 이 준 이름을 쓰고, 경로와 금지 글자를 `_` 로 바꾸고 형식의 확장자로 맞춘다. PNG 는 픽셀 크기를 붙인다(`logo-64x64.png`). 보기를 알아볼 이름도 플러그인이 짓는다.
8. **생성 결과물과 다른 표.** 출력 파일은 `outputs` 표에 두고 글 결과물(`artifacts`)과 섞지 않는다. 글 결과물의 대응, 고르기, 외부 보내기가 모두 생성을 전제로 하기 때문이다.
9. **작업 묶음의 `outputs/`.** 작업을 zip 으로 내보내면 결과물 탭이 보이는 것을 보통 파일로 꺼낸다. 글 결과물은 모두 `<결과물 id> <구간 이름들>.txt` 로, 출력 파일은 모두 저장된 바이트 그대로 media type 의 확장자를 붙여 넣는다. 메모의 그림은 넣지 않는다(작업 파일에는 든다). 큰 원본은 사람이 고를 때만 `originals/` 로 넣는다. 작업 폴더의 파일(그 작업이 기록한 재료 파일과 폴더에 쓴 결과 파일)은 사람이 고를 때만 `folder/` 에 폴더 안의 경로 그대로 넣고, 가져오면 새 작업의 작업 폴더에 풀린다([작업 폴더](work-folder.md) 10절). 묶음의 나머지는 [저장소](storage.md) 9절이다.

## 10. 재생 순서와 움직이는 결과물

마인드맵이나 트리의 펴기, 접기, 확대를 미리 정한 차례대로 저절로 재생하는 그림을 만들어 HTML 발표 자료에 넣는다.

1. **일을 나누는 방법.** 사람은 플러그인 화면에서 녹화를 켜고 노드를 펴고, 접고, 확대한다. AI 는 녹화를 읽어(`read_selection`) 잘못 누른 것을 빼고 단계의 길이와 쉬는 시간을 정해 재생 순서를 쓴다. 말로 시켜 처음부터 쓰게 할 수도 있다. 단계 사이의 움직임은 공통 모듈이 계산해 스크립트 없는 SVG 하나로 만든다. 그래서 같은 재생 순서면 같은 글자의 결과가 나온다.
2. **공통 모듈 `@aic/plugin-sdk/sequence`.** `packages/plugin-sdk/src/sequence.js` 에 있고 import 없이 혼자 돈다. 화면은 빌드 때 `// sequence:begin` 과 `// sequence:end` 사이를 화면 파일에 넣는다. QuickJS 안에서 돌게 DOM, Date, Math.random, 타이머를 쓰지 않는다. 함수는 `checkSequence`, `sequenceFromRecording`, `sequenceTimeline`, `animatedSvg`, `createRecording`, `SEQUENCE_GUIDE` 다. 플러그인이 주는 것은 `world`(배치, 부모, 보는 영역, 가장 큰 배율)와 `draw`(노드, 접힘 표시, 선) 둘뿐이다.
3. **데이터.** 재생 순서는 `{ start, steps: [{ do: "unfold" | "fold", node, seconds?, ease?, together? } | { do: "view", target, ... } | { do: "wait", seconds }], loop?, hold? }` 다. `together` 는 앞 단계와 함께 시작한다는 뜻이고, 기본은 한 번 재생하고 마지막 모습에서 멈춘다.
4. **한도.** 단계 200개, 전체 600초, 한 단계 0.05초에서 60초다. 모르는 칸은 거절하고, 없는 노드를 가리키는 단계는 건너뛰며 그 목록을 돌려준다. `draw` 의 글에 스크립트나 이벤트 속성이 있으면 거절한다.
5. **결과 SVG.** 움직임은 모두 SMIL(`animate`, `animateTransform`, `set`)로 적는다. 모든 움직임이 같은 시계로 돌게 하기 위해서다. 코어의 SVG 검사를 통과한다. 속성의 기본 값을 마지막 모습으로 두므로 움직임을 모르는 프로그램(코어의 PNG 그리기, 인쇄)에서는 마지막 모습이 보인다.
6. **저장과 넣기.** 화면의 [움직이는 SVG 저장] 이 `saveOutput` 의 `view` 로 어느 재생 순서인지 넘겨 출력 파일로 저장한다(9절). 사람이 시키면 AI 도 `save_output` 에 같은 `view`(`{ "sequence": "sq1" }`, 투명 배경이면 `"transparent": true` 를 더한다)를 주어 같은 파일을 저장한다. 같은 상태와 기준이면 사람이 저장한 것과 바이트까지 같다. 사람이 그 파일을 HTML 발표 자료의 [파일 넣기] 로 슬라이드에 넣으면, 발표 파일은 슬라이드가 나타날 때마다 그 안의 움직이는 SVG 를 처음부터 다시 재생한다. 지금 마인드맵, 트리, 작업 트리(plan)가 이 모듈을 쓴다. 움직이는 SVG 의 배경은 흰색이 기본이고 "투명 배경" 을 고를 수 있다.

## 11. 코드 위치

- `packages/core/src/memo/memo.ts`: 코어 조작(`planCore`), 표시 문법, 외부 결과와 그림 검사, `MEMO_DATA_VERSION`, 링크의 내용과 한도(`LinkContent`, `LINK_TARGETS_MAX`, `LINK_LABEL_MAX`).
- `packages/core/src/reads/reads.ts`: `readMemos`, `readMemoPage`, 메모 칸(`MEMO_FULL_MAX`), 링크 읽기(`readLink`, `LINK_READ_MAX_CHARS`), 링크 칸(`linkLines`, `LINK_LINES_MAX`), 사람 화면의 링크 칸 읽기(`readRecordLinks`).
- `packages/core/src/engine/engine.ts` 의 `narrowRead`: 링크 대상을 좁혀 읽을 수 있는지 그 화면의 플러그인에 묻는다. `packages/core/src/archive/archive.ts` 의 `linkMoves`, `linkCopy`: 보관 작업에 넣는 링크의 사본.
- `packages/protocol/src/index.ts`: 코어가 예약한 id 앞 글자(`CORE_ID_PREFIXES`, `isCoreId`).
- `packages/core/src/generation/generation.ts`: 생성, 결과물, 선택, `read_artifact`.
- `packages/core/src/engine/engine.ts`: 조작에 결과물 건네기(`MAX_HANDED_TEXT_BYTES`), 파일 한도(`FILE_LIMITS`).
- `packages/core/src/files/`: 작업의 파일(`files.ts`), 형식 가리기(`detect.ts`), SVG 검사(`svg.ts`), 줄인 모양(`reduce.ts`), 결과물에 원본 합치기(`merge.ts`), AI 의 경로 넣기(`local.ts`).
- `packages/core/src/concept/concept.ts`: 출력 파일, 보기 조건, `read_image`, `read_content`. `packages/core/src/concept/bundled.ts`: HTML 출력에 플러그인 패키지의 고정 파일 넣기.
- `packages/core/src/render/png.ts`: SVG 를 PNG 로 그리기.
- `packages/core/src/store/large-files.ts`, `store/bundle.ts`: 큰 원본 보관과 작업 묶음.
- `packages/plugin-sdk/src/sequence.js`: 재생 순서 공통 모듈.
- `packages/host-ui/src/host.js`: 호스트 부름(`readMemos`, `readArtifacts`, `pickFile`, `addFile`, `readFile`, `downloadFile`, `saveOutput`)과 메모함, 결과물 탭, 링크 칸(`showRecordLinks`, `refreshRecordLinks`, `goToLinkEnd`).
- 링크의 시험: `tests/conformance/record-link.test.ts`, `tests/e2e/record-links.test.ts`.

## 12. 결정 기록

- [999 2.1절 메모](../history/999_decisions.md), [999 3.1절 여러 플러그인과 history transaction](../history/999_decisions.md) (링크), [999 2절 개념 화면](../history/999_decisions.md) (결과물 공유), [999 3.2절 중간 저장물](../history/999_decisions.md), [999 3.4절 작업의 파일](../history/999_decisions.md)
- [029 코어 메모 세부 설계](../history/029_core_memo_detail_design.md)
- [030 글 결과물 세부 설계](../history/030_stage3_text_artifact_detail_design.md)
- [033 공유 결과물 세부 설계](../history/033_shared_artifacts_detail_design.md)
- [032 21절 E 단계](../history/032_common_protocol_detail_design.md) (외부 결과 메모와 그림), [032 26절](../history/032_common_protocol_detail_design.md) (메모 칸과 `read_memos`)
- [032 28절 플러그인 화면에서 메모 글 고치기](../history/032_common_protocol_detail_design.md), [032 29절 메모 번호와 번호 검색](../history/032_common_protocol_detail_design.md)
- [032 30절 개념 화면 선택과 플러그인 출력 파일](../history/032_common_protocol_detail_design.md) (4번에서 6번, 10번, 13번)
- [032 37절 작업의 파일](../history/032_common_protocol_detail_design.md)
- [032 39절 재생 순서와 움직이는 결과물](../history/032_common_protocol_detail_design.md)
- [032 35.6절 작업 묶음](../history/032_common_protocol_detail_design.md)
