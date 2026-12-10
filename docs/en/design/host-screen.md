# Host screen

> English translation of [the Korean original](../../ko/design/host-screen.md). The Korean file is the source.

The host screen is the AIC screen the person opens in a browser (`packages/host-ui`). It shows the plugin screen (sandbox iframe) in the middle and places core features around it, such as choosing a work, the screen list, the memo box, results, the switch band, the waiting box and the tip line. With this screen the person opens works, edits or picks things on the plugin screen, and waits for the AI. The AI does not look at this screen. It reads and edits the same work with MCP tools. Inside the iframe, a plugin talks to the core only through the calls the host accepts (`readConcept`, `applyOperation`, `shareSelection` and so on).

This document describes the screen layout and the rules the person sees. The screen list on the left and switching are covered in detail in [instances-and-switching.md](instances-and-switching.md), and the cursor and the "AI working" band in [cursor.md](cursor.md).

## 1. Principles

- The screen is kept simple, but the information needed is shown (rawdev 2026-11-24). The core screen used to show all information all the time, which left the plugin screen narrow, so the top bar was reduced to one row of icons and the right panel starts hidden. No feature was removed. Only the way things are shown changed.
- Information that must be seen at a glance is not hidden. So the screen list on the left (which screen is in use and what you can switch to) starts visible.
- Things are icon buttons, not hidden menus. They can be clicked in one step, and the browser check scripts click their real positions. Button names go in `title` and `aria-label`.
- The band, waiting box, tip line and AI connection panel are not overlaid on the plugin screen. They are stacked from top to bottom. This is so they do not cover the plugin screen or the clicks of plugin check scripts.

## 2. Overall layout

From top to bottom:

1. **The top bar** (section 2).
2. **Notice lines.** They appear only when needed: the store notice (`#storageNote`), the new version notice (`#updateLine`), the band for a switch proposal or "AI working" (`#band`), the band that asks whether to delete a large file that is no longer used (`#fileBand`), the waiting box (`#waitBox`, section 4), the tip line (`#tipLine`, section 5), the band for a place the AI showed (`#aiShowBand`, section 5 item 7), the line saying that this person holds the cursor (`#cursorNote`, section 5 item 6), and the AI connection panel (`#guidePanel`, section 7).
3. **The body.** The screen list on the left (`#switchMenuWrap`), the main screen in the middle, and the right panel (`#side`, section 3).
   - The main screen is the first screen (`#home`, new work and open work) if no work is open, the plugin iframe for a concept plugin, the default screen drawn by the host (`#linkView`) for an external link, and the blocked screen (`#blockedView`) for a plugin the registry site has blocked.
4. The screen name "Concept screen" is kept only for screen readers (`h1.sr-only`).

### 2.1 The top bar

It is one thin row. From the left:

| Element | id | What it does |
| --- | --- | --- |
| Screen list button | `instanceToggle` | Shows or hides the screen list on the left |
| Work name | `workOpen`, `workTitle` | The name of the current work. Clicking it opens the open work list |
| Current editing instance | `editing` | "Now: name (id)". Only for screen readers (visually, it appears as "Editing now" in the list on the left) |
| Status text | `status` | Uses the remaining width and is shortened if it overflows. The full text is in `title` |
| Undo, redo | `undoBtn`, `redoBtn` | Undoes and redoes the person's changes on this screen one step at a time (Ctrl+Z, Ctrl+Shift+Z) |
| Memo box | `sideMemo` | Opens and closes the "Work intent and memo box" tab of the right panel |
| Results | `sideArtifact` | Opens and closes the results tab of the right panel. If a new result arrives while it is hidden, a dot (`sideBadge`) appears |
| watch state | `watchState` | An eye icon showing whether `aic watch` is watching the current work (section 6) |
| AI connection | `guideOpen`, `aiDot` | Opens the AI connection panel (section 7) |
| New work | `newWork` | Opens the new work window |
| Plugins | `pluginsOpen` | Opens the plugin window (installation, manuals, registry site) |
| Settings | `settingsOpen` | Opens the global settings (language, stores) |

