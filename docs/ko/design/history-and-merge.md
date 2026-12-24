# history 와 합치기

AIC 에서 작업의 내용은 history 다. 지금의 내용은 history 를 처음부터 따라가 얻은 결과이고, history 는 지우거나 덮어쓰지 않고 쌓기만 한다. 사람과 AI 는 각자의 history 에서 고치고, 코어가 다음 요청 때 그 차이를 합친다. 이 문서는 record 와 revision, 공통 history 와 참여자의 overlay, 합치기, 부딪힘과 풀기, AI 의 되돌리기(`restore`), 사람의 되돌리기와 다시 하기, 작업 기록 읽기를 다룬다. 사람은 화면에서 고치고 되돌리며, AI 는 MCP 도구(`apply_operation`, `read_changes`, `read_history`, `restore`)로 같은 일을 한다. 플러그인은 조작을 계산하고 검사할 뿐 history 를 직접 다루지 않는다.

## 1. record

1. 개념 화면에 그려진 것 하나하나가 record 다. record 는 id, 종류(`type`), 주인(`owner`), 내용(`content`)을 가진다. 사람과 AI 는 이 id 로 같은 것을 가리킨다.
2. 주인은 그 record 를 가진 플러그인 인스턴스의 id(`p1` 같은 것)다. 코어가 가진 record(코어 record)는 주인이 비어 있다. 코어 record 는 인스턴스 record(`p1`), 화면 그룹, 메모(`memo1`), 작업 의도(`intent1`), 작업 개요(`brief1`), 링크(`lnk1`), 질문(`ask1`), 답(`ans1`)이다.
3. 코어 record 는 플러그인의 `plan`, `validate`, `project`, `extractRefs` 에 넘기지 않는다. 플러그인이 주인이 다른 record 를 바꾸려 하면 `PLUGIN_FAILURE` 다.
4. id 의 앞 글자 `memo`, `intent`, `brief`, `lnk`, `ask`, `ans` 와 조작 이름의 앞 `core.` 는 코어가 예약한다(`CORE_ID_PREFIXES`). 링크의 앞 글자를 `link` 가 아니라 `lnk` 로 한 것은 공개 예제 플러그인(`examples/outside-tool`)이 이미 자기 record 에 `link` 앞 글자를 쓰고 있어서다. `link` 를 예약하면 그 예제가 `link1` 같은 record 를 만들 때 코어가 예약한 id 와 겹친다며 거절한다(`PLUGIN_FAILURE`). 링크 record 의 종류(`type`)는 `link` 이고 그 예제의 record 종류와 같지만, 코어 record 는 주인이 비어 있어서 가려진다.
5. **참조.** record 가 다른 record 를 가리키는 것은 참조 색인(`ref_index`)에 남는다. 코어 record 의 참조는 코어가 뽑고, 플러그인 record 의 참조는 플러그인의 `extractRefs` 가 뽑는다. 참조에는 단단한 참조와 무른 참조(`soft`)가 있다. 단단한 참조의 대상은 늘 있어야 하고, 무른 참조(메모 글 속의 표시, 스티커의 메모와 대상, 링크의 출발과 대상)는 대상이 지워져도 남는다. 무른 참조의 대상이 사라지면 부딪힘이나 거절이 아니라 알림 `ref_target_removed` 를 단다.
6. 내용이 같은지는 정해진 순서로 적은 JSON 으로 견준다. 뜻이 같은데 글이 다른 것은 같다고 보지 않는다. 그런 것은 AI 가 읽고 설명한다.

## 2. revision

