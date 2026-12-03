# Video plugin design (aic.video)

> English translation of [the Korean original](../../ko/plugins/video.md). The Korean file is the source.

A screen where people and AI edit an mp4 video together. The person watches, points and talks. The AI does the editing. The original file is never changed, and edits pile up as JSON records. The computation that composes a frame is one file, `src/compose.js`, and the logic (text and pictures the AI reads), the screen's preview and the finished mp4 use the same computation.

## 1. What rawdev decided (2026-12-03)

- Make a new plugin that views and edits mp4. The id is `aic.video`, the screen name is "Video", and the folder is `packages/plugin-video` (as recommended).
- Keep features where the person edits directly to a minimum, and add as many features as possible where the person points and the AI edits ("사람이 직접 편집하는 기능은 최소화하고 사람이 지정하고 ai가 편집하는 기능을 최대화 해줘" (minimize features where people edit directly, and maximize features where people point and the AI edits)).
- Make both pointing and editing as detailed as possible ("가능하면 자세히 사람이 지적할 수 있어야 하고 가능하면 자세히 ai가 편집할 수 있어야 해" (people should be able to point out things in as much detail as possible, and the AI should be able to edit in as much detail as possible)). So the editing scope includes several stacked tracks, keyframes, effects, transitions, text and audio tracks, and the preview composes directly on a canvas.
- Build it in two stages. Stage 1 is editing and pointing, the canvas preview, and still frames for the AI. Stage 2 is making the finished mp4 (as recommended).
- For the finished mp4, there are two ways side by side: the screen makes it with WebCodecs, or the AI makes it with ffmpeg and adds it (as recommended).
- Still frames for the AI are captured by the screen on its own and uploaded as work files (as recommended).
- In the first version, the finished mp4 made by the screen is uploaded with `addFile`, so it goes into `aic-files/` in the work folder. Putting it in `aic-outputs/` needs a core change so that `saveOutput` accepts a file made by the screen, and that is requested later (as recommended, section 12).

## 2. What it shows and what it shares

The plugin only shows things and shares what is picked. The AI makes the edits. The person's buttons are only: add an original, play, point, send, leave a mark, and make and download the finished file. There are no tools for dragging clips to cut them or typing text.

The AI cannot see video. So the AI sees it in four ways.

1. Text: the output settings, tracks and clips (which seconds of the original land at which second of the finished video), keyframes, effects, transitions, text, audio and marks. Times are written both in seconds and as timecode (`00:01:02.15`, where the last part is the frame number).
2. Still frames: small JPEGs that the screen captured from the original and uploaded (section 7). The AI views them with `read_content`.
3. Pictures: SVGs that `read_image` receives. A storyboard that lays out frames in time order, and a composed picture of one moment (section 6).
4. Where the person pointed: the selection description and the frame picture captured at that time (section 8).

## 3. The computation that composes a frame (src/compose.js)

`build.mjs` puts what is between `compose:begin` and `compose:end` between the same marks in `ui/index.html` (the same method as synth.js for sound effects and draw.js for PNG). A test checks that the two are the same.

- `composeAt(project, t)`: the list of what is visible at time `t` of the finished video. From the bottom track to the top track, for each clip it gives the original, the time in the original, position, size, rotation, opacity and crop, effects, and how much a transition blends. A text clip gives its text and style. The screen also draws from this list.
- `audioAt(project, t)`: for each clip heard at that time, the time in the original and the volume. The preview's sound and the finished file's sound use this.
- `drawFrame(ctx, list, images)`: draws the list on a 2D canvas. The logic does not call it (the logic has no canvas). The preview and stage 2's mp4 making use the same function.
- Helpers such as `timelineLength`, `sourceTimeAt`, computing keyframe values and timecode are also in this file.
- It does not use time, `Math.random` or global state.
- Times are written in seconds (numbers, rounded to 1ms). The drawing time for frame `k` of the finished video is `k / fps`. When picking a frame of the original, it finds the middle of the original frame (when the original fps is known).

## 4. Records

### 4.1 Output settings (record `project`, one)

