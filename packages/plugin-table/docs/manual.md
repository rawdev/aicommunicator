# Table & Chart manual

This is the detailed manual that people and the AI read together. You open it from the plugin window of the AIC screen with [Manual], and the AI reads it with `read_plugin_manual`.

## What this screen does

It shows data as tables and as charts drawn from them, so you and the AI look at the same numbers. The AI makes the tables and the charts from data you give it, data it finds or computes, or data from another screen. You look, select what you mean, and tell the AI what you want with a few words. You save a table as a CSV file and a chart as an SVG or PNG picture.

You do not edit, sort or filter on this screen. When a value is wrong, select it and tell the AI; the AI changes it. When you want the rows in another order or only some of them, ask the AI; it sorts the table or puts the rows you want in it. That way the AI always knows what you are looking at, and the screen stays simple.

## How a table is built

- **Table**: a name, a list of columns, the rows, and optionally a note (where the numbers come from, for example). Ids look like `tb1`.
- **Column**: a `key` (short, English letters, digits, `_` and `-`), a `name` shown on the screen and in CSV files, a `type` and optionally a `unit` (like `USD` or `ms`). If the key is left out it is made from the name; if the name is left out it is the key.

  | Type | Values |
  | --- | --- |
  | `number` | Numbers. Thousands separators in CSV (`1,234`) are read as numbers; numbers with leading zeros (`007`) stay text |
  | `text` | Any text (the default) |
  | `date` | ISO 8601 text: `2026`, `2026-03`, `2026-03-05`, `2026-03-05T14:30` |
  | `bool` | `true` or `false` |

- **Rows**: each row is a list of values in column order. A value is a number, text, `true` or `false`, or `null` for an empty cell. A value that does not match its column type (text in a number column) is kept and shown in red with a dotted underline, and the AI is told about it, so it can be fixed if it is wrong.
- **Row numbers** start at 0 and follow the order of the table. The screen always shows the rows in that order. When the AI sorts the table, the rows move and get new numbers.

## How a chart is built

A chart (ids look like `ch1`) draws one table:

| Setting | Meaning |
| --- | --- |
| `kind` | `bar` (vertical bars), `hbar` (horizontal bars), `line`, `area`, `pie`, `donut`, `scatter`, `bubble` |
| `x` | The column for the x axis. For pie and donut, the names of the slices |
| `y` | One number column, or a list of up to 8. Each is a series |
| `group` | A column whose values split the rows into series, one per value (a line per region, for example). Not for pie and donut |
| `size` | Bubble only: a number column for the size of each bubble |
| `stacked` | Stacks the series: bars, horizontal bars and areas |
| `title`, `xLabel`, `yLabel` | The title above the chart and the axis labels. The title is the chart name if not given |
| `colors` | One color per series (like `#0072B2`). The default eight colors are colorblind-safe |

Which kind to use:

- **bar** and **hbar** compare categories (sales per region). Use hbar when the names are long.
- **line** and **area** show change over time or order. With a date or number x the points are placed by value; with text x they are in row order.
- **pie** and **donut** show parts of one whole. They take one y column with positive values; use them for a few slices.
- **scatter** shows how two numbers go together (price and units); **bubble** adds a third number as the size.

The chart draws the values as they are. Totals, averages or bins (a histogram) are made as rows by the AI and drawn as bars. With a group column, put one row per x value and group value: a second row with the same x in the same series is not drawn, and the AI is told to add them up first.

## Large data

A table holds at most 5,000 rows, and one screen at most 200,000 cells. For more data (a log with two million rows, for example):

1. The AI keeps the whole data as a CSV file in this screen's folder in the work folder and adds it to the work.
2. It puts a part it chooses in the table: the first rows, every 1,000th row, a random sample, the rows that match a condition, the top rows by some value, totals per hour or per group, whatever answers your question.
3. It says how it chose (`source.set`). The screen then shows, above the table and under its charts, a line like **Showing 2,340 of 2,340,112 rows: every 1,000th row**, and the name of the whole data file.
4. [Save CSV] then saves the whole file, not only the part on the screen.

