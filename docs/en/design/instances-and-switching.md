# Screens (plugin instances) and switching

> English translation of [the Korean original](../../ko/design/instances-and-switching.md). The Korean file is the source.

One AIC work can have several screens. One screen is one plugin brought into that work, and in the code and records it is called an instance (with ids like `p1` and `p2`). For example, a novel work can have a story list, a task tree and a mind map screen together. The person edits only one screen at a time, and to work on another screen they switch to it. The AI can edit any active concept screen without switching (section 2 item 1). This document describes how to add screens, rename them, switch between them, view them read only, group them, delete them and archive them. The person does this with the screen list on the left of the host screen (browser), and the AI with MCP tools. Plugins take no part in this.

Who is editing now (the cursor) is in [cursor.md](cursor.md), the layout of the whole host screen is in [host-screen.md](host-screen.md), and the list of MCP tools is in [ai-tools.md](ai-tools.md).

## 1. Kinds of instances and the editing instance

1. **Kinds.** There are two kinds of instances.

   | Kind | Package | Where the logic runs | Owns records |
   | --- | --- | --- | --- |
   | Concept plugin | Packages such as `aic.story` and `aic.mindmap` | The isolated runner (QuickJS) | Yes |
   | External link | `aic.link`, built into the core | The MCP client in the core (Node) | No |

   The record content of an external link instance is `{ package: "aic.link", version, dataVersion: 1, active: true, connection: "<connection name>", title }`. Addresses, commands and credentials are not put into the record.
2. **Instance records.** Instance records are owned by the core and exist only in the shared history. So conflicts (two sides editing the same record differently) cannot happen. Adding, renaming and deleting instances all go straight in as one shared revision of kind `instance`.
3. **The editing instance.** Each work has one instance being edited now. It is not stored separately. It is decided by the destination of the last `switch` revision in the shared history. If there is no `switch`, it is the first instance from when the work was created. `restore` (undo) does not run `switch` again, so it does not move the editing instance. This follows the decision to put back only the content and leave the screen as it is.

## 2. Requests that depend on the editing instance

1. **Operations that write concept records go to any active concept screen (rawdev 2026-12-11).** Plugin operations in `apply_operation` go to the editing instance when `instance` is left out. If `instance` gives the id of another active concept screen, they edit that screen directly, without switching. A real import of `import_data` edits a screen given in `instance` in the same way, and `restore`, which has no `instance` field, puts back the records of every active screen. The editing instance stays as it is, and the person's screen does not move. When the AI edits a screen that is not the editing instance, its response carries `edited` (`{ id, title, package }` for each screen) and a one-line `editedNote`, and the screen list marks that screen "Changed by AI" (section 7 item 7). To let the person see the change, the AI calls `show_on_screen` with records of that screen (section 6 item 6). The AI gets the operation forms of that screen by giving `operations` and `instance` together to `describe_document` ([ai-tools.md](ai-tools.md) section 2.1).
   - **What is refused.** A deleted screen is refused with `instance_inactive`, and a screen moved to archived work with `moved`. Giving an external link screen in `instance` is `INVALID_INPUT`, because it has no concept to edit. If the editing instance is an external link and `instance` is left out, it is `INVALID_STATE`, reason `not_editing_instance`; the response carries the current editing instance (`editing`), and the refusal text says to give the id of the concept screen to edit in `instance`.
   - **Cursor.** Editing another screen is still a write that edits the concept, so it takes the work's cursor ([cursor.md](cursor.md) section 4).
   - **The person.** The core applies the same check to the person's requests. But on the screen the person edits only the main screen (the editing instance), and the view tab stays read only (section 6). `edited` and the "Changed by AI" mark are added only for the AI's writes.
   - **Why.** Plugin operations that pointed at another screen used to be refused with `not_editing_instance`, and the AI had to switch to that screen with `propose_switch` before editing it. rawdev changed this on 2026-12-11. When the AI moves from plugin to plugin, the person cannot follow it anyway, so the rule of editing only the editing instance meant little, and it is better for the AI to edit directly and show the person what it changed. `propose_switch` remains, for bringing a screen up for the person (section 5.3).
2. **What works anywhere.** Memos, links and the work intent (`core.memo.*`, `core.link.*`, `core.intent.set`), reads (`read_concept`, `read_changes`, `read_selection`, `read_reports`, reading results), generation (`begin_generation`, `finish_generation`), adding and renaming instances, `restore`, and requests that only resolve conflicts with no operation. Attaching and removing stickers are plugin operations, so they follow item 1: give the screen that has the record to attach the sticker to in `instance`, or leave it out for the editing instance.
3. **External link tools.** `send_artifact`, `update_representation`, `observe_representation`, and `refresh` of `read_link` work only when that external link instance is the editing instance. Otherwise it is `not_editing_instance`, and the text says to switch with `propose_switch`.
4. **Requests that arrive late after a switch.** Every write request that takes a base revision (`base`) is refused with `INVALID_STATE`, reason `switched_since_base`, if that base is before the last `switch` revision. The response carries that `switch` and `editing`. If only the instance were compared, a late request would pass after a move from p1 to p2 and back to p1, so the `switch` revision is used as a boundary. A request sent again with the same request id gets its original response before this check.

