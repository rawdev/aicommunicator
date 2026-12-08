# Tree plugin

> English translation of [the Korean original](../../ko/plugins/tree.md). The Korean file is the source.

`packages/plugin-tree` (aic.tree 0.1.0). A screen that splits nodes that have only a name into a tree and puts stickers on nodes.

## 1. Starting point

rawdev's request (2026-11-14): "Besides plan, add one more plugin, tree. Its features are the current plan without details, to-dos and questions, and when you add a sticker to a tree node, a memo is added automatically."

We copied the task tree (`aic.plan`, [task-tree.md](task-tree.md) section 9) and cut it down. What was removed from plan is as follows.

| Part of plan | Shape in plan | tree |
| --- | --- | --- |
| Details | A branch's aim, conditions and method (`aim`, `conditions`, `method`), dependencies (`dep`), result (`result`), targets on other screens (`link`) | All removed |
| To-dos | A branch's status (`status`: to do, in progress, done) and the "in progress" collection | Removed |
| Questions | Questions (`question`), options (`option`), answers, delegating, asking again | Removed |

## 2. What rawdev decided

- A node holds only a name. It keeps no links (targets on other screens) and no dependencies. Descriptions are written as sticker memos (rawdev 2026-11-14, as recommended).
- A sticker is always attached only as a new memo. A memo already in the memo box is not attached as a tree sticker (rawdev 2026-11-14, as recommended). This was changed on the same day to the item below.
- A memo in the memo box can also be attached to a node by its id (`memo3`). The behavior of creating a new memo at the same time stays (rawdev 2026-11-14). The novel AI tried to sort the 498 memos of the novel work (doc-2) into a tree, but got stuck because the rule that accepts only new memos forced it to make duplicate memos. 999 section 2.1 only says "the body of a sticker is a memo, and the sticker holds no content", so attaching an existing memo still follows the rule.
- The ids of new nodes and new stickers go into the change summary (rawdev 2026-11-14). With only `노드 더함(n10 아래): 이름` (node added (under n10): name), the AI could not point to that node after reading read_changes.

## 3. Why the core contract was not changed

Plugin logic cannot create core records (the engine rejects core id changes from a plugin, 029 section 4 item 4). Instead, one request can mix `core.memo.add` with plugin operations, and both are saved together or rejected together. The "+ Sticker" of the story screen already does this. So "a memo is created automatically when a sticker is attached" is done with the following single request.

```json
[
  { "op": "core.memo.add", "as": "$m", "input": { "text": "설치 파일은 서명이 필요한지 아직 모른다" } },
  { "op": "sticker.add", "input": { "memo": "$m", "node": "n2" } }
]
```

A memo in the memo box is attached by id. Several `sticker.add` in one request sort several memos at once.

```json
[
  { "op": "sticker.add", "input": { "memo": "memo3", "node": "n2" } },
  { "op": "sticker.add", "input": { "memo": "memo7", "node": "n4" } }
]
```

- The `memo` of `sticker.add` takes a memo id (the form `memo` plus a number) or a temporary name of this request (`$name`). A temporary name not in the request, a name that points to a record of this tree, and an id not in memo form such as a node id are rejected. There is no separate operation because the sticker record has the same shape and meaning whether the memo is new or existing.
- The same memo can be attached to different nodes, but not twice to the same node (also within the same request).
- The core checks that the memo is in this work and not deleted. The plugin does not receive core records, but when a reference in a changed plugin record is a core id, the core checks whether that record exists in the candidate state of this work, and if not it rejects the whole request with `TARGET_NOT_FOUND` (checkState in engine.ts, 029 section 4 item 5). A missing memo, a deleted memo and a memo deleted in the same request are all caught here. So the core contract was not changed.
- After ids are fixed, `validate` checks that a sticker's memo is in the form `memo` plus a number. If a temporary name pointed to something that is not a memo, it is caught here.
- The summary holds the temporary name of a new record, and the core replaces it with the real id when saving. Examples: `노드 더함(n12, n10 아래): 이름` (node added (n12, under n10): name), `스티커 붙임(st5): (n3) 서명 에 메모 memo3` (sticker attached (st5): memo memo3 on (n3) signing).
- The core recognizes a plugin record that points to a memo as a sticker. So the sticker count in the memo box and "warn first when trying to delete a memo that has stickers" work for tree as is.