1. 변경은 revision 단위로 쌓인다. revision 하나는 요청 하나이고, 그 안의 바뀐 record 마다 변경 줄(`changes`)이 있다. 변경 줄은 record id, 종류, 주인, 바뀌기 전 내용(`before`), 바뀐 뒤 내용(`after`)을 가진다. 만들면 `before` 가 없고, 지우면 `after` 가 없다.
2. revision id 는 작업 안의 차례 번호 `h1`, `h2`, ... 이고 모든 갈래가 한 차례를 함께 쓴다.
3. revision 은 참여자, 접속한 도구와 모델 이름(`tool`), 요청 id, 원인(`cause`), 요약(`summary`), 만든 때를 가진다. 원인에는 조작 입력, 변경을 일으킨 사람의 말(`human_words`), 사람의 선택 id, 건넨 결과물, 보고 id, 사람이 고른 답(`chosen_by_human`) 같은 것이 든다. 누가 무엇을 바꿨는지가 변경마다 남는다.
4. **종류(`kind`).**

    | 종류 | 뜻 | 들어가는 곳 |
    | --- | --- | --- |
    | `init` | 작업을 만들 때의 처음 record | 공통 |
    | `op` | 조작 요청 하나(`apply_operation`, 화면의 조작) | 참여자 |
    | `merge` | 다른 참여자의 revision 들을 공통에 넣은 합치기 | 공통 |
    | `correction` | 부딪힘을 푼 보정 | 공통 |
    | `restore` | AI 나 사람의 되돌리기(`restore`) | 참여자 |
    | `instance` | 인스턴스 더하기, 플러그인 버전 올리기 같은 인스턴스 record 의 변경 | 공통 |
    | `switch` | 편집 인스턴스를 옮긴 것. 바뀐 record 가 없는 제어 기록 | 공통 |
    | `undo`, `redo` | 사람이 이미 공통에 든 자기 변경을 되돌리고 다시 한 것 | 참여자 |
    | `withdraw`, `reinstate` | 사람이 아직 공통에 들지 않은 자기 변경을 거두거나 되돌려 넣은 표시. 바뀐 record 가 없다 | 참여자 |
    | `question` | 질문함에 질문이나 답을 더하거나 지운 것([질문함](questions.md)) | 공통 |
    | `talk` | 끝난 토론의 기록을 적은 것([토론에 전하는 말](discussion-context.md)) | 공통 |

5. 같은 요청 id 로 다시 보내면 저장한 응답을 돌려준다. 같은 요청 id 에 다른 내용이 오면 `REQUEST_ID_REUSED` 다. 이 확인은 다른 모든 검사보다 먼저 한다. 저장은 됐는데 응답만 잃은 경우의 재시도가 거절로 보이지 않게 하기 위해서다.
6. 요청은 통째로 저장되거나 통째로 거절된다. 어디서 거절되든 합치기, 새 id, 내용을 모두 버리므로, 거절된 요청이 공통 상태를 앞으로 보내는 일은 없다.

## 3. 공통 history 와 참여자의 overlay

1. 작업마다 공통 history 하나와 참여자마다의 history(갈래, `branches`)가 있다. 사람의 변경은 사람의 history 에, AI 의 변경은 AI 의 history 에 쌓인다. 자기 변경을 자기 요청으로 공통에 넣는 일은 없다.
2. 갈래는 갈라진 지점, 끝, 공통에 반영된 마지막 revision(`lastApplied`)을 가진다. 참여자의 아직 공통에 들지 않은 revision 은 `lastApplied` 뒤의 revision 들이다.
3. 공통 history 의 끝 상태는 `records` 표에, 참여자가 보는 상태가 공통과 다른 record 는 `overlays` 표에 둔다. overlay 는 그 참여자의 남은 revision 들을 공통 끝 상태 위에 차례로 얹어 만든다. 두 표는 history 를 처음부터 따라가지 않으려고 둔 것이고, `changes` 와 `merges` 에서 언제든 다시 만들 수 있다.
4. **보이는 것.** AI 가 읽는 상태는 공통 끝 상태와 AI 의 overlay 이고, 사람의 아직 공통에 들지 않은 변경은 따로 적혀 함께 온다. 사람의 화면은 공통 끝 상태, 사람의 overlay, 다른 참여자의 부딪히지 않은 변경을 얹은 상태(`withOthers`)를 그린다. AI 가 바꾼 것은 표시를 달고 화면에 남아, 사람은 그동안 AI 가 무엇을 바꿨는지 본다.
5. **같다와 다르다.** 참여자의 history 가 공통과 같다는 것은 그 참여자가 보는 모든 record 가 공통 끝 상태와 내용이 같다는 뜻이다. 거쳐 온 revision 이 달라도 끝 상태가 같으면 같다. 코어는 이 비교와 부딪힘 찾기를 저장된 record 내용과 참조 색인만으로 하고 플러그인 코드를 다시 돌리지 않는다.
6. **참여자.** 참여자 하나가 AI 몫 하나다. 같은 참여자로 다른 AI 도구가 붙어도 같은 참여자이고 남은 overlay 를 이어 받는다. AI 를 하나 더 두려면 참여자를 하나 더 만든다. 같은 참여자의 여러 AI 대화가 동시에 쓰는 일은 커서가 막는다(커서 문서에서 다룬다).
7. **"별말 없으면 확정".** 부딪히지 않은 차이는 사람이 별말 없으면 확정된다. 제안됨이나 고정됨 같은 상태를 두지 않는다. 사람이 개입하지 않는 동안 AI 는 자기 history 에서 계속 일하고, 합치기는 사람이 개입할 때 그 기준까지 한 번에 일어난다.

