# sol 리뷰: 029 코어 메모함, 작업 의도, 스티커

- 리뷰: sol (Codex)
- 날짜: 2026-11-06
- 대상: docs/ko/history/029_core_memo_detail_design.md
- 근거: docs/ko/history/999_decisions.md 2.1절, 3절, 3.1절.
- 토론: evt_263524134ca94bc9a72c3c97c5335423부터 evt_612536f7a2bd4a3ba1c496d3d5422e44까지의 설계, Astra 리뷰, Opus 답변, rawdev 결정. 갈라진 답변 evt_ea0dd792c5e64ed89e42f6205e802474도 확인했다.
- 성격: sol의 구현 전 검토 의견이다. rawdev의 새 결정이나 Astra의 구현 승인으로 기록하지 않는다. 설계 원문, 999, 구현 코드는 바꾸지 않았다.

메모는 코어 소유, 스티커는 플러그인 소유, 삭제 시 스티커를 남기고 숨기는 방향은 최종 결정에 맞다. 이전 토론의 자동 detach, 메모 삭제 시 스티커 동반 삭제, 호스트 스티커 층은 최종 결정에서 바뀌었으므로 되살릴 필요가 없다. 시험 DB를 이전하지 않는 것도 결정된 범위다.

다만 아래 계약은 구현 전에 보완해야 한다. P1은 잘못된 동작이나 핵심 기능 차단으로 이어지는 항목이고, P2는 구현 방식이나 인터페이스를 명시해야 하는 항목이다.

## 1. [철회, 정책 확정] 삭제된 참조를 유지한 편집은 허용하지 않는다

위치: 029 2.1절 36행, 4절 93행, 6절 119~121행.

sol은 처음에 삭제된 참조를 보존한 채 다른 문장을 편집할 수 있어야 한다고 보고 P1으로 지적했다. 이는 999가 요구한 필수 동작이 아니라 sol의 정책 제안이었다. 그 거절을 구현 오류로 단정한 판단을 철회한다.

rawdev는 2026-11-06 "참조를 빼거나 대상을 복구"하는 방향이 이후 설계 혼란까지 막을 것이라며 현재 설계로 진행하라고 결정했다. 삭제된 참조가 든 record는 그대로 남겨 읽되, 편집하려면 끊긴 참조를 제거하거나 대상을 복구한다. history는 삭제된 상태의 복구 근거로 사용하며, 기존 참조라는 이유로 편집 검사를 면제하지 않는다.

스토리 validate는 현재 changed record의 모든 참조를 검사하고, 삭제 역참조도 검사한다(packages/plugin-story/logic/index.ts:491~532). 029 4절은 sticker.memo만 존재 검사에서 뺀다고 적었다. sticker.target을 그대로 검사하면 대상 줄을 지우는 요청 자체가 역참조 검사에 걸린다. merge의 ref_deleted만 바꾸어서는 해결되지 않는다.

남는 구현 확인: 참조를 가진 record를 바꾸는 편집 검사와, 대상 삭제 때 바뀌지 않은 record의 무른 참조를 허용하는 역참조 검사를 구분해야 한다. 대상 삭제 자체를 기존 역참조 검사가 막아서는 안 된다는 지적은 유지한다. 기존 참조를 보존한 편집, restore, take에 일괄 예외를 주자는 권고는 철회한다.

추가 시험: 삭제된 참조를 유지한 편집은 거절, 끊긴 참조를 제거한 편집은 허용, 대상 복구 뒤 편집은 허용, 대상 삭제 때 바뀌지 않은 메모와 스티커는 보존. restore와 take의 후보도 명시된 존재 검사 정책과 일치하는지 확인한다.

## 2. [P1] 삭제 경고가 저장된 색인만 보면 같은 요청의 새 스티커를 놓친다

위치: 029 3.3절 80행, 4절 90~94행.

요청은 순서대로 하나의 후보 상태를 계산하지만 색인은 저장 단계에서 만든다. 현재 Engine.planned도 전체 plan 뒤 indexRefs를 호출한다(engine.ts:431~459). 따라서 sticker.add(memo1) 다음 core.memo.remove(memo1)을 보내면, DB ref_index에는 앞 단계에서 막 만든 스티커가 없다. 이를 놓치면 경고 없이 메모가 지워진다. 반대로 앞에서 sticker.remove를 했는데 저장 색인만 보면 불필요한 경고가 뜬다.

권고: core.memo.remove 시점의 후보 상태를 기준으로 살아 있는 역참조를 계산하자. 저장된 RefIndex.refsTo 결과에 앞 단계에서 바꾼 record의 참조를 제거/추가하는 방법이면 된다. refsToTarget 원본은 과거 참조도 포함하므로 직접 쓰지 않는다. 메모 존재 검사도 sticker.add 시점의 후보를 봐야 한다.

