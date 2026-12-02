# aicommunicator 모듈 설계: 첫 한 바퀴의 1단계

- 작성일: 2026-11-01
- 작성: Claude(Opus 5.5)
- 앞 문서: [011 세부 설계: 첫 한 바퀴](011_first_loop_detail_design.md). 011 은 [012](012_fable_review_first_loop.md)의 결론과 999 의 결정대로 고친 것이다
- 현재 결정: [999 확정 기록](999_decisions.md)
- 2026-11-01 rawdev 가 Opus 에게 맡겼다(Fable 을 거쳐 전함). 검토는 Fable 이 012 의 결론과 견주어 한다.
- 이 문서는 011 13절의 1단계(코어, SQLite, 스토리 플러그인 논리, MCP, 읽기만 하는 화면)를 실제로 만들 수 있을 만큼 모듈을 나눈다. 코드는 아직 쓰지 않는다. 아래의 인터페이스는 TypeScript 꼴로 적었지만 모양을 보이기 위한 것이고, 구현할 때 이름과 칸은 바뀔 수 있다.

## 1. 원칙

- **011 의 경계를 그대로 모듈의 경계로 쓴다.** 코어는 플러그인 내용의 뜻을 모르고, 플러그인은 DB 를 모른다(011 12.3절). 둘 사이는 `protocol` 모듈의 형식으로만 오간다.
- **기본 스토리 플러그인도 제3자와 같은 방법으로 돈다.** 코어가 스토리 플러그인을 직접 불러 쓰는 경로를 만들지 않는다(010 12절, 011 2.1절).
- **정해진 정책은 한 곳에 둔다.** 999 가 정한 것(AI 가 묻지 않고 풀 수 있는 범위, 참여자 하나가 AI 몫 하나, 기술 조합)은 각각 한 모듈의 한 함수나 한 구현에 모은다. 정책이 바뀌어도 그 하나만 고친다.
- **1단계에 쓰지 않는 기능도 저장 구조와 인터페이스에는 둔다.** 결과물, 선택, 사람의 화면 편집은 2단계와 3단계에 만들지만, 표와 함수의 모양은 지금 정한다(011 1절).

## 2. 모듈 목록

### 2.1 한눈에

```mermaid
flowchart TB
    subgraph clients[바깥]
        AI[AI 대화창]
        Browser[브라우저]
    end
    subgraph core[aic-core 프로그램]
        MCP[mcp-server]
        Host[host-server]
        Auth[auth]
        Engine[engine]
        Reads[reads]
        Merge[merge]
        History[history]
        Refs[refindex]
        Store[store]
        Runner[plugin-runner]
        Gen[generation]
    end
    subgraph shared[공유 패키지]
        Protocol[protocol]
        SDK[plugin-sdk]
    end
    Story[plugin-story]
    UI[host-ui]
    Bridge[stdio-bridge]

    AI --> Bridge --> MCP
    AI --> MCP
    Browser --> UI --> Host
    MCP --> Auth
    Host --> Auth
    MCP --> Engine
    Host --> Engine
    MCP --> Reads
    Host --> Reads
    Engine --> Merge
    Engine --> Runner
    Engine --> History
    Engine --> Gen
    Reads --> History
    Reads --> Runner
    Merge --> History
    Merge --> Refs
    History --> Store
    Refs --> Store
    Runner --> Story
    Story --> SDK
    SDK --> Protocol
```

### 2.2 모듈과 책임

| 모듈 | 패키지 | 책임 | 1단계에서 |
| --- | --- | --- | --- |
| protocol | 공유 | 요청과 응답, record, 변경, 참조, 오류 코드, 호스트 연결 계약의 형식. JSON 을 정해진 순서로 적는 함수(`canonicalJson`) | 만든다 |
| plugin-sdk | 공유 | 플러그인 작성용 타입과 도우미. 순서 값 만들기(`orderBetween`), 글 속 표시 읽고 쓰기(`parseMarks`, `formatMarks`), 플러그인 시험 도구 | 만든다 |
| store | 코어 | SQLite 접근, 표, 한 저장 작업(transaction), 작업 안의 id 발급 | 만든다 |
| history | 코어 | revision 과 history(branches) 기록, overlay 계산과 재구성, 과거 보기, 같다와 다르다의 비교 | 만든다 |
| refindex | 코어 | 참조 색인의 저장과 조회, `extractRefs` 결과의 보관, 색인 다시 만들기 | 만든다 |
| merge | 코어 | revision 단위 합치기, 부딪힘과 알림의 판정, 반영 기록, 부딪힘을 푼 뒤 다시 이어 가기 | 만든다. 시험용 두 번째 참여자로 확인한다 |
| engine | 코어 | 요청 하나의 처리 순서(011 9.2절의 여섯 단계), 기준 검사, 보정 정책의 검사, 응답 조립 | 만든다 |
| reads | 코어 | `read_concept`, `read_changes`, `read_history` 의 조립, 기준 revision 의 계약(011 11.2절) | 만든다 |
| plugin-runner | 코어 | QuickJS 실행기, 호출마다 새 실행 문맥, 시간과 메모리 한도, 플러그인 패키지 읽기와 digest 확인 | 만든다 |
| auth | 코어 | 참여자와 접속 키, 요청자 식별, Origin 검사 | 만든다 |
| generation | 코어 | 생성의 시작과 끝, 결과물과 blob 저장, 선택 | 3단계. 표와 인터페이스만 둔다 |
| mcp-server | 코어 | MCP 도구 정의와 도구 설명 문구, 요청을 engine 과 reads 로 넘김, 응답의 글 모양 | 만든다 |
| host-server | 코어 | 브라우저용 HTTP API, Server-Sent Events, 호스트 화면과 플러그인 화면 파일 내주기 | 만든다. 조작 경로도 1단계부터 연다(5.2절) |
| host-ui | 브라우저 | 호스트 화면. 플러그인 화면 iframe 을 올리고, 호스트 연결의 브라우저 쪽을 구현 | 만든다. 읽기만 한다 |
| plugin-story | 플러그인 | 스토리 목록의 논리(`describe`, `initialize`, `validate`, `project`, `plan`, `extractRefs`, `resolveTarget`)와 화면 | 논리는 만든다. 화면은 읽기만 한다 |
| stdio-bridge | 별도 프로그램 | 표준 입출력만 쓰는 AI 대화창을 127.0.0.1 의 MCP HTTP 연결로 이어 줌 | 만든다 |