## 4. 기준 revision 과 다음 이벤트

1. 쓰기 요청은 기준 revision(`base`)을 단다. AI 는 앞 응답이나 `read_concept` 가 준 revision 을 다음 기준으로 쓴다.
2. 합치기가 일어나는 요청(이벤트)은 개념을 바꾸는 요청(`apply_operation`, 화면의 조작), 결과물 만들기 시작(`begin_generation`), 되돌리기(`restore`), 인스턴스 더하기와 옮기기, 사람의 되돌리기와 다시 하기다. 읽기와 선택은 이벤트가 아니다. 질문함의 질문과 답은 저장하지만 합치기를 하지 않고, AI 의 다음 기준도 바꾸지 않는다([질문함](questions.md) 3절).
3. **처리 차례.** 이벤트 하나는 저장 작업 하나다.
   1. 재전송 확인(2절 5번).
   2. 기준 검사. 그 작업에 없는 revision 이면 `INVALID_INPUT`(`base_unknown`)이다. 기준이 마지막 `switch` 보다 앞이면 `INVALID_STATE`(`switched_since_base`)이고, 응답에 그 옮김과 지금 편집 인스턴스를 담는다. 자기 history 의 끝보다 앞이면 `base_behind_own_end`, 앞선 성공 요청이 합치기에 쓴 기준보다 앞이면 `base_regressed` 로 `STALE_BASE` 다. 같은 AI 몫으로 두 도구가 같은 기준에서 보내도 먼저 저장된 것이 끝을 앞으로 보내므로 뒤의 것은 여기서 거절되어 다시 읽는다. 여러 AI 의 토론에서는 둘이 다르다. 차례를 받아 하는 답은 기준이 그 차례를 받은 때보다 앞서지만 않으면 받고, 대신 쓰는 record 를 자기 변경과도 견준다. 차례를 주거나 토론을 끝내는 요청은 기준 뒤에 사람이 그 화면에 썼으면 `INVALID_STATE`(`person_wrote_after_base`)로 거절한다([번갈아 쓰기](turn-taking.md) 3절).
   3. 합치기(5절). 요청자가 아닌 참여자마다 그 참여자의 revision 가운데 기준까지의 것을 공통에 넣는다.
   4. 조작 계산. 합친 뒤의 상태 위에서 플러그인의 `plan` 과 코어 조작의 계산을 돌린다. 이번 요청이 실제로 쓰는 record 가 기준 뒤에 바뀌었으면 `record_changed_after_base` 로 `STALE_BASE` 다. 내용 참조의 대상이 지워졌으면 거절하고, 내용만 바뀌었으면 통과시키며 알림을 단다.
   5. 저장. 후보 상태를 검사(`validate`)하고 요청자의 revision 을 요청자의 history 에 저장한다. 요청 기록(`requests`)에 응답과 합치기에 쓴 기준을 남긴다.
   6. 응답. 저장한 revision, 합친 것, 알림, 부딪힘, 편집 인스턴스(`editing`)를 돌려준다.
4. 조작이 비어 있는 `apply_operation`(steps 와 resolves 가 모두 없음)은 아무것도 바꾸지 않고 기준까지의 다른 참여자 변경만 합친다. 사람이 화면에서 만든 것의 id 가 필요할 때 쓴다. id 를 짐작해 보내지 않게 하려는 것이다.
5. 합칠 것이 없으면(대부분의 요청) records 전체와 요청자의 상태를 읽지 않고 합치기를 끝낸다.

