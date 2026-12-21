# PNG picture plugin design

> English translation of [the Korean original](../../ko/plugins/png-editing.md). The Korean file is the source.

2026-11-25, summarized by Fable. `packages/plugin-png` (aic.png 0.1.0). rawdev said "Let's make a new PNG editing plugin. SVG keeps its own role, and start a new session to build the PNG editing plugin", and decided the five main points and the core request as recommended (section 1). From section 2 on are the details written so that decision can be implemented. What was decided and checked during implementation is in section 12. Related documents are [Image editing](image-editing.md) (aic.svg), [Animation](animation.md), [032 sections 30, 33 and 34](../history/032_common_protocol_detail_design.md), and [999 decision record](../history/999_decisions.md) section 4.6.

## 1. What rawdev decided (2026-11-25, "go ahead as recommended")

It started with AiAkiv promotion work. There was no way to handle in AIC the otter PNG (1254x1254, about 1.1MB) that ChatGPT made. A test that turned the PNG into SVG (imagetracerjs) produced parts that were color blobs rather than objects, so it did not deliver the reason rawdev chose SVG ("individual selection is easy"). So `aic.svg` keeps its current role, and PNG becomes a new plugin.

1. **What the screen does.** The person chooses finely in the picture, lifts it out as a "piece", and edits each piece. In SVG the parts are separate from the start, while in PNG something has to be chosen and lifted out to become a part. Once it is lifted out and named, after that it can be chosen one by one with a click, and the AI also points at it by id.
   - Choosing: rectangle, ellipse, lasso, choosing colors similar to the clicked spot (adjustable tolerance, connected areas only or the whole picture), adding to and subtracting from the choice, inverting, growing and shrinking the edge. Lifted pieces are chosen with a click, and several with Shift.
   - Editing: lifting as a piece (cut, copy), moving, resizing and rotating, color changes (hue, saturation, brightness, tint with one color, opacity), erasing, cropping the picture, uploading another picture file as a piece, order and hiding, naming.
   - Not included: brush painting, adding text, effects such as blur, filling in the empty spot left after lifting, and the AI choosing by color.
   - What the AI does: looks at the picture with `read_image`, reads what the person chose (position, size, main colors, pieces it covers), and edits pieces by id. The shapes the AI can choose by itself are rectangles, ellipses and polygons.
2. **How pixels are kept.** The original file is stored only once in one record, and the original pixels are never changed. Edits stack up as small records saying "which place, and how", and the screen and the core draw them the same way. One picture file is up to 4MB and up to 4096 pixels on the long side.
3. **How pictures are added.** The person adds them on screen (file picker, drag and drop, paste). The AI cannot add them. Only PNG is accepted at first. The built-in sample is one small picture.
4. **Image generation models.** Not in the first version. A picture redrawn outside is taken in through "upload another picture file as a piece".
5. **Name.** The id is `aic.png`, the screen name is "PNG 그림" (PNG picture), and the folder is `packages/plugin-png`.
6. **Core request.** Ask the core session to let `read_image` take a range so that one part can be seen enlarged. Whether the AI can add a picture file on this computer by path, and the format for exchanging pictures through outside connections, will be decided after trying it out (section 10).

## 2. Grounds for the decision: values actually measured (2026-11-25)

Measured with the otter picture (1254x1254, 1,128,986 bytes, 1,505,316 characters in base64). The scripts are in `png-plugin-experiments` in the session notes folder.

| What was checked | Result | Meaning |
| --- | --- | --- |
| One QuickJS call when a record holding that base64 is in the state | About 23ms (1 to 2ms without it) | The original can be kept in a record |
| Decoding the PNG to pixels with pure JS inside QuickJS | 5,556ms (145ms in Node) | Exceeds the 2 second limit. The logic cannot compute pixels directly |
| The core's resvg drawing an SVG that holds a `data:` PNG | 103ms at original size, 58ms at 512 | If `renderOutput` outputs SVG, `read_image` and PNG saving work without changing the core |
| The same SVG with mask, filter and a moved lifted copy together | 290ms at original size, 151ms at 512 | Applying edits through SVG is fast enough |
| File picking in a `sandbox="allow-scripts"` iframe under PLUGIN_CSP | The window opens and reads the file (27ms) | Pictures can be added without changing the screen policy |
| Reading pixels with canvas on the screen and choosing similar colors | 4ms (44,915 blue pixels of the envelope) | Fine choosing is done by the screen |
| Turning that chosen shape into a PNG the size of the area | 8,210 characters as a `data:` address | A chosen shape is small even when kept in a record |

So the work is divided like this.

- The **screen** reads pixels. It chooses similar colors, finds the colors of the chosen area, and finds the clicked piece. It turns the chosen shape into a small PNG (black with alpha) and sends it as operation input.
- The **logic** does not know pixels. It holds picture files and chosen shapes as base64 text, and computes only shapes, matrices and numbers.
- **Drawing** is one SVG. When the logic writes the pieces as SVG (`src/draw.js`), the screen shows that SVG as is, and the core draws the same SVG with resvg to save PNGs and show them to the AI.

## 3. record

| Kind | id prefix | Content |
| --- | --- | --- |
| `canvas` | `cv` | One canvas. `width`, `height` (integers from 1 to 4096), `source` (`{ sample, title }` if it started from a sample, otherwise null), `reason` |
| `image` | `im` | One picture file. `name` (file name, up to 120 characters), `mime` (`image/png`), `width`, `height`, `bytes` (file size), `data` (base64). Not changed after it is created |
| `piece` | `pc` | One piece. See section 3.1 below |
| `region` | `rg` | One region. `name`, `shape` (a shape from section 3.2, in canvas coordinates), `note`, `auto` (true if the screen stored it while sending a selection) |

- One screen has one canvas. There can be several picture files (they increase when another picture is uploaded as a piece).
- Positions are in pixels. x grows to the right and y grows downward, and (0, 0) is the top left of the canvas.

### 3.1 Piece

```ts
interface PieceContent {
  name: string;                 // up to 80 characters. May be empty
  image: string;                // picture file id
  order: string;                // drawing order (order value from plugin-sdk). Larger is drawn on top
  hidden: boolean;
  place: { move: [x, y]; rotate: number; scale: [sx, sy]; pivot: [x, y] | null };
  clip: PlacedShape[];          // visible area. Only the area inside every shape in the list is visible. If empty, the whole picture file
  holes: PlacedShape[];         // erased areas. Any area covered by even one is not visible
  adjust: { hue: number; saturate: number; brightness: number; tint: { color: string; amount: number } | null; opacity: number };
  from: string | null;          // which piece it was lifted from (used only for reading)
}
type PlacedShape = Shape & { m: [a, b, c, d, e, f] | null };
```

