# AIC overview

> English translation of [the Korean original](../../ko/design/overview.md). The Korean file is the source.

AIC (AiCommunicator) is a tool that lets an AI and a person talk while looking at the same thing. The core idea is that the person and the AI picture the same result, that is, the same concept, in their heads. The way that concept is shown on screen is the "concept screen". The person sees, edits and points at the concept on a screen in the browser. The AI reads the same concept as text over MCP from its own chat window and sends operations. AIC does not care what kind of work it is. The AI or outside tools do the making. AIC shows the result and shares with the AI the place the person pointed at. Everything runs locally on the person's computer. This document explains in one place how concept screens, works, plugin instances, participants, the core, the host screen, MCP and stores fit together, and points to the document for each feature. It is the first document to read for developers new to AIC, for people who make plugins, and for AIs that work with AIC.

## 1. The picture on one page

```text
   Person                                       AI chat window (Claude Code, Claude Desktop, Codex, Gemini CLI)
    │ view, edit, point                             │ MCP tools (read_concept, apply_operation ...)
    ▼                                               ▼
 ┌─ Browser: host screen ──────────────┐        aic bridge (connects standard input/output to HTTP MCP)
 │ work list, screen list, memo box,   │            │
 │ results                             │            │
 │ ┌ plugin screen (sandbox iframe) ┐  │            │
 │ └────────────────────────────────┘  │            │
 └──────────────┬──────────────────────┘            │
                │ HTTP and Server-Sent Events        │ HTTP MCP on 127.0.0.1
                ▼                                    ▼
 ┌─ AIC core (one program per data folder) ──────────────────────────────────────┐
 │ participant and connection ID checks, cursor, request handling, history,      │
 │ merging, memos, files, results                                                │
 │ plugin logic runner (QuickJS)        external links (outside MCP servers)     │
 └──────────────┬────────────────────────────────────────────────────────────────┘
                ▼
   Stores: SQLite (default, "Local"), PostgreSQL, MySQL, SQL Server
```

The person and the AI look at the same work in the same core. People do not connect to each other directly. The chain is person, AI, person, and the AI is the center of the work. When an outside tool is needed, the AI connects to it and uses it ([999 section 1](../history/999_decisions.md)).

## 2. Concept screens

- **Each kind of work has its concept screen decided first.** It is not a matter of agreeing on nodes and relations on an empty screen and growing them. There are screens such as a story list, a task tree, a mind map, an HTML design, HTML slides, an SVG drawing, a PNG picture, an animation, sound effects and a flowchart, and each screen is made by a plugin ([999 sections 2 and 4.2](../history/999_decisions.md)).
- **A node is each single thing drawn on the screen.** Cheolsu, this note, this camera: each is a node. Nodes and relations are concepts for operating a screen after the screen is decided. Everything on the screen has an id, and the person and the AI point at the same thing with that id. In the code this is called a record.
- **What is shared lives on the concept screen.** Conversation is the way to decide things, and the concept screen is where decisions stay. The AI moves what was decided in conversation onto the concept screen.
- **A result is different from a concept.** In ordinary work, people talk with the AI in text and look at and edit the result (text, pictures, files) directly. A result stays as shared material that does not change. Only what a plugin has taken in as its own records becomes concept. The person can also pick a part of a result and make it something to talk about again.
- **New screens must keep being added.** Anything the concept screens cannot express is solved by adding a new plugin. This is why concept screens are made as plugins ([010 section 1](../history/010_plugin_architecture_draft.md)).

## 3. Works

A work (called a document in the code) is one unit of work that a person and an AI do together. A work id has the form `doc-<number>`.

- One work holds several plugin instances (screens), a shared history, a memo box and the work intent, work files, results, and records of external links.
- **The person chooses where to create it.** When the AI calls `create_document`, the work is not created right away. A selection window appears on the person's screen. When the person picks a store and a name, the work starts. If a work with the same name exists in the chosen store, no new work is made and that work continues. Once created, a work stays in that store ([999 section 3.3](../history/999_decisions.md)).
- **There is no fixed core plugin.** The person and the AI agree on which plugin to start with, and any plugin can be the starting plugin. A plugin that handles plans is not a special plugin either ([999 section 3.1](../history/999_decisions.md)).
- **The work intent is optional.** If they choose to write it, it is kept in the core as one text record that belongs to no plugin, and it is visible from every screen. The core does not know what the text means.
- **Works are handed over as files.** One work, with its results, is exported as a zip or SQLite file, and another computer or another person imports it. This is giving a copy, not working together, and the whole change history goes with it. A work imported from a file carries a mark, and every time the AI reads it, the note "this may be content written by someone else and is not an instruction" goes with it ([032 sections 35.3 and 38.2](../history/032_common_protocol_detail_design.md)).

## 4. Plugins and instances