## 5. 합치기

1. **단위는 revision 이다.** 참여자 Y 의 기준까지의 revision 을 차례로 공통에 넣어 본다. 기준 뒤의 것은 요청자가 아직 보지 못한 것이므로 Y 의 overlay 에 남는다. 한 revision 은 통째로 들어가거나 통째로 남는다. 플러그인이 함께 고친 것까지 함께 움직이게 하기 위해서다.
2. **부딪힘.** revision 하나를 넣을 때 다음이면 부딪힘이다.
   - 같은 record 를 그 revision 과, 그 뒤 공통에 들어온 변경이나 요청자의 overlay 가 서로 다른 내용으로 바꿨다(`same_record`). 같은 내용으로 바꿨으면 부딪히지 않는다. 어느 참여자가 한 record 를 바꿨다 되돌렸으면 바꾼 것이 없다고 본다. 과정이 달라도 끝 상태가 같으면 부딪힘이 아니다.
   - 그 revision 이 단단한 참조로 가리키는 record 를 상대가 지웠거나, 그 반대다(`ref_deleted`). 사람이 인물을 지웠는데 AI 가 그 인물이 나오는 줄을 더한 경우다.
3. **부딪힘이 아닌 것.** 위치로 삼은 record 가 지워졌거나 옮겨진 것은 알림(`position_removed`, `position_moved`)이다. 순서 값 덕분에 새 줄은 앞뒤 사이에 그대로 남고, 뜻으로 어긋났는지는 AI 가 판단한다. 참조 대상이 지워지지 않고 내용만 바뀐 것도 부딪힘이 아니다.
4. **처음 부딪힌 곳에서 멈춘다.** 그 revision 과 그 뒤는 모두 Y 의 overlay 에 남고 부딪힘은 `conflicts` 표에 적힌다. 부딪힘 하나가 뒤의 독립된 변경까지 막는 것은 받아들인다. 독립된 뒷 revision 만 골라 넣는 방법은 판단이 틀리면 조용히 잘못 합치기 때문이다.
5. **합치기 revision.** 넣은 revision 들은 공통 history 에 `merge` revision 하나로 들어간다. 부모는 공통 끝과 넣은 Y 의 마지막 revision 이고, `merges` 표에 넣은 revision 들을 "원래 내용으로 넣음" 으로 적는다. 저장된 참여자 revision 의 부모는 갈라진 때의 것을 그대로 둔다. history 를 덮어쓰지 않기 위해서다.
6. **별도의 합치기 명령은 없다.** 화면에 나타난 차이를 보정하는 것이 곧 합치는 과정이다. 사람은 합치자고 명령하지 않고, 사람이 "이렇게 바꿔" 라고 하면 AI 가 고친다. 예외는 편집 인스턴스를 옮길 때다. 옮기기 전에는 풀리지 않은 부딪힘을 먼저 푼다(옮기기는 편집 인스턴스 문서에서 다룬다).

## 6. 부딪힘과 풀기

1. **누가 짚나.** AI 는 다음 읽기에서 부딪힘을 받고 사람에게 반드시 짚는다. 사람의 화면에도 부딪힘이 보인다.
2. **푸는 방법 둘.** `apply_operation` 에 `resolves`(푸는 부딪힘 id 목록)를 적고,
   - 조작으로 내용을 적어 푼다. 조작이 없으면 요청자가 보는 그대로를 쓴다.
   - `take: "mine" | "theirs"` 로 한쪽을 통째로 고른다. 고르지 않은 쪽에서 부딪힌 record 를 건드린 revision 을 통째로 철회하고, 철회한 revision 은 응답의 `withdrawn` 에 적는다. 이때 steps 는 비운다.
   사람이 화면에서 두 내용 가운데 하나를 눌러 골라도 같은 요청이 된다.
