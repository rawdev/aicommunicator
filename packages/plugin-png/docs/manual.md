# PNG Image manual

This is the detailed manual that you and the AI read together. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`. The short instructions the AI follows while it works are in `describe_document` of a work that has this screen.

## What this screen does

You and the AI look at one picture, such as a photo or a drawing, and edit it together. You select the part to change in fine detail and lift it off as a **piece**. Then you move, scale, rotate, recolor or erase each piece. Once a piece is lifted and named, you can click to select it on its own, and the AI refers to it by its id too. You save the result as a PNG file.

This screen fits jobs like these.

- Change the colors of only one part of a picture. For example: "Make only this envelope green", "Make the background a little darker".
- Lift one object off and move, scale or rotate it. For example: "Tilt the leaf a little more".
- Erase parts you do not need to transparency, or crop the picture to keep only what you need.
- Add other pictures (PNG, JPEG, GIF or WebP) as pieces and gather them into one picture.

Some things are not on this screen. There is no brush drawing, no adding text, no effects such as blur, and no filling in the empty area left after lifting. It accepts PNG, JPEG, GIF and WebP files, and you save the result as PNG. To draw or edit an icon made of shapes, the SVG Image plugin fits better.

## What a picture is made of

| Term | Meaning |
| --- | --- |
| Canvas | There is one per work. Its id looks like `cv1`. If you start from an image file, the canvas has that picture's size, and cropping changes it. Width and height are integers from 1 to 4096 |
| Image file | One picture file that you added (PNG, JPEG or GIF). Its id looks like `im1`. The core keeps the file itself as a file of the work (`file-3`). After it is added, its pixels do not change |
| Piece | Something that shows part of an image file. Its id looks like `pc1`. When you add a picture, a first piece that shows the whole picture is made, and each lift makes a new piece. Pieces are drawn from bottom to top, overlapping |
| Region | A place on the canvas that you named and kept. Its id looks like `rg1`. The picture does not change. It lets you and the AI refer to the same place in later conversations too |
| Section | A rectangle made by splitting the canvas into four, again and again. The whole canvas is `q`, and deeper sections are written like `q.2.3`. The AI uses them to look at one part of a large picture up close and to say where something is (see the "Sections" chapter below) |

All positions are canvas pixels. x grows to the right and y grows downward, and (0, 0) is the top left of the canvas. Rotation is in degrees, clockwise.

**Once you know what a piece is, this screen gets easy.** The original pixels stay exactly as they were added. Each piece only records which part of the image file is visible, which parts are erased, where and how it is placed, and how its colors are adjusted. A lifted piece also points to the same image file, and only its visible part is different. So no edit damages the picture, and you can restore erased areas too. The core keeps every change, and the AI can undo a change when you ask it to. There is no undo button or Ctrl+Z on the screen yet.

**If you added the wrong picture.** Select the piece and press Delete, or press the delete button that appears in the top bar while pieces are selected. The right panel and the piece list have delete buttons too. If the wrong picture was the first one and made the canvas, press [Start over] in the top bar, then [Yes, start over]. This removes the canvas, all pieces and all regions, and the box for adding a picture appears again.

## Getting started

When there is no picture, a large box appears in the middle. There are four ways to add a picture, and you do all of them yourself.

1. **Choose a file**: Click the box or press [Choose file], then choose a picture file (PNG, JPEG, GIF or WebP).
2. **Drag and drop**: Drag a picture file from your file explorer and drop it on the box.
3. **Paste**: Copy a picture first, then press Ctrl+V on the screen.
4. **Sample**: Press [Start with sample] to start with the built-in sample "Apple". It is a 64×64 picture of one apple on a transparent background. The body, highlight, stem and leaf are each one flat color, so it suits a quick try of lifting and adjusting colors.

PNG, JPEG and GIF files are kept as they are. A WebP file is turned into PNG when you add it, because the core cannot draw WebP. The screen tells you when it did this.

Adding a picture needs AIC 0.3.11 or later. With an older AIC, the screen asks you to update AIC first.

**Where the picture is kept.** The core keeps each picture file you add as a file of this work, byte for byte. The work's records only point to it by an id such as `file-3`. A file over 10MB is a large file: the core keeps its original outside the change history, and the screen edits with a smaller copy (longest side 1024 pixels). On such a picture, selecting by similar colors and clicking a piece work at the precision of that smaller copy, and the top bar shows "Reduced picture". When you save as PNG, the core draws the original, not the smaller copy (AIC 0.3.12 or later).

**Works with pictures kept the old way.** Works made before version 0.2.0 kept pictures inside the records as text (base64). They still open and edit as before, but the text makes the work larger. When a work has such pictures, the top bar shows [Store as files]. Press it to store them as work files. The picture does not change. Since version 0.3.0, new pictures always go in as work files, and a picture sent as base64 text is refused.

**Pictures drawn somewhere else.** A picture you made in another program, or one an image generation model made, goes in the same way: save it as a file and add it with one of the ways above. If the AI made or has a picture file on this computer (for example from an image generation tool it uses), it gives the core the file's path with `add_file`, and the core puts the file into the work. The AI never reads the bytes and only gets the file id, which it then adds as a piece. Your screen tells you when a file came in this way. The core accepts only PNG, JPEG, GIF and WebP this way. A WebP added this way cannot be drawn, so for WebP the AI asks you to drop the file onto the screen instead. With an older core that has no `add_file`, the AI saves the file and asks you to drop it onto the screen.

A picture made in an app such as ChatGPT stays in your account there, and the AI cannot fetch it. Copy the picture there and paste it here with Ctrl+V.

The AI starts with a sample or an empty canvas only when you want that (`sample` of `canvas.start`, or `width` and `height`). If the AI started with an empty canvas, you add a picture as a piece with [Add picture].

After there is a picture, if you drop or paste a picture file onto the picture area, that picture goes on top as a new piece. [Add picture] in the top bar does the same.

## A tour of the screen

To give the picture most of the screen, things that do not always need to be visible are hidden, and you open them when you need them. Hover over an icon to see its name and what it does.

**Top bar**

From left to right, it has these.

- **Six tools**: [Select piece], [Rectangle], [Ellipse], [Freehand], [Similar colors], [Move view]. The chosen tool is filled with color.
- **Zoom**: The zoom level shows between [Zoom out] and [Zoom in], and [Fit to screen] next to them fits the whole canvas into the picture area.
- **[Mark pen]**: Right after the tools. Draws marks over the picture to show the AI what you mean (see "Marks: drawing to show the AI" below). It is only there on a screen that can send to the AI.
- **Canvas size**: Always visible, like "64×64". Hover over it to see the numbers of pieces, regions and image files.

On the right are these.

- **[Select] menu**: [Invert], [Deselect], [Grow], [Shrink], the pixels to grow or shrink, the similar colors tolerance, "Connected only (off: whole picture)", and "Show regions".
- **[Add picture]**: Adds another picture file as a new piece on top.
- **[Save] menu**: Choose the PNG size and press [Save PNG].
- **[Tool help]**: When it is on, what the current tool does and how to move the view appear below the picture.
- **[Pieces and info]**: Opens and closes the right panel.

A menu closes when you click somewhere else or press Esc. On a view-only screen, "View only" appears in this bar.

**Picture area**

The canvas is drawn on a checkerboard pattern, so transparent areas are visible. Use the mouse wheel to zoom in and out. To move the view, drag with the [Move view] tool, or with any tool, drag while holding the middle mouse button or Space. The selected area shows as a semi-transparent color with an outline. Selected pieces show as an outline around the area they take up, with a name label. When "Show regions" is on, named regions show as outlines.

**Panel that appears after you select**

When you select something, a panel appears at the top of the picture, right below the toolbar, and it disappears when you deselect. If the selection is near the top and the panel would cover it, the panel appears near the bottom instead. The first line says what you selected.

- **If you selected an area**: There are [Lift], [Copy], [Erase], [Crop] and [Adjust colors], and below them a message box, [Send to AI] and [×].
- **If you selected pieces or a point**: There are a message box, [Send to AI] and [×].
- The AI takes what you send as a place to change. If it is only an example to compare with, say so in the message, for example "use this as a reference".
- This panel does not appear on a view-only screen.

**Right panel**

It starts hidden, and you open it with [Pieces and info]. From top to bottom, it has these.

- **Picture**: The canvas size, what the picture started from, and the numbers of pieces, regions and image files.
- **Selection**: If you selected an area, it shows how you selected it, the bounding box, the number of pixels, the pieces visible there, and the main colors. Type a name and press [Name region] to keep the selected area as a region.
- **Piece values**: Shown when you select one piece. There are the name and [Rename], Move x and Move y, Horizontal scale and Vertical scale, Rotation (degrees, clockwise), the color controls Hue, Saturation, Brightness, Tint color, Tint and Opacity, and [Restore erased]. A number box is sent as soon as you change it. A slider shows a preview only on the screen while you drag it, and it is sent when you let go. Scale and rotation use the center of the area the piece takes up as their base.
- **Piece list**: What is drawn on top comes first. Click a name to select that piece. Each row has buttons to hide or show, move up, move down, and delete.
- **Region list**: [Select region] selects that region again, and the delete button deletes it.
- **Image files**: The file name, the size, and the number of pieces that use that file.

**Keyboard**

In the picture area, Esc deselects, `+` and `-` zoom in and out, and `0` fits the canvas to the screen. Drag while holding Space to move the view. While the mark pen is on, Esc first drops the line being drawn and then turns the pen off, and Enter ends a line of clicks.

## Selecting

You can select three kinds of things: an **area** of the picture, a **piece** that was already lifted, and a **point**.

| Tool | What it does |
| --- | --- |
| [Rectangle] | Drag to select a rectangle |
| [Ellipse] | Drag to select an ellipse |
| [Freehand] | Hold the button down and draw around something to select the inside |
| [Similar colors] | Selects colors similar to the spot you click |
| [Select piece] | Click a piece to select it, or drag to move it |
| [Move view] | Drag to move the view |

**Adding to and subtracting from the selection.** With [Rectangle], [Ellipse], [Freehand] and [Similar colors], hold Shift while selecting to add to the selected area, or hold Alt to subtract from it. You can mix several tools to add and subtract.

**Refining with the [Select] menu.** [Invert] swaps the selected and unselected areas. If nothing is selected, it selects the whole canvas. If you select only the background and invert, only the object is selected. [Grow] and [Shrink] move the edge of the selected area outward or inward by the number of pixels in the box next to them (1 to 200). [Deselect] clears the selection (the same as Esc).

**Selecting similar colors.** It selects from the pixels of the picture as it looks now, that is, the picture drawn from all pieces together. The tolerance is 0 to 255, and it starts at 32. The higher it is, the more different colors are selected together. When "Connected only" is on, it selects only pixels connected to the spot you clicked. When it is off, it selects all similar colors in the whole picture. You set both in the [Select] menu, and you see the current values when you hover over the [Similar colors] tool.

**Selecting a point.** With [Rectangle], [Ellipse] or [Freehand], click once without dragging. This selects the position and color of that point and the topmost piece visible there.

**Selecting pieces.** Click with [Select piece] to select the topmost piece that has a visible pixel where you clicked. Transparent areas do not take the click, and the piece visible below is selected instead. Hold Shift (or Ctrl, or Command on a Mac) and click to add or remove pieces. You can select up to 200 pieces together. When you drag selected pieces, they move together and are saved as one operation, so when the AI undoes it, they come back together. You can also click in the piece list of the right panel to select.

**Selecting a region again.** Press [Select region] in the region list of the right panel to select the kept shape again.

## Lifting into pieces and editing them

### Lift and copy

Select an area and press a button in the panel that appears. The button works on the topmost piece actually visible in the selected area.

- **[Lift]**: Makes the selected area a new piece and erases that part of the original piece (cut). When you move the new piece, the original place looks empty and transparent.
- **[Copy]**: Makes the selected area a new piece and leaves the original piece as it is (copy). When you move the new piece, the same picture stays in the original place.

The new piece goes right above the original piece, with the same placement and the same color adjustments. After lifting, the tool switches to [Select piece] and the new piece is selected, so you can drag it right away.

### Changing the colors of only one area

Color adjustments apply to a whole piece. So to change the colors of only one area, **copy** that area into a new piece and change the new piece's colors. [Adjust colors] in the panel does this in one step. It copies the selected area into a new piece, opens the right panel, and shows the color sliders of the new piece.

There is a reason to copy instead of cut. In a cut piece, semi-transparent pixels at the edge are not fully covered, so gaps can show through.

There are five color adjustments. Hue turns colors by degrees (-180 to 180, 0 means unchanged). Saturation is 0 to 2 (1 means unchanged, 0 means gray). Brightness is 0 to 2 (1 means unchanged). Tint lays one chosen color over the piece by an amount from 0 to 1. Opacity is 0 to 1.

### Erase and crop

- **[Erase]**: Erases the selected area to transparency in the topmost visible piece. [Restore erased] in the right panel restores all erased areas of that piece.
- **[Crop]**: Crops the canvas to the rectangle around the selected area. The positions of pieces and regions are shifted by the same amount, so the visible picture stays the same except for the part cut off. To extend the canvas outward, ask the AI (it gives `canvas.crop` a rectangle larger than the canvas).

### Move, scale, rotate, stacking order, hide, name

- **Move**: Drag with [Select piece], or type Move x and Move y in the right panel.
- **Scale and rotate**: Type Horizontal scale, Vertical scale and Rotation in the right panel. A negative scale flips the piece. To stretch it while one end stays in place, ask the AI to give a pivot (`pivot`).
- **Stacking order**: Press the move up and move down buttons in the piece list.
- **Hide**: Press the eye icon in the piece list. A hidden piece is not in the picture or in the saved file.
- **Name**: Select one piece, type the name in the right panel, and press [Rename].
- **Delete a piece**: Press the delete button in the piece list. If no other piece uses that image file, the image file is deleted too.

## Working with the AI

### How the AI knows what you selected

There are two ways.

1. **Just select, then talk in the chat.** When you say "this" or "the selected area", the AI reads the current selection with `read_selection`. But selecting alone does not notify an AI that is waiting.
2. **Press [Send to AI].** The selection and the text in the message box go to the AI, and an AI that is watching the screen and waiting knows right away. The message can be empty, and pressing Enter in the message box also sends it. After sending, the panel shows the selection id, like "Sent to the AI (selection sel3)".

If the host cannot receive selections that you have not sent, the panel shows "Not sent to the AI yet." Then the AI knows about the selection only after you send it.

**An area selected by pixels, such as with similar colors, must be sent so the AI can edit that exact shape.** An area selected with a single rectangle, ellipse or freehand shape goes to the AI as numbers, so the AI can copy it into an operation. An area selected with similar colors, or by adding and subtracting several times, is a pixel shape and cannot be turned into numbers. If you only select it, the AI knows only the bounding box, the number of pixels, the main colors and the visible pieces, and it can only edit roughly by the bounding box. When you press [Send to AI], the screen first saves that shape as an **automatic region** and sends its region id. The AI uses that region id to lift or erase that exact shape. Automatic regions appear in the right panel as "Sent area", and only five are kept. When you send a sixth, the oldest one is deleted. For an area you will use for a long time, ask the AI to give it a name. Once it has a name, it is no longer an automatic region.

### Marks: drawing to show the AI

Sometimes it is faster to draw than to explain, for example "remove this part" with a circle around it, or "make the edge follow this line". The **mark pen** is for that. A mark is your explanation to the AI. **It is not part of the picture**: it is never an operation, it is not in the work or its history, and it is not in the saved PNG or in what the AI gets with `read_image`.

1. Press [Mark pen] on the top bar. The button shows pressed, and a small window opens with 30 colors, a width slider with a preview line, [Pen], [Lines] and [Clear marks]. While the pen is on, selecting and moving pieces stop, and the message panel waits.
2. **[Pen]**: hold the button and drag. **[Lines]**: click point by point. Double-click or Enter ends the line, Esc drops the line you are drawing, a click on the first point closes the shape, and Shift keeps the next point at 45 degree steps. Backspace takes back the last point.
3. Each mark gets a number, so you can say "mark 1" or "the red line". The small window folds away when you start drawing, so it does not cover the picture; press [Mark pen] to open it again.
4. Press Esc (or [Mark pen] while its window is open) to stop drawing. The marks stay on the picture.
5. The message panel now names the marks, for example "2 marks: 1 red, 2 blue". Write what you want and press [Send to AI]. If you also selected something, the marks go with that selection. If you selected nothing, the marks go alone.

The marks stay until you press [Clear marks] in the small window or [×] in the message panel (when nothing is selected). They stay in place when you zoom or move the view, because they are kept in canvas pixels. They are cleared when the canvas changes size (crop) or a new picture starts. The color, width and mode you chose come back the next time you open this screen in the same browser.

What the AI gets for each mark: its number, color (as `#rrggbb` and a plain name such as "red"), whether it is a freehand line or straight lines and whether it is closed, its width, its points and bounding rectangle in canvas pixels, and the pieces seen under it and the regions it touches. The AI acts with the operations it already has, for example a `where` made from the bounding rectangle or from the points of a closed mark. Up to 20 marks, 200 points in one mark and 1,500 points in all marks; past that the screen tells you and does not add the mark.

