# SVG Image manual

This is the detailed manual that you and the AI both read. You open it with the [설명서] (Manual) button in the plugin window on the AIC screen, and the AI reads it with `read_plugin_manual`. A summary is in `list_plugins`. The short guide the AI follows while it works is in `describe_document` for the work that holds this screen.

## What this screen is for

You and the AI look at one small SVG picture together and edit it, such as an icon or a 2D sprite. You point at the place to change by clicking or dragging on the picture while you talk. The AI reads the picture as text, finds out what is where, and then edits it. You save the result as an SVG file.

This screen fits the following work.

- Changing just one part of an existing picture. For example, "make only this window light green", "make the flame about twice as long".
- Finding out what an unnamed picture is made of and naming each object.
- Changing an overall shape. For example, "make the cat's head bigger compared to its body".
- Drawing by adding shapes to an empty picture or to an empty place you point at.

Photos and pictures made of pixels (PNG, JPG) are not handled. The first version also cannot load an SVG file from outside. You start from one of two built-in samples or an empty picture.

## What a picture is made of

| Word | Meaning |
| --- | --- |
| Picture | Each work has one picture. Its size is set when you start and does not change. Width and height are whole numbers from 1 to 4096 |
| Part | One shape that makes up the picture. There are six kinds: rectangle (rect), circle (circle), ellipse (ellipse), line (line), polygon (polygon) and path (path). Each part has an id such as `pt8`, and the id does not change when you rename or move the part |
| Group | A part that holds several parts. You group the parts of one object and give the group a name. A group can hold other groups, and when you move or scale a group, the parts inside change with it |
| node | A name kept on a place that is not a part. It points at one area, point or piece, and has an id such as `nd1`. There are two kinds: a **label** put on a place you recognized, and a **target shape** set first when a change takes several rounds. nodes are not included in the saved SVG file |
| Piece | The unit the AI reads the picture in. The whole picture is `q`. Split into four, the top left is `q.1`, the top right `q.2`, the bottom left `q.3` and the bottom right `q.4`. When a piece is split into four again, the ids are joined with dots, as in `q.2.3`. Pieces are not stored. They are computed from the picture size, and they are split as long as a side stays 8 or more. A 64×64 picture has levels up to 3, and a 512×512 picture up to 6 |

All positions are in picture units. x grows to the right and y grows downward. Rotation is in degrees, clockwise.

## Getting started

1. Ask the AI to make a new work with this plugin. The AI passes `plugin: "aic.svg"` to `create_document`.
2. If there is no picture yet, the screen shows a start screen. Choose one of the two built-in samples or an empty picture. You can click [Start with this sample] or [Start with an empty picture] on the screen, or tell the AI in words. The AI asks you first what to start with.
3. Once the picture exists, the AI reads it. You look at the picture on the screen, point and talk.

| Starting picture | Contents |
| --- | --- |
| Rocket icon (`icon`) | 64×64. Its 13 parts have names, and the flame and the sparkles are groups. Good for a light first try of operations and pointing |
| Yard with a cat (`scene`) | 512×512. A cat, a tree, a house, the sun, clouds and the ground are drawn with 52 parts, with no names and no groups. Good for trying how the AI reads a picture, names things and groups them |
| Empty picture | You set the width and height. Icons are usually 24, 32 or 64 |

## A look around the screen

So that the picture can use most of the screen, things you do not need all the time are hidden and open when you need them. At first you see only a thin row of icons at the top and the picture. Hold the mouse over an icon to see its name and what it does.

The screen follows the language you chose for the AIC screen. It shows Korean when AIC is in Korean and English otherwise. This manual uses the English names. Text that comes from the logic (results of an operation, reasons a change was refused, sample titles) and the names of parts and nodes stay as they are written.

**Top row**

From the left, in order:

- **Four tools**: the arrow is [Select], the target is [Point], the four-way arrow is [Move parts], and the hand is [Pan]. The chosen tool is filled with color.
- **Mark pen**: the pen icon right after the tools. It draws marks over the picture to show the AI what you mean (see "Drawing marks for the AI" below). It is only there on a screen that can send to the AI.
- **Fill and stroke**: choose the fill color and the stroke color of the selected shape. They are turned off for a group, because a group has no color.
- **Zoom**: [−] (Zoom out) and [+] (Zoom in) make the view smaller and larger, and the four-corner icon next to them ([Fit to screen]) fits the whole picture in the panel. The mouse wheel also zooms in and out.
- **Picture size**: the current picture size is always shown, as in "64×64". Hold the mouse over it to see the number of parts and nodes.

