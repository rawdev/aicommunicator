# 외부 연결

외부 연결은 AIC 작업에서 만든 글 결과물을 바깥 도구(그림, 디자인, 영상, 문서, 기록 서비스)로 보내 표현을 만들고, 사람이 그 도구에서 손본 것을 보고로 다시 읽어 개념을 고치게 하는 기능이다. 바깥 도구를 만드는 회사(아래에서 "제조사")는 AIC 안에 코드를 넣지 않고, 자기 MCP 서버에 도구 넷(`aic_describe`, `aic_send`, `aic_update`, `aic_observe`)을 더한다. AIC 쪽에서는 네 주체가 쓴다. 사람은 연결 정의 파일을 고치거나 플러그인 화면의 [연결] 버튼으로 연결을 만들고, 로그인하고, 사람만 고르는 설정을 고르며, 외부 연결 기본 화면에서 보고를 처리한다. AI 는 MCP 도구로 결과물을 보내고, 갱신하고, 관찰하고, 보고를 읽는다. 플러그인은 manifest 에 연결 주소를 밝히고 자기 화면에서 연결과 로그인을 시작한다. 제조사는 도구 넷과 승인 서버를 준비한다.

이 문서는 전체 흐름을 적는다. 로그인(OAuth), API 키와 `secrets.json`, 제조사 메시지 표, 보안 정책은 [외부 연결의 인증과 보안](external-links-auth.md)에 있다. 제조사가 구현할 도구 넷의 입력과 출력 스키마는 공개 문서 [link-tools.md](../plugins/link-tools.md)에 있고, 서비스 회사가 MCP 서버와 승인 서버에 준비할 것은 공개 안내 https://aic.aiakiv.net/connect.md 에 있다.

## 1. 범용 외부 연결 플러그인

1. 외부 연결은 코어 프로세스 안의 `link` 모듈이 맡는다. MCP 공식 TypeScript SDK 의 클라이언트로 제조사의 MCP 서버에 붙는다. 격리 실행기에 넣지 않으며, 제조사의 코드는 AIC 안에서 돌지 않는다.
2. 작업 안에서 외부 연결은 "외부 연결 인스턴스" 하나로 나타난다. 인스턴스의 패키지는 `aic.link`(지금 0.2.0, 데이터 버전 1)이고, 내용에 연결 이름과 사람이 고른 설정(`chosen`)이 있다. 한 작업에 같은 연결의 인스턴스를 여럿 둘 수 있다. AI 는 `add_instance` 에 연결 이름과 `title` 을 주어 더한다.
3. `link` 모듈은 DB 를 모른다. 코어가 넘기는 것은 보낼 꾸러미와 그 인스턴스의 연결(정의와 인증 정보)뿐이고, 모듈은 도구를 부르고 응답을 스키마로 검사해 돌려준다. 저장은 코어가 한다. 다른 인스턴스의 연결, 다른 작업의 데이터, 개념 record 는 모듈에 가지 않는다.
4. AIC 는 스스로 보내거나 주기적으로 조회하지 않는다. AI 가 요청할 때만 제조사를 부른다. 제조사 서버도 AIC 에 먼저 연락하지 않는다.
5. 보고는 AIC 의 글이나 개념을 바꾸지 않는다. AI 가 보고를 읽고 사람과 정한 뒤, 개념 인스턴스로 옮겨 보통의 조작으로 고친다.
6. 특정 서비스를 위한 코드는 코어에 없다. 첫 고객은 AiAkiv 과정 기록 플러그인(`aic.process-log`)이다.

왜: 제조사의 코드를 AIC 안에서 돌리지 않으면 플러그인 격리와 상관없이 바깥 서비스를 붙일 수 있고, 저장을 코어가 하면 외부 호출이 history 의 저장 작업과 섞이지 않는다.

## 2. 연결 정의와 connections.json

1. 연결 정의는 이 컴퓨터의 파일 `data/connections.json` 에만 있다. 코어를 켤 때 `--connections <파일>` 로 바꿀 수 있다. 코어는 부를 때마다 파일을 다시 읽는다. 파일이 없으면 연결이 하나도 없다.
2. 연결 이름은 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 모양이다. 인스턴스 record 와 history 에 남기 때문이다.
3. 칸은 다음과 같다. 모르는 칸이 있으면 파일 전체를 읽지 못한 것으로 거절한다.

   | 칸 | 표준 입출력(`"transport": "stdio"`) | HTTP(`"transport": "http"`) |
   | --- | --- | --- |
   | 붙는 방법 | `command`(꼭), `args`(글 목록, 빼면 빈 목록), `cwd`, `env`(비밀이 아닌 값) | `url`(http 나 https) |
   | 공통 선택 칸 | `title`, `messages`(메시지 표 파일의 상대 경로), `paidCallsPerHour`(0 에서 10000) | 같음 |
   | OAuth 선택 칸 | 없음 | `clientId`(빈칸 없는 ASCII 256자까지), `scope`(빈칸 하나로 나눈 ASCII 낱말, 1024자까지) |

   ```json
   {
     "md-folder": { "transport": "stdio", "command": "node", "args": ["D:/aic/tools/md-server/server.js"], "title": "md 폴더" },
     "aiakiv": { "transport": "http", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "messages/aiakiv.json" }
   }
   ```

