# 플러그인 설계

작업 종류에 맞는 개념 화면과 외부 도구 연결의 아이디어 및 설계를 모은다. 사람과 AI가 무엇을 함께 보고 어떻게 대화하는지, 플러그인이 어떤 규약으로 AIC와 연결되는지부터 정리한다.

| 문서 | 다루는 내용 |
| --- | --- |
| [공통 플러그인 프로토콜 초안](common-protocol-draft.md) | 자체 화면과 외부 도구 연결, node 와 relation 과 history, 제조사 MCP 서버의 도구 넷과 범용 외부 연결 플러그인, 전송과 수정 보고, 전환. Astra 초안(끝) → Fable 리뷰(반영 끝) → Opus 세부 설계(다음) → Sol 설계와 구현 리뷰 |
| [외부 연결 도구 넷 공개 문서 초안](link-tools.md) | 제조사 MCP 서버가 갖추는 `aic_describe`, `aic_send`, `aic_update`, `aic_observe` 의 입출력 JSON Schema, 상태값, 오류, 버전, 첫 본보기 서버(md 폴더)의 동작. AIC 쪽 세부 설계는 [032](../history/032_common_protocol_detail_design.md) |
| [AI 작업 트리](task-tree.md) | 사람이 잡은 윤곽을 AI가 실행계획으로 펼치고, 질문과 선택을 관련 작업의 가지에서 다루는 화면. 9절에 구현 설계(record, 조작, AI 읽기, 지침, 화면)와 rawdev 가 정한 것. `packages/plugin-plan`(aic.plan 0.1.0)으로 구현함(2026-11-09, Opus). 코어 프로그램이 빌드된 plugin-* 를 모두 올린다(034 5절) |
| [트리](tree.md) | 작업 트리에서 자세히, 할 일, 질문을 뺀 화면. 노드는 이름만 가지고, 노드에 스티커를 붙이면 그 본체가 될 새 메모가 같은 요청에서 메모함에 생긴다. `packages/plugin-tree`(aic.tree 0.1.0)로 구현함(2026-11-14, Opus) |
| [마인드맵](mindmap.md) | 가운데 주제에서 가지를 양쪽으로 펼쳐 한 장의 그림으로 보는 화면. 노드의 위치는 저장하지 않고 화면이 배치하며, 아무 두 노드를 이름 붙은 연결선으로 잇고, 트리와 같은 스티커를 붙인다. 그림에서 고른 노드와 연결선을 말과 함께 AI 에 보내고 SVG 파일로 저장한다. rawdev 결정(2026-11-18), `packages/plugin-mindmap`(aic.mindmap 0.1.0)로 구현함(2026-11-18, Fable) |
| [애니메이션](animation.md) | 작은 SVG 그림에 움직임을 넣는 화면. 부품은 SVG 그림과 같고, 부품의 속성이 몇 초에 얼마인지를 키프레임으로 적는다. 위에는 그림, 아래에는 시간 줄이 있고, 부품, 속성, 한 순간, 구간, 키프레임, 그림 위의 위치를 따로 또는 함께 골라 AI 에 보낸다. 시간에 이름을 붙이고, 스스로 움직이는 SVG 와 HTML 로 저장한다. rawdev 결정(2026-11-24), `packages/plugin-animation`(aic.animation 0.1.0)으로 구현함(2026-11-24, Fable) |
| [PNG 그림](png-editing.md) | PNG 그림에서 세밀하게 골라 조각으로 떼어 내고 조각마다 고치는 화면. 원본 파일은 한 번만 담고 픽셀을 바꾸지 않으며, 고친 것은 작은 record 로 쌓아 화면과 코어가 같은 SVG 로 그린다. 사각형, 타원, 둘러 그리기, 비슷한 색으로 고르고, 조각을 옮기고 색을 바꾸고 지운다. rawdev 결정(2026-11-25), `packages/plugin-png`(aic.png 0.1.0) |
| [효과음](sfx.md) | 게임이나 앱의 짧은 효과음을 합성 값(층, 파형, 높이와 크기 곡선, 필터, 메아리)으로 만드는 화면. 소리를 만드는 계산 파일 하나를 논리와 화면이 함께 써서, 화면이 재생한 소리와 작업의 파일로 올린 WAV 가 같다. 효과음, 층, 시간 구간, 곡선의 점을 골라 AI 에 보낸다. rawdev 결정(2026-12-01), `packages/plugin-sfx`(aic.sfx 0.1.0) |
| [순서도](flowchart.md) | 일이나 프로그램의 흐름을 상자와 화살표로 그린 순서도를 사람과 AI 가 함께 보는 화면. 노드의 종류(시작, 처리, 판단, 입출력 ...)가 모양을 정하고 모르는 종류도 받는다. 노드의 위치는 저장하지 않고 화면이 층으로 나눠 배치하며, AI 는 Mermaid flowchart 글로 한 번에 쓰고 범위 `mermaid` 로 읽어 고친다(key 가 같은 노드는 id 가 이어진다). 사람은 상자나 화살표를 골라 AI 에 보내고, 방향을 바꾸고, SVG 와 PNG 로 저장한다. rawdev 결정(2026-12-01), `packages/plugin-flowchart`(aic.flowchart 0.1.0)로 구현함(2026-12-01, Opus) |
| [동영상](video.md) | mp4 를 사람이 가리키고 AI 가 편집하는 화면. 원본은 고치지 않고 편집은 record(줄, 클립, 키프레임, 효과, 장면 전환, 글자, 표시)로 쌓으며, 합성 계산 파일 하나를 논리와 화면이 함께 써서 화면이 장면마다 캔버스에 미리 보인다. 사람은 장면, 구간, 화면의 영역(움직임 포함), 소리 구간, 기록을 골라 보내고, AI 는 화면이 떠서 올린 정지 장면으로 영상을 본다. rawdev 결정(2026-12-03), `packages/plugin-video`(aic.video 0.1.0, 1단계. 완성 mp4 는 2단계) |
| [표와 차트](table.md) | AI 가 만든 데이터 표와 그 표로 그린 차트(막대, 선, 영역, 원, 도넛, 산점도, 거품)를 사람과 AI 가 함께 보는 화면. 차트를 그리는 계산 파일 하나를 논리와 화면이 함께 쓴다. 사람은 셀을 고치거나 정렬하거나 거르지 않고(정렬과 거르기는 AI 의 일이다), 셀, 행, 열, 막대나 점이나 계열을 여러 종류 함께 골라 AI 에 보낸다. 아주 큰 데이터는 작업 폴더의 CSV 파일로 두고 AI 가 고른 일부만 보인다. 표는 CSV 로, 차트는 SVG 와 PNG 로 저장한다. rawdev 결정(2026-12-04, 2026-12-05), `packages/plugin-table`(aic.table 0.2.0) |
| [웹 디자인](web-design.md) | 디자인 예시 화면의 전체나 부분을 선택하며 AI와 대화하는 플러그인. 템플릿에서 출발해 수정한 예시를 비교하며 디자인 의도를 이어 가는 초기 구상 |
| [HTML 디자인 플러그인 설계](html-design.md) | 0.1.0 범위 확정(2026-11-15). 실제 HTML 과 CSS 샘플 두 개, 공통 선택 규약을 통한 클릭과 영역 드래그, 문구와 스타일 수정, 수정 후 배치 측정과 단일 HTML 저장 |
| [HTML 발표 플러그인 설계](html-slides.md) | HTML 디자인의 기능 일부를 가져와 여러 페이지 HTML 발표 자료를 고치는 화면. 16:9 고정 페이지, 자동 이전과 다음 이동, 페이지 링크 대상 바꾸기, 저장 파일의 전체화면, 페이지 소스 5만자 이하면 AiAkiv 저장 가능 표시. rawdev 결정(2026-11-17), `packages/plugin-html-slides`(aic.html-slides 0.1.0)로 구현함(2026-11-17, Opus) |
| [게임 개발 조사와 플러그인 구상](game-development.md) | 2026-11-09 AI 게임 개발 방식 조사. 엔진의 장면 구성, 에셋 관리, 플레이 검증, 여러 플러그인의 역할과 대상과 버전 연결, 첫 비교 실험 |
| [스토리 목록](story.md) | 소설, 시나리오, 연재물처럼 설정을 정해 두고 장면을 하나씩 쓰는 화면의 지금 설계. 사실, 장면, 글 줄, 본문 문단, 인물과 장소, 장면 묶음, 세계선과 달력의 record 와 조작 32개, 결과물을 본문으로 들이기, AI 가 `read_concept` 하나로 읽는 글, 화면, 버전. `packages/plugin-story`(aic.story 0.5.0). 본문과 시간 기능이 정해진 과정은 아래 소설 플러그인 문서 |
| [SVG 그림](svg.md) | 아이콘이나 2D 스프라이트처럼 작은 SVG 그림 한 장을 사람과 AI 가 함께 고치는 화면의 지금 설계. 부품과 묶음과 node, 넷씩 나눈 조각으로 글 읽기와 글자 지도, `read_image` 의 보기 조건(조각, 사각형, 부품, node), 가리키기, SVG 와 PNG 저장. `packages/plugin-svg`(aic.svg 0.1.8). 구상과 실험은 [이미지 편집 플러그인 구상](image-editing.md) |
| [소설 플러그인](novel.md) | 스토리 플러그인에 본문을 더해 사실, 장면, 본문을 자기 내용으로 가지는 개념 화면. 결과물을 본문으로 들이는 `body.adopt`, 문단 record 와 조작, 화면, 코어 계약([033](../history/033_shared_artifacts_detail_design.md))을 쓰는 방법, rawdev 가 정한 것과 남은 것. 0.3.0 의 사실의 시간 나열(절대시간, 세계선과 달력)과 장면 나열(메타데이터, 일어난 차례 보기)은 16절. Fable 설계(2026-11-08) → rawdev 결정 → 033 계약에 맞춤(2026-11-09) → 설계가 끝나면 Opus 가 코어에 이어 플러그인도 구현(rawdev 2026-11-09) |

