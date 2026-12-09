# Code Viewer

Add each SQL stored procedure, script, source file or excerpt as one named snippet. Select a name in the list to switch code. Long lines can be wrapped, the search field finds matching lines, and Copy returns the source text without line numbers.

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

## For the AI

The AI adds code with `snippet.add`. To change part of the source, it uses `snippet.edit` with `edits: [{ find, replace, all? }]`, where `find` is exact text copied from a read. Edits apply in order. Without `all`, `find` must match one place, and if any `find` does not match, nothing changes. The result is checked like `snippet.update`, and the response shows only the changed places. The AI uses `snippet.update` only to replace the title, the language or the whole source. If `snippet.add` has no language, the plugin guesses it from the title's file extension, or uses `text`.

A general concept read lists the snippets with their line counts. A scoped read with a snippet id returns its full source. To read only some lines of a long snippet, the AI gives the snippet id with a line range, such as `code3:120-180`. The first line number is written once above the text, not on every line, so the text can be copied into `find` as it is.
