# Video manual

This is the detailed manual that people and the AI read together. You open it from the plugin window of the AIC screen with [Manual], and the AI reads it with `read_plugin_manual`.

## What this screen does

You edit videos (mp4, webm, mov) together with the AI. You add your videos, watch the edit on a large preview, and point at what you mean. The AI does the editing: it cuts and arranges clips on several tracks, moves and zooms with keyframes, adds effects, transitions, titles and captions.

Your video files are never changed. The edit is kept as small records (which part of which file goes where, and how it looks), and the screen draws every frame of the preview from them. So you can undo, change your mind and try again without losing anything.

When the edit is right, press Make MP4 and your screen makes the finished mp4 file from it. The file looks like the preview, because every frame is drawn with the same computation. It is kept with the work, and you download it with one click.

## How an edit is built

- **Output** (`project`): the size of the finished video (1280x720 if not given, even numbers from 16 to 3840), frames per second (30 if not given, 1 to 60) and the background color.
- **Source** (`src1`, `src2` ...): a video, picture or sound file of the work. The screen reads the length, size, frames per second and whether it has sound when it first opens a video.
- **Track** (`tk1` ...): a row of the timeline. Video tracks hold video and picture clips, text tracks hold text clips and captions, audio tracks hold sound. Upper tracks are drawn over lower ones.
- **Clip** (`cl1` ...): a part of a source placed on the timeline. `in` and `out` are source seconds, `start` is the timeline second where it begins, and its length on the timeline is `(out - in) / speed`. A clip can play faster or slower (`speed` 0.1 to 10), backwards (`reverse`), or hold one frame (`freeze`). It has a place in the frame (`x`, `y` are the center in output pixels; empty means the middle), `scale` (1 fits the picture in the frame), `rotate`, `opacity`, `crop` (source pixels cut from each side), `fit` (`contain`, `cover` or `none`), `volume`, `muted`, and `fadeIn` and `fadeOut` seconds.
- **Text clip**: a clip without a source, with words and a style: font, size, weight, italic, color, outline, shadow, a band behind each line, alignment and the width where lines wrap.
- **Keyframe** (`ky1` ...): the value of one property of a clip (`x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `volume`) or of an effect (`amount`, `region`) at one moment of the clip. Between keyframes the value moves with the ease of the earlier keyframe: `linear`, `ease-in`, `ease-out`, `ease-in-out` or `hold` (stays, then jumps). Before the first keyframe and after the last, the value stays. This is the same rule as in the Animation plugin.
- **Effect** (`fx1` ...): `brightness`, `contrast`, `saturation`, `blur`, `mosaic` or `grayscale` on a whole clip, or only inside a region (a rectangle or ellipse in output pixels). A region can move with keyframes, for example to keep a face hidden.
- **Transition** (`tr1` ...): `crossfade`, `fade-black`, `fade-white`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe-left` or `wipe-right` on the cut between two clips that touch on one track. Half of its length is before the cut and half after, so both clips use a little more of their source. If a source has nothing more there, its end frame holds, and the AI is told so.
- **Mark** (`mk1` ...): a name for a moment or a range of the timeline. You and the AI both add them.
- **Frame** (`fr1` ...): a still picture that your screen captured for the AI, from a source or from the finished timeline.
- **Frame request** (`wt1` ...): a frame the AI asked to see. Your screen captures it while the work is open.
- **Finished mp4** (`rd1`, one): the finished video file of the edit, who made it (your screen or the AI), its size, frame rate, length and sound, and a fingerprint of the edit it was made from, so you and the AI can tell whether it still matches the edit.

Times are seconds, rounded to one millisecond. The AI also sees a timecode like `00:01:02.15`, where the last two digits are the frame inside that second, and the frame number from the start.

## The screen

- **Top row of icons**: Sources, Add (a video, picture or sound), Play, Previous frame, Next frame, the play position, the Box, Point and Line tools for pointing at the picture, Mark, Make MP4 (the film), Save the MP4 to the work folder, a short note on whether the MP4 matches the edit, Zoom the timeline out and in, Values, Frames and How to use. Their names show when you hold the mouse over them.
- **The box to tell the AI**: as soon as you select something, a small box with [Send to AI] appears under the icons.
- **Preview**: the edit drawn frame by frame. While playing, the screen follows the clock; when paused or stepping, it shows the exact frame.
- **Timeline**: a ruler with marks at the top, a row per track with clip strips, keyframe diamonds, an `fx` badge on clips with effects and striped boxes for transitions, and the Sound row, which shows everything you hear added together.
- **Folded panels** (opened with icons): the sources and their state, the values of what you selected and the marks, and the frames captured for the AI.
- Things the AI changed carry a dashed outline until you click them.

## Pointing at things

You point; the AI edits. Point as exactly as you like:

| What | How |
| --- | --- |
| One frame | Click the ruler, then step with `,` and `.` (or the arrow keys; Shift moves one second). Home and End go to the start and the end |
| A time range | Drag on the ruler. It snaps to whole frames |
| A region of the picture | Pause, pick the Box, Point or Line tool and draw on the preview |
| A region during a range | Select a range first, then draw. The region applies to the whole range |
| A motion | Draw the region at one moment, move to another moment and draw it again. Two or more moments make a motion |
| Part of the sound | Drag on the Sound row |
| Clips, tracks, keyframes, effects, transitions, marks | Click them. Hold Ctrl (Cmd on a Mac) to select several. Clicking a clip on the preview selects it too |

Then type a few words in the box and press Enter or [Send to AI]. Your screen then composites the moment you saw (for a range: its first, middle and last frame), draws your region on it in red, and sends those pictures with your selection, so the AI sees what you saw. Selecting without sending also lets the AI know what you picked when you talk in the chat. Esc clears the selection.

## What you and the AI can do

| You on the screen | The AI |
| --- | --- |
| Add videos with the + button or by dropping them on the preview (`source.add`) | Add a picture, or a file it wrote inside this screen's folder (`screen_folder.full_path`), with `add_file`, then `source.add` |
| The screen reads a new video's length and size (`source.probe`) | Rename or remove sources (`source.rename`, `source.remove`) |
| | Change the output size, frame rate and background (`project.set`) |
| | Add, change, reorder and remove tracks (`track.add`, `track.update`, `track.move`, `track.remove`) |
| | Place, change, move, split, trim and remove clips (`clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`). Moving and removing can push or pull the later clips (`ripple`) |
| | Add titles (`text.add`) and many captions at once (`captions.add`) |
| | Set keyframes, several properties of one moment at once (`key.set`), change and remove them (`key.update`, `key.remove`) |
| | Add, change and remove effects (`effect.add`, `effect.update`, `effect.remove`) |
| | Put and remove transitions (`transition.set`, `transition.remove`) |
| Add a mark at the play position or the selected range, rename or remove marks in the Values panel (`mark.add`, `mark.update`, `mark.remove`) | The same |
| The screen captures frames on its own (`frame.add`) and fills the AI's requests (`want.fill`) | Ask for frames (`want.add`, `want.remove`) and remove frames it no longer needs (`frame.remove`) |
| Make the finished mp4 with the film icon; the screen records it (`render.set`). Save it into the work folder with the save icon | With a shell and ffmpeg, make an mp4 itself, add it with `add_file` and record it (`render.set` with `by: "ai"`), or clear the record (`render.clear`) |
| Undo and redo with Ctrl+Z and Ctrl+Y (or Ctrl+Shift+Z) | |

There is no tool for dragging clips or typing text on the screen. Say what you want and the AI does it.

## Frames for the AI

The AI cannot watch video, so the screen you edit on captures still pictures and keeps them as files of the work:

- For each clip: its first, middle and last frame, and for each video one frame every 10 seconds. These are small (320 pixels on the long side).
- Frames the AI asks for, and the frames sent with your selection, are larger (640 pixels). A frame of the finished timeline is composited exactly as the preview draws it.
- A work keeps up to 400 frames. Automatic capture stops at 340 so that requests and selections always have room. The AI can remove frames it does not need.
- Source frames stay valid when the edit changes. A timeline frame remembers the moment it showed; the AI is told when the edit at that moment has changed since.
- Only the screen where you can edit captures frames. A view-only screen shows everything but captures nothing.

Each capture is one of your changes, so Ctrl+Z right after a capture can undo it. Captures happen when nothing else is going on, and they come back on the next change.

## Making the finished mp4

1. Press **Make MP4** (the film icon). A bar under the icons shows how far it is: percent, frames done and the time left. **Cancel** stops it.
2. While it is being made you can still watch and point, but adding videos, marks, sending to the AI, undo and frame capture wait until it is done.
3. Your screen draws every frame with the same computation as the preview and encodes H.264 video. The sound is mixed at 48 kHz in stereo and encoded as AAC (as Opus if your browser cannot make AAC). If nothing in the edit can be heard, the file has no sound. A clip played faster or slower also sounds higher or lower.
4. When it is done, the file is kept with the work, named after the work. Press **Save to folder** (or the save icon) to write it into this screen's folder in the work folder (`aic-screens/aic.video/<screen id>/`). If the work has no folder yet, AIC asks you to choose one first.
5. The note in the top row says whether the mp4 matches the current edit. When you or the AI change the edit, it says the MP4 is out of date; press Make MP4 again.

The AI can also make the mp4 itself with ffmpeg if it has a shell. It adds the file to the work, records it, and tells you it is ready. You save it into the work folder with the save icon as well. Such a file matches the preview only as far as the AI copied the edit, so the button on your screen is the surer way.

Limits: one file can be up to the work's file limit (1 GB); if the mp4 would be larger, making stops and says so. Videos must be mp4 or mov (webm cannot be used for the finished file). Making needs WebCodecs: it works in current Edge and Chrome when AIC is opened at `localhost` or `127.0.0.1`. Where it is not available, the top row says "MP4 cannot be made in this browser" instead of showing the button.

## What the AI reads

- `read_concept`: the output settings, the finished mp4 and whether it matches the edit, every source, track, clip (with the source time it uses and whether frames of its in, middle and out are captured), keyframe, effect, transition (and whether a source runs out), mark, frame and request, with times as seconds, timecode and frame number. A source, track, clip or other id as scope reads only that.
- `read_selection`: what you pointed at: the moment and the source time under every clip, a range with its first, middle and last frame, regions in output pixels and in source pixels, a motion, a sound range, the records and the frames captured when you sent.
- `read_content` with a view: `{ "at": seconds }` one moment, `{ "from", "to" }` a range, `{ "clip" }`, `{ "source" }`, `{ "frame" }`. It returns text, captured frames and pictures composed from them, at most 8 pictures at once.
- `read_image`: a storyboard of the timeline by default, or the same views as pictures. A moment is composed from the nearest captured frames, and the picture says how far each frame is from the wanted time.

The person's frames reach the AI after it takes in the person's changes (an operation with no steps), as with any change on a shared screen.

## Working together

1. Add your videos. The screen reads them and starts capturing frames.
2. Tell the AI what you want in your own words ("keep only the parts where I talk", "a title at the start", "captions from this script").
3. The AI reads the frames it needs, asks for more with frame requests, and edits.
4. Watch the result. Point at what is wrong (a frame, a range, a region) and say why.
5. Repeat until it is right.

## Common problems

| What you see | What to do |
| --- | --- |
| A clip shows a gray box with a cross and "File missing" or "File changed outside AIC" | A large video kept in the work folder was moved, deleted or changed by another program. Use the bar at the top of the AIC screen to restore it or accept the change. The screen reads it again on the next change |
| The AI says it has no frame of a moment | Keep the work open on your screen; it fills frame requests while it is open |
| The AI cannot find a new frame | It must take in your changes first. It does that with an operation without steps |
| A transition makes the end of a clip stand still | The source has nothing more past the clip's end. Ask the AI to trim the clips to make room, or to shorten the transition |
| The Sound row is empty | The video has no sound, the track or clip is muted, or the file is larger than 200 MB (the screen does not draw the sound of very large files) |
| There is no Make MP4 button | This screen is view-only, or your browser cannot make video (the top row says so). Open AIC at `localhost` in current Edge or Chrome |
| Making the MP4 stops with a file name | That video file is missing, changed outside AIC, not mp4 or mov, or its sound cannot be read. The message names the file and the reason |
| The top row says the MP4 is out of date | The edit changed after the file was made. Press Make MP4 again |

## Not yet available

- Color curves, green screen (chroma key), tracking that follows a shape on its own, captions made from speech, sound effects such as echo or pitch change, and screen recording.
