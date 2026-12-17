# Flowchart manual

This is the detailed manual that you and the AI read together. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

It shows the flow of a task or a program as boxes joined by arrows: where it starts, the steps, the decisions with their yes and no, the inputs and outputs, the loops that go back, and where it ends. The AI draws the chart, the screen lays it out, and you point at places in the picture and tell the AI what to change.

For ideas that spread out from one topic, the Mind Map plugin (aic.mindmap) fits better. A flowchart is for an order of steps.

## Parts of the picture

- **Node**: a box with a short text. Its id looks like `n1`, `n2` and stays the same when its text or kind changes.
- **Kind**: decides the shape of the box.

  | Kind | Shape | Common other names (changed when saved) |
  | --- | --- | --- |
  | `start`, `end` | a rounded bar | begin; stop, finish |
  | `process` | a rectangle | step, action, task |
  | `decision` | a diamond | if, condition, choice |
  | `io` | a slanted box (input or output) | input, output, inout |
  | `subprocess` | a rectangle with lines on both sides | subroutine, call, predefined |
  | `database` | a cylinder | db, storage, data |
  | `document` | a box with a wavy bottom | doc, report |
  | `manual` | a box with a slanted top (manual input) | manual-input |
  | `connector` | a small circle | circle, junction |
  | `note` | a box with a folded corner; its arrows are dotted | comment |

  Kinds are not limited to this list. Any short name (lowercase letters, digits and `-`, up to 30 characters) is kept, and the screen draws it as a process box with the name in small letters at the top left. Mermaid shape names such as `diamond`, `cyl`, `lean-r`, `stadium` and `hex` are changed too (`hex` becomes `prepare`, which the screen draws as a process box).
- **Key**: a short unique name of the node (English letters, digits, `_` and `-`), the same as the node name in Mermaid text. Without a key, the node id is the key. A key shaped like `n12` is always that node's own id.
- **Edge**: an arrow from one node to another. Its id looks like `e1`. The arrow head is always at the `to` end. It can have a short name (yes, no, try again) and a line: solid, dotted or thick. Two nodes can have several edges, and an edge can go back to an earlier step to make a loop, or to its own node.
- **Sticker**: a thought attached to a box. The text is in a memo in the memo box, and the sticker shows that memo on the box. Its id looks like `st1`. The picture shows only the number of memos at the top right of the box, and the text appears in the side panel when you select the box. Stickers attach to boxes only, not to arrows. They are not drawn in saved SVG or PNG files or in the moving SVG.
- **Link**: the AI can link a box to records in other screens of the same work, such as a page of a plan or a node of a mind map (`core.link.add`). A box that a link starts from shows a small chain icon at the top left. Only the AI makes and removes links. They are not drawn in saved SVG or PNG files or in the moving SVG.
- **Direction**: top to bottom (`TB`, the default), bottom to top (`BT`), left to right (`LR`) or right to left (`RL`).
- **Title**: an optional name of the chart. It becomes the name of the saved file.

The position of a box is not saved. The screen places the boxes in layers by the order of the steps and the arrows. Arrows that go back to an earlier step go around the side, and an arrow that skips several layers goes between the boxes.

## What the screen can do

The picture takes almost the whole screen. There is one row of icons at the top: Fit to screen, Zoom in, Zoom out, the direction switch, Fold all, Unfold all, How to use, the Record button (a red dot in a white circle), and at the right end Tell the AI and Save as a file. When there are stickers, recordings or playback sequences, a side panel icon appears at the right end too. The side panel holds "Stickers", "Stickers on deleted boxes" and "Playback". It starts hidden and opens over the picture. With one box selected, the [Stickers] icon in its tools at the top left opens it too. While the side panel is closed, if stickers are left on deleted boxes, a button with their number shows in the top row; click it to open the side panel. Hover over an icon to see its name. The words in [ ] below are those names.

