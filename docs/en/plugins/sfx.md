# Sound effects plugin design (aic.sfx)

> English translation of [the Korean original](../../ko/plugins/sfx.md). The Korean file is the source.

A screen where people and AI make short sound effects together for games and apps (jump, coin, hit, laser, explosion and the like). Sounds are not stored as files but written as synthesis values. The computation that makes the sound is one file, `src/synth.js`, and the logic (waveform picture, text the AI reads) and the screen (playback, making WAV) use the same text.

## 1. What rawdev decided (2026-12-01)

- Make a new sound effects plugin. The id is `aic.sfx`, the screen name in English is "Sound Effects", the folder is `packages/plugin-sfx`, and the icon is a white waveform on navy (`#3b4cc0`) (rawdev "let's add a sound effects plugin", name and color as recommended).
- Sounds are made from synthesis values. One sound effect is made of several layers, and each layer records a waveform, a pitch curve over time, a volume curve and a filter. A curve is not a fixed shape but any number of points, so the AI can write freely (as recommended). Storing and editing audio files is not in the first version.
- One screen holds several sound effects as a list, shows the waveform of the picked sound effect large, and below it a time bar for each layer. Sound effects, layers, time ranges and curve points are picked and sent to the AI, and the play button plays them (as recommended).
- The saved file (WAV) is stored as binary like images and work files. base64 is not used (rawdev "Store it as binary like images or files. Didn't we decide not to use base64 when possible?"). Plugin logic exchanges only JSON text with the core and cannot produce bytes, so the screen makes the WAV bytes with the same computation file and uploads them to the work's files with `addFile` (rawdev chose "the screen makes it, as a work file"). The WAV is made only when the screen is open.
- For a person to download the WAV, a small change is needed so the core's output saving can give a work file as a result as is. This is requested from the core session (section 12).

## 2. What it shows and what it shares

The plugin only shows things and shares what is picked. The AI makes the content of a sound effect (how many layers and which curves). Waveform kinds and filter kinds are accepted only if the sound computation knows them, but other values (number of points, number of layers, harmonics) are free within limits. Any timbre can be written with the harmonics list (`harmonics`).

The AI cannot hear sound. So the AI sees it in three ways.
1. Text: for each sound effect, the length, the peak level (with a note that above 1 it clips), the WAV status, and for each layer the waveform, start, length and curve points (pitch in Hz and note name, for example `440 Hz (A4)`).
2. Waveform picture: an SVG that `read_image` and `read_content` receive. The waveform is on top, and layer bars and pitch curves are below.
3. Where the person picked: the selection description (section 9).

## 3. The computation that makes the sound (src/synth.js)

`build.mjs` puts what is between `synth:begin` and `synth:end` between the same marks in `ui/index.html` (the same method as motion.js for animation and draw.js for PNG). `logic.test.ts` checks that the two are the same.

