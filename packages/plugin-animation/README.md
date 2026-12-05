# Animation (aic.animation)

An AIC concept screen that adds motion to small SVG pictures such as icons and 2D sprites. The design and decisions are in [docs/en/plugins/animation.md](../../docs/en/plugins/animation.md) (in Korean).

## What it does

- Pictures are drawn with the same parts (shapes and groups) as the SVG Image plugin (`aic.svg`). The part operations have the same names and input.
- Motion is written as keyframes. One keyframe says "this property of this part has this value at this second". The properties are position, rotation, size, opacity, fill color and stroke color.
- Between two keyframes the value changes by the ease of the earlier keyframe (`linear`, `ease-in`, `ease-out`, `ease-in-out`, `hold`).
- You can give a name to one moment or a time range (a mark).
- The picture is at the top and a timeline is below it. You can play, pause and move the play position.
- You select parts, properties, a moment, a time range, keyframes and spots on the picture, alone or together, and send them to the AI with a message. The moment you were looking at always goes with it.
- The AI can also read what you selected but did not send, with `read_selection` (the host's `setPick`).
- It saves a self-animating SVG file or an HTML file. A PNG is made by the core from the SVG output and shows the first moment.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| canvas | `cv` | `width`, `height`, `duration`, `loop`, `source`, `reason` |
| part | `pt` | The same as `aic.svg`: `kind`, `name`, `parent`, `order`, shape values, colors, `place` |
| key | `kf` | `part`, `prop`, `t`, `value`, `ease` |
| mark | `mk` | `name`, `from`, `to`, `note` |

The operations are `canvas.start`, `canvas.set`, `part.add`, `part.set`, `part.place`, `part.group`, `part.ungroup`, `part.order`, `part.remove`, `key.set`, `key.update`, `key.shift`, `key.remove`, `mark.add`, `mark.set` and `mark.remove`.

The AI can read a part id, a keyframe id, a mark id or one moment (`t=0.6`) as a scope. To see a moment as a picture, it gives `read_image` a `view` like `{ "time": 0.6 }` (0s if left out). To look closer at that moment, it adds `region` (`{ x, y, w, h }` in picture units) or `part` (a part id; the view fits that part at that moment). To see the motion, `read_content` gives a small picture of each of several moments in one call (the start, every quarter, the end and the marked times, or `times` and `mark` in `view`). The AI reads text by default and pictures only when it needs to see how something looks or moves.

## Using the screen

| To do this | Do this |
| --- | --- |
| Play and pause | The play button on the timeline, or Space |
| Move the time | Click the top of the ruler or drag the red handle. Left and right arrow keys |
| Select a part | Click it in the picture. Click the same spot again to go inside a group. Shift adds or removes |
| Select a property | Open a part row on the timeline and click a property name |
| Select a moment or time range | Click or drag on the ruler. Click a mark |
| Select a part and a time range together | Drag across a part row or property row |
| Select and move keyframes | Click or drag the dots on the timeline |
| Add a keyframe | Select a part and use the add keyframe button on the timeline |
| Remove keyframes | Select them and press Delete |
| Send to the AI | When you select something, a box appears at the top of the picture area. Write your message there and press Enter or Send to AI |
| Save | The save menu on the top bar |

The screen text follows the language of the AIC screen (English or Korean). The text sent to the AI stays in English.

See [docs/manual.md](docs/manual.md) for details.

## Files

- `src/logic.ts`: operations, checks, AI reading, selection descriptions, output.
- `src/motion.js`: the computation of values at a moment (values between keyframes, ease curves, placement matrices). It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts it into `ui/index.html` between `motion:begin` and `motion:end`. After changing it, run `node packages/plugin-animation/build.mjs`.
- `src/model.ts`: collects the part tree and keyframes from the state and computes the picture at a moment.
- `src/svg.ts`: the SVG at one moment, the self-animating SVG (CSS animation), the moving picture part (`movingPart`, also given to an HTML design page by `renderPart` with ids that start with the screen id) and the HTML page made from it with the SDK `htmlPage`. The HTML file runs only the fixed script in `src/html-source.js`, allowed by a Content-Security-Policy by its sha256. The text of the work goes only into `<title>`, the part's label and SVG attributes, and the file has no outside address.
- `src/viewer.js`: the click-to-pause code of the HTML output (between `pause:begin` and `pause:end`), plain JavaScript without types. `src/html-source.js` is made by `build.mjs` from the SDK `htmlview` region and this region with `@aic/plugin-sdk/html-script`; do not edit it by hand. The logic runs in QuickJS without a hash function, so the hash is made at build time.
- `src/geometry.ts`: shape values, path reading, placement matrices, areas. Copied from `aic.svg`.
- `src/samples.ts`: the built-in sample "튀는 공" (bouncing ball).
- `ui/index.html`: the screen.
- `docs/manual.md`: the detailed manual that people and the AI read together. The manifest's `manual` points to it.
- `src/logic.test.ts`, `src/screen.test.ts`, `src/lang.test.ts`, `src/html.test.ts`: run by `npm test`. `lang.test.ts` checks that every `t('...')` text on the screen has Korean in the `KO` dictionary of `ui/index.html`. `html.test.ts` checks that `src/html-source.js` matches its sources, the CSP and escaping of the HTML file, that it has no outside address, `renderPart`, and runs the fixed script in a fake document with one and with two parts.
- `check/html.check.mjs`: saves an HTML file through the real core, downloads it, opens it from the disk in a headless browser and clicks to pause and resume. `node --import tsx packages/plugin-animation/check/html.check.mjs`. `AIC_SHOTS` names the folder for the screenshots.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless browser. It also checks that the saved SVG moves the same way the logic computes. `node --import tsx packages/plugin-animation/check/core.check.mjs`.
