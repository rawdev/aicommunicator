# Tree manual

This is the full manual for the Tree (`aic.tree`) screen. Both people and the AI read it. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

This screen splits nodes that have only a name into a tree. You write a topic at the root on top and split it into branches below. A node holds nothing but its name. Thoughts you want to add to a node, such as explanations, reasons, things to do or questions, go on it as stickers.

The text of a sticker is a memo in the AIC memo box. A sticker only marks "this memo is on this node" and has no text of its own. This means two things.

- When you write new text and add it to a node, that text also becomes a new memo in the memo box.
- When you pick memos already in the memo box and add them to nodes, you can sort them into branches without copying them. The same memo can go on several nodes.

There is no task status, due date or question card. If you need those, Task Tree (`aic.plan`) fits better. Use Tree when you only want to split thoughts into branches.

## How the screen looks

- The tree uses most of the screen. Each node row has a collapse toggle, a drag handle (⠿) and the name. Tool buttons and the node number (like `n3`) show when you point at the row.
- Stickers show as green notes under their node row. The memo number of a sticker also shows when you point at it. A node with more than 10 stickers starts with its stickers hidden, and "N memos" next to it shows them.
- A row of icons floats at the top right. From the left, they are [Collapse all memos], [Expand all nodes], [Collapse all nodes], [Record what you unfold and fold], [Playback], [Save as a file] and [Changes and notices]. Point at an icon to see its name. When the AI changed something that is not confirmed yet, a question mark icon also shows, and its text explains the marks.
- The side panel has the list of changes and "Stickers on removed nodes", which gathers stickers whose node was removed. The side panel starts hidden, and [Changes and notices] opens and closes it. When something new needs your attention (stickers on removed nodes, conflicts, notices), the side panel opens by itself. If you close it, the icon keeps showing the count. When the AI makes a new change while the panel is hidden, a dot shows on the icon, and it goes away when you open the panel.
- When you select nodes or stickers, a small box for telling the AI shows at the top of the screen, left of the icon row. It stays at the top while you scroll. It goes away when nothing is selected.
- In a narrow window, the side panel moves below the tree. The indent and rows of the tree stay the same.

## Working with nodes

| What | What you do | What the AI does |
| --- | --- | --- |
| Make the root | In an empty work, press [Add root] and write the topic | Sends `node.add` without `parent`. There is only one root |
| Add a node below | Press [+ Node] on a node row, write the name, then press Enter or [Save] | Gives `parent` and `title` to `node.add`. To add under a node made in the same request, use the `$name` given with `as` as `parent` |
| Rename | Press [Rename] among the row's tools (point at the row to see them), double-click the name, or press F2 while the name or a button of the row has focus. An input opens. Change the name, then press Enter or [Save]. The root can be renamed the same way | Gives `node` and the new `title` to `node.update`. The id stays the same |
| Move under another node | Drag ⠿ and drop it on the middle of another node | Gives `node` and the new `parent` to `node.move` |
| Change the order of siblings | Drag ⠿ and drop it on the top or bottom edge of another node, or press [↑] or [↓] | Gives the same `parent` and `after` (id of the previous sibling, `null` for the front) to `node.move` |
| Move out one level | Press [←] to move the node right after its parent | Gives the grandparent as `parent` and the parent as `after` to `node.move` |
| Remove a node | Press [×]. The button changes, and you press it once more to remove | Asks the person first, then sends `node.remove` |
| Select and tell the AI | Click a node row or its name to select the node. With the keyboard, press Enter on the name. Ctrl+click (Cmd+click on a Mac) or Shift+click selects more than one, and you can select stickers together with nodes (see "Working with stickers"). A box shows at the top of the screen right away. Write what you want, then press Enter or [Send]. Click the same row again or press Esc to clear the selection. Clicking the name no longer renames the node. The box does not show while you write a name or memo, while you drag, or in the read only view | Reads the selected nodes and stickers and the words with `read_selection` |
| Collapse the nodes below | Press the collapse toggle in front of the node. A collapsed node shows how many stickers are on the nodes below | This only changes the screen, so the AI has nothing to do |
| Record and play | Press [Record what you unfold and fold], unfold and fold, and press it again. Tell the AI to make it play smoothly, then use [Play] and [Save the moving SVG] in [Playback] | Reads the recording with `read_selection` and writes a playback sequence with `sequence.add` |

