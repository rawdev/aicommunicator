# Image editing plugin concept

> English translation of [the Korean original](../../ko/plugins/image-editing.md). The Korean file is the source.

2026-11-16, written up by Fable. This records the concept decided in conversation with rawdev, and the reasons for it. It is not implemented yet. What rawdev decided is gathered in section 2. Items marked "proposal" have not been confirmed by rawdev, and the open items are gathered in section 8. Related documents are [HTML design](html-design.md), [the common protocol draft](common-protocol-draft.md) and [the 999 decision record](../history/999_decisions.md).

## 1. Starting point

rawdev's words (2026-11-16), as they were said.

- "For low-precision images like simple icon editing or sprite editing, would something with about the features of Paint be enough?"
- "Let's try both svg and dot. Start with svg first."
- "The shape I want, given the limits of ai, is image communication in the form of a quad tree. The root is the image that ai can recognize best, and the further down you go, the more detailed the image is. If we communicate with node ids, a person and ai should be able to talk about fairly large images too"
- "A node of the tree can become an aic node, but an area the person dragged, or a single pixel, or a single object can also be a node. The quad tree is the way for ai to understand the whole image."
- "The key is that when the user asks to change the overall shape, ai has to set the shape at the level of pieces it can recognize and then go down to the detailed lower levels"
- "Editing means editing the image of the lower level. When the lower level is edited, the upper level is updated to match, and ai goes back and forth between the upper and lower levels to get the details right"
- "The role of the image plugin is to generate the quad tree automatically"
- "We don't need high-resolution images. For now the target is 2d sprites and icons. For high resolution, it would also be good to study the method while using it."

Section 7.1 explains why the target was narrowed to icons and 2D sprites. Most of the things that block work on large pictures such as photos almost disappear in small pictures.

## 2. What rawdev decided (2026-11-16)

- Image editing tries both SVG and dot. SVG comes first.
- The target is 2D sprites and icons. High-resolution pictures are not a target now, and the method will be studied while using it. So experiments and samples for pictures with hundreds of parts are not done now (section 11.12).
- The quad tree is how the AI reads to understand the whole picture. The root is the whole picture shrunk so the AI can recognize it, and the further down you go, the narrower the area seen in detail.
- A node is what the person and the AI talk about. A quad tree piece can be a node, and so can an area the person dragged to select, a single point, or a single object.
- The quad tree is a common method shared by the two plugins, SVG and dot. SVG also uses part ids.
- What the person points at stays only as a selection in that conversation. Only what the person or the AI names or decides to keep becomes a node (as recommended).
- The AI also makes nodes. The AI marks as nodes what it recognized while reading with the quad tree, and the person sees and fixes them on the screen (as recommended).
- The role of the image plugin is to make the quad tree automatically. The AI only reads the pieces that were made (section 4.5).
- When changing the overall shape, the AI first sets the shape at the piece level it can recognize, then goes down to lower levels. This is the core of the method (section 4.5).
- What gets edited is the picture of the lower level. When the lower level is edited, the upper level changes to match, and the AI goes back and forth between the upper and lower levels to get the details right (section 4.5).
- The text from reading a piece also states which cell of the parent piece this piece is, and which child piece each cell is (section 4.5, as recommended).
- The shape the AI set at an upper level is kept as a node. It comes up when lower pieces are read, and the person also sees it on the screen before editing (section 4.5, as recommended).
- For dot, what represents one cell of an upper level is decided after actually having the AI read it. The method of also giving a mark that several colors are mixed in one cell is tried first (section 4.5, as recommended).
- There is one original, and pieces are shrunk views of that original (section 4.3, as recommended).
- Piece ids are written as paths like `q.2.3` and are not stored (section 4.1, as recommended).
- For dot, the size of one piece starts at 32×32 and is adjusted after actually having the AI read it (section 4.4, as recommended).
- The core does not know what pieces and nodes mean. The selection content is decided by the plugin, as it is now. The code that calculates piece ids is split out when the SVG plugin is built, and the dot plugin uses the same code (as recommended).
- The first version of the SVG plugin handles one still picture. Several scenes and a motion preview are left for the second version (section 10, as recommended).
- The first pictures start from what the AI draws and from two built-in samples. The samples are one simple icon and one complex character with dozens of parts. Importing a person's SVG file is left for the second version (section 10, as recommended).
- For editing by hand, only dragging parts to move them and picking colors are included. The shape of a figure is changed by telling the AI in words (section 10, as recommended).
- The output of the first version is only an SVG file. Saving as PNG goes into the second version together with motion (section 10, as recommended).
- The node for the shape the AI sets up first in order to edit is called the "goal shape", and its value is `goal`. Its first name was "plan" (`plan`), but that clashed with the plan plugin (`aic.plan`), so it was changed. The two are not related (2026-11-18, as recommended).
- A goal shape node is kept for edits that repeat editing and reading again many times. It does not need to be kept for edits that end in one or two operations (2026-11-18, as recommended. In the check of section 12.5, the AI did not keep one for an enlargement that ended in one step).

## 3. Pieces and nodes

The two have different roles. To avoid confusion, the quad tree item is called a "piece", and the thing talked about is called a "node".

| | Piece (quad tree) | node |
| --- | --- | --- |
| What it is | The way the AI reads to understand the whole picture | What the person and the AI talk about |
| Who uses it | The AI | Both the person and the AI |
| What it can be | An area made by splitting the picture into four | A dragged area, a single point, a single object, a piece |
| Is it stored | It is calculated from its position, so it does not need to be stored | It stays, with an id |

The two are connected. When the AI reads a piece, the nodes that overlap it come along, and when it reads a node, the piece it is in comes along.

## 4. Reading with a quad tree

There is a limit to the size of picture the AI can recognize at once. When reading dots as a character grid, it grasps shapes reliably up to about 32×32, and beyond that it starts to miss the overall shape. The quad tree makes the amount the AI receives the same whichever piece it reads. When the picture grows, only the levels get deeper. It is the same principle as map services splitting maps into tiles for each zoom level.

### 4.1 Piece id

When a piece id is written as a path, you can tell which area it is just from the id. The root is `q`, and the children are 1 for top left, 2 for top right, 3 for bottom left and 4 for bottom right. `q.2.3` is "the bottom left of the top right piece".

- Pieces are not stored as data. Even when the picture is edited, `q.2.3` is always the same area.
- Changing the overall size of the picture changes the meaning of every piece id. So the overall size is set when the work starts.
- For a picture whose width and height differ, the width and height are each split in half. It does not need to be square.
- Example: if a 1024×1024 picture is viewed at 32×32 per piece, five levels below the root reach a single real point.

### 4.2 What the AI receives when it reads a piece (proposal)

| | Dot | SVG |
| --- | --- | --- |
| Content of the piece | That area shrunk into a character grid of a set size | A list of the parts overlapping that area (part id, name, shape values) |
| What comes with it | Nodes overlapping that area | Nodes overlapping that area |
| Guide to lower pieces | Which of the four children have a single color, so there is nothing more to see | Which of the four children are empty |

A piece that is a single color or empty is not split further down, and only that fact is reported. This is the original strength of the quad tree, and it greatly reduces the amount the AI reads.

An example of reading one piece in SVG (it is meant to show the idea, and the format is not decided):

```
조각 q.2 (오른쪽 위, x 32~64, y 0~32)
걸친 부품: head(머리, 원), arm(오른팔, 사각형, 30도 돌림)
걸친 node: n3 "오른손"(영역 x 50~58, y 24~32)
아래 조각: q.2.1 부품 1개, q.2.2 비어 있음, q.2.3 부품 2개, q.2.4 부품 1개
```

### 4.3 The original and pieces

The original is the one most detailed picture. A piece is not a separately stored picture. It is a shrunk view of one area of that original. So the upper and lower levels can never disagree. What gets edited is always the original, and the plugin makes the upper level pieces again from the edited original (section 4.5). In dot, an upper level piece is a shrunk original, so its details look smudged.

### 4.4 Size of one piece in dot

The size of one piece is the size of the character grid the AI receives when it reads a piece. It is not the size of the picture. It is the number that sets how much the AI sees at once. It starts at 32×32. For a 128×128 picture it looks like this.

| Piece | Area shown | What one grid cell stands for |
| --- | --- | --- |
| Root `q` | The whole picture (128×128) | 4×4 real points shrunk into one cell |
| `q.1` | Top left 64×64 | 2×2 real points shrunk into one cell |
| `q.1.1` | The top left 32×32 inside it | One real point |

A larger number means fewer levels, but the AI more easily misses the shape when reading one sheet. A smaller number means it reads accurately but must read many times. A picture of 32×32 or less ends with the root alone. 32 is a guess, so it will be adjusted after actually having the AI read several sizes.

### 4.5 The plugin makes the quad tree, and the AI edits while moving up and down

This is what rawdev decided is the core.

- **The plugin's role.** The plugin makes the quad tree automatically from the original picture. For a piece at any level, the plugin makes it by shrinking the original, and the AI reads it. The AI does not need to make or align pieces.
- **Where edits happen.** What gets edited is the picture of the lower level (the original). Upper level pieces are not edited directly. When the lower level is edited, the plugin makes the upper level pieces again to match.
- **The order the AI works in.** When the person asks for a change to the overall shape ("make the character chubbier", "make the sword longer"), the AI first works out what the shape should be at the level where the whole shape fits in one piece. Then it goes down to lower levels to edit the actual picture, and comes back up to see whether the overall shape turned out as meant. If not, it goes down again to edit. It gets the details right by going up and down like this.

