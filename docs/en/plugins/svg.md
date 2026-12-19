# SVG image plugin design (aic.svg)

> English translation of [the Korean original](../../ko/plugins/svg.md). The Korean file is the source.

The SVG image (`aic.svg`, screen name "SVG Image") is a concept screen where people and the AI look at and edit one small SVG picture together, such as an icon or a 2D sprite. People point by clicking parts or dragging areas on the screen in the browser while they talk, drag parts to move them, and change colors and names. The AI reads the picture as text through MCP tools (`read_concept`), sees its shape as a picture (`read_image`), and edits it with operations. The folder is `packages/plugin-svg`, the current version is 0.1.8, and `dataVersion` is 1.

This document describes only the current shape. Why the picture is read in pieces split into four, why the work started with SVG, and the piece reading experiments and the results with a real AI are in [Image editing plugin ideas](image-editing.md) (the scope of the first version in section 10, the detail design in section 11, the implementation and later changes in section 12). The screens that use the same piece code are [PNG picture](png-editing.md) and [Animation](animation.md). The detailed manual that people and AI read together is `packages/plugin-svg/docs/manual.md` (English).

## 1. What the screen does

- There is one picture, divided into parts. A part is one shape (rectangle, circle, ellipse, line, polygon, curve) or a group that holds several parts. Every part has an id that does not change.
- A place kept with a name is a node. A node points to an area, a point or a piece.
- The AI reads the picture from the top down in pieces split into four, moving between the overall shape and the details. It names the objects it recognizes and bundles several parts into groups.
- People talk while pointing at a part by clicking it or at an area by dragging. A named place points to the same thing in later conversations too.
- Work starts from one of two built-in samples or an empty picture, and the result is saved as an SVG file. PNG files are made by the core by drawing the SVG.

Not included: text shapes (`text`; the area text takes depends on the font, so the logic cannot compute it), gradients and shadows, the arc command of curves (`A`), importing outside SVG files, changing the picture size after starting, and several scenes and motion (motion is the job of [Animation](animation.md)). PNG editing was not put in this plugin but made separately as `aic.png`. Turning a PNG into SVG gives parts that are color blobs rather than objects, which loses the strength of SVG that parts are easy to pick one by one ([999 section 4.6](../history/999_decisions.md)).

## 2. record

| Kind | id prefix | Content |
| --- | --- | --- |
| `canvas` | `cv` | One picture. `width`, `height` (whole numbers from 1 to 4096, never changed), `source` (sample id, version, digest and title if started from a sample, null for an empty picture), `reason` (why it was started) |
| `part` | `pt` | One part. A shape or a group |
| `node` | `nd` | A place kept with a name |

**Part fields.**

| Field | Meaning |
| --- | --- |
| `kind` | `shape` or `group` |
| `name` | Name. May be empty. Up to 100 characters |
| `parent`, `order` | The containing group (top level if none) and the order among siblings. Later in order is drawn on top |
| `shape` and shape values | `rect` (x, y, w, h, rx), `circle` (cx, cy, r), `ellipse` (cx, cy, rx, ry), `line` (x1, y1, x2, y2), `polygon` (points), `path` (d). Groups have none |
| `fill`, `stroke`, `strokeWidth`, `opacity` | Fill color, stroke color, stroke width, opacity. Colors accept only `#rgb`, `#rrggbb`, `#rrggbbaa` and `none`. Groups have only `opacity` |
| `place` | Placement. Move (`move`), rotate (`rotate`, degrees, clockwise), scale (`scale`, negative flips), pivot (`pivot`). A group's placement applies to all parts inside it |

