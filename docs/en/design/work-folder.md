# Work folder

A work folder is an ordinary folder on this computer, one for each work. The work's material files and result files live in that folder, and the person handles those files as they are with Explorer, other programs, git or SVN. The core record of the work is inside AIC, and the work flows along AIC's record. AIC cannot properly control a folder, so when the folder's contents no longer match AIC's record, AIC tells the person and helps as much as it can.

**Status.** Stage 1 implemented, not yet committed. Section 2 was decided by rawdev on 2026-12-03. Sections 3 and later are details that follow section 2, and the details decided while implementing stage 1 (the core and the host screen for SQLite storages) are in section 12. The work bundle's `folder/` and its import (section 10 items 1 and 2), the notice when exporting as one SQLite file (section 10 item 3) and `aic folder --export-files` (section 11 item 2) are stage 2. This feature ships as aicommunicator 1.0.0 together with aicommunicator-plugin-check 1.0.0 (rawdev 2026-12-03 "let's make the version 1.0.0 now", with the work folder, both packages together).

## 1. Why

Today the AIC DB holds the work record and also the originals of files ([Memos and files](memos-and-files.md) sections 8 and 9).

- Originals up to 10MB go into `blobs` and travel with history. Larger originals go into the `large-files` folder next to the SQLite file, or the `large_files` table of a server DB. The limit is 1GB.
- A plugin screen cannot read the original of a large file (`readFile` in `host.js`), and the screen's security policy (`PLUGIN_CSP` in `server.ts`) has no `media-src`, so it cannot use `<video>` or `<audio>`. Videos and long recordings cannot be played or edited on a screen.
- Result files go into the `outputs` table, and the person gets them only by downloading from the Artifacts tab.
- The AI can add only images from this computer (`add_file`). In the screen recording trial on 2026-12-03, the AI could not put the mp4 it made into a work.

In rawdev's words, "the AIC DB is mainly the work content, not the work itself", and this is not only about video ("it is a problem beyond video").

**What was tested (2026-12-03).** The host handed a file it got from the core to the plugin iframe as a Blob with `postMessage`, and the iframe (`sandbox="allow-scripts"`, the current `PLUGIN_CSP`) put it on a `<video>` with `URL.createObjectURL`. It ran in Chrome and Edge with a 150MB, 1280x720, 60 second H.264 file.

- With the current CSP, `default-src 'none'` blocks playback.
- With `media-src blob:` added, both browsers play it. Handing it over took about 0.3 seconds.
- Inside the iframe, `Blob.slice()` reads any range, and WebCodecs (`VideoEncoder`, `VideoDecoder`) with H.264 encoding works.

## 2. Decided

rawdev decided these on 2026-12-03.

1. **AIC is the reference.** The core record is inside AIC, and the content flows with AIC at the center. The work itself, its material files and result files, lives in the work folder ("the AIC DB is mainly the work content, not the work itself", "the core record is inside AIC and the content flows with AIC at the center").
2. **The core manages the work folder, and the DB holds its path** ("how about letting the core manage a work environment folder?", "the AIC DB holds the work path, and the work results must be in that work folder").
3. **The folder can be set again on each computer** ("the work folder can change with the PC environment, so it must be possible to set it again").
4. **When the folder no longer matches AIC, the person is told and chooses.** If the folder's contents changed so that the work cannot flow along AIC's record, the person is told and chooses whether to edit AIC or to restore the file ("if the folder's contents changed and it cannot flow along AIC's content, tell the user and let them choose to edit AIC or restore the file").
5. **Restoring files is the person's responsibility.** The cause of a change in the folder is outside AIC, so AIC does not take responsibility for restoring files, and so it keeps no separate copy of material files. AIC helps as much as it can ("let's not make AIC responsible for [Restore file]. The cause of a changed file is outside, and it is the user's responsibility. The concept is that AIC helps where it can").
6. **Secret files are not shared** ("secret files must not be shared"). Section 7.
7. **One folder holds one work only** ("let's block several works in one folder too"). Section 6 item 4.
8. **It can be used with git or SVN** ("it could be linked with git or SVN"). The core does not commit or push. Section 8.
9. **At first only the personal core (SQLite storage) gets it.** For a server DB storage, the folder is on the computer that runs the core, not the person's computer. Section 11.
10. **AIC watches only the files it cares about.** The folder can change, so AIC does not watch every file in it. It watches only files recorded in the work (added materials and saved result files) ("the folder can change, so the files AIC watches must not be every file in the folder", "let's watch only the files AIC cares about"). Section 5 item 1.
11. **The work folder is not required.** Some works have no result files yet, so the folder is made the first time a file must be written ("the work folder is not required, is it? There may be no result files yet"). A work without a folder works exactly as now for records, memos, history and reads, with no bar and no notice. Section 6 items 1 and 5.

