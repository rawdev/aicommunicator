# Draft design for keeping 3D shapes as files of the work

> English translation of [the Korean original](../../ko/history/draft_3d_shape_files.md). The Korean file is the source.

Status: built (6db44dc, 2026-12-16). three.js storyboard 0.2.0 uses it (8d3cc93). What follows is the state when the building began. rawdev said "설계안 구현 시작해" (start implementing the design), so all the recommendations in section 10 are followed as they are. For section 10 item 10 (the file list), the current list is checked while building, and names are chosen so they are easy to recognize. Status when first written: draft (2026-12-16). No code was changed. three.js storyboard (`rawdev.threejs-storyboard` 0.1.4) keeps the points (mesh) of shapes the AI made with code inside the `model` record. This draft covers how to move those points into files of the work. The core session passed on what was discussed with rawdev on 2026-12-15, and the conditions rawdev decided among them are in section 2. Things to decide are collected in section 10. Whatever this text calls a "proposal" is not yet decided by rawdev. Numbers come from the code, the design documents and the AK records. Others are marked "estimate" or "needs checking".

Related documents: [Draft design for a 3D rough draft plugin](draft_plugin_3d.md), [Plugin structure](../design/plugin-system.md) sections 4 and 7, [Memos, outputs and files of the work](../design/memos-and-files.md) section 8, [Work folder](../design/work-folder.md) sections 4 and 15, [Storage](../design/storage.md) section 9.

## 0. Summary

- **Why.** Each time the logic is called, it receives the whole state as JSON and parses it again. So even fixing the camera of one cut sends the points of every shape (up to 5,000,000 characters in total) into the runner. Also, the HTML the AI saves holds all the points and goes out as the value the logic returns, so it is bound to 8MB (section 1).
- **The first condition (rawdev 2026-12-15).** All records are in the DB, so work started on one computer can be continued on another. This must still hold after shapes move to files. So shape files are always kept in the DB's `blobs`, whether or not a work folder is used (section 2).
- **What stays in the record.** The name, the code, the joints, the parts (name, color, joints, triangle count, box), the file id, and the fingerprint and character count of the points. Only the points go to the file (section 3).
- **Who makes the file (proposal).** As now, the logic runs the code once in `model.add` and `model.set`. It returns the points in the answer of the operation, and the core puts them in a file. "An operation makes a file" must be added to the core contract (section 4).
- **Drawing (proposal).** The person's screen reads the file with `readFile`. The HTML the AI saves uses a new asset kind, where the core puts the text of the file into the JSON data block. The page size is then bound not by 8MB but by the 100MB of merged files (section 6).
- **What is lost.** The core contract grows, and shape files pile up in the work's file list. The AI's picture (`read_image`) still needs the points, so one more contract is needed that passes the file's text to that call only (sections 6 and 9).

## 1. Why change

### 1.1 The current limits

Plugin logic runs inside the core's isolated runner (QuickJS). The limits are `DEFAULT_LIMITS` in `packages/core/src/runner/runner.ts` and `REQUEST_BUDGET_MS` in `packages/core/src/engine/engine.ts`.

| What | Limit |
| --- | --- |
| Time of one call | 2 seconds |
| Memory of one call | 128MB (raised from 64MB on 2026-12-15, commit 178bfec) |
| Stack | 1MB |
| Returned value (JSON text) | 8MB |
| All operation handling of one request | 10 seconds |
| Text of the AI's output passed to an operation (`ctx.artifact`) | 1MB |

The limits of the 3D plugin are in `LIMIT` in `src/values.ts` and `SHAPE_LIMITS` in `src/shape.js`. There can be up to 50 shapes. One shape can have up to 50,000 triangles and 1,000,000 characters of point text. The point text of all shapes together (`LIMIT.meshes`) can be up to 5,000,000 characters. In one check, the points are looked at one by one only in the first 1,000,000 characters (`LIMIT.closeLook`). For the rest, only the kind of characters and the size are checked. The HTML the AI saves can be up to 7MB (`AI_PAGE` in `src/html.ts`).

### 1.2 Problem 1: every point travels even for a small fix

