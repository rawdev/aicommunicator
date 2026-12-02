# 설계 논의 기록

번호 붙은 문서는 설계를 논의한 차례대로 쌓인 기록입니다. 기능이 지금 어떻게 움직이는지는 [design](../design/overview.md) 에서 보고, 정해진 것은 [999 확정 기록](999_decisions.md) 에서 봅니다. 실험 결과와 리뷰 보고서는 [records](../../../records/) 에 쓴 그대로 있습니다.

## 문서 목록

- [001 아이디어 제안서](001_idea_proposal.md): 처음 구상, 사용 흐름, 시스템 역할, 선행 사례. `entity` 와 `action` 두 태그로 적혀 있으며 뒤 문서가 고쳤다.
- [002 공유 모델 토론 정리](002_shared_model_discussion.md): 001 평가, 공유의 본질, 노드는 재료의 조각이고 뜻은 relation, 유일성, 표현과 id 의 구분, 저장 항목, 첫 사례와 하루 실험, 유사 개념.
- [003 공유, 변화, 표현과 용도별 앱](003_shared_state_and_purpose_apps.md): entity 와 event 를 `node` 로 합침, 공유하고 변화하고 표현하는 과정, 공유가 충분한지 확인하는 방법, 작업 중 변화의 공유, 용도별 앱, 첫 검증 사례와 확장 예시.