| Feature | What you do | What the AI does |
| --- | --- | --- |
| Draw a chart | Describe the steps in the chat window | Sends `flow.mermaid` with Mermaid text, or `node.add` and `edge.add` |
| Select | Click a box or an arrow. Hold Ctrl or Shift and click to select more than one. Click empty space or press Esc to clear. The text, kind and the arrows in and out of the selection appear at the top left | The AI does not select. It gives ids in operations |
| Point and tell | Select boxes or arrows. A box to tell the AI appears at the top left of the picture. Write your words and press Enter or click [Send]. The [Tell the AI] icon at the top right opens the same box, where you can also send words about the whole chart with nothing selected | Reads it with `read_selection` |
| Select without sending | Click a box or an arrow and do not send it. Say "this" in the chat window | It appears in `read_selection` as what is selected on the screen now. Selecting alone does not wake the AI |
| Change the direction | Click the arrow icon. It switches between top to bottom and left to right | `chart.update` with `direction` |
| Change the view | Drag empty space or a box to move the picture, and use the wheel to zoom. [Fit to screen], [Zoom in] and [Zoom out] are at the top | Nothing |
| Fold and unfold | Click the small circle where the flow leaves a box (below it from top to bottom, to its right from left to right). The arrows that leave the box and the boxes that can be reached only through it are hidden, and the circle shows how many boxes are hidden. Click it again to unfold. With one box selected, Space does the same. [Fold all] and [Unfold all] are at the top. Boxes never move when you fold | Nothing. Folding is how your screen looks, and it is not saved |
| Attach a sticker | Select one box and click [Stickers] in its tools. In "Stickers" in the side panel, click [+ Sticker], write the text and click [Save] (or press Ctrl+Enter). Or choose a memo from the memo box in the list below it | Asks the person first. For new text, sends `core.memo.add` and `sticker.add` in one request. For an existing memo, gives the memo id to `sticker.add` |
| Read a sticker | Select the box. Click the text of a sticker to show all of it | Reads the memo id in `read_concept` and the text in the memo box |
| Edit sticker text | Click [Edit] on the sticker in the side panel | `core.memo.update` or `core.memo.edit` |
| Move or remove a sticker | Click [Move] on the sticker, then click the box to attach it to (click empty space to stop). [Remove] removes only the sticker and leaves the memo in the memo box | Asks the person first, then `sticker.attach`, `sticker.remove` |
| Read links to other screens | Click the small chain icon at the top left of a box. A panel opens next to the box with one row per link: its name and how many records it points to in each screen. Under each row is the current text of those records; click a row to fold or unfold it. Click the icon again, click elsewhere or press Esc to close it. The panel follows the box when you move or zoom the picture | Makes a link with `core.link.add`, giving a box id as `from` and records in other screens as `targets`, and removes it with `core.link.remove`. A link that starts from an arrow has no icon on the screen |
| Save as a file | Click [Save as a file] at the top, then [Save as SVG] or [Save as PNG] (longest side 2048 pixels, transparent background) | Nothing. You save on the screen |
| Record | Click the [Record what you fold, unfold and zoom] button at the top (a red dot in a white circle; while it records the dot is a red square). Fold, unfold, drag and zoom as usual, then click the button again. The recording is saved and becomes the selection, so the box to tell the AI appears at the top left. The direction switch is off while you record | Reads the recording with `read_selection` or `read_concept` |
| Make it play smoothly | With the recording selected, write words such as "make this play smoothly" in the box at the top left and press Enter | Writes a playback sequence with `sequence.add` |
| Play | Select a recording or a playback sequence (in "Playback" in the side panel) and click [Play] in the tools. [Play again] starts it over and [Close] or Esc closes it. A recording plays as it was recorded | Nothing. The AI reads the steps as text |
| Use a recording as it is | Select the recording and click [Make a playback sequence as it is] | Gives `recording` to `sequence.add` |
| Change the steps | Select a playback sequence in "Playback" in the side panel. Each step has its length in seconds and the [Move step up], [Move step down] and [Remove step] icons. The button under the list switches between playing once and repeating | Gives `steps`, `loop` or `hold` to `sequence.update` |
| Save the moving picture | Select a playback sequence and click [Save the moving SVG]. Check [Transparent background] next to it first to save without the white background. The screen remembers the choice in this browser | Can save it too, with `save_output` and the view `{ "sequence": id }` |
| Delete a recording or a playback sequence | Select it and click [Delete] | Asks the person first, then `recording.remove` or `sequence.remove` |
| Undo | Ctrl+Z (Cmd+Z), Ctrl+Shift+Z or Ctrl+Y while the picture has the focus. They undo or redo your own changes, such as the direction | Nothing |
| Change text, add or remove boxes and arrows | Tell the AI | `node.update`, `node.add`, `node.remove`, `edge.add`, `edge.update`, `edge.remove`, or `flow.mermaid` |