## 4. Fitting 999 section 2.1

- The body of a sticker is the core memo. A sticker record is only `{ memo, node }` and holds no text. The screen asks the memo box (`readMemos`) and draws the text.
- Stickers are never attached or detached automatically. Even when a node is deleted, the stickers on it stay as soft references pointing to the deleted node. The screen shows them in the side panel "Stickers of deleted nodes", and AI reading shows them under "stickers left on deleted nodes". They are moved to another node with `sticker.attach` or detached with `sticker.remove`.
- Detaching a sticker leaves the memo in the memo box.
- Stickers of deleted memos are not drawn on the screen.
- The AI asks the person before attaching or detaching stickers (written in the guidance). What a person attaches on the screen is the person's own judgment.

## 5. Records and operations

| record | id prefix | Content |
| --- | --- | --- |
| node | `n` | `parent` (null for the root), `order`, `title` |
| sticker | `st` | `memo`, `node` |

There is one root. The operations are `node.add`, `node.update` (name), `node.move`, `node.remove` (deletes the nodes below too and leaves the stickers), `sticker.add`, `sticker.attach` and `sticker.remove`. The scope of a narrowed read is a node id, and it reads that node and everything below it, the names of the nodes above it up to the root, and the stickers attached there.

## 6. Screen

From the task tree screen, the goal field, the status list, the details and the question cards were removed. A node row has collapse, drag to move, the name (click to rename), `+ Node`, `+ Sticker`, ↑, ↓, ←, and delete (click twice). `+ Sticker` either takes text and sends the two operations above as one request, or lets the person pick a memo from the memo box list and attaches that memo. The list does not show memos already attached to that node. Clicking `+ Sticker` first opens a window to choose between "Write a new memo" and "Pick a memo from the memo box", and only the field for the chosen one opens (rawdev 2026-11-22). When the two methods were in one panel together, the memo box list at the bottom was easy to miss, so people made a new memo again for text that already existed. The window closes with Cancel or Esc and creates nothing. Stickers show as green notes below the node row (yellow until rawdev 2026-12-08, green is easier on the eyes), with `Move` and `Detach`. Like the host memo box, a sticker is collapsed so only the first three lines of text show, and it expands on click, Enter or Space (rawdev 2026-11-14). Only one is expanded at a time on the whole screen, so expanding another sticker collapses the previous one. An expanded sticker collapses on another click or with `Collapse`. Clicking a button inside it, or dragging to select text, does not collapse or expand it.

A node with stickers always shows `N memos` beside it, whether or not it is collapsed (rawdev 2026-11-14, "always show the mark beside the node"). `Collapse all memos` above the tree panel hides the sticker lists of all nodes and leaves only `N memos` for each node (rawdev 2026-11-14). When hundreds of memos are attached to nodes, the tree gets long with stickers and the branches of the nodes cannot be seen. Expanded stickers collapse too, and the button changes to `Expand all memos`. Clicking `N memos` flips only that node from its current state. While hidden, clicking shows only that node's stickers, and while shown, clicking hides only that node's stickers. Clicking again restores it. Clicking `Collapse all memos` or `Expand all memos` clears the per-node changes. Stickers of deleted nodes stay visible in the side panel. This state is a screen-side display, so it is not kept in history, and it stays when the screen is redrawn.

