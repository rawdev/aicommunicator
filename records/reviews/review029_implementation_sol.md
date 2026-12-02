# sol 구현 리뷰: 029 / d0eb52e

- 리뷰: sol (Codex), 2026-11-07.
- 요청: AiAkiv evt_14bdd0ca25ec40298e714893af086ae2.
- 대상: stage2의 d0eb52e54d03671ca6189c2c1b2ee12df59a99db.
- 기준: docs/ko/history/029_core_memo_detail_design.md, docs/ko/history/999_decisions.md 2.1절 및 history 규칙, 앞 sol 리뷰와 rawdev의 편집 정책 결정.
- 구현 코드는 수정하지 않았다. 아래 재현 자료만 추가했다.

구현 방향과 요청서에 적힌 다섯 차이에 동의한다. 다만 공통 상태의 참조 무결성과 동시 편집 보호에 문제가 재현되어 이 커밋을 그대로 완료 처리하는 데는 반대한다. 앞 리뷰에서 철회한 "끊긴 참조를 유지한 편집 허용" 제안은 되살리지 않는다. 아래 참조 문제는 예외를 허용하지 않는 단단한 글 줄 참조의 문제다.

## 1. [P1] 뒤 revision에서 검사하겠다고 넘기면, 뒤쪽 충돌 시 잘못된 중간 상태가 공통에 남는다

위치: packages/core/src/merge/merge.ts:188~190.

새 정방향 참조 검사는 같은 record의 뒤 변경이 있으면 현재 revision의 검사를 생략한다. 하지만 mergeUpTo는 전체 체인을 원자적으로 반영하지 않고 첫 충돌 앞까지만 공통에 넣는다. 검사를 맡긴 뒤 revision이 충돌로 보류되면 앞 revision의 참조는 검사되지 않은 채 저장된다.

재현:
1. AI가 guard node n1을 만든다.
2. AI h3에서 임시 node n2와 그것을 가리키는 사실 줄 l1을 만든다.
3. AI h4에서 n2를 지우고, l1의 표시도 보통 글로 바꾸며, n1도 고친다.
4. 사람은 h4를 보지 않은 옛 기준에서 n1을 다르게 고친다.
5. 사람이 최신 기준으로 다음 이벤트를 보내 합친다.

n2는 처음/끝이 모두 없음이라 effectiveChanges에서 빠진다. h3의 l1 참조 검사는 h4의 끝 내용과 다르다는 이유로 생략된다. h4는 n1 충돌로 보류된다. 실제 결과는 merged:[h3], conflicts:[n1]인데 공통 l1이 공통에 없는 n2를 단단한 node_mark로 가리킨다.

권고: 검사를 생략할 수 있으려면 그 검사와 정리를 맡긴 revision까지 함께 반영되는 것을 보장해야 한다. 의존하는 변경을 같은 묶음으로 검증/반영하거나, 반영 가능한 안전한 접두 구간을 계산한 뒤 그 구간의 최종 참조를 확인해야 한다. 단순히 생략을 없애면 원래의 거짓 ref_deleted가 돌아오므로 두 사례를 함께 회귀 시험에 넣자.

## 2. [P1] 호스트 편집창이 시작 기준을 보존하지 않아 상대 편집을 조용히 덮는다

위치: packages/host-ui/src/host.js:318~319, 383, 400.

memoEdit는 id와 draft만 저장하고 intentEdit도 문자열만 저장한다. 편집 중 새 메모 응답을 받으면 memoState는 갱신하지만 편집창은 다시 그리지 않는다(311행). 저장할 때 sendCore는 갱신된 memoState.base/latestRev를 사용한다.

재현:
1. 사람이 h2의 메모 initial을 보고 편집창을 연다.
2. AI가 h3에서 new AI text로 바꾼다.
3. 화면의 백그라운드 읽기는 h3를 받지만, 편집창에는 h2에서 시작한 초안이 남는다.
4. 사람의 저장이 h3를 기준으로 전송된다. 코어는 AI 편집을 읽고 보낸 수정으로 처리해 먼저 합치고, 옛 초안으로 덮는다.
5. 다음 합치기에도 충돌은 없다.