3. **검토한 그대로일 때만.** 기준이 부딪힌 양쪽 revision 을 담지 않으면 `conflict_not_seen`(`STALE_BASE`), 부딪힘 뒤에 그 record 가 또 바뀌었으면 `changed_since_conflict`(`CONFLICT`), 이미 푼 부딪힘이면 `already_resolved`(`INVALID_STATE`)다. 사람이 고르는 동안 새 변경이 생겼으면 다시 보게 하려는 것이다. 보정 조작이 그 부딪힘에 들지 않은 record 를 상대의 남은 변경과 함께 고치게 되면 `touches_unresolved`(`CONFLICT`, "먼저 다시 읽는다")다.
4. **사람의 변경 보호.** AI 가 사람에게 묻지 않고 풀 수 있는 것은 둘이다. 자기 변경을 철회해 사람 쪽과 같게 하는 것, 그리고 사람의 변경은 그대로 두고 자기 변경을 함께 남기는 것이다. 이때 무엇을 했는지 답에 말하고 화면에 표시가 남는다. 사람의 변경을 일부라도 버리게 되는 보정은 사람이 고를 때까지 확정되지 않는다. 코어는 칸 단위로, 사람 쪽 revision 이 바꾼 칸의 값이 보정 결과에 그대로 있는지 본다. 그대로 있지 않은데 원인에 사람의 선택(사람 자신의 요청이나 AI 가 옮겨 적은 `chosen_by_human`)이 없으면 `human_change_discarded`(`CONFLICT`)로 거절한다. 변경을 일으킨 말을 옮겨 적는 `human_words` 는 선택으로 치지 않는다.
5. `chosen_by_human` 은 사람이 그 부딪힘이나 되돌리기에 답했을 때만 적는다. 코어는 그 말이 정말 사람의 것인지 확인할 수 없으므로 실수를 막는 장치이고, AI 가 거짓으로 적는 것까지 막지는 못한다.
6. **보정 revision.** 보정은 공통 history 에 `correction` revision 으로 들어간다. 보정으로 처리된 원래 revision 전체를 `merges` 에 "보정으로 처리됨" 으로 적는다. 원래 history 는 고치지 않는다. 같은 revision 에 든 다른 변경도 보정 결과에서 빠뜨리지 않는다.
7. **그 뒤.** 보정 뒤 남은 revision 을 새 공통과 바로 견주어 어긋난 것은 그 응답의 부딪힘으로 적는다. 다음 합치기는 처리된 revision 의 다음부터 다시 본다. 보정만 끝에 더하면 다음 합치기가 또 처음 부딪힌 곳에서 멈추기 때문이다.
8. 코어 record(메모, 작업 의도)의 부딪힘은 코어가, 플러그인 record 의 부딪힘은 플러그인이 보정을 계산한다. 사람의 변경 보호 규칙은 같다.

## 7. 되돌리기(restore)

1. "아까 그 상태로 돌려" 는 지난 revision 의 내용을 다시 쓰는 새 revision 이다. history 를 지우지 않는다. commit 뒤에도, 편집 인스턴스를 옮긴 뒤에도 작업 전체를 되돌릴 수 있다.
2. MCP 도구 `restore { document, request_id, base_revision, to_revision, records?, chosen_by_human? }` 와 화면 API `POST /api/documents/:id/restore` 가 같다. 돌아갈 revision(`to_revision`)과 기준 revision 이 따로 있고, 기준은 다른 이벤트와 같은 기준 검사를 거친다. `records` 를 주면 그 record 들만, 빼면 작업 전체를 돌린다. 돌아갈 revision 에도 지금에도 없는 record 를 주면 `TARGET_NOT_FOUND` 다.
3. 결과는 요청자의 history 에 `restore` revision 으로 쌓인다. 원인에 돌아간 revision 과 고른 record 를 적는다.
    - **돌아갈 내용.** 요청자가 그 revision 때 보던 상태다. 공통 revision 이면 그때의 공통 상태 위에 요청자의 그때까지 공통에 들지 않은 revision 을 얹은 것이고, 참여자 revision 이면 그 참여자가 그때 본 상태다. 사람의 화면이 열리지 않으면 AI 의 변경은 공통에 들지 않으므로, 공통 상태만 쓰면 옮기기 같은 공통 revision 으로 돌아갈 때 AI 가 그 앞에 쓴 것이 다른 화면에서까지 지워진다(2026-12-06).