Each sticker has `Edit`. Clicking it opens a text input inside that sticker, and `Save` sends `core.memo.update` (memo, text) on the same drawn basis as other operations (rawdev 2026-11-14, "let's just edit it in tree"). At first we decided to open the host memo box in edit mode (openMemo), but it seemed that going back and forth between screens would keep causing problems, so it was changed this way on the same day. The text in the input has the same form as editing in the host memo box: a mark is `[text](id)`, a mark for a deleted target is `[text](id, deleted kind)`, and brackets and backslashes in the text get a backslash in front. If nothing changed, nothing is sent. If it is rejected (for example a mark pointing to a missing target), the text being edited stays as is and the reason is shown. While editing, the sticker stays expanded, `Collapse` is hidden, and `Collapse all memos` does not hide that sticker either, so the text is not lost. `Edit` can be clicked on a collapsed sticker too, and that click does not count as collapsing or expanding. In a read-only view (`capabilities().edit` is false) it is hidden.

The screen is kept as simple as possible (rawdev 2026-11-24, the same direction as 032 section 34, which cut down the core screen). No feature was removed; only how things show changed. The "Tree" title and the row of text buttons above the tree were removed, and there is now a floating row of icons at the top right (collapse all memos, expand all nodes, collapse all nodes, change history and notices). Their names are in title and aria-label. The right panel (change history, stickers of deleted nodes, what the AI deleted, conflicts, notices) starts hidden and opens and closes with that icon. But what must be seen at a glance is not hidden (rawdev 2026-11-24, "keep it simple, but information that must be seen at a glance must be shown"). When something new that the person must deal with appears (stickers of deleted nodes, conflicts outside nodes, notices), the panel opens by itself. If the person closes it, it stays closed until that count grows, and the count is shown on the icon. If such things already exist when the screen first opens, it starts open. If a new AI change arrives while the panel is hidden, a dot is put on the icon, and it is cleared when the panel opens. Conflict marks and AI change marks on nodes still show inside the tree as before. The hidden panel is still drawn and only hidden with hidden. The explanation of the mark for AI changes that are not yet confirmed moved into the tooltip of the question mark icon. Node numbers and the memo numbers of stickers are only used when talking to the AI, so they show only on mouse hover, while the deleted node mark always shows. The border box around the tree was removed. This state is a screen-side display, so it is not saved.

In the host's view tab (the right panel, around 500px), the tree shows in the same shape as on the main screen (rawdev 2026-11-14). Even when narrow, the indentation and row shape do not change, and only the change history moves below the tree. Tools move to a line below the name only on narrow screens without a mouse, and indentation shrinks only at 420px or less. Even in read-only mode, the space for the drag handle stays empty so names and stickers line up in the same place. In the view tab the host writes "view only" in the header, so the screen does not repeat its own read-only notice. A collapsed node shows the number of stickers attached below it.

## 7. Tests

- `src/logic.test.ts`: one root, nodes with only a name, no plan operations, new node ids in the summary (also in read_changes), renaming and moving, a new memo and sticker created in one request, attaching several existing memos in one request (no memo duplicates, the same memo on different nodes, twice on the same node is rejected), the core rejecting missing and deleted memos with nothing in the request saved, rejecting ids not in memo form, no memo created when the target node does not exist, stickers remaining after a node is deleted, the warning when deleting a memo that has stickers, narrowed reads.
- `src/screen.test.ts`: notice of the drawn basis, the first expansion and sticker counts on collapsed nodes, a memo and sticker created with `+ Sticker`, rejecting empty text, picking and attaching a memo from the memo box, detaching, moving stickers of deleted nodes, not drawing stickers of deleted memos.
- We also ran it once with the real core (main.ts) and headless Edge (2026-11-14). Text attached with a node's `+ Sticker` appeared in the memo box as a new memo (1 sticker).

## 8. Manual and samples

Following rawdev's decision to give plugin descriptions two levels (037, 999 section 4, 2026-11-18), a detailed manual and samples are included. aiGuide now goes to the AI only in works that use the tree, so we checked for sentences that assume other plugins and found nothing to fix.

