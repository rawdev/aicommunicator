# 코드 보기 플러그인 설계 (aic.code-viewer)

SQL 저장 프로시저, C++, 그 밖의 여러 언어의 코드를 이름 붙은 조각(snippet)으로 담아 사람과 AI 가 같은 화면에서 읽는 플러그인이다. 줄 번호, 문법 색, 찾기, 줄 바꿈, 원문 복사가 있다. 코드는 실행하지 않는 글로만 다룬다.

## 1. 어디서 왔고 rawdev 가 정한 것 (2026-12-01)

- rawdev 가 다른 PC 에서 만든 플러그인(raon.code-viewer 0.1.0, T-SQL 과 C++ 와 일반 글만)을 `packages/plugin-code-viewer` 로 가져왔다("이름을 plugin-code-viewer 으로 정리하고 새 세션에서 띄워봐").
- 다른 언어에도 쓰게 한다(rawdev "C++, mssql 관련 코드 처리가 되어 있어. 다른 코드에도 적용할 수 있도록 해줘"). 그래서 0.2.0 에서 언어를 정해진 셋으로 막지 않는다(3절).
- id 는 `aic.code-viewer` 이고 공식 플러그인으로 설치 패키지에 들어간다(rawdev "내 것, aic.code-viewer"). 가져올 때는 `raon.code-viewer` 였다. 함께 정한 규칙: rawdev 가 만드는 플러그인은 `aic.yyyy`, 다른 사용자가 더하는 플러그인은 `xxx.yyyy` 다.
- 설치 패키지 빌드(`packages/cli/build.mjs`)와 저장소 코어는 id 와 상관없이 `packages/plugin-*` 를 모두 담고 올린다. 그래서 `packages/cli/src/cli.test.ts`, `scripts/measure-switch.mjs`, `README.md`, aic-registry 의 about.md 표에도 더했다(aic.sfx 의 95a806b, fea38cf 와 같은 방법).

## 2. 모양

다른 공식 플러그인과 같은 모양이다.

- `src/logic.ts`: 논리. 가져온 `logic.js` 를 그대로 옮겨 타입을 붙이고 3절의 언어 처리를 더했다. `build.mjs` 가 `dist/logic.js` 하나로 묶는다(`dist/` 는 저장소에 넣지 않는다).
- `ui/index.html`: 화면. 논리와 나눠 쓰는 글이 없어 `build.mjs` 가 손대지 않는다.
- `src/logic.test.ts`: 실제 코어 엔진에 올려 조작, 거절, 읽기, 다시 쌓기(rebuild)를 본다.
- `src/lang.test.ts`: 화면 글의 영어와 한국어 사전, 화면과 논리의 언어 이름 표가 같은지, 언어마다 색을 입혀도 글이 바뀌지 않는지, 닫히지 않은 주석과 긴 글이 빨리 끝나는지 본다.

## 3. record 와 조작

record 는 `snippet` 하나이고 id 앞 글자는 `code`(code1, code2 ...)다. 내용은 `{ title, language, source }` 다.

- `title`: 한 줄, 120자 이하.
- `source`: 원문 그대로(줄 끝 포함). 200,000자, 10,000줄 이하. 넘으면 나눠 담으라고 거절한다.
- `language`: 짧은 언어 이름. 소문자, 숫자, `+ # . _ -` 로 30자 이하면 받는다. 화면이 아는 이름이면 색을 입히고, 모르는 이름(예 `haskell`)은 그대로 두고 일반 글로 보인다. 흔한 다른 이름은 저장할 때 바꾼다: `mssql`, `t-sql`, `postgresql` 은 `sql`, `c++` 는 `cpp`, `c#` 는 `csharp`, `js` 는 `javascript`, `py` 는 `python` 들. 이 표(`ALIASES`)는 논리와 화면에 같은 글로 있고 `lang.test.ts` 가 같은지 본다.
- `snippet.add` 에 `language` 가 없거나 비어 있으면 `title` 끝의 확장자로 짐작하고(`report.py` 는 `python`), 모르면 `text` 다. `snippet.update` 는 준 칸만 바꾸고 빠진 칸은 지금 값을 지킨다.
- 0.1.0 의 값(`sql`, `cpp`, `text`)은 그대로 맞는 값이라 dataVersion 은 1 그대로다.

색을 입히는 언어: sql(T-SQL, MS SQL, MySQL, PostgreSQL 를 한 문법으로), cpp, c, csharp, java, kotlin, swift, javascript, typescript, go, rust, php, python, ruby, lua, shell, powershell, json, yaml, xml, html, css, markdown.

## 4. AI 읽기

- 범위 없는 `read_concept` 는 목록만 준다: `(code1) dbo.usp_login [sql]`. 글 전체를 매번 보내지 않으려는 것이다.
- 조각 id 를 범위로 주면 그 조각의 글 전체를 `--- source ---` 와 `--- end source ---` 사이에 준다.
- 그림 읽기와 출력은 없다(`prepareGeneration` 은 UNSUPPORTED_CAPABILITY).
- record 에 base64 는 없다(plugin-guide 3.8절). 글만 담는다.

