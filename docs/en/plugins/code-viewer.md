# Code viewer plugin design (aic.code-viewer)

> English translation of [the Korean original](../../ko/plugins/code-viewer.md). The Korean file is the source.

A plugin that holds code in SQL stored procedures, C++ and many other languages as named pieces (snippets), so that people and AI read it on the same screen. It has line numbers, syntax colors, search, line wrapping and copying the original text. Code is treated only as text that is never run.

## 1. Where it came from and what rawdev decided (2026-12-01)

- rawdev brought a plugin made on another PC (raon.code-viewer 0.1.0, only T-SQL, C++ and plain text) into `packages/plugin-code-viewer` ("rename it to plugin-code-viewer and try opening it in a new session").
- It should work for other languages too (rawdev "It handles C++ and mssql code. Make it apply to other code as well"). So from 0.2.0 the language is not limited to a fixed set of three (section 3).
- The id is `aic.code-viewer`, and it goes into the install package as an official plugin (rawdev "It's mine, aic.code-viewer"). When it was brought in, it was `raon.code-viewer`. A rule decided at the same time: plugins rawdev makes are `aic.yyyy`, and plugins other users add are `xxx.yyyy`.
- The install package build (`packages/cli/build.mjs`) and the repository core include and load every `packages/plugin-*` regardless of id. So it was also added to `packages/cli/src/cli.test.ts`, `scripts/measure-switch.mjs`, `README.md` and the table in about.md of aic-registry (the same way as 95a806b and fea38cf for aic.sfx).

## 2. Layout

It has the same layout as the other official plugins.

- `src/logic.ts`: the logic. The imported `logic.js` was moved as is, given types, and the language handling of section 3 was added. `build.mjs` bundles it into a single `dist/logic.js` (`dist/` is not put in the repository).
- `ui/index.html`: the screen. It shares no text with the logic, so `build.mjs` does not touch it.
- `src/logic.test.ts`: loads the plugin into the real core engine and checks operations, rejections, reading and rebuild.
- `src/lang.test.ts`: checks the English and Korean dictionaries of the screen text, that the language name tables of the screen and the logic are the same, that coloring each language does not change the text, and that an unclosed comment and long text finish quickly.

## 3. Records and operations

There is one record, `snippet`, and its id prefix is `code` (code1, code2 ...). Its content is `{ title, language, source }`.

- `title`: one line, 120 characters or less.
- `source`: the original text as is (including line endings). 200,000 characters and 10,000 lines or less. If it is larger, it is rejected with a request to split it.
- `language`: a short language name. It is accepted if it is 30 characters or less of lowercase letters, digits and `+ # . _ -`. If the screen knows the name, it adds colors. An unknown name (for example `haskell`) is kept as is and shown as plain text. Common alternative names are changed when saved: `mssql`, `t-sql` and `postgresql` become `sql`, `c++` becomes `cpp`, `c#` becomes `csharp`, `js` becomes `javascript`, `py` becomes `python`, and so on. This table (`ALIASES`) exists as the same text in the logic and the screen, and `lang.test.ts` checks that they match.
- If `language` is missing or empty in `snippet.add`, the language is guessed from the extension at the end of `title` (`report.py` gives `python`), and if it is unknown it is `text`. `snippet.update` changes only the fields given and keeps the current values of missing fields.
- The values of 0.1.0 (`sql`, `cpp`, `text`) are still valid, so dataVersion stays at 1.

Languages that get colors: sql (T-SQL, MS SQL, MySQL and PostgreSQL in one grammar), cpp, c, csharp, java, kotlin, swift, javascript, typescript, go, rust, php, python, ruby, lua, shell, powershell, json, yaml, xml, html, css, markdown.

## 4. AI reading

- `read_concept` without a range gives only the list: `(code1) dbo.usp_login [sql]`. This avoids sending all the text every time.
- When a snippet id is given as the range, the full text of that snippet is given between `--- source ---` and `--- end source ---`.
- There is no picture reading or output (`prepareGeneration` is UNSUPPORTED_CAPABILITY).
- Records hold no base64 (plugin-guide section 3.8). They hold only text.