If the AI edits only at the most detailed level from the start, it edits without seeing the overall shape, and the shape goes wrong. If it looks only at the upper level, it cannot edit details. So it moves between the two levels. It is the same as a person drawing a picture who steps back to see the whole and steps closer to draw details.

Below are ways to help with this. rawdev decided the first three as recommended (2026-11-16), and the last two are Fable's proposals.

- **Matching positions between levels.** What the AI decided at an upper level ("these cells must be widened") must be findable at the lower level. The text from reading a piece also states which cell of the parent piece this piece is, and which child piece each cell is.
- **Keeping the shape set above as a node.** When the AI marks as a node the area "widen the body up to here" at an upper level, that node comes along when lower pieces are read. The person can also see on the screen, before the edit, what shape the AI set.
- **How dot shrinks.** One cell of an upper level stands for several real points. Representing it by the most common color makes thin lines disappear, so the method of also giving a mark that several colors are mixed in one cell is decided after actually having the AI read it.
- **Making pieces in SVG.** For each piece, the plugin calculates the parts that overlap its area. At an upper level, only parts of a size that fits that level are shown in detail, and small parts are reported only as "a few small parts". At the root, the body, head, arms and legs are visible, and the eyes and mouth become visible only after going down to the face piece. In SVG, the parts are the original, so at whatever level you look, what gets edited is parts.
- **AI guidance.** This order is written in the plugin's AI guidance.

## 5. node

### 5.1 Kinds

| What the node points to | Example | When the picture changes |
| --- | --- | --- |
| An area the person dragged to select | A rectangle named "left eye" | It is a position, so it stays at that position |
| A single point | One point of the pupil in a dot picture | It is a position, so it stays at that position |
| A single object | An SVG part (arm, head) | When the object moves, the node follows |
| A piece | `q.2.3` | It is a position, so it stays the same |

An area the person dragged becomes a node as it is, so it does not matter even if a piece boundary passes through the middle of an eye. The AI reads the area of that node directly, and if the area is large, it splits it into four again and reads inside it.

### 5.2 When nodes are made

If a node were made every time the person pointed at something and sent a message, dozens would pile up quickly. So what is pointed at stays only as a selection in that conversation, as in the HTML design plugin (the concept screen selection in [HTML design section 3](html-design.md)). Only what the person or the AI names or decides to keep becomes a node.

### 5.3 Nodes made by the AI

The AI marks as nodes what it recognized while reading with the quad tree ("this is the head, this is the sword"). The person sees right away on the screen whether the AI understood the picture correctly. When the person fixes a place the AI recognized wrongly, that is also a change to a node.

### 5.4 Example flow

The AI reads down from the root piece to grasp the picture, and attaches nodes to what it recognized. When the person drags to select the character's eyes and says "make this bigger", that selection goes to the AI. The AI reads that area and edits it. If the person or the AI names that area "left eye", it stays as a node, and when the person later says "that eye from before", it links to the same node.

This shape is the same idea as an existing decision in 999. "A node picked from an output also appears on the concept screen. When you press Cheolsu's arm in the picture, an arm is attached to Cheolsu on the concept screen" (999, rawdev 2026-10-30).

## 6. SVG and dot

| | SVG | Dot |
| --- | --- | --- |
| Pictures it fits | Icons, characters and objects with clean areas and lines | Pictures where each point has meaning |
| Original | SVG split into parts (groups of shapes). Each part has a fixed id | A color list and a color number for each point |
| Objects | Parts are already split | A person or the AI must group them: "these points are the sword" |
| How the AI edits | Edits shape, color, position and rotation by part id. Sets the overall shape by looking at large parts at an upper level (section 4.5) | Edits real points. Sets the shape at an upper level, edits at a lower level, then checks again from above (section 4.5). There are also area operations for wide areas (fill, move, change color) |
| Storage | It is text, so it is small. Kept as is in the plugin data | 32×32 is 1,024 points, so a few KB. Kept as is in the plugin data |
| Motion | Turning just the arm makes the next frame. The character shape does not change between frames | Points are placed again for each frame |
| Output | SVG file, and PNG for game engines (including several frames joined into one sheet) | PNG |

The structure of the SVG plugin is almost the same as the HTML design plugin. Each editable target gets a fixed id, the person points at it by pressing on the screen, and the AI edits the properties of that id. The way of pointing and passing a message uses the concept screen selection that is already implemented (032 section 30) as it is.

The AI's skill at drawing in SVG from scratch is usable for simple objects and icons, and tends to come out awkward for characters with many curves, such as people or animals. In dot too, the AI is good at mechanical work such as changing colors, flipping left and right, adding outlines, and making variants that differ only in color, and it is poor at drawing a good looking character from scratch.

## 7. Limits of the current structure and what was checked

### 7.1 What blocks work on large pictures such as photos

| Limit | Basis | For icons and sprites |
| --- | --- | --- |
| Plugin logic runs within 2 seconds and 64MB at a time and cannot reach files or the network. Calculating pixels directly is hard | `DEFAULT_LIMITS` in `packages/core/src/runner/runner.ts` | Filling, flipping and changing colors are light, so they run inside the logic |
| The plugin screen opens only pictures at `data:` addresses. The host window shows pictures in the memo box at `blob:` addresses, but the plugin screen cannot open them | `PLUGIN_CSP` in `packages/core/src/host/server.ts` | The picture is inside the plugin data, so it is drawn with `data:` |
| The only place that takes picture bytes is the memo box (2MB, png jpeg webp gif). If photos were put in the plugin data, bytes would pile up in history with every edit | `packages/core/src/memo/memo.ts` | A few KB is no burden to keep in history, and undo works as usual |
| The AI cannot see pictures directly. MCP reads return only text | `packages/core/src/mcp/mcp.ts` | Dot can be read as a character grid, and SVG is text to begin with |

Making a new picture, or erasing part of one and filling it in again, is work for an image model, so it is not done inside AIC. That kind of work is done with an outside connection ([link-tools.md](link-tools.md)) or with tools the AI has.

### 7.2 Drawing SVG inside the screen and turning it into PNG (checked 2026-11-16)

A small server served the same setup as the host screen (a `sandbox="allow-scripts"` iframe, with the `PLUGIN_CSP` string of `server.ts` as is on the plugin document), and it was opened in headless Edge. It is the same method as the experiment in [HTML design section 6](html-design.md). The picture is a 64×64 SVG with three parts (body, head, arm) and a 1×1 PNG put inside it.

| What was checked | Result |
| --- | --- |
| Putting the SVG directly into the plugin document to draw it, and finding parts by screen position (`elementFromPoint`) | Works. The head group is picked at the middle of the head |
| Opening the picture at a `data:image/svg+xml` address | Works (64×64) |
| Drawing that picture onto a canvas at double size and reading point colors (`getImageData`) | Works. Head color (255, 204, 153, 255), empty area transparent (0, 0, 0, 0). The canvas does not become read-blocked |
| A `data:` PNG put inside the SVG | It is drawn too (red (255, 0, 0, 255)) |
| Exporting to PNG (`toDataURL`, `toBlob`) | Works (128×128 is 2,645 bytes) |
| Joining four frames that differ only in arm angle into one sheet | Works (256×64 PNG, 2,571 bytes) |
| Opening an SVG picture at a `blob:` address | Blocked by the policy. Only `data:` addresses are used |

The screen policy does not need to change. When a script starts running, the iframe size may still be 0, so finding parts by position must happen after layout is done. The experiment script was not put in the repository. It will be made again in the `check` folder when the plugin is built.

### 7.3 What the core needs

- **Saving SVG files.** The only output format that can be saved now is HTML (`OUTPUT_MEDIA` in `packages/core/src/concept/concept.ts`). SVG is text, so adding one more format works with the current method as it is (`renderOutput` in the plugin logic makes the text).
- **Saving PNG files.** In the current method the plugin logic makes text, but PNG can be made only on the screen. A new way must be set for the host to receive and keep the picture bytes made by the screen. Outputs are now kept as text (utf8), so keeping bytes as they are must be decided too. Game engines need PNG.
- **The AI seeing pictures (later).** If MCP reads start returning pictures too, "one piece is one picture of a set size", so it fits the quad tree as it is. At first, reading is text only. (2026-11-25: the core got viewing conditions, so this was done in section 12.11.)

## 8. Not decided yet

The common method was decided as in section 2.

The scope of the first version of the SVG plugin was decided as in section 2 and is spelled out in section 10. The pass criteria in section 10.4 are Fable's proposal and have not been confirmed by rawdev.

To talk about further:

- In SVG, the area a part takes up is calculated by the logic (section 11.6).
- Whether to have containment between nodes (eyes inside a face).
- What to do with an area node when the picture it pointed to has moved elsewhere.
- How to group objects in dot. Decided when the dot plugin is done.
- The format of the text from reading a piece, and the AI guidance.
- The record, operations and reading shape of the SVG plugin are written in section 11. Of those, what needs rawdev's confirmation: the rule for the limit on the number of parts shown in detail per piece, and its value of 80 (section 11.4).

## 9. Background: the usual ways an AI edits pictures

A short record of the comparison made in the conversation.

1. Instruct in text, and an image model makes the picture again. It is easy, but places you did not ask to change also change a little, and repeating it lowers the image quality.
2. Mark the area to change and have only that area drawn again. The other pixels stay as they are.
3. A language AI calculates directly with code or tools (cropping, size, color correction, merging). It is accurate and repeatable, but weak at requests about look and feel.
4. Call a dedicated model that does one job (removing backgrounds, cutting out, raising resolution).

