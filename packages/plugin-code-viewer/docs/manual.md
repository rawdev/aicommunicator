# Code Viewer

Add each SQL stored procedure, script, source file or excerpt as one named snippet. Select a name in the list to switch code. Long lines can be wrapped, the find box finds matching lines in all snippets, and Copy returns the source text without line numbers.

## Languages

Each snippet has a short language name. The screen colors these languages:

| Name | Language |
| --- | --- |
| `sql` | SQL: T-SQL (MS SQL Server), MySQL, PostgreSQL and others |
| `cpp`, `c` | C++ and C |
| `csharp`, `java`, `kotlin`, `swift` | C#, Java, Kotlin, Swift |
| `javascript`, `typescript` | JavaScript and TypeScript |
| `python`, `ruby`, `php`, `lua` | Python, Ruby, PHP, Lua |
| `go`, `rust` | Go and Rust |
| `shell`, `powershell` | Bash and other shells, PowerShell |
| `json`, `yaml`, `xml`, `html`, `css`, `markdown` | Data, markup and style files |
| `text` | Plain text |

Any other short name is kept as you wrote it and shown as plain text with line numbers. Common names are changed to the names above, for example `mssql` and `t-sql` to `sql`, `c++` to `cpp`, `c#` to `csharp`, `js` to `javascript` and `py` to `python`.

## On the screen

Use **Add code** to paste a snippet. Use **Edit** to change its name, language or source. While you add a snippet, a name that ends in a file extension such as `.py` or `.sql` fills in the language for you. The viewer keeps the source text exactly and shows it as text; it never runs it.

## Finding text

The find box looks in all snippets, not only the one you have open, and ignores upper and lower case. Lines that match are highlighted. Next and Previous (or Enter and Shift+Enter in the box) go through the matches in order: first in the open snippet, then on into the next snippets, and back to the first. A match in another snippet opens that snippet, and what you selected stays selected. The count shows where you are, such as `3 / 12`, and how many snippets have matches when there are more than one, such as `3 / 12 in 2 snippets`. When the open snippet has no match, the count says how many are in other snippets, and Next takes you to them.

Double-click a word in the code to put it in the find box. The search runs at once, and the line you double-clicked is the current match. The view, the open snippet and the place you are typing do not change. Selecting text by dragging does not fill the box.

## Selecting lines and telling the AI

Select code to show the AI what you mean:

- Drag over the code, or double-click a word, to select every line the selection touches, even partly.
- Click a line number to select that line. Hold Shift and click another line number to select the lines between.
- Hold Ctrl (Command on a Mac) while you drag or click a line number to add another range. Ctrl+click a line inside a selected range removes that range.
- Ranges stay selected when you switch to another snippet, so one selection can hold ranges from several snippets.
- The button next to the snippet list, **Select this whole snippet**, adds the open snippet as a whole. It replaces line ranges of that snippet. Click it again to remove it.

Selected lines are highlighted, and the exact text you dragged over or double-clicked keeps its own color while you click into the box and type. While something is selected, a small box floats at the top right of the code. The code does not move, and you can drag the bar at the top of the box to move it. It shows one chip for each range, such as `login.sql 12-30` or `login.sql (whole)`. Click a chip to open that snippet at those lines, or click its x to remove the range. Write what you want in the box and press Enter or **Send**. Press Esc or click outside the code and the find bar to clear the selection.

The speech bubble at the top right opens the same text box. With nothing selected, your words are sent with the name of the snippet you have open.

Selecting alone does not wake the AI, but the AI can see what is selected on the screen when it reads the selection. A view-only screen can highlight lines but cannot send them.

## For the AI

The AI adds code with `snippet.add`. To change part of the source, it uses `snippet.edit` with `edits: [{ find, replace, all? }]`, where `find` is exact text copied from a read. Edits apply in order. Without `all`, `find` must match one place, and if any `find` does not match, nothing changes. The result is checked like `snippet.update`, and the response shows only the changed places. The AI uses `snippet.update` only to replace the title, the language or the whole source. If `snippet.add` has no language, the plugin guesses it from the title's file extension, or uses `text`.

The AI reads what you sent with `read_selection`. It shows each selected range with its snippet and line numbers, and each whole snippet with its text, within a limit of 200 lines and 20,000 characters in all. What does not fit is named with the line range to read, such as `code3:210-450`. If the source changed after you selected, the AI is told so, and where the selected text is now if it can be found. `export_data` with that selection gives the selected lines as one item per range, with ids such as `code3:12-30`, and each whole snippet as it is.

A general concept read lists the snippets with their line counts. A scoped read with a snippet id returns its full source. To read only some lines of a long snippet, the AI gives the snippet id with a line range, such as `code3:120-180`. The first line number is written once above the text, not on every line, so the text can be copied into `find` as it is.