At the right end there are four more.

- **Eye icon ([View] menu)**: click it to see Piece grid and Show nodes. When you turn on the piece grid, the borders of the pieces the AI reads appear over the picture. Choose the level with the slider next to it. When the cells are big enough, the piece ids are shown too. When the AI says "I read q.3.2", you can see where that is. When you turn on Show nodes, labels appear over the picture as solid lines and target shapes as dashed lines.
- **Download icon ([Save] menu)**: click it to see [Save as SVG file] and [Save as PNG]. For PNG, choose the size in the box next to it, then click. Empty places are transparent.
- **Question mark ([Tool help])**: when it is on, what the current tool does and how to move the view appear under the picture. Click it again to hide them.
- **Panel icon ([Parts and info])**: opens and closes the right panel.

A menu closes when you click elsewhere or press Esc. On a view-only screen, this row shows "View only".

**Picture**

Transparent places show as a checkerboard. The piece grid, the nodes and the outline of the selection are drawn on a layer separate from the picture, so they are not in the saved file. A selected part shows its outline and name over the picture.

**Send box**

It appears at the top of the picture, just under the top bar, when you select something, and disappears when you clear the selection. This is where you send your selection, and what you want to say about it, to the AI. Even if you only select, the AI reads your current selection when you say "this" in the chat. But **selecting alone does not notify the AI and is not recorded.** To tell an AI that is watching the screen right away, or to leave words with your selection, click [Send to AI] here.

- The first line of the box shows what you selected.
- You may leave the words empty. If you send without words and then talk in the chat, the AI reads the same selection.
- Pressing Enter in the words box also sends.
- After sending, the id of the sent selection is shown, as in "Sent to AI (selection sel3)".
- [×] at the right end clears the selection.
- When you fit the picture to the screen, the top area where this box appears is left empty, so the box does not cover the picture. If you zoom in and the selection sits near the top, the box appears at the bottom.
- While you drag parts to move them, or drag to select an area, the box is hidden so it does not cover the picture. It comes back when you let go.
- Notices appear at the bottom of the screen, so they do not cover this box.
- This box does not appear on a view-only screen.

**Right panel**

It starts hidden. Click the panel icon ([Parts and info]) at the right end of the top row to open it, and click it again to close it. Selecting something in the picture does not open it by itself. When you reload the screen, it comes back closed.

- **Picture**: the sample you started from, the size, the piece levels, the number of parts and nodes, and the reason for starting.
- **Selection**: for the selected part, area or point, its id, name, kind, area, the piece that holds it whole, its colors and its placement.
- **Name and keep**: rename the selected part, or keep the selected area or point as a label.
- **Color**: change the fill color and the stroke color by typing `#rrggbb`. To remove a color, type `none`.
- **Parts**: a list where groups fold and unfold. What is drawn on top comes first. Click an item to select that part.
- **Nodes**: click a node to show its place, and delete it with [Delete].

**Keyboard**

In the picture panel, Esc clears the selection, `+` and `-` zoom in and out, and `0` fits the picture to the screen. Hold Space and drag to move the view with any tool. While the mark pen is on, Esc first drops the line being drawn and then turns the pen off, and Enter ends a line of clicks.

## What the screen does

