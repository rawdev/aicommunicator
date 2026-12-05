# Sound Effects manual

This is the detailed manual that people and the AI read together. You open it from the plugin window of the AIC screen with [Manual], and the AI reads it with `read_plugin_manual`.

## What this screen does

It makes short sound effects for games and apps: a jump, a coin, a hit, a laser, an explosion, a menu click. You and the AI work on a list of sounds. You play them on the screen, point at what sounds wrong, and the AI changes the settings. When a sound is right, you save it as a WAV file.

A sound here is not a recording. It is a small set of settings that the screen turns into sound every time you play it. So the AI can change exactly one thing ("make the fall slower", "less hiss at the end") without starting over, and the same settings always give the same sound.

## How a sound is built

- **Sound**: one effect in the list, with a name. Ids look like `sd1`. A sound has an overall volume (`gain`, 0 to 2, 0.8 if not given) and optionally an echo.
- **Layer**: one voice inside a sound. Ids look like `ly1`. All layers of a sound play together and add up. A layer has:

  | Setting | Meaning |
  | --- | --- |
  | `wave` | `sine` (pure, soft), `square` (hollow, retro), `saw` (bright, buzzy), `triangle` (soft, round), `noise` (hiss and crunch), `harmonics` (any tone you build from overtones) |
  | `start`, `length` | When the layer starts, in seconds from the start of the sound, and how long it plays. A layer ends by 10 seconds |
  | `pitch` | A curve of how high the layer is over time, in Hz. For `noise` it is the noise rate: high is hiss, low is a rough rumble |
  | `volume` | A curve of how loud the layer is over time, 0 to 4 |
  | `duty` | Square only: the part of each cycle that is up, 0.05 to 0.95. 0.5 is the plain square; 0.25 and 0.125 sound thinner and brighter |
  | `harmonics` | Harmonics only: the strength of the base tone, then of 2 times, 3 times its pitch, and so on (up to 32 numbers from 0 to 1) |
  | `vibrato` | A wobble of the pitch: `rate` (wobbles per second, 0 to 50) and `depth` (semitones, 0 to 24) |
  | `filter` | `lowpass` (keeps the low part, cuts the bright part), `highpass` (the opposite) or `bandpass` (keeps a band). The `cutoff` is a curve in Hz like pitch, and `q` (0.1 to 20, 0.707 if not given) makes the edge ring |
  | `seed` | Noise only: picks the noise pattern. The same seed always gives the same noise |
  | `mute` | A muted layer is silent and does not count in the length |

- **Curve**: a list of points `[t, value]` or `[t, value, shape]`. `t` is seconds **from the start of the layer**, not of the sound. Before the first point the value is the first value, and after the last point the last value. An empty pitch curve is 440 Hz, an empty volume curve is 1. A curve has at most 256 points. The shape on a point says how the value moves from that point to the next:

  | Shape | Meaning |
  | --- | --- |
  | `linear` | Steady (the default; not written in the text) |
  | `exp` | A natural fade, fast at first and then slower. Use it for volume |
  | `smooth` | Slow at both ends |
  | `hold` | Stays, then jumps at the next point. Use it for 8-bit arpeggios |

  Pitch and cutoff always move evenly in musical pitch: going from 220 Hz to 880 Hz takes the same time for each of the two octaves.
- **Echo**: repeats of the whole sound. `delay` is the time between repeats (0.01 to 1 second), `feedback` how much of each repeat comes back (0 to 0.95), `mix` how loud the repeats are (0 to 1). The repeats add up to 3 seconds to the length.
- **Mark**: a name for one moment or a time range of a sound, like "landing" or "rumble". Ids look like `mk1`. Times are seconds from the start of the sound. With names, you and the AI can talk about the same place in later conversations.
- **Length**: a sound lasts until its last unmuted layer ends, plus the echo tail. It is at most 10 seconds.
- **Clipping**: a WAV file holds values from -1 to 1. If the layers add up to more than 1, the WAV cuts the top off and it sounds harsh. The screen and the AI both show where this happens.

## The screen

