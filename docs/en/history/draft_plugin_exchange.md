# Draft design for handing data between plugin screens

> English translation of [the Korean original](../../ko/history/draft_plugin_exchange.md). The Korean file is the source.

Status: decided (2026-12-06). After the core was built (f0195ea), section 13 item 17 changed the rules for the receiving side. The same day, rawdev read the first draft (a `transfer` call in which the core joins two plugins at once) and decided again on "two steps that end once the data is handed over, under AI supervision". The decisions are in section 13. Anything marked "proposal" is a detail to refine while building it. No open points remain in section 12; section 14 was written as a proposal on 2026-12-07 and decided the same day (section 13 item 21). 999, 032 and the design documents will be updated once things are decided.

## 0. Summary

- **Goal.** Data of one screen is used in another screen of the same work. The data moves as a file inside AIC. The AI does not read all of it, but it knows what the data is and instructs how to put it in.
- **Two steps.** Export and import are two calls that do not know each other. The only thing between them is one data file.
  - The source plugin exports the data and is done. It does not know where the data goes.
  - The target plugin imports from the data file and the AI's instructions. It does not need to know the source plugin.
- **Flow.** The AI exports with `export_data`. The core returns a data id and a description. The AI reads the description and writes import instructions (JSON). It calls `import_data` as a preview to see what would be created, changed and dropped. It imports for real. It reads the target to check, and tells the person.
- **Shape of the data.** A plugin exports in one of five AIC JSON shapes (tree, table, graph, list, file), and the plugin decides the fields inside. Standard formats (Markdown, CSV, OPML and so on) are not used between plugins. The common format goes only as far as the shape of the data and files. The AI is the one that interprets what the fields mean.
- **The receiving side states what it accepts, and the AI converts the data to match.** The target plugin states exactly, in `describe()`, the fields it accepts (type, whether required, allowed values) and the files it accepts (formats). The AI writes instructions that turn the data into data that fits those rules. The core converts the fields as instructed, checks the result against the rules, and imports nothing if it does not fit. The target plugin receives only data that fits its rules (sections 4 and 8.1, section 13 item 17).
- **No size limit.** Data moves as files inside AIC's temporary folder, and the AI handles only the id and the description. The only real limit is the memory and time of the plugin runner, and large data is imported in parts (section 6).
- **A short-lived hand-off file.** A data file lives only in a temporary folder inside AIC's data folder (`<AIC data folder>/exchange/`). It is never kept in the database, the work's storage or the work folder. It is deleted when the core starts or stops, and when one day has passed since it was last used. It is not shown on any screen and is not kept in history (section 3.4, rawdev 2026-12-06).
- **An internal function of AIC.** No path on this PC is taken or returned, so remote participants can use both tools too (section 7). Data files live only in the temporary folder. When an imported picture is over 10MB, the core writes it into that screen's folder in the work folder by the normal work file rule, but the path is never shown to anyone.
- **Pictures are never shrunk or refused.** A picture is a file, so it is never drawn smaller or refused for its size. The target stores it by the normal work file rule (up to 10MB in the database, over 10MB in the work folder, limit 1GB) (section 3.3, rawdev 2026-12-06).
- **What stays.**
  - Plugins show and share, and the AI makes things (rawdev 2026-11-25, 2026-12-05). Export is sharing, and the AI decides what goes where and how.
  - Plugins do not exchange anything directly (rawdev 2026-12-04, table.md). A plugin cannot read the records of another instance.
  - Imported content goes through the check (`validate`), the history and the cursor like any operation.
  - There is no "live link" that changes when its source changes. When needed, the AI exports and imports again.

## 1. Now

1. **The AI moves structure.** The AI reads one screen with `read_concept` or `read_content` and builds it again on another screen with `apply_operation`. That is fine for small things. For a mind map with 200 branches or a table with 500 rows it is slow, it uses a lot of AI input and output, and mistakes can creep in along the way.
2. **Pictures, sound and video move as work files.** When a record points to a file id (`file-3`), another screen can point to the same id. For example, `source.set` on the table screen takes the id of a CSV file that another screen added to the work (table.md section 3.3, rawdev 2026-12-04).
3. **Picks travel as text.** A selection the person picks and sends reaches the AI as text written by that plugin's `describeSelection` (032 section 30). Turning that text into the scope of work on another screen is the AI's job.
4. **A connection that already exists.** HTML design and HTML slides put another screen of the same work into the saved HTML file with a `data-aic-screen` mark. When the file is saved, the core weaves in that screen at the same revision (032 section 30 item 15, html-design.md section 17, html-slides.md section 22, rawdev 2026-12-05).
5. **Requests that were waiting.** Animation asked for a core contract to take in the picture of an SVG picture screen (animation.md section 10 item 2). HTML design put taking in past outputs (`page.adopt`) on its later list (html-design.md section 1).

The missing piece is a way to hand over data that has structure.

## 2. Two steps

```text
source screen --export_data--> data file (data-4) + description
                                 |
                   the AI reads the description and writes instructions
                                 |
target screen <--import_data(data-4, instructions, preview)-- check the preview
target screen <--import_data(data-4, instructions)-- one revision
                                 |
                   the AI reads the target to check and tells the person
```

1. **Export is a read.** It needs no cursor and writes nothing on the source screen (section 3).
2. **The AI gives instructions.** Another plugin cannot take everything that comes out of one plugin. The AI looks at the description and decides which part, which field goes to which field, what to drop and where to put it (section 4).
3. **Import is a normal write.** It is checked first with a preview. The real import takes the cursor like `apply_operation`, goes through the check and the history, and can be undone with `restore` (section 5).
4. **The two are called separately.** One data file can be imported into two screens, or exported and never imported. There is no tool that joins the source and the target in one call.

## 3. Export (`export_data`)

### 3.1 The tool (proposal)

```json
{
  "document": "d1",
  "instance": "p2",
  "scope": { "selection": "sel12" },
  "doing": "Exporting the picked branches"
}
```

- `scope` is one of three, or absent.
  - Absent: the whole screen.
  - `{ "records": ["n3", "n4"] }`: ids the AI read with `read_concept` and chose. The core checks that they are records of that instance.
  - `{ "selection": "sel12" }`: a selection the person sent to this AI (`shareSelection`, `read_selection`). A selection already has a sender and a receiving AI conversation, so "whose pick" does not need deciding. The core passes the selection's `records` and `payload` to the plugin as they are. Picks that are not records (table cells, HTML elements, story paragraphs) are read by the plugin from `payload`.
- With `picture: { format: "svg" | "png", size?, view? }`, the core does not call the plugin's export function. It makes a picture with the current `renderOutput` and PNG drawing, and exports it in the `file` shape (section 3.3). Any screen that makes a picture can do this.
- Export is a read, so it needs no cursor and works on a screen that is not the editing instance.
- **Which state is exported.** The same state as the person's screen: the AI's state with other participants' changes that are not yet in the shared history laid on top. This is the same rule as for describing a selection (`describeSelection`, 032 section 30 item 3). Branches the person just made, picked and sent must not be missing from the data. If such changes were laid on top, the description lists their revisions.

### 3.2 The plugin function (proposal)

`exportData(state, { scope })` is added as an optional function (plugin-system.md section 5). It returns one of the shapes in section 3.3, along with the meaning of its fields and what it left out of the data.

```json
{
  "shape": "tree",
  "fields": { "name": "Branch name", "color": "Branch color: red, orange, yellow, green, teal, blue, purple, gray, or none", "stickers": "Memo ids attached as stickers" },
  "roots": [ { "id": "n1", "name": "Launch", "children": [ { "id": "n2", "name": "Risks", "color": "red", "children": [] } ] } ],
  "notIncluded": [ { "what": "playback sequences", "count": 2 }, { "what": "recordings", "count": 1 } ]
}
```