1. The logic keeps no state. For each call it makes a new run context, receives the whole set of records of that instance as JSON, and parses it again ([Plugin structure](../design/plugin-system.md) section 4). The `mesh` field of the `model` record goes in too (`ModelContent` in `src/model.ts`).
2. So even when `shot.set` fixes one camera, `plan`, `validate` and `project` each receive every point. The same is true of `describeSelection` when the person's screen sends what was picked.
3. Measured values (runner at 64MB, [draft_plugin_3d.md](draft_plugin_3d.md) section 5.8 item 5): in a scene with 4,930,000 characters of point text, reading took 133ms, the AI's picture 876ms, and the HTML the AI saves 580ms. Checking the whole work took 637ms.
4. Needs checking: how many ms one request that fixes one camera in this scene takes, and how much of it goes to passing and parsing the state, were not measured. The gain in section 9 becomes exact only with this value.
5. The change history grows too. Each time one record changes, the core keeps its whole content from before and after ([draft_plugin_3d.md](draft_plugin_3d.md) section 3.9 item 4). Fixing a shape with 1,000,000 characters of points once with `model.set` adds about twice that to the history (estimate).

### 1.3 Problem 2: the HTML is bound to the 8MB returned value

1. The HTML the AI saves with `save_output` is text the logic makes with `htmlPage`, and it holds the points of every shape in the JSON data block (`data: { body, meshes }` in `src/html.ts`). This text is the value the logic returns, so it cannot exceed 8MB. The logic stops it at 7MB to leave room for the growth when written as JSON (`RESULT_TEXT` in `src/logic.ts`).
2. Measured values (AK evt_eef23ec5915b488db2c184ae3ea87b1c, evt_835b4a9873ec4ba7862ee31cb391fd83): a scene with 14 large grounds (4,930,000 characters of point text) took 933ms for 5.8MB, and 40 monsters took 1,354ms. A scene with 200 monsters, past the check limit, took 1,801ms for 7,141,416 bytes (7,230,329 characters as JSON), and 94 were turned into boxes. The largest case reaches 1.75 to 1.8 seconds out of 2 seconds, so there is almost no margin.
3. So to raise the point limit of 5,000,000 characters, 8MB must be raised first. rawdev decided not to raise 8MB to 16MB (2026-12-15, [Plugin structure](../design/plugin-system.md) section 4, "Why these numbers"). That basis says "16MB is useful only when the shape limit is raised, and then the first problem is receiving the whole state at every call". This draft deals with that first problem.

### 1.4 Two ways AIC already has

There are already two ways to keep large things outside the returned value.

1. **Fixed files of the package (`bundle`).** When `renderOutput` gives `assets: [{ key, bundle: "ui/viewer.js" }]`, the core puts in the text of the package file when it saves the HTML (from AIC 1.19.0, [Memos, outputs and files of the work](../design/memos-and-files.md) section 8 item 11, `packages/core/src/concept/bundled.ts`). It puts in scripts only, at save time.
2. **Files of the work (`asset:<key>`).** When it gives `assets: [{ key, file: "file-3" }]`, the core streams the file's bytes in as a base64 `data:` address when downloading and when putting it in a bundle (`packages/core/src/files/merge.ts`). It is used only where nothing runs (an image's `src`). The merged HTML can be up to 100MB (`MAX_MERGED_HTML_BYTES`).

The points of a shape are data, not a script or an image, so neither fits as it is. Section 6.3 proposes a third kind.

## 2. The first condition: shapes are always kept in the DB

### 2.1 What rawdev decided (2026-12-15)

All records are in the DB, so work started on one computer can be continued on another. This must hold after shapes move to files too. rawdev's exact words did not reach this draft. This is the meaning the core session passed on.

### 2.2 Where files go now

Checked in the code (`packages/core/src/files/files.ts` lines 1 to 8 and line 579 of `stage`, `FILE_LIMITS.largeBytes` 10MB).

