# Flowchart (aic.flowchart)

An AIC concept screen where the AI draws the flow of a task or a program as boxes and arrows, and you look at it, point at places and tell the AI what to change. The design and the decisions are in [docs/en/plugins/flowchart.md](../../docs/en/plugins/flowchart.md).

## What it does

- The AI writes the chart with small operations or with Mermaid flowchart text in one go (`flow.mermaid`). It reads the chart back as Mermaid text with the scope `mermaid`, changes it and sends it again; nodes that keep their key keep their id, so the places you pointed at stay.
- The kind of a node decides its shape: start and end, process, decision, input or output, subprocess, database, document, manual input, connector and note. Kinds are not limited to this list. A kind the screen does not know is drawn as a process box with the kind name in small letters. Common other names (if, db, input, and Mermaid shape names such as diamond and cyl) are changed when saved.
- The position of a box is not saved. The screen places the boxes in layers, top to bottom or left to right, and arrows that go back to an earlier step go around the side.
- You select boxes or arrows in the picture and send them to the AI with your words. A box for the words appears at the top left of the picture as soon as you select something.
- You switch between top to bottom and left to right with one icon. The AI sees the change.
- You save the chart as an SVG or PNG file. The core makes the PNG by drawing the SVG output.
- The AI also reads boxes and arrows that you selected but did not send, with `read_selection` (the host call `setPick`).
- A full read ends with notices about a missing start or end, steps a start cannot reach, steps that never reach an end, and decisions without exits or with unnamed exits. They block nothing.
- You fold the flow after a box with the small circle where the flow leaves it, or everything with Fold all. Boxes never move; folding only hides the arrows that leave the box and the boxes that can be reached only through it.
- The chart can play by itself. You record what you fold, unfold and zoom with the red dot button, the AI turns the recording into a smooth playback sequence, and you (or the AI, with `save_output`) save it as a moving SVG file without scripts for a slide, with a white or a transparent background.

You do not add boxes, join them or change their text on the screen. You point and tell the AI.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| chart | `chart` | `title`, `direction` (`TB`, `BT`, `LR` or `RL`). One per work, made when the work is made |
| node | `n` | `key` (unique short name, the Mermaid node name), `kind`, `label` |
| edge | `e` | `from`, `to` (node ids), `label`, `line` (`solid`, `dotted` or `thick`) |
| sequence | `sq` | `name`, `width`, `height`, `play` (a playback sequence checked by `@aic/plugin-sdk/sequence`) |
| recording | `rec` | `name`, `direction` (when it was saved), `recording` (what the screen wrote) |

The operations are `flow.mermaid`, `chart.update`, `node.add`, `node.update`, `node.remove`, `edge.add`, `edge.update`, `edge.remove`, `sequence.add`, `sequence.update`, `sequence.remove`, `recording.add` and `recording.remove`. `renderOutput` makes the SVG file of the whole chart, or with the view `{ "sequence": "sq1" }` the moving SVG of one playback sequence (`"transparent": true` leaves out the white background).

## Files

- `src/logic.ts`: operations, validation, the check notices, the text the AI reads, selection description, SVG output.
- `src/mermaid.ts`: reading and writing Mermaid flowchart text.
- `src/rules.ts`: limits and the rules for keys and text, used by the logic and the Mermaid reader.
- `src/layout.js`: the kind names and their common other names, box sizes and shapes, the layered layout, folding (`fcFold`) and the world and draw of the moving SVG (`fcSequenceParts`). It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts this text between `layout:begin` and `layout:end` in `ui/index.html`, and the shared playback module (`packages/plugin-sdk/src/sequence.js`) between `sequence:begin` and `sequence:end`. After you change either, run `node packages/plugin-flowchart/build.mjs`.
- `ui/index.html`: the screen.
- `docs/manual.md`: the detailed manual that people and the AI read together. `manual` in the manifest points to it.
- `src/logic.test.ts`, `src/sequence.test.ts`, `src/screen.test.ts`: run by `npm test`.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless browser. Run it from the repository root with `node --import tsx packages/plugin-flowchart/check/core.check.mjs`.
