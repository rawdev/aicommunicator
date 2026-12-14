# Sheet Music manual

You and the AI read this manual together. You open it with [Manual] in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

This is a personal plugin by rawdev. It is not one of the official AIC plugins.

## What this screen does

It shows music that you and the AI talk about. The AI writes the notes. You look at them, listen, click a note or a bar, and say what should change. The AI changes only those bars, and the rest stays as it was.

It is for drafts, not for finished scores. You do not need to read music to use it: you can listen, pick the place that sounds wrong, and say so in your own words.

Use it when:

- you want a melody, a piano piece or a song idea, and want to shape it step by step
- you have a piece in ABC text and want to see it, hear it and change it
- you need a draft to finish in a music or notation program

Something else fits better when:

- you want a finished recording with real instruments or a singer. The sound here is simple.
- you want exact page layout for printing. Save as MusicXML and go on in a notation program.
- you want to start from a recording or a photo of a score. This plugin reads only ABC text.

**The AI cannot hear the music.** It knows the notes, the rhythm and the harmony, but not how they sound. Your ears decide.

## What a piece is made of

| Thing | What it is | Id |
| --- | --- | --- |
| Piece | Title, composer, key, meter, tempo, and how the voices are grouped | shown by `read_concept` |
| Voice | One line of music with its own staff and clef, such as the right hand | `v1` |
| Bar | The notes of all voices between two bar lines, with lyrics and chord symbols | `b1` |
| Saved file | A file you saved from the screen, kept with the work | `ex1` |

You say the **number** of a bar, such as "bar 12". The number changes when bars are added before it. The **id** never changes, and the AI uses that one. You do not need to know it.

The music is stored as ABC, a way to write notes as plain text. You never have to write it yourself.

## The screen

- **Sentence box**: at the top. Without a pick it says how to pick. With a pick it shows what you picked. Write what should change there and press [Send].
- **Buttons** next to it:
  1. [Play], which becomes [Stop] while it plays. With a pick, it plays only what you picked.
  2. [Play from the picked bar to the end].
  3. The speed, from 50% to 150%. It changes only what you hear, not the tempo of the piece.
  4. [Voices you hear]. Turn a voice off to hear the others alone. It is there when the piece has two or more voices.
  5. [Smaller] and [Larger] for the size of the notes.
  6. [Save].
- **Music**: the large area. Bar numbers are above the first staff.
- **Link mark**: a small chain. The AI connected this bar, voice or piece to something on another screen of the same work, such as a scene of a story. Click it to read the text there.

While it plays, the notes you hear are colored and the screen follows them. After the AI changes bars, those bars are marked for about four seconds. When the AI wants to show you a place, it is marked too. Press Esc to clear that mark.

### Mouse and keyboard

| What you do | What happens |
| --- | --- |
| Click a note | Picks that note. In a chord, it picks the one tone you clicked |
| Click a lyric or a chord symbol | Picks it |
| Click an empty place in a bar | Picks the bar in that voice |
| Click a bar number | Picks the bar in all voices |
| Drag over notes | Picks all of them |
| Shift + click | Picks everything from the earlier pick to here |
| Ctrl + click (Cmd on a Mac) | Adds it to the pick, or takes it out |
| Space | Plays or stops |
| Enter in the sentence box | Sends |
| Esc | Closes a menu or the linked text, or clears the pick |
| Ctrl + Z, Ctrl + Y | Undo, redo |

On a touch screen, tap to pick. Dragging with a finger scrolls.

## What you do and what the AI does

On the screen you look, listen, pick, send and save. There are no tools to draw notes. The AI makes every change, so you always say it in words. The right side of this table is for the AI.

| You want to | You do | Operation of the AI |
| --- | --- | --- |
| Start a piece, or bring in ABC text | Say what you want, or paste the ABC in the chat | `score.load` |
| Change notes, lyrics, chord symbols, repeats, or the key or tempo from one bar on | Pick the place and say it | `bars.set` |
| Make the piece longer | Say where and what | `bars.add` |
| Remove bars | Pick them | `bars.remove` |
| Put bars somewhere else | Pick them and say where | `bars.move` |
| Repeat bars | Pick them | `bars.copy` |
| Move music higher or lower, for example for a singer | Say how much, or the highest note you can sing | `bars.transpose` |
| Change the title, key, meter, tempo or bars in a line | Say it | `score.set` |
| Add another instrument or hand | Say it | `voice.add` |
| Change the name, clef or MIDI instrument of a voice | Say it | `voice.set` |
| Remove a voice | Say it | `voice.remove` |
| Keep a list of saved files with the work | Nothing. The screen does it when you save | `output.add`, `output.remove` |