## 5. 화면

- 위에 조각 고르기, [복사], [편집], [코드 추가]. 편집 버튼은 이 화면이 지금 고치는 화면이고 `capabilities().edit` 가 false 가 아닐 때만 보인다. AI 가 커서를 쥐고 있으면 호스트가 읽기만 하는 화면으로 띄우므로 숨는다.
- 찾기 칸, 앞뒤 결과 이동, 언어 이름, 줄 바꿈 상자. 찾기는 줄 단위로 대소문자를 가리지 않는다.
- 색은 언어마다 [종류, 정규식] 규칙의 목록이고 한 위치에서 앞의 규칙이 먼저다. 낱말 규칙은 예약어면 `kw` 가 된다. 종류는 `com`(주석), `str`(글자열), `kw`, `num`, `pre`(전처리, 변수, 주석문 같은 표시) 다섯이다.
- 편집 창의 언어 칸은 목록(datalist)에서 고르거나 직접 쓴다. 새 조각을 쓸 때 이름에 확장자를 치면 언어 칸이 채워지고, 사람이 언어 칸을 직접 고치면 더는 바꾸지 않는다. 언어 칸을 비우면 논리가 짐작한다.
- 화면 글은 영어가 원문이고 `capabilities().language` 가 `ko` 면 한국어 사전을 쓴다.
- 사람이 고른 줄을 AI 에게 보내는 기능(`shareSelection`)은 아직 없다.

## 6. 확인한 것 (2026-12-01)

- 플러그인 시험 10개 통과, `aic plugin pack` 통과(경고 없음, 파일 7개).
- 임시 코어(포트 4623, 임시 데이터 폴더)에 설치하고 SQL 프로시저, C++ 함수, Python, YAML, Haskell(모르는 언어) 조각을 넣어 headless Edge 로 보았다. 다섯 조각 모두 그려지고, 찾기와 줄 바꿈이 되고, 커서를 가져온 뒤 `scripts/Clean.ps1` 을 쓰면 언어가 `powershell` 로 채워져 저장된다. 화면의 콘솔 오류는 없다.
- Claude 앱의 내장 브라우저는 sandbox iframe 을 막아 플러그인 화면을 띄우지 못한다(다른 플러그인과 같다).

## 7. 남은 것

- 고른 줄을 AI 에게 보내기(`shareSelection`, `setPick`).
- 큰 파일을 작업의 파일로 받아 조각으로 담기.

## 8. 데이터 옮기기 (2026-12-07, 코어의 데이터 넘기기 둘째 묶음)

코드 보기는 목록을 내보내고 목록을 받는다. 받을 때는 `snippet.add` 와 `snippet.update` 를 plan 처럼 차례로 불러 쓴다. 그래서 언어 이름 맞추기, 확장자로 언어 짐작하기, 한도(3절)가 조작으로 만든 것과 같다. aiGuide 에도 이 내용을 한 문장으로 더했다.

- **내보내는 것.** 목록의 차례로 조각마다 `id`, `title`, `language`, `source` 다. `source` 는 저장한 그대로(줄 끝, 탭, 줄 끝의 빈칸, 앞뒤의 빈 줄까지)다. 범위는 전체와 `records`(조각 id)다. 이 화면에는 사람이 줄을 고르는 기능이 없어서, 선택(`selection`)을 주면 조각 id 를 주라고 거절한다. 빠지는 것이 없어 `notIncluded` 는 비어 있다. 조각이 없으면 내보낼 것이 없다고 거절한다.
- **받는 것.** `title`(꼭 있어야 함), `language`, `source`(꼭 있어야 함)를 가진 목록이다. 넣는 방법은 `append`(목록 끝) 하나다. `language` 가 없으면 `title` 의 확장자로 짐작한다. 한도를 넘은 항목은 `snippet.add` 의 거절 글 앞에 "Item <항목 id>:" 를 붙여 들이기 전체를 거절한다.
- **다시 들이기.** 같은 원본 화면에서 다시 들이면 앞서 만든 조각의 바뀐 칸만 `snippet.update` 로 고친다. `title` 은 앞뒤 빈칸을 뺀 글로, `language` 는 맞춘 이름으로, `source` 는 바이트 그대로 견준다. 데이터에 없는 칸(AI 가 `drop` 으로 뺀 `language` 같은 것)은 그대로 둔다.
- **확인.** `src/exchange.test.ts`(4개): 선언과 aiGuide, 내보내기와 범위(빈 화면과 선택의 거절), 다른 코드 보기로 넘길 때 CRLF, 탭, 줄 끝 빈칸, 앞뒤 빈 줄이 든 글이 한 바이트도 바뀌지 않는 것과 다시 들이기(논리가 CR 을 지우면 실패한다), 다른 화면의 목록을 `map` 으로 받기, `source` 가 없을 때 코어의 거절, 10,001줄 항목의 거절, 언어 짐작.