- **Rules for the status text.** Normally it is shortened to one line. Text that reports a problem (`bad`) is not shortened and is shown in full. Text the person must read (for example, the guidance after sending a selection, or when the watch icon was clicked) is not shortened either.
- **Narrow windows.** When the top bar does not fit in one row, the button group on the right moves to the next row, and when the window is narrower than the group, the buttons wrap inside the group. No button is hidden and the screen does not overflow sideways (2026-12-07). While text the person must read is shown, the status text keeps at least 320px. When that much is not left, the button group moves to the next row and the text uses the whole row. Before this, in medium-width windows the status text could shrink to about 60px and the text grew to more than ten lines. rawdev chose this option out of three: "가 안으로" (go with option A, 2026-12-07).
- Guidance when there is no work refers to icons by name, such as "the + button (New work) in the top bar".

## 3. The right panel (hidden side panel)

1. **It starts hidden.** The memo box button opens the panel on the memo box tab, and the results button opens it on the results tab. Clicking the button of the visible tab again hides it. Whether it is open or closed is remembered only in this browser (`aic.sidePanel.closed` in `localStorage`, `0` if open). [View] in the screen list on the left draws in the right panel, so it opens a hidden panel. A panel opened this way is hidden again when the view is closed. If the person moved to another tab while the view was open, they are using the panel, so it stays open (rawdev 2026-12-07).
2. **Tabs.** "Memo box", "Results", and "View", which appears only while reading another screen. On the results tab and the view tab, the panel widens. This is because when the person picks part of a result, the highlight on the concept screen must be visible at the same time (rawdev 2026-11-07).
3. **The memo box tab.** At the top is the work intent (optional, one text record in the core), and below it the memo list. Memos are a core feature, not a plugin feature, so they are the same whatever screen you work on. Under the work intent, the work brief appears as a folded section when there is one (draft_work_reading_note.md section 8, rawdev 2026-12-10). It is a note the AI left for the AI of the next conversation, so it starts folded, and its title line shows the participant who last wrote it, the revision and the number of changes since. Unfolded, it shows the text and an [Edit] button that works like the one of the work intent (`core.brief.set`). Without a work brief there is no section.
   - Each memo shows a small number (`memo12`) at its top right. This is because the AI refers to memos by number in conversation. Clicking it selects the whole number, so it is easy to copy.
   - If the word in the search field is exactly a memo number (ignoring case), it matches that memo. A prefix alone does not match. If `memo1` brought up `memo10` through `memo19`, the memo you were looking for would be buried.
   - A memo being edited stays in the list regardless of the search word.
   - [+ External result] keeps the result of an outside tool that has no plugin (tool name, link, picture) as a memo. The picture is png, jpeg, webp or gif up to 2MB.
   - Memos can be written even when the AI has the cursor.
4. **The results tab.** It has the list of text results made by the AI and output files saved by plugins, the body of the chosen result, and [Copy text], which writes the source text and body to the clipboard. When part of a result is picked, the person writes what to tell the AI in the selection field (`#selectionBox`) and sends it. For results sent through external links, the representation name and the number of unhandled reports are shown small next to the scene.
5. **Width adjustment (rawdev 2026-12-02 "The plugin list on the left can change width, but the memo or view panel on the right cannot. Make it work").** A handle is placed on the left edge of the right panel, the same way as the handle of the screen list on the left (`#switchMenuGrip`). Drag it to change the width, double-click it to go back to the original width, and when the handle has focus, use the left and right arrow keys to change it 16px at a time. Two widths are remembered separately: the width of the memo box tab (300px at first), and the width of the results and view tabs, which widen the panel (`max(360px, 40vw)` at first). This keeps the reason for the wider tabs (item 2). The limits are 240px at the smallest and, at the largest, 60% of the window width, but no wider than leaves 320px for the main screen next to the left list as it is shown now (when the window is narrower than 1040px, the 240px floor can leave the main screen narrower than 320px, but nothing overflows sideways). When the window gets narrower, only the visible width shrinks and the chosen width is kept. It is remembered only in this browser (`localStorage`). In a narrow window (the layout where the panel moves below), the handle is hidden. While dragging, the main screen iframe is kept from taking the pointer.

