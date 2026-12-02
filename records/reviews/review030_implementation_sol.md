# sol 구현 리뷰: 030 / 2e9e4ed

- 리뷰: sol (Codex), 2026-11-07.
- 요청: evt_aefa4d4960574e47bea013943812db60.
- 대상 커밋: 2e9e4ed37c6e2028a34f1e0dc1056dc7c2a7586e (stage2).
- 근거: docs/ko/history/030_stage3_text_artifact_detail_design.md, 앞 sol 설계 리뷰, 현재 구현과 시험.
- 구현 코드는 바꾸지 않았다. 검토 문서와 재현 자료만 추가했다.

큰 흐름과 설계 보완의 반영에는 동의한다. 생성 기준 고정, 작업으로 한정한 id, LF 원문 digest 기반 finish 재전송, 삭제된 장면의 과거 선택 읽기, 선택을 history 원인에 연결하는 경로가 구현됐다. 다만 다음 네 항목을 수정한 뒤 구현 완료로 보는 것을 권한다.

## 1. [P1] 플러그인 실행 오류가 선택 원문 읽기까지 실패시킨다

위치: packages/core/src/generation/generation.ts:422~424, 323~329.

readSelection은 현재 개념과 후보 계산이 실패해도 선택 원문을 돌려주려고 AicError를 잡는다. 하지만 runner.call이 내는 실제 PLUGIN_FAILURE/RESOURCE_LIMIT는 PluginCallError이고 AicError가 아니다. project나 interpretSelection에서 실행 오류가 나면 그대로 밖으로 던져져, 이미 저장된 고른 글과 사람의 말까지 읽지 못한다. changes를 계산하는 safeChanges도 같은 문제여서 prepareGeneration의 실행 오류가 readArtifact 전체를 실패시킬 수 있다.

실제 기존 선택을 만든 뒤, 정상적으로 로드되지만 project 호출 때 오류를 내는 플러그인으로 읽었다. readSelection은 selection 객체를 반환하는 대신 code:PLUGIN_FAILURE 예외를 던졌다. 삭제된 장면의 처리는 있어도 플러그인의 실행 실패로부터 코어 저장 원문을 지키는 경계가 완성되지 않았다.

관련 표시 문제: 플러그인이 아예 없는 경우에는 AicError가 잡혀 원문은 반환된다. 그런데 text의 마지막 줄은 concept가 null이라는 이유만으로 '이어진 장면이 모두 지워졌다'라고 적는다(439행). 재현에서 targets[].deleted는 false인데 같은 응답에 '모두 지워졌다'가 있었다. MCP는 이 text만 내므로 AI가 현재 상태를 잘못 읽을 수 있다.

권고: 알려진 PluginCallError도 부분 실패로 받아 선택/결과물 원문은 반환하고, 현재 개념/후보/변화 비교를 구할 수 없다는 상태와 오류 코드를 분리하자. 임의의 내부 오류까지 무조건 숨기자는 뜻은 아니다. 마지막 문구도 alive.length===0인 삭제와 플러그인 오류로 인한 조회 불가를 구분한다.

시험: project, interpretSelection, prepareGeneration의 PLUGIN_FAILURE와 RESOURCE_LIMIT, 플러그인 패키지 없음. 원문/말/기준/실제 삭제 상태는 유지되어야 한다.

## 2. [P2] 작업 의도를 원래 내용으로 되돌려도 재료가 바뀌었다고 나온다

위치: packages/core/src/generation/generation.ts:121, 297.

material은 작업 의도 글뿐 아니라 마지막 편집 참여자와 revision을 포함한다. changes는 그 표시용 글 전체를 그대로 비교한다. 그래서 original intent로 생성한 뒤 다른 의도로 바꾸고 intent1만 restore하면, 내용은 original intent로 돌아왔는데 revision이 달라 materialChanged가 true가 된다.

재현 결과: 생성 직후 scenes:same/materialChanged:false, 의도만 변경 후 복구하면 scenes:same/materialChanged:true. 이는 030 6.5절의 '두 상태 내용이 같으면 바꿨다 되돌려도 바뀌지 않음'과 다르다. 한 번 표시되면 다시 같은 글을 써도 계속 바뀐 것으로 보인다.

권고: 실제로 AI에게 보낸 재료 글은 그대로 보존하되, 현재 재료 내용의 비교에는 작성자/revision 같은 출처 표시를 제외한 별도의 정규 표현이나 digest를 쓰자. begin 당시 플러그인의 sections.content를 저장해 장면 내용과 비교하는 선택 자체에는 동의한다. 표시용 재료 전체가 의미상 내용 동등성의 기준이 되지는 않는다.

시험: 의도 A로 생성, B로 변경, A로 편집/restore한 뒤 materialChanged:false. 출처 기록은 history에 남아야 한다.

## 3. [P2] 개념 변경 알림을 받아도 결과물의 변경 표시를 다시 계산하지 않는다

위치: packages/host-ui/src/host.js:194~199.

artifact 알림은 결과물 목록을 읽고 selection 알림은 결과물 하나를 읽지만, 일반 revision 알림은 iframe에 change를 보내고 조건부로 메모함만 읽는다. 결과물 탭의 changes는 readArtifact 결과이므로 개념을 고친 뒤에도 예전 '그 뒤 바뀐 것: 없음'이 그대로 남는다. showTab도 기존 artifactView만 그리므로 탭을 다시 열어도 재조회되지 않는다.