### The order in which the AI works

1. **It looks at the picture with `read_image`.** The AI cannot read pixels as text, so this is its main way to know the picture. It gets the picture at 16 to 1024 pixels on the longest side, or 512 if it leaves the size out. A picture costs the AI input in proportion to its size, so when it first opens the work it gets the whole picture once at 512. For details, it gets only one section or one piece up close instead of the whole picture larger (see the "Sections" chapter below).
2. **It reads what you selected with `read_selection`.** This gives the position, size, main colors, the pieces and regions it overlaps, and the section that contains all of it.
3. **It reads ids with `read_concept`.** This gives the canvas size, the image files, the pieces (bottom to top) and the regions. The "area it takes up" of a piece is an estimate that includes transparent pixels, so it can be larger than what is actually visible.
4. **It lifts the object to edit into a piece, then edits that piece.** To move one object on its own or change its colors, it first lifts it with `piece.lift`.
5. **It looks at the result again with `read_image`.** After an edit that changes pixels, such as lifting, erasing, moving or changing colors, it looks at only the changed part, and when it finishes your request it looks at the whole picture once. After a change whose result is clear in advance, such as a new name, hiding a piece or saving a region, it does not get the picture again.

The shapes the AI can select by itself are rectangles, ellipses and polygons. For areas that must be selected exactly by color (fur, hair, objects with complex edges), the AI asks you to select them on the screen with [Similar colors] and press [Send to AI]. When the AI lifted something roughly, it checks the result with `read_image` after lifting.

