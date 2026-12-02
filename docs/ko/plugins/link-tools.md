# AIC 외부 연결 도구 넷 (aic-link/0.1) 공개 문서 초안

- 작성일: 2026-11-08
- 작성: Claude(Opus 5.5)
- 읽는 사람: 자기 MCP 서버에 AIC 지원을 더하려는 외부 도구 제조사, 그리고 첫 본보기 서버를 만드는 rawdev.
- 바탕: [공통 플러그인 프로토콜 초안](common-protocol-draft.md)의 "검토 반영" 절과 6절, AIC 쪽 세부 설계는 [032](../history/032_common_protocol_detail_design.md).
- 상태: 실험 버전이다. 안정 버전은 AIC 의 적합성 시험 뒤에 약속한다(999 4.2절). 이 문서는 나중에 영어로도 낸다.
- 리뷰 반영(2026-11-08): Fable 의 리뷰 11번에서 18번과 Sol 의 리뷰 7번, 공개 문서 지적을 반영했다(032 17절).
- G 단계 반영(2026-11-17): 결제 거절 `PAYMENT_REQUIRED`, 설명의 `costs`, 제조사의 글과 미리 등록한 메시지(`messageId`, 메시지 표)를 더했다(032 31절). 프로토콜 버전은 바깥 구현이 없는 초안이라 `aic-link/0.1` 그대로다. 다만 이 변경과 아래 보안 리뷰 반영은 앞 스키마에 맞던 서버가 그대로 맞는다고 약속하지 않는다. 식별자 모양을 좁혔고, 오류 코드 목록을 엄격하게 검사하던 서버는 새 오류 코드를 읽지 못한다. 첫 바깥 배포의 기준을 밝힌 뒤로는 허용하던 입력이나 출력을 좁힐 때 버전을 올린다(032 31.1절).
- 보안 리뷰 반영(2026-11-17): 식별자 칸(외부 id, `version`, `job`, 조각 id, 보고 id, `basedOn`, `after`, 형식 이름, 고른 버전)에 모양(보이는 ASCII 1자에서 128자, 빈칸 없음)을 정했다(3.4절 `identifier`). 보고의 `keys` 는 그 표현에 보낸 적이 있는 키여야 한다(3.5절). 메시지 표의 `{이름}` 앞뒤 글자와 값의 규칙을 좁혔다(7.2절).
- 정책 반영(2026-11-17): `bundleId` 와 `basis.id` 는 연결마다 다른 뜻 없는 번호다(3.1절). AIC 는 응답 하나를 4MB 까지만 읽는다(2절 11번). `costs` 는 전송 전 확인에 쓰이고, 유료나 모름인 호출에는 AIC 의 한도가 있다(4절, 032 31.10절).
- Astra 후속 리뷰 반영(2026-11-18): 같은 요청을 두 번 적용하지 않는다는 약속에 비용도 들어간다(2절 6번). 선택 키 모양의 `const` 와 `default` 도 감싸지 않는다(4절). 한도가 0 이면 다시 보내기도 멈춘다(4절, 032 31.12절).
- Astra 리뷰 반영(2026-11-17): OAuth 의 `issuer` 와 `iss` 는 글자가 정확히 같아야 하고, AIC 가 붙을 수 있는 OAuth 조건을 적었다(2절 9번). `options` 의 선택 키 모양 `enum` 값은 감싸지 않는다(4절). 비용의 뜻(4절, 7.3절), 메시지 표의 배포 규칙과 `integer` 범위(7.2절), 3.5절의 `remove`, 10절의 본보기를 고쳤다. 점검 도구는 `limits` 안의 시험용 꾸러미를 보내고, `required` 와 `enum` 의 차례를 보지 않으며, 같은 요청을 진행 중과 끝난 뒤로 나눠 본다(11절, 032 31.9절).
- 사람이 고르는 설정 반영(2026-11-18): `options` 의 맨 위 칸에 `x-aic-chosenBy: "person"` 을 붙이면 그 값은 사람만 AIC 의 화면에서 고르고 AIC 가 보낼 때 넣는다(4절). 점검 도구에 그 모양과 그 칸을 넣은 보내기를 보는 단계를 더했다(11절, 032 32절).

## 1. 무엇인가

AIC 는 사람과 AI 가 같은 개념 화면을 보며 작업하게 하는 도구다. AI 가 개념에서 글 결과물을 만들면, 그 결과물을 외부 도구(그림, 디자인, 영상, 문서 도구)로 보내 표현을 만들고, 사람이 그 도구에서 손본 것을 다시 읽어 개념을 고친다.

제조사는 AIC 를 위한 코드를 AIC 안에 넣지 않는다. 자기 MCP 서버에 아래 도구 넷을 더하면 된다.

| 도구 | 하는 일 | 꼭 있어야 하나 |
| --- | --- | --- |
| `aic_describe` | 이 도구가 꾸러미를 어떻게 받아들이고 무엇을 지원하는지 알린다 | 예 |
| `aic_send` | 꾸러미로 새 표현을 만든다 | 예 |
| `aic_update` | 이미 만든 표현에 새 꾸러미를 적용한다 | 아니오 |
| `aic_observe` | 표현의 지금 상태, 작업 진행, 사람이 손본 것을 돌려준다 | 아니오 |

`aic_describe` 와 `aic_send` 만 있는 서버도 참여할 수 있다. 이때 AIC 는 그 표현을 "보내기만" 으로 표시하고, 왕복이 된다고 말하지 않는다.

## 2. 기본 규칙

1. **AI 가 부를 때만 움직인다.** AIC 는 스스로 보내거나 주기적으로 조회하지 않는다. 사람과 이야기하는 AI 가 AIC 에 요청할 때만 AIC 가 이 도구를 부른다. 제조사 서버는 AIC 로 먼저 연락하지 않는다.
2. **표현의 변화는 AIC 의 글을 바꾸지 않는다.** `aic_observe` 가 돌려준 보고는 AI 가 읽고 판단한다. AI 는 AIC 의 개념을 고친 뒤 글을 다시 만들어 `aic_update` 로 보낸다.
3. **결과는 구조화된 결과로, 오류도 같은 스키마로.** 모든 도구는 MCP 의 `outputSchema` 를 선언하고, 결과를 `structuredContent` 에 담는다. 출력 스키마는 성공 모양과 오류 모양(7절) 두 갈래 가운데 정확히 하나에 맞는 `oneOf` 다. 오류는 `isError: true` 와 함께 오류 모양을 `structuredContent` 에 담는다. 이렇게 하는 까닭은 MCP 공식 TypeScript SDK 의 클라이언트가 `isError` 와 상관없이 `structuredContent` 를 `outputSchema` 로 검사하고, 맞지 않으면 응답을 버리기 때문이다. 오류 모양이 스키마에 없으면 SDK 로 만든 클라이언트는 그 오류를 받지 못한다. 사람이 읽을 요약을 `content` 의 글로 함께 주면 좋다.
4. **이름.** 도구 이름은 위 넷 그대로 쓴다. 한 서버에 둘 이상의 AIC 연결 대상이 있으면 서버를 나눈다. 도구 이름에 접두를 더하지 않는다.
5. **버전 고르기.** AIC 는 `aic_describe` 의 `protocols` 에 자기가 아는 버전을 모두 보낸다. 서버는 그 가운데 자기도 아는 가장 높은 것을 `protocol` 로 돌려준다. 겹치는 것이 없으면 `UNSUPPORTED_PROTOCOL` 이다. 그 뒤 AIC 의 모든 요청은 고른 버전을 `protocol` 에 담는다. 버전마다 입력 스키마의 `protocol` 은 그 버전 글자 하나다. 서버가 고른 버전을 더 지원하지 않게 되면 `UNSUPPORTED_PROTOCOL` 을 돌려주고, AIC 는 설명을 다시 읽어 버전을 다시 고른다. 모르는 꾸러미 형식은 `UNSUPPORTED_FORMAT` 으로 거절한다. 모르는 칸을 조용히 버리고 성공시키지 않는다.
6. **같은 요청.** `aic_send` 와 `aic_update` 는 `requestId` 를 받는다.
   - 같은 `requestId` 에 같은 내용이 다시 오면 처음 결과를 돌려주고 두 번 적용하지 않는 것이 좋다. 두 번 적용하지 않는다는 것에는 비용도 들어간다. 다시 온 요청으로 크레딧을 다시 빼거나 요금을 다시 매기지 않는다. AIC 는 같은 요청의 다시 보내기를 호출 하나로 본다. 처음 요청이 아직 진행 중이면 같은 `job` 으로 진행 상태를 돌려준다.
   - 이것을 지키면 `aic_describe` 의 `support.idempotentRequests` 를 `true` 로 한다. 이때 서버는 받은 `requestId` 를 서버 재시작을 넘어 적어도 24시간 기억해야 한다. 기억하는 범위는 인증된 계정 하나다. AIC 는 첫 시도에서 24시간 안에만 같은 `requestId` 로 다시 보낸다.
   - 지키지 못하면 `false` 로 한다. AIC 는 응답을 잃었을 때 다시 보내지 않고 `aic_observe` 로 확인한다.
   - 같은 `requestId` 에 다른 내용이 오면 `INVALID_REQUEST` 로 거절한다. `idempotentRequests` 가 `false` 인 서버도 그 `requestId` 를 기억하고 있으면 그렇게 한다.
7. **버전 표지.** 표현의 외부 상태는 `version` 이라는 글자 하나로 나타낸다. AIC 는 이 글자가 같은지만 본다. 순서나 뜻을 해석하지 않는다. 사람이든 도구든 표현을 바꾸면 `version` 이 바뀌어야 한다.
   - `version` 과 외부 id, `job`, 보고 id 는 식별자 모양이다. 눈에 보이는 ASCII(0x21 에서 0x7E) 1자에서 128자이고 빈칸이 없다(3.4절 `identifier`). AIC 는 이 값을 AI 에게 그대로 주므로 문장이나 여러 줄 글을 넣으면 어긋난 응답이 된다.
8. **외부 조각 id.** 표현 안의 조각(그림 한 장, 프레임 하나, 파일 하나)은 바뀌지 않는 `id` 를 가진다. 이름, 파일 이름, 화면 위치를 id 로 쓰지 않는다. 사람이 이름을 바꾸거나 순서를 옮겨도 같은 조각은 같은 `id` 다.
   - 조각 id 도 식별자 모양(보이는 ASCII 1자에서 128자, 빈칸 없음)이다. 사람이 읽는 이름은 `label` 에 둔다. `label` 은 AIC 가 "바깥 글" 로 감싸 AI 에게 준다.
