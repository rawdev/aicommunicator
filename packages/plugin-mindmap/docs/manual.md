# Mind Map manual

This is the detailed manual that you and the AI read together. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

It puts a topic in the center and spreads branches to both sides, so you see a whole line of thinking as one picture. It suits spreading ideas wide, seeing how branches relate, and pointing at one place in the picture while you talk with the AI.

For a long list where order matters, or for sorting hundreds of memos into groups, the Tree plugin (aic.tree) fits better. The strength of a mind map is that you see it on one page, so the picture gets small when there are very many nodes.

## Parts of the picture

- **Center topic**: There is only one in a picture. You cannot delete or move it. You can only rename it.
- **Node**: Each idea split out under the center topic. It has only a short name. Its id looks like `n1`, `n2`, and stays the same when you rename or move the node.
- **Side**: A branch directly under the center sits on the left or the right. The nodes below it follow the side of the branch above.
- **Color**: One of red, orange, yellow, green, teal, blue, purple, gray. A node without a color follows the color of the branch above it. The branches directly under the center get different colors by their order even when you give them none.
- **Connecting line**: A dashed line that joins two nodes that are not parent and child. You can give it a short name that says what the relation is. Its id looks like `ln1`, and two nodes can have only one connecting line between them.
- **Sticker**: A thought added to a node. The text is in a memo in the memo box, and the sticker shows that memo on the node. Its id looks like `st1`. The picture shows only the number of memos at the top right of the node, and the text appears in the side panel when you select the node.

The position of a node is not saved. The screen places nodes by which node they are under, their order among siblings, and their side. So you cannot drop a node anywhere you like. What you change by dragging is the parent, the order, and the side.

## What the screen can do

The picture takes almost the whole screen. There is one row of icons at the top (Fit to screen, Zoom in, Zoom out, Fold all, Unfold all, How to use, the Record button (a red dot in a white circle), and at the right end Save as a file and the side panel). When you select a node or a connecting line, its name and tool icons appear at the top left of the picture. Hover over an icon to see its name. The words in [ ] in the table below are those names. When something is selected, a box to tell the AI about it also appears just above them. The side panel, which holds the stickers, "Playback" and "Point and tell", starts hidden. It opens with the side panel icon at the top right or with [Show stickers] and [Tell the AI] in the tools. It opens over the picture, so the size of the picture does not change. When a conflict appears, the side panel opens by itself. While the side panel is closed, if it holds conflicts or stickers on deleted nodes, a button with their number shows in the top row.

