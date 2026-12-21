# HWPX document

Edit an HWPX document together with the AI. HWPX is the file format of the Hangul word processor. You pick the
file on the screen, the AI reads its text and changes it, and Save gives you a new HWPX file. Everything the AI
did not change stays as it was in the original file.

This is a personal plugin by rawdev. It is not one of the official AIC plugins, and it is not made by, connected
with or approved by Hancom Inc.

## Before you start

- **Convert HWP files to HWPX first.** The plugin reads `.hwpx` files only. An `.hwp` file (the older binary
  format) does not open, so convert it to HWPX before you edit it, then pick the HWPX file. Any of these works:
  - **A Chrome extension** that opens HWP files in the browser and saves them as HWPX.
  - **The standard HWP to HWPX converter** that Hancom provides for the move of public documents to HWPX.
  - **Hangul itself:** open the file, choose Save As and the HWPX format.

  Check the converted file once in Hangul or Hancom Office Web before you edit it, since a converter may change
  the layout.
- **Encrypted files** do not open: distribution documents (read only) and files with a password. A distribution document cannot be changed without its maker's password, so ask for an editable copy. For a file with a password you know, remove the password in Hangul first.
- The original file is added to the work when you pick it. The new files you save are added too.

## On the screen

| You do | What happens |
| --- | --- |
| Press **Open** and pick an HWPX file | The screen reads the file and shows its paragraphs, tables, pictures and notes. Opening another file takes the place of the first one; Undo brings the first one back |
| Click a paragraph | It is picked. Ctrl (Cmd on a Mac) and click adds or takes away, Shift and click picks every paragraph between |
| Click a table cell | The cell is picked. Shift and click picks a block of cells. Alt and click picks the paragraph inside the cell |
| Click the small **Table** label above a table | The whole table is picked |
| Click a picture | The picture is picked |
| Select some text with the mouse | That piece of text is picked, so you can say "make this bold" |
| Type in the box at the top and press Enter or **Send** | The AI gets what you picked and your words |
| Pick one paragraph, table, cell or picture and press **Next page** | It moves to the top of the next page, with empty lines before it (see Pages) |
| Press **Save** | A new file named "... (edited).hwpx" is checked, added to the work and saved in the work folder |
| Esc | Clears the pick |
| Ctrl+Z, Ctrl+Shift+Z | Undo and redo |

You do not type into the document on this screen. Tell the AI what to change, and it changes it.

The screen shows the document plainly so that you can read and pick. Paragraphs keep the alignment, margins,
indents, space before and after and line spacing of the file, with the numbers and bullets Hangul puts in front of
them. Letters keep their font names, spacing, highlight, superscript and subscript; a font that is not on your
computer is drawn with a similar one, and narrower or wider letters are shown only as tighter or looser spacing.
Tables keep the colors, lines and widths of the file, and a cell written from top to bottom is shown that way. It
does not lay out pages like Hangul, and it does not show shapes, equations or columns: line breaks, fonts and row
heights can look different. Always open the saved file in Hangul to check it. A work opened before the screen drew
these shows them plainly (gray table lines, paragraphs without numbers) until you open the file again.

## Pages

The screen draws a thin line with the page number ("Page 2", "Page 3") at the start of each section and before each
paragraph with a page break: the pages a person started.

The plugin does not lay out pages itself. But Hangul saves in the file where it put each line, so the screen also
shows where Hangul ended a page because the text ran over: a fainter line "Hangul page 2 ends". A paragraph or table
that Hangul cut at a page end gets the label "Cut by the page end". The page numbers then count Hangul's pages.

These places are true for the file as Hangul saved it. After a change (by you or the AI) to a paragraph, the places
after it are not sure, because the plugin does not lay the text out again: the lines after it are dashed and lighter,
and a number with "?" only counts the lines shown. They are sure again from the next page a person started. A file
that Hangul did not lay out, such as one a converter made from HWP, has no line layout, so the screen shows only the
pages a person started. Open the saved file in Hangul to see the pages as they are.