9. **인증.** 서버가 이미 쓰는 인증(대개 MCP 의 OAuth)을 그대로 쓴다. AIC 는 연결마다 따로 인증 정보를 둔다.
   - AIC 는 MCP 인증 규격의 OAuth 가운데 일부 구성만 지원한다. 아래 조건에 맞는 구성에만 붙는다. 규격이 허용하는 구성이라도 이 조건에 맞지 않으면 AIC 는 승인을 받지 못한다.
   - 서버가 401 로 인증을 요구하면 AIC 는 연결 주소의 resource metadata(RFC 9728)가 가리킨 승인 서버에서 승인을 받는다. resource metadata 가 없으면 승인을 받지 않는다. 연결 주소의 호스트를 승인 서버로 짐작하지 않는다. `authorization_servers` 에 승인 서버가 여럿이면 첫 번째만 쓴다.
   - 승인 서버는 MCP 서버와 다른 호스트여도 된다. 승인 서버의 주소와 끝점은 https 여야 하고, `code_challenge_methods_supported` 에 `S256` 이 있어야 한다. metadata(RFC 8414)의 `issuer` 는 `authorization_servers` 에 적은 승인 서버 식별자와 글자가 정확히 같아야 한다(RFC 8414 3.3절). 끝의 `/` 나 대소문자만 달라도 받지 않는다. 돌아올 때 `iss`(RFC 9207)를 실으면 그것도 그 식별자와 글자가 정확히 같아야 한다(RFC 9207 2.4절).
   - 401 의 `resource_metadata` 는 연결 주소와 같은 origin 이어야 하고, 승인 서버 metadata 의 끝점(`authorization_endpoint`, `token_endpoint`, `registration_endpoint` 같은 `*_endpoint`)은 모두 `issuer` 와 같은 origin 이어야 한다. 그래서 승인 화면이나 토큰 끝점을 `issuer` 와 다른 호스트에 두는 승인 서버에는 붙지 못한다. 연결 주소가 사용자 컴퓨터(loopback)가 아니면, 연결 주소와 다른 origin 의 승인 서버는 사용자 컴퓨터나 사설망(10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10)을 가리키지 못한다. AIC 는 이 주소들의 다른 곳으로 돌려보내는 응답(3xx)을 따라가지 않는다.
   - AIC 는 401 에만 승인을 받는다. 서버가 403 과 `insufficient_scope` 로 권한을 더 요구해도 권한을 더 청하는 승인을 다시 받지 않고, 그 호출은 실패한다. 필요한 권한은 처음 청하는 scope(아래 차례)에 모두 담기게 한다.
   - AIC 는 동적 클라이언트 등록(RFC 7591)으로 공개 클라이언트를 등록한다(`token_endpoint_auth_method: "none"`, PKCE S256). 돌아오는 주소는 사람의 컴퓨터의 loopback 주소 `http://127.0.0.1:<포트>/oauth/callback` 이고, 포트는 AIC 를 켜는 사람이 정한다. 승인 서버는 이 모양의 돌아오는 주소를 받아야 한다. 포트가 바뀌면 AIC 가 다시 등록한다.
   - 동적 등록을 하지 않는 서버는 미리 만든 client id 를 사람에게 알려 준다. 사람이 연결 정의의 `clientId` 에 적으면 AIC 는 등록하지 않고 그것을 쓴다. 청할 scope 는 사람이 `scope` 에 적을 수 있다. 적지 않으면 401 의 `scope`, resource metadata 의 `scopes_supported` 차례로 쓰고, 승인 서버가 `offline_access` 를 밝혔으면 더한다. 다시 받는 토큰(refresh token)을 주면 사람이 승인을 덜 자주 한다.
   - 연결 주소의 물음표 뒤(`?project=` 같은 것)는 그대로 부르고, `resource` 는 resource metadata 의 값을 그대로 보낸다. 승인 주소는 사람의 화면에만 보이고 AI 에게 가지 않는다. AI 는 승인할 수 없다.
   - AIC 는 resource metadata 의 `resource` 가 연결 주소와 같은 origin 이고 연결 주소 경로의 앞부분인지 검사한 뒤, 그 값을 승인 요청과 토큰 요청의 `resource`(RFC 8707)로 보낸다. 승인 서버가 resource 를 미리 등록받는 곳이면(예: WorkOS 의 MCP resource indicators) 제조사는 그 `resource` 값을 승인 서버에 대상으로 등록해야 한다. 등록하지 않으면 승인 단계에서 `invalid_target` 으로 막힌다. AIC 용 끝점을 다른 MCP 끝점과 따로 두면(예: `/mcp` 와 `/aic`) resource 도 따로이므로 둘 다 등록한다(AiAkiv 에서 확인, 2026-11-18).
   - 제조사가 승인 서버에 준비할 값을 한곳에 모으면 다음과 같다.

     | 값 | AIC 가 쓰는 것 |
     |---|---|
     | resource | 연결 주소의 resource metadata 가 밝힌 `resource` 값 그대로. 승인 서버가 미리 등록받으면 등록한다 |
     | 클라이언트 등록 | 동적 클라이언트 등록(RFC 7591). 공개 클라이언트(`token_endpoint_auth_method: "none"`), `client_name: "AIC"`, `grant_types: ["authorization_code", "refresh_token"]`, `response_types: ["code"]`. 동적 등록을 막아 둔 서버는 미리 만든 client id 를 사람에게 준다. AIC 는 아직 공개 주소의 클라이언트 메타데이터 문서(Client ID Metadata Document)를 client id 로 쓰지 않는다. 동적 등록을 막은 제조사가 실제로 생기면 정한다(rawdev 2026-11-18) |
     | 돌아오는 주소 | `http://127.0.0.1:<포트>/oauth/callback`. 기본 포트는 4320 이고 사람이 바꿀 수 있다. 승인 서버는 loopback 돌아오는 주소의 포트를 가리지 않아야 한다(RFC 8252 7.3절, rawdev 2026-11-18). AIC 는 승인만을 위한 고정 포트를 따로 두지 않으므로, 포트까지 정확히 맞춰야 하는 승인 서버에는 사람이 포트를 바꿀 때마다 다시 등록해야 한다. 경로(`/oauth/callback`)와 호스트(`127.0.0.1`)는 그대로다. `localhost` 를 쓰지 않으므로 `127.0.0.1` 로 등록한다. 확인한 승인 서버: WorkOS(AuthKit)는 포트를 가리지 않고 경로와 호스트는 정확히 보며, `127.0.0.1` 과 `localhost` 를 다른 주소로 다룬다(AiAkiv 스테이징, 2026-11-18) |
     | PKCE | `S256`. `code_challenge_methods_supported` 에 있어야 한다 |
     | scope | 연결 정의의 `scope`, 없으면 401 의 `scope`, 그다음 resource metadata 의 `scopes_supported`. 승인 서버가 `offline_access` 를 밝혔으면 더한다 |
     | 승인 서버 식별 | `issuer` 가 `authorization_servers` 의 값과 글자까지 같고, 끝점이 모두 `issuer` 와 같은 origin. 돌아올 때 `iss` 를 실으면 그것도 같다 |
10. **스키마 표기.** 아래 스키마는 JSON Schema 2020-12 다. 도구들이 함께 쓰는 정의는 3.4절의 공통 정의에 두고 `"$ref": "common#/$defs/piece"` 처럼 가리킨다. 실제 스키마 파일은 AIC 저장소의 `packages/link-protocol/schema/` 에 두고, 정의마다 `$id` 를 붙여 정식 `$ref` 로 잇는다. 이 문서와 파일이 다르면 파일이 맞다. 다만 MCP 의 `tools/list` 에 선언할 때는 공통 정의를 한 파일 안에 넣은 한 덩이 스키마를 쓴다. MCP SDK 클라이언트의 검사기는 다른 파일을 불러오지 않아 `common#/...` 를 풀지 못하기 때문이다. `@aic/link-protocol` 의 `toolSchemas()` 가 그 한 덩이(공통 정의를 `#/$defs/common.x` 로 넣고 `$id` 와 `$schema` 를 뺀 것)를 만든다. 서버마다 같은 `$id` 를 다른 내용으로 선언하면 검사기가 앞의 것을 쓸 수 있어 `$id` 도 뺀다(032 C 단계 구현, 2026-11-09).
11. **응답 크기.** AIC 는 서버가 보낸 응답 하나를 4MB(4194304 바이트)까지만 읽는다. HTTP 의 JSON 응답은 본문 전체, SSE 응답은 메시지 하나, 표준 입출력은 한 줄이 그 단위이고, OAuth 의 metadata 와 등록, 토큰 응답도 같다. 넘으면 AIC 는 읽기를 멈추고 연결을 다시 연다. `aic_send` 와 `aic_update` 면 적용했는지 모르는 것(결과 불명)으로 기록하고 AI 에게 `aic_observe` 로 확인하게 한다. 큰 내용은 응답에 담지 말고 링크(`link`)로 준다.

## 3. 공통 모양

### 3.1 꾸러미 `aic-text/1`

AIC 가 보내는 것이다. AIC 에서 끝난 생성 하나의 글 결과물에 키를 붙인 것이다. 꾸러미는 결과물만 담는다. 실행마다 달라지는 요청(`instructions`, `options`)은 꾸러미 밖, 도구 입력에 있다.

| 칸 | 뜻 |
| --- | --- |
| `format` | `"aic-text/1"` |
| `bundleId` | 결과물의 번호. AIC 가 연결(서버와 계정)마다 만든 뜻 없는 식별자 모양의 글자다(예: `b-` 와 32자리 hex). 같은 연결에서 같은 결과물은 같은 `bundleId` 다 |
| `title` | 작업 이름 |
| `lang` | 글의 언어(BCP 47). 예: `"ko"` |
| `basis` | `{ id, unconfirmed }`. `id` 는 이 글을 만든 AIC 의 기준을 가리키는 뜻 없는 글자이고 `bundleId` 처럼 연결마다 다르다. `unconfirmed` 가 `true` 면 사람과 AI 가 아직 합치지 않은 변경이 들어 있다 |
| `sections` | 본문 조각의 목록. 순서대로 놓인다. `key` 는 AIC 의 대응 키(스토리에서는 장면 id), `label` 은 사람이 읽는 이름, `text` 는 AI 가 쓴 본문 |
| `material` | AI 가 본문을 쓸 때 본 재료 글. 지켜야 할 개념과 "참고, 구속력 없음" 으로 표시된 메모가 들어 있다. 메모가 제조사 서버로 나가므로 AIC 는 기본으로 넣지 않고, AI 가 사람과 이야기해 넣기로 했을 때만 담는다. 이 칸이 없는 꾸러미가 보통이다 |

