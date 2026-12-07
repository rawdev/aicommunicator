# Animation plugin design

> English translation of [the Korean original](../../ko/plugins/animation.md). The Korean file is the source.

2026-11-24, summarized by Fable. `packages/plugin-animation` (aic.animation 0.1.0). rawdev said "Let's make a new plugin. It's an animation plugin. In particular, make selection detailed", and the seven main points were decided as recommended (section 1). From section 2 on are the details written so that decision can be implemented, and what was decided and checked during implementation is in section 12. Related documents are [Image editing](image-editing.md) (aic.svg), [Mind map](mindmap.md), [032 sections 30, 33 and 34](../history/032_common_protocol_detail_design.md), and the [999 decision record](../history/999_decisions.md).

## 1. What rawdev decided (2026-11-24, "go ahead as recommended")

1. **What moves.** SVG parts. Pictures are drawn inside this screen, and the names and inputs of part operations are kept the same as `aic.svg`. Pictures from `aic.svg` are not imported automatically.
2. **Outputs.** Self playing SVG files and HTML files. PNG is one picture of the first moment. Video, GIF and sprite sheets are postponed.
3. **How motion is written.** One record per keyframe. It holds the part, property, time, value, and how it changes until the next keyframe. There are six properties: move, rotate, scale, opacity, fill color and stroke color. The difficulty the AI has in reading meaning from numbers is addressed by naming times, reading motion as sentences, and reading a single moment.
4. **One timeline.** One screen has one picture and one timeline (length, whether it loops). Several actions are split into named ranges.
5. **Scope of selection.** The person can choose parts (one, several, groups), a moment, a range, properties, keyframes (one, several), combinations of these, a position on the picture, and named moments and ranges. When sending, the time the person was looking at and whether it was playing are always sent along (section 6).
6. **Name.** The id is `aic.animation`, the screen name is "애니메이션" (Animation), and the folder is `packages/plugin-animation`.
7. **Scope of the first version.** Included: drawing (by hand, dragging parts to move them and choosing colors), making, moving and removing keyframes, play, pause and moving the time, the selection of item 5 with sending and reporting what was only chosen, saving, and one small built-in sample. Left out: moving along a curve, motion that changes a shape's form, skeletons, sound, several actions saved separately, video and GIF, automatic import of `aic.svg` pictures, and quad tree reading. What the AI sees as a picture (`read_image`) is only the first moment, and other moments are read as text.

## 2. What the screen is for

A screen for adding motion to small SVG pictures such as icons or 2D sprites. The picture is on top and the timeline is below. The person chooses narrowly in the picture and timeline, like "the rotation of this part between 1.2 and 2 seconds", and talks, and the AI reads the same thing by id and time and edits keyframes.

In the words of 999 section 2, the nodes are the individual parts of the picture, and the relation is motion (999 section 2: "images, video scenes: relation is movement or animation"). Motion remains as keyframes, and each keyframe has an id, so it is also a target that can be pointed at.

The shape of parts is the same as `aic.svg`. It follows what image-editing.md section 11.2 wrote: "motion in the second version (rotating an arm) is also done through the group's placement". Changing a group's placement (move, rotate, scale, pivot) over time is the motion of this plugin.

## 3. What is the same as and different from `aic.svg`

| | `aic.svg` | `aic.animation` |
| --- | --- | --- |
| Content of a part (`part`) | Shape or group, name, order, color, placement | Same |
| Part operations | `part.add`, `part.set`, `part.place`, `part.group`, `part.ungroup`, `part.order`, `part.remove` | Same names and inputs. Properties that have keyframes cannot be changed with `part.place` and `part.set`; they are refused with a message to use `key.set` (section 5) |
| Picture (`canvas`) | Width, height | Width, height, length (seconds), whether it loops |
| Places kept with a name | `node` (region, point, tile) | `mark` (moment, range). A name attached to time |
| How the AI reads | Quad tree tiles and a character map | Part list and motion sentences, reading one moment (`t=1.2`) and the character map of that moment |
| Selection | Part, several parts, region, point | Target (part and property), time (moment, range), keyframe, position (point, region), name labels and combinations of these |
| Output | svg, png | svg (with motion), html, png (first moment) |

The logic code is copied from `aic.svg` and changed (shape values, path reading, placement matrices, region computation). There is no way for plugins to share code, and their versions must move separately (the same reason as mindmap.md section 3). The quad tree reading and nodes of `aic.svg` are not brought over. The target, small pictures, can be read entirely from one part list (in image-editing.md section 12.5 the AI read only the root tile).

An `aic.svg` picture is moved with the core's data exchange (plugin-guide section 3.12). The AI exports the part list with `export_data` on the SVG Image screen and imports it with `import_data` on this screen. The part fields are the same, so the parts come in as they are and the AI does not read the picture and draw it again (section 13). Before this contract (before 2026-12-07), the AI used the fact that the part operation inputs are the same: it read the `aic.svg` screen with `read_concept` and redrew it with `part.add` using the same inputs.

## 4. record

| Kind | id prefix | Content |
| --- | --- | --- |
| `canvas` | `cv` | One picture. `width`, `height` (set at the start and not changed), `duration` (seconds, 0.1 to 600), `loop` (whether it loops), `source` (the sample if it started from one), `reason` |
| `part` | `pt` | One part. Same as `aic.svg` (image-editing.md section 11.2). The placement and colors written here are the values of properties that have no keyframes |
| `key` | `kf` | One keyframe. `part` (part id), `prop` (property), `t` (seconds), `value` (value), `ease` (how it changes until the next keyframe) |
| `mark` | `mk` | A name attached to time. `name`, `from`, `to` (if equal, it is a moment), `note` |

- **Time is in seconds.** Stored to three decimal places. From 0 to the length of the picture. The text the AI reads and operation inputs are all in seconds too.
- **Properties and values.**

  | Property | Value | Meaning |
  | --- | --- | --- |
  | `move` | `[x, y]` | Move. Same meaning as `move` of `part.place` |
  | `rotate` | Number (degrees) | Rotate. Clockwise, accepts -3600 to 3600 so several turns can be written |
  | `scale` | `[horizontal, vertical]` | Scale. A single number means the same horizontally and vertically |
  | `opacity` | 0 to 1 | Opacity |
  | `fill` | `#rgb` or `#rrggbb` | Fill color. Only for shapes that have a fill |
  | `stroke` | `#rgb` or `#rrggbb` | Stroke color. Only for shapes that have a stroke color |