- **Inner coordinates of a piece.** A piece draws one picture file. Positions inside a piece are pixel positions of that picture file (the top left is (0, 0)). `clip` and `holes` are placed in these inner coordinates. So when the piece is moved or rotated, the visible and erased areas move with it.
- **Placement.** Same meaning as `part.place` of `aic.svg`. The matrix that moves a point in inner coordinates to canvas coordinates is `translate(move) · translate(pivot) · rotate(rotate) · scale(scale) · translate(-pivot)`. `rotate` is in degrees (clockwise), and `pivot` is in inner coordinates. If there is no pivot when the piece is first rotated or scaled, it is set to the center of the inner area the piece occupies at that time and written down.
- **Shape matrix `m`.** The person or the AI gives shapes in canvas coordinates. If the piece has already been moved or rotated, canvas coordinates must be turned into inner coordinates, so the inverse of the placement matrix at that time is written to `m`. If the piece is in its own position, it is null.
- **Color changes.** `hue` is the degrees to rotate the hue (-180 to 180, 0 means unchanged), `saturate` is saturation (0 to 2, 1 means unchanged), `brightness` is brightness (0 to 2, 1 means unchanged), `tint` is the amount (0 to 1) of one color (`#rrggbb`) to apply, and `opacity` is opacity (0 to 1). Values are set values. The same request applied twice gives the same result.
- Original pixels are never stored again anywhere. A lifted piece points at the same picture file and only its visible area differs.

### 3.2 Shapes

```ts
type Shape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'polygon'; points: [number, number][] }                       // 3 to 400
  | { kind: 'mask'; x: number; y: number; w: number; h: number; key: string; data: string };
```

- `mask` is a shape the screen chose by pixels. It is a PNG the size of the area (`x, y, w, h`), where chosen pixels are black with alpha 255 and unchosen pixels have alpha 0 (softened edges have values in between). `data` is the base64 of that PNG.
- `key` is a name the logic computes from `data` (`mk` followed by 8 hex characters of an FNV-1a 32 bit value, `-`, and the character count in base 36). Shapes are copied when pieces are lifted, so the same `data` can appear in several records, and the screen fetches it only once by `key` and puts it into the SVG only once.
- In operation input, the field that points at a place is a single `where` (section 5.1).

### 3.3 Limits

| What | Limit |
| --- | --- |
| One picture file | 4MB (4,194,304 bytes), 4096 pixels on the long side |
| Picture files | 20 |
| Pieces | 200 |
| Regions | 200 |
| `clip` of one piece | 8 |
| `holes` of one piece | 40 |
| Polygon vertices | 400 |
| `data` of one chosen shape (`mask`) | 800,000 characters |
| Total characters of `data` in the whole state (picture files and all chosen shapes) | 7,000,000 characters |

The last limit exists because logic returns and request bodies are limited to 8MB (the SVG of `renderOutput` holds every picture). Chosen shapes are counted every place they appear. Chosen shapes are copied each time a piece is lifted, so counting them only once could let the state exceed the logic's memory limit (64MB) and make the work fail to open. Count limits do not apply to changes that remove things. Removing must still work in a state over the limits.

## 4. Checks when a picture file is received

The logic does not decode pixels, but it checks the following.

- `data` has only base64 characters (`A-Z a-z 0-9 + /` and a trailing `=`). Line breaks and a `data:` prefix are not accepted (the screen strips them before sending).
- It decodes the first 33 bytes and reads the PNG signature (8 bytes) and `IHDR`. Width and height come from here and are not taken as input.
- It checks that width and height are between 1 and 4096 and that the file size (computed from the base64 length) is within the limit.
- The PNG of a chosen shape gets the same check, and the size in `IHDR` must equal `w` and `h` of the input.

Files that are not PNG (such as JPEG) are refused with "only PNG files are accepted". The screen checks the file type before that and tells the person.

## 5. Operations

The person's screen and the AI use the same operations. Operations that add picture files (`image` of `canvas.start`, `piece.add`) and operations that contain chosen shapes (`mask`) are in practice sent only by the screen.

### 5.1 The field that points at a place, `where`

| Shape | Meaning |
| --- | --- |
| `"rg3"` | The id of a stored region |
| `{ "rect": [x, y, w, h] }` | Rectangle |
| `{ "ellipse": [cx, cy, rx, ry] }` | Ellipse |
| `{ "polygon": [[x, y], ...] }` | Polygon |
| `{ "mask": { "x": , "y": , "w": , "h": , "data": "..." } }` | A shape the screen chose by pixels |

All are in canvas coordinates. An object must have only one key. Rectangle and ellipse values are also accepted as objects `{ x, y, w, h }` and `{ cx, cy, rx, ry }` instead of arrays. Polygons whose vertices all lie on one line are refused. If a tile id is given, it is refused with a message to give that tile's rectangle as `rect`.

### 5.2 List of operations

| Operation | Input | What it does |
| --- | --- | --- |
| `canvas.start` | One of `image` (`{ name, data }`), `sample`, or `width` and `height`, plus `reason` | Creates the canvas. Done only once. Starting from a picture file creates a canvas of that size and a first piece showing the whole picture. It can also start as an empty canvas (`width`, `height`) |
| `canvas.crop` | `where` or `x`, `y`, `width`, `height` | Crops the canvas to the rectangle enclosing that place (rounded to integers). The positions of pieces and regions are shifted by that amount, so the visible picture stays the same except for what was cut. It can also extend beyond the canvas |
| `piece.add` | `image` (`{ name, data }`), `name`, `move` | Uploads another picture file as a new piece on top. Without `move` it is placed at the center of the canvas |
| `piece.lift` | `where`, `from`, `cut`, `name` | Lifts that place from piece `from` as a new piece. The new piece sits right above `from` and has the same picture file, same placement and same color changes. If `cut` is true (true when omitted), that place is erased from `from`, and if false it is left (copy). Without `from`, it uses the visible piece covering that place only when there is exactly one |
| `piece.erase` | `where`, `piece` | Erases that place (makes it transparent). Without `piece`, it erases from every visible piece covering that place |
| `piece.unerase` | `piece` | Restores all erased areas of that piece |
| `piece.place` | `piece`, and one or more of `move`, `rotate`, `scale`, `pivot` | Sets the placement. Same as `part.place` of `aic.svg` |
| `piece.adjust` | `piece`, and one or more of `hue`, `saturate`, `brightness`, `tint`, `opacity` | Sets the color changes. `tint` is `{ color, amount }` or null |
| `piece.set` | `piece`, and one or more of `name`, `hidden` | Names or hides it |
| `piece.order` | `piece`, and one of `above`, `below`, `to` (`"top"`, `"bottom"`) | Changes the drawing order |
| `piece.remove` | `piece` | Removes the piece. If no other piece uses that picture file, the picture file is removed too |
| `region.add` | `where`, `name`, `note`, `auto` | Names a place and keeps it. The picture does not change |
| `region.set` | `region`, and one or more of `name`, `note` | Changes the region's name or note. Giving a name clears `auto` |
| `region.remove` | `region` | Removes the region |