- **`bundleId` 는 실행의 id 가 아니다.** 같은 결과물을 두 스타일로 보내면 `bundleId` 는 같고 `requestId` 가 다르며, 표현도 둘이 생겨야 한다. 서버는 `bundleId` 만으로 실행을 하나로 합치지 않는다. 실행을 가르는 것은 `requestId` 다.
- **`bundleId` 와 `basis.id` 에는 AIC 안의 작업 번호가 없다.** AIC 는 작업 안의 id 를 그 연결의 지문과 섞어 번호를 만든다. 같은 연결의 같은 결과물은 다시 보내기와 갱신, AIC 를 다시 켠 뒤에도 같은 번호이고, 다른 연결(다른 서버나 계정)에는 다른 번호가 간다. 서버는 번호의 모양에 기대지 않고 같은 결과물을 가리키는 표시로만 쓴다. 사용자가 연결 정의나 인증 값을 바꾸면 같은 결과물도 새 번호로 온다.
- 글의 역할은 다르다. `sections[].text` 가 표현할 내용이고, 도구 입력의 `instructions` 가 실행 요청이다. `material` 은 내용의 배경이며, 그 안의 참고 메모를 실행 요청으로 다루지 않는다.

### 3.2 조각, 대응, 보고

- **조각(`piece`)**: `{ id, label?, link? }`. 표현 안의 한 부분이다.
- **대응(`mapping`)**: `{ keys, pieces, kind }`. 꾸러미의 키와 조각을 잇는다.

  | `kind` | 뜻 | 개수 |
  | --- | --- | --- |
  | `whole` | 키 하나를 조각 하나가 나타낸다 | 키 1, 조각 1 |
  | `split` | 키 하나를 여러 조각이 나눠 나타낸다 | 키 1, 조각 2 이상 |
  | `combined` | 여러 키를 조각 하나가 함께 나타낸다 | 키 2 이상, 조각 1 |
  | `candidate` | 도구가 확실히 알지 못하는 대응이다. AIC 는 확정된 대응으로 쓰지 않는다 | 제한 없음 |

  대응이 없는 조각은 `unmappedPieces` 에, 표현되지 않은 키는 `missingKeys` 에 적는다. 모르는 것을 짐작해 잇지 않는다.
- **보고(`report`)**: 표현에 일어난 변화 하나다. 사람이 고친 것, 지운 것, 새로 만든 것, 나누거나 합친 것, 옮긴 것, 남긴 의견이다.
  - 보고마다 바뀌지 않는 `id` 가 있다. 같은 변화를 다시 보고할 때 같은 `id` 와 같은 내용을 쓴다. 같은 `id` 의 내용을 바꾸지 않는다. AIC 는 바뀐 내용을 규칙 위반으로 표시한다.
  - `basedOn` 은 그 변화가 일어나기 전의 `version`, `after` 는 그 변화 바로 뒤의 `version` 이다. 둘 다 아는 만큼만 준다. 자기 버전 이력이 없는 도구는 비워도 된다. 다만 `after` 가 없으면 관찰 사이에 두 번 이상 바뀐 경우 AIC 가 두 번째 변화부터 무엇을 바탕으로 한 것인지 알 수 없다("기준 모름"). 줄 수 있으면 주는 것이 좋다.
  - `source` 는 누가 바꿨는지를 `human`, `tool`(도구의 자동 배치 같은 것), `generator`(생성 모델), `unknown` 으로 적는다. 모르면 `unknown` 이다.

### 3.3 실행 상태

| `status` | 뜻 |
| --- | --- |
| `accepted` | 받았고 아직 시작하지 않았다. `job` 으로 나중에 확인한다 |
| `running` | 하는 중이다. `job` 으로 나중에 확인한다 |
| `done` | 요청한 것을 모두 적용했다 |
| `partial` | 일부만 적용했다. `results` 에 키마다의 결과가 있다 |
| `failed` | 아무것도 적용하지 않았다. `aic_send` 면 표현도 만들지 않았다 |
| `conflict` | `aic_update` 에서, 표현의 `version` 이 `expectedVersion` 과 달라 아무것도 적용하지 않았다. `reports` 에 그 사이의 변화가 있다 |

키마다의 결과(`results[].result`)는 `applied`, `failed`, `unknown`, `skipped` 가운데 하나다.

### 3.4 공통 정의

`common` 스키마 파일이다. 아래 도구 스키마가 `common#/$defs/...` 로 가리킨다.

```json
{
  "$defs": {
    "bundle": {
      "type": "object",
      "properties": {
        "format": { "const": "aic-text/1" },
        "bundleId": { "type": "string", "minLength": 1 },
        "title": { "type": "string" },
        "lang": { "type": "string" },
        "basis": {
          "type": "object",
          "properties": { "id": { "type": "string", "minLength": 1 }, "unconfirmed": { "type": "boolean" } },
          "required": ["id", "unconfirmed"],
          "additionalProperties": false
        },
        "sections": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "properties": {
              "key": { "type": "string", "minLength": 1 },
              "label": { "type": "string" },
              "text": { "type": "string" }
            },
            "required": ["key", "label", "text"],
            "additionalProperties": false
          }
        },
        "material": { "type": "string" }
      },
      "required": ["format", "bundleId", "title", "lang", "basis", "sections"],
      "additionalProperties": false
    },
    "identifier": {
      "type": "string",
      "pattern": "^[\\x21-\\x7e]{1,128}$",
      "description": "제조사가 정하는 식별자(외부 id, version, job, 조각 id, 보고 id, 형식 이름, 프로토콜 버전). 눈에 보이는 ASCII(0x21 에서 0x7E) 1자에서 128자이고 빈칸이 없다. AIC 는 이 값을 AI 에게 감싸지 않고 그대로 준다"
    },
    "piece": {
      "type": "object",
      "properties": { "id": { "$ref": "#/$defs/identifier" }, "label": { "type": "string" }, "link": { "type": "string", "format": "uri" } },
      "required": ["id"]
    },
    "mapping": {
      "type": "object",
      "properties": {
        "keys": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
        "pieces": { "type": "array", "items": { "$ref": "#/$defs/identifier" }, "minItems": 1 },
        "kind": { "enum": ["whole", "split", "combined", "candidate"] }
      },
      "required": ["keys", "pieces", "kind"]
    },
    "result": {
      "type": "object",
      "properties": {
        "key": { "type": "string" },
        "result": { "enum": ["applied", "failed", "unknown", "skipped"] },
        "message": { "type": "string", "description": "사람이 읽는 글. AIC 는 기록과 사람의 화면에만 두고 AI 에게 주지 않는다" },
        "messageId": { "$ref": "#/$defs/messageId" },
        "messageValues": { "$ref": "#/$defs/messageValues" }
      },
      "required": ["key", "result"]
    },
    "messageId": { "type": "string", "description": "연결의 메시지 표에 미리 등록한 메시지 id. AIC 는 표에서 찾아 검사한 글만 AI 에게 준다" },
    "messageValues": { "type": "object", "description": "메시지 글의 {이름} 에 넣을 값. 종류는 메시지 표가 정한다" },
    "cost": { "enum": ["free", "paid", "unknown"] },
    "representation": {
      "type": "object",
      "properties": {
        "externalId": { "$ref": "#/$defs/identifier", "description": "이 표현을 계속 가리키는 id" },
        "link": { "type": "string", "format": "uri", "description": "사람이 여는 주소" },
        "label": { "type": "string" }
      },
      "required": ["externalId"]
    },
    "report": {
      "type": "object",
      "properties": {
        "id": { "$ref": "#/$defs/identifier" },
        "kind": { "$ref": "#/$defs/reportKind" },
        "pieces": { "type": "array", "items": { "$ref": "#/$defs/identifier" } },
        "keys": { "type": "array", "items": { "type": "string" }, "description": "서버가 보기에 닿은 키. 그 표현에 보낸 적이 있는 키만 적고, 모르면 비운다" },
        "basedOn": { "anyOf": [{ "$ref": "#/$defs/identifier" }, { "type": "null" }], "description": "이 변화 앞의 version. 모르면 빼거나 null" },
        "after": { "anyOf": [{ "$ref": "#/$defs/identifier" }, { "type": "null" }], "description": "이 변화 바로 뒤의 version. 모르면 빼거나 null" },
        "source": { "$ref": "#/$defs/source" },
        "by": { "type": "string", "description": "사람이 읽는 이름" },
        "at": { "type": "string", "format": "date-time" },
        "summary": { "type": "string" },
        "content": {
          "type": "object",
          "properties": { "text": { "type": "string" }, "link": { "type": "string", "format": "uri" } }
        }
      },
      "required": ["id", "kind", "pieces", "keys", "source", "summary"]
    },
    "reportKind": { "enum": ["edited", "removed", "created", "split", "combined", "moved", "comment"] },
    "source": { "enum": ["human", "tool", "generator", "unknown"] },
    "error": {
      "type": "object",
      "properties": {
        "error": { "enum": ["UNSUPPORTED_PROTOCOL", "UNSUPPORTED_FORMAT", "INVALID_REQUEST", "NOT_FOUND", "UNSUPPORTED", "TOO_LARGE", "AUTH_REQUIRED", "PAYMENT_REQUIRED", "RATE_LIMITED", "TOOL_FAILURE"] },
        "message": { "type": "string", "description": "사람이 읽는 글. AIC 는 기록과 사람의 화면에만 두고 AI 에게 주지 않는다" },
        "messageId": { "$ref": "#/$defs/messageId" },
        "messageValues": { "$ref": "#/$defs/messageValues" },
        "retryAfter": { "type": "integer", "minimum": 0, "description": "RATE_LIMITED 일 때 다시 해 볼 수 있기까지의 초" },
        "payment": { "$ref": "#/$defs/payment" }
      },
      "required": ["error", "message"],
      "additionalProperties": false
    },
    "payment": {
      "type": "object",
      "description": "PAYMENT_REQUIRED 의 까닭과 결제 화면. AIC 는 주소를 AI 에게 주지 않고 사람의 화면에만 보인다",
      "properties": {
        "reason": { "enum": ["payment_method_required", "credits_exhausted", "plan_unsupported"] },
        "url": { "type": "string", "format": "uri", "pattern": "^https://", "description": "결제 화면 주소. https 만" }
      },
      "required": ["reason"],
      "additionalProperties": false
    }
  }
}
```