- **Values are set values.** They are not added values like those of `part.place`. The same request applied twice gives the same result.
- **Rule for the value at a moment.** If a property of a part has no keyframes, it is the value written on the part. If it has keyframes, before the first keyframe it is the first keyframe's value, after the last keyframe it is the last value, and between two keyframes it is the value changed by the earlier keyframe's `ease`. Each property is computed separately, so move and rotate may have keyframes at different times.
- **Only five easing names are accepted.** `linear` (constant), `ease-in` (slow start), `ease-out` (slow stop), `ease-in-out` (slow start and slow stop), and `hold` (stays the same and changes all at once at the next keyframe). They are the same curves as the CSS names of the same name, so playback on screen and playback of the saved file are the same. When not given, it is `linear`.
- **The pivot does not move.** The pivot for rotation and scale is the part's single `place.pivot`. If there is no pivot when a rotation or scale keyframe is first made, it is set to the center of the part's area at that time and written on the part (the same thing `part.place` does on the first rotation).
- **There is one keyframe per part, property and time.** `key.set` edits it if it exists and creates it otherwise.
- **Keyframes are strong references.** When a part is removed, the keyframes attached to that part and the parts inside it are removed in the same request, and the count is written in the summary (the same as connecting lines in the mind map).
- **Limits.** 2,000 parts (the same as `aic.svg`), 5,000 keyframes, 200 name labels.
- The playback position, whether it is playing, zoom and pan, what is chosen, and how the timeline is expanded are screen state and are not saved (999 section 3.2).

### 4.1 Why this differs from the mind map, which does not store positions

The mind map does not store node positions because the AI cannot read meaning from coordinates (mindmap.md section 5). In animation, "where it is when" is the content itself, so numbers cannot be avoided. Instead, numbers are made to read together with their meaning.

- **Names are attached to time.** `mark` attaches names such as "touches the ground", "highest point" or "walk" to moments or ranges. The person and the AI speak in names instead of numbers, and several actions are split into named ranges.
- **Motion is read as sentences.** The text the AI reads lists keyframes in time order for each part and property, like "rotate: 0s 0 degrees, 0.6s 40 degrees (slow stop)". Motion given to a group appears only on the group's line.
- **One moment can be read.** Reading with the scope `t=1.2` gives each part's values and occupied area at that moment, and the character map of that moment. The character map is the same as in `aic.svg` (`packages/image-quad`); each cell shows what is drawn on top as one character, so the shape at that moment can be seen by eye.
- **Values mean the same as in `part.place`.** The values the AI used when editing the picture are the keyframe values as they are.

## 5. Operations

The person's screen and the AI use the same operations.

| Operation | Input | What it does |
| --- | --- | --- |
| `canvas.start` | `sample`, or `width` and `height`, plus `duration`, `loop`, `reason` | Starts from a built-in sample or an empty picture. Done only once. Without `duration` it is 2 seconds, and without `loop` it loops |
| `canvas.set` | `duration`, `loop` | Changes the length or whether it loops. Refused if keyframes or name labels lie outside a shortened length |
| `part.add` and the other six | Same as `aic.svg` | Draws the picture (image-editing.md section 11.3) |
| `key.set` | `part`, `at`, and one or more of `move`, `rotate`, `scale`, `opacity`, `fill`, `stroke`, plus `ease` | Sets the values of that part at that moment. One keyframe per property is created or edited |
| `key.update` | `key`, and one or more of `at`, `value`, `ease` | Changes the time, value or easing of one keyframe |
| `key.shift` | `keys` (list), or `part` and `prop`, `from`, `to`, plus `by` | Moves several keyframes earlier or later by the same amount of time |
| `key.remove` | `key`, `keys`, or `part` and `prop`, `from`, `to` | Removes keyframes |
| `mark.add` | `name`, `at` or `from` and `to`, `note` | Names a moment or range |
| `mark.set` | `mark` and the fields to change | Edits a name label |
| `mark.remove` | `mark` | Removes a name label |

- **`key.set` writes the pose of one moment at once.** Like `{ part: "pt7", at: 0.6, rotate: 40, move: [0, -5], ease: "ease-out" }`, one keyframe is created per given property. If each property had to be sent as a separate operation, the AI would easily split one pose into several operations and miss some.
- **Properties with keyframes cannot be changed with `part.place` and `part.set`.** The value written on the part is hidden by the keyframes and does not show in the picture, so if it were silently accepted, the AI would wander around a picture that does not change. The refusal text gives the keyframe ids of that property and mentions `key.set` and `key.remove`. The pivot (`pivot`) and properties without keyframes are changed as before.
- **When ungrouping or moving to another group.** If a group has keyframes, `part.ungroup` is refused. Moves (`part.order`) and ungrouping where the enclosing group's placement differs and the part's placement must be rewritten are refused if that part has move, rotate or scale keyframes. Rewriting keyframe values as well is not in the first version.
- **Checks (`validate`).** There is one picture. The part a keyframe points at exists. The property fits that part (fill and stroke color only for shapes that have that color). The time is between 0 and the length. There are not two keyframes for the same part, property and time. A part with rotation or scale keyframes has a pivot. Name label times are between 0 and the length, and the start is not later than the end.

## 6. Selection (rawdev: "In particular, make selection detailed")

### 6.1 What can be chosen

There are four things to choose, and they are used in combination.

| What | How to choose | Field in the selection content |
| --- | --- | --- |
| Target: one part, several, a group | Click in the picture. The first click picks the outermost group, and clicking the same spot again goes one level in. Clicking while holding Shift adds or removes. Clicking the name of a part row in the timeline does the same | `targets: [{ part }]` |
| Property of a target | Expand a part row in the timeline and click the name of a property row. Add with Shift | `targets: [{ part, props }]` |
| Time: a moment | Click the ruler. Dragging the playhead or pausing playback also chooses that moment | `time: { from, to }` (both equal) |
| Time: a range | Drag along the ruler. Clicking a name label chooses that label's moment or range | `time: { from, to }`, plus `mark` for a label |
| Target and time together | Drag horizontally over a part row or property row. Dragging across several rows makes all those rows targets. Just clicking a row gives that row and that moment | `targets` and `time` |
| One or several keyframes | Click the dots in the timeline. Add or remove with Shift | `keys: [id]` |
| Position on the picture | Click with the point tool, or drag an empty spot with the choose tool | `point` or `area` |

- Target and time are set separately and sent together. Choosing a part and then dragging the ruler gives "this range of this part".
- Choosing keyframes clears the target and position. A keyframe alone fixes the part, property and time.
- Choosing a position (point, region) clears the target and keyframes. The time remains, giving "up to here at 2 seconds".
- Esc or [×] in the send bar clears everything. The playback position stays.

### 6.2 Selection content