| Feature | What you do | What the AI does |
| --- | --- | --- |
| Start a picture | Choose a sample or an empty picture on the start screen | Asks you, then starts with `canvas.start`. Always writes the reason (`reason`) |
| Read the picture | Look at it on the screen. Turn on the piece grid to see the units the AI reads | Reads with `read_concept`. Without a scope it gets the overview and the root piece. With a piece id, part id or node id in `scope`, it reads only that |
| Point at a part | Click a part with [Select], then click [Send to AI] in the send box over the picture. You may write words or leave them empty | Reads the part you pointed at, the groups around it and your words with `read_selection` |
| Point at several parts | Click one with [Select], then hold Shift and click other parts. This also works in the parts list | Reads all the parts you pointed at together with `read_selection`. All of them are the target |
| Point at an area | Drag a rectangle from an empty place with [Select] | Reads the area and the shapes that touch it with `read_selection` |
| Point at a point | Click a place with [Point] | Reads the point and the parts drawn over each other there, from the top, with `read_selection` |
| Draw marks for the AI | Draw with the mark pen, then send with or without a selection | Reads the marks (number, color, points, the parts under them) with `read_selection` and acts with its usual operations. Marks are never part of the picture |
| Add a part | You do not draw on the screen. Point at where to draw and tell the AI | Adds a shape with `part.add` |
| Change color | Select a part and change it in the color box. If you selected several, the selected shapes change together | `fill`, `stroke`, `strokeWidth`, `opacity` of `part.set` |
| Change shape | Tell the AI | Gives only the shape values to change with `part.set`. It cannot change the kind of shape |
| Move | Drag the selected part or group with [Move parts]. If you selected several, they move together | `move` of `part.place` |
| Rotate and scale | Tell the AI | `rotate`, `scale`, `pivot` of `part.place` |
| Name | Select a part and click [Name and keep] | `name` of `part.set` |
| Group and ungroup | Tell the AI | `part.group` and `part.ungroup` |
| Change the drawing order | Tell the AI | `above`, `below`, `parent` of `part.order` |
| Delete a part | Tell the AI | `part.remove`, after checking with you |
| Keep a label | Select an area or point and click [Name and keep] | `node.add` with `use: "label"` |
| Keep a target shape | See it on the screen as a dashed line | `node.add` with `use: "goal"`, and `node.remove` when done |
| Save as SVG file | Click [Save as SVG file] in the [Save] menu of the top row | You save it. The logic makes the file without going through the AI |
| Save as PNG file | Choose a size in the [Save] menu of the top row and click [Save as PNG] | You save it. The core draws the same SVG and makes a PNG |
| Check as an image | Look at it on the screen | Gets the current picture as an image with `read_image` |

## How the AI reads the picture

The AI cannot see the picture with eyes. It reads it as text. So it splits the picture into pieces and reads from the top down.

1. **First it reads without a scope.** It gets the overview (size, number of parts, top-level groups, nodes) and the root piece `q`.
2. **One piece holds three things.** The list of parts that touch the piece, a letter map, and a summary of the four pieces below it.
3. **It reads down only into the pieces the work needs.** It puts a piece id in `scope`. It does not need to read the whole picture.
4. **It can also read just one part or one node.** It puts `pt57` or `nd1` in `scope`. Given a group, all the parts inside are listed. Given a node, it reads that area like a piece.

In one piece, up to 80 parts are shown in detail, largest first. The rest are gathered by matching shape and color, with only a note on which lower piece they are in. A part already shown in detail in a piece above is written briefly in lower pieces and does not count toward the 80. In a picture with no more than 80 parts, every part is shown in the root piece.

A **letter map** splits a piece into 16 columns and 16 rows, and writes in each cell the letter of the part drawn on top there. The letters are the `[a]`, `[f]` in the parts list. The same part keeps the same letter in lower pieces. `.` is an empty place and `+` is a part not shown in detail. Below is part of the text from reading the root piece of the rocket icon. `f` is the body, `a` and `b` are the wings, and `d` and `e` are the flame.

```
................
.......ff.......
..l...ffff......
..mm..ffff......
......fggf......
.....fgihgf.....
.....fghhgf.....
.....ffggff.....
.....ffffff.....
....affjjffb....
....affjjffb....
...aaffjjffbb...
...a..deed..b...
.......dd.......
................
................
```

The letter map is for things that are hard to tell from numbers alone. It shows what covers what, whether there is a gap between two parts, and whether one part sticks out past another. The lower the piece, the smaller each cell, so the more detail you get.

What is hard to tell from text, the AI looks at as an image. Calling `read_image` returns the current picture as a PNG image. After a change, the AI uses it to check that overlaps and proportions came out as meant, and what the whole thing looks like. `size` is the number of pixels on the longest side (16 to 1024, 512 if left out). For an icon, the AI gets a small one such as 32 to see whether it is still recognizable when small. An image uses input in proportion to its size, so the AI gets one only when needed and at the size needed. A change you just made that is not yet in the shared history is not drawn, and the response text names its revision.