## 3. Folder layout

1. **The core writes to two places.** Materials added through AIC go to `aic-files/`, and saved result files go to `aic-outputs/`. The names start with `aic-` so they do not mix with the person's files when a project folder is used as the work folder. The core writes nowhere else.
2. **Files can be added from anywhere in the folder.** A file already in the folder can be added to the work by its relative path, in any subfolder. It is not copied. Before it is added, a file is not one AIC cares about, so the core does not watch it (section 2 item 10).
3. **Marker file `.aic-work.json`.** It sits at the top of the folder and holds only the storage id, work id, work name and format version. It holds no keys, paths or computer names. It is used to recognize which work a folder belongs to when the folder is set again, and it may be committed to git.
4. **File names.** When the core makes a name, it replaces path characters, characters Windows forbids and reserved names (`CON`, `NUL` and the like). Names that differ only in case count as the same name.
5. **How it writes.** It writes under a temporary name and renames at the end, so that a half-written file never stays under the real name if the core stops while writing.

## 4. What AIC holds

1. **The record.** Records, revisions, history, memos, artifacts and edit lists stay in the DB as now. Things that are part of the work record, like images attached to memos, also stay in the DB.
2. **Facts about folder files.** The `files` table gets `location` (`db` or `folder`) and `path` (relative path inside the folder, split by `/`). For a folder file, the DB keeps only the digest, size, type, image size and reduced form (a smaller image, the start of the text), not the original (section 2 item 5). What the AI and plugin logic read is the reduced form, so the record can still be read when the folder is missing or a file changed.
3. **Facts about result files.** A result file written to the folder gets `path`, digest and size in `outputs`, and its bytes are not kept. A result file can be made again from the record.
4. **The folder path, `work_folders`.** It is `(document, computer, path, set_at)`. `computer` is a random id (`computer-id`) made once in that computer's data folder. A computer name is not used so that the name does not go out when a storage is exported ([Storage](storage.md) section 9 item 3). If two computers use one DB there are two rows, and each core uses only its own computer's row. This table is never exported, because paths contain the person's folder names.
5. **Commit id.** When a file is added or accepted, or a result file is written, and the folder is a git repository, the current commit id is recorded (section 8 item 2). Adding a file and writing a result file make no revision, so it goes into `files.vcs_commit` and `outputs.vcs_commit`; accepting leaves a revision, so it also goes into that revision's cause (section 12).

## 5. When the folder does not match AIC

1. **Noticing.** The core watches only the files AIC cares about: files the current records point to and result files the core wrote (section 2 item 10). It does not scan the whole folder or register file system change notifications. When it reads or writes such a file, and when the folder is set again, it looks at the size and modified time, and if they differ it computes the digest again and compares it with AIC's record. A missing file or a different digest is a mismatch. Other files in the folder can appear, change or disappear and AIC does not care.
2. **Telling.** The bar at the top of the screen and the AI's answers say which file is off and how (changed, missing). Only the work that needs that file stops; the record and other work go on.
3. **What the person chooses.**
   - **[Apply to AIC]:** Accept the folder's current content as a new version of that file. A revision records the new digest and reduced form, with "changed in the folder" as its cause. Fixing the records that use that file (an edit list, for example) to fit the new content is done next by the person and the AI.
   - **Put the file back:** The person puts a file with the same content back in the folder. When the core recognizes it by digest, the bar goes away and the work flows on.
4. **How AIC helps (section 2 item 5).** It takes no responsibility for restoring, but what it can do shows in the same bar.
   - For a result file, [Make again] writes the same file again from the record.
   - If an original with the same digest is still inside AIC (a file added the old way, or a file of another work in the same storage), [Restore from AIC] is shown.
   - If the folder is a git repository and there is a commit id from when the file was recorded, it is shown so the person can get the file back with git.
   - Otherwise it says the original content cannot be brought back.
5. **Undo.** AIC's undo reverts records only. If a file that the reverted record points to does not match the folder, the undo still happens and items 1 to 4 apply.
6. **Overwriting.** When a result file is saved again under the same name, the core overwrites it only if the folder's file still has the digest the core wrote last, because that content can be made again from the record. Otherwise (a file the person edited, or a file the core does not know) it does not overwrite; it writes a new name with a number like ` (2)` and says so.
7. **Waiting.** A file another program is still writing keeps changing its digest. The notice waits until the modified time stays the same for 2 seconds. If it still changes after 10 seconds, only that work is refused with `folder_file_busy` (section 12 item 1).