Made by `initialize`. `width`, `height` (16 to 3840, even), `fps` (1 to 60), `background` (color), `name`.

### 4.2 Original (record `source`)

| Field | Meaning |
| --- | --- |
| `file` | Work file id |
| `name` | Name |
| `kind` | `video`, `image`, `audio` |
| `meta` | What the screen found out. `null` or `{ duration, width, height, fps, hasAudio }`. The logic cannot read inside an mp4, so the screen fills it the first time it opens (`source.probe`) |
| `order` | Order in the list |

### 4.3 Track (record `track`)

`kind` (`video`, `text`, `audio`), `name`, `order` (an upper track is drawn over a lower track), `hidden`, `muted`, `volume`.

### 4.4 Clip (record `clip`)

| Field | Meaning |
| --- | --- |
| `track` | Track |
| `source` | Original (`null` for a text clip) |
| `start` | Time it starts in the finished video |
| `in`, `out` | From which second to which second of the original (for pictures and text, `in` is 0 and `out` is the length) |
| `speed` | 0.1 to 10. The length is `(out - in) / speed` |
| `reverse` | Play backward |
| `freeze` | `null` or a time in the original. It stays frozen on that frame for the length |
| `transform` | Default `x`, `y` (pixels of the output frame, the clip's center), `scale`, `rotate` (degrees), `opacity`, `crop` (`{ left, top, right, bottom }`, original pixels), `fit` (`contain`, `cover`, `none`) |
| `volume`, `muted` | The clip's sound |
| `fadeIn`, `fadeOut` | Seconds over which picture and sound slowly appear and disappear |
| `text` | Text clips only. Text, font, size, weight, italic, color, outline, shadow, background band, alignment, width |

### 4.5 Keyframe (record `key`)

`target` (a clip or an effect), `prop`, `t` (seconds within the clip), `value`, `ease`. `prop` is `x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `volume`, and an effect's `amount` and `region`. `ease` is the same five kinds as in the animation plugin (`linear`, `ease-in`, `ease-out`, `ease-in-out`, `hold`). The rules for computing values are also the same as in the animation plugin.

### 4.6 Effect (record `effect`)

`clip`, `kind` (`brightness`, `contrast`, `saturation`, `blur`, `mosaic`, `grayscale`), `amount`, `region` (`null` for the whole clip, otherwise `{ shape: "rect" | "ellipse", x, y, w, h }` in pixels of the output frame), `order`.

### 4.7 Transition (record `transition`)

Placed between two touching clips on the same track. `before`, `after`, `kind` (`crossfade`, `fade-black`, `fade-white`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe-left`, `wipe-right`), `length`. The two clips overlap by half each, centered on the seam. If the original does not have enough frames left, the end frame is frozen to fill the gap, and the text says so.

### 4.8 Mark (record `mark`)

`name`, `from`, `to` (`null` for a single moment), `note`. Both the person and the AI leave marks.

### 4.9 Still frame (record `frame`)

`file` (JPEG), `source` and `at` (time in the original) or `timeline` and `at` (time in the finished video, with the edit fingerprint `digest` at that time), `why` (`auto`, `want`, `selection`), `region` (the shape, if the pointed area was drawn in).

### 4.10 Frame request (record `want`)

The AI leaves it to say "I want to see the frame at this time". `source` and `at`, or `timeline` and `at`. If the screen is open, it captures the frame, makes a `frame` and deletes the request.

### 4.11 Finished file (record `render`, stage 2)

`file`, `digest` (the edit fingerprint when it was made), `by` (`screen` or `ai`), `width`, `height`, `fps`, `duration`.

## 5. Operations

The details of names and inputs are decided in the implementation and written in section 13. The person's screen sends only `source.add`, `source.probe`, `frame.add`, `want.fill`, `mark.*` and `render.set`. The AI sends the rest (this is not blocked).

