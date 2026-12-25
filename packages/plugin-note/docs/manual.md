# Note manual

This is the full manual for the Note (`aic.note`) screen. Both people and the AI read it. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

This screen shows one note: a single page that grows in length. The page is 800 px wide, or 400 px wide when it is made to be read on a phone. The AI writes the note as blocks: text, headings, math, tables, charts, pictures and dividers. The AI also corrects the note, the way a teacher marks a page: it strikes out words, writes new ones, circles a formula or leaves a comment in the margin.

You read the note, accept or dismiss each correction, and select the places you mean to tell the AI what to change. You do not edit the text yourself, but you can draw on the note with the pen, by finger on a phone or a tablet or with the mouse. When you are done, you save it as one HTML page or as a PNG picture.

Some uses:

- A worked solution of a math problem, with the AI's corrections of your own answer.
- A short report with a table, a chart and a few paragraphs.
- Feedback on a piece of writing, with changes you accept one by one.
- A note you read and mark on your phone, for example a problem from a book with its solution line by line.
- A page to put into a web page, a blog or a document as a picture.

## How the screen looks

- The note takes most of the screen, on white paper. The corrections are in the right margin next to the place they mark.
- The bar at the top shows the title of the note, the number of blocks and open corrections, and these buttons: [Pen], [Hide corrections], [Drawing layers], [Save] and [Help]. [Hide corrections] shows only when there are corrections, [Show closed corrections] only when some are closed, and [Drawing layers] only when there are drawings.
- When you select something, a small box opens next to it: "What should change here?". Write there and press Enter or [Send].

### On a phone or a narrow screen

- The page keeps its layout and is fitted to the width of the screen. A note 400 px wide fits a phone with its text at full size; a note 800 px wide is shown smaller.
- Move two fingers apart to zoom in, up to 3 times, and move them to move the page.
- Press a number on the note to open its card at the bottom of the screen. The page gets shorter, so the card does not cover the number. Press the number again, or ×, to close it.
- The bar has the whole title, [Pen] and [More]. [More] holds the other buttons. While the pen is on, [Done] is in the place of [More].
- The box for your words to the AI is at the bottom of the screen.

A note 400 px wide shows its cards this way on a wide screen too.

### The width of a note

Tell the AI that you will read the note on a phone, and it makes the note 400 px wide. The width is set before the first block and cannot change afterwards, because the lines would break at other words and drawings would leave their places. In a note 400 px wide, words wrap inside table cells, and a table, a formula or a picture that is still too wide is shown smaller, on the screen and in saved files. Such a note uses its own font, so its lines break at the same words on every device. This is also true for Korean inside a formula. Chinese characters and emoji are the exception: they use the fonts of the device, so a line that has them can break at another word on another device. A saved HTML file of such a note gets smaller on a phone that is narrower than 400 px, so nothing is cut at the right.

### Blocks

| Block | How it shows |
| --- | --- |
| Text | One paragraph. **bold**, *italic*, `code`, links and `$...$` math work inside it |
| Heading | Level 1, 2 or 3 |
| Math | One formula drawn with KaTeX, in the middle of the line. Several lines work with `\begin{aligned}` |
| Table | A header row, then rows with row numbers. Number columns are right-aligned. Merged cells are not supported |
| Chart | Bar, horizontal bar, line, area, pie, donut, scatter or bubble. A chart is drawn from a table of the note or from its own data |
| Picture | A picture file of this work, with a description |
| Divider | A thin line |

A price such as `$5 and $10` is not math. Math needs no space right after the opening `$` and no digit right after the closing `$`. Links are shown but do not open; clicking one shows its address.

## Corrections

Each open correction has a number. The number is on the note where the correction is, and on its card in the margin. Numbers follow the reading order of the note.

| Kind | On the note | Accept does |
| --- | --- | --- |
| Replace | The old text struck out in red, the new text in green after it | Puts the new text in place of the old |
| Insert | The new text in green where it goes | Puts the new text there |
| Delete | The text struck out in red | Removes the text |
| Comment | The text in yellow, the comment on the card | Closes the correction |
| Underline | A wavy line under the text | Closes the correction |
| Drawing | Lines drawn by the AI over the place, such as a circle or a check mark | Closes the correction |

