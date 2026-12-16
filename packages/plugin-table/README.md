# Table & Chart (aic.table)

An AIC concept screen where a person and the AI look at the same data: tables the AI makes and charts drawn from them. The design and decisions are in [docs/en/plugins/table.md](../../docs/en/plugins/table.md).

## What it does

- The AI makes the tables: columns (key, name, type `number`, `text`, `date` or `bool`, optional unit) and rows, given as JSON rows or as CSV text. A value that does not match its column type is kept and marked, not rejected.
- The AI draws charts of a table: `bar`, `hbar`, `line`, `area`, `pie`, `donut`, `scatter` and `bubble`, with several y columns, a group column (one series per value), a size column (bubble) and stacking (bar, hbar, area). Eight default colors are colorblind-safe.
- The person does not edit, sort or filter on the screen; the rows always show in table order. Sorting is the AI's `rows.sort`, and filtering is the AI choosing the rows to show (`rows.set`, or `source.set` with the whole data in a file). The person selects cells, rows, columns, bars, points, slices or series, several at once and of different kinds together (Ctrl or Cmd adds, Shift extends a range, dragging selects a range of cells), and sends that to the AI with a few words. What is selected in the table is marked in the chart, and the other way round.
- The chart on the screen is drawn at the size of its box, so its text stays at 11px or more, and it is drawn again when the box changes size. Saved pictures keep the fixed size of 800 by 480.
- Large data stays in a CSV file of the work. The AI writes it in the screen's folder, adds it with `add_file`, puts a part it chooses in the table (the first rows, every n-th row, a sample, totals per group, anything) and says how it chose with `source.set`. The screen shows "Showing 2,340 of 2,340,112 rows: every 1,000th row" above the table and under its charts. Any work file can be the whole data, also one another screen added.
- The person saves a table as CSV (UTF-8 with BOM, CRLF, opens in spreadsheet programs) and a chart as SVG or PNG (white or transparent background). Files go into this screen's folder in the work folder through the host's `downloadFile` and `saveOutput`. A table with a whole data file saves that file as it is.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| table | `tb` | `name`, `columns` (`[{ key, name, type, unit }]`), `note`, `source` (`null` or `{ file, rows, shown }`), `csv` (`null` or `{ file, digest }`) |
| rows | `rw` | `table`, `part`, `rows` (a list of rows in column order), `digest`. The rows of a table are split into parts of about 5,000 cells, so changing one cell rewrites one part |
| chart | `ch` | `name` (the title when the AI gives only a title), `table`, `kind`, `x`, `y`, `group`, `size`, `stacked`, `title`, `xLabel`, `yLabel`, `colors`, `order` |

The operations are `table.add`, `table.csv`, `table.set`, `table.remove`, `rows.set`, `rows.append`, `rows.update`, `rows.remove`, `rows.sort`, `source.set`, `source.clear`, `csv.set` (for the screen), `chart.add`, `chart.set`, `chart.order` and `chart.remove`.

Limits: 20 tables and 40 charts on one screen, 100 columns and 5,000 rows per table, 200,000 cells on one screen, 1,000,000 characters of CSV text in one operation, 5,000 cells in one `rows.update`, 8 y columns and 24 series per chart.

The AI reads the text with `read_concept` (column summaries, the first 20 rows as CSV, and what each chart draws and could not draw; a table or chart id as a scope reads that table). `read_content` with the view `{ table, offset, limit }` reads up to 2,000 rows as CSV, and with `{ chart }` the values a chart uses and its picture. `read_image` takes the view `{ chart, background? }`. The output is `svg` (chart pictures; the core makes `png` from it).

## Time limit of the logic

The logic runs in the core's isolated runner with 10 seconds per call (2 seconds when the limits below were set), and it gets the whole state (every row of every table) on each call. That is why a screen holds at most 200,000 cells. Without a view, pictures stop at 50,000 estimated points or 900,000 bytes (the first chart is always drawn), and `read_concept` counts the points of charts up to 200,000 and says which ones it did not count. Lines and areas keep the first, lowest, highest and last point of each pixel column. The heaviest screen allowed by the limits is checked in `src/logic.test.ts` through the real runner, including `rows.sort` of a 5,000-row table by a number, a date and a text column.

## Files

- `src/chart.js`: the chart computation (series, axes, the SVG element tree and text, CSV text). It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts it into `ui/index.html` between `chart:begin` and `chart:end`. After changing it, run `node packages/plugin-table/build.mjs`.
- `src/chart.d.ts`: its types.
- `src/logic.ts`: operations, checks, AI reading, selection descriptions, output, `describe()`.
- `src/values.ts`: input checks and limits. `src/csv.ts`: reading CSV text. `src/model.ts`: tables, row parts and charts in order with digests. `src/read.ts`: the text the AI reads.
- `ui/index.html`: the screen. `ui/icon.svg`: the icon.
- `docs/manual.md`: the detailed manual that people and the AI read together.
- `src/logic.test.ts`, `src/screen.test.ts`, `src/lang.test.ts`: run by `npm test`, or `node --import tsx --test packages/plugin-table/src/*.test.ts`.
- `check/core.check.mjs`: the screen on a real core in a headless browser (`AIC_NO_BROWSER=1 node --import tsx packages/plugin-table/check/core.check.mjs`).