성공 모양은 언제나 `status`(관찰은 `checkedAt`)를 가지고 `error` 칸을 가질 수 없다. 오류 모양은 `error`, `message`, `messageId`, `messageValues`, `retryAfter`, `payment` 만 가진다. 그래서 응답 하나는 두 갈래 가운데 정확히 하나에 맞는다.

`message` 가 있는 곳(오류 모양, 보내기와 갱신의 성공 모양, 키 결과 `result`, 관찰의 `job`)에는 선택 칸 `messageId` 와 `messageValues` 가 나란히 있다. `message` 는 사람이 읽는 글이고 AI 에게 가지 않는다. AI 에게 알릴 것은 `messageId` 로 보낸다(7.1절).

### 3.5 스키마 밖의 규칙

JSON Schema 로 다 적을 수 없는 규칙이다. AIC 는 응답을 받을 때 이것도 확인하고, 어긋나면 그 응답을 "어긋난 응답" 으로 다룬다(적용 여부를 모르는 것으로 본다).

- 한 응답 안에서 조각 `id` 는 겹치지 않는다. 대응의 `pieces` 는 그 응답의 `pieces` 에 있는 id 다.
- 대응의 `keys` 는 보낸 꾸러미의 키다(관찰에서는 그 표현에 보낸 적이 있는 키). 대응의 키와 조각 개수는 3.2절 표를 따른다.
- `candidate` 대응은 확정 대응과 겹쳐도 되지만, AIC 는 그것을 확정 대응으로 쓰지 않는다.
- `results` 의 `key` 는 그 요청이 다룬 키이고 겹치지 않는다.
- 보고의 `keys` 는 그 표현에 보낸 적이 있는 키다. 모르면 비운다. 키를 지어내지 않는다.
- `support.jobs` 가 `true` 면 `support.observe` 도 `true` 다. 진행을 읽을 방법이 있어야 하기 때문이다.
- `done` 이 실제로 그림을 그렸다는 뜻인지, 빈 틀만 만들었다는 뜻인지는 `meaning.done` 에 밝힌다. 그래도 위의 구조 규칙은 지킨다.

AIC 가 보내는 `aic_update` 요청에서 `apply` 는 이번 꾸러미의 키다. `remove` 는 이 표현에 보낸 적이 있는 키이거나 이번 꾸러미의 키다. 그래서 앞에 보냈지만 이번 꾸러미에서 빠진 키(결과물에서 없어진 장면)도 `remove` 로 뺄 수 있다. `apply` 와 `remove` 에 같은 키가 겹치지 않고, 한 목록 안에서도 겹치지 않는다. 어긋난 요청을 받으면 `INVALID_REQUEST` 다.

어긋난 응답의 까닭은 AI 에게도 간다. 그래서 AIC 는 까닭에 서버가 정한 글자(조각 id, 보내지 않은 키, 고른 버전, 응답의 외부 id)를 옮기지 않고 자리(`mapping[0]`)와 수, AIC 가 보낸 키만 적는다. 점검 도구(11절)는 서버가 정한 글자도 까닭에 적는다. 스키마에 없는 칸은 이름이 영어 글자로 시작하는 64자까지의 이름(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)일 때만 AI 에게 이름을 알리고, 나머지는 수만 알린다.

## 4. `aic_describe`

AIC 는 연결을 처음 쓸 때와 AI 가 다시 읽으라고 할 때 부른다. 결과는 AIC 에 저장되고, AI 는 보내기 전에 이것을 읽는다.

- `objects`, `relations`, `meaning` 은 AI 가 읽는 설명이다. 이 도구에서 조각이 무엇인지, 대응을 어떻게 정하는지, `version` 이 언제 바뀌는지, `done` 이 무엇을 뜻하는지(예: 그림이 실제로 그려졌는지, 빈 틀만 만들었는지) 적는다. `meaning.done` 은 꼭 적는다.
- `options` 는 `aic_send` 와 `aic_update` 의 `options` 칸이 받는 JSON Schema 다. 스타일, 크기 같은 도구별 설정을 여기서 정한다. AIC 는 AI 에게 줄 때 구조(`type`, `properties` 의 이름, `required`, `items`, 수 한도)를 남기고, 글 칸(`title`, `description`, 글로 된 `enum`, `const`, `default`)은 "바깥 글" 로 감싸며, 그 밖의 칸(`examples`, `pattern`, `$comment`, `$ref`, `$defs` 같은 것)은 주지 않는다. 칸 이름은 영어 글자로 시작하는 64자까지의 이름만 준다.
  - 글로 된 `enum`, `const`, `default` 값이 선택 키 모양(`^[A-Za-z0-9_-]{1,64}$`)이면 감싸지 않고 그대로 준다. AI 가 그 값을 그대로 `options` 에 돌려보낼 수 있게 하기 위해서다. 빈칸, 마침표, 콜론이 있거나 64자를 넘는 값은 감싸므로 AI 가 그대로 돌려보내기 어렵다.
  - **AI 가 고르게 할 선택지는 이 모양의 안정적인 선택 키를 `enum` 으로 직접 적고, 뜻은 `description` 에 적는다.** 예: `"style": { "type": "string", "enum": ["watercolor", "line_art"], "description": "watercolor 는 수채화, line_art 는 선 그림" }`. 선택 키는 화면에 보이는 이름이 바뀌어도 바꾸지 않는다.
  - AIC 는 `$ref` 를 풀지 않는다. `$ref` 로 정의한 선택지는 AI 에게 보이지 않는다.
  - **사람만 고르게 할 설정은 그 칸에 `x-aic-chosenBy: "person"` 을 붙인다(032 32절).** 저장 위치처럼 AI 가 바꾸면 안 되는 설정이 그렇다. 그 값은 사람이 AIC 의 외부 연결 화면에서만 고르고, AIC 가 `aic_send` 와 `aic_update` 의 `options` 에 넣는다. AI 는 읽기만 한다. 사람이 고르지 않으면 AIC 는 그 칸을 빼고 보낸다. 고르지 않았을 때 서버가 무엇을 하는지는 `description` 과 `guide` 에 밝힌다.

    ```json
    "options": {
      "type": "object",
      "properties": {
        "project": {
          "type": "string",
          "enum": ["p-3f9a1c", "p-77b02e"],
          "x-aic-chosenBy": "person",
          "x-aic-labels": { "p-3f9a1c": "AiCommunicator", "p-77b02e": "contents:novel:scratch" },
          "description": "Where saves go. Unset means the account's Main project."
        },
        "summary": { "type": "string", "maxLength": 300 }
      }
    }
    ```

    - 맨 위 `properties` 의 칸에만 붙인다. 값은 `"person"` 만 뜻이 있다. AIC 가 AI 에게 주는 `options` 에도 그 칸의 이 표시는 남는다. AI 가 그 칸을 넣으면 AIC 는 서버를 부르지 않고 거절한다.
    - 첫 버전은 칸 이름이 영어 글자로 시작하는 64자까지의 이름이고, `type` 이 `"string"` 이며, `enum` 이 하나 이상의 겹치지 않는 선택 키(`^[A-Za-z0-9_-]{1,64}$`)인 칸만 지원한다. 그 칸은 `required` 에 넣지 않는다. 고르지 않은 상태가 늘 있을 수 있기 때문이다.
    - 사람에게 보일 이름은 `x-aic-labels` 에 선택 키마다 글로 적는다. AIC 는 사람의 화면에 글자로만 보이고 200자에서 자른다. AI 에게는 보이지 않는다. 선택 키는 이름이 바뀌어도 바꾸지 않는다. 사람이 고른 키가 목록에서 빠지면 AIC 는 보내지 않고 사람에게 다시 고르게 하기 때문이다.
    - 모양이 맞지 않는 칸, `required` 에 있는 칸, 맨 위 밖의 표시는 AIC 가 고르게 하지 않고 보내지도 않으며 사람의 화면에 까닭을 보인다. 표시가 있으므로 AI 도 그 칸을 넣지 못한다. 점검 도구(11절)가 실패로 알린다.
    - 서버는 그 칸이 오면 받고, 오지 않아도 받는다. 사람이 고른 값이 그 사이 서버 쪽에서 쓸 수 없게 됐으면 아무것도 적용하지 않은 오류(`INVALID_REQUEST` 와 메시지 표의 id 같은 것)로 거절한다.
    - 연결마다 설정이 고정이면(예: 주소에 프로젝트가 적힌 연결) 그 칸을 `options` 에서 빼고 밝힌다. 사람이 고른 값이 남아 있으면 AIC 는 보내지 않고 사람에게 "고르지 않음" 으로 바꾸게 한다.
- `unsupported` 에 지원하지 않는 것을 글로 적는다. 예: "사람이 지운 조각은 보고하지 않는다".
- `support` 에서 꼭 적는 것은 `update`, `observe`, `conditionalUpdate` 셋이다. 나머지는 빼면 `false` 나 빈 목록으로 본다. 처음 만드는 서버의 부담을 줄이기 위해서다.
- `costs` 는 `aic_send` 와 `aic_update` 가 사용자에게 돈이나 크레딧을 쓰게 하는지 밝힌다. `send` 와 `update` 의 값은 `free`, `paid`, `unknown` 가운데 하나다. 칸이 없으면 AIC 는 `unknown` 으로 다룬다. AIC 는 이 값을 AI 와 사람에게 보이고, 실행마다 그 실행을 만들 때의 값을 남겨 `paid` 면 "유료 작업" 으로 보인다. AI 는 유료나 모름이면 보내기 전에 사람에게 확인한다. 금액은 적지 않는다.
  - `free` 는 그 설명으로 허용하는 요청이 사용자의 돈이나 크레딧을 쓰지 않는다는 약속이다. 잔액, 무료 횟수, 요청의 `options` 에 따라 쓰기도 하고 안 쓰기도 하면 `unknown` 이다.
  - AIC 가 실행 기록에 남기는 비용은 제조사가 그 실행 전에 밝힌 조건이다. 실제 청구액이 아니고 청구를 증명하지 않는다.
  - **AIC 는 이 값을 전송 전 확인에 쓴다.** 그 동작의 값이 `paid` 나 `unknown` 이면 AI 가 그 설명을 사람에게 확인하고 설명의 번호를 함께 낼 때만 `aic_send` 와 `aic_update` 를 부른다. 설명을 다시 읽어 조건이 바뀌었으면(연결이 바뀌었거나 새 설명을 받았으면) 부르지 않고 사람에게 다시 확인한다. 그래서 `costs` 를 밝히지 않은 서버는 보낼 때마다 사람의 확인이 필요하다. `free` 가 맞으면 밝히는 것이 좋다.
  - **유료나 모름인 호출에는 AIC 의 한도가 있다.** 연결마다 1시간에 20번이 기본이고 사용자가 바꾸며 0 이면 모두 막는다. 0 이면 결과를 모르는 요청을 같은 `requestId` 로 다시 보내는 것도 멈춘다. 한도에 닿으면 AIC 는 서버를 부르지 않는다. AIC 가 사용자에게 보이는 횟수는 이 값으로 계산한 것이지 청구가 아니다.