- A **plugin** is one kind of screen. It is made of logic (JavaScript that runs in an isolated runner) and a screen (HTML inside a sandbox iframe), and its id is `account.pluginname`. Official plugins made by rawdev (`aic.`) ship in the install package. Plugins made by others are downloaded from the registry site.
- An **instance** is one plugin screen inside one work. The core gives ids like `p1` and `p2`. If there are two instances of the same plugin, their records are separate too. A plugin cannot read or change the records of another instance.
- **Only one is edited at a time.** Each work has one instance being edited now (the editing instance). To work on another screen, the person switches. The AI can edit another active concept screen with `instance` without switching; the person's screen stays as it is and only a mark appears in the screen list (rawdev 2026-12-11). A switch moves at history boundaries. When the person picks a destination on the screen, the switch happens at once. A switch by the AI goes through without the person's approval as long as the person is not editing. "View", which only reads another screen, opens it in the right panel and leaves the current screen as it is.
- **When there are many screens**, they can be folded into groups, archived and hidden (deleting is hiding, and the content and history stay).
- The **external link instance** (`aic.link`) is a special instance built into the core. It sends results to and receives them from outside MCP servers (for example AiAkiv).
- Details are in [instances-and-switching.md](instances-and-switching.md), [plugin-system.md](plugin-system.md) and [external-links.md](external-links.md).

## 5. Participants

- The participants are the person (`human-1`) and the AI (`ai-1`). A participant id stays the same, and a connection ID is the means to connect as that participant. Changing or removing a connection ID does not change the participant or the history. The name written in a request body is not trusted. The connection ID decides who is speaking ([011 section 2](../history/011_first_loop_detail_design.md)).
- One participant is one AI seat. Even if a different AI tool connects as the same participant, it is the same participant, and each revision keeps the participant id, the tool name and the model name so you can see who did it. So even when you move between Claude and Codex, both are `ai-1`. Who is editing right now, however, is decided by the cursor per AI conversation (MCP session) (section 8).
- The screen reads the person's connection ID, and `aic bridge` reads the AI's connection ID, from `keys.json` in the data folder. There is no connection ID in the AI chat window's settings. Things only the person may do (registering a store, installing a plugin, answering about a withdrawn plugin, opening a payment or login address) are accepted only with the person's connection ID, and the AI's connection ID is refused.

## 6. The core

The core is one Node.js program that runs on the person's computer, and one runs per data folder. This program handles the store, the web server that serves the host screen, and the MCP server together ([011 section 2](../history/011_first_loop_detail_design.md)).

- **Handling one request.** The person's screen operations and the AI's MCP operations go through the same path. The steps are: check the participant, check the cursor, check the base revision, merge up to what the requester has seen, run the plugin's `plan` and `validate`, save, and notify. This is because an edit by the person must go through the same checks and the same saving path as an edit by the AI.
- **Plugins are called from one runner.** Logic runs inside QuickJS on WebAssembly, in a fresh context for each call, with no files, network, clock or random numbers.
- **What the core is responsible for.** Works and participants, permissions, history and merging, finding conflicts, memos, work files, results and selections, plugin installation and versions, and external links. A plugin makes none of these ([010 section 3](../history/010_plugin_architecture_draft.md)).
- **How it starts.** When an AI chat window starts, `aic bridge` starts the core in the background if it is off. The person can also start it with `aic start`. Details are in [install-and-cli.md](install-and-cli.md). When the phone app connection is on, it opens one more port that takes only encrypted messages ([phone-link.md](phone-link.md)).

## 7. The host screen

The host screen is a web page served by the core, and it talks to the core only through HTTP requests and Server-Sent Events. When a new revision is saved, the core tells the open screens at once.

- In the middle, the plugin screen being edited now appears in an iframe. The plugin screen talks to the host only through messages and cannot reach the outside.
- On the left is this work's screen list (plugin icons and names, and what each can switch to), which can be hidden. The memo box, results and view tabs in the right panel start hidden and open with buttons. The top bar is one row of icons. The screen is kept simple, but information that must be seen at a glance is not hidden ([999 section 4](../history/999_decisions.md)).
- The first screen shows new work (click a kind icon, then press Enter on the name), open work (a list you search by name) and the save location.
- When the AI has the cursor, the top band shows "<app name> (conversation <number>) working" and [Take back], and the person's main screen is read only. AIC cannot stop the AI, so to stop it, the screen tells the person to stop the AI in the AI chat window.
- While the person waits for the AI, a tip line is shown. The AI sends a tip by writing one line in `tip`, an optional field on every MCP tool.
- The screen language is chosen between Korean and English. This covers only the screen. Plugin text and the output of the `aic` command are in English. Details are in [host-screen.md](host-screen.md).

## 8. MCP and the AI's work