- **A part is itself something to talk about.** It has an id and a name, so no separate node is made to point to a part.
- **Why groups are needed.** Doing "make the head bigger" by editing the values of seventeen parts one by one is error prone. If the head is a group, only the group's scale is edited. In the experiment, all three AIs wrote that "without group information they had to guess from positions where the head ended" ([image-editing.md section 11.12](image-editing.md)).
- **Pivot.** When a part is rotated or scaled for the first time without a pivot, the center of the part's area at that moment is written in the record, and after that it does not move. If it were computed again every time, moving one part inside a group would push the whole group. Giving `pivot: null` sets it again to the current center.
- Positions are in picture units, and y grows downward.

**Node fields.** Name (`name`), use (`use`), where it points (`at`) and a note (`note`, up to 1000 characters).

- `use` is `label` (a name tag on something recognized) or `goal` (a target shape set when editing over several steps). The screen draws labels with solid lines and target shapes with dashed lines. The AI removes `goal` nodes when it finishes editing.
- `at` is one of an area (`region`, x, y, w, h), a point (`point`, x, y) or a piece (`piece`, `q.2.3`). It is a position, so it stays at that position even when the picture is edited.

**Limits.** 2,000 parts, 4,000 characters for a `path`'s `d`, 200 vertices for a polygon, and absolute values up to 100,000 for positions and lengths. Values far outside the picture are treated as mistakes.

## 3. Operations

The people's screen and the AI use the same operations.

| Operation | Input | What it does |
| --- | --- | --- |
| `canvas.start` | `sample`, or `width` and `height`, `reason` | Starts with a built-in sample or an empty picture. Done only once |
| `part.add` | shape kind and shape values, colors, `name`, `parent`, `above` or `below`, initial placement | Adds a shape part. Without a position it is drawn on top |
| `part.set` | `part` and the fields to change | Changes only the fields given. The shape kind cannot change. For groups, only name and opacity |
| `part.place` | `part`, `move`, `rotate`, `scale`, `pivot` | Sets the placement. Changes only the fields given, and values are set, not added |
| `part.group` | `parts`, `name` | Puts several parts in the same place (the same group or the top level) into a new group. The group is made where the topmost of those parts was |
| `part.ungroup` | `part` | Breaks a group and leaves the parts inside as they look. The group's placement is copied onto the parts inside |
| `part.order` | `part`, `parent`, `above` or `below` | Changes the drawing order or the containing group. The position seen in the picture stays the same |
| `part.remove` | `part` | Removes a part. For a group, the parts inside too |
| `node.add` | `name`, `use`, `region` or `point` or `piece`, `note` | Keeps a node |
| `node.set` | `node` and the fields to change | Changes only the fields given |
| `node.remove` | `node` | Removes a node |

- `part.place` values are set values so that the same request applied twice gives the same result.
- When `part.order` moves a part into another group or `part.ungroup` breaks a group, the placement is computed again so that the visible position stays the same. If rotation and a different scale across and down are mixed so that it cannot be expressed as a placement, the request is rejected.
- Parts made in the same request get a `$name` through `as` and are pointed to in `part`, `parts`, `parent`, `above` and `below` of other operations. Names and notes are plain text and do not use marks in text.
- The logic reads a `path`'s `d` and writes it again. The commands accepted are M, L, H, V, C, S, Q, T, Z and their lowercase forms. Arcs (`A`) are not accepted because computing their area is complex, and the rejection message says to write them with C or Q.
- Dragging a part on the screen sends `move` of `part.place`, and choosing a color sends `fill` or `stroke` of `part.set`. Moving several together puts one `part.place` per part into a single operation so that they are undone together.

**Checks (`validate`).** Rejects with `second_canvas` if there are two pictures, `no_canvas` if there are parts or nodes without a picture, `too_many_parts` if parts exceed the limit, `bad_canvas` if the picture size is wrong, `bad_part` if a shape value, color or number is wrong, `bad_node` if a node's place is wrong, `dangling_ref` if the containing group does not exist, `wrong_ref_type` if the container is not a group, and `group_cycle` if a group is inside itself. The group that holds a part (`parent`) is the only reference.

## 4. Pieces and reading as text