| Feature | What you do | What the AI does |
| --- | --- | --- |
| Write the center topic | Click [Write the center topic] on the empty screen, type a name and press Enter | Sends `node.add` without `parent` |
| Select | Click a node or a connecting line. Hold Ctrl or Shift and click to select more than one. Click empty space or press Esc to clear | The AI does not select. It gives ids in operations |
| Add a node below | Select a node and press Tab, or use [+ Node below] in the tools | Gives `parent` to `node.add` |
| Add a sibling node | Select a node and press Enter, or use [+ Sibling node] | Gives the same `parent` and `after` to `node.add` |
| Rename | Double-click a node or press F2, or use [Rename] | Gives `title` to `node.update` |
| Change the color | Select a node and click a color box under the tools. [No color] returns it to the color of the branch above. You can select several nodes and change them at once | Gives `color` to `node.update`. `null` removes the color |
| Move under another node | Drag a node onto another node | Gives `parent` to `node.move` |
| Change the order | Drag a node above or below a sibling | Gives `after` to `node.move`. `null` for the front |
| Move to the other side | Select a branch directly under the center and use [Move to the left] or [Move to the right], or drag it to empty space on the other side of the center | Gives only `side` to `node.move`. The order stays |
| Delete a node | Select it and press Delete, or use [Delete]. If it has nodes below or connecting lines, you must press once more | Asks the person first, then `node.remove` |
| Draw a connecting line | Select a node, click [Connect], click the node to connect to, then type a name or leave it empty and press Enter | Gives `from`, `to` and `label` to `link.add` |
| Rename or delete a connecting line | Click the connecting line and use [Rename] or [Delete]. Double-clicking also opens the name box | `link.update`, `link.remove` |
| Attach a sticker | Select a node, open the side panel with [Show stickers], click [+ Sticker] under "Stickers", write the text and click [Save]. Or choose a memo from the memo box in the list below it | Asks the person first. For new text, sends `core.memo.add` and `sticker.add` in one request. For an existing memo, gives the memo id to `sticker.add` |
| Edit sticker text | Click [Edit] on the sticker in the side panel | `core.memo.update` |
| Move or remove a sticker | Click [Move] on the sticker, then click the node to attach it to. [Remove] removes only the sticker and leaves the memo in the memo box | Asks the person first, then `sticker.attach`, `sticker.remove` |
| Fold and unfold | Click the small circle next to a node, or select the node and press Space. The circle of the center topic is below it, because it has branches on both sides. A folded place shows the number of nodes under it. The [Fold all] icon at the top folds everything, so only the center topic shows. When you unfold the center topic, its first branches show and the branches under them are still folded. The [Unfold all] icon is next to it | Nothing. Folding is a state of your screen only and is not saved |
| Change the view | Drag empty space to move, and use the wheel to zoom. The [Fit to screen], [Zoom in] and [Zoom out] icons are at the top | Nothing |
| Point and tell | Select nodes or connecting lines. A box to tell the AI appears at the top left of the picture, just above the name and tools of the selection. Write your words there and press Enter or click [Send]. The same box is under "Point and tell" in the side panel, where you send with [Send selection and words]. There is no menu for what the selection is for: say in your words whether it is a place to change or only a place to refer to | Reads it with `read_selection` |
| Select without sending | Click a node or a connecting line and do not send it. Say "this" in the chat window | It appears in `read_selection` under "화면에서 지금 고른 것(보내지 않음)" (what is selected on the screen now, not sent). Selecting alone does not wake the AI |
| Save as a file | Click the [Save as a file] icon at the top, then [Save as SVG], [Save as PNG] (longest side 2048 pixels, transparent background) or [Save as HTML] (one file that opens by itself in a browser, where anyone can zoom and fold branches) | Nothing. You save on the screen. The AI saves the same files with `save_output` (`format` "svg" or "html") |
| Record | Click the [Record what you unfold, fold and zoom] button at the top (a red dot in a white circle; while it records the dot is a red square). Unfold, fold, drag and zoom as usual, then click the button again. The recording is saved and becomes the selection, so the box to tell the AI appears at the top left | Reads the recording with `read_selection` or `read_concept` |
| Make it play smoothly | With the recording selected, write words such as "make this play smoothly" in the box at the top left and press Enter | Writes a playback sequence with `sequence.add` |
| Play | Select a recording or a playback sequence (in "Playback" in the side panel) and click [Play] in the tools. [Play again] starts it over and [Close] or Esc closes it. A recording plays as it was recorded | Nothing. The AI reads the steps as text |
| Use a recording as it is | Select the recording and click [Make a playback sequence as it is] | Gives `recording` to `sequence.add` |
| Change the steps | Select a playback sequence in "Playback" in the side panel. Each step has its length in seconds and the [Move step up], [Move step down] and [Remove step] icons. The button under the list switches between playing once and repeating | Gives `steps`, `loop` or `hold` to `sequence.update` |
| Save the moving picture | Select a playback sequence and click [Save the moving SVG]. Check [Transparent background] next to it first to save without the white background. The screen remembers the choice in this browser | Nothing. You save on the screen |
| Delete a recording or a playback sequence | Select it and click [Delete] | Asks the person first, then `recording.remove` or `sequence.remove` |

## The text the AI reads

`read_concept` shows the picture as an indented list.

```text
Center (n1) World of the new novel
- (n2) [right] Characters
  Sticker (st1): memo memo1
  - (n4) [red] Hero
  - (n5) Villain
- (n3) [left, green] Places
  - (n6) Harbor city

Connecting lines
- (ln1) (n5) Villain -> (n6) Harbor city: rules
```

- The id is in parentheses. The square brackets show only the side and a color that a person or the AI gave. Colors the screen assigns by order do not appear.
- A sticker line has only the memo id. The memo text is in the memo box part of the same response.
- When there are many nodes, give a node id in `scope` to narrow the read. You get that node and everything under it, the names of the nodes above it up to the center, and the connecting lines and stickers on them.
- `scope` also takes the id of a connecting line, and one list can mix both. You get its name and, for both end nodes, the name and the nodes above, without the nodes under them. A line that a node in the list already shows is not repeated. Other ids (stickers, playback sequences and recordings) are rejected. A link between records (`core.link.add`) can point to the same ids.
- Stickers left on deleted nodes appear separately at the end of the text.
- A full read ends with the playback sequences and the recordings, if there are any. A narrowed read leaves them out.

## Examples of operations

Create the center topic and branches in one request. Point to something created in the same request by the `$name` given with `as`.

```json
[
  { "op": "node.add", "as": "$center", "input": { "title": "World of the new novel" } },
  { "op": "node.add", "as": "$people", "input": { "parent": "$center", "title": "Characters", "side": "right" } },
  { "op": "node.add", "as": "$places", "input": { "parent": "$center", "title": "Places", "side": "left" } },
  { "op": "node.add", "as": "$villain", "input": { "parent": "$people", "title": "Villain" } },
  { "op": "node.add", "as": "$harbor", "input": { "parent": "$places", "title": "Harbor city" } },
  { "op": "link.add", "input": { "from": "$villain", "to": "$harbor", "label": "rules" } }
]
```

