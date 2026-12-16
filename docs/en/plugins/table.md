# Table and chart plugin design (aic.table)

> English translation of [the Korean original](../../ko/plugins/table.md). The Korean file is the source.

A screen where people and the AI look together at data tables the AI made and at charts drawn from those tables. People pick cells, rows, columns, or the bars, points or series of a chart, several kinds together, and send them to the AI with a few words. Sorting and filtering are done by the AI, not by people (0.2.0, end of section 1). The AI decides what is in the tables and how the charts look; the plugin only shows them and shares what was picked. The computation that draws the charts is one file, `src/chart.js`, and the logic (the pictures the AI sees, SVG saving) and the screen use the same text.

## 1. What rawdev decided (2026-12-04)

- One plugin does both tables and charts. The id is `aic.table`, the screen name in English is "Table & Chart", and the folder is `packages/plugin-table`. One screen holds several tables and several charts made from them (as recommended).
- Charts in the first version: bars (vertical, horizontal, stacked), line, area, pie, donut, scatter and bubble. Histograms, heat maps and bar-and-line combinations are not included.
- The AI puts data in as column definitions (name, type) and JSON rows, and can also put in whole CSV text. People do not edit cells. They sort and filter (only their view changes), and pick cells, rows, columns, or the bars, points or series of a chart to send to the AI (as recommended). People's sorting and filtering were removed on 2026-12-05 (end of this section).
- Export: tables as CSV, charts as SVG and PNG. Charts are drawn directly as SVG without outside libraries. Files are saved into this screen's folder in the work folder (`aic-screens/aic.table/<instance id>/`).
- Make a CSV save feature. When the data is very large, only a part is shown on the screen and the whole is kept on this computer as CSV (rawdev "if the data is very large, show only part of it on the screen and let it be saved locally as csv").
- The AI chooses how to show a part (rawdev "let the AI choose how to show only part of it"). The first rows, the last rows, one every n rows, a random sample, rows that match a condition, the top few, grouped totals: the AI picks any method and writes the method down in words. The plugin does not limit the methods to a fixed list.
- `"workFolder": "required"` is not set. A folder is needed only for large data, and when the AI reads `describe_document` the core sets a default folder.
- Data from another screen is moved by the AI, or the screens point to the same work file id together. A feature for plugins to exchange data directly is not opened in the core (rawdev 2026-12-04).
- (2026-12-05) People's commands and buttons stay simple, and picking lets them choose in detail, many things and several kinds together. Commands that change how things are drawn are the AI's job, not people's. So 0.2.0 removed people's sort buttons and filter box, added the AI operation `rows.sort`, and lets people mix cells, rows, columns, bars and series with Ctrl. Filtering is the AI choosing which rows to put in. Details are in section 13.2.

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

Rows are kept per table in one or more part records as an array of arrays (`{ table, part, rows: [[...], ...] }`). Parts are split so that they fit in the text limit of one operation (1MB) and the time of one logic call (2 seconds when this was written, 10 seconds since 2026-12-16). The part size and the screen-wide limits (rows, cells) are measured with QuickJS during implementation and written in section 13. The starting point is 5,000 rows per table and 200,000 cells per screen.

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
- `name` is the name shown in the list. When the AI gives only a `title`, the name is that title; with neither, it is made from the column names (0.2.0). When `chart.set` changes only the title, a chart whose name was the old title or was made from the columns gets the new title as its name too. A name the AI gave on purpose stays.

## 4. Operations

Names are refined during implementation but cover the following.

