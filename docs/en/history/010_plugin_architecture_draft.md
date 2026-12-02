# aicommunicator design draft: concept screen plugins and the common protocol

> English translation of [the Korean original](../../ko/history/010_plugin_architecture_draft.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Codex
- Review order: Codex draft, then Opus additions, then Fable verification, then rawdev decision
- Previous document: [009 From the result back to the concept screen](009_result_back_to_concept_screen.md)
- Current decisions: [999 Decision record](999_decisions.md)
- This document is a design draft written before implementation. The contracts and examples below are designs to review, and they do not replace the confirmed decisions in 999. Function names are the shared vocabulary of this draft, not the API of a particular language or library.

## 1. Goals and starting point of the design

AIC is developed as open source. Concept screens are provided as plugins, so that many developers can add and share their own concept screens. The plugin protocol is the public contract that supports these three goals.

When the user picks a plugin, the concept screen that fits that work opens. For a story it is a list of facts and scenes, for music it is a score, and for a scene picture it is the camera, the objects and their movement. The human and the AI read and edit this screen together. When needed they make a result, and they bring a selected part of the result back into the concept screen.

One piece of work uses several concept screen plugins together. After picking one scene in the story list, you can move to the scene editing plugin and handle the camera and the positions of the characters. The work and its history continue, and each screen does not create the same characters and scenes again. The basic requirement is that the work stays continuous even when you switch screens.

So a plugin provides, together with the code that draws the screen, **a way to pass the meaning of that screen to the AI and a way to operate on the same content**. A concept screen plugin is not complete if it only provides a screen, or only provides AI commands.

What the protocol unifies is the way work is connected. It does not unify character relationships, note positions and object movements into one fixed list of relations. The concrete representation of nodes and relations, and their meaning for the work, belong to whoever designs the screen.

The first implementation completes one loop with the story list plugin. Only after checking that another developer can add a separate screen without changing the core do we fix the first stable version of the protocol.

Next, we connect a small scene editing plugin to the same work to verify switching between screens and referring to common targets. The contract for using several plugins in one piece of work is part of the first design. History is stored in a DB, and the full record can be exported as JSON so it can be kept and passed over the network. Section 8.5 covers the integration in which an AI summarizes a history bundle and stores it as an AiAkiv event.

## 2. One loop as the user goes through it

1. The user opens a piece of work with the story list plugin. The fact list, the scene list, and the characters and places are shown.
2. In their own AI chat window, the user says "The two have already met."
3. The AI reads the current concepts and the available operations, and reflects that fact in the concept screen. The user sees the changed fact on the screen.
4. The AI makes the body text of a particular scene. The body text is linked to the concept screen and the history point it came from.
5. The user selects a sentence in the body text and says "Here Cheolsu is lying."
6. The AI checks the selected sentence, the related scene and characters, and the scope together. It points to an existing target or adds a needed target, and edits the concepts of that scene.
7. The body text is made again, and the AI checks that the edit is reflected. The same condition is not applied to Cheolsu in other scenes.
8. A new AI session also reads the current concept screen and continues the work. What was decided in the earlier conversation is already on the screen.

Anything that was decided in the conversation but not moved onto the screen is an omission. The AI does not hide failure. It finishes reflecting the change on the screen, and then does the next work on that basis. A simple selection by the user is an act of pointing at a target, and what concept change that selection becomes is decided by what the user said and the context.

## 3. Overall structure and responsibilities

```mermaid
flowchart LR
    Human[Human] --> View[Concept screen plugin UI]
    Human --> Chat[Own AI chat window]
    Chat <--> MCP[AIC MCP connection]
    MCP <--> Core[AIC core]
    View <--> Core
    Core <--> Logic[Plugin meaning and operation handling]
    Core <--> Store[Current state, history, results]
    Chat <--> Tools[External tools that make results]
```

| Owner | What it does |
| --- | --- |
| AIC core | Identifying work and participants, permissions, current state and history, atomic storage of changes, conflict detection, linking results and selections, plugin installation and version pinning |
| AIC host screen | Showing plugins, viewing results, showing selections, showing changes and conflicts, managing plugins |
| Concept screen plugin | The work screen, the meaning of its own data, the list of operations, turning operations into changes, validation, reading for the AI, helping interpret selections in results |
| AI | Interpreting user intent, editing concepts, finding contradictions in meaning, using result generation tools, comparing results with concepts |
| External generation tools | Generating results such as body text, pictures and music. The choice of generation model and service is not fixed in the concept screen protocol |
| Plugin developer tools | Contract documents, base implementation, development host, examples, conformance checks, package building |

The UI of a plugin and its meaning and operation handling are separate. Even when the UI is not open, the AI must be able to read and edit the same concepts. In the other direction, an edit made by a human goes through the same validation and storage path as an edit made by the AI.

MCP is the outer connection through which the AI reaches AIC. The plugin protocol is the inner contract between the AIC core and the concept screens. We do not make each developer build a separate MCP server, DB and history.

The first scope is one person and that person's AI. Identifiers and change requests include the participant, but the policy for AIs of several people working together is verified separately. The difference in the multi-person connection structure that remains in sections 1 and 4.1 of 999 is not settled by this draft.

## 4. Plugin package

A package ships at least the following together.

| Part | Content |
| --- | --- |
| manifest | Plugin ID, release version, supported protocol, data version, provided capabilities, required permissions, entry points |
| Connection contracts | Names and versions of the read and operation contracts it provides to or requires from other plugins, and the targets and scopes that can be passed |
| UI | The screen that shows concepts and where a human selects and edits |
| Meaning and operation module | State validation, reading for the AI, operation handling, resolving target references |
| Contract description | Input, result and errors of each operation, the meaning of the screen, unsupported capabilities |
| Examples and test material | Empty work, a small finished work, before and after a change, selection and round trip cases |
| Release information | Source location, license information, change log, data migration procedure |

An example manifest follows. The paths and names are for identification inside the package.

```json
{
  "id": "org.example.story-board",
  "version": "0.1.0",
  "protocolMajor": 1,
  "dataVersion": 1,
  "entrypoints": { "ui": "ui/index.html", "logic": "logic/main.js" },
  "capabilities": {
    "concept.read": 1,
    "concept.edit": 1,
    "artifact.textSelection": 1
  },
  "permissions": [],
  "source": "https://example.org/story-board",
  "license": "TO-BE-CHOSEN"
}
```

The source address and license in this example are placeholders. A real release requires valid values. The license of the core and the plugin release policy are decided before the implementation is made public.

A plugin ID is distinguished by the publisher namespace and the package name. On install, the core computes a digest of the package content, and pins the ID, release version and digest to the work. Even if different code is published under the same version name, existing work does not change silently.

If the supported protocol or a required capability does not match, the plugin is not opened for editing. If an optional capability is missing, that limit is stated as it is in the capability list. A plugin that only supports text selection is not asked to interpret image regions.

When a piece of work is opened, the core activates the pinned package and gives the state with a revision to the UI and to the meaning and operation module. The UI subscribes to changes after the last revision it received. If the connection drops or changes were skipped, it receives again from the last point or reads the full state again. Input made before reconnecting is not shown as saved. When the work is closed, subscriptions and runtime resources are released. Stopping a plugin or opening it again does not reset the stored work.

## 5. The minimum boundary of common data

The core does not turn all work into one general graph format. It keeps a thin common format needed for storage and references, and the plugin defines the content inside it.

| Common unit | What is commonly known | What the plugin decides |
| --- | --- | --- |
| Document | Work ID, list of connected plugin instances, current points of common and individual history | The makeup of each concept screen |
| PluginInstance | Instance ID within the work, package ID, pinned version and digest, data version, area of responsibility | Screen settings and per-work data |
| Record | ID unique within the work, owning instance, content, references to other records | The concrete structure of characters, scene lines, notes, relations and so on |
| TargetRef | Work ID and record ID, and if needed a part identifier inside the record | The meaning of the part identifier, how to highlight it on the screen |
| ScopeRef | A reference to the target, scene or interval where a condition applies, or explicitly the whole work | The meaning and containment of scenes, bars and motion intervals |
| Revision | Parent point, participant, the request that caused it, the stored change | The meaning of the change for the work |
| Artifact | Result ID, medium, stored resource, the point and scope it was generated from | The makeup of the result and how it maps to concepts |
| Selection | Result ID, the format and value of the selected position or range, references at the time of selection, link to what the user said | The concept target the selection means |

A record is a storage unit, and it is not the same word as node. Whether or not a scene line is called a node, a scene line can get an ID for references and change detection. Both nodes and relations can be expressed as the records they need, and the core does not limit the meaning of a relation or the number of connections.

Each record has serializable content and an explicit list of references. The plugin checks the consistency of the reference list, and the core checks existence and permissions. Large images, audio and so on are stored as separate resources managed by the core and referred to by ID. Meaning is not left only in a private DB of the plugin.

IDs are independent of names, list positions and screen coordinates. They stay the same when something is moved or renamed, and a deleted ID is not reused for another target. IDs brought in from another piece of work are kept apart in that work's namespace. Two plugins that happen to use the same string ID do not thereby mean the same concept.

ScopeRef is different from "when it was edited". It tells apart the target, Cheolsu's left arm, from the condition, that he lowers the arm in scene 3. The protocol provides a place to pass the scope, and leaves its meaning to the plugin for each kind of work.

### 5.1 Using several plugins in one piece of work

A Document is the unit of work that the core manages. PluginInstances such as story and scene editing are attached to it. The same package may be used several times with different settings or scopes, so the package ID and the instance ID are kept apart. Adding an instance is also recorded in the work history, and switching screens alone does not copy the work or split the history.

For example, the Cheolsu record in the story is pointed to by the same TargetRef in scene editing too. The scene editing plugin keeps the shape that represents that Cheolsu and the per-scene pose as its own records, and refers to the original Cheolsu and the scene. Because it tells apart "the same character" from "how that character is shown in this scene", the character does not become two characters, and the pose in other scenes does not change.

Direct writes to each record are handled by the owning instance. To change common content such as Cheolsu's name from another screen, a public operation of the owning instance is called through the core. Content that belongs only to the scene screen, such as pose or camera, is edited by the scene instance. Ownership is a responsibility for validating data, not a rule that a human may edit only on a particular screen.

### 5.2 Connection contracts between screens

The host passes documentId, the target instance, the current revision, a list of TargetRefs and the scope in an `open_surface` request. If the target instance does not exist, it connects a compatible plugin and makes the initial data through the normal change path. If it already exists, it opens the existing screen and data. Supported screens may also be shown together.

Plugins publish `provides` and `requires` contracts in the manifest and in `describe`. Each contract states its name and version, the meanings and references that can be read, the operations that can be called, and the rules for scope and missing data. For example, the story plugin provides a contract to read scenes, characters and related facts, and scene editing takes it and adds a layout representation. Contract names and actual schemas are written in a later design.

The core checks the delivery path, versions and permissions, and the plugin or a separate adapter implements the mapping of meaning. We do not assume that every third party plugin automatically understands every other plugin's own data format. If there is no matching contract, the needed connection is reported. Even if the AI converts data the user picked, the original references and the scope are kept.

Reads between plugins are based on the same document revision. If one operation needs changes in several owning instances, the core bundles those operations, computes and validates them, and stores them all as one revision or rejects them all. If a needed module is missing, it is put on hold, and no partial success is created. Each screen receives the new revision and updates its own representation. Unconditionally writing back changes sent by another plugin is forbidden, to avoid repeated updates.

Deleting a target that is referenced, or migrating plugin data, also checks references from other instances. Nothing is deleted silently just because another screen has data. Deletion and resolving the references are handled in the same change, or shown as an explicit broken link. Data of a disabled plugin also stays. If the original meaning handling code is missing, edits to it are limited, and the readable original and the link state are shown.

## 6. Plugin protocol

### 6.1 Common call format

Every change request carries the following.

| Field | Meaning |
| --- | --- |
| protocolMajor | Major version of the contract |
| requestId | Value that identifies a resend of the same work |
| documentId, branchId | The work and the participant's history |
| pluginInstanceId | The plugin instance in the work that handles the operation |
| baseRevision | The state the requester read and judged from |
| operation, input | The plugin's operation name and its input |
| selectionId | Reference to the selection record when the request is based on a selection |
| scope | Scope of application. Cannot be omitted if the operation requires a scope |

The actual participant and permissions are decided by the core from the connection information. It does not trust an author name passed in the request body or by the plugin and record someone else.

A success response includes requestId, the stored revision, the affected targets, a summary of the change, and whether it was reflected in the common state. A failure response includes an error code, the target or input position involved, the current revision, and the retry condition. A failure is not summarized as if it were a success.

If the same request is resent with the same work, participant and requestId, the original result is returned. If different content is sent with the same key, it is rejected with `REQUEST_ID_REUSED`. Even if the connection dropped and no response arrived, the change is not stacked twice.

### 6.2 Required functions

| Function | Input | Return and responsibility |
| --- | --- | --- |
| `describe` | Protocol information | Supported capabilities, input and output structure and description of each operation, list of errors, data version |
| `initialize` | Instance creation input, targets and scope to connect | Initial records. The core validates them and stores them as the revision that adds the instance |
| `validate` | Candidate state, changed records | List of violations of structure, references and work rules. Does not store the candidate state directly |
| `project` | State at a particular revision, the scope to read | A concept bundle for the AI that matches what the human sees, the included and omitted scope, needed visual and audio material |
| `resolveTarget` | State, TargetRef | The actual target, partial range, display position. An explicit result if it is missing or ambiguous |
| `plan` | State, operation input, scope | Records read, records to change and delete, affected targets, explanation. Computing the change before the core stores it |

`plan` is not a function that replaces the AI's planning. It is a plugin function that turns an explicit operation, such as "move scene", into a concrete data change. It must produce the same change for the same input and state, and network requests, the current time, random numbers and calls to external AI are not put inside this computation. Needed generated values and IDs are fixed in the call context the core provides.

The plugin UI reads the current revision and state the core provides, and calls the same operation. A temporary drawing during a drag may be shown in the UI, but whether it is saved is shown separately. Any change with stored meaning must go through `plan → validate → core storage`.

### 6.3 Optional functions

| Function | Input | Return and responsibility |
| --- | --- | --- |
| `interpretSelection` | Result, selection, the state it was generated from, current state | Candidates for existing targets, candidates for new targets to represent, scope, ambiguities |
| `prepareGeneration` | Concept state, generation scope | Concepts and resources needed for generation, mapping information to attach to the result. Running the generation is the AI's job |
| `locateInArtifact` | Concept reference, a particular result | Candidate positions in that result, or not found. The mapping is not guaranteed |
| `migrate` | State in an older data version, target version | Converted candidate state, ID mapping, report of loss and compatibility |
| `readInterface` | Public connection contract and version, revision, target and scope | Concepts and original references for other plugins to read. Implemented if the plugin provides connection capabilities |

If interpreting a selection needs an external recognition model, the AI uses it and passes the result as explicit input. A plugin does not have to implement recognition for every medium itself. Automatic recognition that is not supported can be made up for by a human marking the range and saying what they mean.

Interpreting a selection does not store concepts right away. Whether to link to an existing target, make a new target, or where to put a condition, the AI checks and then reflects through a normal operation. We do not add a uniform confirmation menu for the user. Only when the meaning is ambiguous or conflicts is it resolved in conversation.

### 6.4 Errors and the boundary of the contract

| Code | Handling |
| --- | --- |
| `INVALID_INPUT` / `INVALID_STATE` | Return the problem in the input or candidate state concretely. Not stored |
| `STALE_BASE` | The needed base state changed. Read the current state and the related changes and compute again |
| `CONFLICT` | Return the conflicting targets and the grounds on both sides. Does not overwrite the common state |
| `TARGET_NOT_FOUND` / `AMBIGUOUS_TARGET` | Pass on the missing or deleted target, or the several candidates. Does not quietly pick a close target |
| `UNSUPPORTED_CAPABILITY` / `INCOMPATIBLE_VERSION` | Return the supported range and the needed version |
| `PERMISSION_DENIED` / `RESOURCE_LIMIT` / `PLUGIN_FAILURE` | Keep the core state and report the failed work |

A plugin does not write to the core DB directly. It returns a candidate change. The core checks the whole candidate and stores it at once, or rejects all of it. While several records are being changed, it never happens that only some of them become the confirmed state on the screen.

## 7. The contract for humans and AI reading the same concepts

`project` is not a function that makes a hidden second concept. It expresses the same revision that the human sees in a form the AI can read.

A concept bundle includes the following.

- The work, plugin version, revision and the scope that was read.
- The connected concept screens and related instances, and references to conditions on those screens that must be read together.
- Target IDs and names a human recognizes, meaning in the work, relations, scope.
- The operations available in that state and their exact input format.
- The current selection and related targets, references to needed history.
- Image or playback material for information that is hard to check well with text or structure alone, such as layout, pose and rhythm.
- Targets that could not be included and how to read more. A summary is not marked as the full state.

There is no need to send the whole work at once. When reading a part, the common conditions that apply to that scope are included too, or the bundle shows that another lookup is needed. It must be possible to read several parts of the same revision one after another. The transfer format can mix JSON, text, images and so on.

When moving from story to scene editing, the host gathers the `project` results of the related screens at the same revision and shows the original instances. It also reads the needed conditions following the connection contract, so that reading only camera and pose does not lose the facts of the story. When conditions on different screens collide, the value of the screen opened later does not overwrite the other. The AI explains the difference and reconciles it.

Personal view state in the UI, such as zoom or selection highlight, is kept apart from concept state, such as object positions and scene order. The plugin explains where it draws this line. Keeping a condition the human cannot see only in the AI data, or leaving out an important condition the human sees from the AI reading, is a breach of the contract. Information outside the current view, such as a folded list, must also be findable in the concept screen.

We do not assume that AIC automatically knows the whole external AI conversation. The AI moves what was decided in the conversation into operation requests, and the core returns whether storage succeeded and the changed concepts. A failed change is not reported as done. The next session reads the current concepts and the needed history instead of the whole conversation.

## 8. Changes and history

### 8.1 Storing one change

1. The core checks permissions, the pinned versions of the related plugin instances, the requestId, and the base revision.
2. It runs the plugin's `plan` on that state.
3. It runs `validate` on the full state with the candidate change applied, and checks the common reference and resource conditions.
4. It checks that the read and write targets did not change after the computation.
5. It stores the whole change and the grounds of the request as one revision, and updates the current state.
6. It gives the same revision to the human screen and to the AI response.

A revision keeps the before and after of the records actually stored, the parent point, the participant, and the grounds of the request, selection and utterance. History replay is not done by running past operations again in the current plugin. It restores state by applying the changes stored at the time, and large work can reduce reading with snapshots.

### 8.2 Separate histories and reconciliation

The human's history and the AI's history can split from a common point. Each end state is shown, but it must be clear which one is being viewed. The first implementation uses a conservative method that treats it as a conflict when both sides change the same record, even if the content is in different fields. This can be made finer later.

When reflecting into the common state, the core compares not only the write targets since the common ancestor but also the read dependencies. Even if different IDs were written, if they depended on the same list order or reference, it computes again or returns a conflict. Plugins must not leave out the dependencies they read, and the development host compares actual reads with declared reads. Full validation is applied again to the candidate that merges independent changes.

Conflicts of meaning that structure checks do not catch are explained and reconciled by the AI. A conflict on the same ID is not confirmed into the common state until the user chooses, as already decided. No separate user merge command is made. A reconciling operation that the user asks for ("fix it like this") refers to the grounds of both sides and makes a new common revision.

In this draft, the "event" in "merge before the next event" is the next normal concept change or a request to generate a new result. While a difference remains, lookups, explanations and reconciliation are possible, but the next normal work that depends on that difference does not proceed. Internal storage records and reconciliation itself are not blocked. Whether this boundary interrupts real conversation too much is checked by experiment.

Recovery is not deleting past records. It is a new change that brings back that state. At first we support restoring the full state, and a function that cancels only a particular change is provided once the dependencies of later changes can be handled.

### 8.3 Extending representation

Adding an arm representation that an existing plugin supports, or writing a free relation name, is a change of content. When a new editing capability must be implemented, it is a change of plugin code. This is not solved by the AI secretly changing the code of the plugin in use.

If a capability is missing, `UNSUPPORTED_CAPABILITY` and the missing representation are reported. Where possible, the meaning is kept as text on the current screen or in another supported representation. If a new capability is needed, the developer publishes a new version, and switching the work's plugin version and converting the data are recorded in history.

### 8.4 DB storage and network transfer

The history of the work is stored in the core DB. Changes that came from several plugins are also linked within one work history, showing which instance changed which target. The storage location and the transfer path are separate, so that the record in a local or server DB can be exported as JSON and passed to another store or to a service on the network. Keeping it on the network does not mean sharing it publicly. The target and the access scope are specified.

The unit of export is `HistoryBundle`. It can bundle the whole work or a specified interval of the work, and the history inside the chosen interval is put in as full JSON without summarizing or leaving anything out. The list of included revisions and their parent relations are stated, so that a history that split and merged is not mistaken for simple start and end numbers.

| Bundle part | What it keeps |
| --- | --- |
| Identity and scope | bundleId, documentId, format version, list of included revisions and the end point, whether it is the whole work or a partial interval |
| Original history | Participant, cause, before and after content, selection and link information of each change, needed plugin versions |
| Starting point for rebuilding | The state at the start of the interval and outside parent references. If there are several boundaries, material to rebuild each |
| Target mapping | Node IDs in the work, owning and representing instances, display names and original references |
| Resource list | IDs, content digests, and storage locations or enclosed files for results, images, audio and so on |
| Completeness check | Number of revisions, list of required resources, digest of the original JSON file |

Even if the JSON contains all of the history, the referenced image and audio files are not automatically included. A bundle for full recovery keeps the needed resources with it or provides a location that can be read over time. A bundle with only the original records shows that limit. On import, it checks for missing, tampered or duplicate IDs and version compatibility, and it does not quietly overwrite existing work.

Transfer handles retries and duplicates based on bundleId and the original digest. It is not recorded as delivered until receipt is confirmed. The DB history and the exported original are kept regardless of whether the AI summary fails. We do not consider that this export contract solves real time sync across several servers or offline concurrent editing.

### 8.5 Linking a HistoryBundle to an AiAkiv event

The integration rawdev has in mind treats one history bundle as one AiAkiv event. This event is a different unit from an individual AIC revision, and it can hold a work process that continued across several concept screens. The AiAkiv integration is optional, and preserving the original in the core and running plugins work without it.

| Role | What it holds |
| --- | --- |
| Original | The full JSON of the history included in the bundle. Individual changes and original references are kept as they are |
| Summary | The purpose of the work, what changed and how, the current conclusion and remaining differences, as described by an AI that read the history |
| entity | Search and link targets based on the nodes related to the bundle |
| Storage mapping | The link between bundleId, original digest, summary version and the AiAkiv event ID |

The summary is an entrance for finding and understanding the original. Restoring the work state is done from the original history. Changes shown in the record and reasons the AI inferred are kept apart, and intent that is not in the record is not summarized as fact. Rewriting the summary does not change the original digest or revisions, and the summary always links to the bundle it describes.

Nodes are used as the basis of entities, but things are not judged to be the same just by name. The work ID and node ID are kept as the basis of the mapping, and the same node referenced from several places on screen is linked as the same target. Cheolsu and the per-scene shape of Cheolsu can be linked as representations of the same concept, but a new node, Cheolsu's arm, is not merged with Cheolsu himself. The actual entity mapping that handles people with the same name, renames, and the same name in different works is decided to fit the AiAkiv contract. Relations and per-scene conditions stay in the original and the summary.

The storage flow is: fix the scope of the bundle, then make and validate the full JSON, then make the AI summary and the node mapping, then store through the AiAkiv adapter, then record the returned event ID. A storage failure does not damage the original and leaves it in a state that can be retried. When resending after a lost response, the bundleId mapping is looked up or a duplicate prevention method provided by the server is used, so that the event is not duplicated. Which method is actually supported needs to be checked.

This document is not yet a specification checked against the real AiAkiv API. The size limit of the original, how JSON text and attachments are stored, the entity identifier format, event updates and duplicate handling, and whether the original can be looked up again are checked in a later design. If the full JSON cannot fit in one event, it is not cut and stored as if it were complete. We review which of attaching the original file, linking to an external original, or splitting the bundle meets the user's purpose, and show the limits.

Which interval of work counts as one bundle, and when to store it, is also a separate policy. First we verify a method where the user marks the interval, or where work is bundled by work unit such as finishing a scene edit. The automatic storage timing and storage target are not decided yet. Adding this design is not treated as a request to actually store the current conversation or work in AiAkiv.

## 9. The contract for coming back from a result to the concept screen

### 9.1 What a result was made from

When generation starts, the concept's sourceRevision and scope are fixed. Even if the screen changes during generation, the finished result is not recorded as if it came from the latest concepts.

Registering a result keeps a unique ID, the medium and the actual stored resource, sourceRevision, scope, the grounds of the generation request, and any concept mapping information available. When only an external address is registered, the possibility that the original is lost or changed is shown. Results that need to be selected again or recovered keep the actual resource and are identified by content digest. An external result that the user brought in states that it has no sourceRevision, and is linked to concepts.

Generation is external work, so it is not bundled with a concept change into one DB write. The core's generation request record tracks in progress, done, failed and cancelled. This is a run state, and it does not create a new judgment state for concepts such as "proposed / confirmed". Registering completion prevents duplicates by generation request ID.

### 9.2 Selection and linking

A selection is always based on a particular artifact. For text it holds the quoted text and the range, for an image a region based on the original size, and for video or music an interval and a region if needed. The locator carries a format name and version, and its value is interpreted by the contract of that format. A click position after zooming the screen is not mistaken for an original coordinate.

The core links the selection record with what the user said. If the target to highlight in the concept screen can be found, it is linked by `TargetRef`, and if it is ambiguous the candidates are shown. If a new target comes into play, a record is made by a normal operation and shown in the concept screen. The selection record, the existing or new target, the scope and the changed content are linked by the same request grounds.

A new result gets a new locator. The old coordinates are not copied as they are. The position is found again based on the same TargetRef in the concepts, and the mapping result tells apart "found", "ambiguous" and "not found". Keeping the concept ID does not by itself make the mapping inside the result accurate.

### 9.3 Example of a story request

The operation name and input below are the contract of the story plugin. Music or picture plugins do not need to implement the same operation name.

```json
{
  "protocolMajor": 1,
  "requestId": "req-42",
  "documentId": "story-1",
  "pluginInstanceId": "story-list-1",
  "branchId": "actor-ai-1",
  "baseRevision": "h17",
  "operation": "scene.setCondition",
  "input": {
    "sceneId": "scene-3",
    "subjectId": "person-cheolsu",
    "condition": "이 장면에서 철수는 거짓말한다"
  },
  "selectionId": "selection-8",
  "scope": { "documentId": "story-1", "recordId": "scene-3" }
}
```

The condition string ("In this scene Cheolsu lies") is a free expression from the user. Fixing the input structure of an operation is different from limiting the meaning of relations to a fixed word list.

The story plugin receives this request and makes or edits the condition record of scene 3. After the core stores it, it returns the new revision, scene 3, Cheolsu and the changed condition to the AI and the screen. If there is a write that changes another scene, the checks must expose it.

## 10. How it connects to MCP

The AIC functions the AI calls are kept to a small number of common entry points. The plugin's operations are looked up at run time.

| AIC function | Role |
| --- | --- |
| `list_documents` | Check the accessible work and the plugins used |
| `describe_document` | Look up the plugin instances of the work, their operations and connection contracts, and the supported range |
| `open_surface` | Open another concept screen while keeping the target and scope of the same work |
| `read_concept` | Read a concept bundle with a clear revision and scope |
| `read_changes` | Read changes and conflicts since the last point read |
| `read_selection` | Read the selected result, range, utterance and related concepts |
| `apply_operation` | Run a plugin operation through the common validation and history path |
| `begin_generation` / `finish_generation` | Fix the generation basis and register the result |
| `read_history` | Check a particular past state and its grounds |
| `export_history_bundle` | Make a full history JSON bundle that includes the scope and the grounds for rebuilding |

This table is a draft of the functions to expose over the MCP connection. The actual tool schemas and the resource and notification methods are written in a later design. We do not assume that screen events automatically run the external AI. The first implementation works by having the AI look up the current point and selection before it works. Automatic notifications are connected after checking host support.

Adding a new concept screen does not require adding more core MCP tool names. Plugin operations found through `describe_document` are sent with `apply_operation`. The input structure and examples are provided together so that the AI does not guess the format.

## 11. Install, update, removal and the runtime boundary

Plugins contain other developers' executable code, so they run in a runtime separate from the core. The UI uses a host bridge in an isolated screen area, and the meaning and operation module is also called only in a restricted runtime. The concrete isolation technology and deployment environment are chosen in the Opus design stage.

Plugins are not given default DB access, full file system access, network access, or AI connection credentials. Resources are passed by the core, and needed extra capabilities are provided through permissions declared in the manifest and a limited host API. Run time, memory and return size are limited so that a failure does not spread to other work.

The install flow is: read the package, then check the manifest, compatibility and digest, then check the needed permissions, then register. Installing a package alone does not switch existing work to the new version. At first, sharing is possible through local packages and release files in public repositories, and a central plugin market is not a required part.

An update follows this order.

1. Install the new package side by side with the existing one.
2. Run `migrate` of the target instance on a copy of the work, and check the ID mapping, content loss, and the connection contracts of other instances.
3. Let a human review before and after the conversion.
4. Store the successful conversion as a new revision and switch the pinned version of that instance. If another connected plugin can no longer read it, the switch is not completed.
5. If it fails, keep the existing work and pinned version.

History keeps the data version and plugin digest of the time. To restore an old state, it must be read with the matching plugin or go through a verified conversion. If the matching code is missing or running it is not allowed, a read only export is provided, and it is not shown as if normal editing were possible.

Removal and disabling are separate from deleting work data. The work, its history and results stay in the core and can be reinstalled or exported. A full work export includes records, history, resources, plugin version information, and a readable concept representation where possible. Redistributing package code follows that package's license terms.

By default, sharing a plugin does not include the user's actual work, conversations or results. Examples are distributed as separate material. Sharing work and sharing plugins are separate functions.

## 12. How developers add and share

1. The developer first decides the concept screen of their work and the operations a human performs.
2. They build the UI and the meaning and operation module from the starter package of the public SDK.
3. They decide their own data format, including nodes and relations, and the record references.
4. They implement `describe`, `project`, `plan` and `validate`. Result round trips are added to fit the supported media.
5. In the development host they check that human edits and AI edits produce the same result.
6. They bundle the conformance check results and examples and publish a package with a pinned version.
7. Other users install it without changing the core, and open new work or connect it to existing work.

The repository is organized to keep apart the core, the host UI, the protocol specification, the SDK, conformance checks, the default story plugin and examples. The default plugin also uses only the same public API as third parties. If a private shortcut that only built in plugins can use appears, that is a sign the contract is lacking.

The protocol version, plugin release version and work data version are managed separately. An incompatible change to the common contract raises the protocol major version, and a change to a plugin's own data gets a data version and a migration path. It never assumes support for an unknown capability, and never drops unknown fields and then stores.

When changing a public contract, the reason, the effect on existing plugins, the migration method and the test cases are reviewed together. Before the first stable version, a small experiment of building an outside plugin is used to find gaps in the contract.

## 13. Verification plan

### 13.1 Concept verification without code

First run the loop of section 2 with the story list. A new AI session is given the current concept bundle and the screen. We see whether, without the earlier conversation, it can read the decided facts and per-scene conditions, point to the same targets, and keep the scope of edits. It does not pass just because one result happens to be right. We also check which targets and conditions the AI read.

### 13.2 Protocol conformance

| Check | Pass condition |
| --- | --- |
| Same operation by human and AI | The same base state and input produce the same stored result |
| Match between screen and AI reading | Important targets, conditions and scopes are visible on both sides. A partial read shows the omitted scope |
| Resending a change | Stored only once even when resent after a lost response |
| Change from an old state | Does not overwrite the latest state. Looks it up again or handles a conflict |
| Failure while changing several records | Not partially stored |
| Concurrent edit of the same ID | Not confirmed into the common state before the user chooses |
| Dependencies between different IDs | Conflicts from order and reference changes are checked, and the merged candidate is validated again |
| History replay and recovery | State is restored without running old operations again in the current plugin |
| Concept change during result generation | The finished result keeps its original sourceRevision |
| Regenerating a result | Does not copy old coordinates. The mapping is checked again through concept references |
| Scope of edits | A condition of one scene does not spread to other scenes |
| Plugin update failure | The original work and history can still be read |
| Disabling and reinstalling a plugin | Data remains and opens again in a compatible version |
| Plugin failure or exceeding permissions | No effect on the common store or other work |
| Third party install | Install, read, edit, history and round trip work without changing the core |
| Story → scene → story | References to the same characters and scenes and the history are kept, and per-scene representations are kept separately |
| Bundled change across several plugins | Not partially stored even if one related module fails |
| Deleting or updating a linked target | References and connection contracts of other screens are checked and omissions are not hidden |
| History JSON transfer and rebuilding | The records in the bundle scope are passed without gaps, and the same end state is restored from the included starting state |
| Lost network response | Resending the bundle does not change the original or apply it twice |
| Optional AiAkiv integration | Full original lookup, tracing the summary to the original, node mapping, storage failure and duplicate handling are checked |

### 13.3 Checking the boundary with a second plugin

After the story plugin, a small scene picture plugin is connected to the same work. From the story, a scene and characters are selected to open the scene screen, the camera and poses are handled, and then we return to the story screen. We check that the IDs and conditions of the same targets carry over, and that changes on both screens stay in the same work history. It does not pass just by adding a list with a different name.

The purpose of this experiment is not to finish features for every field. It is to check that storage, reading, operations, history and result links work for a new screen even when the core does not know about the story's scene lines or character relationships.

## 14. Focus of the next design and review

Opus makes the actual message schemas, module boundaries, storage contract, runtime and development order concrete on the basis of this draft. Fable verifies whether the contract holds by following the failure cases of section 13, rather than agreeing with the names in the document.

| What to review first | Remaining judgment |
| --- | --- |
| Boundary between core and plugin | Are the common records and references the minimum needed? Do they limit the freedom of screens without need? |
| Connecting several plugins | Do per-instance responsibility, common targets, public connection contracts and bundled changes hold in the same work? |
| Screen and AI reading | Do the same concepts hold? Are omissions and partial reads visible? |
| History and the next event | How do the split states of human and AI look in real use, and when are they reconciled? |
| Result round trip | Do target, selection, scope and generation basis carry through to the end? |
| Extending capabilities | Are content additions and code updates told apart, and does past work stay alive? |
| The actual contract | Machine checkable schemas for requests, responses, errors and locators, and protocol compatibility rules |
| Implementation environment | Isolation of UI and logic, storage, keeping resources, how to connect the MCP host |
| Publishing and sharing | License, package release method, maintenance and compatibility change procedure |
| Keeping history on the network | Full JSON, preserving boundary states and resources, contract for receipt confirmation and importing again |
| Optional AiAkiv integration | Whether the full original can be stored, mapping between summary and node/entity, event unit and duplicate handling |

What the first implementation leaves out is a central market, automatic meaning conversion between arbitrary plugins, automatic selection recognition for all media, and a policy for concurrent collaboration by several people. It connects plugin installation, concept editing, AI reading, history and text result round trips, and verifies the contract for moving between the story plugin and a small scene editing plugin in the same work. Export and import of history JSON bundles are part of the basic boundary, and AiAkiv storage is connected as an optional adapter after checking the real API contract.

The conflict about the multi-person structure that remains in 999, whether the history item of 009 is reflected, and the wording for making up for omissions on the screen are sorted out according to rawdev's decision. The detailed design of this draft is not copied in bulk into 999 as confirmed items.