- [004 엔진의 표현, 인터페이스와 사용 예제](004_engine_interfaces_and_use_cases.md): 변화와 엔진 자체의 node/relation 표현, 클릭과 음성의 연결, 시작 대화와 예제, 사용자 사용 예제 7개와 추가 제안 4개.
- [005 전체 그림 (초안)](005_overall_picture.md): 001 부터 004 를 한 장 그림과 층 표로 모음, 첫 사례로 한 바퀴, 셋이 정할 것 여섯 가지. ChatGPT, Claude, rawdev 가 함께 고쳐 완성한다.
- [006 종합적인 변화 공유와 history](006_history_and_shared_changes.md): 005 검토 후 정리한 최신 방향. 종합적인 정보 교환, AI의 변화 인식, 작업 중 정하는 relation 형식, history를 통한 교정과 복구, 협업 규칙 조정.
- [007 개념 화면](007_concept_screen.md): AIC 의 핵심은 AI 와 사용자가 같은 개념을 그리게 하는 개념 화면, 결과물은 원할 때 중간중간 만들어 확인, node 와 relation 은 화면이 정해진 다음 화면을 조작하기 위한 개념이고 node 는 하나하나의 것, 스토리와 음악과 이미지 장면의 개념 화면, 그대로 쓰는 history 결정.
- [008 개념 화면과 결과물의 왕복](008_concept_result_feedback.md): 개념과 결과물 사이의 차이 보정, 결과물에서 선택한 부분을 node 로 다루기, 선택과 수정의 근거를 이어 두기, 작은 왕복 실험.
- [009 결과물에서 개념 화면으로](009_result_back_to_concept_screen.md): 공유된 것은 개념 화면에 있고 대화에서 정한 것도 화면으로 옮김, 결과물에서 집은 node 도 개념 화면에 나타나 다시 만든 결과물에서도 남음, 표현은 필요한 곳에서만 자세해짐, 보정의 네 경우(화면이 나타낼 방법이 없는 경우를 더함), 결과물을 만든 history 지점을 남김, 장면 그림 실험.
- [010 개념 화면 플러그인과 공통 프로토콜 (설계 초안)](010_plugin_architecture_draft.md): 오픈소스와 개발자 공유, 한 작업의 여러 플러그인과 연결 계약, 읽기와 편집과 검증, history와 결과물, JSON 묶음의 네트워크 보관과 선택적 AiAkiv 연동, 버전 관리, 개발 과정과 검증 계획. Opus 보강과 Fable 검증을 거친다.
- [011 세부 설계: 첫 한 바퀴](011_first_loop_detail_design.md): 사람 하나와 AI 하나가 스토리 목록과 글 결과물로 도는 첫 한 바퀴의 세부 설계. 2026-11-01 012 의 결론과 rawdev 의 결정대로 고쳤다. 실행 구조와 기술, 호스트 연결, 스토리 목록 화면과 메모, record 와 id 체계(인스턴스 p1 포함), 겹치지 않는 순서 값, 글 속의 node 표시와 틀 표시, 내용 참조와 위치 참조, 메모의 위치, 조작 목록, AI 가 읽는 모양(내 변경 표시), 저장 표, 기준 검사와 revision 단위 합치기, 부딪힘을 푼 뒤 다시 이어 가기, history 가 같다, 다르다의 기준, 글 결과물 왕복, MCP 도구와 기준 revision 의 계약, 만드는 순서와 0단계 기준, 확인할 사례.
- [012 검증: 첫 한 바퀴 설계의 보완](012_fable_review_first_loop.md): Fable 이 010 과 011 을 999 와 견주어 검증한 결과와, 세 AI 가 토론해 각 절에 적은 결론. 합치는 시점과 기준 revision 의 계약, 참조 색인으로 부딪힘 찾기와 겹치지 않는 순서 값, AI 가 고르는 것과 사람이 고르는 것의 경계, 선택에 사람의 말 칸, 참여자, 플러그인 인스턴스 record, 라이선스, 0단계의 누락 기준, 자기 변경 표시, revision 단위의 합치기와 재구성, 메모, 호스트 연결. 항목마다 세 AI 가 정할 것과 rawdev 가 정할 것을 나눴다.
- [013 설계 검토: 첫 한 바퀴의 상태와 참조 계약](013_review_first_loop_contracts.md): 012에 대한 Codex의 항목별 의견. 기준 revision과 실제로 읽은 범위, 참조와 STALE_BASE, revision의 반영 단위와 재구성, rawdev에게 올릴 안, 012 6절의 재검토와 추가 검증 사례. 세 AI의 최종 합의나 새 확정 결정은 아니다.
- [014 토론: 013 에 대한 Fable 의 답](014_fable_reply_to_013.md): 013 의 지적을 받아들인 것과 결론 문장, 다르게 보는 것 둘(위치 계산, 별칭), 하나를 골라야 하는 것 넷(합치기 단위, 기준 revision 의 모양, 같은 순서 값 사이의 삽입, 같은 AI 몫의 동시 쓰기), 새로 들어온 메모와 MCP Apps.
- [015 토론: 014 에 대한 Opus 의 답](015_opus_reply_to_014.md): 014 2절의 결론 문장에서 고칠 것 넷(참조 색인 저장, 인스턴스 버전 바꾸기, 장면 표시와 표시 글자, 메모로 옮긴 결정), 위치 계산은 사람 하나와 AI 하나에서만 성립한다는 조건, 넷의 선택(ㄴ, ㄴ, 순서 값에 id 를 붙이는 새 안, ㄴ), 메모의 붙은 대상과 위치, MCP Apps 와 함께 쓰는 호스트 연결.
- [016 토론: 014와 015에 대한 Astra의 답](016_astra_reply_to_014_015.md): 결론 문장별 동의와 보강, 위치 계산의 기준 후퇴 방지, 넷의 선택(ㄴ, ㄴ, ㄷ, ㄴ), 최종 정렬 키의 범위 조건, 메모의 붙은 대상과 위치를 함께 두는 배치 record, 호스트 연결. 보강 문장은 다른 AI의 확인을 기다리며 rawdev 항목은 정하지 않는다.
- [017 모듈 설계: 첫 한 바퀴의 1단계](017_first_loop_module_design.md): 011 13절의 1단계를 만들 수 있을 만큼 나눈 모듈. 모듈 목록과 책임(protocol, plugin-sdk, store, history, refindex, merge, engine, reads, plugin-runner, auth, generation, mcp-server, host-server, host-ui, plugin-story, stdio-bridge), 모듈 사이의 인터페이스, 요청 하나의 처리 흐름, 저장 표와 모듈의 대응, 시험 전략(결정성 시험과 확인할 사례의 모듈), 1단계 안에서 만드는 순서, 저장소의 모양, 바뀌어도 모듈이 그대로인 것. Fable 검토를 거친다.
- [018 검토: 017 모듈 설계](018_fable_review_module_design.md): 017 을 012 의 결론과 011 에 견주어 확인한 것. 모듈 나눔과 정책의 위치, 플러그인 호출을 transaction 안에서 하는 것은 맞다고 봤고, 고칠 곳 일곱(기준 검사의 둘째 조건을 시험하는 방법, 읽기 응답의 변경 목록을 자르지 않는 것, 인스턴스 버전 바꾸기의 조건, host-server 의 조작 경로, merge 의 비교 대상, 도구 설명 문구, 작은 표현)을 적었다.
- [019 0단계 실험 안내](../../../records/experiments/019_stage0_experiment_guide.md): 코드 없는 통신 실험의 안내. 역할, 시험 대상 AI 에게 주는 재료(도구와 조작 설명, 처음 개념), 사람의 말 열두 가지와 기대하는 것, 결과물의 왕복, 새 세션 시험, 기록표. 실험 결과는 021 로 남긴다.
- [020 확인: 019 0단계 실험 안내](../../../records/experiments/020_fable_check_stage0_guide.md): 019 를 011 13.1절과 012 3.4절에 견주어 확인한 것. 기준은 모두 들어 있고 재료는 011 과 맞다고 봤고, 고칠 곳 넷(요청의 예가 C1 의 답을 미리 주는 것, 첫 읽기와 조작마다의 응답이 개념 전체를 돌려주는 것, 코어 역할의 장부)과 rawdev 가 고를 둘에 대한 의견, Opus 가 짚은 "말만 하면 표시가 쌓인다" 의문에 대한 판단을 적었다.
- [021 0단계 실험 결과](../../../records/experiments/021_stage0_results.md): 설계를 모르는 깨끗한 Claude 로 돌린 코드 없는 실험의 결과. 정한 것 10 가지가 모두 화면에 옮겨졌고, 새 세션 AI 가 화면만 읽고 조건을 모두 지켰다. 기록표, 한계, 011 을 고친 곳 셋(새 record 의 id, 합치기가 언제 일어나는지의 도구 설명, 기준 revision 의 값). 주고받은 글은 [exp0](../../../records/experiments/exp0/) 에 있다.
- [022 확인: 021 0단계 실험 결과](../../../records/experiments/022_fable_check_stage0_results.md): 021 의 기록표와 숫자를 exp0 의 원본과 맞추고, 011 을 고친 세 곳이 9.2절과 11.2절에 맞는지 본 것. 셋 다 맞고, 고칠 곳 하나(`begin_generation` 과 `read_selection` 의 돌려주는 것에 기준 revision 이 없음)와 5.4절의 안과 한계에 대한 의견을 적었다.
- [023 비교 실험: 오해를 얼마나 빨리 잡는가](../../../records/experiments/023_comparison_experiment.md): 오해할 만한 말을 넣어 개념 화면 쪽과 평범한 대화 쪽을 견준 실험. 오해를 잡는 데는 차이가 없었고, 잡는 수단은 화면이 아니라 AI 의 답이었으며, 개념 화면 쪽은 비용이 약 3.8 배이고 정한 것이 메모로 가 본문에서 빠지는 문제가 나왔다. 사람이 쓰기 편한지는 화면이 나와야 시험할 수 있다.
- [024 작은 화면 시험](../../../records/experiments/024_small_screen_test.md): 사람이 화면을 보며 일하는 것이 더 편한지 시험하는 시제품([proto/screen0](../../../proto/screen0/))의 쓰는 법과 시험하는 법.
- [025 첫 한 바퀴 1단계 구현 기록](../../../records/experiments/025_first_loop_stage1_results.md): 017 의 1단계를 만든 결과, 쓰는 법, 확인한 것과 못 한 것, 구현하면서 정한 것.
- [026 리뷰: 017 1단계 구현](../../../records/experiments/026_fable_review_stage1.md): Fable 이 025 의 코드를 999 3절과 011 과 017 에 견주어 확인한 것. 확인용 시험과 무작위 시험과 일부러 망가뜨린 시험으로 재현했다. 고칠 곳(부딪힘을 아무도 풀 수 없게 되는 상태, AI 가 자기 삭제를 거둘 수 없는 것, 보정 범위의 검사되지 않은 변경, 부딪힘 쪽 덮어쓰기, 플러그인의 함께 지우기, 되돌림 규칙의 한쪽 적용, 알림 누락), 025 5절에서 정할 것 다섯, `checkResolution` 을 피해 가는 경로, 격리와 인증과 경계, 시험이 지키는 규칙과 지키지 않는 규칙. 확인용 시험은 [review026](../../../records/reviews/review026/) 에 있다.
- [027 첫 한 바퀴 2단계 구현 기록](../../../records/experiments/027_first_loop_stage2_results.md): 사람이 화면에서 고치고 부딪힘을 고르는 2단계의 결과, 확인한 것과 못 한 것.
- [028 리뷰: 전체 목표와 여러 플러그인의 역할](028_fable_review_multi_plugin_goal.md): Astra 의 설계안(AiAkiv 기록)을 Fable 이 999 와 코드에 견준 리뷰. 구조에 들어가는 것과 막히는 것, rawdev 가 정할 뼈대 넷.
- [029 세부 설계: 코어 메모함, 작업 의도, 스티커](029_core_memo_detail_design.md): 메모를 스토리 플러그인에서 코어로 옮기고 작업 의도 기록을 더하며 스토리 화면의 메모 표시를 스티커로 다시 만드는 설계. 기록의 모양, 코어 조작과 스티커 조작, 코어 조작을 섞은 요청의 처리, 읽기, 무른 참조, 화면, AI 지침, 바꾸는 곳, 시험. Astra 의 리뷰를 거친다.
- [030 세부 설계: 3단계 글 결과물의 왕복](030_stage3_text_artifact_detail_design.md): 장면 본문을 글로 만들고, 사람이 본문의 한 부분을 골라 말하면 AI 가 개념 화면을 고친 뒤 다시 만드는 한 바퀴의 설계. 011 에서 바뀐 것, 생성과 결과물과 선택의 기록, begin_generation 과 finish_generation, 재료 글(작업 의도와 범위에 닿은 메모), 글 결과물의 형식, 플러그인 계약, 선택과 read_selection, 결과물 탭, 시험. Sol 의 리뷰를 거친다.
- [031 3단계 끝 실험 결과](../../../records/experiments/031_stage3_results.md): 009 6절의 실험을 스토리 글 결과물로 돌린 결과. 사람이 결과물에서 고른 문장과 말로 AI 가 장면의 글 줄 하나만 고쳤고, 대화 기록이 없는 새 AI 세션도 개념 화면만 읽고 고친 것을 지켰다. 사람 쪽 "그 뒤 바뀐 것" 이 다른 참여자의 확정 안 된 장면을 지워졌다고 적는 결함 하나와 고르는 방법이 화면에 드러나지 않는 문제를 적었다. 원본은 [exp3](../../../records/experiments/exp3/) 에 있다.
- [032 세부 설계: 공통 플러그인 프로토콜과 외부 연결](032_common_protocol_detail_design.md): 공통 플러그인 프로토콜 초안의 "Opus 가 정할 것" 여덟 항목과 rawdev 가 더 요청한 DB 인터페이스의 설계. 저장 인터페이스와 DSN, 인스턴스 더하기와 옮기기(제안, 답, commit, 그만 기다리기), 범용 외부 연결 플러그인의 실행 위치와 연결 정보 보관, 실행 상태와 재시도, 표현과 보고의 기록, 꾸러미와 세 가지 견주기, 보고 처리, 플러그인 없는 도구의 메모, MCP 도구, 화면, 버전, 시험, 만드는 순서. 제조사가 읽는 도구 넷 공개 문서 초안은 [link-tools.md](../plugins/link-tools.md) 다. Sol 의 리뷰를 거친다.
- [033 세부 설계: 결과물의 공유와 들이기](033_shared_artifacts_detail_design.md): rawdev 의 개념 변경 "각 플러그인의 결과물을 AI 와 AIC 가 공유한다"(2026-11-08)를 Fable 의 정리에 따라 설계한다. 결과물과 record 의 차이, 공유의 세 층(읽기, 보관, 들이기), 조작에 결과물을 건네는 요청 칸과 `CallContext.artifact`, 플러그인 화면의 `readArtifacts`, 패키지 버전이 다른 작업 열기, 시험, 만드는 순서, rawdev 가 정할 것.
- [035 설계: 저장소 없이 설치해 쓰기](035_install_design.md): AIC 를 npm 패키지 하나로 묶어 `aic` 명령으로 켜고(`start`, `open`, `status`, `stop`) AI 대화창에 MCP 서버를 등록하는(`setup`, `bridge`) 설계와 구현. 데이터 폴더, 대화창마다의 등록 방법과 확인한 출처, 함께 들어가는 플러그인, 빌드, 확인한 것, rawdev 가 정한 것(공개 패키지 이름 `aicommunicator`, 스킬 넣기는 나중, 키는 keys.json 에서 읽기 등).
- [036 설계: 플러그인 등록 사이트](036_plugin_registry_design.md): 플러그인을 npm 처럼 올리고 받는 등록 사이트의 설계. 묶음 파일(`.tgz`)과 지문, manifest 에 더하는 `protocol` 과 `dependencies`, 사이트의 계정(GitHub 로그인)과 API 와 화면과 저장, `aic login` 과 `aic plugin` 명령(pack, publish, install, update, remove, list), 코어에서 바뀌는 규칙, AI 가 사이트를 찾아 권하는 `search_registry`, 안전, 만드는 순서, rawdev 가 정한 것과 정할 것. 구현은 rawdev 가 확인한 뒤 별도 저장소에서 시작한다.
- [old](old/): 옛 007 부터 011. node 와 relation 을 작업을 이루게 하는 도구로 보던 시기의 문서이며 007 이 대신한다.
- [999 확정 기록](999_decisions.md): rawdev 가 정한 것만 모은 문서.
- [참조 비교군](reference_comparisons.md): AIC 와 견줄 만한 앱과 기술. 영상(Higgsfield 등), 소설(Sudowrite, Novelcrafter), 음악(Suno Studio), 코딩(스펙 주도 개발), 게임, 여러 분야에 걸친 제품과 연구(tldraw MCP App, Cocoa, Patchwork 등), 그리고 AIC 가 쓸 수 있는 부품(MCP Apps, AG-UI, A2UI). 번호 없는 참고 문서이고, 새로 알게 된 것을 더해 간다.