1. **Files up to 10MB go into `blobs` wherever they came from.** This is the same for a work that uses a work folder ([Work folder](../design/work-folder.md) section 15 item 1). The row's `location` is then `db`, and it travels with the history.
2. **Files over 10MB are kept in the work folder.** The DB keeps only the facts and a reduced form ([Work folder](../design/work-folder.md) section 4 item 2, section 15 item 2). A core without the folder feature rejects them with `folder_unavailable`.
3. The documents disagree in one place. [Memos, outputs and files of the work](../design/memos-and-files.md) section 8 item 5 says "a work that uses a work folder (SQLite storage) keeps newly added originals in the work folder regardless of size". But the code and [Work folder](../design/work-folder.md) section 15 item 1 keep files up to 10MB in the DB. This draft follows the code. That sentence must be fixed separately.
4. Small files are part of the history, so they are not deleted. What the person can delete is only the original of a large file (`remove` in `files.ts`).

### 2.3 Rules for shape files (proposal)

1. **Shape files are always kept in `blobs`, regardless of size, storage and work folder.** Files a plugin makes (section 4) come in by a different route from files the person adds, so that route has no branch that sends them to the work folder.
2. **The limit is 2MB per file (proposal).** The points of one shape are up to 1,000,000 characters, and the rest is only the JSON frame, so it fits (estimate). It is kept smaller than 10MB so it never reaches the rules for large files.
3. This way shape files are handled exactly like small files now. The table below is how the current code handles small files, and shape files follow it as is.

| Storage and moving | Where small files go | Where checked |
| --- | --- | --- |
| SQLite, no work folder | `blobs` inside `aic.sqlite` | `files.ts` line 579 |
| SQLite, with work folder | The same. Up to 10MB nothing is written to the folder | `files.ts` line 579, [Work folder](../design/work-folder.md) section 15 item 1 |
| PostgreSQL, MySQL, SQL Server | The `blobs` table of that DB | `store/sql.ts`, `store/server-db.ts` |
| Exporting one work (SQLite file) | Every blob that the work's rows point to is included. The whole history goes with it | [Storage](../design/storage.md) section 9 item 2 |
| Work bundle (zip) | Inside `work.sqlite`. There is no need to pick `originals/` or `folder/` | [Storage](../design/storage.md) section 9 item 3 |
| Exporting the whole storage | In one SQLite file. Only large originals and work folder files are left out | [Storage](../design/storage.md) section 9 item 1 |
| Importing | A blob that already exists is not added again. After adding, row counts and sha256 are compared | [Storage](../design/storage.md) section 9 item 4 |
| Moving to an archive work | File ids are collected from the values of the moved records, the file rows are moved, and the ids inside the records are replaced with new ids. With a different storage, the blobs are moved too | `collectFileIds`, `readBlobs`, `remap` in `archive/archive.ts` |

## 3. Stored form (proposal)

### 3.1 What stays in the `model` record

The current fields are `name`, `code`, `joints`, `parts`, `mesh` and `digest` (`src/model.ts`). Only `mesh` is removed, and two are added.

| Field | Now | After the change |
| --- | --- | --- |
| `name`, `code` | Present | Unchanged. The code is up to 20,000 characters, so it is small even in the record |
| `joints` | Joint name, parent, position | Unchanged. Poses, tracks and checks use these names |
| `parts` | For each part `name`, `color`, `joints`, `triangles`, `box` | Unchanged. The triangle count and box are a summary used without the points |
| `mesh` | Point text for each part (`v`, `i`, `w`) | Removed. Goes to the file |
| `digest` | Fingerprint of the points (`TD.meshDigest`, 16 hex characters) | Unchanged. Used to see whether the file and the record match |
| `file` | None | The id of the shape file (`file-12`) |
| `size` | None | The character count of the points. The limit for all shapes together (`LIMIT.meshes`) is checked without reading the files |

- The box and triangle count of the whole shape are found from `parts`, so they are not kept separately.
- What the logic does without points already works with this summary now. The distance between the feet and the floor (`TD.lowest`) and the enclosing points (`TD.hullPoints`) use the boxes of the parts for shapes made with code, and the coarsest level of the AI's picture is one box per part (`thinParts` in `draw.js`).
- Points are needed in three places: the AI's picture (the svg of `renderOutput`), the HTML the AI saves, and the nearest point of a hand or prop (`TD.nearestOn`, the prop target of `pose.reach` and the "distance between hand and prop" in `read_concept`). Sections 6 and 9 cover them.

### 3.2 What goes in the file

```json
{ "format": "rawdev.threejs-storyboard/mesh-1", "digest": "1a2b3c4d5e6f7a8b", "parts": [{ "name": "torso", "v": "...", "i": "...", "w": "..." }] }
```

