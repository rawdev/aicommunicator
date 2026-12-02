# aicommunicator module design: stage 1 of the first loop

> English translation of [the Korean original](../../ko/history/017_first_loop_module_design.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Claude (Opus 5.5)
- Previous document: [011 Detailed design: the first loop](011_first_loop_detail_design.md). 011 was revised according to the conclusions of [012](012_fable_review_first_loop.md) and the decisions of 999
- Current decisions: [999 Decision record](999_decisions.md)
- On 2026-11-01 rawdev left this to Opus (passed on through Fable). Fable reviews it against the conclusions of 012.
- This document splits stage 1 of 011 section 13 (core, SQLite, story plugin logic, MCP, a read only screen) into modules, in enough detail to actually build it. No code is written yet. The interfaces below are written in TypeScript form, but only to show their shape, and names and fields may change during implementation.

## 1. Principles

- **The boundaries of 011 are used as the module boundaries as they are.** The core does not know the meaning of plugin content, and the plugin does not know the DB (011 section 12.3). Between the two, only the formats of the `protocol` module pass.
- **The default story plugin also runs the same way as third parties.** No path is made where the core calls the story plugin directly (010 section 12, 011 section 2.1).
- **A decided policy lives in one place.** What 999 decided (the range the AI can resolve without asking, one participant is one AI share, the technology combination) is each gathered in one function or one implementation of one module. Even if a policy changes, only that one place is fixed.
- **Features not used in stage 1 are still in the storage structure and the interfaces.** Results, selections and the human's screen editing are built in stages 2 and 3, but the shape of the tables and functions is decided now (011 section 1).

## 2. List of modules

### 2.1 At a glance

```mermaid
flowchart TB
    subgraph clients[Outside]
        AI[AI chat window]
        Browser[Browser]
    end
    subgraph core[aic-core program]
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
    subgraph shared[Shared packages]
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

### 2.2 Modules and responsibilities

| Module | Package | Responsibility | In stage 1 |
| --- | --- | --- | --- |
| protocol | Shared | Formats of requests and responses, records, changes, references, error codes, the host connection contract. A function that writes JSON in a fixed order (`canonicalJson`) | Built |
| plugin-sdk | Shared | Types and helpers for writing plugins. Making order values (`orderBetween`), reading and writing marks in text (`parseMarks`, `formatMarks`), plugin test tools | Built |
| store | Core | SQLite access, tables, one storage operation (transaction), issuing ids within a piece of work | Built |
| history | Core | Recording revisions and histories (branches), computing and rebuilding overlays, past views, comparing same and different | Built |
| refindex | Core | Storing and looking up the reference index, keeping the results of `extractRefs`, rebuilding the index | Built |
| merge | Core | Revision level merging, judging collisions and notices, the reflection record, continuing again after a collision is resolved | Built. Checked with a second participant for testing |
| engine | Core | The handling order of one request (the six steps of 011 section 9.2), the base check, checking the reconciliation policy, assembling the response | Built |
| reads | Core | Assembling `read_concept`, `read_changes` and `read_history`, the base revision contract (011 section 11.2) | Built |
| plugin-runner | Core | The QuickJS engine, a new execution context for each call, time and memory limits, reading plugin packages and checking digests | Built |
| auth | Core | Participants and access keys, identifying the requester, the Origin check | Built |
| generation | Core | Start and end of generation, storing results and blobs, selections | Stage 3. Only the tables and interfaces are put in |
| mcp-server | Core | MCP tool definitions and tool description text, passing requests to engine and reads, the text form of responses | Built |
| host-server | Core | HTTP API for the browser, Server-Sent Events, serving the host screen and plugin screen files | Built. The operation path is also opened from stage 1 (section 5.2) |
| host-ui | Browser | The host screen. It loads the plugin screen iframe and implements the browser side of the host connection | Built. Read only |
| plugin-story | Plugin | The story list logic (`describe`, `initialize`, `validate`, `project`, `plan`, `extractRefs`, `resolveTarget`) and screen | The logic is built. The screen is read only |
| stdio-bridge | Separate program | Connects an AI chat window that only uses standard input and output to the MCP HTTP connection on 127.0.0.1 | Built |

## 3. Shared packages

### 3.1 protocol

It holds only the formats the core, plugins and screens use together. The only working code is `canonicalJson` and format checks.

```ts
type RecordId = string;          // prefix letters and a number, like "n1", "s3", "p1", "mp1"
type RevisionId = string;        // "h17". Given in sequence within the work regardless of history
type ParticipantId = string;

interface RecordValue {
  id: RecordId;
  type: string;                  // kind decided by the plugin. The core does not know its meaning
  owner: RecordId;               // owning instance "p1". Instance records belong to the core
  content: unknown;              // serializable content
}

interface Change {               // one change produced by plan
  id: RecordId | TempName;       // a new record has a temporary name like "$사실"
  type: string;
  after: unknown | null;         // null means deleted
  refs?: { [role: string]: RecordId | TempName };   // position references. Content references are not put here
}

interface ContentRef { from: RecordId; to: RecordId; kind: string }   // result of extractRefs

interface Notice { kind: "position_moved" | "position_removed" | "ref_changed" | "display_text_differs";
                   record: RecordId; by?: ParticipantId; detail?: unknown }

type ErrorCode = "STALE_BASE" | "INVALID_INPUT" | "INVALID_STATE" | "CONFLICT"
               | "TARGET_NOT_FOUND" | "UNSUPPORTED_CAPABILITY" | "INCOMPATIBLE_VERSION"
               | "PERMISSION_DENIED" | "RESOURCE_LIMIT" | "PLUGIN_FAILURE" | "REQUEST_ID_REUSED";
```

The host connection contract (011 section 2.2) is also here. The browser host and later MCP Apps implement the same contract.

```ts
interface HostConnection {
  readConcept(scope?: Scope): Promise<ConceptView>;          // returns the base revision too
  applyOperation(req: OperationRequest): Promise<OperationResponse>;   // the stage 1 host does not use it
  sendSelection(sel: SelectionInput): Promise<SelectionId>;  // stage 3
  onChange(listener: (rev: RevisionId) => void): Unsubscribe;
  capabilities(): Promise<HostCapabilities>;
}
```

### 3.2 plugin-sdk

This is what people who build plugins use. The core also uses the same helpers in tests.

- `orderBetween(left?: string, right?: string): string` gives a new order value that falls between two sort keys (order value, space, id) no matter which new id is appended (011 section 5.2). It uses the construction of 016 section 4.3, and never gives a value that ends with a space.
- `sortKey(order: string, id: RecordId): string` makes a sort key. Character comparison uses a fixed order of code units and does not use locale settings.
- `parseMarks(text: string): Segment[]` and `formatMarks(segments, names): string` convert between the `[철수](n1)` and `[장면 1](s1)` forms and the storage format (011 section 5.3). A node mark keeps mark text only when it differs from the name, and a frame mark does not keep mark text.
- It has the `PluginLogic` type (section 4.7) and a small tool for testing a plugin without the core (whether putting in the same input twice gives the same result, and whether `extractRefs` matches the content).

## 4. Core modules

### 4.1 store

It wraps SQLite. Other modules do not write SQL and only use the functions of store. When moving to a server DB later, only this module changes (011 section 2).

```ts
interface Store {
  transaction<T>(documentId: string, work: (tx: Tx) => T): T;   // writes to one piece of work go one at a time
}
interface Tx {
  nextId(prefix: string): RecordId;                 // in sequence within the work. A deleted id is not used again
  nextRevisionId(): RevisionId;
  // functions to read and write each table. Names follow the tables of section 8
}
```

- Writes are handled one at a time per piece of work. One request of engine is one transaction. If it is rejected, the transaction is thrown away and nothing is left (011 section 9.2).
- Ids are issued inside the transaction. That way a rejected request does not use up ids. Only the rule that a deleted id is not used again has to be kept, so it is fine for numbers received by a thrown away transaction to be skipped.

### 4.2 history

It handles revisions and the separate histories. This is the only place that computes end states.

```ts
interface History {
  commonEnd(tx: Tx): RevisionId;
  participantEnd(tx: Tx, p: ParticipantId): RevisionId;
  lastApplied(tx: Tx, p: ParticipantId): RevisionId;            // the last revision reflected into the common history
  pendingRevisions(tx: Tx, p: ParticipantId): Revision[];        // those after lastApplied, in order
  view(tx: Tx, p: ParticipantId): StateView;                     // that participant's overlay on top of the common end state
  pastView(tx: Tx, common: RevisionId, participantEnd: RevisionId): StateView;   // past views and generation bases
  appendParticipantRevision(tx: Tx, p: ParticipantId, r: NewRevision): RevisionId;
  appendCommonRevision(tx: Tx, r: NewRevision, applied: AppliedEntry[]): RevisionId; // merges and reconciliations
  sameAsCommon(tx: Tx, p: ParticipantId): boolean;              // 011 section 9.3
  rebuild(tx: Tx): RebuildReport;                                // rebuild from changes and merges and compare
}
```

- records (the common end state) and overlays are caches managed by history. Other modules read state only through `view`.
- An overlay is made by laying `pendingRevisions`, in order, on top of the current common end state (011 section 8). When the common history moves forward, the overlays cache is computed again.
- The parents of stored participant revisions are not rewritten. The parent shows where it came from, and the reflection record in merges shows what was adopted.
- `sameAsCommon` compares every record of the state that participant sees with the common end state using `canonicalJson`.

### 4.3 refindex

It handles the index of content references (011 section 5.4).

```ts
interface RefIndex {
  record(tx: Tx, rev: RevisionId, refs: ContentRef[], extractorVersion: string): void;
  refsFrom(tx: Tx, view: StateView, id: RecordId): ContentRef[];
  refsTo(tx: Tx, view: StateView, id: RecordId): ContentRef[];   // what points to this record
  rebuild(tx: Tx, runner: PluginRunner): RebuildReport;          // if no matching extractor, does not overwrite and reports
}
```

- The index is stored for each revision together with the plugin version used for extraction. So merge finds reference collisions with this index alone, without running plugin code (011 section 9.3). "With nodes, relations and history alone", which rawdev wanted, is achieved in this module and merge.
- Position references are not in refindex but in a field of the changes table. merge reads them directly from changes.

### 4.4 merge

It handles item 3 of 011 section 9.2 (merging) and section 9.4 (continuing again after a collision is resolved).

```ts
interface Merge {
  mergeUpTo(tx: Tx, requester: ParticipantId, base: RevisionId): MergeResult;
  resolve(tx: Tx, conflictIds: string[], correction: ResolvedState, cause: Cause): MergeResult;
}
interface MergeResult {
  mergeRevision?: RevisionId;          // the merge revision put into the common history. Absent if nothing was put in
  applied: AppliedEntry[];             // the participant revisions put in, and whether "with original content" or "by reconciliation"
  heldFrom?: { participant: ParticipantId; revision: RevisionId };   // where it first collided and stopped
  conflicts: Conflict[];
  notices: Notice[];
}
```

- For each participant other than the requester, `mergeUpTo` tries putting in, in order, those of `pendingRevisions` up to base, and stops at the first revision that collides. One revision is put in whole or left whole.
- When putting in one revision of Y, there are two things to compare against. The changes that came into the common history after that revision was made, and the overlay of the requester X (the revisions of X not yet reflected) (item 3 of 011 section 9.2). Leaving out the latter would let an old change of the AI overwrite a line the human edited.
- Collision judgment looks at only three things. Whether the same record was changed to different content (`canonicalJson` comparison), whether the other side deleted a record pointed to by content reference (refindex), and whether a record used as a position reference was deleted or moved (a notice). The judgment uses only stored data and does not call the plugin.
- Collisions are found only in events. Reading is not an event, so it does not call merge. With one human and one AI, the next request from one side comes soon, so the AI receives the collision the next time it reads (011 section 9.4).
- `resolve` puts the reconciliation revision into the common history, and writes all the handled original revisions of both sides in the reflection record as "handled by reconciliation". The next `mergeUpTo` looks from the revision after them. engine checks first whether both revisions are exactly as the human reviewed them.

### 4.5 engine

This is the only module that holds the handling order of one request. The handling flow of section 6 is here.

```ts
interface Engine {
  apply(ctx: RequestContext, req: OperationRequest): OperationResponse;
  restore(ctx: RequestContext, req: RestoreRequest): OperationResponse;
  beginGeneration(ctx: RequestContext, req: GenerationRequest): GenerationStart;   // stage 3
  changeInstance(ctx: RequestContext, req: InstanceRequest): OperationResponse;
}
interface RequestContext {
  documentId: string;
  participant: ParticipantId;    // decided by auth. The name in the request body is not used
  tool?: { name: string; model?: string };   // kept in the revision (999 section 3)
}
```

Policies are kept separate in three functions.

- `checkBase(tx, participant, base)` is the base check. The base cannot be earlier than the end of that participant's history, nor earlier than the base that participant used for merging in an earlier successful request (item 2 of 011 section 9.2).
- `checkResolution(tx, conflicts, correction, cause)` checks whether a reconciliation is within the range of 999 section 3. The AI withdrawing its own change, and leaving the human's change as it is while keeping its own change alongside, pass. The check is at field level. For each collision, it checks whether the after value of the fields changed by the human side's revision (or the fact that the record was deleted, if it was deleted) is in the reconciliation result as it is, and if not, it passes only when the cause of the request has a human choice (what was picked on the screen, or the human's words as copied) (011 section 9.4). The fields the human changed are obtained by comparing the before and after in changes field by field. If this range changes again, this function and the tool description text in mcp-server are fixed together (section 11).
- `checkInstanceChange(tx, instance)` is the condition for changing an instance version. It passes only when no participant has changes not yet reflected in the common history, or unresolved collisions, on that instance record itself or on records owned by that instance (last paragraph of 011 section 9.2). Checking and changing are in the same transaction. In stage 1 no request to change an instance comes (011 section 11.1), but the shape of the function is put in now.

An `apply_operation` with no operations is rejected with `INVALID_INPUT` (011 section 11.1). There is no request that only merges without making its own revision. The exception is `begin_generation`. It goes through the same order of steps (resend, base check, merge) but does not make a revision, and leaves a stored result, the generation and its source text. In the stage 3 implementation, generation is not in engine but in the generation module, and it shares engine's `event` (030 section 3.1).

### 4.6 reads

Reading is not an event, so it only reads inside a transaction.

```ts
interface Reads {
  readConcept(ctx: RequestContext, scope?: Scope, form?: "text" | "json"): ConceptView;
  readChanges(ctx: RequestContext, since: RevisionId): ChangesView;
  readHistory(ctx: RequestContext, at: RevisionId | RecordId): HistoryView;
}
interface ConceptView {
  base: RevisionId;              // a value that can be used as the base of the next operation
  scope: ScopeDescription;       // what was read and what was left out
  body: string | unknown;        // result of the plugin's project
  myPending: PendingChange[];    // my changes not yet reflected in the common history
  othersPending: PendingChange[];// other participants' changes. Gathered from the whole work regardless of scope
  notices: Notice[];
  conflicts: Conflict[];
}
```

- `base` keeps the contract of 011 section 11.2. The state and the change list are read in the same transaction, so they point to the same moment. Whether the scope is narrowed or everything is read, `othersPending` is gathered from the whole work without cutting, and `base` is always given (011 section 11.2). The response getting larger is not a size to worry about in the first loop, and if it grows, it is read in parts with `readChanges`.
- `readChanges` returns new changes after `since` and my changes remaining from before, separately (011 section 11.1).
- The text form is made by reads putting a header (work, screen, base, scope) and end lists (my changes, other participants' changes, notices, collisions, current selection) around the body that the plugin's `project` made. The `*` mark next to lines is attached by the plugin, after reads passes my change list to `project`.

### 4.7 plugin-runner

It calls plugin logic in an isolated engine. Other core modules call plugins only through this module.

```ts
interface PluginRunner {
  load(pkg: PluginPackage): LoadedPlugin;                // checks the manifest, computes the digest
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
interface CallContext { tempNames: string[] }   // time and random numbers are not given
```

- A new execution context is made for each call and thrown away when the call ends. Even if state stays in module global variables, it does not carry over to the next call (011 section 2.1).
- The engine version is pinned, and that version is kept in revisions and the index. Run time, memory and return size are limited. Going over a limit is rejected with `RESOURCE_LIMIT` or `PLUGIN_FAILURE`, and the core state stays as it is.
- `StateSnapshot` is the serialized state plan runs on (011 section 12.2). In the first loop the work is small, so the whole state is passed. When the work grows, a way to pass only the needed records is decided later. This is between the engine and the plugin, so other modules do not change.
- Even if QuickJS is replaced by another engine, that is work inside this module.

### 4.8 auth

- It handles participants (participants) and access keys (access_keys) separately. When a request comes, it finds the participant by key and makes a `RequestContext`. One participant is one AI share, and if a different tool connects with the same key or another key of that participant, it is the same participant (999 section 3).
- The tool and model name are taken from the initialization information of the MCP connection and put into `RequestContext.tool`. This is for the record and is not used for permissions.
- Even a 127.0.0.1 connection checks the Origin and does not open without a key.
- When the core starts for the first time, it makes one human participant and one AI participant, each with a key. The human's key goes into the browser address, and the AI's key into the MCP setup instructions.

### 4.9 generation

Built in stage 3. In stage 1 only the tables (generations, artifacts, blobs, selections) and the function name `beginGeneration` of engine are put in, and calling it answers `UNSUPPORTED_CAPABILITY`. The tables are put in early so that the history structure does not need fixing in stage 3.

## 5. Modules that connect to the outside

### 5.1 mcp-server

- It defines the tools of 011 section 11.1. The tools opened in stage 1 are `list_documents`, `create_document`, `describe_document`, `read_concept`, `read_changes`, `apply_operation`, `restore` and `read_history`. `read_selection`, `begin_generation` and `finish_generation` are opened in stage 3.
- Tool description text is gathered in this module. "Call `read_changes` first when you start work", "When sending operations one after another, use the revision of the previous response as the next base", and how to write marks in text are here. Text fixed in the stage 0 experiment is reflected by changing only this module.
- A tool response is the result of reads and engine turned into text. Whether success or failure, it has a one line summary that can be told to the human (011 section 11.3).
- The transport is only Streamable HTTP on 127.0.0.1. Standard input and output is connected by stdio-bridge.

### 5.2 host-server and host-ui

- host-server gives the browser an HTTP API and Server-Sent Events. When a new revision is stored, it tells open screens only the revision id. When a screen receives the notification, it reads everything again with `readConcept` (011 section 11.2). It also reads again after a disconnect.
- host-ui is the browser side implementation of the host connection (section 3.1). It loads the plugin screen in an iframe with sandbox and a communication policy (CSP), and talks to the iframe only with `postMessage`. Every message received has its format checked.
- host-server opens the operation path (`applyOperation`) from stage 1. The stage 1 host-ui is read only, so it does not call it, and the test participant of section 8.2 calls it. The operation path goes through the same path of auth and engine (011 section 2.2), and no separate test only shortcut is made. The marks for what another participant changed (011 section 3.2) are visible from stage 1.

### 5.3 plugin-story

- The logic implements `PluginLogic`. The records, operations and checks of 011 sections 5 and 6 are here. Order values and marks in text use the helpers of plugin-sdk.
- The stage 1 screen only shows facts, scenes, characters and places, and memos. Editing and dragging memos are in stage 2.
- Memo records (m1, mp1) and their operations are in the logic from stage 1. The AI must be able to write memos from stage 1 to run the loop of stage 0 with real tools.

## 6. The handling flow of one request

This is the flow when the AI sends `apply_operation`. `restore` and instance requests follow the same flow, with a different plan in step 4. A request that changes an instance also goes through `checkInstanceChange` after step 2.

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
    MCP->>Auth: find participant by key
    Auth-->>MCP: RequestContext
    MCP->>Eng: apply(ctx, req)
    Eng->>St: start transaction
    Eng->>St: 1. look up requestId in requests
    alt already there
        Eng-->>MCP: original response
    end
    Eng->>Eng: 2. checkBase
    Eng->>Mg: 3. mergeUpTo(requester, base)
    Mg->>H: pendingRevisions, common end state
    Mg->>RI: judge collisions with the reference index
    Mg-->>Eng: MergeResult
    Eng->>H: view(requester)
    Eng->>Run: 4. plan(state, operation)
    Run-->>Eng: changes, position references
    Eng->>Eng: five kinds of handling (STALE_BASE, position base, run preconditions)
    Eng->>Run: 5. validate(candidate state), extractRefs(changed records)
    Eng->>H: appendParticipantRevision
    Eng->>RI: record(index, extractor version)
    Eng->>St: store the response and the base used for merging in requests
    Eng->>St: end transaction
    Eng-->>MCP: 6. OperationResponse
    MCP-->>AI: summary and revision
    Note over Eng,St: after the transaction ends, host-server announces the revision over SSE
```

- Steps 1 to 5 are one transaction. If it is rejected anywhere, the transaction is thrown away. The merge revision made in step 3 disappears with it, so a rejected request never moves the common history forward (011 section 9.2).
- Plugin calls (steps 4 and 5) happen inside the transaction. Node is single threaded and SQLite access is synchronous, so even if the plugin were called outside the transaction, nothing else could be done in the meantime. So they are kept inside, to keep "if rejected, nothing is left" simple. Each call has a small time limit of a few seconds, and there is also a combined upper limit for plan, validate and extractRefs of one request. Going over is rejected with `RESOURCE_LIMIT`. This is looked at again when it is put on a remote server and there are many pieces of work (011 section 2).
- Temporary names become real ids through store's `nextId` in step 5, and the mapping goes into `ids` of the response.
- SSE notifications are sent after the transaction ends. This is so that an unfinished revision is not announced.

## 7. Storage tables and modules

| Table (011 section 8) | Module that writes | Modules that read |
| --- | --- | --- |
| documents | engine (`create_document`) | reads, mcp-server |
| participants, access_keys | auth | auth, reads |
| branches | history | history, merge, engine (base check) |
| revisions | history | history, reads |
| changes | history | history, merge (position references), reads |
| ref_index | refindex | refindex, merge |
| merges | history (called by merge) | history, merge |
| records | history | history |
| overlays | history | history |
| conflicts | merge | merge, engine, reads |
| requests | engine | engine |
| generations, artifacts, blobs, selections | generation | generation, reads |

- records and overlays are written and read only by history. Other modules go through `view`. That way there is only one module where the cache and history can drift apart.
- The instance record (p1) is in records, but only engine's `changeInstance` changes it. If a change produced by the plugin's plan includes an instance record, engine rejects it (011 section 5.1).

## 8. Test strategy

### 8.1 Tests for each module

| Module | Tests |
| --- | --- |
| protocol | `canonicalJson` gives the same text regardless of key order. Format checks filter out bad requests |
| plugin-sdk | Property tests of `orderBetween`. For random boundary pairs and cases without a boundary, the result falls between no matter which new id is appended, and never ends with a space. Measure how much key length grows with repeated insertion. Going back and forth between `parseMarks` and `formatMarks` keeps the content the same |
| store | Throwing away a transaction leaves nothing. Ids are not used again |
| history | `rebuild` matches records and overlays. It still matches after passing merge revisions and reconciliation revisions. A past view is restored exactly from two revisions |
| refindex | The index is the same as one rebuilt from the source. If no matching extractor exists, it does not overwrite and reports |
| merge | The merge cases of section 8.2 below |
| engine | The base and resend cases of section 8.2 below, and the three cases of `checkResolution` |
| reads | Even a narrowed read contains all other participants' changes. The state and the list point to the same moment |
| plugin-runner | The determinism tests of section 8.3 |
| auth | Rejects requests without a key or from another Origin. The participant stays the same when the key changes |
| plugin-story | plan and validate for each operation of 011 section 6. What deletions edit together (011 section 5.5). The mark text rule |

### 8.2 Which module tests each case of 011 section 13.2

| Case | Module | In stage 1 |
| --- | --- | --- |
| Receiving a larger revision number for one's own change before receiving the other side's change | merge, reads | Done |
| An old base request after `begin_generation` put the other side's deletion into the common history | engine (`checkBase`) | In engine's module test, the second condition of `checkBase` is tested with a fake event that only calls `mergeUpTo` and leaves the base in requests. `restore` leaves its own revision and moves its own end forward, so it cannot make this case. The end to end test is in stage 3 |
| plan fails after the merge candidate was made | engine, store | Done |
| Only one of the two changes in one revision collides | merge, history | Done |
| A narrowed read and the full list of the other side's changes | reads | Done |
| The response is lost after storage and the request is sent again | engine | Done |
| The common state changes after a result was made with the AI's overlay | history (`pastView`), generation | Only `pastView`. The rest in stage 3 |
| An old insert request when the previous row has been deleted | engine, merge | Done |
| Same order value, a prefix of an id, a new value that is a prefix of the right key | plugin-sdk | Done |
| Words written in a selection, then corrected in the conversation | generation | Stage 3 |
| Storing `[그](n1)`, reading again and renaming | plugin-sdk, plugin-story | Done |
| Moving a memo while its text is being edited | merge, plugin-story | Done |
| Moving based on A while the memo is being reattached from A to B | merge, plugin-story | Done |
| Deleting an attached target | plugin-story | Done |
| Making and deleting a memo | plugin-story, history | Done |

The stage 1 screen is read only, so cases that need a change from the human side are made by a test participant sending operations over the HTTP API. This test path is exactly the path the editing of host-ui will use in stage 2.

### 8.3 Determinism tests (011 section 13.3)

- The same input is put into the same plugin function twice, and the results are compared with `canonicalJson`. This is done for plan, validate, project and extractRefs of every operation.
- A test plugin that writes a call count into a module global variable is made, to check that results are the same because each call has a new context.
- We check that a test plugin that tries to use time and random numbers fails.
- We check that the order of object keys and decimal arithmetic are the same on every run.

### 8.4 End to end

- A test AI client runs the loop of stage 0 (011 section 13) over MCP as it is. It adds facts, scenes and memos, renames, moves scenes, and undoes.
- It connects again with a new MCP connection (the same participant), reads `read_changes`, and checks that it takes over the changes the previous connection left.
- We check that the screen redraws on SSE notifications, and that the read only screen marks the AI's changes.

## 9. Build order within stage 1

| Order | What is built | When it counts as done |
| --- | --- | --- |
| 1 | protocol, plugin-sdk (`orderBetween`, `parseMarks`) | The two module tests of section 8.1 pass |
| 2 | store, history (one participant) | Participant revisions pile up and `view` and `rebuild` agree |
| 3 | plugin-runner, plugin-story logic | The determinism tests of section 8.3 and the plugin-story tests pass |
| 4 | engine (without merging), refindex | apply and restore run with one participant. The base check and resending are right |
| 5 | merge, merging and reconciliation in history | The merge cases of section 8.2 pass with a second participant for testing |
| 6 | reads, auth | Narrowed reads and the base contract, and the key and Origin tests pass |
| 7 | mcp-server, stdio-bridge | The end to end test of section 8.4 passes |
| 8 | host-server, host-ui, the read screen of plugin-story | The human sees the AI's changes on the screen in real time and checks the marks |

When up to 7 is done, stage 1 of 011 section 13 ("the AI alone runs the loop of stage 0 with real tools") is reached, and when up to 8 is done, "the human watches the changes on the screen" is reached. After that the source is made public and the plugin contract is marked as an experimental version (999 section 4.2).

## 10. Repository layout

```text
aicommunicator/
  packages/
    protocol/          shared formats, canonicalJson, host connection contract
    plugin-sdk/        orderBetween, parseMarks, PluginLogic type, plugin test tools
    core/
      src/store/
      src/history/
      src/refindex/
      src/merge/
      src/engine/
      src/reads/
      src/runner/
      src/auth/
      src/generation/  stage 3
      src/mcp/
      src/host/        host-server
    host-ui/           browser host screen
    plugin-story/
      logic/           PluginLogic implementation
      ui/              read screen (stage 1), editing (stage 2)
    stdio-bridge/
  tests/
    conformance/       cases of 011 section 13.2
    e2e/               section 8.4
  doc/                 the current design documents
```

- For licenses, the core, the host screen, the SDK and the default story plugin are Apache-2.0, and examples and documents are CC BY (999 section 4.2). Each package has a license file.
- A plugin package has a manifest (010 section 4). plugin-story also has the same manifest, and the core reads and loads it like any other plugin.

## 11. Things that may change while the modules stay the same

| What may change | Where to fix |
| --- | --- |
| The range the AI can resolve without asking (999 section 3) | Two places, engine's `checkResolution` and the tool description text of mcp-server. Fixing only one makes what the core blocks and what the AI knows drift apart |
| The shape of participants (999 section 3) | How auth finds a participant from a key. Other modules only see `ParticipantId` |
| Technology (999 section 4.1) | A server DB in store, another engine in plugin-runner, another transport in mcp-server and host-server |
| Adopting MCP Apps (999 section 4.1) | Add one more implementation of the host connection. Plugin screens and the core stay the same |
| The reading form and tool descriptions fixed in stage 0 | `project` of plugin-story, and the description text of mcp-server |
| Changing merging to dependency units (when participants increase) | merge only |

## 12. What this document does not decide

- How to shrink `StateSnapshot` when the work grows (section 4.7).
- Screen technology (the framework of host-ui). It only has to keep the host connection contract.
- The detailed shape of the editing screen of stage 2 and the result module of stage 3. They are added to this document before entering each stage.