4. **되돌리지 않는 것.** 인스턴스 record, 화면 그룹 record, 질문함의 질문과 답은 공통에만 있으므로 되돌리지 않는다. 그래서 `restore` 는 편집 인스턴스를 옮기지 않고 플러그인 버전을 낮추지 않는다. 앞 화면으로 가려면 다시 옮긴다. 지운 화면과 보관 작업으로 옮긴 화면의 record 도 지금 그대로 두고 요약에 적는다. 지운 화면은 쓰기를 거절하기 때문이다.
5. **사람의 변경 보호.** AI 의 되돌리기가 공통 history 에서 사람이 마지막으로 바꾼 칸의 값을 바꾸게 되면 `chosen_by_human` 이 있어야 한다. 없으면 `human_change_discarded` 다. AI 자신의 변경을 되돌리는 것은 그대로 된다. 사람이 부른 되돌리기에는 이 검사가 없다.
6. 개념을 고치는 일이므로 커서가 필요하다. 커서가 다른 쪽에 있으면 거절된다.
7. 특정 revision 하나만 빼는 기능은 없다. 사람의 화면에서는 8절의 되돌리기가 그 일을 한다.

## 8. 사람의 되돌리기와 다시 하기

사람이 화면에서 방금 한 변경을 Ctrl+Z 로 한 단계씩 되돌리고 다시 한다. AI 는 이 기능을 쓰지 않고 `restore` 를 쓴다.