## 5. Screen

- At the top: snippet picker, [Copy], [Edit], [Add code]. The edit button shows only when this screen is the one being edited now and `capabilities().edit` is not false. When the AI holds the cursor, the host opens the screen as read only, so the button is hidden.
- A search box, moving to the previous and next result, the language name, and a line wrap box. Search ignores case; since 0.6.0 it searches all snippets (section 11).
- Colors are a list of [kind, regular expression] rules per language, and at one position an earlier rule wins. A word rule becomes `kw` if the word is a reserved word. There are five kinds: `com` (comment), `str` (string), `kw`, `num`, `pre` (marks such as preprocessor lines, variables and annotations).
- The language field of the edit window can be picked from a list (datalist) or typed. When writing a new snippet, typing an extension in the name fills the language field. Once the person edits the language field directly, it is not changed any more. If the language field is left empty, the logic guesses.
- English is the original screen text, and when `capabilities().language` is `ko` the Korean dictionary is used.
- The person selects lines and tells the AI about them (section 9).

## 6. What was checked (2026-12-01)

- 10 plugin tests pass, and `aic plugin pack` passes (no warnings, 7 files).
- Installed on a temporary core (port 4623, temporary data folder), with snippets of an SQL procedure, a C++ function, Python, YAML and Haskell (an unknown language), and viewed with headless Edge. All five snippets are drawn, search and line wrapping work, and after taking the cursor, writing `scripts/Clean.ps1` fills the language with `powershell` and saves it. There are no console errors on the screen.
- The built-in browser of the Claude app blocks sandbox iframes, so it cannot open the plugin screen (the same as other plugins).

## 7. What is left

- Taking a large file as a work file and holding it as snippets.

## 8. Moving data (2026-12-07, core exchange batch 2)

The code viewer gives a list and takes a list. The import calls `snippet.add` and `snippet.update` one after another, as a plan does, so language name aliases, guessing the language from the extension, and the limits (section 3) are the same as for operations. One sentence about this was added to aiGuide.

- **What it gives.** In list order, each snippet's `id`, `title`, `language` and `source`. `source` is exactly as stored (line endings, tabs, trailing spaces, leading and trailing blank lines). Scopes are the whole list and `records` (snippet ids). A `selection` was refused at first; since 2026-12-17 it is accepted (section 9). Nothing is left out, so `notIncluded` is empty. With no snippets, the export is refused because there is nothing to export.
- **What it takes.** A list with `title` (required), `language` and `source` (required). The only place is `append` (at the end of the list). Without `language`, the language is guessed from the extension in `title`. An item over a limit refuses the whole import with `snippet.add`'s message after "Item <item id>:".
- **Importing again** from the same screen changes only the changed fields of the snippets made before, with `snippet.update`. `title` is compared without surrounding spaces, `language` after the aliases, and `source` byte for byte. A field the data does not carry (such as `language` removed by the AI with `drop`) stays as it is.
- **Checks.** `src/exchange.test.ts` (4 tests): the declaration and aiGuide; export and its scopes (refusals for an empty screen and for a selection); moving to another code viewer keeps text with CRLF, tabs, trailing spaces and leading and trailing blank lines byte for byte, and importing again (it fails if the logic removes CR); a list from another screen with `map`; the core's refusal when `source` is missing; refusal of an item with 10,001 lines; guessed languages.

## 9. Selecting lines and telling the AI (rawdev 2026-12-17)

The person selects lines or whole snippets and sends them to the AI with words (commits 7e2c877 and c0dd83b).

