# Mind Map (aic.mindmap)

An AIC concept screen that puts a topic in the center and spreads branches to both sides, so you see a whole line of thinking as one picture. The design and the decisions are in [docs/en/plugins/mindmap.md](../../docs/en/plugins/mindmap.md).

## What it does

- You or the AI write the center topic and split it into nodes below. You create, rename, move and delete nodes.
- The position of a node is not saved. The screen places nodes by parent, order, and the side (left or right) of each first-level branch.
- You give a branch a color. Without a color, a node follows the color of the branch above, and first-level branches get different colors by their order.
- Two nodes on different branches can be joined with a named connecting line.
- You attach stickers to nodes, the same way as in the Tree plugin. When you write new text for a sticker, a memo with that text is also created in the memo box, and you can also attach a memo that is already in the memo box. The picture shows only the number of memos. You read and edit the text in the side panel.
- You select nodes or connecting lines in the picture and send them to the AI with your words. A box for the words appears at the top left of the picture as soon as you select something.
- You save the current picture as an SVG or PNG file. Folded branches are drawn unfolded in the file. The core makes the PNG by drawing the SVG output.
- You also save it as one HTML file to send or share. The file opens by itself in a browser, even without the internet, and whoever opens it can zoom and fold branches. It starts fully unfolded and looks the same as the SVG file.
- The picture can play by itself. You record what you unfold, fold and zoom, the AI refines the recording into a playback sequence (a list of steps), and you save it as a moving SVG file without scripts to put in a slide. The movement between steps comes from the shared module `@aic/plugin-sdk/sequence`; this plugin gives it the layout and the drawing (`mmSequenceParts` in `src/layout.js`).
- The text of the screen follows the language of the AIC screen. English is the base, and Korean shows when the host passes `language: "ko"` in `capabilities()`. The Korean text is a dictionary inside `ui/index.html`, and `src/screen.test.ts` checks that no entry is missing.
- The AI also reads nodes and connecting lines that you selected but did not send, with `read_selection` (the host call `setPick`).

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| node | `n` | `parent`, `order`, `title`, `side`, `color` |
| link | `ln` | `from`, `to`, `label` |
| sticker | `st` | `memo`, `node` |
| sequence | `sq` | `name`, `width`, `height`, `play` (the checked playback sequence) |
| recording | `rec` | `name`, `recording` (`start` and `events`) |

The operations are `node.add`, `node.update`, `node.move`, `node.remove`, `link.add`, `link.update`, `link.remove`, `sticker.add`, `sticker.attach`, `sticker.remove`, `sequence.add`, `sequence.update`, `sequence.remove`, `recording.add` and `recording.remove`.

`renderOutput` makes the still SVG without a view, and the moving SVG of one playback sequence with `view: { sequence: "sq1" }`. Adding `transparent: true` to the view (or giving it alone for the still SVG) leaves out the white background. The screen saves the moving SVG only when the host declares `outputView` in `capabilities()`, and its Transparent background check box adds `transparent: true`; the choice is kept in that browser's `localStorage` only.

`renderOutput` with `format: "html"` makes one HTML file (`text/html; charset=utf-8`) and takes no view. It holds the still picture drawn by the same function as the SVG file (shown when scripts do not run), the layout data in a `<script type="application/json">` block with `<`, `>`, `&`, U+2028 and U+2029 written as `\u` escapes, and one fixed viewer script made at build time. A Content-Security-Policy meta tag allows only that script by its sha256, and the file has no outside address. The text of the work never goes into the script. Any other format is refused with `UNSUPPORTED_CAPABILITY`.

## How to use the screen

| What you want to do | How |
| --- | --- |
| Select | Click a node or a connecting line. Hold Ctrl or Shift and click to select more than one |
| Node below, sibling node | Select a node, then press Tab or Enter. Or use the tool icons that appear at the top left of the picture |
| Rename | Double-click or press F2 |
| Move | Drag a node onto another node to move it under that node, above or below a sibling to change the order, or to the other side of the center to change the side |
| Delete | Select, then press Delete. If the node has nodes below or connecting lines, press once more |
| Connecting line | Select a node, click `Connect`, then click another node |
| Sticker | Select a node, then use `+ Sticker` in the side panel (open it with the icon at the top right) |
| Fold and unfold | The small circle next to a node, or Space. The circle of the center topic is below it. `Fold all` at the top folds everything, so only the center topic shows. `Unfold all` unfolds everything at once |
| View | Drag empty space to move, and use the wheel to zoom |
| Record and play | Click the red dot button at the top, unfold, fold and zoom, and click it again. Tell the AI to make it play smoothly, then use `Play` and `Save the moving SVG` in the tools of the playback sequence |

## Files

- `src/logic.ts`: operations, validation, the text the AI reads, selection description, SVG and HTML output.
- `src/viewer.js`: the drawing shared by the SVG file and the HTML file (`mmMapSvg`), the mind map part of the HTML file (`mmViewerPart`, built with `htmlPart` of `@aic/plugin-sdk/html-page`), and its viewer (`mmViewerStart`, folding and the Fold all and Unfold all buttons) between `viewer:begin` and `viewer:end`. Zoom, move, the toolbar and the page come from the SDK (section 3.11 of the plugin guide). It is plain JavaScript without types.
- `src/viewer-source.js`: made by `build.mjs` with `@aic/plugin-sdk/html-script`, do not edit it by hand. It holds the fixed viewer script (the text between `layout:begin` and `layout:end` in `src/layout.js`, then between `htmlview:begin` and `htmlview:end` in `packages/plugin-sdk/src/html-page.js`, then between `viewer:begin` and `viewer:end` in `src/viewer.js`, ending with the line that starts every mind map part of the page) and its sha256 for the Content-Security-Policy. The logic runs in QuickJS without a hash function, so the hash is made at build time. After you change `src/layout.js`, `src/viewer.js` or the SDK's `html-page.js`, run `node packages/plugin-mindmap/build.mjs`.
- `src/layout.js`: the layout calculation, and the layout and drawing given to the playback module. It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts this text between `layout:begin` and `layout:end` in `ui/index.html`, and the text of `packages/plugin-sdk/src/sequence.js` between `sequence:begin` and `sequence:end`. After you change the layout or the module changes, run `node packages/plugin-mindmap/build.mjs`.
- `ui/index.html`: the screen.
- `docs/manual.md`: the detailed manual that people and the AI read together. `manual` in the manifest points to it.
- `samples/book-club.json`: a sample exported with `aic export-sample` from work that was actually done. `samples` in the manifest points to it.
- `src/logic.test.ts`, `src/sequence.test.ts`, `src/screen.test.ts`, `src/viewer.test.ts`: run by `npm test`. `src/viewer.test.ts` checks that the SVG file did not change, that `src/viewer-source.js` matches its sources, the escaping of the HTML file, and runs the fixed viewer script of the file in a fake document to compare each fold with the layout calculation.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless browser. Run it from the repository root with `npx tsx packages/plugin-mindmap/check/core.check.mjs`.
- `check/html.check.mjs`: saves an HTML file through the real core, downloads it, opens it from the disk in a headless browser, and zooms, folds and unfolds it with screenshots. Its last step builds a page with two mind map parts and one picture part between text, and checks that the page scrolls until a part is clicked or Ctrl is held. Run it from the repository root with `npx tsx packages/plugin-mindmap/check/html.check.mjs`. `AIC_SHOTS` names the folder for the screenshots.
