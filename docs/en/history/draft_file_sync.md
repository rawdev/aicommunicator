# Draft design for syncing a screen with a local file (file sync)

> English translation of [the Korean original](../../ko/history/draft_file_sync.md). The Korean file is the source.

Status: draft (2026-12-18). It was built as designed on 2026-12-21 (main commit f0d5481, before the version was raised). There is no separate work settings dialog, so linking and unlinking were put in the work folder dialog (section 2 item 3). The current behavior is written in [work-folder.md](../design/work-folder.md) section 3 item 1, [ai-tools.md](../design/ai-tools.md) section 2.4, [plugin-guide.md](../../../packages/cli/plugin-guide.md) section 3.13 and [host-screen.md](../design/host-screen.md) section 2 item 2. rawdev decided all of section 9 items 1 to 5 (2026-12-18). rawdev also decided to split the base hash in two (section 9 item 7, 2026-12-21). The code places were read from main on 2026-12-18 (commit d054f4e).

rawdev asked (2026-12-18): "ai가 로컬 파일 수정하고 aic에 업로드 하면 어떨까?" (what if the AI edits a local file and uploads it to AIC?), "그냥 로컬 파일 동기화 함수 추가하면 어때?" (why not just add a local file sync function?). Then rawdev decided: "일단 코어에 기능은 두고 점차 지원 플러그인 확대해 가는 방향으로 가자." (put the feature in the core first, and add supporting plugins step by step). This is the draft design for that direction.

Words used here:

- **Link**: a pair of one screen (plugin instance) and one file in the work folder. A screen has one link.
- **Sync**: comparing the linked file with the screen's content and making the side that did not change match the side that changed. The proposed English name is `sync`.
- **Base hash**: the sha256 from the last sync. The file side (`fileBase`) and the screen side (`screenBase`) are kept apart. The file is compared with the file-side value and the screen with the screen-side value (section 9 item 7).

## 0. Summary

- When the AI edits a local file (for example README.md in a repository) with its own editing tools and calls `sync_file`, the core reads the file and brings it into the screen. The AI does not send the file's content as tool input, so it costs only one line for the path (section 1).
- The other way, what changed on the screen (the AI's `lines.set`, the person's undo) is written to the file by the same `sync_file`.
- The decision uses the two base hashes. If only the file changed, the file is brought in. If only the screen changed, the file is written. If both changed, nothing is done and the call is refused (section 4). The file's modified time and the revision number are not used for the decision.
- The core does linking, comparing, refusing and writing, once for all plugins. The plugin converts between the file's text and the screen's content, and only plugins that support syncing add two new functions (section 5). The first one is `aic.markdown` (section 7).
- The first version does not watch files. It syncs only when the AI calls `sync_file` or the person presses the button on the screen (section 6). But when the core reads the file for another reason and notices a change, it says so.
- The current work folder design says "the core writes nowhere outside the three aic- folders" (work-folder.md section 3 item 1). Writing to a linked file changes this rule, so rawdev decides (section 9 item 1).

## 1. Why

An AIC Markdown work keeps its source text inside the work. So for a document whose source is the file itself, like the README of a repository, the two drift apart. Today there are two ways:

1. The AI sends the whole text with `doc.set`. The AI writes the whole document for every change, so for a long document the AI's output tokens cost the most.
2. The person opens the same file again with [Open a .md file] on the screen. This costs no AI tokens, but the person has to press it every time.

When the AI edits a file with its own editing tools (such as Edit in Claude Code), it sends only the changed part. If it then gives only the path to the core, the AI works at the cost of editing a local file, and the person can see, select and undo on the AIC screen.

## 2. What to build

1. **The link record.** One core record such as `sync1` per screen. Its fields:
   - `instance`: the linked screen.
   - `path`: the relative path inside the work folder (separated with `/`). No absolute path is kept, because the work folder differs between computers and an absolute path contains the person's folder names (work-folder.md section 4 item 4).
   - `fileBase`: the hash of the file-side text at the last sync.
   - `screenBase`: the hash of the screen-side text (`syncText`) at the last sync. If the plugin changes the shape of the text when it brings it in (Markdown trims blank lines at the end and keeps one final line break), the two values can differ.
   - `eol`, `bom`: the file's line endings (`lf` or `crlf`) and whether it had a BOM at the start. They are used to keep the original shape when writing the file (section 4.3).
   - It is a record, so it stays in the history and is exported with the work. Making and removing a link can also be undone.
2. **The MCP tool `sync_file`.** Its input is `document`, `instance` (the editing screen when left out), `path` (only on the first link), `prefer` (section 4.2, only when the person chose), `human_words`, `tip` and `doing`. If there is no link and `path` is given, it makes the link and does the first sync. If there is a link, it is called without `path`. `unlink: true` removes the link.
3. **The button on the screen.** The band above a linked screen shows the file name and [맞추기] ([Sync]). When the core knows the file changed, the band says so (section 6 item 2). Making and removing links goes in the work settings. When it was built there was no separate work settings dialog, so it was put in the work folder dialog (2026-12-21).
4. **The plugin contract.** Two optional functions are added to `PluginLogic`, and one declaration to `describe()` (section 5).

