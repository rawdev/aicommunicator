# SVG Image

SVG Image (`aic.svg`) is an AIC concept screen where you and the AI look at and edit one small SVG picture, such as an icon or a 2D sprite. The design is in [docs/en/plugins/svg.md](../../docs/en/plugins/svg.md).

Stage 1 (logic) and stage 2 (screen) are built. On the screen you point at parts by clicking them or dragging over an area, send your words to the AI, drag parts to move them, and change colors and names.

## Getting started

The core program loads this package once it is built. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with SVG Image. The AI calls `create_document` with `plugin: "aic.svg"`.
2. The AI asks whether to start from one of the two built-in samples (Rocket icon, Yard with a cat) or from an empty picture. You can also choose on the start screen yourself.
3. Once there is a picture, the AI reads it and edits it. You look at the picture on the screen, point at things and send your words.

## The screen

- **Language.** The screen reads `language` from `capabilities()` once at the start. When it is `"ko"`, the screen shows Korean; for any other value or when it is missing, English. Every screen text goes through `t('English text', { name: value })`, and the Korean comes from the `KO` dictionary in `ui/index.html`. Text from the logic (summaries, reject messages, sample titles), the reason the screen writes into `canvas.start`, and the selection sent to the core stay in English, because the AI reads them. `src/screen-lang.test.ts` checks that every text has a Korean entry, that no entry is unused, and that the `{name}` places match.
- **Start screen.** When there is no picture, it shows the two built-in samples (title, about, size, number of parts) and an empty picture (width and height). When you choose one, the screen sends `canvas.start` and writes what you chose as the reason, such as "The person chose sample icon (Rocket icon) on the screen".
- **Picture.** The screen reads the SVG text from the logic as an SVG document and draws it as it is. Transparent areas show a checkerboard. Zoom with the wheel or the buttons at the top. [Fit to screen] fits the whole picture in the panel. A small icon starts large, and a 512 picture starts fitted so you see all of it. When fitting, the top 110 pixels where the send box appears are kept free (only on screens that can send).
- **A simple screen (rawdev 2026-11-24).** So the picture can use most of the screen, things you do not always need are hidden and open when you need them. The top bar is one row of icons (the name is in `aria-label`, what it does is in `title`). What you must see at a glance is never hidden: the selected tool, the zoom, the picture size and whether the screen is view only are always on the top bar, and the selection and nodes are drawn over the picture. The piece grid and Show nodes are in the [View] menu, and saving as SVG or PNG is in the [Save] menu. Tool help appears under the picture only when [Tool help] is on. The right panel starts hidden and opens with [Parts and info]. Selecting in the picture does not open it. The plugin screen cannot use browser storage (sandbox), so what you opened goes back to the start when the screen reloads.
- **Tools.**
  - Select: click a part to select the outermost group around it. Click the same spot again to go one level inside. Hold Shift (Ctrl and Command work the same) and click to add or remove, so you select several together. A group and a part inside it are not selected together. Drag to select an area.
  - Point: click one spot to select that point and the parts overlapping it (top first).
  - Move parts: drag a selected part or group to move it. When you let go, the screen sends `move` in `part.place`. For a part inside groups, the screen undoes the rotation and scale of the groups around it, so the part moves as far as you dragged in the picture. If you selected several, one operation holds a `part.place` for each part and they move together.
  - Pan: drag to move the picture. Hold Space or the middle button and drag to pan in any tool.
  - Color: change the fill and stroke color of the selected shapes (`fill` and `stroke` in `part.set`). Groups have no color, so it is off for them. If you selected several, the selected shapes change together.
