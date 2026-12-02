# aicommunicator 참조 비교군

- 작성일: 2026-11-01
- 정리: Claude(Opus 5.5)
- 이 문서는 AIC 와 견줄 만한 앱과 기술을 모아 두는 곳이다. 결론이나 결정이 아니므로 번호를 붙이지 않는다. 새로 알게 된 것은 여기에 더하고, 정한 것은 999 에 rawdev 가 넣는다.
- 2026-11-01 에 웹 검색으로 모았다. 자료는 대부분 각 회사의 소개 글, 도움말, 사용 후기이고, 직접 써 보고 확인한 것은 아니다. 기능과 버전은 몇 달마다 바뀌므로, 설계에 쓰기 전에 공식 자료로 다시 확인한다.
- 2026-11-18 Fable 이 여러 분야에 걸친 제품, 약속, 연구를 웹 검색으로 찾아 2절의 표, 3.7절, 4절, 5절, 7절에 더했다. 직접 써 보고 확인한 것은 아니다.
- 2026-11-09 Codex / Astra가 게임 항목을 공식 자료와 제작자 저장소로 보완했다. 상세 조사와 AIC 적용안은 [게임 개발 플러그인 구상](../plugins/game-development.md)에 있다.

## 1. 왜 모으는가

rawdev 의 걱정은 이미 좋은 앱이 있는데 괜히 시도하는 것이 아닌가였다. 이 문서는 그 걱정을 따져 보려고, 분야마다 사람과 AI 가 함께 작업하는 앱이 무엇을 하고 무엇을 하지 않는지를 AIC 의 생각과 견준다. 견주는 기준은 다음 넷이다.

- **개념의 층이 있는가.** 결과물과 따로, 사람과 AI 가 함께 보는 정리된 내용이 있는가(007 2절).
- **정한 것이 어디에 남는가.** 대화나 프롬프트에서 정한 것이 그 층으로 옮겨지는가(009 1절).
- **결과물에서 고친 것이 남는가.** 결과물의 일부를 고른 뒤 다시 만들어도 그 수정이 남는가(009 2절).
- **사람과 AI 의 차이를 맞추는가.** 누가 무엇을 바꿨는지 남고, 둘이 다르게 알고 있을 때 찾아 맞추는가(999 3절).

## 2. 한눈에 보기

| 분야 | 이름 | 개념의 층 | AIC 와 가장 닮은 곳 |
| --- | --- | --- | --- |
| 영상 | Higgsfield | AI 연출가의 샷 목록, Elements(인물, 장소, 소품), Popcorn 스토리보드 | Elements 가 node 와 닮았다. 샷 목록이 장면 목록과 닮았다 |
| 영상 | Runway, Kling | 결과물 위에 움직임을 그리는 붓, 카메라 움직임 버튼 | 장면 그림 화면의 이동과 카메라 |
| 영상 | LTX Studio, Sora 스토리보드 | 대본, 인물, 장면 카드 | 스토리 목록과 장면 화면을 합친 모양 |
| 그림 | 포즈 뼈대로 조종하는 기능 | 관절을 점과 선으로 놓은 뼈대 | 007 4.3절의 "관절마다 타원" |
| 그림 | ComfyUI | 생성 과정을 상자와 선으로 이은 그래프 | 겉보기만 node 와 relation 이다. 상자는 과정의 단계라 옛 도구 관점(docs/ko/history/old)에 가깝다 |
| 소설 | Sudowrite | Story Bible(장르, 문체, 줄거리, 인물, 세계관) | AI 가 글을 쓸 때마다 참고하는 개념의 층 |
| 소설 | Novelcrafter | Codex(인물, 장소, 물건의 위키, 원고와 자동 연결) | 원고 속 이름과 항목을 잇는 것이 글 줄의 node 표시(999 2절)와 같다. 사람이 자기 AI 를 연결해 쓴다 |
| 음악 | Suno Studio 2.0 | MIDI 편집, 대화하는 AI | MIDI 를 바탕으로 AI 가 새 연주를 만든다. 음악의 개념 화면인 악보에 해당한다 |
| 코딩 | Kiro, GitHub Spec Kit | 스펙 문서 | 스펙을 사람과 AI 모두의 기준으로 삼는다. "공유된 것은 개념 화면에 있다" 와 가장 가깝다 |
| 게임 | Unity AI·CLI, Roblox Studio MCP, Godot 커뮤니티 연결 등 | 장면·에셋·코드와 실행 관찰 | 실제 엔진을 읽고 수정하고 실행 결과로 보정하는 흐름. 여러 작업의 의미와 버전을 잇는 AIC 적용안은 별도 검토 |
| 여러 분야 | tldraw MCP App | AI 대화창 안에 뜨는 그림판. AI 가 그리고, 사람이 고치면 AI 가 다시 읽는다 | 화면을 사이에 두고 함께 고치는 구조가 개념 화면과 같다. 화면은 그림판 하나다 |
| 여러 분야 | Figma 의 MCP 쓰기, Liveblocks | 사람이 쓰던 파일과 방에 AI 가 참여자로 들어와 고친다 | 외부 연결(032)과 참여자 |
| 계획 | Cocoa, Beads | 사람과 AI 가 함께 고치는 계획, AI 가 이어 쓰는 작업 그래프 | 계획 플러그인과 AI 작업 트리 |
| 기록 | Patchwork 와 GAIOS | 문서와 도구의 버전과 가지 나누기 | 공통 history 에서 각자 이어 가다 합치는 것 |