**Pieces.** A piece comes from splitting the picture into four again and again. The root piece is `q`, then `q.1` (top left), `q.2` (top right), `q.3` (bottom left) and `q.4` (bottom right), and below that they are written like `q.2.3`. Pieces are not stored; they are computed from the picture size. The smallest piece side has a lower limit of 8, so 512×512 goes to level 6 and 64×64 to level 3. Piece computation and the letter map are in `packages/image-quad`, which knows nothing about the picture kind. A plugin cannot load other code while running, so it is bundled in at build time.

**The logic computes the area of parts.** Rectangles, polygons and lines get their area from their vertices, circles and ellipses from points placed around their edge, and curves from points placed on each segment, and then placements are applied in order. Parts with a stroke get half the stroke width added. Having the screen measure and report would mean the AI cannot read it while the screen is closed. Even for a picture with 2,000 parts, one read takes about 0.4 seconds, within the limit (2 seconds).

**Ranges of `read_concept`.**

| Range | What it returns |
| --- | --- |
| none | The picture size, the number of parts, the deepest level, a list of top-level groups and nodes (up to 40 lines), and a read of the root piece `q` |
| piece id (`q.2.3`) | A read of that piece |
| part id (`pt12`) | That part's shape values, placement, the area it takes, and the smallest piece that holds it whole. For a group, the list of parts inside |
| node id (`nd3`) | That node. An area node also comes with a read of that area as if it were a piece |
| picture id (`cv1`) | The same as no range |
| list | Several of the above. Up to 20 at a time |

When there is no picture, giving a range is rejected with `TARGET_NOT_FOUND`, with a notice to do `canvas.start` first.

**The text of a piece read.** The order is as follows.

1. The piece's level, area, parent piece and its position within it.
2. Parts newly shown in detail in this piece. Parts that overlap the piece (a group counts as one) are shown in detail, largest first, up to 80. For each part it writes the id, name, shape values, colors, the area it takes, and whether it continues outside the piece.
3. Parts already shown in detail in an upper piece get one line each with only id, name and shape kind, and do not count toward the limit of 80.
4. A summary of small parts not shown in detail. Parts with the same shape and color are gathered, with their count and the pieces they are in.
5. Nodes that overlap this piece.
6. The letter map. The piece is split into 16 cells across and down, and each cell shows the topmost part there as one letter. Cells covered by small parts not shown in detail are `+`, and empty cells are `.`. There are 87 letters, and `#` when they run out. The letter a part got in the piece where it was first shown in detail is used again in the pieces below.
7. The four pieces below. For each, the number of parts, whether it has parts not shown in detail here, and whether it is empty.

**Why the limit is a number of parts.** For pictures with tens of parts, reading the whole SVG source gave the same answers and was the fastest. So the limit is set by the number of parts, not by size, so that pictures with fewer than 80 parts (the target icons and simple sprites) are read whole in the root piece alone. Only large pictures go down into pieces. The amount the AI gets at once stays steady ([image-editing.md section 11.12](image-editing.md)).

The JSON the screen draws contains all the parts and nodes of the whole picture regardless of the range. The screen always draws the whole picture, and the piece grid is computed with the same code and shown on top.

## 5. Seeing it as a picture

The AI gets the current picture as PNG with MCP's `read_image`. The core makes it by drawing the SVG of `renderOutput`. Text and picture are divided like this (0.1.7, rawdev 2026-11-26).

- **Content through text.** Part ids and exact positions and colors are only in the text, so read with `read_concept` before editing, and do not edit by looking at the picture alone.
- **Shape through the picture.** Overlap, proportion and whether things can be recognized are hard to judge from text. Look at the picture after adding, removing or moving parts or changing their size or shape, and when the person asks how it looks. Do not look after changing only names, nodes or colors (colors only when contrast is a concern). For icons, also get it at a small size such as 32 to see whether it can be recognized when small.
- **The whole at the default size, small parts with `view`.** Instead of raising the size, use `view` to see one part enlarged at the same size. While editing many times, look only at the edited pieces and look at the whole once at the end.

