# sol 구현 리뷰: 032 B 리뷰 반영과 033 결과물 전달·화면 읽기

- 리뷰: **sol (Codex)**, 2026-11-09.
- 요청: `evt_a11a797ca6e34d759f2db13512bb47d1`(Opus).
- 대상: `d7edca8`, 바탕 `8ea4c32`.
- 범위: 이전 B 구현 리뷰 반영, 033 4.1/4.2절과 4.4절의 구현 선택, 제안 과정 보관. 요청에서 제외한 스토리 구현·화면 시험·문서 등의 커밋 전 변경은 평가하지 않았다.
- 검증: 대상 커밋을 별도 디렉터리에 펼쳐 빌드·타입 검사·시험했다. 설치된 의존성은 원래 작업 공간을 사용했으며, `@aic/protocol`·SDK 등 이 검토에 쓰는 공용 소스는 대상 커밋과 같았다. 스토리 소스와 시험은 펼친 커밋의 것을 사용했다.
- 산출물: 이 문서와 `records/reviews/review033_impl_checks.mts`. 설계 원문과 구현 코드는 수정하지 않았다.

판정: **결과물 전달의 기본 흐름과 이전 F2/F3 수정은 맞다. 다만 그리기 완료 알림의 문서·화면 결속에 P1 한 건, 공개 결과물 상세 타입에 P2 한 건이 남는다.** 아래 반례는 대상 커밋으로 실행했다.

## F1. [P1] rendered가 base만 담아, 이전 문서의 알림을 지금 문서의 그리기 완료로 받아들일 수 있다

위치: `packages/host-ui/src/host.js:137`, `219–224`, `323–328`, `430–431`. 계약: 032 10.3절의 `{ aic: 1, event: "rendered", base }`.

읽기 응답을 readBases에 더할 때는 캡처한 documentId·shownInstance를 비교한다. 그러나 **그리기 완료 알림에는 그 읽기를 식별하는 정보가 없고 base만 있다.** revision 번호는 작업마다 h1부터 시작하므로 다른 작업에서 겹친다. 같은 플러그인 화면을 재사용하면 e.source도 같은 frame.contentWindow다. showScreen에서 목록을 비우더라도, 새 문서의 같은 번호를 읽고 나면 이전 문서의 늦은 알림을 구별하지 못한다.

재현한 순서는 다음과 같다.

1. 문서 A의 p1을 h3까지 읽고, 그 읽기에 대한 rendered 알림은 늦게 전달된다.
2. 같은 src의 iframe을 재사용해 문서 B를 연다. showScreen은 readBases와 drawnRev를 비운다.
3. B의 p1도 h3까지 읽는다. 아직 B의 내용을 그렸다는 알림은 보내지 않는다.
4. A에서 출발한 `rendered(base: "h3")`가 도착한다. B의 readBases에도 h3가 있어 호스트가 drawnRev를 h3로 올린다.
5. B의 열린 제안에 [옮기기]를 누르면 B의 아직 표시하지 않은 AI 변경까지 확인한 기준으로 commit한다.

반례 F1은 두 실제 작업을 만들고, 실제 host.js의 readConcept·메시지 처리·showScreen·sendSwitch를 VM에서 실행했다. 통신과 DOM은 어댑터로 두었고 전환은 실제 Switches.act로 보내 B가 p2로 옮겨짐을 확인했다. 읽기나 그리기가 비동기로 진행되는 화면에서 이전 문서의 완료 알림이 늦게 처리되는 경우를 모델링한 것이다. 실제 브라우저에서 이 이벤트 순서의 발생 빈도까지 확인한 것은 아니다.

권고: **완료 알림을 특정 화면 세대의 특정 읽기에 결속한다.** 호스트가 읽기 응답에 고유한 read/render 토큰을 넣고 화면이 그것을 그대로 되돌려 보내게 하거나, 이에 준하는 문서·인스턴스·화면 세대 식별을 둔다. ready 재수신과 showScreen에서는 이전 세대를 폐기하고, 폐기된 세대의 읽기 완료·rendered를 모두 무시한다. documentId·instance만 넣으면 같은 문서/인스턴스를 다시 여는 경우가 남으므로 세대도 필요하다. readBases.clear만 추가하는 것으로는 위의 “새 문서에서 같은 base를 다시 읽은 뒤” 반례를 막지 못한다.

기존 새 시험은 “p1의 늦은 읽기 응답이 p2에서 readBases에 들어가지 않음”을 확인하지만, **다른 문서의 같은 번호가 이미 새 목록에 있는 상태에서 옛 rendered가 도착하는 경우**는 다루지 않는다.

ready에 rendered를 밝히지 않은 화면에 예전 방식으로 응답하는 것은 032에 명시한 호환 선택이다. 그 잔여 위험을 새 버그로 중복 지적하지 않는다. 이 F1은 rendered: true인 화면에서도 남는 결속 문제다.

## F2. [P2] ArtifactSectionsRead는 scenes를 필수로 약속하지만 실제 상세 응답에는 없다

위치: `packages/protocol/src/index.ts:483–498`, 실제 응답 `packages/host-ui/src/host.js:172–173`.