- **Computing a lift.** The new piece's `clip` is `from`'s `clip` plus that place (only the area inside all of them is visible, so it becomes the overlap). Of `from`'s `holes`, only those that overlap that place's area are copied. That place is in canvas coordinates, so if `from` is placed, the inverse matrix is written to `m`. If `from` already has 8 `clip` entries, the lift is refused with "this piece cannot be lifted further".
- **`reason` of `canvas.start` may be omitted.** Pictures are mostly added from the person's screen, and requiring a reason would make starts sent by the screen be refused. The `as` name goes on the canvas (same as `aic.svg`). The first piece's name is the file name without the extension, or the sample's title when starting from a sample.
- **Pointing at a piece that does not overlap is refused.** If the piece given as `from` of `piece.lift` or `piece` of `piece.erase` does not overlap that place, it is refused. This prevents mistakes that would create an empty piece or do nothing. A lifted piece inherits the hidden value of `from`.
- **Region names.** Required unless it is an automatic region (up to 80 characters).
- **Position of `piece.add`.** Without `move`, it is placed at an integer position at the center of the canvas. Placing at a half pixel would blur the picture.
- **Changing color in only one place.** A piece's color change applies to the whole piece. To change only one place, lift that place as a copy (`cut: false`) and change that piece's color. The screen's [Change color] sends a copy lift, chooses the new piece and opens the color controls in the right panel (when it is pressed the target color is not known yet, so the color change is sent separately when the slider is released). It does not cut because a gap can show at the cut edge (when the piece and the hole are reduced and drawn separately, the semi transparent edge pixels overlap and do not fully cover).
- **Covering pieces.** "Pieces covering that place" are pieces whose occupied rectangle on the canvas (section 6.2) overlaps the rectangle enclosing that place. The logic does not know whether pixels are actually there.
- **Automatic regions.** When the screen sends a shape chosen by pixels to the AI, it first stores that shape as a region with `auto: true` (section 7). In the same request, the oldest automatic regions are removed so that at most 5 remain.
- **Summary text.** An operation's summary says what was lifted from where and the temporary name of the new piece, so the real id remains in the stored summary.

## 6. Drawing

### 6.1 Shape of the SVG

Made by `pdSvg(scene, dataOf)` in `src/draw.js`. The logic's `renderOutput` and the screen use the same text (`build.mjs` puts it into the screen file).

```
<svg width height viewBox="0 0 W H">
  <defs>
    <image id="i-im1" width height href="data:image/png;base64,..."/>        once per picture file
    <image id="m-mkXXXX" width height href="data:image/png;base64,..."/>     once per chosen shape (duplicates removed by key)
    <mask id="h-pc2" ...>erased areas in black over a white rectangle</mask>    the piece's erased areas
    <mask id="c-pc2-0" ... mask-type="alpha">one visible area shape</mask>      one per visible area of the piece
    <filter id="f-pc2" ... color-interpolation-filters="sRGB">color changes</filter>
  </defs>
  <g filter="f-pc2">                                     wrapped only when there are color changes
    <g data-piece="pc2" transform="matrix(placement)" opacity>
      <g mask="c-pc2-0"><g mask="c-pc2-1"><g mask="h-pc2"><use href="#i-im1"/></g></g></g>
    </g>
  </g>
  ...from bottom to top
</svg>
```

- The visible area is made as "the area inside all of them" by nesting masks read as alpha (`mask-type: alpha`). Erased areas are one normal mask that covers with black on a white background. This is why chosen shape PNGs are stored as black with alpha. One PNG is used in both places.
- Color changes go in this order: hue (`feColorMatrix hueRotate`), saturation (`feColorMatrix saturate`), brightness (`feComponentTransfer`), tint (`feColorMatrix matrix`; for each channel, (1 - amount) × original color + amount × tint color). `color-interpolation-filters="sRGB"` is set so that the screen and resvg give the same colors.
- **Three guards that keep resvg from crashing (section 12.3).** Color changes use only steps that transform one input pixel by pixel (no `feFlood` or `feComposite`). Filters are applied outside the piece's placement, and their region is always the drawing area (the canvas or the rectangle of the view condition). When outputting to a file (`pdSvg`, view conditions), pieces that do not overlap the drawing area are left out. If resvg crashes, the core process goes down with it.
- Hidden pieces are left out. The background is not painted, so empty areas are transparent.
- Checked with resvg (2026-11-25): erased areas (rectangles and chosen shapes), overlapping visible areas, moved pieces, rotated pieces with shape matrices, hue, saturation 0 and 2, brightness, tint and opacity come out as intended.

### 6.2 The rectangle a piece occupies

Computed by the logic. Inside the piece, it is the area where the picture file's rectangle and the enclosing rectangle of each `clip` shape (with `m` applied) all overlap, and the rectangle enclosing its four corners moved by the placement matrix is the rectangle it occupies on the canvas. Transparent pixels are unknown, so it can be larger than what is actually visible. The read text calls it "occupied area (approximate)".

### 6.3 Data the screen receives

The JSON that the logic's `project` gives the screen (`body` and `withOthers` of `readConcept`). The `data` of picture files and chosen shapes is not included here, so that several MB do not travel on every reread.

```ts
interface ScreenJson {
  version: string;                                   // plugin version
  canvas: { id: string; width: number; height: number; source: { sample: string; title: string } | null } | null;
  images: Array<{ id: string; name: string; width: number; height: number; bytes: number }>;
  pieces: Array<{                                    // drawing order from bottom to top
    id: string; name: string; image: string; hidden: boolean;
    place: Place; matrix: Mat;                       // matrix is the placement matrix (inner coordinates to canvas coordinates)
    clip: PlacedShape[]; holes: PlacedShape[];       // mask has only key, without data
    adjust: Adjust; from: string | null;
    inner: { x; y; w; h } | null;                    // rectangle occupied inside the piece
    box: { x; y; w; h } | null;                      // rectangle occupied on the canvas (section 6.2)
  }>;
  regions: Array<{ id: string; name: string; note: string; auto: boolean; shape: Shape; box: { x; y; w; h } }>;  // mask has only key, without data
  samples: Array<{ id: string; title: string }>;     // what can be given as sample of canvas.start
  limits: { imageBytes: number; side: number; maskChars: number; pieces: number; regions: number; clip: number; holes: number; points: number };
}
```