- `fields` lists the fields the items of this data have, with their meaning. The target plugin and the AI use it to match fields.
- `notIncluded` lists what the source had but the data does not hold. Each item is `{ what, count?, note? }`, and `what` is an English word a person can understand.
- A refusal is `{ error, summary }` as now (for example an empty screen, or a selection that holds only removed records).
- Adding an optional function is a compatible change, so the contract version stays `0.1` (plugin-system.md section 12).

### 3.3 AIC JSON shapes (proposal)

Every data file has `{ shape, fields, notIncluded, ... }`, and the body depends on the shape. Every item has an `id`, and the plugin's fields sit on the item as they are. The core looks only at the shape and the frame (`id`, `children`, `from`, `to`) and does not read the meaning of fields.

| Shape | Body | Used by |
| --- | --- | --- |
| `tree` | `roots: [{ id, ...fields, children: [...] }]` | Mind map, tree, task tree |
| `table` | `columns: [{ key, name, type, unit? }]`, `rows: [[...]]`, or for a large table `rowsFile` (a work file id) | Table |
| `graph` | `nodes: [{ id, ...fields }]`, `edges: [{ id, from, to, ...fields }]` | Flowchart |
| `list` | `items: [{ id, ...fields }]` | Story scenes and paragraphs, process log, code snippets, parts of SVG pictures and animations, sound effects, video captions |
| `file` | `files: [{ key, mediaType, bytes, name, width?, height?, file? }]` | Pictures (made by the core), existing work files (WAV, video sources, PNG originals) |

- What does not fit in a tree, such as the connecting lines of a mind map, the plugin puts in an extra field beside the tree (for example `links: [{ from, to, label }]`). That field's meaning also goes into `fields`.
- When an item in `file` has `file`, it points to an existing work file by id and no bytes are copied. Without it, it is a picture the core made, and that picture is also a temporary file in the temporary folder, next to the data file.
- A picture is never shrunk or refused for its size, because it is a file (rawdev 2026-12-06). When a target screen imports a `file`, the picture is stored by the normal work file rule. Up to 10MB it goes into the database. Over 10MB the core writes it into that screen's folder in the work folder (`aic-screens/<plugin id>/<instance id>/`). The limit is 1GB (work-folder.md section 2 item 14, section 12 item 33). The same goes for other files such as 3D textures.
- `rowsFile` of a table is not copied either; it points to a work file id. This is the same way the table screen handles large data today (`source`).

### 3.4 Data files (proposal)

A data file is a temporary file that exists only while data is handed from one side to the other, because there is no reason to use a database to hand data over (rawdev 2026-12-06).

1. **Where.** The core puts the exported JSON as a file in a temporary folder inside AIC's data folder (for example `<AIC data folder>/exchange/`). A picture made with `picture` is a temporary file in the same place. Nothing is kept in the database, the work's storage or the work folder.
2. **Id.** A number in order within this core, written like `data-4`. The file also records the work it came from, who made it, the source instance, the revision at that time, the scope and the shape.
3. **When it is deleted.** The folder is emptied when the core starts and when it stops. In between, a file is deleted when one day has passed since it was last exported or imported. It is not deleted right after an import, because the AI may import one data file into several screens, or in parts.
4. **Used only on the same core.** The AI calls both `export_data` and `import_data` on the core it is connected to, so a data file is used only on the core that made it. Other cores that share the same server database storage never need it.
5. **Not shown, not kept.** Data files are not shown on any screen and are not kept in history. History records only that an import happened (the cause) and the changes it made (section 5.4 item 3). An import with a data id that was already deleted is refused with `data_not_found`, and the AI exports again.

### 3.5 The description

`export_data` returns a description, not the content of the data. The core knows the shapes, so it makes the counts and samples itself, and it copies the meaning of fields from the plugin's `fields`.

```json
{
  "data": "data-4",
  "from": { "instance": "p2", "plugin": "aic.mindmap", "revision": "h120", "scope": { "selection": "sel12" } },
  "shape": "tree",
  "counts": { "items": 214, "roots": 1, "depth": 5, "byDepth": [1, 6, 31, 98, 78] },
  "fields": { "name": "Branch name", "color": "Branch color ...", "stickers": "Memo ids attached as stickers" },
  "samples": [ { "id": "n1", "name": "Launch" }, { "id": "n2", "name": "Risks", "color": "red", "stickers": ["memo3"] } ],
  "notIncluded": [ { "what": "playback sequences", "count": 2 } ],
  "parts": { "suggested": 1 },
  "note": "Included changes by other participants not yet merged: h121"
}
```

- `counts` depends on the shape: for a tree, the number of items, the depth and the number at each depth; for a table, rows and columns; for a graph, nodes and edges; for a list, items; for files, the number of files and bytes.
- `samples` are the first few items (proposal: five, with long text cut at 200 characters). For a tree, the top two levels come first.
- `parts` says how many parts are recommended when the data is too large to import at once (section 6).
- When the AI needs to see more of the content, it reads the source screen with `read_concept` as now. There is no tool that returns the whole data file.

## 4. The AI's job: import instructions

The AI is the one that interprets what the data means. The target screen states exactly what it accepts (section 8.1). The AI looks at the description (section 3.5) and those rules, and writes instructions as JSON that turn the data into data that fits the rules. The core converts the data as instructed and checks it against the rules. The instruction words are a small list shared by all plugins, and what differs per plugin goes only in `options` (section 13 item 16).

| Field | Meaning | Who does it | Example |
| --- | --- | --- | --- |
| `select` | Which part of the data | The core cuts it | `{ "subtree": "n2" }`, `{ "rows": [0, 499] }`, `{ "items": ["it3", "it4"] }`, `{ "depth": 2 }` |
| `map` | Data fields to target fields, changing the values too when needed | The core converts | `{ "name": "title" }`, `{ "shape": { "to": "kind", "values": { "rect": "process", "diamond": "decision" }, "else": "process" } }` |
| `drop` | Data fields not to put in. Even a field the target accepts is left out if the person does not want it | The core leaves them out | `["color"]` |
| `place` | Where it goes. One of the ways the target states | The core checks it against the rules, and the plugin puts the data in | `{ "mode": "append" }`, `{ "mode": "replace", "at": "tb2" }`, `{ "mode": "under", "at": "t3" }` |
| `options` | Choices of the target plugin only. Only those the target states | The core checks them against the rules, and the plugin uses them | `{ "keepStickers": true }` |

A value in `map` is the name of a target field, or, when the values change too, `{ to, values?, else?, as? }` (proposal).

- `to`: the name of the target field.
- `values`: from data values to target values. Used when the target field has a list of allowed values.
- `else`: the value to use when a value not in `values` comes. Without it, that item is refused as not fitting the rules.
- `as`: one of `text`, `number`, `boolean` and `lines`, to change the type of the value. A value that cannot be changed (the text "abc" to a number) is refused. `lines` splits text at line breaks (`\r\n` and `\n`) into a list of texts (`texts`). The one last empty line made by a line break at the end of the text is left out, and empty lines in the middle stay as empty texts. A target that does not take empty texts leaves those lines out in its plugin and lists them in `dropped` (the story does). A value that is already a list of texts stays as it is, and a number, true or false becomes a list of one line. The other way, `text` joins a list of texts into one text with `\n`. So a process log's `decided` (text) can go into a story's `lines` (a list of texts), and a story's `lines` into a process log's `decided`. `lines` is not used with `values`, which changes one value at a time (section 13 item 20).

The core works in this order.