## 3. Which files are taken

1. **Only files inside the work folder.** This keeps the core from writing to files outside the work folder. If the AI's project folder is set as the work folder (27e19d2, work-folder.md section 6 item 2), every file of that project can be linked.
2. **Secret files are refused.** The names and folders of work-folder.md section 7 are used as they are (`secret_file`).
3. **Links and junctions are refused.** If the real path (realpath) is outside the work folder, the call is refused. The current folder code (`isInside`, `relativePathProblem`) is used.
4. **Size and format.** The file must be within the extensions and size limit the plugin declared (section 5.1). A text file that cannot be read as UTF-8 is refused.
5. **One link per file.** If two screens of the same work were linked to the same file, they would overwrite each other, so this is refused.
6. **Files inside the aic- folders the core writes are not taken.** This keeps them apart from the copies the core manages.

## 4. Decision

### 4.1 Comparing with the base hashes

When a sync is called, the core computes two hashes and compares the file side with `fileBase` and the screen side with `screenBase`.

- **File side**: the sha256 of the file's text with the BOM removed and line breaks turned into `\n`.
- **Screen side**: the sha256 of the text returned by the plugin's `syncText(state)` (section 5.2).

| File | Screen | What happens |
|---|---|---|
| Same | Same | Nothing is done, and the answer says they already match |
| Changed | Same | The file is brought in. A revision is made from the changes of the plugin's `syncFrom`; `fileBase` becomes the file-side hash that was read, and `screenBase` becomes the hash of `syncText` after bringing it in |
| Same | Changed | The screen's content is written to the file. The revision changes only the two values of the link record. The written text is the screen-side text, so the two values become equal |
| Changed | Changed | Nothing is done, and the call is refused with `sync_conflict` |

What is not used for the decision, and why:

- **The file's modified time.** It often changes while the content stays the same (saving in an editor, switching branches in git). The modified time and size are used only for the quick check "if they are the same, do not compute the digest again", as in the current folder code (work-folder.md section 5 item 1).
- **The revision number.** It goes up when the title changes or another screen is edited. So the screen side is also compared by the hash of the text the plugin gives.

### 4.2 When both changed

The first version does not merge. The refusal carries the number of changed lines on each side and the first few differing lines, and tells the AI to ask the person which side to use. When the person chooses, the AI calls again with `prefer: "file"` or `prefer: "screen"`. The AI uses `prefer` only when the person said which side, and copies those words into `human_words`.

- `prefer: "file"`: the file is brought in. What changed on the screen stays in the history, so undo can find it.
- `prefer: "screen"`: the file is written. AIC does not keep the file from before it is overwritten (work-folder.md section 2 item 5), so if the folder is a git repository, the commit id is given with the answer. Whether to put the content of the overwritten file into a work file before writing is decided in section 9 item 4.

Merging line by line is decided after using it for a while.

### 4.3 Writing the file

1. Just before writing, the core computes the file's hash once more. If another program changed the file after the comparison and before the write, nothing is written and the call is refused with `sync_conflict`.
2. For a file another program is still writing, the current folder code's waiting is used as it is (until the file stays the same for 2 seconds; over 10 seconds gives `folder_file_busy`) (work-folder.md section 5 item 7).
3. The text is written fully to a temporary name in the same folder and then renamed (`writeAtomic`), so no half-written file is left.
4. Line endings and the BOM are restored from `eol` and `bom` of the link record. This keeps git from seeing changes that are only line endings.
5. If the file is gone, nothing is written and the answer says so. The person decides whether to make it again (`prefer: "screen"`).

### 4.4 Whose change it is

- A revision made by bringing a file in is recorded as the change of the participant who called `sync_file`, and its cause says "brought in from the file: <relative path>" with the commit id (when it is a git repository). If the person pressed the button, it is the person's.
- Bringing a file in changes the screen, so it needs the editing turn. When the AI calls it, it takes the turn like any other edit, and gives it back with `done: true`.
- Writing does not change the screen's content, so it needs no turn. But `fileBase` and `screenBase` of the link record change, so a small revision is made.

## 5. Plugin contract

### 5.1 Declaration

Add `sync` to `describe()`. Without it, the screen does not support syncing.

```ts
sync?: {
  /** Extensions it takes. Lower case, with the dot. */
  extensions: string[];
  /** Limit of the file's text (UTF-8 bytes). Must be smaller than the core's limit. */
  maxBytes: number;
  /** Whether the screen can be written to the file. Set false if the conversion loses something; then it only brings files in. */
  write: boolean;
  /** One sentence for the person and the AI: what goes to the file and what stays only on the screen. */
  summary: string;
}
```

### 5.2 Functions

```ts
/** Screen content to file text. Line breaks are \n. Used for writing and for the screen-side hash. */
syncText?(state: StateSnapshot): { text: string } | ProjectFail;
/** File text to changes of the screen. Returns changes like plan. text has the BOM removed and line breaks turned into \n. */
syncFrom?(state: StateSnapshot, input: { text: string }, ctx: CallContext): PlanResult;
```

