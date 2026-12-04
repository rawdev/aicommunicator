# Table and chart plugin design (aic.table)

> English translation of [the Korean original](../../ko/plugins/table.md). The Korean file is the source.

A screen where people and the AI look together at data tables the AI made and at charts drawn from those tables. People pick cells, rows, columns, or the bars, points or series of a chart and send them to the AI with a few words. The AI decides what is in the tables and how the charts look; the plugin only shows them and shares what was picked. The computation that draws the charts is one file, `src/chart.js`, and the logic (the pictures the AI sees, SVG saving) and the screen use the same text.

## 1. What rawdev decided (2026-12-04)

- One plugin does both tables and charts. The id is `aic.table`, the screen name in English is "Table & Chart", and the folder is `packages/plugin-table`. One screen holds several tables and several charts made from them (as recommended).
- Charts in the first version: bars (vertical, horizontal, stacked), line, area, pie, donut, scatter and bubble. Histograms, heat maps and bar-and-line combinations are not included.
- The AI puts data in as column definitions (name, type) and JSON rows, and can also put in whole CSV text. People do not edit cells. They sort and filter (only their view changes), and pick cells, rows, columns, or the bars, points or series of a chart to send to the AI (as recommended).
- Export: tables as CSV, charts as SVG and PNG. Charts are drawn directly as SVG without outside libraries. Files are saved into this screen's folder in the work folder (`aic-screens/aic.table/<instance id>/`).
- Make a CSV save feature. When the data is very large, only a part is shown on the screen and the whole is kept on this computer as CSV (rawdev "if the data is very large, show only part of it on the screen and let it be saved locally as csv").
- The AI chooses how to show a part (rawdev "let the AI choose how to show only part of it"). The first rows, the last rows, one every n rows, a random sample, rows that match a condition, the top few, grouped totals: the AI picks any method and writes the method down in words. The plugin does not limit the methods to a fixed list.
- `"workFolder": "required"` is not set. A folder is needed only for large data, and when the AI reads `describe_document` the core sets a default folder.
- Data from another screen is moved by the AI, or the screens point to the same work file id together. A feature for plugins to exchange data directly is not opened in the core (rawdev 2026-12-04).

## 2. What is shown and what is shared

The AI sees three things.
1. Text (`project`): for each table its name, columns (name, type, unit), row count, and, when there is a whole data file, that file's name, the total row count and how the shown part was chosen; the minimum, maximum and mean of number columns, the number of distinct values of text columns, and the first 20 rows. For each chart its kind, the table it uses, and its x, y, size and group columns.
2. Pictures: chart SVGs that `read_image` and `read_content` take (the view `{ chart }`, or every chart in order without it).
3. What the person picked: the selection description (section 9).

All rows are read as CSV text with `read_content` and the scope `table:<table id>` (read in pieces with `offset` and `limit`).

## 3. Data

### 3.1 Table (record `table`)

```json
{
  "name": "Monthly sales",
  "columns": [
    { "key": "month", "name": "Month", "type": "date" },
    { "key": "region", "name": "Region", "type": "text" },
    { "key": "sales", "name": "Sales", "type": "number", "unit": "USD" }
  ],
  "note": "Numbers from the 2026 report",
  "source": null,
  "csv": null
}
```

- A column's `type` is `number`, `text`, `date` (ISO 8601 text: `2026-03`, `2026-03-01`, or with a time) or `bool`. An unknown type is treated as `text` (not rejected).
- `key` is English letters, digits, `_` and `-`. If it is left out it is made from the name.
- Cell values: numbers, text, true and false, `null` (empty). A value that differs from its column type is not rejected but kept as it is, and the text and the screen mark it as "does not match".

### 3.2 Rows (record `rows`)

Rows are kept per table in one or more part records as an array of arrays (`{ table, part, rows: [[...], ...] }`). Parts are split so that they fit in the text limit of one operation (1MB) and the time of one logic call (2 seconds). The part size and the screen-wide limits (rows, cells) are measured with QuickJS during implementation and written in section 13. The starting point is 5,000 rows per table and 200,000 cells per screen.