- The fields of `pieces` are exactly the fields that `Scene` in `draw.js` takes. The screen passes `{ width, height, images, pieces }` to `pdParts` as is.
- **Fetching `data`.** The screen reads it separately with the scope `data:<name>`. The name is a picture file id or the `key` of a chosen shape. The `body` of `readConcept({ targets: ["data:im1", "data:mk1a2b3c4d-9x"] })` is `{ data: { "im1": "<base64>", "mk1a2b3c4d-9x": "<base64>" } }`. Picture files do not change after creation and a `key` is a name derived from the content, so the screen keeps what it fetched once by name and does not fetch it again. A missing name gives `TARGET_NOT_FOUND`. So that one fetch does not exceed the return limit (8MB), the screen fetches large items one at a time.

### 6.4 Output

- `renderOutput` outputs only `svg`. Other formats are refused with `UNSUPPORTED_CAPABILITY` after checking the format first. Without a canvas it is `INVALID_STATE`.
- What the person saves is PNG. The core makes it by drawing this SVG (`png` of `saveOutput`, with original size and scale). There is no button to save as an SVG file. An SVG holding picture files easily exceeds the core's text output limit (1MB), and the result of a screen that edits PNGs is a PNG.
- The file name is the name of the first picture file without the extension (or `picture` if there is none). The core appends the pixel size.

## 7. Selection

### 7.1 What is chosen on screen

| Chosen thing | How |
| --- | --- |
| Piece | Click with the [Choose piece] tool. The topmost piece with an actually visible pixel at the clicked spot is chosen. Several with Shift |
| Place | The [Rectangle], [Ellipse], [Lasso] and [Similar color] tools. Choosing while holding Shift adds and holding Alt subtracts. The menu has invert, grow, shrink and clear |
| Point | One click with a tool other than [Similar color] gives that position and color |

- The screen keeps the chosen area as a pixel table (0 or 1) the size of the canvas. Rectangles, ellipses and lassos are also painted into this table, so adding, subtracting, inverting, growing and shrinking are all the same computation.
- A rectangle, ellipse or polygon chosen at once with one tool is sent as that shape (`rect`, `ellipse`, `polygon`). Anything chosen by color or mixed by adding and subtracting is sent as a chosen shape PNG (`mask`).
- [Similar color] chooses from the pixels of the currently visible picture (all pieces drawn together). The tolerance is 0 to 255 (32 at first), and the person chooses between connected areas only and the whole picture.

### 7.2 What goes to the AI

The format name of the selection content is `aic.png/selection-1`.

```ts
type Selection =
  | { format; kind: 'pieces'; pieces: string[]; labels: string[] }
  | { format; kind: 'area'; where: Where | null; region: string | null; unsaved: boolean;
      how: 'rect' | 'ellipse' | 'lasso' | 'wand' | 'mixed'; wand?: { x; y; tolerance; contiguous };
      box: [x, y, w, h]; pixels: number; colors: { color: string; share: number }[]; under: string[] }
  | { format; kind: 'point'; x: number; y: number; color: string | null; piece: string | null };
```

- `box` is the rectangle enclosing the chosen area, `pixels` is the number of chosen pixels, `colors` are the main colors of the chosen area (up to five, most common first, computed by the screen from pixels), and `under` are the pieces actually visible in the chosen area (top to bottom).
- **A place chosen by shape** has the shape as is in `where`, so the AI can copy it straight into the `where` of an operation.
- **When sending a place chosen by pixels** ([Send to AI]), the screen first stores that shape as an automatic region with `region.add`, redraws after that change, and sends the region id in `region` and `where` (`records` are that region id and the visible pieces). It is put in `where` too so the AI can copy it straight into the `where` of an operation. When a stored region is chosen from the list, `where` is also the region id. The AI lifts or erases that exact shape with `where: "rg3"`. The selection content is limited to 64KB, so the shape cannot fit inside it, and even if it did, the AI could not copy it back into an operation.
- **A place only chosen by pixels** (`setPick`) is not stored, because changes would pile up with every choice. It is reported with `unsaved: true`, and `where` and `region` are null. The selection description says "This shape is not stored yet. To edit with this exact shape, the person must press [Send to AI]. It can be edited approximately using the enclosing rectangle."
- The logic's `describeSelection` describes what was chosen in the current state. For pieces it gives the name, occupied area and color changes, and for places it gives the enclosing rectangle and its share of the canvas, main colors, covering pieces, overlapping named regions and the tile that fully contains it (section 8). `targets` are piece ids and region ids.
- **Marks** (2026-12-19). Every kind can carry `marks`, the marks the person drew with the mark pen (`packages/mark-pen`), and `{ format; kind: 'marks'; marks }` is marks alone. A mark is `{ n, color, colorName, width, kind: 'pen' | 'polyline', closed, points, bbox, over?: { pieces, regions } }` in canvas pixels. A mark is the person's explanation, not part of the picture: no operation makes it and no output draws it. `describeSelection` writes the marks after the selection (`src/marks.ts`), with up to 60 evenly spaced points each, and tells the AI to act with the existing operations, for example `where` from the bounding rectangle or from the points of a closed mark. The ids in `over` go into `records` and `targets`.

## 8. What the AI reads

- **`read_image`.** Gets the current picture as PNG (long side 16 to 1024, 512 when omitted). This is the main way the AI knows the picture on this screen.
- **View condition of `read_image` (`view`).** Shows only one part of the picture enlarged (core 032 section 30 item 13, rawdev 2026-11-25). Three are declared in `describe().views`. The field names follow what the core recommended (`piece` is a quad tile id, `region` is a rectangle).

  | View condition | What is shown |
  | --- | --- |
  | `{ piece: "q.2.3" }` | One tile |
  | `{ piece: "pc2" }`, `alone: true` | The area a piece occupies. With `alone`, only that piece is drawn (shown even if hidden) |
  | `{ region: "rg1" }`, `mark: true` | Where a stored region is. With `mark`, that shape is painted over in pink (the AI sees with its eyes what the person chose) |
  | `{ region: { x, y, w, h } }` | A rectangle of the canvas |

  Any view can show more of the surroundings with `margin` (0 to 512). `piece` takes both tile ids and piece ids (they look different, `q...` and `pc` plus digits, so they do not mix). Only one of `piece` and `region` is given, `alone` is used only with piece ids and `mark` only with region ids. A missing target is refused with `TARGET_NOT_FOUND`, and wrong values and combinations with `INVALID_INPUT`, without falling back to the whole picture. The SVG output has `viewBox`, `width` and `height` set to that part (narrowed into the canvas and aligned to pixel boundaries). The implementation is `src/view.ts`.
