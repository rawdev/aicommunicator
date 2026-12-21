# Note

Note (`aic.note`) is a concept screen that shows one note: a single page, 800 px wide, that grows in length. The AI writes the note as blocks (text with inline Markdown, headings, math, tables, charts, pictures and dividers) and corrects it like a teacher marks a page: replace, insert, delete, comment, underline and hand-drawn lines. You accept or dismiss each correction, select the places you mean (a few words, part of a formula, a table cell, a row, a chart value or a correction) and tell the AI what to change. The note is saved as one HTML page that opens on its own and fits in another page with an iframe, or as a PNG picture. Every feature of the screen is in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with a note. The AI gives `plugin: "aic.note"` to `create_document` and writes the note with `block.add` steps.
2. Ask the AI to check or correct something. The corrections show in color on the note and as cards in the right margin.
3. Press [Accept] or [Dismiss] on each card, or select a place, write what you want in the box next to it and press Enter or [Send].
4. Save the note with [Save] as an HTML page or a PNG picture, with or without the corrections.

The screen sends nothing to the internet: links do not open on the screen, and pictures come only from the work's files.

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| note | `nt` | `title`, `width` (800) |
| block | `bk` | `kind`, `order` and the fields of its kind: `text`, `level`, `tex`, `columns` and `rows`, `chart` and `table`, `file`, `alt`, `width`, `caption` |
| mark | `mk` | `block`, `anchor` (where it is, with the quoted text), `kind`, `text`, `where`, `comment`, `strokes`, `state` (open, accepted or dismissed) |
| output | `ex` | `file` (work file id), `format` (`html` or `png`), `name` |

The operations are `note.set`, `block.add`, `block.set`, `cells.set`, `block.move`, `block.remove`, `mark.add`, `mark.update`, `mark.remove`, `mark.accept`, `mark.dismiss`, `output.add` and `output.remove`.

A correction stores the text it marks. When the block changes, the correction keeps its place if that text is still there, and is shown as lost otherwise. Nothing is guessed.

## Files

- `src/note.js`: the shapes and limits shared by the logic and the screen: kinds, column types, table cells, the data of a chart, and whether a correction still finds its place.
- `src/inline.js`: the inline Markdown of text blocks, with the position of each piece in the source.
- `src/logic.ts`: operations, validation, the text the AI reads, the selection description and `export_data`.
- `screen/`: the sources of the screen. `screen/page.mjs` puts them together with KaTeX (with its fonts) into `ui/index.html`. Charts use the chart code of `packages/plugin-table`, the pen is `packages/mark-pen`, and saved HTML pages are made with `@aic/plugin-sdk/html-page`. After you change `src/` or `screen/`, run `node packages/plugin-note/build.mjs`.
- `ui/index.html`: the built screen, kept in the repository like the other packages. The license of KaTeX inside it is in `ui/THIRD_PARTY_LICENSES.txt`.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless Edge or Chrome. `check/sample.make.mjs` makes the samples.

## Tests

```
node --import tsx --import ./tests/test-env.mjs --test "packages/plugin-note/src/*.test.ts"
node --import tsx packages/plugin-note/check/core.check.mjs
```