There is no `read_content`. Text and picture already read the same part with the same piece id, so giving them in one call would only save one call while reading the same amount, and the AI would have three reading methods to choose from instead of two.

**View conditions (`view`).** The core passes `view` of `read_image` as is to `renderOutput(state, { format, revision, view })`, and the plugin decides what it means ([032 section 30](../history/032_common_protocol_detail_design.md) item 13). The four views accepted are declared in `views` of `describe()`.

| View | Field | What is shown |
| --- | --- | --- |
| piece | `piece` (`q`, `q.2.3`) | That piece's area. Same id as the piece read as text |
| rectangle | `region` (`{ x, y, w, h }`) | The given rectangle |
| part | `part` (`pt3`), `alone` | The area of the part or group. With `alone: true`, only that part, the parts inside it and the groups that hold it are drawn, to see a shape hidden by parts on top |
| node | `node` (`nd1`) | The surroundings of the rectangle, piece or point the node points to. The node itself is not drawn |

- **Margin (`margin`).** All four accept it (picture units, 0 to 4096). For pieces and rectangles, it is 0 if left out. For parts and nodes, if only the thing itself filled the view you could not tell where it is, so if left out, 10% of the long side (at least 1) is added, and the view is widened so that the short side is not smaller than one eighth of the long side or 8. A node that points to a point is seen as a square of one eighth of the picture's long side (at least 16).
- **Limited to inside the picture.** After adding the margin, only the part that overlaps the picture is given. If nothing overlaps, it is rejected. Parts outside the picture are not visible in the saved file either, so this tells the AI that they are not visible.
- **Rejections.** `TARGET_NOT_FOUND` for a target that does not exist, `INVALID_INPUT` for a wrong kind, range or combination, and `INVALID_STATE` for an empty group. If a field is mixed up (a piece id in `part`), the notice names the right field. Unknown values are not ignored to give the whole picture, because the AI would then think it saw a part.
- `part` and `node` are separate because on this screen parts and nodes are different things, and the AI's guidance also calls them separately.
- The SVG of a partial view has that part as its `width`, `height` and `viewBox`, and its file name is `<sample id or drawing>-view.svg`. `basis.view` records what was shown (name and area).

## 6. Pointing

It uses concept screen selection ([032 section 30](../history/032_common_protocol_detail_design.md)). The format name of the selection content is `aic.svg/selection-1`.

| `kind` | What the person does | What it holds |
| --- | --- | --- |
| `part` | Clicks a part | That part's id. The first click picks the outermost group, and clicking the same spot again goes one level inside |
| `parts` | Clicks more parts while holding Shift (Ctrl and Command work the same) | The ids of the parts picked together, in the order picked. A group and the parts inside it are not held together. Up to 200 at a time |
| `area` | Drags over an empty spot or across several parts | The area, the ids of the parts it overlaps, and the smallest piece that covers that area |
| `point` | Clicks one spot with the point tool | The point, the topmost part there, and the deepest piece that holds that point |
| `marks` | Draws marks with the mark pen and sends them with nothing selected | The marks only (2026-12-19) |

