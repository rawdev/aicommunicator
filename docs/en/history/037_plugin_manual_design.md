# aicommunicator detailed design: two levels of plugin manuals

> English translation of [the Korean original](../../ko/history/037_plugin_manual_design.md). The Korean file is the source.

- Written: 2026-11-18
- Author: Claude (Opus 5.5)
- Basis: rawdev's instruction (2026-11-18). "We need a skill that explains plugins well. Let's make each plugin explain its own features in detail and even provide samples for the hard parts. The core must be able to read a plugin's explanation and present it to the user. Let's make the skill two levels. 1. A collection of plugin summaries. 2. A detailed manual or samples for each plugin."
- Status: rawdev decided the four items in section 7 as proposed (2026-11-18, "implement as proposed").
- Earlier design: [034 Plugin introduction and recommendation](034_plugin_about_and_recommend.md). The manifest's `about`, `examples`, `requires` and `list_plugins` are used as they are.

## 1. What rawdev decided (2026-11-18)

1. Explanations have two levels. Level 1 is a collection of summaries of the installed plugins. Level 2 is a detailed manual and samples for each plugin.
2. Explanations are not always given to the AI. The MCP instructions only say "read the summaries if you need to choose a plugin". After connecting to AIC, when starting a new work, the AI reads the summaries once and tells the human which plugin fits what the human wants to do.
3. Screen usage (`describe().aiGuide`) is given only in works that contain that plugin.
4. For samples, the plugin author arranges usage examples as history and ships them together. A sample may also show use together with other plugins.

## 2. What changes from now

| | Now | After the change |
|---|---|---|
| MCP instructions | GUIDE, a summary list of every installed plugin, and every plugin's `aiGuide` (about 750 to 2,400 characters per plugin). Grows as plugins are added | Only GUIDE and the note "read the summaries with `list_plugins`". Same length regardless of the number of plugins |
| Level 1 summaries | The instructions, `list_plugins`, and `availablePlugins` of `describe_document` | Only `list_plugins`. It also states whether a manual and samples exist |
| Screen usage | Always in the instructions | Given by `describe_document` when the work has an instance of that plugin |
| Level 2 | None | New tool `read_plugin_manual`. Humans see it in the plugin window of the host screen |

## 3. Level 1: the summary collection

- The content is the manifest fields of 034 as they are: package id, name, version, `about`, `examples` (what you want to do and what you do on this screen), `requires`. One more line is added stating whether level 2 exists (manual present, how many samples and their titles).
- It is read through `list_plugins`. This tool already exists, and GUIDE says to use it when creating a new work.
- The "When starting" part of GUIDE changes as follows.
  - When creating a new work (when there is no work, and when the human asks to create a new work), read `list_plugins` once. Listen to what the human wants to do, say in one or two sentences which plugins fit and which combinations work well together, then let the human choose. Do not recommend a plugin you do not know by guessing.
  - If another screen seems needed during work (034 section 4), read `list_plugins` then.
- Remove `availablePluginsText` and `pluginGuides()` from the MCP instructions. Instead keep one line: "Read the available plugins with `list_plugins`. Read it when creating a new work and when another screen seems needed."

## 4. Screen usage only when it is in the work

- `describe_document` gives the `aiGuide` of each package that has an instance in that work (now it gives only that of the editing instance). Even if the same package has several instances, it is included once.
- Add "call `describe_document` once when first opening a work" to the "Work order" of GUIDE. Now it starts by calling `read_changes` and `read_concept`.
- When a new package is added with `add_instance`, its response includes that package's `aiGuide`. This is so it can be used right away without calling again.
- The `LINK_EDITING_GUIDE` of the external connection (`aic.link`) follows the same rule.

## 5. Level 2: detailed manual and samples

### 5.1 What a plugin ships

Add two fields to the manifest. Both are optional, and they may be missing even when publishing to the registry site (section 7, question 3).

| Field | Shape | Meaning |
|---|---|---|
| `manual` | Path of a Markdown file in the package, e.g. `docs/manual.md` | Detailed manual. Every feature of the screen, what the human does and what the AI does, and common places where people get stuck. Text that both humans and AI read |
| `samples` | List of `{ id, title, about, file }` | Usage samples. `file` is a history file in the package (section 5.2) |

