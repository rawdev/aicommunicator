# Log manual

This is the full manual for the Log (`aic.log`) screen. Both people and the AI read it. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

This screen shows one log. Most often it is a log file you saved, such as a server log or the output of a build. The AI can also write lines at the end, for example the steps of a long job.

You search the log, show only errors or warnings, and select lines to send to the AI with your words. The AI reads the log and the lines you selected. Neither of you edits lines that are already there.

## How the screen looks

- The lines use most of the screen. Each line shows its number, time, level and text.
- Error lines have a red tint. Warning lines have a lighter yellow tint.
- Lines the AI added have a purple number.
- A line that continues the line above, such as a line of a stack trace, is indented and takes the level of the line above.
- The bar at the top has the search box, the [error] and [warn] buttons, the format name and the line count. On the right are two icons: [Open a log file] and [More].
- The format name is small. "Format: not set" means the AI has not set the format yet. Until then each line shows as it is, without time and level.
- When you select lines, a box for telling the AI shows under the bar.

## Opening a log file

There are two ways, and both work the same.

| What | What you do | What the AI does |
| --- | --- | --- |
| Open a file yourself | Press [Open a log file] and pick a `.log` or `.txt` file. You can also drop a file on the screen | Nothing. The screen adds the file to the work and sends `log.load` |
| Ask the AI to load a file | Tell the AI the file, such as "load D:\logs\app.log" | Copies the file into this screen's folder, adds it with `add_file`, and sends `log.load` with the file id |

Opening a file replaces the file shown before. Lines the AI added before are removed. The format stays.

The screen shows at most 20,000 lines. For a longer file it shows the last 20,000 lines and tells you, such as "Showing the last 20,000 of 48,213 lines". Line numbers are the line numbers of the file.

For a file in the work folder larger than 16 MB, the screen reads only the last 16 MB and counts the lines before it. A file stored in the AIC database and larger than 10 MB cannot be read whole by the screen, so it shows only the first part and says so.

## Searching and filtering

- Type in the search box to show only the lines that contain the text. Case does not matter. It is a plain search, not a regular expression.
- Press [error] to show only errors. Press [warn] to show only warnings. Press both to show both. Press again to turn it off.
- A line that continues the line above shows and hides with that line. A search that matches a line of a stack trace shows the whole entry.
- Search and the level buttons only change your view. They are not saved, and the AI does not see them.

## Selecting lines and telling the AI

- Click a line to select it. Click it again to clear the selection.
- Ctrl+click (Cmd+click on a Mac) adds a line or removes it.
- Shift+click selects all visible lines from the line you clicked before to this line. You can select up to 2,000 lines.
- Write what you want in the box under the bar, then press Enter or [Send]. Esc clears the selection.
- A click right after you drag to select text does not change the selection, so you can still copy text.
- The AI reads the selected lines and your words with `read_selection`. Each line is sent with its first 500 characters. If the selection is very large, some lines are left out and the AI is told how many.

## Clearing the log

Open [More] and press [Clear all]. The screen asks once more. Press [Clear] to clear, or [Cancel]. Clearing removes the file shown and the lines the AI added. The file stays in the work's files, and the format stays.

## Undo and redo

Ctrl+Z undoes and Ctrl+Y (or Ctrl+Shift+Z) redoes the last change in the work. They do not work while the cursor is in the search box or the box for the AI.

## Formats

The screen does not guess the format of a log. The AI reads the first lines, then sets the format with `format.set`. The screen then reads all lines again. The format is saved with the work and can be changed at any time.

A format is a preset or a pattern. Both can add `levels` (words to levels) and `join` (lines that do not match join the line above).

The levels on the screen are `error`, `warn`, `info` and `debug`. Common words are read without `levels`. For example FATAL, CRITICAL and ERR are `error`, WARNING is `warn`, NOTICE is `info`, and TRACE is `debug`.

### iso

The time is ISO 8601 at the start of the line. A level word right after it, such as `INFO` or `[WARN]`, is taken out of the text.