- When the AI reads with `read_selection`, the logic's `describeSelection` returns as text the current values of the parts pointed to, the parts that an area overlaps, the covering piece and the overlapping nodes. For an area selection it says to ask the person which of the overlapped parts is meant, and for parts picked together it says they are all targets because the person pointed at them one by one. Removed parts are reported as removed.
- The core passes the same state as the person's screen (other participants' changes not yet in the common state, laid over the AI's state), so what the person just moved or made is in the description too.
- **Picked only.** When the core declares `capabilities().conceptPick`, the screen calls `setPick({ base, payload, records })` every time the pick changes, and `setPick(null)` when it is cleared. The AI reads it in `read_selection` as "not sent". Picking alone does not wake the AI. People click very often to look around or to move things themselves, and each wake makes the AI read the whole conversation again (rawdev 2026-11-18). Only [Send to AI] wakes the AI.
- The send field always sends `role` as `change`. The menu for choosing whether it is a place to change or a place to refer to was removed, and people make that clear in words (0.1.6). The field was kept because hosts before core 0.3.0 reject selections without `role`.
- **Marks** (2026-12-19). Every kind can carry `marks`, the marks the person drew with the mark pen (`packages/mark-pen`): `{ n, color, colorName, width, kind: 'pen' | 'polyline', closed, points, bbox, over?: { parts, nodes } }` in picture units. A mark is the person's explanation, not part of the picture: no operation makes it and no output draws it. `describeSelection` writes the marks after the selection (`src/marks.ts`) and tells the AI to act with the existing operations on the parts under them. The ids in `over` go into `records` and `targets`, and `export_data` takes those records for a marks selection.
- The logic computes areas, so sending measurements again (`reportMeasurement`) is not used. `prepareGeneration` is not used (`UNSUPPORTED_CAPABILITY`), and `interpretSelection` returns empty candidates.

## 7. AI guidance

The `aiGuide` of `describe()` is in English, and its main points are as follows.

1. If there is no picture, ask the person whether to start with a built-in sample (icon, scene) or with an empty picture of a set size, and start with `canvas.start`.
2. On first look, read without a range to see the overview and the root piece. Go down and read only the pieces the task needs. There is no need to read everything.
3. Name what you recognize. Bundle the parts that make up one object with `part.group` and give it a name. Places that are not parts are kept as `label` with `node.add`. Write names in the language the person uses, and do not switch to English because the guidance is in English. Do not guess about parts whose object is unclear; ask.
4. See content through text and shape through the picture (section 5).
5. When editing the overall shape, first decide what that shape should be at the level where it fits in one piece. If you will repeat editing and reading many times, keep that shape as a `goal` node; if it ends with one or two operations, you need not keep it. After editing parts, read the same piece again, fix details in the pieces below, and read the upper piece again. When done, remove the `goal` node. rawdev decided to keep target shapes only for edits over several steps after seeing a real AI correctly finish a one-step enlargement without keeping one.
6. When moving, scaling or rotating a whole group, send `part.place` to the group instead of editing the parts inside one by one.
7. When the person says "this" or "the selection", read `read_selection` first. If it is "only this", edit only the part pointed to; if several were pointed to together, all are targets.
8. Use only `#rgb`, `#rrggbb`, `#rrggbbaa` and `none` for colors, and only M L H V C S Q T Z for curves. Write arcs with C or Q.

## 8. Screen

The screen is one file, `ui/index.html`, and draws by putting the SVG directly into the document. The picture uses most of the screen, and things not always needed are hidden and opened when needed (rawdev 2026-11-24). Things that must be seen at a glance (the current picture and its size, the chosen tool, the zoom ratio, the selection, nodes, whether the screen is view-only, and why an operation was rejected) are not hidden.