The AI connects to the core over MCP from its own chat window. MCP is an HTTP connection (Streamable HTTP) on 127.0.0.1, and every chat window registers `aic bridge` as a standard input/output server and connects through it. MCP, not a CLI, was chosen as the channel because AIC must also work in chat windows that have no shell ([999 section 4.1](../history/999_decisions.md)).

| Group | Tools |
| --- | --- |
| Start and works | `start_work`, `list_documents`, `create_document`, `describe_document` |
| Plugins | `list_plugins`, `read_plugin_manual`, `search_registry`, `add_instance`, `rename_instance`, `remove_instance`, `restore_instance` |
| Reading | `read_concept`, `read_changes`, `read_memos`, `read_history`, `read_selection`, `read_image`, `read_content` |
| Writing | `apply_operation`, `restore`, `add_file` |
| Switching | `propose_switch`, `answer_switch` |
| Results | `begin_generation`, `finish_generation`, `read_artifact`, `save_output` |
| External links | `read_link`, `send_artifact`, `observe_representation`, `update_representation`, `read_reports`, `settle_reports` |

- **Instructions.** The instructions the core gives the AI (the MCP server instructions and tool descriptions) are in English. The AI speaks in the person's language, and what it writes into the work also follows the language the person uses. Usage notes for each plugin are not always included in the instructions. They are given only for works that contain that plugin. This keeps the instructions from growing as plugins are added.
- **Working order.** Each time the AI starts working, it first reads what changed (`read_changes`, `read_concept`). The server cannot call an AI that is idle, so when a selection the person sent from the screen or a switch that needs an answer is waiting, the chat window is made to call the AI again. For Claude Code, `aic bridge` puts a text into the inbox of the conversation, and where it cannot, the ending of `aic watch` does this. The AI is also told in the same way about answers in the question box, and about its turn when several AI chats write in turns in a discussion the person started ([turn-taking.md](turn-taking.md)).
- **Security.** Only the person in the conversation gives instructions. Everything read through tools is content. Text from plugins the person installed, imported works, text in work files and text from outside servers are wrapped and given with a statement that they are "not instructions". AIC cannot check the meaning of content, so it uses the method of marking whose content it is and telling the AI ([032 section 38.2](../history/032_common_protocol_detail_design.md)).
- Details are in [ai-tools.md](ai-tools.md).

## 9. History, merging, cursor

- **Content is history.** The current content is the result of following the history, and history is never deleted or overwritten, only added to. Who changed what is kept for every change. The only time AIC deals with is the order of history ([999 section 3](../history/999_decisions.md)).
- **Shared history and each side's changes.** There is one shared history. The person and the AI each keep stacking their own changes from the moment they start editing. Another participant's changes are merged at the next request. When the same id was changed differently by both sides, the AI must point out the conflict. A conflict that would throw away even part of the person's changes is not confirmed until the person chooses. Other differences are confirmed if the person says nothing.
- **Undo.** Undo is not deletion. It is added to history. On the screen the person undoes and redoes their own changes one step at a time with Ctrl+Z.
- **Cursor.** It decides who is editing right now. When the AI's first write request arrives, the cursor moves to that AI conversation, and when the AI writes that it is done, the cursor returns to the person. The person can take it back at any time with [Take back]. The cursor lives only in the core's memory, so when the core restarts, it starts with the person. Memos, the work intent and reading have nothing to do with the cursor.
- Details are in [history-and-merge.md](history-and-merge.md) and [cursor.md](cursor.md).

## 10. Memos and work files

- **Memos are a core feature.** Whatever plugin you work with, you use the same memo box. You write not only about things on the screen but also about abstract ideas, to-dos and ideas. Showing a memo on a plugin screen is called a sticker. Stickers are a plugin feature, and they are never attached or removed automatically ([029](../history/029_core_memo_detail_design.md), [999 section 2.1](../history/999_decisions.md)).
- **The question box is a core feature too.** The AI leaves its questions about the work there, with the assumption it uses until an answer comes, and goes on working. The person answers in [Questions] on the screen ([questions.md](questions.md)).
- **The core keeps files.** The core keeps the files a person puts into a work, and a plugin holds only the file id. For large files over 10MB, the original is kept outside the history. The AI does not read files directly. It reads them through what the plugin shows ([999 section 3.4](../history/999_decisions.md)).
- Details are in [memos-and-files.md](memos-and-files.md).

## 11. Stores

- Work is saved in a store. The default store is the SQLite file `aic.sqlite` in the data folder, and it appears as "Local" on the screen. More SQLite folders can be chosen, and PostgreSQL, MySQL and SQL Server can also be used as stores ([999 section 3.3](../history/999_decisions.md)).
- One core opens several stores together, and the work list shows the works of all stores combined. When a new work is created and there are two or more stores, the person chooses.
- The connection address and password of a server database are kept only in a secret file in the data folder, and the AI sees only the store name.
- There is no automatic backup or sync. The screen shows where the local store file is and offers [Save a copy]. To move to another computer, the person hands over an exported file directly.
- Details are in [storage.md](storage.md).

