# HWPX document

An AiCommunicator (AIC) plugin for HWPX documents, the file format of the Hangul word processor. You pick an HWPX
file, see its paragraphs, tables and pictures, pick the places to change and tell the AI. The AI changes the text,
table cells and simple character formats, and Save writes a new HWPX file that keeps everything else of the
original as it was.

A personal plugin by rawdev. It is not one of the official AIC plugins and is installed separately. It is not made
by or connected with Hancom Inc.; "Hangul", "Hancom", "HWP" and "HWPX" are trademarks of Hancom Inc.

HWP files (the older binary format) are not read. Save them as HWPX in Hangul first.

The full manual is [docs/manual.md](docs/manual.md). You open it with [Manual] in the plugin window of the AIC screen.

## Supported features

| Feature | Supported | Notes |
| --- | --- | --- |
| Records | yes | One record for each section, paragraph, table, cell, note or text box, and picture. The AI changes them with operations |
| The AI shows a place | yes | `show_on_screen` highlights paragraphs, cells, tables and pictures and scrolls to the first one |
| Focus from an output | no | The plugin makes no text output |
| Sending a selection | yes | Paragraphs, cells, a whole table, pictures, or a piece of text selected with the mouse |
| Data between screens | no | Later, if needed |
| Outputs | no | The new HWPX file is a file of the work that the screen saves with `downloadFile`, not an output of `renderOutput` |
| Playback, one HTML file | no | |
| Files of the work | yes | The original HWPX file and every saved file are files of the work; records hold only their ids |
| Outside data | no | |
| Undo keys | yes | Ctrl+Z and Ctrl+Shift+Z go to the host |

## How it works

- The **screen** reads the HWPX file (a ZIP package of XML files) in the browser, with fflate for the ZIP, and
  sends what it found to the logic once, as one operation, when you open the file. Each paragraph, table and cell
  gets an id, and keeps where it came from in the original XML.
- The **logic** keeps that as records. The AI reads it with `read_concept` and changes it with operations. The
  logic never sees the file.
- **Save**: the screen writes a new file from the original and the records. Entries of the ZIP that did not change
  are copied byte for byte; in a changed XML file, every element that did not change is cut from the original
  text, so attribute order, spaces and namespace declarations stay. `mimetype` stays the first entry, stored
  without compression. Changed paragraphs lose their line layout (`hp:linesegarray`), so Hangul lays them out
  again; `DROP_LINESEGS` in `src/hwpx/write.ts` turns this off. A checker (`src/hwpx/validate.ts`) looks at every
  file before it is saved.

## Build and test

From the root of the AIC source: `npm ci`, then in this folder `npm ci`, `npm run build` and `npm test`. Pack
it with `aic plugin pack plugins/rawdev-hwpx` (from the source: `node --import tsx packages/cli/src/aic.ts plugin
pack plugins/rawdev-hwpx`).

Checks for development, not part of `npm test`:

- `npm run check:screen` clicks through the screen with the real core and Edge or Chrome (or the browser in
  `AIC_BROWSER`; `AIC_BROWSER_FLAGS` adds flags such as `--no-sandbox`): opening a file through the file picker,
  an HWP file, picks, selected text, Send, a change by the AI and Save. Run `npm run build` first.

- `npm run check:review` writes HWPX files to open in Hangul into `check/out/` (one for each kind of change).
- `npm run check:python` opens those files with python-hwpx, another implementation, and compares the text. It is
  skipped when Python or python-hwpx is missing.
- `HWPX_CORPUS_DIR=<folder> npm run check:corpus` reads every `.hwpx` in that folder, writes it back without
  changes and with one change, and checks the results. It is skipped when the variable is not set. Real
  documents are never put in this repository.
- `npm run fixture` makes the test file `fixtures/sample.hwpx` again with python-hwpx (see `fixtures/README.md`).

## Credits

fflate 0.8.4, https://github.com/101arrowz/fflate, Copyright (c) 2026 Arjun Barrett. MIT License, full text in
`ui/THIRD_PARTY_LICENSES.txt`.

The test file is made with python-hwpx (Apache License 2.0) from its blank document; see `fixtures/README.md`.