1. The order and names of parts are the same as `parts` in the record. Names are written too so that the file alone tells which part is which.
2. `v`, `i` and `w` are the same text that `mesh` holds now. Keeping the form unchanged lets the screen and the unpacking in `draw.js` (`unpackPart`) be used as they are.
3. The file is UTF-8 JSON. The core tells formats apart by content, so it becomes a text file (`kind: "text"`). What follows from this is in section 6.4.

## 4. Who makes the file

Now the AI gives code as the input of `model.add` or `model.set`, and the logic runs the code once inside `plan` and puts the result in the record. Then `validate` checks the result again from the start in a different run context. This is so that if the shape's code cheated the operation, it is caught there (the comment on `validate` in `src/logic.ts`).

Plugin logic cannot make files now. The answer of `plan` is only `{ changes, summary }` (`PlanOk` in `packages/plugin-sdk/src/index.ts`). Only two things can add files: the person's screen (`pickFile`, `addFile`, only with the person's connection ID) and the AI's `add_file` (a path on this computer).

### 4.1 Three ways

| | (a) The logic returns the points and the core puts them in a file | (b) Keep the code as a file and the screen makes the points | (c) Others |
| --- | --- | --- | --- |
| What it does | `plan` runs the code as now and returns the text of the new file with its answer. The core puts it in `blobs` within the same save and puts the id in the record | Only the code is stored. The person's screen runs the code to make the points and adds them with `addFile` | (c1) Keep only the code and run it again each time points are needed. (c2) The AI runs the code on its own computer and adds it with `add_file` |
| When the screen is closed | Works | Does not work. `addFile` accepts only the person's connection ID and works only on the main screen. While only the AI works, no shapes are made | (c1) Works. (c2) The AI needs a tool that can run commands |
| Safety | Same as now. The code runs only in the isolated runner | Code the AI wrote runs on the person's screen. The current design is "no code runs on the person's screen" ([draft_plugin_3d.md](draft_plugin_3d.md) section 5.8 item 6) | (c1) Same as now. (c2) Runs outside isolation |
| Same result for the same code | Same as now | May differ between browsers (needs checking) | (c1) Same. (c2) Not guaranteed |
| Limits | The answer of `plan` must be within 8MB. The points of one shape are up to 1,000,000 characters, so there is plenty of room. `plan` is called separately for each operation, so even if one request makes several shapes, one answer holds only one. The whole request is 10 seconds as now | The screen has no runner limits | (c1) Making one shape takes 0.2 to 0.6 seconds ([draft_plugin_3d.md](draft_plugin_3d.md) section 3.10, section 5.8 item 5). Running 50 shapes again at every drawing exceeds 2 seconds |
| Work for the core | A contract that adds files to the answer of `plan`, and checking new files (section 5) | None | (c1) None |

- The 1MB of `ctx.artifact` does not apply to any of these ways. The code goes as operation input and is up to 20,000 characters. The 1MB is a limit only for when the AI passes an output to an operation.
- The only place 8MB applies is the answer of `plan` in (a), and as above there is plenty of room.

### 4.2 Recommendation: (a)

Only (a) keeps all the current properties (the AI works without a screen, the code runs only once in isolation, the same code gives the same result). (b) blocks the flow where only the AI works, (c1) hits the time limit, and (c2) leaves isolation.

The contract of (a) (proposal):

1. Add `files?: [{ name: "$f1", text, fileName }]` to `PlanOk`. `name` is a temporary name used as a plain text value inside `changes` of the same answer. The core adds the file and replaces that value with the new file id. It is the same idea as `as` of operations.
2. If a file with the same bytes already exists, its id is used. This is the same as `addFile` and `add_file` giving the same id for the same bytes now.
3. What the core checks: the text is UTF-8, it parses as JSON, and it is within the limit of section 2.3. Only one format, `application/json`, is accepted. This is to keep plugins from making formats that could be used as scripts or images (SVG, HTML).
4. An added file is recorded as added by the participant who sent that request.
5. This contract is not only for 3D. It is decided as a contract all plugins use ([draft_plugin_3d.md](draft_plugin_3d.md) section 12 item 4).

## 5. Checks

### 5.1 Now

