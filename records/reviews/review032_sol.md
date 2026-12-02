# sol 설계 리뷰: 032 공통 프로토콜과 외부 연결

- 리뷰: sol (Codex), 2026-11-08.
- 요청: evt_5486487b3357444d8386e832ed7d733d.
- 대상: 작업 트리의 docs/ko/history/032_common_protocol_detail_design.md와 docs/ko/plugins/link-tools.md. 바탕 커밋 9065a38.
- 대조: 공통 프로토콜 초안의 가/나/다, Fable 리뷰 evt_6c0cde8473934384b55ce27ad3fdca1a, Astra 답 evt_98fce8dc472743dc9feb22d88de41320, 999 3.1절, 현재 store/engine/history/merge 및 설치된 MCP SDK.
- 성격: 구현 전 sol의 의견이다. rawdev의 세 추가 결정(DB 인터페이스, 옮기기 선행, 사람의 연결 파일)은 그대로 따른다. 설계 원문과 구현 코드는 바꾸지 않았다.

책임 분리와 만드는 순서에는 동의한다. 외부 호출을 DB transaction 밖으로 분리하고, 개념 history와 외부 실행/관찰을 나누고, 제조사 코드를 코어에 넣지 않는 구조도 맞다. 다만 아래 실패 사례가 계약에서 닫히지 않아 그대로 구현하기에는 이르다.

## 1. [P1] SQLite의 비동기 transaction에는 작업 잠금과 별도로 연결 소유권이 필요하다

위치: 032 2.2절, 특히 56행.

현재 Store는 DB 연결 하나를 공유한다. 이를 비동기로 바꾸고 작업별 잠금만 두면, 작업 A가 BEGIN IMMEDIATE 뒤 await한 동안 다른 작업 B가 같은 연결에서 BEGIN을 실행할 수 있다. 두 작업의 잠금은 다르므로 이를 막지 못한다. 같은 연결에서 transaction은 중첩되지 않는다.