When a box with stickers is deleted, its stickers stay and appear in "Stickers on deleted boxes" in the side panel. Move them to another box with [Move], or remove them.

A box that another participant added and that is not merged into your view yet has a small dot at its top right; hover over a box or an arrow to see whether it is an unmerged change. When you and the AI changed the same thing in two ways, a box with [Use mine] and [Use theirs] appears at the top right.

## The text the AI reads

`read_concept` lists every node with the arrows in (`<-`) and out (`->`), then every edge.

```text
Flowchart (top to bottom), 6 nodes, 6 edges
Nodes
- (n1) start [start] Start
  -> (e1) n2 ask
- (n2) ask [io] Enter email
  <- (e1) n1 start
  <- (e5) n5 fail: try again [dotted]
  -> (e2) n3 found
- (n3) found [decision] Account exists?
  Sticker (st1): memo memo1
  <- (e2) n2 ask
  -> (e3) n4 send: yes
  -> (e4) n5 fail: no
...

Edges
- (e1) n1 start -> n2 ask
- (e3) n3 found -> n4 send: yes
- (e5) n5 fail -> n2 ask: try again [dotted]
```

- The id is in parentheses, then the key when it differs from the id, the kind in square brackets, and the text. A line break in the text shows as `<br>`.
- A sticker line under a box has only the memo id. The memo text is in the memo box part of the same response. When there are stickers, the first line also gives their number.
- Stickers left on deleted boxes appear in their own part, "Stickers left on deleted boxes", with the id of the deleted box. Deleting a box (with `node.remove`, or with `flow.mermaid` in `replace` mode when its key is missing from the text) does not delete its stickers, and the summary says how many remain. The AI moves them with `sticker.attach` or asks you before it removes them.
- Give a node id or an edge id in `scope` to read that place with the nodes right before and after it and the edges that touch it. The stickers on those boxes come with them. A sticker id in `scope` is rejected; read its box instead.
- Give `"mermaid"` in `scope` to get the whole chart as Mermaid text. Mermaid text has no place for stickers, so only their number is given after the text. A box that keeps its key when the text is sent back keeps its id and its stickers.
- A full read lists the playback sequences and the recordings, if there are any, before the check. A narrowed read leaves them out.
- A full read ends with **Check** when something looks wrong: no start node, no end node, nodes a start node cannot reach, nodes that never reach an end node, a decision with no edge going out, and a decision with two or more unnamed edges going out. Notes are left out of these checks. They block nothing; the AI fixes them when they are mistakes.

## Mermaid text

`flow.mermaid` reads Mermaid flowchart text and turns it into nodes and edges.

```text
flowchart TB
    start([Start]) --> ask[/Enter email/]
    ask --> found{Account exists?}
    found -->|yes| send[Send reset link]
    found -->|no| fail[Show an error]
    fail -.->|try again| ask
    send --> done([Done])
```

What it reads:

- The first line `flowchart TB` or `graph TD` (also `LR`, `RL`, `BT`). Without a direction, the direction of the chart stays as it is.
- A title in front matter at the top: `---`, `title: Name`, `---`.
- Shapes: `A[text]` and `A(text)` process, `A([text])` start or end (start when nothing in the text comes into it, end otherwise), `A{text}` decision, `A[/text/]` and `A[\text\]` input or output, `A[/text\]` and `A[\text/]` manual, `A[[text]]` subprocess, `A[(text)]` database, `A((text))` connector, `A>text]` note, `A{{text}}` prepare, and `A@{ shape: doc, label: "text" }` with any shape name.
- Arrows: `-->`, `---`, `-.->` (dotted), `==>` (thick); names as `-->|yes|`, `-- yes -->`, `-. maybe .->` or `== must ==>`. Every edge is drawn with its arrow head at the second node; `---` and ends such as `--o` are drawn as arrows, and the summary says how many.
- Chains `A --> B --> C`, groups `A & B --> C`, several statements on a line with `;`, quoted text `A["text (with brackets)"]`, `#quot;` for a quote, `<br>` for a line break, and `%%` comments.
- Lines it skips and counts in the summary: `classDef`, `class`, `style`, `click`, `linkStyle`, `subgraph`, `direction` and `end`, and `:::class` after a node. The nodes and edges inside a subgraph are read.
- Node names are keys: English letters, digits, `_` and `-`. Text in any language goes in the brackets, like `step1["your text"]`.

If one line is wrong, the whole text is rejected with the line number and the reason, and nothing changes.

`mode` decides what happens to the chart:

- `replace` (the default): the text becomes the whole chart. A node whose key is already in the chart keeps its id, and only its kind and text change. Nodes and edges that are not in the text are deleted. Edges between the same two nodes keep their ids in order. A node written without a shape keeps its kind and text.
- `merge`: adds and changes only. Nothing is deleted. An edge with the same two ends and the same name as an existing one is that edge, and only its line can change.

To change a chart, the AI reads it with the scope `mermaid`, changes that text and sends it back, so the ids of the places you pointed at stay.

## Examples of operations

Draw a chart in one go.

```json
[{ "op": "flow.mermaid", "input": { "text": "flowchart TB\n    start([Start]) --> ask[/Enter email/]\n    ask --> found{Account exists?}\n    found -->|yes| send[Send reset link]\n    found -->|no| fail[Show an error]\n    fail -.->|try again| ask\n    send --> done([Done])" } }]
```

Add a decision and join it, pointing to something made in the same request by the `$name` given with `as`.

```json
[
  { "op": "node.add", "as": "$known", "input": { "kind": "decision", "label": "Known device?", "key": "known" } },
  { "op": "node.add", "as": "$code", "input": { "label": "Send a code" } },
  { "op": "edge.add", "input": { "from": "$known", "to": "$code", "label": "no" } }
]
```

Write a new memo and attach it to a box as a sticker, then attach an existing memo to another box. Stickers attach to boxes (node id, key or `$name`), never to edges.

```json
[
  { "op": "core.memo.add", "as": "$m", "input": { "text": "Ask the support team how long a reset link stays valid" } },
  { "op": "sticker.add", "input": { "memo": "$m", "node": "found" } },
  { "op": "sticker.add", "input": { "memo": "memo3", "node": "send" } }
]
```

Move a sticker to another box, or remove it. Removing leaves the memo in the memo box.

```json
[
  { "op": "sticker.attach", "input": { "sticker": "st1", "node": "fail" } },
  { "op": "sticker.remove", "input": { "sticker": "st2" } }
]
```

Rename an edge and make it dotted, then switch the direction.

```json
[
  { "op": "edge.update", "input": { "edge": "e4", "label": "not found", "line": "dotted" } },
  { "op": "chart.update", "input": { "direction": "LR" } }
]
```

## How to work together

1. You describe the steps. The AI draws the chart with one `flow.mermaid`, with a start, the decisions with named exits, and an end.
2. You look at the picture, switch the direction if it reads better, select a box and write words such as "what happens when this fails?" or "split this step in two".
3. The AI reads the place you pointed at with `read_selection` and changes the chart. For many changes it reads the chart as Mermaid text, edits it and sends it back.
4. When you want, you save the chart as an SVG or PNG file from the save icon.