## 3. 공유 패키지

### 3.1 protocol

코어와 플러그인과 화면이 함께 쓰는 형식만 둔다. 동작하는 코드는 `canonicalJson` 과 형식 검사뿐이다.

```ts
type RecordId = string;          // "n1", "s3", "p1", "mp1" 처럼 앞 글자들과 숫자
type RevisionId = string;        // "h17". 작업 안에서 history 와 상관없이 차례로 붙는다
type ParticipantId = string;

interface RecordValue {
  id: RecordId;
  type: string;                  // 플러그인이 정한 종류. 코어는 뜻을 모른다
  owner: RecordId;               // 소유 인스턴스 "p1". 인스턴스 record 는 코어 몫
  content: unknown;              // 직렬화할 수 있는 내용
}

interface Change {               // plan 이 내는 변경 하나
  id: RecordId | TempName;       // 새 record 는 "$사실" 같은 임시 이름
  type: string;
  after: unknown | null;         // null 이면 지움
  refs?: { [role: string]: RecordId | TempName };   // 위치 참조. 내용 참조는 넣지 않는다
}

interface ContentRef { from: RecordId; to: RecordId; kind: string }   // extractRefs 의 결과

interface Notice { kind: "position_moved" | "position_removed" | "ref_changed" | "display_text_differs";
                   record: RecordId; by?: ParticipantId; detail?: unknown }

type ErrorCode = "STALE_BASE" | "INVALID_INPUT" | "INVALID_STATE" | "CONFLICT"
               | "TARGET_NOT_FOUND" | "UNSUPPORTED_CAPABILITY" | "INCOMPATIBLE_VERSION"
               | "PERMISSION_DENIED" | "RESOURCE_LIMIT" | "PLUGIN_FAILURE" | "REQUEST_ID_REUSED";
```

호스트 연결 계약(011 2.2절)도 여기에 둔다. 브라우저 호스트와 나중의 MCP Apps 가 같은 계약을 구현한다.

```ts
interface HostConnection {
  readConcept(scope?: Scope): Promise<ConceptView>;          // 기준 revision 을 함께 돌려준다
  applyOperation(req: OperationRequest): Promise<OperationResponse>;   // 1단계 호스트는 쓰지 않는다
  sendSelection(sel: SelectionInput): Promise<SelectionId>;  // 3단계
  onChange(listener: (rev: RevisionId) => void): Unsubscribe;
  capabilities(): Promise<HostCapabilities>;
}
```

### 3.2 plugin-sdk

플러그인을 만드는 사람이 쓰는 것이다. 코어도 시험에서 같은 도우미를 쓴다.

- `orderBetween(left?: string, right?: string): string` 은 정렬 키 두 개(순서 값, 공백, id) 사이에, 어떤 새 id 를 붙여도 그 사이에 드는 새 순서 값을 낸다(011 5.2절). 016 4.3절의 구성을 쓰고, 공백으로 끝나는 값은 내지 않는다.
- `sortKey(order: string, id: RecordId): string` 은 정렬 키를 만든다. 글자 비교는 코드 단위의 고정 순서로 하고 언어 설정을 쓰지 않는다.
- `parseMarks(text: string): Segment[]` 와 `formatMarks(segments, names): string` 은 `[철수](n1)` 과 `[장면 1](s1)` 모양과 저장 형식(011 5.3절)을 오간다. node 표시는 이름과 다를 때만 표시 글자를 남기고, 틀 표시는 표시 글자를 남기지 않는다.
- `PluginLogic` 타입(4.7절)과, 플러그인을 코어 없이 시험하는 작은 도구(같은 입력을 두 번 넣어 같은 결과인지, `extractRefs` 가 내용과 맞는지)를 둔다.

## 4. 코어 모듈

### 4.1 store

SQLite 를 감싼다. 다른 모듈은 SQL 을 쓰지 않고 store 의 함수만 쓴다. 나중에 서버 DB 로 옮길 때 이 모듈만 바꾼다(011 2절).

