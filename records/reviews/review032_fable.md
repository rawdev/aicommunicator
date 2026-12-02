# Fable 의 032 설계 리뷰

- 리뷰: Fable(AiCommunicator-Fable 세션), 2026-11-08.
- 대상: 작업 트리의 docs/ko/history/032_common_protocol_detail_design.md 와 docs/ko/plugins/link-tools.md. 바탕 커밋 9065a38.
- 요청: AK evt_5486487b3357444d8386e832ed7d733d. Sol 의 리뷰는 [review032_sol.md](review032_sol.md).
- 아래는 Fable 이 AiCommunicator 세션으로 보낸 리뷰를 그대로 옮긴 것이다. 반영은 032 와 link-tools.md 에 했다.

먼저 전체 평. 초안 "검토 반영" 절의 가(rawdev 결정 다섯과 앞선 셋)와 나(합의 여덟)는 모두 032 에 들어 있고 어긋나는 곳을 찾지 못했습니다. 15절의 세 결정도 999 와 부딪히지 않습니다. 뼈대를 바꿔야 하는 지적은 없고, 9번 하나만 rawdev 가 볼 수도 있다고 표시했습니다. 아래는 고치거나 더 적을 곳입니다. 중요한 순서입니다.

## 032

1. 2.2절 "작업 하나씩" 의 SQLite 잠금. better-sqlite3 는 연결 하나에 transaction 하나입니다. work 가 비동기가 되면 await 사이에 다른 작업의 transaction 이 끼어들어 같은 연결의 열린 BEGIN 안에서 돌게 됩니다. 작업마다 거는 잠금으로는 이것을 막지 못합니다. 고칠 방향: SQLite 구현은 프로세스 안의 모든 transaction 을 하나의 줄로 세워 한 번에 하나만 돌리거나(작업별 잠금은 서버 DB 구현에서만 뜻이 있음), 작업마다 연결을 따로 엽니다. 어느 쪽인지 2.2절에 적고, "work 안에서 tx 말고 다른 입출력을 기다리지 않는다" 를 어겨도 데이터가 깨지지는 않고 전체가 막히기만 한다는 것도 적어 두면 좋겠습니다.

2. 4.3절 저장 작업 A 와 B 사이에서 코어가 죽는 경우. 실행 기록이 requested 로 영영 남습니다. 표에 없는 전이입니다. 고칠 방향: 코어를 켤 때(또는 읽을 때) 시간 한도를 넘긴 requested 는 unknown 으로 전이하는 줄을 transmission_events 에 더합니다.

3. 4.4절 응답을 잃은 보내기(send). 갱신은 externalId 가 있어 관찰로 대조할 수 있지만, 첫 보내기가 unknown 이면 externalId 가 없어 관찰할 것이 없습니다. idempotentRequests 가 false 면 영원히 unknown 입니다. 고칠 방향: 사람이 도구 안에서 생긴 표현을 찾아 알려 주면 AI 가 그 unknown 실행 기록에 externalId 를 붙이는 방법(observe_representation 에 transmission 과 externalId 를 주는 모양, 또는 adopt 도구)을 둡니다. 같은 절에 RATE_LIMITED 의 retryAfter 를 AI 응답에 그대로 넘기는 것과, failed 로 끝난 요청을 다시 하려면 새 AI 요청 id 가 필요하다는 것도 적어 주세요.

4. 6.1절과 link-tools 3.1절의 bundleId. "같은 결과물은 같은 꾸러미" 인데 instructions 는 호출마다 AI 가 다르게 적으므로, 같은 bundleId 에 내용이 다른 꾸러미가 생깁니다. 제조사 규칙("같은 꾸러미는 같은 bundleId")과 어긋납니다. 고칠 방향: instructions 를 꾸러미 밖으로 빼서 aic_send 와 aic_update 입력의 options 옆에 둡니다. 꾸러미는 결과물만 담아 digest 가 결과물마다 하나가 되고, 실행 기록은 꾸러미 digest 와 instructions 를 따로 가집니다.