## 6. Setting and setting again

1. **At first.** No folder is made when a work is made (section 2 item 11). The first time a file must be written to the folder (the screen's first `pickFile` or `addFile`, the first saved result file, or the AI's `add_file` copying a picture from outside the folder), the core makes `<data folder>/works/<work id>/` and writes the marker file. The person or the AI can still set a folder earlier in the ways of item 2.
2. **Changing.** The command `aic folder <work id> <path>`, the AI's MCP `set_work_folder { document, path }` (only when the person asks), or a path field in the work settings of the host screen. The browser does not reveal folder paths, so there is no folder picker.
3. **Checks when changing.** It looks up recorded files by relative path and reports how many match, are missing and changed. Mismatched files follow section 5. Setting again does not move files. Moving them is the person's job.
4. **Folders that are refused (section 2 item 7).** A folder whose marker file belongs to another work, a folder inside another work's folder, and a folder that contains another work's folder are refused. A folder that contains the data folder is refused, so that the AIC DB does not end up in the work folder and in git. Folders that are too broad, like the top of a drive or of the user folder, are refused too.
5. **A computer with no folder set.** When a work has folder files (rows whose `location` is `folder`) or result files written to a folder, and this computer has no row for it, the bar at the top of the screen says so. A work without such files gets no bar (section 2 item 11). The record, memos and reduced forms work as usual, and only work that needs the folder's originals stops.

## 7. Secret files

When a project folder is used as the work folder, it may hold files with keys and passwords (section 2 item 6). A file that matches the list below is refused by the AI's `add_file` and the screen's `pickFile` and `addFile` (`secret_file`), is not given by the screen's `readFile`, and never goes into any export.