Ask the AI for `describe_document` with the name of an operation to see all its fields.

## Working together

1. **Say what it is for.** A mood and a use are enough: "calm piano, 16 bars, for the scene where the hero comes home". Add the length, the instruments, and how hard it may be to play, if you know them.
2. **Listen to all of it once.** Do not stop at the first wrong note. Is the mood right? If not, say so now, before you work on single bars.
3. **Pick and say.** Play a few bars, pick the place and say what bothers you.
4. **Listen again from the picked bar**, so that you hear how the change goes on.
5. **Save**, and go on in another program if you need more.

Good questions for the AI to ask before it writes:

- What is it for, and how should it feel?
- How long is it, in bars or in minutes?
- Which instruments, and who plays it? A beginner or someone with experience?
- Is there singing? Which is the highest and the lowest note that is comfortable?

## Picking and saying

You do not need music words. The AI gets the notes you picked, the other voices in that bar, the key and the chord symbols.

| Pick | Then say, for example |
| --- | --- |
| One note | "This sounds wrong here" |
| One tone of a chord | "Leave this one out" |
| Several notes | "Make this slower and softer" |
| A bar in the left hand | "This is too hard to play" |
| A bar number | "Build up more before this" |
| Several bars | "Repeat this, but end it differently" |
| A lyric | "Use a word with two syllables" |
| A chord symbol | "Something sadder here" |

After you press [Send], the box says "sent" with a number such as `sel2`. If your AI app does not answer by itself, tell it in the chat that you sent something. You can also send without words, and explain in the chat.

When the bar you picked changes, the pick of it is cleared. Pick again to go on.

## The sound

The screen calculates the sound itself. Every voice has the same simple sound, whatever instrument you chose. Nothing is loaded from the internet.

- **Chord symbols** such as Am above the staff are shown but not played. If you want to hear the harmony, ask the AI to write it as notes in a voice.
- **The instrument of a voice** is used only in the MIDI file. The program that opens the file plays it.
- **A long piece** can take a moment before it starts.
- **When the AI changes the music while it plays**, it stops.

## Files

Press [Save]. A message then says where the file is. The first time, AIC may ask which folder on your computer to use for this work. To save only a part, pick bars first and turn on [Only the picked bars] in the menu.

| File | What is in it | Good for |
| --- | --- | --- |
| MIDI | The notes, the tempo and the instruments, no sound | Music programs, to choose real instruments |
| MusicXML | The notes as a score | Notation programs, to finish and print it |
| WAV | The sound you hear here | Playing it for someone. All voices, at the tempo of the piece |
| ABC | The whole piece as text | Keeping it, or other programs that read ABC |
| SVG | A picture made of lines. You can make it larger without blur | Documents |
| PNG | A picture | Messages and slides |

The menu shows only what your version of AIC can save.

Programs read MIDI and MusicXML in slightly different ways. Look it over after you open it, above all repeats, lyrics and marks such as trills.

When you save a file with the same name and format again, the list kept with the piece points to the new file.

## ABC in short, for the AI

With the unit 1/4, a letter without a number is a quarter note.

| Write | For |
| --- | --- |
| `C D E F G A B` | The octave from middle C |
| `c d e`, `C,`, `c'` | One octave higher, one lower than C, one higher than c |
| `C2`, `C/`, `C3/2` | Twice as long, half as long, one and a half |
| `z2` | A rest |
| `^F`, `_B`, `=F` | Sharp, flat, natural |
| `[CEG]2` | A chord |
| `(3CDE` | A triplet |
| `(CDE)` | A slur |
| `C-C` | A tie. It can go over a bar line |
| `"Am"C` | A chord symbol above the note |
| `!p!C`, `!fermata!C`, `.C` | Soft, a hold, short |

The spaces between notes decide the beams: `CDEF` shares a beam with the unit 1/8, `CD EF` makes two.

## Examples for the AI

A new piece goes in whole, with `score.load`. Two hands are two voices in one brace:

```json
{ "op": "score.load", "input": { "abc": "X:1\nT:Ode to Joy\nM:4/4\nL:1/4\nQ:1/4=110\n%%score {1 2}\nV:1 clef=treble name=\"Right hand\"\nV:2 clef=bass name=\"Left hand\"\nK:C\n[V:1] E E F G | G F E D | C C D E | E>D D2 |]\n[V:2] C,2 G,2 | G,,2 B,,2 | C,2 G,2 | G,,4 |]" } }
```

"The left hand is too hard in the last two bars." Only that voice changes, with one bar of text for each bar:

```json
{ "op": "bars.set", "input": { "bars": { "from": "b3", "to": "b4" }, "voices": { "v2": "[C,E,G,]4 | [G,,B,,D,]4" } } }
```

"Put words under the first bar." A `-` is inside a word and a space is between words, with one syllable for each note:

```json
{ "op": "bars.set", "input": { "bars": "b1", "lyrics": { "v1": "Joy-ful, joy-ful" } } }
```

"Two more bars at the end." The old last bar still has the closing bar line, so change it in the same request:

```json
{ "op": "bars.set", "input": { "bars": "b4", "end": "|" } }
```

```json
{ "op": "bars.add", "input": { "voices": { "v1": "D D E C | C4", "v2": "G,,2 G,2 | [C,E,G,]4" }, "end": "|]" } }
```

"Slow down at the end." A tempo in a bar counts from there on:

```json
{ "op": "bars.set", "input": { "bars": "b6", "tempo": 80 } }
```

"A little higher, for my voice." Two semitones up, from C to D:

```json
{ "op": "bars.transpose", "input": { "semitones": 2, "key": "D" } }
```

More hints for the AI:

- **Do not load the piece again for a small change.** With `replace` every bar and voice id is new, and links and picks of the person are lost.
- **Read the answer of each operation.** It names bars that are too short or too long for the meter, text ABC cannot read, and lyrics with more syllables than notes. Fix them before you go on.
- **Write a rest for a silent voice**, such as `z4`, so that every voice has the same bars.
- **A new `key` with `score.set` does not move the notes.** To move the music, use `bars.transpose`.
- **Look at about 8 bars at a time** with `read_image` and the view `{ "from": "b1", "to": "b8" }`, and only to see if it is easy to read. The text is enough to know the notes.
- **Do not say that it sounds good.** Say what you wrote and why, and ask the person to listen.
- **Links.** Connect a bar to a scene on another screen with `core.link.add`. For a range, link from its first bar and write the range in the label.

## When you get stuck

- **I hear nothing.** Check the volume of the computer and of the browser tab, and that the voices are turned on in [Voices you hear].
- **Only one note plays.** Something is picked. Press Esc and play again.
- **I cannot write in the box.** Pick something first. If the text says that you can look and listen, the screen is not open for work right now. Wait until the AI or the other window is done.
- **The AI says it cannot change the work.** You hold the turn to edit. Press [Done] at the top of the AIC screen.
- **I click a note and get the whole bar.** Click on the head of the note, or make the notes larger first.
- **The AI changed more than I wanted.** Press Ctrl + Z, pick the place and say that only this should change.
- **The music starts late after I press [Play].** A long piece has to be calculated first. Pick some bars to hear them sooner.
- **The chords above the staff are silent.** That is how it is. Ask the AI to write them as notes.
- **A picture of the whole piece is refused.** The piece is too long for one picture. Pick some bars and turn on [Only the picked bars].
- **I cannot make a link to a scene.** Only the AI makes links. Pick the bar and say what it belongs to.

## Limits

| What | At most |
| --- | --- |
| Bars | 600 |
| Voices | 12 |
| Music and lyrics of all bars | 200,000 characters |
| ABC text loaded at once | 100,000 characters. Add the rest with `bars.add` |
| A piece with lyrics loaded at once | 800, counted as bars times voices |
| One picture | 240, counted as bars times voices |
| Saved files in the list | 100 |

These things are not here:

- drawing or dragging notes with the mouse
- real instrument sounds, singing and recording
- reading MIDI, MusicXML, sound files or pictures of scores
- automatic accompaniment from chord symbols

## Credits

The notes are drawn with abcjs, https://www.abcjs.net, Copyright (c) 2009-2026 Paul Rosen and Gregory Dyke. MusicXML files are made with musicxml-io, Copyright (c) 2025 Makoto Tanji. All are under the MIT License, and the full texts come with the plugin. This plugin is not affiliated with these projects.