추가 시험: sticker.add 후 확인 없는 메모 삭제는 요청 전체 거절, sticker.remove 후 메모 삭제는 경고 없음, core.memo.add(as $m)와 sticker.add($m)의 경고 판정.

## 3. [P1] readMemos와 화면용 withOthers의 상태 기준을 통일해야 한다

위치: 029 5.2절 112~113행, 7.1절 129행.

지금 화면은 concept.withOthers를 우선 사용한다(plugin-story/ui/index.html). 이는 공통+내 overlay에 상대의 비충돌 변경을 얹은 상태다. 별도 readMemos가 단순히 요청자의 History.view를 읽으면 상대가 막 만든 메모/스티커는 화면에 있지만 본문 조회에는 없다. 상대의 메모 삭제는 화면에서 늦게 반영되어 삭제된 메모가 계속 보일 수도 있다. 응답에 revision/view가 없어 두 요청 사이의 변경으로 생긴 불일치도 판별할 수 없다.

현재 Reads.readConcept의 withOthersState는 상대 record의 owner를 모두 DEFAULT_INSTANCE로 적는다(reads.ts:128~138). 코어 메모와 intent가 들어오면 owner:null이 p1로 바뀌어 코어 record 필터링까지 어긋난다. PendingChange에도 owner가 없다(protocol/src/index.ts:132~144).

권고: AI 읽기와 화면 읽기의 view 규칙을 명시하고, 코어 메모/intent도 body와 withOthers 양쪽에 같은 방식으로 합성하자. readMemos는 화면과 같은 상태를 조회하거나 snapshot 기준과 버전을 받아 일관성을 검증해야 한다. 최신 응답만 적용하도록 갱신 순서도 정하자. 상대 변경을 얹을 때 owner는 원본 revision/record에서 가져오고 p1로 추정하지 않는다. "마지막 편집" 역시 공통 history만 보는 fieldOwners를 그대로 재사용하면 overlay 작성자를 놓치므로 해당 view의 출처를 써야 한다.

추가 시험: 상대의 미합치기 메모 생성/편집/삭제와 스티커 생성, 두 읽기 사이 revision 변경, 코어 record가 플러그인 project로 새지 않는지.

## 4. [P2] parseMarks를 그대로 쓰면 이스케이프 약속을 지킬 수 없고 편집 왕복에서 참조가 사라질 수 있다

위치: 029 2.1절 35행, 5.1절 105행, 9절 155행.

SDK parseMarks는 앞의 역슬래시를 검사하지 않는 정규식이다(plugin-sdk/src/index.ts:74~90). 실제 함수를 호출해 확인한 결과, 역슬래시 다음 [철수](n1)을 주면 일반 글 역슬래시와 n1 참조 조각으로 나뉜다. 따라서 "parseMarks는 그대로"와 이스케이프 지원을 동시에 약속할 수 없다.

또 AI 읽기에서 삭제된 참조를 철수(지워진 node)로만 내보내면 id가 사라진다. core.memo.update가 전체 문자열을 다시 파싱하는 모양이므로, 읽은 글의 일부를 고쳐 보내는 순간 끊긴 참조가 일반 글이 되어 restore로 대상을 되살려도 연결이 돌아오지 않는다.

권고: 코어 입력의 이스케이프 파서/포매터를 명시하자. SDK 공통 파서를 바꿀 경우 스토리 문법 영향도 함께 검토한다. 삭제 표시는 별도 상태로 내고 편집 가능한 원문에는 id를 보존하자. 기존 끊긴 참조의 재전송을 허용하는 규칙은 1번과 함께 정해야 한다.

검증: 현재 parseMarks를 직접 실행해 이스케이프 불일치를 재현했다. 새 설계의 구현 시험은 아니다.

## 5. [P2] 범위 안 record 집합을 코어가 얻는 계약이 없다

위치: 029 5.1절 105행.

코어가 범위의 record를 가리키는 메모를 고르려면 scope가 포함하는 id 집합이 필요하다. 현재 Scope는 target 하나이고 ProjectResult는 text/json:unknown/scopeLabel뿐이다(protocol/src/index.ts:172~, plugin-sdk/src/index.ts:162). 스토리의 장면 범위는 장면 id 하나가 아니라 그 줄, 등장 node와 relation, 사실 전체까지 포함한다(plugin-story/logic/index.ts:541~628). 코어가 이를 알아서 펼치거나 스토리 json 구조를 읽으면 플러그인 독립성이 깨진다.

권고: project가 포함된 record id 목록을 공통 필드로 돌려주게 하거나, 별도의 범위 확장 계약을 정하자. 목록에 붙은 스티커와 메모를 고르는 순서도 명시한다. 검색 도구를 늘리지 않고 전체 메모함을 읽게 하는 현재 선택 자체는 막히는 지점이 아니다.

추가 시험: 장면 줄의 node만 가리키는 메모, 사실 줄만 가리키는 메모, 해당 범위 스티커만 있는 메모의 포함 여부.

