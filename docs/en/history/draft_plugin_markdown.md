# Draft design for a Markdown plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_markdown.md). The Korean file is the source.

Status: written on 2026-12-16. On the same day rawdev said "Let's make an md plugin. This is an official plugin.", "Support Mermaid as well." and "Talking with the AI is what matters. Pick, then talk.", and decided the four questions in section 9. The first version is made in `packages/plugin-markdown/`.

## 0. Summary

- **Purpose.** The AI writes a Markdown document. The person looks at the drawn document, picks the places to change and talks with the AI about them. It is not an editor (section 1).
- **Storage.** One document is stored as one piece of Markdown text, because Markdown is what the AI writes most easily (section 2).
- **Picking.** The person picks one or more blocks (headings, paragraphs, list items, table rows and cells, code blocks and their lines, quotes, images, math, Mermaid diagrams and the boxes and arrows inside them), dragged text, whole sections or lines of the source. The AI gets the source line numbers and text of what was picked, and the headings it sits under (section 4). This is where this plugin needs the most care.
- **Mermaid and math.** ```mermaid blocks are drawn with the small build that Mermaid publishes (`@mermaid-js/tiny`), and `$...$` and `$$...$$` math with KaTeX. Both go inside the screen file (section 5).
- **Export.** A `.md` file, and an HTML file that opens on its own without scripts (section 7).

## 1. Purpose and scope

1. **What it does.** You polish text written in Markdown together with the AI, such as manuals, design documents, reports and READMEs.
2. **What the person does.** Only looking, picking, sending what was picked, opening a `.md` file and exporting. There are no tools to change the text directly. The person picks and speaks, and the AI changes only that part (the design principle of AIC plugins, rawdev 2026-11-25).
3. **How features are judged.** A feature goes in if the path from the person picking and speaking to the AI changing exactly that place is short and free of mistakes (rawdev 2026-12-16, "Pick, then talk.").
4. **What it does not do.** No direct editing by the person, no PDF making (use the browser's print), no images from outside addresses, no drawing of raw HTML in the source, and no Mermaid mindmap or architecture diagrams.

### An example of use

1. The person says "Write the design document for this feature". The AI writes the whole document with `doc.set`. It has one ```mermaid flowchart that explains the order of steps.
2. The person holds Ctrl, picks two paragraphs of the second section and sends "Shorten these two into one paragraph". The AI gets the line numbers of the two paragraphs, their source text and the heading they sit under, "2. Storage".
3. The AI changes only those lines with `lines.set`. The screen marks the changed block for a moment.
4. The person clicks the box "Check" inside the Mermaid diagram and says "If it fails here, go to retry". The AI gets the source of that block, the id of the box, `C`, and its text "Check".
5. When the person picks HTML in export, a file with the diagrams and math kept as they are appears in the work folder.

## 2. What is stored

- **The whole document in one record.** One record of kind `doc` has `text` (the Markdown text) and `title`. The `output` record that points to an exported file is the same as in other plugins.
- **Why blocks are not split into records.** If blocks were records, the AI would have to match ids every time it writes the document, and the links would go wrong when blocks are joined or split. The person does not change the text, so two sides never change it at the same time. Blocks are worked out from the text each time it is read.
- **Line numbers are the reference.** Picking and operations point to the same place by source line numbers (starting at 1). Line numbers can change with every change, so an operation also takes the current text of the lines it changes (`expect`) and is refused if it differs.
- **Limit.** 1MB per document (UTF-8). This is the same as the limit on the text the AI sends at one time (1MB).
- **Reading the document uses the same code in the logic and the screen.** markdown-it (MIT) works out the blocks and their line ranges. Raw HTML in the source is turned off and shown as text (`html: false`). Tables, strikethrough and task lists (GFM) are turned on.

## 3. The AI's operations and what it reads