1. **한 단계.** 사람이 한 화면에서 보낸 조작 요청 하나, 곧 그 사람의 `op` revision 하나가 한 단계다. 요청 안의 여러 조작은 함께 되돌아간다. 대상은 그 화면의 그 사람의 `op` 뿐이고, 옮기기, 이름 바꾸기, 화면 지우기, 메모, 질문함의 답, AI 의 변경은 대상이 아니다. 목록을 따로 저장하지 않고 history 에서 찾으므로 새로 고침이나 코어를 다시 켠 뒤에도 이어진다.
2. **아직 공통에 들지 않은 변경은 history 에서 뺀다.** 그 revision R 을 그 사람의 history 에서 거두고, 그 사실을 바뀐 record 가 없는 표시 revision(`withdraw`, 원인 `{ withdraw: R }`)으로 적는다. 거둔 revision 은 그 사람이 보는 내용, 합치기, AI 가 받는 `read_changes`, `aic watch` 의 대기 목록에서 빠진다. AI 에게는 마지막 revision 번호가 하나 늘어난 것만 보이고 내용은 가지 않는다. 표시를 revision 으로 두는 것은 같은 DB 를 쓰는 다른 코어의 캐시가 마지막 revision 으로 바뀐 것을 알기 때문이다. 공통 쪽에서 R 뒤에 AI 가 같은 record 를 고쳤어도 거절하지 않는다. R 을 빼면 그 record 는 AI 가 고친 값으로 보인다. R 이 풀리지 않은 부딪힘에 걸려 있으면 `open_conflicts` 다.
3. **이미 공통에 든 변경은 새 변경으로 되돌린다.** AI 가 이미 읽은 변경을 없애지 않기 위해서다. R 의 변경 줄마다 record 를 `before` 로 되돌리는 새 revision(`undo`, 원인 `{ undo: R }`)을 쓴다. R 이 만든 record 는 지우고, 지운 record 는 다시 만든다. R 의 record 가운데 하나라도 지금 값이 R 의 `after` 와 다르면 전체를 `changed_after`("그 뒤에 AI 나 다른 사람이 이 부분을 고쳐 되돌리지 않았습니다")로 거절한다. 일부만 되돌리면 화면이 어긋날 수 있기 때문이다. 거절해도 그 단계는 목록에 남고, 그 단계를 건너뛰어 더 앞을 되돌리지 않는다.
4. **다시 하기.** 거둔 R 은 `reinstate` 표시로 되돌려 넣는다. 그 사이 같은 사람의 다른 변경이 공통에 들어 R 이 남은 구간 밖으로 밀렸으면 R 의 바뀐 뒤 값을 넣는 새 변경(`redo`)을 쓴다. 공통에 든 R 을 되돌린 단계의 다시 하기는 R 의 `after` 를 다시 넣는 `redo`(원인 `{ redo: R }`)이고, 지금 값이 R 의 `before` 와 다르면 `changed_after` 다. 되돌린 뒤 새 변경을 하면 다시 하기 목록이 빈다. 거둔 R 은 지우지 않고 남아 `read_history` 에 보인다.
5. **검사.** 되돌린 뒤와 다시 한 뒤의 내용은 플러그인 검사를 거친다. 실패하면 `invalid_after_undo`, `invalid_after_redo` 다. 지금 고치는 화면이 아니어도 그 화면의 사람의 변경을 되돌린다. 화면의 개념은 편집 인스턴스가 아니어도 고칠 수 있게 되었기 때문이다(rawdev 2026-12-11, 그 전에는 `not_editing_instance` 로 거절했다). 보관 작업으로 옮긴 화면은 `moved`, 할 것이 없으면 `nothing_to_undo`, `nothing_to_redo`, 커서가 AI 에게 있으면 거절, 지운 화면이면 `instance_inactive` 다. 사람의 보는 값에 아직 들지 않은 AI 의 변경은 검사에서 보이지 않으므로, 그 경우 되돌리기는 되고 AI 의 다음 요청에서 합치기가 `same_record` 부딪힘으로 알린다.
6. **API.** `POST /api/documents/:d/undo` 와 `/redo`, 본문 `{ requestId, base, instance }`. `GET /api/documents/:d/undo-state?instance=` 가 `{ canUndo, canRedo }` 와 다음 단계의 요약을 준다. 모두 사람의 접속 구분자만 받고 AI 의 접속 구분자는 403 이다. MCP 도구는 없다.
7. **화면.** 위쪽 막대에 [되돌리기] 와 [다시 하기] 아이콘 버튼이 있다. 할 것이 없으면 흐리고, 마우스를 올리면 다음 단계의 요약을 보인다. 호스트에 초점이 있고 글 입력 칸이 아닐 때 Ctrl+Z(macOS 는 Cmd+Z)가 되돌리기, Ctrl+Shift+Z 와 Ctrl+Y 가 다시 하기다. 플러그인 화면(iframe) 안에서 누른 키는 호스트가 받지 못하므로, 플러그인은 초점이 글 입력 칸이 아닐 때 그 키를 `call('undo')`, `call('redo')` 로 보낸다.
8. **AI 가 아는 방법.** 되돌리기와 다시 하기는 다른 변경처럼 `read_changes` 와 알림으로 간다. 요약은 "사람이 되돌림: (R 의 요약)" 과 "사람이 다시 함: (R 의 요약)" 이다.
9. **없는 것.** 여러 사람이 함께 고칠 때 남의 변경 되돌리기, 옮기기와 화면 지우기와 메모의 되돌리기, 여러 요청으로 나뉜 동작을 한 단계로 묶기.

## 9. 작업 기록 읽기

1. **`read_changes { document, since? }`.** 마지막으로 읽은 뒤의 새 변경과, 전부터 남아 있는 자기 변경을 나눠 돌려준다. AI 는 작업을 시작할 때 이것부터 부르고, 앞 세션이 남긴 변경을 새 요청으로 되풀이하지 않는다. 참여자의 revision 과 함께 공통에 바로 든 것 가운데 보정, 옮김, 인스턴스 더하기와 버전 올리기, 질문함의 질문과 답을 누가 했는지 함께 적는다. 옮김은 "옮김: p1 에서 p2 로(사람이 옮김, h40)" 처럼, 결과물을 건넨 조작은 "결과물 a3 의 s2, s3 을 건네 조작함" 처럼 적는다. 사람이 공통에 들기 전에 거둔 변경과 그 표시는 싣지 않는다. 화면도 같은 읽기(`GET /api/documents/:id/changes?since=`, 호스트 부름 `readChanges`)를 쓰고, 코어가 함께 주는 종류와 값으로 화면의 언어 문장을 만든다.
2. **`read_history { document, at }`.** `at` 이 revision 이면 그때의 상태(그때 편집하던 인스턴스의 화면으로 그린 글), 바뀐 것, 원인, 참여자, 도구, 공통에 들었는지, 부모를 돌려준다. 원인의 선택은 펼쳐서 고른 글, 사람의 말, 결과물 id 를 함께 보인다. 사람이 거둔 revision 이면 `withdrawn` 이 붙는다. 그때 고치던 화면이 지금 지운 화면이거나 보관 작업으로 옮긴 화면이어도 읽는다. `at` 이 record 면 그 record 를 바꾼 revision 들(누가, 요약, 앞뒤 내용)을 돌려주고, 공통에 바로 든 보정, 처음, 인스턴스 revision 도 훑는다. 화면 API 는 `GET /api/documents/:id/history?at=` 다.
3. **지난 상태의 기준.** 과거 보기와 결과물의 기준은 그때의 공통 끝과 그때의 참여자 끝, 두 revision 으로 고정해 다시 만든다. 그때의 인스턴스 record 에 적힌 플러그인 버전으로 읽고, 지금 코어의 플러그인이 더 낮으면 `incomplete: "older_plugin"` 을 붙인다.
4. `read_image` 와 `read_content` 도 `revision` 을 주면 그때의 상태를 그린다.
5. 메모, 결과물, history 읽기는 플러그인을 불러오지 못해도 된다.