- **`read_concept`.** Reads as text the canvas size, the list of picture files, the list of pieces (bottom to top; id, name, picture file, occupied area, placement, color changes, number of visible and erased areas, hidden), and the list of regions. Giving a piece id or region id as the scope reads it in detail including its shape. Giving a tile id as the scope reads only the pieces and regions covering that tile.
- **Tiles.** The quad tree "pieces" (조각) of image-editing.md are called "tiles" (구역) on this screen, because "piece" is the name of a lifted piece. The ids are the same (`q`, `q.2.3`). The minimum side of a tile is 64 pixels. The quad tree reading rawdev decided ("the root is the whole picture at a size the AI can recognize, and going down gives more detailed pictures") means on this screen that one tile is received as one picture. Giving `{ piece: "q.2.3" }` to `read_image` returns only that tile as a picture of size `size`. The AI receives the same amount for any tile, and a larger picture only makes the levels deeper. Tiles are also used to talk about positions (the "tile that fully contains it" in selection descriptions, and the scope of `read_concept`).
- **No character map.** The logic does not know pixels, so a map drawn only from piece rectangles would not match the picture.
- **Gist of the AI guide.** See the overall shape in the upper tiles, go down to lower tiles for details, and after editing look again from the upper tiles (the order in image-editing.md section 4.5). Look with `read_image` before editing. Read what the person chose with `read_selection`. To edit one object separately, lift it as a piece first. For places that must be chosen precisely by color, ask the person to choose them on screen and send them. When lifting approximately with a rectangle or polygon, check with `read_image` after lifting. Only the person adds picture files. After editing, look at the result with `read_image`.

## 9. Screen

It follows the simple screen principle (032 section 34, image-editing.md section 12.10). The work content is shown wide, and explanations, tools and lists are kept in icons or collapsed panels. Hidden things open with one press, and icons get `title` and `aria-label`.