## 3. Adding a screen

1. **The AI adds it.** The input of the MCP tool `add_instance` is `document`, `request_id`, `base_revision`, and either `package` (a concept plugin) or `connection` (an external link), with the optional fields `title` and `group`. Without `title`, it becomes the plugin name or the connection name. `aiGuide` in the success response is the usage guide for the added screen.
2. **The person also adds screens on the screen (rawdev 2026-12-19).** Pressing the [Add screen] icon (a screen shape with a +) in the title row of the screen list on the left opens, right below the title row, the list of concept plugins installed on this computer. Plugins blocked by a notice, plugins that do not run on this operating system, and external links are left out of the list. Choosing one adds an empty screen named after the plugin. If the screen being edited now is in a group, the new screen goes into the same group, and the screen switches to the new screen. The person can also ask the AI to add one ("Add a mind map").
   - **Request.** `POST /api/documents/<id>/instance-add` with `{ requestId, base, package, title?, group? }`. `GET` on the same address gives the list that can be chosen. Only the person's key is accepted; the AI's key gets 403. `group` accepts only the id of an existing group.
   - **Cursor.** If the AI or another person holds the cursor, the add is refused like another person's write, and the request is filed. Even when the cursor is free, the add does not take it, because then the AI could not fill the new screen until the person presses [Done].
   - **Operating system.** The core does not block by operating system. It only leaves such plugins out of the list.
3. **Processing.** Like other requests, it first merges up to the base the requester has seen, and then puts the instance record and the plugin's initial records (`initialize`) straight into the shared history as one revision of kind `instance`. Adding a screen does not switch to it.
4. **External links.** `connection` must be a name in the connection definition file on this computer. Otherwise it is `TARGET_NOT_FOUND`. The AI cannot create connections. It only chooses from the ones that exist.
5. **New plugins.** The core reads the plugin folder once when it starts. A newly installed plugin appears in `list_plugins` and can be added only after the core is restarted.
6. **What the AI should do.** The GUIDE says that if another plugin seems a better fit, the AI should tell the person what it can do and add it only after the person agrees. It does not add without asking.
7. **How the AI learns (rawdev 2026-12-19).** For a concept screen added by another participant, the line in `read_changes` ends with `Read how to use the new screen <id> with describe_document guides: ["<package>"]`. Screens the AI added itself and external link screens do not get it.

## 4. Renaming

When one work has several screens of the same plugin, their names must tell their uses apart. So both the person and the AI can rename a screen after it is added.

1. **Request.** `{ requestId, base, instance, title }`. `title` is trimmed of leading and trailing spaces, must not be empty, and may be up to 80 characters (`INSTANCE_TITLE_MAX`). If it is the same as the current name, it is `INVALID_INPUT`. If the instance is not in this work, it is `TARGET_NOT_FOUND`.
2. **Processing.** After merging up to the base, a revision of kind `instance` that changes only the `title` of the instance record goes straight into the shared history. The cause is `renameInstance: { instance, from, title }`. It need not be the editing instance, it does not switch, and it has nothing to do with the cursor.
3. **The AI.** The MCP tool `rename_instance` (document, request_id, base_revision, instance, title). The GUIDE says that if there are several screens of the same plugin, the AI should suggest names that show their uses to the person.
4. **The person.** Each row of the screen list on the left has a [Rename] button. Clicking it turns that row into an input field with [Save] and [Cancel]. Enter saves and Esc cancels. The host API is `POST /api/documents/:id/instance-title` (if `requestId` is omitted, the core makes one). The base is the last revision the screen knows. Renaming is not the person confirming that they saw the AI's changes, so it does not require the drawn base.

## 5. Switching

Switching changes the editing instance. It starts with one proposal and ends in a commit or a cancel. A proposal is a progress record, not concept, so it is kept in the `switch_proposals` table (its steps are stacked in `switch_proposal_events`), and only the commit stays in the history as a `switch` revision. A `switch` revision is a control record with no changed records, and its cause records `{ proposal, from, to, mode, proposedBy, pendingHuman, reason? }`.

### 5.1 Ways of switching

| mode | Who | When |
| --- | --- | --- |
| `direct` | Person | When the person picks a destination in the screen list, the switch happens with that one request, without the AI's confirmation |
| `ai_direct` | AI | On a core that uses the cursor, when the AI sends `propose_switch`, the switch happens with that one request, without the person's consent |
| `agreed` | The person's consent | While the AI's proposal is open, the person clicks [Switch] on the band |
| `without_ai` | Person | On a proposal that was waiting for the AI's confirmation, the person clicks [Stop waiting] |