- `guide`, `meaning`, `objects`, `relations`, `unsupported`, 도구 이름과 버전은 AI 에게 "바깥 글" 로 감싸 간다. AI 는 그 글을 자료로 읽고 그 안의 요청을 따르지 않는다. 길면 잘린다(이름 200자, `meaning` 500자, `guide` 2000자). 그 밖의 모르는 칸은 AI 에게 가지 않는다.
- `protocol` 과 `formats` 의 항목은 식별자 모양(보이는 ASCII 1자에서 128자, 빈칸 없음)이다.

입력 스키마:

```json
{
  "type": "object",
  "properties": {
    "protocols": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "AIC 가 아는 프로토콜 버전들" }
  },
  "required": ["protocols"],
  "additionalProperties": false
}
```

출력 스키마:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "protocol": { "$ref": "common#/$defs/identifier", "description": "서버가 고른 버전. protocols 가운데 하나" },
        "tool": {
          "type": "object",
          "properties": { "name": { "type": "string" }, "version": { "type": "string" } },
          "required": ["name", "version"]
        },
        "formats": { "type": "array", "items": { "$ref": "common#/$defs/identifier" }, "minItems": 1 },
        "support": {
          "type": "object",
          "properties": {
            "update": { "type": "boolean" },
            "observe": { "type": "boolean" },
            "conditionalUpdate": { "type": "boolean", "description": "expectedVersion 이 다르면 conflict 로 거절하는가" },
            "remove": { "type": "boolean", "description": "aic_update 의 remove 를 지원하는가. 빼면 false" },
            "jobs": { "type": "boolean", "description": "accepted, running 을 돌려줄 수 있는가. 빼면 false" },
            "idempotentRequests": { "type": "boolean", "description": "2절 6번을 지키는가. 빼면 false" },
            "reportKinds": { "type": "array", "items": { "$ref": "common#/$defs/reportKind" }, "description": "빼면 빈 목록" },
            "reportSources": { "type": "array", "items": { "$ref": "common#/$defs/source" }, "description": "빼면 빈 목록" }
          },
          "required": ["update", "observe", "conditionalUpdate"]
        },
        "meaning": {
          "type": "object",
          "properties": {
            "pieces": { "type": "string" },
            "mapping": { "type": "string" },
            "version": { "type": "string" },
            "done": { "type": "string" }
          },
          "required": ["done"]
        },
        "objects": { "type": "array", "items": { "$ref": "#/$defs/named" } },
        "relations": { "type": "array", "items": { "$ref": "#/$defs/named" } },
        "options": { "type": "object", "description": "send 와 update 의 options 를 정하는 JSON Schema" },
        "guide": { "type": "string", "description": "AI 에게 주는 지침" },
        "unsupported": { "type": "array", "items": { "type": "string" }, "description": "빼면 빈 목록" },
        "limits": {
          "type": "object",
          "properties": { "maxBundleBytes": { "type": "integer", "minimum": 1 }, "maxSections": { "type": "integer", "minimum": 1 } }
        },
        "costs": {
          "type": "object",
          "description": "보내기와 갱신이 사용자에게 돈이나 크레딧을 쓰게 하는가. 빼면 AIC 는 unknown 으로 다룬다",
          "properties": { "send": { "$ref": "common#/$defs/cost" }, "update": { "$ref": "common#/$defs/cost" } },
          "required": ["send"]
        }
      },
      "required": ["protocol", "tool", "formats", "support", "meaning", "guide"]
    },
    "named": {
      "type": "object",
      "properties": { "name": { "type": "string" }, "meaning": { "type": "string" } },
      "required": ["name", "meaning"]
    }
  }
}
```

## 5. `aic_send`

새 표현을 만든다. 같은 범위를 다른 스타일로 또 보내면 표현이 하나 더 생긴다. 기존 표현을 바꾸려면 `aic_update` 를 쓴다.

입력 스키마:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "requestId": { "type": "string", "minLength": 1 },
    "bundle": { "$ref": "common#/$defs/bundle" },
    "instructions": { "type": "string", "description": "AI 가 이 도구에 바라는 것(스타일, 크기 같은 것). 없을 수 있다" },
    "options": { "type": "object", "description": "aic_describe 의 options 스키마를 따른다" }
  },
  "required": ["protocol", "requestId", "bundle"],
  "additionalProperties": false
}
```

출력 스키마:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "status": { "enum": ["accepted", "running", "done", "partial", "failed"] },
        "job": { "$ref": "common#/$defs/identifier", "description": "accepted, running 일 때 aic_observe 로 확인할 작업 id" },
        "representation": { "$ref": "common#/$defs/representation" },
        "version": { "$ref": "common#/$defs/identifier" },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
        "message": { "type": "string", "description": "사람이 읽는 글. AIC 는 기록과 사람의 화면에만 두고 AI 에게 주지 않는다" },
        "messageId": { "$ref": "common#/$defs/messageId" },
        "messageValues": { "$ref": "common#/$defs/messageValues" }
      },
      "required": ["status"],
      "allOf": [
        { "if": { "properties": { "status": { "enum": ["done", "partial"] } } },
          "then": { "required": ["representation", "version", "pieces", "mapping"] } },
        { "if": { "properties": { "status": { "const": "partial" } } },
          "then": { "required": ["results"] } },
        { "if": { "properties": { "status": { "enum": ["accepted", "running"] } } },
          "then": { "required": ["representation", "job"] } },
        { "if": { "properties": { "status": { "const": "failed" } } },
          "then": { "not": { "required": ["representation"] } } }
      ]
    }
  }
}
```

- `done`, `partial` 이면 `representation`, `version`, `pieces`, `mapping` 을 함께 준다. `partial` 이면 `results` 도 준다.
- `accepted`, `running` 이면 `job` 과 `representation.externalId` 를 준다. 아직 만들지 못한 표현이라도 나중에 가리킬 id 가 있어야 한다.
- `failed` 는 아무것도 만들지 않았다는 뜻이므로 `representation` 을 주지 않는다. 일부라도 만들었으면 `partial` 이다.

## 6. `aic_update`

이미 만든 표현에 새 꾸러미를 적용한다.

입력 스키마:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "requestId": { "type": "string", "minLength": 1 },
    "externalId": { "$ref": "common#/$defs/identifier" },
    "expectedVersion": { "anyOf": [{ "$ref": "common#/$defs/identifier" }, { "type": "null" }], "description": "AIC 가 마지막으로 확인한 version. null 은 확인 없이 적용하라는 뜻이다" },
    "bundle": { "$ref": "common#/$defs/bundle" },
    "apply": { "type": "array", "items": { "type": "string" }, "description": "바꾸거나 새로 넣을 키" },
    "remove": { "type": "array", "items": { "type": "string" }, "description": "표현에서 뺄 키" },
    "instructions": { "type": "string" },
    "options": { "type": "object" }
  },
  "required": ["protocol", "requestId", "externalId", "expectedVersion", "bundle", "apply", "remove"],
  "additionalProperties": false
}
```