**Next page.** Official documents are often laid out by hand: when a table or a heading would be cut at the bottom
of a page, people put empty lines before it so that it starts on the next page. Pick one paragraph, a table (or a
cell of it) or a picture, and press **Next page**. The screen puts as many empty lines before it as the space left on
its page takes, copying an empty line near it (its paragraph format, its letter format and its height), and it
starts the next page. If that last empty line does not fit either, it goes to the next page too, and the moved part
starts one line below the top. When the space left is not known (the file has no line layout, or something before
it on its page changed), or it is already at the top of a page, Next page sets a page break on it instead, and a
short line on the screen says so. Undo takes it back in one step. You can also ask the AI, which uses `page.push`.

To arrange the pages, you can also tell the AI where a page should start, or ask it to suggest places, for example
before a table that is cut. You decide, and the AI sets the page break with `page.break`. It can take a page break
away in the same way. A page break goes on a paragraph of the body, not on one in a table cell or a note, and not on
the first paragraph of a section, which already starts a page.

## What the AI can change

| The AI does | Operation |
| --- | --- |
| Give a paragraph new text | `para.set` |
| Add paragraphs after or before one | `para.insert` |
| Remove paragraphs | `para.remove` |
| Set the text of a table cell | `cell.set` |
| Make text bold, italic or underlined, or change its size or color | `text.format` |
| Replace a text everywhere, or in a part | `text.replace` |
| Start a new page at a paragraph, or take the page break away | `page.break` |
| Move a paragraph or table to the top of the next page with empty lines (Next page) | `page.push` |
| Replace a paragraph with new OWPML XML: table rows and columns, merged cells, new tables, pictures, paragraph formats | `src.set` |
| Change exact pieces of the OWPML XML of a paragraph | `src.patch` |
| Put a PNG or JPEG file of the work into the document as a new picture | `pic.add` |

The screen uses `doc.load` when you open a file, `page.push` for Next page, and `output.add` and `output.remove`
for the list of saved files.

How a change is written:

- **Only the part that differs is new.** When the AI gives a paragraph new text, the plugin finds the part that
  differs from the old text and replaces only that. The rest keeps its character formats, and fields, notes,
  pictures and other objects in the paragraph stay where they are.
- **A format change adds a format.** Bold, italic, underline, size and color become a new character format in the
  file, copied from the one the text had, so the font and the spacing stay.
- **A new paragraph copies the paragraph next to it**: its paragraph format, its style and the format of its text.
  The AI can name another paragraph to copy with `like`.
- **Changed paragraphs lose their line layout.** Hangul keeps where each line of a paragraph starts. A paragraph
  the plugin wrote again does not have this, so Hangul lays it out again when it opens the file. Paragraphs that
  did not change keep theirs.
- **A page break changes only the page break.** A paragraph that only got or lost a page break keeps its text,
  its formats and its line layout.
- **Next page adds plain empty paragraphs.** The empty lines are new paragraphs like the empty line they copy, and,
  like any new paragraph, they have no line layout in the file, so Hangul lays them out when it opens it. Nothing
  else in the file changes.

### Changing the XML of a paragraph

What the operations above do not do, the AI does in the XML of the file (OWPML, the XML inside an HWPX file):
add or remove table rows and columns, merge or split cells, make a new table, place or size a picture, change the
alignment or spacing of a paragraph. It reads the XML with `read_concept` and the scope `src:pa5`: the paragraph as
it is now, with the tables, pictures and notes it holds, and the definitions of formats and borders it uses.
`src:tb1`, `src:ce4` or `src:im1` gives the paragraph that holds that table, cell or picture. A paragraph inside a
cell has its own XML too, so a large table can be changed one cell at a time. Then `src.set` gives the whole new
paragraph, or several in its place, and `src.patch` changes exact pieces of it.

The plugin checks the XML before it takes it, and refuses it with a reason that says what to fix. Nothing changes
when it refuses. It checks that:

- the XML is well formed, uses the prefixes of the document (`hp:` and the others) and declares none of its own,
  and has only paragraphs (`hp:p`) at the top;
- every format, style, border fill and picture the XML names is in the file, or is defined as new (below);
- a table has as many rows as `rowCnt`, every place of its grid has one cell, the `rowAddr` of a cell is its row,
  and its rows are equally wide (within 100 HWP units, as in the files Hangul writes; a merged cell is as wide as
  the cells it covers together);
- copied tables, pictures and shapes have their own `id` and `instid`: when the XML leaves them out, the plugin
  gives the next free ones;
- the first paragraph of a section keeps its page settings (`hp:secPr`) and its column settings.