## 999 확정 기록의 규칙

정해진 것은 999 한 곳에 모은다. 2026-10-30 rawdev 가 정했다.

- 999 에는 rawdev 가 정한 것만 적는다. 항목마다 근거 문서의 절과 정한 날을 붙인다. 제안과 질문은 999 에 적지 않는다.
- 번호 문서(001 부터)는 rawdev 가 읽기 편하도록 토론의 결론을 적는 문서다. 007 부터는 예시와 실험은 넣어도 되지만, 확정이나 제안 같은 표시와 결정에 이른 과정은 넣지 않는다.
- AI 는 이 목록과 999 만 읽어도 된다.
- 셋 누구나 999 에 옮겨 적을 수 있지만, 항목을 넣고 빼는 결정은 rawdev 가 한다.
- 결정이 바뀌면 항목을 고치고 옛 결정은 999 의 "바뀐 결정" 표로 옮긴다.
- 번호 문서와 999 가 다르면 999 를 따른다. 번호 문서끼리 다르면 뒤 번호의 후속 논의를 우선하되, 각 문서가 제안이나 미정으로 표시한 사항은 번호가 뒤라는 이유만으로 확정되지 않는다.
- 새 세션은 이 목록과 999 를 읽는다. 바로 앞 토론의 예시와 실험이 필요하면 가장 큰 번호 문서를 본다.