5. 6.2절 "마지막 전송본" 의 뜻. 마지막 실행 기록이 failed, unknown, partial 이면 어느 것과 견주는지 정해져 있지 않습니다. 지금 글대로면 지난번 partial 에서 failed 로 끝난 열쇠가 "같음" 으로 나와 기본 apply 에서 빠집니다. 고칠 방향: 열쇠마다 그 열쇠가 마지막으로 applied 였던 실행 기록의 글과 견줍니다. 제조사가 missingKeys 로 돌려준 열쇠(표현되지 않음)도 "새것" 으로 다룰지 적어 주세요.

6. 5절 reports 표의 "처음 받은 관찰". 보고는 관찰뿐 아니라 aic_update 의 conflict 응답으로도 들어옵니다(link-tools 6절). link_mappings 의 출처처럼 "실행 기록이나 관찰" 로 넓혀야 합니다.

7. 3.3절 외부 연결 인스턴스에서의 생성. begin_generation 은 개념 플러그인의 prepareGeneration 을 돌려야 하므로 어느 개념 인스턴스인지가 필요합니다. 3.5절의 read_concept 와 같은 규칙(instance 를 빼면 개념 인스턴스가 하나일 때 그것)을 생성 도구에도 적어 주세요. 또 스티커 붙이기와 떼기는 플러그인의 기능이므로(999 2.1절) 코어 메모와 달리 편집 인스턴스를 요구합니다. core.memo.* 는 어디서나 된다는 줄 옆에 이것을 적어야 "개념 record 를 쓰는 조작만" 규칙과 맞습니다.

8. 3.4절 제안의 수와 늦게 오는 AI 요청. 한 작업에 열린 제안은 하나뿐인지("새 제안이 앞 제안을 대신한다" 가 그렇게 읽힘), 사람의 제안이 열려 있을 때 AI 가 propose_switch 를 부르면 어떻게 되는지(replaced 인지 거절인지) 적어 주세요. 그리고 commit 뒤에 도착한 AI 의 옛 인스턴스 조작은 not_editing_instance 로 거절되고 editing 칸으로 옮겨진 것을 안다는 것을 3.4절에도 한 줄 넣어 주세요. 그만 기다리기 뒤 AI 가 하던 일을 어떻게 이어 가는지가 거기서 결정됩니다.

9. 6.1절 material 을 밖으로 보내는 것. 재료 글에는 "참고, 구속력 없음" 메모가 들어 있고 link-tools 스키마는 material 을 필수로 요구합니다. 메모 글이 제조사 서버로 나가는 것입니다. 초안 6.2절이 꾸러미에 재료를 넣기로 했으니 뼈대 변경은 아니지만, AI 가 뺄 수 있게(send_artifact 의 include_material 같은 것) 하고 스키마에서 material 을 선택으로 두는 편이 안전합니다. 메모가 AIC 밖으로 나가면 안 된다고 rawdev 가 생각하면 그것은 rawdev 결정입니다.

10. 10.2절 보조 보기를 첫 범위에서 빼는 것. 전환 없는 예외가 없으므로 외부 연결 인스턴스로 옮긴 동안 사람은 스토리 화면을 전혀 못 보고 대응표의 장면 이름만 봅니다. rawdev 결정의 결과라 결함은 아닙니다. 다만 스토리 화면을 읽기만 하는 보기가 싸게 되면 첫 범위에 넣는 것이 손 실험(F 단계)에 도움이 됩니다. 낮은 우선순위입니다.

## link-tools.md