### 3.3 Large data (the table's `source`)

Data over the limits is not put in the table whole.

1. The AI writes the whole data as a CSV file into this screen's folder (this screen's `screen_folder.full_path` in `describe_document`). It does not use a temporary folder.
2. It adds the file to the work with `add_file`. Over 10MB, the core uses it where it is.
3. The AI chooses the part to show, puts those rows in the table, and sends `source.set { table, file, rows: <total row count>, shown: "<how it was chosen>" }`. Examples: "every 1,000th row", "first 500 rows", "the 50 regions with the highest sales", "daily totals of the hourly data".
4. The screen shows "Showing 2,340 of 2,340,112 rows: every 1,000th row" and the file name above the table. Charts are drawn from the shown part, with the same line in small text under the chart. The `project` text and the selection description also say that it is the shown part.

Plugin logic cannot read the bytes of a file. So the choosing is done by the AI, which can read the file. An AI without a shell can only see the beginning of a text file through `read_content`, so in that case it shows the first rows and says so (written in the aiGuide).

The `file` of `source.set` accepts any file of the work. It does not have to be a file this screen added; it can point directly to the file id of a CSV another screen added to the work (for example query results) (rawdev 2026-12-04). The core lets a screen download only the files its records point to, so once `source.set` points to the file, this screen's [Save CSV] also saves that file as it is. There are two ways to show another screen's data on this screen: the AI reads the rows and moves them into a table of this screen (`table.add`, `table.csv`, `rows.set`), or a table of this screen points to the same file id. There is no feature for plugins to exchange data directly (section 1).

### 3.4 Chart (record `chart`)

```json
{
  "name": "Sales by month",
  "table": "<table id>",
  "kind": "line",
  "x": "month",
  "y": ["sales"],
  "group": "region",
  "size": null,
  "stacked": false,
  "title": "Sales by month",
  "xLabel": null,
  "yLabel": "USD"
}
```

- `kind`: `bar` (vertical bars), `hbar` (horizontal bars), `line`, `area`, `pie`, `donut`, `scatter`, `bubble`. Only what this computation draws is accepted; other names are rejected with the list of kinds it can draw. Common other names (`column`, `barh`, `doughnut`, `point`) are changed when stored.
- `y` is several columns (several series). `group` splits a series per value of one text column. `stacked` stacks bars and areas.
- For pie and donut, `x` is the names and the first `y` column is the values. For scatter, `x` and `y` are number columns; for bubble, `size` is a third number column.
- Colors are eight fixed colors in series order (ones that stay distinct for color blindness), reused when there are more. The AI can give series colors with the chart's `colors`.

## 4. Operations

Names are refined during implementation but cover the following.

| Operation | What it does |
| --- | --- |
| `table.add`, `table.set`, `table.remove` | Make a table, change its name, columns and note, remove it (whether to remove its charts too is said in the rejection text, and done with `cascade`) |
| `rows.set` | Replace all rows of a table. `rows` (a JSON array of arrays, or an array of objects keyed by column key) or `csv` (CSV text, the first line is the header) |
| `rows.append`, `rows.update`, `rows.remove` | Add rows, change a few cells, remove rows |
| `table.csv` | Make one table at once from CSV text. Column types are guessed from the values and can be overridden with `columns` |
| `source.set`, `source.clear` | The whole data file of large data, the total row count, and how the shown part was chosen (section 3.3) |
| `csv.set` | Record on the table the CSV file the screen made (section 7). The AI can use it too |
| `chart.add`, `chart.set`, `chart.remove`, `chart.order` | Charts |

Reading CSV: RFC 4180 (quotes, line breaks inside quotes, doubled quotes), guessing the separator among comma, tab and semicolon, ignoring a leading BOM.

## 5. What the AI reads