4. 연결을 만드는 것은 사람뿐이다. AI, 가져온 history, 가져온 작업은 연결을 만들지 못한다. 예외는 하나다. 플러그인 manifest 가 밝힌 https 주소의 HTTP 연결은, 사람이 호스트의 확인 창에서 [연결] 을 누르면 코어가 파일에 더한다(10절). 표준 입출력 연결은 언제나 사람이 파일을 고쳐서만 만든다.
5. AI 와 화면에는 연결 이름, `title`, 방식만 보인다(`describe_document` 의 연결 목록). 주소, 명령, 인증 정보는 보이지 않는다.
6. **연결의 지문.** 연결 정의(메시지 표 경로와 `paidCallsPerHour` 를 뺀 것)와 인증 정보(OAuth 로 받은 것을 뺀 것)의 sha256 해시다(`connectionBinding`). 설명, 실행 기록, 표현에 남긴다. 사람이 정의나 API 키를 바꾸면 지문이 바뀌고, 그 앞에 만든 표현은 관찰도 갱신도 하지 않는다(`INVALID_STATE`, 이유 `connection_changed`). 정의를 그때대로 되돌리면 다시 된다. 메시지 표를 고치거나 한도를 바꾸거나 토큰을 다시 받아도 지문은 그대로다.
7. 정의가 없는 연결 이름으로 부르면 `TARGET_NOT_FOUND`, 이유 `connection_undefined` 다.

왜: 표준 입출력 연결은 이 컴퓨터에서 명령을 실행하는 것이다. history 나 AI 의 입력이 명령을 정하게 두면 남의 작업을 가져오는 것만으로 명령이 실행될 수 있다. 지문을 두는 까닭은 제조사가 같은 요청을 가려 주는 약속이 인증된 계정 하나 안에서만 통하기 때문이다. 다른 서버나 계정의 같은 외부 id 를 같은 표현으로 오해하지 않게 한다.

## 3. HTTP 와 표준 입출력 연결

1. **HTTP 연결.** MCP 의 HTTP 전송으로 붙는다. 연결 주소의 물음표 뒤(`?project=project-b` 같은 것)는 지우지 않고 그대로 부른다. 연결은 (저장소, 연결)마다 하나씩 붙여 두고 다시 쓴다. 한 연결에 다른 저장소의 토큰이 실리지 않게 하기 위해서다. 인증은 `secrets.json` 의 headers(API 키) 또는 OAuth 로 한다.
2. **표준 입출력 연결.** `command` 와 `args` 로 서버 프로세스를 띄운다. 연결 이름마다 하나다. 저장소마다 프로세스를 띄우면 서버가 기억하는 작업(job)이 갈라지기 때문이다. 인증 값은 `secrets.json` 의 env 로 건넨다. OAuth 는 없다.
3. 한 호출의 시간 한도는 60초다.
4. 연결 거부, 이름 찾기 실패, 명령 없음 같은 연결 실패는 보내지 않은 실패(`not_sent`)다. 시간 한도와 응답 전 끊김은 결과를 모르는 것(`no_response`)이다.
5. 받는 응답 하나는 4MB 까지만 읽는다(자세한 것은 [인증과 보안 5절](external-links-auth.md)).

## 4. 설명 읽기와 read_link

1. `aic_describe` 는 그 도구가 무엇을 받고 무엇을 지원하는지 알린다. AIC 는 자기가 아는 프로토콜 버전을 모두 보내고, 서버가 하나(지금은 `aic-link/0.1`)를 고른다. 설명은 `link_descriptions` 에 쌓이고 번호(`ld1` 같은 것)가 붙는다.
2. 코어가 설명을 읽는 때는 넷이다. 저장한 설명이 없는 채로 첫 보내기나 관찰을 할 때, 저장한 설명의 지문이 지금 연결과 다를 때, AI 가 `read_link(refresh: true)` 를 부를 때(편집 인스턴스에서만, 커서는 쥐지 않는다), `UNSUPPORTED_PROTOCOL` 거절 바로 뒤다. 사람이 플러그인 화면에서 연결을 시작할 때도 읽는다(10절). `add_instance` 에서는 읽지 않는다. 연결이 지금 닿지 않아도 인스턴스를 더할 수 있게 하기 위해서다.
3. `read_link` 는 저장한 설명과 그 번호, 표현 목록, 끝나지 않은 실행 기록, 비용과 유료 호출 횟수, 메시지 표의 상태, 사람이 고르는 설정을 돌려준다. 어느 참여자나 읽는다.
4. **지원 수준.** `aic_describe` 와 `aic_send` 만 있는 서버도 붙는다. 이때 표현은 "보내기만" 으로 표시하고 왕복이 된다고 말하지 않는다.

## 5. 꾸러미와 견주기

1. **꾸러미.** 끝난 생성의 결과물에서 만든다. 형식은 `aic-text/1` 이다. `sections` 는 결과물의 대응 순서대로 키(장면 id), 만들 때의 장면 이름, 그 구간의 글이다. 빠진 장면은 넣지 않는다. 꾸러미는 blob 으로 저장하고 실행 기록이 그 digest 를 가진다.
2. **`bundleId` 와 `basis.id`.** 각각 `b-` 와 `g-` 에 32자리 hex 를 붙인 뜻 없는 번호다. 연결의 지문, 작업 id, 결과물 id(basis 는 생성 id)로 만든 해시라 같은 연결의 같은 결과물은 늘 같은 번호이고, 다른 연결에서는 다른 번호다. 실행을 가르는 것은 `bundleId` 가 아니라 실행마다 새로 만드는 제조사 `requestId`(UUID)다. 같은 글을 두 스타일로 보내면 `bundleId` 는 같고 표현이 둘이 된다.
3. **재료 글.** 생성의 재료 글(참고 메모 포함)은 기본으로 넣지 않는다. AI 가 사람과 이야기해 `include_material: true` 로 줄 때만 `material` 칸이 든다. 메모가 제조사 서버로 나가기 때문이다. 예전에는 넣는 것이 기본이었으나 2026-11-17 에 바꿨다.
4. **`instructions` 와 `options`.** 실행마다 달라지는 것은 꾸러미 밖, 도구 입력에 둔다. 실행 요청은 `instructions` 에만 쓰고, 재료의 참고 메모를 실행 요청으로 옮겨 적지 않는다.
5. **세 가지 견주기.** 갱신 앞에서 AI 는 결과물을 만든 뒤 개념이 바뀌었는지(`read_artifact`), 표현에 적용된 글과 새 결과물의 글이 다른지(`dry_run`, `read_reports`), 마지막 확인 뒤 바깥에서 바뀌었는지(관찰의 버전과 보고)를 따로 본다.