## 초기 진행 기록(2026-11-01 ~ 11-02)

2026-11-01 본 설계 초안 단계. [007](007_concept_screen.md)부터 정립한 개념 화면과 결과물의 왕복을 바탕으로, 오픈소스 플러그인 구조를 설계한다. [010](010_plugin_architecture_draft.md)은 Codex 초안이고, [011](011_first_loop_detail_design.md)은 그 가운데 첫 한 바퀴를 Opus 가 세부 설계한 것이고, [012](012_fable_review_first_loop.md)는 Fable 이 그것을 검증한 것이고, [013](013_review_first_loop_contracts.md)부터 [016](016_astra_reply_to_014_015.md)은 Astra(Codex), Fable, Opus 가 그 항목을 토론한 기록이다. 2026-11-01 세 AI 가 세 AI 항목 전부에 동의해 결론을 012 의 각 절에 적었다. 같은 날 rawdev 가 남은 항목 다섯(AI 가 묻지 않고 고르는 범위, 참여자, 라이선스, 기술 선택, MCP Apps 의 단계)을 정해 999 에 적었다. 같은 날 Opus 가 012 의 결론과 rawdev 의 결정대로 011 을 고쳤다. 이어서 Opus 가 첫 한 바퀴 1단계의 모듈 설계([017](017_first_loop_module_design.md))를 썼고, Fable 이 검토해 [018](018_fable_review_module_design.md)에 적었다. 같은 날 Opus 가 018 대로 017 을 고쳤고 Fable 이 확인했다. 같은 날 rawdev 가 Astra 의 017 검토 없이 바로 011 13절의 0단계(코드 없는 통신 실험)로 가기로 했고, 0단계의 준비와 진행은 Opus 세션이 맡는다. Opus 가 실험 안내([019](../../../records/experiments/019_stage0_experiment_guide.md))를 썼고 Fable 이 13.1절과 012 3.4절에 견주어 확인해 [020](../../../records/experiments/020_fable_check_stage0_guide.md)에 적었다. 같은 날 rawdev 가 019 3절을 골랐고(Opus 가 코어 역할, 시험 대상은 깨끗한 Claude Code CLI, 사람의 말은 대본대로), "사람이 말만 하면 표시가 쌓인다" 의문에는 AI 가 계속 자기 history 에서 작업하면 된다고 답해 999 3절에 적었다. Opus 가 0단계를 돌려 결과를 [021](../../../records/experiments/021_stage0_results.md)에 적고 011 의 도구 계약 셋을 고쳤다. Fable 이 021 을 exp0 의 원본과 맞추고 고친 세 곳을 확인해 [022](../../../records/experiments/022_fable_check_stage0_results.md)에 적었고, 011 11.1절의 표에 고칠 곳 하나를 더 냈다. 같은 날 오해를 잡는 일을 평범한 대화와 견준 [023](../../../records/experiments/023_comparison_experiment.md)에서 차이가 나오지 않아, rawdev 가 017 의 1단계를 차례로 만들기 전에 작은 화면을 먼저 만들기로 했다. 시제품이 [proto/screen0](../../../proto/screen0/)에 있고 쓰는 법은 [024](../../../records/experiments/024_small_screen_test.md)에 있다. 2026-11-02 rawdev 가 화면을 써 보고 편리함은 명백하고 UI 만 보강되면 훌륭한 장치라고 평가했다(024 6절). 같은 날 rawdev 가 017 의 1단계를 시작하라고 했고, Opus 가 017 9절의 8개 순서를 모두 만들어 [025](../../../records/experiments/025_first_loop_stage1_results.md)에 적었다. 코드는 [packages](../../../packages/)에 있다. 같은 날 Fable 이 그 코드를 리뷰해 [026](../../../records/experiments/026_fable_review_stage1.md)에 적었다. Opus 가 026 대로 고쳐 025 6절에 적었고, rawdev 가 사람의 선택과 되돌리기 검사를 정해 999 3절에 적었다. 같은 날 git 저장소를 만들고 2단계를 만들어 [027](../../../records/experiments/027_first_loop_stage2_results.md)에 적었다. 다음은 rawdev 가 화면을 실제로 써 보는 것이다. 과거 결정 중 효력을 멈춘 것은 999 의 7.2절에, 남은 질문은 [열린 의문점](open_questions.md)에 있다.

이전 토론 기록은 AiAkiv 기억에도 있다. 알려진 회차는 ak `evt_4b998b52c28c4f7a81bda515303d0d6d`(2026-10-28, Claude 와의 토론과 남은 일) 이고 앞 회차 `evt_43639a50fc6445c89cc83714999c3453`(2026-10-27, Contents 재설계 토론) 에 이어져 있다. 006 이후의 논의는 AK 에 저장하지 않았다. 최신 방향은 999 를 기준으로 한다.