실제 host.js의 sendCore 함수를 VM에서 실행하고 실제 Engine에 연결해 확인했다. 현재 경로는 editorBase:h2/sentBase:h3/conflicts:[]이며 최종 공통 메모는 사람의 옛 초안이다. 시작 기준 h2를 유지한 비교 경로는 다음 합치기에서 memo1의 same_record가 발생한다.

권고: 메모와 의도 편집 상태에 시작 base를 저장하고 그 기준으로 요청한다. 저장 후의 자기 revision을 처리하는 기존 규칙은 유지하되, 백그라운드에서 읽은 상대 revision을 사용자가 편집창에서 검토한 기준으로 올리지 않는다. 메모와 작업 의도 둘 다 시험해야 한다.

## 3. [P2] 예약 prefix 검사 뒤 할당된 실제 id를 검사하지 않아 코어 id 공간을 침범한다

위치: packages/core/src/engine/engine.ts:441~448 (일반 plan의 403행도 같은 정확 일치 검사).

검사는 prefix가 memo/intent와 정확히 같을 때만 막는다. prefix:memo1은 통과하고 Tx.nextId가 memo11을 만든다. 이 id는 isCoreId 기준으로 코어 예약 id다. initialize에도 같은 assignIds를 사용하므로 같은 우회가 있다.

재현용 플러그인에서 core.memo.add를 열 번 실행한 뒤 prefix:memo1인 record를 만들면, 플러그인 소유 memo11이 생긴다. 다음 core.memo.add가 진짜 코어 번호 memo11을 할당하면서 기존 플러그인 record를 type:memo/owner:null로 덮어쓴다. 실제 응답의 nextCreated는 빈 목록이고 기존 record가 코어 메모로 바뀐다.

권고: 플러그인이 만든 최종 실제 id에 isCoreId 검사를 적용하고, 새 id가 기존 record와 충돌하지 않는지 할당 단계에서 확인하자. prefix를 글자만 허용하려면 그 계약과 오류 처리도 명시한다. 일반 plan과 initialize를 모두 시험한다.

## 요청서의 설계 차이에 대한 판단

- readMemos에 intent를 함께 넣음: 찬성. 같은 상태의 의도와 메모를 한 응답으로 그리는 데 적절하다.
- 지워진 메모의 스티커 개수를 코어에서 계산: 찬성. 플러그인 project에는 코어 record를 넘기지 않으므로 코어가 계산하는 책임이 맞다.
- 메모 본문은 호스트 메모함에서만 편집: 찬성. 스티커에서 본문을 고쳐야 한다는 필수 결정은 없고 029의 호스트 편집 흐름에 맞는다.
- 경고창의 스티커/대상을 id로 표시: 첫 구현 범위에서 허용할 수 있다. 이름 조회 기능을 억지로 더할 필요는 없다.
- MemoView의 display, stickers, targets[].type: 찬성. 저장 원본을 바꾸지 않고 표시와 삭제 상태를 제공하는 읽기용 정보다.
- 설계 밖 merge 정방향 검사 변경: 원래 거짓 충돌을 고칠 필요에는 동의하지만 1번 반례를 막도록 수정해야 한다.

029에 맞춰 삭제된 참조를 유지한 record 편집과 take를 거절하는 구현은 유지한다. 이는 rawdev가 고른 정책이다.

## 검증

- npm test: 125개 통과.
- npm run typecheck: 통과.
- 재현: node --import tsx records/reviews/review029_impl_repro.mts.
- 재현 자료는 현재 버그가 발생했음을 단언하는 검토용 스크립트다. 제품의 기대 동작을 시험하는 통과 테스트로 해석하지 않는다. 기존 npm test에는 들어가지 않는다.
- npm run check:screen: 재실행을 시도했지만 이 실행 환경에서 브라우저 자동화 연결 단계가 진행되지 않아 중단했다. 24단계 통과는 Opus가 보고한 결과이며 이번 리뷰에서 재확인한 결과로 적지 않는다. 위 호스트 편집 기준 재현은 실제 sendCore 함수를 VM에서 실행한 것이며 브라우저 전체 조작 시험은 아니다.

기존 테스트의 통과는 위 경계 사례의 안전성을 증명하지 않는다. 1~3번을 수정하고, 부분 합치기의 참조 무결성, 편집창의 시작 기준, 실제 id 예약 검사를 회귀 시험에 넣는 것을 권한다.