6. 두 번째 견주기는 키마다 "같음, 바뀜, 새것, 확인 필요, 새 결과물에 없음" 가운데 하나다. 구간의 글만 견주고 장면 이름은 견주지 않는다. 키의 적용 기준은 그 키의 결과가 `applied` 인 가장 나중 실행 기록이다. 적용 기준 뒤에 결과를 모르는 시도나 끝나지 않은 실행이 있으면 "확인 필요" 다.

## 6. 보내기와 갱신

1. **누가.** 보내기(`send_artifact`), 갱신(`update_representation`), 관찰(`observe_representation`)은 MCP 로 붙은 AI 참여자만 부른다. 사람이 부르면 `PERMISSION_DENIED` 다. 그 외부 연결 인스턴스가 편집 인스턴스여야 하고(아니면 `INVALID_STATE`, 이유 `not_editing_instance`), 커서를 쥔 대화여야 한다. `send_artifact` 는 인스턴스를 받지 않고 지금 편집 인스턴스로 보낸다.
2. **호출 순서.** 외부 호출을 저장 작업 둘 사이에 둔다.
   - 저장 작업 A: 요청을 검사하고, 꾸러미를 만들어 고정하고, 실행 기록(`transmissions`)을 `requested` 로 남긴다. AI 요청 id, 요청 인자의 해시, 제조사 `requestId`, 제조사에 보낼 요청 전체의 digest 를 함께 남긴다.
   - 외부 호출: transaction 밖에서 A 에서 고정한 요청 그대로 `aic_send` 나 `aic_update` 를 부른다.
   - 저장 작업 B: 응답의 상태, 표현의 외부 id 와 링크, 결과 버전, 조각과 대응, 키마다의 결과를 기록한다.
3. **검사의 차례.** 편집 인스턴스, 버전, 결과물, 형식, 꾸러미 한도, 갱신의 키 규칙을 지난 뒤, 사람이 고르는 설정(`person_option`, `person_option_stale`, 9절), 유료 호출 한도(`paid_call_limit`), 설명 번호(`cost_unconfirmed`, 8절) 차례로 본다. 거절은 실행 기록을 남기지 않는다. 비용 확인을 마지막에 두는 까닭은 사람에게 비용을 확인받은 뒤 다른 까닭으로 거절되지 않게 하기 위해서다.
4. **실행 상태.** 처음은 `requested` 이고 응답의 `status`(`accepted`, `running`, `done`, `partial`, `failed`, `conflict`)로 바뀐다. 보내기 전에 연결이 안 되면 `failed`(`not_sent`), 보낸 뒤 응답이 없거나 `TOOL_FAILURE` 면 `unknown`, 응답이 스키마나 규칙에 어긋나면 `unknown`(`invalid_response`)이다. A 와 B 사이에 코어가 멈춘 것(코어를 켤 때, 그리고 읽을 때 120초가 지난 `requested`)은 `unknown`(`interrupted`)이다. 끝난 상태는 다시 바뀌지 않는다. 바뀔 때마다 `transmission_events` 에 한 줄을 더한다.
5. **한 표현에 진행 중인 실행은 하나다.** 다른 요청의 갱신은 `INVALID_STATE`, 이유 `transmission_in_progress` 다.
6. **같은 요청 id.** 같은 AI 요청 id 로 다시 오면 새 기록을 만들지 않는다. 끝난 기록은 저장한 응답을 그대로 돌려주고, 진행 중이면 지금 기록을 돌려준다. 인자가 다르면 `REQUEST_ID_REUSED`(이유 `request_id_reused`)다. `failed` 를 다시 하려면 새 요청 id 를 쓴다.
7. **결과를 모르는 실행.** 설명이 `idempotentRequests: true` 이고, 첫 시도에서 24시간 안이며, 연결의 지문이 같으면 같은 제조사 `requestId` 로 고정한 요청을 다시 보낸다. 아니면 관찰로 확인하라고 돌려준다. 정확히 한 번 실행을 약속하지 않는다. 첫 보내기의 외부 id 도 모르면, 사람이 도구에서 찾은 표현을 AI 가 `observe_representation` 의 `transmission` 과 `externalId` 로 붙인다.
8. **갱신.** `apply` 를 빼면 "바뀜" 과 "새것" 키를 보낸다. "확인 필요" 는 AI 가 관찰로 확인한 뒤 명시해서 넣는다. `remove` 는 기본값이 없다. 보낼 키가 없으면 `INVALID_INPUT`, 이유 `nothing_to_update` 다. 갱신은 표현을 만든 연결과 지문이 같을 때만 한다.
9. **외부 기준 버전.** `dry_run` 과 `read_reports` 가 돌려주는 `expectedVersion` 을 AI 가 그대로 넣는다. 그 사이 다른 요청이 바깥 변화를 저장했으면 `INVALID_STATE`, 이유 `stale_external_version` 으로 거절한다. 코어가 AI 의 값을 몰래 최신으로 올리지 않는다. 그렇게 하면 AI 가 읽지 않은 사람의 수정이 덮이기 때문이다. 알려진 버전이 없으면 `external_version_unknown` 이다. 제조사가 조건부 쓰기를 지원하지 않으면 AI 가 `unguarded: true` 를 적어야 갱신하고, 실행 기록과 화면에 "확인 없는 갱신" 으로 남는다.
10. **호출 한도와 늦은 결과.** 제조사가 `RATE_LIMITED` 와 `retryAfter` 를 주면 AI 응답에 그대로 담고, 코어가 스스로 기다렸다 다시 보내지 않는다. 늦게 끝난 결과는 원래 실행 기록에 붙고 지금 개념을 바꾸지 않는다.