```ts
interface Store {
  transaction<T>(documentId: string, work: (tx: Tx) => T): T;   // 작업 하나의 쓰기는 하나씩 차례로
}
interface Tx {
  nextId(prefix: string): RecordId;                 // 작업 안에서 차례로. 지운 id 는 다시 쓰지 않는다
  nextRevisionId(): RevisionId;
  // 표마다 읽고 쓰는 함수. 이름은 8절의 표를 따른다
}
```

- 쓰기는 작업마다 하나씩 처리한다. engine 의 요청 하나가 transaction 하나다. 거절되면 transaction 을 버려 아무것도 남기지 않는다(011 9.2절).
- id 발급은 transaction 안에서 한다. 그래야 거절된 요청이 id 를 써 버리지 않는다. 다만 지운 id 를 다시 쓰지 않는다는 규칙만 지키면 되므로, 버린 transaction 이 받은 번호가 비는 것은 괜찮다.

### 4.2 history

revision 과 각자의 history 를 다룬다. 끝 상태를 계산하는 곳이 여기 하나다.

```ts
interface History {
  commonEnd(tx: Tx): RevisionId;
  participantEnd(tx: Tx, p: ParticipantId): RevisionId;
  lastApplied(tx: Tx, p: ParticipantId): RevisionId;            // 공통에 반영된 마지막 revision
  pendingRevisions(tx: Tx, p: ParticipantId): Revision[];        // lastApplied 뒤의 것, 순서대로
  view(tx: Tx, p: ParticipantId): StateView;                     // 공통 끝 상태 위에 그 참여자의 overlay
  pastView(tx: Tx, common: RevisionId, participantEnd: RevisionId): StateView;   // 과거 보기와 생성 기준
  appendParticipantRevision(tx: Tx, p: ParticipantId, r: NewRevision): RevisionId;
  appendCommonRevision(tx: Tx, r: NewRevision, applied: AppliedEntry[]): RevisionId; // 합치기와 보정
  sameAsCommon(tx: Tx, p: ParticipantId): boolean;              // 011 9.3절
  rebuild(tx: Tx): RebuildReport;                                // changes 와 merges 로 다시 만들어 비교
}
```

- records(공통 끝 상태)와 overlays 는 history 가 관리하는 캐시다. 다른 모듈은 `view` 로만 상태를 읽는다.
- overlay 는 `pendingRevisions` 를 지금 공통 끝 상태 위에 차례로 얹어 만든다(011 8절). 공통이 앞으로 가면 overlays 캐시를 다시 계산한다.
- 저장된 참여자 revision 의 부모는 고쳐 쓰지 않는다. 부모는 어디서 왔는지, merges 의 반영 기록은 무엇을 채택했는지를 나타낸다.
- `sameAsCommon` 은 그 참여자가 보는 상태의 모든 record 를 `canonicalJson` 으로 공통 끝 상태와 견준다.

### 4.3 refindex

내용 참조의 색인을 다룬다(011 5.4절).

```ts
interface RefIndex {
  record(tx: Tx, rev: RevisionId, refs: ContentRef[], extractorVersion: string): void;
  refsFrom(tx: Tx, view: StateView, id: RecordId): ContentRef[];
  refsTo(tx: Tx, view: StateView, id: RecordId): ContentRef[];   // 이 record 를 가리키는 것
  rebuild(tx: Tx, runner: PluginRunner): RebuildReport;          // 맞는 추출기가 없으면 덮어쓰지 않고 알린다
}
```

- 색인은 revision 마다, 추출에 쓴 플러그인 버전과 함께 저장한다. 그래서 merge 는 플러그인 코드를 돌리지 않고 이 색인만으로 참조 부딪힘을 찾는다(011 9.3절). rawdev 가 바란 "node, relation, history 만으로" 가 이 모듈과 merge 에서 이루어진다.
- 위치 참조는 refindex 가 아니라 changes 표의 칸에 있다. merge 가 changes 에서 직접 읽는다.

### 4.4 merge

011 9.2절의 3번(합치기)과 9.4절(부딪힘을 푼 뒤 다시 이어 가기)을 맡는다.

```ts
interface Merge {
  mergeUpTo(tx: Tx, requester: ParticipantId, base: RevisionId): MergeResult;
  resolve(tx: Tx, conflictIds: string[], correction: ResolvedState, cause: Cause): MergeResult;
}
interface MergeResult {
  mergeRevision?: RevisionId;          // 공통에 넣은 합치기 revision. 넣은 것이 없으면 없음
  applied: AppliedEntry[];             // 넣은 참여자 revision 들과 "원래 내용으로" 인지 "보정으로" 인지
  heldFrom?: { participant: ParticipantId; revision: RevisionId };   // 처음 부딪혀 멈춘 곳
  conflicts: Conflict[];
  notices: Notice[];
}
```