- **Top bar**: [Play (Space)] and [Stop], [Go to start], [Selected layers only] (play only the layers you selected), [Save WAV], the [Save] menu (waveform as SVG or PNG, the HTML page) and [How to use].
- **Sound list** on the left: the name, the length and a dot for the WAV state of each sound. Click a sound to open it. [+] adds an empty sound. The list can be folded to give the waveform more room.
- **Waveform**: the open sound, wide. Light blue is the peak and dark blue the average level; the parts above 1 are red. A ruler shows the time, the play position moves while it plays, and marks are shown as named bands or lines. Click to move the play position, drag to select a time range.
- **Layer bars**: one bar per layer under the waveform, placed at its start and as long as its length. Drag a bar to move its start and drag its right edge to change its length. Click a bar to select the layer and show its pitch and volume curves (and the cutoff curve if it has a filter). Drag a point to change it, double-click a curve to add a point, press Delete to remove the selected points. The other settings of a layer are in its folded settings box.
- **Send box**: as soon as you select something (a sound, layers, a time range, points, a mark), a small box appears at the top. Write what you want and press Enter or [Send to AI]. If you only select and then talk in the chat, the AI reads what you selected too.
- **Language**: the screen text follows the language of the AIC screen (English or Korean). The names in this manual are the English ones. What the screen sends to the AI stays in English.

## What you and the AI can do

| Task | What you do | What the AI does |
| --- | --- | --- |
| Make a sound | Tell the AI what it is for, or press [+] and build it by hand | `sound.add` with its `layers` in one step |
| Start from examples | Ask for the retro sounds | `sample.add { "sample": "retro" }` adds Jump, Coin, Hit, Laser and Explosion |
| Rename, change the volume, add an echo | The sound settings box | `sound.set` (`echo: null` removes the echo) |
| Try a variation | [Copy sound] | `sound.copy` copies the layers and marks right after the original |
| Reorder or delete sounds | The sound list | `sound.move`, `sound.remove` (it removes the layers and marks too) |
| Add or change a layer | [Add layer], drag the bar, the layer settings box | `layer.add`, `layer.set` (only the fields given change) |
| Change a curve | Drag, add or delete points | `curve.set` replaces one whole curve |
| Silence a layer for a while | [Mute this layer] | `layer.set { "mute": true }` |
| Name a time | Select a range and [Add mark], or name it | `mark.add`, `mark.set`, `mark.remove` |
| Listen | [Play (Space)], with a selected range or [Selected layers only] | The AI cannot hear; it asks you |
| Save a WAV | [Save WAV] | The AI cannot make it; it sees whether the WAV is up to date |

An example of what the AI sends to make a jump sound:

```json
[
  { "op": "sound.add", "as": "$jump", "input": { "name": "Jump", "layers": [
    { "name": "tone", "wave": "square", "length": 0.25,
      "pitch": [[0, 180], [0.2, 640]],
      "volume": [[0, 0], [0.005, 0.45], [0.05, 0.45, "exp"], [0.25, 0]] }
  ] } },
  { "op": "mark.add", "input": { "sound": "$jump", "name": "rise", "from": 0, "to": 0.2 } }
]
```

## Sound design tips

- **Start fast.** Let the volume rise from 0 to its level within 0.002 to 0.01 seconds. Starting at full volume gives a click; a slow rise sounds soft and late.
- **Fade with `exp`.** Put `exp` on the point where the fade starts (not on the last point). A straight fade sounds like it stops suddenly.
- **Pitch slides tell the story.** Rising feels like a jump, a power-up or success. Falling feels like a laser, a hit, a fall or failure.
- **Arpeggios for pickups.** Coins and items are two or three short notes joined with `hold`, often a fourth or fifth apart (B5 then E6).
- **Noise for impacts.** Hits and explosions are `noise` through a `lowpass` filter whose cutoff falls, so the sound gets darker as it fades. Add a low `triangle` or `sine` that falls in pitch for weight.
- **Square for retro.** Short square waves sound like old game consoles; `duty` 0.25 or 0.125 is thinner and brighter.
- **Leave room.** Layers add up. Keep each layer around 0.3 to 0.5 volume when several play at once, and `gain` at 0.8 or less, so the sum stays under 1.

## What the AI reads

The AI cannot hear the sounds, so it gets three things:

1. **Text** (`read_concept`): every sound with its length, gain, echo and WAV state, every layer with its wave, start, length and curves, and the marks. Pitch is written in Hz with the nearest note, like `440 Hz (A4)` or `180 Hz (F#3 -47 cents)`. A scope reads only one sound, layer or mark (`sd1`, `ly2`, `mk1`). When the layers can add up to more than 1, the text warns that the sound may clip.
2. **Pictures** (`read_image` with a view, and `read_content`): the waveform on top, a bar per layer with its pitch curve (a dark line from low to high within that layer) and its volume (shaded), and the time axis. The views are `{ "sound": "sd1" }`, `{ "sound": "sd1", "layer": "ly2" }` (that layer alone, even if it is muted), `{ "sound": "sd1", "from": 0.1, "to": 0.3 }` and `{ "sound": "sd1", "mark": "mk1" }` (a moment mark shows 0.05 seconds on each side). Without a view, the picture shows all sounds one under another.
3. **What you selected** (`read_selection`): the sound, the layers, the time range with each layer's pitch and volume at its start and end, the curve points, the mark, the play position you were at, and whether it was playing.