## 7. 관찰, 보고 읽기와 처리

1. **관찰.** `observe_representation` 은 표현의 지금 상태, 작업(job) 진행, 사람이 손본 것을 받아 저장 작업 하나로 기록한다. 외부 상태를 바꾸지 않으므로 앞 기록이 필요 없다. 표현을 만든 연결과 지문이 같을 때만 한다.
2. **보고는 한 번만 들어온다.** 표현과 제조사 보고 id 로 같은 보고를 알아본다. 같은 id 에 다른 내용이 오면 처음 것을 그대로 두고 새 원문을 "같은 id 로 다른 내용" 목록에 더해 제조사 규칙 위반으로 보인다.
3. **보고의 기준.** 보고의 `basedOn` 버전에서 거슬러 가 기준 실행 기록을 찾는다. 그것이 표현에 마지막으로 적용된 실행이 아니면 "옛 전송본 기준", 어디에도 닿지 않으면 "기준 모름" 이다. 임의로 최신 전송에 붙이지 않는다.
4. **`read_reports`.** 표현마다 이름과 링크, 지원 수준, 마지막 실행 기록, 키마다의 적용 상태, 마지막 관찰, 갱신에 쓸 `expectedVersion`, 대응표(지워진 장면 표시 포함), 처리하지 않은 보고, 처리한 보고의 수를 한 덩이로 돌려준다. 범위는 표현, 인스턴스, 장면 가운데 하나다. 읽기는 옮기기가 아니라서 어느 인스턴스에서나 된다.
5. **`settle_reports`.** 처리는 `applied`(반영함), `deferred`(나중에), `ignored`(반영 안 함) 가운데 하나이고 이유를 꼭 적는다. 처리는 쌓기만 하고 마지막 줄이 지금 처리다. 사람도 외부 연결 기본 화면의 [반영함] [나중에] [반영 안 함] 으로 같은 곳에 남기고, 다음 AI 가 `read_reports` 로 본다. `apply_operation` 의 `reports` 칸에 보고 id 를 적으면 그 revision 의 원인으로 남는다.

왜: 새 세션의 AI 가 `read_reports` 하나로 처리하지 않은 보고를 알게 하고, 이미 처리한 보고를 다시 반영하지 않게 하기 위해서다.

## 8. 결제 필요 알림과 유료 호출 한도

1. **비용 밝히기.** 제조사는 `aic_describe` 의 `costs: { send, update? }` 에 `free`, `paid`, `unknown` 을 적는다. 칸이 없으면 `unknown` 이다. 실행 기록의 첫 사건에 그때의 비용을 남기고 AI 응답과 화면에 "유료 작업" 으로 보인다. AIC 는 금액을 받지 않고 요금에 끼어들지 않는다.
2. **전송 전 확인.** 보내기의 `costs.send` 나 갱신의 `costs.update` 가 `paid` 나 `unknown` 이면, AI 는 사람에게 확인한 뒤 `read_link` 로 읽은 설명 번호를 `description_id` 로 함께 낸다. 번호가 없거나 지금 설명과 다르면 실행 기록 없이 `INVALID_STATE`, 이유 `cost_unconfirmed` 로 끝나고 `details` 에 지금 설명 번호와 비용이 있다. 무료는 번호 없이 간다. 저장한 마지막 설명의 지문이 지금 연결과 다르면 비용을 "확인 전" 으로 보이고(`costs: null`, `costsUnchecked: true`) 다시 읽으라고 한다. 옛 서버의 비용을 지금 것처럼 보이지 않기 위해서다.
3. **유료 호출 한도.** 비용이 `paid` 나 `unknown` 인 보내기와 갱신은 연결의 지문마다 1시간에 20번까지 제조사를 부른다. 연결 정의의 `paidCallsPerHour` 로 바꾸고 0 이면 모두 막는다. 넘으면 실행 기록 없이 `RESOURCE_LIMIT`, 이유 `paid_call_limit` 이고 `details.paidCalls` 에 횟수가 있다. 횟수는 모든 작업의 실행 기록에서 읽으므로 코어를 다시 켜도 같다. 같은 요청의 다시 보내기는 호출 하나로 본다. 다만 한도가 0 이면 결과를 모르는 유료나 모름인 요청의 다시 보내기도 멈추고 관찰로 확인하게 한다.
4. **보이는 것.** `read_link` 와 사람의 화면에 "AIC 가 유료나 모름으로 인식한 호출: 지난 1시간 N번(한도 M번), 전체 T번" 과 "제조사가 밝힌 조건으로 AIC 가 계산한 횟수이며 실제 청구가 아니다" 를 보인다.
5. **결제 필요.** 제조사는 "아무것도 적용하지 않았다" 를 약속하는 오류 `PAYMENT_REQUIRED` 와 `payment: { reason, url? }` 로 알린다(`reason` 은 `payment_method_required`, `credits_exhausted`, `plan_unsupported`). 결제 화면 주소(https 만)는 AI 에게 주지 않고 외부 연결 기본 화면의 [결제 화면 열기] 로만 보인다. AI 에게는 결제가 필요하니 사람이 외부 연결 화면에서 확인해야 한다는 코어의 글만 간다. 실행 기록이 없는 호출(설명 읽기, 관찰)의 거절은 코어가 인스턴스마다 마지막 안내 하나를 프로세스 안에 두어 화면에 싣는다.
6. AI 에게 결제, 가입, 주소 열기 도구는 없고 앞으로도 두지 않는다.