```text
2026-12-09T10:00:00Z INFO Server started on port 8080
2026-12-09T10:00:03.512+09:00 [ERROR] Could not connect to the database
2026-12-09T10:00:04Z level=warn msg="disk 91% full"
```

### space-date

The time is a date and a time with a space between them, as Python logging and log4j write it. The level is found in the first part of the line.

```text
2026-12-09 10:00:00,120 [INFO] Server started on port 8080
2026-12-09 10:00:02,004 - app.db - WARNING - Slow query (812 ms)
2026-12-09 10:00:03.512 [main] ERROR com.example.Db - Connection refused
```

### syslog

The time is like `Dec  9 10:00:00`. A leading `<PRI>` gives the level. Without it, the level is read from the start of the message.

```text
Dec  9 10:00:00 web1 nginx[123]: started
<11>Dec  9 10:00:01 web1 app[9]: could not bind to port 80
Dec  9 10:00:02 web1 app[9]: WARNING cache is cold
```

### access

Apache and nginx access logs (combined and common). The status code gives the level: 5xx is `error`, 4xx is `warn`, and the rest is `info`.

```text
203.0.113.9 - - [09/Dec/2026:10:00:00 +0900] "GET /api/orders HTTP/1.1" 200 512 "-" "curl/8.4.0"
203.0.113.9 - - [09/Dec/2026:10:00:01 +0900] "GET /missing HTTP/1.1" 404 0 "-" "curl/8.4.0"
203.0.113.9 - - [09/Dec/2026:10:00:02 +0900] "POST /api/pay HTTP/1.1" 502 157 "-" "curl/8.4.0"
```

### json

One JSON object per line. The time comes from `time`, `timestamp`, `ts` or `@timestamp`. Numbers are read as Unix seconds or milliseconds. The level comes from `level`, `severity` or `lvl`, and pino's numbers (30, 40, 50) work too. The text comes from `msg` or `message`, and the other fields follow it as JSON.

```text
{"time":"2026-12-09T10:00:00Z","level":"info","msg":"server started","port":8080}
{"ts":1765274400000,"severity":"WARNING","message":"retrying"}
{"level":50,"time":1765274401,"msg":"payment failed","order":42}
```

### A custom pattern

When no preset fits, give a regular expression with the named groups `time`, `level` and `text`. `text` is required. The pattern is matched from the start of each line. `levels` maps the words in the `level` group to levels. `name` is shown on the screen.

For Android logcat lines like these:

```text
12-09 10:00:00.120  1234  1250 I ActivityManager: Start proc com.example
12-09 10:00:00.512  1234  1250 E AndroidRuntime: FATAL EXCEPTION: main
```

the AI sends:

```json
{
  "op": "format.set",
  "input": {
    "pattern": "^(?<time>\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3})\\s+\\d+\\s+\\d+ (?<level>[VDIWEF]) (?<text>.*)$",
    "levels": { "E": "error", "F": "error", "W": "warn", "I": "info", "D": "debug", "V": "debug" },
    "name": "Android logcat"
  }
}
```

A pattern must be safe to run on every line, so these rules apply. The AI gets a clear error when a rule is broken.

- At most 300 characters.
- Named groups can only be `time`, `level` and `text`. Use `(?: )` for other groups.
- No back references such as `\1`.
- A group cannot be repeated with `*`, `+` or `{n,m}`. Only `?` may follow a group. Repeat a single part instead, such as `\S+` or `[^\]]*`.
- `.*` or `.+` at most twice, and at most 12 parts repeated without end.
- Only the first 1,000 characters of a line are matched. The rest of the line stays in the text.
- `format.set` also tries the pattern on long test lines. A pattern that takes too long is refused.

If reading all lines with the format takes more than 3 seconds on the screen, the rest of the lines show as they are, and the screen says so.

## For the AI

### Loading a log and setting the format

