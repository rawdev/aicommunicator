# rawdev.hwpx: what is left

Work still to do, in the order the person chose. Each item is display or AI operations only unless it says so;
an unchanged round trip must stay byte-identical.

## Done, to check

1. **Hangul's page ends and a "Next page" button.**
   - Read where Hangul ended each page from the saved line positions (hp:linesegarray) and the page size and
     margins.
   - Draw those page ends as faint lines, unlike the person's "Page N" lines. Mark tables and paragraphs cut by a
     page end, and show the lines as uncertain after text changed.
   - A "Next page" button for a picked paragraph or table inserts the empty lines needed to move it to the top of
     the next page, as one edit that one Undo reverts. When the height left is not known, it sets a page break
     instead. The AI gets the same as an operation.
   - Check a pushed file in Hancom Office Web.
   - Files converted from HWP by other tools may have no line positions at all. Then Next page sets a page
     break; opening and saving the file once in Hangul or Hancom Office Web brings the positions back.

2. **The AI edits the HWPX source freely (built, to check).** read_concept with "src:pa5" gives the XML of a
   paragraph as it is now with the header definitions it uses; src.set and src.patch replace it after the checks
   below, with new header definitions named "new:...". The records keep the XML of each body paragraph (x) and
   the definitions of header.xml (a defs record), so a document sends about three times more when opened (the
   largest test document: 1.2 MB without, 4.0 MB with). A document over the screen's 7 MB opens without the XML,
   and then only the short operations work.
   - Checked in Hancom Office Web on 2026-12-21 with the files the corpus check saves (HWPX_SRCEDIT_DIR): the
     added rows, merged cells and the picture switched from in the line to floating opened with nothing wrong, and
     the picture's setting changed as sent. Desktop Hangul is not checked yet.
   - Table heights (hp:sz height, cellSz height) are not worked out again after a row is added; Hancom Office Web
     laid the tables out without a visible problem.

3. **New pictures and picture placement (built, to check).** pic.add puts a PNG or JPEG work file (add_file) in a
   new paragraph after a given one, in the line or floating; the record keeps only the work file id and the screen
   reads the bytes to show it and to write BinData and content.hpf on Save. Floating pictures are drawn by their
   wrap (top and bottom, square, behind or in front of text) relative to the paragraph that holds them, not the
   page. Checked in Hancom Office Web on 2026-12-21: the PNG put in by the corpus check (stored uncompressed, with
   its content.hpf item) opened in all four government files. Not checked yet: a JPEG ("image/jpg"), floating
   pictures drawn in a real browser, and desktop Hangul.

## How the source edit was planned

The goal is that the AI can make any edit Hangul supports, not only the ones the plugin has an operation for.
Adding one operation per feature (rows, tables, pictures, merges, shapes) never ends and keeps the AI inside that
list. So the plugin gets one general way to edit:

1. **Read the source.** For a picked paragraph, table or picture, the AI reads its HWPX XML, with the char shapes,
   paragraph shapes and border fills it refers to.
2. **Replace the source.** The AI sends new XML for that item as a whole. This covers adding and removing rows,
   merging cells, new tables, picture placement and anything else Hangul writes.
3. **Add shapes to the header.** When the AI needs a char shape, paragraph shape or border fill the document does
   not have, it adds one to header.xml.
4. **The plugin checks and shows.** It checks that the XML is well-formed, that every referenced id exists, and
   that a table's cell addresses and spans add up. A wrong edit is refused with the reason, so the AI can fix it and
   send it again. A good edit is redrawn on the screen. This is where broken files are stopped.

The short operations stay for the common, simple edits (text, formats, page breaks): they are quicker and less
error-prone. Everything else goes through the source edit. Suggested strength: Opus implementer high, since the
checks matter most.

After that, only these need their own work:

- **Inserting a new picture**: a PNG or JPG from the work is stored in BinData and registered in content.hpf and the
  manifest; the AI then places it with a source edit.
- **Drawing what the AI can now write** (see the next section), so the person sees the result.

## Not shown yet (later)

- Shapes (rectangles, lines, ellipses) and text art. Only the text in text boxes shows today.
- Equations: only their place shows.
- Multiple columns, page borders, paper size and margins.
- Fields (page number, date) and automatic numbers: only their place shows.

## Not checked yet

- Vertical text cells on the screen (no government file in the test set has one).
- A file with a changed page break opened in Hangul or Hancom Office Web.
- Numbering on real documents: whether numbers in table cells and across sections continue the way Hangul counts
  them.
- Fonts on a computer that has the Hangul fonts installed.
- Desktop Hangul for files whose changed paragraphs lost their line positions (Hancom Office Web was fine).

## Release

The branch hwpx-review is not merged into main, pushed or published. That waits for the person's word.