- `mergeUpTo` 는 요청자가 아닌 참여자마다, `pendingRevisions` 가운데 base 까지의 것을 순서대로 넣어 보다가 처음 부딪히는 revision 에서 멈춘다. 한 revision 은 통째로 넣거나 통째로 남긴다.
- Y 의 revision 하나를 넣을 때 견주는 대상은 둘이다. 그 revision 이 만들어진 뒤 공통에 들어온 변경, 그리고 요청자 X 의 overlay(아직 반영되지 않은 X 의 revision 들)다(011 9.2절 3번). 뒤의 것을 빼면 사람이 고친 줄을 AI 의 옛 변경이 덮는다.
- 부딪힘 판정은 세 가지만 본다. 같은 record 를 서로 다른 내용으로 바꿨는가(`canonicalJson` 비교), 내용 참조로 가리키는 record 를 다른 쪽이 지웠는가(refindex), 그리고 위치 참조로 삼은 record 가 지워지거나 옮겨졌는가(알림). 판정은 저장된 데이터만으로 하고 플러그인을 부르지 않는다.
- 부딪힘은 이벤트에서만 찾아진다. 읽기는 이벤트가 아니므로 merge 를 부르지 않는다. 사람 하나와 AI 하나에서는 어느 쪽의 다음 요청이 곧 오므로, AI 는 다음에 읽을 때 부딪힘을 받는다(011 9.4절).
- `resolve` 는 보정 revision 을 공통에 넣고, 처리된 양쪽의 원래 revision 전체를 반영 기록에 "보정으로 처리됨" 으로 적는다. 다음 `mergeUpTo` 는 그 다음 revision 부터 본다. 양쪽 revision 이 사람이 검토한 그대로인지는 engine 이 먼저 확인한다.

### 4.5 engine

요청 하나의 처리 순서를 갖는 유일한 모듈이다. 6절의 처리 흐름이 여기에 있다.

```ts
interface Engine {
  apply(ctx: RequestContext, req: OperationRequest): OperationResponse;
  restore(ctx: RequestContext, req: RestoreRequest): OperationResponse;
  beginGeneration(ctx: RequestContext, req: GenerationRequest): GenerationStart;   // 3단계
  changeInstance(ctx: RequestContext, req: InstanceRequest): OperationResponse;
}
interface RequestContext {
  documentId: string;
  participant: ParticipantId;    // auth 가 정한다. 요청 본문의 이름은 쓰지 않는다
  tool?: { name: string; model?: string };   // revision 에 남긴다(999 3절)
}
```

정책은 세 함수로 따로 둔다.

- `checkBase(tx, participant, base)` 는 기준 검사다. 기준은 그 참여자 history 의 끝보다, 그리고 그 참여자가 앞선 성공 요청에서 합치기에 쓴 기준보다 앞설 수 없다(011 9.2절 2번).
- `checkResolution(tx, conflicts, correction, cause)` 는 보정이 999 3절의 범위 안인지 본다. AI 가 자기 변경을 철회하는 것과, 사람의 변경은 그대로 두고 자기 변경을 함께 남기는 것은 통과한다. 검사는 칸 단위다. 부딪힘마다 사람 쪽 revision 이 바꾼 칸의 바뀐 뒤 값(record 를 지웠으면 지웠다는 것)이 보정 결과에 그대로 있는지 보고, 그대로 있지 않으면 요청의 원인에 사람의 선택(화면에서 고른 것, 또는 옮겨 적은 사람의 말)이 있을 때만 통과한다(011 9.4절). 사람이 바꾼 칸은 changes 의 바뀌기 전과 바뀐 뒤를 칸마다 견주어 얻는다. 이 범위가 다시 바뀌면 이 함수와 mcp-server 의 도구 설명 문구를 함께 고친다(11절).
- `checkInstanceChange(tx, instance)` 는 인스턴스 버전 바꾸기의 조건이다. 그 인스턴스 record 자체와 그 인스턴스가 소유한 record 에, 아직 공통 history 에 반영되지 않은 변경이나 풀리지 않은 부딪힘이 어느 참여자에게도 없어야 통과한다(011 9.2절 마지막 단락). 확인과 바꾸기는 같은 transaction 이다. 1단계에는 인스턴스를 바꾸는 요청이 오지 않지만(011 11.1절) 함수의 모양은 지금 둔다.

조작이 하나도 없는 `apply_operation` 은 `INVALID_INPUT` 으로 거절한다(011 11.1절). 합치기만 하고 자기 revision 은 만들지 않는 요청은 두지 않는다. 예외는 `begin_generation` 이다. 같은 사건의 순서(재전송, 기준 검사, 합치기)를 지나지만 revision 을 만들지 않고, 생성과 재료 글이라는 저장 결과를 남긴다. 3단계 구현에서 생성은 engine 이 아니라 generation 모듈에 있고, engine 의 `event` 를 같이 쓴다(030 3.1절).

### 4.6 reads

읽기는 이벤트가 아니므로 transaction 안에서 읽기만 한다.

```ts
interface Reads {
  readConcept(ctx: RequestContext, scope?: Scope, form?: "text" | "json"): ConceptView;
  readChanges(ctx: RequestContext, since: RevisionId): ChangesView;
  readHistory(ctx: RequestContext, at: RevisionId | RecordId): HistoryView;
}
interface ConceptView {
  base: RevisionId;              // 다음 조작의 기준으로 쓸 수 있는 값
  scope: ScopeDescription;       // 무엇을 읽었고 무엇을 뺐는지
  body: string | unknown;        // plugin 의 project 결과
  myPending: PendingChange[];    // 아직 공통 history 에 반영되지 않은 내 변경
  othersPending: PendingChange[];// 다른 참여자의 것. 범위와 상관없이 작업 전체에서 모은다
  notices: Notice[];
  conflicts: Conflict[];
}
```