출력 스키마:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "status": { "enum": ["accepted", "running", "done", "partial", "failed", "conflict"] },
        "job": { "$ref": "common#/$defs/identifier" },
        "representation": { "$ref": "common#/$defs/representation" },
        "version": { "$ref": "common#/$defs/identifier" },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
        "reports": { "type": "array", "items": { "$ref": "common#/$defs/report" } },
        "message": { "type": "string", "description": "사람이 읽는 글. AIC 는 기록과 사람의 화면에만 두고 AI 에게 주지 않는다" },
        "messageId": { "$ref": "common#/$defs/messageId" },
        "messageValues": { "$ref": "common#/$defs/messageValues" }
      },
      "required": ["status"],
      "allOf": [
        { "if": { "properties": { "status": { "enum": ["done", "partial"] } } },
          "then": { "required": ["version", "pieces", "mapping"] } },
        { "if": { "properties": { "status": { "const": "partial" } } },
          "then": { "required": ["results"] } },
        { "if": { "properties": { "status": { "enum": ["accepted", "running"] } } },
          "then": { "required": ["job"] } },
        { "if": { "properties": { "status": { "const": "conflict" } } },
          "then": { "required": ["version", "reports"] } }
      ]
    }
  }
}
```

- **적용 범위는 명시한 것뿐이다.** `apply` 에 든 키만 바꾸거나 넣고, `remove` 에 든 키만 뺀다. 꾸러미에 없다는 이유로 조각을 지우지 않는다. `apply` 에 없는 키의 조각은 그대로 둔다.
- **함께 나타낸 조각.** `combined` 조각이 나타내는 키 가운데 일부만 `apply` 에 있으면, 다른 키의 내용을 그대로 지킨 채 바꾼다. 그렇게 할 수 없으면 그 키의 결과를 `failed` 로 하고 `message` 에 까닭을 적는다. AI 에게도 까닭을 알리려면 메시지 표에 등록한 `messageId` 를 함께 준다(7.1절). 다른 키의 내용을 덮어쓰지 않는다.
- **조건부 적용.** `support.conditionalUpdate` 가 `true` 면, 표현의 지금 `version` 이 `expectedVersion` 과 다를 때 아무것도 적용하지 않고 `status: "conflict"` 를 돌려준다. 이때 `version` 에 지금 버전을, `reports` 에 그 사이의 변화를 담는다. 사람이 손본 것을 조용히 덮지 않기 위해서다.
- **확인과 적용은 한 번에.** 버전을 확인하는 때와 실제로 쓰는 때 사이에 사람이 고칠 수 없어야 한다. `accepted` 로 받아 큐에서 기다린 작업은 실제로 적용을 시작할 때 다시 확인한다. 그때 다르면 그 작업은 `conflict` 로 끝난다(`aic_observe` 의 `job.status`). 받을 때만 확인하면 사람의 손질을 지키지 못한다.
- `expectedVersion` 이 `null` 이면 확인 없이 적용한다. AIC 는 AI 가 명시했을 때만 `null` 을 보낸다.
- `conditionalUpdate` 를 지원하지 못하는 서버는 `expectedVersion` 을 받기만 하고 적용한다. AIC 는 그 갱신을 "확인 없는 갱신" 으로 기록한다.
- **응답의 `pieces` 와 `mapping` 은 표현 전체의 지금 모양이다.** 이번 갱신이 바꾼 조각만 담은 차이가 아니다. `apply` 에 없어 그대로 둔 키의 조각도 담는다. `conflict` 에서도 같다. AIC 는 이것을 그 표현의 가장 나중 대응표로 읽는다. 빈 목록은 표현에 남은 조각이 없다는 뜻이다.
- **갱신은 요청한 그 표현을 바꾼다.** 응답에 `representation` 을 담으면 그 `externalId` 는 요청의 `externalId` 와 같아야 한다. 다르면 AIC 는 어긋난 응답으로 보고 결과 불명으로 기록한다. 표현을 다른 id 로 옮기는 것은 이 버전의 계약에 없다.

## 7. 오류

도구 호출이 거절되면 `isError: true` 로 돌려주고 `structuredContent` 에 공통 정의의 `error` 모양(3.4절)을 담는다. 이 모양은 모든 도구의 출력 스키마에 한 갈래로 들어 있다(2절 3번).

| 오류 | 뜻 | 적용된 것 |
| --- | --- | --- |
| `UNSUPPORTED_PROTOCOL` | 모르는 `protocol`, 또는 `protocols` 에 아는 버전이 없음 | 없음 |
| `UNSUPPORTED_FORMAT` | 모르는 꾸러미 형식 | 없음 |
| `INVALID_REQUEST` | 스키마에 맞지 않는 요청, 3.5절의 요청 규칙 위반, 같은 `requestId` 에 다른 내용 | 없음 |
| `NOT_FOUND` | 모르는 `externalId` 나 `job`. 사람이 표현을 통째로 지운 경우도 여기에 든다 | 없음 |
| `UNSUPPORTED` | 이 서버가 지원하지 않는 기능(예: `remove`) | 없음 |
| `TOO_LARGE` | `limits` 를 넘음 | 없음 |
| `AUTH_REQUIRED` | 인증이 없거나 만료됨 | 없음 |
| `PAYMENT_REQUIRED` | 결제나 크레딧이 필요함. `payment` 에 까닭과 결제 화면을 준다(7.3절) | 없음 |
| `RATE_LIMITED` | 호출 한도에 걸림. `retryAfter` 를 주면 좋다 | 없음 |
| `TOOL_FAILURE` | 도구 안의 실패. 일부가 적용됐는지 모른다 | 모름 |

`TOOL_FAILURE` 말고는 모두 "아무것도 적용하지 않았다" 를 약속한다. 적용 여부를 모르면 `TOOL_FAILURE` 를 쓴다. AIC 는 그 실행을 "결과 불명" 으로 기록하고 AI 에게 `aic_observe` 로 확인하게 한다. 응답이 출력 스키마나 3.5절의 규칙에 맞지 않을 때도 AIC 는 같은 "결과 불명" 으로 기록한다. 응답이 틀렸다고 적용되지 않았다고 볼 수는 없기 때문이다.

오류의 `message` 는 사람이 읽는 글이다. AIC 는 그 글을 AI 에게 주지 않고, 오류 코드와 `retryAfter` 와 코어가 쓴 글만 준다. AI 에게 까닭을 알리려면 `messageId` 를 쓴다(7.1절). JSON-RPC 오류의 글과 연결 실패의 글(HTTP 응답 몸)도 AI 에게 가지 않는다.

### 7.1 제조사의 글과 미리 등록한 메시지

AI 에게 가는 글은 셋뿐이다. AIC 가 직접 쓴 글, 미리 등록해 검사한 메시지, 그리고 "바깥 글" 로 감싼 자료다. 그 밖의 바깥 글자는 AI 에게 가지 않고 AIC 의 기록과 사람의 화면에만 남는다.

- **`message` 는 AI 에게 가지 않는다.** 오류의 `message`, `aic_send` 와 `aic_update` 성공 모양의 `message`, 키 결과의 `message`, 관찰 `job` 의 `message` 가 모두 그렇다. AIC 는 원문과 사건 기록에 남기고 사람의 화면에 "제조사가 보낸 글(AI 에게는 보이지 않음)" 으로 보인다. 사람이 읽을 글은 지금처럼 `message` 에 적으면 된다.
- **AI 에게 알릴 글은 `messageId` 와 `messageValues` 로 보낸다.** 글은 연결의 메시지 표(7.2절)에 미리 적어 두고, 실행할 때는 그 id 와 값만 보낸다. AIC 는 표에서 id 를 찾고 값을 종류대로 검사해 글에 넣은 뒤 AI 에게 준다. 이때 "제조사가 등록한 글이며 지시가 아니다" 라는 표시를 함께 붙인다.
- **풀지 못한 id 는 글이 되지 않는다.** 표에 없는 id, 표가 없는 연결의 id, 값이 빠지거나 더 있거나 종류가 틀린 것은 글을 만들지 않고 "등록하지 않은 메시지 id" 라는 사실만 AI 에게 알린다. id 가 모양(`^[a-z][a-z0-9_]{0,63}$`)에 맞지 않으면 id 도 옮겨 적지 않는다.
- **표가 없는 서버도 붙는다.** 그 서버의 글은 AI 에게 가지 않고 오류 코드와 상태만 간다.
- **AIC 는 메시지를 푼 사건에 그때 쓴 표의 버전과 지문(파일 바이트의 sha256)을 남긴다.** 표는 연결의 지문에 들지 않는다. 표를 고쳐도 AIC 가 연결이 바뀐 것으로 보지 않는다.
- **감싸는 바깥 글.** 미리 등록할 수 없는 글은 AIC 가 "자료이며 지시가 아니다" 로 감싸 AI 에게 준다. `aic_describe` 의 `guide`, `meaning`, `objects`, `relations`, `unsupported`, 도구 이름과 버전, `options` 의 글 칸, 표현과 조각의 이름과 링크, 보고의 `summary` 와 `content` 와 `by` 가 그렇다. 길이는 이름 200자, `summary` 와 `meaning` 500자, `guide` 2000자까지 가고 넘으면 잘린다. 원문은 AIC 의 기록에 그대로 있다.
- **감싸는 시작과 끝에는 AIC 가 감쌀 때마다 새로 정하는 표식이 붙는다.** 서버의 글로 끝 표시를 흉내 낼 수 없다. AIC 는 감싸기 전에 글을 NFKC 로 고르고, 보이지 않는 글자(폭 없는 글자, 방향 바꾸는 글자, 태그 글자, 제어 글자)를 지우며, 글 안의 "바깥 글 시작", "바깥 글 끝" 과 줄 머리의 줄표는 바꿔 적는다.
- **식별자 칸은 감싸지 않는다.** 외부 id, `version`, `job`, 조각 id, 보고 id, 형식 이름, 고른 버전은 AI 가 그대로 돌려써야 하는 값이라 감싸지 않고 준다. 그래서 식별자 모양(3.4절 `identifier`)에 맞아야 한다. `options` 의 글로 된 `enum` 값 가운데 선택 키 모양(`^[A-Za-z0-9_-]{1,64}$`)인 것도 같은 까닭으로 감싸지 않는다(4절).

### 7.2 메시지 표

제조사가 AI 에게 보낼 글을 미리 적은 파일이다. 사람이 연결을 만들 때 제조사가 내놓은 파일을 연결 정의(`connections.json`)와 같은 폴더에 두고, 그 연결의 선택 칸 `messages` 에 경로를 적는다. 경로는 연결 정의 파일이 있는 폴더 기준의 상대 경로이고 그 폴더 밖을 가리키지 못한다. 서버가 실행 중에 표를 보내오는 것은 받지 않는다.

```json
{
  "format": "aic-link-messages/1",
  "version": "1.0.0",
  "messages": {
    "quota_low": { "text": "Only {count} credits remain until {date}.", "values": { "count": { "type": "integer" }, "date": { "type": "date" } } },
    "busy": { "text": "The renderer is busy. Try again later." }
  }
}
```

검사 규칙은 다음과 같다. 하나라도 어긋난 표는 통째로 쓰지 않는다. AIC 는 AI 에게 "표가 검사를 통과하지 못했다" 는 사실만 알리고 까닭은 사람의 화면에 보인다. 검사 코드는 AIC 저장소의 `packages/manifest`(npm 패키지 `aicommunicator-plugin-check`)의 `checkMessageTable` 이다.

| 항목 | 규칙 |
| --- | --- |
| 파일 | UTF-8 JSON, 64KB 까지. 칸은 `format`, `version`, `messages` 셋뿐이다 |
| `format` | `"aic-link-messages/1"` |
| `version` | `1.0.0` 같은 semver |
| `messages` | id 마다 `{ text, values? }`. 1개에서 100개까지. 다른 칸은 받지 않는다 |
| id | `^[a-z][a-z0-9_]{0,63}$` |
| `text` | 영어 문장이고 200자까지. 눈에 보이는 ASCII(0x20 에서 0x7E)만 쓰고 줄바꿈은 없다 |
| 주소 | 넣지 못한다. `://`, `www.`, 글자 사이의 마침표(`a.b`), `@` 를 받지 않는다 |
| 금지 글자 | `<`, `>`, `[`, `]`, 역따옴표, 역슬래시 |
| `{이름}` | `values` 에 적은 이름만 쓰고, 적은 이름은 글에 한 번 이상 나와야 한다. 이름은 `^[a-z][a-z0-9_]{0,31}$` 이다. 짝이 맞지 않는 중괄호는 받지 않는다 |
| `{이름}` 의 앞뒤 | 바로 앞과 뒤는 글의 처음이나 끝, 빈칸, 문장 부호(`,` `;` `!` `?` `(` `)` `'` `"`)여야 한다. 마침표는 `{이름}` 바로 뒤에서 그 뒤가 빈칸이나 글 끝일 때(문장 끝)만 쓴다. 값을 `.`, `/`, `:` 나 다른 `{이름}` 에 붙여 주소를 만들지 못하게 하기 위해서다(예: `Open {s}//{h}.{t}` 는 받지 않는다) |

값의 종류는 다섯이다. 자유 글 값은 없다.