- **Selecting.** A drag selects every whole line it touches; a drag that ends at the start of the next line does not include that line. Clicking a line number selects that line, and Shift extends the selection. Ctrl or Cmd adds a range, and Ctrl-clicking inside a range removes it. Ranges that touch or overlap are merged. The selection stays when the person moves to another snippet. Up to 20 ranges.
- **Whole snippets.** A "Select this whole snippet" button next to the snippet chooser adds the whole snippet and replaces that snippet's line ranges.
- **Chips.** What is selected is listed as chips. Clicking a chip opens that snippet at those lines, and its x removes it. Esc or a click outside clears the selection. When the AI changes a snippet's text, that snippet's line ranges are cleared; a whole-snippet selection stays.
- **The box that tells the AI.** It floats over the code at the top right and does not block the rest of the screen, so the code never moves when something is selected (rawdev 2026-12-17, 72e2eb1). A handle bar at its top drags it anywhere inside the code area, and the place is kept until the screen reloads. The code has 120px of room at its end, so every line, the last ones too, can be scrolled out from under the box. At first (c0dd83b) the box was a row above the code, but rawdev found that the row pushing the whole screen down on every selection was very uncomfortable. Next (02ce148) it floated at the bottom right, but that is where other apps and Windows show their notification popups, so the box could be covered or mistaken for one. The top left is not used because that is where the code starts. A speech bubble icon at the top right sends words with or without a selection.
- **What is sent.** Format `aic.code-viewer/selection-1`: `{ rev, open, items: [{ snippet, title, language, lines?, text?, cut? }] }`. An item without `lines` is a whole snippet and carries no text. The text of all items together is up to 40,000 bytes (the core's limit is 64KB); above that it is cut and `cut` is set. `records` are the distinct snippet ids. A selection that is not sent goes to `setPick`. Read-only views only highlight and do not send.
- **describeSelection.** One part per range, with line numbers. In total up to 200 lines, 20,000 characters and 2,000 characters per line, and for the rest it points to a narrowed read like `code1:a-b`. It says when the source changed after selecting, and where the selected text is now, and it marks deleted snippets.
- **Moving data.** `export_data` now takes a selection. Each range becomes one item (id `code3:12-30`, title "name (lines 12 to 30)"), and whole snippets go as they are. Deleted snippets and lines out of range go to `notIncluded`. An empty selection is refused. This replaces the refusal of a selection in section 8.

## 10. Named ranges as the record unit (decided, deferred, rawdev 2026-12-17)

Decided but not built yet. The record unit of the code viewer will be a named range record `{ snippet, name, first line text, last line text, line count, last line hint }`. It is found by its text, not by line numbers, and shows "position not found" when it is lost. Links and memos may point to it, and stickers come later. Lines as records were rejected, because inserting one line would shift every line number after it.

## 11. Picked text stays painted, and find searches all snippets (0.6.0, rawdev 2026-12-18)

Commits 37f38d9 and 6329e91, published to the plugin site.

- **Picked text stays painted.** rawdev reported that picked text lost its color at random. The cause: a page has only one text selection, so clicking into the box that tells the AI (`#quickSaid`) moved the selection into the input, and a double-clicked word lost its color. The picked lines and the chips never went away. Clicking the handle or a chip kept the color, and clicking the input or the empty margin lost it, which is why it looked random. Now the picked range is painted with the CSS Custom Highlight API (`CSS.highlights`, name `code-viewer-mark`, in the system Highlight colors), whatever has focus. The paint is cleared when the picks are cleared, when a chip is removed, when the whole-snippet button is used, or when the code is drawn again.
- **A double-clicked word fills the find box.** A double-click (`event.detail === 2`) on one word (on one line, with no space inside, up to 100 characters) puts it in the find box. It does not move the view, the snippet or the focus, and the current match is the clicked line. A drag selection does not fill the box.
- **Find searches all snippets.** rawdev chose this over painting every match in the open snippet. Previous and Next (Enter, Shift+Enter) go through the snippets in list order and wrap around, opening the other snippet. The count reads like "3 / 12 in 2 snippets", or "12 in other snippets" when the open snippet has none. The placeholder is "Find in all code". This replaces the per-line search of the open snippet in section 5.
- **Clicking the find bar keeps the picks.** `#findbar` was added to the places where a mouse press does not clear the picks.
