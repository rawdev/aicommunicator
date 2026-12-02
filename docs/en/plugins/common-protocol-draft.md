# AIC common plugin protocol design draft

> English translation of [the Korean original](../../ko/plugins/common-protocol-draft.md). The Korean file is the source.

- Written by: Astra (Codex), 2026-11-08. Fable review and rawdev decisions applied by Fable, 2026-11-08.
- Scope: common concepts and contracts for handling AIC's own concept screens and connections to outside tools in the same AIC structure
- Progress: Astra set up the overall concept and draft (done), Fable reviews (done, applied in this document), Opus does the detailed design (next), and Sol reviews the design and implementation.
- This document is a draft for later review. It is not an API specification describing the existing implementation, nor a new decision record. [999](../history/999_decisions.md) is not changed. What rawdev decided in this round is gathered in the "Review results" section below, and rawdev decides whether to move it to 999.

## Review results: what is decided, what is agreed, and what Opus decides

This section is the status after Fable's review (AiAkiv `evt_6c0cde8473934384b55ce27ad3fdca1a`) and Astra's answer to it (`evt_98fce8dc472743dc9feb22d88de41320`). The corresponding sections of the body were also fixed to say the same. If the body and this section disagree, this section is right.

### A (가). What rawdev decided (2026-11-08)

The three earlier decisions (`evt_534eb46323204bf1b6ff22bab89baa7f`) stay as they are. A plugin calls outside tools only when the AI calls it. Changes coming back from a tool do not change AIC's text directly; the AI reads them, fixes the concept, and then makes the text again. Representation continues by range, not as a single generation.

Five more things were decided in this review.