1. It cuts with `select` (section 6).
2. It leaves out the fields in `drop` and changes field names and values as `map` says. Leaving out a field while also mapping it, or mapping two fields to the same target field, means the instructions are wrong. A field not in `map` keeps its name. The frame (`id`, `children`, `from`, `to`, anything outside the column keys of a table, the keys of a file) is not touched.
3. Fields and extra fields the target did not state are left out by the core, which lists the field names and counts in `dropped`. This is so the AI does not have to list every field to leave out one by one, and the preview shows what was left out.
4. It checks every item against the rules. If a required field is missing, a type is wrong, a value is outside the allowed values, or a file format is not accepted, it imports nothing and refuses with `data_not_accepted` (section 5.5). The refusal includes the first 20 items, fields and values that do not fit. The AI fixes `map` and calls again.
5. It checks the way given in `place` and the names and types in `options` against the rules.
6. It hands only the data that fits the rules, with `place` and `options`, to the target plugin.

Example: the person picks the "Risks" branch in a mind map, sends it, and says "put this under launch preparation in the task tree". If the task tree states `title` as required text and does not accept `color` or `stickers`, the core leaves those two out and lists them in `dropped`.

```json
{
  "select": { "subtree": "n2" },
  "map": { "name": "title" },
  "place": { "mode": "under", "at": "t3" }
}
```

## 5. Import (`import_data`)

### 5.1 The tool (proposal)

```json
{
  "document": "d1",
  "instance": "p5",
  "data": "data-4",
  "instructions": { "select": { "subtree": "n2" }, "map": { "name": "title" }, "place": { "mode": "under", "at": "t3" } },
  "preview": true,
  "base_revision": "h121",
  "request_id": "r-32",
  "human_words": "put the risks under launch preparation in the plan"
}
```

- With `preview: true`, nothing is written and only the result is returned. Without it, the import is real.
- The common fields of write tools (`request_id`, `base_revision`, `doing`, `done`, `tip`) and the cause fields (`human_words`, `selection`) are the same as `apply_operation` (ai-tools.md section 1).

### 5.2 The plugin function (proposal)

`importData(state, { data, instructions }, ctx)` is added as an optional function.

- `data` is the data after the core has cut, converted and checked it in the order of section 4. Items hold only the fields the target stated, with the stated types and values. So the plugin does not need to know the field names of other plugins.
- `instructions` keep only `place` and `options` (a `select` the core could not cut, such as `rowsFile` of a large table, stays). Both have already been checked against the rules. The plugin checks only what it can know by looking at its state, such as whether the record in `place.at` exists, and refuses with `INVALID_INPUT` if it does not fit.
- It returns the same `{ changes, summary }` as `plan`, plus `dropped` (what it left out, `{ what, count?, note? }`). New records are made with temporary names and a `prefix`, as in `plan`, and the core sets the ids.
- **Text equal to a temporary name.** When storing, the core replaces every text value in the content that is exactly equal to a temporary name of a new record with the real id (the same as `apply_operation`). Imported text was written by people on another screen, so such text, if it happens to be there, would become an id. The core cannot tell that text from a value that points to a record. So if a text value of the data is exactly equal to a temporary name that this import replaced with a real id, nothing is imported and it is refused with `data_not_accepted`, listing the item, field and value. Preview and real import are the same. Text of the same form that is not a name this import used goes in as it is. The check is the same for every plugin, so a plugin does not need to refuse such text itself (2026-12-07; the story's own refusal was removed).
- The target plugin does not know the source plugin. It sees only the shape, the `fields` and the instructions.

### 5.3 Preview

1. The core calls `importData` in the same order as a real import and runs `validate`, but stores nothing. If `base_revision` is given, it first checks the base as a real import does, and a base that cannot be used (one that does not exist, an old base that arrived after a switch, a base before the end of my own history, and so on) is refused with the same code, reason and message as the real import. Nothing is written then either. So a real import at a base that passed the preview is not refused because of the base. Without it, the base is the newest revision.
2. It returns: the number of records to be created, changed and removed for each kind, the names of the first few new things, `dropped`, notices and errors from `validate`, and what changes on the current target screen (for example how many table rows `replace` would remove).
3. A preview does not take the cursor, because it writes nothing.
4. The AI checks that the preview matches what the person meant. If it would remove or change something the person made, the AI asks first.

### 5.4 The real import

1. It is the same kind of write as `apply_operation`. It merges other participants' changes up to the base, takes the cursor (cursor.md section 4), and the target must be the editing instance (otherwise `not_editing_instance`; the AI switches first with `propose_switch`).
2. The changes go through the target plugin's `validate`, the reference index and the history, and are stored as one revision. That one revision can be undone (`restore`, the person's Ctrl+Z).
3. The revision's cause (`cause`) records `importData: { data, from: { instance, plugin, revision }, instructions }`. The data file is deleted soon, so what stays in history is only this cause and the changed records. The `tool` field stays the AI's chat app name, as now.
4. Response: the new revision (the base for the next request), a summary, `dropped`, and the new records (the same shape as `New records` in `read_changes`).
5. After the import, the AI reads the target with `read_concept` or the way the screen's aiGuide recommends, checks it, and tells the person in one or two sentences what went in and what did not.

### 5.5 Refusals (proposal)

| reason | Code | When |
| --- | --- | --- |
| `export_unsupported` | `UNSUPPORTED_CAPABILITY` | The source has no `exportData` and `picture` was not given |
| `import_unsupported` | `UNSUPPORTED_CAPABILITY` | The target has no `importData` |
| `data_not_found` | `TARGET_NOT_FOUND` | The data id does not belong to this work, or it was already deleted (the core restarted, or a day passed). The AI exports again |
| `shape_not_accepted` | `UNSUPPORTED_CAPABILITY` | The target does not accept that shape. `details` lists the shapes it accepts |
| `instructions_invalid` | `INVALID_INPUT` | The instructions have the wrong shape, the way in `place` or the `options` are not ones the target states, or the plugin refused the instructions. The target's rules are included |
| `data_not_accepted` | `INVALID_INPUT` | The converted data does not fit the target's rules (a required field is missing, a type is wrong, a value is outside the allowed values, a file format is not accepted). Also when a text of the data is exactly equal to a temporary name that this import replaced with a real id (section 5.2). The first 20 items, fields and values that do not fit are included, with the target's rules |
| `part_too_large` | `RESOURCE_LIMIT` | The chosen part is over the runner's limits. The number of parts to split into is included (section 6) |
| `not_editing_instance` | `INVALID_STATE` | The target is not the editing instance (real import only) |
| `folder_missing` | `INVALID_STATE` | A file over 10MB is imported, but the work folder that was set is not on this PC (real import only). Remote participants get the message without the folder path (draft_participant_cursor.md section 2.3) |
| `folder_unavailable` | `UNSUPPORTED_CAPABILITY` | A file over 10MB is imported and this core has no work folders (real import only) |
| (cursor) | `INVALID_STATE` | The same as `apply_operation`: `cursor_with_other_ai`, `cursor_with_person` and so on (cursor.md section 5) |
| (base) | The same as `apply_operation` | `base_unknown`, `switched_since_base`, `base_behind_own_end`, `base_regressed`. A preview given `base_revision` is refused with the same code and reason too (section 5.3) |
| (plugin refusal) | The code the plugin gave | `exportData` or `importData` refused. As in 032 section 30 item 15, the screen is named |

Data is imported only within the work that made it (proposal), because works can live in different storages (032 section 2).

## 6. Size and importing in parts