| 종류 | 받는 값 |
| --- | --- |
| `integer` | 정수(JSON 수). JavaScript 의 안전한 정수 범위(-(2^53-1) 에서 2^53-1, `Number.isSafeInteger`)만 받는다. 그 밖의 정수는 읽을 때 값이 바뀔 수 있어 값이 틀린 것으로 다룬다 |
| `number` | 유한한 수 |
| `date` | `YYYY-MM-DD` 나 RFC 3339 의 날짜와 시각. 40자까지이고 달력에 있는 날이어야 한다 |
| `id` | `^[A-Za-z0-9_-]{1,64}$`. 마침표와 `:` 는 받지 않는다. 장면 키나 조각 id 를 가리킬 때 쓴다 |
| `enum` | `{ "type": "enum", "values": [...] }`. 낱말마다 영어 글자와 숫자와 빈칸과 `_-` 로 40자까지, 1개에서 20개까지. 보낸 값은 그 가운데 하나여야 한다 |

AIC 는 값을 넣어 푼 글에 표의 글과 같은 주소 검사를 다시 하고, 걸리거나 400자를 넘으면 값이 틀린 것으로 다룬다("등록하지 않은 메시지 id" 와 같이 글을 만들지 않는다). 수와 날짜 값 안의 소수점(`0.5`, `10:00:00.5Z`)은 주소로 보지 않는다.

**표를 바꾸는 규칙.** 같은 메시지 id 의 뜻이나 값 계약(`values` 의 이름과 종류)이 바뀌면 새 id 를 쓴다. 새 표를 먼저 배포해 사람들이 연결에 넣게 한 뒤에 서버가 새 id 를 보낸다. 응답에는 서버가 기대하는 표의 버전이 없어, 같은 id 를 다른 뜻으로 다시 쓰면 옛 표를 가진 AIC 가 그럴듯한 옛 문장을 AI 에게 줄 수 있기 때문이다. 글만 다듬고 뜻과 값이 같으면 같은 id 를 써도 된다.

### 7.3 결제와 크레딧

결제나 크레딧이 모자라 아무것도 하지 않았으면 `PAYMENT_REQUIRED` 로 거절한다. "아무것도 적용하지 않았다" 를 약속하는 오류다. 일부라도 적용했으면 이 코드를 쓰지 않는다. 작업 일부를 적용한 뒤 크레딧이 떨어지면 `status: "partial"` 과 키마다의 결과(`results`, 적용한 키는 `applied`, 못한 키는 `failed`)를 돌려준다. 까닭을 AI 에게 알리려면 못한 키의 결과에 메시지 표의 `messageId` 를 단다(7.1절).

- `payment` 는 `{ reason, url? }` 이다. `reason` 은 `payment_method_required`(결제 수단이 필요함), `credits_exhausted`(크레딧을 다 씀), `plan_unsupported`(지금 요금제로는 쓸 수 없음) 가운데 하나다.
- `url` 은 결제 화면 주소이고 `https://` 만 받는다. 다른 주소는 출력 스키마에 맞지 않아 어긋난 응답이 된다.
- AIC 는 주소를 AI 에게 주지 않는다. 사람의 외부 연결 화면에 [결제 화면 열기] 로만 보인다(새 창). AI 에게는 "결제가 필요하다(까닭). 사람이 외부 연결 화면에서 확인해야 한다" 만 간다. AIC 의 AI 에게는 결제, 가입, 주소 열기 도구가 없다.
- `aic_describe` 와 `aic_observe` 도 같은 모양으로 거절한다. 이때는 실행 기록이 없으므로 AIC 가 인스턴스마다 마지막 안내 하나를 기억해 사람의 화면에 보인다.

## 8. `aic_observe`

표현의 지금 상태를 돌려준다. `job` 을 주면 그 작업의 상태도 함께 준다. AIC 는 AI 가 요청할 때만 부른다.

입력 스키마:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "externalId": { "$ref": "common#/$defs/identifier" },
    "since": { "anyOf": [{ "$ref": "common#/$defs/identifier" }, { "type": "null" }], "description": "이 version 뒤의 변화만 보고한다. null 이면 서버가 아는 모든 변화" },
    "job": { "$ref": "common#/$defs/identifier" }
  },
  "required": ["protocol", "externalId"],
  "additionalProperties": false
}
```

출력 스키마:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "created": { "type": "boolean", "description": "표현이 실제로 만들어졌는가. 빼면 true. false 면 version, pieces, mapping 이 없어도 된다" },
        "job": {
          "type": "object",
          "properties": {
            "id": { "$ref": "common#/$defs/identifier" },
            "status": { "enum": ["accepted", "running", "done", "partial", "failed", "conflict"] },
            "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
            "message": { "type": "string", "description": "사람이 읽는 글. AIC 는 기록과 사람의 화면에만 두고 AI 에게 주지 않는다" },
            "messageId": { "$ref": "common#/$defs/messageId" },
            "messageValues": { "$ref": "common#/$defs/messageValues" }
          },
          "required": ["id", "status"]
        },
        "version": { "$ref": "common#/$defs/identifier" },
        "checkedAt": { "type": "string", "format": "date-time" },
        "coverage": {
          "type": "object",
          "properties": {
            "complete": { "type": "boolean", "description": "표현 전체를 확인했는가" },
            "unchecked": { "type": "array", "items": { "type": "string" }, "description": "확인하지 못한 범위를 글로" }
          },
          "required": ["complete"]
        },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "reports": { "type": "array", "items": { "$ref": "common#/$defs/report" } }
      },
      "required": ["checkedAt", "coverage", "reports"],
      "if": { "properties": { "created": { "const": false } }, "required": ["created"] },
      "then": { "required": ["job"] },
      "else": { "required": ["version", "pieces", "mapping"] }
    }
  }
}
```

- **아직 만들지 않은 표현.** `aic_send` 가 `accepted` 를 돌려준 뒤 작업이 아직 표현을 만들지 않았으면 `created: false` 와 `job` 을 돌려주고 `version` 은 주지 않는다. 임의의 `version` 을 만들어 주지 않는다. AIC 는 `created: false` 인 관찰에서 버전을 기록하지 않는다.
- **보고 없음과 확인 못 함은 다르다.** 확인한 범위에 변화가 없으면 `reports` 를 비우고 `coverage.complete` 를 `true` 로 한다. 일부를 확인하지 못했으면 `complete` 를 `false` 로 하고 `unchecked` 에 적는다.
- **글로 된 내용을 주면 좋다.** 사람이 고친 글이나 의견은 `content.text` 에 담는다. 그림처럼 글이 아닌 것은 `content.link` 와 `summary` 로 알린다. AIC 와 AI 는 링크가 있다고 그 화면을 확인했다고 기록하지 않는다.
- **새 조각.** 사람이 도구에서 새로 만든 조각은 `kind: "created"` 로 보고하고, 대응을 모르면 `unmappedPieces` 에 둔다.
- **버전의 이어짐.** 보고마다 `basedOn` 과 `after` 를 주면, 관찰 사이에 여러 번 바뀌어도 AIC 가 각 변화가 어느 전송을 바탕으로 한 것인지 찾는다(3.2절).

## 9. 지원 수준

| 지원 | AIC 가 표시하는 것 |
| --- | --- |
| `aic_send` 만 | 보내기만. 갱신과 보고 없음 |
| 더해서 `aic_observe` | 보내기와 관찰. 갱신은 새 표현으로만 |
| 더해서 `aic_update`, `conditionalUpdate: false` | 왕복. 갱신이 사람의 손질을 덮을 수 있음 |
| 넷 모두, `conditionalUpdate: true` | 왕복. 사람의 손질을 덮지 않음 |

## 10. 본보기 서버

제조사가 따라 할 공식 첫 본보기는 AiAkiv 다(999 4.2절, 032 31.1절). AiAkiv 의 MCP 서버에 도구 넷을 더하는 일은 032 의 G 단계가 끝난 뒤에 한다.

아래의 로컬 markdown 폴더 서버는 만들지 않는다. 2절의 규칙(바뀌지 않는 조각 id, 버전, 보고 id, 같은 요청, 늦은 작업)을 서버 하나에 어떻게 옮기는지 보이는 설명용 예로 남긴다. 네트워크와 로그인 없이 왕복의 모든 상황을 보이도록, 표준 입출력(stdio)으로 도는 MCP 서버를 가정한다.

- **표현.** 시작할 때 폴더 하나를 받는다. 표현 하나는 그 폴더 안의 하위 폴더 하나다. `externalId` 는 서버가 만든 글자(`r-` 와 무작위 글자)이고 하위 폴더 이름도 그것이다. 입력으로 받은 글자로 경로를 만들지 않는다. `externalId` 로 폴더를 찾을 때는 허용 글자(영문 소문자, 숫자, `-`)인지와 시작 폴더 안인지를 확인한다.
- **조각.** 키 하나를 파일 하나로 쓴다. 파일 맨 앞의 머리 글에 `id: <무작위 id>` 와 `aic: <키>` 를 적는다. 조각의 `id` 는 이 머리 글의 `id` 다. 파일 이름은 `<순서>-<장면 이름을 정리한 글자>.md` 이고 조각의 `label` 로만 쓴다. 키와 파일 이름은 경로를 만들 때 쓰지 않는다.
- **이름 바꾸기와 순서.** 사람이 파일 이름을 바꿔도 머리 글의 `id` 가 그대로이므로 같은 조각이다. 순서 번호가 바뀌면 `moved`, 이름만 바뀌면 `label` 이 바뀐 `edited` 로 보고한다. 머리 글에 `id` 가 없는 새 파일은 처음 본 관찰에서 `.aic.json` 에 그 경로로 id 를 정해 두고, 다음 `aic_update` 때 머리 글에 적는다. 그 사이에 이름을 바꾸면 추적이 끊겨 `removed` 와 `created` 가 된다. 이 한계를 `meaning` 에 적는다.
- **버전.** 하위 폴더의 `.aic.json` 에 마지막으로 쓴 내용(파일마다 id, 이름, 내용 해시)과 대응, 그때의 `version` 을 둔다. `version` 은 폴더 안 모든 `.md` 파일의 id, 이름, 내용 해시로 만든 해시다. 사람이 파일을 고치면 `version` 이 바뀐다.
- **보고.** `aic_observe` 는 `.aic.json` 과 지금 파일을 견줘 보고를 만든다. 내용이 바뀐 파일은 `edited`, 없어진 파일은 `removed`, 새 파일은 `created` 다. 보고 `id` 는 조각 id 와 바뀐 뒤 내용 해시로 만들어, 같은 변화를 다시 보고하면 같은 `id` 와 같은 내용이 된다. `basedOn` 은 `.aic.json` 의 `version`, `after` 는 지금 `version` 이다. 관찰 사이의 여러 번 고침은 파일마다 한 보고로 모인다. 사람이 고쳤는지 알 수 없으므로 `source` 는 `unknown` 이다. 단, `.aic.json` 에 없는 변화는 모두 AIC 밖에서 생긴 것이므로 `human` 으로 적어도 된다. 어느 쪽인지 `meaning` 에 적는다.
- **대응.** 새 파일의 머리 글에 `aic: s3` 가 있으면 `s3` 의 `split` 조각으로, `aic: [s3, s4]` 면 `combined` 조각으로 대응한다. 머리 글이 없으면 `unmappedPieces` 다.
- **갱신.** `aic_update` 는 `expectedVersion` 이 지금 `version` 과 다르면 `conflict` 다(`conditionalUpdate: true`). 확인과 쓰기는 서버 안에서 한 번에 한다. `combined` 파일의 키 일부만 `apply` 에 있으면 그 키는 `failed` 로 돌려준다(이 본보기는 파일 일부만 바꾸지 않는다).
- **같은 요청.** 받은 `requestId` 와 요청 내용의 해시, 결과를 시작 폴더의 `.aic-requests.json` 에 24시간 남긴다. 그래서 `idempotentRequests: true` 다.
- **늦은 작업.** 시작 설정의 지연 시간으로 흉내 낸다. 지연이 있으면 `aic_send` 가 `accepted` 와 `job` 을 돌려주고, 그 시간이 지나기 전의 `aic_observe` 는 `created: false`, 지난 뒤에는 `done` 이다.
- 응답을 잃는 경우와 일부만 성공하는 경우는 AIC 저장소 안의 시험용 서버가 흉내 낸다. 본보기 서버에는 넣지 않아도 된다.

