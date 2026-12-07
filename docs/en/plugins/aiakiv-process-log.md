# AiAkiv process log design

> English translation of [the Korean original](../../ko/plugins/aiakiv-process-log.md). The Korean file is the source.

2026-11-18, organized by Opus. While working in AIC, the work process is kept in AiAkiv, the way ak save does. The AI organizes and writes what it decided with the person and why, and sends that text to AiAkiv through an outside link. This work has three parts: a new AIC plugin `aic.process-log`, a core feature "link settings the person chooses", and four tools on the AiAkiv MCP server. As decided in stage G of 032, AiAkiv is the first sample server for vendors to follow (032 section 31.1, link-tools.md section 10).

## 1. What rawdev decided

| Item | Decision |
| --- | --- |
| How it links | Add `aic_describe`, `aic_send`, `aic_update` and `aic_observe` to the AiAkiv MCP server, and AIC attaches through its current outside link (`aic.link`). A plugin cannot reach the network, so the core handles authentication and sending (999 section 4.2, 032 section 31.1, 2026-11-17). |
| Authentication | Both OAuth and project-bound API keys work. OAuth was checked end to end with AiAkiv in stage G, including getting a new token after expiry and after a 401 (032 section 31.11). There is nothing more for AiAkiv to do for authentication. |
| What is kept | Not the result itself, but **the AI's summary of the work process**. What was decided and why, and code as text if needed. The one accepted format is text (`aic-text/1`) (2026-11-18). |
| How it is made | Make an AIC plugin whose concept is the process summary. The summary text the AI writes becomes that plugin's generated result, and it is sent with `send_artifact` like other results. So the core's sending rules do not change (2026-11-18). |
| Cost | AiAkiv declares the `costs` of `aic_describe` as `send: "unknown"` and `update: "unknown"`. So the AI must confirm with the person each time and give the description number to be able to send (032 section 31.10 item 1). This rule keeps the meaning that things are kept only after talking with the person (2026-11-18). |
| Supported scope | Sending, updating and observing are all supported. It is a sample server, so it shows the whole round trip. The hands-on experiment of stage F is also done with it (2026-11-18). |
| Save project | AiAkiv lets you choose a project. If none is chosen, saves go to Main as now. **Only the person** chooses. For this, a vendor-defined "setting the person chooses" is added to the core (section 4, 2026-11-18). |
| Switching | To send, the outside link instance must be the editing instance (`editingLink` in `links.ts`), so one save involves several switches. At first each switch needed the person's consent, but in a core with the cursor on, the AI's `propose_switch` switches right away without consent (032 section 33 item 11, rawdev 2026-11-25), so this burden is gone. In a core with the cursor off, consent is needed as before (2026-11-18, 2026-11-25). |

## 2. The flow of one save

1. When a decision worth keeping comes up while the person and the AI work, the AI switches to the process log instance (`propose_switch`; in a core with the cursor on, it switches right away without consent).
2. The AI adds a process note (section 3.2) with `apply_operation`. The person can also write and edit on the screen.
3. The AI gives the list of note ids to keep as the scope of `begin_generation`, reads the material text, writes the log text and puts it into `finish_generation`.
4. The AI switches to the AiAkiv outside link instance (same as step 1).
5. The AI reads the description with `read_link`. The cost is unknown, so it confirms "this will be kept in AiAkiv" with the person and gets the description number.
6. If it is the first log of that work, `send_artifact`; if a representation already exists, `update_representation` with the keys of the new notes in `apply` (section 5.3).
7. It switches back to the instance it was working in.

- The AiAkiv link instance is created when the person clicks [Connect AiAkiv] on the AiAkiv bar at the top of the process log screen (0.1.7, section 3.4). If the link already exists, the person or the AI can also add it with `add_instance`.
- Deciding what to keep happens in conversation. The plugin and the core have no feature that lets the AI keep things on its own.

## 3. AIC plugin `aic.process-log`

It lives in `packages/plugin-process-log`. It is an ordinary plugin that follows the contract of the plugin guide (`packages/cli/plugin-guide.md`) as is. It knows nothing about the network or AiAkiv.

### 3.1 manifest