- **When there is no picture.** One large box in the middle. It says "Drop a PNG file here or click to choose. Paste (Ctrl+V) also works" and has [Start with sample]. On a view only screen it only says "There is no picture yet".
- **Top bar (one row of icons).** Six tools ([Choose piece], [Rectangle], [Ellipse], [Lasso], [Similar color], [Pan]), [Fit to screen], zoom level, canvas size, the [Choose] menu (invert, grow, shrink, clear, tolerance and connected only), [Upload picture] (another picture file as a piece), the [Save] menu (PNG size and [Save as PNG]), [Tool help], and [Pieces and info] at the right end.
- **Picture area.** The canvas is drawn over a checkerboard background (so transparent areas show). The wheel zooms, and dragging with [Pan], the middle button, or while holding Space moves it. The chosen area shows with a semi transparent color and border, and chosen pieces show with the border of their occupied rectangle and a name tag. Named regions show as borders when "Show regions" is turned on in the [Choose] menu.
- **Panel that appears after choosing.** It floats over the picture area (it does not change the picture area's size). If a place is chosen, it has [Lift], [Lift copy], [Erase], [Crop], [Change color], the words field, [Send to AI] and [×]. If a piece is chosen, it has the words field, [Send to AI] and [×]. It does not appear on a view only screen.
- **Editing pieces by hand.** Dragging a piece chosen with [Choose piece] moves it (several move together). Size, rotation and color changes are done with the number fields and sliders in the right panel.
- **Right panel (starts hidden).** The piece list (top to bottom; name, hide, up and down, remove), values of the chosen piece (name, move, size, rotation, hue, saturation, brightness, tint, opacity, [Restore erased areas]), values of the chosen place (how it was chosen, enclosing rectangle, pixel count, visible pieces, main colors) with [Keep as region], the region list (name, choose this region, remove), and the picture file list.
- **Dropping or pasting a file when there is already a picture** uploads that picture as a piece (same as [Upload picture]).
- **The initial size of PNG saving** is the original size. This is a screen that edits PNGs, so the original pixels are the default.
- **The border of the chosen area** is drawn along pixel boundaries as a black dotted line over a white line. The fill is light so the colors of the chosen area show.
- **Cursor.** If `capabilities().edit` is false, the editing buttons and the send bar are hidden.
- **Only chosen.** Each time the choice changes, it is reported with `setPick` (once, when a drag ends).
- **What must be seen at a glance.** The current picture, canvas size, chosen tool, zoom level, what is chosen, whether the screen is view only, and why an operation was refused.

The screen keeps two kinds of pixels. The pixels of each picture file (to check whether the clicked spot is transparent when finding the clicked piece), and the pixels of the whole currently visible picture (for choosing similar colors and finding colors). The latter is obtained by opening the same SVG shown on screen as an image at a `data:` address and drawing it on a canvas, and it is built once the first time it is needed after the picture changes.

## 10. Requests and notices for the core

| What | Status |
| --- | --- |
| Let `read_image` take a range (tile id, piece id, region id) and pass it to `renderOutput` | The core built it as a view condition (`view`, a JSON object) (commit b41c66a, rawdev 2026-11-25). The plugin was adjusted (section 8) |
| If resvg crashes (Rust panic), the core process goes down. It happens when a group that lies wholly outside the canvas has opacity or a mask | Reported to the core session with the smallest SVG (2026-11-25). The plugin was fixed so it does not output such SVGs (section 12.3). `aic.svg` and animation can output the same SVG, so the core should block it |
| When the screen reads a `data:` scope while other participants have unmerged changes, the core calls the logic once more and the same data is carried twice | Behavior is fine. It can be slow for large pictures, so it is a candidate to report |
| `packages/plugin-sdk`'s `Description` lacks `views`, and the `renderOutput` request lacks the `view` type | Reported to the core session (2026-11-25). The plugin added the types itself |
| The AI adding a picture file on this computer by path | To be decided after trying it |
| Format for exchanging pictures through outside connections (image generation models) | To be decided after trying it |
| Adding `aic.png` to the built-in plugin lists such as `packages/cli/src/cli.test.ts`, and `package-lock.json` | The core session took it. `cli.test.ts` was fixed, and `scripts/measure-switch.mjs` and the README list will be fixed by the core session when the plugin is committed |

## 11. Not in the first version

Brush painting, adding text, effects such as blur, filling in the empty spot left after lifting, the AI choosing by color, accepting JPEG and WebP, merging pieces, dragging handles to scale and rotate pieces, softening the edge of the chosen area, saving as an SVG file, swapping picture files.

## 12. Implementation record (2026-11-25, before commit)

### 12.1 What was built

`packages/plugin-png` (aic.png 0.1.0). Fable wrote the design, the drawing code (`src/draw.js`) and the view conditions (`src/view.ts`). Two Opus implementers built the logic and the screen at the same time from the design document, and an Opus writer wrote the manual.

| File | Content |
| --- | --- |
| `src/draw.js`, `src/draw.d.ts` | Draws pieces as SVG. The logic and the screen use the same text. After changing it, put it back into the screen file with `node packages/plugin-png/build.mjs` |
| `src/logic.ts`, `src/shapes.ts`, `src/model.ts`, `src/read.ts` | 14 operations, checks, reads, selection descriptions, output, AI guide |
| `src/view.ts` | View conditions of `read_image` (tile, piece, region and rectangle) |
| `src/samples.ts`, `check/make-sample.mjs` | The built-in sample (a 64x64 apple) and the script that makes it |
| `ui/index.html`, `ui/icon.svg` | The screen and the main icon (a white sun and mountain on an ochre `#b7791f` background; the color follows the color assignment rawdev decided) |
| `docs/manual.md` | Detailed user manual |
| `src/logic.test.ts`, `src/screen.test.ts`, `src/view.test.ts` | 50 tests |
| `check/screen.check.mjs`, `check/core.check.mjs`, `check/picture.try.mjs` | Real browser (headless Edge) checks. Fake host 14 steps (port 4531), real core 13 steps (port 4535), a trial with one real picture (port 4541, screenshots in `AIC_SHOTS`) |

### 12.2 What was checked

- `node --import tsx --test packages/plugin-png/src/*.test.ts`: 50 passed (logic 26, screen 20, view conditions 4). No errors for this package in `npx tsc --noEmit`. `aic plugin pack` passed (7 files, 92,028 bytes).
- `check/screen.check.mjs`: 14 steps passed. It compares the pixels Edge drew with the pixels resvg drew (chosen shapes in visible areas, erased areas, rotated pieces, hue, saturation, brightness, tint, opacity). 33 of 6,400 pixels differ at the edges (differences in how boundaries are smoothed).
- `check/core.check.mjs`: 13 steps passed. On the real core and real host screen, it actually presses through starting from a file, lifting by similar color, dragging to move, sending with words and the AI reading it, the screen changing when the AI edits, PNG saving (0 pixels different from the screen), `read_image` (identical to the saved PNG down to the pixel), ellipse and lasso, [Change color], the buttons in the piece list, [Upload picture], drag and drop, and [Crop].
- `check/picture.try.mjs` was run with the real otter picture (1254x1254, 1.1MB). From picking the file to the picture showing took 1.2 to 2 seconds, similar color choosing 0.25 seconds, lifting 0.9 to 1.3 seconds, `read_image` at 768 0.4 seconds, one tile (`q.2.1`) 0.3 seconds, and PNG saving 1.2 seconds. The envelope was lifted, its hue rotated and moved, and the tail tip was chosen and sent, and the AI lifted that exact shape and applied orange.
- With a large picture (2.26MB, 1200x1200), the longest logic call (`canvas.start`) took 0.34 seconds.
- Not checked: paste (Ctrl+V), wheel zoom and panning with Space were not seen in a real browser (tests only check the handlers). The largest pictures such as 4096x4096 were not tried. The view only screen when the cursor is with the AI was not seen on the real host (only the case where `capabilities().edit` is false was checked). It was not used in a real AI chat window. There is no example (`samples` in the manifest).

### 12.3 SVGs that crash resvg (2026-11-25)

While trying view conditions on the otter picture, `read_image` was seen taking down the whole core process. resvg (the current `@resvg/resvg-js` is built from resvg git 3495d87) stops with a Rust panic, which try/catch does not catch.

| SVG that crashes | Cause |
| --- | --- |
| A group lying wholly outside the drawing area (viewBox) has `opacity` or `mask` | The `unwrap` at `geom.rs:27` gets None. It happens regardless of size. It does not happen with only a filter |
| The region of a filter using `feFlood` and `feComposite` extends outside the drawing area | At `filter/composite.rs:27` the two inputs have different heights (it happened with `q.2.1` of the otter picture at size 512) |

The smallest SVG is `<svg ... viewBox="0 0 313 251"><g transform="translate(2000 2000)" opacity="0.9"><rect width="313" height="251" fill="#48c"/></g></svg>`. The first case happens even without view conditions. It is enough for the person to drag a piece with changed opacity off the canvas, or crop, and then save as PNG.

What was fixed in the plugin is the three guards in section 6.1. Seven pieces (including one outside the picture, one touching the edge by only 0.3 pixels, and one scaled to 1/100) were drawn 1,012 times with 89 parts and 11 sizes, and it did not crash (the script is `png-plugin-experiments/fuzz.mjs` in the session notes folder). After changing tint to a single `feColorMatrix`, the pixels are the same as with the earlier method. Blocking it in the core (running resvg in a separate process, or upgrading the version) was reported to the core session.

### 12.4 Decided during implementation

Reflected in sections 5, 7.2 and 9. The main points: `reason` of `canvas.start` may be omitted, lifting and erasing that point at a piece that does not overlap are refused, the screen's [Change color] sends only a copy lift and sends the color when the slider is released, when sending a place chosen by pixels the region id is also put in `where`, the fill of the chosen area is light (opacity about 0.15) and recognized by its border, and notices for operations the person did are shortened to the first sentence of the summary (up to 80 characters).

- **Line endings.** This repository is checked out with CRLF on Windows. When `build.mjs` puts the text of `draw.js` into the screen file, it follows the screen file's line endings, and the screen tests compare after normalizing line endings.
- **When the original piece is removed**, one "the target it pointed at was removed" notice appears for each piece lifted from it (because `from` is a weak reference). If it is too many in use, it will be reduced.
- **With a similar color tolerance of 32**, clicking the otter's envelope chooses only the flap (the blues of the flap and body differ). Click more with Shift or raise the tolerance.

### 12.5 Remaining

- Trying it in a real AI chat window (whether it moves between tiles while editing, whether it uses view conditions).
- Making an example (`samples`). Export the work the AI did with the built-in sample using `aic export-sample`.
- Run the tests again once the core blocks resvg crashes.
- The items in section 11.

## 13. Receiving picture files as files of the core's work (2026-11-29, 0.2.0)

rawdev said "Come up with a way to put pictures drawn outside into the png plugin", and of three proposals answered "1 and 2 are good" to number 1 (accepting formats such as JPEG and WebP) and number 2 (the AI adding a picture file on this computer by path), then asked "base64 is for history, isn't it? Can't we just use binary for the final data rather than history?" Moving pictures into files of the core's work (032 section 37) stores them as binary, so it was proposed to combine the two proposals this way, and rawdev said "Go ahead". Number 3 (image generation models and exchanging pictures through outside connections) is postponed as in section 1 item 4.

### 13.1 Why change

- The `data` of an `image` record is JSON text, so it was stored as base64. It grows by about a third and is carried in the state every time the logic is called (`project`, `validate`, `renderOutput`), which is why there were limits of 4MB per picture file and 7,000,000 characters for the whole state (section 3.3).
- The core keeps files of a work byte for byte (named by sha256, identical bytes stored once), and keeps those over 10MB outside the change history. The plugin record holds only the file id. The logic only needs size and format and does not need to know pixels (same grounds as section 1 item 2), so nothing is lost.
- The core replaces `asset:<key>` in the SVG of `renderOutput` when drawing. `read_image` uses the reduced picture first, and PNG saving uses the small original first (032 section 37 item 9).

### 13.2 record

`image` has two shapes. `dataVersion` stays 1 (plugin-guide section 5: when adding fields, only `version` is raised and the new code also reads the old shape). Old works still open.

| Shape | Fields | When |
| --- | --- | --- |
| File | `name`, `mime` (`image/png`, `image/jpeg`, `image/gif`), `width`, `height`, `bytes`, `file` (a work file id such as `file-3`) | Pictures newly added from 0.2.0 |
| base64 | `name`, `mime` (`image/png`), `width`, `height`, `bytes`, `data` | Works from 0.1.x and the built-in sample. From 0.3.0, newly added pictures do not accept this shape (section 15) |

- Several `image` records may point at the same file id (the core keeps identical bytes as one).
- WebP is not accepted, because the core's resvg cannot draw it. The screen converts it to PNG before adding (section 13.4).
- Limits: pictures in the file shape do not count toward the 4MB and 7,000,000 character limits. The limit for one file is the core's (1GB). The 4096 pixel long side and 20 picture files stay (they are canvas limits, and the core draws at that size).

### 13.3 Operation input

- The `image` of `canvas.start` and `piece.add` is `{ name, data }` (old shape) or `{ file, name?, width?, height?, mime? }`.
- **Size and format come from the core's facts.** The core also passes `state.files` to `plan` (the core session took this, 2026-11-29). These are facts about the files the instance's records point at and about file ids that appear as whole string values in the operation input. If there are facts, size, format and name (when `name` is omitted) come from them, and it is refused if it is not a picture, is WebP, has a long side over 4096, or differs from `width` and `height` of the input. On an old core without facts, the screen must put the `width`, `height` and `mediaType` it got from the `pickFile` answer into the input (the same method as `asset.add` of HTML design).
- **When it differs from the facts.** `project` and `renderOutput` receive the facts. If the size or format in the facts differs from the record, the picture file line of `read_concept` says "the actual size of the file is ...". Drawing uses the record's size (the picture is stretched or shrunk to that size). If the facts say it is not a picture (`kind` is not `image`) or it is WebP, that line says it cannot be drawn, and drawing leaves that piece as an empty area. The logic sets `href` to `#aic-missing-file` and does not put it in `assets` (if it were left to the core, PNG saving would pass the WebP original and could differ from `read_image`). `bytes` is also accepted as optional input (there is nowhere else to fill it in on an old core without facts).
- The shape of a file id is `^file-[1-9][0-9]*$`. The logic cannot know in `plan` whether the file exists. The core refuses with missing data when drawing.

### 13.4 Screen

- **How pictures are added.** If the host has `capabilities().files`, they are added as files of the work. If not (old host), they are added as base64 as before. From 0.3.0, they are not added as base64, and the person is told to upgrade AIC (section 15).
  - Pressing [Choose picture] or the large box shown when there is no picture calls the host's `pickFile({ accept: ['image'] })`. If the answer's `mediaType` is PNG, JPEG or GIF, the operation is sent with that file id.
  - Drag and drop and paste upload through the host's `addFile({ name?, data })` (`data` is a Blob, ArrayBuffer or byte array; checks and answer are the same as `pickFile`). Whether it exists is checked with `capabilities().files.addFile === true`. If not, it is added as base64.
  - WebP and other pictures the browser can open (such as BMP) are drawn on a canvas by the screen, converted to PNG and then added. A WebP already uploaded through `pickFile` is read with `readFile({ original: true })` and converted, and if there is no call to upload the converted PNG, it is added as base64 (up to 4MB). The conversion is reported in the status line.
  - When adding as base64, JPEG, GIF and WebP are also converted to PNG (the old shape is PNG only).
  - If a non picture file is chosen, it says "This is not a picture file" and sends no operation. The chosen file stays in the core (a small file is part of the change history, and for a large file the core asks whether to delete it).
- **Fetching pixels.** Pictures in the file shape are fetched with `readFile({ file, original: true })`, and if refused because the file is large (over 10MB), the reduced picture (long side 1024px) from `readFile({ file })` is fetched. The screen stretches it to the record's size, draws it and reads the pixels. So for large files, similar color choosing and finding the clicked piece have the precision of the reduced picture. The status line reports when a reduced picture is in use.
- **Drawing.** `dataOf` of `draw.js` returns the whole address to put in `href`, not base64. The screen gives `data:` addresses (`data:image/png;base64,…` for base64 pictures and the `dataUrl` of `readFile` for file pictures), and the logic gives `data:` addresses for base64 pictures and `asset:<picture file id>` for file pictures. Of the `href` values the screen filters before drawing, it keeps only those starting with `#`, `data:image/png;base64,`, `data:image/jpeg;base64,` or `data:image/gif;base64,`.

### 13.5 Logic output

- `renderOutput` also outputs `assets: [{ key: "im3", file: "file-3" }]` for each file picture. The key is the picture file id. Only pictures used by visible pieces are included.
- The picture file line of `read_concept` gives the format and, for a work file, its id.
- The `data:` scope (section 6.3) gives only base64 pictures and chosen shapes. Asking for the name of a file picture is refused with "This is the work file file-3. Read it with readFile".

### 13.6 Pictures the AI adds

They are added with the core's MCP tool `add_file { document, path, name? }` (the core session took this, 2026-11-29). Only AI participants, only absolute paths, and only PNG, JPEG, GIF and WebP are accepted, not SVG. The answer is `{ ok, file: { id, kind, mediaType, bytes, fileName, large, width, height, reduced }, existed, summary }`, and a file notice goes to the person's screen. The AI calls `piece.add` (or `canvas.start` if there is no canvas) with that `id`. The core cannot draw WebP, so the AI asks the person to drag it onto the screen (the screen converts it to PNG). On an old core without `add_file`, the AI saves the picture file and asks the person to drag it in.

### 13.7 Notices for the core

- PNG saving (`drawOriginal`) does not draw large originals (over 10MB) and uses the reduced picture instead. A PNG with a 4096 pixel long side easily exceeds 10MB, so adding such a picture and saving gives a stretched 1024px picture. We asked for large originals to be drawn too when they are within the canvas size (2026-11-29). The core session is looking at drawing from the original only when the original's long side is within 4096 and the original exists (memory was the reason large originals were not drawn).
- The core fixed it in 81af6bd (032 section 37 item 18; not in install package 0.3.11). If the original exists, is PNG, JPEG or GIF, has a long side of 4096 or less and is 100MB or less, PNG saving draws the large original. The limit for the saved PNG is 72MB. If the original cannot be drawn, the `saveOutput` answer gets `reduced: N` and one summary line. The "large picture" step of `check/core.check.mjs` starts with a 14MB 4096x1024 PNG, sees the screen report "Reduced picture", and sees that the saved PNG is 4096x1024 and matches the original in every pixel (2026-11-29). Install package 0.3.12 (7573d4a) with this core came out, and the manual of aic.png 0.2.1 (983eaf1) says "PNG saving draws from the original even for large pictures (from AIC 0.3.12)".

### 13.8 Removing a picture added by mistake (2026-11-29)

rawdev tried paste and said "I think there should be a ctrl-z feature or a delete feature. If I paste by mistake there's no way to remove it". There is no undo for the person on screen in the core and host (only the AI's `restore`). Of three proposals rawdev said "only 2 and 3", then "add a button for the delete key too". Ctrl+Z for the person is the core's job, so it is not done this time.

- **Removing pieces.** Chosen pieces are removed with Delete or Backspace (`piece.remove` for each piece in one operation). This does not happen when focus is in a text field or the screen is view only. While pieces are chosen, a remove button shows in the top icon bar, and the chosen piece info in the right panel also has a remove button. The trash button in the piece list stays.
- **[Start over].** A new operation `canvas.clear` (`reason`) removes the canvas and all picture files, pieces and regions. Without a canvas it is `INVALID_STATE`. Opening the [Start over] menu in the top bar asks "This removes the whole picture", and it is sent only when [Yes, start over] inside is pressed (the sandbox screen has no `window.confirm`; it works the same way as the choose menu and the save menu). After that, the large box shown when there is no picture appears again. The AI uses it only when the person asks to start over.

## 14. Future work: editing pixels with OpenCV (2026-11-29, not decided)

In the core session, while talking about drawing pictures with OpenCV, rawdev said "If it's about editing png at the pixel level, we could also use opencv", and "add it as future work". Nothing is decided yet, and below is the plan the core session put together.

- **Place.** The plugin logic cannot compute pixels (5.6 seconds to decode a PNG; the limit was 2 seconds then and is 10 seconds since 2026-12-16, but the core is held up for that time), and the approach of never changing original pixels and only stacking edits (999 section 4.6) stays. OpenCV is kept as a tool outside the plugin. The AI makes a new PNG from the original or a piece in the shell, adds it with `add_file`, and uses it as that piece's picture. The current contract between the core and the plugin is enough.
- **What it can fill in.** Effects such as blur and filling the empty spot left after lifting (inpaint), which were left out in section 11, plus noise removal, sharpening, background removal and outline extraction.
- **What it costs.** Each edit leaves the whole PNG as a new file (10MB or less goes into the change history). The result is pixels that cannot be recomputed, so changing the strength means making it again from the original. The person's computer needs Python and OpenCV.
- **To do.** Write in the aiGuide when to use OpenCV and when to use the current operations (color change filters, erasing). Decide how to record which piece a produced PNG replaced (swapping a piece's picture, section 11).

## 15. New pictures only as files of the work (2026-11-30, 0.3.0)

While organizing 032 section 43.6, the core session passed on rawdev's words: "Didn't we decide to handle pictures as binary? I don't think base64 is needed in final storage". 0.2.0 kept base64 input (`{ name, data }`) for old hosts, so the AI could still put base64 pictures into records. rawdev's promotional content work has three base64 pictures (about 1.9MB, 1.9MB and 0.8MB) added before 0.2.0 (2026-11-29 13:55) in its records and change history. Three changes were proposed, and rawdev said "Go ahead as proposed".

### 15.1 New pictures only in the file shape

- The `image` of `canvas.start` and `piece.add` accepts only `{ file, ... }`. `{ name, data }` is refused with INVALID_INPUT, with a message to save it as a file and add it with `add_file`, or to ask the person to drag it onto the screen.
- The built-in sample is a small PNG inside the plugin (an apple, about 1KB), so it is still kept as a base64 record (`sampleImage`).
- Old base64 records are still read, drawn and edited. `dataVersion` stays 1.
- The screen always adds pictures as files of the work. Choosing uses `pickFile` (capabilities().files), and drag and drop and paste use `addFile` (files.addFile, from AIC 0.3.11). On an old host without that call, it says "AIC 0.3.11 or later is needed" and sends nothing. The screen's hidden file picker (`#filePick`) and base64 check (`checkPng`) were removed.

### 15.2 Turning old pictures into files (`image.toFile`)

- The logic cannot create files, so the screen does the conversion. When a picture file in the screen data has `old: true` (a base64 picture that is not the built-in sample), a [Store as files] (파일로 바꾸기) button shows in the top bar. It is not converted automatically, so that merely opening does not change the work. It does not show on a view only screen or on a host without `addFile`.
- When pressed, the screen uploads the bytes of the base64 it fetched through the `data:` scope as is with `addFile`, and sends `image.toFile { image, file }` with the received ids, one per picture, in one request. If even one fails to upload, nothing is sent.
- The logic cannot see bytes, so it looks at the facts the core passes to `plan`. Without facts it is INVALID_STATE, and if it is not a picture, not PNG, or its width, height or byte count differs from the record, it is INVALID_INPUT. If they match, the record is changed to the file shape (`name`, `mime: image/png`, `width`, `height`, `bytes`, `file`). Pieces and the picture stay the same.
- Only the current state gets smaller. The base64 in past change history stays, and clearing it goes together with "clearing old history" in 032 section 43.9. The core's moving of archived works (032 section 43.4) moves records as they are, so if they are converted before moving, the archived work is also in the file shape.

### 15.3 Chosen shapes (mask) stay in records

- A chosen shape is not a picture file but edit content describing what was edited. It has only two values, black and transparent, so it is much smaller than a picture, and it has a limit (800,000 characters).
- Turning them into files would create one file in the core for every choice, and it would have to be checked again whether resvg crashes when drawing `asset:` inside a mask (section 12.3). The risk is larger than the gain, so it is not changed.