### 5.2 The person's switch (`direct`)

1. When the person clicks a screen name in the screen list on the left, it switches. The screen being edited now and deleted screens cannot be clicked. The host API is `POST /api/documents/:id/switch` with `{ to, base }`, and `base` is the revision the screen last read and drew.
2. The storage transaction runs in this order: retransmission check, base check, merging the AI's changes up to the request's base, putting the AI's changes up to the screen's base into the shared history, and adding the `switch` revision.
3. The person's changes not yet in the shared history are not deleted. They stay as the person's and are listed in `pendingHuman` of the cause. They enter the shared history at the AI's next request.
4. If there are AI changes after the base the screen drew, it is refused with `stale_view` and nothing is saved. This is so AI changes the person has not seen yet are not counted as confirmed. The screen reads again and redraws.
5. If there are unresolved conflicts, it does not switch, and the proposal is left as `needs_resolution` (with the held mode `direct`). After the conflicts are resolved, the person clicks [Switch] on the band again.
6. If the AI is still holding the cursor, the person's switch is refused with `cursor_with_ai` ([cursor.md](cursor.md)).
7. **Why.** The person's switch used to wait for the AI's confirmation too. From the person's click until the switch was saved took 8 to 10 seconds on SQLite and about 16 seconds on remote PostgreSQL, and most of that was the time spent waking the AI and getting its answer. rawdev decided that the AI does not need to know about the person's work right away and that learning about it at the next request is enough (2026-11-22). With this method, the AI loses the chance to finish what it was doing and to give reasons against the switch.

### 5.3 The AI's switch (`ai_direct`)

1. The AI calls `propose_switch` (document, request_id, base_revision, to, reason). It merges the person's changes up to the request's base, and if it takes the cursor, it commits right away in the same request. If `switched` in the response is true, the switch happened.
2. If the person has taken the cursor with [Take back], it is refused with `cursor_taken` like other writes. So "the person is not editing" is decided as "the AI can take the cursor".
3. `reason` goes into `reason` of the cause. The switch text the AI reads is `Switch: from p1 to p2 (switched by the AI, h40). Reason: ...`, and the host writes "The AI switched to this screen (reason)" on the status line of the screen switched to.
4. If there are unresolved conflicts, it does not switch, the proposal is left as `needs_resolution` (held mode `ai_direct`), and `switched` is false. After they are resolved, if the AI sends `propose_switch` again, the earlier proposal is closed as `replaced` and the switch happens at once. If the person clicks [Switch] on the band, it switches as `agreed`.
5. After the switch, the person's screen shows the "AI working" band and [Take back], as with the AI's other edits, and is read only.
6. The GUIDE says to use `propose_switch` only to bring a screen up for the person. To edit another screen, the AI gives `instance` instead of switching (section 2 item 1, rawdev 2026-12-11). Before that, it said to switch only when the screen is needed for the work the person asked for. Whether the switch happened is told by `switched` in the response (item 1).
7. **Why.** On 2026-11-25 rawdev decided: "If the user is not editing, the AI does not need to ask the user's permission to switch plugins." The AI's switch used to wait for the person's consent too.

### 5.4 Switching on a core with the cursor turned off

On a core started with `AIC_CURSOR=off`, and in places that build and use only the engine (tests, the plugin development server), there is no way to tell the person that the AI is editing, so the old method remains.

1. The AI's `propose_switch` opens a `waiting_human` proposal. If the person clicks [Switch] on the band, it commits as `agreed`. If the person clicks [Keep as is], it closes as `declined`. Consent is given only by the person on the screen. Words in the conversation or the AI's tool calls alone never commit.
2. `answer_switch` (document, request_id, base_revision, proposal, accept, reason) is used only on proposals in the `waiting_ai` state. These are proposals the AI objected to, or proposals left by an old core. The AI can only leave its reason for objecting. It cannot block the switch.
3. If the person clicks [Stop waiting], the AI's changes received up to the screen's base are put into the shared history, and it commits as `without_ai`. The person's changes the AI has not seen yet remain, and it is shown as "switched without AI confirmation".
4. The answers the screen sends (`agree`, `stop_waiting`) carry the drawn base (`base`), and if there are AI changes after it, nothing is committed and "There are new AI changes" is returned. `decline` and `cancel` are not answers that confirm what was seen, so they are sent even when nothing was drawn.

### 5.5 Rules for open proposals