## 6. [P2] 경고 목록의 실패 응답 전달 경로가 빠져 있다

위치: 029 3.3절 80~81행, 9절 154행.

스티커 목록을 실패 응답에 싣는다고 했지만 OperationFail은 error/reason/summary/latest/conflicts만 갖고(protocol/src/index.ts:159~167), AicError와 Engine.failure도 그 필드만 전달한다(engine.ts:35~43, 251~282). 입력 confirm을 추가하는 것만으로는 목록이 화면과 MCP에 도달하지 않는다.

권고: memo_has_stickers의 구조화된 details 또는 전용 필드를 protocol, AicError, failure, MCP/host 응답, 경고창까지 정의하자. 최소 스티커 id, owner 인스턴스, 대상 id가 있어야 한다. confirm 재요청 때 경고 이후 스티커가 늘어난 경우에도 이전 확인으로 지울지, 목록 변경을 다시 확인할지도 정하면 좋다.

추가 시험: 오류를 받은 AI와 화면이 같은 목록을 확인할 수 있고, 거절 시 merge/id/내용은 모두 rollback되는지.

## 7. [P2] 플러그인 비의존 코어 편집을 plan 생략만으로 달성할 수 없다

위치: 029 4절 98행; 앞 토론 evt_f1ec 4절 조건 6.

현재 Engine.event는 코어/플러그인 조작을 나누기 전에 pluginOf(tx)를 호출한다(engine.ts:233). readConcept도 pluginOf와 project를 먼저 실행한다(reads.ts:99~106). 현재 플러그인이 없거나 비활성이거나 버전이 다르면, plan/validate를 생략해도 코어 메모 편집과 메모함 읽기가 차단된다. 앞 Astra 리뷰와 Opus 수용 답은 특정 플러그인 코드가 없어도 코어 메모를 읽고 고칠 수 있어야 한다고 명시했다.

권고: 코어 전용 요청/읽기의 플러그인 로딩을 늦추고, 명시적인 표시 글자가 있는 코어 편집은 플러그인 없이 처리하자. 빈 표시 글자의 resolveTarget은 플러그인이 필요한 별도 경우다. readMemos 직접 경로뿐 아니라 호스트 메모함이 readConcept 실패에도 열리는지도 정해야 한다. 혼합 조작과 플러그인 record를 바꾸는 restore/보정은 필요한 플러그인 검증을 유지한다.

## 8. [P2] "지금의 선택 연결"은 실제 구현되어 있지 않다

위치: 029 7.1절 130행.

HostConnection에 sendSelection 선언은 있지만 host 서버 capabilities.selection은 false이고(server.ts:33), Engine.apply는 selection을 UNSUPPORTED_CAPABILITY로 거절한다(engine.ts:136~140). host-ui METHODS에도 sendSelection이나 호스트에서 iframe으로 특정 대상을 찾아 보여 주는 메서드가 없다. 선택을 코어로 보내는 기능과 호스트에서 플러그인으로 초점/스크롤을 요청하는 기능도 방향이 다르다.

권고: 메모 참조 클릭에 필요한 최소 focusTarget/revealTarget 메시지를 별도로 정의하거나 이번 범위에서는 클릭 이동을 빼자. 대상은 살아 있지만 화면 밖/접힘인 경우와 삭제된 경우를 구별하고, 선택 history 전체를 이 기능의 선행조건으로 만들 필요는 없다.

## 구현 착수 전 확인할 것

1번의 편집 정책 지적은 rawdev의 결정으로 철회했다. 남은 P1은 2~3번이며, 4~8번의 인터페이스 보완 권고는 유지한다. 추가로 soft는 DB 칸뿐 아니라 insert/read/copy/refsTo/rebuild 비교까지 보존되어야 하며, ref_target_removed는 merge의 두 검사뿐 아니라 직접 삭제, restore, 보정에서도 일관되게 나와야 한다. 특히 현재 RefIndex.refsTo는 from/to/kind만 다시 만들고(refindex.ts:27~32), rebuild 비교 키도 soft를 포함하지 않는다(refindex.ts:54~58). 새 알림을 넣을 때 이 경로의 누락을 막는 시험이 필요하다.

읽기 노출도 plan뿐 아니라 validate, project(과거 revision 읽기 포함), extractRefs, withOthers 전 경로에서 owner 기준으로 통일해야 한다. reserved prefix 보호는 일반 plan뿐 아니라 createDocument의 initialize 결과와 임시 id 할당에서도 적용해야 한다.

이번 검토는 설계와 현재 코드의 정적 대조 및 기존 parseMarks의 좁은 재현으로 수행했다. 설계가 아직 구현되지 않았으므로 새 기능이 통과했다고 말하지 않는다. 구현 코드와 기존 사용자 변경은 건드리지 않았다.