- `docs/manual.md` (manifest `manual`): what the screen looks like, a table for handling nodes and stickers (what a person does and the AI's operations side by side), the order of working together, things to ask the person first, stickers of deleted nodes, the actual form of the text the AI reads, an operation table with examples, and common sticking points.
- `samples/book-club.json`: the AI splits a topic the person gave into nodes, the person renames, reorders, adds and deletes nodes, uses `+ Sticker` and edits the memo inside a sticker, and the AI attaches memos and stickers in one request.
- `samples/sort-memos.json`: the AI makes branches for seven memos the person wrote in the memo box and attaches them by memo id (no duplicates, one memo on two nodes). When the person deletes a node, the AI merges and reads the person's change with an empty request, then detaches and moves the remaining stickers as the person says.

The two samples were not written by hand. They are exports with `aic export-sample` of work done for real on a core started with temporary data (port 4481), where the AI used MCP and the person used the host API that the screen uses. They passed the `aic plugin pack` check, and we saw them read through [Manual] and [Read sample] in the host plugin window and through MCP `read_plugin_manual`.

## 9. Moving data (2026-12-06, core exchange step 2)

The tree gives a tree and takes a tree or a list, the same way as the mind map (`mindmap.md` section 12) but without colors, sides and links. The import calls `node.add`, `node.update`, `node.move`, `node.remove` and `sticker.add` one after another, as a plan does.

- **What it gives.** A tree from the root, or from the picked nodes (`records` or a sent selection), with `title` and `stickers` (memo ids, only when there are some). `notIncluded` lists playback sequences, recordings and stickers left on removed nodes, each only when there are some.
- **What it takes.** A tree with `title` (required) and `stickers`, or a list with `title`. Places: `append` (under the root), `under` (under the node in `at`) and `replace` (tree only: removes every node under the root and keeps the root and its name). An empty tree takes a tree with one root and makes it the root. Stickers are attached only with `options.keepStickers`.
- **Importing again** from the same screen renames the nodes made before instead of adding new ones; with `replace` they move to where the data puts them.
- **Speed.** As in the mind map, `childrenOf` now makes each sort key once and skips the sort when the siblings are already in order, and the import's state (`stepper`) carries the tables `TYPED` (records of each type) and `KIDS` (children of each parent in sibling order), updated with every change, so `all` and `childrenOf` do not scan every record. States from the core have no tables and are scanned as before. A list of 1000 items under the root took about 3.8 s in the runner and now takes about 0.2 s alone; 1000 more items into a tree that already has 1000 nodes take about 0.4 s (2.6 s before). The changes are the same as before.
- **Checks.** `src/exchange.test.ts` (9 tests): the declaration; export and its scopes; the order of a sibling moved to the front; an import into an empty tree and importing again; `under` and `replace`; a mind map tree and a list from other screens; refusals and stickers; 1000 items within the runner's default limits, then `validate`, and 1000 more into the tree with 1000 nodes (it fails without the tables); the import's changes against the same operations sent one at a time to `plan`, which scans (a tree with a memo given twice, and `replace` with moved nodes).

## 10. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of the tree with `show_on_screen`, the screen paints their rows in the AI highlight color (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`.

- **What it paints.** A node paints its row; a sticker paints the row of the node it is on. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick is not touched.
- **Bringing it into view.** Folded rows above the place are opened, and the screen scrolls once to the topmost painted row. The tree is a list of rows with no scale, so `zoom` is not used. The table in section 7 of the draft says the tree zooms too, but the tree screen has no scale, so it only scrolls.
- **When it clears.** It clears when the person clicks anywhere on the screen outside the painted rows. Clicking inside a painted row keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it. When the person clears it with a click, the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Clicking the fold button of another row is a click elsewhere too, so it clears.
- **Records the screen does not know yet.** A node the screen has not read yet is opened and scrolled to after the screen reads the next change. Opened rows are not recorded, as with `focus`.
- **Checks.** One test in `src/screen.test.ts`: opening folded rows and painting; scrolling only once; the row of the node a sticker is on; the person's pick staying the same; ignoring the same id; clicking elsewhere versus inside a painted row; `show-clear`; a node not known yet.