When the picture is large, small parts blur in the whole picture. Then the AI gives `view` to `read_image` to see just one portion. That portion comes as an image of `size`, so the smaller the portion, the larger it looks.

So the AI reads the content as text and checks the look as a picture:

- **Text first.** Part ids, exact positions and colors are only in the text, so the AI reads it with `read_concept` before it edits. It does not edit from the picture alone.
- **The picture after the shape changes.** The AI gets the picture after it adds, removes, moves, resizes or reshapes parts, and when you ask how it looks. After changing only names, nodes or a color, it does not need the picture, unless a color may make things hard to tell apart.
- **Small parts with `view`, not a bigger size.** The AI sees the whole picture at the default size. While it edits in several rounds, it looks only at the piece it changed and sees the whole picture once at the end.
- If you ask first how the picture looks, the AI gets the picture first, then reads the text of the place to change.

| What it shows | What to write in `view` | Notes |
| --- | --- | --- |
| One piece | `{ "piece": "q.2.3" }` | The piece id exactly as read in the text. `q` is the whole picture |
| A rectangular area | `{ "region": { "x": 16, "y": 16, "w": 32, "h": 32 } }` | In picture units, and it must overlap the picture |
| Where a part or group is | `{ "part": "pt3" }` | Also shows a margin around it of 10% of the longest side |
| That part alone | `{ "part": "pt3", "alone": true }` | Draws it without the parts covering it and the parts around it. Use it when other parts hide its shape |
| Where a node points | `{ "node": "nd1" }` | The picture of the place a label or target shape points at. The node itself is not drawn |

If you also give `margin`, that much more of the space around is shown (in picture units). What is shown stays inside the picture. The response text says "보기 {…}(전체가 아니라 이 보기의 그림이다)" (view {…}, this is the picture of this view, not the whole picture).

A wrong value is rejected, and the whole picture does not come instead. That covers a part that does not exist, an area outside the picture, and a combination that cannot be used together. The reject says what was wrong and how to write it. This is because if the AI asks for a portion and gets the whole picture, it would think it saw the portion.

## Pointing and talking

When the place to change is hard to describe in words, point at it on the screen.

1. Click a part with [Select]. At first the outermost group around the part is selected. **Clicking the same place again goes one level inside.** "Outside to inside" in the side panel shows which level you are at. You can also select by clicking in the parts list.
2. To point at several together, **hold Shift** and click other parts (Ctrl, or Command on a Mac, works the same). The clicked part is added to the selection, and clicking a part that is already selected removes it. The parts list adds and removes the same way. You can also remove one by clicking its name under "Parts selected together" in the side panel.
3. Dragging from an empty place selects an area, and clicking with [Point] selects a point.
4. Write what you want to say in the send box over the picture. You may leave it empty. If you point at something only as an example to compare with, say so in your words, such as "make the cat like this one". The screen has no menu for this; the AI goes by your words.
5. Click [Send to AI] or press Enter in the words box. Then tell the AI in the chat. If the AI is watching the screen with `aic watch`, it knows without being told.

The AI also reads what you selected but did not send. When you say "this" or "the selected one" in the chat, the AI calls `read_selection`, and the response marks it as currently selected on the screen and not sent. It differs from a sent selection in three ways. The AI is not notified, so an AI waiting with `aic watch` does not wake up. It is not recorded and has no selection id, so for an operation done because of it, the AI leaves `selection` empty and writes your words in `human_words`. Only the latest selection exists, so when you select something else or clear it with Esc, the earlier one is gone.

The AI reads with `read_selection`. The response has your words, the current values of the parts you pointed at, the groups around them, the piece that holds them whole, and the nodes that overlap them. This description is based on the current picture you see, so it includes what you just moved or made. For an operation done because of that selection, the AI puts the selection id in `selection` of `apply_operation`, and does not write the words you wrote on the screen again in `human_words`.

When you say "only this", the AI sends the operation only to the part you pointed at. If it is unclear whether you mean the whole group, it asks. When several parts touch an area, it decides which to change from your words or asks you.

Parts you pointed at together by adding them one by one with Shift are different from an area. They are not parts that just touch the area. You picked them, so the AI treats all of them as the target. The response has the current values for each part, and the area and the piece that hold all of them. If you pointed at a group, the operation goes to that group, not to the parts inside.

