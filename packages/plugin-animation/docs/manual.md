# Animation manual

This is the detailed manual that people and the AI read together. You open it from the plugin window of the AIC screen with [설명서] (Manual), and the AI reads it with `read_plugin_manual`.

## What this screen does

It adds motion to small SVG pictures such as icons and 2D sprites. The picture is at the top and a timeline is below it. You play the motion, then point at a paused moment or a time range on the timeline and talk with the AI to change the motion. You save the result as a self-animating SVG file or an HTML file.

If you only need one still picture, the SVG Image plugin fits better. This screen draws with the same parts as the SVG Image plugin, and the drawing operations are the same.

## How a picture and its motion are built

- **Picture**: there is one per screen. Its width and height are set when you start and do not change. The length of the motion (in seconds) and whether it starts over when it ends can be changed later.
- **Part**: each shape that makes up the picture. There are rectangles, circles, ellipses, lines, polygons and paths. Ids look like `pt1`, `pt2` and stay the same when you rename or move a part.
- **Group**: a part that holds other parts. When you move or rotate a group, the parts inside move with it. Group the things that move together (an arm, a head, a wheel) and move the group.
- **Pivot**: the one point that stays still when a part is rotated or resized. For an arm it is the shoulder, for a wheel the center. Each part has one, and it does not change during the motion.
- **Keyframe**: a point that says "this property of this part has this value at this second". Ids look like `kf1`. The screen fills in the values between two keyframes.
- **Property**: there are six things that can move.

  | Property | Name | Value |
  | --- | --- | --- |
  | Position | `move` | `[x, y]`. How far the part is moved in the picture |
  | Rotation | `rotate` | Degrees, clockwise. 720 turns it twice |
  | Size | `scale` | One number or `[width, height]`. 1 is the original size |
  | Opacity | `opacity` | 0 to 1. At 0 it is invisible |
  | Fill color | `fill` | `#rrggbb`. Only for shapes with a fill |
  | Stroke color | `stroke` | `#rrggbb`. Only for shapes with a stroke color |

- **Ease**: how the value changes from one keyframe to the next. It is one of five.

  | Name | Meaning |
  | --- | --- |
  | `linear` | Steady |
  | `ease-in` | Slow start |
  | `ease-out` | Slow stop |
  | `ease-in-out` | Slow start and slow stop |
  | `hold` | Stays, then jumps at the next keyframe |

- **Mark**: a name given to one moment or a time range. Ids look like `mk1`. If you name times like "highest point" or "walking", you can talk with names instead of numbers.

These are the rules for values.

- A property without keyframes always has the value written on the part.
- A property with keyframes keeps the first value before the first keyframe and the last value after the last keyframe.
- Each property is computed on its own. Position and rotation keyframes can be at different times.
- Time is in seconds, up to a thousandth of a second.

## The screen

- **Top bar**: one row of icons. From the left: four tools ([Select], [Point], [Move parts], [Pan]), the fill and stroke color boxes, zoom out, zoom in and [Fit to screen], then the picture size and length. On the right are [Save], [How to use], [Show timeline rows] and [Selection and lists]. Hover over an icon to see its name and what it does.
- **Picture**: the picture at the play position. Selected parts show a frame and their name. When you select one part that moves, a dotted line shows where it goes.
- **Timeline**: at the top are [Play], [Go to start], the current time and length, [Stamp keyframe] and [Delete selected keyframes]. Below that is the ruler with ticks, marks and the play position. Below the ruler, each part that has keyframes or is selected gets a row. Click the triangle on a part row to open one row per property. The dots on a row are keyframes.
- **Send box**: appears at the top of the picture area as soon as you select anything, and goes away when nothing is selected. It shows what you selected. Write a message and press Enter or [Send to AI]. Your message says what to do with the selection: change it, or use it as an example ("make the other ball bounce like this one"). Without a message the AI takes it as a place to change. It hides while you drag on the picture, and it does not appear on a view-only screen.
- **Side panel**: hidden at first. Open it with [Selection and lists]. It shows the values of what you selected, editing one keyframe, naming, the picture length and loop, the part list and the mark list.
- **Language**: the screen text follows the language of the AIC screen (English or Korean). The button names in this manual are the English ones. What the screen sends to the AI stays in English.