- `project.set`
- `source.add`, `source.probe`, `source.rename`, `source.remove`
- `track.add`, `track.update`, `track.move`, `track.remove`
- `clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`. Moving and removing accept `ripple`, which pulls what comes after.
- `text.add` (a text clip), `captions.add` (several caption lines at once)
- `key.set` (several properties at one moment at once, the same as in the animation plugin), `key.update`, `key.remove`
- `effect.add`, `effect.update`, `effect.remove`
- `transition.set`, `transition.remove`
- `mark.add`, `mark.update`, `mark.remove`
- `want.add`, `want.remove`, `frame.add`, `frame.remove`
- `render.set`, `render.clear` (stage 2)

## 6. What the AI reads

- `project` text: the first of the four ways in section 2. For each clip it says whether frames of the original exist now, and whether the finished file matches the current edit.
- `read_content`: text and still frame pictures. The view conditions (view) are `{ at }`, `{ from, to }`, `{ clip }`, `{ source }` and `{ frame }`. If one call exceeds the limit of 8 pictures, it says to narrow the range.
- `read_image`: by default the storyboard (a clip strip for each track, a representative frame for each clip, text, marks). With `{ at }`, a picture of that moment composed from the nearest still frames of the original, with a note of how far the frames used are from the wanted time.
- The AI guide (`aiGuide`) gives the order of work. Read where the person pointed, ask for the frames needed with `want.add`, edit, and check the result with still frames.

## 7. Still frames

- Only the screen of a person who can edit captures them. Frames of the original stay the same even when the edit changes, so they are recorded by time in the original and reused.
- Captured on its own: for each clip, the original frames at `in`, the middle and `out`, and for each original, a frame every 10 seconds. Long side 320 pixels, JPEG quality 0.7.
- A work holds up to 400 still frames. Beyond that, automatic capture stops, and the text says so.
- Frames for requests (`want`) and selections (section 8) have a long side of 640 pixels, and a frame of the finished video is a composed picture.

## 8. Pointing (aic.video/selection-1)

- Time: one frame at a time. Keys step one frame back or forward (comma, period, arrows).
- Range: picked by dragging on the timeline and snapped to frames.
- Area: a rectangle, a point or a freehand line on a paused frame. Drawn while a range is picked, it is the area during that range. Drawn at two times, it is sent as motion.
- Audio range: picked on the audio waveform.
- Records: clips, tracks, text, effects, keyframes, transitions, marks. Several with Ctrl.
- What is sent: the time and range in the finished video, the time in the original for each clip under it, the area (in pixels of the output frame, and in original pixels of the clip under it), whether it was playing, and the picked records. When sending, the area is drawn on the composed frame of that moment (for a range, the start, middle and end), uploaded as a `frame` and included in the selection.
- As soon as something is picked, a message box and [Send] appear just above the work area. Something only picked and not sent is reported with `setPick`.

## 9. Screen

- The top is a large preview canvas, and the bottom is the timeline (a clip strip for each track, the audio waveform, marks, the playback position). The list of originals, the values of the picked record and the still frames are in collapsed panels opened with icons.
- The preview keeps a hidden `<video>` for each original and draws on the canvas following the list from `composeAt`. During playback, each `<video>` is kept in step with the clock. On pause and frame stepping, it moves to the needed frame and then draws. Sound follows the volumes from `audioAt` through WebAudio.
- An original is attached by passing the `blob` from `readFile({ file, original: true })` to `URL.createObjectURL`. If the file is missing or has changed, a notice is drawn where that clip is, and it is read again at the next `change`.
- Clips and records changed by the AI are shown with a dotted border. Screen text is English, and when `capabilities().language` is `ko` it is shown in Korean.

## 10. Finished mp4 (stage 2)

- Screen: `build.mjs` puts a library that reads and writes mp4 into the screen file. It decodes the originals with WebCodecs, draws each frame with `drawFrame`, and packs them again as H.264 video and AAC audio. The finished Blob is uploaded with `addFile`, then `render.set`. The person downloads it with `downloadFile`.
- AI: reads the edit text, puts a file made with ffmpeg in the work folder, adds it with `add_file`, then `render.set { by: "ai" }`.
- Limits: 1GB result (the file limit), tested in Chrome and Edge.

## 11. What the first version does not include

Color correction curves, chroma key, area tracking that follows a shape as it moves, speech recognition captions, audio effects (echo, pitch change) and screen recording. For the AI to write captions, the person gives a script or the AI transcribes it separately.