Whatever the method, the hard parts are similar. It is hard to say which place you mean, places that should not change change along with it, the AI finishes without checking the result, and no history of the edits is left. This plugin takes care of pointing (nodes and selection), showing the AI's understanding (nodes the AI makes), and the history of edits (history). For icons and sprites, pictures can be edited with method 3 alone, so no image model is needed.

## 10. Scope of the first version of the SVG plugin

On 2026-11-16 rawdev decided four choices as recommended (section 2). The purpose of the first version is to check whether the concept of this document actually works.

### 10.1 The flow that must run from start to end

1. The plugin makes the quad tree automatically from the SVG picture.
2. The AI reads down from the root piece to grasp the picture, and attaches nodes to what it recognized. The person sees those nodes on the screen.
3. The person presses a part or drags an area to point at it, and sends a message.
4. The AI sets the shape at an upper piece and keeps it as a node, edits parts, and checks again at the upper piece.
5. The result is saved as an SVG file.

### 10.2 What goes in

| Area | Content |
| --- | --- |
| Original | One SVG split into parts. Each part has a fixed id. Shapes are rectangle, circle, ellipse, line, polygon and curve |
| First pictures | What the AI draws, and two built-in samples. One simple icon and one complex character with dozens of parts. A picture with about ten parts can be read by the AI all at once, so the effect of the quad tree does not show. That is why a complex sample is needed |
| quad tree | When the AI reads by piece id, it gets the parts and nodes overlapping that area, and the positions of the parent and child pieces |
| node | Areas, points, parts and pieces are named and kept. Both the person and the AI make them |
| Pointing | Press to point at a part, drag to point at an area, and send a message. Uses the concept screen selection (032 section 30) as it is |
| AI operations | Add parts, edit them (shape, color, position, size, rotation), and remove them. Add and edit nodes |
| Editing by hand | Dragging parts to move them, and picking colors |
| Screen | The picture, an overlay of the piece grid, node marks, the parts list |
| Output | SVG file. SVG must be added to the core's output formats (section 7.3) |

### 10.3 What does not go in

Several frames and motion, saving PNG, importing SVG files, editing shape outlines by hand, the AI seeing the picture directly (it reads text only), containment between nodes.

### 10.4 Pass criteria (Fable's proposal, not confirmed by rawdev)

1. On the complex sample, the AI reads from the root and attaches nodes to the main parts, and the person sees on the screen whether they are right.
2. When the person says "make the head bigger", the AI sets the shape at an upper piece (and keeps it as a goal shape node when the edit takes several rounds), edits the parts, and checks again at the upper piece. This process stays in history.
3. When the person presses one small part and says "make only this red", the AI edits only that part.
4. When the saved SVG file is opened in a browser, it looks the same as the screen.

## 11. Detailed design of the SVG plugin (Fable's design, 2026-11-16)

This describes the data, operations, reading and screen so that the scope of section 10 can be implemented. It follows what rawdev decided (section 2). Other names and shapes are proposals that can change during implementation. The plugin contract follows `packages/cli/plugin-guide.md`.

### 11.1 Packages

| Package | Content |
| --- | --- |
| `packages/plugin-svg` | Plugin `aic.svg` 0.1.0. `dataVersion` 1, `protocol` "0.1", and the name is "SVG picture" |
| `packages/image-quad` | Calculating the area from a piece id, overlap of areas and pieces, making the character map. This code does not know what kind of picture it is. A plugin cannot load another plugin's code while running, so each plugin bundles this code in at build time. The dot plugin uses the same code |

### 11.2 record