Write new text and attach it as a sticker. The memo and the sticker are saved together or rejected together.

```json
[
  { "op": "core.memo.add", "as": "$m", "input": { "text": "Why the villain came to rule the harbor is not decided yet" } },
  { "op": "sticker.add", "input": { "memo": "$m", "node": "n5" } }
]
```

Move a branch to the other side.

```json
[{ "op": "node.move", "input": { "node": "n2", "side": "left" } }]
```

## How to work together

1. You say a topic, and the AI writes it as the center topic and splits out the first few branches. It does not go deep at the start. It makes only the main branches.
2. You look at the picture, drag branches or rename them, then click a branch you want split further, write words such as "split this further" and send it.
3. The AI reads the place you pointed at with `read_selection` and changes what is under that branch. The description is the picture you see now, so it includes what you have just created or moved.
4. When two ideas on different branches are related, a connecting line joins them.
5. A long explanation, a reason, a task or a question that does not fit in a node is attached as a sticker.
6. When you want, you get the picture as a file with [Save as a file] at the top.

If you only select a node on the screen and say "this" or "the one I selected" in the chat window, the AI calls `read_selection` and reads what is selected now. To give the AI work right away, write your words in the box at the top left of the picture and press Enter.

## What the AI asks the person first

- It asks before it deletes a node the person made. Deleting a node also deletes the nodes under it and the connecting lines that touch them.
- It asks before it attaches or removes a sticker. Stickers are never attached or removed automatically.
- It does not change a side or a color the person chose without asking.
- When the person sends several selected nodes and it is not clear which one the words are about, it asks.

## Where people get stuck

- **A recording is not yet a smooth picture.** It plays what you did, with your pauses cut to at most 3 seconds. Ask the AI to refine it, or fix the steps yourself.
- **A step that names a node that does not exist is skipped, not rejected.** The summary of the operation lists the skipped steps. Check the ids if a step you wrote is skipped.
- **Only one step of a group that starts together may move the view.** Put the unfold after the view step with `"together": true`.

- **There is only one center topic.** Sending `node.add` without `parent` twice is rejected. If the topic changed, change its name with `node.update`.
- **Side is only for a branch directly under the center.** Giving `side` to a node below that is rejected.
- **Without a side, the branch goes to the side with fewer branches.** If both are equal, it goes to the right. Branches created by earlier operations in the same request are included.
- **`node.move` needs at least one of `parent`, `after` and `side`.** Without `parent`, the current parent is used. Within the same parent, `side` alone without `after` keeps the order, and `parent` alone without `after` or `side` moves the node to the end.
- **A node cannot be moved under a node that is below itself.**
- **`after` must be a sibling under the same parent.** The branches directly under the center share one order across left and right.
- **Two nodes can have only one connecting line between them.** The opposite direction is still the same two nodes. Use `link.update` to change the name.
- **A parent and its child are already joined.** Do not draw a connecting line between them.
- **A name can be up to 200 characters, and the name of a connecting line up to 100.** Line breaks and repeated spaces become one space. Attach long text as a sticker.
- **The same memo cannot be attached to the same node twice.** It can be attached to other nodes.
- **Stickers remain when a node is deleted.** A sticker that points to a deleted node shows under "Stickers on deleted nodes" in the side panel. Move it to another node or remove it.
- **A memo that has stickers is not deleted right away.** The core first reports the list of stickers. After the person confirms, the request must be sent again with that list for the memo to be deleted.
- **A node selected while folded means the person spoke without seeing the nodes under it.** The text of `read_selection` says "It was folded on the person's screen, so the nodes under it were not visible".
- **A connecting line can pass over other nodes.** A connecting line is a gentle curve that joins two nodes directly. If it overlaps, change the order or the side of a branch.

## A picture that plays by itself

The mind map can unfold, fold and move the view by itself, in an order you decide. You use it to put a mind map that explains itself step by step into a slide.

1. **You record.** Click the red dot button at the top and show what should happen: unfold this branch, zoom to that one, fold another. Click the button again to stop. The screen saves the recording with the time of each action.
2. **The AI refines.** The finished recording is selected, so write "make this play smoothly" in the box at the top left and send it. The AI reads the recording and writes a playback sequence: it removes what you opened and closed again by mistake, sets how long each step takes and how long the picture rests, and makes a zoom and an unfold move together. You can also ask for a sequence in words alone, without recording.
3. **You check and fix.** Click [Play] to see it. In "Playback" in the side panel you change the order of the steps, remove a step, change its length, and choose between playing once and repeating. You can also tell the AI what to change.
4. **You save.** [Save the moving SVG] saves one SVG file without scripts. In HTML Slides, put it into a slide with [Insert file]; it starts over each time the slide shows. In any page, `<img src="...">` plays it.