`validate(candidate, changed)` unpacks the points of changed `model` records with `TD.measurePart` and compares the box, triangle count and fingerprint. Points are looked at only up to 1,000,000 characters at a time (`closeLook`). Past that, only the kind of characters and the size are checked (`src/logic.ts` lines 56 to 59). What is missed then is caught by the drawing side. A part that cannot be unpacked is drawn as empty, and the screen draws points whose fingerprint does not match as a box.

### 5.2 After the change (proposal)

1. **A new file is checked once, in the request that made it.** The core passes to `validate` only the text of files made in that request (for example `validate(candidate, changed, newFiles)`). As now, the logic unpacks the points in a different run context and compares them with `parts`, `digest` and `size` in the record. Files do not change (the same id always means the same bytes), so there is no need to check them again.
2. **The record is checked without the file.** The form of the file id, the form of the summary fields, and the limit on `size` for all shapes together. This is like `quick` in the current `recordProblem`.
3. **`closeLook` is no longer needed.** Only files newly made in one request are checked, so there is no case of checking many shapes at once. Restore and undo only bring back ids of files already checked.
4. **Work received from someone else.** Importing a work (`store/transfer.ts`) does not call plugins even now, and for files it only compares sha256. So shape files of a received work come in without going through the check. The reading side tolerates this as it does now: the screen and the logic draw parts that cannot be unpacked as empty, draw shapes whose fingerprint does not match as boxes, and say so. Whether the core calls the plugin's check on import is decided in section 10 item 5.
5. As now, the code of a work received from someone else does not run until someone fixes the shape.

## 6. Drawing

### 6.1 The person's screen

1. Now the JSON of `project` has no points, only `digest`. The screen reads only shapes whose fingerprint changed, with the range `mesh:m1` (`screenJson` and `project` in `src/logic.ts`). This read is also a logic call, so the whole state goes in.
2. After the change, the screen reads the file with `readFile({ file, original: true })`. It does not call the logic. If the file id is the same, the bytes are the same, so the id can be used as is as the key for caching.
3. Now the host gives the original of a small file in the DB as a `dataUrl` (base64) (`readFile` in `packages/host-ui/src/host.js`). It gives a `blob` only for files in the work folder. A shape file is a little over 1MB, so the current way works too, but giving the text directly is better (section 10 item 7).
4. The host caches up to 64 read shapes (`fileReads`). There are up to 50 shapes, so they fit.
5. GLB export and the HTML the screen makes (100MB) also use the points the screen read, so nothing changes for them.

### 6.2 The AI's picture (`read_image`)

The core draws the SVG the logic made into PNG with resvg. So the logic needs the points when it makes the SVG for the shapes to show. There are three ways.

1. **Draw each part as a box.** The core is not changed. This is already the coarsest level used for large scenes. But the AI can then no longer look at the shapes it made in a picture and fix them ([draft_plugin_3d.md](draft_plugin_3d.md) section 3.10 item 1).
2. **Pass the text of shape files only to the svg of `renderOutput` (recommended).** Even now, `state.files`, which the logic receives, holds the first 20,000 characters of text files, up to 200,000 characters at a time (`PLUGIN_FILE_TEXT_TOTAL` in `files.ts`). This is extended so that only the call that draws the picture gets the full text of the shape files the instance's records point to. The limit is the current 5,000,000 characters of all shapes together. The points go in only when drawing the picture, not for small fixes.
3. **Keep coarse points in the record too.** The picture uses them. The core is not changed, but the record grows again. How much it grows was not measured.

`TD.nearestOn` (the nearest point between a hand and a prop) is used in `plan` and `project`. Here the proposal is to use the boxes of the parts. The hand touches the surface of the nearest part's box instead of the prop's surface. This is judged enough for a draft, but rawdev decides (section 10 item 3).

### 6.3 The HTML the AI saves: a new asset kind put into the JSON data block (proposal)