## 4. The waiting box

A box that shows what is taking time and why while the person waits for the AI (rawdev 2026-11-14).

1. **When it is shown.** When the AI has the cursor, and when a switch proposal is waiting for the AI's confirmation (`waiting_ai`). It appears right below the band and closes when the wait ends.
2. **Lines.**
   - Time waited. For a proposal, "Time waited" (since the proposal was made). For the cursor, "Time the AI has worked" (since the cursor went to the AI). It updates every second.
   - The AI's last request. Only one made after the proposal or within 2 minutes is shown, and the tool is described in the person's words (`read_changes` reading changes, `read_concept` reading the concept, `answer_switch` answering, `apply_operation` editing the concept, generation tools writing text, and the tool name for anything else).
   - One line the AI wrote itself. In the optional field `doing`, which every tool that takes a work has, the AI writes what it is doing now and why it takes time, and the box shows it as "AI: <text>". Text over 120 characters is cut.
   - When waiting on a proposal, whether the AI will come to answer. If the connection is open, "The AI is watching. It will answer soon." If watch ended after the proposal and 2 minutes have not passed, "The AI was woken. It is preparing an answer." If it called a tool within 2 minutes, "The AI saw this proposal. It is preparing an answer." or "The AI is doing something else. It will see this proposal at its next request." If none of these, "The AI is idle. It answers only when you talk to it in the chat window. To not wait, click [Stop waiting]."
   - When waiting on the cursor and there has been no request from the AI for more than 2 minutes, "No request from the AI for more than 2 minutes. If it seems finished, click [Take back]."
3. **The core keeps the AI's activity only in memory.** For each work and each AI participant it keeps `watching` (whether a notice connection with that AI's connection ID is open), `watchEndedAt` (when the last connection closed), `lastCall` (the last MCP tool and its time), and `doing` (the line written and its time). When it is given to the screen and that AI's watch is watching another work instead of this one, `watchingOther` is added (that work's `id` and `title`; with several, the one whose watching started last; otherwise `null`). Because it is another work's name, it is given only to participants on this computer (2026-12-07). When that AI starts or stops watching any work, `event: activity` is also sent to the other works that have the person's screen open. Nothing is saved, so it starts empty when the core restarts. When it changes, `event: activity` is sent in the work's notices, and the screen reads it with `GET /api/documents/:id/activity`. Notice connections with the person's connection ID are not counted in `watching`.
4. **Why.** In real Claude Code, it took about 21 seconds for the AI to answer a switch the person started, and the person could not tell what was happening in the meantime. It was taken as the optional field `doing` rather than a new tool because each extra call the AI makes slows things down by that much.

## 5. The tip line

The person does not know what the AI can be asked to do, and some things, like adding a plugin to a work, have no button on the screen and must be asked of the AI. So the screen shows one line of tips (rawdev 2026-11-26).

1. **Position and look.** The line (`#tipLine`) right below the waiting box. It has a "Tip" label, the text, whose tip it is ("AI" or "AIC"), [Next] and [Close]. The text is set only through `textContent` and never made into a link. The line is always two lines of text tall regardless of the tip's length. Overflow is cut with an ellipsis, and short tips are centered. This is so the plugin screen below does not move up and down when the tip changes every 12 seconds.
2. **When it is shown.**
   - As soon as the screen opens, it shows AI tips and the first three built-in tips (the main tips), and stays until the person closes it.
   - While the person waits for the AI (the same time the waiting box opens), it opens again even if it was closed earlier, and cycles through the AI tips and all built-in tips. When the wait ends, the line opened for that reason closes.
   - When a new AI tip arrives, it shows at once if the line is open or the person is waiting.
