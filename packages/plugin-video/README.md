# Video (aic.video)

An AIC concept screen where a person and the AI edit videos (mp4) together. The person watches, points and talks; the AI edits. The design and decisions are in [docs/ko/plugins/video.md](../../docs/ko/plugins/video.md) (in Korean).

## What it does

- Source files are never changed. The edit is records: output settings, sources, tracks, clips (part of a source placed on the timeline, with speed, reverse, freeze, placement, crop, volume and fades), text clips, keyframes, effects, transitions and marks.
- The screen previews the edit on a canvas: it keeps a hidden `<video>` per source (from the work folder as a `blob:` address) and draws every frame with the same computation the logic uses. Sound follows the same computation through WebAudio.
- The person points at a frame, a time range (snapped to frames), a region of the paused picture (box, point or freehand line; over a range; at two moments for a motion), part of the sound, or records. On send, the screen composites the moment, draws the region on it and uploads it as a frame for the AI.
- The AI cannot watch video. The editable screen captures still frames from the sources (each clip's in, middle and out, and every 10 seconds of each source), fills frames the AI asks for, and keeps them as files of the work. The AI reads text, frames and SVG pictures composed from frames.
- The finished mp4 is not made in this version (stage 2).

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| project | `pj` | `name`, `width`, `height`, `fps`, `background` |
| source | `src` | `file`, `name`, `kind` (`video`, `image`, `audio`), `meta` (`null` or `{ duration, width, height, fps, hasAudio }`), `order` |
| track | `tk` | `kind` (`video`, `text`, `audio`), `name`, `order`, `hidden`, `muted`, `volume` |
| clip | `cl` | `track`, `source` (`null` for text), `start`, `in`, `out`, `speed`, `reverse`, `freeze`, `transform` (`x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `fit`), `volume`, `muted`, `fadeIn`, `fadeOut`, `text` |
| key | `ky` | `target`, `prop`, `t`, `value`, `ease` |
| effect | `fx` | `clip`, `kind`, `amount`, `region`, `order` |
| transition | `tr` | `before`, `after`, `kind`, `length` |
| mark | `mk` | `name`, `from`, `to`, `note` |
| frame | `fr` | `file`, `source` (or `null` for a timeline frame), `at`, `digest`, `why`, `region`, `width`, `height` |
| want | `wt` | `source`, `at`, `note` |

The operations are `project.set`, `source.add`, `source.probe`, `source.rename`, `source.remove`, `track.add`, `track.update`, `track.move`, `track.remove`, `clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`, `text.add`, `captions.add`, `key.set`, `key.update`, `key.remove`, `effect.add`, `effect.update`, `effect.remove`, `transition.set`, `transition.remove`, `mark.add`, `mark.update`, `mark.remove`, `want.add`, `want.remove`, `want.fill`, `frame.add` and `frame.remove`.

Limits: 200 sources, 32 tracks, 2000 clips, 10,000 keyframes, 2000 effects, 2000 transitions, 500 marks, 400 frames (automatic capture stops at 340), 100 frame requests, 500 captions per `captions.add`, a timeline of 6 hours.

## Files

- `src/compose.js`: the computation of a moment (`composeAt`, `audioAt`, `drawFrame`, keyframe values, transitions, timecode, digests). It is plain JavaScript without types; the logic and the screen use the same text. `build.mjs` puts it into `ui/index.html` between `compose:begin` and `compose:end`. After changing it, run `node packages/plugin-video/build.mjs`. `src/compose.d.ts` has its types.
- `src/logic.ts`: checks, reading, outputs and `describe()`. `src/ops.ts`: the operations. `src/values.ts`: input checks, limits and number text. `src/model.ts`: the records in order and the compose input. `src/read.ts`: the text the AI reads and the selection description. `src/render.ts`: SVG storyboard, composed moment and frame sheets.
- `ui/index.html`: the screen. `ui/icon.svg`: the icon. `docs/manual.md`: the manual.
- Tests: `src/compose.test.ts`, `src/logic.test.ts`, `src/screen.test.ts`, `src/lang.test.ts` (`node --import tsx --test packages/plugin-video/src/*.test.ts`). `check/core.check.mjs` drives a real core and headless Edge or Chrome with a test video made by ffmpeg (not part of `npm test`).