## 11. 제조사의 자기 점검

AIC 저장소에 점검 도구를 둔다(032 13.1절, 31.5절). 제조사는 자기 서버를 연결 정의 파일(`connections.json`)에 적고 돌린다. 인증 정보는 코어와 같은 `secrets.json` 에서 읽고, 점검의 출력에서 그 값을 지운다. 코어를 켜지 않아도 된다.

```
npm run check:link -- <연결 이름> [--yes] [--data <폴더>]    (AIC 저장소에서)
aic check-link <연결 이름> [--yes] [--data <폴더>]           (설치 패키지에서)
```

- `--data` 를 빼면 저장소에서는 `data/`, 설치 패키지에서는 aic 의 데이터 폴더다. 그 폴더의 `connections.json` 과 `secrets.json` 을 읽는다. `--connections`, `--secrets` 로 파일을 따로 줄 수 있다.
- 점검 도구는 MCP 공식 SDK 의 클라이언트로 붙는다. 응답마다 공개 스키마와 3.5절의 규칙으로 보고, 서버가 `tools/list` 에 선언한 출력 스키마로도 본다. 뒤의 것이 SDK 클라이언트의 자동 검사와 같다.
- **`--yes` 가 없으면 `tools/list` 와 `aic_describe` 만 부른다.** `--yes` 를 주면 그 서버에 시험용 표현을 실제로 만들고 갱신한다. 시험용 꾸러미의 제목은 `AIC check: test bundle, safe to delete` 이고 키는 `s1`, `s2`, `s3` 이다. 점검이 끝난 뒤 그 표현을 지워도 된다. 빈 폴더 같은 시험용 공간에서 돌린다.
- **시험용 꾸러미는 설명의 `limits` 안에 들게 보낸다.** AIC 의 실제 보내기처럼 꾸러미 바이트(`maxBundleBytes`)와 구간 수(`maxSections`)를 모두 보고, 맞지 않으면 구간 수를 줄이고 글을 짧게 한다. 줄였으면 보내기 단계의 까닭에 적는다. 가장 작은 꾸러미(구간 하나, 짧은 글)도 들지 않으면 쓰는 단계를 실패가 아니라 "이 한도로는 점검할 수 없다" 로 건너뛴다. AIC 도 한도를 넘는 꾸러미는 보내지 않기 때문이다.
- 단계마다 `[통과]`, `[실패]`, `[건너뜀]`, `[사람이 확인]` 가운데 하나와 까닭을 한 줄로 적는다. 실패가 하나라도 있으면 종료 코드는 1 이다. 서버가 `support` 에서 밝히지 않은 것은 건너뛰고 그렇게 적는다.
- 서버의 글(`message`, JSON-RPC 오류 글)은 까닭에 그대로 옮긴다. 읽는 사람이 제조사 자신이기 때문이다. 터미널 제어 글자와 줄바꿈만 지운다.

단계는 다음 차례로 돈다.

| 단계 | 확인하는 것 | `--yes` |
| --- | --- | --- |
| 도구 목록과 선언한 스키마 | `aic_describe` 와 `aic_send` 가 있는지, 있는 도구의 입력과 출력 스키마가 공개 스키마(`toolSchemas()`)와 같은지. `description`, `title` 같은 주석 칸은 견주지 않는다. `required`, `enum`, 목록인 `type` 은 차례를 보지 않고 값만 견준다(빠진 값, 더한 값, 값 종류의 변화는 다르다). `prefixItems` 처럼 자리에 뜻이 있는 목록은 차례도 본다 | 필요 없음 |
| 설명 | 출력 스키마와 3.5절의 규칙, `formats` 에 `aic-text/1` 이 있는지, `support.update` 와 `support.observe` 를 밝혔으면 그 도구가 목록에 있는지 | 필요 없음 |
| 버전 고르기와 `UNSUPPORTED_PROTOCOL` | 모르는 버전과 아는 버전을 함께 보내면 아는 것을 고르는지, 모르는 버전만 보내면 `UNSUPPORTED_PROTOCOL` 로 거절하는지 | 필요 없음 |
| 비용 | `costs` 의 값. 칸이 없으면 통과로 적고 AIC 가 `unknown` 으로 다룬다고 알린다 | 필요 없음 |
| 사람이 고르는 설정(`x-aic-chosenBy`) | `options` 에서 표시가 붙은 칸이 4절의 모양인지(칸 이름, `type: "string"`, 선택 키의 `enum`, `required` 에 없음, 맨 위 `properties` 의 칸). 칸마다 선택 키와 이름의 수를 적는다. 표시가 없으면 건너뛴다 | 필요 없음 |
| 메시지 표 | 연결 정의에 `messages` 가 있으면 7.2절의 검사를 통과하는지 | 필요 없음 |
| 보내기와 3.5절의 규칙 | `limits` 안의 시험용 꾸러미 하나로 표현을 만드는지. `accepted`, `running` 이면 `aic_observe` 로 작업이 끝날 때까지 기다린다 | 필요 |
| 진행 중인 같은 요청 | 첫 보내기가 `accepted` 나 `running` 이면, 기다리기 전에 같은 `requestId` 와 같은 내용을 한 번 더 보내 같은 `job` 과 같은 표현을 돌려주는지. `idempotentRequests` 가 `true` 일 때만 돌고, 첫 보내기가 바로 끝났으면 건너뛴다 | 필요 |
| 끝난 뒤 같은 요청 | 첫 보내기(늦은 작업이면 그 작업)가 끝난 뒤 같은 `requestId` 와 같은 내용을 다시 보내 처음과 같은 표현을 돌려주는지. `idempotentRequests` 가 `true` 일 때만 돌고, 작업이 끝나지 않았으면 건너뛴다 | 필요 |
| 같은 `requestId` 에 다른 내용 | `INVALID_REQUEST` 로 거절하는지. `idempotentRequests` 가 `true` 일 때만 돈다 | 필요 |
| 관찰 | 두 번 관찰해 출력 스키마와 규칙을 지키는지, 같은 보고 `id` 가 같은 내용인지 | 필요 |
| 갱신 | 지금 `version` 을 `expectedVersion` 으로 보내 키 하나를 바꾸고, `version` 이 바뀌는지 | 필요 |
| 틀린 `expectedVersion` 의 `conflict` | `conditionalUpdate` 가 `true` 면 아무것도 적용하지 않고 `conflict` 와 지금 `version` 을 돌려주는지 | 필요 |
| 밝힌 지원과 `UNSUPPORTED`(remove) | `support.remove` 가 `false` 면 `remove` 를 `UNSUPPORTED` 로 거절하는지, `true` 면 그 키를 빼는지. 밝힌 지원을 `UNSUPPORTED` 로 거절하면 실패다 | 필요 |
| 사람이 고른 설정을 넣은 보내기 | 사람이 고르는 칸마다 첫 선택 키를 `options` 에 넣어 새 `requestId` 로 시험용 꾸러미를 한 번 더 보내고, 서버가 받는지. 시험용 표현이 하나 더 생기고 그 id 를 적는다. 고르지 않은 것(칸 없이)의 보내기는 보내기 단계가 본다. 고르는 칸이 없으면 건너뛴다 | 필요 |
| 오류 모양과 `isError` | 점검 동안 받은 오류 응답이 모두 `isError: true` 와 오류 모양인지. `--yes` 면 없는 `externalId` 를 관찰해(관찰이 없으면 갱신해) `NOT_FOUND` 인지도 본다 | 일부 |
| 응답의 `messageId` | 응답에 온 `messageId` 와 `messageValues` 가 연결의 메시지 표에서 글로 풀리는지. 표가 없는 연결에 `messageId` 를 보내도 실패다 | 일부 |

자동으로 할 수 없는 것은 `[사람이 확인]` 으로 적고 방법을 한 줄로 안내한다.

- `idempotentRequests` 가 `true` 면, 서버를 다시 켠 뒤에도 같은 `requestId` 와 같은 내용에 처음과 같은 `externalId` 를 돌려주는지.
- `update`, `conditionalUpdate`, `jobs` 가 모두 `true` 면, 큐에서 기다린 갱신이 그 사이 사람이 고친 표현에서 실제로 시작할 때 `conflict` 로 끝나는지.
- `observe` 가 `true` 면, 사람이 도구에서 표현을 고친 뒤 보고 `id` 와 내용이 유지되고 `basedOn` 과 `after` 가 이어지는지.

점검을 통과한 서버만 AIC 의 연결 목록에서 "왕복" 으로 표시한다는 약속은 안정 버전에서 정한다.