3. **Order and rotation.** AI tips (most recent first), then built-in tips. It changes to the next one every 12 seconds, and does not change while the mouse is over the line or focus is inside it. Closing is not saved.
4. **Built-in tips.** The current code has eight. The first three are the main tips: ask the AI which plugin would be more useful for the current work; add a plugin by saying something like "Add a mind map"; when you pick something on the screen, a field to talk to the AI appears. The rest are: in chat windows other than Claude Code and Codex, tell the AI in words that you sent something; ask the AI to search the registry site; you can write memos even while the AI is working; [Take back]; and recording and [Save moving SVG].
5. **The AI's tips.** Every MCP tool has an optional field `tip` (the `registerTool` of `buildMcpServer` adds it to every tool). The core accepts tips only from AI participants, normalizes spaces, cuts them at 120 characters, and keeps the latest 20 per core, only in memory. If the same text comes again, only its time is refreshed and it moves to the front. When they change, `event: tips` is sent in the notices that are not tied to a work, and the screen reads them with `GET /api/tips` (`{ ok, tips: [{ text, at }] }`). `aic watch` does not wake on this notice. The GUIDE says to put one tip line in the first change request and in `start_work` on every turn that changes the work ([ai-tools.md](ai-tools.md)).
6. **The line saying that you hold the cursor (2026-12-07).** While this person holds the cursor of the work open now, one line (`#cursorNote`) appears right below the tip line. If the tip line is closed, it appears in the same place. The text is "You hold the cursor of this work. While you hold it, the AI cannot edit, and the cursor does not pass to the AI by itself. Press [Done] when you finish.", and the real name of the top bar button goes where [Done] is. There is no close button; it goes away when the cursor is given back, passed, or taken. When the request band (`#band`) appears too, both stay. It does not appear on the start screen or in a core with the cursor turned off. Picking a switch makes the person hold the cursor, and a person's cursor does not go back as time passes ([cursor.md](cursor.md) section 6 item 2). Only the [Done] button in the top bar showed it, which was hard to notice, so rawdev held it from 08:50 to 09:20 without knowing. Then a write by Codex showed the request band. rawdev's words: "현재 팁보여주는 화면 바로 밑에 현재 편집권를 쥐고 있고 자동으로 ai에게 넘어가지 않는다고 말해주는게 좋을 것 같아" (it would be good to say, right below the tip line, that I hold the edit right now and it does not pass to the AI by itself). The line has an accent-colored left border and a light accent background.
7. **The band for a place the AI showed (2026-12-07).** When the AI shows records of this work with `show_on_screen` ([ai-tools.md](ai-tools.md) section 2.8), one line (`#aiShowBand`) appears right below the tip line and above the line saying that you hold the cursor. If the tip line is closed, it appears in the same place. The text is "<AI name>: <what the AI said>", set only with `textContent`. A close button (×) is at the end. The line has a left border in the AI highlight color (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and a light background of the same color, and long text wraps.
   - **If it is on the main screen,** the host passes `{ event: "show", id, targets, zoom }` to the plugin screen, and the screen paints, unfolds and moves to the records ([plugin-system.md](plugin-system.md) section 6.2 item 5). A screen that did not declare `supports: ["show"]` in `ready` gets nothing, and only the band appears. This keeps an old screen from drawing something wrong from a message it does not know.
   - **If it is on another screen of the same work,** [View] is added at the end. [View] opens that screen in the View tab of the right panel (section 3), and passes the showing to it if that screen declared `supports`. It does not switch the main screen and does not take the cursor, so the screen the person is looking at does not change suddenly (draft section 11 item 1).
   - **When it goes away.** When the person presses ×, when the screen reports with `{ event: "show-clear", id }` that it cleared itself because the person clicked elsewhere, and when the next showing comes. It never goes away with time (draft section 11 item 2). On × and on replacement, the host sends `show-clear` to the screens it passed the showing to. When a screen cleared itself, the host does not send it back to that screen.
   - **When opening again.** When a work is opened and when the notice connection reconnects, the host reads `GET /api/documents/<id>/show` and shows the newest showing under 2 minutes old. One the person already closed is not shown again, and then no older one is brought back either. If a newer one arrived by notice during the read, it stays. The band is hidden on the start screen.
   - **Narrow windows.** The band is a line outside the top bar, so it does not touch the top bar rules (section 2.1: 320px for the status text, the tool group wrapping). `tests/browser/show.check.mjs` checks that the top bar and the band do not overflow sideways in 390px, 768px and 1300px windows, in Korean and English.

## 6. The watch state icon

When `aic watch` is off, the AI does not react even if the person sends a selection from the screen. This icon lets the person know (rawdev 2026-11-29).

1. The eye icon in the top bar shows whether the AI's notice connection is watching the work open now. On (the AI's connection ID's notice connection is open, an eye in the accent color), watching another work (no connection for this work, but that AI's connection is open in another work; an open eye in the warning color with a dashed border), briefly off (not open, but watch ended or the AI called a tool within 2 minutes, a dim color), and off (warning color, a crossed-out eye). When more than one fits, they are chosen in this order. Off means that the AI's watch is not running in any work. Claude Code's watch ends when it wakes the AI and is turned on again after the AI finishes its work, so "briefly off" is separate.
   - "Watching another work" was added on 2026-12-07. In Codex, after "aic 시작" (start AIC), watch did not watch the work the person was looking at, and the eye icon showed off, so the person could not even tell whether watch was running (rawdev: "aic 시작을 했는데, 내가 하던 작업을 감시하지 않고 있어", I started AIC, but it is not watching the work I was doing). The Korean text is "aic watch 가 다른 작업({title})을 지켜보는 중입니다. 이 작업에서 보낸 것은 AI 가 바로 알지 못합니다. AI 에게 이 작업에서 일해 달라고 하세요", and the English screen shows "aic watch is watching another work ({title}). The AI does not learn right away what you send from this work. Ask the AI to work in this work".