Ask the AI for another part at any time ("show the slowest 100 requests instead"). The whole data can also be a CSV file another screen added to the work, such as the result of a query.

## The screen

- **Top bar** (icons; hover to see the names): the table and chart list, [Layout] (chart and table, chart only, table only), [Save CSV], [Save chart] (SVG or PNG, with a transparent background if you like) and [How to use]. A view-only screen shows "View only".
- **List** on the left: the tables, each with its charts under it. Click a table or a chart to open it; this also selects it. The list can be folded.
- **Chart** on top: the open chart. It is drawn at the size of its box, so the text stays readable (11px or more), and it is drawn again when you change the size of the window. It shows the same chart you save and the AI sees; saved pictures and the AI's pictures keep a fixed size of 800 by 480.
- **Table** below: the name, the row count, the note and the part shown, then the rows in table order. Only the rows in view are drawn, so large tables scroll smoothly.
- **Selecting**:
  - Click a cell to select it. Drag to select a range, and Shift-click to extend the range from the last cell you clicked.
  - Click a row number for the row, a column name for the column. Shift-click extends the range of rows or columns.
  - In the chart, click a bar, point or slice. Click a line, an area or a name in the legend for the whole series. Shift-click extends the range there too.
  - Hold Ctrl (Cmd on a Mac) and click or drag to add more of any kind: cells, rows, columns, bars, points, slices and series can be selected together. Ctrl-click something already selected to take it out.
  - A plain click starts a new selection.
  - Click a table or chart in the list to select all of it.
  - Esc clears the selection.

  What you select in the table is marked in the chart (the bars and points of those rows; for a cell in a y column, only the bar or point of that column), and what you select in the chart is marked in the table (its rows). When you select several kinds together, all of them are marked.
- **Limits of one selection**: 1,500 cells, 5,000 rows and 1,500 bars, points or slices. If what you send is still too long (over 60,000 characters), the screen halves the list that takes the most room until it fits. Select whole rows or columns to send more.
- **Send box**: as soon as you select something, a small box appears at the top. Write what you want and press Enter or [Send to AI]. If you only select and then talk in the chat, the AI reads what you selected too.
- **Language**: the screen text follows the language of the AIC screen (English or Korean). The names in this manual are the English ones. What the screen sends to the AI and the text inside chart pictures stay as they are.

## Saving files

- **[Save CSV]** saves the open table as a CSV file into this screen's folder in the work folder (on an AIC without a work folder, it downloads it). The file is UTF-8 with a BOM and CRLF line ends, so spreadsheet programs open it with the right letters.
  - A table with a whole data file saves that file as it is.
  - Otherwise the screen makes the CSV from the rows (in table order) and keeps it as a file of the work. The AI sees whether that CSV is up to date with the table; if the table changed, [Save CSV] makes a new one.
  - A view-only screen saves files that already exist but does not make a new CSV.
- **[Save chart]** saves the open chart as SVG (a picture that stays sharp at any size) or PNG, with a white or transparent background.
- The screen tells you where the file was saved.

## What you and the AI can do

| Task | What you do | What the AI does |
| --- | --- | --- |
| Make a table | Give the data, a file or a question | `table.add` (columns and rows) or `table.csv` (CSV text) |
| Fix values | Select them and say what is wrong | `rows.update` (some cells), `rows.set` (all rows) |
| Add or remove rows | Say which | `rows.append`, `rows.remove` |
| Rename, change columns or the note | Say how | `table.set` (a column keeps its values by key) |
| Make or change a chart | Say what you want to see | `chart.add`, `chart.set` |
| Reorder or remove charts | Say which | `chart.order`, `chart.remove` |
| Show a part of large data | Ask a question about the data | Writes the CSV file, then `source.set` with how it chose the part |
| Sort the rows | Say by which column, and high to low or low to high | `rows.sort` (numbers as numbers, dates as dates; empty cells and values that do not match the column type go last) |
| Show only some rows | Say which rows you want to see | Puts those rows in the table with `rows.set`, or keeps the whole data in a file and shows the matching part with `source.set` |
| Save files | [Save CSV], [Save chart] | The AI cannot save to your computer; it can ask you to |

