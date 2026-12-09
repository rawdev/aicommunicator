# Log

Log (`aic.log`) is a concept screen that shows one log. It is made for saved log files: a server log, the output of a build, or any `.log` or `.txt` file. The AI can also write lines at the end. You search the log, show only errors or warnings, and select lines to send to the AI with your words. Every feature of the screen and common problems are in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with the log. The AI gives `plugin: "aic.log"` to `create_document`.
2. Open a log file with the folder icon at the top right, or drop it on the screen. You can also ask the AI to load a file by its path.
3. Ask the AI to set the format. The AI reads the first lines and sends `format.set`. Until then the lines show as they are.

## Using the screen

- Type in the search box to show only lines with that text. Case does not matter.
- Press [error] or [warn] to show only errors or warnings.
- Click a line to select it. Ctrl+click (Cmd+click on a Mac) adds or removes a line, and Shift+click selects a range. Write what you want in the box under the bar and press Enter or [Send].
- [More] has [Clear all], which asks once more before it clears the log.

The screen shows at most 20,000 lines. For a longer file it shows the last 20,000 lines and says so.

## Formats

The screen does not guess the format. The AI sets it with `format.set`, and the format is saved with the work.

- Presets: `iso`, `space-date`, `syslog`, `access` (5xx is an error, 4xx is a warning) and `json`.
- A custom pattern: a regular expression with the named groups `time`, `level` and `text`. It is checked so that it is safe to run on every line.
- `levels` maps level words to `error`, `warn`, `info` and `debug`. `join` joins lines that do not match, such as stack traces, to the line above.

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| log | `lg` | `format`, `file` (work file id), `lines` (line count of the file), `tail` (last lines of the file), `seq` (number of the next added line) |
| chunk | `lc` | `start` (number of its first added line), `lines` (up to 100) |

The operations are `log.load`, `line.append`, `format.set`, `format.clear` and `log.clear`. The AI only adds lines at the end and never edits lines already there.

## Files

- `src/parse.js`: the formats, the pattern checks and the line parser. It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts this text between `parse:begin` and `parse:end` in `ui/index.html`. After you change it, run `node packages/plugin-log/build.mjs`.
- `src/logic.ts`: operations, validation, the text the AI reads, selection description, export and import.
- `ui/index.html`: the screen. It reads the log file itself and draws only the visible lines.
- `docs/manual.md`: the detailed manual that people and the AI read together.
- `src/parse.test.ts`, `src/logic.test.ts`, `src/screen.test.ts`, `src/exchange.test.ts`, `src/lang.test.ts`: run by `npm test`.
- `check/core.check.mjs`: opens a log file, sets the format, filters and selects lines with the real core and a headless browser (Edge or Chrome). Run it from the repository root with `node --import tsx packages/plugin-log/check/core.check.mjs`. It is not part of `npm test`.
- `check/sample.make.mjs`: makes the two samples in `samples/` with the real core in this process. Run it with `node --import tsx packages/plugin-log/check/sample.make.mjs` after a change that alters what the samples show.