The format name is `aic.animation/selection-1`. As in the common contract (032 section 30), the core and host do not read its meaning.

```json
{
  "format": "aic.animation/selection-1",
  "rev": "h12",
  "at": 1.35,
  "playing": false,
  "targets": [{ "part": "pt7", "props": ["rotate"] }],
  "time": { "from": 1.2, "to": 2 },
  "mark": "mk2",
  "keys": [],
  "seen": ["kf5"],
  "point": null,
  "area": null,
  "labels": { "pt7": "오른팔 묶음", "kf5": "pt7 돌림 1.5초", "mk2": "착지" }
}
```

- `at` and `playing` are always included. What the person was looking at while speaking depends on the playback position. If it was sent during playback, `playing` is true and `at` is the position at the time of sending.
- `seen` is the keyframes that were inside when choosing by target and time. It is used to report those removed before the AI reads.
- `labels` are the names at the time. They are used to say what removed things were.
- `records` holds the ids of target parts, chosen keyframes, keyframes in `seen`, and name labels (up to 200).
- What is only chosen (`setPick`) has the same shape. It is reported when the choice changes, when the playhead is dragged and released, and when playback is paused. It is not reported at every moment during playback.

### 6.3 Text the AI reads

`describeSelection` writes the following in the same state as the person's screen (032 section 30 item 3). All values are recomputed from the current state.

1. The base at selection time, the picture's size and length, the moment the person was looking at and whether it was playing.
2. The chosen time. Whether it is a moment or range, and overlapping name labels.
3. For each target: the part's name and kind, the enclosing group, and the chosen properties. For each property, the value at the chosen moment (for a range, the values at both ends), the keyframes inside the range (id, time, value, easing), and the keyframes right before and after the range. If no time was chosen, the value at the playback position and all keyframes of that property. And the area it occupies at that moment.
4. If keyframes were chosen, for each keyframe: part, property, time, value, easing, and the keyframes before and after.
5. If a position was chosen: the point or region, and the parts drawn there at that moment (from the top).
6. Removed parts, keyframes and name labels are described as removed and returned in `gone`.
7. One line about what to send operations to. Example: "To change only the rotation in this range, edit kf5 with key.update or send key.set to pt7."

Redrawn values (`reportMeasurement`) are not used, because the logic computes areas and values (the same as image-editing.md section 11.6).

## 7. Reading

| Scope | What is returned |
| --- | --- |
| None | The picture's size, length and whether it loops, name labels, the part tree (one line per part), motion (one line per property of each part with keyframes) |
| `pt7` | That part. Shape values, placement, all keyframes, and the parts inside if it is a group |
| `kf5` | That keyframe and the keyframes before and after it for the same property |
| `mk2` | That name label and the keyframes inside its range |
| `t=1.2` | That moment. The values of each moving part, the area each part occupies, and the character map |
| List | Several of the above |

The data the screen draws (`json`) contains the whole picture, all keyframes and all name labels regardless of scope.

## 8. Screen and playback

- **The screen plays with the same computation as the logic.** The code that finds the value at a moment (`src/motion.js`) is used by the logic as is, and the same text is put into the screen file at build time (the same method as `layout.js` of the mind map). Each time the playback position changes, the screen redraws the placement and colors of parts with that computation. So the moment the person paused on and the values the AI reads with `t=1.2` are the same.
- **Layout.** The top bar (one row of icons), the picture, and the timeline below it. The right panel (values of what is chosen, keyframe editing, naming, part list, name label list) starts hidden (032 section 34, 999 section 4).
- **What must be seen at a glance.** The current picture, the playback position and length, whether it is playing, where the keyframes are, name labels, what is chosen, whether the screen is view only, and why an operation was refused. So the timeline starts visible and is folded with a fold button.
- **Timeline.** At the top is the ruler (ticks, name labels, playhead), and below it, one row each for parts with keyframes and chosen parts. A part row gathers the keyframes of all that part's properties as dots, and expanding it gives one row per property. The timeline shows the whole length fitted to the width. Timeline zoom is not in the first version.
- **What is edited by hand.**

  | What the person does | How | Operation sent |
  | --- | --- | --- |
  | Play, pause, go to start | Timeline buttons, Space | None (screen state) |
  | Move the time | Drag the playhead, click the ruler, left and right arrows | None |
  | Set a keyframe | Choose a part and [Set keyframe] | `key.set` (with the values at the current moment) |
  | Move a part | Drag with the [Move part] tool | `key.set` at the current moment if move has keyframes, otherwise `part.place` |
  | Change a color | Color field in the top bar | `key.set` if that color has keyframes, otherwise `part.set` |
  | Move keyframes | Drag dots horizontally. If several are chosen, they move together | `key.update` or `key.shift` |
  | Remove keyframes | Choose and press Delete or [Remove] | `key.remove` |
  | Value and easing of a keyframe | Choose one and edit in the right panel | `key.update` |
  | Name a time | Choose a time and write a name in the right panel | `mark.add` |

  Handles for changing rotation and scale by hand, and shape drawing, are not included. The AI is told in words (the same decision as `aic.svg`).
- **Why there is one rule for dragging parts.** A switch to turn "record as keyframes" on and off makes it easy to forget it is on and ruin the picture. For a part whose move has keyframes, the keyframe at the current moment always changes, and for a part without, the part's value always changes. To start moving it, press [Set keyframe] first.
- **Where the motion passes.** If a chosen part has move keyframes or its enclosing group moves, the path its pivot passes through is shown as a dotted line on the picture.
- In a read only view and while the cursor is with the AI (032 section 33, `capabilities().edit` is false), editing tools are turned off, leaving only playback, moving the time and zoom.

## 9. Output

`renderOutput` outputs two formats.

- **`svg`.** One self playing SVG file. Motion is written as CSS animation inside `<style>`. It opens directly in a browser and plays even when put into a web page as an image. No scripts are included.
  - Move, rotate and scale have different keyframe times and easings per property, so they cannot be written with one `transform` on one element. Each moving part gets one wrapping `<g>` per property, and each `<g>`'s `transform` moves separately. The rotate and scale `<g>` write the pivot as `translate(pivot) rotate(...) translate(-pivot)` and do not rely on `transform-origin`.
  - Easing is written as `animation-timing-function` per CSS keyframe. The meaning is the same (from that keyframe to the next).
  - Element attributes (`transform`, `opacity`, `fill`, `stroke`) hold the values of the first moment. Where CSS animation is not understood, the picture of the first moment shows. This is the case for the PNG the core makes and the AI's `read_image`.