- Names: `.env` and `.env.*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, SSH keys like `id_rsa` and `id_ed25519`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `secrets.json`, `keys.json`, `mcp.json`, `aic-test-dsn.txt`
- Folders: files inside `.git/`, `.svn/`, `.ssh/`, `.aws/` and any other folder whose name starts with `.`
- The list lives in the core and can grow with each version. There is no setting for the person to shorten it. If such a file is really needed, rename it before adding it.
- The screen's `pickFile` and `addFile` get only the name from the browser, so they refuse by name only. There is no check by content, because it would wrongly catch many files.

## 8. git and SVN

1. **Recognizing.** If the folder or a folder above it has `.git` or `.svn`, the folder is under version control.
2. **Commit id.** The core reads `.git/HEAD` and the ref file to get the current commit id, without running git. Git need not be installed, and the repository is not changed. In the first version, SVN is only recognized.
3. **What the core does not do.** The core does not commit, push or revert. The person or the AI commits. If the core touched the repository, commits the person does not know about would appear.
4. **Guidance.** The plugin guide and usage guide say: `.aic-work.json` may be committed. The AIC DB does not go into the repository (section 6 item 4). Large media files use Git LFS or stay outside the repository.
5. **To another computer.** After cloning the repository on another computer, importing the work and setting the folder again, the check in section 6 item 3 confirms the files are the same and the work goes on. The work file (AIC's record) moves by export and import as now.

## 9. Screens and the AI

1. **Screen calls.**
   - `pickFile`, `addFile`: write the bytes to `aic-files/` and record the facts in the DB.
   - `readFile({ file, original: true })`: for a folder file, gives the original as a Blob whatever its size. The current `dataUrl` stays for small files only.
   - `saveOutput`: writes to `aic-outputs/` (section 5 item 6).
   - The plugin screen CSP gets `media-src blob:`. A screen can play only Blobs it made itself, and outside addresses stay blocked.
2. **The AI's `add_file`.** A path inside the work folder is added without copying, whatever the type (secret files: section 7). A path outside the folder still accepts images only and is copied into `aic-files/`.
3. **The AI's `save_output`.** It writes the result file to `aic-outputs/` and gives the relative path in its answer. The "Saved files" list in the Artifacts tab stays.
4. **Current decisions that change.** In [Memos and files](memos-and-files.md), section 9 item 1 "the core does not write to the person's file system either" becomes "it writes only to `aic-files/` and `aic-outputs/` of the work folder the person set", and section 8 item 9 "the AI adds images only" becomes item 2 above.

## 10. Moving and exporting

1. **Work bundle (zip).** If "include the work folder's files" is chosen at export, they go into `folder/`. Only files the work recorded and result files go in; other files in the folder and secret files do not. The current 4GB limit stays.
2. **Import.** If the bundle has `folder/`, it is unpacked into the new work's default folder and that folder is set. Otherwise the work comes in with no folder set (section 6 item 5).
3. **Export as one SQLite file.** Folder files are not included, and the export says so.

## 11. Existing files and server DBs

1. Files already in the DB (`blobs`, the large original store) stay as they are. New materials and results go to the folder. The originals of old files are still inside AIC, so [Restore from AIC] in section 5 item 4 works for them.
2. If the person wants, `aic folder <work id> --export-files` writes the DB's originals out to the folder and switches those rows to `folder`. The originals are not deleted from the DB.
3. PostgreSQL, MySQL and SQL Server storages keep originals in the DB as now at first (section 2 item 9). Whether a team sharing materials and results through git while each person runs a personal core (section 8 item 5) answers this is looked at together.

## 12. Decided during implementation (stage 1)

1. **Waiting (section 5 item 7).** A file counts as finished when its modified time stays the same for 2 seconds (`SETTLE_MS`). If it still changes after 10 seconds (`SETTLE_MAX_MS`), only that work is refused with `folder_file_busy`. The core keeps in memory, for each file, the size, modified time and digest it saw last, and does not compute the digest again while size and modified time are the same. After a restart it computes it once on the first read.
2. **The `files` facts of plugin logic (formerly item 2 here).** Nothing was added. Plugin logic reads only reduced forms, so it does not need to know whether a file is in the folder or off. The screen's `readFile` answer and the file list got `location` and `path`.
3. **Handing large files as Blobs (formerly item 3 here).** For a folder file, the host passes the Blob from `fetch` as is through `postMessage` for `readFile({ file, original: true })` (structured clone, so the bytes are not copied). The host does not keep large Blobs. On 2026-12-03 a test plugin screen on a temporary core in Chrome received a 137MB, 1280x720, 60-second H.264 folder file as a Blob and played it (0.3 to 1.9 seconds to receive). Memory use for a 1GB file was not measured.
4. **Tables and columns.** Migration 12. `work_folders(document, computer, path, set_at)` has the key `(document, computer)`. `files` got `location` (`db` or `folder`; old rows are null and count as `db`), `path` and `vcs_commit`; `outputs` got `path`, `remake` and `vcs_commit`. All four DB kinds have the same schema, and server DB storages do not use the table.
5. **Computer id.** 32 random hexadecimal characters, written once to the `computer-id` file in the data folder.
6. **Marker file.** `{ "format": 1, "storage": "<storage name>", "work": "<work id>", "name": "<work name>" }`. A storage has no separate id, so the name in the storage list is written. The work id is the id outside the core (like `s1~doc-1`). When setting a folder, a marker that names another work in this core is refused (`folder_other_work`); a marker that names a work this core does not know (another computer, a deleted work) is rewritten. If a work imported from another computer got a different id and is caught by this, the refusal says to delete that file and set the folder again.
7. **Refused folders (section 6 item 4).** Not an absolute path on this computer (UNC included), a file (`folder_not_directory`), a drive root, the user folder and folders above it (`folder_too_broad`), a folder holding the data folder (`folder_has_data`), a folder inside the data folder except under `works/` (`folder_in_data`), a folder that is, is inside, or holds another work's folder (`folder_nested`), and another work's marker (`folder_other_work`). Other works' folders are read from this computer's rows of every work in the core's open storages. A missing folder is created.
8. **Paths.** A path inside the folder is accepted only as a relative path split by `/`. Empty parts, `.`, `..`, absolute paths, drive letters, `\` and `:` are refused, and if the real path (realpath) is outside the folder (a link or a junction) it is `folder_path_unsafe`. Names the core makes are cleaned as in section 3 item 4, and a taken name gets ` (2)` (for materials, a file with the same bytes under that name is reused).
9. **Secret files (section 7).** The list lives in one place, `folder.ts`. A path inside the folder is checked by name and by folders starting with `.`; a path outside the folder and a name from the screen are checked by name only (so that the default folder is not caught on a computer whose data folder is `~/.aic`). The refusal is `secret_file`, and the screen's read answers 403. A single work export, a bundle and a whole storage export leave out the rows of secret files and the bytes only those rows point to.
10. **The AI's `add_file` (section 9 item 2).** A file is added where it is only when a folder is set on this computer and the real path is inside it. Without a folder, it works as outside the folder: pictures only, and the copy makes the default folder. It keeps the 2-second wait before adding, and refuses with `path_changed` if the file changes while it is added.
11. **Reduced forms.** A folder file's original is not in the DB, so small pictures and short texts also get reduced forms (`reduce.ts`), and an SVG gets a reduced PNG. A small file without a reduced form (a WebP picture, for example) is read from the folder, as when the screen asks for the original. For a folder file, `large` only means its size is over `largeBytes`.
12. **The screen's `readFile`.** For a folder file, the original comes as `blob` whatever its size, and a file that is not large also gets the `dataUrl` older screens used. DB files are as before.
13. **Result files (section 4 item 3, section 9 item 3).** The `digest` and `bytes` of `outputs` are those of the file written to the folder. The bytes of a result file (HTML with merged files, PNG) are not kept in the DB; to make it again, `remake` keeps the blob of the text the plugin produced (up to 1MB, for PNG its SVG) and the PNG size. That way [Make again] and the download of an earlier output that was overwritten give the same bytes. For an SVG or HTML that points to no file, that text is the file itself, so the same bytes are in a blob. rawdev decided on 2026-12-03 to keep it this way ("keep it as is"). A result file is not work material but something AIC made, the text is at most 1MB, and drawing again from the record cannot bring back exactly the state the screen saw then.
14. **Overwriting (section 5 item 6).** A file of the same name is overwritten only if it still has the digest of the output the core wrote last at that path. The watched result file is the latest output for each path. Earlier outputs that were overwritten are not watched, and their download is made again from the record. The download of a watched result file that is off is also made again from the record, and the mismatch stays in the bar.
15. **Choices on a mismatch (section 5 items 3 and 4).** Accepted with the person's key only (`POST /api/documents/<id>/folder/resolve { kind, id, action }`; the AI key gets 403 and there is no MCP tool). [Apply to AIC] for a material file replaces the content columns of its row and leaves a common revision with no changed records (kind `file`, cause `folderChanged`), which appears in the AI's `read_changes`. [Apply to AIC] for a result file changes only the row's digest and size and leaves no revision (result files are outside history). [Restore from AIC] works only for files in `aic-files/` (section 3 item 1); a file added in place elsewhere in the folder is put back by the person. [Make again] works only for a watched result file, and since the person chose it, it overwrites the folder's file (the screen asks once more).
16. **Noticing mismatches.** The core keeps the mismatches it knows in memory, and the screen's bar reads them with `GET /api/documents/<id>/folder`, which compares only the known mismatches again and drops those whose content came back. The screen reads again on file notices, when a work opens, when the window gets focus back (only while the bar shows) and on [Check again]. Mismatches of files the current records no longer use are dropped.
17. **The screen's folder field (section 6 item 2).** There is no separate work settings screen, so the [Work folder] button on a row of the work list and [Set folder] in the bar open a dialog where the path is typed.
18. **`outputs/` in the bundle.** For result files written to the folder, the folder's file or a file made again from the record goes in, as for a download. Those of an archive work packed together are left out (to be looked at again with `folder/` in stage 2).
19. **Left open.** When screens move to an archive work, their folder file rows move too, but the archive work has no folder (one folder holds one work, section 2 item 7). The person would have to set a separate folder for the archive work, and the same folder is refused. To be decided in stage 2.

## 13. Code locations

- `packages/core/src/files/folder.ts`: path checks, reading and writing, noticing mismatches and waiting, the marker file, the secret file list, the computer id, the git commit id, setting and refusing folders.
- `packages/core/src/files/files.ts`: `location` and `path`, adding folder files (screen, the AI adding in place or copying) and reading them, the check after setting a folder, the bar's state, accepting and restoring.
- `packages/core/src/concept/concept.ts`: writing result files to the folder and overwriting, downloads, [Make again] and accepting a result file.
- `packages/core/src/store/sql.ts`: migration 12 (the `work_folders` table and the new columns of `files` and `outputs`).
- `packages/core/src/store/transfer.ts`, `copy.ts`: leaving `work_folders` and secret files out of exports, and not importing `work_folders`.
- `packages/core/src/host/server.ts`: `media-src blob:` in `PLUGIN_CSP`, `GET` and `POST /api/documents/<id>/folder` and `.../folder/resolve`, the refusal answers for folder files and secret files.
- `packages/host-ui/src/host.js`: Blob in `readFile`, [Work folder] on a row of the work list, the mismatch and no-folder bar (`#folderBand`).
- `packages/core/src/mcp/mcp.ts`: `set_work_folder`, the changed rules of `add_file` and `save_output`, `work_folder` in `describe_document`.
- `packages/cli/src/aic.ts`: `aic folder <work id> [<folder>]`.
- `tests/e2e/work-folder.test.ts`: the stage 1 tests.

## 14. Decision records

- [999 section 3.4 Files in a work](../history/999_decisions.md)
