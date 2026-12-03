# Work folder

A work folder is an ordinary folder on this computer, one for each work. The work's material files and result files live in that folder, and the person handles those files as they are with Explorer, other programs, git or SVN. The core record of the work is inside AIC, and the work flows along AIC's record. AIC cannot properly control a folder, so when the folder's contents no longer match AIC's record, AIC tells the person and helps as much as it can.

**Status.** Design draft. Section 2 was decided by rawdev on 2026-12-03. Sections 3 and later are details that follow section 2 and have not been reviewed. This feature ships as aicommunicator 1.0.0 together with aicommunicator-plugin-check 1.0.0 (rawdev 2026-12-03 "let's make the version 1.0.0 now", with the work folder, both packages together).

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
5. **Commit id.** When a file is added or accepted, or a result file is written, and the folder is a git repository, the current commit id goes into the cause of the revision (section 8 item 2).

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
7. **Waiting.** A file another program is still writing keeps changing its digest. The notice waits until the modified time stays the same for a few seconds. How many seconds is decided by testing.

## 6. Setting and setting again

1. **At first.** When a work is made, the core makes `<data folder>/works/<work id>/` and writes the marker file.
2. **Changing.** The command `aic folder <work id> <path>`, the AI's MCP `set_work_folder { document, path }` (only when the person asks), or a path field in the work settings of the host screen. The browser does not reveal folder paths, so there is no folder picker.
3. **Checks when changing.** It looks up recorded files by relative path and reports how many match, are missing and changed. Mismatched files follow section 5. Setting again does not move files. Moving them is the person's job.
4. **Folders that are refused (section 2 item 7).** A folder whose marker file belongs to another work, a folder inside another work's folder, and a folder that contains another work's folder are refused. A folder that contains the data folder is refused, so that the AIC DB does not end up in the work folder and in git. Folders that are too broad, like the top of a drive or of the user folder, are refused too.
5. **A computer with no folder set.** When a work is opened on another computer that has no row for it, the bar at the top of the screen says so. The record, memos and reduced forms work as usual, and only work that needs the folder's originals stops.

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

## 12. To decide during implementation

1. The waiting time in section 5 item 7.
2. Whether the `files` facts given to plugin logic should say whether a file is in the folder and whether it is off.
3. Browser memory and disk use when a 1GB file is handed to a screen as a Blob. The test went up to 150MB.

## 13. Code locations (planned)

- `packages/core/src/files/folder.ts`: path checks, reading and writing, noticing mismatches, the marker file, the secret file list.
- `packages/core/src/files/files.ts`: `location` and `path`, adding, reading and accepting folder files.
- `packages/core/src/store/sql.ts`: the `work_folders` table and the new columns of `files` and `outputs`.
- `packages/core/src/host/server.ts`: `media-src blob:` in `PLUGIN_CSP`, the route that streams folder files.
- `packages/host-ui/src/host.js`: Blob in `readFile`, the folder field in work settings, the mismatch and no-folder bars.
- `packages/core/src/mcp/mcp.ts`: `set_work_folder`, the changed rules of `add_file` and `save_output`.
- `packages/cli/src/aic.ts`: `aic folder`.

## 14. Decision records

- [999 section 3.4 Files in a work](../history/999_decisions.md)