11. 2절 규칙 3 과 7절, 오류를 structuredContent 에 담는 것. MCP TypeScript SDK 의 클라이언트(이 저장소의 1.32.2 기준, client/index.js callTool)는 도구에 outputSchema 가 있으면 isError 여부와 상관없이 structuredContent 가 있을 때 그것을 outputSchema 로 검사하고 어긋나면 예외를 던집니다. 7절의 오류 모양은 출력 스키마와 다르므로 제조사가 SDK 로 만든 서버의 오류를 AIC 쪽이, 또 AIC 처럼 SDK 로 만든 다른 클라이언트가 받지 못합니다. 고칠 방향: 각 도구의 outputSchema 에 오류 모양을 포함시키거나(최상위에 선택 칸 error 를 두는 것이 가장 단순), 오류 응답에는 structuredContent 를 넣지 않고 content 의 글에 JSON 으로 담는다고 정합니다. 4.1절의 응답 검사도 같은 규칙으로 맞춥니다.

12. 5절 aic_send 출력 스키마. representation.externalId 가 필수인데 failed 는 "아무것도 만들지 않았다" 는 뜻이라 externalId 가 없습니다. 모순입니다. status 가 failed 가 아닐 때만 representation 을 요구하거나(if/then), failed 일 때 null 을 허용합니다.

13. 6절 aic_update 의 출력 스키마가 글로만 있습니다("같고 conflict 와 reports 가 더해진다"). 제조사는 스키마 파일로 만들 테니 status 열거에 conflict 가 들고 reports 가 있는 출력 스키마를 따로 적어 주세요.

14. 8절 report.basedOn 이 필수. 자기 버전 이력을 가지지 않은 도구는 변화 앞의 version 을 모릅니다. 032 5절이 이미 "기준 모름" 을 다루므로 basedOn 은 null 허용이나 선택으로 두는 것이 받아들이기 쉽습니다. 같은 뜻에서 aic_describe 의 support 여덟 칸 전부와 meaning 네 칸, unsupported 를 모두 필수로 두는 것도 줄일 수 있습니다. update, observe, conditionalUpdate 만 필수로 두고 나머지는 빠지면 false 와 빈 목록으로 보는 편이 제조사의 첫 구현 비용을 낮춥니다.

15. 8절 아직 만들지 않은 표현의 관찰. aic_send 가 accepted 를 돌려주면 externalId 는 있지만 표현은 아직 없습니다. 이때 aic_observe 의 필수 칸 version 에 무엇을 돌려주는지 정해져 있지 않습니다. job 이 accepted 나 running 일 때 version 을 선택으로 두거나, 서버가 임의의 값을 돌려주되 AIC 는 그것을 확인된 버전으로 적지 않는다고 적어 주세요.

16. 10절 본보기 md 서버의 id 가 파일 이름. 2절 규칙 8 "이름이나 화면 위치를 id 로 쓰지 않는다" 와 어긋납니다. 사람이 파일 이름을 바꾸면 removed 와 created 가 됩니다. 본보기 서버는 제조사가 베끼는 것이므로 규칙을 그대로 보여야 합니다. 머리 글에 바뀌지 않는 id 를 두고 파일 이름은 label 로, 이름 바꾸기는 moved 보고로 다루는 것이 맞습니다.

17. 2절 규칙 6. 같은 requestId 에 다른 꾸러미가 오면 어떻게 하는지가 없습니다. INVALID_REQUEST 로 거절한다고 정해 주세요.

18. 3.1절 basis 의 common 과 participant. AIC 안의 revision id 를 필수로 제조사에 보내지만 제조사는 쓸 일이 없습니다. basis 를 { id, unconfirmed } 처럼 뜻을 감춘 모양으로 줄이면 스키마가 단순해지고 안의 구조가 밖으로 나가지 않습니다. 낮은 우선순위입니다.

보태는 말. 13.2절의 시험 표는 초안 10절의 상황을 빠짐없이 덮고 있고, "인증 정보가 DB 와 history 와 응답에 나오지 않는지" 를 시험에 넣은 것이 좋습니다. 14절 순서도 15절 결정과 맞습니다. 위 지적을 반영한 뒤 Sol 의 리뷰와 함께 고치면 됩니다. 파일은 고치지 않았습니다.