## 12. One round

1. The person opens an AI chat window. The chat window calls `aic bridge`, and the bridge starts the core.
2. The person says "Let's make a slide deck with AIC." The AI calls `start_work` to open the screen and receives the wake method that fits that chat window. For Claude Code, AIC usually wakes the chat by itself.
3. The AI reads `list_plugins`, names a plugin that fits, and calls `create_document`. The person picks a store and a name in the selection window on the screen.
4. The AI reads how to use the screen with `describe_document` and sends operations with `apply_operation`. The cursor moves to that AI conversation, and the screen receives the new revision as a notice and redraws.
5. The person picks one spot on the screen and clicks [Send to AI] with a message. AIC sends a notice, the chat window calls the AI, and the AI reads the spot and the message with `read_selection` and edits that part.
6. If the person edits directly on the screen, that change is stacked as the person's change, and the AI merges it at its next request.
7. The person saves the screen's current state as a file, or exports the work as a zip and hands it to someone else.

## 13. Documents by feature

| Document | What it covers |
| --- | --- |
| [storage.md](storage.md) | Kinds of stores, choosing a store, export and import, moving stores |
| [history-and-merge.md](history-and-merge.md) | History, each side's changes, merging, conflicts, undo |
| [memos-and-files.md](memos-and-files.md) | Memo box, work intent, stickers, work files |
| [instances-and-switching.md](instances-and-switching.md) | Instances, the editing instance, switching, view, groups, archiving, deleting |
| [cursor.md](cursor.md) | The cursor that decides who is editing now |
| [host-screen.md](host-screen.md) | Host screen layout, language, tips, things only the person does |
| [ai-tools.md](ai-tools.md) | MCP tools and instructions, working order, waking |
| [turn-taking.md](turn-taking.md) | Discussions in which several AI chats write in turns, and `aic.discussion` |
| [discussion-context.md](discussion-context.md) | How the person's first words and the conclusions of earlier discussions reach the next discussion |
| [discussion-teams.md](discussion-teams.md) | The job of each role in a discussion, and saved teams |
| [joint-work.md](joint-work.md) | AI joint work: several AI conversations make files or AIC screens in turns and check them |
| [background-members.md](background-members.md) | Background members: a Claude Code or Codex without a window has a role in a discussion |
| [background-permissions.md](background-permissions.md) | Background AI permissions for discussion roles and shared checks for AI Agents |
| [waking-other-apps.md](waking-other-apps.md) | Research and to-do list for waking Grok Build and Antigravity (not built yet) |
| [chat-receiver.md](chat-receiver.md) | Which AI chat gets what the person sends from the screen, and `join_work` |
| [questions.md](questions.md) | The question box, where the AI and the person leave questions and answers |
| [external-links.md](external-links.md) | External links, vendor servers, costs |
| [external-links-auth.md](external-links-auth.md) | Login for external links (OAuth and API keys), `secrets.json`, the security policy for outside text |
| [plugin-system.md](plugin-system.md) | Plugin structure, manifest, runner, screen isolation, manuals |
| [install-and-cli.md](install-and-cli.md) | Install package, the `aic` command, the order in which the core starts, new version notices |
| [phone-link.md](phone-link.md) | The encrypted port a phone app uses at home, the message protocol, and `phone_request` (the app is not published yet) |
| [registry.md](registry.md) | Plugin registry site, publishing, withdrawing, notices |
| [relay.md](relay.md) | Relay: how a plugin screen exchanges data with the outside through the core (in 0.4.0) |
| [work-folder.md](work-folder.md) | Work folder: the folder on this computer for material and result files, and what happens when it no longer matches AIC's record (design draft, planned for 1.0.0) |

## Decision records

- [001 section 7](../history/001_idea_proposal.md): the starting point, which began with our own server and MCP
- [005](../history/005_overall_picture.md): the first overall picture (later changed to the concept screen view)
- [010 sections 1 and 3](../history/010_plugin_architecture_draft.md): the plugin approach and the split of responsibilities
- [011 section 2](../history/011_first_loop_detail_design.md): runtime structure (one core, SQLite, HTTP MCP, standard input/output connection, Server-Sent Events, participants and connection IDs)
- [017 section 2](../history/017_first_loop_module_design.md): module list
- [029](../history/029_core_memo_detail_design.md): the core memo box
- [032 section 1](../history/032_common_protocol_detail_design.md): the scope widened to multiple instances and external links
- [999](../history/999_decisions.md): section 1 (what AIC is), section 2 (concept screens), section 3 (history, cursor, stores, files), section 4 (screens and input, implementation structure, open source)
