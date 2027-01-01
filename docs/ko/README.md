# AIC 문서

[English](../en/README.md)

설계 문서는 한국어로 먼저 쓰고 같은 파일 이름으로 [영어](../en/README.md)로 옮깁니다. 두 언어가 다르면 한국어
파일을 따릅니다.

## 사용 안내

- [AIC 사용 방법](guide/usage_guide.md): 실제로 쓰면서 알게 된 좋은 사용 순서를 작업 종류별로 모은 글입니다.
- [여러 작업을 함께 하기](guide/several-works.md): AIC 하나로 대화창과 브라우저 탭마다 다른 작업을 하는 방법입니다.
- [여러 AI 대화가 한 작업에서 토론하기](guide/ai-discussion.md): 토론을 시작하고, 도는 동안 의견을 더하고, 질문함에 답하고, 막힐 때 할 일을 적은 안내입니다. 글만 쓰지 않고 함께 만들게 하는 방법도 있습니다.
- 설치와 `aic` 명령 전체는 [packages/cli/README.md](../../packages/cli/README.md)(영어)에 있습니다.

## 기능별 설계

기능이 지금 어떻게 움직이는지 적은 문서입니다. 처음이라면 전체 그림부터 읽습니다.

- [전체 그림](design/overview.md): 개념 화면, 작업, 플러그인 인스턴스, 참여자, 코어, 호스트 화면, MCP, 저장소가
  어떻게 이어지는지.
- [저장소](design/storage.md): SQLite, PostgreSQL, MySQL, SQL Server, 저장소 고르기, 캐시, 내보내기와 가져오기.
- [기록과 합치기](design/history-and-merge.md): record, revision, 공통 history 와 overlay, 부딪힘과 되돌리기.
- [메모와 결과물과 파일](design/memos-and-files.md): 메모함, 결과물과 공유, 작업의 파일, 출력 파일.
- [인스턴스와 옮기기](design/instances-and-switching.md): 플러그인 인스턴스, 옮기기, 보기 탭, 화면 그룹과 보관.
- [커서](design/cursor.md): 한 번에 한쪽만 고치게 하는 규칙과 여러 AI 대화.
- [호스트 화면](design/host-screen.md): 화면의 구성, 기다림 상자, 언어, 팁.
- [AI 도구](design/ai-tools.md): AI 가 쓰는 MCP 도구, 작업 시작, 깨우기.
- [번갈아 쓰기](design/turn-taking.md): 사람이 시작한 토론에서 여러 AI 대화가 차례로 쓰는 방법과 AI 토론 플러그인.
- [AI 앱의 새 대화 열기](design/new-chat.md): 토론에 참가할 대화가 모자랄 때 Claude 나 ChatGPT 의 새 대화를 여는 방법.
- [토론에 전하는 말](design/discussion-context.md): 사람의 처음 말과 앞 토론의 결론을 AIC 가 다음 토론에 전하는 방법.
- [맡은 일과 저장한 팀](design/discussion-teams.md): 토론의 역할마다 맡은 일을 적고, 팀으로 저장해 다시 쓰는 방법.
- [AI 공동 작업](design/joint-work.md): 여러 AI 대화가 파일이나 AIC 화면을 번갈아 만들고 확인하는 방법.
- [토론의 백그라운드 참가자](design/background-members.md)에서 Claude Code와 Codex가 창 없이 토론에 참여하는 방법과 현재 제한을 설명합니다.
- [백그라운드 AI 권한](design/background-permissions.md)에서 토론과 AI Agents가 함께 쓰는 역할별 권한 검사를 설명합니다.
- [받는 대화](design/chat-receiver.md): 사람이 화면에서 보낸 것을 어느 AI 대화가 받는지와, AI 가 스스로 작업에 등록하는 방법.
- [다른 AI 앱 깨우기](design/waking-other-apps.md): Grok Build 와 Antigravity 를 붙이려는 사람을 위한 조사 결과와 할 일(아직 만들지 않음).
- [질문함](design/questions.md): AI 와 사람이 질문과 답을 남기는 곳.
- [외부 연결](design/external-links.md)과 [외부 연결의 인증과 보안](design/external-links-auth.md): 다른
  서비스로 보내고 고치고 관찰하기, OAuth 와 API 키.
- [플러그인 구조](design/plugin-system.md): manifest, 논리가 도는 곳, 화면의 격리, 설명서.
- [설치와 aic 명령](design/install-and-cli.md): 설치 패키지, 코어 시작, 새 버전과 내린 플러그인 알림.
- [휴대폰 앱의 연결](design/phone-link.md): 휴대폰 앱이 집 안에서 이 컴퓨터의 AIC 에 연결하는 방법(앱은 아직 공개하지 않음).
- [플러그인 등록 사이트](design/registry.md): 올리기, 버전, 내리기 절차.

## 플러그인

- [플러그인 설계 목록](plugins/README.md): 공식 플러그인마다의 설계와 외부 연결 규격
  [link-tools.md](plugins/link-tools.md).
- 플러그인을 만드는 지침은 [플러그인 만들기 안내](guide/plugin-guide.md)입니다. 영어 원본은
  [packages/cli/plugin-guide.md](../../packages/cli/plugin-guide.md) 이고 `aic plugin guide` 가 보입니다. 시작 틀은
  `aic plugin new` 가 만듭니다.

## 설계 논의 기록

- [논의 기록 목록](history/README.md): 001 부터 038 까지 번호 붙은 논의와 [999 확정 기록](history/999_decisions.md).
- 실험 기록과 리뷰 보고서는 [records](../../records/) 에 쓴 그대로 있습니다(한국어만).