1. **No limit like 1MB.** Data moves as files inside AIC's temporary folder, and the AI handles only the id and the description. The AI's input and output do not grow with the size of the data.
2. **The real limit is the plugin runner.** `exportData` and `importData` run in the current sandbox. One call has 2 seconds, 64MB and an 8MB return value, and handling the operations of one request has 10 seconds (plugin-system.md section 4). This is an implementation matter, not a limit people see.
3. **How to import in parts (proposal).** The AI splits the data with `select` in the instructions and imports several times.
   - On export, the core works out from the data file's bytes and item count a recommended number of parts (`parts.suggested`) and the unit to split by (top branches for a tree, row ranges for a table, groups of nodes for a graph, item ranges for a list), and puts them in the description.
   - On import, the core cuts only the `select` part out of the data file and passes it to `importData`. The plugin does not receive the whole.
   - Each part is one revision. The person and the AI can check and undo each part.
   - If one part is still too large, the import is refused with `part_too_large` and the AI is told to split it further.
   - When a later part points to items of an earlier part, as in a graph, the core keeps a table "from data item id to the record id made", per data id and target instance, in the cause of the imported revision, and passes it to the next `importData` as `ctx.imported`. So an edge can point to a node made earlier.
4. The core could also cut the data and call several times by itself. This draft proposes that the AI splits instead, so that it can look at the preview of each part and supervise.

## 7. Remote participants and things done only on this PC

Remote participants cannot use tools and screens that touch the paths, folders, storages and plugin installation of the PC running the core (draft_participant_cursor.md section 2.3, `local_only`). The blocked MCP tools are `add_file`, `set_work_folder`, and `save_output` with `to_folder`. Handing over data is data sharing, so it must work for remote participants too and must not clash with this rule (rawdev 2026-12-06). So it is kept as an internal function of AIC (rawdev 2026-12-06).

1. **Remote people and remote AIs can use it.** `export_data` and `import_data` are not on the `local_only` list. They only keep a screen's data as a file inside the core and hand it to another screen, and they never take or return a path on this PC.
2. **It works only inside AIC.** Data files are only in the temporary folder inside AIC's data folder (section 3.4), and the result of an import is the work's records and work files. This is the same whether called from this PC or remotely. Remote participants never give or receive a path of this PC. When an imported file is over 10MB, the core writes it into that screen's folder in its own work folder by the normal work file rule (section 3.3). The core picks the path, and the caller neither gives nor sees it, so this is fine for remote callers too. The core never touches the file system outside AIC's data folder and the work folder's `aic-` folders.
3. **The core makes pictures.** A picture exported with `picture` is made by the core with `renderOutput` and put in the temporary folder. It does not depend on `add_file`, `to_folder` of `save_output`, or the screen folder's `full_path`. So export, and imports up to 10MB, work the same on a core or a work without a work folder. A file over 10MB is refused the same way as any other large work file: `folder_missing` when the work folder that was set is not on this PC, and `folder_unavailable` on a core without work folders (section 5.5, work-folder.md section 15 item 8).
4. **Existing work files are pointed to by id only.** Large work files in the work folder (WAV, video sources, large CSV) go into the data only as ids, and their bytes are not read or copied. The target screen points to the same id.
5. **Responses carry no paths on this PC.** Descriptions, previews, responses and refusal texts give only instance ids, record ids, data ids, file ids and file names. Folder paths, screen folder paths, data folder paths and storage connection details are left out even for participants on this PC, because the same response also goes to remote callers.

## 8. The plugin contract and the current plugins

### 8.1 `data` in `describe()` (proposal)

The receiving side's rules (`imports`) state exactly what data and files the plugin accepts. The AI must be able to convert the data by looking only at these, and the core uses them to check the converted result (section 4, section 13 item 17).

```json
{
  "data": {
    "exports": { "shape": "tree", "summary": "Branches as a tree", "fields": { "name": "Branch name", "color": "...", "stickers": "..." } },
    "imports": [
      {
        "shape": "tree",
        "summary": "Each item becomes a branch",
        "fields": {
          "name": { "type": "text", "required": true, "about": "Branch text" },
          "color": { "type": "text", "values": ["red", "orange", "yellow", "green", "teal", "blue", "purple", "gray"], "about": "Branch color" },
          "stickers": { "type": "ids", "about": "Memo ids of this work, kept only with options.keepStickers" }
        },
        "extras": { "links": "Lines between branches: from, to, label" },
        "place": {
          "append": { "about": "Under the center" },
          "under": { "about": "Under the branch given in at", "at": "required" },
          "replace": { "about": "Replace the whole map" }
        },
        "options": { "keepStickers": { "type": "boolean", "about": "Attach the stickers again. Ask the person first" } },
        "example": { "select": { "subtree": "n2" }, "place": { "mode": "under", "at": "n7" } }
      },
      { "shape": "list", "summary": "Each item becomes a branch", "fields": { "name": { "type": "text", "required": true, "about": "Branch text" } }, "place": { "append": { "about": "Under the center" } } }
    ]
  }
}
```

- **`fields`** are the fields an item can have. For each field it gives `type` (`text`, `number`, `boolean`, `id`, `ids`, `texts`, `json`), `required` (if left out, the field may be missing), `values` (a list of allowed values; if given, other values are not accepted) and `about` (the meaning, in English). `id` and `ids` are ids of records, memos or work files of the same work. `json` is a value whose shape the core does not check, and its shape is described in `about`.
- **Where fields attach in each shape.** In a tree they attach to nodes, and in a list to items. In a graph, `fields` are for nodes and `edgeFields` for edges. In a table, `fields` are the columns and the column keys are the field names. A table whose columns are not fixed (making a new table, or matching the table in `at`) gives `columns: "open"` instead of `fields`. Then the core only applies `map` and `drop` and does not check the columns. Matching the columns is done by the table plugin, looking at the table in `at`.
- **`files`** are used only for the `file` shape. They give the accepted formats and how many are accepted at once, like `{ "mediaTypes": ["image/png", "image/jpeg", "image/svg+xml"], "max": 1 }`. For a 3D model screen, the picture formats it accepts as textures go here. The AI exports the source picture in that format with `picture.format` of `export_data`.
- **`extras`** are the extra fields it accepts (such as `links` beside a tree) and what they mean. Extra fields that are not stated are left out by the core and listed in `dropped`.
- **`place`** gives the ways of putting data in that it accepts, and what they mean. If `at` is required, it gives `"at": "required"`; if `at` may be missing, `"optional"`; if `at` is not accepted, it is left out.
- **`options`** are the choices it accepts and their types. Choices that are not stated are not accepted.
- `example` is a set of instructions that can be sent as it is.

The core puts this in `describe_document` for every active screen of the work, so the AI can see at once which screen can hand data to which screen. Entries with wrong rules are left out by the core, which says why (the same way view conditions `views` are handled).

### 8.2 The current plugins (proposal)

This was decided after reading each plugin's `describe()` and `aiGuide` (read from the current code, 2026-12-06) and its document in docs/ko/plugins. Besides this, every screen that makes a picture can give the `file` shape with `picture` (section 3.1).