| Operation | What it does |
| --- | --- |
| `table.add`, `table.set`, `table.remove` | Make a table, change its name, columns and note, remove it (whether to remove its charts too is said in the rejection text, and done with `cascade`) |
| `rows.set` | Replace all rows of a table. `rows` (a JSON array of arrays, or an array of objects keyed by column key) or `csv` (CSV text, the first line is the header) |
| `rows.append`, `rows.update`, `rows.remove` | Add rows, change a few cells, remove rows |
| `rows.sort` | Sort the rows of a table by one column (`{ table, column, desc? }`, 0.2.0). Numbers compare as numbers, dates as dates, and text by character code (no `localeCompare`, so every computer gives the same order). Values that do not match the column type and empty cells go last in either direction, in table order. Rows with equal values keep their order, so to sort by two columns, sort by the second one first. Only the row parts whose order changed are written again |
| `table.csv` | Make one table at once from CSV text. Column types are guessed from the values and can be overridden with `columns` |
| `source.set`, `source.clear` | The whole data file of large data, the total row count, and how the shown part was chosen (section 3.3) |
| `csv.set` | Record on the table the CSV file the screen made (section 7). The AI can use it too |
| `chart.add`, `chart.set`, `chart.remove`, `chart.order` | Charts |

Reading CSV: RFC 4180 (quotes, line breaks inside quotes, doubled quotes), guessing the separator among comma, tab and semicolon, ignoring a leading BOM.

Filtering is not an operation. When people want to see only some rows, the AI chooses those rows and puts them in the table with `rows.set`, or keeps the whole data in a file and shows the matching part with `source.set` (written in the aiGuide).

## 5. What the AI reads

