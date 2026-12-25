# Note

Note (`aic.note`) is a concept screen that shows one note: a single page, 800 px wide (or 400 px, to read on a phone), that grows in length. The AI writes the note as blocks (text with inline Markdown, headings, math, tables, charts, pictures and dividers) and corrects it like a teacher marks a page: replace, insert, delete, comment, underline and hand-drawn lines. You accept or dismiss each correction, select the places you mean (a few words, part of a formula, a table cell, a row, a chart value, a correction or a drawing) and tell the AI what to change. The note has two drawing layers: the AI draws freely on its layer, and what you draw with the pen (finger, stylus or mouse) is saved in your layer. The note is saved as one HTML page that opens on its own and fits in another page with an iframe, or as a PNG picture. Every feature of the screen is in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with a note. The AI gives `plugin: "aic.note"` to `create_document` and writes the note with `block.add` steps.
2. Ask the AI to check or correct something. The corrections show in color on the note and as cards in the right margin. On a phone, press a number on the note to open its card at the bottom.
3. Press [Accept] or [Dismiss] on each card, or select a place, write what you want in the box next to it and press Enter or [Send].
4. Press [Pen] to draw on the note. Each line is saved in your layer; select a line to send it to the AI or to delete it.
5. Save the note with [Save] as an HTML page or a PNG picture, with or without the corrections and drawings.

The screen sends nothing to the internet: links do not open on the screen, and pictures come only from the work's files.

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| note | `nt` | `title`, `width` (800 or 400; notes without it are 800) |
| block | `bk` | `kind`, `order` and the fields of its kind: `text`, `level`, `tex`, `columns` and `rows`, `chart` and `table`, `file`, `alt`, `width`, `caption` |
| mark | `mk` | `block`, `anchor` (where it is, with the quoted text), `kind`, `text`, `where`, `comment`, `strokes`, `state` (open, accepted or dismissed) |
| stroke | `sk` | `layer` (`ai` or `me`), `block`, `color`, `width`, `mode` (`free` or `lines`), `closed`, `points` (px from the top left of the block), `created` (optional) |
| output | `ex` | `file` (work file id), `format` (`html` or `png`), `name` |

The operations are `note.set`, `block.add`, `block.set`, `cells.set`, `block.move`, `block.remove`, `mark.add`, `mark.update`, `mark.remove`, `mark.accept`, `mark.dismiss`, `stroke.add`, `stroke.remove`, `stroke.attach`, `stroke.clear`, `output.add` and `output.remove`.

A correction stores the text it marks. When the block changes, the correction keeps its place if that text is still there, and is shown as lost otherwise. Nothing is guessed. Accepted and dismissed corrections are kept, and the screen shows them again when you switch them on.

The width of a note (0.3.0) is set with `note.set` while the note has no blocks. Later it cannot change, because lines would break at other words and drawings would leave their places. A block is 704 px wide in an 800 px note and 368 px in a 400 px note. A block and a stroke made in a 400 px note keep `page: 400`, and a note that has blocks takes its width from them, so undo, restore and the merge of two people cannot give the blocks another width. A stroke that lost its block keeps the points of its old width, so `stroke.attach` asks for new points when the note has another width now.

A stroke (added in 0.2.0) is attached to a block and moves with it. When the block is removed, the stroke is kept as lost and is not drawn. The plugin contract does not tell the logic who sent an operation, so every stroke operation names its `layer`, and an operation changes only strokes of that layer. The screen always sends `me` for the person's pen, and the AI's documents tell it to send `ai`. Showing or hiding a layer is view state of the screen, not part of the work. Notes made with 0.1.0 have no strokes and open as before.

## Files

- `src/note.js`: the shapes and limits shared by the logic and the screen: kinds, column types, table cells, the data of a chart, and whether a correction still finds its place.
- `src/inline.js`: the inline Markdown of text blocks, with the position of each piece in the source.
- `src/logic.ts`: operations, validation, the text the AI reads, the selection description and `export_data`.
- `screen/`: the sources of the screen. `screen/strokes.js` draws the drawing layers for the screen and the saved files, and `screen/view.js` keeps the view state (pen settings, shown layers, and whether corrections and closed corrections show). `screen/fit.js` makes wide tables and formulas of a 400 px note smaller to fit, and `screen/touch.js` handles two fingers (zoom and move) and tells a finger from a stylus while the pen is on. `screen/page.mjs` puts them together with KaTeX (with its fonts) and the font of notes 400 px wide into `ui/index.html`. `screen/font.js` loads that font, and `screen/lines.js` keeps the line breaks the same on every device and in the saved files. Charts use the chart code of `packages/plugin-table`, the pen is `packages/mark-pen`, and saved HTML pages are made with `@aic/plugin-sdk/html-page`. After you change `src/` or `screen/`, run `node packages/plugin-note/build.mjs`.
- `ui/index.html`: the built screen, kept in the repository like the other packages. The licenses of KaTeX and of the font inside it are in `ui/THIRD_PARTY_LICENSES.txt`.
- `fonts/pretendard/`: the font Pretendard 1.3.9 (SIL Open Font License 1.1) as npm gives it, in slices. `SOURCE.txt` says where the files come from.
- `check/font.check.mjs`: compares the line breaks at several device scales, in the saved HTML and in the PNG. It needs Edge or Chrome and is not part of `npm test`.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless Edge or Chrome. `check/sample.make.mjs` makes the samples.

## Tests

```
node --import tsx --import ./tests/test-env.mjs --test "packages/plugin-note/src/*.test.ts"
node --import tsx packages/plugin-note/check/core.check.mjs
```