- `base` 는 011 11.2절의 계약을 지킨다. 상태와 변경 목록을 같은 transaction 에서 읽으므로 같은 때를 가리킨다. 범위를 좁히든 전체를 읽든 `othersPending` 은 작업 전체에서 모으고 자르지 않으며, 늘 `base` 를 준다(011 11.2절). 응답이 커지는 것은 첫 한 바퀴에서 걱정할 크기가 아니고, 커지면 `readChanges` 로 나눠 읽는다.
- `readChanges` 는 `since` 뒤의 새 변경과, 그 전부터 남아 있는 내 변경을 나눠 돌려준다(011 11.1절).
- 글 모양은 플러그인의 `project` 가 만든 본문 앞뒤에, reads 가 머리(작업, 화면, 기준, 범위)와 끝 목록(내 변경, 다른 참여자의 변경, 알림, 부딪힘, 지금 선택)을 붙여 만든다. 줄 옆의 `*` 표시는 reads 가 내 변경 목록을 `project` 에 넘겨 플러그인이 단다.

### 4.7 plugin-runner

플러그인 논리를 격리된 실행기에서 부른다. 코어의 다른 모듈은 플러그인을 이 모듈로만 부른다.

```ts
interface PluginRunner {
  load(pkg: PluginPackage): LoadedPlugin;                // manifest 확인, digest 계산
  call<K extends keyof PluginLogic>(plugin: LoadedPlugin, fn: K, input: unknown, limits: Limits): unknown;
}
interface PluginLogic {
  describe(): Description;
  initialize(input: InitInput, ctx: CallContext): Change[];
  plan(state: StateSnapshot, op: OperationInput, ctx: CallContext): PlanResult;   // changes, summary
  validate(candidate: StateSnapshot, changed: RecordId[]): Violation[];
  project(state: StateSnapshot, scope: Scope, mine: PendingChange[]): ProjectResult;
  extractRefs(record: RecordValue): ContentRef[];
  resolveTarget(state: StateSnapshot, target: TargetRef): ResolvedTarget;
}
interface CallContext { tempNames: string[] }   // 시각과 난수는 주지 않는다
```

- 호출마다 새 실행 문맥을 만들고, 호출이 끝나면 버린다. 모듈 전역 변수에 상태가 남아도 다음 호출에 넘어가지 않는다(011 2.1절).
- 실행기 버전을 고정하고, 그 버전을 revision 과 색인에 남긴다. 실행 시간과 메모리와 반환 크기에 한도를 둔다. 한도를 넘으면 `RESOURCE_LIMIT` 이나 `PLUGIN_FAILURE` 로 거절하고 코어 상태는 그대로다.
- `StateSnapshot` 은 plan 이 도는 상태(011 12.2절)를 직렬화한 것이다. 첫 한 바퀴는 작업이 작으므로 상태 전체를 넘긴다. 작업이 커지면 필요한 record 만 넘기는 방법을 뒤에 정한다. 이것은 실행기와 플러그인 사이의 일이라 다른 모듈은 바뀌지 않는다.
- QuickJS 를 다른 실행기로 바꾸게 되더라도 이 모듈 안의 일이다.

### 4.8 auth

- 참여자(participants)와 접속 키(access_keys)를 나눠 다룬다. 요청이 오면 키로 참여자를 찾아 `RequestContext` 를 만든다. 참여자 하나가 AI 몫 하나이고, 같은 키나 그 참여자의 다른 키로 다른 도구가 붙어도 같은 참여자다(999 3절).
- 도구와 모델 이름은 MCP 연결의 초기화 정보에서 받아 `RequestContext.tool` 에 넣는다. 이것은 기록용이고 권한에 쓰지 않는다.
- 127.0.0.1 연결도 Origin 을 검사하고 키 없이는 열지 않는다.
- 코어를 처음 켜면 사람 참여자 하나와 AI 참여자 하나, 각자의 키를 만든다. 사람의 키는 브라우저 주소에, AI 의 키는 MCP 설정 안내에 넣는다.

### 4.9 generation

3단계에 만든다. 1단계에는 표(generations, artifacts, blobs, selections)와 engine 의 `beginGeneration` 함수 이름만 두고, 부르면 `UNSUPPORTED_CAPABILITY` 로 답한다. 표를 미리 두는 것은 3단계에서 history 구조를 고치지 않기 위해서다.

## 5. 바깥과 잇는 모듈

### 5.1 mcp-server

- 011 11.1절의 도구를 정의한다. 1단계에 여는 도구는 `list_documents`, `create_document`, `describe_document`, `read_concept`, `read_changes`, `apply_operation`, `restore`, `read_history` 다. `read_selection`, `begin_generation`, `finish_generation` 은 3단계에 연다.
- 도구 설명 문구는 이 모듈에 모은다. "작업을 시작할 때 `read_changes` 를 먼저 부른다", "조작을 이어 보낼 때는 앞 응답의 revision 을 다음 기준으로 쓴다", 글 속 표시를 쓰는 법이 여기에 있다. 0단계 실험에서 고친 문구는 이 모듈만 바꾸면 반영된다.
- 도구의 응답은 reads 와 engine 의 결과를 글로 바꾼 것이다. 성공이든 실패든 사람에게 말할 수 있는 요약 한 줄을 둔다(011 11.3절).
- 전송은 127.0.0.1 의 Streamable HTTP 하나다. 표준 입출력은 stdio-bridge 가 이어 준다.