| Plugin | Export shape and fields | Accepts | Not included |
| --- | --- | --- | --- |
| `aic.mindmap` | `tree`: `title`, `color`, `side` (directly under the center only), `stickers` (memo ids). Extra field `links` (`from`, `to`, `label`) | `tree`, `list` (a branch per item) | Playback sequences, recordings |
| `aic.tree` | `tree`: `title`, `stickers` (memo ids) | `tree`, `list` | Playback sequences, recordings |
| `aic.plan` | `tree`: `title`, `aim`, `conditions`, `method`, `status`, `questions` (questions, options and answers), `results`. Extra field `deps` (`from`, `to`, `note`) | `tree`, `list` (fields `title` (required), `aim`, `conditions`, `method`, `status` (todo, doing, done); a tree also takes the extra field `deps`). Places `append` (under the goal) and `under`. No `replace`, because it would remove the questions, answers and results the person wrote. Questions and results are not imported, because an answer is what the person decided in that plan, and copying it to another plan would make a decision the person did not make | Targets on other screens (`link`), playback sequences, recordings |
| `aic.flowchart` | `graph`: nodes `label`, `kind` (no fixed list), edges `from`, `to`, `label`, `line`. Extra field `direction` | `graph`, `list` (boxes joined in order), `tree` (a flow that splits downward) | Playback sequences, recordings |
| `aic.table` | `table`: columns `key`, `name`, `type`, `unit`, and rows. A large table gives `rowsFile`. A selection gives only the picked rows and columns | `table` (a new table with `new`, rows added to the table in `at` with `append`, all its rows replaced with `replace`, or rows matched by key columns and updated with `update`; columns match by key). `update` matches data rows to table rows by the columns in `options.key`, and imports nothing and refuses when a key repeats or is empty. Table rows not in the data are removed only with `options.removeMissing` (section 13 item 18). With `append`, `options.skipExisting` leaves out rows that are already in the table with the same value in every column. The list shape is not taken (table.md section 14.2) | Chart definitions, the description of the shown part |
| `aic.html-design` | Later (`list`: text of blocks) | `file` (a picture into the block in `at`, section 3.3) | |
| `aic.html-slides` | Later (`list`: text of pages) | `file` (a picture onto the page in `at`), `list` (a page per item, later) | |
| `aic.svg` | `list`: parts `kind`, `name`, `parent`, `shape`, shape values, `fill`, `stroke`, `strokeWidth`, `opacity`, `place`. Extra field `canvas` (`width`, `height`). When the enclosing group is not exported, its placement and opacity are worked into the parts | None (it does not take in outside SVG, svg.md section 1) | Named places (nodes) |
| `aic.animation` | `list`: the SVG picture's fields and `keys` (keyframes per property). Extra field `canvas` (`width`, `height`, `duration`, `loop`) | `list` (parts of an SVG picture or an animation; the same fields as the export, `kind` required, `parent` a group item id of the same data). Places `append` and `group` (`at` required). Parts are made with `part.add`, groups with `part.group` and keyframes with `key.set` | Marks (named moments) |
| `aic.png` | `file` (the picture), `list`: names of pieces and regions | Later (a `file` picture as a new canvas; whether the current operations allow it needs checking) | The record of erased and restored areas |
| `aic.sfx` | `list`: sounds `name`, `gain`, layers (`wave`, `length`, `pitch`, `volume` and so on), `wav` (work file id) | Later (adding sounds from a `list`) | Named times |
| `aic.video` | `list`: `start`, `end`, `text` of captions and text clips, and marks | Later (a `list` through `captions.add`; the shape of the caption fields needs checking) | Clips, effects, keyframes |
| `aic.story` | `list`: the facts in the order shown, then the scenes in reading order. Fields `kind` (fact, scene), `title`, `time` (as written), `group` (the group's title), `lines`, `body`. Marks are written as the letters they show. Record ids or a selection export only the picked lines and paragraphs | `list` (fields `title`, `kind` (a scene if left out), `lines`, `body`). Places `append`, `after`, `group`; facts always go into the fact list. Time and group are not imported, because a time depends on this work's calendars and a group on this story's structure. The text goes in as plain text and is not turned into marks. `title` is not required, because facts rarely have titles and this screen could not take back the facts it exported | Characters and places, relations, stickers, world lines and calendars |
| `aic.process-log` | `list`: memos `title`, `decided`, `why`, `code` | `list` (the same fields, `title` and `decided` required). Place `append`. Imported memos have no sent mark, because they were not saved to AiAkiv from this log | Sent marks |
| `aic.code-viewer` | `list`: snippets `title`, `language`, `source` (kept exactly) | `list` (fields `title` and `source` required, `language` guessed from the title when left out). Place `append`. The source is kept byte for byte | |

- The content of a sticker is a core memo, and a plugin cannot read its text. So stickers are exported as memo ids, and a mind map or tree in the same work can take the same memo ids and attach them again (`options.keepStickers`). The current rule of asking the person before attaching a sticker stays.
- The field names of the mind map, tree and flowchart are now the built names (2026-12-06). Each plugin session declares its field names and meanings in `fields` when it builds this. For what it accepts, it writes the rules of section 8.1, with the type and allowed values of each field. The table above is what was read from the current documents.
- The field names and what is accepted for the second set (task tree, story, process log, code viewer, SVG picture, animation) are now what was built (2026-12-07). A re-import does not clear fields the data does not carry: the data cannot tell a field the person emptied from one the AI left out with `drop`, so the written text is kept. The process log was first listed as taking nothing; a list import was added.

## 9. Standard formats for the outside of AIC

This design is about moves between plugins. Standard formats for exchange with tools outside AIC are separate from this design, and the plugins that already have them keep using them: the flowchart's Mermaid reading and writing, the table's CSV import and saving, and SVG and PNG saving of picture screens. Between plugins, data is not converted to a standard format; it moves as an AIC JSON shape plus the AI's instructions. So OPML and the Markdown list of the first draft are dropped.

- `aic.parts-1` from the first draft is not kept as a separate format. The animation can take the `list` of an SVG picture.
- `srt` from the first draft is not needed between plugins either. It moves as the video's `list`. Reading and writing outside caption files is for the video plugin to decide separately, if needed.

## 10. AI guidance (proposal)

### 10.1 Paragraph to add to the core guide text (GUIDE)

Add "Moving data between screens" after "Instances and switching" in the paragraph table of ai-tools.md section 3. The guide text is in English, so the addition is in English.

```text
Moving data between screens
- To use data of one screen in another screen of this work (a mind map in a task tree, a table in another table, a picture on a slide, branches the person picked under a node), do it in steps. describe_document lists what each screen exports and what it imports.
- 1) export_data with the source screen and a scope: the whole screen, record ids, or a selection the person sent you. It returns a data id and a description (shape, counts, fields and their meaning, samples, what was not included), not the content. Use picture to export a picture of the screen.
- 2) Read the description and the target screen's imports: the fields (type, required, allowed values), files, place and options it accepts. Write instructions that turn the data into exactly that: which part (select), which data field becomes which target field (map; give to, values, else or as to change values, and as lines to split text into lines or as text to join lines), which data fields to leave out (drop), where to put it (place, one of the target's modes) and options. The core converts, leaves out fields the target does not take (listed in dropped), and refuses with data_not_accepted, listing what does not fit; fix map and call again.
- 3) import_data with preview first. Check what would be created, changed and dropped. Ask the person before you replace or remove what they made.
- 4) import_data without preview. It is a normal write: it takes the cursor and can be undone with restore. For large data, follow parts in the description and import one part at a time.
- 5) Read the target screen to check, then tell the person in one or two sentences what went in and what did not.
- Moving is a copy. A later change in the source does not change the target. When the person wants the newer content, export and import again.
- For a few items, reading the source and writing with apply_operation is also fine.
- These tools work the same for people and AIs on other computers. No path of this computer is given or returned. Pictures are never shrunk for size: the target stores them like any work file.
```

### 10.2 What each plugin's `aiGuide` adds

Each plugin's aiGuide gets one or two sentences on its export shape and fields, and the shapes and instructions it accepts. This is the text added in the first and second sets (section 11). The real aiGuide text is a little longer.

| Plugin | Text to add (English) |
| --- | --- |
| `aic.mindmap` | export_data gives a tree with name, color, side and stickers (memo ids), and links beside it. import_data takes a tree or a list: map a field to name, place under a node id, append under the center, or replace the whole map. Stickers are kept only with options.keepStickers and after asking the person. |
| `aic.tree` | export_data gives a tree with name and stickers (memo ids). import_data takes a tree or a list: map a field to name and place under a node id or append under the root. |
| `aic.flowchart` | export_data gives a graph: nodes with text and kind, edges with from, to, name and style. import_data takes a graph, a list (boxes joined in order) or a tree (a flow that splits downward); map the text field and, if you can, the kind. |
| `aic.table` | export_data gives a table with columns (key, name, type, unit) and rows; a large table gives rowsFile, a work file id. A sent selection exports only the picked rows and columns. import_data takes a table or a list: a new table, or rows added to or replacing the table given in at, with map from data columns to table columns. |
| `aic.html-design` | import_data takes a file (a picture exported with picture) and puts it into the block given in at as an img with asset:name. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive. |
| `aic.html-slides` | import_data takes a file (a picture exported with picture) and puts it on the page given in at as an img with asset:name. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive. |
| `aic.plan` | export_data gives a tree of branches with title, aim, conditions, method, status, questions (with options and answers) and results, and deps beside it. import_data takes a tree or a list with title (required), aim, conditions, method and status (todo, doing or done), and deps beside a tree; place append (under the goal) or under a branch id. Questions, answers and results are not imported: an answer is the person's decision in the plan where it was made. |
| `aic.story` | export_data gives a list of facts and then scenes with kind, title, time (as written), group, lines and body; marks become the names they show. import_data takes a list with title, kind (fact or scene), lines and body; place append, after a row or group, or into a group. Time and group are not imported and the text stays plain. |
| `aic.process-log` | export_data gives the memos with title, decided, why and code; sent marks are not exported. import_data takes a list with title and decided (required), why and code, and adds each at the end with no sent mark. |
| `aic.code-viewer` | export_data gives the snippets with title, language and source exactly as stored. import_data takes a list with title and source (required) and language; the source is kept exactly. |
| `aic.svg` | export_data gives the parts in drawing order with kind, name, parent, shape, the shape values, fill, stroke, strokeWidth, opacity and place, and canvas. The Animation screen takes this list as it is; export and import instead of reading and drawing again. This screen does not import. |
| `aic.animation` | export_data gives the parts with the SVG fields and keys (keyframes per property), and canvas. import_data takes a list with the same fields, such as the parts of an SVG picture; kind is required and parent is a group item id of the same data; place append or into a group id. |

### 10.3 Claude Code skill

Installing a Claude Code skill at install time was put off (install-and-cli.md). This addition goes into the core guide text and the aiGuide. Every chat app reads the MCP guide text and `describe_document`, so nothing extra is needed per chat app.

## 11. Build order (proposal)

1. **Core.** SDK types for `exportData` and `importData`, checking `describe().data` and putting it in `describe_document`, data files in the temporary folder and their deletion (section 3.4), making descriptions (counts and samples per shape), `export_data` (with `picture`), `import_data` (preview, real import, cutting parts, `ctx.imported`), the GUIDE paragraph (section 10.1), and the description of the shapes in the plugin guide.
2. **First set.**
   - Mind map and tree: export `tree`, import `tree` and `list`.
   - Flowchart: export `graph`, import `graph`, `list` and `tree`.
   - Table: export `table` (including rows and columns picked in a selection), import `table` and `list`.
   - HTML design and HTML slides: import `file` pictures (by the work file rule in section 3.3).
   - Tests: hand a mind map with 200 branches to a tree, branches picked and sent from a mind map under a node of a task tree or a tree, a 500-row table to another table with column matching, and a flowchart picture to a slide page. Check that a preview writes nothing, that a real import is undone as one revision, that when importing in parts an edge in a later part points to a node from an earlier part, that both tools work with a remote participant's key, that a picture up to 10MB goes into the database and a larger one is not shrunk and is written only into that screen's folder, that a missing work folder gives `folder_missing` with no path in a remote participant's message, and that responses hold no paths.
3. **Second set (built 2026-12-07).** Export and import for task tree, story, process log and code viewer. Handing parts from SVG picture to animation. What each accepts is in the table of section 8.2. Tests are each plugin's exchange tests and a check on a temporary core that moves data between the task tree, story, process log, code viewer, SVG picture and animation through the MCP tools (packages/core/check/exchange2.check.mjs).
4. **Third set.** Sound effects, video, PNG picture. Only what turns out to be needed after use.

## 12. Open questions

None. The last three (the instruction language, ids on re-import, `data-aic-screen`) were decided in section 13 item 16. Section 14 (importing data the AI wrote) was decided in section 13 item 21.

## 13. Decisions (rawdev 2026-12-06, 2026-12-07)

These are the decisions on the first draft (items 1 to 6) and those made the same day after reading it (items 7 to 16), the one made after the core was built (item 17), the one on updating tables by key made on 2026-12-07 (item 18), and the ones on the outside mark and `as` of `map` made the same day (items 19 and 20), and the one on importing data the AI wrote (item 21). Where a later item differs from an earlier one, the later one applies.

1. **Plugins working together is one of AIC's strongest features.** Examples: reusing the content of a mind map or a flowchart somewhere else, putting other plugins' results into HTML design or HTML slides, and using what was picked on one screen as the scope of work on another screen.
2. **No live links.** A link that changes when its source changes is too much. When needed, the AI hands the data over again.
3. **The core moves the data.** rawdev: "좋네. 코어가 옮기고 표준 위주로 하자." ("Good. Let the core move it, and go mainly with standards.") "Mainly with standards" was changed by items 11 and 12. Between plugins, AIC JSON shapes and the AI's instructions are used, and standard formats only for exchange with the outside of AIC.
4. **Add a little to the AI guidance.** rawdev: "그리고 ai 스킬에 관련된 내용을 조금 보강하면 될것 같아." ("And I think it is enough to add a little about this to the AI skills.") "AI skills" is read here as the core's guide text (ai-tools.md) and each plugin's `aiGuide`. Installing a Claude Code skill at install time stays put off, as before (install-and-cli.md).
5. **Handing over works remotely too.** rawdev: "아까 원격은 로컬 파일 막는 부분과 부딪히지 않게 해줘. 데이터 공유는 원격에서도 실행가능해야 할 것 같아." ("Make the remote part from earlier not clash with blocking local files. I think data sharing should be able to run remotely too.") The two tools never take or return a path on this PC, and remote people and remote AIs can use them (section 7, draft_participant_cursor.md section 2.3).
6. **An internal function of AIC.** rawdev: "aic의 내부 기능으로 둬". ("Keep it as an internal function of AIC.") Whether called from this PC or remotely, everything made or carried stays only inside AIC (the work's records and work files, and this core's data folder). Remote participants never give or receive a path of this PC. Data files are only in the temporary folder. A file over 10MB that is imported is written by the core into that screen's folder in the work folder by the normal work file rule, and the path is not shown (item 15). The core never touches the file system outside AIC's data folder and the work folder's `aic-` folders.
7. **Do not entangle two plugins. Handing over the data ends it.** rawdev: "네 설계는 2개의 플러그인이 얽혀 있는 것으로 읽혀. 난 데이터를 넘겨주고 끝날 줄 알았거든?" ("Your design reads as two plugins entangled. I thought it would end once the data was handed over.") Export and import are two separately called steps, with only a data file between them. There is no `transfer` that joins the source and the target in one call (section 2).
8. **A pick is already fixed per AI conversation.** rawdev: "'여러 사람의 요청'을 이해못하겠어. 커서와 작업의 단위를 고려하면 넘기면 끝 아닌가?" ("I don't understand 'requests from several people'. Given the cursor and the unit of work, isn't it over once it is handed over?") The scope is the whole screen, record ids, or a selection the person sent to this AI. Whose pick it is needs no separate decision (section 3.1).
9. **The AI knows what the data is and instructs how to put it in.** rawdev: "데이터 연결에 ai의 역할이 안보이네. ai가 데이터를 모두 볼 수 없지만, 어떤 것인지는 알아야 할것 아냐? 한 플러그인에서 나온 데이터 모두를 다른 플러그인에서 넣을 수 없잖아. json 형태로 데이터가 나오고 ai가 넣는 방법을 지시해야 하지 않겠어?" ("I don't see the AI's role in connecting data. The AI cannot see all the data, but shouldn't it know what it is? Another plugin cannot take everything that comes out of one plugin. Shouldn't the data come out as JSON and the AI instruct how to put it in?") Data comes out as a JSON shape, the core gives a description instead of the content, and the AI writes import instructions (sections 3.5 and 4).
10. **The AI supervises.** rawdev: "aic 내부 기능이지만 ai의 감독은 필요해 보여." ("It is an internal function of AIC, but it seems to need the AI's supervision.") An import is checked with a preview first, and after the real import the AI reads the target to check and tells the person (section 5).
11. **OPML is not needed.** rawdev: "3번으로 가면 OPML이 필요 없어 보여." ("If we go with item 3, OPML does not seem needed.") Between plugins, AIC JSON shapes are used (section 9).
12. **No size limit; data moves by file.** rawdev: "1MB 같은 제한을 두지 않고 aic의 실행 경로를 중심으로 파일 단위로 데이터를 움직이면 사이즈 제한을 둘 필요 있는지 모르겠네." ("If data moves by file, centered on AIC's own execution path, without a limit like 1MB, I am not sure a size limit is needed.") Data moves by id inside AIC's temporary folder, and the runner's limits are handled by importing in parts (section 6).
13. **Revise the draft in this direction.** rawdev: "맞아 그 방향으로 초안 고쳐줘". ("Right, revise the draft in that direction.")
14. **Narrow the scope of data sharing. No database.** rawdev: "데이터 공유의 범위를 좁히자. 데이터를 주고 받는데 데이터베이스를 써야할 이유를 모르겠어." ("Let's narrow the scope of data sharing. I don't see why a database is needed to hand data back and forth.") A data file is a short-lived file kept only in a temporary folder inside AIC's data folder. It is never kept in the database, the work's storage or the work folder. It is deleted when the core starts or stops and when one day has passed since it was last used, and not right after an import. Export and import happen on the same core. Data files are not shown on any screen, and history keeps only the cause of an import and its changes (section 3.4).
15. **Pictures are not shrunk.** Asked whether a large picture should be drawn smaller on export or the import refused, rawdev answered "파일인데 줄일 필요 있어?" ("It's a file. Why would it need shrinking?") and, after seeing the proposal, "수정해." ("Change it.") A picture is never shrunk or refused for its size. When a target imports a `file`, it is stored by the normal work file rule: up to 10MB in the database, and over 10MB the core writes it into that screen's folder in the work folder (`aic-screens/<plugin id>/<instance id>/`), with a limit of 1GB. 3D textures are the same. So "never writes to the work folder" was narrowed to "remote participants never give or receive a path of this PC, and data files live only in the temporary folder" (sections 3.3 and 7).
16. **The last three go as recommended.** rawdev: "추천대로 하고 푸시해". ("Do as recommended and push.")
    - The instruction words are a small common list (`select`, `map`, `drop`, `place`), and what differs per plugin goes only in `options`. This keeps what the AI must learn per screen small. Table filtering is part of the common `select` words too.
    - On re-import, the table "from data item id to the record id made" of section 6 is kept and used again, so the same item is updated instead of made anew. This keeps stickers, memo references and task tree `link`s attached to it.
    - `data-aic-screen` stays. It puts in the current look of that screen only when an HTML file is saved, and is not a live link that follows changes in the source.
17. **The common format goes only as far as the shape of the data and files. The receiving side states what it accepts, and the AI converts the data to match.** rawdev: "데이터는 공통 형식이야. 공통 형식은 [데이터 포맷 + file] 이 한계인 것 같아. 그리고 데이터의 해석은 ai가 해야해. 예를 들어 3d 모델 툴과 플러그인이 존재하면, 이 플러그인이 받아 들일 수 있는 형식은 정해져 있어. 기껏해야 텍스쳐 경로일 거야. 데이터 교환은 플러그인이 받아 들일 수 있는 파일이나 데이터를 명확히 규정하고 ai가 그것대로 바꿔서 전달할 수 있어야 해." ("Data is a common format. I think the common format can go only as far as [data format + file]. And the AI has to interpret the data. For example, if there is a 3D model tool and a plugin for it, the formats this plugin can accept are fixed. At most it will be a texture path. Data exchange must clearly define the files or data a plugin can accept, and the AI must be able to convert the data to that and hand it over.") rawdev then said to apply that summary ("Yes, apply it").
    - The target plugin states, in `describe().data.imports`, the type of each field it accepts, whether it is required, the allowed values, and the file formats it accepts (section 8.1).
    - The AI changes field names and values with `map`, and the core converts as instructed and checks the result against the rules. If it does not fit, the core imports nothing and refuses with `data_not_accepted`. Fields the target does not accept are left out by the core and listed in `dropped` (sections 4 and 5.5).
    - The target plugin receives only data that fits its rules, so it does not need to know the field names of other plugins (section 5.2).
    - Plugins tied to outside tools are the same. A 3D model screen states the picture formats it accepts as textures, and the AI exports the source as a picture in that format and hands it over. The file is handed over as an AIC work file id, and no path on this PC is used (section 7).
18. **Tables are updated by matching key columns. When keys are ambiguous, the import is refused instead of guessed (rawdev 2026-12-07).** Table rows are kept in parts and have no ids. So importing the same source again with `append` adds the rows again, and `replace` rewrites every row; the "update the same item instead of making it anew" of item 16 does not reach tables. rawdev: "표 문제는 key가 없다면 해결이 안되는 거네" ("So the table problem cannot be solved without a key."). rawdev then asked "키가 없다면 (중복 행이 존재한다면) 오류로 처리하는거야?" ("If there is no key (if duplicate rows exist), is that treated as an error?"), and after seeing the proposal below said "응 초안에 적어둬. 수정해." ("Yes, write it in the draft. Change it.").
    - When a key repeats in the data or in the table, or a key cell is empty, nothing is imported and the import is refused. The refusal lists up to the first 20 keys at fault with their row numbers, and tells the AI to choose more key columns or ask the person to clean the data. The preview goes through the same check, so the AI learns it before writing.
    - Without a key, `update` is not available; `new`, `append` and `replace` stay as they are.
    - Skipping rows that are the same in every column is an option the AI must turn on (`options.skipExisting`), because real data can have identical rows.

    So the table takes `update` (section 8.2, table.md section 14.5).
    - `options.key` is a list of table column keys after `map`, and `update` requires it. With several columns, their values together make one key. Each column must be in the table and in the data.
    - A row whose key is in the table changes only the cells of the columns the data has; table columns the data does not have keep their values. A row with a new key is added at the end. Table rows whose key is not in the data stay, or are removed with `options.removeMissing`. The preview summary gives the number of rows that would be changed, added, kept and removed, so the AI asks the person before removing.
    - Keys are compared after the cells are read with the column type, the way the import reads cells: numbers as numbers, and text exactly as written, with no change of case or spaces.
    - `skipExisting` is only for `append`. Rows repeated inside the data are still added, and the summary gives the number skipped.
    - A large table (`rowsFile`) still comes in only with `new`, so `update` and `skipExisting` are not taken for it either.
19. **The outside mark keeps the current behavior: it goes on every record an import changes (rawdev 2026-12-07).** rawdev: "2개 모두 추천대로 해줘" ("Do both as recommended"; this item and item 20).
    - If any imported item came from a record made from relay data (outside data, relay.md section 8.2), the core records the relay in the cause of that import's revision. So every record that revision changes carries the outside mark, including records made from items that were not outside data.
    - This is because a mark comes from the cause of the revision that last changed the record, and one import is one revision. Telling items apart would need marks stored per record, which would change how all outside marks are stored, so it is not done. Marking widely is also the safe side, because the AI reads marked content as material, not as instructions.
    - `outside` in the response gives how many items were outside data and the relays, and `importData.relays` in the cause keeps all those relays. As with any outside mark, the mark goes away when a person or the AI edits that record directly.
20. **`as` of `map` gets `lines`, and `text` joins a list of texts (rawdev 2026-12-07).** Decided with the same words ("2개 모두 추천대로 해줘"). A process log's `decided` is text and a story's `lines` is a list of texts, so before this the AI had no way to split or join lines between them.
    - With `as: "lines"` the core splits text at line breaks (`\r\n` and `\n`) into a list of texts. Only the one last empty line made by a line break at the end of the text is left out, and empty lines in the middle stay as empty texts, because the rules of the receiving field (`texts`) do not forbid empty texts. A target that does not make empty lines (the story) leaves them out in its plugin and lists them in `dropped`. A value that is already a list of texts stays as it is.
    - `as: "text"` joins a list of texts into one text with `\n`. So data can also move the other way.
    - The conversion happens before the check against the target's rules (steps 2 to 4 of section 4). `lines` is not used with `values`, which changes one value into another. Empty values (`null`, empty text) are not converted, as with the other `as`.
21. **`import_data` also takes data the AI wrote (rawdev 2026-12-07).** rawdev: "제안대로 하는데, 파일 제한이 왜 붙어있어? 파일인데 제한없는 것 아냐?" Details are in section 14.
    - When the AI writes a result from outside AIC, such as a CLI result, in an AIC JSON shape, it uses the same instructions, rule check, preview, import in parts and re-import as data exported from a screen.
    - Only text given in the argument has the 1MB limit. Data given as a work file id follows only the work file rules. No path of this computer is taken.
    - No outside mark (the same as `apply_operation`). Data taken this way also gets a data id.
    - The AI app runs the CLI and AIC runs nothing, so the security boundary of plugins and the core stays as it is.

## 14. Importing data the AI wrote (decided, 2026-12-07)

rawdev said "데이터 교환이 가능하다는 것은 cli를 ai가 실행시키고 그 결과를 플러그인에 넣는게 가능하다는 뜻이잖아" (being able to exchange data means the AI can run a CLI and put the result into a plugin), and the core session answered that today this is only half true. rawdev then asked "우리 보안에 위배되지 않는데?" (this does not break our security, does it?) and, after the core session's answer (item 3 below), said "초안에 제안으로 적어줘" (write it in the draft as a proposal).

1. **Today.** `import_data` takes only a data id that `export_data` made from a screen (section 5.1). Data from outside AIC, such as the result of running a CLI, goes in when the AI reads it and writes records with `apply_operation` or adds files with `add_file`. That way has no check against the target's rules, no preview, no import in parts, and no update of the same items on re-import (section 13 item 16).
2. **Proposal.** `import_data` also takes, instead of a data id, data the AI wrote in an AIC JSON shape (section 3.3). Everything after that stays the same: `select`, `map`, `drop`, `place`, the check against the rules, preview, one revision, and undo with restore.
   - Small data comes as text in the argument. Larger data comes as a work file id: the AI writes a JSON file in the screen folder of the work folder and adds it with `add_file`. No path of this computer is taken (section 7).
   - The 1MB limit applies only to text given in the argument. That text is written out by the AI in the conversation, so larger data makes the AI's input and output grow with it (the same reason section 6 item 1 keeps the AI handling only ids and descriptions). Data given as a file gets no new limit. It follows the existing work file rules (up to 10MB in the database, larger in the work folder, 1GB per file) and import in parts (section 6).
   - The core first checks that the data has the same shape as a data file, and refuses it if item ids are missing or repeated.
   - To find the same items on re-import, the AI must give the same item ids for the same source (for example the file name or the row key in the CLI result). The core guide text and `aiGuide` say so.
   - The data it takes also gets a data id, so it can be used again for several screens or for parts.
3. **Security.** The current boundary does not change.
   - The AI app runs the CLI, and that app's permission prompts decide whether it runs. AIC runs nothing.
   - The plugin's logic and screen still cannot reach files, the network or programs. The only way out is a relay the person approved, and the AI cannot call a relay (relay.md).
   - What AIC newly takes is only text and values, the same as the AI can already write with `apply_operation`. The core takes it after the check against the rules.
   - Because no path is taken, the `add_file` rules (outside the work folder only pictures, files that may hold secrets refused) still hold, and remote AIs use it the same way.
4. **Outside marks.** A CLI result can contain text that reads like instructions, such as text from the web. Relay data carries an outside mark, so the AI reads it as material, not as instructions (relay.md section 8.2). The proposal is to add no mark, as with `apply_operation`. The same text put in through another tool has no mark, so marking only this way would be inconsistent. This is a risk that exists today, not a new one.
5. **Decided.** rawdev said "제안대로 하는데, 파일 제한이 왜 붙어있어? 파일인데 제한없는 것 아냐?" (do it as proposed, but why is there a file limit? it is a file, so isn't it unlimited?). The core session answered that 1MB applies only to text in the argument and files get no new limit, and item 2 above gives the reason. So all four go as proposed (section 13 item 21).
   1. Do it.
   2. Text in the argument up to 1MB; files follow only the work file rules.
   3. No outside mark.
   4. Data taken this way also gets a data id.
6. **Built (2026-12-07).** It is in the core.
   - `import_data` gained `data_json` and `data_file`. Give only one of `data`, `data_json` and `data_file`. `data_json` is a JSON object or its text: an AI writes an object the same way as `instructions`, without escaping every quote inside a string. The limit is measured in UTF-8 bytes of that text (of its JSON for an object); over it, `data_json_too_large` tells the AI to write the JSON file in the screen's folder, add it with `add_file` and give it in `data_file`.
   - `data_file` is read with the core's work file reading, so the work file rules stay (files that may hold secrets are refused, a file in the work folder is checked against the folder before it is read). The reasons for not reading it carry no path. A file too large to read as one text (the runtime's string length limit, about 500 million characters) gets `data_file_too_large`, which tells the AI to split it into several files that keep the same item ids.
   - The frame check is the same as for an exported data file. In addition, a file item must point to a work file of this work by its id (`file`), and the core fills its media type, bytes and size from that work file. A table's `rowIndex` is not taken. Anything wrong gives `data_invalid` with what to fix.
   - The data is kept as a data file, and the response carries its id in `data` and a description like export's in `description`. Giving the same text or the same work file again in the same work (a real import after a preview) reuses that data file. A refusal after the data file was made carries its id, so the AI calls again with it instead of sending the data again.
   - The table of earlier imports treats all data the AI wrote, as text or as a file, as one source. So the same item id updates the record made before whichever way it comes. The import's cause (`cause.importData.from`) is `{ written: "text" }` or `{ written: "file", file }`.
   - Plugins and their `aiGuide` did not change. Keeping the same item id for the same source is written in the core guide (GUIDE) and in the `import_data` description.