- `id`: `aic.process-log`, `title`: "작업 과정 기록" (work process log).
- `requires.external`: `[{ "name": "AiAkiv", "kind": "mcp", "account": "free", "install": false, "note": "...", "connect": { "connection": "aiakiv", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "link/aiakiv-messages.json" } }]`. Even without the link, the plugin can be used up to writing notes and making log text. `connect` was added in 0.1.7 (032 section 44.2). `link/aiakiv-messages.json` is an exact copy of the AiAkiv server's message table and passes the core's message table check. If the AiAkiv server changes the table, it is copied here too and the version goes up.
- What to write in `aiGuide`: what to keep is decided by talking with the person. One note holds one decision. Like ak save, the log text says what, why and what to do next, and does not copy the conversation. Secret values (keys, tokens, passwords) are not put in notes or log text.

### 3.2 Concept

There is only one record, the process note.

| Field | Form | Meaning |
| --- | --- | --- |
| `title` | Text, up to 200 characters | The note's name. It becomes the section name (`label`) in the log text |
| `decided` | Text, up to 4000 characters | What was decided or done |
| `why` | Text, up to 4000 characters (optional) | Why it was decided that way |
| `code` | Text, up to 20000 characters (optional) | Code or commands to keep with it |
| `order` | Integer | Order in the list |
| `sent` | Object (optional) | The mark the AI writes after sending, `{ to, representation, at?, changed? }` (0.1.9, the sent mark in section 3.4) |

- Time is not a field. The logic cannot read time, and when it was written is in the core's history.
- The operations are the four `log.add`, `log.update`, `log.remove`, `log.move`, plus `log.markSent` in 0.1.9. Input is not trusted. The form and length of each field are checked, and rejections say how to fix it.
- The `text` of `project` writes, for each note, the id, order, title and the start of each field. Choosing one note with `scope` writes that whole note.

### 3.3 Generation

- `prepareGeneration(state, scope, "text")` returns one section for each note in the scope. `key` is the note's record id, `label` is `title`, and `content` is the text of that note's fields joined together.
- `material` holds the note content and the rules for writing log text (the same as the `aiGuide` of section 3.1). By default the material text does not go to AiAkiv (032 section 31.2, `include_material` false by default).
- Notes to keep at one time are given as a list in the scope and made at once. One result becomes one save in AiAkiv (section 5.2), so the more it is split, the more of the daily save limit it uses.
- `interpretSelection` returns the notes of the sections picked in the result text as candidates. There is no `renderOutput`.

### 3.4 Screen

- It has a note list, edit fields, reordering and deleting. The person's edits go in as operations, as in other plugins.
- The screen does not receive from the core which notes were kept in AiAkiv. That is the outside link's record, and the AI reads it with `read_link` and the `dry_run` of `update_representation`. From 0.1.9, it shows as a mark the AI writes after sending (see "Sent mark" below).
- A compact screen (rawdev 2026-11-24, the same direction as 032 section 34). Note content uses the full screen width, and explanations that need not always be visible are text shown on mouse hover (`title`). No feature was removed.
  - Kept visible at a glance: the order and title of notes, what was decided, the reason, the first 6 lines of code, marks for notes changed by other participants (new, edited, moved, conflict), the conflict panel, notes the AI deleted, notices, the notice that the screen is read only, and the input field of the note being edited.
  - Shown on mouse hover: the note id (the `title` of the order number), what marks mean, and the shortcuts for save and cancel. The ↑, ↓, edit (✎) and delete (×) buttons of a note show when the mouse is over the note, and their names are in `title` and `aria-label`.
  - Removed: the always-visible line "which notes were kept in AiAkiv does not show on the screen" (it is in the manual). The secret value notice moved to the placeholder text (`placeholder`) of the code field.