## What you and the AI can do

| Task | What you do | What the AI does |
| --- | --- | --- |
| Start | On the start screen, press [Start with this sample] on a sample, or write a width, height and length and press [Start with an empty picture] | Asks you first, then `canvas.start` |
| Draw | Nothing. Ask the AI in words | `part.add`, `part.set`, `part.group`, `part.order`, `part.remove`. The same as the SVG Image plugin |
| Play and pause | The [Play] button or Space | Nothing. Playing happens only on your screen |
| Move the time | Click the top of the ruler, drag the red handle, or use the left and right arrow keys (with Shift for bigger steps), Home and End | Nothing. To read a moment, it gives `read_concept` the scope `t=0.6` |
| Make motion | Select a part, write the values at the current moment with [Stamp keyframe], then move the time and drag the part | Gives `key.set` a part, a time and the values at that moment |
| Move a part | Drag it with the [Move parts] tool. If its position has keyframes, the keyframe at the current moment changes. If not, the part's position changes | `key.set` if there are keyframes, `part.place` if not |
| Change a color | Select a shape and use the color boxes on the top bar. If that color has keyframes, the keyframe at the current moment changes | `key.set` if there are keyframes, `part.set` if not |
| Move keyframes | Drag a dot on the timeline sideways. If several are selected, they move together. Hold Alt while dragging to snap to a thousandth of a second | `at` of `key.update`, or `key.shift` for several |
| Edit a keyframe | Select one dot, change its time, value or ease in the side panel, then press [Apply] | `key.update` |
| Delete keyframes | Select dots and press Delete or [Delete selected keyframes]. If a part and a time range are selected together, the keyframes inside are deleted | Asks you first, then `key.remove` |
| Name a time | Select a moment or a time range, write a name in the side panel and press [Add mark] | `mark.add` |
| Length and loop | Change them under "Picture" in the side panel and press [Change length and loop] | `canvas.set` |
| Point and talk | Select, write a message in the send box and press [Send to AI] | Reads it with `read_selection` |
| Only select | Select, then say "this" or "this moment" in the chat | `read_selection` shows it as "화면에서 지금 고른 것(보내지 않음)" (picked on screen now, not sent) |
| Save | [Save as moving SVG], [Save as HTML] or [Save first moment as PNG] in the [Save] menu | Nothing. You save from the screen |

## Selecting in detail

On this screen you can say exactly what you are pointing at. There are four kinds of selection, and you can combine them.

| What you select | How |
| --- | --- |
| Parts | Click in the picture. The first click selects the outermost group, and clicking the same spot again goes one level inside. Shift-click adds or removes. You can also click a part name on the timeline or in the part list in the side panel |
| Properties of a part | Open a part row on the timeline and click a property name (position, rotation and so on). Shift adds more |
| One moment | Click the top of the ruler. Dragging the play position or pausing also selects that moment |
| A time range | Drag sideways on the ruler. Clicking a mark selects its moment or time range |
| Parts and time together | Drag sideways across a part row or a property row. Dragging across several rows selects all of them. Just clicking a row selects that row and that moment |
| Keyframes | Click a dot on the timeline. Shift adds or removes. A dot on a part row stands for the keyframes of all that part's properties at that moment |
| A spot on the picture | Click a spot with the [Point] tool, or drag over empty space with the [Select] tool to mark an area |

Rules to know:

- Parts and time are set separately and sent together. If you select a part and then drag on the ruler, you get "this part in this time range". The selected time stays when you select another part.
- Selecting keyframes clears the parts, time and spot, because one keyframe already sets the part, property and time.
- Selecting a spot (a point or an area) clears parts and keyframes, but the time stays. Use it to say where something should go, as in "here at 0.6 seconds".
- Esc or [×] in the send box clears everything you selected. The play position stays.
- The moment you were looking at, and whether it was playing, always go with your selection.

Examples:

- "The rotation of this arm between 1 and 2 seconds": open the arm row and drag across the rotation row from 1 to 2 seconds.
- "The ball is too flat here": pause at that moment and click the ball.
- "Make this keyframe a little later": click the dot and say it. Or drag the dot yourself.
- "At 2 seconds it should be here": click 2 seconds on the ruler and click that spot with the [Point] tool.

## What the AI reads

`read_concept` with no scope gives the picture, marks, part tree and motion. The text in square brackets is how the value changes from that keyframe to the next. The built-in sample's part and mark names are in Korean, because they are content of the sample.

```text
Animation picture (cv1): 160×120, length 1.2s, starts over when it ends. 5 parts (shapes 4, groups 1), 16 keyframes, 4 marks.

Marks (names given to times)
- (mk1) "바닥에 닿음" 0s
- (mk2) "올라감" 0s~0.6s

Parts (from the bottom layer up. The placement and colors here are the values of properties without keyframes)
- (pt1) "바닥" line x1 20 y1 102 x2 140 y2 102, stroke #8d6e63 width 2
- (pt3) "공" group, 2 parts, pivot (80, 100), 7 keyframes (move, scale)
  - (pt4) "공 몸통" circle cx 80 cy 86 r 14, fill #e53935, 3 keyframes (fill)

Motion (parts with keyframes. ...)
- (pt3) "공" group
  - move: (kf1) 0s (0, 0) [ease-out] (kf2) 0.6s (0, -60) [ease-in] (kf3) 1.2s (0, 0)
```

What it reads depends on the scope.

| Scope | What it reads |
| --- | --- |
| `pt3` | That part's shape values, placement, all its keyframes, and the parts inside if it is a group |
| `kf2` | That keyframe and the keyframes just before and after it for the same property |
| `mk2` | That mark and the keyframes in its time range |
| `t=0.6` | That moment: the values of parts with keyframes, the area each part covers, and a letter map |

The letter map splits the picture at that moment into 16 columns and writes one letter in each cell for what is drawn on top there. Each top-level part (or group) has one letter. Below is the moment the ball is highest.

```text
................
.......cc.......
.......cc.......
.......cc.......
................
(middle rows left out)
..aaaaabbaaaaa..
................
a (pt1) "바닥" line
b (pt2) "그림자" ellipse
c (pt3) "공" group
```

`read_image` shows it as a picture. `view` chooses what to see.

| `view` | What the AI sees |
| --- | --- |
| `{ "time": 0.6 }` | The whole picture at 0.6s. Without `view` it is the picture at 0s |
| `{ "time": 0.6, "region": { "x": 60, "y": 10, "w": 40, "h": 40 } }` | Only that area of the picture at 0.6s, in picture units. The area must be inside the picture |
| `{ "time": 0.6, "part": "pt3" }` | The area that part (or group) covers at 0.6s, with a margin of a tenth of its longer side. Other parts in that area show too. A moving part is followed, so the view is different at each moment, even outside the picture |

`time` can be left out with `region` or `part`, and then it is 0s. `region` and `part` cannot be given together. The `size` of `read_image` (the number of pixels on the longer side) applies to the chosen area, so a smaller area shows more detail. If a value is wrong, for example a time outside the length or an area outside the picture, no picture is given and the reason and the accepted values are shown. To see values and areas as text, read with `t=`.

Motion does not show in one picture, so `read_content` gives several moments in one call: a short text of what is changing at each moment, then a small picture of each moment with its time and mark names. Without `view` the moments are the start, every quarter of the length, the end and the marked times (at most 8).

| `view` of `read_content` | Moments |
| --- | --- |
| none | The start, every quarter of the length, the end and the marked times |
| `{ "times": [0, 0.3, 0.6] }` | These times, 1 to 8 of them |
| `{ "mark": "mk2" }` | 5 even moments over a time range mark, or the moment of a moment mark |

Add `part` or `region` to see only that area at each moment. With `part` the view does not follow the part: it is one area that holds the part at all the moments, so you can see it move.