왜: AI 가 사람 모르게 돈이 드는 호출을 되풀이하지 않게 하고, 결제 주소가 AI 를 거쳐 사람에게 권해지는 일을 막기 위해서다.

## 9. 사람이 고르는 연결 설정

1. 제조사는 `aic_describe` 의 `options` 맨 위 `properties` 의 칸에 `x-aic-chosenBy: "person"` 을 붙여 그 칸을 사람만 고르게 할 수 있다. 첫 버전에서 고르는 칸은 `type` 이 `"string"` 이고, `enum` 이 겹치지 않는 선택 키(`^[A-Za-z0-9_-]{1,64}$`)이며, `required` 에 없는 칸이다. 사람에게 보일 이름은 `x-aic-labels` 에 둔다.
2. 고른 값은 외부 연결 인스턴스 내용의 `chosen: { "<칸>": "<선택 키>" }` 에 둔다. 작업(인스턴스)마다이고, 연결의 지문에 들지 않는다. 바꾸면 사람의 변경으로 history 에 남고 AI 의 `read_changes` 에 나온다.
3. 바꾸는 것은 외부 연결 기본 화면의 목록 상자, 또는 플러그인 화면의 `chooseExternalOption`(10절)이다. 호스트 API 는 `POST /api/documents/:doc/link-option` 하나이고, AI 의 접속 구분자로 부르면 `PERMISSION_DENIED`, 이유 `person_only` 다. 값이 지금 설명에 없는 선택 키면 `INVALID_INPUT`, 이유 `person_option_unknown` 이다. "고르지 않음" 은 언제나 된다.
4. 보낼 때 코어가 고른 값을 `options` 에 넣는다. AI 가 낸 `options` 에 그 칸이 있으면 `INVALID_INPUT`, 이유 `person_option` 이다. 고른 값이 지금 설명에서 고를 수 없는 값이 되었으면 조용히 빼지 않고 `INVALID_STATE`, 이유 `person_option_stale` 로 거절한다. 고르지 않은 칸은 보내지 않는다.
5. 모양이 맞지 않는 표시가 붙은 칸도 AI 가 넣으면 `person_option` 으로 거절한다(화면에서 고르지도, 보내지도 않는다). 제조사가 사람만 고르게 하려고 붙인 표시이기 때문이다.
6. AI 는 `read_link` 와 `describe_document` 의 `personOptions` 로 읽기만 한다.
7. 한 작업에 같은 연결의 인스턴스를 둘 두고 각각 다른 값(예: 다른 저장 프로젝트)을 고를 수 있다. AI 는 보낼 곳의 인스턴스로 옮긴 뒤 보낸다(AiAkiv evt_ce150c61dbec4179b30de4f70e352e15, 2026-11-18).

왜: AI 가 프롬프트 인젝션으로 저장 위치 같은 설정을 옮기지 못하게 하기 위해서다. AiAkiv 는 이것으로 저장 프로젝트를 고르게 하고, 고르지 않으면 계정의 Main 프로젝트로 간다.

## 10. 플러그인 화면에서 외부 연결 시작

외부 연결이 필요한 플러그인은 자기 화면에서 연결, 로그인, 사람이 고르는 설정까지 마치게 한다. Process Log 를 더하면 바로 AiAkiv 로그인과 프로젝트 고르기가 있어야 하기 때문이다.

1. **manifest.** `requires.external[]` 의 `kind: "mcp"` 항목에 `connect` 를 둔다.

   ```json
   { "name": "AiAkiv", "kind": "mcp", "account": "free", "install": false,
     "connect": { "connection": "aiakiv", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "link/aiakiv-messages.json" } }
   ```

   `url` 은 https 이고 500자까지다. 이 컴퓨터에서 도는 도구를 붙일 때는 `http://127.0.0.1` 과 `http://localhost` 를 받는다. 이 컴퓨터 안의 통신은 바깥 통신망을 지나지 않고, 공인 인증서를 받을 수 없는 주소이기 때문이다. 인터넷 주소는 https 만 받는다(rawdev 2026-12-05, 그 앞에는 "시험용으로 받는다" 고 적었다). 사용자 정보(`user@`), `#` 뒤, 빈칸, 제어 글자, 역빗금은 받지 않고, 물음표 뒤는 받는다. `messages` 는 플러그인 폴더 안의 `.json` 이다. 검사는 `packages/manifest`(공개 이름 `aicommunicator-plugin-check`)가 하고 코어도 쓰기 전에 다시 본다.