Removing a node also removes all the nodes under it. The root cannot be removed. Stickers that were on a removed node are not removed. They stay in "Stickers on removed nodes" (see "Stickers and removed nodes" below).

## Working with stickers

| What | What you do | What the AI does |
| --- | --- | --- |
| Write new text and add it | Press [+ Sticker] on a node row. A window asks which memo to add. Pick [Write a new memo], write the text, then press [Add] or Ctrl+Enter (Cmd+Enter on a Mac) | Sends `core.memo.add` (with a `$name` in `as`) and `sticker.add` (with that `$name` in `memo`) in one request |
| Add a memo from the memo box | Press [+ Sticker], pick [Pick from the memo box] in the window, then pick a memo from the list. It is added right away and no new memo is made. Memos already on that node are not in the list. Close the window with [Cancel] or Esc | Gives a memo id (like `memo3`) as `memo` in `sticker.add`. Several memos can be sorted in one request |
| Move to another node | Press [Move] on the sticker and pick the node to move it to | Gives `sticker` and the new `node` to `sticker.attach` |
| Remove | Press [Remove] on the sticker. The memo stays in the memo box | Asks the person first, then sends `sticker.remove` |
| Edit the memo text | Press [Edit] on the sticker to open an input inside it. Change the text, then press [Save] or Ctrl+Enter. The memo in the memo box changes too | Gives `memo` and the new `text` to `core.memo.update` |
| Select and tell the AI | Click a sticker to select it. It expands at the same time and gets the same blue look as a selected row. Click it again to clear the selection and collapse it. Ctrl+click (Cmd+click on a Mac) or Shift+click adds a sticker to the selection or removes it, together with nodes, without expanding it. Stickers in "Stickers on removed nodes" can be selected too. Then write in the box at the top and press Enter or [Send]. Esc clears the selection. Clicks on the buttons in a sticker, clicks while you edit its text, and a click right after you drag to select its text do not change the selection | Reads the selected stickers with `read_selection`: the memo id, the node each is on and its path. Reads the memo text with `read_memos` |
| Expand and collapse | A sticker is collapsed to its first three lines. Click it, or press Enter or Space, to select and expand it (see the row above). Press [Collapse] to collapse it without changing the selection. On the read only view, or when AIC cannot take a selection, clicking only expands and collapses. Only one sticker on the whole screen is expanded at a time | This only changes the screen, so the AI has nothing to do |
| Collapse all memos | Press [Collapse all memos] in the icon row at the top right. Stickers on every node are hidden, and only "N memos" stays next to each node. The same icon's name changes to [Expand all memos], which shows the stickers on every node, also on nodes with more than 10 stickers | This only changes the screen |
| Show or hide one node | Press "N memos" next to a node to show or hide only that node. A node with more than 10 stickers starts hidden. Pressing [Collapse all memos] or [Expand all memos] clears what you chose per node | This only changes the screen |

A node with more than 10 stickers starts with its stickers hidden, so a long list does not cover the tree. Which nodes you showed or hid with "N memos", and whether you pressed [Collapse all memos] or [Expand all memos], are not saved in the work, and the AI and other people do not see them. The screen remembers them in this browser, for this screen only, so they come back when you open the screen again. Another tree screen, another work and another browser keep their own choices. An older AIC that cannot keep them for the screen forgets them when the screen closes.

In the memo text input, Enter starts a new line. Save with Ctrl+Enter (Cmd+Enter on a Mac) or the [Save] or [Add] button. The node name input is one line, so Enter saves it.

While you edit, that sticker stays expanded, [Collapse] is hidden, and [Collapse all memos] does not hide it. This keeps you from losing what you were writing. If nothing changed, saving sends nothing. If you delete all the text and save, you are told that an empty memo cannot be made.

Marks in the memo text (`[text](id)`) and square brackets in the text appear in the input the same way as when you edit in the host memo box. A backslash is put before square brackets and backslashes in the text. If a mark points to something that does not exist, the save is rejected, the text you were writing stays, and the reason is shown.

## How to work together