The AI asks you first in these cases.

- What to start with when there is no picture. You add image files, and the AI starts with a sample or an empty canvas only when you want that.
- When it must edit an area that has to be selected exactly by color. It asks you to select the area on the screen and send it.
- When it must edit the exact shape of an area you selected by pixels but did not send. It asks you to press [Send to AI].

### Examples of what you can say

- "Lift the selected area and move it 20 pixels to the right."
- "Make just this piece a little brighter."
- "Change only the colors of the sent area toward blue." (after you select with [Similar colors] and send)
- "Erase what is inside mark 1." (after you circle it with the mark pen and send)
- "Erase the background to transparency. I will select the background with similar colors and send it."
- "Keep only the apple in the middle and crop away the edges."
- "Name this place 'left eye'."

### Examples of operations the AI sends

The examples below are operations that are accepted as they are when you send them in order from the top, on a picture started with the built-in sample "Apple" (64×64). The first piece is `pc1`, the leaf made in the first example is `pc2`, the body in the second example is `pc3`, and `rg1` in the third example is a region kept before that. A piece made new in one request gets a name with `"as": "$name"`, and later operations in the same request refer to it as `$name`.

Cut out the leaf and tilt it by 20 degrees.

```json
[
  { "op": "piece.lift", "as": "$leaf", "input": { "where": { "ellipse": [41, 15, 11, 7] }, "from": "pc1", "name": "leaf" } },
  { "op": "piece.place", "input": { "piece": "$leaf", "rotate": -20 } }
]
```

