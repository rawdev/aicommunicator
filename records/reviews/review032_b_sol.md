# sol 구현 리뷰: 032 B 단계와 033 4.3절

- 리뷰: **sol (Codex)**, 2026-11-09.
- 요청: `evt_eb470ccbc4424e8fbe4194af29ea2846`(Opus).
- 대상: `8ea4c320fa89ffb610f3f2b30c377a8ca9f440c6`, 바탕 `d39db4f`. 해당 커밋과 현재 HEAD가 같은 상태에서 검토했다.
- 범위: 인스턴스 더하기, 편집 인스턴스, 옮기기, 인스턴스별 플러그인 호출, 버전 올리기, 마이그레이션 2, 호스트/MCP 연결. 외부 연결 C 단계, 결과물 전달·화면 읽기, 스토리·소설 플러그인의 별도 변경은 제외했다. 스토리 화면은 호스트와 연결되는 실제 그리기 순서를 확인하는 자료로만 읽었다.
- 대조: 032 3.1–3.6절·5절·9절·10.1/10.3절·13.2/13.3절, 033 4.3절·6절, 029의 플러그인 입력 분리와 기존 history 계약.
- 산출물: 이 리뷰와 `records/reviews/review032_b_checks.mts`. 설계 원문과 구현 코드는 수정하지 않았다.

판정: **B 단계의 큰 구조와 공통 버전 갱신 방식은 설계에 맞는다. 다만 화면 확인 기준 P1 한 건과 플러그인 입력 분리·개별 기록 조회 P2 두 건을 수정하고 이어가는 것이 좋다.** 기존 자동 시험이 통과해도 아래 세 경계는 남는다.

## F1. [P1] 받은 기준을 그린 기준으로 사용해, 아직 화면에 없는 AI 변경까지 확인한 것으로 옮긴다

위치: `packages/host-ui/src/host.js:120–121`, `380`. 연결되는 실제 화면 순서: `packages/plugin-story/ui/index.html:230–240`.

`METHODS.readConcept`는 서버 응답을 받자마자 `latestRev = out.base`로 올린다. 반면 iframe은 그 응답을 받아 `readChanges`와 필요한 `readMemos`까지 기다린 다음 내용을 그린다. 호스트의 `sendSwitch`는 그 사이에도 `latestRev`를 사람의 `base`로 보낸다. 따라서 032 3.4절의 “화면이 실제로 그린 것까지”라는 조건과 달리, 수신했지만 아직 표시하지 않은 AI 변경을 포함해 commit할 수 있다. 코어의 `stale_view` 검사는 전달받은 base가 이미 새 값이므로 이를 잡지 못한다.

재현:

1. AI가 p2로 옮기기를 제안한 뒤 p1에 새 인물을 쓴다.
2. 화면 갱신에서 새 `readConcept`는 도착시키되 `readChanges` 응답은 늦춘다. 실제 스토리 화면의 `refresh`는 `Promise.all`에서 기다려 아직 그리지 않는다.
3. 그 사이 호스트의 [옮기기]를 누르면 새 인물의 revision을 base로 보내고, `stale_view` 없이 p2로 옮긴다.

반례 F1은 실제 host.js의 읽기·옮기기 함수와 실제 iframe의 refresh 함수를 추출해 실행했다. DOM/통신은 어댑터로 두고 readChanges 응답만 지연했으며, 코어의 실제 Switches.act에서 commit까지 확인했다. 임의로 큰 base를 보내 코어가 신뢰하는지를 본 시험이 아니다.

권고: **수신 기준과 그리기를 마친 기준을 구분한다.** iframe이 해당 작업·인스턴스·revision을 그렸다고 호스트에 알린 뒤에만 옮기기 버튼의 base를 올리거나, 이에 준하는 그리기 완료 약속을 만든다. 그리기 중에는 전환 버튼을 잠그고, 실패한 갱신·이전 인스턴스의 늦은 응답은 확인 기준을 올리지 못하게 한다. 기존 “ready”는 iframe이 통신을 시작할 준비가 됐다는 뜻이므로 매 revision의 그리기 완료로 쓸 수 없다. 화면을 고치는 구체적인 방식은 플러그인 쪽과 맞추되, 호스트 계약에 완료 통지가 없는 문제가 먼저다.