When the AI reads what. Text is cheap and exact, and a picture costs input in proportion to its size. So the AI reads the content with `read_concept`, and after changing keyframes it checks two or three moments with `t=`. After changing how something looks (a new part, a shape, a color), it looks at one moment with `read_image`. When it finishes a new motion, or when you ask how it moves, it looks at several moments with `read_content` at a small size. It does not read a picture after every operation.

The AI reads what you pointed at with `read_selection`. The values are computed again from the screen as you see it now.

```text
The paused moment the person was looking at: 0.3s.
Selected time: from 0.3s to 0.9s (0.6s long).
1 selected targets:
- (pt3) "공" group. Selected properties: move
  - move: (0, -41.08) at 0.3s, (0, -41.08) at 0.9s. Keyframes in the range: (kf2) 0.6s (0, -60) [ease-in]. Just before: (kf1) 0s (0, 0) [ease-out]. Just after: (kf3) 1.2s (0, 0) [linear]
```

## Working together

1. You say what should move and how. The AI asks for the picture size and length, then starts.
2. The AI draws the picture. It groups parts that move together and sets the pivot of groups that rotate or resize.
3. The AI writes the values at each key moment with `key.set`, and names key moments with `mark.add`.
4. The AI reads two or three key moments with `t=` to check the motion came out as meant, then asks you to play it.
5. You play it, pause at a moment that looks wrong or drag a time range on the timeline, and say what you want.
6. The AI reads what you pointed at with `read_selection` and changes only the range you pointed at, on the part you pointed at.
7. When you like it, you get the file with [Save].

## Things the AI asks you first

- Whether to start from a sample or an empty picture, and the picture size and length.
- Whether it should start over when it ends. If it loops, the first and last look must match so there is no jump.
- Before deleting parts or keyframes.
- When it is unclear which part something belongs to (where the arm ends).
- When doing what you want means changing things outside the time range you pointed at.

## Common problems

- **`part.place` or `part.set` is rejected.** If that property has keyframes, the value written on the part does not show in the picture, so it is not accepted. Set the value at a moment with `key.set`, or remove the motion with `key.remove`.
- **A part rotates around the wrong point.** Its pivot was set to the center of the part's area. Give `part.place` a `pivot` to move it to the shoulder or the wheel center. You can change the pivot even when there are keyframes.
- **The loop jumps.** The value at 0s and the value at the last time are different. Make the last keyframe match the value at 0s.
- **A time outside the length is rejected.** Make the length longer with `canvas.set` first. To make the length shorter, first pull in or delete the keyframes and marks after the new length.
- **A group cannot be ungrouped.** A group with keyframes cannot be ungrouped. Delete the group's keyframes first.
- **A color does not move.** A shape without a fill cannot have fill color keyframes. To make something appear from nothing, move its opacity.
- **The selected time is still there.** The selected time stays when you select another part. Press Esc to clear everything.
- **The AI does not know your change.** What you change on the screen is merged when the AI sends its next operation. The `read_selection` description is computed from the screen as you see it now, so what you pointed at is read right away.

## Saved files

- **Moving SVG**: one file that moves by itself. It opens in a browser as is and plays when put in a web page as an image. It has no scripts.
- **HTML**: the same picture, centered to fit the window. Click the picture to pause and click again to continue. It opens by itself in a browser, from a disk, an e-mail attachment or without the internet. The browser runs only the file's own one-line pause script (the file allows no other script) and loads nothing from outside.
- **PNG**: one picture of the first moment (0s). Empty areas are transparent.

The playback on the screen and the playback of the saved file use the same computation, so they show the same picture at the same moment.

## Not yet available

- Moving along a curve, motion that changes a shape's outline, skeletons, sound.
- Several motions saved separately. Split motions into named time ranges instead.
- Saving as video, GIF or a sprite sheet.
- Importing a picture from the SVG Image plugin as is. The part operations have the same input, so the AI can read that screen and draw it again with the same input.
- Handles for rotating or resizing by hand. Ask the AI in words, or change keyframe values in the side panel.
- Zooming the timeline. The timeline always fits the whole length to its width.
- Saving the moment you are looking at as a PNG. The PNG you save is the first moment. The AI can see any moment with `read_image`.