현재 의존성으로 직접 재현했다. 같은 better-sqlite3 연결에서 BEGIN IMMEDIATE, await Promise.resolve(), 다른 작업의 BEGIN IMMEDIATE 순서로 실행하면 'cannot start a transaction within a transaction' 오류다. 이는 아직 없는 032 구현의 버그 재현이 아니라 제안한 잠금 범위의 반례다. [SQLite transaction 명세](https://sqlite.org/lang_transaction.html)는 연결 안의 BEGIN 중첩 불가와 DB 파일당 동시 writer 하나를 명시한다.

권고: SQLite는 한 연결을 쓰는 동안 transaction 전체를 DB 연결 단위로 잠그자. 병렬 읽기나 여러 연결을 쓰려면 연결 대여, SQLITE_BUSY 대기와 재시도까지 구현 계약으로 정한다. PostgreSQL에서는 각 transaction이 풀의 연결 하나를 전용으로 쓰고 모든 작업 쓰기가 같은 작업 advisory lock을 얻은 뒤 counters/기준/상태를 읽도록 한다. 조회도 일관된 상태를 약속하므로 같은 잠금/스냅샷 정책이 필요하다. 전역 blobs, 참여자, migration의 잠금과 tx 안 putBlob의 소속도 정의해야 한다.

시험: 서로 다른 작업의 transaction을 barrier로 교차시키기, 같은 작업의 동시 nextId/요청 재전송, rollback 중 다른 작업 읽기, 두 프로세스의 SQLite 쓰기. PostgreSQL은 나중 구현하더라도 연결/잠금 계약은 지금 명시한다. [PostgreSQL advisory lock 명세](https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS)는 transaction 수준 잠금의 수명을 설명한다.

## 2. [P1] 옮기기 commit을 rollback하면 방금 찾은 충돌도 사라진다

위치: 032 3.4절 commit 3번(115행).

'합치기에서 부딪힘이 생기면 저장 작업을 버리고 needs_resolution만 별도로 저장'하면 merge가 만든 conflict도 rollback된다. 화면에는 풀어야 한다고 나오지만 실제로 고를 conflict id가 없다. 재시도해도 같은 곳에서 발견했다가 지우는 흐름이 반복된다. 이 문제는 앞 옮기기 토론에서도 다뤘다(evt_f1ec540493dc48c4b43a5b45459645a2 1.2절).

실제 현재 merge/store로 확인했다. 같은 글 줄을 양쪽에서 다르게 고치고 transaction 안에서 mergeUpTo하면 c1이 생긴다. 그 transaction을 버리면 openConflicts는 빈 목록이다.

권고: 유효한 옮기기 요청이 새 충돌을 발견한 경우에는 '요청 처리, 이동 보류'라는 성공 결과로 처리하여 허용된 합치기와 충돌 및 needs_resolution을 함께 저장한다. 편집 인스턴스와 switch commit은 바꾸지 않는다. 잘못된 기준/입력의 거절과 구분하고 재전송 응답도 저장한다. 꼭 rollback하려면 conflict의 재계산/안전한 저장 경로를 별도로 정의해야 하며 상태 글자만 저장해서는 안 된다.

시험: 기존 충돌이 없고 commit 중 처음 발견되는 충돌, 그 id로 보정, 옮기기 재시도, 응답 유실 후 같은 요청 재전송.

## 3. [P1] 화면이 즉시 그린다는 가정으로 미열람 변경을 합치고, 옛 구간 요청을 막을 계약도 빠져 있다

위치: 032 3.3~3.4절, 10.3절.

3.4절 2번은 AI의 남은 변경을 모두 넣으면서 '화면이 바로 그리므로 사람이 봤다'고 한다. SSE 전달과 화면 그리기는 저장보다 늦을 수 있다. 사람이 h10을 그린 상태에서 옮기기를 눌렀고 AI h11이 막 저장됐으면, 입력 base:h10에 없던 h11까지 사람의 확인으로 처리된다. 잠금을 걸어도 이미 보냈던 base를 사람이 실제로 그린 최신 기준으로 만들지는 못한다.

또 편집 인스턴스 일치만으로는 이전 구간의 늦은 요청을 막지 못한다. p1에서 요청이 지연된 사이 p1→p2→p1로 돌아오면, 첫 p1 구간의 요청도 인스턴스가 같아 통과할 수 있다. 코어 조작/restore/생성은 인스턴스 제한이 없어 더 명시적인 구간 검사가 필요하다. 그만 기다리기 뒤 AI가 아직 읽지 않은 사람 변경을 남기는 예외와 함께 지켜야 하는 경계다.

권고:
- agree/stop_waiting은 화면이 일관되게 다시 읽고 실제로 표시한 기준을 보낸다. 그 기준까지 처리하거나 최신 여부를 transaction 안에서 검사하고, 새 변경이 있으면 다시 보여 준다.
- proposalId를 정확히 검증하고 출발/목적지와 전환 구간에 묶는다. 취소/교체된 제안의 옛 답은 새 제안에 쓰지 않는다.
- 완료된 switch revision을 구간 id로 사용하고, 새 쓰기/합치기 요청의 기준이 그 경계 전이면 다시 읽도록 거절한다. p1→p2→p1도 구별한다. 이미 저장된 요청의 재전송은 먼저 원래 응답을 돌려준다.
- 사람이 바꾼 경우뿐 아니라 AI가 동의/제안 뒤 새 내용을 쓰면 AI의 이전 동의가 계속 유효한지도 명시한다. 정상 commit은 양쪽 현재 변경이 반영됐고 확인 범위가 맞아야 한다. without_ai만 정해진 미확인 사람 변경을 남긴다.
- 확정되지 않은 의도/메모도 실제 내용 변경이다. normal commit 검사에서 빼지 않는다.

바뀐 record 없는 switch revision을 공통에 남기는 방식 자체에는 동의한다. history/rebuild의 내용 변화와 제어 이벤트 효력을 구분해, 나중 merge/restore에서 switch가 재실행되지 않게 하면 된다.

## 4. [P1] requested/진행 중 재전송, crash, 잘못된 응답의 적용 여부가 닫히지 않는다

위치: 032 4.1절 137행, 4.3~4.4절, link-tools 2절·7~8절.

A/외부 호출/B 순서는 맞지만 상태표에는 A 뒤 프로세스가 죽어 requested로 남는 경우와 requested/accepted/running에 같은 AI 요청 id가 다시 오는 경우의 동작이 없다. A만 저장했는지 외부는 실행됐고 B만 빠졌는지 재시작 후 알 수 없다. 실행 중의 중복 호출도 non-idempotent 서버에 두 번 보내면 안 된다.

응답 스키마가 틀렸다고 호출을 단순 failed/PLUGIN_FAILURE로 닫는 것도 적용 안 됨의 증거는 아니다. 외부는 이미 썼고 응답 직렬화만 틀릴 수 있다. 이런 경우 invalid_response는 진단 이유이고 외부 적용 상태는 unknown이어야 한다.

처음 send의 응답을 잃으면 externalId와 job도 모를 수 있다. 현재 observe 입력은 externalId가 필수라 'job이 없으면 version과 조각으로 대조'하는 경로가 그 첫 전송에는 존재하지 않는다. 비멱등/관찰 미지원 서버라면 이 경우 정말로 복구 불가한 unknown으로 남을 수 있음을 명시해야 한다. requestId로 결과를 찾는 기능이나 미리 배정된 externalId를 추가하는 것도 선택지다.

권고: AI 요청 인자 hash와 제조사 UUID, 고정 payload를 A에 저장하고 중복 요청/다른 인자 재사용을 구별한다. active attempt의 배타 점유와 crash 뒤 불명 처리를 정의한다. requested/accepted/running은 기존 진행 기록을 반환하고 재실행하지 않는다. idempotent 서버의 unknown 재전송은 같은 UUID와 정확히 같은 payload로만 한다. 관찰/늦은 응답의 상태 전이는 허용된 방향으로 검증하고, 늦은 running이 done을 되돌리지 않게 한다.

idempotentRequests의 보존 기간과 계정/도구 범위도 공개 계약에 적자. 서버 재시작으로 dedup 기록이 사라질 수 있다면 true만으로 무한 기간 안전한 재실행을 약속할 수 없다.

## 5. [P1] 마지막 '요청한 결과물'을 기준으로 비교하면 미적용 열쇠가 다음 갱신에서 빠진다

위치: 032 5절 transmissions, 6.2절, link-tools 6절.

처음 s1=A0, s2=B0를 보냈다고 하자. 새 결과물은 s1=A1, s2=B1이고, 갱신은 s1만 성공하거나 apply:[s1]만 명시했다. 외부의 실제 상태는 A1/B0다. 그런데 '마지막 전송본'을 새 결과물 A1/B1 전체로 잡으면 같은 결과물로 다시 갱신할 때 두 열쇠가 모두 같다고 나온다. B1은 한 번도 적용되지 않았는데 기본 apply에서 사라진다. partial의 s2:failed/unknown, conflict/failed인 최신 요청에도 같은 문제가 있다.

권고: 시도한 payload와 실제로 적용된 상태를 구분한다. 열쇠마다 마지막 성공한 내용/기준/삭제 상태를 추적하거나 그와 동등한 적용 snapshot을 만든다. 명시적으로 뺀 열쇠와 실패/불명 열쇠는 성공 기준을 앞으로 보내지 않는다. unknown을 '같음'으로 취급하지 않고 관찰/대조가 필요함을 표시한다. 결과 버전은 표현 전체의 표지이고 모든 열쇠가 그 요청의 내용이 됐다는 뜻은 아니다.

시험: 부분 apply의 done, partial의 applied/failed/unknown, conflict 뒤 동일 결과물 재시도, remove 일부 실패, 두 장면이 한 조각인 combined의 일부 갱신. 마지막 경우 제조사가 비대상 내용을 보존할 수 없으면 무조건 덮기 대신 적용 불가를 알려야 한다.

## 6. [P1] expectedVersion을 서버가 자동으로 '최신'으로 고르면 호출자가 읽은 기준을 잃는다

위치: 032 6.2절 227행, 9절 update_representation 입력.

제조사 요청에는 expectedVersion이 있지만 AI의 update_representation 입력에는 없다. 코어가 저장소의 마지막 관찰/결과 버전을 자동으로 고른다. AI 도구 A가 v0을 읽은 뒤, 같은 참여자의 도구 B가 외부 사람 수정 v1을 관찰해 저장하고, A의 옛 판단으로 갱신이 들어오면 코어는 v1을 달아 보낸다. 외부 CAS는 성공하지만 A가 읽지 못한 사람 수정이 덮일 수 있다. conditionalUpdate:true가 지키는 것은 전달한 token과 실제 쓰기의 일치이지 호출자의 검토 여부가 아니다.

권고: read_reports/dry_run이 준 외부 expectedVersion 또는 관찰 id를 실제 update 요청에 받는다. 저장 작업 A에서 최신 알려진 상태와 비교하여 달라졌으면 다시 읽게 한다. 코어가 호출자의 token을 몰래 최신으로 올리지 않는다. 개념 base를 외부 호출에 붙일 필요는 없지만 외부 상태의 기준은 필요하다. unguarded는 이 검사와 제조사의 조건부 쓰기를 명시적으로 포기하는 경우로 구분한다.

제조사 계약도 버전 비교와 실제 적용 사이의 원자성을 요구해야 한다. accepted 뒤 큐에서 기다리는 동안 사람이 고쳤다면 실행 시점에 다시 검사해야 한다. 접수 시점 검사만으로는 사람 수정 보호가 되지 않는다.

## 7. [P1] 공개 outputSchema가 약속한 상태별 모양과 오류 전달에 맞지 않는다

위치: link-tools 2절 3번, 5절 출력 스키마, 6~8절.

두 가지를 실제로 확인했다.

1. send 출력 schema는 required가 status와 representation뿐이다. 그래서 {status:done,representation:{externalId:x}}가 JSON Schema 검사에 통과한다. version/pieces/mapping이 없는데도 유효하며 accepted의 job, partial의 results도 필수가 아니다. 문장으로 쓴 약속을 schema 또는 별도 규범 검사로 강제해야 한다.
2. 성공 outputSchema를 선언하고 isError:true의 structuredContent에 {error:NOT_FOUND,message:...}를 넣으면, 설치된 공식 MCP SDK Client가 이를 outputSchema와 비교해 -32602로 거절한다. InMemoryTransport의 실제 Client/Server로 재현했다. 오류를 구조화해 주는 현재 계약을 지키려면 공개 출력 schema에 오류 분기도 포함하거나 공통 envelope를 사용해야 한다. AIC는 isError의 의미와 오류 분기 일치도 함께 검사한다.

권고: 실제 배포 schema의 oneOf/if-then으로 done/partial/accepted/running/conflict/failed에 맞는 필수 필드를 강제하고 오류 분기도 선언한다. update의 conflict 응답 schema와 reports 정의도 완전한 참조로 배포한다. 문서가 의도적으로 축약한 $ref 자체는 결함으로 지적하지 않는다. [MCP 도구 명세](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)의 structured output 계약과 설치 SDK의 실제 동작을 함께 확인했다.

추가 검증: key/piece id 유일성, mapping의 존재하는 keys/pieces, whole/split/combined의 개수 규칙, candidate를 확정 대응으로 쓰지 않기, apply/remove 중복과 교집합, jobs:true이면 진행을 읽을 수 있는 observe 지원. done이 실제 완성인지 빈 틀인지는 meaning에 밝히되 위 구조 검사를 생략하지 않는다.

## 8. [P2] basedOn을 실행 결과 버전에만 맞추면 두 번째 외부 편집부터 기준을 잃는다

위치: 032 5절 보고 기준, link-tools 3.2절·8절.

전송 결과가 v0이고 사람이 두 번 손봐 v1, v2가 되었다고 하자. 보고 r1.basedOn=v0, r2.basedOn=v1은 공개 계약에 맞다. 하지만 실행 결과 version=v1인 전송은 없으므로 r2는 바로 '기준 모름'이 된다. 관찰 v1이 있어도 032는 실행 기록에서만 찾는다. version을 내용 hash로 쓰는 본보기 서버에서는 되돌림으로 같은 token이 재등장해 실행 기록 둘에 맞을 수도 있다.

권고: 외부 직전 상태 버전과 AIC 전송 기준을 별개로 나타내거나, 보고에 from/toVersion과 전송 기준 lineage를 두고 관찰 이력까지 따라가자. 모르면 임의로 최신 전송에 붙이지 않는 현재 보수적 처리는 유지한다. '기준 모름'을 허용하는 것 자체는 안전하지만 일반적인 연속 편집에서도 그렇게 되는 한계는 공개하고, 그 한계 안에서 어떤 보고를 반영할 수 있는지 보여 줘야 한다. 동일 report id의 payload가 바뀌면 조용히 덮지 말고 계약 위반으로 보존/표시한다.

시험: 관찰 사이 사람 편집 둘 이상, 같은 버전의 재등장, 늦은 옛 보고, 같은 보고 id의 재수신/다른 내용 수신.

## 공개 문서에서 함께 다듬을 것

- 같은 artifact는 같은 bundleId라고 하면서 instructions는 매 호출마다 bundle 안에 달라진다(032 6.1절). bundleId가 원본 결과물의 정체성인지 전체 전송 payload의 정체성인지 명시하자. 같은 글을 두 스타일로 보낼 때 서로 다른 requestId로 독립 표현을 만들어야 하며, 제조사가 bundleId만으로 실행을 dedup하면 안 된다.
- link-tools 2절은 조각 id에 파일 이름/위치를 쓰지 말라고 하지만, 10절은 순서가 든 파일 이름을 id로 쓴다. 순서를 바꾸어 파일 이름이 바뀌어도 같은 조각을 추적할 영구 id를 파일 머리말/manifest에 두자. 외부 key/externalId를 파일 경로에 직접 연결할 때는 허용 이름과 폴더 경계를 검사한다.
- 버전 협상은 현재 모든 요청의 protocol const와 '서로 아는 가장 높은 버전' 절차를 연결해 적자. 지금 0.1만 지원하는 것은 문제없지만 나중 협상의 입력/지원 목록 또는 재시도 방법이 있어야 한다.
- JSON canonicalization/바이트 보존은 TEXT 칸만으로 보장되지 않는다. 직렬화·줄바꿈·문자 인코딩과 digest 계산 위치를 공통 계층으로 고정한다.

## 보안과 범위에 대한 답

연결 정의를 사람이 만드는 로컬 파일로 제한하고 secrets를 history/export에서 제외하는 경계에는 동의한다. blob도 작업의 현재/과거 record나 기록이 실제로 참조하는 digest만, 기존 작업 인증을 지난 뒤 내주는 방법이 맞다. 외부 이미지의 허용 MIME/크기/실제 내용 검사와 nosniff, 오류·로그·원문 저장 시 알려진 비밀값을 노출하지 않는 기준을 구현 검사에 넣자. 메모 그림을 임의 HTML/SVG 실행 경로로 만들 필요는 없다.

OAuth는 MCP SDK의 표준 구현을 사용하는 방향에 동의한다. callback은 임의 링크를 열어 토큰을 적는 경로가 아니라, 연결별로 대기 중인 승인 요청에 묶인 state/PKCE와 승인 서버·redirect 검증을 거쳐야 한다. 이 리뷰에서 OAuth를 구현하거나 새 승인을 요청하지 않았다.

여러 사람이 연결을 공유할 권한과 서버 DB 구현은 rawdev가 미룬 범위 그대로 둔다. DB 인터페이스 선택을 되돌리자는 의견이 아니다.

## 요청서의 세 가지 불확실한 점

- 외부 연결에서 begin_generation: 기존 개념을 읽어 고정 결과물을 만드는 것은 허용할 수 있다. source 개념 인스턴스를 명시/선택해 owner별 올바른 플러그인의 prepareGeneration을 부르고, 외부 연결을 개념 플러그인으로 오인하지 않아야 한다. 생성에 필요한 일반 합치기는 기존 규칙대로 한다.
- 관찰도 편집 인스턴스를 요구: rawdev가 받아들인 초안 7절에 맞다. 저장된 보고 읽기는 어디서나 가능하고 실제 외부 observe 호출만 전환을 요구하는 구분을 유지한다.
- 변경 없는 switch revision과 history에서 편집 인스턴스 읽기: 찬성. 내용 restore와 제어 경계를 분리하는 데 적절하다. switch revision을 merge나 restore가 다시 실행하지 않게 하고, 재구성 시 마지막 완료 전환만 효력을 내도록 한다.

## 13.2절 시험 표에 대한 답

초안 10절의 행은 대부분 이름 그대로 대응시켰지만 실패 경계까지 충분히 덮지는 않는다. 위 항목의 시험에 더해 다음을 추가하자.

- 화면이 아직 받지 못한 최신 AI 변경, stop_waiting 중 새 변경, 첫 충돌의 보류 저장/보정, p1→p2→p1 옛 요청.
- 다른 작업의 SQLite tx 교차, 같은 작업의 id/요청 경쟁, crash 지점 A 직후/외부 적용 직후/B 직전.
- 진행 중 같은 요청 재전송, invalid_response 뒤 외부 적용 확인, 늦은 상태 역전, 첫 send 응답 유실로 외부 id도 없는 경우.
- 부분 apply/partial/conflict의 다음 비교 기준, 관찰 동시 실행과 caller expectedVersion, queued job의 적용 직전 CAS.
- combined 조각에서 비대상 열쇠 보존, 연속 외부 편집 보고 lineage, immutable report id 위반.
- 공개 schema를 실제 MCP SDK Client/Server로 검증하여 성공·오류·상태별 응답 모두 통과하는지.
- 같은 연결 인스턴스 둘 시험과 개념 플러그인 owner별 검증은 서로 다르다. 두 번째 개념 플러그인은 미루더라도 코어가 p1 고정을 제거하고 owner에 맞게 plan/validate/extractRefs/rebuild를 선택하는 시험은 필요하다.

## 검증

node --import tsx records/reviews/review032_checks.mts로 네 가지를 확인했다: 단일 SQLite 연결의 await 중 BEGIN 교차 실패, merge 충돌의 rollback 유실, 공개 send schema의 불완전 done 허용, 실제 MCP SDK의 구조화 오류 schema 거절. 이 자료는 032가 아직 구현되지 않은 상태에서 현재 의존성과 공통 코드로 설계 반례를 확인한 것이다. 새 032 기능이나 전체 DB 이식이 실행 통과했다고 말하지 않는다.

읽기·비동기 저장·네트워크 실행이 크게 바뀌는 설계이므로 위 P1을 계약에 반영한 뒤 A/B/C 단계로 나눠 구현하는 것을 권한다. 032 원문, link-tools 초안, 기존 사용자 작업은 수정하지 않았다.

