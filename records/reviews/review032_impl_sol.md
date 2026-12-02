# sol 구현 리뷰: 032 A 비동기 Storage와 SQLite

- 리뷰: **sol (Codex)**, 2026-11-08.
- 요청: `evt_d51b1631c8674d8e909a3c137e26d411`.
- 대상: `git diff 6155e4f 74b95f0` 및 현재 코드. 설계 근거는 `docs/ko/history/032_common_protocol_detail_design.md` 2.2·2.3절과 14절 A 단계다.
- 범위: 비동기 Storage/DocTx와 SQLite만 검토했다. 옮기기·외부 연결·플러그인 설계는 대상에서 제외했다. 설계 원문과 구현 코드는 수정하지 않았다.
- 재현 파일: `records/reviews/review032_impl_checks.mts`.

판정: 연결 전체를 직렬 처리하는 방향과 DocTx로 참여자·blob 읽기를 옮긴 조정에 동의한다. 이전 설계 리뷰의 SQLite 연결 소유권 문제는 해결됐다. 이번 범위에서 데이터 손상을 일으키는 P1은 발견하지 못했다. 다만 아래 P2 세 건은 B 단계 전에 고치는 편이 좋다. 요청에 적힌 두 가지 동시성 차이도 실제 오류로 재현되므로 그대로 남기는 데 동의하지 않는다.

## F1. [P2] 트랜잭션이 끝난 후의 비동기 작업까지 재진입으로 거절한다

위치: `packages/core/src/store/sqlite.ts:125`, 129–130행.

`AsyncLocalStorage<true>`는 작업의 활성 여부가 아니라 그 안에서 만들어진 비동기 흐름의 출처를 표시한다. `inside.run(true, job)`가 끝나도 안에서 등록한 Promise 후속 작업에는 `true`가 남는다. 따라서 commit 뒤에 실행되어 잠금의 재진입이 아닌 Storage 호출도 영구적으로 거절된다.

재현: transaction 안에서 `gate.then(() => storage.listDocuments())`를 등록하고 transaction의 완료를 바깥에서 await한 뒤 gate를 푼다. 그때 DB는 이미 commit됐고 다른 호출도 정상 실행된다. 그런데 이 후속 작업만 '저장 작업 안에서는 Storage를 다시 부르지 않는다'로 실패한다. transaction 안에서 Storage를 호출하거나 다른 입출력을 기다린 반례가 아니다. 현재 제품 경로에서 이 후속 작업 패턴을 발견한 것은 아니지만, 요청 2번에서 물은 오거절은 실제로 존재한다.

권고: ALS에 작업별 객체(예: `{ active: true }`)를 넣고, `job` 전체의 완료/실패를 감싸는 `finally`에서 그 객체를 비활성으로 만든다. 재진입 검사는 활성 객체에 대해서만 한다. 끝난 `tx` 사용을 거절하는 기존 `tx.end()` 검사는 유지한다. 활성 transaction 안의 재호출 거절, commit 뒤와 rollback 뒤 후속 호출 허용을 함께 검증한다.

## F2. [P2] 자동 문서 ID 결정과 생성을 한 요청으로 보호해야 한다

위치: `packages/core/src/engine/engine.ts:138–140`.

서로 다른 정상 생성 요청을 `Promise.allSettled`로 보내면 두 `documentCount()`가 먼저 끝나 같은 `story-1`을 고른다. 이후 transaction은 제대로 직렬 처리하지만 둘째는 `INVALID_INPUT`으로 실패한다. 사용자가 ID를 지정하지 않았는데 서버 내부의 ID 충돌을 사용자 입력 오류로 돌려주는 회귀다. MCP/호스트에서 동시에 작업을 만드는 것만으로 발생한다.

재현: 빈 DB에서 참여자를 초기화한 뒤 제목이 다른 `createDocument` 두 개를 동시에 호출하면 성공 1개, `INVALID_INPUT` 1개, 저장된 문서 1개다.

권고: 자동 ID 발급과 예약/생성을 원자적으로 처리하거나 충돌하지 않는 자동 ID를 쓴다. 순번 ID를 유지한다면 자동 ID 충돌은 내부에서 안전하게 재시도하고, 사용자가 명시한 ID 충돌만 현재처럼 거절한다. 호출자가 임의의 공통 documentId를 잠금용으로 쓰도록 하는 방식보다는 저장 인터페이스에 필요한 원자적 단위를 명시하는 편이 서버 DB를 더할 때도 분명하다.

## F3. [P2] 기본 참여자 초기화는 원자적이고 재실행 가능해야 한다

위치: `packages/core/src/auth/auth.ts:17–20`와 `packages/core/src/store/sqlite.ts:225–233`.

`participants()` 확인과 두 insert는 서로 다른 저장 호출이다. 한 Storage의 큐는 각각의 호출만 직렬 처리하므로 초기화 전체를 보호하지 않는다. 동시에 `ensureDefaults()`를 둘 호출하면 둘 다 빈 목록을 보고 한 호출이 `SQLITE_CONSTRAINT_PRIMARYKEY`로 실패한다.

더 중요한 경계는 사람 insert가 commit된 뒤 AI insert 전에 중단되는 경우다. 재시작하면 목록이 비어 있지 않아 `created: false`로 끝나고 AI는 영구히 빠져 있다. 그 상태에서 `auth.issue(AI_ID)`도 실패한다. 시작 때 한 번 호출한다는 조건으로는 재시작 복구가 보장되지 않는다. 부분 초기화 상태 자체는 예전 코드에도 생길 수 있었지만, 이번 변경은 await로 호출 간 교차를 새로 허용했고 설계 2.2절의 전역 참여자 잠금 요구도 아직 충족하지 못한다.