2. **호스트 부름.** 플러그인 화면은 넷을 부른다. `name` 은 `requires.external[].name` 이고, 화면 코드는 주소나 연결 이름을 넘기지 못한다. 코어가 그 화면 인스턴스의 패키지 manifest 를 다시 읽어 정한다.

   | 부름 | 하는 일 |
   | --- | --- |
   | `connectExternal({ name })` | 연결이 없으면 호스트 확인 창을 띄우고 [연결] 이면 `connections.json` 에 더한다. 작업에 그 연결의 활성 인스턴스가 없으면 사람의 변경으로 하나 더하고, 설명을 읽는다. 로그인이 필요하면 승인 창을 연다 |
   | `externalState({ name })` | 바깥을 부르지 않고 지금 상태를 읽는다: `connection`, `storage`, `defined`, `instance`, `approval`(`needed` 나 `none`), `signedIn`, `described`, `choices` |
   | `chooseExternalOption({ name, field })` | 호스트가 자기 목록 창에 값과 이름을 보이고, 사람이 고르면 `link-option` 으로 바꾼다 |
   | `disconnectExternal({ name })` | 호스트가 로그아웃 확인 창을 띄운 뒤 그 작업의 저장소에서 그 연결의 로그인을 지운다([인증과 보안 3절](external-links-auth.md)) |

3. **확인 창.** 호스트가 iframe 밖에 그린다. 플러그인 이름과 만든 곳, 연결 이름, 주소, 로그인이 쓰일 저장소, "이 주소로 작업의 결과물을 보낼 수 있게 됩니다" 를 보인다. 플러그인 화면은 이 창을 그리거나 누를 수 없다. 목록 창도 같은 까닭으로 호스트가 그린다.
4. **연결 정의 쓰기.** 사람이 [연결] 을 누른 요청(`confirmed: true`)에서만 쓴다. 다른 항목은 그대로 두고 임시 파일에 쓴 뒤 바꿔 넣으며, 메시지 표는 먼저 `messages/<연결 이름>.json` 으로 복사한다. 같은 이름과 같은 주소의 연결이 있으면 창 없이 그것을 쓴다.
5. **거절의 이유.** `no_connect`(manifest 에 그 `connect` 가 없음), `connection_name_taken`(같은 이름의 다른 연결이나 다른 내용의 메시지 표), `connections_file_invalid`, `confirm_required`, `messages_unreadable`, `cancelled`, `instance_inactive`, `plugin_blocked`, 설명 읽기의 거절이 있다. 호스트는 겹친 부름에 `external_busy`, 연결 전의 고르기에 `not_connected` 로 답한다.
6. **권한.** 네 부름과 코어 경로(`GET` 과 `POST /api/documents/:doc/external`, 몸의 `action` 은 `connect` 나 `disconnect`)는 사람 참여자의 키로만 된다. AI 의 접속 구분자는 `PERMISSION_DENIED`, 이유 `person_only` 다. MCP 에는 없다. 보기 화면에서는 `externalState` 만 되고 `capabilities().external` 이 `{ connect: false, disconnect: false }` 다. 주 화면은 AI 가 커서를 쥐어도 `{ connect: true, disconnect: true }` 다. 연결과 로그인은 커서와 상관없는 사람의 일이기 때문이다.
7. **알림.** 로그인이 끝나거나 필요해질 때, 설명을 읽었을 때, 사람이 고르는 설정이 바뀌었을 때 코어가 `link` 알림을 보내고, 호스트는 플러그인 화면에 `{ aic: 1, event: "external" }` 을 보낸다. 화면은 `externalState` 를 다시 읽는다. 로그인이 끝나면 코어가 설명을 한 번 더 읽어 고르는 칸이 바로 보이게 한다.
8. **남긴 것.** 있는 연결은 클릭 없이 부른 `connectExternal` 로도 인스턴스를 더하고 설명을 읽는다. 사람의 클릭을 브라우저 수준에서 확인할지는 정하지 않았다. 목록 창을 호스트가 그리는 것과 "로그인은 연결마다, 고르는 설정은 작업마다" 는 Opus 의 제안이고 rawdev 확인 전으로 적혀 있다(032 44.1절 3번, 4번).

## 11. 외부 연결 기본 화면