- Picking and sending notes (0.1.4, rawdev 2026-11-25 "when you pick a specific node or pick the work area, make a window for sending to the AI appear"). Clicking a note picks it, and clicking with Ctrl (Cmd on Mac) held adds or removes it. Only when notes are picked does a message field and [Send] appear at the top center of the screen, and the list moves down by that much so the field does not cover notes. At first it was at the bottom like `#quickTalk` in mind map 0.1.4, but rawdev said "It's at the bottom of the screen so it's hard to see. Put it at the top if possible", so it moved up (2026-11-25). Enter or [Send] sends `shareSelection` (role is change), and pick-only is reported with `setPick`. The form is `aic.process-log/selection-1` (`rev`, the picked `logs` in order, and the titles shown at that time, `labels`), and the logic's `describeSelection` turns it into text for the AI to read. Picking does not happen while writing or editing a note, on a read-only screen, or in a host that does not accept selections.
- Screen text language (0.1.5, rawdev 2026-11-25 "put it in", "start", passed on by the core session; plugin-guide sections 3.7 and 4.4). If `capabilities().language`, which the screen reads first, is "ko", the screen text is shown in Korean, and otherwise or if missing it is English. English text is the original, and it goes through `t('English', { name })` to find Korean in the dictionary `KO` in index.html. The Korean text reuses the screen text from before it was moved to English (before 46a996f). Text the logic produces (summaries, rejection sentences), host error text, the manual and aiGuide stay in English. src/lang.test.ts checks that nothing is missing from the dictionary.
- AiAkiv bar (0.1.7, rawdev 2026-12-01 "for the process log plugin, login and project selection should come right after adding it", "shouldn't it be done on the plugin screen?", 032 section 44). A one-line bar (`#ext`) sits above the note list so the notes use the full screen width. When the screen starts and on every `external` notice from the host, it reads `externalState({ name: "AiAkiv" })` and shows the following.
  - If there is no link or this work has no instance: "Not connected" and [Connect AiAkiv]. Clicking calls `connectExternal`, and the host draws the confirmation window and the login window.
  - If `approval` is `needed`: "Login required" and [Log in]. This is also `connectExternal`, and the host opens a small login window.
  - Otherwise: the `chosenLabel` of the person-chosen field `project` (if missing, the chosen value; if nothing is chosen, "Main project") and [Change]. Clicking calls `chooseExternalOption({ name: "AiAkiv", field: "project" })`, and the host draws the list window. If there is no `project` field (the project is fixed by the address or key, or the description has not been read yet), only "Connected" shows.
  - The three calls are made only from the person's click, and the buttons are disabled while waiting for an answer. If the person cancels (`cancelled`), nothing is reported, and other rejections show the host's `summary` as a notice. The vendor's text (`chosenLabel`) is inserted only as plain text.
  - On an old host without `capabilities().external`, it shows only a short note "made with a link definition file", and on a read-only view (`connect: false`) only a note "do it on the main screen", and calls nothing.
  - aiGuide says that if a link or login is needed, the AI asks the person to click the button on the bar, and does not ask for keys or tokens or tell them to edit the link definition file.
  - Log out (0.1.8, rawdev 2026-12-01 "if doing it per DB is hard, having a logout button is also good", core 015be14, 032 section 46). Login is per store that holds the work (SQLite folder, PostgreSQL, MySQL, SQL Server connection). If `signedIn` of `externalState` is true and `capabilities().external.disconnect` is true, [Log out] is placed at the end of the connected line. Clicking calls `disconnectExternal({ name: "AiAkiv" })`, and the host opens the confirmation window (only the name is passed and the host attaches the instance). After logging out, the core sets `approval` to "none", and API key links also have `signedIn` false, so logging out cannot be told from the state alone. So the screen remembers that it logged out on this screen and shows "Logged out" and [Log in]. It forgets when login happens again and `signedIn` becomes true, or when the screen is reopened. On a host that does not know `disconnect`, there is no [Log out]. The bar does not show the store name. The host's confirmation and login windows show the store.
  - Checked: three bar tests in src/screen.test.ts (fake host), and with a temporary core (port 4471, temporary data folder), a fake approval server and a fake MCP server in headless Edge: [Cancel] in the confirmation window, login in a new window after [Connect] and copying the message table, "Main project" on the bar, and the project chosen in the list window showing both on the bar and on the outside link screen. It has not been tried with a real AiAkiv account.