| Kind | id prefix | Content |
| --- | --- | --- |
| `canvas` | `cv` | One picture. Width and height (set at the start and never changed), how it started (an empty picture, or the sample's id, version and digest), and the reason for the choice. One per instance |
| `part` | `pt` | One part. A shape or a group |
| `node` | `nd` | A thing to talk about, named and kept. Points to one of an area, a point, or a piece |

The content of a part is as follows.

| Field | Meaning |
| --- | --- |
| `kind` | `shape` (a shape) or `group` (a group) |
| `name` | Name. It may be empty. The AI names what it recognized |
| `parent`, `order` | The group it belongs to (top level if none) and its order among siblings. Later in order is drawn on top. Kept the same way as in the tree plugin |
| `shape` and shape values | `rect` (x, y, w, h, rx), `circle` (cx, cy, r), `ellipse` (cx, cy, rx, ry), `line` (x1, y1, x2, y2), `polygon` (points), `path` (d). Groups do not have them |
| `fill`, `stroke`, `strokeWidth`, `opacity` | Fill color, line color, line width, opacity. Colors accept only `#rgb`, `#rrggbb`, `#rrggbbaa` and none. Groups have only `opacity` |
| `place` | Placement. Move (`move`), rotate (`rotate`, degrees), scale (`scale`), pivot (`pivot`). If no pivot is given, it is the center of that part's area. A group's placement applies to all parts inside it |

- **A part is itself a thing to talk about.** It has an id and a name, so no separate node is made to point to a part. The "single object" of section 5.1 is a part or a group in SVG.
- **There are two ways to show what the AI recognized.** Naming unnamed parts and grouping several parts, and attaching nodes to areas, points or pieces. The person sees how the AI understood the picture through the parts list and the node marks on the screen.
- **Why groups are needed.** Doing "make the head bigger" by editing the values of seventeen parts one by one is easy to get wrong. With the head as a group, only one size of the group needs editing. In the experiment (section 11.12), all three AIs also wrote that "there was no group information, so we had to guess from positions where the head ended". The motion in the second version (turning an arm) is also done through group placement.

The content of a node is its name (`name`), use (`use`), what it points to (`at`), and an added note (`note`).

- `use` is `label` (a name given to something recognized) or `goal` (a goal shape set up in order to edit). The screen draws the two differently. When the AI finishes editing, it removes the `goal` node.
- `at` is one of an area (x, y, w, h), a point (x, y), or a piece (`q.2.3`). It is a position, so it stays at that position even when the picture is edited.

Text (`text`) as a shape is not in 0.1.0. The area text takes up depends on the font, so the logic cannot calculate it. Gradients and shadows are not included either.

### 11.3 Operations

The person's screen and the AI use the same operations.

| Operation | Input | What it does |
| --- | --- | --- |
| `canvas.start` | `sample`, or `width` and `height`, and `reason` | Starts with a built-in sample or an empty picture. Done only once |
| `part.add` | Shape kind and shape values, colors, `name`, `parent`, `above` or `below` | Adds a part. If no position is given, it is drawn on top |
| `part.set` | `part` and the fields to change (name, shape values, colors, width, opacity) | Changes only the given fields. The shape kind cannot be changed |
| `part.place` | `part`, `move`, `rotate`, `scale`, `pivot` | Sets the placement. Changes only the given fields, and the values are set values, not amounts to add |
| `part.group` | `parts`, `name` | Puts several sibling parts into a new group |
| `part.ungroup` | `part` | Breaks a group and leaves its parts where they are. The group's placement is copied onto the parts inside |
| `part.order` | `part`, `parent`, `above` or `below` | Changes the drawing order or the group it belongs to |
| `part.remove` | `part` | Removes a part. For a group, the parts inside are removed too |
| `node.add` | `name`, `use`, `region` or `point` or `piece`, `note` | Keeps a node |
| `node.set` | `node` and the fields to change | Edits a node |
| `node.remove` | `node` | Removes a node |

- The values of `part.place` are set values so that the result is the same even if the same request goes in twice.
- Dragging a part on the screen sends `move` of `part.place`, and picking a color sends `fill` or `stroke` of `part.set`.
- Check (`validate`): there is one picture. Groups do not loop. The groups and parts pointed to exist. Numbers are finite. There are limits on the number of parts and the length of curves (starting with 2,000 parts, 4,000 characters of `d`, 200 vertices).
- The logic reads the `d` of a `path` and writes it again. Accepted commands are M, L, H, V, C, S, Q, T, Z and their lowercase forms. Arcs (A) are not accepted in 0.1.0, and the refusal message says to write them with C or Q. Arcs were put off because their area calculation is complex.

### 11.4 Reading

The plugin sets the meaning of `scope` in `read_concept` (`project` in plugin-guide section 3.6), so the piece id is used as the scope as it is. The core does not need to change.

| Scope | What is returned |
| --- | --- |
| None | The picture size, number of parts, deepest level, the list of top-level groups and nodes, and the reading of the root piece `q` |
| `q.2.3` | The reading of that piece |
| `pt12` | That part. Shape values, placement, the area it takes up, the smallest piece it fits in whole. For a group, the list of parts inside |
| `nd3` | That node. For an area node, a reading of that area as if it were a piece comes with it |
| A list | Several of the above |

**There is a limit on the number of parts shown in detail in one piece.** Of the parts overlapping a piece (a group counts as one), as many as the limit are shown in detail, largest first, and the rest are summarized. The limit starts at 80 (Fable's proposal, not confirmed by rawdev). The target icons and simple sprites usually have fewer than 60 parts, so they are fully read from the one root piece, and only larger pictures are split into pieces. This rule came from the experiment (section 11.12). At first it was "show in detail only those whose long side is at least one eighth of a piece side", but even in a picture with only 52 parts, seeing the pupils took going down four levels. With a limit, the amount the AI receives at once is steady, and a picture with few parts is fully read from the one root piece. It turns what rawdev called "the range the AI can recognize" into a number of parts.

The text from reading a piece has the following, in order.

1. The level and area of the piece, its parent piece, and its position within the parent ("matching positions between levels" in section 2).
2. The parts newly shown in detail in this piece. In order from the bottom layer up, for each part: id, name, shape values, colors, the area it takes up, and whether it continues outside the piece. A group gets "group, N parts" and its area, and if the limit has room left, the parts inside are listed under it.
3. The parts already shown in detail in the parent piece. Only id, name and shape kind, briefly, one line each. In the experiment, both readers said it was hard to read because the same large parts were repeated at length in every piece.
4. A summary of small parts not shown in detail. Parts with the same shape and color are gathered, with their count and where they are (for example "3 red circles, around q.1.3", "6 black lines, across q.1.4 and q.2.3"). In the experiment, both readers said that a bare count like "a few small parts" did not tell them where to go down.
5. Nodes overlapping this piece.
6. The character map (section 11.5).
7. The four lower pieces. For each: the number of parts, whether it has parts not shown in detail here, and whether it is empty.

The data the screen draws (`json`) contains the parts and nodes of the whole picture whatever the scope. The screen always draws the whole picture, and the piece grid is calculated by the screen with the same code and shown as an overlay.

### 11.5 Character map

The piece is split into 16 columns and 16 rows, and each cell is written as one character for the part drawn on top there. Parts shown in detail get one character each from the list, cells covered by small parts not shown in detail are `+`, and empty cells are `.`. With only the numbers in the parts list, the AI has to picture shapes and overlaps in its head, but the map lets it see them. It is the same as the character grid of the dot plugin, so the two plugins use the same code.

This is the root piece map of the picture used in the experiment (a is the ground, b is the sun, c d e are clouds, g h i are the leaves of the tree, f is the trunk, j k are the wall and roof of the house, m n are the body and head of the animal, l is the tail).

```
..++.......d....
.bb......cdeee..
+bb+.....cceee..
+.++............
..g.............
gggg............
h+iii..++.......
hh+ii.n++nl..k+.
hhiii.++++..kkkk
..f...m++ml.jj+j
..f...mmmm..+++j
..f...mmmm..++jj
aafaaaamm+aa++jj
aaaaaaaaaaaaaaaa
aaaaaaaaaaaaaaaa
aaaaaaaaaaaaaaaa
```

- **Characters do not change when going down.** In the experiment, the characters were assigned from a again in each piece, and the readers said it was confusing that the same part got a different character in each piece. The character a part got in the piece where it was first shown in detail is kept in the pieces below, and newly shown parts get characters that have not been used.
- **The effect of the map is not confirmed yet.** In the experiment, the AI that saw the map wrote that "it helped decide which piece to go down to", but the number of reads and the accuracy of the answers were the same as without the map. That experiment was about recognizing a picture, not editing a shape. It goes into 0.1.0, and the map will be compared again, with and without, in shape editing work (criterion 2 of section 10.4).

### 11.6 The logic calculates the area a part takes up

This answers the question left in section 8. If the screen measured and reported it, the AI could not read it while the screen is closed (the "waiting for measurement" of HTML design). Reading pieces is the core of this plugin, so it must work without the screen. So the logic calculates it.

- The area is found from vertices for rectangles, polygons and lines, from points placed around the edge for circles and ellipses, and from points placed along each segment for curves. The area of a curve is an estimate, and it is enough for reading pieces.
- Placement (move, rotate, scale) and group placement are applied to each point in order.
- For a part with only a line, half the line width is added.
- Whether it finishes within the limit of one call (2 seconds then, 10 seconds since 2026-12-16) for hundreds of parts is measured during implementation.

### 11.7 Pointing

It uses the concept screen selection that HTML design uses (032 section 30) as it is. The format name of the selection content is `aic.svg/selection-1`.

| The person's input | What goes into the selection |
| --- | --- |
| Pressing a part | The id of that part. If it is a part inside a group, the group too. Pressing once more goes into the inner part |
| Pressing more parts while holding Shift (added after 0.1.0 was used, section 12.8) | The ids of the parts picked together (in the order picked). A group and parts inside it are not put in together |
| Dragging over an empty place or across several parts | The area, the ids of the parts it overlaps, and the smallest piece that covers the area |
| Pressing one place (point tool) | The point, the part on top there, and the deepest piece that holds the point |

- When the AI reads with `read_selection`, `describeSelection` of the logic returns as text the current values of the parts pointed to, the parts overlapping the area, and the pieces that cover it. A removed part is written as removed.
- The logic calculates areas, so the "measure again and send" (`reportMeasurement`) of HTML design is not used. After editing, the AI just reads the piece or part again.
- [Name and keep] on the screen sends `node.add` with the current selection.

### 11.8 Output

- `renderOutput` of the logic makes SVG text with the format `svg`. The SVG drawn on the screen and the SVG saved come from the same function.
- The id of a part is written in the `id` attribute, and the name in `data-name`. A group is `<g>`. Nodes, the piece grid and selection marks are not included.
- The SVG text is made only from the numbers and colors of checked records and the rewritten `d`. 0.1.0 does not import outside SVG, so there is no place for scripts or outside addresses to get in.
- **There is one request to the core.** Add `svg: 'image/svg+xml; charset=utf-8'` to `OUTPUT_MEDIA` in `packages/core/src/concept/concept.ts`. Saving and downloading stay as they are now.

### 11.9 Screen

The SVG is put directly into the plugin document and drawn (checked in section 7.2). There is no reason to have an inner iframe as in HTML design, because nothing changes with the screen width.

| Area | Content |
| --- | --- |
| Picture | Zoom and pan. Draws the whole picture |
| Tools | Select (press and drag), point, move, color |
| Overlays | The piece grid (pick a level, piece ids are shown too), nodes (labels and goal shapes drawn differently), the current selection |
| Parts list | A group tree. Unnamed parts are shown by shape and id. Pressing one selects it in the picture |
| Node list | Pressing one shows that place in the picture. Nodes can be removed |
| Buttons | [Send to AI] (the send box that appears over the picture when something is picked, sections 12.7 and 12.10), [Name and keep], [Save as SVG file] |
| Start | If there is no picture, shows the two samples and an empty picture (with size input) |

Showing on the screen the piece the AI just read is not in 0.1.0. The core has no way to tell the screen about the AI's reads. The shape the AI set is shown as a `goal` node (goal shape).

### 11.10 Main points of the AI guidance

1. When it first sees a picture, it reads with no scope to see the root piece. If there are parts not shown in detail, it looks at the summary and reads down only the pieces needed for the job. It does not need to read everything.
2. It names what it recognized. Parts that make up one object are grouped, and places that are not parts (empty places, areas across several objects) are kept as nodes.
3. When changing the overall shape, it first works out what the shape should be at the level where the shape fits in one piece. If the edit repeats editing and reading again many times, it keeps the shape it set as a `goal` node (goal shape). If it ends in one or two operations, it does not need to keep one. Then it edits the parts and reads the same piece again to check that it came out as meant. When done, it removes the `goal` node.
4. It reads what the person pointed at with `read_selection`. If the person says "only this", it edits only that part.
5. When moving or enlarging a whole group, it edits the group's placement instead of editing the parts inside one by one.
6. For a part where it is unclear which object it belongs to, it does not guess and asks the person. In the experiment, all three AIs could not decide whether the collar and the bell belonged to the head.

### 11.11 Built-in samples

| Sample | Content | Use |
| --- | --- | --- |
| Icon | About ten parts, with names | Lightly tries operations and pointing. Fully read from the one root piece |
| Complex picture | About fifty parts (about the size of the picture used in the experiment), no names or groups | Checks the flow of the AI reading, naming and grouping. Used for criteria 1 and 2 of section 10.4 |

- Leaving the complex sample without names and groups is Fable's proposal. SVG brought in from outside usually looks like that, and to check the flow that shows what the AI recognized, there must be no names at first.
- The number of parts stays at dozens, as rawdev decided. At this size, the whole picture is read from the one root piece, so reading down into pieces is checked in tests by lowering the limit.

### 11.12 Piece reading experiment (2026-11-16)

**Method.** A picture with 52 parts was made (a cat in the middle, a tree on the left, a house on the right, the sun, clouds, the ground). The parts had no names or groups, and the ids were shuffled. Three other AIs (Claude Sonnet 5.5) were not shown the picture. Each read it with only one of the three methods below, and then answered the same six questions. The questions were what is drawn where, the parts that make up the animal's left eye, the number and ids of the fruits on the tree, the number of sun rays, the id of the door and its position on the wall, and every part that must grow along when "making the head 20% bigger".

| Method | Reads | Time | Tokens used | Answers |
| --- | --- | --- | --- | --- |
| The whole SVG source text | 1 | 32 seconds | about 76 thousand | All six right |
| By pieces, parts list only | 23 | 54 seconds | about 94 thousand | All six right |
| By pieces, parts list and character map | 25 | 61 seconds | about 102 thousand | All six right |

The tokens and time include answering the questions. Each method was run only once, so small differences carry no meaning. All three found all seventeen parts belonging to the head without missing any, and could not decide whether the collar and the bell belonged to the head, so they wrote them separately.

**What was learned.**

1. **A picture with dozens of parts does not need to be read in pieces.** Reading it whole was the fastest and gave the same answers. The AI that read it whole wrote, "if there had been 500, the text would be ten times longer and there would be many similar shapes, so it would have been hard to tell them apart by position values alone". So the rule was changed to a limit on the number of parts shown in detail per piece (section 11.4). When the parts are within the limit, the one root piece is the same as reading it whole.
2. **The AI understood the piece reading format and read down on its own.** Both started at the root and went down to the pieces where small parts were left, and there were no wrong answers.
3. **Four things to fix in the format came out, and they went into sections 11.4 and 11.5.** Small parts are summarized by shape, color and location, not just a count. Parts already shown in the parent are written briefly. Map characters do not change when going down. Reading a part reports the piece that holds it (this was already there).
4. **The effect of the character map did not show** (section 11.5).
5. **Without groups and names, where one object ends must be guessed from position.** All three wrote this down as a difficulty. Keeping what the AI recognized as names and groups (section 11.2) makes the work after that easier.

**What this experiment could not show.**

- Whether reading by pieces is better than reading whole when there are hundreds of parts. This was not compared. rawdev decided that high resolution is not a target now (section 2), so it is not done now. It will be done when a large picture becomes necessary while using it.
- Whether, in shape editing work, the order of setting the shape at an upper piece and going down actually gives better results. This experiment only read.
- Results with stronger models or models from other companies.

The reading script used in the experiment was not put in the repository. It will be made again based on that code when `packages/image-quad` is built.

### 11.13 Implementation order and checks

1. `packages/image-quad`: piece calculation and the character map, with tests.
2. Logic: records, operations, checks, area calculation, reading, selection description, output. Tests are set up like the `logic.test` of HTML design.
3. Screen: tested with a fake host, and checked in a real browser.
4. Request the SVG format of `OUTPUT_MEDIA` from the core.
5. Run the criteria of section 10.4 to the end with the real core and the real host screen (the same method as `check/core.check.mjs` of HTML design).
6. Try criteria 1 and 2 of section 10.4 with the complex sample in a real AI chat window.

## 12. Implementation record (2026-11-16, before commit)

At rawdev's instruction, the SVG plugin `aic.svg` 0.1.0 was implemented. Items 1, 2 and 3 of section 11.13 and part of item 5 were done. Opus did the implementation, and Fable reviewed it against the design.

### 12.1 What was made

- `packages/image-quad` (`@aic/image-quad`): piece code that does not know the kind of picture. Reading and checking piece ids, areas, parents and children, the smallest piece that holds an area, the deepest piece that holds a point, the character map and character assignment. The dot plugin uses it too.
- `packages/plugin-svg`: logic (`src/geometry.ts`, `model.ts`, `svg.ts`, `read.ts`, `samples.ts`, `logic.ts`), screen (`ui/index.html`), tests (22 in `src/logic.test.ts`, 14 in `src/screen.test.ts`), browser checks (`check/screen.check.mjs` with a fake host, `check/core.check.mjs` with the real core and the real host screen).
- `aic.svg` was added to the three tests that compare the list of built-in plugins.

### 12.2 What was checked

- `npm test` 558 passed (514 before the implementation), `npx tsc --noEmit` passed.
- Values measured with the isolated runner on a picture with 2,000 parts (1024×1024): about 0.4 seconds for one read, about 0.1 seconds for the check, about 0.06 seconds for one operation. Within the 2 second limit of that time (10 seconds since 2026-12-16). The screen draws the same picture in about 0.2 seconds, and the parts list makes only the visible rows.
- In headless Edge, 15 steps with the fake host and 6 steps with the real core passed (the real core check later became 9 steps, section 12.4). With the real core, these were seen: starting from a sample, moving a part, a goal shape node left by the AI appearing on the screen, pointing at a part inside a group and sending a message that the AI reads with `read_selection`, and naming and keeping an area.

### 12.3 Decided during implementation

These are things section 11 did not decide, or that were changed.

- **Pivot.** When a part is first rotated or scaled without a pivot, the center of the part's area at that time is written in the record, and it does not move after that. If it were calculated again each time, moving just one part inside a group would shift the whole group. `pivot: null` sets it again to the current center.
- **Keeping the visible position.** When `part.order` moves a part to another group or `part.ungroup` breaks a group, the placement is calculated again so the position seen in the picture stays the same. If rotation and unequal width and height scaling are mixed so that it cannot be expressed as a placement, it is refused.
- **Parts counted in the limit.** Only parts newly shown in detail in that piece count toward the limit of 80. Parts already seen in an upper piece are written briefly and do not count.
- **Characters.** There are 87 characters, and the character from an upper piece is used below too. If they run out, it is `#`. If a group has a character, cells of parts inside it that have no character also get that character.
- **Size.** The picture is an integer from 1 to 4096. The lower bound for one side of the smallest piece is 8, so 512×512 goes to level 6 and 64×64 goes to level 3.
- **Number of list rows.** The top-level groups and nodes of the overview, and the nodes of a piece, are written up to 40 rows.
- **Line width.** For the area, half the width is added to every part that has a line (section 11.6 said parts with only a line).
- **Samples.** `icon` is a 64×64 rocket (13 parts, two groups), and `scene` is a 512×512 yard with a cat (52 parts, no names or groups).
- **Pressing.** The first press picks the outermost group, and pressing the same place again goes one level inward (section 11.7). The side panel shows the levels from outside to inside as buttons.
- **Tools.** Select (press for a part, drag for an area), point, move part, and pan the screen. There is no separate area tool.
- **Value of a move.** The new `move` is the current value plus the drag distance with the rotation and scale of the enclosing groups applied in reverse.
- **Selection after a change.** When the picked items are kept after redrawing, the basis of the selection (`rev`) is changed to the new revision and the overlapping parts are found again.
- `plugin-svg` imports `image-quad` by relative path. This is to avoid changing `package-lock.json`.

### 12.4 What remains and what was solved

**Solved (2026-11-18)**

- **Saving SVG files.** `svg: 'image/svg+xml; charset=utf-8'` went into the core's `OUTPUT_MEDIA`, and [Save as SVG file] is turned on. `check/core.check.mjs` saves with the real core and checks that the downloaded file is the same as what was kept.
- **When pointing at something the person just changed.** At first, when the person sent a selection right after changing the picture on the screen, the AI's `read_selection` described the state before that change. A picture the person had just started came out as "there is no picture", and a part just moved came out at its position before the move. The reason was that the selection description was given the state of the reader (the AI). By rawdev's decision, the core fixed this (commit b1fdc43, 032 section 3.4). Now the core passes to the plugin's `describeSelection` the same state as the person's screen: the AI's state with the changes of other participants that are not yet in the common history laid on top. It only reads and does not merge. The plugin describes the state it receives as it is, so the logic did not change, and the AI guidance gained "that description is the current picture the person sees, so it includes what the person just moved or made". In `check/core.check.mjs`, the step that had the AI do one operation first was removed, and two steps were added that check whether pointing and sending right after the person picks a sample and right after the person moves a part is described with the current picture (9 steps pass).
- The two new packages went into `package-lock.json`.

**Remaining**

- `capabilities()` reports all formats of `OUTPUT_MEDIA` regardless of the plugin. So `html` shows up on the SVG screen and `svg` on the HTML design screen. The screen checks only its own format, so there is no problem for now. It is for the core to decide.
- Looking at how to edit by moving up and down between pieces, and the effect of the character map, in a picture with more than 80 parts (section 12.5). Criteria 1 and 2 of section 10.4 were tried on the complex sample.
- rawdev to confirm: the limit of 80, the pass criteria of section 10.4, and the format of section 4.2.
- Not yet written in 999 or the list in `docs/ko/plugins/README.md`.

### 12.5 Results with a real AI (2026-11-18)

Item 6 of section 11.13 was done. A separate experimental core was started (port 4475, a separate data folder). The person's role was played with the same HTTP requests the screen sends, and the AI's role was played through MCP tools by Claude Sonnet 5.5, which did not know this conversation. The AI was given only how to call the tools and the person's words, and it could not draw the picture separately or read the code. Fable checked the results by eye in captured pictures.

**Criterion 1: read and name.** The person started the complex sample (52 parts, no names or groups) and said "find out what this picture is made of, and name each thing you recognize". In about 1 minute and 8 MCP calls, the AI made the ground (a part name), the sun, clouds, tree, house and cat (five groups), and all six were right. It told the person it was not sure about the chimney, the collar and the bell.

**Criterion 2: make the head bigger.** The person said "make the cat's head about 20% bigger". In about 2 minutes and one operation request, the AI picked out the 17 parts that make up the head (ears, head circle, inner ears, eyes, nose, mouth, whiskers), grouped them as a "cat head" group, and scaled it 1.2 times with the neck position (256, 296) as the pivot. It set the pivot after calculating from area values that scaling around the center would push the chin down to cover the body and the collar. It read again and confirmed that the area was inside the picture and the chin position was unchanged. It also looked right in the picture. It asked the person about the collar looking narrower than the head, and whether 20% meant length or area.

**What showed up**

- **It did not go down into pieces.** The 52 parts were within the limit of 80, so all were shown in detail in the one root piece, and the AI read only the root both times. This is as designed, and it is enough for the target (icons and 2D sprites). But the method of editing by moving up and down between pieces was not tested at this size. It must be checked separately on a picture with more than 80 parts.
- **It did not keep a goal shape node.** The AI guidance at that time said to always keep one when changing the overall shape (its name then was plan node), but the AI judged it unnecessary because it was an enlargement that ended in one step. The result was right. Seeing this, rawdev decided to keep one only for edits over several rounds (section 2), and the guidance and criterion 2 were changed that way.
- **The character map was hardly used.** The AI used it only as an aid to scan the large structure, and said calculating positions from area values was more accurate. One cell is 32×32, so small parts such as pupils or fruits are hidden in the map. It is the same result as the experiment in section 11.12. It will be checked again on a large picture.
- **The check was done with numbers.** The AI judged by the area values it read again after scaling. Since it did not see with eyes, it asked the person about look problems, such as whether the whiskers stuck out further past the body.
- **What made the test easy.** The part ids of the sample are consecutive per object (the sun is pt2 to pt10). The experiment in section 11.12 shuffled the ids, but the built-in sample is in drawing order, so they are not shuffled.
- **Two confusing messages were fixed.** When the AI read before the picture the person started was merged into the AI's state, it only said "there is no picture yet", and the AI nearly took it as an empty picture. It was changed to "your state has no picture yet. If changes by other participants are listed, the person has already started, so merge and read again". It was not clear whether a group could be made and enlarged in the same request, so a line using `$name` in the next operation was added to the example of `part.group`.

The tools used in the experiment (`aic.mjs`, `human.mjs`, `shot.mjs`) and the pictures were not put in the repository.

### 12.6 Manual and samples (2026-11-18, before commit)

Following rawdev's decision to split the plugin explanation into two levels (037, 999 section 4), `aic.svg` got a detailed manual and two samples.

- **Manual**: `packages/plugin-svg/docs/manual.md` (about 12,600 characters). It covers what makes up a picture, getting started, a tour of the screen, what the person does and what the AI does for each feature, how the AI reads by pieces and the character map, pointing and talking, naming, changing the overall shape and goal shapes, placement and pivots, the order of working together, the list of operations, value rules and limits, saving, and common sticking points.
- **Samples**: the history of real work on the experimental core was exported with `aic export-sample`. The AI's work was done with MCP tools, and the person's work was done by pressing the real host screen in headless Edge.
  - `samples/rocket-icon.json` (7 revisions, 20,162 characters): the person starts with the rocket icon on the screen, the flame group is stretched to twice its length downward only by giving a pivot, only the window pointed at changes color, a star is drawn in an empty place pointed at by dragging, and the AI reads a star the person moved, adds small stars, and groups them.
  - `samples/yard-cat.json` (11 revisions, 127,482 characters): 52 unnamed parts are grouped by object and named, the person fixes a name on the screen and keeps a flower bed label, a goal shape node is kept and the head group is scaled 1.25 times, the collar is widened after seeing in the character map of the lower piece `q.3.2.2` that the larger head sticks out beside the collar, the goal shape is removed, three flowers are drawn where the label points, and only one flower the person picked inside a group is enlarged.
- **Checks**: `aic plugin pack` passed, `npm test` 763 passed, the type check passed. On a restarted core, `list_plugins` reported the manual and the two samples, `read_plugin_manual` gave the manual and the reading text of the two samples, and they appeared under [Manual] and [Read sample] in the plugin window of the host screen.
- **AI guidance**: `aiGuide` has no sentences that assume another plugin, so it was not changed.
- **Confirmed for the first time this time**: two things not used in section 12.5 were used. In an edit over several rounds, a goal shape node was kept and removed, and the character map of a lower piece showed something easy to miss with numbers alone (the head sticking out past the collar). But the AI role in these samples was played by the session that built this plugin, so whether an AI seeing it for the first time uses the same method must be checked separately.
- The text from reading the picture does not stay in history, so it is not in the samples. Which pieces the AI read is written in the manual.

### 12.7 Results of the first real use, and the send box (2026-11-18, before commit)

rawdev and Fable used 0.1.0 for real work for the first time. They made the logo of the AIC application (64×64, two overlapping speech bubbles with the side profiles of a person and an AI at the two edges) and uploaded it as the application logo on GitHub. rawdev's verdict was "this plugin is good, isn't it?".

- **What showed up**
  1. A selection that was only picked does not reach the AI. rawdev picked with [Select] and said "the selected side" in the conversation, but the AI could not read it, drew by guessing, and got it wrong once. The send button was at the bottom of the side panel, so it did not stand out, and there was no mark saying it had not been sent.
  2. Saving was SVG only, so it could not be used right away where PNG was needed (the GitHub logo).
  3. The AI cannot see the result it drew as a picture. Positions were checked with the character map, but the shape and how it looks at a small size were checked by making an SVG with the same values separately and looking at an image of it.
  4. The picture size cannot be changed after starting.
  5. The arc command (A) of path is not accepted. The refusal text explained how, so it was fixed in one try.
  6. While the AI was changing the picture, the person spoke about the earlier picture, and the AI read that as being about the picture after its change. It was undone in one step with restore.
- **Fixed (rawdev's instruction)**: item 1. "Talk with this selection" in the side panel was removed, and a send box (`#talkBar`) was put right under the picture, always visible. Before picking, the button is off and it says "Only picking does not let the AI know". After picking, it shows what was picked and "Not sent to the AI yet", and the border gets darker. It sends even with an empty message (the core accepted selections without a message from the start; the screen did not tell people that). Enter in the message box also sends. The button name changed from [Send selection and message] to [Send to AI]. The other plugins (HTML design, HTML slides, mind map) keep the earlier name.
- **Overlap on narrow screens (below 900px)**: after the send box was added, on rawdev's screen the guide text under the picture overlapped "Picture" in the side panel. The reason was that on narrow screens the height of `#stageBox`, which wraps the picture area, was fixed at 62vh, so the content overflowed by the height of the send box. On narrow screens, only the picture area (`#stage`) now has a fixed height (50vh, at least 260px), and the send box and guide text continue below it. On wide screens with a short window, `#stageBox` scrolls, and the minimum height of the picture area was lowered from 320px to 240px. The real screen was opened at window sizes 1100×560 and 1500×620 to confirm the areas do not overlap.
- **Checks**: 15 in `src/screen.test.ts` passed (one send box test added), and 15 in `check/screen.check.mjs` and 9 in `check/core.check.mjs` passed in a real browser.
- **Not fixed**: for item 2, the plugin screen is a sandbox and cannot download on its own, and the core output takes only text, so the host and the core must accept PNG. Item 3 and "letting the AI read what was only picked" are also for deciding with the core. Items 4 and 5 mean changing the logic (`src/logic.ts`), so they are decided separately.
- **Later (2026-11-18)**: item 2, item 3, and "letting the AI read what was only picked" were built by the core, and the plugin was adjusted (section 12.9). What remains is items 4 and 5.

### 12.8 Picking several (2026-11-18, before commit)

Two things rawdev decided after using the send box.

- **Picking alone does not wake the AI (the current way is kept).** Each time the AI wakes, it uses a turn, and on each turn the whole conversation goes back in as input. But a person presses very often, to look around the picture or to move things directly. And what was only picked does not say what the person wants done. The AI is woken only when [Send to AI] is pressed.
- **Several things can be picked together.**

**How to pick**

- After picking one with [Select], pressing another part while holding Shift (Ctrl, and Command on a Mac, work the same) adds it to what is picked. Pressing a part already picked takes it out. Pressing an empty place with Shift does not clear what is picked. Rows of the parts list are added and taken out the same way. Pressing a name under "Parts picked together" in the side panel also takes it out. When only one is left, it is the same as picking one.
- When pressing with Shift in the picture, the part to add (`addPick`) is the outermost of the groups that wrap the pressed shape that does not contain an already picked part. So when something elsewhere is picked, the outermost group is added, and when you have gone inside a group and picked one part, pressing another part of the same group adds that part.
- A group and parts inside it are not put in together. If a group that wraps the part being added, or a part inside it, is already in, that one is taken out and the new one put in. This keeps inner parts from being moved twice when moving them together.
- Up to 200 at a time (the limit on the number of records in a selection the core accepts).

**What is sent to the AI**

- The format name of the selection content stays `aic.svg/selection-1`, and `parts` was added to `kind`. `parts` holds the part ids in the order they were picked, and `labels` holds their names at that time. `records` holds those part ids. Selections kept earlier (part, area, point) are still read as before.
- `describeSelection` of the logic writes "N parts pointed at together" with the current values of each part, and then the area and piece that hold all of them and the nodes that overlap. For an area selection, it says to ask the person which of the overlapping parts is meant, but parts picked together were each pointed at by the person, so it writes that all of them are targets (`targets`). A removed part is written as removed. The AI guidance gained "if several parts were pointed at together, all of them are targets".

**Editing together on the screen**

- Dragging one of the picked items with [Move parts] moves all of them by the same distance. Each part is wrapped by different groups, so the difference in `move` is calculated separately, and the `part.place` of each part is put into one operation (undo takes them back together).
- The color boxes at the top apply to all picked shapes (one operation). Lines have no fill, so fill is changed while skipping lines. Groups are skipped.
- The box for giving a name and the box for typing a color appear only when one thing is picked, because names differ per part.
- When reading again, removed parts among those picked are taken out and reported.

**Not done**

- Adding the parts overlapped by a dragged area to what is picked, and grouping the parts picked together directly on the screen (`part.group`), were not included. Grouping is done by telling the AI in words.
- The version number stays 0.1.0, because this version has not been released yet.

**Checks**

- Parts picked together were added to the selection description test in `src/logic.test.ts`, and one test for picking several was added to `src/screen.test.ts` (16). In a real browser, 16 steps of `check/screen.check.mjs` (pressing with Shift in the picture, sending together, dragging to move together, adding from the list) and 10 steps of `check/core.check.mjs` (the real core keeps it and the AI reads both as targets with `read_selection`) passed.
- Both check scripts now surely close the browser when they end (`Browser.close`). On Windows, `kill` alone left Edge running, and the next run attached to the old browser on the same port, so later steps went wrong. The check scripts of other plugins work the same way, so the same thing can happen there (this session did not fix them).

### 12.9 What was only picked, saving PNG, viewing as a picture (2026-11-18, before commit)

The three things left in section 12.7 for deciding with the core were requested from the core session at rawdev's instruction. rawdev decided to do them, and the core built them (032 section 30 items 10 to 12, plugin-guide sections 3.6 and 4.4). The plugin only adjusted the screen. In the logic, only two sentences of the AI guidance changed.

- **What was only picked (`setPick`).** When the core states `capabilities().conceptPick`, the screen calls `setPick({ base, payload, records })` each time the picked items change (a press, adding or removing with Shift, finishing an area drag, a point), and calls `setPick(null)` when they are cleared (`notePick`). The shape is `shareSelection` without `role` and `said`. It does not wait for an answer.
  - It is called after reporting that drawing is done (`rendered`), because the basis must be the revision that screen drew.
  - When only the drawing basis (`rev`) changed on a re-read, it is not reported again. The core records when something was picked, and this keeps that time from being recorded anew every time the AI edits. If what is picked changed while reading again (a removed part dropped out, the parts overlapping an area changed), it is reported.
  - A sent selection is not reported. The core clears what was picked on the same screen, and the sent selection takes its place. If something else was picked while waiting to send, that is reported again.
  - It is not called on a view only screen or on an old host without `conceptPick`.
- **Text of the send box.** "Only picking does not let the AI know" is no longer true, so when `conceptPick` exists it says "Even if you only pick, the AI reads it when you talk in the chat window. To tell a waiting AI right away, send here", and after picking it says "When you talk in the chat window, the AI reads this. To tell a waiting AI right away, press [Send to AI]". Marking unsent items with a dark border is now done only on old hosts. The decision that picking alone does not wake the AI (section 12.8) stays.
- **Saving PNG.** The size box and [Save as PNG] appear only when `capabilities().output` has `png`. Sizes are 1, 2, 4 and 8 times the original size (`scale`) and long side 256, 512 and 1024 (`size`). Multiples where the longest side would pass 4096 are left out of the list. At first, a picture whose longest side is under 512 gets long side 512, and otherwise the original size is picked. Turning the picture into pixels is done by the core (resvg).
- **Viewing as a picture.** The AI gets the current picture with MCP `read_image` and looks at it. The plugin has nothing to do. "After editing, check overlaps and proportions with read_image" was added to the AI guidance. The manual explains how to use it.
- **Checks**: 18 in `src/screen.test.ts` (two tests added, for what was only picked and for saving PNG). 12 steps of `check/core.check.mjs` passed with the real core and browser. It was seen that the AI reads what was only picked with `read_selection`, that adding with Shift changes it to several, that clearing makes it disappear, that a sent selection stays as it is, and that pressing PNG downloads a 512×512 RGBA file identical to the bytes the core kept. 16 steps of `check/screen.check.mjs` (imitating an old host) also passed.

### 12.10 Simple screen (2026-11-24, before commit)

About the core screen, rawdev said "the current screen shows all information on the screen. If possible, handle it with icons and hidden menus and make the screen bigger" (032 section 34, commit df4e483), and passed on that plugin screens should also be kept as simple as possible in the same direction. Four reductions for this screen were proposed, and rawdev decided to do all four. No features were removed. Only the way they are shown changed. The logic (`src/logic.ts`) and the contract with the core did not change.

- **The top row is a single row of icons.** The four tools ([Select], [Point], [Move parts], [Pan]) and [Fit to screen] became icon buttons. The name is in `aria-label`, and what it does is in `title`. The piece grid and node view went into the [View] menu, and [Save as SVG file], the PNG size and [Save as PNG] went into the [Save] menu. A menu opens under its button, only one opens at a time, and it closes when you press elsewhere, press Esc, or press save. The only text always visible is "Fill" and "Stroke" by the color boxes, and the zoom ratio. The icons are fixed line drawings, made with `createElementNS` like the overlays (no input from the person goes into them).
- **The right panel starts hidden.** [Parts and info] at the right end of the top row opens and closes it (`setSide`). Picking in the picture does not open it by itself (if the panel opened on every press, the picture size would keep changing). While it is hidden, the parts list cannot scroll, so when it opens it scrolls to the row of the picked part. The plugin screen is a sandbox and cannot use browser storage, so the open state goes back to the start when the screen is reloaded. To remember it as the core screen does, the host would need a call that keeps the screen state (not requested).
- **Tool help shows only when turned on.** The two or three sentences that were always under the picture were hidden, and turning on the question mark ([Tool help]) shows what the current tool does, how to move the view, and how the AI learns what was picked. Hovering the mouse over a tool button also shows that tool's help. The guidance that was in the send box before picking ("Even if you only pick, the AI reads it when you talk in the chat window", and on old hosts "Only picking does not let the AI know") moved here.
- **The send box shows only when something is picked.** If it took its own space under the picture, the height of the picture area would change each time it appeared and disappeared, and the picture would be fitted again. Then pressing the same place again to go one level inward would press a different place. So it floats over the picture area (`position: absolute` inside `#stageWrap`; it is not put inside the picture area so that pressing the box is not read as pressing the picture).
  - So that the floating box does not cover the bottom of the picture and block pressing the parts under it, fitting to the screen (`fit`) leaves the bottom 110 pixels (`TALK_ZONE`) empty. On a screen that cannot send, or in an area lower than 270 pixels, the whole area is used.
  - When something the person zoomed in and picked lies at the bottom of the picture area, the box floats at the top instead (`talkAt`, `data-at`). This is set once when picking, and not changed while the view is moved.
  - A [×] that clears what was picked is at the right end of the box.
  - On screens that cannot send (a view only screen, an old host that cannot accept selections), it does not float. The labels over the picture say what was picked, and the reason it cannot send is in [Tool help]. That it is a view only screen is known from "View only" in the top row.
- **What is not hidden (rawdev 2026-11-24: "The key is to keep it concise but show the information that is needed. Information that must be seen at a glance must be shown").** On this screen, what must be seen at a glance is the current picture (the picture itself and its size), the chosen tool, the zoom ratio, what is picked, nodes, whether it is a view only screen, and why an operation was refused. The picture size ("64×64") was only in the right panel, so it was added to the top row, always visible (hovering shows the number of parts and nodes). What is picked is shown by the border and labels over the picture, and by the send box. The view starts with node view turned on, so nodes left by the AI are visible over the picture without opening the right panel. Refusals and save results appear as notice text. What is only in the right panel (area numbers, the piece it fits in whole, naming, typing colors as text, the parts list, the node list) is looked up when editing, so it starts hidden. Nothing new appears in the hidden panel that a person would miss, so the button has no separate mark.
- **Position of notice text.** The notice that appeared at the bottom center of the screen covered [Send to AI] in the floating send box, so the button could not be pressed while the notice was showing (found in a real browser check). The notice moved to just under the top row, and presses pass through it (`pointer-events: none`). It sits on a lower layer than the top row so it does not cover open menus.
- **Checks**: 19 in `src/screen.test.ts` (one simple screen test added, and the send box, only picked, and edit permission tests adjusted to the new screen). 17 steps of `check/screen.check.mjs` and 12 steps of `check/core.check.mjs` passed in a real browser. The new step "simple screen" actually presses to check that at first the top row is 40 pixels or less and the picture area uses the whole window, that when picking, the picture area and picture do not move and the send box does not cover the picture, that [Parts and info] opens and closes, [Tool help], and that menus open and close with Esc and with pressing outside. Both check scripts find icon buttons by name (`aria-label`), and keep the right panel open for steps that look at side panel text.

### 12.11 Viewing only one part of the picture (2026-11-25, before commit)

This is "one piece is one picture of a set size", left as a later item in section 7.3. The core's `read_image` began to accept the viewing condition `view` (032 section 30 item 13, core commit b41c66a), and rawdev said "build it" (2026-11-25). The core passes `view` as it is in `renderOutput(state, { format, revision, view })`, and the plugin sets its meaning.

- **Four accepted views.** They are stated in `views` of `describe()`. The field names follow the core's recommendation (piece, region, node) and are the same as in the PNG picture plugin.

  | View | Field | What is shown |
  | --- | --- | --- |
  | Piece | `piece` (q, q.2.3) | The area of that piece. The id is the same as the piece read as text (the scope of read_concept) |
  | Rectangle | `region` ({ x, y, w, h }) | The rectangle given |
  | Part | `part` (pt number), `alone` | The area of a part or group plus a margin around it. If `alone` is true, only that part and the groups that hold it are drawn |
  | node | `node` (nd number) | The surroundings of the rectangle, piece or point the node points to. The node itself is not drawn |

- **Margin (`margin`).** All four accept it (in picture units, 0 to 4096). For a piece and a rectangle, it is 0 if left out. For a part or node, you cannot tell where it is if only it fills the view, so if left out, 10% of the long side (at least 1) is added, and it is widened so the short side is not smaller than one eighth of the long side or one side of the smallest piece (8). Even a single thin line gets enough area to be recognized. A node that points to a point has no area, so it is treated as a square of one eighth of the picture's long side (at least 16).
- **Limited to inside the picture.** After adding the margin, only the part that overlaps the picture is returned. If nothing overlaps, it is refused. A part placed outside the picture is not visible in the saved file either, so the refusal text says it is not visible.
- **Why `part` is separate from `node`.** In the core's recommendation, node is a record id. On this screen, parts (pt) and nodes (nd) are different things, and the AI guidance also names them separately, so the fields are split. If they are swapped (a piece id in part, a part id in node), the refusal text names the right field.
- **`alone`.** For looking at a part whose shape is hidden by parts covering it. Only that part, the parts inside it, and the groups that hold it (kept because they carry placement) are drawn. The other parts of the group are left out.
- **Refusals.** The plugin checks the values. A target that does not exist is TARGET_NOT_FOUND, a wrong kind, range or combination is INVALID_INPUT, and an empty group is INVALID_STATE. It does not skip unknown values and return the whole picture. The format (anything not svg) and a missing picture are checked before the viewing condition.
- **Implementation.** The calculation is all in `src/view.ts` (`VIEWS`, `viewTarget`). `svgText` takes the visible rectangle and the list of parts to draw, and returns `width`, `height` and `viewBox` for that part. Parts outside the area are still written as they are (a thick line can reach into the area, and parts are limited to 2000, so there is no need to cut them). The file name is `<name>-view.svg`, and the description line and `basis.view` say what was shown. The screen and saving do not use `view`, so nothing changed there.
- **How the AI knows.** The views of `describe_document`, and one paragraph of the AI guidance (aiGuide): look at the overall shape without view, and for details go down using the same piece ids read as text.
- **Worth noting.** The core's response text holds only the viewing condition and the original size of the SVG. When looking at parts and nodes with a margin, the exact position of the visible area is not in the response (it can be calculated with the margin rules). If the core gets a way for a plugin to add a line to the response text, `basis.view.label` will be put in as it is.
- **Checks**: 6 in `src/view.test.ts` (stated views, piece and rectangle, part and alone, node, 24 refusals, the pixels of a PNG received through the core's `ConceptScreens.readImage`, and two refusals). The yard sample (512×512, 52 parts) was received as the whole picture, piece q.3, q.3.2, a rectangle, a part, and that part alone, and checked by eye.

### 12.12 Guide text in English, name SVG Image (2026-11-25, 0.1.2)

The registration site is run in English, so following the rule that all plugin guide text is written in English (999, the plugin guide), the text was translated. rawdev said "translate now", and for the name "change it too" (passed on by the core session).

- **What was translated.** The manual, sample titles and introductions in the manifest, aiGuide, markGuide and operation descriptions of describe, the views description, operation result summaries, refusal and check sentences, the text of read_concept, all screen text (buttons, notices, aria-label, title, placeholder), and the reason the screen writes in canvas.start. The name (title) is "SVG Image". The html lang of the screen is en.
- **Words.** The pieces made by splitting into four are written as piece (matching the guide and the field name `piece` of the viewing condition). "tiles" written earlier in the introduction was also changed to pieces. Part is part, group is group, shape is shape, area is area, label is label, goal shape is target shape, placement is placement, pivot is anchor point.
- **Names the AI writes.** aiGuide says "write names of parts, groups and nodes in the language the person uses, and do not change them to English because the guide is in English", and a test checks this sentence.
- **Left in Korean.** The part names inside the built-in sample pictures (changing them would make the same sample version produce a different picture), the records in samples/*.json, the README body, code comments and test names. Where the text quotes Korean phrases produced by the core (`[설명서]`, "화면에서 지금 고른 것(보내지 않음)", "보기 {…}(…)", "아직 공통에 들지 않음", "저장한 파일"), the Korean was kept with the English meaning in parentheses. The color boxes on the screen still accept "없음" as none, as before.
- **Korean that comes from outside this plugin.** The refusal sentences of `packages/image-quad`, which checks piece ids ("조각 id … 의 모양이 틀렸다", meaning the shape of piece id … is wrong, and "가장 깊은 단계는 N 다", meaning the deepest level is N), and the quadrant names are also used by the PNG and animation plugins, so they were not changed. read.ts keeps its own English table of quadrant names.
- **Checks**: plugin tests 47, check/screen.check.mjs, check/core.check.mjs (AIC_PORT=4591), tests/conformance/icon.test.ts 2, tsc, and aic plugin pack (9 files) passed.
- **0.1.3 (2026-11-25).** The README goes into the bundle uploaded to the site, so its body was also translated into English (rawdev: "translate it"). 0.1.2 was already on the site, so the version went up to 0.1.3. Plugin tests 47, tsc, and aic plugin pack passed.

### 12.13 Moving the send box to the top (2026-11-25, 0.1.4)

rawdev told the core session "make the send-to-ai window appear when each plugin selects a specific node or selects a work area" and "the send to ai window is at the bottom of the screen so it's hard to see. If possible put it at the top", and the core session passed this on. Since section 12.10, aic.svg already showed the send box as soon as something was picked, so only the position changed.

- **It floats at the top.** The send box (`#talkBar`) floats at the top of the picture area, just under the top row. If what is picked is within the top 110 pixels of the picture area and the bottom is free, it floats at the bottom so it does not cover it (`data-at="bottom"`). This reverses "usually bottom, top if it covers" of section 12.10.
- **The top is left empty when fitting to the screen.** `fit()` leaves empty the top 110 pixels where the send box floats and fits the picture below them (only on screens that can send). So in a fitted picture, picking the topmost part is not covered by the box.
- **Hidden while dragging.** While dragging to move parts or dragging to select an area, the box is hidden (`visibility: hidden`), and it shows again on release. This matches "it does not appear during other actions" of mind map 0.1.4. It is not hidden for drags that move the view (the pan tool, Space, the middle button).
- **Notices go to the bottom.** In section 12.10, notices moved to just under the top row so they would not cover the button of the send box that floated at the bottom. Now the box floats at the top, so notices went back to the bottom center of the screen. Presses still pass through notices (`pointer-events: none`).
- The matching lines of the manual and README were fixed. The version is 0.1.4, and dataVersion stays 1.

### 12.14 Screen text in the host's language (2026-11-25, 0.1.5)

In the core session, rawdev decided to add a language choice (Korean, English) to the AIC screen. rawdev said "put it in" for the host telling plugin screens the language, and "start" for putting Korean text into the official plugin screens (passed on by the core session; the contract is in 701b538 and plugin guide sections 3.7 and 4.4).

- **How the language is known.** The screen reads `language` of `capabilities()` once at the start. `"ko"` means Korean, and any other value or none (an old host) means English. When the person changes the language, the host opens the screen again. The top row and side panel are built in English before the response arrives, so for Korean they are built again at that point.
- **Method.** The English text in the code is the original and goes through `t('English text', { name: value })`. Korean is looked up in the dictionary `KO` (from English original to Korean) inside the same index.html, because the screen cannot read outside files. Text whose English form changes with a number uses `tn(n, one, other)`. Tables set up at the start, such as tool names and descriptions, were changed to go through `t()` when called.
- **Kept in English.** Text made by the logic (operation result summaries, refusal sentences, sample titles and introductions, the reason the picture was started), the reason the screen writes in `canvas.start`, the labels of the selection sent to the core, names of parts and nodes, and error sentences from the host. These are text the AI reads, and the logic does not know the language. The manifest, manual and samples stay in English too.
- **Korean text.** The screen text from before the English translation (before section 12.12) was used, and only text added after that was newly written.
- **Tests.** `src/screen-lang.test.ts` checks that every English original given to t() has a Korean entry, that there are no unused entries, and that the `{name}` slots are the same in both languages. The screen test opens in Korean and checks that buttons show in Korean and that the reason of canvas.start is in English. check/core.check.mjs, which starts the real core, starts it with `language: 'en'`, because a core where no language was ever picked answers in Korean.
- The version is 0.1.5, and dataVersion stays 1.

### 12.15 Removing the role menu from the send box (2026-11-25, 0.1.6)

In the animation session, rawdev said "Can't the 2 be told apart by the words sent to the ai? I'm not sure a menu is really needed." To the core session's proposal to remove the menu and keep the role value as an optional field set by the screen, rawdev said "do the role issue as recommended" (passed on by the core session; core caae588, 032 section 30 item 1, plugin guide section 4.4).

- **The menu is removed.** Only the message box, [Send to AI] and [×] stay in the send box. Whether it is a place to change or a place to refer to, the person tells in words. The core's AI guidance says "the role is the screen's default, and the person's words in the selection come first". The three dictionary entries (role menu name, place to change, place to refer to) were also removed.
- **role always sends `change`.** It is not removed, because hosts before core 0.3.0 refuse a selection without role.
- In the manual, "pick a place to change or a place to refer to" was changed to "if you point only for reference, say so in words". The screen test checks that the send box has no menu and that role is change. The version is 0.1.6, and dataVersion stays 1.

### 12.16 What to read when (2026-11-26, 0.1.7)

Seeing that the AI usually reads with read_image in the mind map, rawdev said "read image is good, but read contents is good too. Can they be mixed appropriately? This is something the person who makes the plugin should propose." (passed on by the core session; core 5952746, 032 section 38.1 item 7, plugin guide section 3.7). rawdev decided this plugin's proposal with "fix it as proposed".

- **Measured values.** In the built-in samples, a text read with no scope is 3,641 characters for the rocket icon (about 900 tokens), 7,740 characters for the yard and cat (52 parts, about 1,900 tokens), and 2,000 to 2,700 characters for one piece. For pictures, by Claude's formula (width × height ÷ 750), 512 is about 350 tokens, 256 is about 90 tokens, and 1024 is about 1,400 tokens. In this plugin, a picture at the default size is cheaper than the text overview. Still, the ids for operations, exact positions and colors are only in the text, so a picture alone is not enough to edit.
- **Split.** Content is read as text (read_concept) before editing. The shape is looked at as a picture (read_image) only after adding, removing or moving parts or changing their size or shape, and when the person asks how it looks. It is not looked at after changing only names, nodes or colors (for colors, only when contrast is a concern). The whole is viewed at the default size, and small areas are viewed with view, not by raising the size. During many edits, only the edited pieces are viewed with view, and the whole is viewed once at the end. If the person asks about the shape first, the picture is looked at first.
- **No readContent.** Text and pictures already read the same area with the same piece ids, so guidance text is enough for mixing them. Giving the text and picture of the same area at once would save only one call, the amount read would be the same, and the AI would have three reading methods to choose from.
- Two sentences of aiGuide were fixed, and a test checks three sentences. The same content was written in the "How the AI reads the picture" section of the manual. The version is 0.1.7, and dataVersion stays 1.