- `project`: the text of section 2. When it gets long, only the first 20 rows per table and the first 30 columns are written, and the text says it was shortened.
- `readContent`: the scope `table:<id>` (CSV text, `offset`, `limit`), `chart:<id>` (that chart's SVG and a text table of the values the chart used).
- `views`: `{ chart: "<id>" }`.
- aiGuide: how to put in columns and rows, how to put in CSV, the limits and how to handle large data (section 3.3; the AI decides how to choose and writes it in `shown` in English a person can read), how to match chart kinds and columns, how to read what the person picked, that CSV saving is done by the person on the screen, and that when the `add_file` answer has a `full_path`, the AI tells the person that path. Added in 0.2.0: people do not edit, sort or filter on the screen; sorting is `rows.sort`, which keeps the order of rows with equal values; filtering is the AI choosing rows and showing them with `rows.set` or `source.set`; one selection can hold several kinds together, so read all parts together.
- The selection description (`describeSelection`) of a selection with several kinds first says in one line what was picked, like "The person selected several things together: 3 cells, 1 row, 2 bars.", and its last line says that sorting is done with `rows.sort` and that people cannot edit, sort or filter on the screen.

## 6. The drawing computation (src/chart.js)

`build.mjs` puts what is between `chart:begin` and `chart:end` between the same markers in `ui/index.html` (the same way as sfx's synth.js and the flowchart's layout.js). `logic.test.ts` checks that the two are the same.

- `tcChartSvg(chart, table, rows, opts)`: SVG text. Axes, ticks (nice numbers), date axes, legend, title, skipping empty cells, negative numbers, the case of a single value. Each bar, point and slice gets `data-series` and `data-row` so the screen can tell what was picked.
- `opts.width`, `opts.height` (0.2.0): the picture size in px. Without them it is 800x480, and from 240x160 to 4000x3000 is accepted. The screen gives the inner size of the chart box, so the picture is not stretched or shrunk and the text shows at its set size (11px or more). When the box is smaller than 360x220, the screen draws at that size and shows it shrunk. Saved pictures and the pictures the AI sees give no size, so they are 800x480 as in 0.1.0, and their text does not differ from 0.1.0 by a single character. The number of ticks grows and shrinks with the size.
- `tcNiceTicks`, `tcFormat` (number and date text), `tcColors`.
- When there are very many points (for example a scatter of 20,000 points), the drawing time is measured and a limit is set.
- It does not use the clock, `Math.random` or global state.

## 7. Screen

The screen is simple and gives the work content a wide space. Explanations and tools are icons and folded panels.

- Top icon bar: open and close the table and chart list, show the chart and the table together one above the other or only one of them, save CSV, save the chart (SVG, PNG), help. The filter icon of 0.1.0 was removed in 0.2.0.
- The send box that appears as soon as something is picked: right under the icon bar (the same as other plugins).
- Left: a foldable list. Each table with its name and row count, and under it that table's charts.
- Center top: the picked chart (wide). It is drawn at the inner size of the chart box and drawn again when the box changes size (`ResizeObserver`, or the window's `resize` without it) (0.2.0, section 6). Center bottom: that chart's table. Rows always show in table order. Large tables draw only the visible rows (virtual scrolling). The header stays fixed at the top.
- A table with large data shows the line of section 3.3 above it.
- Picking (0.2.0):
  - A plain click picks only that, as a new selection. Dragging over cells picks a range.
  - Shift-click picks, within the same kind, from the anchor (the last plain click or Ctrl-click) to here. It works for cells, row numbers, column names, bars or points, and legends. What is picked of other kinds stays.
  - Ctrl-click or Ctrl-drag (Cmd on a Mac) adds, whatever the kind. Cells, rows, columns, bars or points or slices, and series can be picked together. Ctrl-click on something already picked takes it out.
  - Clicking a table or chart in the list picks all of it. Esc clears the selection.
  - The table and the chart mark what is picked together. A row marks every bar and point of that row; a cell marks only the bar or point of its own series in that row when its column is a y column (otherwise everything in the row); a column marks its whole series (group, line, legend). Bars and series picked in the chart mark their rows in the table.
  - The send box shows the value when one thing is picked, and the count of each kind when there are more, like "Selected: 3 cells of Monthly sales, 2 bars in Sales by month".
  - While the mouse is pressed and dragging, the send box stays as it is and is drawn again on release. Hiding or redrawing it moves the table by its height, so the dragged range lands on the wrong cells (found by the real-browser check, section 13.2).
- People's sorting (the icon in the column header) and filter box were removed in 0.2.0. People ask the AI to sort and filter (the help says so too).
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
  "labels": { "<table id>": "Monthly sales", "<chart id>": "Sales by month" }
}
```

`row` is the order of the row as put in the table (from 0). Empty fields are left out. `describeSelection` turns into text the values of the picked cells and rows, a summary of the picked columns (count, minimum, maximum, sum, mean), and the x and y values of picked bars or points. For large data it says "rows of the shown part". When too much is picked, it writes only the first few and the count. The screen calls `setPick` every time something is picked.

Changed in 0.2.0:
- One selection can hold cells, rows, columns, bars and series together (several kinds picked together, section 7). The selection kind stays `aic.table/selection-1`. Lists coming together is a shape the 0.1.0 format can already take, so the name was not changed.
- `view` (the view people had sorted and filtered) was removed. When a selection sent by a 0.1.0 screen has a `view`, the logic does not check it and ignores it. The description text is the same with or without `view`.
- The limits are per list: 1,500 cells, 5,000 rows, and 1,500 bars, points and slices. When the JSON of the content to send passes 60,000 characters, the list that uses the most characters is halved. 0.1.0 halved the list with the most items (only one kind was picked at a time, so it made no difference). Kept as it was, picking 1,500 cells and 4,000 rows together would cut the short row numbers first and leave only 500 rows (the screen test first came out that way). One cell is much longer than one row number, so the choice is by characters.

## 10. What the first version does not include

People editing cells, histograms, heat maps, bar-and-line combinations and a right axis, saving as XLSX and HTML, people dragging a CSV file in, the screen choosing a part directly from a large file, formulas.

## 11. Tests

- `src/logic.test.ts`: operations and rejections, limits, reading and writing CSV, the project text, renderOutput (svg, view), readContent, views, describeSelection, whether the chart text inside the screen file is the same as `src/chart.js`, whether an SVG is drawn for each chart kind.
- `src/screen.test.ts`, `src/lang.test.ts`: the same way as other plugins.
- `check/core.check.mjs`: a real core (another port, `AIC_NO_BROWSER=1`, memory DB) and headless Edge. The screen comes up, the table and chart are shown, a cell and a bar are picked, CSV saving makes a file in this screen's folder in the work folder and its content matches the table, for large data (a CSV over 10MB written into the screen folder and added with add_file) the shown line appears and CSV saving reports that file's path, and saving the chart as SVG and PNG. 0.2.0 added picking a range by dragging, adding a bar of another series with Ctrl, a range of row numbers with Shift, adding and removing legends with Ctrl, sending several kinds picked together with words, the chart box size and text height, and drawing all eight chart kinds (section 13.2).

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

### 13.2 0.2.0 (2026-12-05)

- The reason is rawdev's view (2026-12-05, as carried in English in the core session's instructions): "The person's commands and buttons stay simple. The person must be able to select in detail, including selecting many things at once. Commands that change how things are drawn are the AI's job, not the person's."
- Division of work: the core session wrote the instructions, and one opus-implementer did the implementation, tests, check and documents.
- What changed:
  - People's sorting and filtering were removed. The sort buttons in the column headers, the "Filter rows" icon, and the filter bar with its input are gone, and rows always show in table order. The `view` of the selection and its description were removed too (section 9). 17 Korean dictionary entries that were no longer used (sorting and filter text, the old help, the old count text of the send box) were removed, and entries for the count of each kind were added.
  - The AI operation `rows.sort` was added (section 4). It is described in English in the aiGuide and `describe()`, with a sentence that filtering is the AI choosing rows and showing them with `rows.set` or `source.set`.
  - Several kinds are picked together (sections 7 and 9). The marks in the table and the chart move together, and the send box and `describeSelection` write every part.
  - The chart on the screen is drawn at the size of its box and drawn again when the box changes size (sections 6 and 7). Saved SVG and PNG stay 800x480. Whether the default-size picture is the same as 0.1.0 was compared by drawing 144 chart settings with the 0.1.0 `chart.js` and the new one, and 0 differed (a comparison run once during the work, not added to the tests).
  - When the AI gives only a title, the chart's name is that title (section 3.4).
  - English text: the manifest's about (795 characters) and first example (284 characters), the plugin README, `docs/manual.md`, the row in the repository README, and the two plugin lists (`docs/ko/plugins/README.md`, `docs/en/plugins/README.md`).
  - The manifest version is 0.2.0. It was not published.
- Measured times (QuickJS in the real isolated runner, one table of 5,000 rows by 40 columns with 40 charts, measured by `src/logic.test.ts` on every run): the plan of `rows.sort` took 730ms for a number column, 747ms for a date column and 743ms for a text column, and validate of all changed parts after sorting took 100ms. In the same run, project took 729ms and readContent 839ms. Sorting this table moves almost every row, so all 40 row parts change. The case where only one part of a smaller table changes is tested separately. When all tests ran together under `npm test`, the plan of `rows.sort` took 1,385ms to 1,470ms and readContent 1,863ms. In an earlier run of the same `npm test`, this test failed because readContent went over 2 seconds (`RESOURCE_LIMIT`). readContent was not changed this time and takes about 840ms when run alone (818ms in 0.1.0). As section 13.1 says, there is little room when everything runs together. Other sessions were working on the same computer at the time, so the load may have been higher. Whether to lower the limits is left to the core session.
- What was decided differently from the instructions:
  - The send box text also names the table. The example in the instructions was "Selected: 3 cells, 2 bars in Sales by month", but cells, rows and columns belong to the table and bars and series to the chart, so it is written as "Selected: 3 cells of Monthly sales, 2 bars in Sales by month".
  - When the content to send passes 60,000 characters, the list to halve is chosen by characters, not by the number of items (section 9).
  - The send box is not hidden while the mouse is pressed and dragging (section 7). 0.1.0 hid it when a drag started. When the box was already shown, dragging moved the table up by the box's height, and the end cell landed one row lower (dragging over 6 cells picked 8). The new real-browser check found it first; the fake-DOM test had been checking that the box was hidden. That test now checks that the box stays as it is during the drag and is drawn again on release.
  - The rule that the chart name follows the title was put into `chart.set` too (section 3.4). The instructions spoke only of a title given without a name.
- Checked: 44 tests pass (logic 24, screen 16, dictionary 4). Running `build.mjs` twice gives the same sha256 for `dist/logic.js` (af45a4e4dd19dc9b6c1f11debbe1efddd67339488f8478b590e203fe41c5de9f). `aic plugin pack` made the package without warnings: 7 files, 89,233 bytes, with VERSION and the manifest at 0.2.0 inside (made in a temporary folder outside the repository). All 15 steps of `check/core.check.mjs` passed (ports 4561 and 4562, a temporary folder, headless Edge, no browser errors):
  1. The screen comes up without the work folder window, and the table and bar chart are drawn. The top bar has five icons, with no sort buttons or filter bar. The chart's name in the list is the title the AI gave.
  2. Clicking a cell marks that row's bar in the chart, and when sent with words, the AI reads the cell, the value and the words.
  3. Clicking a bar marks that row in the table, and the AI reads the bar's x and y.
  4. Dragging over cells picks 6, Ctrl-dragging adds 3, and Ctrl-clicking a picked cell takes it out. The bars of those rows are marked in the chart, and the AI reads the 8 cells.
  5. After the AI adds a bar chart with two series, picking two bars of different series with Ctrl shows "Selected: 2 bars in Sales and units", marks the two rows in the table, and the AI reads both bars.
  6. Clicking row number 1 and Shift-clicking 3 picks three rows, and the bars of those rows are marked in each series.
  7. Clicking a legend and Ctrl-clicking another picks two series and marks every row in the table. Ctrl-clicking a picked legend again takes it out.
  8. Picking one cell, one bar of another series and one row together and sending them with words stores all three together in the core's selection, and the AI reads "The person selected several things together: 1 cell, 1 row, 1 bar.", each part, and the words.
  9. In a 1500x1000 window the chart box is 1024x353 and the picture is drawn at 1012x341, and the svg width equals the inner width of the box. Shrinking the window to 1100x760 draws it again at 612x220 in a 624x218 box. The smallest axis text height is 15.0px and 13.0px.
  10. The file [Save CSV] made (BOM, CRLF) is in `aic-screens/aic.table/p1/` and matches the table's rows. Pressing it again makes no new file.
  11. With large data in a 13,003,532-byte CSV, the line for the shown part appears, and [Save CSV] reports that file's path without copying it.
  12. The chart is saved as SVG and as PNG with a white and a transparent background. The SVG and the PNG are 800x480.
  13. When the AI adds all eight chart kinds from one table, all are drawn (text height 11px or more, no "cannot draw" text), and clicking one of each shows it in the send box. There are no browser errors during this step.
  14. [Save CSV] of a second table screen (p2) writes the CSV p1 made as it is into `aic-screens/aic.table/p2/`.
  15. When the language of the AIC screen changes to Korean, the reopened screen's text is Korean and has five icon names.
- Not checked:
  - In a real browser: Shift and Ctrl on column names, clicking lines and areas, Shift ranges inside the chart (bars and legends), Esc, the picking limits (1,500 cells and so on) and the 60,000-character halving, the shrunk look when the box is smaller than 360x220, and the read-only view. These were seen only in the fake DOM of `src/screen.test.ts`.
  - The Cmd key on a Mac (only headless Edge on Windows was run).
  - In the 1100x760 window, the inner height of the box was 206, so the picture was drawn 220 high and shown a little shrunk (the text was 13px high).
  - Sending `rows.sort` through MCP from a real AI app.

## 14. Moving data (2026-12-06, core exchange step 2)

The core moves data between screens with export_data and import_data (`draft_plugin_exchange.md`, plugin guide section 3.12). This plugin gives a table and takes a table. The import uses the operations `table.add`, `table.set`, `rows.append`, `rows.set` and `source.set` as they are, so the limits and checks are the same as when the AI sends them.

### 14.1 What it gives (exportData)

- One table: `columns` (key, name, type and unit) and `rows` in table order, plus `tableName`. `fields` says what each column key means, such as "Sales (number, in USD)".
- With no scope, the only table on the screen. With several tables the export is refused (INVALID_INPUT) and the message gives the scope to send, `{ "records": ["tb1"] }`. `records` may name a table, one of its charts or one of its row parts, but only one table.
- A sent selection gives only the rows it touches (picked rows, rows of picked cells and rows of picked bars or points) and the columns it touches (picked columns and columns of picked cells). When rows are picked, `rowIndex` keeps their row numbers in the table.
- A table that shows a part of a large CSV file (`source.set`, section 3.3) gives `rowsFile`, the work file id, and `rowsFileInfo` `{ rows, shown }` instead of rows. A selection with rows gives the shown rows instead, and says that the whole file did not go.
- `notIncluded` lists the charts with their count. Charts are drawn from the table on this screen and do not go with the data.

### 14.2 What it takes (importData)

- The declaration takes a table with any columns (`columns: 'open'`), the extras `tableName` and `rowsFileInfo`, the places `new` (the default), `append`, `replace` and `update` (all three with `at`, a table id), and the options `name`, `addColumns`, `key`, `removeMissing` and `skipExisting`. `update` and the last three options were added on 2026-12-07 (section 14.5).
- `new` makes a table with the columns and rows of the data. Its name is `options.name`, else the data's `tableName`, else "Imported table". A column key that does not fit the key rule is made again from the name, and a repeated name gets the key added.
- `append` and `replace` match data columns to the table's columns by key; the AI renames them with `map`. Table columns missing from the data get empty cells. Data columns missing from the table are left out and listed in `dropped` with the count of non-empty cells, or added at the end of the table with `options.addColumns`. When no data column matches, the import is refused. Empty data is refused too, because `replace` would empty the table; the AI sends `rows.set` with `rows []` when that is what the person wants.
- Cells are checked by the same rule as `rows.append`. A text cell in a number, bool or date column is read like a CSV cell, so "120" becomes a number. A value that does not match its column type is kept and marked, as in the rest of this plugin. A cell the table cannot hold at all (for example an object, or text over the length limit) refuses the import with INVALID_INPUT, which lists the first five such cells and the count of the rest.
- A large table (`rowsFile`) comes in only with `new`: the new table points to the file with `source.set` and shows "no rows chosen yet (imported from another screen)". This screen does not read the file, so `append`, `replace`, `update` and `select` on such data are refused with a message on how to import a smaller part.
- The list shape is not taken. A list has no column types, and the AI can make a table from it with `table.add`.

### 14.3 Decided in this step

- Table rows have no ids, so the import returns no `ids`, and importing again does not update earlier rows. To refresh a table the AI imports with `replace` and `at`. On 2026-12-07 `update`, which matches rows by key columns, was added (section 14.5).
- Columns match strictly by key. Matching by name or by order was not added, because a wrong guess would put values in the wrong column; `map` makes the match explicit.
- A new table made from `rowsFile` keeps the data's columns as the declared columns of the table. If the file's header differs from them, the screen's [Save CSV] still writes the file as it is.

### 14.4 Checks

- `src/exchange.test.ts` (8 tests): `describe().data`; export of the only table, of `records` (a table, a chart and a row part), of a selection with `rowIndex`, and the refusals; the large table export; `new` with preview, `received`, `options.name`, `tableName` and a map that changes text; `append` and `replace` with `dropped`, `map`, `select` and `addColumns`; the refusal of bad cells and the reading of number text; `rowsFile` only with `new`; a table of 5,000 rows by 40 columns.
- Time of one call for the 5,000 by 40 table (QuickJS in the real isolated runner, run alone): exportData 160ms, importData 825ms, and the whole import_data through the core 2,747ms. Each plugin call is within the 2-second limit, but when all tests run together the calls may take about twice as long (section 13.1), so importData has little room there.

### 14.5 Updating by key and skipping rows already there (2026-12-07)

Table rows have no ids, so importing the same source again with `append` adds the rows again, and `replace` rewrites every row. rawdev decided to match rows by key columns, and to refuse instead of guessing when the keys are ambiguous (`draft_plugin_exchange.md` section 13 item 18).

- `update` (with `at`, a table id) needs `options.key`: a list of table column keys after `map`. With several columns, their values together make one key. Each column must be in the table and in the data. A column added with `addColumns` cannot be a key, because the table rows have no values in it.
- A data row whose key is in the table changes only the cells of the columns the data has in that table row; table columns the data does not have keep their values. A row with a new key is added at the end of the table, in data order. Table rows whose key is not in the data stay, or are removed with `options.removeMissing`.
- The summary gives the number of rows changed, already the same, added, kept because they are not in the data, and removed. When rows are kept, it says that `removeMissing` would remove them and that the person must be asked first. The preview gives the same summary, so the AI sees the numbers before it writes.
- Keys are compared after the cells are read with the column type, the way the import reads cells: the text "12" in a number column is the number 12, and a date column drops spaces at both ends. Text columns are compared exactly as written, so a different case or a space at either end makes a different key. A number or true or false in a text column counts as the text the screen shows. Table cells are read the same way, so a "1" kept as text in a number column is the same key as the number 1 in the data.
- When a key repeats in the data, repeats in the table, or a key cell is empty (null or empty text), nothing is imported and the import is refused with INVALID_INPUT. All four reasons are gathered together, the first 20 keys in all are listed, and a repeated key lists up to five row numbers. Data row numbers are the same as in the other import refusals: from 0, or the original row numbers when the data has `rowIndex`; cutting with `select.rows` gives the numbers before the cut. Table row numbers are from 0, as on the screen. The message tells the AI to choose more key columns or to ask the person to clean the data. The preview goes through the same check.
- The rows are written with one `rows.set` (after a `table.set` when `addColumns` adds columns), so one import is one revision, and the row and cell limits and `validate` are the same as for other writes. When no row changes, the rows are not written.
- With `append`, `options.skipExisting` leaves out a data row whose values in every column of the table are the same as those of a table row, and the summary gives the number skipped. Rows repeated inside the data are not compared with each other and are all added, because real data can have the same row twice. Sameness uses the values read the same way as keys. A table column the data does not have is empty in the data row, so a table row with a value in that column is not the same.
- `key` and `removeMissing` are only for `update`, and `skipExisting` only for `append`; with another place they are refused. A large table (`rowsFile`) still comes in only with `new`, so `update` and `skipExisting` are refused for it too.

Checks:

- `src/exchange.test.ts` has six more tests, 14 in all: `update` changing, adding and keeping rows with the counts in the preview and `removeMissing`; keys of several columns, keys read with the column type, `addColumns`, and text keys compared exactly as written; the four refusals (repeats in the data and in the table, empty keys in the data and in the table) with nothing written by a real import; refusals for a missing or wrong key; the limit of 20; `skipExisting`; the refusals for a large table; and an `update` that changes every row of a table of 5,000 rows by 40 columns.
- Time of an `update` that changes every row of the 5,000 by 40 table (QuickJS in the real isolated runner, this file alone): one importData call 957ms, the preview through the core 2,702ms, and the real import_data 1,406ms. One plugin call is within the 2-second limit. In the same run, a `new` import of the same size took 780ms. The preview taking longer than the real import is not particular to `update`: a preview of a `replace` that changes every row also took about 2.5 seconds.
- Not checked: sending `update` over MCP from a real AI app.
