# Tree

Tree (`aic.tree`) is a concept screen that splits nodes that have only a name into a tree. Thoughts you want to add to a node go on it as stickers. The text of a sticker is a memo in the memo box: write a new one, or pick a memo already in the memo box. The design is in [tree.md](../../docs/en/plugins/tree.md). Every feature of the screen and common problems are in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) and [예제 읽기] (Read sample) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with the tree. The AI gives `plugin: "aic.tree"` to `create_document`.
2. Tell the AI the topic for the top, or write it with [Add root] on the screen.

## Working with nodes

- Press a name to rename it.
- Use [+ Node] to add a node below.
- Drag ⠿ and drop it on the middle of another node to put it under that node. Drop it on the top or bottom edge to put it before or after. There are also ↑, ↓ and ← buttons.
- Click an empty part of a node row to select it (Ctrl+click or Shift+click for more). A box for telling the AI shows at the top right away. Write what you want and press Enter or [Send].
- Press × twice to remove that node and the nodes under it. Stickers that were on it are not removed. They stay in "Stickers on removed nodes" in the side panel.

## Stickers

- Press [+ Sticker] and a window asks whether to write a new memo or pick one from the memo box.
- Pick [Write a new memo], write the text, then press [Add]. The text becomes a new memo in the memo box and is added under the node as a sticker.
- Pick [Pick from the memo box] and pick a memo from the list. That memo is added to the node without making a new memo. The same memo can go on several nodes.
- Use [Move] on a sticker to put it on another node, and [Remove] to remove it. The memo stays in the memo box after it is removed.
- Use [Edit] on a sticker to change the memo text right there. The memo in the memo box changes too.
- In the memo text input, Enter starts a new line. Save with Ctrl+Enter (Cmd+Enter on a Mac) or the [Save] or [Add] button. The node name input is one line, so Enter saves it.

## Saving as a picture

Use [Save as a file] at the top right to save the whole tree as SVG or PNG. Collapsed nodes are drawn unfolded and stickers are not drawn. The SVG can go into the homepage and slide screens.

## A tree that plays by itself

- Press the round [Record what you unfold and fold] icon at the top right, unfold and fold nodes, and press it again. While recording, [Focus here] on a row and [Show all] in the icon row write where the picture should look. The tree screen does not zoom and scrolling is not recorded.
- The finished recording is selected, so tell the AI "make this play smoothly" in the box at the top. The AI writes a playback sequence (a list of steps). You can also ask for one in words alone.
- Open [Playback] at the top right to see the list. [Play] shows the moving picture, the steps can be reordered, removed and given other lengths, and [Save the moving SVG] saves one SVG file without scripts to put in a slide. [Transparent background] next to it saves the file without the white background. Saving needs a host that declares `outputView` in `capabilities()`.
- The moving picture is the same picture as the still SVG: one node per row, indented, and the rows below move when a branch unfolds or folds. The movement between steps comes from the shared module `@aic/plugin-sdk/sequence`; this plugin gives it the layout and the drawing (`treeSequenceParts` in `src/layout.js`).

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| node | `n` | `parent`, `order`, `title` |
| sticker | `st` | `memo`, `node` |
| sequence | `sq` | `name`, `width`, `height`, `play` (the checked playback sequence) |
| recording | `rec` | `name`, `recording` (`start` and `events`) |

The operations are `node.add`, `node.update`, `node.move`, `node.remove`, `sticker.add`, `sticker.attach`, `sticker.remove`, `sequence.add`, `sequence.update`, `sequence.remove`, `recording.add` and `recording.remove`.

`renderOutput` makes the still SVG without a view, and the moving SVG of one playback sequence with `view: { sequence: "sq1" }`. Add `transparent: true` to leave out the white background; `view: { transparent: true }` alone is the still SVG without it.

## Files

- `src/logic.ts`: operations, validation, the text the AI reads, selection description, SVG output.
- `src/layout.js`: the layout of the rows, the node boxes and the connecting lines, and the layout and drawing given to the playback module. It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts this text between `layout:begin` and `layout:end` in `ui/index.html`, and the text of `packages/plugin-sdk/src/sequence.js` between `sequence:begin` and `sequence:end`. After you change the layout or the module changes, run `node packages/plugin-tree/build.mjs`.
- `ui/index.html`: the screen.
- `docs/manual.md`: the detailed manual that people and the AI read together.
- `src/logic.test.ts`, `src/sequence.test.ts`, `src/screen.test.ts`, `src/lang.test.ts`: run by `npm test`.
- `check/core.check.mjs`: records, plays and saves a moving SVG with the real core and a headless browser (Edge or Chrome). Run it from the repository root with `node --import tsx packages/plugin-tree/check/core.check.mjs`. It is not part of `npm test`.
