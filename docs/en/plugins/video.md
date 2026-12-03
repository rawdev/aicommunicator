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
- In the first version, the finished mp4 made by the screen is uploaded with `addFile`, so it becomes a file of the work (AIC decides by size where it keeps it, item 30). Saving it as an output needs a core change so that `saveOutput` accepts a file made by the screen, and that is requested later (as recommended, section 12).

## 2. What it shows and what it shares

The plugin only shows things and shares what is picked. The AI makes the edits. The person's buttons are only: add an original, play, point, send, leave a mark, and make the finished file and save it into the work folder. There are no tools for dragging clips to cut them or typing text.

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
- AI: reads the edit text, writes a file made with ffmpeg inside the work folder (`add_file` takes a video only from inside the work folder), adds it with `add_file`, then `render.set { by: "ai" }`.
- Limits: 1GB result (the file limit), tested in Chrome and Edge.

## 11. What the first version does not include

Color correction curves, chroma key, area tracking that follows a shape as it moves, speech recognition captions, audio effects (echo, pitch change) and screen recording. For the AI to write captions, the person gives a script or the AI transcribes it separately.

## 12. What to request from the core

- For `saveOutput` to accept a Blob so that a result file (mp4) made by the screen is saved as an output. The first version adds it as a file of the work with `addFile`.
- (Added during the stage 1 implementation) A mark that takes operations the screen sends on its own out of the person's undo order and out of merging. Now `frame.add` and `want.fill`, which upload still frames, are the person's operations. So when the person presses Ctrl+Z, the still frame just captured is undone first, and that operation also accepts the AI's changes that have not been checked yet. The screen gets by for now by keeping its own memory, inside the screen, of the dotted borders for what the AI changed (section 13 item 12).

## 13. Implementation record

Stage 1 (editing and pointing, the canvas preview, still frames for the AI) was implemented on 2026-12-03. The finished mp4 of section 10 and the `render.*` operations were not included. Stage 2 (the finished mp4) was implemented the same day; its record starts at item 19.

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

Stage 2 (the finished mp4):