| Operation | What it does |
|---|---|
| `doc.set` | Writes the whole document (`text`) and the title (`title`, optional) |
| `doc.replace` | If `find` appears exactly once in the document, it is replaced with `with`. If it does not appear or appears more than once, the operation is refused and the line numbers where it appears are reported |
| `lines.set` | Replaces lines `from` to `to` with `text`. It is refused if `expect` (the current text of those lines) differs. An empty `text` deletes, and `to` equal to `from - 1` inserts before that line |
| `section.set` | Replaces one heading (`heading`, given as text or as a "parent > child" path) and its whole section with `text` |
| `doc.append` | Adds `text` to the end of the document |

- **Reading.** `read_concept` gives the table of contents of headings (with line numbers) and the source with line numbers. What was picked comes from `read_selection` in the form of section 4.3.
- **What to check.** For every operation, the answer lists broken tables, code blocks that are not closed, images that point to a work file that does not exist, and headings with the same text. Mermaid syntax errors cannot be found by the logic, so the screen reports them after drawing (section 5).
- **The AI pointing at a place.** When `show_on_screen` is given a line range, the screen moves to that block and marks it.
- **aiGuide.** It says that when changing text, only the lines the person picked are changed with `lines.set`, and the whole document is written again only when the person says so. When the place the person picked is found by text instead of line numbers, `doc.replace` is used.

## 4. The person's screen and picking

### 4.1 The screen

- The drawn document takes most of the screen. A small bar at the top has only a few icons (table of contents, source view, open `.md`, export, help).
- The table of contents and the source view are folded panels. The source view is Markdown with line numbers, and it scrolls to the same place as the drawn document.
- It is readable in both light and dark mode. The colors of Mermaid and code follow the mode too.
- Code blocks are colored for the same languages as the code viewer plugin (`aic.code-viewer`).

### 4.2 Ways to pick

- **Clicking a block.** Headings, paragraphs, list items, table rows, table cells, code blocks, quotes, images, math blocks and Mermaid diagrams. The innermost block under the click is picked, and clicking the same place again widens it to the next outer block (from a cell to its row, from a row to its table).
- **Several.** Clicking with Ctrl (Cmd on a Mac) adds or removes. Clicking with Shift picks the blocks in a row from the block picked before.
- **A range of text.** Dragging inside a paragraph, a list or a table cell picks only that text. Dragging across several blocks sends the blocks it crosses together with the text before and after.
- **A whole section.** Clicking a heading in the table of contents, or the small mark next to a heading, picks that heading and its whole section.
- **Code lines.** Clicking or dragging the line numbers of a code block picks those lines.
- **Inside Mermaid.** Clicking one box, arrow, or sequence participant or message in a diagram picks it. Clicking an empty part of the diagram picks the whole diagram.
- **Source lines.** In the source view, clicking or dragging the line numbers picks lines.
- What was picked shows on the screen with a border, and the bottom bar shows the count, such as "3 picked", and a clear button. Sending uses the host's send (`setPick`, `shareSelection`).

### 4.3 What the AI gets

For each picked thing it gives the following.

- `kind`: heading, paragraph, list-item, table, table-row, table-cell, code, code-lines, blockquote, image, math, mermaid, mermaid-item, text, section, source-lines
- `lines`: the source line numbers `[from, to]`
- `source`: the source text of those lines
- `path`: the headings it sits under (for example `["2. Storage", "2.1 Limits"]`)
- Depending on the kind: the dragged `text` and a few characters before and after it, the `language` of a code block and the line numbers inside the block, the row and column numbers of a table and the column heading, the Mermaid diagram type and the id and text of what was picked, and the error if the Mermaid diagram could not be drawn

## 5. Mermaid and math

