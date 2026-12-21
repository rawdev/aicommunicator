# Markdown

Markdown (`aic.markdown`) is a concept screen that shows one Markdown document as a page: a design note, a README, meeting notes or a plan. Headings, lists, task lists, tables, colored code, Mermaid diagrams and math are drawn as they will look. The AI writes the document and changes it. You read it, select the places you mean (a paragraph, a table cell, a box in a diagram, a few words, a section or some lines of the source) and tell the AI what to do with them. Every feature of the screen and common problems are in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with a Markdown document. The AI gives `plugin: "aic.markdown"` to `create_document` and writes the document with `doc.set`.
2. Or open a `.md` file with [Open a .md file] at the top right. It replaces the document with one change, so undo brings the old one back.
3. Select what you want to change, write what you want in the box under the bar and press Enter or [Send].

## Using the screen

- Click a block to select it: a paragraph, a list item, a table cell, a code block, a diagram or a formula. Click it again to select what holds it, such as the row and then the whole table.
- Ctrl+click (Cmd+click on a Mac) adds or removes a block, and Shift+click selects the blocks between two.
- The § button next to a heading selects its whole section. Drag over words to select a few words. Drag over the line numbers of code to select code lines.
- In a flowchart, click a box or an arrow, and in a sequence diagram a participant or a message. Click it again to select the whole diagram.
- The two icons on the left of the bar open the outline and the source with line numbers. Drag over line numbers of the source to select lines, or click a heading of the outline to select its section.
- To keep the document and a `.md` file in the work folder the same, link them in the work folder dialog or ask the AI. Then [Sync] above the screen brings in edits made in another editor, or writes the document to the file. See the [manual](docs/manual.md).
- [Save] saves the document as a `.md` file or as one HTML page that opens on its own, without scripts. The file is kept with the document as a saved file.

The screen sends nothing to the internet: links do not open on the screen, and pictures from web addresses are not loaded. Pictures come from the work's files, written as `![description](file-3)`.

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| doc | `md` | `title`, `text` (the whole Markdown text, up to 1 MB in UTF-8), `files` (work file ids that the text uses as pictures) |
| output | `ex` | `file` (work file id), `format` (`md` or `html`), `name` |

There is one doc record. Blocks are not stored; the logic and the screen compute them from the text each time with the same code.

The operations are `doc.set`, `title.set`, `lines.set`, `doc.replace`, `section.set`, `doc.append`, `output.add` and `output.remove`. The AI changes the document by line numbers of the source. Line numbers move with each change, so `lines.set` also takes the current text of the lines (`expect`) and refuses the change when the lines are different now.

## Files

- `src/md.js`: the Markdown model (blocks, headings, sections, things to check) on top of markdown-it. It is plain JavaScript without types, and the logic and the screen use the same file.
- `src/logic.ts`: operations, validation, the text the AI reads, the selection description.
- `screen/`: the sources of the screen. `screen/page.mjs` puts them together with KaTeX (with its fonts), Mermaid and markdown-it into `ui/index.html`, and the code colors come from `packages/plugin-code-viewer`. After you change `src/md.js` or `screen/`, run `node packages/plugin-markdown/build.mjs`.
- `ui/index.html`: the built screen, kept in the repository like the other packages. The licenses of the libraries inside it are in `ui/THIRD_PARTY_LICENSES.txt`.
- `docs/manual.md`: the detailed manual that people and the AI read together.
- `src/md.test.ts`, `src/logic.test.ts`, `src/screen.test.ts`: run by `npm test`.
- `check/core.check.mjs`: draws a document with diagrams and math, selects blocks, cells, sections, code lines, words, diagram boxes and source lines, sends them, saves `.md` and HTML and opens a `.md` file, with the real core and a headless browser (Edge or Chrome). Run it from the repository root with `node --import tsx packages/plugin-markdown/check/core.check.mjs`. It is not part of `npm test`.
- `check/sample.make.mjs`: makes the two samples in `samples/` with the real core in this process. Run it with `node --import tsx packages/plugin-markdown/check/sample.make.mjs` after a change that alters what the samples show.
