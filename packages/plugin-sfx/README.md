# Sound Effects (aic.sfx)

An AIC concept screen where a person and the AI make short sound effects for games and apps: jumps, coins, hits, lasers, explosions. The design and decisions are in [docs/en/plugins/sfx.md](../../docs/en/plugins/sfx.md) (in Korean).

## What it does

- A sound is not recorded audio. It is written as settings: a few layers that play together, and each layer has a wave (sine, square, saw, triangle, noise, harmonics), a start and a length, a pitch curve, a volume curve and optionally a filter with a cutoff curve, vibrato, duty or harmonics.
- Curves are points the AI or the person places freely: `[t, value]` or `[t, value, shape]`, where the shape (`linear`, `exp`, `smooth`, `hold`) says how the value moves to the next point.
- One screen holds a list of sounds. The open sound shows its waveform large, with a time bar for each layer below it. You play it, select a sound, layers, a time range, curve points or a named time (a mark), and send that to the AI with a few words.
- The AI cannot hear. It reads the settings as text (pitch in Hz with the nearest note, like `440 Hz (A4)`), sees the waveform as a picture when it needs to, and reads the measured peak of each sound.
- The WAV file is made by the screen, from the same computation it plays, and kept as a file of the work (binary, not base64). The AI cannot make it; the person presses Save WAV. The AI sees whether each sound's WAV is up to date.
- Five built-in retro sounds (Jump, Coin, Hit, Laser, Explosion) can be added with one operation as starting points.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| sound | `sd` | `name`, `order`, `gain`, `echo` (`null` or `{ delay, feedback, mix }`), `wav` (`null` or `{ file, digest }`) |
| layer | `ly` | `sound`, `name`, `order`, `wave`, `start`, `length`, `pitch`, `volume`, `duty`, `harmonics`, `vibrato`, `filter`, `seed`, `mute` |
| mark | `mk` | `sound`, `name`, `from`, `to` (`null` for one moment) |

The operations are `sound.add` (it can carry its `layers`), `sound.set`, `sound.copy`, `sound.move`, `sound.remove`, `sample.add`, `layer.add`, `layer.set`, `layer.move`, `layer.remove`, `curve.set`, `mark.add`, `mark.set`, `mark.remove` and `wav.set` (for the screen).

Limits: 64 sounds, 32 layers per sound, 256 layers and 20,000 curve points on one screen, 256 points per curve, 32 marks per sound, 10 seconds per sound (echo tail included).

The AI reads the text with `read_concept` (a sound, layer or mark id as a scope reads only that). `read_image` takes a view `{ sound, layer?, from?, to?, mark? }`. `read_content` gives the text, a waveform picture per sound (eight at most) and the measured peak of each sound. Outputs are `svg` (waveform pictures; the core makes `png` from it) and `html` (one page with a play button per sound that makes the sounds in the page; one fixed script allowed by a Content-Security-Policy by its sha256, the values in a JSON data block, no outside address).

## Time limit of the logic

The logic runs in the core's isolated runner with 10 seconds per call. The limits below were set when it was 2 seconds, so a call stays well under that. Pictures and peaks are computed at a lowered sample rate so one call renders at most 120,000 samples and a fixed amount of layer work, never below 8,000 samples per second. A sound that still does not fit gets a short note instead of a picture ("view it alone", or "view one layer at a time"). `project` never renders audio. The heaviest screen allowed by the limits is checked in `src/logic.test.ts` through the real runner.

## Files

- `src/synth.js`: the sound computation (render, WAV bytes, quantized playback values, waveform peaks, digest). It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts it into `ui/index.html` between `synth:begin` and `synth:end`, and, with `src/player.js`, into the fixed script of the HTML output. After changing it, run `node packages/plugin-sfx/build.mjs`.
- `src/player.js`: the player of the HTML output (between `player:begin` and `player:end`), plain JavaScript without types. `sfxPartStart` starts one sound effects part: it reads the synthesis values from the part's `<script type="application/json" data-aic-data>` block, and all parts on a page share one AudioContext.
- `src/page-script.js`: made by `build.mjs`, do not edit it by hand. It holds the fixed script of the HTML output (the SDK `htmlview` region, the text between `synth:begin` and `synth:end` in `src/synth.js` and the text between `player:begin` and `player:end` in `src/player.js`, made with `@aic/plugin-sdk/html-script`) and its sha256 for the page's Content-Security-Policy. The logic runs in QuickJS without a hash function, so the hash is made at build time. The text of the work (names) never goes into that script.
- `src/synth.d.ts`: its types.
- `src/logic.ts`: operations, checks, AI reading, selection descriptions, output, `describe()`.
- `src/values.ts`: input checks, limits and number text. `src/model.ts`: sounds, layers and marks in order with length and digest. `src/read.ts`: the text the AI reads. `src/render.ts`: the waveform SVG and the sample rate budget. `src/html.ts`: the sound effects part (`soundsPart`, also given to an HTML design page by `renderPart`) and the HTML page made from it with the SDK `htmlPage`.
- `src/samples.ts`: the built-in retro sounds.
- `ui/index.html`: the screen. `ui/icon.svg`: the icon.
- `docs/manual.md`: the detailed manual that people and the AI read together.
- `src/logic.test.ts`: run by `npm test`, or `node --import tsx --test packages/plugin-sfx/src/logic.test.ts`.
- `src/html.test.ts`: run by `npm test`. It checks that `src/page-script.js` matches its sources, the escaping and the CSP of the HTML file, that it has no outside address, and runs the fixed script of the file in a fake document with a fake AudioContext to compare the samples with the screen.
- `check/html.check.mjs`: saves an HTML file through the real core, downloads it, opens it from the disk in a headless browser and presses Play. Run it from the repository root with `node --import tsx packages/plugin-sfx/check/html.check.mjs`. `AIC_SHOTS` names the folder for the screenshots.