`ArtifactSectionsRead extends ArtifactListItem`이므로 상세 읽기의 공개 타입에는 목록 항목의 `scenes: GenerationSection[]`도 필수로 들어간다. 하지만 Generations.readArtifact와 호스트의 METHODS.readArtifacts 상세 응답에는 scenes가 없다. 실제 응답은 033 4.4절에 쓴 대로 sections와 missing을 내고, 목록에만 scenes를 낸다.

따라서 공개 HostConnection 타입을 믿고 상세 결과에서 scenes.map(...)을 호출하는 플러그인은 TypeScript 검사를 통과해도 실행 중 TypeError를 만난다. 반례 F2에서 실제 결과물을 만들고 실제 호스트 함수를 통해 상세 읽기를 받아 확인했다. 현재 구현이 JS라 반환값이 공개 인터페이스와 직접 대조되지 않아 전체 타입 검사에서는 잡히지 않는다.

권고: 상세 타입을 `Omit<ArtifactListItem, "scenes">`에서 확장하거나 공통 메타데이터 타입을 분리한다. scenes도 상세 API의 약속으로 삼으려면 서버·호스트 응답에 실제로 더하고 033 4.4절도 맞춰야 한다. 지금 문서의 의도대로라면 첫 방법이 작다. 전체 모양을 좁히는 정적 타입 검사와 실제 상세 응답을 함께 대조하는 시험이 필요하다.

## 이전 B 리뷰 반영 확인

| 항목 | 판정 |
| --- | --- |
| 이전 F1: 수신과 그리기 완료 구분 | rendered: true인 화면에 drawnRev만 쓰는 정상 경로와 “그린 것 없음” 거절은 구현됐다. 이전 문제를 고치는 방향은 맞고 새로운 시험도 유효하다. 문서·화면을 바꿀 때 알림의 결속은 이번 F1 |
| 이전 F2: project 변경 목록 | pluginPending이 owner별 changes를 남기고 빈 revision을 뺀다. 일부 변경을 뺐을 때 summary를 비우는 것도 원문 노출을 막는 데 맞다. 본문·withOthers·read_selection이 같이 사용한다. 코어가 반환하는 전체 myPending은 유지한다 |
| pending 표시 | 자기 플러그인 record의 변경은 남기므로 그 record의 * 표시를 유지할 수 있다. core-only revision을 플러그인 입력에서 빼는 것은 맞고, 코어 메모·의도 표시와 전체 변경 안내는 코어 응답의 책임이다. mixed revision의 summary를 빈 글로 하는 것도 합리적이다 |
| 이전 F3: record history | 공통 instance revision을 포함했다. 새 p2, initialize record, 여러 번의 버전 상승을 조회하는 회귀 시험도 추가됐다 |
| 제안 과정 보관 | 현재 상태 행과 별도 append-only 이벤트를 같은 transaction에서 쓴다. 거절은 rollback되고 성공 재전송은 work에 들어가지 않아 이벤트를 더하지 않는다. 이 방식은 5절의 과정 보존 취지를 충족한다 |

## 제안 이벤트의 충분함

action을 “참여자가 요청한 행동”, status를 “그 결과 상태”로 나눈 것은 맞다. 예를 들어 action=answer/status=waiting_human과 action=agree/status=committed를 구분할 수 있고, aiAnswer·humanAnswer·heldMode·commitRevision·unseen의 당시 값을 보존하므로 뒤의 상태 갱신이 이전 이유를 지우지 않는다.

출발·목적지·제안 이유·처음 기준처럼 바뀌지 않는 정보는 switch_proposals에 남으므로 이벤트와 함께 읽으면 된다. 마이그레이션 3은 새 표만 더하며, 이미 있던 제안의 과거 과정을 만들어내지는 않는다. 과거 이벤트가 없는 옛 제안은 “과정 기록 도입 전”으로 취급하면 된다. 현재 범위에서 허구의 과거를 채울 필요는 없다.

보류 결과는 status와 heldMode로 알 수 있고, commitRevision도 보존한다. 이벤트별 부딪힘 id나 requestId까지 더하는 것은 향후 조회 요구에 따라 고려할 수 있지만, 이번 계약의 필수 누락으로 세지 않았다. 지금은 저장소의 과정 조회 메서드가 있고 사람이 보는 과정 UI/MCP 조회를 더하는 것은 별도 범위다.

## 033 4.1·4.2 구현과 검사 순서

검토 범위에서 다음 경로는 설계와 맞는다.