1. There is one open proposal (`waiting_human`, `waiting_ai`, `needs_resolution`) per work. When the person switches anew, an open proposal is closed as `replaced`, whoever started it. If the AI proposes again while its proposal is open, the earlier proposal is `replaced` too.
2. If the AI calls `propose_switch` while the person's proposal is open (held by a conflict), it is `INVALID_STATE`, reason `switch_pending`.
3. A proposal records the editing instance and the last `switch` at the time it was made. At commit, if either has changed, it does not commit and closes as `cancelled`.
4. An answer to a closed proposal (`replaced`, `cancelled`, `declined`, `committed`) is `INVALID_STATE`, reason `proposal_closed`.
5. An answer from the wrong side (the person calling `answer_switch`, or a screen answer sent with the AI's connection ID) is `PERMISSION_DENIED`. A proposal to switch to the current editing instance is `INVALID_INPUT`, and to a disabled instance, `INVALID_STATE`.
6. Answers to open proposals (the band buttons and `answer_switch`) have nothing to do with the cursor.

### 5.6 How the AI learns about a switch

- The first line of `read_concept` and `read_changes` states the current editing instance. `describe_document` gives it in the `editing` field near the top; the same line as text (`editingText`) is left out of the AI's shape since 2026-12-10 ([ai-tools.md](ai-tools.md) section 1, item 10). Every write response has an `editing` field, and a `switch_proposal` field if there is an open proposal.
- `read_changes` writes a `switch` revision like `Switch: from p1 to p2 (switched by the person, h40)`. Depending on the mode, the part in parentheses is `switched by the person`, `switched by the AI`, `agreed by the person`, `switched without AI confirmation`, or, in old records, `proposed by the person, agreed by the AI`. If changes by the person remain, `Changes by the person the AI has not seen yet: ...` is added.
- An AI request that arrives after a switch is refused with `switched_since_base`. The AI reads the switch with `read_changes`, gets a new base with `read_concept`, and sends again. If the editing instance changed since the last answer, a note in the response says that plugin operations without `instance` now go to the new editing instance.
- `aic watch` does not wake the AI for the person's switches. It wakes it only for `waiting_ai` proposals that need the AI's answer.

### 5.7 The band on the screen and the waiting notice

An open proposal is shown as a band below the top bar.

| State | Band text | Buttons |
| --- | --- | --- |
| `waiting_human` (the AI's proposal) | "The AI suggests switching to '<destination>'. Reason: …" | [Switch] [Keep as is] |
| `waiting_human` (the AI agreed to the person's proposal, with AI changes in the meantime) | "The AI agreed to switch to '<destination>'. Check the AI's changes made in the meantime, then click." | [Switch] [Cancel] |
| `waiting_ai` | "Waiting for the AI's confirmation to switch to '<destination>'." If the AI objected, its reason | [Stop waiting] [Cancel] |
| `needs_resolution` | "Conflicts must be resolved before switching." | [Switch] [Cancel]. [Switch] cannot be clicked while conflicts remain |

When the person picks a destination or clicks [Switch] or [Stop waiting], the screen shows "Switching screens. This may take a few seconds if the store is far away or there are many AI changes to merge." If it finishes within 0.5 seconds, it is not shown. Once switched, it stays until the new screen draws the switch's revision (at most 8 seconds). During this time the core does not wait for the AI. The time it takes grows with the number of statements exchanged with the store and the number of AI changes to merge. When the switch response arrives, the screen reads `/screen` and `/instances` together.

## 6. The read-only view tab

You can look at another screen's content without switching. The only thing that changes the person's main screen is a switch.

1. In the screen list on the left, clicking [View] on a row that is not the current main screen opens that screen in the "View" tab of the right panel. It sits next to the memo box and results tabs, and the panel widens as it does for the results tab. The tab is shown only while a view is open and is closed with [Close]. If the right panel is hidden, clicking [View] opens it, and closing the view hides it again.
2. For a concept instance, that plugin screen is shown in a second sandbox iframe, and `capabilities()` gives `{ edit: false, selection: false }`. `applyOperation` is refused. The notice text is "You are only viewing this plugin's content. To edit it, switch the working plugin on the main screen."
3. The view of an external link instance shows the default screen drawn by the host, without the action buttons and the reason field.
4. When the work changes, the view closes. If you switch to the screen being viewed and it becomes the main screen, the view closes. If you switch to another screen, the view is read again. Deleted screens can also be opened with [View].
5. Only one screen can be viewed at a time.
6. **Opening a place the AI showed (rawdev 2026-12-11).** When the AI uses `show_on_screen` to show records of a screen the person is not looking at (neither the main screen nor the screen open in the view tab), the person's screen opens that screen in the view tab right away and highlights them there. The editing instance and the main screen do not change. This is how the AI shows the person a screen it edited with `instance`. A past showing read when the notification connection reconnects does not open anything; only [View] stays on the band ([host-screen.md](host-screen.md) section 5 item 7).

## 7. The screen list on the left

1. **Position.** The panel "Screens in this work" to the left of the main screen. The default width is 240px. Drag the handle on its right edge, or put focus on the handle and use the left and right arrow keys, to change it between 160px and 480px (up to half the window width). Double-clicking returns it to the original width. The chosen width is remembered only in this browser (`aic.instancePanel.width` in `localStorage`). If the window is 800px wide or narrower, the panel sits above the main screen and the handle is hidden.
2. **Showing and hiding.** It starts visible. Hiding it with the hide button in the panel header (`instanceHide`) or the button at the far left of the top bar (`instanceToggle`) makes the whole panel disappear. Hiding is remembered in `aic.instancePanel.collapsed` (`1` when hidden). Which screen is in use and what you can switch to is information that must be seen at a glance, so the panel does not start hidden (rawdev 2026-11-24).
3. **Rows.** Each screen is one row showing the plugin icon (or the first letter of the name if there is none), the name (id) and the plugin kind. The screen being edited now is marked with a background color and "Editing now". The list is shown even if there is only one screen. The row buttons are [View], [Rename], [Group] and a trash-can [Delete]. There is no [Delete] for the screen being edited now or when only one active screen remains.
4. **The [Add screen] icon (rawdev 2026-12-19).** It is in the "Screens in this work" title row, before the new group, select and hide icons (section 3 item 2). At first it was a dashed button below the list; the same day it moved to an icon in the title row. The title "Screens in this work" stays on one line and is cut short with an ellipsis when the panel is narrow. It cannot be pressed while the AI or another person holds the cursor, while the previous request is being sent, or when there is no work, and its tooltip says why.
5. **Folded sections below the list.** "Deleted screens (n)" and "Screens moved to archived work (n)". If there are no such screens, the section is not shown. Each row of "Screens moved to archived work" has [Open], which opens the archived work. If that archived work was deleted permanently, the row shows "Deleted permanently" instead of [Open] (section 10 item 9).
6. The old [Switch ▾] menu in the top bar showed what was there only when opened, so it was replaced by the list on the left (rawdev 2026-11-14). The icon and plugin name on each row were added so many screens do not get confusing (rawdev 2026-11-29).
7. **The "Changed by AI" mark (rawdev 2026-12-11).** When the AI edits a screen that is not the editing instance (section 2 item 1), the person's screen does not move, and the list puts a small mark "AI 가 고침" ("Changed by AI" on the English screen) next to that screen's name. Its tooltip is "The AI changed this screen. The mark goes away when you open it with [View]". A dot also appears on the screen list button in the top bar (`instanceToggle`), so the person can tell even when the list is hidden.
   - **How the screen knows.** For each work and each screen, the core keeps in memory only the last revision in which the AI edited that screen while it was not the editing instance (`aiEditedScreens`), and gives it in the `aiEdited` field (screen id and revision) of the `/instances` read. It is not stored, so after the core restarts it is empty and the marks are gone. Changes by the person, and writes that change only instance and group records or core records (memos, links), are not included.
   - **When the mark goes away.** When the person views that screen as the main screen or in the view tab, that revision is recorded as seen and the mark goes away. What was seen is kept per work in the `sessionStorage` of that browser tab (`aic-ai-edit-seen:<work id>`). If the AI edits that screen again, the revision changes and the mark comes back. The screen being edited now and deleted screens get no mark.

## 8. Screen groups

As a work grows, so does the number of screens. The person can put screens into named groups and fold them.

1. **Record.** A shared record of kind `group` (ids `g1`, `g2` …, no owner) whose content is `{ name, order, suggested }`. Instance records have a `group` field (a group id or null). Plugins (`aic.story`) also use type `group` in their own records, so the core treats only those without an owner as screen groups, and keeps numbering ids from the same sequence so they do not collide.
2. **The person creates them.** The person creates groups, renames them, ungroups them (deleting only the group and moving its screens out of it), puts screens in and takes them out, and changes the order of groups. Screens are put in with the row's [Group] menu (choose a group, move out of the group, new group) or by drag and drop. The host API is `POST /api/documents/:id/groups` (`{ requestId, base, action, ... }`, where action is `add`, `rename`, `remove`, `move`, `confirm` or `order`), and it accepts only the person's connection ID. A group with an existing name is not created (`group_name_taken`). Each change creates one revision of kind `instance`.
3. **The AI only suggests.** If `group` in `add_instance` is the id or the same name of an existing group, the screen goes into that group. If it is a new name, a group with `suggested: true` is created. If it has the form of a group id (`g3`) but the group does not exist, it is refused with `group_unknown`. The screen draws the header of a suggested group with a dotted line and shows "Group suggested by the AI" with [Confirm] and [Ungroup]. The AI has no other tool to create or change groups.
4. **Folding.** Clicking a group header folds and unfolds it. The header has the name, the number of screens, [Rename], [Delete], [Move] and [Ungroup]. The folded state is kept only in this browser (`aic.instancePanel.folded.<work id>`). In a group that holds the screen being edited now, that row stays visible even when the group is folded. If there are groups, screens outside groups appear under "Not in a group" at the end.
5. **Selecting.** Clicking [Select] in the list header puts a checkbox on each row, and [Delete], [Move] and [To group] appear in a band at the bottom.

6. **Folders that nest (design, rawdev 2026-12-17, being built).** rawdev uses many screens in one work, and one level of groups is not enough. So groups become folders that can hold other folders, like a folder tree.
   - **Record.** The group record `{ name, order, suggested }` gains `parent` (a group id, or null for the top level). A group without `parent` is a top-level folder, so existing works open as they are with no migration.
   - **Depth.** Folders nest up to 5 levels (rawdev 2026-12-17). A change that would make a folder deeper than level 5 is refused.
   - **The person.** The person makes a folder inside a folder, moves a folder into another folder by drag and drop or the menu, renames it, and folds and unfolds it. A move that would put a folder inside itself or inside one of its own descendants is refused. The folded state stays in this browser only, as in item 4.
   - **Deleting a folder.** It works like ungrouping in item 2: only the folder goes away, and its screens and child folders move up one level. No screen is deleted.
   - **Names.** A folder name must be unique among the folders in the same parent folder, not across the whole work. This changes the `group_name_taken` rule of item 2.
   - **The AI still only suggests.** `group` in `add_instance` also accepts a path like `3D/Episode 1/cuts`. Folders on the path that exist are used, and missing ones are created as folders suggested by the AI (`suggested: true`). `describe_document` lists screens by folder path.
   - **Screen.** The list on the left becomes an indented tree. In a folder that holds the screen being edited now, that row stays visible even when the folder is folded.
   - **Memory.** More screens or more installed plugins do not make resident memory grow much. Plugin logic runs in a fresh QuickJS runtime for each call and is disposed after it. The browser loads only the screen being edited and one view frame. The core's work cache is capped at 64MB in total and drops the works used least recently.

## 9. Deleting screens

1. **Deleting is hiding.** Deleting only changes `active` of the instance record to `false` and leaves that screen's records as they are. A screen can be restored at any time, and restoring brings back the same screen as before it was deleted. If the records were really deleted, reading history from when that screen was being edited, `restore`, plugin checks after a merge, and rebuilding the reference list would fail while looking for that instance.
2. **The person and the AI delete and restore (rawdev 2026-12-12).** Before this, only the person could do either. The AI does it only when the person asked for it or agreed to it, and the GUIDE and the two tool descriptions say so.
   - **The person.** `POST /api/documents/:id/instance-active`, body `{ requestId, base, instance, active }` (`instances` for several screens, for deleting only). It accepts only the person's connection ID, and the AI's connection ID gets 403.
   - **The AI deletes.** The MCP tool `remove_instance` (document, request_id, base_revision, instances, close_generations). One screen or several are given in the `instances` list and deleted in one revision. The refusals are the same as when the person deletes several screens (item 4). For the screen being edited now, the AI first switches with `propose_switch`.
   - **The AI restores.** The MCP tool `restore_instance` (document, request_id, base_revision, instance). It takes one screen at a time, and the ids are in `archived` of `describe_document { archived: true }`. It is a different tool from `restore`, which returns to the content of an earlier revision. Refusal texts point the AI to this tool, but only if the person wants the screen back, so that the AI does not restore a screen on its own just to get past a refusal.
   - **When it does not restore.** It is `INVALID_INPUT` if the screen is not a deleted screen, `moved` if the screen was moved to archived work, and `INCOMPATIBLE_VERSION` if the screen's plugin is not in the core or its data version differs. This is the same for the person and the AI.
   - **Cursor and base.** The cursor is not checked ([cursor.md](cursor.md) section 4). Like its other requests, the AI's request first merges the person's changes up to the base. So what the person changed on that screen before the base stays in the deleted screen, and if the person changed something after the base, it is refused with `pending_changes`.
   - **A screen the AI just edited.** The AI's changes normally enter the shared history with the person's next request. If the screen to delete has changes by that AI that are not merged yet, the delete first merges the AI's changes into the shared history (`mergeOwnOf`), the same as the person's request does when the person deletes on the screen. Merging goes in order, so what that AI changed on other screens enters the shared history too. If there is a conflict, it is refused with `open_conflicts` and the merge is not kept either.
3. **Revision.** Deleting and restoring are one revision of kind `instance`. The cause is `deactivateInstance` (`deactivateInstances` for several screens) and `activateInstance`. The AI learns of them through `read_changes` and notices, like other changes. The change summary on the screen is the same text whoever did it, and the participant tells them apart. `aic watch` does not wake the AI for them.
4. **When it does not delete.** It refuses with `INVALID_STATE` and one of the reasons below. `last_instance` is checked before `editing_instance`, and the rest in the order of the table.

   | Reason | Case |
   | --- | --- |
   | `last_instance` | This is the only active screen left |
   | `editing_instance` | It is the screen being edited now. Switch to another screen first |
   | `pending_changes` | Someone's changes not yet in the shared history change this screen's records |
   | `open_conflicts` | There are unresolved conflicts |
   | `switch_pending` | A proposal to switch to or from this screen is open |
   | `generation_open` | There is a generation the AI started on this screen and did not finish, and `closeGenerations: true` is not given |
   | `transmission_running` | It is an external link screen and a sent request has not finished |
   | `linked_from` | A link that starts from a record of an active screen that stays points at a record of this screen (rawdev 2026-12-13, [Memos, outputs and work files](memos-and-files.md) section 1 item 9). Links not yet in the shared history count too. Links between screens deleted together do not block. The list `links` is in `details`, or in that screen's entry of `details.refused` for several screens. Moving to archived work does not have this reason |

   When several screens are deleted together and even one is caught, nothing is changed, and `instances_refused` with `details.refused: [{ instance, reason }]` is returned. Deleting the screen being edited now does not switch automatically, so that deleting never skips the switching procedure.
5. **Unfinished generations.** For `generation_open`, the refusal carries `openGenerations: [{ id, participant, startedAt }]`. The screen says in a confirmation dialog that they will be closed too, and if the person confirms, it sends again with `closeGenerations: true`. The AI sends `close_generations: true`, and in the refusal the AI gets, `openGenerations` is in that screen's entry of `details.refused`. In the same storage transaction, the generations are changed to `closed` and the screen is deleted. Sending `finish_generation` to a closed generation is refused with `generation_closed`, and restoring the screen does not reopen closed generations. This was added because there was no other way to close a generation, so such screens could never be deleted.
6. **Rules for reading and writing deleted screens.** Writes (`apply_operation`, `begin_generation`, external link sending, switching) are refused with `instance_inactive`. Reads (`read_concept`, `read_image`, `read_content` given with `instance`, `read_history`) work, and the header line of the read says `removed screen`. `restore` leaves the records of deleted screens as they are now and says so in the summary.
7. **Screen.** The trash-can button on a row shows the confirmation dialog "Delete screen 'name'. The screen's content is not erased. It stays under 'Deleted screens' below and can be restored at any time." Rows in the folded section "Deleted screens" have [View] and [Restore], and restoring does not ask. There is no feature that erases a screen completely, history included.

## 10. Moving to archived work

Screens that will not be used again but cannot be thrown away either are moved out of the work to make it lighter (rawdev 2026-11-30).

1. **The archived work.** There is one per work, created at the first move. Its name is "<original name> (archive)", and `documents.archive_of` records the original work id. By default it is in the same store as the original work. In the same store, picture bytes are shared by digest, so nothing is copied. At the first move, the person can choose a different store. The archived work is an ordinary work, so it can be opened, read and edited.
2. **Only the person moves screens.** `POST /api/documents/:id/archive`, body `{ requestId, base, instances, moveId, storage? }`. The refusal conditions are the same as for deleting several screens. In addition, it is `referenced_by` if a record of a remaining screen points at a record being moved, `archive_work` if the screen belongs to an archived work, `link_instance` if it is an external link screen, and `plugin_missing` if the plugin is missing or its data version differs. If there is no archived work outside the trash and the work's archived work is in the trash, no new archived work is made and the move is refused with `archive_in_trash` (item 9). The `folder_files` refusal of 1.1.0 and earlier (not moving a screen that uses work folder files to an archived work in a server database) was removed, because work folders no longer depend on the storage kind (item 8, [Work folder](work-folder.md) section 15 item 8). A screen with unfinished generations is first closed by deleting it.
3. **Two steps.** First, the instance records of the screens being moved, the current content of those screens' records, and their groups are put into the archived work with new ids (cause `archiveIn`, with `idMap` pairing old and new ids). The old editing history is not moved. Next, those screens' records are deleted from the original work, and the instance records are left with the marker `{ active: false, movedTo }` (cause `archiveOut`). If the second step fails, calling again with the same `moveId` continues it. If the screens changed in the meantime, it is refused with `changed_during_move`.
   - **Copies of links (rawdev 2026-12-11).** A link ([memos, results and work files](memos-and-files.md) section 1 item 9) is copied into the archived work in the first step only when its start record and at least one target move along. The copy gets a new `lnk` id, its start and targets get the new ids, and targets that do not move are left out. A mark in a memo can turn a target missing from the archived work into text, but a link's target cannot become text. The link in the original work is not deleted and stays as it is, so in the original work the moved records read as deleted targets. Links are soft references, so a link on a remaining screen that points at a record being moved does not cause a `referenced_by` refusal.
4. **Moved screens.** In the original work, writes, reads, switching, renaming, deleting and grouping are all refused with `moved`. `read_history` is not refused, and it states where the screen went at the top.
5. **What the AI sees.** The screen list in `describe_document` includes only active screens, by group, and states at the end the number of deleted screens (`archivedCount`) and moved screens (`moved`). Since 2026-12-10 the AI's shape leaves them out when there are none. `describe_document { archived: true }` includes deleted and moved screens. An archived work in `list_documents` has `archiveOf`.
6. **Export.** When the original work is exported, the screen asks whether to include the archived work too (`?bundle=1&archive=1`). An archived work in a different store is not included. When the files of the work folder are included too (`&folder=1`), the folder files the archived work recorded go into the same `folder/`, and its result files go into `outputs/` ([Work folder](work-folder.md) section 10 item 1, section 12).
7. **Not yet available.** Clearing the old history of moved screens, bringing screens back from the archived work to the original work, and having several archived works.
8. **Work folder (rawdev 2026-12-03, stage 2 instruction).** An archived work has no work folder of its own. It uses the folder of its original work, as part of that work ([Work folder](work-folder.md) section 12). So the "one folder, one work" refusal does not apply between a work and its archived work. The rows of folder files that moved screens use move to the archived work with their paths and are read from the original work's folder, and files and result files newly put in the archived work are written to the original work's folder too. Each work watches the files its own records point to. Setting the folder of an archived work sets the folder of its original work. If the archived work is in a store without a work folder (a server database), screens that use folder files are not moved (`folder_files`), because works in that store cannot read folder files.
9. **The trash and permanent deletion (rawdev 2026-12-11 "휴지통에 두기", keep it in a trash).** When a work is moved to the trash, its archived work is moved with it by default, and restoring the original work also restores the archived work moved with it ([storage.md](storage.md) section 4 item 10).
   - **When the archived work is in the trash.** Moving screens to the archived work makes no new archived work and is refused with `archive_in_trash`. This keeps the work from having two archived works once the one in the trash is restored. The person restores the archived work from the trash or deletes it permanently there, then moves the screens again.
   - **When the archived work was deleted permanently.** The `movedTo` left in the original work's instance records stays as it is. When it is given to the screen and that archived work was deleted permanently, `purged: true` is added to `movedTo`. In the "Screens moved to archived work" section, the screen shows "Deleted permanently" on that row instead of [Open] (section 7 item 4). The id of a work deleted permanently is never used again, so `movedTo` never points at a different new work.
   - An original work is not deleted permanently while it has an archived work outside the trash (`archive_live`). This keeps the promise that an archived work's original work (`archive_of`) never changes.

## 11. Where the code is

- `packages/core/src/engine/engine.ts`: adding instances (`addInstance`; the person's add is `byPerson`, the list that can be chosen is `addablePlugins`), renaming (`renameInstance`), deleting and restoring (`setInstanceActive`, and `deactivateInstances` for several screens and for the AI's deleting), the check of the screen a write goes to (`target`, `writeTarget`), the response for edits to a screen that is not the editing instance (`editedScreens`, `editedNote`) and its record in memory (`aiEditedScreens`), `switchText`.
- `packages/core/src/switch/switch.ts`: switch proposals, answers, commits (`Switches.propose`, `answer`, `act`).
- `packages/core/src/switch/editing.ts`: the editing instance, telling screen group records apart (`isGroupRecord`).
- `packages/core/src/groups/groups.ts`: changing groups.
- `packages/core/src/archive/archive.ts`: moving to archived work.
- `packages/core/src/reads/reads.ts`: the AI's screen list, reading `/instances`, the note for screens added by another participant (`addedScreenGuide`).
- `packages/core/src/mcp/mcp.ts`: `add_instance`, `rename_instance`, `remove_instance`, `restore_instance`, `propose_switch`, `answer_switch`.
- `packages/host-ui/src/host.js`: the screen list on the left, bands, the view tab, groups, the delete confirmation dialog, the "Changed by AI" mark (`aiEditedMarks`, `markAiSeen`), the [Add screen] icon (`toggleScreenAdd`, `addScreen`, `screenAddBlock`).
- Tests: `tests/conformance/switch.test.ts`, `tests/e2e/switch.test.ts`, `tests/e2e/host-ai-edited.test.ts`, `tests/e2e/instance-remove.test.ts`, `tests/e2e/instance-groups.test.ts`, `tests/e2e/archive-move.test.ts`, `tests/e2e/instance-add.test.ts`, `tests/browser/instance-list.check.mjs`.

## Decision records

- [032 section 3, instances and switching](../history/032_common_protocol_detail_design.md)
- [032 section 21 item 1, the view tab](../history/032_common_protocol_detail_design.md)
- [032 section 22 item 9, the person's switch is one request](../history/032_common_protocol_detail_design.md)
- [032 section 24, renaming instances](../history/032_common_protocol_detail_design.md)
- [032 section 27, the screen list on the left](../history/032_common_protocol_detail_design.md)
- [032 section 33 items 10 and 11, the AI's proposals and the AI's switch](../history/032_common_protocol_detail_design.md)
- [032 section 34 item 9, the waiting notice for switching](../history/032_common_protocol_detail_design.md)
- [032 section 41, deleting screens](../history/032_common_protocol_detail_design.md)
- [032 section 43, screen groups and archiving](../history/032_common_protocol_detail_design.md)
- [999 section 3.1, multiple plugins and history transactions](../history/999_decisions.md)
- [999 section 4, screens and input](../history/999_decisions.md)