1. **What the plugin gives.** It writes `{ key: "m1", file: "file-12", as: "json" }` in `assets` of `renderOutput`, and puts `"asset:m1"` as the value inside the page's JSON data block (`<script type="application/json" data-aic-data>`). For example: `"meshes": { "m1": "asset:m1" }`.
2. **What the core does.** When downloading and when putting it in a bundle, it replaces `"asset:m1"`, quotes included, with the JSON of the file. It puts it in at read time, like the current merging of work files. This is because files of the work belong to the work and stay with it.
3. **Security rules.**
   - The replacement happens only inside the JSON data block. If `"asset:<that key>"` appears outside the block, the save is rejected with `PLUGIN_FAILURE`. This keeps data from going inside a script and running.
   - The inserted text writes `<`, `>`, `&`, U+2028 and U+2029 as `\uXXXX`. This is the same rule as `htmlJson` in the SDK. So even if the file contains `</script`, the block does not end.
   - The file must parse as JSON. If it does not, it is rejected.
   - Only files that the instance's records point to are accepted. The reason is the same as for the current `asset:` (file ids are easy to guess).
   - The data block does not run, so the sha256 in the page's Content-Security-Policy does not change.
4. **Limit.** The merged HTML is up to 100MB as now (`MAX_MERGED_HTML_BYTES`). The text the logic returns has no points, so it is not bound by 8MB. So the 7MB of `AI_PAGE` and turning shapes into boxes are no longer needed (estimate: the rest of the scene is much smaller than the points).
5. **What the core adds.** The form of the new item in `assets`, a branch in the merging of `merge.ts` that finds quoted values inside the JSON block and writes them out escaped, the growth from escaping in the merged size calculation (`mergedBytes`), and the check at save time.

### 6.4 What follows from being a text file

A shape file reads as text, so the core handles it as a text file.

1. When it is received, a reduced text of the first 20,000 characters is made separately (`reducedTextChars` in `engine.ts`). That much more piles up for each shape.
2. `state.files`, passed to `project`, `describeSelection`, `renderOutput` and `readContent`, holds the first 20,000 characters of each text file (up to 200,000 characters at a time). With ten shapes, 200,000 characters go in at every call, which partly brings back the problem of section 1.
3. So the proposal is that files a plugin made do not carry text in `state.files` (section 10 item 7). If section 6.2 item 2 is chosen, the full text goes only to the call that draws the picture.

## 7. References and deletion

1. **What points to a file is not `extractRefs`.** The core collects text values in a record that are exactly like `file-12` and treats them as files that record points to (`collectFileIds` in `files/facts.ts`). So it is enough to put the id as a plain text value in the `file` field. The `file` of the `output` record already works this way. `extractRefs` is not changed.
2. **`file_in_use`.** This rejects deleting the original of a large file when a current record points to that file (`remove` in `files.ts`). Shape files are small files, so they cannot be deleted, and this rejection does not concern them.
3. **When a shape is removed.** `model.remove` rejects a shape in use, as now. After removal, the file row and the blob stay as part of the history.
4. **Restore and undo.** The record only goes back from `file-13` to `file-12`, and the bytes of `file-12` remain. If redo after undo gives the same points, they are the same bytes and the same id, so no file is added.
5. **Downloads and outputs.** `downloadFile` and the `asset` of outputs give only files that the instance's current records point to. Shape files are the same.

## 8. Moving old works

Works made with 0.1.4 or earlier have `mesh` in the `model` record.

1. **`dataVersion` stays at 1.** Raising it would keep that screen of old works from opening, and there is no migration feature yet ([Plugin structure](../design/plugin-system.md) section 12).
2. **The new code reads both forms (proposal).** A record with `mesh` is used as now, and a record with `file` reads the file. New writes always use `file`.
3. **When to move (proposal).** When that shape is fixed with `model.set`, it goes to a file on its own. There is also an operation that moves at once (for example `model.store`). One operation moves one shape, so the answer of `plan` is the size of one shape. One request is up to 10 seconds, so with many shapes the AI splits the requests. Moving is also an ordinary revision.
4. **Nothing is moved on import.** Importing a work does not call plugins. An imported old work is read by item 2.
5. **When old code opens a new work.** Code older than the version written in the work only reads (`incomplete: "older_plugin"`), and writes are rejected ([Plugin structure](../design/plugin-system.md) section 12). The 0.1.4 check does not accept unknown fields, so it will treat a record with `file` as wrong (needs checking: whether that shape shows as empty when only reading).
6. **`requires.aic`.** It names the AIC version that includes the core features of sections 4, 5 and 6. The current AIC is 1.20.0, so it is a higher version, and the number is decided when those features ship (needs checking). This field is read from AIC 1.20.0, and older cores do not install this plugin from 0.1.3 on ([draft_plugin_3d.md](draft_plugin_3d.md) section 14 item 19).
7. The contract version (`protocol`) stays at `0.1` (proposal). All the added fields are optional, and old cores are blocked by `requires.aic`. But an old core that does not know `PlanOk.files` silently drops it, so `requires.aic` is a must.