Line layouts (`hp:linesegarray`) are taken out of a changed paragraph, so Hangul lays it out again. A new format
goes in `header`, with a name that starts with `new:`, and the XML names it: `charPrIDRef="new:red"`. It is
written into `header.xml` with the next free id. Paragraph formats (`hh:paraPr`) and border fills
(`hh:borderFill`) work the same way. Each `src.set` or `src.patch` is one step for Undo.

New styles, numberings and bullets cannot be added this way; only what the file already has can be used. New
pictures come in with `pic.add` (below). A document too large to send with its XML (see Limits) opens without it,
and then only the other operations work.

### New pictures

A new picture is a PNG or JPEG file of the work. The AI adds the file to the work with the AIC tool `add_file` (or
you add it on the screen), then puts it into the document with `pic.add`, naming the paragraph it goes after. The
picture gets a new paragraph of its own, in the format of that paragraph, and sits in the line like a letter. Its
size is the picture at 96 pixels an inch, made narrower to fit its table cell or the page; the AI can give a width
or a height in cm instead, and the other side keeps the shape of the picture. To let it float, move it or wrap the
text around it, the AI changes its XML with `src.patch`, like any picture. Undo takes a `pic.add` back in one step.

The document keeps only which file of the work the picture is. The screen reads the picture from the work to show
it, and Save puts its bytes into the new HWPX file (in `BinData`, listed in `Contents/content.hpf` as Hangul lists
its pictures). A picture taken out again before Save is not written.

The screen draws a floating picture at the paragraph that holds it, not at its place on the page, because it does
not lay out pages: on a line of its own when the text goes above and below it, at the left or right with the text
beside it for the square, tight and through wraps, and behind or in front of the text without taking room. A picture
behind the text is picked by clicking where it shows between the letters. `read_concept` says where each picture
sits, such as "in the line" or "floating, square wrap, 1.0 cm from the paragraph right".

### Examples

Change the text of a paragraph. `⟦br⟧` or `\n` is a line break inside the paragraph.

```json
[{ "op": "para.set", "input": { "para": "pa3", "text": "The meeting moves to Friday, 3 p.m." } }]
```

Make one word bold and red, and a whole table smaller.

```json
[{ "op": "text.format", "input": { "para": "pa3", "match": "Friday", "bold": true, "color": "#C00000" } },
 { "op": "text.format", "input": { "table": "tb1", "size": 9 } }]
```

Set the text of a cell, with two paragraphs.

```json
[{ "op": "cell.set", "input": { "cell": "ce5", "text": ["1,250", "(estimate)"] } }]
```

Replace a year everywhere.

```json
[{ "op": "text.replace", "input": { "find": "2025", "with": "2026" } }]
```

Add two paragraphs after one, and remove another.

```json
[{ "op": "para.insert", "input": { "after": "pa3", "text": ["First added paragraph", "Second added paragraph"] } },
 { "op": "para.remove", "input": { "para": "pa4" } }]
```

Start a new page at two paragraphs, then take the page break away from one of them. `on` is true when left out.

```json
[{ "op": "page.break", "input": { "para": ["pa15", "pa18"] } },
 { "op": "page.break", "input": { "para": "pa18", "on": false } }]
```

Move a table to the top of the next page, as Next page does. `at` can also be a paragraph, a cell of the table or a
picture.

```json
[{ "op": "page.push", "input": { "at": "tb1" } }]
```

Put the picture file-2 (a PNG the AI added with `add_file`) after a paragraph, 8 cm wide.

```json
[{ "op": "pic.add", "input": { "para": "pa3", "file": "file-2", "width": 8 } }]
```

Let a picture float instead of sitting in the line like a letter. The AI reads `src:im1` first and copies the
piece it changes.

```json
[{ "op": "src.patch", "input": { "para": "pa15", "edits": [{ "old": "treatAsChar=\"1\"", "new": "treatAsChar=\"0\"" }] } }]
```

## How the AI reads the document

`read_concept` lists the paragraphs section by section, each with its id such as `(pa12)`, and tables cell by
cell (`ce5 row 2, column 3`). Marks in ⟦ ⟧ are not part of the text:

- `⟦c8⟧` switches the following text to character format 8 of the file. The Formats line says what each format
  is. The most common format is not marked.