- The files go into the package bundle (`.tgz`) and are covered by the fingerprint (036). The core reads only the files and does not call the plugin logic. The registry site shows the manual from the same files.
- Limits (proposal): manual 50,000 characters, one sample 200,000 characters, up to five samples. If exceeded, `aicommunicator-plugin-check` rejects it.

### 5.2 Sample history file

- The author actually works in AIC and exports the history of that work. Add a new command `aic export-sample <work id> --out <file>`.
- The file shape is `aic-sample/1`: the list of plugins used and their versions, and for each revision who (human, AI), the cause (the human's words `human_words`, a selection, a switch), a summary, operations and changes. It follows the shape of the history export ("history bundle" in 010 section 8.5).
- What is removed on export: the participants' real names are replaced with "human" and "AI". Authentication values, connection definitions, and secrets of external connections are not included. Only a summary of external connection run records is kept.
- A sample that uses other plugins lists all plugins used. On a computer where such a plugin is not installed, it also shows "This sample also uses X (not installed)".

### 5.3 Where it is read

- **AI**: new tool `read_plugin_manual({ package, sample? })`. Without `sample` it gives the manual text and the sample list. With `sample` it gives that sample as readable text. The sample text lists, for each revision in order, "Human: (words)", "AI: (summary of what it did)", and "Screen change". The raw operations are given only when `form: "json"`.
- **Human**: in the plugin window of the host screen (036), pressing [Manual] for each plugin shows the manual. Markdown is drawn only as text, headings, lists, tables, and code. HTML and images from outside addresses are not drawn. Samples are shown as text in the same order.
- **AI showing it to the human**: when the human asks "how do I use this plugin?", the AI reads it with `read_plugin_manual`, answers with a summary, and says to open [Manual] on the screen for details.

## 6. The author side

- Add how to write a manual and samples to `packages/cli/plugin-guide.md`. Put an empty `docs/manual.md` template into the starter template (`aic plugin new`).
- For the plugins in the repository (story, plan, tree, HTML design, HTML slides, SVG, process log, mind map), ask each session for one manual and one sample.

## 7. What rawdev decided (2026-11-18, as proposed)

1. **In the first version, samples are only read as text.** Rebuilding a sample as a real work (applying the operations again in order) and paging through it on the screen is left to the next step. Rebuilding requires all the plugins used in the sample, in the same versions.
2. **A sample is an export of a real work's history (section 5.2).** A story format written by hand by the author is not accepted. Only a record of something actually run lets AI and humans trust it and follow along.
3. **The registry site recommends a manual but does not require one.** The check tool only reports when it is missing.
4. **The limits are 50,000 characters for the manual, 200,000 characters for one sample, and up to five samples.**

## 8. What was decided during implementation

These are details decided while implementing this document on 2026-11-18. They are not yet written in 999.

### 8.1 Instructions, list_plugins, describe_document, add_instance

- The instructions are `[GUIDE, watch text (only for a core started with aic), PLUGINS_LINE]`. `PLUGINS_LINE` is exactly the one line in section 3. `availablePluginsText`, `requiresText`, `GUIDE_EXAMPLES`, and `Engine.pluginGuides()` had no remaining users and were deleted.
- The "When starting" part of GUIDE now introduces AIC to a first-time person and then asks what they want to do and whether they want to try a sample. The rule for creating a new work (section 3) is the same single line for first-time people and for people who ask to create a new work. "Call `describe_document` once when first opening a work (including right after creating it)" was added to "Work order". "AI showing it to the human" in section 5.3 was put as one line in "Recommending other plugins".
- An item in `list_plugins` has `manual: true` only when the manual file actually exists, and `samples: [{ id, title }]` only for samples whose file exists. Otherwise the field is left out. This is the same way as 034 section 9, which leaves out the field when there is no introduction or example.
- The full list of installed plugins (`availablePlugins`) was removed from `describe_document`. The table in section 2 made `list_plugins` the only level 1 summary. `details.availablePlugins` in the rejection of work creation was kept.
- Screen usage in `describe_document` is `guides: [{ package, title, aiGuide }]`. The editing instance's package comes first, and the rest are in package id order. The editing instance's `aiGuide` is also removed from the top level and kept only in `guides` (once per package). A package that has only inactive instances is not included, because you cannot switch to it. A package not in this core gets a `note` instead of an `aiGuide`. `list_documents` only uses names per work, so it does not build usage.
- The external connection's usage was renamed to `LINK_GUIDE` and rewritten so it is also correct when the external connection is not the editing instance ("sending, refreshing, and observing work only when that instance is the editing instance, so switch first").
- On success, `add_instance` includes `aiGuide` in its response. It is included even if an instance of the same package already exists. It is text attached to one response so the length does not grow much, and the usage read earlier may have been pushed out of the conversation. It is not included in rejected responses. It is not put into the response the engine stores (resending with the same request id); the MCP tool attaches it.

### 8.2 Manifest fields and the check tool

- `manual` is the relative path of a `.md` file inside the plugin folder, and `samples[].file` is the relative path of a `.json` file. A sample `id` is lowercase English letters, digits, and `-`, up to 40 characters. `title` is up to 100 characters and `about` up to 300. It rejects two entries with the same id or the same file, and unknown fields in a sample entry. This shape check is in `checkManifest`, so the core also does not load a plugin with the wrong shape (the same as the other fields in 034 section 2).
- The file check (`docsProblem`) runs when the bundle is read (`readBundle`). It checks whether the file exists, whether it is UTF-8, the character limit (code points), whether a sample has the `aic-sample/1` shape, and whether the sample's `plugins` includes this plugin. The manual and sample files the manifest points to were added to the files allowed in a bundle.
- The notice that a manual is missing comes from `bundleNotices`. `aic plugin pack`, `publish`, and `install <folder>` show it as "Notice:" and do not reject. The check when publishing to the site (`checkForRegistry`) also does not require a manual.
- The core does not check the files at startup. When reading, if a limit is exceeded or the file is missing, it shows the reason. In a plugin folder copied by hand, files that point outside the folder through a link are not read.
- Since the check rules changed, the version of `aicommunicator-plugin-check` must be raised (from 0.1.0 to 0.2.0). The same version is written in `package-lock.json`, which several sessions share, so it was not raised this time. It is raised before publishing to npm.

### 8.3 Sample file (aic-sample/1) and export

- The file fields are `format`, `title` (work name), `plugins: [{ package, version, title? }]`, `instances: [{ id, package, title?, connection? }]`, `revisions`, `transmissions?`. A revision is `{ revision, who, kind, cause?, summary, operations?, changes }`, and a change is `{ record, type, owner, before, after }`.
- The version in `plugins` is the highest version written on that work's instances. The external connection (`aic.link`) is part of the core, so it is not put in `plugins`; it is written in `instances` with the connection name.
- The exported revisions are participant revisions (operations, undo), the initial one put directly into the common area, instance revisions (add, rename, connection settings, version upgrade), corrections, and switches. Merges overlap with the original changes and are left out (032 section 3.6, the same rule as `read_history`).
- `who` is "human", "AI", or "core". If there are several participants of the same kind, they are numbered in order of first appearance, like "human 2". A revision with no participant is "core".
- Causes are: the human's words (`humanWords`, `text` and `source` without the time); a selection (a selection in an output expands to the chosen text and the human's words, and a selection in a concept screen expands to the instance, the pointed record, and the human's words; the `payload` sent by the screen is not included); an answer (`choice`); a switch (`switch: { from, to, mode }`); a handed-over output; a report id; an instance action (`instance: { action }`); undo; and conflict resolution. The raw operations go in `operations`.
- Not included: participants' real names and ids, the AI program's name and version (`tool`), request ids, times, external connection definitions, authentication values and secrets, external descriptions, external ids and addresses of representations, sent packages and vendor requests and responses, and the body of outputs. For connection settings chosen by the human, only the field names are kept and the values become "(value chosen by the human)", and that revision's summary is rewritten without the values. Run records keep only `{ instance, kind, status, label? }`.
- Text written in the work (record contents, the human's words, memos) goes in as it is. Characters may share names with real people, so names in the text are not changed. That is why `aic export-sample` shows at the end "Before publishing, open the file and check that it has no personal information".
- `checkSample` rejects unknown fields at the top level, in revisions, causes, the human's words, instances, and run records, and checks the shape of `who`. This keeps what was removed on export from being added back by hand, and keeps hand-written stories out (section 7, item 2).
- Export is the core's `exportSample(engine, ctx)`, and only participants of that work can call it. The host API `GET /api/documents/<work id>/sample` accepts only a human key (an AI key gets 403). `aic export-sample` finds a running core, and if none is running, starts one in the background as `aic open` does, then calls that API. If the `--out` file exists it is overwritten. If it exceeds 200,000 characters or the shape is wrong, the file is still written but a warning is shown.

### 8.4 Reading (read_plugin_manual and the plugin window)

- The readable text of a sample (`sampleNarrative`) was placed in the check tool package, so that the registry site can show the same text. For each revision, after "number. (revision) ", it writes the line of the human's words ("Human: "...", and words the AI transcribed as "Human (transcribed by AI)"), the selection line, the line with the participant who made that revision and the summary, and the line "Screen change: <record> <type> added/edited/deleted" (up to twelve, then a count for the rest). Summaries are cut at 500 characters. At the top it lists the plugins used and the ones not installed ("This sample also uses X (not installed).", and if lower in version "(0.1.0 on this computer)"), and the list of screens. At the end it puts the summary of external connection runs.
- `read_plugin_manual({ package, sample?, form? })` does not take a work, so it has no `document` or `doing` field. Without `sample` it returns text (manual text and sample list), or with `form: "json"` it returns `{ package, title, version, manual, problem?, samples }`. With `sample` it returns text, or with `form: "json"` it returns `{ package, title, version, sample, missing, data }` (`data` is the whole sample file). An unknown package or unknown sample is `TARGET_NOT_FOUND`, and a sample that cannot be read is `INVALID_STATE`.
- The host API `GET /api/plugins/<package>/manual` returns the manual and the sample list, and `?sample=<id>` returns the sample's readable text (it does not send `data`, the raw operations). It works even in a core that does not use the registry site, and it accepts both human and AI keys.
- The plugin window has a [Manual] button for plugins that have a manual or samples. Markdown is drawn as elements only for headings, paragraphs, lists, tables, code blocks, inline code, bold text, and horizontal rules. All text is a text node, and HTML is shown as literal text. Images are written as the text "[image: description]" and links as the text "text (address)", and they are not loaded or opened. A sample is shown as text in the same order in a box that keeps line breaks.

### 8.5 The author side

- `docs/manual.md` was put into the starter template, and `"manual": "docs/manual.md"` was written in the manifest. `aic plugin new` also changes the title on the first line of the manual to the plugin name. The descriptions in the template's `logic.js` and `README.md` were also fixed.
- `packages/cli/build.mjs`, which builds the install package, also copies the manual and sample files of the bundled plugins. The plugins in the repository do not have manuals yet (each plugin session handles the request in section 6).
- Section 7.8 (making a manual and samples) was added to `packages/cli/plugin-guide.md`, and sections 2, 2.1, 3.7, 8.3, and 9 were fixed.

### 8.6 What was fixed while shipping the first plugin manual (2026-11-18, requested by the process-log session)

- **Generations are put into samples.** A generation (`begin_generation`, `finish_generation`) is not a revision, so it did not appear in a sample's `revisions`. So work that produces an output, such as "organizing memos into record text", could not be shown as a sample. A `generations` field was added to the sample file. For each finished generation (output), it records only the output id, the participant that made it ("AI" etc.), the format, the starting instance, the range, the section names, the sections whose body did not arrive, and the revision of the state it was made from (`after`). The output body and source text are not included. In the readable text it is shown under the `after` revision as "AI: made output a1(text) from this state (screen p1, whole range, sections ...)", and if that revision is not in the sample, it is collected under "Outputs made" at the end. The sample check also rejects unknown fields in this field.
- **`aic export-sample` also uses a core started with main.ts.** Before, it looked only at the `run.json` left by `aic start`, and if none existed it tried to start a new core and failed with "port already in use". Now, if the address from `AIC_URL` or `--port` answers with the human key of `--data`, it gets the sample from that core. Otherwise it starts one in the background as before.
- **The plugin bundles in tests include manual and sample files.** Once the repository's plugins shipped manuals, the bundle test failed with "manual file missing". When the test collects bundle files, it includes the manifest's `manual` and `samples` files. When making a test plugin with a different id from plugin-tree, it removes the manual and sample fields (because a sample must use its own plugin).
- **The manual window shows its title only once.** The manual window shows "<plugin> manual" as its title, but like the starter template, the first line of the manual had the same title, so it appeared twice (reported by the story session). If the first text line of the manual is a top-level heading (`# ...`), the window leaves it out when drawing (`withoutLeadingTitle` in `host.js`). The manual file itself is unchanged, because a title is better for `read_plugin_manual` and the registry site.