## 9. Gains and losses

### 9.1 Gains

1. **Small fixes get lighter (estimate).** In a request that fixes one camera, the state that `plan`, `validate` and `project` receive has no points. In the 4,930,000-character scene, most of the 133ms read is thought to be passing and parsing the points, but this was not measured separately (section 1.2 item 4).
2. **The HTML is not bound to 8MB.** With the asset of section 6.3, the merged page can be up to 100MB. Turning shapes into boxes also goes away from the HTML the AI saves.
3. **The shape limit can be raised.** The 5,000,000 characters in total was a limit because the points were carried in the state every time (the comment on `LIMIT.meshes`). After the change, what remains is the call that draws the picture (section 6.2 item 2), the amount the screen reads, and storage space. The new limit is measured again and decided after the change (section 10 item 9).
4. **The change history gets smaller (estimate).** Now, every time a shape is fixed, all its points stay in the history as before and after. After the change, the changed fields of the record stay, and the bytes of the new points stay once per digest.
5. **The trade-off in the check (`closeLook`) goes away (section 5.2 item 3).**

### 9.2 Losses

1. **The core contract grows.** `plan` making files, passing the text of new files to `validate`, passing the text of files to the call that draws the picture, and the new asset kind in the JSON block. All of them start for 3D but become contracts for every plugin.
2. **Reading the history shows file ids instead of points.** Points are already text a person cannot read, so little is lost. The code stays in the record, so changes to the code show as now.
3. **Files pile up.** Each `model.set` makes a new file, and as small files they are not deleted. This is less than what piles up in the history now (estimate). Whether shape files are visible to the person in the work's file list needs checking (section 10 item 10).
4. **The nearest point between a hand and a prop gets coarser.** This is so if section 6.2 decides to use the boxes of the parts.
5. **Code that reads both the old and new forms remains (section 8 item 2).**

## 10. To decide

1. **Who makes the file.** Recommendation: (a) the logic returns the points in `plan` and the core puts them in a file (section 4).
2. **Where files a plugin made are kept.** Recommendation: always in `blobs` regardless of the work folder, up to 2MB per file (section 2.3).
3. **The AI's picture and the nearest point.** Recommendation: for the picture, pass the full text of shape files only to the svg of `renderOutput` (section 6.2 item 2), and use the boxes of the parts for the nearest point in `plan` and `project`.
4. **Checking new files.** Recommendation: the core passes to `validate` only the text of files made in that request, and `closeLook` is removed (section 5.2).
5. **Checking received works.** Recommendation: add no new check on import, and let the reading side tolerate it (section 5.2 item 4). The other way is for the core to call the plugin's check for each shape file on import, but then importing depends on the plugin.
6. **The new asset kind for HTML.** Recommendation: keep the rules of section 6.3 (replace only quoted values inside the JSON data block, escape characters such as `<`, accept only files that parse as JSON, 100MB merged).
7. **The first 20,000 characters of text files.** Recommendation: files a plugin made do not carry text in `state.files` (section 6.4). Along with this, whether the host's `readFile` should also give the original text for small text files in the DB (section 6.1 item 3).
8. **Old works.** Recommendation: `dataVersion` stays at 1, the new code reads both forms, and shapes move to files when fixed and through the moving operation (section 8).
9. **The shape size limit.** Recommendation: keep it at 5,000,000 characters after the change, and raise it after measuring the picture of section 6.2 item 2 and the screen's reads.
10. **The file list visible to the person.** Whether to show shape files in the work's file list. Recommendation: name them like "shape m1 Monster" so it is clear what they are, and keep them in the list. But decide after checking where and how the current list is shown.
11. **The contract version.** Recommendation: keep `protocol` at `0.1` and block old cores with `requires.aic` (section 8 item 7).