Copy the body into a new piece and turn only that piece's hue. The original piece stays as it is.

```json
[
  { "op": "piece.lift", "as": "$body", "input": { "where": { "ellipse": [32, 39, 24, 18] }, "from": "pc1", "cut": false, "name": "body" } },
  { "op": "piece.adjust", "input": { "piece": "$body", "hue": 100 } }
]
```

Copy region `rg1` in its exact shape (the same works for an automatic region you sent), and erase one area.

```json
[
  { "op": "piece.lift", "input": { "where": "rg1", "from": "pc1", "cut": false, "name": "stem" } },
  { "op": "piece.erase", "input": { "where": { "rect": [28, 6, 8, 6] }, "piece": "pc1" } }
]
```

Stretch one piece 1.5 times vertically only, with its top end as the pivot. Then change another piece's colors to gray and lay a little blue over it.

```json
[
  { "op": "piece.place", "input": { "piece": "pc2", "scale": [1, 1.5], "pivot": [41, 8] } },
  { "op": "piece.adjust", "input": { "piece": "pc3", "saturate": 0, "tint": { "color": "#3366cc", "amount": 0.4 } } }
]
```

The values of `piece.place` and `piece.adjust` set a value. They are not added to the old value. If you send `scale: 1.2` twice, the result is still 1.2 times. If no pivot is given, the pivot is set to the center of the area the piece takes up the first time it is rotated or scaled. The pivot is a position inside the piece, that is, a pixel position in the image file. In contrast, `where` is given as the position visible on the canvas now, even if the piece has been moved or rotated.