## 공식 플러그인 패키지와 설계 문서

rawdev 가 만드는 공식 플러그인은 id 가 `aic.` 으로 시작하고 `packages/plugin-*` 폴더에 있다. 패키지마다 영어 `README.md` 와 상세 설명서 `docs/manual.md` 가 있고, 설계는 아래 문서에 있다. `packages/plugin-sdk` 는 플러그인이 아니라 플러그인 논리가 쓰는 도우미와 타입이다.

| id | 패키지 폴더 | 설계 문서 |
| --- | --- | --- |
| `aic.agent` | 아직 만들지 않음 | [AI Agents 플러그인 설계 초안](../history/draft_plugin_agent.md) |
| `aic.animation` | `packages/plugin-animation` | [애니메이션](animation.md) |
| `aic.code-viewer` | `packages/plugin-code-viewer` | [코드 보기](code-viewer.md) |
| `aic.flowchart` | `packages/plugin-flowchart` | [순서도](flowchart.md) |
| `aic.html-design` | `packages/plugin-html-design` | [HTML 디자인 플러그인 설계](html-design.md) |
| `aic.html-slides` | `packages/plugin-html-slides` | [HTML 발표 플러그인 설계](html-slides.md) |
| `aic.camera` | `packages/plugin-camera` | 설계 문서 없이 패키지의 [README](../../../packages/plugin-camera/README.md) 와 [설명서](../../../packages/plugin-camera/docs/manual.md) |
| `aic.discussion` | `packages/plugin-discussion` | [번갈아 쓰기](../design/turn-taking.md) 9절, 패키지의 [README](../../../packages/plugin-discussion/README.md) 와 [설명서](../../../packages/plugin-discussion/docs/manual.md) |
| `aic.log` | `packages/plugin-log` | 설계 문서 없이 패키지의 [README](../../../packages/plugin-log/README.md) 와 [설명서](../../../packages/plugin-log/docs/manual.md) |
| `aic.markdown` | `packages/plugin-markdown` | [Markdown 플러그인 설계 초안](../history/draft_plugin_markdown.md) |
| `aic.note` | `packages/plugin-note` | 설계 문서 없이 패키지의 [README](../../../packages/plugin-note/README.md) 와 [설명서](../../../packages/plugin-note/docs/manual.md) |
| `aic.mindmap` | `packages/plugin-mindmap` | [마인드맵](mindmap.md) |
| `aic.plan` | `packages/plugin-plan` | [AI 작업 트리](task-tree.md) |
| `aic.png` | `packages/plugin-png` | [PNG 그림](png-editing.md) |
| `aic.process-log` | `packages/plugin-process-log` | [AiAkiv 과정 기록](aiakiv-process-log.md) |
| `aic.sfx` | `packages/plugin-sfx` | [효과음](sfx.md) |
| `aic.story` | `packages/plugin-story` | [스토리 목록](story.md), 지나온 논의는 [소설 플러그인](novel.md) |
| `aic.svg` | `packages/plugin-svg` | [SVG 그림](svg.md), 구상과 실험은 [이미지 편집 플러그인 구상](image-editing.md) |
| `aic.table` | `packages/plugin-table` | [표와 차트](table.md) |
| `aic.tree` | `packages/plugin-tree` | [트리](tree.md) |
| `aic.video` | `packages/plugin-video` | [동영상](video.md) |

공통 구조의 바탕은 [010 플러그인 설계 초안](../history/010_plugin_architecture_draft.md)이며, 확정된 현재 결정은 [999 확정 기록](../history/999_decisions.md)을 따른다. 공통 프로토콜 초안은 2026-11-08 논의를 반영한 후속 검토 문서다. 이 폴더의 아이디어와 세부 설계는 구현 완료나 새 공통 정책을 뜻하지 않는다.