2. The icon's `title` says what to do, and clicking it shows that text in full in the status line. It is hidden on the first screen (the work list). It is redrawn every 15 seconds.
3. After a selection is sent, the status line shows "Selection {selection} was sent to the AI. If the AI does not react, ask the AI whether aic watch is on." without shortening it.

## 7. The AI connection panel

1. The speech bubble button in the top bar (`guideOpen`) opens the AI connection panel. The button's name is "AI connected: <time>" if the AI has connected, "AI connection" otherwise, and "Please check Codex notice delivery" if there is a problem with Codex notice delivery. The button's dot is in the accent color when the AI has connected, and in the warning color when there is a problem with Codex notice delivery (failure, unknown, stalled). So that the person can see a problem while the panel stays closed after they closed it, the dot shows whenever there is a problem, even if the AI has not connected yet (2026-12-09).
2. If the AI has not yet connected over MCP after the core started, the panel opens by itself and shows one line for the person to send to the AI and the chat window registration command (`aic setup <chat window>`). The line is currently `Please start working in AIC. Call start_work of the aic MCP server first.` It closes when the AI connects. If the person closes it, it does not open by itself again in this window while that core is running (sessionStorage).
3. If a new problem (failure, unknown, stalled) occurs in Codex notice delivery, the panel opens (AiAkiv evt_99ae62781db84d8882940b0cc8e9ddc7, 2026-12-01). When the person closes the panel, every Codex conversation listed at that moment is recorded in this window (sessionStorage), whatever its status, and until AIC restarts the panel does not open by itself for those conversations. This holds when the status changes (between failure, unknown and stalled), when a problem clears and then fails again, and when a conversation that was connected at close time stalls later. A problem in a new conversation that was not listed at close time opens the panel once. A panel that opened by itself because of a problem closes by itself when every problem has cleared. A panel the person opened with the button stays open (2026-12-09). On 2026-12-01 a problem was remembered together with its status and dropped once it cleared, but the watcher often stops and is restarted by start_work, moving between stalled, checking the connection and connected, so the closed panel kept opening again (rawdev 2026-12-09 "닫기를 눌러도 수시로 나오네", it keeps appearing even after I press Close).
4. The host API is `GET /api/start-guide` (person's connection ID only). No connection ID appears anywhere in the response.

## 8. When the main screen is reloaded

If the screen file is the same, the host does not reload the iframe and only sends `change`. But it reloads in the following cases.

1. **When the work or instance changes.** The host records what the iframe was loaded for (`data-for`, the work id and instance id), and if that changes, it reloads even if the screen file is the same. Record ids start from the same number in every work, so if the previous work's screen state (what was unfolded, what was picked) carried over, the state would be wrong.
2. **When the holder of the cursor changes.** A plugin asks `capabilities()` once at the start, so when edit permission changes, the screen is reloaded (section 11 of [cursor.md](cursor.md)).
3. **The drawn base.** The host attaches a token (`renderToken`) to each concept read it hands to the plugin screen, and when the screen finishes drawing, it sends it back with `{ aic: 1, event: "rendered", token }`. The base of requests that confirm what the person has seen (switching, sending a selection) is this drawn base. So AI changes the person has not yet seen are not counted as confirmed.

## 9. Screen language

1. **Scope.** Only the text of the host screen (`host.js`, `index.html`) follows the language. Today there are two, Korean and English. The output of the `aic` command, the refusal and error text the core makes, the tool results and instructions the AI reads (English), and plugin text do not follow it (rawdev 2026-11-25 "This is about aic. Plugins stay in English").
2. **Setting.** One value for this AIC installation. It is kept in `settings.json` in the data folder as `{ "language": "ko" | "en" }`. The order of precedence is the value the person chose, the value given by whoever started the core (`language` of `startCore`), the environment variable `AIC_LANG`, and this computer's language (Korean if it starts with `ko`, otherwise English). A core started without a data folder (tests, plugin checks) uses Korean if nothing was chosen.
3. **API.** `GET /api/settings` returns `{ ok, language, chosen, languages: ["ko","en"] }`, and any key can read it. `POST /api/settings/language` (`{ language }`) accepts only the person's connection ID (403 for the AI's connection ID, 400 for an unknown value). When it changes, the global notice `settings` is sent, and other open screens reload if their language differs.
4. **Source text and dictionary.** The Korean text in the code is the source, and English is looked up in the dictionary in `packages/host-ui/src/lang-en.js`. Text goes through `t(원문, 값)` (source text, values), and values are put into `{name}`. When the same Korean text has two meanings, `tIn(문맥, 원문)` (context, source text) is used (the cursor's [Take back] and the file [Import] are both 가져오기 in Korean). The screen stays hidden until it knows the language (at most 1.5 seconds). `tests/e2e/host-lang.test.ts` finds text missing from the dictionary, unused entries, Korean left in English text, and `{name}` placeholders that differ between the two languages.
5. **Where to choose.** The "Language" row at the top of the global settings ([한국어] [English]), and the text button at the bottom right of the first screen and the open work window. Language names are written in their own language on every screen.
6. **Telling plugins.** `language` ("ko" or "en") is included in the response to `capabilities()` on the plugin screen. Whether to follow it is up to the plugin. Plugins use English by default and, if they want, add other languages to their screen text only.
7. **The default store's name.** The internal name stays "기본" (Default), and the screen shows this computer's default SQLite store as "로컬" on the Korean screen ("Local" on the English screen). The same word is added as `label` to the store list the AI reads. This is because the person refers to the store by that word.

## 10. The send-to-AI field that appears on picking

This rule applies to plugin screens, not to the host. It is written as a recommendation in the plugin guide (`packages/cli/plugin-guide.md` sections 4.4 and 9), and all official plugins follow it.

1. **It appears at once.** When the person picks something on the screen that can be sent with `shareSelection` (a node, line, piece, area, part, element, range), a small input field and [Send] appear right away, without opening a side panel or clicking an icon (rawdev 2026-11-25 "When a plugin selects a particular node or a work area, make a window for sending to the AI appear").
2. **It is placed at the top.** It goes at the top of the work area, where the eye goes first (for example, right below the top icon row). The bottom is hard to notice (rawdev 2026-11-25 "The send-to-AI window is at the bottom of the screen, so it's hard to see").
3. **When it is hidden.** When nothing is picked, during another action (dragging, drawing a line), on a read-only screen (including when the AI has the cursor and in the view tab), and when `capabilities().conceptSelection` is not true.
4. **Sending.** Enter (except while an input method such as Korean is composing characters) or [Send] sends the selection and the message with `shareSelection`. If the side panel has the same field, the two fields hold the same text and are cleared together after sending. The field is kept small so the work content can be seen wide.
5. **There is no role menu.** "Where to change" and "where to refer to" are told apart by what the person writes (rawdev 2026-11-25 "Can't those two be told apart by what is said to the AI? I'm not sure a menu is needed."). The screen always sends `role: "change"`, and only a screen that knows it is for reference (the reference sample screen of HTML design) sends `"reference"`. The role field remains an optional field in the contract, and without it, it means where to change. The AI follows the person's words before the role.
6. **Things only picked.** The screen calls `setPick` every time what the person has picked changes. The core does not record this. It keeps only the last one per participant and screen in memory and does not wake the AI. When the person says "this" in conversation, the AI reads it with `read_selection` under the name `Picked on screen now (not sent)`. Only sending wakes the AI. This is because every wake-up costs the AI a turn, and people click often on pictures.
7. **Picking several.** In every plugin, clicking while holding Shift or Ctrl (Cmd on Mac) picks several things together. A plain click picks one thing anew (rawdev 2026-11-26).
8. The status line guidance from the host after sending is item 3 of section 6.

## 11. Where the code is

- `packages/host-ui/src/index.html`: the screen frame, top bar buttons, styles.
- `packages/host-ui/src/host.js`: the band (`renderBand`), the waiting box (`renderWaitBox`), the tip line (`BUILTIN_TIPS`, `TIP_TURN_MS`), the watch icon (`watchStateNow`, `renderWatchState`), the line saying that you hold the cursor (`renderCursorNote`), the band for a place the AI showed (`receiveShow`, `closeAiShow`, `renderAiShowBand`, `refreshShowings`), the AI connection panel (`refreshGuide`), hiding the side panel and the screen list, language (`t`, `tIn`).
- `packages/host-ui/src/lang-en.js`: the English dictionary.
- `packages/core/src/activity/activity.ts`: the AI's activity (`DOING_MAX`), `packages/core/src/activity/tips.ts`: the AI's tips (`TIP_MAX`, `TIPS_KEPT`).
- `packages/core/src/settings/language.ts`: the language setting.
- `packages/core/src/host/start-guide.ts`: the content of the AI connection panel (`START_LINE`).
- `packages/cli/plugin-guide.md` sections 4.4 and 9: recommendations for the send field.
- Tests: `tests/e2e/tips.test.ts`, `tests/e2e/host-lang.test.ts`, `tests/e2e/start-guide.test.ts`, `tests/e2e/host-show.test.ts`, `tests/browser/show.check.mjs`, `tests/browser/tips.check.mjs`, `tests/browser/start-guide.check.mjs`, `tests/browser/watch-state.check.mjs`.

## Decision records

- [032 section 10, the screen](../history/032_common_protocol_detail_design.md)
- [032 section 22, the waiting box and fast switch answers](../history/032_common_protocol_detail_design.md)
- [032 section 25.1, the first thing to tell the AI](../history/032_common_protocol_detail_design.md)
- [032 section 29, memo numbers and number search in the memo box](../history/032_common_protocol_detail_design.md)
- [032 section 30 item 1, the role menu](../history/032_common_protocol_detail_design.md)
- [032 section 34, the thin top bar and the hidden side panel](../history/032_common_protocol_detail_design.md)
- [032 section 35 item 4, the watch state, and section 35.2, the first screen](../history/032_common_protocol_detail_design.md)
- [032 section 36, screen language](../history/032_common_protocol_detail_design.md)
- [032 section 40, tips](../history/032_common_protocol_detail_design.md)
- [Draft on places the AI shows, sections 5 and 11](../history/draft_ai_show_on_screen.md)
- [999 section 4, screens and input](../history/999_decisions.md)