- **`html`.** One HTML file that puts the same SVG in the center, fitted to the window size. Clicking the picture pauses it, and clicking again resumes. The page is made with the SDK html kit: `htmlPage` with one part (`movingPart` in `src/svg.ts`, plugin id `aic.animation`, no toolbar). The only script is the fixed script that `build.mjs` makes from the SDK `htmlview` region and the `pause` region of `src/viewer.js` and writes with its sha256 to `src/html-source.js`; it toggles the `paused` class on the SVG of each animation part. It reads no data, so the part has no JSON data block, and the text of the work (the title and part names) goes only into `<title>`, the label of the part and the SVG attributes, written as HTML characters. A Content-Security-Policy meta tag right after the charset allows only that script by its sha256: `default-src 'none'; script-src 'sha256-...'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`. `style-src 'unsafe-inline'` is for the page's `<style>` and the `@keyframes` inside the SVG. The SDK page always allows `data:` pictures; this picture is only shapes and colors and loads no image, font or work file. `src/html.test.ts` makes the script again from the same list and compares it with the file (the logic runs in QuickJS without a hash function). The same part, with ids that start with the screen id, goes into an HTML design page through `renderPart` (12.13). The file has no outside address; the SVG `xmlns` is a name, not a request (2026-12-05).
- **`png`.** The core makes it by drawing the svg (032 section 30 item 10). It is the first moment.

Whether playback on screen (the computation of section 8) and playback of the file (CSS) are the same is checked in a real browser. The saved SVG is opened, the parts' matrices are measured at several moments, and they are compared with the matrices the logic computed.

## 10. Requests for the core

The first version works without changing the core. There are two requests to make after trying it.