1. 외부 연결 인스턴스가 편집 인스턴스면 iframe 대신 호스트가 그린다. 개념을 편집하지 않고 보내기와 갱신 버튼이 없다.
2. 머리에 연결과 도구의 이름, 프로토콜, 지원 수준, 비용과 유료 호출 횟수, 로그인 줄("이 로그인은 저장소 <이름> 에만 쓰인다")과 [열기] 또는 [로그아웃], 사람이 고르는 설정의 목록 상자, 결제 안내가 있다.
3. 표현마다 상태, 마지막 확인, 처리하지 않은 보고 수, [열기] 링크를 보이고, 펼치면 대응표, 보고, 실행 기록이 있다. 제조사의 자유 글은 "제조사가 보낸 글(AI 에게는 보이지 않음)" 으로 사람에게만 보인다.
4. 바깥 링크는 http(s) 일 때만 새 창(`noopener noreferrer`)으로 열고, 버튼 옆에 갈 곳의 호스트를 적는다.
5. 화면은 `GET /api/documents/:id/link/:instance` 로 읽고, 보고 처리는 `POST /api/documents/:id/reports/settle` 로 보낸다. 외부 연결 기록이 더해지면 알림(SSE) 종류 `link` 가 간다.
6. **주고받는 동안의 표시(rawdev 2026-12-05).** 코어가 외부 연결로 바깥 도구를 부르는 동안, 사람이 어느 화면을 보고 있든 호스트 화면에 지금 이 컴퓨터가 어느 연결과 주고받고 있는지를 보인다. 이 컴퓨터가 바깥 도구와 무엇인가 소통하고 있다는 것을 사람이 알게 하기 위해서다. 중개기의 표시([relay.md](relay.md) 6절)와 같은 까닭이다. 보낸 뒤에는 이 화면의 실행 기록에도 남는다. 모양은 플러그인 이름과 작은 등 하나다. 주고받는 동안은 녹색 등, 아닐 때는 검은색 등이고, 자세한 내용은 마우스를 올리면 나오는 설명(tooltip)에 보인다(rawdev 2026-12-05). 같은 날 rawdev 가 더 정한 것은 다음과 같다. 위치는 호스트 화면 위쪽의 상태 줄(aic watch 의 눈 아이콘이 있는 줄)이고 연결마다 "이름 ●" 하나를 둔다. 이름은 그 연결을 manifest 에 밝힌 플러그인의 이름이고, 플러그인 없이 사람이 만든 연결은 연결의 `title` 이다. 녹색은 주고받기가 끝난 뒤 10초 동안 유지한 뒤 검은색으로 바꾼다. tooltip 에는 연결 이름과 title, 하는 일(설명 읽기, 보내기, 갱신, 관찰, 로그인, 로그아웃), 누가 시작했는지(AI 또는 사람), 마지막으로 주고받은 때와 결과를 넣고, 주소, 명령, 키, 제조사의 글은 넣지 않는다. [끊기] 는 두지 않고 표시만 한다. 중개기의 띠는 지금대로 둔다. 구현(2026-12-05)에서 정한 것은 다음과 같다. 표시하는 호출은 코어가 연결의 주소나 명령으로 나가는 모든 호출, 곧 도구 넷과 OAuth 의 나가는 요청(승인 서버 찾기, 등록, 토큰 받기와 다시 받기, 철회)이다. 도구 호출 안에서 일어난 OAuth 요청은 그 호출에 포함한다. 이름은 플러그인 이름, 연결의 title, 연결 이름 순서로 고른다. 보이는 연결은 지금 연 작업의 화면들이 manifest 로 밝힌 연결과, 이 창이 열린 뒤 주고받은 연결이다. 작업을 열지 않은 처음 화면에서는 aic watch 표시처럼 숨는다. 등을 누르면 그 연결의 외부 연결 화면을 보기로 연다. 코어는 알림 종류 `link-activity` 를 사람의 화면에만 보내고(작업에 묶인 호출은 그 작업의 화면, 묶이지 않은 호출은 열린 모든 사람 화면) AI 에게는 보내지 않는다. 알림에는 연결 이름과 title, 플러그인 이름, 하는 일, 시작한 쪽, 결과, 때만 있다. 기존 `link` 알림은 그대로다. `aic check-link` 는 따로 도는 프로그램이라 이 표시에 나오지 않는다.

## 12. 제조사 점검 도구

1. `aic check-link <연결 이름>`(저장소 안에서는 `npm run check:link -- <연결 이름>`)이 서버에 붙어 [link-tools.md 11절](../plugins/link-tools.md)의 항목을 차례로 보고 단계마다 결과를 적는다. `--yes` 가 없으면 `tools/list`, `aic_describe`, 사람이 고르는 설정의 모양만 보고, `--yes` 면 시험용 꾸러미를 실제로 보내고 갱신하므로 시험용 계정을 쓴다.
2. OAuth 연결은 코어가 받아 둔 기본 저장소의 토큰으로 붙고 점검 도구는 승인을 받지 않는다. 사람이 먼저 코어의 화면에서 로그인한다. 제조사의 글은 터미널에 찍되 제어 글자와 알려진 비밀값은 지운다.

## 13. 코드 위치

`packages/core/src/link/` 의 `links.ts`(보내기, 갱신, 관찰, 보고, 비용), `connections.ts`(연결 정의와 인증 정보), `client.ts`(MCP 연결), `bundle.ts`(꾸러미), `person.ts`(사람이 고르는 설정), `external.ts`(플러그인 화면에서 시작), `vendor-check.ts` 와 `check.ts`(점검 도구). 공개 스키마는 `packages/link-protocol`, 화면은 `packages/host-ui/src/host.js` 다.

## 14. 결정 기록

- [032 4절에서 7절](../history/032_common_protocol_detail_design.md): 범용 외부 연결 플러그인, 연결 정의, 호출 순서, 기록, 꾸러미, 보고.
- [032 19절에서 21절](../history/032_common_protocol_detail_design.md): 연결의 지문, 갱신, 기본 화면.
- [032 31절](../history/032_common_protocol_detail_design.md): 결제, 비용, 메시지 표, 점검 도구, OAuth, 정책. [032 32절](../history/032_common_protocol_detail_design.md): 사람이 고르는 설정.
- [032 44절](../history/032_common_protocol_detail_design.md): 플러그인 화면에서 시작. [032 46절](../history/032_common_protocol_detail_design.md): 저장소마다의 로그인.
- [999 4.2절](../history/999_decisions.md), [link-tools.md](../plugins/link-tools.md), [공통 플러그인 프로토콜 초안](../plugins/common-protocol-draft.md), [AiAkiv 과정 기록 설계](../plugins/aiakiv-process-log.md).

## 15. 바깥 도구를 쓰는 플러그인의 구성

rawdev 2026-12-02 에 Figma 와 Unity 를 예로 정리한 것이다. 플러그인을 바깥에 열지 않고도 바깥 도구를 쓰는 플러그인을 만들 수 있다는 것과, 그때 무엇을 따로 만들어야 하는지를 적는다.