An example of what the AI sends to make a table and a chart:

```json
[
  { "op": "table.add", "as": "$sales", "input": {
    "name": "Monthly sales",
    "columns": [
      { "key": "month", "name": "Month", "type": "date" },
      { "key": "region", "name": "Region" },
      { "key": "sales", "name": "Sales", "type": "number", "unit": "USD" }
    ],
    "rows": [["2026-01", "North", 120], ["2026-01", "South", 90], ["2026-02", "North", 150], ["2026-02", "South", 110]]
  } },
  { "op": "chart.add", "input": { "table": "$sales", "kind": "line", "x": "month", "y": "sales", "group": "region", "title": "Sales by month" } }
]
```

## What the AI reads

1. **Text** (`read_concept`): every table with its columns, the count, range, sum and mean of each number column, the most common values of text columns, the first 20 rows as CSV, and every chart with what it draws and what it could not draw (empty values, repeated x values, series over the limit). A table or chart id as a scope reads that table with its first 50 rows.
2. **More rows** (`read_content` with the view `{ "table": "tb1", "offset": 0, "limit": 500 }`): up to 2,000 rows as CSV in one read.
3. **Pictures** (`read_image` with the view `{ "chart": "ch1" }`, and `read_content`): the chart exactly as you see it. The AI looks at a picture only when it needs to see how a chart looks, not after every change.
4. **What you selected** (`read_selection`): the cells and rows with their values, sums and ranges of the selected columns, the x and y of the selected bars, points or slices (and the share of a slice), and the series. When you select several kinds together, the AI is told so and reads every part.

For large screens, the AI's text counts the points of the charts up to a limit and says which charts it did not count, and pictures without a view stop after the first charts. The AI then reads one chart at a time.

## Working together

1. You give the data or ask a question about it.
2. The AI makes a table, picks a fitting chart, and tells you what it shows (and which part, for large data).
3. You look, select what looks wrong or interesting (several things together if you like), and send it with a few words. To see the rows in another order or only some of them, you ask the AI.
4. The AI reads your selection and changes the table or the chart, or answers.
5. When it is right, you save the CSV or the chart picture.

## Things the AI asks you first

- What question the data should answer, when the right chart is not clear.
- How to choose the part of large data, when it matters (the first rows and a sample can tell different stories).
- Before removing tables, charts or many rows.

## Common problems

- **A chart says some rows are not drawn.** They are empty or not numbers in a y column, or they repeat an x value in the same series. Ask the AI to fix the values or add up the repeated rows.
- **A number column shows red values.** They are text in a number column, like `n/a` or `12 kg`. The AI can fix them or change the column type.
- **The CSV opens with wrong letters.** Use a program that reads UTF-8; the file has a BOM so most spreadsheet programs do it by themselves.
- **[Save CSV] is off.** The screen is view-only and the table has no CSV yet. Save it on the main screen, or ask the AI.
- **The whole data file is not on this computer.** The work was moved without its large files. [Save CSV] saves the rows on the screen instead.
- **There is no sort button or filter box.** Sorting and filtering are the AI's job, so the AI always knows the order you see. Ask it, for example "sort by sales, highest first" or "show only the North region".
- **A limit is reached.** A table holds 5,000 rows and 100 columns, a screen 200,000 cells, 20 tables and 40 charts. Keep the whole data in a file and show a part.

## Not yet available

- Editing cells by hand on the screen.
- Formulas, pivot tables and joins between tables (the AI computes them and puts the result in a table).
- Histograms, heat maps, maps and bar-and-line combinations.
- Opening Excel files directly (the AI can read them and put the data in a table).