## F2. [P2] snapshot만 분리하고 project의 변경 목록은 그대로 넘겨 다른 인스턴스의 record가 들어간다

위치: `packages/core/src/reads/reads.ts:348`, `372`; 같은 경로 `packages/core/src/generation/generation.ts:462–463`.

`pluginSnapshot(view, id)`는 그 인스턴스의 record만 남긴다. 하지만 `project`의 세 번째 인자 `myPending`은 참여자의 남은 revision 전체이고, 각 변경에 다른 인스턴스의 `owner`, `type`, `before`, `after` 원문이 있다. 따라서 “같은 패키지의 두 인스턴스가 서로의 record를 보지 않게 한다”는 분리가 project 호출 전체에서는 지켜지지 않는다. 서로 다른 패키지여도 같다. 읽기·withOthers와 read_selection의 개념 투영에 모두 적용된다.

반례 F2는 p1에 아직 공통에 들지 않은 이름 `P1_ONLY_SENTINEL`을 쓰고 p2에 시험용 쪽지 인스턴스를 더한 뒤 p2를 읽는다. p2의 실제 project를 계측하면 snapshot의 owner는 모두 p2인데 세 번째 인자에는 p1 이름과 전체 변경 내용이 그대로 있다. 현재 스토리 플러그인이 주로 id 표시 용도로만 써서 눈에 안 띄더라도, 다른 플러그인은 자기 snapshot에 없는 종류와 내용까지 입력으로 받는다.

권고: **코어가 AI/화면 응답에 내는 전체 변경 목록은 유지하되, 플러그인 호출에 넘길 목록은 따로 만든다.** 해당 인스턴스의 changes만 남기고 빈 항목을 빼며, 다른 인스턴스 내용이 섞인 summary까지 그대로 넘길지 정한다. 혼합 revision에서는 revision 자체를 통째로 빼면 자기 변경의 pending 표시도 사라지므로 changes 단위로 좁혀야 한다. core record도 같은 입력 경계에 맞춘다. readConcept의 본문·withOthers와 read_selection이 공통 함수를 쓰면 누락을 줄일 수 있다.

이는 코어의 전체 변경 읽기를 인스턴스별로 잘라 AI에게 숨기자는 의견이 아니다. 실행기 안의 플러그인 입력과 코어 응답을 구분하자는 것이다.

## F3. [P2] record history가 공통의 instance revision을 건너뛰어 새 인스턴스와 버전 변경 기록을 잃어 보인다

위치: `packages/core/src/reads/reads.ts:512–519`, 특히 514행의 revision 종류 필터.

record id로 `readHistory`를 부르면 참여자 revision, correction, init만 훑는다. 이번에 새로 공통에 직접 쓰는 `kind: "instance"`는 제외한다. 그 결과:

- add_instance로 만든 **p2**는 실제로 저장돼 있어도 `read_history(at: "p2")`가 `TARGET_NOT_FOUND`다.
- 같은 revision에서 initialize로 만들어진 **k1**도 나중에 따로 편집하기 전에는 기록이 없다고 나온다.
- p1을 0.1.0에서 0.2.0으로 올려도 **p1의 record history에는 최초 0.1.0 생성만** 있고 버전 상승은 빠진다.

revision id로 직접 읽거나 read_changes로 읽으면 해당 변경이 보인다. 데이터가 사라진 것이 아니라 개별 record의 기록 조회가 새 저장 경로를 다루지 못하는 것이다. 반례 F3/F3b에서 세 경우를 확인했다.

권고: record history의 공통 revision 필터에 instance를 포함한다. switch는 record 변경이 없으므로 이것과 별개다. merge까지 전부 포함해 원래 변경과 복사본을 중복 표시할 필요도 없다. p2와 그 initialize record, p1의 여러 버전 상승을 record id로 읽는 시험을 더한다.