1. **코어가 바깥을 부르는 범위.** 코어의 `link` 모듈은 MCP 클라이언트라서 일반 웹 API(예: Figma REST API)는 부르지 못한다. 부르는 도구는 `aic_describe`, `aic_send`, `aic_update`, `aic_observe` 넷뿐이다. 사람이 만든 연결(2절 4번)로만, AI 가 요청할 때만(1절 4번) 부르고, 보내는 것은 그 인스턴스의 결과물뿐이다. 바깥으로 나가는 문은 이것 하나이고 플러그인이 아니라 코어에 있다. 그래서 플러그인 격리([plugin-system.md](plugin-system.md) 4절과 6.1절)와 부딪히지 않는다. process-log 가 AiAkiv 로 보내는 것도 이 문이다.
2. **만드는 것은 둘이다.** 바깥 도구를 쓰는 플러그인은 (가) 격리 안에서 도는 AIC 플러그인(화면과 논리, manifest 의 `requires.external`)과 (나) 그 도구와 AIC 사이를 잇는 MCP 서버(아래에서 "wrapper")로 나뉜다. wrapper 는 플러그인 묶음에 들어가지 않는 따로 도는 프로그램이고, 네 도구를 갖추어 받은 결과물을 바깥 도구에 넣고 사람이 고친 것을 보고로 돌려준다. 규격은 [link-tools.md](../plugins/link-tools.md) 와 공개 안내 https://aic.aiakiv.net/connect.md 에 있다. 이미 MCP 서버가 있는 도구를 AIC 로 가져오는 순서는 AI 가 읽고 따르는 공개 안내 https://aic.aiakiv.net/wrapper.md 에 있다(aic-registry 의 `web/wrapper.md`, 2026-12-05 에 씀). 바깥 도구를 만드는 회사가 자기 MCP 서버에 네 도구를 더하면 그 서버가 wrapper 다.
3. **인터넷 서비스(예: Figma).** wrapper 를 https 로 올려 두면 manifest 의 `connect` 와 화면의 [Connect] 로 사람이 붙이고, 로그인은 OAuth 로 코어가 한다(10절). wrapper 를 사람의 컴퓨터에서 돌리면 4번과 같다. wrapper 가 Figma 에 무엇을 써 넣을 수 있는지는 Figma 가 여는 API 에 달려 있다. 화면 요소를 만드는 일에 Figma 앱 안에서 도는 Figma 쪽 플러그인이 필요한지는 확인하지 않았고, 만들 때 먼저 확인한다.
4. **이 컴퓨터의 프로그램(예: Unity).** wrapper 는 사람의 컴퓨터에서 돌고, 붙이는 방법은 둘이다. wrapper 가 이 컴퓨터의 주소(`http://127.0.0.1`)에서 HTTP 로 받으면 manifest 의 `connect` 와 화면의 [Connect] 로 붙인다(10절 1번). 이때 wrapper 는 사람이 직접 켜고 AIC 는 실행하지 않는다. 키가 있으면 `secrets.json` 의 `headers` 에 둔다. 표준 입출력 연결은 명령을 실행하는 연결이라 플러그인의 [Connect] 로는 만들지 못하고 사람이 `connections.json` 에 명령과 프로젝트 경로를 적으며(2절 4번), 키는 `secrets.json` 의 `env` 에 둔다. 플러그인이 명령을 정하지 못하게 한 것은, 악의적인 플러그인 제작자가 사람이 원하지 않는 프로그램을 실행하게 하는 일을 막기 위해서다(rawdev 2026-12-05). 넣는 방법은 둘이다. 파일로 넣기는 wrapper 가 Unity 프로젝트의 `Assets` 아래에 결과물 파일(WAV, PNG, 대사 JSON 같은 것)을 쓰고 Unity 가 스스로 불러오게 하며, 관찰은 그 파일을 다시 읽어 보고로 돌려준다. Unity 쪽에 설치할 것이 없어 가장 가볍다. 에디터 조작은 장면에 물체를 놓거나 설정을 바꾸는 일이고, Unity 프로젝트 안에 wrapper 와 이야기할 C# 에디터 확장이 더 필요하다. Unity 가 바깥 프로그램의 에디터 조작에 공식 방법을 주는지는 확인하지 않았다.
5. **연결 없이 쓰는 방법.** 사람이 쓰는 AI 에 그 도구의 MCP 서버가 이미 붙어 있으면, AI 가 AIC 에서 결과물을 읽거나(`read_concept`, `save_output`) 받아 그 도구로 직접 넣을 수 있다. AIC 쪽 연결이 필요 없다. 다만 바깥에서 사람이 고친 것을 보고로 읽어 개념을 고치는 일(7절)은 외부 연결에만 있다.
6. **바깥 데이터를 읽어 보이는 일(예: DB 내용 확인).** 지금은 AI 가 자기 도구로 읽어 조작으로 record 에 넣는다. 플러그인은 보여 주기만 하고 결과가 record 에 남으므로 같은 입력에 같은 결과라는 조건(plugin-system.md 4절)도 지켜진다. 사람이 화면에서 바로 읽고 결과가 AI 를 거치지 않아야 하는 경우는 중개기로 정했다([relay.md](relay.md), 1단계 구현).
7. **공지.** 플러그인이 바깥에 닿지 못하는 것은 일부러 한 것이고 열 계획이 없다는 것, 격리를 푼 고친 AIC 의 위험은 그것을 쓰는 사람이 진다는 것을 등록 사이트의 `/create.md` 4단계 9번과 `/about` 에 공지한다(aic-registry 3995c27, [registry.md](registry.md) 10절).