1. Outside connection plugins are ordinary plugins too. When loaded, their screen appears in the iframe (the host's default screen if they have no screen of their own), and switching to them or back goes through the consent and commit of 999 section 3.1 as is. There is no exception for using them without a switch. Both the person and the AI must know which plugin is currently loaded. (section 7)
2. AIC is the center of communication. A connection to an outside tool belongs not to a participant but to a plugin instance inside AIC. Participants A and B both send in the order AIC, plugin, outside tool, and receive in the same order. (sections 3 and 8)
3. For tools without a plugin, text is exported, and results come back as text or screenshots. (section 6.1)
4. rawdev makes the first model outside connection plugin. (section 10)
5. The premise of this design is that outside tool makers accept the AIC protocol and build support for it. So the core is a standard protocol makers can accept. If it does not become a standard, this discussion is not needed. (sections 3 and 8)

### B (나). Proposals Fable and Astra agreed on

Not final. Opus designs on this basis, but if something conflicts with the main structure, it goes up to rawdev.

1. The standard is defined not as an "AIC plugin API" but as "four tools that a maker's MCP server provides": describe, send, update and observe. AIC publishes the shapes of the inputs and outputs as JSON Schema. On the AIC side there is only one general outside connection plugin that takes one MCP server address and calls those four tools. There is no per maker plugin code. The maker is responsible for translating the meaning for each tool inside its own MCP server, and exposes that meaning and the supported scope through the describe tool (Astra's condition). The makers seen in the survey (`evt_4d40f91e6d5f4651bada5491ac485896`) already have MCP servers, so the cheapest way for them to support this is to add the four tools to their existing servers.
2. Host default screen. If an outside connection plugin gives no screen of its own, the host draws a default screen. It shows the list of representations, each one's status and when it was last checked, links to open them, the mapping table, and reports that came back. If a maker wants to give its own screen, it can do so with MCP Apps (`ui://`), which covers the default screen. The default screen has no send or update buttons. That work is given to the AI in words.
3. Results of tools without a plugin are received as core memos of 029. The AI leaves what it received as a memo, with the link to open it, the text or screenshot, and which scene it is about. It is not a representation, so there are no updates or reports, and it appears in the memo box, not the representation list. This path is not left deliberately poor. Whatever information is available is received in full, and the limits (no mapping table, updates or reports) are marked (Astra's point accepted).
4. An instance keeping a connection and who may run things through that connection are separate matters. Execution permission will be decided together with the multi person problem that 999 section 4.1 postponed. For now, it is decided only that a connection belongs to an instance (Astra's point accepted).
5. A commit when switching means the storage base is fixed, not final approval of the content (Astra's point accepted). A generation that contains unconfirmed changes can be sent, and "contains unconfirmed changes" is marked in the representation record as in 030.
6. Reading unprocessed reports. So that a new AI does not miss anything when it starts a session, there is a read that gives, for each representation, the last sent copy, the last observation, and the list of reports not yet processed, all at once.
7. Sufficiency of node and relation. They stay the central representation. Of the five things needed around them (meaning description, behavior contract, source reference, version and history, execution report), the current SDK already handles four. The aiGuide and markGuide of `describe` are the meaning description, operations are the behavior contract, `extractRefs` is the source reference, and history is the version. What is newly defined is only the execution report of work given to outside tools, that is, representation records and edit reports.
8. The candidate for the first model is a small MCP server that writes markdown files to a local folder (Fable's recommendation). Without network or login, it can test sending, updating, outside version conflicts, partial mapping, the person's edits and removals, and pieces newly created outside. rawdev builds it and also makes the final choice.

### C (다). What Opus decides

- The names of the four tools of the maker's MCP server (describe, send, update, observe), the JSON Schema of inputs and outputs, the meaning of status values and errors, and version marking.
- The core MCP tools the AI calls. Send, update, observe, read unprocessed reports, and leave a memo for results without a plugin. Their relation to the generation tools of 030 and the memo tools of 029.
- Storage tables. Representations, sent copies and executions, mapping tables, edit reports, and links for report processing. Whether to keep them separate from 030's artifacts or extend those, and how to mark broken references (the same way as missing in 030).
- Where the general outside connection plugin runs and its permissions. On the premise that it runs not in the QuickJS isolated runner but as an MCP client on the host (Node) side, what it may read (only the bundle and its own instance's connection info) and where connection info is kept.
- The host default screen, the "currently loaded plugin" display, and the current instance shown in AI reads.
- Implementing the switch to and from an outside connection plugin. It uses the consent and commit of 999 section 3.1 as is.
- Versions and migration of bundles, reports and the protocol.
- The scope of the model server and how to actually run the test items of section 10.

## 1. Purpose and starting point

The purpose of AIC is to let people and AIs work while looking at the same concept and pointing at the same targets. Plugins handle the meaning of the work, its representation and its operations. AIC handles state and history, and the connections and switches between people, AIs and plugins. Through a protocol published as open source, many developers must be able to add and share plugins.

Through the review, the picture came together like this. AIC is a tool that helps people and AIs share the same targets, intentions and progress in work that uses several MCP tools. Supporting plugins connect each tool's content to that shared work and give people a screen they can understand. All tools communicate in nodes and relations, but meaning gets across only when meaning description, behavior contract, source reference, version and history, and execution report are present around them (rawdev's direction, agreed by Astra and Fable). AIC supports and does not lead. There is no path where results are produced only through automatic communication between AIC and tools.

The main structure rawdev presented in this conversation is as follows.

1. Plugins communicate with the AI through AIC, and the work content and its changes are handled as nodes, relations and history.
2. Plugins can have their own drawing screen. AIC hosts the iframe through a fixed connection method. Targets are handled through dragging and pointing on the screen, and nodes and relations are created or changed.
3. There are also plugins that have no screen of their own and communicate with outside tools. In this case too, targets and relations must be identifiable and operable in AIC.
4. AIC stores history and supports switching to the plugin that fits the work.

In this draft, whether a screen is provided and whether there is an outside connection are expressed as independent capabilities, because a plugin can connect to an outside tool while also providing a supporting screen inside AIC. Also, the concept's history and the change reports observed outside are linked but kept apart. These two points are Astra's refinement, which Fable reviewed and accepted. However, even an "outside connection plugin without its own screen" shows the host's default screen when loaded, so from the person's view there is no plugin without a screen (rawdev, section 7).

This structure does not start from an empty canvas or a fixed list of relations common to every field. The way the work is expressed comes first, and the plugin defines the nodes, relations and operations that fit it.

## 2. Overall structure and responsibilities

```mermaid
flowchart LR
    H[사람] <-->|대화와 지시| AI[AI]
    H <-->|편집과 선택| UI[플러그인 iframe 화면 또는 호스트 기본 화면]
    AI <-->|MCP| AIC[AIC 호스트와 코어]
    UI <-->|호스트 연결| AIC
    AIC <-->|개념 읽기와 조작 계산| MODEL[플러그인 의미 모듈]
    AIC <-->|AI가 요청한 외부 작업| LINK[범용 외부 연결 플러그인]
    LINK <-->|MCP 도구 넷: 설명, 보내기, 갱신, 관찰| EXT[제조사 MCP 서버와 외부 도구]
    H <-->|외부 도구 안에서 직접 작업| EXT
    AIC <--> STORE[현재 상태 · history · 결과물 · 전송과 보고 기록]
```

(Diagram labels in English: H is the person, who talks with and instructs the AI, edits and chooses on UI (the plugin iframe screen or the host default screen), and works directly inside outside tools (EXT). The AI talks to AIC (the AIC host and core) over MCP. UI connects to AIC through the host connection. AIC reads concepts and computes operations through MODEL (the plugin meaning module), and runs outside work the AI requested through LINK (the general outside connection plugin). LINK talks to EXT (the maker's MCP server and outside tool) through the four MCP tools: describe, send, update, observe. AIC keeps STORE (current state, history, outputs, send and report records).)

People can still use outside tool screens directly. The outside connection path in the diagram is program communication between AIC and the outside tool. AIC does not send or sync on its own judgment; the plugin performs the work the AI requested. AIC provides the general outside connection plugin, and makers take part by adding the four tools to their MCP servers.

| Party | Responsibility |
| --- | --- |
| Person | Purpose and intent, judging actual results, needed choices, work on concept screens and outside screens |
| AI | Reads the current state and changes and judges the meaning, requests plugin operations and outside work, applies edit reports to the concept |
| AIC core | IDs and ownership, request checks, rebuilding the current state, history and link records, base state and switch rules |
| AIC host | iframe hosting and message passing, showing common state, memos, outputs and representation records, screen switching, the default screen for outside connection plugins, showing the currently loaded plugin |
| Plugin meaning module | The meaning of its own data, reads for the AI, allowed operations, change computation, content validation, reference extraction |
| Plugin screen module | A representation people can understand, target selection, passing editing intent to the host as operation requests |
| General outside connection plugin (provided by AIC) | Connects to the maker's MCP server with the instance's connection info and calls the four tools, hands over bundles, receives representation records, mapping tables and edit reports, and records them in the core |
| Maker MCP server | Applies bundles to its own tool, manages outside identifiers and versions, describes the meaning and supported scope of its own targets and relations, returns mapping tables, status and edit reports |

The AIC core does not guess the meaning of a field. For example, a plan in plan and a current fact in a novel are told apart by each plugin's read description. Being linked by a reference does not by itself mean a plan was carried out or that two contents are the same. Likewise, the meaning of an outside tool's targets and relations is given by the describe tool of the maker's MCP server, and the core only keeps it and passes it to the AI.

## 3. Packages, instances and capability declarations

A plugin package is the code and contract a developer distributes. A plugin instance is the unit that uses that package within one work. Even if the same package is used several times, instances and the data they own are kept apart. An outside tool's connection target or account is also not identified by the package name alone.

For an outside connection, an instance is "the general outside connection plugin + connection info". The connection info is the address of the maker's MCP server, the credentials used to connect to that server, and the supported scope that server reported through its describe tool. The connection belongs to the instance, not to a participant (rawdev). Connecting to the same Figma with two accounts makes two instances. Who may run things through that connection will be decided together with the multi person problem.

Needed capabilities are chosen and attached on top of the common contract. The names below are capability categories, and the actual manifest field and API names are decided by Opus.

| Capability | Contract content | Who implements it |
| --- | --- | --- |
| Common description and reading | Package, protocol and data versions, instance, meaning of targets and relations, AI guidance, supported operations and inputs, unsupported scope | `describe` of the SDK for concept plugins. The describe tool of the maker's MCP server for outside connections |
| Concept editing | Creating, editing and removing owned nodes and relations, reference and placement rules, deterministic change computation and validation | Concept plugins |
| Own screen | iframe entry point, host connection, reading initial state, change notices, selection and focus, edit requests | Concept plugins. Optional for outside connections (MCP Apps); without one, the host default screen |
| Output generation support | Which state and materials are provided as generation material, part identifiers and concept mapping | `prepareGeneration` of concept plugins (030) |
| Outside description | The meaning of targets and relations this tool handles, supported actions and unsupported features, the meaning of mapping and result status values, whether conditional writes are supported, format version | Maker MCP server (tool 1) |
| Outside export | Takes a bundle, creates an outside representation, and returns identifiers, links and processing results | Maker MCP server (tool 2) |
| Outside update | Applies a new sent copy to an existing representation, change units and outside version conditions, handling when unsupported | Maker MCP server (tool 3) |
| Outside observation | Reading work status and edit reports, the last checked base and the range that could not be checked | Maker MCP server (tool 4) |

The outside description exists separately because of Astra's condition. Having the same tool names and JSON shapes does not make the meanings the same. The maker returns the meaning of its targets and relations, supported actions, kinds of mapping and the meaning of result status values through the describe tool, and the AI reads them before sending. The general plugin handles only the common contract, and the translation of meaning is on the maker's side. Not every tool needs to support all four to the same level; the describe tool only has to state what is not supported. A server that supports only sending can also take part, but it is not marked as a full round trip.

When an outside connection plugin is loaded, the host draws a screen (its own screen if it has one, otherwise the default screen). So both the person and the AI always know which instance is currently loaded (rawdev). This is not a request to build a new general visual editor. The default screen only shows the list of representations and their status and does not edit concepts.

Not every plugin needs to duplicate and own new nodes. A plugin that only expresses existing concepts outside can provide references to existing targets and outside mappings. When it owns new concepts or relations, it provides its own meaning module and the normal change path. This scope distinction blocks the bypass of an outside connection plugin directly editing another instance's data. Fable's answer to whether it is enough for a connection that only handles outside representation to reference existing nodes is "it is enough". A bundle is not a new thing; it is a numbered finished generation and output of 030, and that numbering is already made by `prepareGeneration` of the plugin that owns the concept.

New instances of targets and relations are added through everyday operations. Free relation expression that a plugin already supports differs from extensions that need new executable code or data formats. One drag does not create code for features the installed plugin does not support. The latter is handled as a change of package and data version.

## 4. Common data and history

### 4.1 Identifying and owning concepts

Nodes and relations are the concepts of the work. A record in the existing implementation is the unit that stores them, and not every field is turned into the same graph shape. Whether a relation is a separate record or content of the owning record is decided by the plugin's schema, but references and changes must be traceable.

A target must be resolvable through the work, the owning instance and the record ID. The contract also includes what a relation refers to, whether it is a dependency on content or a reference for position computation, and how it looks when broken. Names and screen coordinates are not used in place of IDs. Ownership the core already holds need not be stored again separately.

Direct writes go through the owning instance's public operations. Reading another instance is possible, but a reference does not mean write permission. Another instance's data is not copied and kept as if it were the same source. If a separate representation was made, it is shown as a link between the source and that representation.

The answer to whether nodes and relations alone are enough for communication is this (Astra, agreed by Fable). Nodes and relations hold "what exists and what it is connected to". Around them must be "what it means (meaning description), what can be done (behavior contract), where the real thing is (source reference), when and how it changed (version and history), and how far the requested work got (execution report)" for the AI to act correctly. The current SDK's `describe`, `extractRefs` and history already handle the first four. What is newly defined this time is the execution report. Being linked does not by itself trigger automatic edits to other tools; the AI reads the meaning of the relation and the current intent and chooses the edit.

### 4.2 Reading and changing state

AIC rebuilds the current state and gives it to the AI and the person. It does not give only history and leave the AI to guess the current content. A read must show the current editing instance, the base of the state read, the range actually read and what is missing, and related targets and other participants' changes, notices and conflicts.

The common information of a change request is the work and participant, the target instance, the request ID, the base revision, the operation and input, and grounds such as selection, reports and the person's words. IDs of linked outside representations or reports are not confused with IDs of concept records. The response returns the successful changes and the new base, or the reason for failure.

The existing base revision and merge contracts are kept. A write base is not issued while hiding the fact that only part was read, and the contract for the list of others' changes is not reduced. Common history and per participant changes are kept apart, and existing rules apply to decisions that discard the person's changes.

The plugin computes and validates changes. The core handles storage and ID assignment. Direct edits on screen and AI operations go through the same validation path. A local change batch is either stored entirely or refused entirely, and resending the same request returns the same result. Rebuilding history does not cause outside tool calls or re-execution of old plugin operations.

### 4.3 Concept changes and other records

| Record | Meaning | Relation to concept revisions |
| --- | --- | --- |
| node and relation changes | The concept of the work itself changes | Stacked in append-only history |
| Generations and text outputs | Materials and body text made at a given base | Kept separately and linked to the base history, as in 030 |
| Selections and the person's words | Which part of an output or concept screen was pointed at and with what meaning | Linked as the cause of a change |
| Sending, representations, edit reports | What was sent outside and what was observed | Their own records are kept and linked to the related concept changes |
| Results of tools without a plugin | Links, text or screenshots of results the AI carried over by hand | Kept as 029 core memos and linked to the scene they point at. Not a representation |
| Temporary screen state | Zoom, scroll, pointer movement, drag in progress | Not put into concept history |

Not every record is forced into a node or concept revision. Nor does this mean it need not be recorded. The originals and bases of generations, sends and reports needed for state recovery and later reading are kept. Recording execution state is different from adding a new approval step to the concept. A left request, a report that it is in progress, and a finished result can all be expressed as nodes, but if the three are not told apart, the AI may see only the request and wrongly think it is done. So the meanings and rules needed for communication are decided first, and which of them to store as nodes and relations is decided later (Astra).

## 5. Own screens and the host connection

Following rawdev's decision of 2026-11-15, sharing selections on concept screens is designed as a common contract. The plan is that the host handles the document, participant, instance, selection id and target references, and the plugin explains the meaning of the selected area and the values observed at the time. An example of telling apart places to consult and places to change in HTML, and the way of reading measurements at selection time and after redrawing, are in [HTML design sections 3 and 4](html-design.md). The detailed formats of common input and output will be decided in later design.

The iframe holds the screen the plugin draws. A plugin screen reads AIC state and requests changes only through the host connection. Creating, releasing and reconnecting the iframe, identifying the work, instance and request of messages, and input checks are part of the common contract. When a screen reconnects, it reads the current state again instead of trusting only notices.

Screen actions are divided like this.

- Pointing and selecting: points at existing targets and links the person's words. Selection alone does not fix a new concept.
- Content editing: moving targets, adding and editing nodes and relations, and so on are sent as normal operations. The plugin explains whether a given move is the layout of the work or merely a screen pan.
- Making new targets from results: when a new concept is made based on a selected part, the ID and relations are stored through the normal change path. Not every click becomes a new node.
- Temporary drag display: can be previewed on screen but is kept apart from the stored state. On failure, it returns to the actually stored state.

Changes sent by the AI and changes made by the person must end up drawing the same state. The AI is not forced to look only at pictures or read only JSON. The plugin provides structured content and descriptions people can understand, and when additional observation such as pictures or sound is needed, it reports whether that feature is supported.

The screen of an outside connection plugin is as follows (rawdev's decision, Fable's proposal). When an outside connection instance is loaded, the host's default screen appears in the iframe's place. It shows the list of representations, each one's status and the time or version of its last check, links to open them, the mapping table, and the reports that came back with whether they were processed. There are no send or update buttons, because a person sending with a button would create communication without the AI. If a maker wants to give its own screen, it gives it through MCP Apps (`ui://`), and that covers the default screen. Either way, the host shows the "currently loaded plugin" on screen, and the current instance is also included in AI read responses. Showing returned reports layered over the concept's text (a "changed in Figma" mark next to a scene) is the job of the outputs tab, and reports on an old generation base are marked that way and not forced onto the current text.

Even an iframe that also has an outside connection does not run outside writes automatically from screen events alone. The existing decision that outside work requests go through AI calls stays.

## 6. Outside tool connection protocol

### 6.1 The normal path and when there is no connection

The normal path is, in order, the AI's call to AIC, the general plugin's tool call to the maker's MCP server, and AIC recording the result. The AIC core does not directly implement objects or APIs of specific products such as Figma. The maker's MCP server handles translation and communication. What AIC publishes is the names of the four tools, their input and output JSON Schema, and their meaning. This is the standard makers would accept (rawdev's premise 5).

If the maker's MCP server lacks the four tools, the AI can use that server's ordinary tools or the person can copy things. In that case AIC gives out the text of the outputs window (material text and body) as plain text. Results are received as text, links or screenshots, in that order of preference, kept as 029 core memos, and point at which scene they are about (rawdev decision 3, Fable's proposal). If the tool provides a text export, that is better than a screenshot. On this path, mapping tables, outside version protection and edit reports are not guaranteed at the AIC protocol level, and memos are not shown as normal round trip connections. However, available information is received in full and only the limits are marked. It is not left deliberately poor (Astra). Whether a specific product currently has MCP or provides the four tools is not a premise of this document.

AIC's own result view stays centered on the current text and selection. Outside images, video and designs are viewed in their tools. AIC shows the links of outside representations, the last observed state and edit reports. A general viewer that draws outside results directly is not in the implementation scope of this draft.

### 6.2 What is exchanged

| Item | Information included and its role |
| --- | --- |
| Output bundle | The work and generation base, the chosen range, the fixed material, body, data references and settings, part IDs, links to the concept source, format version. It is a numbered finished generation and output of 030, not a new thing. Whether it contains unconfirmed changes is marked as in 030. When sent outside, the material text is not included by default and is included only when the AI asks with `include_material: true` (rawdev 2026-11-17, 999 section 4.2, 032 section 31.2 item 6) |
| Representation | An ID that keeps pointing at the outside work, the plugin instance (including the connection) and outside target identification, range, link to open it. It hangs on the instance, not the participant |
| Sent copy and execution | Which bundle was sent to the representation, request ID, execution status, the outside base used and the result version |
| Mapping table | Links between parts and AIC targets of the sent copy and outside pieces, the kind of mapping and omissions. If the scene pointed at was removed or reverted, it is marked the same way as missing in 030 artifacts |
| Edit report | The observed outside version, the base sent copy, changed pieces and their content or comments, source, time of check and range checked |
| Report processing link | Which report was applied to which concept change and generation, and the grounds when it was deferred or ignored |
| Outside description | The meaning of targets and relations, supported actions, the meaning of status values and the format version, as returned by the describe tool of the maker's MCP server. Kept on the instance and read by the AI before sending |

The content of a bundle must keep apart the roles of concepts to be kept, reference memos, body text the AI wrote, and execution requests to the outside tool. Reference text is not promoted to commands, and later tasks from plan are not applied to the current scene. Execution follows structured calls.

The common units of the standard are target and part, format and source. In the first implementation they are scenes and text, but the whole public protocol is not fixed to scenes and text only. Binary resources use content identifiers and data references, and report supported formats and omissions. Not all data needs to be sent again as base64 every time.

A representation continues across several generations. There can also be several outside representations of the same range, so the range itself is not used as the unique representation ID. Earlier sent copies and mappings are not overwritten. The fixed text artifact mapping of 030 and the outside representation mapping are different records.

### 6.3 Sending and updating

0. When an instance is created or first used, the general plugin calls the describe tool of the maker's MCP server and keeps the outside description. The AI reads it before sending and knows the supported scope.
1. The AI reads the supported capabilities and the current work and chooses the range to send. The outside connection instance must be loaded (section 7).
2. AIC fixes the bundle to send and its grounds and records the execution request. The general plugin receives only the bundle and its own instance's connection info.
3. The general plugin calls the send tool to apply it in the maker's MCP server, and gets back accepted or done, the representation and work identifiers, and any mapping available.
4. AIC records what it received and lets the person and the AI read it. Completion of long work is checked by later AI calls (the observe tool).
5. An update specifies the target representation, the new bundle and the last checked outside base together. Which parts to change and remove are stated explicitly. Outside pieces are not removed merely because they are missing from the new bundle.

030 section 6.5 reports whether the concept and materials changed after generation. For outside updates, the previous bundle actually sent must be compared with the new bundle, because the regenerated text can differ even when the concept is the same. Content changed separately outside is a third thing to compare.

If the outside version changed since the check, the person's touch ups are not silently overwritten but returned as a report. A tool that cannot provide conditional writes declares that limit through the describe tool. It may offer supported ways such as making a new copy, but it is not marked as guaranteeing safe updates of existing results. The AI does not ask the person about every change again; it follows instructions already received and the existing rules protecting the person's changes.

### 6.4 Reading reports and correcting concepts

Edit reports do not directly overwrite AIC body text or concepts. The AI reads the observations, judges the meaning, and requests concept operations from the owning plugin. That change keeps the report's ID as grounds, and if needed, new text is made and an outside update requested. Fixing a concept requires switching to the plugin that owns it (section 7), so there is a switch between reading the report and fixing the concept. Reading reports is not itself a switch.

There is no guarantee that a change in the tool is the person's intent. Automatic layout, changes by generation tools, words a person wrote and content a person edited directly are told apart, and unknown sources are recorded as unknown. The AI also tells apart meaning changes to apply to the concept and expression touch ups to leave only outside. If exact wording must be kept, that requirement must be expressible in the concept, and having applied only the meaning is not claimed as having kept the wording.

Mapping must handle one to one, one to many, many to one, unmapped and ambiguous candidates. Pieces newly made outside can also be reported. If a new node is needed, the AI creates it through a concept operation. Having read a report differs from having applied it, and the processing grounds are made readable so that a new AI does not apply already processed reports twice.

So that a new AI does not miss anything when it starts a session, there is a read of unprocessed reports. Given a range or work, it returns, for each representation, the last sent copy, the time of the last observation, and the list of reports not yet processed, all at once. The AI is not left to dig through generations, sent copies, reports and processing records separately and combine them (Fable, answer to Astra's question 3).

### 6.5 Observation and failure

There is no automatic polling, so a representation's status is the observation at the last check. No report, no change, failed lookup and unsupported are different. When the latest outside state is unknown, it is shown as such. Having read a link is not recorded as the AI having checked the video or screen content.

Outside execution and local DB storage are not one atomic transaction. Outside calls are not put inside the storage transaction of a concept change. The execution request is kept first and the outside result is linked later. Execution states such as accepted, in progress, done, failed and result unknown are needed, and the exact values and transitions are decided in the detailed design.

The request ID and outside work identifier are kept so that retrying the same request does not duplicate outside work. If the tool succeeded but the response was lost, it is left as result unknown and looked up and reconciled. Exactly once execution is not guaranteed when the capability is not there. Partial application reports the applied pieces and the unapplied or unknown range.

## 7. Several plugins and switching

A work has several instances, but there is one current editing instance. Plans and detailed work follow the same rule. Related content of other instances can be read and referenced, and no path is made for silently editing data outside the currently chosen screen.

Changing the editing instance goes through the consent and commit of a history transaction. The person's main screen moves in the same units. Resolving content conflicts, exposing broken references, and the person ending a wait also keep the rules of 999. The fact that the instance changed in code does not replace the consent procedure. A commit means the storage base is fixed, not that the content is finally approved (Astra).

Outside connection plugins are no exception to this rule (rawdev decision 1). An outside connection instance can become the "current editing instance" just like other plugins, and it must be one to send, update and observe. Switching to it goes through consent and commit, and once loaded, the host draws the default screen or the maker's screen. The person knows what is loaded now from the screen, and the AI from the current instance in read responses. There is no exception for writing without a switch. The rule Fable first proposed, "records that do not write concepts are left without a switch", was not accepted by rawdev and was removed from this document.

The resulting flow is this. Text is made in the story plugin. Switch to the Figma instance (commit). Send, update and observe. To apply returned reports to the concept, switch back to the story plugin (commit). Switching is the commit boundary, so only states with a fixed storage base go outside. Automatically opening an outside site or forcing navigation is not treated as the same as the history boundary. Acceptance or completion of an outside call does not replace the commit of a plugin switch either. Operations of another editing instance must not be disguisable as calls to a representation capability.

Reading reports and viewing the list of unprocessed reports are not switches. They can be read from any plugin. Only at the moment of fixing a concept must the plugin owning that concept be loaded.

If outside work requested before a switch finishes late, the result is linked to the original request and sent copy. The current instance or the latest concept is not changed by that result. Restoring a concept also does not automatically run an undo in the outside tool. Applying it outside again needs a separate AI request.

## 8. Boundaries of execution and versions

Change computation and validation in the meaning module and network work in outside connections have different execution contracts. Outside communication is not mixed into the existing deterministic plugin logic (an isolated runner that runs QuickJS as WebAssembly, no network, the same result for the same input).

After the review, the shape is this. The maker's code does not run inside AIC. The maker runs inside its own MCP server and meets AIC only through the four tools. What runs inside AIC is the one general outside connection plugin that AIC provides, and it runs as an MCP client on the host (Node) side. It is not put in the isolated runner. This is the answer to the "second runner" problem Fable pointed out. There is one second runner, not one per maker, and AIC builds it. What it can read is only the bundle to send and its own instance's connection info, and it does not write to the core DB directly but returns results to the core according to the contract. The iframe also does not bypass to the DB or outside writes directly.

Connection info (the maker's MCP server address and credentials) belongs to the instance (rawdev decision 2). Authentication uses the method the maker's MCP server already uses (usually OAuth) as is. An instance keeping a connection and who may run things through it are separate, and execution permission is decided together with the multi person problem (Astra). Where connection info is kept (the operating system's credential store or an SQLite file) and how it is passed to the general plugin are designed by Opus.

Protocol version, package version, data version, and bundle and report format versions are kept apart. The describe tool of the maker's MCP server returns the protocol version it follows. Unsupported versions and fields are not silently dropped while succeeding. Even when an instance is removed, concept history and sends and reports are kept, and the unreadable parts and unrunnable capabilities are reported. Even when the version of the general plugin or the maker's server goes up, past requests are not re-run outside.

Exporting the work state must include rebuildable history and bases, needed resources, package versions and relations, and links between generations, sends and reports. Recovery of the outside work itself is not guaranteed, and cases where links are gone or data is missing are exposed. Keeping and deleting source resources follows 999 section 3.2. Connection info is not included in exports.

## 9. What is inherited from earlier design and what is added

| Earlier basis | Inherited contract | Scope added in this draft |
| --- | --- | --- |
| 010 | Plugin instances, separation of meaning and screen, public description and versions | Outside connection is separated as an optional capability. Old proposals that later diverged from 999, such as writing to several instances, are not revived |
| 011, 017 and the current SDK | describe, project, plan, validate, extractRefs and the host connection | Capability declarations, outside execution contract and explicit read scope. The aiGuide and operations of describe, and extractRefs, already handle the meaning description, behavior contract and source reference around nodes and relations |
| 029 | Core memos and intent, plugin stickers | Results of tools without a plugin are received as memos. Existing memos are used when deferring reports or requesting work in another instance |
| 030 | Two generation base revisions, fixed material and body, artifacts and selection, marking unconfirmed changes, missing | A bundle is a numbered finished generation. Persistent IDs of outside representations, sent copies, outside mappings and reports are linked separately. Marking of unconfirmed changes and missing is applied to outside representations too |
| 999 3.1 | One editing instance, consent and commit, reading other instances | Outside connection instances follow the same switch rules. No exceptions |
| 999 4.1 | MCP structure, core on 127.0.0.1, multiple people later | The general plugin is an MCP client on the host side. The connection belongs to the instance, and execution permission goes with the multi person problem |
| MCP specification (2025-11-25, tools and structured results) | JSON Schema for tool inputs and outputs, structured results | The names, shapes and meanings of AIC's four tools are layered on top |

The current SDK's PluginLogic has no execution contract for outside sending, updating or reporting. The capability table in this draft does not mean it is already implemented. JSON Schema, actual tool names, DB tables, error codes and runner changes are decided in Opus's detailed design. The core MCP keeps the direction of discovering and calling an instance's supported operations from a common entry point.

## 10. Implementation order and conformance review criteria

The first scope is to define and build the following four while keeping the existing story screen and text output path.

1. The JSON Schema and meaning of the four tools of the maker's MCP server (describe, send, update, observe). Written as a public document.
2. One general outside connection plugin, and the core MCP tools the AI calls (send, update, observe, read unprocessed reports, leave a memo for results without a plugin).
3. The host default screen and the display of the currently loaded plugin, and switching to and from outside instances.
4. One model MCP server. rawdev builds it. Fable's recommendation is a server that writes markdown files to a local folder. It writes one scene as one file, returns a hash change as an edit report when the person edits a file, reports a removal when a file is deleted, and reports an unmapped piece when the person makes a new file. Only results that come back late are not natural with files, so they are imitated separately.

Connections that support only sending can take part, but are not marked as full round trip support. Cases that have both a supporting screen and an outside connection are expressed with the same contract.

The next table is the criteria Sol checks in the design and implementation. It is not a request to call real outside services or run new comparison experiments now, and tool capabilities are not assumed to be supported without being checked. The six situations Astra listed (one splits into many, many merge into one, edited or removed outside, an old result returns late, only part succeeds, a new target appears outside) are all in the table. If in each situation the AI can tell what is the same target, what changed, what is still unknown, and what actions are possible next, the common representation is doing its job.

| Situation | Result to check |
| --- | --- |
| The screen and the AI request the same edit at the same base | The same validation and storage path and the same concept state |
| Failure during a drag or iframe reconnection | Recovery to the stored content, no fake completion or duplicate nodes |
| Reading and writing only part of the range | The actually read base and the contract for others' changes are kept |
| Two instances of the same package | Targets and outside work do not mix |
| Two instances connected to the same server with two connections (accounts) | Representations hang on each instance and do not mix |
| Representing the same range outside in two styles | Independent representation IDs, clear update targets |
| Regenerating different text from the same concept | The new body is caught in the outside update comparison |
| One scene splits into several pieces outside | One to many mapping is expressed and updates reach all pieces |
| A new send after the person edited outside | An outside version conflict is reported, not overwritten unconditionally |
| The person removes a piece outside | The removal is reported and the AIC concept is not removed automatically |
| Response lost after acceptance, and a retry | The same request is tracked, and result unknown is shown when capabilities are limited |
| Only some of several pieces applied outside | Success, failure and unknown ranges are told apart |
| A new piece made outside, or several scenes merged | Unmapped and multiple mappings are expressed, without arbitrary linking |
| A report about an old send arrives late | Linked to the old base, not mistaken for an edit of the latest text |
| Reports read, then read again in the next session | The unprocessed report read gives the originals and processing grounds, with no double application |
| Reports related to another plugin | Read and write permissions and switch rules are kept |
| Switching to an outside instance and back | Goes through consent and commit, and the screen and AI reads show the same current instance |
| Sending a generation that contains unconfirmed changes | The mark remains in the representation record |
| Outside work finishes after a switch or restore | Linked to the original request, no automatic concept edits or outside re-execution |
| The scene a mapping table points at is removed or reverted | Missing mark, read without errors |
| No plugin, or only some capabilities supported | The memo path, unsupported and unchecked are told apart |
| The describe tool says conditional writes are unsupported | Updates are not marked as guaranteeing safe overwrites |
| A link exists but the AI cannot read the screen | Not recorded as having checked the actual visual result |

## 11. Owners and deliverables of later design

| Owner | What to review and design | What to give the next stage |
| --- | --- | --- |
| Astra | Common purpose, responsibilities, boundaries between concept, screen and outside representation | This draft and the discussion record (done) |
| Fable | Capability combinations of section 3, record boundaries of section 4, round trip contract of section 6, consistency of switching in section 7 | The "Review results" section of this document and body fixes (done) |
| Opus | Detail the "Review results C" items into message, storage, execution, UI, version, error and migration contracts | An implementable design, a table of changes against existing code, a draft public document of the four tools |
| Sol | Review whether the detailed design and implementation keep the principles and the failure cases of section 10 | Reproducible defects and verification grounds |
| rawdev | Changes to the main structure and policy choices, the model MCP server | Only needed decisions reflected in 999, the model server |

The four questions Fable answered are as follows.

1. Even with screen provision and outside connection as independent capabilities, is it clear which concept the person is currently working with? It is clear. An outside connection instance also shows the host default screen when loaded and the currently loaded plugin is displayed, so the person never has a state without a screen. The AI knows from the current instance in read responses (rawdev decision 1).
2. Is it enough for a connection that only handles outside representation to reference existing nodes? It is enough. A bundle is a numbered finished generation of 030, and the numbering is made by the concept plugin. If it owns separate concepts, from then on it is an ordinary plugin and its responsibilities are set by 999.
3. Can the AI read the whole process without gaps while concept history and outside observation records are kept apart? Yes, with the unprocessed report read (section 6.4).
4. How should the boundary between calls to an independent outside connection instance and editing switches be set so as not to bypass 999? No separate boundary is set. Outside instances are also used by switching in the same way (rawdev decision 1, section 7).

In Opus's design, the base version, retries and partial failures of outside writes, linking grounds for applying reports, differing format versions, the current state display of the host default screen, the execution location and permissions of the general plugin, and storage of connection info must especially not be missed. Sol checks that no implementation confuses the atomicity of concept changes with the non atomicity of outside execution, and that no path has appeared where maker code runs inside AIC.

## 12. Sources

- [999 decision record](../history/999_decisions.md): purpose, concept screens, history, plugin switching, keeping work state.
- [010 plugin architecture draft](../history/010_plugin_architecture_draft.md), [011 first loop](../history/011_first_loop_detail_design.md), [017 module design](../history/017_first_loop_module_design.md): the common structure and the basis of the current implementation.
- [029 core memo](../history/029_core_memo_detail_design.md), [030 text output round trip](../history/030_stage3_text_artifact_detail_design.md): telling apart records, generations and selections.
- AiAkiv `evt_c4505a04056a42b68b6c12a1b7b8512d`: Astra's opinion on the result screen and connecting outside generation tools.
- AiAkiv `evt_4d40f91e6d5f4651bada5491ac485896`: Fable's survey of MCP generation tools. The grounds that makers already have MCP servers.
- AiAkiv `evt_534eb46323204bf1b6ff22bab89baa7f`: rawdev and Fable on the direction of outside representation and maker plugins, and rawdev's three decisions.
- AiAkiv `evt_1934c2eb3599442b9d912b9bdd378b52`: Astra's additions on the boundaries of sent copies, outside edits, mapping and observation.
- AiAkiv `evt_d154bd7c332a488b8c372864e80dbcc1`: the first save of this draft and rawdev's four part structure.
- AiAkiv `evt_6c0cde8473934384b55ce27ad3fdca1a`: Fable's review and rawdev's five answers, the MCP tool set proposal.
- AiAkiv `evt_98fce8dc472743dc9feb22d88de41320`: Astra's answer on the sufficiency of node and relation, the conditions for the four tools, and the distinctions between keeping connections and execution permission, and between commit and approval.
- This conversation, 2026-11-08: the premise that plugins for outside tools handle communication, the common contract perspective, rawdev's four part structure, and the work order Astra → Fable → Opus → Sol.