19. **Two more operations (35 in all).** `render.set` and `render.clear`. There is only one finished-file record (`rd1`). `render.set` changes it if it exists, and the previous file stays with the work. It takes `file`, `by`, `digest`, `width`, `height`, `fps`, `duration` and `audio`. `audio` (`aac`, `opus`, `none`, or `null` when unknown) was not in section 4.11; it was added so the person and the AI still learn how the file was made after the work is opened again. The file must be a work file of type `video/mp4`; a file used as an original and a file whose original is not on this computer are rejected. `by: "screen"` must send the digest and every value. `by: "ai"` takes no digest: the logic records the digest of the edit at that moment (the AI cannot compute it). If the AI leaves out the size, fps or length, the output settings and the timeline length are recorded. An empty timeline is rejected.
20. **Digest of the finished file.** `vcRenderDigest(cp)` is in compose.js, so the logic and the screen compute it from the same text. It covers the output settings, each original's file and probed values, the order, hidden and sound state of tracks, clips, keyframes, effects and transitions. Names of originals and tracks, marks, still frames and frame requests are not included. Fields are written in a fixed order so the digest is the same even when object keys come in another order. The first version sorted the keys of every object, and with 2000 clips and 6000 keyframes `project` in the isolated runner went from 0.43 to 0.97 seconds. Writing the values in order without field names (fields inside objects through the field list of JSON.stringify) and doing less work per character in the FNV loop brought it to 0.57 seconds (`vcHash` returns the same values as before). The digest is still only computed when a finished-file record exists. The json the screen receives gained `render`, `renderDigest` and the work name `name`.
21. **Text the AI reads.** The second line of the `project` text is the finished mp4. Without one, it gives the two ways to get it. With one, it gives the file, size, fps, length, sound, who made it and how, and whether it matches the current edit (UP TO DATE, OUT OF DATE). A file made by the screen is described as drawn with the same computation as the preview; a file made by the AI is described as matching the preview only as far as the AI reproduced the edit. The aiGuide gives the two ways: ask the person to press [Make MP4] (preferred), or, for an AI with a shell and ffmpeg, build the file from the edit text, write it inside the work folder, send `add_file` and `render.set { by: "ai" }`, and tell the person the file is ready and can be saved with the download icon (with the `full_path` when the `add_file` answer has one).
22. **We wrote our own mp4 reader and writer.** Section 10 planned to put an mp4 library into the screen file. To avoid new dependencies, a small one was written in `src/mp4.js`. Reading an original uses Blob.slice for the top-level box headers, the moov box and the samples being decoded, so even a large original is never loaded into memory whole. build.mjs puts the text between `mp4:begin` and `mp4:end` into the screen file, as with compose.js, and `mp4.test.ts` checks that the two are the same. It reads mvhd, tkhd, mdhd, hdlr, stsd (avc1, avc3, hvc1, hev1, mp4a with esds, Opus with dOps, and mov sound descriptions of version 1 and 2), stts, ctts, stss, stsz, stz2, stsc, stco, co64 and the edit list (only leading empty edits and the first edit of elst). Fragmented mp4 is not read. It writes H.264 with AAC or Opus as one unfragmented file, with moov before mdat and video and sound interleaved every second. Sample bytes are packed into a Blob every 8MB, so no single large ArrayBuffer is made. Frames whose decode order differs from their display order (B frames) are not accepted; WebCodecs encoders do not make them. If the encoder gives Annex B (start codes), the samples are converted to length-prefixed form and an avcC is built. At first every sample was checked for Annex B, but a NAL of length 256 to 511 starts with the bytes 00 00 01 in its length field and was taken for a start code, and ffmpeg reported errors decoding the remuxed file. Now the sample must also not fit the length-prefixed form exactly, and the decision is made once, on the first frame.
23. **How the video is made.** Frame k is composed with `composeAt` at its start time `vcFrameTime(k, fps)`, drawn with the same `drawFrame` as the preview on a canvas that is not on the page, and given to VideoEncoder as a `VideoFrame`. The number of frames is the timeline length times fps, rounded up. H.264 uses the first of High, Main and Baseline that the browser can encode, with a level that fits the size and fps (1280x720 at 30 fps is High 3.1). The bitrate is 0.12 bits per pixel per frame (3.3Mbps for 1280x720 at 30 fps), with a key frame every 2 seconds. When more than 4 frames are waiting in the encoder, it waits.
24. **How originals are decoded.** Each clip has its own VideoDecoder (two clips of the same original overlapping in a transition are decoded separately). The sample shown at a time in the original is the last sample whose display time is at or before that time. A clip that moves forward (including speed and freeze) is decoded continuously; going back, or past a key frame not yet fed, restarts from the key frame before the wanted sample. A reversed clip decodes from the key frame to the wanted frame, keeps only the last 12 frames as ImageBitmaps and serves them backwards, then decodes the part before them. So reversing an original with long gaps between key frames decodes the same frames several times and is slow. Decoded frames are closed right away. Only mp4 and mov videos are read (with a webm original, making the MP4 stops and names the file and the reason).
25. **Matching the preview's colors.** Measured in Edge: for an original without a color description, `<video>` drew 320x240 with BT.601 and 1280x720 with BT.709, while frames from VideoDecoder were drawn with BT.709 at any size. Left as is, saturated colors differed from the preview by 20 to 30 levels (average color of each cell of an 8x4 grid). So when the original states no matrix (the colr box of the mp4 and the VUI of the H.264 SPS are read), one key frame near the middle is drawn small through `<video>` and through VideoDecoder with each matrix, and the closer matrix is given as `colorSpace` in the decoder config. If they cannot be compared, the size decides (BT.709 when the width is 1280 or more or the height 720 or more). After this fix the cell differences were 1.2 to 3.2 levels. The made file carries the color the encoder reported (BT.709, full range, sRGB) in a colr box.
26. **Sound.** Sound is mixed at 48kHz in two channels. Every 10ms, `audioAt` gives each clip's volume at the start and end, and the volume in between is interpolated; the time in the original is computed per sample as `in + (t - start) x speed`, interpolating between two samples. Speed also changes the pitch (nothing keeps the pitch). The sum is clipped to -1 to 1. A sound track in mp4 is decoded continuously with AudioDecoder, and what is more than 2 seconds old is dropped. Sound files that are not mp4 (mp3, wav, ogg), and formats this browser cannot decode in parts, are decoded whole with decodeAudioData up to 150MB; above that, making stops and names the file and the reason. The encoder is AAC (`mp4a.40.2`, 160kbps) when available, otherwise Opus (128kbps). With no clip that can be heard there is no sound track. If neither can be encoded, the file is made without sound and the screen says so.
27. **Screen.** The top row has a film icon [Make MP4], a download icon, and a short text saying whether the file matches the current edit (who made it and how is in its title). [Make MP4] shows only on a screen that can edit; without WebCodecs or an H.264 encoder, "MP4 cannot be made in this browser" shows instead. Pressing it shows a progress bar under the icons (percent, frames, time left) with [Cancel]. Meanwhile adding originals, marks, sending, undo and capturing still frames are blocked on this screen; the preview and playback keep working. When done, the file is added with `addFile` under the work name as a file of the work, `render.set` is sent, and [Download] appears. The file is made from the edit as it was when the button was pressed; if the AI changes the edit meanwhile, the file is reported as not matching the current edit. If the result is about to exceed the limit for one file (maxBytes), making stops with a message.
28. **Measured values.** With a real core and Edge 158 (headless, no GPU), 75 frames of a 2.5-second 1280x720 30 fps edit (a clip at double speed, a reversed gray clip, text, a transition, sound) were made in about 0.75 seconds. One 60-second 1280x720 30 fps original was made into 1800 frames in 9 seconds (200 frames per second, 0.15 times the video length); the file was 24.8MB, the JS heap peaked at 23MB, and the sum of the check browser's process memory went from 1300MB to 1318MB. At frames 15, 30 and 60, the average colors of the 8x4 cells of the preview and of the file differed by at most 3.2 levels; when making was changed to be off by one frame, the difference went above 6 levels and the check caught it (`check/core.check.mjs`).
29. **Not checked.** Browsers other than Edge 158 (Chrome, Safari, Firefox), GPU encoders and decoders, memory and speed with large originals such as 1GB and finished videos longer than 10 minutes, HEVC originals, mov originals and Opus sound in originals, the speed of long reversed clips, the sound as a person actually hears it (including sound at a changed speed), encoders that give Annex B (checked only with fake samples in tests), colors of originals that have a color description, and which matrix `<video>` picks at sizes other than 320x240 and 1280x720. Also, WebCodecs works only on secure addresses (localhost, 127.0.0.1), so opening AIC from another computer through a LAN address hides [Make MP4].
30. **0.1.1: following the work folder redesign (2026-12-03).** The core now keeps files of 10MB or less in the DB and puts only larger files in the work folder (`docs/en/design/work-folder.md` section 2, items 12 to 18, and section 15). So the text the AI reads (aiGuide, operation summaries, answers) no longer says "kept in the work folder (aic-files/)" or "stays in the work folder"; it says the file stays with the work, and it does not tell the AI where AIC keeps a file (AIC decides that by size). An mp4 the AI makes with ffmpeg is still written inside the work folder, because `add_file` takes a video only from there. When done, the AI tells the person they can save it with the download icon, and gives the path only when the `add_file` answer has `full_path`. The screen was not changed: `readFile` gives the same Blob whether `location` is `db` or `folder`. The real-core check verifies that a finished mp4 of 10MB or less is in the DB and a larger one is a work-folder file.
31. **Clicking a source still frame moves to it (2026-12-03, commit 80f88e2).** In the "Frames for the AI" panel only frames of the finished video moved the playhead. Frames captured from a source (most automatic frames) did nothing, so it looked as if clicking worked only once (reported by rawdev). A source frame now goes to the timeline time of a clip that uses that source moment (speed, reverse and freeze included). When several clips use it, the one nearest the playhead wins; when none does, the screen says it is not on the timeline. The real-core check clicks two source frames in turn four times.
32. **0.1.2: saving goes to the work folder (2026-12-03).** rawdev decided that every work has a folder, so a download is not needed. From core f439925 the host's `downloadFile` writes into `aic-outputs/` of the work folder instead of a browser download (a big file already in the folder is not copied; its path is returned). So the download icon and [Download] of item 27 became the "Save the MP4 to the work folder" icon and [Save to folder], and when done the screen says "Saved ... to the work folder: <path>". When the person cancels the folder dialog (`cancelled`), the host has already told them, so the screen says nothing. On a core without work folders (`savedTo: "download"`) it still says it downloaded the file. The AI text of items 21 and 30 now says the person saves it into the work folder with the save icon, and tells the AI to write anything it makes itself (an mp4, a sound, a picture) inside the work folder first, never in a temp folder, and then add it with `add_file` (rawdev). The manifest also has `"workFolder": "required"` (rawdev chose "only plugins that need it", core 0591645). AIC checks that the work has a work folder before loading the video screen, shows its work folder dialog if not, and sets the default folder when the person closes it. A work the AI starts gets the default folder at once, so `describe_document` always has `work_folder.path`. The first step of the real-core check sees this dialog and presses [Use the default folder].
33. **A folder per screen (2026-12-03, core f27ff49).** rawdev chose one folder per screen holding all of that screen's files, named by ids like aic.video. Each screen gets `aic-screens/<plugin id>/<instance id>/` in the work folder (for example `aic-screens/aic.video/p5/`). Files over 10MB that the video screen adds (originals, the finished mp4) and what the person saves with [Save to folder] go there. Files of 10MB or less still live in the DB. `describe_document` gives each screen `screen_folder: { path, full_path }`, so the AI guide tells the AI to write what it makes for this screen inside `screen_folder.full_path` and add it with `add_file` (after `add_instance`, read `describe_document` again). This replaces "write inside the work folder" of item 32. The real-core check verifies that a big finished file, a saved file and the AI's ffmpeg file are in this screen's folder.
34. **0.1.3: Make MP4 stopped near the end (2026-12-03).** In a browser that decodes on the graphics card (Edge 158 with a window), [Make MP4] sometimes stopped at 96 to 98% (found by the aic-video session, 3 of 7 runs on a 1600x900 30 fps 82.6 s source). After feeding the last sample, the video reader waited on `await dec.flush()`, but the frames that come out are taken and closed by the caller of that wait, so nobody closed them while it waited. A hardware decoder can hand out only a fixed number of frames, so the flush never finished. Now the reader only starts the flush and sets `flushed` when it finishes, and keeps taking and closing frames meanwhile (a flush ended by `reset` in `seek` is not an error). The sound reader works the same way now. The readers also listen to [Stop] while they wait, and end with an error saying the browser stopped decoding that source near a given second when the decoder gives nothing for 20 seconds (`MAKE_STALL_MS`). The real-core check uses headless Edge with a software decoder and never meets this, so it was checked with `tools/make-check.mjs --headed` of aic-video.
