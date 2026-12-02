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
- **Direction**: top to bottom (`TB`, the default), bottom to top (`BT`), left to right (`LR`) or right to left (`RL`).
- **Title**: an optional name of the chart. It becomes the name of the saved file.

The position of a box is not saved. The screen places the boxes in layers by the order of the steps and the arrows. Arrows that go back to an earlier step go around the side, and an arrow that skips several layers goes between the boxes.

## What the screen can do

The picture takes almost the whole screen. There is one row of icons at the top: Fit to screen, Zoom in, Zoom out, the direction switch, How to use, and at the right end Tell the AI and Save as a file. Hover over an icon to see its name. The words in [ ] below are those names.

| Feature | What you do | What the AI does |
| --- | --- | --- |
| Draw a chart | Describe the steps in the chat window | Sends `flow.mermaid` with Mermaid text, or `node.add` and `edge.add` |
| Select | Click a box or an arrow. Hold Ctrl or Shift and click to select more than one. Click empty space or press Esc to clear. The text, kind and the arrows in and out of the selection appear at the top left | The AI does not select. It gives ids in operations |
| Point and tell | Select boxes or arrows. A box to tell the AI appears at the top left of the picture. Write your words and press Enter or click [Send]. The [Tell the AI] icon at the top right opens the same box, where you can also send words about the whole chart with nothing selected | Reads it with `read_selection` |
| Select without sending | Click a box or an arrow and do not send it. Say "this" in the chat window | It appears in `read_selection` as what is selected on the screen now. Selecting alone does not wake the AI |
| Change the direction | Click the arrow icon. It switches between top to bottom and left to right | `chart.update` with `direction` |
| Change the view | Drag empty space or a box to move the picture, and use the wheel to zoom. [Fit to screen], [Zoom in] and [Zoom out] are at the top | Nothing |
| Save as a file | Click [Save as a file] at the top, then [Save as SVG] or [Save as PNG] (longest side 2048 pixels, transparent background) | Nothing. You save on the screen |
| Undo | Ctrl+Z (Cmd+Z), Ctrl+Shift+Z or Ctrl+Y while the picture has the focus. They undo or redo your own changes, such as the direction | Nothing |
| Change text, add or remove boxes and arrows | Tell the AI | `node.update`, `node.add`, `node.remove`, `edge.add`, `edge.update`, `edge.remove`, or `flow.mermaid` |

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
- Give a node id or an edge id in `scope` to read that place with the nodes right before and after it and the edges that touch it.
- Give `"mermaid"` in `scope` to get the whole chart as Mermaid text.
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
- When the person sends several selected boxes and it is not clear which one the words are about, it asks.

## Where people get stuck

- **Mermaid node names are keys, not text.** `A[Check the form]` makes a node with the key `A` and the text "Check the form". A node name must use English letters, digits, `_` and `-`; text in any other script goes in the brackets.
- **`end` cannot be a node name.** It is a Mermaid word. Use `End` or `finish`. `graph`, `style`, `class`, `click`, `subgraph`, `direction` and a few others cannot be keys either.
- **`replace` deletes what is not in the text.** Read the chart with the scope `mermaid` first and change that text. Use `merge` to only add.
- **A key shaped like `n12` is the node's own id.** A new node written as `n12` in Mermaid text gets its own id as its key, which may be another number.
- **A wrong line rejects the whole text.** Fix the line named in the message and send the text again.
- **Subgraphs are not drawn as groups.** The nodes and edges inside are drawn; the grouping is skipped.
- **The screen does not edit.** You cannot add or join boxes or change text on the screen. Select the place and tell the AI.
- **Text can be up to 500 characters in a box and 100 in an edge name.** A box shows at most 10 lines.
- **A chart can hold up to 300 nodes and 600 edges.**

## SVG file

- The whole chart is saved as one file on a white background, in the current direction.
- The file name is the title of the chart, or `flowchart` when there is no title.
- You can save only from the screen being edited now. You cannot save from the view tab in the right panel.

## View only

If you open the flowchart in the view tab in the right panel while you edit another screen, it is view only. You can select and zoom. The direction switch, the box to tell the AI and saving do not appear.