- Samples are 44,100 per second (`SFX_RATE`), one channel, 16 bits.
- `sfxRender(sound, layers, opts)`: the samples of one sound effect (Float64Array). Muted layers (`mute`) are left out. `opts.rate` can lower the sample count (for the logic's picture), and `opts.only` includes only some layers (listen to one layer).
- `sfxWav(samples)`: WAV bytes (Uint8Array). `sfxQuantize(samples)`: a Float32Array that maps the 16-bit values that go into the WAV back to -1 to 1. **Screen playback uses these values.** So the sound heard and the saved file are the same down to a single sample. `sfxReadWav(bytes)` reads a WAV back (for tests).
- `sfxPeaks(samples, from, to, columns)`: for each column of the waveform picture, [low value, high value, root mean square]. The person's screen and the AI's picture draw with the same function.
- `sfxPeak(samples)`: the peak level. `sfxDigest(sound, layers)`: a fingerprint of the values that change the sound (8 hex characters). It is used to check whether a made WAV matches the current sound.
- It does not use time, `Math.random` or global state. Noise always makes the same sound through the layer's `seed`.

### 3.1 Time taken

In QuickJS (the logic, 2 seconds per call at the time, 10 seconds since 2026-12-16), making a 1-second sound effect with three layers, a filter and echo and producing waveform values took 370ms, and a 2-second sound effect took 475ms (including the time to load the code). In Node the same 1 second takes 48ms. So the logic lowers the sample count when drawing pictures. So that the samples made in one call do not exceed 120,000 in total, it uses `rate = min(44100, floor(120000 / 모든 효과음의 길이 합))` (sum of the lengths of all sound effects), but not below 8,000. If it still overflows, later sound effects get the text "too long to draw in one call, view it alone" instead of a picture. The shape of the waveform (the flow of level) looks the same at the lowered sample count. The text says that details of high sounds may differ in the lowered picture.

## 4. Synthesis values

### 4.1 Sound effect (record `sound`)

| Field | Meaning | Value |
| --- | --- | --- |
| `name` | Name | Text, 1 to 80 characters |
| `order` | Order in the list | An `orderBetween` key from the SDK |
| `gain` | Overall level | 0 to 2, default 0.8 |
| `echo` | Echo | `null` or `{ delay: 0.01~1 초, feedback: 0~0.95, mix: 0~1 }` (delay 0.01 to 1 second) |
| `wav` | WAV made by the screen | `null` or `{ file: "file-7", digest: "aaf7c30b" }`. If the digest differs from the current `sfxDigest`, it is an old sound |

### 4.2 Layer (record `layer`)

| Field | Meaning | Value |
| --- | --- | --- |
| `sound` | id of the sound effect it belongs to | |
| `name` | Name | Text, 0 to 80 characters |
| `order` | Order within the sound effect | `orderBetween` key |
| `wave` | Waveform | `sine`, `square`, `saw`, `triangle`, `noise`, `harmonics` |
| `start` | Second it starts from the beginning of the sound effect | 0 or more |
| `length` | Length (seconds) | Greater than 0, and `start + length` is 10 or less |
| `pitch` | Pitch curve | Points `[t, hz]` or `[t, hz, shape]`. t is seconds measured from the start of the layer. hz is 1 to 22050. If empty, 440 Hz. For `noise` it is how fast the noise value changes (higher is a hiss, lower is a rougher sound) |
| `volume` | Volume curve | Points `[t, v]` or `[t, v, shape]`. v is 0 to 4. If empty, 1 |
| `duty` | Upper ratio of `square` | 0.05 to 0.95, default 0.5 |
| `harmonics` | Harmonic levels for `harmonics` | 1 to 32 numbers (0 to 1). The first is the fundamental |
| `vibrato` | Vibrato | `null` or `{ rate: 0~50 Hz, depth: 0~24 반음 }` (depth 0 to 24 semitones) |
| `filter` | Filter | `null` or `{ type: lowpass/highpass/bandpass, cutoff: 점 [t, hz], q: 0.1~20 (기본 0.707) }` (cutoff is points [t, hz], q default 0.707) |
| `seed` | Noise seed | Integer 0 to 2147483647, default 1 |
| `mute` | Muted layer | If true, not included in the sound or the length |

One curve holds up to 256 points. Points are accepted even if not in time order, but are sorted by time when saved. Before the first point is the first value, and after the last point is the last value. `shape` is how the value changes from that point to the next.

- `linear` (default): pitch and filter cutoff change evenly in musical pitch (the same time per octave), and volume changes evenly in its own value.
- `exp`: a natural decay of volume (even on a log scale). For pitch it is the same as `linear`.
- `smooth`: slow at both ends.
- `hold`: stays the same until the next point and then changes (8-bit arpeggio).

In the first and last 1ms of a layer, the volume rises from 0 and falls to 0 so there is no click. The length of a sound effect is the end of the latest-ending layer plus the echo tail (at most 3 seconds), and it does not exceed 10 seconds. If the sum of layers exceeds 1, it clips in the WAV. Clipping is not blocked, but it is reported in the text and on the screen.

### 4.3 Named times (record `mark`)

`{ sound, name, from, to }`. Without `to` it is a moment, and with it a range. It is used the same way as named times in animation. In the next conversation it points to the same place, as in "the landing part".

## 5. Operations

The AI and the screen use the same operations. The input shapes and rejection texts are in English.

| op | input | What it does |
| --- | --- | --- |
| `sound.add` | `{ name, gain?, echo?, after?, layers? }` | Adds a sound effect. `layers` is a list of `layer.add` inputs without `sound`, so layers are made at the same time |
| `sound.set` | `{ sound, name?, gain?, echo? }` | Edits it. `echo: null` removes the echo |
| `sound.copy` | `{ sound, name? }` | Copies including layers and named times (making variations). `wav` is not copied |
| `sound.move` | `{ sound, after? }` | Order in the list. Without `after`, it goes first |
| `sound.remove` | `{ sound }` | Also deletes its layers and named times |
| `layer.add` | `{ sound, wave, length, start?, pitch?, volume?, duty?, harmonics?, vibrato?, filter?, seed?, name?, mute?, after? }` | Adds a layer |
| `layer.set` | `{ layer, ...layer.add 의 칸 }` (the fields of layer.add) | Changes only the fields given. `null` for `vibrato` or `filter` removes it |
| `layer.move` | `{ layer, after? }` | Order within the sound effect |
| `layer.remove` | `{ layer }` | |
| `curve.set` | `{ layer, curve: pitch/volume/cutoff, points }` | Replaces one whole curve. `cutoff` only when there is a filter |
| `mark.add` | `{ sound, name, from, to? }` | |
| `mark.set` | `{ mark, name?, from?, to? }` | `to: null` makes it a moment |
| `mark.remove` | `{ mark }` | |
| `wav.set` | `{ sound, file, digest }` | Attaches the WAV made by the screen to the sound effect. The file must be a work file and its `mediaType` must be in the `audio/wav` family. digest is the `sfxDigest` at that time |

As in other plugins, ids of new records are reported as the result of the operation. A rejection says what was wrong and what values are accepted, so the AI can fix it and send again.

`initialize` starts with an empty screen, or with `{ sample: "retro" }` the built-in sample (five sound effects: jump, coin, hit, laser, explosion).

## 6. What the AI reads

- `project`: the list of sound effects, layers and curves as text. It does not make sound (to be fast). The WAV status compares digests and is written as "up to date", "out of date (the sound changed after the WAV was made; ask the person to press Save WAV)" or "none".
- `readContent(state, { view })`: one piece of text and a waveform SVG for each sound effect. The text gives the peak level and clipping (and says these were computed at the lowered sample count of section 3.1).
- `renderOutput`:
  - `svg`: the waveform picture. Without a view, all sound effects stacked top to bottom; with one, that single sound effect. The core uses this for `png` and `read_image`.
  - `html`: a single page with a play button for each sound effect. It holds the same text of `synth.js` and the synthesis values and makes the sound inside the page. It does not use base64. The page is made with the SDK html kit: `htmlPage` with one part (`soundsPart` in `src/html.ts`, plugin id `aic.sfx`, no toolbar). The synthesis values (with the names) are in the part's JSON data block (`<script type="application/json" data-aic-data>`, with `<`, `>`, `&`, U+2028 and U+2029 written as `\u` escapes). The only script that runs is one fixed script that the build makes from the SDK `htmlview` region, the text between `synth:begin` and `synth:end` in `src/synth.js` and the text between `player:begin` and `player:end` in `src/player.js`, and writes to `src/page-script.js` with its sha256. It starts every sound effects part on the page and reads each part's data block with `JSON.parse`; the parts share one AudioContext. The names of the sound effects go only into the visible list (written as HTML characters) and the data block, never into the script. A Content-Security-Policy meta tag right after the charset allows only that script by its sha256: `default-src 'none'; script-src 'sha256-...'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`. Web Audio (`AudioContext`, `createBuffer`) loads nothing, so it needs no source; the SDK page always allows `data:` pictures, and this page has none. The page uses the light colour scheme only. The same part goes into an HTML design page through `renderPart` (13.4). The build computes the hash, because the logic runs in QuickJS without a hash function. The page has no outside address (2026-12-05).
- `project().json` (the screen receives it as the `body` of `readConcept` with `withOthers` and draws it). It carries all synthesis values so the screen can pass them to `sfxRender` as is. Sound effects, layers and named times are in order.

  ```json
  {
    "sounds": [
      {
        "id": "s1", "name": "Jump", "gain": 0.8, "echo": null,
        "wav": { "file": "file-7", "digest": "aaf7c30b" },
        "digest": "aaf7c30b", "length": 0.42,
        "layers": [
          { "id": "l1", "name": "", "wave": "square", "start": 0, "length": 0.4,
            "pitch": [[0, 300], [0.4, 900]], "volume": [[0, 0], [0.01, 1, "exp"], [0.4, 0]],
            "duty": 0.5, "harmonics": null, "vibrato": null, "filter": null, "seed": 1, "mute": false }
        ],
        "marks": [{ "id": "m1", "name": "takeoff", "from": 0, "to": 0.1 }]
      }
    ]
  }
  ```

  `digest` is the `sfxDigest` of the current synthesis values, and `length` is `sfxLength` (both are computed without making sound). When reading with a scope, only what was picked is included.
- `describe().views`: `{ sound, layer?, from?, to?, mark? }`. `layer` is only that layer, `from`/`to` is only that range (seconds), and `mark` is the range of a named time.
- How to read, in `aiGuide`: text is the default, and only to see the shape, pass `{ sound }` to `read_image`. Do not read the picture every time after changing the sound. Ask the person to listen and hear what they say. Tips for making sound effects (short attack, decaying with `exp`, pitch slides, noise with lowpass for explosions, several layers with gain of 0.5 or less) are also written briefly.

## 7. Screen

The plugin screen is kept simple so the work content shows wide. Explanations and tools are in icons and collapsed panels.

- Top icon row: play (Space), stop, from the start, listen to one layer, save WAV, save menu (SVG, PNG, HTML), help.
- The send panel that appears as soon as something is picked: right below the icon row (the same as other plugins). There is no role menu.
- Left: a collapsible list of sound effects. Name, length, WAV status dot. Clicking opens that sound effect. [+] below the list makes an empty sound effect.
- Center top: the waveform of the picked sound effect (wide). Time ticks, the playback position line, named times. Drag to pick a range. Clipped places are red.
- Center bottom: a time bar for each layer. Drag a bar to move its start, and drag its end to change the length. Clicking a bar expands that layer and shows the pitch curve and volume curve (and the cutoff curve if there is a filter) with points. Drag points to edit, double-click to add, and Delete to remove. Waveform kind and other values are changed in a collapsed panel.
- Edits made by hand are sent with the same operations (`layer.set`, `curve.set`).
- Playback: plays `sfxQuantize(sfxRender(...))` as an AudioBuffer. If a range is picked, only that range; in listen-to-one-layer mode, only that layer. The position line moves during playback.
- Save WAV: uploads `sfxWav(sfxRender(...))` with `addFile({ name: <이름>.wav, data })` (the name) and sends `wav.set`. If the host reports `capabilities().files.download`, it then calls `downloadFile({ file, fileName: <이름>.wav })` so the file is downloaded as is to the person's computer (section 12). If a WAV matching the current sound already exists, it is not made again and is only downloaded.
- Screen text is English by default, and when `capabilities().language` is `ko` it is Korean through the dictionary.

## 8. Saved files

| Format | Where it is made | Content |
| --- | --- | --- |
| WAV | Screen (`synth.js`) | A work file (binary). 16 bits, 44,100, one channel |
| SVG, PNG | Logic (`renderOutput` svg), the core makes PNG | Waveform picture |
| HTML | Logic (`renderOutput` html) | A page with play buttons. It holds the same computation text in one fixed script that a Content-Security-Policy allows by its sha256 |

## 9. Selection (aic.sfx/selection-1)

```json
{
  "kind": "aic.sfx/selection-1",
  "sound": "<효과음 id>",
  "layers": ["<층 id>"],
  "range": { "from": 0.1, "to": 0.25 },
  "points": [{ "layer": "<층 id>", "curve": "pitch", "index": 2 }],
  "mark": "<이름 붙은 시간 id>",
  "at": 0.18,
  "playing": false
}
```

With only `sound` it is one sound effect, `layers` is several layers, `range` is a time range, `points` is curve points, `at` is the playback position the person was looking at, and `playing` is whether it was playing when sent. Empty fields are left out. `describeSelection` turns this into text. If there is a range, it gives the pitch and volume of each layer in that range (the values at the start and end). The screen calls `setPick` on every pick.

## 10. What the first version does not include

Storing and editing audio files, multiple channels (left and right), sequences that join several sound effects, real-time recording, MP3 and OGG saving, and human voice synthesis.

## 11. Tests

- `src/logic.test.ts`: operations and rejections, limits, project text, renderOutput (svg, html), readContent, views, describeSelection, whether the synth text in the screen file is the same as `src/synth.js`, whether `sfxRender` gives the same values twice, whether `sfxReadWav(sfxWav(x))` equals `sfxQuantize(x)` down to a single sample, and whether none of the built-in samples clip.
- `src/html.test.ts`: the HTML file. `src/page-script.js` matches `src/synth.js` and `src/player.js` and its sha256; names with `</script>`, `<!--`, quotes, U+2028 and U+2029 do not end the script (two `<script` tags, the data block reads back to the same values, the running script is byte-equal to the fixed script and its sha256 is the one in the CSP, visible names are escaped); no outside address; and the fixed script of the file, run in `node:vm` with a fake document and a fake AudioContext, puts exactly `sfxQuantize(sfxRender(...))` of the screen into Web Audio.
- `src/screen.test.ts`, `src/lang.test.ts`: the same way as other plugins.
- `check/core.check.mjs`: the real core (another port, `AIC_NO_BROWSER=1`, in-memory DB) and headless Edge. It checks that the screen opens, a sound effect is picked and played (whether AudioContext runs in a sandbox iframe), saving WAV creates a work file, the bytes of that file received from the core equal the values the screen played, and the file downloaded with `downloadFile` equals those bytes.
- `check/html.check.mjs`: the real core (port 4556, in-memory DB) and headless Edge. It saves the html output with `POST /api/documents/<work>/outputs`, downloads it from `/outputs/<id>/file`, opens it from a temporary file with `file://`, presses Play, and checks that an AudioContext starts a source with the same samples as the screen, that there is no CSP violation or console error, and that the only request is the file itself. As a control, a copy with one character of the script changed is blocked by the CSP. `AIC_SHOTS` names the folder for the screenshots.

## 12. What to request from the core

1. (Resolved, 95a806b) How a person downloads the WAV. At first we asked for output saving to give a work file as a result, but the core made it a host call for every work file, `downloadFile({ file, fileName? })` (rawdev 2026-12-01 "for every file", 032 section 37 item 19, plugin-guide sections 3.9 and 4.4). It works only for files that the screen's records point to, and it is not kept in the output record. The 0.1.1 screen uses it.
2. (Not urgent) For the AI to make WAV without the screen too, the logic needs a channel to return bytes. This is not requested now.

## 13. Implementation record

### 13.1 0.1.0 (2026-12-01)

- Split: `src/synth.js` and this document were written by the sound effects session (Opus), and the logic and screen were made by two opus-implementer agents.
- Logic files: `src/logic.ts`, `values.ts` (checks and rejection texts), `model.ts`, `read.ts`, `render.ts` (waveform SVG and the picture limit), `html.ts` (playback page), `samples.ts`. build.mjs and load.ts put the computation text for the HTML page into the logic with the esbuild define `__SFX_SYNTH__` (the logic cannot read files while running). This define was replaced by `src/page-script.js` in 13.3.
- What was decided differently from the design:
  - The core always passes `{}` to `initialize`, so the built-in sample is added with the operation `sample.add { sample: "retro" }`.
  - The picture limit adds layer work (layer length times weight, 0.085 per harmonic, 0.15 for a filter, 0.1 for vibrato) on top of the 120,000 samples, and keeps the total at 200,000 or less. A 1-second layer with 32 harmonics took 605ms in QuickJS. A sound effect that overflows even by itself is left out of the count and reported in text.
  - Whole-screen limits: 64 sound effects, 32 named times per sound effect, 256 layers in total, 20,000 curve points in total (above that, just reading the state took more than 2 seconds).
  - `file: null` in `wav.set` only removes the link. The core identifies WAV by extension, so the name must end in `.wav` to get `audio/wav`.
  - Curves are sorted by time and saved without shapes that are `linear` (so the screen and the logic compute the same fingerprint).
  - The send panel does not float over the work area but sits in the flow below the icon row (floating, it covered the waveform's ticks).
- Checked: 47 tests (19 logic, 24 screen, 4 dictionary), no errors for this package in `tsc --noEmit`, 7 steps of `check/core.check.mjs` (real core, headless Edge, AudioContext runs in a sandbox iframe, the values of the WAV file received from the core equal the values the screen played down to a single sample), `aic plugin pack` (7 files, 87,885 bytes, VERSION 0.1.0 inside the bundle).
- Not checked: the sound as heard by a person, real browser playback of the HTML page, layout below 760 pixels wide, WAV download (after the core change in section 12).

### 13.2 0.1.1 (2026-12-01)

- [Save WAV] attaches the WAV as a work file and then has the host's `downloadFile` download a `.wav` named after the sound effect. Before, we had planned to call `saveOutput` with the output format `wav`, which the core does not have. On old hosts without `capabilities().files.download`, it does not download and only keeps the file in the work as before. If the core rejects it, the reason is shown in a notice.
- In the read-only view, the [Save WAV] button is hidden as before (a work file cannot be uploaded there). Downloading an existing WAV from the view was not done.
- Checked: 47 tests, 7 steps of `check/core.check.mjs` (headless Edge actually downloads `Explosion.wav`, its bytes equal the core's file, and the output record is empty).

### 13.3 HTML file: fixed script and CSP (2026-12-05, version to be decided)

- rawdev decided to harden the html output the same way as the new mind map html output. The synthesis values used to sit inside the running script (`const SOUNDS = ...`). Now they are in a JSON data block, and the running script is one fixed script made at build time (`src/page-script.js`, from `src/synth.js` and the new `src/player.js`). A Content-Security-Policy meta tag allows only that script by its sha256. The look and the sound are unchanged: the samples are still `sfxQuantize(sfxRender(...))` of the same values.
- The esbuild define `__SFX_SYNTH__` was removed, because the logic now imports `src/page-script.js`. `build.mjs` writes that file before bundling and does not rewrite it when it is the same. `src/html.test.ts` checks that it matches its sources.
- The comment line at the top of the page now writes a space between every two touching `-`, so no `--` stays in it.
- Checked: `src/html.test.ts` (5 tests) and `check/html.check.mjs` (5 steps: the file saved through the core and opened with `file://` in headless Edge plays "Explosion" and a sound named `</script><script>alert(1)</script> "Boom" & <!-- co` with the same samples as the screen, no CSP violation, no console error, one request; a copy with a changed script is blocked by the CSP).

### 13.4 A part of an HTML design page (2026-12-05, version not changed)

- rawdev decided that an HTML design page can hold other screens of the work and that they stay interactive (html-design.md section 17, core 032 section 30 item 15). This plugin now has `renderPart(state, { revision, instance })`: the list of sounds with Play buttons as one SDK part (`soundsPart` in `src/html.ts`, plugin id `aic.sfx`, no toolbar). It refuses with `INVALID_STATE` when there are no sounds.
- The html file is made from the same part with the SDK `htmlPage`, so it changed from 13.3: the data block is the part's `data-aic-data` block instead of `id="sfx-data"`, the fixed script also holds the SDK `htmlview` region and starts every sound effects part on the page (`sfxPartStart` in `src/player.js`, with one AudioContext for all parts), the CSP also has `img-src data:`, and the comment line also writes `>` as `&gt;`. The page lost its dark colour scheme, because the SDK page sets `color-scheme: light`; the list now has its own light style under `[data-aic-part="aic.sfx"]`.
- Checked: `src/html.test.ts` (made again from the same list, the CSP, escaping, `renderPart`, two parts on one page sharing one AudioContext in a fake document), the logic tests (26 in all), and `check/html.check.mjs` (5 steps pass after the expected CSP was updated and the dark screenshot was dropped). In the headless browser the samples played from the file still equal the screen's `sfxQuantize(sfxRender(...))` one by one.