## Sections

A section is a rectangle made by splitting the canvas into four. The whole canvas is `q`. The top left is `q.1`, the top right is `q.2`, the bottom left is `q.3`, and the bottom right is `q.4`. When a section is split into four again, the parts are joined with dots, like `q.2.3`. Splitting stops before a side gets smaller than 64 pixels. So the 64×64 apple sample has only `q`, and the larger the picture, the deeper it is split.

Sections are how the AI looks at a large picture. There is a limit to how large a picture the AI can make out at once. So it looks at the whole picture scaled down, and goes down into lower sections for details. Whichever section it reads, it gets one picture of the same size, so a larger picture only means more levels.

- Give `view` to `read_image` to look at one section up close (see "Looking at one part of the picture up close" below).
- The description from `read_selection` names the smallest section that contains the whole selected area.
- Give a section id as the scope of `read_concept` to read only the pieces and regions that overlap that section. Give a piece id or a region id to read that item in detail, including its shape. You can give up to 20 at once.
- Sections are not used as `where`. Give the section's rectangle as `{ "rect": [x, y, w, h] }`.

### Looking at one part of the picture up close

The AI gives a view (`view`) to `read_image` to get only one part of the picture. `size` (the longest side, up to 1024) applies to that part, so the part shows in more detail. Without `view`, the AI gets the whole picture.