## 12. What to request from the core

- For `saveOutput` to accept a Blob so that a result file (mp4) made by the screen is written to `aic-outputs/`. The first version puts it in `aic-files/`.
- (Added during the stage 1 implementation) A mark that takes operations the screen sends on its own out of the person's undo order and out of merging. Now `frame.add` and `want.fill`, which upload still frames, are the person's operations. So when the person presses Ctrl+Z, the still frame just captured is undone first, and that operation also accepts the AI's changes that have not been checked yet. The screen gets by for now by keeping its own memory, inside the screen, of the dotted borders for what the AI changed (section 13 item 12).

## 13. Implementation record

Stage 1 (editing and pointing, the canvas preview, still frames for the AI) was implemented on 2026-12-03. The finished mp4 of section 10 and the `render.*` operations were not included.

1. **33 operations.** `project.set`, `source.add`, `source.probe`, `source.rename`, `source.remove`, `track.add`, `track.update`, `track.move`, `track.remove`, `clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`, `text.add`, `captions.add`, `key.set`, `key.update`, `key.remove`, `effect.add`, `effect.update`, `effect.remove`, `transition.set`, `transition.remove`, `mark.add`, `mark.update`, `mark.remove`, `want.add`, `want.remove`, `want.fill`, `frame.add`, `frame.remove`. Every operation rejects unknown fields with the list of accepted fields, and rejects wrong values with the accepted range.
2. **Shape of the input.** A clip's placement (`x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `fit`) is taken as top-level fields of the input and kept in `transform` in the record. If `x` and `y` are `null`, the clip is at the center of the output frame, and it stays at the center when the output size changes. The length can also be given as `length` (seconds of the finished video) instead of `out` (a time in the original), and it is turned into `out = in + length x speed`. For picture and text clips, `in` is always 0. If `clip.add` or `text.add` has no track, the first matching track is used, or one is made if there is none. If there is no start, the clip is appended at the end of that track. `key.set` also takes `time` (seconds of the finished video) instead of `at` (seconds within the clip). When the person's screen adds an original, it can send `meta` with it, and the logic fills the size of a picture original from the file's facts. The operation that fills a `want` is `want.fill`, which makes a still frame and deletes the request.
3. **ripple.** `true` (or `"track"`) moves only that track, and `"all"` moves every track and the marks. Clips on other tracks that straddle the point are not moved, so if they end up overlapping, the check rejects the whole request. `clip.move` got `close`, which closes the gap left behind (then `start` is the time after the gap is closed). If the insertion point is in the middle of another clip, it is rejected with a note to `clip.split` first.
4. **Times and frame numbers.** Times are rounded to 1ms, so the start of frame k is `vcR3(k / fps)` (frame 31 at 30 fps is 1.033 seconds). `vcFrameOf` treats a time as that frame from its rounded start. At first 1.033 seconds was taken as frame 30, so frame stepping got stuck in a real browser, and this rule fixed it. For a frame of the original, the middle time is picked.
5. **Shape of the composing computation.** `composeAt` gives not only the list but `{ t, frame, width, height, background, items }` (because drawing needs the background color and the size). The fourth argument `tools` of `drawFrame(ctx, scene, images, tools)` is optional and holds `scale` (the blur radius in canvas pixels), `canvas(w, h)` (a small canvas for mosaic) and `label(item)` (the notice text when an original is missing). `vcPrepare` builds an index of clips and transitions for each track, and the screen reuses it for the same work. Hidden tracks are not drawn but their sound plays.
6. **Transitions.** The half length is shortened so it does not exceed the length of either clip. A frame that falls outside the original freezes on the end frame (`held`), and this is noted in the text and in a notice on the screen. For an original of unknown length, anything outside `in` and `out` is treated as frozen. A transition whose clips no longer touch is not deleted; the text writes "NOT USED" and the reason. When a clip moves to another track, its transitions are deleted, and `clip.split` moves the later transition to the new clip. `fade-black` and `fade-white` only tint the box the clip sits in, so the whole frame darkens only when the clip fills the frame. Text clips are not tinted but fade by the same amount. For sound, in every kind the earlier clip gets quieter and the later one louder.
7. **When keyframes are split.** `clip.split` and `clip.trim` keep the keyframes that set the values of the remaining part, plus one keyframe just before and one just after. So cutting a range that has an ease does not change the motion at all. At first a linear keyframe was added at the boundary, but a test caught that cutting an ease-in range changed the scale, and this was fixed. In return, a keyframe can have a time before or after the clip.
8. **Effect strength.** The range differs by kind: `brightness`, `contrast` and `saturation` are -1 to 1 (0 is unchanged), `blur` is 0 to 200 in pixels of the output frame, `mosaic` is a cell size of 2 to 200, and `grayscale` is 0 to 1. An effect's `amount` keyframes use the same range. In the SVG picture, mosaic is drawn as hatching instead, and the text says so.
9. **Fingerprint of one moment.** It is computed from the frame at that moment, not from the whole edit (`vcSceneDigest`). Edits that have nothing to do with that moment do not make still frames of the finished video out of date.
10. **Still frames.** Automatic capture stops at 340, and the remaining 60 are for requests and selections (400 in total). Up to 8 are captured at a time and uploaded in one request. The logic also rejects the same original frame twice. Still frames uploaded by the person's screen are the person's changes, so the AI finds them in `read_content` only after merging with an empty operation. The aiGuide and the rejection text when a frame is not found say so.
11. **Probing an original.** When the screen first opens an original, it finds the length and size from `<video>`, the fps from the median of the time between frames in `requestVideoFrameCallback` while briefly playing with sound off, and the sound from the audio track of `captureStream` (or `webkitAudioDecodedByteCount` if there is none). If the fps is within 0.5% of a common fps (such as 23.976, 25, 29.97, 30), it is snapped to that value. At first it picked the first value within 1%, and this was fixed after seeing 30 fps recorded as 29.97 in a real browser.
12. **Dotted borders for what the AI changed.** The screen remembers the records that appear in `othersPending` of a read response, and clears one when the person clicks it. This is because when the screen uploads a still frame, the AI's changes are accepted with it and `othersPending` becomes empty (the request in section 12).
13. **Audio waveform.** Everything that is heard is summed and drawn in one "audio" row under the timeline. Originals over 200MB are not drawn, because they would have to be decoded whole. An audio range is picked by dragging on this row.
14. **Pointing.** An area is `{ at, shape }`, and the shape is `rect`, `point` or `path` (pixels of the output frame). Drawn while a range is picked, it is the area during that range, and two or more drawn at different times are motion. Picking a range moves the playback position to the start of the range. Clicking the preview with no tool picks the topmost clip under the pointer. The still frame for sending is uploaded with `frame.add` (why `selection`, with the area drawn in), and its id goes into `frames` of the selection.
15. **View conditions.** There are five, `{ at }`, `{ from, to }`, `{ clip }`, `{ source }` and `{ frame }`, and mixing two is rejected. The default of `read_image` is the storyboard, `{ clip }` and `{ source }` give a collection of still frames, and `{ frame }` gives that one frame. Output is svg only.
16. **Limits.** 200 originals, 32 tracks, 2000 clips, 10000 keyframes, 2000 effects, 2000 transitions, 500 marks, 400 still frames (340 automatic), 100 frame requests, 500 lines per `captions.add`, 500 clips removed or moved by one operation, 80 characters for a name, 2000 characters for the text of a text clip, 500 characters for a note, 6 hours of finished video, 24 hours of original. With 2000 clips and 6000 keyframes, `project` in the isolated runner took about 0.4 seconds, and `readContent` (range) and `describeSelection` took about 0.2 seconds (`logic.test.ts`).
17. **Starting state.** `initialize` makes the output settings (1280x720, 30 fps, black background) and a video track "Video 1".
18. **Not checked.** The following were not actually seen: memory use and stutter with large originals such as 1GB, smooth playback with many clips, playback of transitions that use the same original at once (several `<video>` elements are kept per original), the loudness of the sound as actually heard, browsers other than Chrome and Edge, and how the screen looks to a person (including the dark theme).