- **Mermaid.** The official library (`mermaid`, 12.4.1) is 5.7MB in one file, which is over the package limit (5MB). So `@mermaid-js/tiny` (3.07MB, MIT), which Mermaid publishes with the same version, goes inside the screen file. What is left out: mindmap and architecture diagrams, and math inside Mermaid. Mind maps are handled by `aic.mindmap`. A diagram that cannot be drawn shows its source and the error in place of the block.
- **Math.** KaTeX (MIT) draws `$...$`, `$$...$$` and ```math blocks. The fonts go in as `data:` addresses.
- **Security.** The screen runs inside the host's CSP (`script-src 'unsafe-inline'`, no outside addresses). Mermaid is set to `securityLevel: 'strict'`. Raw HTML in the source is not drawn. Clicking a link does not open it. Only the address is shown.
- **Telling the AI.** For Mermaid blocks and math the screen could not draw, the error is sent along when that block is picked. If the host has a way to tell the AI what the screen drew, that is used too.

## 6. Images and work files

- An image that uses a work file id as its address, like `![description](file-3)`, is fetched by the screen with `readFile` and shown. The AI puts the file in with `add_file` and writes its id in the text.
- Images with an outside address (`http`) or a relative path cannot be loaded, so the description text and the address are shown in a box.

## 7. Opening files and export

- **Opening a `.md`.** When the person picks a `.md` file with `pickFile`, the document is replaced with that text. If the document is not empty, the screen first asks whether to replace it.
- **`.md` export.** `renderOutput` in the logic gives the source as it is.
- **HTML export.** Mermaid and KaTeX run only in the browser, so the screen makes it. It is one file with the drawn document, the Mermaid SVG, and the KaTeX text and CSS, with no scripts in it. The screen makes a work file with `addFile` and puts it in the work folder with `downloadFile`.
- **To other screens.** `exportData` and `importData` are decided in the next version.

## 8. First version

- The storage of section 2, the operations of section 3, the screen and picking of section 4, Mermaid and math of section 5, the images of section 6, and opening and export of section 7.
- Next version candidates: exchanging with other screens, several documents, and extended syntax such as footnotes and definition lists.

## 9. Decided (rawdev, 2026-12-16)

1. **The plugin id is `aic.markdown`**, and the screen title is "Markdown". It is an official plugin, so it goes into the install package.
2. **Mermaid is drawn by putting the library into the screen.** Reusing the code of the flowchart plugin would be small, but it draws only flowchart and sequence. Using the tiny build because of size was settled after this decision, once the sizes were measured (section 5).
3. **The person only looks and picks.** This is the same principle as the other official plugins.
4. **The first version has the source view, an open `.md` button, HTML export and math (KaTeX).**

## 10. What was built and checked (2026-12-16)

- `packages/plugin-markdown/` 0.1.0. Differences from the design: the screen also makes the `.md` file (the core's output formats are only html, svg and png). The operations `title.set`, `output.add` and `output.remove` were added. The doc record has a `files` field with the work file ids used by pictures. The picked items and the send box are at the top, as plugin-guide recommends. Picking single items inside Mermaid works only for flowchart and sequence; other diagrams are picked as a whole. `show_on_screen` takes only record ids, so it points at the block that changed last.
- 44 tests (30 of the plugin, 14 of cli), the type check, the docs check and `aic plugin pack` passed (package 1,358,974 bytes; unpacked 10 files, 4,363,289 bytes; ui/index.html 4,036,044 bytes). Packing the same source twice gave the same sha256.
- 19 steps were checked with a temporary core and headless Edge: Mermaid and KaTeX drawn under the CSP, widening from cell to row to table, Ctrl and Shift picks, section picks, code lines, flowchart boxes and arrows, sequence participants and messages, errors of diagrams and math that cannot be drawn, dragging text, source lines, picks that follow the AI's changes, work file pictures, saving `.md` and HTML (no scripts), opening a `.md` with a BOM and CRLF, dark mode.
- Not checked: a real AI chat app, Chrome and Cmd on a Mac, Mermaid kinds other than flowchart and sequence, the screen's drawing time for a 1MB document, the saved file landing in the work folder.