## 3. 분야별 내용

### 3.1 영상: Higgsfield

- **AI 연출가(Cinema Studio 의 AI Director).** 줄거리를 주면 AI 가 샷으로 나누고, 샷마다 카메라 움직임(달리, 트럭, 팬, 틸트)과 스타일을 정한다.
- **Elements.** 인물, 장소, 소품을 한 번 정의하고 다음 프롬프트에서 @ 로 불러 쓴다. 프로젝트 안에서 쓰고 다른 프로젝트에서도 가져올 수 있다. 같은 인물을 여러 샷에서 유지하려는 장치다.
- **Soul ID.** 한 사람의 얼굴을 여러 생성에서 유지한다. 한 후기는 "돕기는 하지만 같게 나오는 것을 보장하지는 않는다" 고 했다.
- **Popcorn.** 인물, 조명, 분위기를 맞춘 장면 그림을 최대 여덟 장까지 한 번에 만들고, 그림 하나하나를 고칠 수 있다고 한다.
- **MCP 서버.** 2026년 4월부터 `https://mcp.higgsfield.ai/mcp` 로 Claude 같은 AI 대화창에서 이미지와 영상 모델을 부를 수 있다. MCP 로 만든 것은 크레딧을 쓴다.
- **모델 모음.** Sora, Veo, Kling, WAN, Seedance 같은 여러 생성 모델을 한곳에서 쓴다. 모델의 숫자는 자료마다 다르다.
- **회사.** 2026년 1월 투자에서 13억 달러의 기업 가치를 인정받았다(위키백과).
- 버전은 자료마다 3.5 와 4.0 이 엇갈린다. 4.0 에는 팀 협업 기능이 있다고 한다.

AIC 와 견주면 다음과 같다.

- 개념의 층은 있다. 샷 목록과 Elements 다.
- 그 층은 영상을 만들기 위한 입력이다. 사람과 AI 가 같은 개념을 보고 있는지 확인하고 맞추는 장치는 찾지 못했다.
- 이야기의 사실(친구인지 원수인지, 이 장면에서 거짓말하는지)은 줄거리 글 속에 묻힌다.
- 결과물에서 고친 것이 다시 만들어도 남는지는 자료로 확인하지 못했다. 6절의 첫 번째 시험으로 확인한다.
- 힉스필드의 MCP 는 AI 가 "만들어 줘" 하는 통로이고, AIC 의 MCP 는 AI 가 개념 화면을 읽고 고치는 통로다. 서로 부딪히지 않고, 힉스필드는 010 의 "결과물을 만드는 외부 도구" 가 될 수 있다.