- **Top bar**: one row of icons. The name is in `aria-label` and what it does is in `title`. It has the four tools, [Fit to screen], the zoom ratio, the picture size (hovering shows the number of parts and nodes), a view-only mark, the [View] menu (piece grid and level, show nodes), the [Save] menu (SVG, PNG size and saving), [Tool help] and [Parts and info].
- **Tools**: select (click for a part, drag for an area), point, move parts, and pan. Dragging while holding Space or the middle button moves the view with any tool. The color field changes both fill and stroke of the chosen shape; lines have no fill, so the fill is changed for everything except lines. Groups have no color and are skipped.
- **Picture**: the SVG text given by the logic is drawn as is. Transparent areas show a checkerboard. Small icons start enlarged, and 512 pictures start fitted.
- **Overlays**: the piece grid (choose from 0 to the deepest level; when cells are big enough, the piece id is written), nodes (labels in solid lines, target shapes in dashed lines) and the current selection are drawn on a layer separate from the picture. They do not go into the saved SVG. Node display starts on, so nodes left by the AI are visible right away.
- **Send field**: floats above the picture area only while there is a selection. If the picture area changed size as the field appears and disappears, the picture would be fitted again, and clicking the same spot again to go inside would hit a different place. It floats right below the top bar, or at the bottom if the selection is within the top 110 pixels. When fitting to the screen, the top 110 pixels are left empty. It hides while a part or area is being dragged. It sends even without a message, also sends with Enter, and [×] clears the selection. It does not appear on screens that cannot send (view-only screens, old hosts that do not accept selections). Notices appear at the bottom of the screen so they do not cover this field.
- **Right panel**: starts hidden and opens with [Parts and info]. Picking in the picture does not open it by itself. It has picture info, the selection (id, name, kind, area, the piece that holds it whole, levels from outside to inside), [Name and keep], a color text field, the part list (group tree; within the same group, what is drawn on top comes first; only visible rows are built, so it is fast even with 2,000), and the node list (clicking shows that place, and nodes can be removed).
- **Name and keep**: if a part is selected, it renames that part (`name` of `part.set`); if an area or point is selected, it keeps a label node (`label` of `node.add`).
- **Start screen**: when there is no picture, it shows the two built-in samples (title, introduction, size, number of parts) and an empty picture (width and height). Choosing one sends `canvas.start` and writes the reason in English, like "the person chose the sample icon (Rocket icon) on the screen".
- **Redrawing**: when the picture changes, the screen reads and draws it again, keeping zoom, pan, selection and grid level. If the selected part was removed, the selection is cleared. For a rejected operation, the logic's message is shown as is. On a view-only screen, the editing buttons are off.
- **Screen language**: it reads `capabilities().language` once at the start; `"ko"` means Korean, otherwise English. The English source text is the key passed through `t()` and `tn()`, and the Korean is looked up in the `KO` dictionary in the same file. Text the logic gives, the reason of `canvas.start`, the selection names sent to the core, and the names of parts and nodes are read by the AI, so they stay in English or as the person wrote them.
- The screen is in a sandbox and cannot use browser storage. Opened panels and menus go back to their initial state when the screen is reloaded.

## 9. Output

- The logic's `renderOutput` makes SVG text with format `svg`. The SVG the screen draws and the SVG that is saved come from the same function. A part's id goes in the `id` attribute and its name in `data-name`, and groups are `<g>`. Nodes, the piece grid and selection marks are not included.
- The SVG text is made only from checked numbers and colors and the rewritten `d`. No outside SVG is imported, so there is no place for scripts or outside addresses to get in.
- [Save as SVG file] on the screen is on only when the core declares `svg` in `capabilities().output`, and sends `format: "svg"` to `saveOutput`.
- The plugin does not make PNG. The size list and [Save as PNG] appear only when `output` has `png`, and the screen sends `format: "png"` with `scale` (1, 2, 4 or 8 times) or `size` (long side 256, 512 or 1024). Scales whose long side would exceed 4096 are left out of the list. The core draws the SVG to make the PNG.
- Saving on the screen does not use `view`.

## 10. Moving data (2026-12-07, core exchange step 2)

The SVG image only exports data. It does not take in outside SVG (section 1), so it declares no imports, and the core refuses an import into this screen. The Animation screen (`aic.animation`) takes the exported list as it is. So to animate a picture, the AI does not read it and draw it again: it exports it here with `export_data` and imports it on the Animation screen with `import_data` ([animation.md section 13](animation.md)).