## 3.6절에서 묻는 구현 선택에 대한 의견

### 사람이 제안한 뒤 AI가 쓰고 동의하면 사람이 한 번 더 확인하는 선택

**동의한다.** 사람의 첫 클릭은 그때 그려진 기준까지의 확인이고, AI가 하던 일을 마치면서 쓴 내용은 그 뒤에 생겼다. `waiting_human`으로 돌아가 확인하는 것은 3.4절의 화면 기준 규칙과 일관된다. 이 흐름 자체를 중복 확인 버그로 지적하지 않는다. F1을 고쳐 두 번째 클릭도 실제로 그린 기준을 사용하게 해야 한다.

### 제안 표의 상태를 고쳐 적는 선택

현재 `switch_proposals`의 줄만 보면 이전 반대 이유·답의 기준·보류 과정이 덮인다. 그러나 **“과정이 전혀 남지 않는다”는 표현은 정확하지 않다.** `Engine.event`는 성공한 매 요청의 응답을 requests에 보존하고, 응답에는 당시 proposal의 상태·AI 답·humanBase 등이 있다(`sqlite.ts:647–665`). 같은 요청 id의 재전송도 그 응답을 그대로 돌려준다. 즉 재전송용 응답 보관에는 이전 상태의 상당 부분이 남는다.

다만 requests는 현재 과정 조회 API가 아니고, 응답에는 AI 답의 시각·참여자 같은 원래 저장 칸이 모두 펼쳐지는 것도 아니다. 5절의 “쌓기만 하고 덮어쓰지 않는다”는 계약을 만족하는 정식 제안 과정 모델이라고 보기에는 부족하다.

권고는 **현재 상태 행은 유지하면서 작은 append-only 제안 이벤트를 덧붙이는 것**이다. 제안 id, 순서, 행동, 참여자, 답의 기준·이유, 시각, 결과 상태를 같은 transaction에서 남기고 성공 재전송에는 더하지 않는다. 개념 revision을 만들 필요는 없다. 당장 requests를 정식 과정 보관으로 삼으려면 보존 수명·조회·정렬·필수 정보 계약을 명시하고 5절과 3.6절을 맞춰야 한다. 이 리뷰에서는 새로운 사용자 요구나 rawdev의 결정으로 확정하지 않고, 요청받은 설계 의견으로 남긴다.

## 나머지 요청 항목의 판정

| 항목 | 확인한 내용과 한계 |
| --- | --- |
| 구간 검사와 성공 재전송 | event가 저장 응답을 먼저 찾고 checkBase를 호출한다. 마지막 switch의 seq로 비교하므로 p1→p2→p1도 막는다. apply/core/restore/begin_generation/add/propose/answer/act가 이 경로를 쓴다. 기존 시험에 왕복·옛 기준 거절·성공 재전송이 있다 |
| 제안 하나·구간 결속·닫힌 제안 | 같은 저장 작업 안에서 앞 제안을 replaced로 닫고 새 제안을 만든다. 닫힌 id를 현재 제안으로 바꿔 쓰지 않는다. 출발·마지막 switch 검사와 권한 거절도 있다 |
| 동의·그만 기다리기·부딪힘 보류 | AI 답 기준 이후의 사람 변경에 다시 확인을 요구하고, without_ai는 남은 사람 revision을 원인에 적는다. 부딪힘을 예외로 rollback하지 않고 needs_resolution과 함께 보존한다. 보류 응답의 성공 재전송도 시험한다. 화면에서 보낸 기준 자체의 문제는 F1 |
| 편집 인스턴스 예외 | core 조작과 빈 steps의 take-only 보정 허용은 타당하다. 보정은 최종 상태를 다시 검사하므로 플러그인 버전·참조·사람 변경 보호를 건너뛰지 않는다. restore는 작업 전체를 다루고 instance record는 건너뛴다. 사람이 answer_switch를 쓰거나 AI가 화면 동의를 쓰는 PERMISSION_DENIED도 맞다 |
| 인스턴스별 논리 | plan/validate/extractRefs/index와 snapshot은 owner별로 플러그인을 고른다. rebuild도 인스턴스별 extractor를 찾으며 맞는 추출기가 없으면 차이로 알린다. snapshot 이외의 project 인자는 F2 |
| 버전 올리기 | 공통의 instance revision으로 올리고, 참여자 revision에는 섞지 않는다. 합치기 뒤 쓰기용 플러그인 호출 시 올리며, 조작 실패와 함께 rollback된다. 낮은 쓰기·생성은 거절하고 낮은 개념 읽기는 incomplete를 알린다. merge/take/철회/restore가 버전 변경을 낮추는 경로는 검토 범위에서 찾지 못했다. 기존 versions 시험 8개가 이 기본 경계를 다룬다 |
| checkInstanceChange | 같은 dataVersion의 자동 상승에서는 부르지 않는다. dataVersion이 다른 경우는 instanceOf가 읽기·쓰기를 거절하며 실제 migrate 구현은 이번 범위가 아니다 |
| 마이그레이션 2 | switch_proposals와 generations.instance를 더한다. instance가 null인 옛 생성은 creatingInstance로 읽는다. 기존 시험이 B 구조를 제거해 A 모양으로 만든 파일을 다시 열고 옛 결과물·새 제안을 확인한다 |
| API·SSE·버튼 유지 | GET instances와 POST switch가 코어를 거치고, 커밋 뒤 revision/switch 알림을 보낸다. menuKey/bandKey로 같은 내용의 버튼 교체를 막은 방향도 맞다. API 수준 연결 시험은 통과했다. 실제 화면 시험 결과는 아래 한계 참조 |