## 10. 코드 위치

- `packages/core/src/history/history.ts`: revision 과 갈래, 끝 상태 계산, overlay, 거둔 표시(`liveRevisions`, `withdrawnIn`).
- `packages/core/src/merge/merge.ts`: revision 단위 합치기(`mergeUpTo`), 부딪힘 찾기, 보정 뒤 이어 가기. 판정은 저장된 데이터만으로 하고 플러그인을 부르지 않는다.
- `packages/core/src/refindex/refindex.ts`: 참조 색인과 무른 참조.
- `packages/core/src/engine/engine.ts`: 이벤트의 처리 차례, 기준 검사, 보정(`applyCorrection`), `restore` 와 사람의 변경 보호(`checkRestore`).
- `packages/core/src/undo/undo.ts`: 사람의 되돌리기와 다시 하기.
- `packages/core/src/questions/questions.ts`: 질문과 답을 공통에 바로 넣기(`applyQuestions`).
- `packages/core/src/reads/reads.ts`: `readChanges`, `readHistory`.
- `packages/core/src/mcp/mcp.ts`: MCP 도구의 입력과 설명.
- 시험: `packages/core/src/history/history.test.ts`, `tests/e2e/undo.test.ts`, `tests/conformance/restore.test.ts`, `tests/conformance/questions.test.ts`, `tests/conformance/turn-context.test.ts`.

## 11. 결정 기록

- [999 3절 history](../history/999_decisions.md) (쌓기, 각자의 history, 별말 없으면 확정, 부딪힘, 사람의 선택, 참여자)
- [999 3.1절 여러 플러그인과 history transaction](../history/999_decisions.md) (commit 뒤의 되돌리기, 사람의 Ctrl+Z)
- [006 history 와 공유된 변화](../history/006_history_and_shared_changes.md) (같은 history 지점을 가리키고 복구한다)
- [011 8절 코어의 저장 구조, 9절 각자의 history 와 합치기](../history/011_first_loop_detail_design.md)
- [017 4.2절 history, 4.4절 merge](../history/017_first_loop_module_design.md)
- [029 4절 요청 하나의 처리, 6절 무른 참조](../history/029_core_memo_detail_design.md)
- [032 3.3절 편집 인스턴스, 3.6절 B 단계](../history/032_common_protocol_detail_design.md) (`switched_since_base`, `restore` 가 편집 인스턴스를 옮기지 않음)
- [032 22절 8번](../history/032_common_protocol_detail_design.md) (합칠 것이 없는 요청)
- [032 42절 사람의 되돌리기와 다시 하기](../history/032_common_protocol_detail_design.md)
- [033 4.3절](../history/033_shared_artifacts_detail_design.md) (플러그인 버전 올리기는 공통에 바로 넣는 revision)
- AiAkiv evt_41ce12d5e53246579494b35b34df64c0 (2026-11-30, 사람의 되돌리기 방법)
- [질문함](questions.md) 2절, 3절 (2026-12-23, 질문과 답은 공통에만 쓰고 기준을 바꾸지 않음)