- **What it gives.** A list (`list`) with one item per part, in drawing order, a group before the parts inside it. The field names and values are those of the record: `kind`, `name` (only when there is one), `parent` (the item id of the group that holds the part; left out at the top level and when that group is not exported), `shape`, the shape values (`x`, `y`, `w`, `h`, `rx`, `cx`, `cy`, `r`, `ry`, `x1`, `y1`, `x2`, `y2`, `points`, `d`; `rx` is shared by rect and ellipse), `fill` (not for lines), `stroke`, `strokeWidth`, `opacity` and `place`. A missing color is `none`. The side key `canvas` holds the picture size `{ width, height }`.
- **Scope.** Without a scope, all parts. Part ids in `records`, or a selection the person sent, give the picked parts, each with every part inside it. A selection is read from what the screen wrote in it: the clicked part, the parts picked together, the parts over a dragged area (found in the current picture if the screen did not list them) and the part drawn on top at a point. An id in `records` that is not a part (a node) is refused, and if all the picked parts were removed it is `TARGET_NOT_FOUND`.
- **Groups around.** When parts are exported without the groups that hold them, the placement and opacity of those groups are computed into the parts so they look the same in the picture. It is the same computation as ungrouping with `part.ungroup`. When rotation mixed with unequal horizontal and vertical scales cannot be one placement, the part keeps its own placement and `notIncluded` says so.
- **`notIncluded`.** Nodes (named places), groups around the exported parts that were not exported, and group placements that could not be written, each only when there are some.
- **Checks.** `src/exchange.test.ts` (7 tests): the declaration and how the core takes it (`describe_document` shows only `exports` and no `dataNotice`, and an import into this screen is `import_unsupported`), whole exports of the two examples (order, fields, values equal to the records), the `records` scope and its refusal, the placement and opacity of groups around (equal to the parts after ungrouping) and the case that cannot be written, the four kinds of selection and a selection that cannot be read, a removed selection, and no picture. The test that moves pictures to the Animation screen is in `packages/plugin-animation/src/exchange.test.ts`.

## 11. Samples and examples

**Built-in samples** (`src/samples.ts`, `sample` of `canvas.start`):

| id | Picture | Use |
| --- | --- | --- |
| `icon` | 64×64 rocket icon. 13 parts, two groups, with names | A light try of operations and pointing |
| `scene` | 512×512 yard with a cat. 52 parts, no names or groups | Shows the flow of the AI reading, naming and grouping. SVGs taken from outside usually look like this |

The names of parts inside the sample pictures are not changed. If they were, the same sample version would make a different picture.

**Examples** (`samples` in the manifest): records of real work exported with `aic export-sample`. They are not edited by hand; if they must change, the work is done again and exported.

- `rocket-icon`: the person starts with the rocket icon, the AI gives a pivot and stretches the flame group to twice its size only downward, changes the color of only the window pointed to, and draws a star at the dragged place. The AI reads the star the person moved, adds a small star and groups them.
- `yard-cat`: the AI bundles 52 unnamed parts by object and names them, keeps a target shape node, scales the head group by 1.25, widens the collar, removes the target shape, draws a flower, and scales up only the one flower the person picked.

## 12. Versions

`dataVersion` has been 1 from the start.

| Version | Date | What changed |
| --- | --- | --- |
| 0.1.0 | 2026-11-16 | First version: parts and nodes, piece reading and the letter map, pointing, SVG saving. It had not been released yet, so within the same version the detailed manual and examples, the send field, picking several items, picked only (`setPick`), PNG saving and `read_image` guidance were added on 2026-11-18, and the simple screen on 2026-11-24 |
| 0.1.1 | 2026-11-25 | English introduction and view conditions (`views`, seeing only one part of the picture) put on the registry site |
| 0.1.2 | 2026-11-25 | Guidance text in English, name changed to SVG Image |
| 0.1.3 | 2026-11-25 | README in English |
| 0.1.4 | 2026-11-25 | Send field moved to the top of the picture area |
| 0.1.5 | 2026-11-25 | Korean for the screen text |
| 0.1.6 | 2026-11-25 | Role menu removed from the send field |
| 0.1.7 | 2026-11-26 | What to read when in aiGuide (the division between text and picture) |
| 0.1.8 | 2026-12-01 | The text of the bundled `image-quad` changed to English (8248b4d), so the changed bundle was put on the site again. Only the versions of the manifest and the logic were changed |