### 5.2 host-server 와 host-ui

- host-server 는 브라우저에 HTTP API 와 Server-Sent Events 를 준다. 새 revision 이 저장되면 열린 화면에 revision id 만 알린다. 화면은 알림을 받으면 `readConcept` 로 전체를 다시 읽는다(011 11.2절). 끊긴 뒤에도 다시 읽는다.
- host-ui 는 호스트 연결(3.1절)의 브라우저 쪽 구현이다. 플러그인 화면을 sandbox 와 통신 제한 정책(CSP)을 단 iframe 에 올리고, iframe 과는 `postMessage` 로만 이야기한다. 받은 메시지는 모두 형식을 검사한다.
- host-server 는 1단계부터 조작 경로(`applyOperation`)를 연다. 1단계의 host-ui 는 읽기만 하므로 그것을 부르지 않고, 8.2절의 시험용 참여자가 부른다. 조작 경로는 auth 와 engine 의 같은 경로를 지나며(011 2.2절), 시험 전용 우회 경로는 따로 만들지 않는다. 다른 참여자가 바꾼 것의 표시(011 3.2절)는 1단계부터 보인다.

### 5.3 plugin-story

- 논리는 `PluginLogic` 을 구현한다. 011 5절과 6절의 record, 조작, 검사가 여기에 있다. 순서 값과 글 속 표시는 plugin-sdk 의 도우미를 쓴다.
- 1단계의 화면은 사실, 장면, 인물과 장소, 메모를 보여 주기만 한다. 편집과 메모 끌기는 2단계다.
- 메모 record(m1, mp1)와 조작은 1단계부터 논리에 넣는다. AI 는 1단계부터 메모를 쓸 수 있어야 0단계의 한 바퀴를 실제 도구로 돌릴 수 있다.

## 6. 요청 하나의 처리 흐름

AI 가 `apply_operation` 을 보낼 때의 흐름이다. `restore` 와 인스턴스 요청도 같은 흐름을 따르고, 4번의 plan 이 다르다. 인스턴스를 바꾸는 요청은 2번 뒤에 `checkInstanceChange` 를 더 거친다.

```mermaid
sequenceDiagram
    participant AI
    participant MCP as mcp-server
    participant Auth as auth
    participant Eng as engine
    participant St as store
    participant Mg as merge
    participant Run as plugin-runner
    participant H as history
    participant RI as refindex

    AI->>MCP: apply_operation(base, steps, requestId)
    MCP->>Auth: 키로 참여자 찾기
    Auth-->>MCP: RequestContext
    MCP->>Eng: apply(ctx, req)
    Eng->>St: transaction 시작
    Eng->>St: 1. requests 에서 requestId 찾기
    alt 이미 있음
        Eng-->>MCP: 원래 응답
    end
    Eng->>Eng: 2. checkBase
    Eng->>Mg: 3. mergeUpTo(요청자, base)
    Mg->>H: pendingRevisions, 공통 끝 상태
    Mg->>RI: 참조 색인으로 부딪힘 판정
    Mg-->>Eng: MergeResult
    Eng->>H: view(요청자)
    Eng->>Run: 4. plan(상태, 조작)
    Run-->>Eng: changes, 위치 참조
    Eng->>Eng: 다섯 가지 처리(STALE_BASE, 위치 기준, 실행 전제)
    Eng->>Run: 5. validate(후보 상태), extractRefs(바뀐 record)
    Eng->>H: appendParticipantRevision
    Eng->>RI: record(색인, 추출기 버전)
    Eng->>St: requests 에 응답과 합치기에 쓴 기준 저장
    Eng->>St: transaction 끝
    Eng-->>MCP: 6. OperationResponse
    MCP-->>AI: 요약과 revision
    Note over Eng,St: transaction 이 끝난 뒤 host-server 가 SSE 로 revision 을 알린다
```

- 1번부터 5번까지가 한 transaction 이다. 어디서든 거절되면 transaction 을 버린다. 3번에서 만든 합치기 revision 도 함께 사라지므로, 거절된 요청이 공통을 앞으로 보내는 일은 없다(011 9.2절).
- 플러그인 호출(4번, 5번)은 transaction 안에서 일어난다. Node 는 한 스레드이고 SQLite 접근이 동기이므로, 플러그인을 transaction 밖에서 불러도 그동안 다른 일을 하지 못한다. 그러니 안에 두어 "거절되면 아무것도 남지 않는다" 를 단순하게 지킨다. 호출마다 시간 한도를 몇 초로 작게 두고, 한 요청의 plan, validate, extractRefs 를 합친 상한도 둔다. 넘으면 `RESOURCE_LIMIT` 으로 거절한다. 원격 서버에 올려 작업이 여럿이 되면 다시 본다(011 2절).
- 임시 이름은 5번에서 store 의 `nextId` 로 진짜 id 가 되고, 응답의 `ids` 에 대응이 들어간다.
- SSE 알림은 transaction 이 끝난 뒤에 보낸다. 끝나지 않은 revision 을 알리지 않기 위해서다.

## 7. 저장 표와 모듈