| View | What it shows |
| --- | --- |
| `{ "piece": "q.2.3" }` | One section. `q` is the whole picture |
| `{ "piece": "pc2" }` | The area that piece takes up, showing the picture as it looks there |
| `{ "piece": "pc2", "alone": true }` | Only that piece. Other pieces are left out, and it shows even if it is hidden |
| `{ "region": "rg1" }` | The place where the saved region is |
| `{ "region": "rg1", "mark": true }` | The picture with the region's shape painted over in pink. Use it to see where the area you selected is |
| `{ "region": { "x": 100, "y": 40, "w": 200, "h": 120 } }` | One rectangle of the canvas |

- In any view, give `margin` (0 to 512) to show that much more around it.
- Give only one of `piece` and `region`. Use `alone` only with a piece id, and `mark` only with a region id.
- A section, piece or region that does not exist, or a rectangle outside the canvas, is rejected with the reason. A wrong view is never ignored to show the whole picture instead.

When the AI edits the overall shape, it first looks at the whole shape in an upper section, then goes down to lower sections to check details, and after editing it looks again from the upper section. It is like a person drawing who steps back to see the whole and steps closer to see the details.

## Saving

Open the [Save] menu in the top bar, choose a size, and press [Save PNG].

- The size list has 1x, 2x, 4x and 8x of the canvas size, like "64×64 (original size)" and "128×128 (2x)", plus "Longest side 256", "Longest side 512" and "Longest side 1024". A multiple whose longest side falls outside 16 to 4096 pixels is not shown. The original size is chosen at first.
- Transparent areas stay transparent. Erased areas, empty areas left by lifting, and areas added by extending the canvas are all transparent. Hidden pieces are not included.
- The file name is the name of the first image file without its extension (`picture` if there is none), followed by the size in pixels.
- A large picture file (over 10MB) is drawn from its original, so the saved PNG keeps every pixel. This needs AIC 0.3.12 or later. An older core, or a core that no longer has the original, draws the smaller copy (longest side 1024 pixels) instead.
- This button shows only when the core can make PNG. Otherwise, the menu shows "This core version does not support saving PNG yet".