1. The person says the topic they want to split. The AI writes the root name in the meaning it understood and splits it into branches below. Several nodes can be sent in one request, linked with `as` and `$name`.
2. You rename, drag and remove branches you do not need on the screen. The AI does not hold on to the shape it made first, and follows the shape you changed the next time it reads.
3. When you have a thought to add, add it as a sticker. You write one with [+ Sticker]. The AI asks the person whether it may add one, then makes the memo and adds it.
4. If many memos have piled up in the memo box, tell the AI "sort my memos into branches". The AI reads the memos, shows the person which node each one goes on, then adds them by memo id without making new memos.
5. When stickers make the tree long, press [Collapse all memos] to see only the branches, and press "N memos" only on the nodes you want to see. Nodes with more than 10 stickers already start hidden.

## Saving the tree as a picture

Press [Save as a file] in the icon row at the top right, then [Save as SVG] or [Save as PNG]. The PNG has its longest side at 2048 pixels. The picture shows the whole tree from the root, one node per row, indented under its parent. Collapsed nodes are drawn unfolded, because the file is read somewhere else. Stickers are not drawn, because their text is a memo in the memo box.

The SVG has no script, no foreignObject and no outside address, so you can pick it as a picture in the homepage (`aic.html-design`) and slide (`aic.html-slides`) screens. The icon shows only on the screen being edited and only when the host can save files.

## A tree that plays by itself

The tree can unfold, fold and move the view by itself, in an order you decide. You use it to put a tree that explains itself branch by branch into a slide. The moving picture is the same picture as [Save as a file]: one node per row, indented under its parent. When a branch unfolds, its nodes come out of their parent and the rows below move down. When it folds, they go back in and the rows below move up.

1. **You record.** Press [Record what you unfold and fold] in the icon row (the round icon). It turns red and "Recording" shows next to it. Unfold and fold nodes with the collapse toggles as usual, or with [Expand all nodes] and [Collapse all nodes]. Press the icon again to stop. The screen saves the recording with the time of each action.
2. **You choose where the picture looks.** The tree screen has no zoom, and scrolling is not recorded. While recording, each node row has [Focus here] among its tools (point at the row to see them), and [Show all] shows in the icon row. [Focus here] records that the picture moves to that node and the nodes shown under it. [Show all] records that it moves back to the whole tree shown at that moment. The screen itself does not move; only the saved picture does.
3. **The AI refines.** The finished recording is selected, so the box to tell the AI shows at the top of the screen. Write "make this play smoothly" and send it. The AI reads the recording and writes a playback sequence: it removes what you opened and closed again by mistake, sets how long each step takes and how long the picture rests, and moves the view to a branch together with unfolding it. You can also ask for a sequence in words alone, without recording.
4. **You check and fix.** Open [Playback] in the icon row. It lists the playback sequences and the recordings. Press a name to select it. [Play] shows the moving picture over the screen; [Play again] starts it over and [Close] or Esc closes it. A recording plays as it was recorded. For a selected playback sequence, each step has its length in seconds and [↑], [↓] and [×] (move up, move down, remove). The button under the steps switches between playing once and repeating. You can also tell the AI what to change.
5. **You save.** [Save the moving SVG] saves one SVG file without scripts, named after the root and the playback sequence. In HTML Slides, put it into a slide with [Insert file]; it starts over each time the slide shows. In any page, `<img src="...">` plays it.

| What | What you do | What the AI does |
| --- | --- | --- |
| Record | Press [Record what you unfold and fold], unfold and fold, use [Focus here] and [Show all], and press it again. The recording is saved and becomes the selection | Reads the recording with `read_selection` or `read_concept` |
| Make it play smoothly | With the recording selected, write words such as "make this play smoothly" in the box at the top and press Enter | Writes a playback sequence with `sequence.add` |
| Use a recording as it is | Select the recording in [Playback] and press [Make a playback sequence as it is] | Gives `recording` to `sequence.add` |
| Change the steps | Select a playback sequence in [Playback] and change the seconds, the order, or remove a step | Gives `steps`, `loop` or `hold` to `sequence.update` |
| Remove a recording or a playback sequence | Select it and press [×]. The button changes, and you press it once more to remove | Asks the person first, then `recording.remove` or `sequence.remove` |

What to know:

- A tree can hold several playback sequences (up to 30) and recordings (up to 20), each with a name. Ids look like `sq1` and `rec1`.
- A recording stays after the AI makes a sequence from it. Remove it when you no longer need it.
- [Focus here] and [Show all] are written in the recording as a box (a fixed area). The AI usually replaces a box with the node it covers, so the view keeps fitting the branch when the tree changes later.
- The moving picture is 1280 by 720 pixels unless the AI sets `width` and `height`. It is drawn on a white background. Check [Transparent background] next to [Save the moving SVG] to save it without the background. It is off when the screen opens, and stays as you set it while the screen is open.
- By default it plays once and stays on the last picture. A program that cannot play it, such as a printed page or a PNG picture, shows the last picture.
- A collapsed node shows a small "+N" (the number of nodes under it) next to its box in the moving picture.
- When a node is removed later, the steps that point to it are skipped, and the step list and the text the AI reads say so. The rest still plays.
- Folding is a set of node ids. Folding the root hides everything under it. Folding a node with nothing under it does nothing.
- In a recording and in a box target, positions are in the units of the saved tree picture: the top-left corner of the root row is at 24, 24, and x grows to the right and y downward.
- Stickers are not drawn in the moving picture, the same as in the still picture.
- [Save the moving SVG] shows only when the AIC version can save a view of the picture. On an older version it is not shown, because an older version would save the still picture instead.

The text the AI reads lists them like this.

```text
Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)
- (sq1) Installer first: 4 steps, 3.9 s, plays once, 1280x720 pixels
  start: folded n2 (Installer), n4 (Announce); view all
  1. 0-1s wait 1 s
  2. 1-1.9s view branch n2 (Installer)
  3. 1-1.6s unfold n2 (Installer), together with the step before
  4. 1.9-3.9s wait 2 s

Recordings (what the person did on the screen; boxes are in layout units of the tree picture: the top-left corner of the root row is at 24, 24, x grows to the right and y downward, and each row is about 40 high)
- (rec1) Recording 1: 2 actions over 3 s
  start: folded n2 (Installer), n4 (Announce); view all
  at 0.8s unfold n2 (Installer)
  at 3s view box x 52, y 74, w 80.2, h 72 (whole nodes inside: n2 (Installer), n3 (Signature))
```

Write a playback sequence.

```json
[
  {
    "op": "sequence.add",
    "input": {
      "name": "Installer first",
      "start": { "folded": ["n2", "n4"], "view": "all" },
      "steps": [
        { "do": "wait", "seconds": 1 },
        { "do": "view", "target": { "node": "n2", "with": "branch" } },
        { "do": "unfold", "node": "n2", "together": true },
        { "do": "wait", "seconds": 2 }
      ]
    }
  }
]
```

Change only what changes. Fields you leave out stay as they are, and `steps` replaces the whole list.

```json
[{ "op": "sequence.update", "input": { "sequence": "sq1", "loop": true, "hold": 3 } }]
```

The AI reads the moving picture as a still image with `read_image` and `view: { "sequence": "sq1" }`. That shows the last picture, because a still image cannot play. Add `"transparent": true` for a transparent background; `view: { "transparent": true }` alone is the still picture of the whole tree without the white background.

### The shape of a playback sequence

This is the guide the AI follows. It is the same text for every screen that plays by itself.