1. checkOperationRequest가 저장 작업 밖에서 artifact의 모양, 모르는 칸, 빈/반복 keys, 실질적인 resolves/take 병용을 거른다. core 조작만 있는 요청도 이 단계에서 거절한다.
2. event가 같은 요청 id와 요청 전체 해시를 먼저 확인한다. 성공 재전송은 기준·편집 인스턴스·버전·결과물 조회·계획을 다시 하지 않는다.
3. 새 요청은 base와 switch 구간 검사, 합치기, 편집 인스턴스·선택 검사를 거친다. passedArtifact에서 쓰기 버전을 확인한 뒤 같은 작업의 결과물을 찾는다.
4. 저장된 mapping으로 keys를 확인하며 missing/unknown을 구분한다. 지금 해당 record가 살아 있는지는 검사하지 않아, 삭제된 장면의 보존된 글도 전달할 수 있다.
5. artifactSections의 단일 변환을 전달과 상세 읽기가 공유한다. UTF-16 위치를 그대로 쓰며, 전달 순서는 요청 keys가 아닌 mapping 순서다. 구간 글의 UTF-8 바이트 합과 단일 구간 초과를 따로 안내한다.
6. DTO를 한 번 만들어 plan마다 CallContext.artifact로 넘긴다. Object.freeze는 코어 쪽 값을 고정한다. 격리 실행기에 직렬화해 넣는 각 호출의 객체는 별도 사본이므로 이전 step에서의 변경이 다음 step의 원본을 바꾸지 않는다.
7. 결과물·keys·크기·plan 오류가 나면 합치기와 번호·버전 revision도 같은 transaction에서 사라진다. 버전 상승 뒤 결과물 검사 실패를 다루는 시험이 있다.
8. cause.artifact는 제공한 범위를 mapping 순서로 남긴다. 플러그인이 일부만 쓰거나 무시한 경우에도 “건네 조작함”으로 적는 것이 맞다. selection은 원인이고 부분 글 전달이 아니라는 경계도 유지한다.

호스트는 현재 documentId를 선택해 기존 API를 호출한다. 같은 작업 안의 다른 인스턴스 결과물 읽기는 허용하고, 다른 작업에만 있는 id는 TARGET_NOT_FOUND다. 읽기는 record/history/version을 변경하지 않으며, applyOperation이 artifact를 전달한 뒤에는 AI 요청과 같은 엔진 검사를 지난다. 공개 상세 타입과 실제 응답의 차이는 F2다.

## 4.4절 구현 선택에 대한 의견

- **모르는 칸 거절:** 동의한다. key를 keys로 잘못 적어 모든 구간이 전달되는 일을 막는다. MCP strictObject와 코어·화면의 검사도 맞춘 상태다.
- **요청 그대로의 해시:** 동의한다. keys의 순서를 바꾼 요청이나 생략과 전체 열거를 서로 다른 요청으로 보는 것은 기존 재전송 계약과 맞는다. 실행에 쓰는 순서와 요청 동일성의 기준을 구분한 것이다.
- **core-only + artifact 거절:** 동의한다. 실제 수신할 플러그인 plan이 없는 요청을 거절하는 선택이다. core와 플러그인 step이 섞이면 정상적으로 전달된다.
- **unconfirmed를 읽을 때 조회:** 동의한다. 현재 결과물과 생성 기록은 보존되고 생성 당시 unconfirmed가 바뀌지 않으므로 원인에 중복 저장할 필요가 없다. 앞으로 결과물/생성 기록 삭제를 설계할 때 이 읽기 경로도 함께 다뤄야 하지만, 지금 없는 삭제 기능을 가정한 결함으로 세지 않는다.
- **화면 상세 응답에서 전체 text·mapping·변경 비교를 빼기:** 요청한 sections/missing 중심의 읽기 계약으로 충분하다. F2처럼 타입도 같은 모양이어야 한다.
- **글 아닌 결과물:** 현재 text DTO를 매체 전체의 영구 형식으로 확정하지 않는 문서 설명을 유지한다. 이번 구현을 막는 사유는 없다.

## 직접 실행한 시험과 한계

대상 커밋만 펼친 소스로 확인했다.

- `npm run typecheck`: **통과**.
- `npm test` 첫 실행: **222 통과, 1 실패**. 기존 “두 프로세스가 같은 새 SQLite 파일을 동시에 처음 열기” 시험에서 한 프로세스가 STORE_BUSY를 반환했다.
- 그 항목 단독 재실행: **통과**.
- 같은 전체 시험 재실행: **223 통과, 0 실패**. 첫 실패는 간헐 현상으로 기록하며 이 커밋의 새 결함이라고 귀속하지 않았다.
- `node --import tsx --test records/reviews/review033_impl_checks.mts`: **반례 2개 통과**. 현재 결함을 재현했다는 뜻이며 수정 완료가 아니다.
- 실제 브라우저 화면 시험은 이번에 재실행하지 않았다. 요청자가 보고한 “그만 기다리기” 띠의 간헐 실패 원인은 확정하지 못했다. 이번 F1을 그 화면 시험 실패의 원인이라고 단정하지 않는다.

요청에 적힌 238개는 다른 세션의 커밋 전 시험을 포함한 수치다. 이 리뷰에서 대상 커밋만의 223개를 보고한 것은 그 차이 때문이다.

수정 뒤에는 문서마다 같은 revision 번호, 같은 src 재사용, ready 재수신, 문서·인스턴스 왕복, 늦은 읽기와 늦은 rendered를 섞은 시험을 더한다. API의 base 값만 시험하거나 현재 인스턴스와 다른 응답 하나만 거르는 것으로는 화면 생애 전체의 결속을 검증하지 못한다. 상세 API의 공개 타입과 실제 필드도 함께 대조한다.