There is no button to save as an SVG file. An SVG that holds image files easily gets too large, and the output of a screen that edits PNG is PNG.

## Operation table

The input structure and examples of operations are also in `describe_document`. `where` is one of a region id (`"rg3"`), `{ "rect": [x, y, w, h] }`, `{ "ellipse": [cx, cy, rx, ry] }` and `{ "polygon": [[x, y], ...] }`, and all of them are canvas positions. `{ "mask": ... }` is used only when the screen sends a shape selected by pixels.

| Operation | Input | What it does |
| --- | --- | --- |
| `canvas.start` | `sample`, `width`, `height`, `image`, `reason` | Makes the canvas. This is done only once. Give one of `sample`, `image`, or `width` and `height`. Starting from an image file makes a canvas of that size and a first piece that shows the whole picture. `image` is `{ file, width, height, mime }` for a picture you added on the screen (the work file id and the size and type the screen got). The AI gives `{ file }` with the id it got from `add_file`. Base64 text (`{ name, data }`, used before 0.2.0) is refused since 0.3.0 |
| `canvas.crop` | `where`, or `x, y, width, height` | Crops the canvas. The positions of pieces and regions are shifted by the same amount, so the visible picture stays the same except for the part cut off. It can also extend the canvas beyond its edges |
| `piece.add` | `image`, `name`, `move` | Adds another image file as a new piece on top. Your screen sends this operation, and the AI sends it after `add_file` |
| `piece.lift` | `where`, `from`, `cut`, `name` | Lifts that area of a piece into a new piece. The new piece goes right above the original piece, with the same image file, the same placement and the same color adjustments. If `cut` is left out, it cuts, and if it is `false`, it copies. If `from` is left out, a piece is chosen only when exactly one visible piece overlaps that area |
| `piece.erase` | `where`, `piece` | Erases that area to transparency. If `piece` is left out, it erases from all visible pieces that overlap that area |
| `piece.unerase` | `piece` | Restores all erased areas of that piece |
| `piece.place` | `piece`, `move`, `rotate`, `scale`, `pivot` | Sets the placement. Only the given fields change, and the values set a value instead of adding to it |
| `piece.adjust` | `piece`, `hue`, `saturate`, `brightness`, `tint`, `opacity` | Sets the color adjustments of the whole piece. Only the given fields change, and the values set a value. To change only one area, lift that area with `cut: false` and change that piece |
| `piece.set` | `piece`, `name`, `hidden` | Names or hides a piece |
| `piece.order` | `piece`, `above`, `below`, `to` | Changes the stacking order. Give one of `above`, `below` and `to`. `to` is `"top"` or `"bottom"` |
| `piece.remove` | `piece` | Deletes a piece. If no other piece uses that image file, the image file is deleted too |
| `image.toFile` | `image`, `file` | Stores an image file kept as base64 text in an older work as a work file. The work file must hold the same PNG (same size and same number of bytes). The picture does not change. Your screen sends this when you press [Store as files] |
| `region.add` | `where`, `name`, `note`, `auto` | Names an area and keeps it. The picture does not change. In later conversations too, give the region id as `where` to refer to the same area. `auto` is used only when the screen saves a selected area in order to send it |
| `region.set` | `region`, `name`, `note` | Changes a region's name or note. Giving it a name removes it from the automatic regions |
| `region.remove` | `region` | Deletes a region |