| 표(011 8절) | 쓰는 모듈 | 읽는 모듈 |
| --- | --- | --- |
| documents | engine(`create_document`) | reads, mcp-server |
| participants, access_keys | auth | auth, reads |
| branches | history | history, merge, engine(기준 검사) |
| revisions | history | history, reads |
| changes | history | history, merge(위치 참조), reads |
| ref_index | refindex | refindex, merge |
| merges | history(merge 가 부름) | history, merge |
| records | history | history |
| overlays | history | history |
| conflicts | merge | merge, engine, reads |
| requests | engine | engine |
| generations, artifacts, blobs, selections | generation | generation, reads |

- records 와 overlays 는 history 만 쓰고 읽는다. 다른 모듈은 `view` 를 거친다. 그래야 캐시와 history 가 어긋날 곳이 한 모듈뿐이다.
- 인스턴스 record(p1)는 records 에 있지만 engine 의 `changeInstance` 만 바꾼다. 플러그인의 plan 이 낸 변경에 인스턴스 record 가 있으면 engine 이 거절한다(011 5.1절).

## 8. 시험 전략

### 8.1 모듈마다의 시험

| 모듈 | 시험 |
| --- | --- |
| protocol | `canonicalJson` 이 키 순서와 상관없이 같은 글을 낸다. 형식 검사가 잘못된 요청을 거른다 |
| plugin-sdk | `orderBetween` 의 성질 시험. 무작위 경계 쌍과 경계 없는 경우에 어떤 새 id 를 붙여도 사이에 들고, 공백으로 끝나지 않는다. 연속 삽입 때 키 길이가 얼마나 느는지 잰다. `parseMarks` 와 `formatMarks` 를 오가도 내용이 같다 |
| store | transaction 을 버리면 아무것도 남지 않는다. id 를 다시 쓰지 않는다 |
| history | `rebuild` 가 records 와 overlays 와 같다. 합치기 revision 과 보정 revision 을 지나도 같다. 과거 보기가 두 revision 으로 정확히 복원된다 |
| refindex | 색인이 원본에서 다시 만든 것과 같다. 맞는 추출기가 없으면 덮어쓰지 않고 알린다 |
| merge | 아래 8.2절의 합치기 사례 |
| engine | 아래 8.2절의 기준과 재전송 사례, `checkResolution` 의 세 경우 |
| reads | 범위를 좁힌 읽기도 다른 참여자의 변경 전체를 담는다. 상태와 목록이 같은 때를 가리킨다 |
| plugin-runner | 8.3절의 결정성 시험 |
| auth | 키 없이, 또는 다른 Origin 에서 온 요청을 거절한다. 키를 바꿔도 참여자가 그대로다 |
| plugin-story | 011 6절의 조작마다 plan 과 validate. 지우기가 함께 고치는 것(011 5.5절). 표시 글자 규칙 |

### 8.2 011 13.2절의 사례가 어느 모듈의 시험인가

| 사례 | 모듈 | 1단계에서 |
| --- | --- | --- |
| 상대 변경을 받기 전에 자기 변경의 더 큰 revision 번호를 받음 | merge, reads | 한다 |
| `begin_generation` 이 상대의 삭제를 공통에 넣은 뒤 옛 기준의 요청 | engine(`checkBase`) | engine 의 모듈 시험에서, `mergeUpTo` 만 부르고 requests 에 기준을 남기는 가짜 이벤트로 `checkBase` 의 둘째 조건을 시험한다. `restore` 는 자기 revision 을 남겨 자기 끝이 앞으로 가므로 이 사례를 만들 수 없다. 끝에서 끝까지의 시험은 3단계 |
| 합칠 후보를 만든 뒤 plan 이 실패 | engine, store | 한다 |
| 한 revision 의 두 변경 가운데 하나만 부딪힘 | merge, history | 한다 |
| 범위를 좁힌 읽기와 상대 변경 전체 목록 | reads | 한다 |
| 저장 뒤 응답을 잃고 다시 보냄 | engine | 한다 |
| AI 의 overlay 로 결과물을 만든 뒤 공통 상태가 바뀜 | history(`pastView`), generation | `pastView` 만 한다. 나머지는 3단계 |
| 앞 줄이 지워진 상태로 옛 삽입 요청 | engine, merge | 한다 |
| 같은 순서 값, id 의 접두사, 새 값이 오른쪽 키의 접두사 | plugin-sdk | 한다 |
| 선택에 말을 쓴 뒤 대화에서 정정 | generation | 3단계 |
| `[그](n1)` 저장 뒤 다시 읽고 이름을 바꿈 | plugin-sdk, plugin-story | 한다 |
| 메모의 글을 고치는 동안 메모를 옮김 | merge, plugin-story | 한다 |
| 메모를 A 에서 B 로 다시 붙이는 동안 A 기준으로 옮김 | merge, plugin-story | 한다 |
| 붙은 대상을 지움 | plugin-story | 한다 |
| 메모를 만들고 지움 | plugin-story, history | 한다 |

1단계의 화면은 읽기만 하므로, 사람 쪽 변경이 필요한 사례는 시험용 참여자가 HTTP API 로 조작을 보내 만든다. 이 시험용 경로는 2단계에서 host-ui 의 편집이 쓰게 될 바로 그 경로다.

### 8.3 결정성 시험(011 13.3절)

