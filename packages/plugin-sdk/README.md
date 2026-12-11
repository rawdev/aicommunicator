# AIC plugin SDK (@aic/plugin-sdk)

Shared helpers and types for the logic of AIC plugins. The official plugins in this repository import it, and the core uses the same types and helpers. The package is private: it is not published to npm. A plugin bundles what it uses into its single logic file at build time (for example with esbuild), because the logic runs in an isolated runner that cannot load other files.

To make a plugin, read the plugin guide first: [packages/cli/plugin-guide.md](../cli/plugin-guide.md). You can also print it with `aic plugin guide`. The guide is the contract. This package only gives you its types and a few helpers.

## What it exports

`@aic/plugin-sdk` (`src/index.ts`):

- **Order values.** `orderBetween(left?, right?)` makes an order value that sorts between two sort keys, whatever new id is added to it. `sortKey(order, id)` makes the sort key, and `boundAfterOrder(order)` gives the left bound to use when the id is still a temporary name.
- **Marks in text.** `Segment` is the stored form of text with marks such as `[Tom](n1)`. `parseMarks(text)` splits text into plain text and marks, `formatMarks(segments, names)` writes segments back as text for the AI, and `plainText(segments, names)` writes them without marks for people. `MarkNames` tells them the current names.
- **Editing part of a text** (`src/text-edits.ts`). An operation can take `edits: [{ find, replace, all? }]` so that the AI changes part of a long text without sending all of it. `readTextEdits(value)` checks that input (a non-empty list of up to `TEXT_EDITS_MAX` edits, no unknown fields). `applyTextEdits(text, edits)` applies the edits in order, each to the result of the one before: without `all`, `find` must match exactly one place, and with `all: true` every place is replaced. It returns the new text and, for each edit, a short `snippet` of the changed place, or the first failing edit with the reason (`not_found`, `not_unique`, `empty_find`) and the number of matches. Nothing is applied when one edit fails. `textEditFailText(fail, reread)` writes that failure as a sentence for the AI, and `textSnippet(text, start, end)` makes the short one-line text around a place (at most `SNIPPET_MAX` characters). The core uses them for `core.memo.edit` and `core.intent.edit`.
- **The logic contract.** The types `PluginLogic`, `Description`, `OperationDescription`, `ViewDescription`, `StateSnapshot`, `WorkFileFacts`, `CallContext`, `PlanResult` (`PlanOk`, `PlanFail`), `Violation`, `ProjectResult`, `ProjectFail`, `GenerationPrep`, `SelectionCandidates` and `SelectionDescription`.
- **Testing.** `checkDeterministic(run, serialize)` runs the same input twice and tells you whether the result is the same. Plugin logic must be deterministic.

`@aic/plugin-sdk/sequence` (`src/sequence.js`, types in `src/sequence.d.ts`):

- The shared playback module for screens that fold and unfold, such as the mind map and the tree. It checks a playback sequence (`checkSequence`), makes its timeline (`sequenceTimeline`), turns it into one moving SVG without scripts (`animatedSvg`), gives the screen a recorder for what the person unfolds, folds and zooms (`createRecording`), and turns a recording into a first sequence (`sequenceFromRecording`). It also exports `SEQUENCE_GUIDE`, `SQ_EASES`, `SQ_SECONDS`, `SQ_LIMITS` and `SQ_PREFIX`.
- The file has no imports, so a screen can hold a copy of it between `// sequence:begin` and `// sequence:end`, and a plugin outside this repository can copy the file into its own folder. Section 3.10 of the plugin guide explains how to use it.

`@aic/plugin-sdk/html-page` (`src/html-page.js`, types in `src/html-page.d.ts`):

