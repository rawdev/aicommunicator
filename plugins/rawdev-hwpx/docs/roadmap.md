# rawdev.hwpx: what is left

Work still to do, in the order the person chose. Each item is display or AI operations only unless it says so;
an unchanged round trip must stay byte-identical.

## In progress

1. **Hangul's page ends and a "Next page" button.**
   - Read where Hangul ended each page from the saved line positions (hp:linesegarray) and the page size and
     margins.
   - Draw those page ends as faint lines, unlike the person's "Page N" lines. Mark tables and paragraphs cut by a
     page end, and show the lines as uncertain after text changed.
   - A "Next page" button for a picked paragraph or table inserts the empty lines needed to move it to the top of
     the next page, as one edit that one Undo reverts. When the height left is not known, it sets a page break
     instead. The AI gets the same as an operation.
   - Check a pushed file in Hancom Office Web.

## Next, in an order the person picks

2. **Tables for the AI.**
   - Add and remove rows, copying the look of a row the AI names (widths, lines, fills, char shapes).
   - Insert a new table whose look follows an existing table (`like`), or thin black lines when there is none.
   - Later, only if needed: merging and splitting cells.
3. **Picture layout for the AI.**
   - Read each picture's placement: treat as a character, text wrap, horizontal and vertical position, offsets
     and size. Draw it on the screen.
   - `pic.set` changes only those attributes for a picked picture.
4. **Inserting a new picture.** A PNG or JPG from the work goes into a paragraph. This adds the image to BinData
   and registers it in content.hpf and the manifest.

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