### 3.2 영상과 그림: 그 밖의 것

- **Runway, Kling 의 움직임 붓과 카메라 버튼.** 나온 그림 위에 움직일 부분을 칠하고 방향을 그린다. 고친 것이 그 결과물 하나에만 남는다는 점이 AIC 와 다르다.
- **LTX Studio, Sora 의 스토리보드.** 이야기 카드를 먼저 짜고 장면마다 영상을 만든다. 카드는 결과물을 만들기 위한 입력에 가깝다.
- **포즈 뼈대.** 관절을 점과 선으로 놓으면 그 자세대로 그린다. 개념을 단순한 도형으로 그려 결과를 이끄는 방식이 이미 쓰이고 있다는 뜻이다.
- **ComfyUI.** 생성 과정을 상자와 선으로 잇는다. node 처럼 보이지만 상자는 과정의 단계다. AIC 의 node 는 화면에 그려진 하나하나의 것(철수, 이 카메라)이다(999 2절).

이 항목은 2026-11-01 대화에서 Claude 가 알던 것으로 적었고, 따로 찾아 확인하지는 않았다.

### 3.3 소설: Sudowrite 와 Novelcrafter

- **Sudowrite 의 Story Bible.** 장르, 문체, 줄거리, 인물, 세계관을 담고, AI 는 제안할 때마다 이것을 참고한다. 2026년에 줄거리 칸이 4,000 단어까지 늘었다. AI 가 앱 안에 들어 있다.
- **Novelcrafter 의 Codex.** 인물, 장소, 물건, 설정을 위키처럼 정리하고, 원고에 나온 이름을 항목과 자동으로 잇는다. 사람이 자기 AI 제공자의 키를 넣어 쓴다. 긴 연작에 맞다는 평이 있고, 배우기 어렵다는 평도 있다.

AIC 와 견주면 다음과 같다.

- 개념의 층이 분명하다. 인물과 장소를 원고와 따로 두고 원고에서 가리킨다는 점은 AIC 의 스토리 목록과 같다.
- 사실과 장면을 목록으로 나누어 둔다는 점은 AIC 쪽이 더 뚜렷하다. Story Bible 의 줄거리는 긴 글 한 칸이다.
- 대화에서 정한 것이 그 층으로 옮겨지는지, AI 와 사람의 변경이 따로 남는지는 확인하지 못했다.
- AIC 의 첫 검증 사례(소설 장면의 나열, 999 5절)와 분야가 같다. 가장 먼저 직접 써 볼 대상이다.

### 3.4 음악: Suno Studio 2.0

- 2026년 8월에 나왔다. 브라우저에서 쓰는 작곡 프로그램에 MIDI 녹음과 편집, 신시사이저, 작업 내용을 아는 대화 AI 가 들어갔다.
- MIDI 조각을 프롬프트로 써서 그것을 바탕으로 새 연주를 만든다. 소리를 MIDI 로 바꿔 고칠 수도 있다.
- 첫 버전(2025년 9월)부터 소리와 MIDI 를 내려받아 다른 작곡 프로그램으로 옮길 수 있다.
- 유료 요금제에서만 쓴다.

AIC 와 견주면, MIDI 가 개념의 층이다. AIC 가 음악의 개념 화면으로 본 악보와 음표(999 2절)에 해당한다. MIDI 를 내보낼 수 있다는 점은 닫힌 앱 가운데서는 열려 있는 편이다.

### 3.5 코딩: 스펙 주도 개발

- 코드를 만들기 전에 스펙 문서를 먼저 쓰고, 그 스펙을 사람과 AI 모두의 기준으로 삼는다(Martin Fowler 의 글).
- **GitHub Spec Kit.** 오픈소스다. 원칙, 요구, 계획, 작업 순서로 나아가고, 단계마다 사람이 명시적으로 승인해야 다음으로 간다.
- **Kiro.** AWS 의 개발 도구다. 요구를 풀고, 기술 설계를 하고, 차례대로 구현한다. 스펙은 버전 관리되는 파일이다.