`read_content` also measures the peak of each sound and says whether it clips. The AI reads text first, and pictures only when it needs to see the shape: where the loudness goes, where layers overlap, where it clips. It does not read a picture after every change.

**About the pictures and peaks.** The AI's pictures and peaks are computed inside AIC with a time limit, so long or heavy sounds are computed with fewer samples per second (at least 8,000; the WAV uses 44,100). The shape of the loudness is right, but fine high details can differ a little, and the measured peak can be a little off. A sound that is still too heavy shows a note instead of a picture; the AI then looks at it alone or one layer at a time. The text is always exact.

## WAV files

- Press [Save WAV] on the screen. The screen makes the WAV (16-bit, 44,100 samples per second, one channel) from the same computation it plays, so the file is exactly what you heard. It is kept as a file of the work, not as text in the settings.
- The screen then links the file to the sound. The list and the AI show the WAV state: none, up to date, or out of date. "Out of date" means the sound changed after the WAV was made: press [Save WAV] again. Renaming a sound does not make its WAV out of date; changing anything you can hear does.
- The AI cannot make a WAV. It asks you to press [Save WAV] when a sound is done.
- On a recent AIC, [Save WAV] also downloads the WAV to your computer, named after the sound. If the WAV is already up to date, pressing [Save WAV] downloads it again without making a new one. On an older AIC the WAV is only kept with the work.

## Other saved files

- **SVG and PNG**: pictures of the waveforms and layers, the same pictures the AI sees.
- **HTML**: one page with a [Play] button for each sound. The page makes the sounds itself with the same computation as the screen, so it plays exactly what you heard. It holds no audio files. It opens by itself in a browser, from a disk, an e-mail attachment or without the internet. The browser runs only the page's own player (the page allows no other script) and loads nothing from outside.

## Working together

1. You say what sounds you need and for what (a platform game, a menu, a notification).
2. The AI makes each sound with `sound.add` and its layers, names key moments with marks, and asks you to play them.
3. You play a sound and say what is wrong. Select the part you mean (a time range, a layer, a curve point) and send it with a few words.
4. The AI reads your selection and changes only that part, then asks you to listen again. It changes one thing at a time.
5. To compare ideas, the AI copies a sound with `sound.copy` and changes the copy.
6. When a sound is right, press [Save WAV].

## Things the AI asks you first

- What the sound is for and how it should feel (short and snappy, big and heavy, cute, harsh).
- Whether to start from the built-in retro sounds or from nothing.
- Before deleting sounds or layers.
- How it sounded, after every change, since it cannot hear.

## Common problems

- **The fade does not sound natural.** The `exp` is probably on the last point, where it does nothing. Put it on the point where the fade starts.
- **A change in the middle of a layer goes to the wrong time.** Curve times count from the start of the layer. A point at 0.1s in a layer that starts at 0.2s plays at 0.3s of the sound.
- **It sounds harsh or distorted.** The layers add up to more than 1 and the WAV cuts the top off. Lower `gain` or the layer volumes; the red parts of the waveform show where.
- **There is a click at the start.** The volume starts too high. Start the volume curve at 0 and rise within a few milliseconds.
- **The noise sounds too thin or too rough.** For noise, the pitch curve is the noise rate. Raise it for hiss, lower it for rumble, and use a `lowpass` filter to make it darker.
- **`curve.set` with `cutoff` is rejected.** The layer has no filter. Add one first with `layer.set` and a `filter`.
- **The WAV is out of date.** The sound changed after it was saved. Press [Save WAV] again.
- **The AI does not know your change.** What you change on the screen is merged when the AI sends its next operation. What you selected is read right away.
- **A limit is reached.** A screen holds at most 64 sounds, 32 layers per sound, 256 layers and 20,000 curve points in all. A few points with shapes (`exp`, `smooth`, `hold`) usually do the work of many.

## Not yet available

- Opening and editing recorded audio files.
- Stereo (left and right), sequences of several sounds joined together, live recording.
- Saving as MP3 or OGG.
- Voices.
- Making a WAV without the screen open.
