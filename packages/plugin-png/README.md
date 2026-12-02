# PNG Image (aic.png)

An AIC concept screen where the person and the AI look at and edit one PNG picture together. The design and the decisions are in [docs/en/plugins/png-editing.md](../../docs/en/plugins/png-editing.md) (Korean).

## What it does

- The person puts the picture file (PNG) on the screen, by choosing a file, dragging it in, or pasting it. More picture files can be added as pieces. The AI does not add picture files.
- The original pixels are stored once and never changed. Edits pile up on each piece as "visible area, erased areas, placement, color adjustment", so undo works as it is.
- You select part of the picture with a rectangle, an ellipse, a freehand outline or similar colors, and lift it out as a piece (cut or copy). A lifted piece can be moved, scaled, rotated, have its hue, saturation and brightness changed, be tinted with one color, have its opacity changed, be erased, hidden and named.
- The canvas can be cropped or extended. Piece and region positions are shifted by the same amount, so the picture looks the same except for the cropped part.
- A selected area can be named and kept as a region. Later conversations can point to the same place.
- The AI sees the picture with `read_image`, reads what the person selected (position, size, main colors, pieces it touches) with `read_selection`, and edits pieces by id. The shapes the AI can select on its own are rectangle, ellipse and polygon.
- The result is saved as a PNG file. The logic outputs SVG and the core draws it into a PNG.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| canvas | `cv` | `width`, `height`, `source`, `reason` |
| image | `im` | `name`, `mime`, `width`, `height`, `bytes`, and `file` (a work file id such as `file-3`; the core keeps the bytes) or, in works made before 0.2.0, `data` (base64 of the PNG). Never changed after it is made |
| piece | `pc` | `name`, `image`, `order`, `hidden`, `place`, `clip`, `holes`, `adjust`, `from` |
| region | `rg` | `name`, `shape`, `note`, `auto` |

The operations are `canvas.start`, `canvas.crop`, `piece.add`, `piece.lift`, `piece.erase`, `piece.unerase`, `piece.place`, `piece.adjust`, `piece.set`, `piece.order`, `piece.remove`, `region.add`, `region.set` and `region.remove`. A place is given in one field, `where`, as one of: a region id, a rectangle, an ellipse, a polygon, or a selection shape (PNG) that the screen selected by pixels.

The scopes the AI reads are piece ids, region ids and section ids (`q`, `q.2.3`, the cells of a quad tree). The screen reads work-file pictures with the host's `readFile`, and gets base64 pictures and selection shapes with the scope `data:<image id or selection shape name>`.

## Limits

One picture file is up to 4096 pixels on the long side (PNG, JPEG or GIF; the screen turns WebP into PNG). A work file can be up to the core's limit; a base64 picture from an older host is up to 4MB. Up to 20 picture files, 200 pieces and 200 regions. One piece has up to 8 visible areas and 40 erased areas. A polygon has up to 400 points. One selection shape is up to 800,000 characters, and all base64 data in the state (selection shapes and older base64 pictures) is up to 7,000,000 characters.

## Files

- `src/logic.ts`: operations, checks, what the AI reads, screen data, selection descriptions, output.
- `src/draw.js`: the code that draws the pieces as SVG. It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` copies it into `ui/index.html` between `draw:begin` and `draw:end`. After you change it, run `node packages/plugin-png/build.mjs`.
- `src/shapes.ts`: limits, number and color checks, placement matrices, shape bounding boxes, PNG header reading, selection shape names.
- `src/model.ts`: computes, from the state, the pieces in drawing order with their placement matrices and the rectangles they cover.
- `src/read.ts`: the text the AI reads with `read_concept`.
- `src/view.ts`: the views of `read_image` (a section, a piece, a region or a rectangle).
- `src/samples.ts`: the built-in sample "Apple" (64×64). The picture is made by `check/make-sample.mjs`.
- `ui/index.html`: the screen.
- `src/logic.test.ts`: run by `npm test`. It loads PNGs made by the test, draws the output SVG with resvg and checks it down to the pixels.