1. To load a file the person names, copy it into this screen's folder (`screen_folder.full_path` in `describe_document`), add it with `add_file`, and send `log.load` with the file id. Give `lines` when you can count the lines of the file.
2. Read the log with `read_concept`. The first 40 lines of the file are shown as `f1 | ...`. When the person opened the file on the screen, the last 50 lines are shown too. A file the person opened is listed under the changes by other participants until you send a request, so first send `apply_operation` with empty steps to take it in, then read.
3. Pick a preset that fits, or write a pattern. Send `format.set`. Add `join: true` when the log has stack traces or other lines that continue the line above. If you added lines yourself, the answer says how many of the last added lines match.
4. Read again and check a few lines. Each line now shows as `f12 | time | level | text`. A line that joins the line above shows "(joins the line above)". If the time or level is wrong, send `format.set` again.

You read only the first 20,000 characters of a file, because the core gives no more of a file to plugins. For other parts of a large file, read the file itself from the disk if you can, or ask the person to select lines on the screen.

### Operations

| Operation | Input | What it does |
| --- | --- | --- |
| `log.load` | `file` (work file id), `lines` (optional, number of lines), `tail` (optional, the screen sends it) | Shows a text file. Replaces the file shown and removes the lines added before. The format stays |
| `line.append` | `lines`: a list of lines, or one text with line breaks | Adds lines at the end. Lines already there never change |
| `format.set` | `preset` or `pattern`, with optional `levels`, `join`, `ignoreCase` (pattern only) and `name` (pattern only) | Sets how lines are read. The screen reads all lines again |
| `format.clear` | none | Clears the format. Lines show as they are |
| `log.clear` | none | Clears the file shown and the added lines. Send it only when the person asks |

Examples:

```json
{ "op": "log.load", "input": { "file": "file-3", "lines": 48213 } }
{ "op": "line.append", "input": { "lines": ["2026-12-09 10:00:00,120 [INFO] Build started", "2026-12-09 10:00:41,002 [ERROR] Test failed: login"] } }
{ "op": "format.set", "input": { "preset": "space-date", "join": true } }
```

### Limits of line.append

- Up to 5,000 lines and 1,000,000 characters in one request. Send more in several requests.
- A line longer than 2,000 characters is cut, and the answer says so.
- The log keeps the last 20,000 lines you added. Older added lines are dropped. The names of the lines (`a1`, `a2`, ...) keep counting and never go back.
- A line cannot be the same as a `$name` of the same request.

### Names of lines and records

- `f12` is line 12 of the file. `a3` is the third line the AI added.
- The record `lg1` (type `log`) holds the format, the file and its line count.
- Added lines are kept in records of type `chunk` (`lc1`, `lc2`, ...), 100 lines each. Read a chunk id as scope to see all its lines.

### Selections

When the person sends lines, `read_selection` describes them with the current format and notes lines that are gone. The selection payload is:

```json
{
  "format": "aic.log/selection-1",
  "rev": "h12",
  "file": "file-3",
  "lines": [
    { "ref": "f1203", "raw": "2026-12-09 10:00:03,512 [ERROR] Could not connect to the database", "rec": "lg1" },
    { "ref": "a4", "raw": "2026-12-09 10:01:00,000 [INFO] retry ok", "rec": "lc1" }
  ],
  "more": 0
}
```

- `raw` is the line as it is, up to 500 characters.
- `more` is the number of selected lines that were not sent because the selection was too large.
- A file line is gone when the log no longer shows the same file. An added line is gone when the log was cleared or the line was dropped.

### Moving data to and from other screens

- `export_data` gives a table with the columns `line`, `time`, `level` and `text`. The whole log is the lines of the file that plugins can read and the added lines. A chunk id or a selection as scope narrows it.
- `import_data` takes a list whose items have `text`. Each item is added at the end of the log. Map another field to `text`, such as `{ "map": { "name": "text" } }`. Items imported before from the same screen are skipped.

## Limits

- One log per screen.
- At most 20,000 lines on the screen: the end of the file, then the lines the AI added.
- Text files only. Pictures and other files are refused.
- No regular expression search and no time range filter on the screen.
- The screen does not make an output file.