Two rules apply when you select together.

- Shift-clicking in the picture adds the outermost group. But if you have already selected a part inside the same group, the clicked part is added instead of the group. To add an inner part directly, click it in the parts list.
- A group and a part inside it are not selected together. Adding a group removes the selected parts inside it, and adding an inner part removes the selected group.

## Drawing marks for the AI

Sometimes it is faster to draw than to explain, for example "make this curve follow my line" or "remove what is inside this circle". The **mark pen** is for that. A mark is your explanation to the AI. **It is not part of the picture**: it is never an operation, it is not in the work or its history, and it is not in the saved SVG or PNG or in what the AI gets with `read_image`.

1. Click the mark pen in the top row. The icon shows pressed, and a small window opens with 30 colors, a width slider with a preview line, [Pen], [Lines] and [Clear marks]. While the pen is on, selecting and moving parts stop, and the send box waits.
2. **[Pen]**: hold the button and drag. **[Lines]**: click point by point. Double-click or Enter ends the line, Esc drops the line you are drawing, a click on the first point closes the shape, and Shift keeps the next point at 45 degree steps. Backspace takes back the last point.
3. Each mark gets a number, so you can say "mark 1" or "the red line". The small window folds away when you start drawing, so it does not cover the picture; click the mark pen to open it again.
4. Press Esc (or click the mark pen while its window is open) to stop drawing. The marks stay on the picture.
5. The send box now names the marks, for example "2 marks: 1 red, 2 blue". Write what you want and click [Send to AI]. If you also selected something, the marks go with that selection. If you selected nothing, the marks go alone.

The marks stay until you click [Clear marks] in the small window or [×] in the send box (when nothing is selected). They stay in place when you zoom or move the view, because they are kept in picture units. They are cleared when another picture starts or the picture size changes. The color, width and mode you chose come back the next time you open this screen in the same browser.

What the AI gets for each mark: its number, color (as `#rrggbb` and a plain name such as "red"), whether it is a freehand line or straight lines and whether it is closed, its width, its points and bounding rectangle in picture units, and the shapes drawn on top under it and the nodes it touches. The AI acts with the operations it already has, for example `part.set` on the parts under a mark, or a new shape that follows the points of a mark. Up to 20 marks, 200 points in one mark and 1,500 points in all marks; past that the screen tells you and does not add the mark.

## Naming

Names make the same words point to the same thing in later conversations. When you say "cat head", you and the AI think of the same part.

- **For one part**, give the part a name. Do not make a separate node.
- **For several parts that make up one object**, group them and name the group. The parts to group must be in the same place (inside the same group, or at the top level). The group goes where the topmost of those parts was in the drawing order.
- **For a place that is not a part** (an empty place, or a place across several objects), keep a label node. For example, "flower bed" or "empty top left".

When the AI first gets an unnamed picture, it reads the root piece to recognize the objects, then groups and names each object. When it is unclear which object a part belongs to, it does not guess. It asks you. You see those names on the screen and fix wrong ones right away.

## Changing an overall shape and target shapes

A change like "make the head bigger" changes the shape that several parts make together, not the value of one part. The AI does it like this.

1. **It reads at the level where the shape fits in one piece.** If the head crosses the middle of the picture, that is the root piece `q`.
2. **It first decides what the shape should become.** It sets in numbers how far it grows, what it must not touch, and what must stay as it is.
3. **If the change will take several rounds of editing and reading again, it keeps a target shape node.** It gives `node.add` with `use: "goal"` an area and a note (`note`). You see it on the screen as a dashed line and know what the AI is trying to do. The AI compares against it after every change. For a change that takes one or two operations, it does not need to keep one.
4. **It changes parts.** What it changes is always parts. Pieces are computed from parts, so when parts change, the text read from the pieces changes to match.
5. **It reads the same piece again to check the overall shape.** Then it goes down to a lower piece to fix the details, and reads the upper piece again. It goes up and down like this.
6. **When done, it deletes the target shape node.**

In the sample "Yard with a cat", the AI kept the place the head would grow into as a target shape, grouped the 17 head parts and scaled them by 1.25, then read the root piece again to check that the head's area matched the target. Then, in the letter map of the lower piece `q.3.2.2` that holds the neck, it saw that the bigger head stuck out beside the collar, and widened the collar.