```text
Playback sequence: a mind map or tree that plays by itself, as a list of steps that run one after another.

Shape:
{ "start": { "folded": [ids folded at the start], "view": target },
  "steps": [ step, ... ],
  "loop": false,
  "hold": 2 }
"loop": true plays again from the start after resting "hold" seconds on the last picture. Without it the picture plays once and stays on the last picture.

Steps:
- { "do": "unfold", "node": id } shows what is under that node. The new nodes come out of it and fade in, and the lines grow with them.
- { "do": "fold", "node": id } hides what is under that node. The nodes go back into it and fade out.
- { "do": "view", "target": target } moves the view.
- { "do": "wait", "seconds": n } keeps the picture still.
Unfold, fold and view also take "seconds" (default 0.6 for unfold and fold, 0.9 for view), "ease" ("linear", "ease-in", "ease-out" or "ease-in-out", the default) and "together": true, which starts the step at the same time as the step before it instead of after it ends. Unfold and fold steps that start together move as one change, with the ease of the first and the longest of their lengths. Only one view step may run in such a group.

Targets:
- "all": everything shown at that moment.
- { "node": id, "with": "node" }: that node alone.
- { "node": id, "with": "branch" }: that node and everything shown under it. "branch" is the default.
- { "box": { "x": n, "y": n, "w": n, "h": n } }: a fixed area in layout units, as a recording writes it.
A node target and "all" keep fitting the view when later steps unfold or fold. A box stays where it is.

Limits: at most 200 steps, 600 seconds in all (with "hold"), and 0.05 to 60 seconds for each step. Unknown fields are refused. A step whose node no longer exists is skipped and reported, not refused.

When you turn a person's recording into a sequence:
- Remove what the person opened and closed again right away, and view moves they undid. Keep what they meant to show, in their order.
- Move the view to a node before you unfold it, or give the unfold "together": true right after the view step so the two move as one.
- Replace box targets with node targets wherever a node or a branch covers the same area. A node target still fits after the work changes.
- The more new text a step shows, the longer the wait after it: about one second for every three or four new nodes, so people can read them.
- Most steps take 0.4 to 1.2 seconds. Keep waits between 0.5 and 3 seconds.
- End on the picture that should stay. A printed copy or a still picture shows the last state.
```

## Telling the AI about selected nodes and stickers

Selecting is the quickest way to say "this part". Click a node row or its name to select a node, and click a sticker to select it. Ctrl+click or Shift+click selects more than one, and nodes and stickers can be mixed. The AI reads the nodes you selected, their path from the root, the nodes under them and the stickers on them. For a selected sticker, the AI reads its memo id, the node it is on and that node's path, and reads the memo text with `read_memos`. A sticker left on a removed node is described as not on a node. If a selected node was collapsed, the AI knows you spoke without seeing the nodes under it. Even before you press [Send], the AI can read what you selected with `read_selection`.

When the AI exports the selection to another screen with `export_data`, a selected sticker stands for the node it is on: that node is exported with everything under it, and the sticker goes with it as a memo id.

## Ask the person first

- Adding and removing stickers. Stickers are never added or removed automatically. Even when the AI has decided which memo goes on which node, it shows the person before adding.
- Removing a node, because the nodes under it are removed too.
- Whether to remove the stickers left on a removed node, or move them to another node.

## Stickers and removed nodes

When a node is removed, the stickers that were on it stay and point to the removed node, so that memos are not lost. These stickers gather in "Stickers on removed nodes" in the side panel. If the side panel is hidden, the [Changes and notices] icon shows their count. Use [Move] to put a sticker you still need on another node, and [Remove] to remove one you do not. The AI sees these stickers in the text of `read_concept`, asks the person, and sends `sticker.attach` or `sticker.remove`.

If you try to delete a memo that is on a sticker in the memo box, the core tells you it is on a sticker. When a memo is deleted, stickers that pointed to it no longer show on the screen.

## What the AI reads

`read_concept` returns the tree as an indented list. The root looks like `Root (n1) name`, other nodes look like `- (n3) name`, and stickers under a node look like `Sticker (st2): memo memo5`. Stickers that point to a removed node are listed apart under "Stickers left on removed nodes". The core puts the memo text in the memo section of the same response. When there are too many memos and only the count is shown, read them with `read_memos`.

To read only one branch of a large tree, give a node id as the scope of `read_concept`. It reads that node and everything under it, the names of the nodes above it up to the root, and the stickers on them.

The AI reads this screen as text with `read_concept` by default. The picture is always one node per row, indented under its parent, so the text shows the same structure for much less input, and only the text has the ids the AI needs for its next operation. The AI uses `read_image` only to check how a saved picture looks: before you put it in a slide, when node names are long and may wrap, or when you ask how it looks. `read_image` always draws the whole tree. The tree has no `read_content`, because it holds no files or pictures that text would leave out.

The result summary of `apply_operation` and `read_changes` show the ids of new nodes and stickers (for example `Node added (n4, under n1): Installer`). Use that id as it is in the next operation.

## Operations at a glance