- Calling `syncText` after `syncFrom` should give the same text (a conversion that loses nothing). The core compares right after bringing the file in, and if they differ, it says that something changed while bringing it in. Even then `fileBase` keeps the file-side hash and `screenBase` the screen-side hash, so the next sync does not wrongly think the file or the screen changed (section 9 item 7).
- Both functions must be deterministic like other logic functions and do not know the file system. The core reads and writes files.
- A plugin that uses this field writes the AIC version with this feature in `requires.aic` of its manifest. An older core does not know the field and drops it.

### 5.3 How it relates to what exists

- `importData` and `exportData` (draft_plugin_exchange.md) pass data between screens in AIC's data shapes and need the AI's instructions. Syncing is a fixed conversion between one file and one screen with no instructions from the AI. So they are kept apart.
- `renderOutput` makes an output, so it gives bytes and a file name. It is like the write of a sync, but a sync leaves no output record and writes to the original file's place.

## 6. When to sync

1. **The first version syncs only when called.** That is the AI's `sync_file` and the person's [맞추기] button. No file system change notifications are used. The current folder design decided so (work-folder.md section 2 item 10), and it also avoids piling up a revision every time an editor saves.
2. **It says so when it can notice.** In `read_changes` and `read_concept`, and when the person opens the work, the core checks the size and modified time of the linked file. If they differ, it computes the hash to know whether the file changed. If it changed, it adds one line to the AI's answer, "the linked file changed; sync_file can bring it in", and the screen band says so. It does not bring the file in by itself.
3. **The guide.** One line is added to GUIDE: "If you edited a linked file with your own tools, call sync_file. Do not send the file's content with doc.set."
4. **Watching files automatically** is decided after using it for a while (section 9 item 3).

## 7. First support: aic.markdown

- `sync: { extensions: ['.md', '.markdown'], maxBytes: 1 MB (MD_MAX_BYTES), write: true }`.
- `syncText` returns `text` of the doc record as it is.
- `syncFrom` makes the same changes as `doc.set`. The title is not changed. Pictures (`files`) are computed again from the file ids in the text.
- Nothing is lost. The source of a Markdown work is one text, and the blocks the screen draws are computed from the text every time (README "Records and operations").
- [Open a .md file] on the screen stays as it is. It is the way to bring a file in once without a link.

## 8. Candidates to add

This is decided for each plugin by looking at its manifest and logic. Below are guesses that have not been checked.

| Kind | Candidates | Writing |
|---|---|---|
| The source is one text | Code viewer, SVG | Probably possible. The shape of the source must be checked |
| Only reads text | Log | Bring in only (`write: false`) |
| Converts to a structure | Table (CSV), flowchart (Mermaid), mind map (outline text) | Bring in only at first. Some things are not in the file, such as stickers, positions and memos, so a rule for matching ids of existing records when bringing in again (like `imported` of `importData`) is needed first |
| Pictures, sound, video | PNG, sound effects, video | Not covered by this design. The current folder files and [AIC 에 반영] (work-folder.md section 5 item 3) handle them |

## 9. What rawdev decides

1. **The core writing to a linked file.** Today it is "the core writes nowhere outside the three aic- folders" (work-folder.md section 3 item 1). The proposal is to let it write only to a file the person linked, and never when both sides changed. If not accepted, the first version only brings files in. **rawdev allowed it (2026-12-18).** When it is built, the linked file is written as an exception in work-folder.md section 3 item 1.
2. **Taking only files inside the work folder (section 3 item 1).** rawdev chose as proposed (2026-12-18).
3. **The first version syncs only when called (section 6).** rawdev chose as proposed (2026-12-18). Watching automatically is put off.
4. **Whether to put the file's content into a work file before `prefer: "screen"` overwrites it.** rawdev chose not to, as proposed (2026-12-18). Only the git commit id is given (the same idea as work-folder.md section 2 item 5).
5. **Names.** The tool `sync_file`, the screen button [맞추기] ([Sync] on the English screen), the declaration field `sync`. rawdev chose as proposed (2026-12-18).
6. **Server database stores.** The work folder is on the computer where the core runs, so the current folder design applies as it is (work-folder.md section 2 item 17). Nothing separate seems to need deciding.
7. **Two base hashes.** With only one hash, a file whose shape changes when brought in (a Markdown file without a final line break, or with several blank lines at the end) still differs from the screen text after being brought in, so every sync would think the file changed and repeat the bringing in and the notice. So `fileBase` and `screenBase` are kept apart. **rawdev chose this (2026-12-21).**

## 10. Order of building (once decided)

1. Core: the link record, hashes and comparing, bringing in and writing, `sync_conflict`, the `sync_file` tool, notices, tests.
2. SDK and manifest check: the form of the `sync` declaration and the two functions.
3. `syncText` and `syncFrom` of `aic.markdown`, tests.
4. The [맞추기] button in the screen band and the link field in the work folder dialog.
5. Check the real flow with a temporary core: the AI edits a file and calls `sync_file`, the person undoes and presses [맞추기], both change and the call is refused.
6. Docs: work-folder.md, plugin-guide.md, GUIDE, the Markdown manual (the docs session).