## Moving, rotating and scaling

Parts and groups have a placement. `part.place` sets the move (`move`), the rotation (`rotate`), the scale (`scale`) and the anchor point (`pivot`).

- **Values are set, not added.** Sending `scale: 1.2` twice is still 1.2 times. Only the fields you give change.
- **The anchor point is the point that does not move when rotating or scaling.** If it is not given, it is set to the center of the part's area on the first rotate or scale and written down, and it does not move after that. To keep the top end of the flame where it is and stretch only downward, give the top end as the anchor point. For example, `{ "part": "pt3", "scale": [1, 2], "pivot": [32, 46] }`.
- **The scale is one number or `[horizontal, vertical]`.** A negative number flips.
- **To change a whole group, send the operation to the group.** Do not edit the parts inside one by one.
- Scaling up also makes the stroke width larger.
- Changing the drawing order or the containing group with `part.order`, or ungrouping with `part.ungroup`, keeps the visible position the same. The group's placement is carried over to the parts inside.

When you drag with [Move parts], the part moves by as much as you dragged in the picture. Parts inside a rotated or scaled group also move by as much as you dragged. If several are selected and you drag one of them, all the selected parts move the same distance. This is saved as one operation, so they also undo together.

## Working together, step by step

1. You say what you want to do. The AI asks what to start with and starts the picture.
2. The AI reads the picture and briefly says what it recognized. If the picture is unnamed, it names each object.
3. You look at the names on the screen, and point at or describe what to change. You can also change colors, names and positions directly on the screen.
4. Before an operation, the AI reads what changed. Changes you made on the screen are merged when the AI sends its request based on the state after them.
5. After a change, the AI reads the same place again to check that it came out as meant, and briefly says what it understood and how it changed it.
6. When done, you click [Save as SVG file] or [Save as PNG] in the [Save] menu of the top row.

**What the AI asks you first**

- What to start with (a sample, or the size of an empty picture).
- When it is unclear which object a part belongs to.
- When several parts touch an area and your words do not say which one to change.
- When deleting a part or a group. Deleting a group also deletes the parts inside.

## The AI's operations

The input structure and examples of the operations are in `describe_document`. Here is only what each one does.

| Operation | What it does |
| --- | --- |
| `canvas.start` | Starts with a built-in sample (`sample`) or an empty picture (`width`, `height`). There is one picture and its size does not change |
| `part.add` | Adds one shape part. `parent` sets the group to put it in, and `above` or `below` sets the drawing order. If they are left out, it is drawn on top of the top level |
| `part.set` | Changes only the fields given: name, shape values, colors, stroke width, opacity. For a group, only the name and opacity change |
| `part.place` | Sets the placement (move, rotate, scale, anchor point) |
| `part.group` | Puts several parts that are in the same place into a new group and names it |
| `part.ungroup` | Ungroups a group and leaves the parts inside at the same visible position |
| `part.order` | Changes the drawing order or the containing group |
| `part.remove` | Deletes a part. If it is a group, the parts inside are deleted too |
| `node.add` | Keeps a name on one area (`region`), point (`point`) or piece (`piece`). `use` is `label` or `goal` |
| `node.set` | Changes a node's name, use, the place it points at, and its note |
| `node.remove` | Deletes a node |

A part made in a request gets a temporary name with `"as": "$name"`, and later operations in the same request refer to it as `$name`. For example, you can add a star and right away group it with another star.

```json
[
  { "op": "part.add", "as": "$smallStar", "input": { "shape": "polygon", "points": [[11, 22], [11.73, 23.99], [13.85, 24.07], [12.19, 25.39], [12.76, 27.43], [11, 26.25], [9.24, 27.43], [9.81, 25.39], [8.15, 24.07], [10.27, 23.99]], "fill": "#fbc02d", "name": "small star" } },
  { "op": "part.group", "input": { "parts": ["pt14", "$smallStar"], "name": "stars" } }
]
```

## Value rules and limits