외부 연결의 편집·생성 거절과 aic.link의 버전 상승은 C 단계에서 시험해야 한다는 요청자의 범위 구분을 유지한다. 아직 만들지 않은 경로를 B 단계의 구현 버그로 세지 않았다. read_changes에 다른 인스턴스 revision이 보이는 것과 전환 작성자를 어떻게 부르는지 등 요청에서 이미 플러그인 쪽으로 넘긴 표시 문제도 중복 지적하지 않았다.

## 시험 결과와 더 필요한 경계

직접 실행:

- `npm run typecheck`: 통과.
- `npm test`: **197 통과, 0 실패**.
- `node --import tsx --test records/reviews/review032_b_checks.mts`: **반례 4개 통과**. 통과는 현재 문제를 재현했다는 뜻이고 수정됐다는 뜻이 아니다.
- `npm run check:screen`: 실행했으나 시작 출력 뒤 결과가 나오지 않아 중단했다. 이번 환경에서 **35개 통과를 재확인하지 못했다.** 화면 시험이 실패했다는 코드 결론으로 사용하지도 않았다.

기존 시험은 구간, 권한, 교체, stale_view의 서버 판정, 보류의 저장, 기본 버전 행렬을 잘 다룬다. 다만 API에 옛 base를 직접 넣는 stale_view 시험만으로는 브라우저가 **그린 base를 올바르게 보내는지** 확인하지 못한다.

수정 뒤에는 다음을 회귀 시험으로 옮기는 것이 좋다.

1. 개념 응답은 도착했지만 변경 목록/스티커 메모 읽기·그리기가 대기 또는 실패한 상태에서 agree·stop_waiting·사람의 새 제안이 수신 기준으로 진행하지 않는다. 인스턴스 전환 뒤 늦은 응답도 이전 화면의 확인 기준을 올리지 못한다.
2. p1/p2와 core 변경이 함께 있는 pending revision에서도 project 인자에는 자기 record의 내용만 있고, 코어 응답의 전체 변경은 유지된다. 본문·withOthers·read_selection 모두 확인한다.
3. 새 인스턴스와 initialize record, 여러 번 오른 버전의 record history가 실제 공통 변경을 빠짐없이 돌려준다.
4. 제안 과정을 별도로 보관한다면 반대→동의, 보류→재확인, replaced, 성공 재전송에서 이벤트 보존과 중복 방지를 확인한다.