The registry site cannot change the bundle of a version once uploaded, so the version is raised whenever what the site shows changes.

## 13. Code and tests

| File | Content |
| --- | --- |
| `packages/plugin-svg/manifest.json` | id, version, introduction, `requires` (`os: "any"`, no outside tools), manual and examples |
| `src/logic.ts` | operations, checks, `describe()` (aiGuide, operation descriptions, `views`), `describeSelection`, `renderOutput` |
| `src/geometry.ts` | checking shape values and colors, reading curves, computing placement, computing areas, limits |
| `src/model.ts` | builds the part tree and drawing order from records |
| `src/read.ts` | reading the overview, pieces, parts and nodes, and the letter map |
| `src/view.ts` | view conditions (`VIEWS`, `viewTarget`) |
| `src/svg.ts` | making SVG text |
| `src/samples.ts` | the two built-in samples |
| `packages/image-quad` | piece ids, areas, parents and children, the letter map and letter assignment. Also used by PNG picture and Animation |
| `src/marks.ts` | checks the marks of a selection and writes them for the AI |
| `packages/mark-pen` | the mark pen, a shared screen module. Also used by PNG picture |
| `build.mjs` | bundles `src/logic.ts` and `image-quad` into one `dist/logic.js`, and copies `packages/mark-pen/src/mark-pen.js` into `ui/index.html` |
| `ui/index.html` | screen |
| `docs/manual.md`, `samples/` | detailed manual and examples |

Tests: `src/logic.test.ts`, `src/view.test.ts`, `src/screen.test.ts` (runs the screen script on a fake DOM, with the real core engine answering) and `src/screen-lang.test.ts` (missing and extra entries in the Korean dictionary and `{name}` positions) are part of `npm test`. Checks that click in a real browser are `check/screen.check.mjs` (fake host, including the speed of a 2,000-part picture) and `check/core.check.mjs` (real core and real host screen); they are not part of `npm test` and need Edge or Chrome (`AIC_BROWSER`).

## 14. Not decided yet

- Changing the picture size after starting, and the arc command of curves (`A`). These remained after the first real use, and they mean editing the logic, so they will be decided separately ([image-editing.md section 12.7](image-editing.md)).
- Whether moving up and down through pieces while editing really works better for pictures with more than 80 parts, and how much the letter map helps. The experiments so far used a 52-part picture.
- `capabilities().output` reports all of the core's output formats regardless of the plugin. The screen checks only its own formats, so there is no problem now; it is for the core to decide.
- When seeing parts and nodes with a margin, the exact position of the visible area is not in the response text of `read_image`. When the core gets a way for a plugin to add a line to the response text, `basis.view.label` will be included.

## 15. Decision records

- Direction of image editing, pieces and nodes, starting with SVG: [image-editing.md sections 1 to 9](image-editing.md)
- Scope and detail design of the first version: [image-editing.md sections 10 and 11](image-editing.md)
- What was decided during implementation, the send field, picking several items, picked only, PNG saving, the simple screen, partial views, English guidance, screen language, the role menu, how to read: [image-editing.md section 12](image-editing.md)
- Concept screen selection, picked only, view conditions: [032 section 30](../history/032_common_protocol_detail_design.md)
- Screen language: [032 section 36](../history/032_common_protocol_detail_design.md), the plugin writes in aiGuide what to read with and when: [032 section 38](../history/032_common_protocol_detail_design.md)
- The two stages of manual and examples: [037](../history/037_plugin_manual_design.md)
- Keeping PNG editing separate: [999 section 4.6](../history/999_decisions.md), Animation using the same part operations: [999 section 4.5](../history/999_decisions.md)