## What the AI asks the person first

- It asks before it deletes steps the person did not ask to delete, especially with `mode: "replace"`, which deletes what is missing from the text.
- It keeps the direction the person chose.
- It asks before it attaches or removes a sticker. Stickers are never attached or removed by themselves. To attach a memo that is already in the memo box, it gives the memo id and does not copy the text into a new memo.
- When the person sends several selected boxes and it is not clear which one the words are about, it asks.

## Where people get stuck

- **Mermaid node names are keys, not text.** `A[Check the form]` makes a node with the key `A` and the text "Check the form". A node name must use English letters, digits, `_` and `-`; text in any other script goes in the brackets.
- **`end` cannot be a node name.** It is a Mermaid word. Use `End` or `finish`. `graph`, `style`, `class`, `click`, `subgraph`, `direction` and a few others cannot be keys either.
- **`replace` deletes what is not in the text.** Read the chart with the scope `mermaid` first and change that text. Use `merge` to only add.
- **A key shaped like `n12` is the node's own id.** A new node written as `n12` in Mermaid text gets its own id as its key, which may be another number.
- **A wrong line rejects the whole text.** Fix the line named in the message and send the text again.
- **Subgraphs are not drawn as groups.** The nodes and edges inside are drawn; the grouping is skipped.
- **The screen does not edit.** You cannot add or join boxes or change text on the screen. Select the place and tell the AI. Stickers are the exception: you attach, edit, move and remove them on the screen.
- **Stickers do not go on arrows.** Arrows are thin to click and are removed and drawn again when the AI rewrites the chart. To point at an arrow, select it and tell the AI, or ask the AI for a link to it.
- **The same memo goes on a box only once.** It can be on several boxes.
- **Text can be up to 500 characters in a box and 100 in an edge name.** A box shows at most 10 lines.
- **A chart can hold up to 300 nodes and 600 edges.**
- **Folding the first box and unfolding it shows everything at once.** To follow the flow step by step, click [Fold all] first, then unfold the boxes one by one.
- **A box where two paths meet stays while one path is open.** It hides only when every path to it is folded.
- **A recording is not yet a smooth picture.** It plays what you did, with your pauses cut to at most 3 seconds. Ask the AI to refine it, or fix the steps yourself.

## A picture that plays by itself

The flowchart can fold, unfold and move the view by itself, in an order you decide. You use it to put a flowchart that explains itself step by step into a slide.

1. **You record.** Click [Fold all] so that only the first box shows, then click the red dot button at the top and show what should happen: unfold the start, zoom to a decision, unfold it, fold a branch you do not want to show. Click the button again to stop. The screen saves the recording with the time of each action.
2. **The AI refines.** The finished recording is selected, so write "make this play smoothly" in the box at the top left and send it. The AI reads the recording and writes a playback sequence: it removes what you opened and closed again by mistake, sets how long each step takes and how long the picture rests, and makes a zoom and an unfold move together. You can also ask for a sequence in words alone, without recording.
3. **You check and fix.** Click [Play] to see it. In "Playback" in the side panel you change the order of the steps, remove a step, change its length, and choose between playing once and repeating. You can also tell the AI what to change.
4. **You save.** [Save the moving SVG] saves one SVG file without scripts. The AI can also save it for you; it then appears in the Saved files list of the Outputs tab. In HTML Slides, put it into a slide with [Insert file]; it starts over each time the slide shows. In any page, `<img src="...">` plays it.

What to know:

- Folding follows the flow. A box with an arrow going forward has a fold mark; a box whose arrows only go back to an earlier step has none. Folding a box hides the arrows that leave it and the boxes that can be reached only through it. A box that another open path still reaches stays, and an arrow between two boxes that are still shown stays unless it leaves a folded box.
- Boxes never move. Every box keeps its place in the whole chart. When a box appears, it comes out of the box above it in the flow, and its arrow grows with it. Edge names appear and hide with their arrows.
- "branch" in a view target means the box and the boxes that can be reached only through it.
- A flowchart can hold several playback sequences (up to 30) and recordings (up to 20), each with a name. Ids look like `sq1` and `rec1`.
- A recording stays after the AI makes a sequence from it. Delete it when you no longer need it.
- The moving picture is 1280 by 720 pixels unless the AI sets `width` and `height`. It is drawn on a white background. With [Transparent background] checked, the file has no background and the slide or page shows through. Play shows the same choice.
- The moving picture uses the direction of the chart when it is saved. If you switch the direction later, the next save plays in the new direction. Positions in a recording and in a box target are in layout units of the direction they were made in, with the top left of the whole chart at 0, 0, so after a direction change they no longer match; the AI replaces box targets with node targets.
- By default it plays once and stays on the last picture. A program that cannot play it, such as a printed page or a PNG picture, shows the last picture.
- When a box is deleted later, the steps that point to it are skipped, and the step list and the text the AI reads say so. The rest still plays.
- Saving the moving SVG needs an AIC version whose screen accepts a view when it saves. On an older version the save icon is off.

The text the AI reads lists them like this.

```text
Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)
- (sq1) Step by step: 4 steps, 3.2 s, plays once, 1280x720 pixels
  start: folded n1 start (Start), n2 ask (Enter email), n3 found (Account exists?), n4 send (Send reset link); view all
  1. 0-1s wait 1 s
  2. 1-1.6s unfold n1 start (Start)
  3. 1.6-2.5s view branch n3 found (Account exists?)
  4. 1.6-2.2s unfold n2 ask (Enter email), together with the step before

Recordings (what the person did on the screen; boxes are in layout units with the top left of the whole chart at 0, 0)
- (rec1) Recording 1: 2 actions over 3 s
  start: folded n1 start (Start), n2 ask (Enter email), n3 found (Account exists?), n4 send (Send reset link); view all
  at 0.8s unfold n1 start (Start)
  at 3s view box x 0, y 150, w 600, h 400 (whole nodes inside: n3 found (Account exists?))
```

Write a playback sequence. Node ids and keys both work; keys are saved as node ids.

```json
[
  {
    "op": "sequence.add",
    "input": {
      "name": "Step by step",
      "start": { "folded": ["start", "ask", "found", "send"], "view": "all" },
      "steps": [
        { "do": "wait", "seconds": 1 },
        { "do": "unfold", "node": "start" },
        { "do": "view", "target": { "node": "found", "with": "branch" } },
        { "do": "unfold", "node": "ask", "together": true }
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

`"transparent": true` in the view leaves out the white background: `{ "sequence": "sq1", "transparent": true }` for a moving SVG, or `{ "transparent": true }` alone for the still SVG of the whole chart. Without it, or with `false`, the white background stays. A value that is not true or false is refused.

### The shape of a playback sequence

This is the guide the AI follows. It is the same text for every screen that plays by itself, so it speaks of nodes "under" a node; in a flowchart that means the flow after a box, as described above.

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

In `sequence.add` and `sequence.update`, give `start`, `steps`, `loop` and `hold` as separate fields of `input`, next to `name`. When a sequence is wrong, the operation is rejected with one sentence that says which field is wrong and what it must be. An edge id or a chart id where a node belongs is refused.

## SVG file

- The whole chart is saved as one file on a white background, in the current direction. Folded boxes are drawn unfolded in the file. A view of `{ "transparent": true }` gives the same picture without the background.
- The file name is the title of the chart, or `flowchart` when there is no title. A moving SVG is named after the title and the playback sequence, such as `Password reset-Step by step.svg`.
- You can save only from the screen being edited now. You cannot save from the view tab in the right panel.

## View only

If you open the flowchart in the view tab in the right panel while you edit another screen, it is view only. You can select, fold, zoom and play, read stickers, and read links with the chain icon. The direction switch, the box to tell the AI, saving, and attaching, editing, moving and removing stickers do not appear, and the Record button is off.