1. **The AI seeing a given moment as a picture.** If `read_image` and `saveOutput` passed one value whose meaning the plugin defines (for example a time) to `renderOutput`, the AI could receive and look at the picture at 1.2 seconds, and the person could save the current moment as PNG. For now it is only the first moment. (2026-11-25: the `read_image` side was solved by the core's view conditions, section 12.5. `saveOutput` does not take view conditions yet.)
2. **Taking in pictures from other screens.** A contract for this screen to take in files saved or records from the `aic.svg` screen (the same kind of work as `page.adopt` in html-design.md). (2026-12-07: solved by the core's data exchange, section 13.)

## 11. Build order and tests

1. Logic (`src/geometry.ts`, `src/motion.js`, `src/model.ts`, `src/svg.ts`, `src/logic.ts`) and `src/logic.test.ts`: whether drawing operations take the same input as `aic.svg`, keyframe operations and refusals, the value at a moment (the five easings), removing a part also removes its keyframes, reading (whole, part, keyframe, name label, one moment), selection descriptions (combinations of target and time, keyframes, positions, removed things), and output (svg, html, attributes of the first moment).
2. Screen (`ui/index.html`) and `src/screen.test.ts`: the drawn base notice, the start screen, combinations of choices and the selection content, reporting what was only chosen, the operations sent by setting keyframes and dragging, computing the playback position, and turning off tools when read only.
3. Real core and headless browser check (`check/core.check.mjs`): create a work, start from the sample, play, choose finely in the timeline, send a selection and have the AI read the same thing with `read_selection`, move keyframes by hand, whether the motion of the saved SVG matches the logic's computation, and PNG. `src/html.test.ts` checks the HTML file (the sha256 of the fixed script, the CSP, escaping of the title and part names, no outside address, and the click that toggles `paused` in `node:vm`), and `check/html.check.mjs` saves the HTML file through the real core, downloads it from `/outputs/<id>/file`, opens it with `file://` in headless Edge and clicks to pause and resume (no CSP violation, no console error, the only request is the file).
4. `aic plugin pack` check, the manual (`docs/manual.md`), README, one line in this folder's README, and in 999 only what rawdev decided.

## 12. Implementation record (2026-11-24, Fable, before commit)

### 12.1 What was built

`packages/plugin-animation` (aic.animation 0.1.0, `dataVersion` 1, `protocol` "0.1").

| File | Content |
| --- | --- |
| `src/logic.ts` | Sixteen operations, checks, reading (whole, part, keyframe, name label, one moment), selection descriptions, output |
| `src/motion.js`, `src/motion.d.ts` | The computation of the value at a moment. The logic uses it as is, and `build.mjs` puts the same text between `motion:begin` and `motion:end` in the screen file |
| `src/model.ts` | The part tree, keyframes per part, and the picture at one moment (values, matrices, areas) |
| `src/svg.ts` | The SVG of one moment, the self playing SVG, HTML |
| `src/geometry.ts` | Shape values, path reading, placement matrices and areas copied from `aic.svg` |
| `src/samples.ts` | Built-in sample `bounce` (a bouncing ball, 160x120, 1.2 seconds, 5 parts, 16 keyframes, 4 name labels) |
| `ui/index.html` | The screen |
| `docs/manual.md`, `README.md` | Manual and introduction |
| `src/logic.test.ts`, `src/screen.test.ts`, `check/core.check.mjs` | Tests and the real browser check |

### 12.2 Decided during implementation

1. **A playback position moved by hand becomes the chosen moment.** Not only clicking the ruler but also dragging and releasing the handle, moving with the arrows, or pausing playback is treated as the chosen time (a moment). When the person says "the arm looks wrong here", "here" is the moment they paused on. So merely pausing sends that moment through `setPick`, and the AI reads it with `read_selection`. When a range or name label is chosen, or when keyframes are chosen, only the playback position moves and the choice stays.
2. **Something sent during playback has no chosen moment.** `playing` is true and `at` is the position at the time of sending. The selection description says "this is not a paused look at a single moment". During playback, `setPick` is not called again even when the playback position changes, and on pause it reports that moment once.
3. **The chosen time stays even when a different part is chosen.** This follows "target and time are set separately" in section 6.1 as is. In exchange, removal by hand was narrowed. It removes only keyframes chosen one by one, or the keyframes inside when part and time are chosen together. If only a part is chosen without a time, nothing is removed (it does not mean all of the part's keyframes). The number to be removed shows next to the remove button in the timeline as "N keyframes chosen".
4. **A dot on a part row is the pose at that moment.** A part row gathers the keyframes of all that part's properties into one dot per time. Clicking that dot chooses all keyframes at that time, and dragging moves them together. To handle just one property, expand the row and use the dots on the property rows.
5. **Times dragged in the timeline snap to 0.05 seconds.** Dragging while holding Alt keeps them to the thousandth of a second. The end (the length) can be reached even if it is not a multiple of 0.05.
6. **Shape of the timeline.** Rows start with what is drawn on top, like the part list, and the parts inside a group appear indented right below it. On the ruler, range labels are bars on the bottom line, and moment labels are small tags on the line above (those starting at the same time overlapped). So to choose a moment, click the upper part with the ticks. Clicking a name label chooses that label. The dots at both ends were cut off, so a little space was left on both sides of the area where time is drawn. These three were fixed after looking at screenshots from a real browser.
7. **The screen redraws by editing element attributes.** The SVG put in is that of the first moment, and when the playback position changes, only the elements of parts with keyframes get their `transform` (matrix), `opacity`, `fill` and `stroke` rewritten. The border of what is chosen is computed by the screen. The logic gives the area a shape occupies before its own placement (`local`), and the screen moves its four corners by the matrix of that moment. This can differ slightly for rotated shapes from the logic's area (found from the points of the path), which works even when the screen is closed, but it is used only to draw the border.
8. **Details of the self playing SVG.** Easing is written as `cubic-bezier(...)` values instead of CSS names, to show it is the same curve as the screen's computation, and `hold` is `step-end`. Percentages are written to six decimal places, so even a thousandth of a second at a length of 600 seconds is a different percentage. If the first keyframe is not at 0 seconds or the last is not at the end, 0% and 100% are filled with those values. A picture that plays only once stops on its final look with `animation-fill-mode: both`. The core's PNG making (resvg) does not read CSS animation, so a PNG made from the self playing SVG is byte for byte the same as a PNG made from the first moment's SVG (a test checks this).
9. **Names when `key.set` makes several keyframes.** The `as` the AI gives is the name of the first newly created keyframe. The rest are `$~<operation number>.<number>`.
10. **Keyframe colors are written as `#rrggbb`.** Even when received as `#rgb`, they are stored expanded to six characters. This keeps the text the same when finding in between colors and writing CSS.
11. **Thin shapes in the character map.** Looking only at the center of a cell missed shapes flatter than a cell (the shadow). On the thin side, the shape's center line is used.
12. **No digest on the sample.** `aic.svg` writes the sha256 of its samples, but it is a value the logic cannot compute and compare, so only the version is written.
13. **When moving a part to another group, what is kept is where it shows at the first moment.** If the enclosing group moves, it cannot be made to show in the same place at every moment.

### 12.3 What was checked

- 18 tests in `src/logic.test.ts` and 12 in `src/screen.test.ts` pass. The logic tests run in the real core engine and the isolated runner, and the screen tests run the whole screen script with the real core answering.
- The 14 steps of `check/core.check.mjs` pass on the real core and headless Edge. All of the person's actions are done by clicking and dragging on the screen.
  - Start from the sample, simple screen (top bar 40 pixels or less, right panel hidden, a name for every icon), play and pause.
  - At moments reached by clicking the ruler, the ball position the browser actually drew equals the logic's area (0s, 0.3s, 0.6s).
  - Clicking in the picture gives the outer group, and clicking again gives the inner shape.
  - Dragging over a property row chooses "the move of the ball between 0.3s and 0.9s", and after sending, the selection kept in the core is that part, that property and that range, and the AI's `read_selection` reads the same thing (keyframe kf2 inside the range, the keyframes before and after, the values at both ends). Before sending, it reads as "currently chosen on screen (not sent)".
  - When the AI edits that keyframe, the person's screen changes. Keyframes are chosen by clicking and moved by dragging. Dragging a part creates a keyframe at the current moment. The point tool points at an empty spot.
  - When the self playing SVG is saved, the downloaded bytes equal the bytes the core kept. Opening that file in a browser, pausing at eight moments and measuring the parts' matrices, colors and opacity gives the values the logic computed (within 0.02 for matrices, 1.5 for colors, 0.005 for opacity). That is, playback on screen and playback of the file are the same.
  - HTML saving, PNG saving (512x384).
- `aic plugin pack` makes the bundle (6 files) with no "fix before uploading to the site" items and no warnings. `tsc --noEmit` has no errors in this folder.
- With 600 parts and 3,600 keyframes, full reads, single moment reads and output finish within the limits, and output does not exceed 1MB.

### 12.4 Remaining

- **Other places this session did not fix.** The core loads all `packages/plugin-*`, so `aic.animation` must be added in the three places (around lines 165, 252 and 366) of `packages/cli/src/cli.test.ts` that list plugins for that test to pass. The list in `scripts/measure-switch.mjs`, the document list in the repository `README.md`, and `package-lock.json` (one more workspace folder) were also left for the core session.
- **Not tried with a real AI.** Whether the AI makes motion from the guidance and read text alone, and edits only the range pointed at, will be checked by using it with rawdev. The example (`samples`, `aic export-sample`) will also be made then.
- **Of the two core requests in section 10**, seeing a moment as a picture was solved in section 12.5. Taking in pictures from other screens was not requested. It will be decided after trying it.
- Timeline zoom, handles to rotate and scale by hand, and choosing keyframes by dragging a rectangle (for now, dragging over a row catches the keyframes in that range) were not included.

### 12.5 The AI sees a given moment as a picture (2026-11-25, Fable)

The core got view conditions (032 section 30 item 13, commit b41c66a). When the AI gives `view` (a JSON object) to `read_image`, the core passes it to `renderOutput(state, { format, revision, view })`. rawdev had this plugin accept it with "build it now".

- **One view is accepted.** `{ "time": seconds }`. It is declared in `views` of `describe()`, and the AI reads it in `describe_document`. The field name is `time`, as the core recommends.
- **What is output.** The SVG of that moment (`stillSvg(m, t)`). It is the same text the screen draws at that moment, so what the person saw and what the AI saw are the same. Motion (`<style>`, `@keyframes`) is not included. The file name is like `bounce-0.6s.svg`, and `time` is added to `basis`. Time is to three decimal places, as elsewhere.
- **Without a view condition**, it outputs the self playing SVG as before, and the picture the core draws is at 0 seconds. An empty object and null also mean no condition.
- **Refusals.** A `time` that is not a number, or outside 0 to the length, is `INVALID_INPUT`, and the text gives the accepted range and the received value. It does not ignore a wrong value and output the 0 second picture (the AI would think it saw that moment). Giving `time` to the html format is `UNSUPPORTED_CAPABILITY` (html is a self playing file). Unknown fields are refused first by the core.
- **Not included.** Seeing several moments side by side in one picture, seeing one part enlarged, and pointing at a time by name label. The AI can call `read_image` for each moment. To be decided after trying it. The person saving the current moment as PNG comes after `saveOutput` takes view conditions.
- **AI guidance.** "read_image shows only the picture of the first moment" in `aiGuide` was changed to "give a time with view; without it, it is 0 seconds". The manual (`docs/manual.md`) was changed too.
- **Checks.** One test was added to `src/logic.test.ts` (the logic's output, five refusals, that in the PNG received through the real core's `readImage` the ball body color is at the highest point at 0.6 seconds and that spot is empty without the condition, and two core refusals). 31 plugin tests pass. Separately, with a temporary core server and MCP, the `views` of `describe_document`, the `read_image` pictures at 0.3s, 0.6s and 1.2s, and the refusal texts were received and the pictures were checked by eye. The version stays 0.1.0 (it will be uploaded at once when the site is updated again).

### 12.6 Guide text translated into English (2026-11-25, 0.1.2)

rawdev decided "When making plugins, all guide text in English", "Make the prompts all English too", "translate now", and the core session passed it on. Only text changed; operation names, ids, record shapes, dataVersion and behavior stay the same.

- **What was translated into English.** The manual (`docs/manual.md`), README, `aiGuide` and `markGuide` of `describe()`, operation summaries, input descriptions and examples, descriptions of `views`, summaries of operation results, refusal and check text (including `geometry.ts`), the text of `project()`, the text of `describeSelection`, the refusal text of `prepareGeneration`, all screen text (buttons, guidance, notices, `title`, `aria-label`, selection `labels`, the `reason` at start), and the `about` of the built-in sample. Properties are written in text with the names used in operations (`move`, `rotate` and so on), and the property names on screen are position, rotation, size, opacity, fill color and stroke color. Ranges are written as `0.3s~0.9s` both on screen and in AI text.
- **Name.** rawdev decided "make the title English too" and "change them together" for ten names, so the title became "Animation", and the text calls the SVG picture plugin "SVG Image" (same 0.1.2).
- **Sentence added to aiGuide.** "Write names, notes and reasons in the language the person uses." This keeps the English guidance from being read as deciding the language of the content.
- **What was left in Korean.** Code comments and test names, and the built-in sample's title, part names and name label names (such as "튀는 공", "공 몸통", "가장 높은 곳"). The sample's text is content copied into records at start, not guide text. Changing it would require raising the sample version, so it was left for rawdev to decide. The manual quotes the host's [설명서] (Manual) and the core's "화면에서 지금 고른 것(보내지 않음)" (currently chosen on screen, not sent) in Korean as they are, with the English meaning in parentheses. `lang="ko"` of the saved HTML also stays (the plugin does not know the language of the content).
- **Checks.** 31 plugin tests, the 14 steps of `check/core.check.mjs` (real core and headless Edge; screenshots showed long English text fitting its fields), and `aic plugin pack` pass.

### 12.7 The AI sees a region of one moment or one part enlarged (2026-11-25, 0.1.2)

rawdev asked "Can the AI's partial recognition set not only a frame but also a region within one frame?", and when region and part were proposed, decided "both region and part". This fills in "seeing one part enlarged", which section 12.5 left out. The core was not changed (the plugin checks the view condition values).

- **View conditions.** Three are declared in `describe().views`: `{ time }`, `{ time, region }`, `{ time, part }`. `region` is `{ x, y, w, h }` in picture units (the name the plugin guide recommends), and `part` is a part or group id. Without `time` it is 0 seconds.
- **What is output.** In the picture of that moment (`stillSvg`), only the viewBox, width and height are changed to that range. The core fits the long side of the read picture to `size`, so it looks larger by as much as it is narrowed. The range of `part` is the area that part occupies at that moment plus a margin of a tenth of the long side (at least 1 unit). Following a moving part, it may go outside the picture. Other parts inside the range also show (seeing it covered as it really is was judged right). The output `basis` holds `time`, `region`, or `part` and `box`.
- **Parts outside the range are not written.** In a narrowed picture, parts lying wholly outside the range are not written into the SVG. They are invisible, and the core's drawing program (resvg) crashes when an element lying wholly outside the drawing area has opacity (this showed up in a test with the shadow at 0.6 seconds). One more unit is considered so that things touching the boundary remain.
- **Refusals.** If `region` is not four numbers, has a width or height of 0 or less, or goes outside the picture, it is `INVALID_INPUT` (the text says to use `part` to see outside the picture). Giving `region` and `part` together is `INVALID_INPUT`. A missing part is `TARGET_NOT_FOUND` (listing the existing part ids), and a part with no area at that moment (an empty group) is `INVALID_INPUT`. Giving a view condition to the html format is `UNSUPPORTED_CAPABILITY`.
- **Checks.** Added to the logic tests: output for region and part, six refusals, a part view PNG received through the real core's `readImage` (320x320, with the ball body color at 0.6 seconds at the lower center), and an empty region PNG (transparent). 31 plugin tests pass. Five views (whole, ball group, ball body at 0 seconds, shadow, region) were received as PNG through the real core and looked at by eye.

### 12.8 The send bar that appears as soon as something is chosen (2026-11-25, 0.1.3)

rawdev told the core session "When a specific node or a work area is selected in each plugin, make a window to send to the AI appear". From the start, on this screen, choosing anything makes the send bar (`#talkBar`) appear right away at the bottom edge of the picture area, and it disappears when nothing is chosen or on screens that cannot send (no `conceptSelection`, or view only). There is no panel at the side that does the same thing. Only two places that differed from the mind map 0.1.4 baseline were fixed.

- **Enter during Korean composition.** The Enter that finishes composition sent the selection. Now an Enter with `isComposing` or keyCode 229 does not send.
- **While dragging.** While dragging in the picture (moving parts, choosing a region, panning), the bar covered the bottom of the picture. Now it hides when a drag starts and appears again on release. Dragging in the timeline does not overlap the bar, so it was left as is.
- **Moved to the top.** Next, rawdev said "The send to AI window is at the bottom of the screen so it's hard to see. Put it at the top if possible". The bar now floats at the very top of the picture area (right below the top icon bar). Fit to screen (`fit`) already reserved the height the bar covers (`TALK_ZONE`, now 100 pixels), and the reserved space was moved from the bottom to the top. So even when the bar appears, it does not cover the fitted picture, and the picture does not move when choosing. Notices (toast) also appeared at the top center and covered the bar's buttons, so while the bar is shown they appear right below it. The bar was not made a separate row outside the picture area because the picture area's size would change with each choice and the picture would jump. The version stays 0.1.3 (0.1.3 had not been uploaded anywhere yet).
- **Checks.** One item was added to the screen tests (appears on choosing, Enter during composition does not send, a normal Enter sends, hidden while dragging, disappears when the choice is cleared). 32 plugin tests and `aic plugin pack` pass. The 14 steps of `check/core.check.mjs` also pass. A check was added that after choosing, the bar is at the very top of the picture area and the fitted picture starts below the bar. The positions of the bar and notices were checked by eye in screenshots.

### 12.9 Screen text also shows in Korean according to the AIC screen language (2026-11-25, 0.1.4)

rawdev decided to put a language choice (English, Korean) on the AIC screen and tell plugin screens that language too ("add it", and for putting Korean text into official plugins, "start"; passed on by the core session). The contract is sections 3.7 and 4.4 of the guide. Only when `language` of `capabilities()` is exactly `"ko"` is it Korean; for any other value or none, it is English.

- **Method.** The same as the host screen. The English text in the code is the original and goes through `t('English', { name })`. Korean is looked up in the dictionary `KO` inside `ui/index.html` (from English original to Korean, 198 entries). The first argument is always a single quoted string, so the word tables for display (shapes, properties, easings, tools, how to use) were changed into small functions that call `t()`.
- **Start order.** Now `capabilities` is fetched first, the language is decided, and then the top bar and playback bar are built and read. Text is in that language from the first drawing. It waits at most 3 seconds so that the picture shows even on hosts that do not answer. The fixed text of the body (six aria-label and title values) is changed once when Korean, and `document.documentElement.lang` is set.
- **What stays in English.** What goes to the AI is not changed. The selection content (`labels` of `payloadOf`, `setPick`) and the reason of `canvas.start` stay byte for byte. Text given by the logic and the host (summaries of operation results and refusals, errors, the sample's about) shows in English even on the Korean screen. The logic does not know the language, and the AI reads the same text. Only the easing selector in the right panel shows the screen's words instead of the logic's `word`.
- **Korean text.** The screen text from before it was translated into English (before 162c382) was used first. Sentences where a particle that changes with the final consonant followed a placeholder were rewritten. Text added after that was newly translated. The tool "Point" is "가리키기".
- **Checks.** The new test `src/lang.test.ts` checks that the dictionary has nothing missing, that there are no unused entries, that `{name}` placeholders match in both languages, that the first argument of `t(` is a string, that there is no Korean outside the dictionary and comments, and that the Korean has no em dashes or middle dots. It also tests that it fails when deliberately broken. One Korean screen and one English screen were added to the screen tests (checking that the labels sent are English even on the Korean screen). `check/core.check.mjs` starts the core with `language: 'en'`, and in the last step switches the language to Korean and checks the text of the reopened screen and the selection sent (15 steps passed). 37 plugin tests and `aic plugin pack` pass. The Korean screen was seen in a real browser only as far as choosing and sending a part; the Korean of the right panel and the start screen was seen only in fake DOM tests.

### 12.10 The role menu in the send bar was removed (2026-11-25, 0.1.5)

rawdev said "Can't the two be told apart by the words sent to the AI? I'm not sure a menu is really needed.", so the menu in the send bar (place to change, place to consult) was removed. The same day, the core made `role` of `shareSelection` an optional field set by the screen (`change` when omitted), and added "the role is the screen's default, and the person's words in the selection come first" to the AI guidance (commit caae588, 032 section 30 item 1, guide section 4.4).

- The screen always sends `role: 'change'`. Hosts before 0.3.0 refuse when `role` is missing, so it is not omitted.
- Three dictionary entries ('Use of this selection', 'To change', 'For reference') were removed. The send bar paragraph of the manual now says "the words decide whether to change it or use it as a model, and without words it is a place to change".
- Checked: a screen test that there is no `select` in the send bar was added. 37 plugin tests, the 15 steps of `check/core.check.mjs`, and `aic plugin pack` (89,991 bytes, sha256 6df7ac66…) pass.

### 12.11 What the AI reads the screen with and when, and seeing several moments at once (2026-11-26, 0.1.6)

rawdev said "read image is good but read contents is also good. Can we mix them appropriately? This is something the plugin author should propose.", so the core decided that the aiGuide should describe how to read (core 5952746, 032 section 38.1 item 7, guide section 3.7). This session proposed a plan and rawdev chose "text and several moment pictures".

- **The situation of this screen.** Motion cannot be seen in one picture. read_image is only one moment. Text (read_concept) has exact values and is cheap, and with `t=` it gives the values, areas and character layout of that moment. Pictures use input in proportion to their size.
- **How to read, in the aiGuide.** (1) Content and places to edit through read_concept. (2) After editing keyframes, look at two or three moments as text with `t=`. Do not read pictures. (3) After editing appearance (new parts, shapes, colors), read_image for one moment, with `part` for a single part. (4) When a new motion is finished or the person asks about the motion, read_content at a small size (about 192). (5) Do not read the picture after every operation.
- **readContent.** First one text part (the picture's size and length, and for each moment the parts and properties whose values are changing between keyframes), then one SVG per moment (`stillSvg`, the same text as read_image at that moment) with a label (the time and the mark name at that time). Without a view condition, the moments are 0 seconds, every quarter of the length, the end, and the start and end times of marks (even times closer than a twentieth of the length to a mark are dropped; beyond 8 pictures, 0 seconds and the end are kept and mark times are thinned evenly). It accepts `times` (1 to 8), `mark` (five evenly spaced for a range mark, that moment for a moment mark), or a single `time`, and `part` or `region` can be added. `part` does not follow the part moment by moment; it fits one area that contains everywhere the part occupied at the chosen moments. That way the motion is visible.
- **View conditions.** The core uses the same views for read_image and read_content, so `times` and `mark` were added to views, with "read_content only" in the summary. renderOutput refuses `times` or `mark` as belonging to read_content.
- **Checks.** One logic test was added (no condition, times, time, two kinds of mark, one area for part, region, nine wrong conditions, no picture, and five PNGs from the real core's read_content). Five pictures at size 192 were output to files through the real core and looked at by eye (in the part view, the ball rises within one area). 38 plugin tests, 15 check steps, and `aic plugin pack` (92,518 bytes, sha256 7a84d7df…, confirmed that the bundle's dist is 0.1.6 and contains readContent) pass. That the input for four or five pictures is similar to one large picture is a guess and was not measured.

### 12.12 HTML file: fixed script and CSP (2026-12-05, version to be decided)

- rawdev decided to harden the html output the same way as the new mind map html output. The click-to-pause line was already the only script and held no text of the work. Now it is a constant (`PAUSE_SCRIPT`) with its sha256 (`PAUSE_SCRIPT_SHA256`) in `src/svg.ts`, and a Content-Security-Policy meta tag right after the charset allows only that script. The bytes of the script, the SVG and the style are unchanged, so the file looks and moves the same. The svg output is unchanged.
- A constant with a test was chosen instead of a file made by `build.mjs`, because the script is one fixed line in the source and has no source region to copy. If it is changed, `src/html.test.ts` fails until `PAUSE_SCRIPT_SHA256` is updated.
- The saved HTML now has `lang="en"` instead of `lang="ko"` (12.6 had left `ko`). The page has no plugin text besides the title, which is content, so neither value is certain; it now matches the other plugins' html files, whose guide text is English.
- The comment line at the top of the file now writes a space between every two touching `-`, so no `--` stays in it.
- Checked: `src/html.test.ts` (4 tests) and `check/html.check.mjs` (5 steps: the file saved through the core and opened with `file://` in headless Edge runs its CSS animations, a click pauses every animation and a second click resumes, a part named `</script><script>alert(1)</script> "x" & 'y' <!-- z` keeps its name in `data-name`, no CSP violation, no console error, one request; a copy with a changed script is blocked by the CSP and the click does nothing).

### 12.13 A part of an HTML design page (2026-12-05, version not changed)

- rawdev decided that an HTML design page can hold other screens of the work and that they stay interactive (html-design.md section 17, core 032 section 30 item 15). This plugin now has `renderPart(state, { revision, instance })`: the moving SVG as one SDK part (`movingPart` in `src/svg.ts`, plugin id `aic.animation`, no toolbar). A click on the picture pauses it, as in the html file.
- The html file is made from the same part with the SDK `htmlPage`. So `PAUSE_SCRIPT`, `PAUSE_SCRIPT_SHA256` and `HTML_CSP` of 12.12 were removed. The fixed script is now made by `build.mjs` with `@aic/plugin-sdk/html-script` from the SDK `htmlview` region and the `pause` region of `src/viewer.js`, and written with its sha256 to `src/html-source.js`. It starts every animation part on the page, because a page can hold several.
- Two animations on one page must not share ids or keyframe names. `movingSvg(m, t, prefix)` puts a prefix in front of every id, keyframe name and `#` selector, and `renderPart` uses `<instance>-` (for example `p4-pt3-move`). The html file and the svg output use no prefix, so their SVG is the same as before.
- What changed in the html file: the CSP also has `img-src data:` (the SDK page always allows `data:` pictures; this picture loads none), the SVG sits in `<section data-aic-part="aic.animation"><div data-aic-stage>`, the page CSS centers the part, and the comment line also writes `>` as `&gt;`. The look and the motion are the same.
- Checked: `src/html.test.ts` (made again from the same list, the CSP, escaping, `renderPart` with prefixed ids, two parts on one page), the logic tests (25 in all), and `check/html.check.mjs` (5 steps pass after the expected CSP and the changed script text in the last step were updated).

## 13. Moving data (2026-12-07, core exchange step 2)

The animation gives a list (`list`) and takes a list of the same shape. The part fields are the same as those the SVG image (`aic.svg`) exports, so the parts of an SVG picture come in as they are (section 3, [svg.md section 10](svg.md)). The import calls the operation handlers one after another, as a plan does: `part.add` for a shape, `part.group` around the parts made first for a group, `part.set` and `part.place` for opacity and placement, and `key.set` for keyframes. So the imported parts and keyframes go through the same checks as those made with operations.

- **What it gives.** The parts in drawing order (a group before the parts inside it), with the same fields as the SVG image (`kind`, `name`, `parent`, `shape`, the shape values, `fill`, `stroke`, `strokeWidth`, `opacity`, `place`), plus `keys`: the keyframes per property as stored, `{ prop: [{ t, value, ease }] }`, and `{}` for a part that does not move. The side key `canvas` is `{ width, height, duration, loop }`. The scopes are `records` (the picked parts, each with every part inside it) and a selection the person sent (the parts its `read_selection` text points to; a keyframe counts as its part). The motion of a group around cannot be written into the placement of one part, so parts exported without their groups keep their own values and `notIncluded` says so. Marks are also listed in `notIncluded`.
- **What it takes.** `kind` (required, `shape` or `group`), `name`, `parent` (the item id of a group in the same data, or of a group imported before from the same screen), `shape`, the shape values (numbers; `points` is json, `d` is text), `fill`, `stroke`, `strokeWidth`, `opacity`, `place` (json) and `keys` (json), and the side key `canvas`. Places: `append` (the top level, drawn on top of what is there) and `group` (on top inside the group in `at`). There are no `options`.
- **Picture size.** An empty animation starts with the size in the data's `canvas` (and its length and loop if given). If there is a picture, its size does not change and the parts keep their positions; a different size is written in the summary. Parts that fall outside the picture are kept.
- **Importing again** from the same screen changes the parts made before instead of adding new ones. Only the given fields that differ are changed with `part.set` and `part.place`, and the place (group and drawing order) stays. An item with `keys` replaces that part's keyframes with those of the data. An item without `keys` (data from the SVG image) leaves the keyframes made on this screen, and values of properties that have keyframes are not changed and are listed in `dropped`.
- **Refusals and limits.** A `parent` that is neither a group in the data nor a group imported before is refused with the item id. A group with shape fields, groups that hold each other, and wrong `keys` or `place` are also refused before anything is made. When an operation refuses, the item id is put in front of its message. An import that would pass the part limit (2,000 per picture) or the keyframe limit (5,000) is refused with the numbers before anything is made.
- **Empty groups.** The operation that makes a group (`part.group`) needs parts to group. So only a group item with nothing inside (also a group at the end of the first part of a split import) is made directly, as a change with the same content `part.group` makes, and named with `part.set`.
- **Speed.** As in the tree (`tree.md` section 9), the import's state (`stepper`) carries the tables `TYPED` (records of each type), `KIDS` (the parts inside each group in drawing order) and `KEYS` (the keyframes of each part), updated with every change. `part.set`, `part.place` and `key.set` no longer compute the whole picture, only the part they change (`nodeOf`). States from the core have no tables and are scanned as before. In the runner, importing 1,000 parts took 5.3 s and 2,000 parts 23.5 s; now they take 0.37 s and 1.1 s (run alone on this computer).
- **Checks.** `src/exchange.test.ts` (12 tests): the two SVG image examples (rocket icon, yard cat) moved into an empty animation, where the SVG saved at 0 s equals the SVG saved from the SVG image except for the part ids; the declaration; importing again from the SVG image, with `dropped` for moving properties; moving between animations with keyframes, and importing again; export scopes; `group` places and a picture of another size; a split import cut at a group, and the core's `drop`; refusals; picture and limits; 2,000 parts within the runner's default limits, then `validate`; the import's changes against the same operations sent one at a time to `plan`.