## Limits

| What | Limit |
| --- | --- |
| One image file | Longest side 4096 pixels. PNG, JPEG, GIF, or WebP (turned into PNG). The file size limit is the core's (1GB). With an old host that cannot keep work files, 4MB (4,194,304 bytes) and it is kept as PNG |
| Canvas | Width and height are integers from 1 to 4096 |
| Image files | 20 |
| Pieces | 200 |
| Regions | 200 (of these, up to 5 automatic regions are kept) |
| Lifts from one piece (shapes of its visible area) | 8 |
| Erased areas of one piece | 40 |
| Polygon corners | 3 to 400 |
| One shape selected by pixels | 800,000 characters |
| Total characters of selected shapes (and of pictures in works made before 0.2.0) | 7,000,000 characters |
| Piece name, region name | 80 characters |
| Note, reason for starting | 1,000 characters |
| Scale (`scale`) | 0.01 to 100 (a negative value flips) |
| Rotation (`rotate`) | -360 to 360 degrees |
| Pieces selected together | 200 |
| Scope of `read_concept` | 20 at a time |

## Common problems

- **"That is not a picture file" appears.** The file you chose is not a picture the browser can open. Save it as PNG, JPEG, GIF or WebP in another program, then add it.
- **"The picture is too large" appears.** The longest side can be up to 4096 pixels. Make it smaller in another program, then add it. With an old host, one file can also be only up to 4MB.
- **Similar colors selects too much.** Lower the tolerance or turn on "Connected only". Subtract the extra areas by selecting them while holding Alt.
- **Similar colors selects too little.** Raise the tolerance, or hold Shift and click the missed spots to add them. If the edge is a little short, use [Grow].
- **"The selected shape is too large" appears.** A shape selected by pixels can be up to 800,000 characters. Select a smaller area, or select with a rectangle or freehand.
- **The lift and erase buttons are turned off.** No piece is visible in the selected area (it is a transparent area). Select a place where there is picture.
- **A notice appears after I delete the original piece.** A piece lifted from it still points to the original piece, so the response comes with a notice that the piece it pointed to was removed (`ref_target_removed`). The lifted piece uses the same image file, so it is still drawn. In `read_concept` it shows like "Lifted from pc1 (now removed)."
- **The screen says "View only" and has no buttons.** The AI is editing and holds the cursor, or this is not the screen being edited now. You can edit again after you press [가져오기] (Take back) at the top of the host screen, or when the AI finishes.
- **The AI reads "There is no picture yet" while the screen shows a picture.** The picture you just added is not in the AI's state yet. The AI does not start over. It merges your change with a request that has no operations, then reads again.
- **The AI is rejected with "Several visible pieces overlap the area".** Give the id of the piece to lift from in `from` of `piece.lift`.
- **"Cannot lift from this piece any more" appears.** You can lift from one piece up to 8 times. Lift from a larger piece (one that was there earlier).
- **You cannot erase more because the piece has 40 erased areas.** Restore the erased areas with `piece.unerase`, or lift the piece again. If you need to cut out more, lift with copy.
- **Gaps show at the edge of a cut piece.** If you only want to change colors, use [Copy] or [Adjust colors].
- **The original place is empty after lifting and moving.** The empty area left by lifting stays transparent and cannot be filled in. To keep the original as it is, lift with copy.
- **You want to select a piece that another piece covers.** Click it in the piece list of the right panel.
- **[Save PNG] is not visible.** The core is an old version that does not support saving PNG. The menu says why.

## Not in the first version

- Brush drawing into the picture, adding text, effects such as blur, and filling in the empty area left by lifting. (The mark pen draws marks for the AI only, never into the picture.)
- Selecting by color by the AI. You select by color on the screen.
- Merging pieces and swapping an image file.
- Dragging handles to scale and rotate a piece. For now, you use the number boxes in the right panel.
- Softening the edge of the selected area.
- Saving as an SVG file.
- Exchanging pictures with image generation models through an outside connection.