What to know:

- A mind map can hold several playback sequences (up to 30) and recordings (up to 20), each with a name. Ids look like `sq1` and `rec1`.
- A recording stays after the AI makes a sequence from it. Delete it when you no longer need it.
- The moving picture is 1280 by 720 pixels unless the AI sets `width` and `height`. It is drawn on a white background. With [Transparent background] checked, the file has no background and the slide or page shows through. Play shows the same choice.
- By default it plays once and stays on the last picture. A program that cannot play it, such as a printed page or a PNG picture, shows the last picture.
- When a node is deleted later, the steps that point to it are skipped, and the step list and the text the AI reads say so. The rest still plays.
- A connecting line shows only while both of its ends are shown. Its name and the stickers are not drawn in the moving picture.
- Folding is a set of node ids. Folding the center topic leaves only the center topic. Folding a node with nothing under it does nothing.
- In a recording and in a box target, positions are in layout units with the center of the center topic at 0, 0. To the right and down are positive.
- Saving the moving SVG needs an AIC version whose screen accepts a view when it saves. On an older version the save icon is off.

The text the AI reads lists them like this.

```text
Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)
- (sq1) Characters first: 4 steps, 4.5 s, plays once, 1280x720 pixels
  start: folded n2 (Characters), n3 (Places); view all
  1. 0-1s wait 1 s
  2. 1-1.9s view branch n2 (Characters)
  3. 1-1.6s unfold n2 (Characters), together with the step before
  4. 1.9-4.5s wait 2.6 s

Recordings (what the person did on the screen; boxes are in layout units with the center of the center topic at 0, 0)
- (rec1) Recording 1: 2 actions over 3 s
  start: folded n2 (Characters), n3 (Places); view all
  at 0.8s unfold n2 (Characters)
  at 3s view box x 0, y -200, w 500, h 400 (whole nodes inside: n2 (Characters), n4 (Hero), n5 (Villain))
```

Write a playback sequence.

```json
[
  {
    "op": "sequence.add",
    "input": {
      "name": "Characters first",
      "start": { "folded": ["n2", "n3"], "view": "all" },
      "steps": [
        { "do": "wait", "seconds": 1 },
        { "do": "view", "target": { "node": "n2", "with": "branch" } },
        { "do": "unfold", "node": "n2", "together": true },
        { "do": "wait", "seconds": 2.6 }
      ]
    }
  }
]
```

Change only what changes. Fields you leave out stay as they are, and `steps` replaces the whole list.

```json
[{ "op": "sequence.update", "input": { "sequence": "sq1", "loop": true, "hold": 3 } }]
```

The AI reads the moving picture as a still image with `read_image` and `view: { "sequence": "sq1" }`. That shows the last picture, because a still image cannot play.

`"transparent": true` in the view leaves out the white background: `{ "sequence": "sq1", "transparent": true }` for a moving SVG, or `{ "transparent": true }` alone for the still SVG of the whole picture. Without it, or with `false`, the white background stays. A value that is not true or false is refused.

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

In `sequence.add` and `sequence.update`, give `start`, `steps`, `loop` and `hold` as separate fields of `input`, next to `name`. When a sequence is wrong, the operation is rejected with one sentence that says which field is wrong and what it must be.

## SVG file

- The whole current picture is saved as one file. Folded branches are drawn unfolded in the file.
- It is drawn on a white background, and stickers are not included. A view of `{ "transparent": true }` gives the same picture without the background.
- You can save only from the screen being edited now. You cannot save from the view tab in the right panel.
- The file name is the name of the center topic.

## HTML file

- [Save as HTML], or `save_output` with `format` "html", saves one HTML file to send or share. It opens by itself in a browser, from a disk, an e-mail attachment or without the internet, because the picture and a small viewer are inside the file.
- It opens fully unfolded and looks the same as the SVG file. Whoever opens it zooms with the wheel, two fingers or the [Zoom in] and [Zoom out] icons, drags to move, and clicks a node, or presses Enter or Space on it, to fold or unfold the nodes under it. [Fold all] folds every branch except the center topic, [Unfold all] opens everything again, and [Fit to view] shows the whole picture. Folding does not change your mind map.
- The file holds the names of the nodes and the connecting lines and how they are placed. Stickers, playback sequences and recordings are not in it.
- It takes no view. A playback sequence and a transparent background are only for the SVG file, so a view with `format` "html" is refused.
- If the browser does not run the viewer (an e-mail preview, for example), the same picture shows as a still picture.

## View only

If you open the mind map in the view tab in the right panel while you edit another screen, it is view only. You can select, fold and zoom. The tools that change things, sending a selection, and saving do not appear.