- The shared parts of one HTML file that opens by itself (`renderOutput` with format `html`), and of a page that holds several screens. The rule: the script that runs in the file is fixed code made at build time, and text of the work goes only into escaped markup or the JSON data block of a part.
- For the logic: `htmlPart` makes one part (a `<section data-aic-part>` with its toolbar, the still picture and the JSON data block) and `htmlPage` makes the page around parts and text, with each plugin's script and CSS once and a Content-Security-Policy that lists the sha256 of every script. `htmlText`, `htmlJson`, `htmlComment` and `htmlCsp` are the escaping and policy helpers they use.
- For the browser, between `// htmlview:begin` and `// htmlview:end`: `htmlViewParts` starts every part of one plugin on the page, `htmlViewZoom` adds zoom and move (wheel, two fingers, drag, `+`, `-` and fit) to a part whose stage holds an `<svg>` or an `<img>`, and `htmlViewData` and `htmlViewButton` read the data block and find a toolbar button. A part inside a page takes the wheel only after a click inside it or with Ctrl (Command); a part that fills the window takes it at once. The file has no imports.

`@aic/plugin-sdk/html-script` (`src/html-script.js`, node only):

- `writeHtmlScript(out, { parts, start })` joins the text between marker lines of several files into one fixed script, wraps it in one function, and writes it with its sha256 to a source file that the logic imports, only when the text changed. `makeHtmlScript` returns the same without writing, for a test that compares it with the file. `htmlRegion` cuts the text between one pair of markers.

`@aic/plugin-sdk/html-picture` (`src/html-picture.js`):

- `htmlPicturePart({ src, width, height, title })` is a ready-made part for a screen that only has a picture: it puts a base64 `data:` picture (svg, png, jpeg, gif or webp), or a percent-encoded svg address (`data:image/svg+xml;charset=utf-8,...`, which the core uses when it puts a screen whose picture uses files of the work into an HTML design page), in an `<img>` with the same toolbar and rules. Its fixed script is made by `build.mjs` in this folder into `src/html-picture-source.js` and is also exported as `HTML_PICTURE_SCRIPT` with `HTML_PICTURE_SCRIPT_SHA256`. Run `node packages/plugin-sdk/build.mjs` after changing `src/html-page.js` or `src/html-picture.js`. `npm run build:plugin` runs it too, because it runs every `packages/plugin-*/build.mjs`, but in the order of the folder names, so a plugin folder that sorts before `plugin-sdk` and bundles the picture part is built before it. Run this build first when you change those files.

Section 3.11 of the plugin guide explains how to use the three.

`@aic/plugin-sdk/links` (`src/links.js`, types in `src/links.d.ts`):

- Shows record links inside a plugin screen. A link (core record `link`, ids `lnk1`, `lnk2`, ...) points from one record to records on other screens of the same work; the AI makes it with `core.link.add`. The screen reads links with the host call `readLinks`, which a host answers when `capabilities()` has `links: true`. `readLinks({})` gives every link from a record of this screen with target counts per screen; `readLinks({ record })` gives the links from that record with the text of the targets per screen, the same narrowed text the AI gets from `read_concept` with `link`. A link whose text is over the limit comes with `large` and no text. Read again when the screen gets a `change` event.
- `linksByRecord(read)` maps each source record to its links (for a small mark), `linksCountLine(link)` writes "Story: 2 records", and `linksBlock(document, link, { open, detail, words, onToggle })` makes a collapsed block (the label and the count line) that shows the text per screen when open. The screen keeps which blocks are open. `words` takes translations of `LINKS_WORDS`. The file has no imports, so a screen holds a copy between `// links:begin` and `// links:end`, as the tree does.

## Tests

```bash
node --import tsx --test packages/plugin-sdk/src/index.test.ts packages/plugin-sdk/src/text-edits.test.ts packages/plugin-sdk/src/sequence.test.ts packages/plugin-sdk/src/html-page.test.ts packages/plugin-sdk/src/html-script.test.ts
```

`src/html-page.test.ts` also checks that `src/html-picture-source.js` matches its sources, runs the browser code in a fake document, and runs the logic side in QuickJS, the runner of the core.
