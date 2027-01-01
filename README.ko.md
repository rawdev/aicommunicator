# AiCommunicator (AIC)

[English](README.md) | [사이트](https://aic.aiakiv.net) | [설치](https://aic.aiakiv.net/install) | [플러그인](https://aic.aiakiv.net) | [설계](https://aic.aiakiv.net/design) | [커뮤니티](https://github.com/rawdev/aicommunicator/discussions) | [npm](https://www.npmjs.com/package/aicommunicator)

**AI 와 같은 화면을 보며 일합니다.**

AIC(aicommunicator)는 작업을 브라우저의 화면에 보여 줍니다. 나와 AI 가 그 화면을 함께 읽고 고치므로, 같은 것을
두고 이야기하게 됩니다. AI 대화 앱(Claude Code, Claude Desktop, Codex, Gemini CLI)으로 일하는 사람을 위한
도구이고, 내 컴퓨터에서 돕니다.

아래 과정을 보여 주는 짧은 애니메이션은 [aic.aiakiv.net/about](https://aic.aiakiv.net/about) 에 있습니다(영어).
AIC 의 설계를 한 장으로 모은 페이지는 [aic.aiakiv.net/design](https://aic.aiakiv.net/design) 에 있고, 마인드맵과 순서도를
키워 볼 수 있습니다(영어).

## 왜 쓰나

1. **글만으로는 서로 다르게 알아듣기 쉽습니다.** 대화창에서만 AI 와 일하면 작업은 글로만 있습니다. 같은 말을
   듣고도 나와 AI 가 서로 다른 것을 떠올릴 수 있습니다.
2. **AI 가 작업을 함께 보는 화면에 올립니다.** AIC 에서는 AI 가 작업을 브라우저의 화면에 올립니다. 이 화면을
   **개념 화면**이라고 부릅니다. 이야기는 사실과 장면의 목록으로, 계획은 작업 트리로, 디자인은 실제 HTML
   화면으로, 소리는 층과 곡선으로 나타납니다. 이제 나와 AI 가 같은 것을 봅니다.
3. **뜻하는 부분을 가리킵니다.** 화면의 한 부분(장면, 가지, 그림의 일부)을 골라 "이건 더 짧게" 처럼 몇 마디와
   함께 보냅니다. AI 는 내 말과 내가 고른 정확한 부분을 함께 받습니다.
4. **AI 는 그 부분만 고칩니다.** 다른 부분은 그대로 둡니다. 내가 화면을 직접 고쳐도 AI 가 바뀐 것을 읽습니다.
5. **정한 것은 화면에 남습니다.** 대화에서 정한 것은 화면으로 옮기고, 화면에 없는 것은 아직 정하지 않은
   것입니다. 새 대화를 열어도 AI 가 화면을 읽고 이어서 일합니다.
6. **결과물은 화면에서 만듭니다.** 글, 발표 자료, 그림, 파일은 원할 때 화면에서 만듭니다. 그래서 무언가를
   만들기 전에 나와 AI 가 같은 것을 생각하는지 확인할 수 있습니다.

누가 고치든 같은 작업입니다. AIC 는 변경 기록을 쌓고, 나와 AI 의 변경을 합치며, 둘이 같은 것을 고쳤으면
충돌로 보여 줍니다.

AIC 하나로 여러 작업을 함께 할 수 있습니다. 변경 기록은 작업마다 따로 저장되어 섞이지 않으므로, AI 대화창마다,
브라우저 탭마다 다른 작업을 해도 됩니다. 방법은
[여러 작업을 함께 하기](docs/ko/guide/several-works.md)에 있습니다.

AI 는 작업하다 궁금한 것을 AIC 화면에 질문으로 남길 수 있습니다. 답이 없으면 어떻게 할지도 함께 적으므로, 편할 때
[질문] 에서 읽고 답하면 됩니다.

## 무엇을 할 수 있나

화면의 종류 하나하나가 플러그인입니다. 한 작업이 이야기 목록과 마인드맵처럼 여러 화면을 쓰고 그 사이를 오갈
수 있습니다. AIC 에는 다음 공식 플러그인이 함께 들어 있습니다.

| 플러그인 | 화면 |
| --- | --- |
| 이야기 목록(`aic.story`) | 이야기의 사실과 장면. AI 가 이것으로 장면마다 글의 초안을 씁니다. 소설, 대본, 연재물에 씁니다. |
| 작업 트리(`aic.plan`) | 목표를 하위 목표와 할 일의 트리로 나눕니다. AI 는 내 취향이 필요한 가지에서만 묻습니다. |
| 트리(`aic.tree`) | 이름을 트리로 나누고 메모를 스티커로 붙입니다. 생각을 가볍게 나눌 때 씁니다. |
| 마인드맵(`aic.mindmap`) | 가운데 주제와 양쪽의 가지. 생각의 흐름을 한눈에 봅니다. SVG 로 저장합니다. |
| HTML 디자인(`aic.html-design`) | 웹 화면 견본 둘 가운데 하나를 골라, 요소나 영역을 가리키며 고칩니다. HTML 파일 하나로 저장합니다. |
| HTML 발표 자료(`aic.html-slides`) | 함께 고치는 여러 쪽의 HTML 발표 자료. 브라우저에서 발표할 HTML 파일 하나로 저장합니다. |
| SVG 그림(`aic.svg`) | 아이콘 같은 작은 SVG 그림 하나. 이야기하면서 부분을 가리킵니다. SVG 로 저장합니다. |
| 애니메이션(`aic.animation`) | 작은 SVG 그림의 움직임. 키프레임과 시간 막대로 만듭니다. 움직이는 SVG 나 HTML 파일로 저장합니다. |
| PNG 그림(`aic.png`) | PNG 그림 하나. 부분을 골라 떼어 내고, 옮기고, 색을 바꿉니다. 원래 픽셀은 그대로 남습니다. PNG 로 저장합니다. |
| 효과음(`aic.sfx`) | 점프나 동전 소리 같은 게임과 앱의 짧은 효과음. 높이와 크기 곡선을 가진 파형을 겹쳐 만듭니다. 소리마다 WAV 파일로 저장합니다. |
| 코드 보기(`aic.code-viewer`) | SQL 저장 프로시저, C++, C#, Java, Python, 셸 스크립트 같은 코드를 이름 붙인 조각으로 둡니다. 줄 번호, 문법 색, 찾기, 복사가 됩니다. |
| 과정 기록(`aic.process-log`) | 일하면서 정한 것과 그 이유를 적고 정리 글로 만듭니다. 외부 연결로 정리 글을 AiAkiv 에 저장할 수 있습니다. |
| 순서도(`aic.flowchart`) | 일이나 프로그램의 흐름을 상자와 화살표로 그립니다. 상자는 알아서 놓입니다. Mermaid 순서도 글을 읽고 씁니다. SVG 나 PNG 로 저장합니다. |
| 동영상(`aic.video`) | 사람이 가리키고 AI 가 편집하는 동영상 편집. 여러 줄의 클립, 키프레임, 효과, 장면 전환, 제목과 자막을 장면마다 미리 봅니다. AI 가 영상을 볼 수 있게 화면이 정지 장면을 떠서 올립니다. |
| Markdown(`aic.markdown`) | 표, 색을 입힌 코드, Mermaid 그림, 수식이 든 Markdown 문서를 한 쪽의 글처럼 그려 보입니다. 제목, 문단, 표의 칸, 코드 줄, 그림 안의 상자를 골라 AI 에게 고칠 것을 말합니다. .md 파일이나 HTML 파일 하나로 저장합니다. |
| 로그(`aic.log`) | 저장된 로그 파일이나 AI 가 끝에 더하는 줄. AI 가 첫 줄들을 읽고 형식을 정하므로 줄마다 시각과 수준이 보이고 오류가 눈에 띕니다. |
| 노트(`aic.note`) | 글, 제목, 수식, 표, 차트, 그림이 든 한 쪽의 노트. AI 가 쓰고 선생님처럼 첨삭하며, 첨삭마다 받아들이거나 버립니다. 펜으로 그리면 내 그림과 AI 의 그림이 두 층으로 남고 층마다 보이거나 숨깁니다. 휴대폰에서 볼 노트라고 말하면 AI 가 휴대폰 너비로 만듭니다. HTML 쪽 하나나 PNG 로 저장합니다. |
| 카메라(`aic.camera`) | AIC 화면을 휴대폰에서 열어 찍은 사진. 한 장이나 여러 장을 골라 AI 에게 보내면 AI 가 다른 화면에서 씁니다. 예를 들어 노트의 그림으로 넣습니다. |
| AI Agents(`aic.agent`) | AI가 설계한 절차를 검토하고 실행합니다. 역할마다 백그라운드 AI, 기존 대화창, 새 대화창을 쓸 수 있습니다. 책상에 진행 상태와 요약이 보입니다. 책상을 골라 결과를 보거나 AI에게 변경을 요청합니다. |
| AI 토론(`aic.discussion`) | AI 대화 둘에서 다섯이 한 주제를 번갈아 토론합니다. 사람은 결론, 정한 것, 남은 것을 정리한 요약을 읽고 의견을 남깁니다. AI 대화 하나를 요약할 때도 씁니다. 코드, 문서, AIC 화면을 함께 만들 수도 있습니다. 한 AI가 만들면 다른 AI가 확인합니다. HTML 파일 하나나 과정 기록의 메모로 저장합니다. |

마인드맵, 트리, 작업 트리, 순서도는 그림을 펴고 접고 확대하는 과정을 녹화해 움직이는 SVG 로 저장할 수도
있습니다. 다른 플러그인은 [플러그인 사이트](https://aic.aiakiv.net)에 있습니다. 누구나 플러그인을 만들어 내
컴퓨터에서 쓰거나 그 사이트에 올릴 수 있습니다.

## 영상

AIC 를 쓰는 모습을 담은 짧은 영상입니다. 한 편이 1분쯤이고 영어로 되어 있습니다. 새 편은
[aic.aiakiv.net/about](https://aic.aiakiv.net/about) 에 더해집니다.

| | |
| --- | --- |
| [![1편: 생각에서 코드까지](https://i.ytimg.com/vi/HDueCgpCDrY/mqdefault.jpg)](https://www.youtube.com/watch?v=HDueCgpCDrY)<br>[1편: 생각에서 코드까지 (From an idea to code on one shared screen)](https://www.youtube.com/watch?v=HDueCgpCDrY) | [![2편: 마인드맵에서 만화까지](https://i.ytimg.com/vi/4P3Gat7cyNk/mqdefault.jpg)](https://www.youtube.com/watch?v=4P3Gat7cyNk)<br>[2편: 마인드맵에서 만화까지 (From a mind map to a cartoon)](https://www.youtube.com/watch?v=4P3Gat7cyNk) |
| [![3편: 계획 잡고 실행하기](https://i.ytimg.com/vi/U8DaIM5IJTM/mqdefault.jpg)](https://www.youtube.com/watch?v=U8DaIM5IJTM)<br>[3편: 계획 잡고 실행하기 (Plan it, then run it)](https://www.youtube.com/watch?v=U8DaIM5IJTM) | [![4편: 코드에서 순서도로](https://i.ytimg.com/vi/zX19A3Kw9HI/mqdefault.jpg)](https://www.youtube.com/watch?v=zX19A3Kw9HI)<br>[4편: 코드에서 순서도로 (From code to a flowchart)](https://www.youtube.com/watch?v=zX19A3Kw9HI) |
| [![5편: 가리켜서 페이지 디자인하기](https://i.ytimg.com/vi/_vxTCLhgCYw/mqdefault.jpg)](https://www.youtube.com/watch?v=_vxTCLhgCYw)<br>[5편: 가리켜서 페이지 디자인하기 (Design a page by pointing)](https://www.youtube.com/watch?v=_vxTCLhgCYw) | [![6편: 발표 자료 함께 만들기](https://i.ytimg.com/vi/99LcfAa-yjg/mqdefault.jpg)](https://www.youtube.com/watch?v=99LcfAa-yjg)<br>[6편: 발표 자료 함께 만들기 (Make a slide deck together)](https://www.youtube.com/watch?v=99LcfAa-yjg) |
| [![7편: 소설 함께 쓰기](https://i.ytimg.com/vi/h-4G7WRne9s/mqdefault.jpg)](https://www.youtube.com/watch?v=h-4G7WRne9s)<br>[7편: 소설 함께 쓰기 (Write a story together)](https://www.youtube.com/watch?v=h-4G7WRne9s) | [![8편: 가리켜서 영상 편집하기](https://i.ytimg.com/vi/jc2XTSZ1hi4/mqdefault.jpg)](https://www.youtube.com/watch?v=jc2XTSZ1hi4)<br>[8편: 가리켜서 영상 편집하기 (Edit a video by pointing)](https://www.youtube.com/watch?v=jc2XTSZ1hi4) |
| [![9편: 숫자 함께 읽기](https://i.ytimg.com/vi/a9VYjlKCRg4/mqdefault.jpg)](https://www.youtube.com/watch?v=a9VYjlKCRg4)<br>[9편: 숫자 함께 읽기 (Read the numbers together)](https://www.youtube.com/watch?v=a9VYjlKCRg4) | [![10편: 작업 폴더 정하기](https://i.ytimg.com/vi/p6wK_-vcMcs/mqdefault.jpg)](https://www.youtube.com/watch?v=p6wK_-vcMcs)<br>[10편: 작업 폴더 정하기 (Set the work folder)](https://www.youtube.com/watch?v=p6wK_-vcMcs) |
| [![11편: 작업을 저장할 곳 고르기](https://i.ytimg.com/vi/_IAPry0ATpI/mqdefault.jpg)](https://www.youtube.com/watch?v=_IAPry0ATpI)<br>[11편: 작업을 저장할 곳 고르기 (Choose where your works are saved)](https://www.youtube.com/watch?v=_IAPry0ATpI) | [![12편: 내 플러그인 만들기](https://i.ytimg.com/vi/plZCfgRVu64/mqdefault.jpg)](https://www.youtube.com/watch?v=plZCfgRVu64)<br>[12편: 내 플러그인 만들기 (Make your own plugin)](https://www.youtube.com/watch?v=plZCfgRVu64) |
| [![13편: AiAkiv 에 로그인으로 연결하기](https://i.ytimg.com/vi/1oEcpSMlR-s/mqdefault.jpg)](https://www.youtube.com/watch?v=1oEcpSMlR-s)<br>[13편: AiAkiv 에 로그인으로 연결하기 (Connect AiAkiv with a login)](https://www.youtube.com/watch?v=1oEcpSMlR-s) | [![14편: 외부 툴 연결 만들기](https://i.ytimg.com/vi/4YNlNFtns7Q/mqdefault.jpg)](https://www.youtube.com/watch?v=4YNlNFtns7Q)<br>[14편: 외부 툴 연결 만들기 (Make a wrapper for your tool)](https://www.youtube.com/watch?v=4YNlNFtns7Q) |

## 언제 맞나

이럴 때 잘 맞습니다.

- 이야기, 계획, 마인드맵, 발표 자료, 웹 화면 디자인, 아이콘, 그림처럼 작업 하나를 AI 와 여러 번 주고받으며
  다듬을 때.
- 말로 설명하는 대신 "이 장면", "이 가지", "그림의 이 부분" 처럼 가리키고 싶을 때.
- 작업이 대화의 글로만 있어서 오해가 자꾸 생길 때.
- 정한 것을 한곳에 모아 두고 나중의 대화에서도 읽게 하고 싶을 때.

한 번 묻고 짧은 답을 받으면 되는 일, 프로그램을 짜는 일(코드 보기는 코드 조각을 두고 보여 주지만 AIC 는
코딩 도구가 아닙니다), 컴퓨터에 프로그램을 설치할 수 없는 경우에는 맞지 않습니다.

## 어디서 돌고 무엇에 닿나

- AIC 는 내 컴퓨터에서 돕니다. 화면은 기본으로 브라우저의 http://127.0.0.1:4320 에서 열리고, AI 는 같은 주소의
  MCP 서버 `aic` 에 붙습니다.
- 기본으로는 내 컴퓨터만 연결할 수 있습니다. 휴대폰에서 화면을 열려면 위쪽 줄의 휴대폰 버튼을 누르고
  [휴대폰 접속 허용] 을 켠 뒤 QR 코드를 찍습니다. 터미널에서는 `aic lan on` 과 `aic lan off` 로 켜고 끕니다.
  `192.168.x.x` 주소를 쓰는 집 안의 네트워크에서 됩니다. 연결이 암호화되지 않으므로 믿을 수 있는 네트워크에서만
  켭니다. AIC 를 끄고 다시 켜면 꺼져 있습니다.
- 작업은 기본으로 내 컴퓨터의 파일 하나(`aic.sqlite`)에 저장됩니다. 자동 백업은 없으니 중요할 때는 화면에서
  사본을 저장하세요. 작업 하나를 파일로 내보내 다른 사람에게 줄 수도 있습니다. 원하면 PostgreSQL, MySQL,
  SQL Server 에 저장할 수도 있습니다.
- AI 대화 앱은 평소처럼 자기 AI 서비스와 이야기합니다. AI 가 AIC 에서 읽은 것은 그 대화의 일부가 됩니다.
- 화면에서 무언가를 보내면 AIC 가 쉬고 있는 Claude Code 대화(2.1.327 이상)를 스스로 깨웁니다. Claude Code 가 그
  대화에 주는 받은 편지함을 씁니다. 끄려면 `AIC_WAKE=watch` 를 넣습니다. 동작하는 방법과 아직 확인하지 않은
  것은 [packages/cli/README.md](packages/cli/README.md)(영어)에 있습니다.
- 플러그인의 논리는 파일, 네트워크, 타이머가 없는 격리된 실행기에서 돌고, 플러그인의 화면은 바깥에 연결할 수
  없는 틀 안에서 돕니다. 그래서 사이트에서 받은 플러그인은 내 컴퓨터의 파일을 읽거나 작업을 바깥으로 보내지
  못합니다. 이 보호는 최신 Chrome 이나 Edge 에서 가장 강합니다. 다른 브라우저에서는 연결하는 방법 몇 가지가 아직
  열려 있을 수 있습니다.
- 이 격리는 일부러 한 것이고 앞으로도 그대로 둡니다. 사이트의 플러그인은 이 격리 안에서 돌도록 만듭니다.
  격리를 풀도록 고친 AIC 는 이 보호를 잃고, 그 위험은 그것을 쓰는 사람의 몫입니다.
- 작업의 결과물을 받는 바깥 도구(예: AiAkiv)를 연결할 수 있습니다. 연결은 내가 직접 만들고, AI 는 나와 함께
  일할 때만 보냅니다.
- 사이트는 신고를 받은 플러그인 등을 일시 중지하거나 내릴 수 있고, 내가 설치한 것이 내려지면 AIC 가
  알려 줍니다.

## 설치

Node.js 22.13 이상이 필요합니다.

```bash
npm i -g aicommunicator
aic setup claude-desktop   # 또는 claude-code, codex, gemini-cli
```

AI 대화 앱을 다시 켜고 AI 에게 "AIC 로 발표 자료를 만들자" 처럼 말하면 AI 가 브라우저에 화면을 엽니다. 화면
주소에는 접속 구분자가 붙으므로 `http://127.0.0.1:4320` 만 열면 작업이 보이지 않습니다. 화면이 열리지 않거나 접속 구분자가
없다고 나오면 터미널에서 `aic open` 을 실행합니다. 접속 구분자가 붙은 주소로 화면이 열립니다. 데이터
폴더는 Windows 에서 `%USERPROFILE%\.aic`(예전에 설치해 `%LOCALAPPDATA%\aic` 가 이미 있으면 그 폴더), macOS 와
Linux 에서 `~/.aic` 입니다.

AI 에게 설치를 맡길 수도 있습니다. 이 줄을 AI 에게 주세요.

```text
Read https://aic.aiakiv.net/install.md and install AIC on this computer.
```

`aic` 명령 전체를 담은 사용자 안내는 [packages/cli/README.md](packages/cli/README.md)(영어)에 있습니다.
업데이트는 [aic.aiakiv.net/update.md](https://aic.aiakiv.net/update.md) 를 봅니다.

## AI 에게 물어보기

AIC 가 내 일에 맞는지 모르겠다면 이 줄을 AI 에게 주세요. AI 가 AIC 가 무엇인지 읽고 맞는지 알려 줍니다.

```text
Read https://aic.aiakiv.net/about.md and tell me what AIC is and whether it fits what I am doing.
```

이 README 를 읽는 AI 는 [aic.aiakiv.net/about.md](https://aic.aiakiv.net/about.md) 를 읽으면 됩니다. 같은
내용이 글로 정리되어 있고, 주요 MCP 도구와 다음에 읽을 곳도 있습니다.

## 어떻게 만들어졌나

- **코어**(`packages/core`): 이 컴퓨터에서 도는 서버입니다. 작업마다 변경 기록을 쌓고, 사람과 AI 의 변경을
  합치고, 플러그인의 논리를 격리된 곳에서 돌리고, AI 가 부르는 MCP 도구를 냅니다.
- **호스트 화면**(`packages/host-ui`): 브라우저 화면입니다. 플러그인 화면, 메모함, 결과물, 기록을 보여 주고
  한 작업 안의 여러 화면을 오가게 합니다.
- **플러그인**(`packages/plugin-*`): 하나하나가 자기 record, 조작, 화면, AI 안내문을 가진 개념 화면입니다.
- **AI** 는 `aic` MCP 서버로 붙습니다. 화면을 읽고 조작을 보내고 내가 가리킨 것에 답합니다. 커서가 한 번에
  한쪽만 고치게 합니다.
- **외부 연결**: 플러그인은 결과를 다른 서비스로 보낼 수 있습니다. 그 서비스가 MCP 도구 넷을 구현하면 되고,
  규격은 [link-tools.md](docs/ko/plugins/link-tools.md) 에 있습니다.

기능별 설계는 [docs/ko/design](docs/ko/design/overview.md) 에 있습니다. 같은 설계를 한 장으로 모은 페이지는 https://aic.aiakiv.net/design 에 있습니다(영어, 마인드맵과 순서도를 키워 볼 수 있고 파일은 [design/aic-design.html](design/aic-design.html) 입니다).

## 소스에서 돌리기

```bash
npm ci
npm start        # 소스로 코어를 켭니다(포트 4320)
npm test         # 플러그인을 빌드한 뒤 모든 시험을 돌립니다
npm run typecheck
```

`npm run build` 는 `packages/cli/dist` 에 설치 패키지를 만듭니다.

## 플러그인 만들기

플러그인은 사람과 AI 가 함께 보는 화면입니다. 내용은 AI 가 만들고, 플러그인은 그것을 보여 주며 사람이 일부를 골라
AI 에게 보내게 합니다. 그래서 물은 것에 답만 하는 도구(데이터베이스, 검색, 데이터 API)에는 플러그인이 필요 없습니다.
그 도구의 MCP 서버를 AI 앱에 붙이면 AI 가 직접 조회하고, 답을 읽고 판단한 뒤, 사람이 볼 것을 표와 차트
(`aic.table`) 같은 화면에 올립니다. 바깥 도구를 위한 플러그인은 그 도구가 스스로 무언가를 고르거나 바꾸고(사람이 그
도구 안에서 일하거나 도구가 스스로 정하는 경우) AI 가 그 선택을 알아야 할 때만 만듭니다. 그런 플러그인은 중개기로
도구와 주고받습니다(플러그인 만들기 안내 1.3절).

AI 에게 만들어 달라고 할 수 있습니다.

```text
Read https://aic.aiakiv.net/create.md and make an AIC plugin by following it. What I want: [원하는 것을 적으세요].
```

직접 만들려면 `aic plugin new` 로 시작 틀을 만들고 [플러그인 만들기 안내](docs/ko/guide/plugin-guide.md)를
읽습니다. `aic plugin guide` 는 같은 글의 영어 원본([packages/cli/plugin-guide.md](packages/cli/plugin-guide.md))을
보입니다. manifest, 코어에서 도는 논리, 화면, AI 안내문, 시험, 사이트 [aic.aiakiv.net](https://aic.aiakiv.net) 에
올리기까지 다룹니다. `packages/plugin-*` 의 공식 플러그인이 완성된 예이고, 플러그인마다의 설계는
[docs/ko/plugins](docs/ko/plugins/README.md) 에 있습니다.

## 저장소의 구성

| 경로 | 무엇이 있나 |
| --- | --- |
| `packages/` | 코어, 호스트 화면, `aic` 명령, 플러그인 SDK 와 manifest 검사, 외부 연결 규격, 공식 플러그인 |
| `tests/` | 규칙, 처음부터 끝까지, 저장소, 브라우저 시험 |
| `docs/ko/`, `docs/en/` | 같은 파일 이름의 한국어와 영어 문서. `guide/` 는 사용자용, `design/` 은 기능별 지금 설계, `plugins/` 는 플러그인마다의 설계, `history/` 는 번호 붙은 설계 논의와 결정 기록 `999_decisions.md` |
| `records/` | 실험 기록과 리뷰 보고서. 쓴 그대로 둡니다(한국어만) |
| `proto/` | 처음 만든 버릴 화면 시제품 |
| `scripts/` | 개발 도우미 |

설계 문서는 한국어로 먼저 씁니다. 두 언어가 다르면 한국어 파일을 따릅니다.

## 커뮤니티

질문, 아이디어, 만든 것은 [GitHub Discussions](https://github.com/rawdev/aicommunicator/discussions) 에 올려 주세요(영어). 플러그인을 만들었다면
Show and tell 범주에 [플러그인 사이트](https://aic.aiakiv.net)의 그 플러그인 주소와 함께 올리면 됩니다.

## 후원

AIC 는 무료입니다. 도움이 되었다면 [GitHub Sponsors](https://github.com/sponsors/rawdev) 에서 개발자를 후원할 수 있습니다.

## 기여와 보안

[CONTRIBUTING.ko.md](CONTRIBUTING.ko.md) 를 봅니다. 보안 문제는 공개 이슈로 올리지 말고
[SECURITY.ko.md](SECURITY.ko.md) 대로 알려 주세요.

## 라이선스

코드는 [MIT License](LICENSE) 입니다. 패키지마다 `LICENSE` 파일이 있습니다. 문서와 예제는
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ko) 입니다. 다른 사람이 만든 플러그인은 자기
manifest 에 라이선스를 밝힙니다.