실제 SSE 파싱 구간을 VM에서 실행해 확인했다. 일반 data:h99 알림은 concept 갱신 1회, artifact/selection 갱신 0회였다. 현재 본문은 고정되어야 하지만 '현재 개념과 무엇이 다른지' 상태는 새 revision 뒤 갱신되어야 한다.

권고: revision 알림을 받으면 현재 결과물의 changes를 다시 읽거나 dirty로 표시하고 결과물 탭을 열 때 갱신한다. 기존 artifactSeq를 써 늦은 응답은 버린다. 생성된 글을 새로 만드는 동작과는 다르다.

시험: 결과물 탭을 열어 둔 채 line, node, intent 수정/restore. 글은 그대로이고 변화 표시는 최신 상태와 맞아야 한다. 탭을 닫아 둔 경우에도 다시 열 때 갱신한다.

## 4. [P2] 요소 경계로 표현된 선택을 pointToOffset이 잘못 자른다

위치: packages/host-ui/src/host.js:611~626.

Text 노드의 offset은 처리하지만, scene-block 요소 자체가 range의 끝점일 때는 offset 값을 쓰지 않고 모든 끝점을 '앞 장면의 끝'으로 바꾼다. 요소의 child 경계도 DOM Range에서 유효한 위치다. 예를 들어 h3와 scene-text 두 자식을 가진 첫 scene-block 전체를 선택한 범위 (block,0)~(block,2)는 머리말을 뺀 본문 전체여야 한다. 현재 함수는 [0,0)을 돌려줘 선택이 무시된다. 뒤 장면의 요소 끝점에서는 선택이 앞 장면까지로 줄어들 수 있다. artifactBody 자체의 자식 경계는 null로 거절된다.

실제 pointToOffset 함수에 해당 요소 경계를 넣어 확인했다. 본문 '가😀나'의 기대 끝은 4인데 계산 결과는 start:0/end:0이었다. 이 재현은 함수의 유효한 DOM 경계 입력에 대한 검증이며, 특정 브라우저의 드래그가 항상 그 경계를 만든다고 주장하지 않는다.

권고: TEXT_NODE/scene-block/header를 임의 분기하는 대신, DOM 경계 (container,offset)가 본문 덩이들 중 어디에 놓이는지 비교하고 실제 본문과 교차하는 첫/마지막 위치로 자르자. 본문 안 텍스트 노드 길이는 UTF-16 단위로 합산하고 표시용 머리/안내는 제외한다.

시험: Text 노드 양 끝뿐 아니라 Range.selectNodeContents에 해당하는 요소 경계, block의 본문 앞/뒤, artifactBody의 자식 경계, 앞/뒤 머리말, 두 장면 경계. 코어에는 실제로 고른 본문과 같은 범위를 보내야 한다.

## 요청서에서 특히 물은 곳

- Engine.event 일반화: apply/restore의 순서와 재전송 저장은 유지됐다. begin의 별도 notify는 실제 merge가 있을 때만 onCommit하고 replay에서는 재호출하지 않는다. 이번 대조와 기존 시험에서 일반화로 인한 별도 회귀는 발견하지 못했다.
- readSelection의 일관된 읽기: tx 하나에서 원문, 현재 상태, 기준, 상대 변경 목록을 읽는 구조는 맞다. 부분 실패 처리는 위 1번을 고쳐야 한다.
- pointToOffset: 일반 텍스트 양 끝과 장면 사이 구분자를 저장 글로 변환하는 방향은 맞지만 위 4번 요소 경계가 빠졌다.

## Opus가 적은 다섯 차이에 대한 판단

1. sections.content 추가: 찬성. 플러그인이 자기 내용의 결정적인 비교 값을 주는 나눔이 코어의 독립성에 맞는다. 현재 스토리 content는 문자열이라 직접 비교도 가능하다. 030에 이 계약을 적으면 된다.
2. 장면 번호/이름/순서 변경을 재료 변화로 표시: 찬성. 실제 생성 때 준 정보가 달라진 것이다. 다만 2번처럼 출처 revision만 달라진 경우와 구별한다.
3. MCP begin 응답을 JSON 머리와 재료 글로 구성: 찬성. 성공/실패를 구별할 수 있고 기준/변경 목록을 누락하지 않는다.
4. 선택 지움 알림 data:'-': 찬성. 종류가 selection인 신호이고 클라이언트가 상태를 다시 읽으므로 id로 오인하지 않으면 된다.
5. 결과물 탭 때문에 iframe이 좁은 배치로 전환: 현재 설계의 반응형 배치 범위 안이다. 실제 사용성 평가는 rawdev의 화면 확인으로 남겨도 된다.

## 검증과 범위

- npm test: 147개 통과.
- npm run typecheck: 통과.
- node --import tsx records/reviews/review030_impl_repro.mts: 위 문제를 확인하는 다섯 재현(플러그인 없음의 잘못된 삭제 문구 포함)이 통과했다.
- 재현 자료는 현재 결함의 발생을 단언하는 검토용 스크립트다. 제품의 기대 동작을 통과한 회귀 시험으로 해석하지 않는다.
- UI 함수/SSE 재현은 실제 소스를 VM에서 실행했고 요소 경계는 작은 DOM 대역을 썼다. 실제 브라우저 27단계는 이번에 재실행하지 않았으므로 Opus의 실행 보고와 구분한다.
- 009 6절의 실제 AI 세션 실험도 수행하지 않았다. 원래 설계대로 rawdev와 진행 여부/방법을 정할 단계다.