A correction can mark a few characters of a paragraph or heading, part of a formula, a table cell, a table row, a value of a chart or a whole block. A correction on a whole text block can insert a new paragraph after it, or delete the block.

Press [Accept] or [Dismiss] on a card. Accepting a change is your change of the note, so undo brings the old note back.

When the AI changes a block, its corrections keep their place if the text they mark is still there. If it is not, the card says that the correction lost its place and why. A correction that lost its place can only be dismissed. The screen never guesses a new place.

[Hide corrections] hides the colors and the cards, to read the note as it is. Press it again to see them. The screen remembers this in this browser.

### Closed corrections

Accepted and dismissed corrections are closed and do not show. [Show closed corrections] shows them again: a dotted gray line or a gray shade marks the place, with a small check mark (accepted) or × (dismissed), and the card is gray and only for reading. The words on the note do not change or move. When the text there has changed since, the place is not known any more, so only the card shows, next to its block. The screen remembers this switch in this browser.

## Selecting and telling the AI

| What you do | What is selected |
| --- | --- |
| Click a paragraph, heading, formula, table, chart or picture | That block |
| Hold a word on a phone, then drag the handles | Two buttons open at the bottom. [Use this part] selects those characters. [Add] adds them to what you selected before |
| Press another place on a phone, then [Add] | What you selected before, and that place |
| Drag over a few words | Just those characters. The AI gets them as they are written, with their Markdown |
| Click a formula, then drag over part of the LaTeX shown under it | That part of the formula |
| Click a table cell | That cell. Click it again for its row |
| Click a row number or a column name | The whole row or column |
| Click a bar, point or slice of a chart | That value, with its row of the data |
| Click a number on the note, or a card | That correction |
| Click a drawn line (with the pen off) | That drawing |
| Ctrl+click (Cmd+click on a Mac) | Adds or removes |
| Shift+click | The blocks from the one you clicked before to this one |
| Esc, or the × in the box | Clears the selection |

What you select goes to the AI as soon as you select it, so the AI can see it even before you write. Your words go with it when you press Enter or [Send].

## Drawing on the note

The note has two drawing layers over the page:

- **The AI's layer**: arrows, circles and notes the AI draws freely. Numbered corrections are not drawings; they stay corrections with cards.
- **Your layer**: what you draw with the pen. The AI reads it but never changes it.

### The pen

Press [Pen] and draw on the note with a finger, a stylus or the mouse. Choose a color, a width, and drawn lines or straight lines (a straight line ends with a double click; closing it makes a shape). While the pen is on, one finger draws. When a second finger touches, the line being drawn is dropped, and the two fingers move and zoom the page. Once a stylus touches the note, fingers and your palm do not draw until you turn the pen off; two fingers still move the page. While the pen is on, [Done] is next to it: press [Done] or Esc to stop. A straight line that you have not ended is kept when you press [Done]. Pressing [Pen] again opens the colors.

Each line you draw is saved in your layer as soon as you lift the finger or the mouse. Undo (Ctrl+Z) takes back the last line. Your lines have small numbers, in the order you drew them.

### Where a drawing stays

A drawing is attached to the block under its first point. When the blocks above grow or shrink, the drawing moves with its block. A drawing may go outside its block, for example to circle the block or point at it from the side.

When its block is removed, the drawing is lost: it is not drawn, and [Drawing layers] says how many are lost. The screen never moves it somewhere else by guessing. The AI can attach its own lost drawings to another block; you can delete yours.

### Selecting and deleting drawings

With the pen off, click a drawn line to select it. You can select several with Ctrl+click, together with blocks, words and corrections, and send them to the AI. The AI is told which layer it is on, its number, and the blocks it is drawn on.

To delete your own drawings, select them and press Delete, or press the bin in the box next to the selection. The drawings of the AI are deleted by the AI.

### Drawing layers

[Drawing layers] opens a small menu:

- **Drawings by the AI** and **My drawings**: show or hide each layer. This is only how your screen shows the note; it does not change the work, and the screen remembers it in this browser.
- **Delete all my drawings**: press it, then press it again within a few seconds to delete every drawing in your layer. Undo brings them back.
- **Delete my drawings that lost their block**: shows when some of your drawings lost their block.

## Saving

[Save] opens a menu:

- **HTML page (.html)**: one file that opens on its own in a browser. It has no scripts and loads nothing from the internet: the math fonts and the pictures are inside the file. You can also put it into another web page with an `<iframe>`.
- **PNG picture (.png)**: a picture of the note at twice the screen size.
- **Include corrections**: with it, the file shows the corrections in color and the cards in the margin, or under the page in a note 400 px wide. Closed corrections are in the file only while you show them on the screen. Without it, the file shows the note alone.
- **Include drawings**: with it, the file shows the drawings of the layers you show on the screen, without their numbers. Without it, the file has no drawings.

The saved file is added to the work and kept with the note as a saved file. When the work has a folder, it is also written there; otherwise the browser downloads it. Saved files are listed at the bottom of the menu, where you can save one again.

A very long note may not fit in one picture. Save it as an HTML page instead.

## Limits

| What | Limit |
| --- | --- |
| Blocks | 300 |
| Corrections | 500 |
| All text of the note | 1 MB |
| A table | 100 columns and 2,000 rows |
| Charts | 20 |
| One text block | 20,000 characters |
| One formula | 5,000 characters |
| Drawings | 1,000 lines, and 50,000 points in all |
| One drawing | 500 points |
| One request of the AI | 100 drawings |

## For the AI

- Write a note with one `apply_operation` of several `block.add` steps. Give a table `"as": "$t"` and use `"$t"` as the `table` of a chart in a later step.
- For a note to be read on a phone, set the width before you add blocks: `note.set` with `{ "width": 400 }` as the first step of the same request. Without it a note is 800 px wide. Once the note has a block, the width cannot change.
- In a 400 px note write one line of a solution as one block, with each formula in its own math block, so that a correction or a drawing belongs to one line. Keep formulas and tables short.
- `quote` of `mark.add` is copied exactly from the block's text, with its Markdown, such as `product **2**`. When it occurs more than once, give `occurrence`.
- Rows count from 1, the first row under the header. Columns are named by their names.
- Points of `ink` go from 0,0 at the top left to 1,1 at the bottom right of the marked place. They may go a little outside, from -1 to 2.
- Do not accept or dismiss corrections for the person unless asked.
- `read_concept` lists the blocks with their ids, the open corrections and the closed ones, and the drawings of each layer by block. A long table shows its first 20 rows; read more with scope `bk4:21-80`. Read all points of a drawing with scope `sk3`. This screen has no picture for `read_image`.
- Draw on your layer with `stroke.add` and always give `layer: "ai"`. Points are px from the top left of the block. A block is 704 px wide in an 800 px note, where x 0 is 48 px from the left edge of the page, and 368 px wide in a 400 px note, where x 0 is 16 px from it. So points made for one width do not fit the other. Several drawings fit in one step. Remove them with `stroke.remove`, attach a lost one to another block with `stroke.attach`, and clear your layer with `stroke.clear`.
- Use `mark.add` with `kind: "ink"` for a numbered correction the person can accept or dismiss. Use `stroke.add` for free drawing that is not a correction.
- The person's layer (`layer: "me"`) is the person's. Read it, but do not add to it, change it or remove it.
- When `block.remove` removes a block with drawings, they are kept as lost and not drawn.
- `export_data` sends one table of the note (scope records: the table id) to another screen.

## Problems

| Problem | What to do |
| --- | --- |
| A formula shows in red | KaTeX cannot draw it. The error is shown; select the formula and ask the AI to fix it |
| A picture shows only its description | The file is not a picture of this work. Ask the AI to add it with `add_file` |
| A card says the correction lost its place | The marked text changed. Dismiss it, or ask the AI for a new correction |
| [Drawing layers] says some drawings lost their block | Their block was removed. Delete yours from that menu, or ask the AI to attach its own to another block |
| The pen is not in the bar | The screen is shown for another work, or AIC is too old to let a screen send your changes |
| [Save] says files cannot be saved | Saving needs a recent AIC, and the screen open for your work (not a screen shown for another work) |
| The AI says the width cannot change | The note has blocks already. Ask the AI to make a new Note screen with the other width and write the note there |
| Your finger does not draw | A stylus touched the note, so only the stylus draws. Press [Done] and then [Pen] to draw with a finger |
| The PNG is not made | The note is too long for one picture. Save it as an HTML page |