재현은 동시 초기화와 사람만 있는 DB에서 재실행하는 두 경우로 나눴다. 후자는 첫 insert 후 중단된 DB와 같은 상태를 직접 만들어 검사했다.

권고: 기본 참여자 두 ID를 확인·보충하는 저장 단위를 하나의 transaction으로 제공하고, 이미 있는 참여자는 보존하며 빠진 기본 ID만 채우도록 한다. SQLite에서는 하나의 큐 항목과 DB transaction 안에서, 서버 DB에서는 같은 전역 잠금 아래 실행한다. 단순히 두 insert만 묶고 '아무 참여자나 있으면 생략'을 유지하면 기존 부분 초기화 DB를 복구하지 못한다.

## 요청 항목별 확인

1. **SQLite 차례 처리:** `transaction`의 BEGIN부터 work의 모든 await, COMMIT/ROLLBACK까지 한 큐 항목이 차지한다. 작업 밖의 읽기·참여자·열쇠·close도 같은 큐를 지난다. 따라서 서로 다른 작업의 BEGIN 중첩과 미확정 쓰기의 외부 읽기를 막는다. `tail = out.catch(() => undefined)`가 실패 후 다음 항목을 살리며 rollback 시험도 이를 확인한다. 이 부분은 이전 지적을 해결했다. F1은 이 큐의 직렬성 문제가 아니라 재진입 판정의 수명 문제다.
2. **재진입/끝난 tx:** 현재 작업 안에서 Storage를 부르면 바로 거절하고, 끝난 tx의 쿼리도 거절한다. 둘 다 맞다. 작업이 끝난 뒤의 비동기 자손은 F1처럼 별도로 허용해야 한다.
3. **await 전환:** engine/generation/reads/history/merge/memo/refindex/auth/host/MCP 변경을 대조했다. 추가로 지적할 await 누락이나 판단 변경은 발견하지 못했다. 작업 안의 참여자 조회를 `tx.participant(s)`로 바꾼 것은 필요한 조정이다. 플러그인 실행은 기존 동기 runner 호출이고, 새 네트워크·파일 입출력을 transaction 안에서 기다리는 경로는 발견하지 못했다. 이는 코드 검토와 기존 시험의 결과이며 아직 없는 서버 DB 드라이버의 비동기 동작까지 검증한 것은 아니다.
4. **마이그레이션:** 기존 DB 셋의 구조 비교·기존 행 보존 시험이 통과한다. `BEGIN IMMEDIATE`를 얻은 뒤 `appliedVersion()`을 다시 읽으므로, 기다리던 두 번째 프로세스가 migration 1을 중복 적용하는 문제는 코드상 막혀 있다. 다만 기존 두 프로세스 시험은 이미 열린 DB의 쓰기 경합을 검사하며, 두 프로세스의 최초 open/마이그레이션 경쟁을 직접 검증하지 않는다. 이 경계는 추가 시험을 권한다. PRAGMA(WAL 전환)부터 open 완료까지와 migration 기록 1개, 데이터 보존을 함께 봐야 한다. 이번 리뷰에서 동시 최초 open 시험을 새로 실행하지는 않았다.
5. **STORE_BUSY:** SQLite 구현에서 SQLITE_BUSY 계열을 `StoreBusyError`로 바꾸고 engine.failure, HTTP, MCP가 기존 오류 응답 형태에 `STORE_BUSY`를 담는 경로가 연결되어 있다. 잠금 시간 초과 시험도 통과한다. better-sqlite3의 대기가 이벤트 루프를 멈추는 한계는 요청에서 수용한 사항이므로 새 차단 사유로 잡지 않았다. 잠금 실패 후 `failure`가 latest를 얻으려고 다시 BEGIN할 수 있어 응답까지 busy_timeout 두 번이 걸릴 수는 있다. 현재 계약 위반으로 보지는 않지만 지연 측정 시 고려해야 한다.
6. **남긴 차이:** 자동 ID와 기본 참여자 초기화는 F2/F3처럼 수정 의견이다. `failure`가 별도 transaction에서 latest를 읽는 것은 유지해도 된다. 그 사이 다른 요청이 성공하면 더 최신 revision을 알려 주는 것이고, 이 응답은 실패한 쓰기의 성공 증거가 아니다. 실패한 작업은 rollback됐으며 latest를 읽는 데도 실패하면 해당 필드를 생략한다. 오류를 일으킨 정확한 시점의 스냅샷이 필요하다면 별도 필드/계약이 필요하지만 지금 A 단계의 차단 사유는 아니다.
7. **시험 범위:** 새 13개는 설계 2.3절 2번의 SQLite 항목(서로 다른 작업, 동시 번호, 같은 요청 id, rollback/밖의 읽기, 두 프로세스 쓰기, 바이트 보존)을 덮는다. 서버 DB는 의도대로 아직 검증 대상이 아니다. 빠진 경계는 F1–F3과 동시 최초 마이그레이션이다. STORE_BUSY의 HTTP/MCP 응답 경로는 코드로 확인했으며, 기존 잠금 시험 자체는 저장 계층의 오류 코드까지 검증한다.

## 직접 실행한 검증

- `npm run typecheck`: 통과.
- `npm test`: 164개 통과, 실패 0.
- `node --import tsx --test records/reviews/review032_impl_checks.mts`: 반례 4개 통과. 여기의 통과는 F1/F2/F3a/F3b의 **현재 잘못된 결과가 재현됐다는 뜻**이다. 수정 후 기대 동작을 확인하는 회귀 시험으로 바꿔야 한다.
- 화면 시험은 이번에 재실행하지 않았다. 요청에 적힌 29개 통과는 Opus의 보고다.

새 리뷰 문서와 반례 파일만 작성했다. 구현·설계 원문 및 다른 세션의 플러그인 작업은 변경하지 않았다.