| Operation | Input | What it does |
| --- | --- | --- |
| `node.add` | `parent` (left out for the root), `after`, `title` | Makes a node |
| `node.update` | `node`, `title` | Changes the name |
| `node.move` | `node`, `parent`, `after` | Moves under another parent or within the same parent |
| `node.remove` | `node` | Removes a node and everything under it. Stickers stay |
| `sticker.add` | `memo` (memo id or a `$name` in the same request), `node` | Adds a sticker |
| `sticker.attach` | `sticker`, `node` | Moves a sticker to another node |
| `sticker.remove` | `sticker` | Removes a sticker. The memo stays |
| `sequence.add` | `name`, `start`, `steps`, `loop`, `hold`, `width`, `height`, or `recording` instead of `start` and `steps` | Writes a playback sequence. A step whose node does not exist is skipped and reported |
| `sequence.update` | `sequence` and the fields that change | Changes a playback sequence |
| `sequence.remove` | `sequence` | Removes a playback sequence. Files saved from it stay |
| `recording.add` | `name`, `start`, `events` | Saves what the person recorded. The screen sends this |
| `recording.remove` | `recording` | Removes a recording. Ask the person first |

Memos are made with the core operation `core.memo.add`. To change part of a memo, use `core.memo.edit` with the exact text. Use `core.memo.update` only to rewrite the whole memo.

Here is an example that makes a new memo and adds it.

```json
[
  { "op": "core.memo.add", "as": "$m", "input": { "text": "We do not know yet if the installer needs a signature" } },
  { "op": "sticker.add", "input": { "memo": "$m", "node": "n2" } }
]
```

Here is an example that sorts several memos from the memo box.

```json
[
  { "op": "sticker.add", "input": { "memo": "memo3", "node": "n2" } },
  { "op": "sticker.add", "input": { "memo": "memo7", "node": "n4" } }
]
```

## Common problems

- **Tried to make a second root.** There is only one root. Add a new topic as a node under the root, or rename the root.
- **Tried to write an explanation in a node.** A node has only a name. Add the explanation as a sticker.
- **Added the same memo to the same node twice.** It is rejected. It can go on other nodes.
- **Made a new memo with text that is already in the memo box.** The memo box then has the same text twice. For a memo that already exists, give its id as `memo` in `sticker.add`.
- **Tried to add a memo that does not exist or was deleted.** The core rejects it, and the other operations in the same request are not saved either. Check the memo id again with `read_memos`.
- **Put something that is not a memo id in `memo`.** Only a memo id like `memo3` or a `$name` given to `core.memo.add` in the same request is accepted.
- **The node for the sticker did not exist.** The whole request is rejected, so the memo you meant to make with `core.memo.add` in the same request is not made either. A memo is never left behind alone.
- **Stickers seem to be gone after removing a node.** They are not gone. Open the side panel with [Changes and notices], and they are in "Stickers on removed nodes".
- **Too many stickers to see the tree.** Press [Collapse all memos]. A node with more than 10 stickers already starts hidden.
- **Clicking a name selects the node instead of renaming it.** Press [Rename] among the row's tools, double-click the name, or press F2.
- **The stickers of a node are not shown.** The node has more than 10 stickers, or you hid them. Press "N memos" next to the node.
- **Pressing Enter in the memo text does not save.** Enter in the memo text starts a new line. Press Ctrl+Enter (Cmd+Enter on a Mac) or [Save].
- **There are no buttons in the view tab on the right.** The view tab is read only. Make changes on the main screen.
- **A recording is not yet a smooth picture.** It plays what you did, with your pauses cut to at most 3 seconds. Ask the AI to refine it, or fix the steps yourself.
- **The picture did not move when I pressed [Focus here].** The tree screen does not zoom. [Focus here] only writes the view into the recording. Press [Play] to see it.
- **A step that names a node that does not exist is skipped, not rejected.** The summary of the operation lists the skipped steps. Check the ids if a step you wrote is skipped.
- **Only one step of a group that starts together may move the view.** Put the unfold after the view step with `"together": true`.
- **There is no [Save the moving SVG].** The AIC version does not save a view of the picture yet. [Play] still works.

## Samples

The samples listed in `samples` in the manifest are records of real work on this screen. You read them with [예제 읽기] (Read sample) in the plugin window, and the AI reads them by giving `sample` to `read_plugin_manual`.