- **Colors** use only `#rgb`, `#rrggbb`, `#rrggbbaa` and `none`. Color names (`red`) and `rgb()` are not accepted.
- **A path's `d`** uses only `M L H V C S Q T Z` and their lowercase forms. Write an arc `A` with `C` or `Q`. Up to 4,000 characters.
- **A polygon** has up to 200 corners.
- **A line (line)** has no fill and must have a stroke color.
- **Parts**: up to 2,000.
- **Names**: up to 100 characters. **Notes** and **the reason for starting**: up to 1,000 characters.
- Text, embedded images, gradients and masks are not in the first version.

## Save as SVG file

Open the download icon ([Save] menu) in the top row and click [Save as SVG file] to save the current picture as one SVG file. It has the same content as the picture on the screen, without the piece grid, the nodes or the outline of the selection. The file name is the sample id (`icon.svg`) if you started from a sample, or `drawing.svg` for an empty picture. The saved file is also kept in the core, and you can download it again from the "저장한 파일" (Saved files) list on the screen.

To use the picture where SVG is not accepted (app icons, sites where you upload a profile picture), click [Save as PNG] in the same menu. Choose the size in the box next to it. "64×64 (original size)", "2×", "4×" and "8×" are multiples of the picture size, and "long side 256", "long side 512" and "long side 1024" set the longest side to that many pixels. For a small icon, "long side 512" is chosen at first. Multiples whose longest side would go over 4096 are not listed. The file name gets the pixel size (`icon-512x512.png`), and places not painted in the picture are transparent. This button appears only when the core can make a PNG.

## Common problems

- **The AI reads that there is no picture yet, but the screen shows a picture.** You just started a picture on the screen, and that change is not in the AI's state yet. The AI does not start a new one. It merges your change with an `apply_operation` that has no operations, then reads again.
- **The position of a part you just moved differs from the value the AI read.** The reason is the same. A change marked "아직 공통에 들지 않음" (not yet in the shared history) in `read_changes` is merged when the AI sends its next request based on the revision in that response. The description from `read_selection` is always the current picture you see.
- **Scaling made it grow in the wrong direction.** No anchor point was given, so the center of the area became the anchor point. Give the point that must stay in place as `pivot`. To set an anchor point that is already set back to the center, give `pivot: null`.
- **Sending `scale` once more does not make it bigger.** Placement values are set, not added. To make something that is now 1.2 bigger, give a larger value such as 1.4.
- **Clicking a part selects a group.** Click the same place again to go one level inside. You can also click it directly in the parts list.
- **Grouping is rejected.** The parts to group are not in the same place. Move parts inside another group to the same place first with `parent` of `part.order`, then group them.
- **The color box is turned off when you try to change a color.** You selected a group. A group has no color. Select a shape inside it.
- **After you selected several, the boxes for the name and colors disappeared.** Each part has its own name, so you name a part only when one is selected. For color, choose it in the color box of the top row, and the selected shapes change together.
- **Shift-clicking removed something you had selected.** You clicked an already selected part again, or you added the group around a selected part, or a part inside a selected group. A group and a part inside it are not selected together.
- **You want to select a part hidden behind others.** Click with [Point], and the parts overlapping there are listed from the top. You can also select it in the parts list.
- **[Save as SVG file] is turned off.** The core is an old version that does not accept saving SVG. The reason is written under the button.
- **In a large picture with more than 80 parts, the AI cannot find a part.** The root piece shows only the 80 largest parts in detail. The line about parts not shown in detail tells which lower piece holds what. The AI goes down to that piece and reads it.

## Samples

The two samples below are records of real work done on this screen. You read them through the [설명서] (Manual) button of the plugin window, and the AI reads them through `sample` of `read_plugin_manual`. The text from reading the picture is not recorded, so which pieces the AI read is written in "Changing an overall shape and target shapes" in this manual.

| Sample | What it shows |
| --- | --- |
| Editing the rocket icon (`rocket-icon`) | Starting from a sample you choose on the screen, stretching a group in one direction by giving an anchor point, changing the color of only the one part you pointed at, drawing a star in an empty place you dragged over, the AI reading what you moved on the screen and continuing from it, and grouping a new part right away with `$name` |
| Yard with a cat (`yard-cat`) | Reading an unnamed picture and grouping and naming each object, you fixing names and keeping a label on the screen, keeping a target shape, making the head bigger, fitting the collar and deleting the target shape, drawing flowers where a label points, and you selecting one flower inside a group and scaling only that one |