- Sent mark (0.1.9, rawdev 2026-12-01 "work out how to show not-yet-sent/saved on the bar", "the core should, if possible, have nothing to do with the plugin's flow", "build it as is"). We also compared a way for the core to give the sent state to the screen (one host feature), but that would make the core know the plugin's flow, so it is done in the plugin alone.
  - The note's optional field `sent: { to, representation, at?, changed? }`. A new operation `log.markSent { logs, representation, to?, at? }` writes it, and `representation: null` removes a mark written by mistake. The AI calls it only after `send_artifact` or `update_representation` answered success (aiGuide item 6). The logic cannot read time, so the time is only text the AI copies from the send result.
  - When `log.update` changes a field (title, decided, why, code) of a note that has a mark, the logic turns on `changed: true`. Writing the mark again turns it off. Moving keeps the mark. The mark is not part of the generation material (`fullText`), so a note whose mark alone changed has not changed in the result.
  - Screen: a small outlined badge on each note (saved in AiAkiv green, edited after saving orange, not sent to AiAkiv gray). This avoids confusion with the marks for other participants' changes (filled color). "Not sent" shows only when this work has an AiAkiv link screen. The bar shows counts ("saved 2, not sent 1, edited after saving 1"), and if there are notes to keep and selections can be sent, it shows [Save unsent notes to AiAkiv]. This button only sends those notes to the AI with `shareSelection` (role change, "이 메모들을 AiAkiv 에 남겨 줘." meaning "please keep these notes in AiAkiv."), and the AI does the sending and the cost confirmation.
  - Limit: the mark is written by the AI, so if it forgets, the note stays "not sent". The truth is the outside link's record, and the AI fixes the mark when they disagree. Who wrote it is in history.
  - On the same day rawdev said "it's hard for the AI to tell saving to the process log apart from being told to save to aiakiv", so the two requests were written separately near the start of aiGuide. Writing a note (kept only in this work) and saving to AiAkiv (generation, confirmation, sending and the mark), and if it is unclear, write a note and ask whether to save it to AiAkiv. The AI does not say it was saved in AiAkiv before sending succeeds, and does not save these notes with its own separate AiAkiv memory tool (save_memory) (because that skips the bar's project and the cost confirmation, and the screen would not know).
- Entities (0.1.10, 2026-12-01). The AiAkiv promotion session reported that the records it saved through /aic had no entities at all. This was because the AiAkiv server's `_save` always passed `entities=[]`, and options had no field for them. rawdev "fix it as is": `entities` (`[{ name, type }]`, the same naming rules as save_memory) was added to AiAkiv's options, and when it is missing in `aic_update`, the entity names of the previous record carry over (AiAkiv server). Having the server extract them from the text was not used, because it would call a language model on every save and the spelling could differ from existing entities. aiGuide item 4 says to put in summary and entities like ak save. The AIC core passes options as is, so it was not changed.
- How to read (0.1.6, rawdev 2026-11-26 "put it in as is", core 5952746 and plugin-guide section 3.7). This screen makes no pictures and has no readContent, so "Read this screen as text with read_concept. It has no picture, so read_image and read_content do not apply here." was added to aiGuide.

### 3.5 Moving data (2026-12-07, core exchange batch 2)

The process log gives a list of notes and takes a list. The exchange draft (draft_plugin_exchange.md) lists the process log as taking nothing; this batch adds the list import. The import calls `log.add` and `log.update` one after another, as a plan does, so the field checks, limits and line ending handling (section 3.2) are the same as for operations. One sentence about this was added to aiGuide.

- **What it gives.** In list order, each note's `id`, `title`, `decided`, `why` and `code`; empty fields are left out. The sent mark (`sent`) records a save from this log to AiAkiv, so it is not exported; `notIncluded` gives only the number of notes with a mark. Scopes are the whole list, `records` (note ids) and a selection the person sent (`logs`). With no notes, the export is refused because there is nothing to export.
- **What it takes.** A list with `title` and `decided` (both required), `why` and `code`. The only place is `append` (at the end of the list). Imported notes have no sent mark, because they were never sent from this log; to keep them in AiAkiv, make and send a write-up from step 3 of section 2, as usual. An item whose title has a line break or that is over a limit refuses the whole import with `log.add`'s message after "Item <item id>:".
- **Importing again** from the same screen updates the notes made before with `log.update` instead of adding new ones. A note with no changed field gets no change, and every note keeps its place. If a changed note had a sent mark, it becomes "edited after saving" (`changed: true`), as `log.update` already does, and the summary gives the number. Fields the data does not carry (`why`, `code`) are not cleared: the data cannot tell a cleared field from one the AI removed with `drop`, so the choice was to keep written text.
- **Speed.** The import's state (`stepper`) carries the list order (`LISTS`), updated with every change, so `log.add` does not sort every record again for each note. States from the core do not have it and are sorted as before. Before this, 1000 more items into a log with 1000 notes went over the runner's 2 s limit, and 1000 items into an empty log took about 0.9 s; now both take about 0.1 s alone.
- **Checks.** `src/exchange.test.ts` (6 tests): the declaration and aiGuide; export order and scopes (`records`, selection), the number of sent marks, and refusals for a scope of only removed notes and for an empty selection; moving to another process log and importing again (a sent note becomes edited after saving, a field removed from the data and a moved note are kept); a list from another screen with `map` and the core's refusal when `decided` is missing; refusals for a title with a line break, a long title and a blank field; the import's changes against the same operations sent one at a time to `plan` (also when every order value is renumbered); 1000 items within the runner's default limits, then `validate`, and 1000 more into a log with 1000 notes or updating them all (it fails if the list order is not kept up to date).

### 3.6 Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows memos with `show_on_screen`, the screen paints those memos in the AI highlight color (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`.

- **What it paints.** The memo card gets a colored outline and a tinted background. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick is not touched, so the screen does not tell the AI about the pick again (`setPick`). When the AI shows a memo the person picked, the outline has the pick's color and the background has the AI color.
- **Bringing it into view.** The screen scrolls once to the painted memo that is highest in the list. It is a list with no scale, so `zoom` is not used.
- **When it clears.** It clears when the person clicks anywhere on the screen outside the painted memos. Clicking inside a painted memo keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it. When the person clears it with a click, the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. The AiAkiv bar and the field for words at the top are outside the screen area (`stage`), so clicking them does not clear it.
- **Memos the screen does not know yet.** A memo the screen has not read yet is painted and scrolled to after the screen reads the next change.
- **Shared code.** `build.mjs` copies the message reading code of `@aic/plugin-sdk/show` into the screen file. So this plugin's `build.mjs` now also does that after it bundles the logic.
- **Checks.** The first test in `src/screen.test.ts` (`supports` in `ready`) and one test for shown places: painting and scrolling only once to the top one in list order; the person's pick and the work staying the same; ignoring the same id; clicking inside a painted memo versus another memo or an empty spot; `show-clear`; a memo not known yet.

## 4. Core: link settings the person chooses

AiAkiv lets only the person change where saves go. This is so an AI cannot move the save location through prompt injection. The current `options` are set by the AI on every send, so they do not fit this principle. So vendors can mark some fields of `options` as "settings the person chooses", and the core takes those values only from the person's screen. This is not a feature only for AiAkiv; every vendor uses it. One section each is added to 032 and link-tools.md.

### 4.1 How a vendor declares it

Inside the `options` schema of `aic_describe`, add `x-aic-chosenBy: "person"` to a field in the top-level `properties`.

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

- In the first version, only fields with `type: "string"` and `enum` become settings the person chooses. If the mark is on any other field, it is not offered on the screen and not sent to the server. Even so, if the AI puts that field in, it is rejected. The vendor added the mark so that only the person chooses, so a wrong form does not turn it back into an AI field. The reason shows on the person's screen and in the AI's reading, and the check tool records it as a failure (rawdev 2026-11-18, 032 section 32.1).
- `enum` values must have the form of a choice key (`^[A-Za-z0-9_-]{1,64}$`). Names to show to people go in `x-aic-labels`. Names are outside text, so they show only as plain text on the screen and are cut at 200 characters.
- A field the person chooses is not put in `required`, because an unchosen state can always exist. If it is put there, it is handled the same as a mark with a wrong form. What happens when nothing is chosen is stated by the vendor in `description` and `guide`.

### 4.2 What the core does

- **Screen.** On the default outside link screen, a list box is shown for each field the person chooses. The first item is "not chosen". When the person chooses, it is saved in that instance. AI participants have no way to change it, either through screen reading or tools.
- **Storage.** The chosen value is kept in the content of the outside link instance as `chosen: { "<칸 이름>": "<값>" }` (field name, value). It is kept in history as the person's change. It is not part of the link's fingerprint. Changing the value is not `connection_changed`, and the description is not read again.
- **When sending.** In `send_artifact` and `update_representation`, the core puts the chosen value into `options`. If the `options` from the AI contain a field the person chooses, it is rejected with `INVALID_INPUT`, reason `person_option`, with no run record. Fields not chosen are not sent.
- **When the value drops out of the list.** If the description is read again and the chosen value is not in `enum`, nothing is sent and it ends with `INVALID_STATE`, reason `person_option_stale`. The screen shows "the chosen value is not in the vendor's list; choose again". It does not silently send as "not chosen", because that would change the save location without the person knowing.
- **What the AI reads.** The outside link summary in `read_link` and `describe_document` gives the field name and the chosen value (the choice key), or says nothing was chosen. When the person changes the value, the AI knows on its next read.
- **Relation to cost confirmation.** The chosen value is separate from the description number (032 section 31.10 item 1). Even after the person changes the value, it can be sent with the same description number. The person chose it directly, so it is not confirmed again.
- **Data version.** The content of the `aic.link` instance gains one field, so it follows the version bump of `aic.link` and the rules of 033. The exact version is decided at implementation.
- **Check tool.** `check:link` checks that a marked field has the form of section 4.1, and that the server accepts it when that field is sent in `options`.

## 5. The four tools of the AiAkiv server

They are built in the AiAkiv repository. Below is the agreement as seen from AIC; AiAkiv's internal structure is decided by its own design.

### 5.1 Address

- The aic tools live at an address separate from AiAkiv's memory tools (for example `https://mcp.aiakiv.com/aic`). That address has only the four tools. If the aic tools were visible when an ordinary AI chat window attaches to AiAkiv, the AI could call them directly and skip AIC's cost confirmation and the person's consent.
- Authentication uses the same approval server and the same API keys as the current MCP address. Resource metadata is served for that address, and the OAuth resource is `<base>/aic` (because the MCP SDK that AIC uses checks that the resource matches the connection address). In production, this resource must be registered with the approval server (WorkOS) to attach with OAuth; before registration only API key links work (checked on the AiAkiv server, 2026-11-18).
- Example link definition: `{ "aiakiv": { "transport": "http", "url": "https://mcp.aiakiv.com/aic", "messages": "aiakiv-messages.json" } }`. A link that adds `?project=` to the address or uses a project-bound API key has a fixed project. In that case the server declares `options` without the `project` field.

### 5.2 Representations and pieces

| AIC term | In AiAkiv |
| --- | --- |
| Representation | The bundle of records sent from one AIC process log instance. In AiAkiv it is one thread of records linked by `prev_event_id`. `externalId` is `r-` plus hex, made by the server. |
| One save | One `aic_send`, or one `aic_update` with a non-empty `apply`, becomes one AiAkiv record (event). It uses the daily save limit once. A new record is appended after the last record of that representation, because AiAkiv has no feature to edit the body of a saved record (`update_memory`: "the stored content is never modified"). |
| Piece | One section of the bundle (one note). The piece id is `p-` plus hex, made by the server, stays the same per key, and points to the latest record that holds that key. `label` is the section name. `link` is not included (the AiAkiv console has no address that opens one record). The mapping is always `whole`. |
| Record body | For each section, `## <label>` and the text, joined in order. Keys and piece ids are not written in the body but kept in the server's table. |
| Record summary | If the AI writes `options.summary`, that is used; otherwise the server makes one from `title` and the section names. It follows AiAkiv's summary rules and length. |
| Version | A hash made from the ids and body hashes of the records in that representation. It changes if someone in AiAkiv hides a record or appends after it. |
| Project | Updates are always appended to the project of the first record (records can only be linked within one save location). If the person changes the chosen `project` in the meantime, it applies from the next new send. |

### 5.3 Each tool

- **`aic_describe`.** `formats: ["aic-text/1"]`, `support: { update: true, observe: true, conditionalUpdate: true, remove: false, jobs: false, idempotentRequests: true }`, `costs: { send: "unknown", update: "unknown" }`, and `limits` matches AiAkiv's body limits. `options` are the `project` of section 4.1 (chosen by the person, only projects that account can save to), `summary` and `tags`. `guide` says in English, within 2000 characters, "one send becomes one AiAkiv record and uses the daily limit; deleted notes are not deleted in AiAkiv".
- **`aic_send`.** Makes a new representation and saves the first record. The same `requestId` returns the same result for 24 hours (link-tools.md section 2).
- **`aic_update`.**
  - Both new keys and already sent keys in `apply` are put into one new record, appended after the last record of that representation. AiAkiv does not edit record bodies, so editing an already sent key also becomes a new record and uses the daily limit once. The earlier record stays as history (AiAkiv server implementation, 2026-11-18).
  - If `expectedVersion` differs from the current version, nothing is done and `conflict` is returned with the reports in between. The check and the write happen at once inside the server.
  - `remove` is rejected with `UNSUPPORTED` because `support.remove: false`. Process logs are not deleted. To remove one, the person hides it in AiAkiv.
  - If editing several records succeeds only in part, `partial` and the result per key are returned.
- **`aic_observe`.** Compares the body the server last wrote with the current record. Bodies cannot be edited in AiAkiv, so `edited` never occurs. If a record was hidden, it reports `removed`, and if someone linked a new record after that representation's records with `prev_event_id`, it reports `created` (a piece with no mapping). `source` is filled in as far as AiAkiv knows, otherwise `unknown`. Report ids are made from the piece id and the body hash after the change.

### 5.4 Errors and the message table

AiAkiv publishes a message table file (`aic-link-messages/1`, 032 section 31.3), and the person registers it in the `messages` field of the link definition. The server's free-text `message` does not go to the AI, so every reason to tell the AI is sent as a table id.

| Case | Error | Message id (example) |
| --- | --- | --- |
| Daily save limit reached | `RATE_LIMITED`, `retryAfter` is the seconds until the limit opens again | `daily_limit`: "Daily save limit reached. Saves resume on {date}." |
| That memory does not take new saves because of the plan | `PAYMENT_REQUIRED`, `payment.reason: "plan_unsupported"`, `url` is AiAkiv's payment screen | `memory_closed` |
| The memory's total limit is reached | `PAYMENT_REQUIRED`, `plan_unsupported` | `memory_full` |
| The body is over the limit | `TOO_LARGE` | `too_long` |
| The project the person chose is gone or cannot be saved to | `INVALID_REQUEST` | `project_unavailable` |
| The save succeeded and few saves remain | `messageId` in the success response | `quota_low`: "Only {count} saves remain today." |

- Message text is English, up to 200 characters, with no addresses (the check of 032 section 31.3). The payment screen address is sent only in `payment.url`, and AIC shows it only on the person's screen.
- AiAkiv's limit messages report the same facts at the same times as the current memory tools' responses (the `quota` field).

## 6. Build order

1. Core: link settings the person chooses (section 4). Sections in 032 and link-tools.md, tests (screen and storage of marked fields, rejecting the AI with `person_option`, `person_option_stale`, inserting when sending, not part of the fingerprint), and a `check:link` item.
2. AIC plugin `aic.process-log` (section 3). Plugin tests and screen checks.
3. The four tools and message table of the AiAkiv server (section 5). Done in the AiAkiv repository.
4. Check AiAkiv with `check:link`, and do the stage F hands-on experiment (keep three notes from one real work, hide one in AiAkiv and get the report through observe, choose and change the project).

Steps 1 and 2 do not wait for each other. Step 3 starts after the mark form of step 1 is set.

## 7. What is not decided

Editing AiAkiv records, the daily limit and the address name (`/aic`) were decided in the AiAkiv server implementation (2026-11-18) and reflected in section 5.

- The need for consent several times to switch between the process log instance and the AiAkiv link instance (section 1) was solved in a core with the cursor on, where the AI switches without consent (032 section 33 item 11, 2026-11-25). It remains in a core with the cursor off.
- Whether the AI decides the AiAkiv tags and entities attached to records (`options.tags`), or the server does.
