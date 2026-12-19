# Mark pen

`packages/mark-pen` is a shared screen module for AIC plugins. The person picks a color and a width and draws marks over
the plugin screen, then sends them to the AI with what they selected, so "here, like this" takes one stroke instead of a
paragraph.

**A mark is not work content.** The pen never sends an operation, so a mark is never kept in the work, in its history
or in a saved file. Marks are drawn on their own layer over the screen and go to the AI only as part of the selection the
screen shares (`setPick` and `shareSelection`, plugin guide section 4.4), in `payload.marks`. They stay on the screen
until the person clears them.

The module is plain JavaScript for the browser side of a plugin. It knows nothing about the core, the logic or any one
plugin, and uses no library: plain DOM and one SVG layer.

Used by: `aic.png` (`packages/plugin-png`) and `aic.svg` (`packages/plugin-svg`).

## What the person does

- A pen button on the plugin's top bar. Pressing it turns the pen on, opens a small window and shows the button pressed.
  The window folds away when drawing starts, so it never covers the place being marked; the button opens it again, and
  a press while the window is open turns the pen off. Esc turns it off too. While the pen is on, the plugin's own
  selecting and moving stop. The marks stay when the pen is off.
- The small window: 30 colors (6 columns, 5 rows: black, white and grays, red, orange, yellow, green, teal, blue,
  purple, pink, brown and light pastels), a width slider with a preview line, the drawing mode, and [Clear marks].
- **Pen**: hold the button and drag. **Lines**: click point by point. Double-click or Enter ends the line, Esc drops
  the line being drawn, a click on the first point closes the shape, and Shift keeps 45 degree steps. Backspace takes
  back the last point.
- Each mark gets a number badge, so the person can say "remove the part under mark 1" or "make the red line straight".
- The last color, width and mode are kept with the host's view state of the screen (not in the work, see below).

## Using it in a plugin

The screen cannot load other files, so the plugin carries the text of `src/mark-pen.js` in its `ui/index.html`. Put
these two lines inside the screen's `<script>` and let `build.mjs` copy the text between them from
`packages/mark-pen/src/mark-pen.js` every time it builds (the same way `draw.js` and `sequence.js` are copied):

```js
// mark-pen:begin
// mark-pen:end
```

On the screen this gives top-level names that start with `mp`, `MP_` or `createMarkPen`. Do not use those names for
your own variables. Then make one pen at the start:

```js
const pen = createMarkPen({
  host: stage,                                    // the element that holds the content (position: relative)
  toContent: (clientX, clientY) => [x, y],        // content position under the pointer, or null where there is none
  toScreen: ([x, y]) => [px, py],                 // host pixels from the top left of host
  describeAt: (points, mark) => ({ parts: ['pt3'] }), // optional: what is under a mark (any JSON), or null
  lang: 'en',                                     // 'ko' for Korean; change it later with pen.setLang
  notify: (text, bad) => toast(text, bad),        // optional: shows the limit notices
  ignore: (e) => spaceDown,                       // optional: presses the plugin keeps (Space held to pan)
});
pen.onChange(() => { render(); notePick(); });
toolbar.append(pen.button());
if (caps.viewState === true) pen.setStorage(mpViewStateStorage(call, 'markPen'));
```

| Call | What it does |
|---|---|
| `pen.button()` | The toolbar element (the pen button and its small window). The same element every time, so a rebuilt toolbar can put it in again. Hide it where the screen cannot send |
| `pen.marks()` | The marks as they go to the AI (below). `pen.marks({ over: false })` leaves out `over` and does not call `describeAt`, for showing them |
| `pen.count()`, `pen.summary()` | How many marks, and a short line such as `2 marks: 1 red, 2 blue` for the message box |
| `pen.clear()` | Removes all marks |
| `pen.onChange(cb)` | `cb()` runs when a mark is added, the marks are cleared, or the pen turns on or off. Returns a function that removes `cb` |
| `pen.redraw()` | Draws the marks again. Call it after the view zooms or moves |
| `pen.isOn()`, `pen.setOn(on)`, `pen.drawing()` | Whether the pen is on, turn it on or off, and whether a mark is being drawn |
| `pen.setLang(lang)` | Changes the language of the small window |
| `pen.setStorage(storage)` | `{ get(), set(value) }` for the color, width and mode. `mpViewStateStorage(call, key)` makes one on top of the host's `readViewState` and `saveViewState`, under `key` inside the screen's one view state value |
| `pen.handleKey(e)` | The pen's keys. The pen already listens on `window` (capture), so a plugin only calls this itself when there is no `window` |
| `pen.destroy()` | Removes the layer, the button and the key listener |

What the plugin does around it:

1. **Send the marks.** Put `pen.marks()` into the selection the screen already sends, as `payload.marks`. When
   nothing is selected but there are marks, send them alone (for example `{ format, kind: 'marks', marks }`). Add the
   ids in `over` to `records`. Keep the marks on the screen after sending.
2. **Show them in the message box.** Show `pen.summary()` in the box where the person writes to the AI, and hide the
   box while the pen is on (the person is drawing). Show the box when there are marks even if nothing is selected.
3. **Tell the AI.** In `describeSelection`, write the marks out (number, color, points, what is under them), and say
   in `aiGuide` that a mark is the person's explanation, not content: the AI acts with the existing operations.
4. **Leave presses and Esc to the pen while it is on.** The pen's layer takes the presses and the pen takes Esc first,
   but a plugin that also listens elsewhere (the panel, its own window key listener) should check `pen.isOn()`.

The sandbox of a plugin screen blocks the browser's own storage. So the pen keeps its choices with the host's view state,
which the host keeps in its browser for each screen. A new screen starts with red, width 4 and the pen mode.

## What the AI gets

`pen.marks()` gives one object per mark:

```json
{
  "n": 1,
  "color": "#e03131",
  "colorName": "red",
  "width": 2,
  "kind": "pen",
  "closed": true,
  "points": [[12.5, 40], [80, 41.5], [78, 96], [14, 92]],
  "bbox": [12.5, 40, 67.5, 56],
  "over": { "pieces": ["pc3"], "regions": [] }
}
```

- `points` and `bbox` are content positions with one decimal place (`digits` changes it). `width` is in content
  units too: the screen width chosen in the window divided by the zoom when the mark was drawn.
- `kind` is `pen` (dragged) or `polyline` (clicked). `closed` is true when a line was closed on its first point, or
  when a pen stroke ends within 10 screen pixels of its start (and is larger than a scribble). A closed mark does not
  repeat its first point at the end. A single click with the pen is a mark with one point.
- `colorName` is the plain English name of the palette color. It stays English on a Korean screen, because the AI
  reads it.
- `over` is whatever `describeAt` returned, and is left out when it returned `null`.

**Point reduction.** A pen stroke takes a new point every 2 screen pixels, then Ramer-Douglas-Peucker keeps only the
points farther than 1 screen pixel from the simplified line. If a stroke still has more than 200 points, the tolerance
grows by half until it fits.

**Limits** (`MP_LIMITS`): 20 marks, 200 points in one mark (a line of clicks ends there), and 1,500 points in all marks.
A mark over a limit is not added and `notify` tells the person. With these limits the marks stay well under the core's
64 KB limit for a selection.

## Tests

```bash
node --import tsx --test packages/mark-pen/src/index.test.ts
```

The test checks point reduction, 45 degree steps, closed shapes, the round trip between screen and content positions,
the limits, the color names, the keys, the language and the stored choices, with a small fake DOM. How the pen works on a
real plugin screen is in `packages/plugin-png/src/screen.test.ts` and `packages/plugin-svg/src/screen.test.ts`.