- `project`: the text of section 2. When it gets long, only the first 20 rows per table and the first 30 columns are written, and the text says it was shortened.
- `readContent`: the scope `table:<id>` (CSV text, `offset`, `limit`), `chart:<id>` (that chart's SVG and a text table of the values the chart used).
- `views`: `{ chart: "<id>" }`.
- aiGuide: how to put in columns and rows, how to put in CSV, the limits and the way for large data (section 3.3; the AI decides how to choose and writes it in `shown` in English a person can read), how to match chart kinds and columns, how to read what the person picked, that CSV saving is done by the person on the screen, and that when the `add_file` answer has a `full_path`, the AI tells the person that path.

## 6. The drawing computation (src/chart.js)

`build.mjs` puts what is between `chart:begin` and `chart:end` between the same markers in `ui/index.html` (the same way as sfx's synth.js and the flowchart's layout.js). `logic.test.ts` checks that the two are the same.

- `tcChartSvg(chart, table, rows, opts)`: SVG text. Axes, ticks (nice numbers), date axes, legend, title, skipping empty cells, negative numbers, the case of a single value. Each bar, point and slice gets `data-series` and `data-row` so the screen can tell what was picked.
- `tcNiceTicks`, `tcFormat` (number and date text), `tcColors`.
- When there are very many points (for example a scatter of 20,000 points), the drawing time is measured and a limit is set.
- It does not use the clock, `Math.random` or global state.

## 7. Screen

The screen is simple and gives the work content a wide space. Explanations and tools are icons and folded panels.

- Top icon bar: open and close the table and chart list, show the chart and the table together one above the other or only one of them, filter, save CSV, save the chart (SVG, PNG), help.
- The send box that appears as soon as something is picked: right under the icon bar (the same as other plugins).
- Left: a foldable list. Each table with its name and row count, and under it that table's charts.
- Center top: the picked chart (wide). Center bottom: that chart's table. Large tables draw only the visible rows (virtual scrolling). The header stays fixed at the top.
- A table with large data shows the line of section 3.3 above it.
- Picking: click a cell, Shift or drag for a range, a row header for a row, a column header for a column, a bar, point or slice of the chart, a legend item for a series. Rows picked in the table are marked in the chart too, and what is picked in the chart is marked in the table too. Sorting (the icon in the column header) and filtering change only the view and send no operation.
- Save CSV: if the table has a `source`, `downloadFile({ file: source.file, fileName: <table name>.csv })` puts the whole file into this screen's folder (a large file already in the work folder is not copied; its path is reported). Otherwise the screen makes a CSV from the table's rows (UTF-8, a BOM in front, CRLF line ends, quotes only where needed), uploads it with `addFile`, sends `csv.set { table, file, digest }`, and then calls `downloadFile`. If a CSV that matches the current rows already exists, it is not made again. `cancelled` is not shown as an error.
- Save chart: `saveOutput({ format: "svg" | "png", view: { chart } })`. White background and transparent background.
- Screen text is English by default, and Korean from a dictionary when `capabilities().language` is `ko`.
- In a read-only view (`edit === false`), picking and saving work, but sending operations (making and uploading a new CSV) does not. An existing CSV and the `source` file can be saved.

## 8. Saved files

| Format | Made by | Content |
| --- | --- | --- |
| CSV | The screen (`addFile`, `downloadFile`); for large data, the file the AI wrote | One table |
| SVG, PNG | The logic (`renderOutput` svg, view `{ chart }`), PNG by the core | One chart |

## 9. Selection (aic.table/selection-1)

```json
{
  "kind": "aic.table/selection-1",
  "table": "<table id>",
  "chart": "<chart id>",
  "cells": [{ "row": 3, "column": "sales" }],
  "rows": [3, 4, 5],
  "columns": ["sales"],
  "series": ["sales"],
  "marks": [{ "series": "sales", "row": 4 }],
  "view": { "sort": { "column": "sales", "desc": true }, "filter": "north" }
}
```

`row` is the order of the row as put in the table (from 0). Empty fields are left out. `describeSelection` turns into text the values of the picked cells and rows, a summary of the picked columns (count, minimum, maximum, sum, mean), and the x and y values of picked bars or points. For large data it says "rows of the shown part". When too much is picked, it writes only the first few and the count. The screen calls `setPick` every time something is picked.

## 10. What the first version does not include

People editing cells, histograms, heat maps, bar-and-line combinations and a right axis, saving as XLSX and HTML, people dragging a CSV file in, the screen choosing a part directly from a large file, formulas.

## 11. Tests

- `src/logic.test.ts`: operations and rejections, limits, reading and writing CSV, the project text, renderOutput (svg, view), readContent, views, describeSelection, whether the chart text inside the screen file is the same as `src/chart.js`, whether an SVG is drawn for each chart kind.
- `src/screen.test.ts`, `src/lang.test.ts`: the same way as other plugins.
- `check/core.check.mjs`: a real core (another port, `AIC_NO_BROWSER=1`, memory DB) and headless Edge. The screen comes up, the table and chart are shown, a cell and a bar are picked, CSV saving makes a file in this screen's folder in the work folder and its content matches the table, for large data (a CSV over 10MB written into the screen folder and added with add_file) the shown line appears and CSV saving reports that file's path, and saving the chart as SVG and PNG.

## 12. What to request from the core

Nothing (the current core's `add_file`, `readFile`, `addFile`, `downloadFile` and `saveOutput` are enough).

## 13. Implementation record

### 13.1 0.1.0 (2026-12-04)

- Division of work: this document was written by the core session, and the logic, screen, tests, check and manual were made by one opus-implementer.
- Files: `src/chart.js` (the chart computation; `build.mjs` puts it between `chart:begin` and `chart:end` in the screen file), `src/chart.d.ts` (its types), `src/logic.ts` (operations, checks, reading, selection descriptions, pictures, `describe()`), `src/values.ts` (input checks and limits), `src/csv.ts` (reading CSV), `src/model.ts` (the order and digests of tables, row parts and charts), `src/read.ts` (the text the AI reads), `src/load.ts` (the tests load the logic in the real isolated runner).
- Limits and measured values (QuickJS in the real isolated runner):
  - One screen holds 20 tables, 40 charts and 200,000 cells. Each table holds 100 columns and 5,000 rows. A row part is about 5,000 cells, so changing one cell rewrites one part. One operation's CSV text is up to 1,000,000 characters, and `rows.update` up to 5,000 cells. Each chart has up to 8 y columns, 24 series, and 6,000 bars, points and slices.
  - Time of one call (ms) on a screen filled to the limits (200,000 cells, 40 charts): project 715, project with a scope 712, pictures without a view 352, one chart's picture 162 to 469, readContent 818, readContent with a table view 158, describeSelection 437, plan of `rows.update` 113, plan of `chart.add` 95, validate 95. All are within 2 seconds and the pictures within 1MB (`src/logic.test.ts` measures them every run). When all tests ran together under `npm test`, the same calls took about twice as long (project 1440, readContent 1724). That is still within the limit but with little room, so if this test fails on a slow computer, consider lowering the limits.
  - CSV text of 5,000 rows by 40 columns (2.46MB) took more than 2 seconds just to read. So one operation's CSV text was set to 1,000,000 characters (2,000 rows by 40 columns, 0.98MB, took 798ms; 5,000 rows by 20 columns, 1.02MB, took 963ms).
  - Pictures without a view stop at an estimated 50,000 points or 900,000 bytes (the first chart is always drawn, at most 8 pictures), and say to look at the rest with the view `{ chart }`. `read_concept` writes the number of points each chart draws; after the total passes 200,000 points, later charts get no number and the text says so.
  - Lines and areas keep only the first, highest, lowest and last point in each pixel column (`tcThin`). Even a line of 5,000 rows and 8 series is an SVG under 700,000 characters.
- What was decided differently from the design:
  - The screen does not read SVG text with DOMParser. It draws the element tree (scene) made by `chart.js` with `createElementNS`, and the logic turns the same tree into text (`tcSvgText`). Since both come from the same computation, the screen and the saved picture are the same.
  - A series group's `data-series` is not the series name but the series order (from 0). A series id is a column key or a value of the group column, which may be text that is hard to use as an attribute value, so the screen finds the series id by its order.
  - `read_content` takes views instead of scopes (`table:<id>`). `{ table, offset, limit }` gives up to 2,000 rows as CSV, and `{ chart }` gives the values that chart used and its picture. The view of `read_image` is `{ chart, background? }`. This follows how the core passes views to `read_content`.
  - `columns` of `table.csv` is not a list but an object from a header name to a type or to `{ key, name, type, unit }`. That makes it easy to override only a few of the guessed columns.
  - When a column's key is left out it is made from the name, and when the name is left out the key is used as the name (sending only `{ "key": "price", "type": "number" }` works).
  - The header line of a CSV file has only the column names, without units. The column headers on the screen add the unit, like "Sales (USD)".
  - Row numbers on the screen are the table order (from 0) and do not change with sorting. Sorting splits values into those that match the column type, those that do not, and empty cells, and keeps the mismatched values and empty cells at the end in either direction.
  - Only one kind is picked at a time (cells, rows, columns, bars or points or slices, series, a whole table or chart). Up to 1,500 cells, 5,000 rows, and 1,500 bars and points are picked, and when the JSON of the content to send passes 60,000 characters, the longest list is halved.
  - `build.mjs` bundles relative to the plugin folder (`absWorkingDir`). `dist/logic.js` is the same from whatever folder it runs.
  - `check/core.check.mjs` starts the core with SQLite in a temporary data folder, not a memory DB. To see that `downloadFile` and `saveOutput` write into this screen's folder in the work folder, there has to be a data folder for the work folders (WorkFolders) (the same as the video check). It does not use the 4320 server or `data/`.
  - The `file` of `source.set` accepts any file of the work (section 3.3, rawdev 2026-12-04). The aiGuide also says that it can point to the file id of another screen's CSV.
- Checked: 43 tests (logic 23, screen 16, dictionary 4), no errors from this package in `tsc --noEmit`, `aic plugin pack` (7 files, 86,036 bytes, VERSION 0.1.0 inside the package), and all 9 steps of `check/core.check.mjs` passed (ports 4561 and 4562, a temporary folder, headless Edge):
  1. The screen comes up without the work folder window, and the table and bar chart are drawn. The top bar is thin and every icon has a name.
  2. Clicking a cell marks that row's bar in the chart, and when sent with words, the AI reads the cell, the value and the words.
  3. Clicking a bar marks that row in the table, and the AI reads the bar's x and y.
  4. Sorting in a column header changes only the view, and the revision stays the same.
  5. The file [Save CSV] made (BOM, CRLF) is in `aic-screens/aic.table/p1/` and matches the table's rows. Pressing it again makes no new file.
  6. When the AI writes a 13,003,532-byte CSV into the screen folder, adds it with `addLocal` and calls `source.set`, the line for the shown part appears above the table and under the chart, and [Save CSV] reports that file's path without copying it.
  7. The chart is saved into the screen folder as SVG, and as PNG with a white and with a transparent background (the top-left point of the transparent PNG has alpha 0).
  8. After moving to a second table screen (p2), when its table points with `source.set` to the file id of the CSV p1 made, p2's [Save CSV] writes that file as it is into `aic-screens/aic.table/p2/`.
  9. When the language of the AIC screen changes to Korean, the reopened screen's text is Korean.
- Not checked: in a real browser, picking a range by dragging, adding with Ctrl and Shift, clicking legends and lines, the filter box, the read-only view (seen only in the fake DOM of `src/screen.test.ts`). The layout in a narrow window. Use through MCP from a real AI app.