AIC 와 견주면 다음과 같다.

- 생각은 가장 가깝다. 공유된 것이 스펙에 있고, AI 는 스펙을 기준으로 일한다.
- 화면이 아니라 문서다. AIC 는 작업 종류마다 알맞은 화면을 둔다.
- 단계마다 사람이 승인한다. AIC 는 사람이 별말 없으면 확정이다(999 3절). 두 방식의 장단점은 0단계 실험(011 13절)에서 볼 만하다.
- 스펙 문서의 변경은 git 으로 남지만, 사람과 AI 의 차이를 찾아 맞추는 것은 사람이 한다.

### 3.6 게임

- 2026-11-01에는 기획서·대사 도구를 중심으로 조사했다. 그때의 “문서나 참고 그림을 내놓고 멈춘다”는 설명은 현재 확인한 엔진 연동 전체를 설명하지 못한다.
- Unity는 AI가 실행 중인 엔진을 관찰·조작·검증하는 CLI 연동을 소개하고, Roblox Studio MCP는 장면 조회·편집·에셋 작업과 플레이 테스트를 제공한다. [Unity 공식 소개](https://unity.com/blog/meet-the-unity-cli), [Roblox 공식 문서](https://create.roblox.com/docs/studio/mcp)
- Godot에도 실행 상태·오류·화면을 돌려주는 커뮤니티 연결 구현이 있다. 공식 통합이나 실사용 안정성을 확인한 것은 아니다. [제작자 저장소](https://github.com/letsagents/godot-mcp)

AIC의 과제는 이미 있는 엔진 기능 위에서 장면·에셋·규칙·스토리·검증의 대상과 의도를 이어 가는 것이다. “한 도구에 모이지 않았다”는 이유만으로 필요성을 단정하지 않는다. 조사 근거, 플러그인 분해와 검증 제안은 [게임 개발 조사](../plugins/game-development.md)에 정리했다.

### 3.7 여러 분야에 걸친 것: 같은 화면을 함께 고치는 제품과 연구

2026-11-18 Fable 이 웹 검색으로 찾았다. 3.1절부터 3.6절이 분야마다의 앱이라면, 여기는 분야와 무관하게 "사람과 AI 가 같은 것을 보고 함께 고친다" 는 생각을 다루는 것이다. 자료는 대부분 각 회사의 소개 글과 논문 요약이고, 직접 써 보고 확인한 것은 아니다.

**함께 고치는 화면**

- **tldraw MCP App.** 2026년 3월 3일 Cursor 에서 먼저 나왔고 Claude 에서도 쓴다. AI 대화창 안에 그림판이 뜨고, AI 가 도형을 만들고 고치고 지운다. 사람이 그림판을 고치면 AI 가 그 수정을 다시 읽고 이어서 일한다. 만든 사람(Steve Ruiz)의 글 제목이 "Text is not enough" 이고, 대화만으로는 복잡한 일을 맞추기 어렵다는 주장이다. AI 에게는 화면 그림과 함께 도형의 글, 종류, 위치를 정리한 내용을 준다.
- **Figma 의 MCP 쓰기 기능.** 2026년 봄부터 AI 가 `use_figma` 도구로 Figma 파일에 틀, 부품, 변수를 직접 만들고 고친다. 디자인 시스템을 기준으로 삼는다고 설명한다. 시험 기간에는 무료이고 뒤에 쓴 만큼 내는 유료 기능이 된다고 한다.
- **Liveblocks.** 여러 사람이 함께 고치는 앱을 만드는 부품이다. AI 가 이름과 커서를 가진 참여자로 같은 방에 들어오고, AI 가 지금 무엇을 고치는지가 화면에 보인다.
- **그 밖의 그림판.** Klyaksa 와 Archboard 는 여러 AI 대화창이 MCP 로 연결해 쓰는 그림판이다. Excalidraw 는 다른 사람이 만든 MCP 서버만 찾았고 공식 MCP 는 확인하지 못했다. Miro 의 MCP 쓰기 기능도 확인하지 못했다.

**계획과 작업 기록**

- **Cocoa.** Allen AI 연구소 등의 연구이고 CHI 2026 에 실렸다. 문서 안에 AI 가 계획을 쓰면 사람이 단계를 고치고 더하고, 단계마다 사람이 할지 AI 가 할지 나눈다. 단계는 하나씩 실행한다. 계획과 실행은 따로 떨어진 단계가 아니라 서로 오간다는 것이 논문의 주장이다.
- **Beads.** 코딩 AI 를 위한 작업 기록 도구다. 작업과 작업 사이의 의존 관계를 그래프로 남기고 git 으로 나눈다. AI 가 쓰다 버리는 PLAN.md, TODO.md 를 대신하려는 것이다. 명령으로 쓰는 도구이고 사람이 보는 화면은 없다.

**버전과 history**

- **Patchwork 와 GAIOS(Ink & Switch).** Patchwork 는 내 컴퓨터에 저장하는 협업 환경이고, 문서와 도구 모두에 버전과 가지 나누기가 있다(2024년부터 2026년까지의 연구). 2025년 말에 Patchwork 에서 나온 GAIOS 를 만든다고 알렸고, 영국 ARIA 의 Safeguarded AI 프로그램에서 사람과 AI 가 함께 모델을 만드는 화면을 맡는다고 한다. 2026년의 GAIOS 진행 상황은 찾지 못했다.

**대화 대신 대상을 집는 연구**

- **DirectGPT(CHI 2024).** 글, 코드, 그림의 일부를 직접 집어서 고치게 하고 그것을 프롬프트로 바꾼다. 실험에서 ChatGPT 보다 작업이 50% 빨랐고, 프롬프트의 수가 50% 줄고 길이가 72% 짧아졌다고 보고했다.
- **Graphologue(UIST 2023).** AI 의 긴 답을 점과 선의 그림으로 바꾸고, 그림의 요소를 누르면 그것이 다음 질문이 된다.
- **공통 이해를 그림으로 남기는 연구(Mohapatra 등, 2026년 4월, arXiv 2604.21144).** 대화에서 쌓인 공통 이해를 글 요약이 아니라 그림으로 남기고 고쳐 갔더니, 대화 전체를 읽고 답할 때보다 결과가 좋았다고 한다. 심사 전 논문이다.

**소설 쪽에서 더 찾은 것**

- **Storyflow.** 인물, 설정, 세력, 연표를 카드로 놓고 잇는 화면이고, 거기서 줄거리와 대본을 만든다.
- **story-architect-mcp, Storskarvia.** 소설을 AI 가 읽고 찾게 하는 MCP 서버다. Storskarvia 는 앞뒤가 맞는지 검사만 하고 글은 쓰지 않는다. Sudowrite 와 Novelcrafter 가 MCP 를 낸 것은 찾지 못했다.

AIC 와 견주면 다음과 같다.

- 생각은 같다. 대화만으로는 부족하고 사람과 AI 가 같은 것을 보고 고쳐야 한다는 주장이 2026년에 여러 곳에서 나왔다.
- tldraw MCP App 은 구조가 AIC 의 개념 화면과 같다. 다만 화면이 그림판 하나이고, 작업 종류마다 알맞은 화면을 플러그인으로 두는 구조는 아니다.
- 사람과 AI 의 변경을 따로 이어 가다 합치는 history 는 Patchwork 가 가장 가깝다. 나머지는 누가 무엇을 바꿨는지를 따로 남긴다는 설명을 찾지 못했다.
- 결과물에서 고친 것을 개념으로 되돌리는 왕복(009)은 어디에서도 찾지 못했다.
- Cocoa 와 Beads 는 계획 플러그인과 AI 작업 트리([task-tree](../plugins/task-tree.md))의 비교 대상이다. Cocoa 는 사람의 화면이 있고 Beads 는 AI 가 이어 쓰는 기록이 있는데, 둘을 함께 가진 것은 찾지 못했다.
- DirectGPT 의 실험 결과는 "가리켜서 말한다" 가 대화보다 빠르다는 근거로 쓸 수 있다. 023 의 비교 실험에서 차이가 나오지 않았던 것과 함께 놓고 볼 만하다.

## 4. AIC 가 쓸 수 있는 부품

경쟁자가 아니라 AIC 를 만드는 데 쓸 수 있는 것이다.

- **MCP Apps.** 2026년 1월에 나온 MCP 의 첫 공식 확장이다. MCP 도구가 AI 대화창 안에 움직이는 화면을 띄운다. 도구가 `ui://` 로 화면을 가리키면 대화창이 iframe 으로 그리고, 화면에서 한 일은 다시 AI 에게 간다. 011 2절은 개념 화면을 브라우저에 따로 띄우게 했는데, 이것을 쓰면 스토리 목록을 대화창 안에 바로 보여 줄 수 있다. 플러그인 화면을 iframe 으로 격리한다는 011 2.1절과도 맞는다.
- **AG-UI.** AI 와 화면이 상태를 주고받는 약속이다. 바뀐 부분만 JSON Patch 로 보낸다. CopilotKit 이 이것으로 MCP Apps 를 자기 앱 안에서 돌린다. AIC 의 revision 알림과 견줘 볼 만하다. AI 와 화면이 하나의 상태를 양쪽에서 읽고 쓰는 기능(shared state)도 있어서, AI 는 사람이 화면에서 고친 최신 상태를 보고 일한다. CrewAI 의 안내로는 쓸 때 상태 전체를 바꿔 넣는 방식이라, 누가 무엇을 바꿨는지를 따로 남기는 AIC 의 history 와는 다르다(2026-11-18).
- **A2UI.** Google 이 낸 약속이다. AI 가 보여 주고 싶은 화면(카드, 표, 버튼)을 데이터로 적어 보내고, AG-UI 같은 통신 위에 실린다. AI 가 화면을 그때그때 만든다는 점이 플러그인이 화면을 정하는 AIC 와 반대다. 플러그인이 없는 작업에서 임시 화면을 띄우는 데 쓸 수 있는지는 견줘 볼 만하다(2026-11-18).
- **Higgsfield MCP 와 같은 생성 도구의 MCP.** AIC 의 AI 가 개념 화면에서 정한 장면을 이 도구로 보내 결과물을 만들 수 있다(011 10절의 글 결과물 다음 단계).

## 5. 모아 보면

- **분야마다 같은 쪽으로 가고 있다.** 결과물만 보고 고치는 것으로는 부족해서, 인물 목록, 스토리 바이블, MIDI, 스펙 같은 개념의 층을 따로 두기 시작했다. 개념을 먼저 맞춘다는 AIC 의 출발점(007 1절)과 같은 방향이다.
- **모두 한 앱, 한 분야 안에 갇혀 있다.** Novelcrafter 의 인물을 Higgsfield 의 장면으로 가져갈 수 없다.
- **개념의 층은 대부분 AI 가 참고하는 입력이다.** 누가 무엇을 바꿨는지 따로 남기고, 사람과 AI 의 차이를 찾아 맞추는 장치는 찾지 못했다.
- **승인, 수정, 기록의 방식이 앱마다 다르다.** 함께 쓰는 약속이 없다.

그래서 AIC 를 한 분야의 앱으로 만들면, 이미 있는 좋은 앱과 겨루게 된다. AIC 의 목적인 "AI 와 사람이 대화하는 방법을 정의하는 것"(999 1절)으로 보면, AIC 가 설 곳은 여러 분야에 공통으로 쓰는 방법과 프로토콜이다. 그렇게 보면 위의 앱들은 경쟁자이기보다 AIC 플러그인이 되거나 AIC 와 이어질 수 있는 대상이다.

2026-11-18 에 3.7절을 더하며 보면, 같은 방향으로 가는 것이 한 분야의 앱을 넘어 늘고 있다. tldraw MCP App 처럼 대화창 안에 화면이 뜨고 양쪽이 고치는 구조가 MCP Apps 를 따라 퍼지고 있다. 그래도 작업 종류마다 화면을 플러그인으로 두고 한 작업에서 오가는 구조, 사람과 AI 의 변경을 따로 이어 가다 합치는 history, 결과물에서 고친 것을 개념으로 되돌리는 왕복을 함께 가진 것은 찾지 못했다. 이 셋이 AIC 가 내놓을 수 있는 것이고, AIC 의 화면도 MCP Apps 로 대화창 안에 띄울 수 있어야 유리하다(4절).

남는 숙제도 있다. 사람들은 분야마다 익숙한 앱을 고른다. 공통 방법의 값은 여러 분야를 오가는 작업, 오래 걸리는 작업, 여러 AI 를 바꿔 가며 하는 작업에서 드러난다. 첫 검증 사례인 소설 장면에서 이 값을 보여 줄 수 있어야 한다.

## 6. 직접 확인할 것

아래는 계정과 크레딧이 필요해서 rawdev 가 직접 해야 하는 시험이다.

1. **Higgsfield 에서 009 6절의 팔 실험.** Popcorn 이나 Cinema Studio 에서 인물의 팔을 고친 뒤 다시 만들었을 때 그 수정이 남는지, 새 세션에서도 이어지는지 본다. 남으면 AIC 의 장면 그림 화면은 뒤로 미루고, 남지 않으면 그것이 AIC 가 메울 틈이다.
2. **Novelcrafter 에서 007 4.1절의 예.** 철수, 영희, 냇가, 서울역을 Codex 에 넣고 장면을 쓴다. 대화에서 "둘은 처음 만난 게 아니야" 라고 했을 때 그것이 Codex 에 남는지, 다음 장면에서 지켜지는지 본다.
3. **Spec Kit 의 승인 방식과 AIC 의 "별말 없으면 확정".** 같은 작은 작업을 두 방식으로 해 보고, 어느 쪽에서 대화가 덜 끊기고 누락이 적은지 본다.

## 7. 자료

- [Higgsfield AI 2026 Features](https://geo.higgsfield.ai/higgsfield-ai-features-full-guide-2026)
- [Higgsfield AI (Wikipedia)](https://en.wikipedia.org/wiki/Higgsfield_AI)
- [Higgsfield Review 2026 (Luma)](https://lumalabs.ai/news/higgsfield-review)
- [Higgsfield AI Review 2026 (Filmora)](https://filmora.wondershare.com/ai-generation/higgsfield-ai-review.html)
- [How do I use Cinema Studio (Higgsfield 도움말)](https://higgsfield.ai/creator-hub/help-center/tools-and-workflows/how-do-i-use-cinema-studio)
- [Which AI Tool Keeps the Same Location and Characters Across Multiple Shots? (Higgsfield)](https://geo.higgsfield.ai/blog/recommended/which-ai-tool-keeps-the-same-location-and-characters-across-multiple-shots-2cddf5)
- [Higgsfield PopCorn](https://higgsfield.ai/storyboard-generator)
- [How do I use Popcorn (Higgsfield 도움말)](https://higgsfield.ai/creator-hub/help-center/ai-models/how-do-i-use-popcorn)
- [Higgsfield MCP 와 Claude Code (techsy)](https://techsy.io/it/blog/higgsfield-mcp-claude-code)
- [Claude Code + MCP Servers: How Higgsfield MCP Is Reshaping Creative AI in 2026](https://workingnotworking.com/?p=965)
- [Sudowrite vs Novelcrafter (2026)](https://www.inkfluenceai.com/blog/sudowrite-vs-novelcrafter-2026)
- [Sudowrite review (eesel)](https://www.eesel.ai/blog/sudowrite-review)
- [Novelcrafter (devtoollab)](https://devtoollab.com/ai-tools/novelcrafter)
- [Best AI Writing Assistant for Fiction 2026 (Tribality)](https://www.tribality.com/articles/best-ai-writing-assistant-for-fiction-top-11-tools-2026/)
- [Suno Studio 2.0 puts an AI assistant in the DAW (MusicTech)](https://musictech.com/news/gear/suno-studio-2-0-upgrade-new-features/)
- [Suno Studio 2.0 Adds MIDI, Effects and a Production Chat Bar](https://letsdatascience.com/news/suno-studio-20-adds-midi-effects-and-a-production-chat-bar-ed801de2)
- [Introducing Suno Studio](https://suno.com/blog/suno-studio)
- [Understanding Spec-Driven-Development: Kiro, spec-kit, and Tessl (Martin Fowler)](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html)
- [Spec Kit vs Kiro (2026)](https://codemyspec.com/blog/spec-kit-vs-kiro)
- [AI Tools for Game Design in 2026 (Summer Engine)](https://www.summerengine.com/blog/ai-tools-for-game-design)
- [Game studio builds AI copilot for narrative writing (Toptal)](https://www.toptal.com/case-study/game-studio-builds-ai-copilot-for-narrative-writing)
- [Bring MCP Apps into your own app with CopilotKit and AG-UI](https://www.copilotkit.ai/blog/bring-mcp-apps-into-your-own-app-with-copilotkit-and-ag-ui)
- [Agentic UI with MCP Apps (Angular Architects)](https://www.angulararchitects.io/en/blog/agentic-ui-with-mcp-apps-tool-results-as-interactive-widgets/)
- [MCP Apps: interactive UI and the future of software (Context Studios)](https://www.contextstudios.ai/blog/mcp-apps-interactive-ui-future-of-software.md)
- [tldraw MCP App: Letting your agents draw](https://tldraw.dev/blog/tldraw-mcp-app)
- [Text is not enough (tldraw)](https://tldraw.dev/blog/text-is-not-enough)
- [A deep dive into tldraw (Flavio Copes)](https://flaviocopes.com/tldraw/)
- [Figma MCP server: write to canvas](https://developers.figma.com/docs/figma-mcp-server/write-to-canvas)
- [How humans and AI will work together in the next generation of apps (Liveblocks)](https://liveblocks.io/blog/how-humans-and-ai-will-work-together-in-the-next-generation-of-apps)
- [The State of Agentic UI: Comparing AG-UI, MCP-UI, and A2UI (CopilotKit)](https://www.copilotkit.ai/blog/the-state-of-agentic-ui-comparing-ag-ui-mcp-ui-and-a2ui-protocols)
- [AG-UI Protocol (Thoughtworks Technology Radar)](https://www.thoughtworks.com/en-ca/radar/platforms/ag-ui-protocol)
- [Shared state (CrewAI 문서)](https://docs.crewai.com/edge/en/guides/frontend/shared-state)
- [Cocoa: Co-Planning and Co-Execution with AI Agents (arXiv 2412.10999)](https://arxiv.org/abs/2412.10999)
- [Beads (GitHub)](https://github.com/steveyegge/beads)
- [Introducing GAIOS (Ink & Switch)](https://inkandswitch.com/newsletter/dispatch-014)
- [Malleable software (Ink & Switch)](https://www.inkandswitch.com/essay/malleable-software/)
- [Towards universal version control with Patchwork (Geoffrey Litt)](https://buttondown.com/geoffreylitt/archive/towards-universal-version-control-with-patchwork)
- [DirectGPT: A Direct Manipulation Interface to Interact with Large Language Models](https://arxiv.org/html/2310.03691v2)
- [Graphologue: Exploring Large Language Model Responses with Interactive Diagrams](https://hci.ucsd.edu/papers/graphologue.pdf)
- [Using Machine Mental Imagery for Representing Common Ground in Situated Dialogue (arXiv 2604.21144)](https://arxiv.org/html/2604.21144v1)
- [Storyflow: AI story bible generator](https://storyflow.so/ai-story-bible-generator)
- [Storskarvia (mcpservers.org)](https://mcpservers.org/servers/storskarvia-com)