- 같은 플러그인 함수에 같은 입력을 두 번 넣어 결과를 `canonicalJson` 으로 견준다. 모든 조작의 plan, validate, project, extractRefs 에 대해 한다.
- 모듈 전역 변수에 호출 횟수를 적는 시험용 플러그인을 만들어, 호출마다 새 문맥이므로 결과가 같은지 본다.
- 시각과 난수를 쓰려는 시험용 플러그인이 실패하는지 본다.
- 객체 키의 순서와 소수 계산이 실행마다 같은지 본다.

### 8.4 끝에서 끝까지

- 시험용 AI 클라이언트가 MCP 로 0단계의 한 바퀴(011 13절)를 그대로 돈다. 사실과 장면과 메모를 더하고, 이름을 바꾸고, 장면을 옮기고, 되돌린다.
- 새 MCP 연결(같은 참여자)로 다시 붙어 `read_changes` 를 읽고, 앞 연결이 남긴 변경을 이어 받는지 본다.
- 화면은 SSE 알림을 받아 다시 그리는지, 읽기만 하는 화면이 AI 의 변경에 표시를 다는지 본다.

## 9. 1단계 안에서 만드는 순서

| 순서 | 만드는 것 | 끝났다고 보는 때 |
| --- | --- | --- |
| 1 | protocol, plugin-sdk(`orderBetween`, `parseMarks`) | 8.1절의 두 모듈 시험이 통과한다 |
| 2 | store, history(참여자 하나) | 참여자 revision 을 쌓고 `view` 와 `rebuild` 가 맞는다 |
| 3 | plugin-runner, plugin-story 논리 | 8.3절의 결정성 시험과 plugin-story 시험이 통과한다 |
| 4 | engine(합치기 없이), refindex | 참여자 하나로 apply 와 restore 가 돈다. 기준 검사와 재전송이 맞는다 |
| 5 | merge, history 의 합치기와 보정 | 시험용 두 번째 참여자로 8.2절의 합치기 사례가 통과한다 |
| 6 | reads, auth | 범위를 좁힌 읽기와 기준 계약, 키와 Origin 시험이 통과한다 |
| 7 | mcp-server, stdio-bridge | 8.4절의 끝에서 끝까지 시험이 통과한다 |
| 8 | host-server, host-ui, plugin-story 의 읽기 화면 | 사람이 화면에서 AI 의 변경을 실시간으로 보고 표시를 확인한다 |

7번까지 끝나면 011 13절의 1단계("AI 혼자 0단계의 한 바퀴를 실제 도구로 돌린다")가 되고, 8번까지 끝나면 "사람은 화면에서 바뀌는 것을 본다" 가 된다. 그 뒤 소스를 공개하고 플러그인 계약을 실험 버전으로 표시한다(999 4.2절).

## 10. 저장소의 모양

```text
aicommunicator/
  packages/
    protocol/          공유 형식, canonicalJson, 호스트 연결 계약
    plugin-sdk/        orderBetween, parseMarks, PluginLogic 타입, 플러그인 시험 도구
    core/
      src/store/
      src/history/
      src/refindex/
      src/merge/
      src/engine/
      src/reads/
      src/runner/
      src/auth/
      src/generation/  3단계
      src/mcp/
      src/host/        host-server
    host-ui/           브라우저 호스트 화면
    plugin-story/
      logic/           PluginLogic 구현
      ui/              읽기 화면(1단계), 편집(2단계)
    stdio-bridge/
  tests/
    conformance/       011 13.2절의 사례
    e2e/               8.4절
  doc/                 지금의 설계 문서
```

- 라이선스는 코어, 호스트 화면, SDK, 기본 스토리 플러그인이 Apache-2.0 이고, 예제와 문서는 CC BY 다(999 4.2절). 패키지마다 라이선스 파일을 둔다.
- 플러그인 패키지는 manifest(010 4절)를 가진다. plugin-story 도 같은 manifest 를 갖고, 코어는 그것을 다른 플러그인처럼 읽어 올린다.

## 11. 바뀌어도 모듈이 그대로인 것

| 바뀔 수 있는 것 | 고치는 곳 |
| --- | --- |
| AI 가 묻지 않고 풀 수 있는 범위(999 3절) | engine 의 `checkResolution` 과 mcp-server 의 도구 설명 문구 둘. 하나만 고치면 코어가 막는 것과 AI 가 아는 것이 어긋난다 |
| 참여자의 모양(999 3절) | auth 가 키에서 참여자를 찾는 방법. 다른 모듈은 `ParticipantId` 만 본다 |
| 기술(999 4.1절) | 서버 DB 는 store, 다른 실행기는 plugin-runner, 다른 전송은 mcp-server 와 host-server |
| MCP Apps 도입(999 4.1절) | 호스트 연결의 구현을 하나 더한다. 플러그인 화면과 코어는 그대로다 |
| 0단계에서 고친 읽는 모양과 도구 설명 | plugin-story 의 `project`, mcp-server 의 설명 문구 |
| 합치기를 의존 관계 단위로 바꿈(참여자가 늘 때) | merge 하나 |

## 12. 이 문서가 정하지 않은 것

- `StateSnapshot` 을 작업이 커졌을 때 어떻게 줄일지(4.7절).
- 화면 기술(host-ui 의 프레임워크). 호스트 연결 계약만 지키면 된다.
- 2단계의 편집 화면과 3단계의 결과물 모듈의 자세한 모양. 각 단계에 들어가기 전에 이 문서에 더한다.