- **Overlays.** The piece grid (choose a level from 0 to the deepest level of the picture, and piece ids are written when a cell is big enough), nodes (labels as solid lines, target shapes as dashed lines) and the selected area are drawn on a layer apart from the picture's SVG. They are not in the saved SVG.
- **Send box.** It floats over the picture panel only while something is selected. This keeps the picture panel the same size (if the size changed, the picture would be fitted again, and clicking the same spot again to go inside would hit a different spot). It appears at the top of the panel, just under the top bar, so you see it first (rawdev 2026-11-25), and at the bottom when the selection is near the top of the panel. It is hidden while you drag parts to move them or drag to select an area, and comes back when you let go. [Send to AI] sends the selection and your words. Enter in the words box also sends. You can send with no words. [×] clears the selection. It does not appear on screens that cannot send (a view-only screen, or an old host that cannot take a selection). Notices appear at the bottom of the screen so they do not cover this box.
- **Selected but not sent.** When the core declares `conceptPick` in `capabilities()`, the screen reports every change of the selection with `setPick({ base, payload, records })` and clears it with `setPick(null)` when the selection is cleared. The shape is the same as `shareSelection` without `role` and `said`. The screen does not wait for an answer, does not report again when only the read base changed, and does not report a selection it has sent (the core removes it and keeps the sent one). The AI reads it in `read_selection` as "not sent", and no notice is sent. On an old host without `conceptPick`, the screen does not call it. The send box shows "Not sent to AI yet." and [Tool help] says "Selecting alone does not tell AI."
- **Mark pen.** The pen icon right after the tools draws marks over the picture to show AI "here, like this" (30 colors, a width, a freehand pen or straight lines; Esc drops the line being drawn, then turns the pen off). It is the shared screen module `packages/mark-pen`, copied into `ui/index.html` between `mark-pen:begin` and `mark-pen:end` by `build.mjs`. Marks are not part of the picture: they are never operations, never in the work, its history or the saved SVG and PNG. They are kept in picture units on their own layer, drawn again after zooming and moving, and cleared when another picture starts or its size changes. While the pen is on, selecting and moving parts stop and the send box waits. The screen puts the marks into `payload.marks` of what it picks (`setPick`) and sends (`shareSelection`); with nothing selected it sends them alone as `kind: "marks"`. Each mark carries `over: { parts, nodes }`, the shapes drawn on top under it and the nodes it touches, and those ids go into `records`. `describeSelection` writes the marks for AI (`src/marks.ts`), and `aiGuide` says that a mark is the person's explanation. The pen's color, width and mode are kept with the host's view state when the host has it.
- **Right panel.** It starts hidden and opens with [Parts and info] on the top bar. It has picture information, the selection (id, name, kind, area, the piece that holds it whole), [Name and keep], color, the parts list and the nodes list. The parts list is a tree of groups, and inside the same group what is drawn on top comes first. Only the visible rows are drawn, so it stays fast with 2,000 parts. Click a node in the nodes list to show that place, and you can delete it.
- **Name and keep.** If a part is selected, it changes the name of that part (`name` in `part.set`). If an area or a point is selected, it keeps a label node (`node.add` with `use: "label"`).
- **Redraw.** When the picture changes, the screen reads it again and redraws it, and keeps the zoom, pan, selection and grid level. If a selected part was removed, the selection is cleared. When an operation is rejected, the screen shows the sentence from the logic as it is. On a view-only screen, the buttons that edit are off.

## How the picture is built

- The picture is split into parts. A part is one shape (rectangle, circle, ellipse, line, polygon, path) or a group that holds several parts. Each part has an id that does not change.
- A place that was named and kept is a node. It points at an area, a point or a piece. There are two kinds: a label for something recognized, and a target shape that is set first when an edit takes several steps.
- The AI reads the picture as pieces, each split into four. Pieces are not saved. They are computed from the size of the picture. In one piece the biggest parts are shown in detail up to 80, and the rest are grouped by shape and color to show where they are. The piece math and the character map are in `packages/image-quad` and are bundled at build time.
- The logic computes the area each part takes. The AI can read it even when the screen is closed.

## Output

The logic's `renderOutput` makes an SVG file with the format `svg`. It comes from the same function as the SVG put on the screen. When the core declares `svg` in `output` of `capabilities()`, [Save as SVG file] on the screen is on and sends `format: "svg"` to `saveOutput`. On an old core version that does not declare `svg`, the button is off and shows "This core version cannot save SVG files yet".

The plugin does not make PNG files. The core draws the SVG from `renderOutput` to make them. Only when `output` has `png` do the size list and [Save as PNG] appear, and the screen sends `format: "png"` to `saveOutput` with either `scale` (1, 2, 4, 8) or `size` (pixels of the longest side). Scales whose longest side would pass 4096 are left out of the list. The AI gets the same picture with `read_image`. So the SVG text never points at outside files (this plugin only makes shapes, so there are none).

`renderOutput` also takes a view (`view`). When the AI gives `view` to `read_image`, the core passes it on, and the plugin makes an SVG of one part of the picture only (`viewBox` is that part). The views it takes are the four declared in `views` of `describe()`: a piece (`piece`), a rectangle (`region`), a part (`part`, with `alone` for that part only) and a node (`node`). Each can show more around it with `margin`. The math is all in `src/view.ts`. A wrong value is rejected with `{ error, summary }` instead of giving the whole picture. Saving from the screen does not use `view`.

## Manual and samples

The full manual is [docs/manual.md](docs/manual.md). You read it with the [설명서] (Manual) button in the plugin window of the host screen, and the AI reads it with `read_plugin_manual`. The two files in `samples/` are the history of real works on this screen, exported with `aic export-sample` (Editing the rocket icon, Yard with a cat). Do not edit them by hand. If they need to change, do the work again and export it.

## Tests

```bash
node --import tsx --test packages/image-quad/src/index.test.ts packages/mark-pen/src/index.test.ts packages/plugin-svg/src/logic.test.ts packages/plugin-svg/src/screen.test.ts
```

`screen.test.ts` is part of `npm test`. It runs the screen script in a fake DOM, and the real core engine answers the concept reads and operations. Clicking through the screen in a real browser is done by the two scripts in `check/`. They are not part of `npm test` and need Edge or Chrome (`AIC_BROWSER`). To keep screenshots, put a folder in `AIC_SHOTS`.

```bash
node --import tsx packages/plugin-svg/check/screen.check.mjs   # fake host (port 4481), also measures speed with a 2,000-part picture
node --import tsx packages/plugin-svg/check/core.check.mjs     # real core and real host screen (port 4491, in-memory SQLite)
```