- `⟦br⟧` is a line break and `⟦tab⟧` a tab.
- `⟦table tb1, 3 by 3⟧`, `⟦picture im1, ...⟧`, `⟦footnote bx1⟧`, `⟦field start⟧` and the like are objects.
- A line `⟦page 3⟧` comes before the paragraph where page 3 starts: a section start or a page break.
- When the file has Hangul's line layout, a line `⟦Hangul page 2 ends⟧` comes before the paragraph where Hangul
  started a new page because the text ran over, and `⟦cut by the page end⟧` follows a paragraph or table Hangul cut
  at a page end. After a change they say "not sure", and a number with "?" only counts the lines shown.

A long document stops after about 60,000 characters. The AI reads the rest with a scope: a section (`sec2`), a
table (`tb3`), a cell, a note, a paragraph, or a range of paragraphs such as `pa40..pa90`, and the XML of a paragraph
with `src:pa12`. There is no picture of the pages for the AI (`read_image` is not available).

## What stays as it is

The plugin shows and changes the text of paragraphs in the body, in table cells, in headers and footers, in
footnotes and endnotes, in text boxes and in captions. Unless the AI changes the XML of a paragraph with `src.set`
or `src.patch`, it does not change, and keeps exactly as they were:

- table structure: rows, columns, merged cells, borders, cell sizes;
- pictures (a new one comes in only with `pic.add`), shapes, text art, equations, charts, embedded objects and video;
- page settings (paper size, margins), columns, headers and footers as settings, page numbers;
- paragraph formats (alignment, indents, spacing, numbering, bullets) and styles;
- fields and form controls (click-here fields, check boxes and others): the text inside a field can change,
  the field itself stays;
- memos, track changes, bookmarks and hyperlinks.

When the AI changes a paragraph that has highlighting (markpen) or track change marks inside its text, those
marks are not kept in that paragraph. Other paragraphs keep them.

`Preview/PrvText.txt`, the text that file browsers show, is written again when the text changed, so removed text
does not stay there. `Preview/PrvImage.png`, the small picture of the first page, is not; Hangul makes a new one
when you save the file in Hangul.

## Limits

| What | Limit |
| --- | --- |
| Paragraphs in a document, including tables and notes | 20,000 |
| Parts of a document (paragraphs, tables, cells and others) | 60,000 |
| Characters of text in a document | 2,000,000 |
| What the screen reads from a file and sends when you open it | 7,000,000 bytes |
| Characters in one paragraph | 20,000 |
| Paragraphs added at once | 200 |
| Places one text.replace changes | 5,000 |
| Characters one read_concept gives without a scope | 60,000 |
| Characters of XML in one src.set or src.patch | 1,000,000 |
| Characters of XML one read_concept gives with src: scopes | 400,000 |

Files over 10MB are kept in the work folder by AIC. ZIP64 files and encrypted files (distribution documents and files with a password) are not read.

## Where people get stuck

- **The screen says it is an HWP file.** Convert it to HWPX with a Chrome extension, the standard converter or
  Hangul, as described above.
- **The layout looks different.** The screen is not a page view. Check the saved file in Hangul.
- **Next page set a page break instead of empty lines.** The space left on the page was not known: the file has no
  line layout from Hangul (a converted file), or a paragraph before it on its page changed. Save the file, open and
  save it in Hangul, and open it here again to get the line layout back.
- **The AI says the document was opened without its XML.** With the XML of its paragraphs the document was larger
  than a screen sends (see Limits), so the screen opened it without, and the AI can change text and formats but not
  table rows, merged cells or pictures. Split the document in Hangul and open a part.
- **Save is grey.** The screen is still reading the original file, or it cannot read it (the name line at the top
  says why), or this AIC is too old to take files from a screen.
- **The new file did not pass the check.** The screen checks every file before it saves it: the ZIP and its first
  entry, the XML, the references to formats and pictures, and the tables. It does not save a file that has a
  problem the original did not have. Tell the AI what the message says.

## License and trademarks

The plugin is under the MIT License. "Hangul", "Hancom", "HWP" and "HWPX" are trademarks of Hancom Inc. This plugin
is an independent work. It is not made by, connected with, sponsored by or approved by Hancom Inc. It reads and
writes the HWPX format following the public OWPML standard (KS X 6101).

The screen contains fflate 0.8.4 (https://github.com/101arrowz/fflate), which reads and writes the ZIP
compression. Its license:

```text
MIT License

Copyright (c) 2026 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
