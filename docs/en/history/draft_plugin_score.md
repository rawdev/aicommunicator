# Draft design for a sheet music plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_score.md). The Korean file is the source.

Status: tested and written on 2026-12-14. On the same day rawdev approved section 10 as recommended. The first version, 0.1.0, is in `plugins/rawdev-score/`. Section 9 lists what was tested and what is not checked yet.

## 0. Summary

- **Purpose.** This is a rough draft screen where the AI and the person look at the same sheet music and change it quickly. The person listens, picks and speaks, and the AI fixes only those bars. Finishing is done in a notation editor or a music production program (section 1).
- **Test results.** abcjs 6.7.3 was put into a plugin screen without changes. It drew the music, notes could be clicked, and it played sound. The same abcjs also runs in the isolated runner (QuickJS) of the plugin logic, so the AI can see a picture of the music even when the person's screen is closed (section 2).
- **Storage.** The music is not kept as one ABC text. Each bar is one record. The id of a bar does not change when a bar is added before it. abcjs gets an ABC text joined from the bars (section 3).
- **Sound.** The CSP blocks the instrument sounds that abcjs downloads. The plugin computes the waveform itself. It does not sound like a real piano (section 2.4).
- **Export.** ABC, SVG, MIDI and WAV work. MusicXML can be made with an MIT library. The well-known `abc2xml` is GPL-3.0 and cannot be used (section 2.6).

## 1. Purpose and scope

1. **What it does.** It settles the melody, harmony, lyrics and the flow of the voices before the piece is finished. The person says "make these two bars brighter" or "make the left hand simpler", and sees and hears the result at once.
2. **What it does not do.** It does not do the fine layout of published music, real instrument sounds, recording or mixing. Those go to a notation editor such as MuseScore or a music production program, as a file.
3. **The role of the plugin.** The AI makes the content. The plugin shows it, plays it and sends what was picked. The plugin does not limit the musical expressions the AI may use to a fixed list.
4. **The measure.** The same as for three.js storyboard. Whether to add a feature depends on whether it shortens the time from the person picking and speaking to the screen changing.

## 2. Tests

### 2.1 Conditions

- `dist/abcjs-basic-min.js` of abcjs 6.7.3 (512,591 bytes, about 149KB with gzip) was used as it is.
- A test plugin made from the starter template was put into a temporary core (another port, `AIC_NO_BROWSER=1`, a temporary data folder) and tested with real mouse input in headless Edge. The sandbox of the plugin frame was `allow-scripts`.
- There were three kinds of music. The **short piece** has 6 bars with a pickup bar, two voices (treble and bass clef), a repeat with first and second endings, chords, a triplet, a grace note, slurs, a tie, a key change, lyrics and chord symbols. The **long piece** is 100 random bars with 4 voices (2,222 notes). A 4-bar children's song with a Korean title and lyrics was also drawn.
- The test files are not kept in the repository.

### 2.2 Drawing

| Item | Result |
| --- | --- |
| Drawing in the plugin screen | Works. Nothing was changed, with 0 CSP violations and 0 console errors |
| Korean title and lyrics | Shown correctly on the person's screen |
| Drawing the long piece again from the start | 87 to 120 ms, plus about 30 ms to paint |
| 32 bars, 4 voices | 27 to 48 ms |
| 100 bars, 1 voice | 24 to 28 ms |
| `aic plugin pack` | Passes. The package with abcjs in both the screen and the logic is about 309KB |
| HTML put into the title, a chord symbol and lyrics | Shown only as text. No element was created |

1. The whole piece can be drawn again when one bar changes. The first version does not need a way to draw only the changed part.
2. Text with wrong syntax does not stop with an error. `warnings` gives the line and the position. That text has HTML in it, so tags are removed before it goes to the AI, and it is never put on the screen as HTML.

### 2.3 Picking

| What was clicked | Result |
| --- | --- |
| 33 notes and rests | All 33 picked the right note, and all led to the right bar and voice |
| 68 items of every kind (bar lines, clefs, key signatures, time signatures, tempo, slurs, endings and so on) | 67 were right. The other one is the small slur of the grace note, where the note next to it was picked |
| One note inside a chord | Can be told apart. `clickedName` gives the name of the clicked note (`G`, `B`, `d`). `startChar` and `endChar` cover the whole chord |
| Lyrics and chord symbols | The note is picked, and `clickedName` says `lyric` or `chord` |
| An empty place in a bar | abcjs does not have this. Computed from the positions of the bar lines, all 12 cells (6 bars, 2 voices) were right |
| Dragging to pick a range | abcjs does not have this. Our own code found the notes inside the dragged box, and exactly the 10 notes of two bars were picked |

Four things go wrong if abcjs is used as it is. For items 1 and 2, all 33 notes were checked to be right after the fix. For items 3 and 4, only the method is chosen and it was not tested. None of them needs a change in abcjs.

1. **The element that holds the music needs `position: relative`.** Without it, 3 of the 33 gave no answer when clicked. When the click is a little off the lines of a note, abcjs computes the distance wrongly.
2. **The text range includes spaces at both ends.** The first note of a bar starts at a space, which falls outside the bar. The bar is found from the first character that is not a space.
3. **Clefs, key signatures and time signatures do not give a range that can be trusted.** For those that come from the header, the range is the whole text. They are handled by kind and line, not by text position.
4. **Dragging also selects the lyric text in the browser.** The music gets `user-select: none`.

### 2.4 Sound

1. **The default sounds of abcjs cannot be used.** It tries to get one mp3 per note from `paulrosen.github.io`, and in the test all requests were blocked by `connect-src 'none'` of the CSP.
2. **Sound made by the plugin works.** Apart from drawing, abcjs gives a list with the pitch, start, length and loudness of each note. The waveform was computed from it in JavaScript.

| Piece | Length | Computing | WAV |
| --- | --- | --- | --- |
| Short piece (with the repeat) | 17 s | 21 ms | 1.5MB |
| Long piece, 44.1kHz | 240 s | 202 ms | 21MB |
| Long piece, 22.05kHz | 240 s | 107 ms | 10.6MB |

3. **Making one Web Audio oscillator per note does not fit long pieces.** The short piece took 0.5 seconds, but the long piece did not finish in 25 seconds. The samples are computed directly, as in `plugin-sfx`.
4. **The place being played can be shown.** With a real click on the play button, the short piece was played to the end. All 37 moments were marked. The delay was 5 ms on average and 28 ms at most. At the repeat it went back, and then it jumped to the second ending. In this test the sound came from oscillators.
5. **abcjs adds an accompaniment by itself when there are chord symbols.** Of the 151 sounds in the short piece, 94 had no position of their own in the text, such as the accompaniment and ornaments. The person may think they hear only the written notes, so the first version turns it off with `chordsOff` (proposal).

### 2.5 The picture the AI sees

The plugin logic has no DOM. With a small stand-in DOM of about 45 lines, abcjs ran in QuickJS as it is and made the SVG. The limits were the same as in the core: 2 seconds, 64MB of memory and a 1MB stack.

| Piece | Making the SVG in QuickJS | SVG size |
| --- | --- | --- |
| Short piece | 0.15 s | 63 KB |
| 8 bars, 4 voices | 0.19 s | 159 KB |
| 32 bars, 4 voices | 0.43 s | 605 KB |
| 100 bars, 4 voices | 1.1 s | 1.9 MB |

1. **Real pictures came back from `read_image`.** The short piece took 0.5 to 0.9 seconds, 8 bars of the long piece 0.7 seconds, and the whole long piece 2.1 seconds (including the PNG made by the core).
2. **A long piece is read in parts.** The whole long piece is tall, so in a 1024-pixel picture it is only 127 pixels wide and cannot be read. With 8 bars at a time, every note can be read. So the view takes a range of bars.
3. **Saving an SVG is limited to 1MB.** From the sizes above, 4 voices go over it at about 50 bars. The SVG of a long piece is split into ranges, or made smaller by writing repeated shapes once. Making it smaller was not tested.
4. **Loading abcjs takes about 0.1 seconds for each call,** because the logic starts again for each call. A bundle with only what reading and checking need is 216KB and takes about 0.05 seconds.
5. **Text widths are estimates.** Fonts cannot be measured in the isolated place, so a small width table was used. In the picture of the short piece, checked by eye, notes, lyrics and chord symbols did not overlap. The space between text and nearby notes can differ a little from the person's screen.

### 2.6 Export

| Format | Result |
| --- | --- |
| ABC | The text joined from the bar records, as it is |
| SVG, PNG | The picture of section 2.5, through the output feature of the core |
| MIDI | Works. 20KB and 13 ms for the long piece. The file structure and the pairs of note on and note off (75 each) were checked |
| WAV | Works (section 2.4) |
| MusicXML | Works. `musicxml-io` 0.14.0 (MIT) converted the short and the long piece |

1. **Adding as work files.** The MIDI and WAV made by the screen were added with `addFile`. It is refused while the AI holds the cursor, so the buttons are on only when the person can edit.
2. **MusicXML.** A bundle with only the needed parts of `musicxml-io` is 98KB. For the short piece, the numbers of bars, notes, chords, repeats, endings, key signatures, triplets, grace notes, ties and the 17 lyric syllables were right. In the other direction, from MusicXML to ABC, some lyrics near the dotted rhythm were lost. It needs more tests before it is used for import.
3. **Not used.** `abc2xml` and `xml2abc` are Python programs under GPL-3.0. This repository is MIT, so their code is not brought in. abcjs has no MusicXML feature.
4. **Permission for the format.** The MusicXML 4.0 specification was published under the W3C Community Final Specification Agreement, which gives a free copyright license to implement the specification.

### 2.7 Not checked

- Whether the sound is pleasant. The AI cannot hear, so only the length and loudness were checked. rawdev has to listen.
- Browsers other than Edge, Edge with a window, and touch screens.
- ABC pieces written by real people. All tested pieces were made for the test. Percussion, guitar tablature, two voices on one staff, and time signatures that change from bar to bar were not checked either.
- Opening the MIDI and MusicXML files in MuseScore or a music production program.
- The whole process of saving an SVG with a button on the screen. The temporary core stopped at the window that asks for a work folder, so it was not seen to the end.
- How well the AI really writes and changes music, and the time from the person sending to the screen changing.

## 3. What is stored (proposal)

### 3.1 Why bars

One ABC text is the easiest to build, but it has three problems.

1. **What is pointed at changes.** When a bar is added earlier, all text positions and bar numbers move.
2. **The AI has to write a lot.** To fix one bar it writes a long text again, or finds and replaces.
3. **The history grows.** The core keeps the whole content before and after each record change. The text of the long piece is about 7KB, while one bar is tens of characters.

Another way is one record for each voice in each bar. But then a new bar must be added to each voice, and if one is missed the voices no longer line up. So **one record is one bar, and it holds all voices.**

### 3.2 Records

| Type | id | Content |
| --- | --- | --- |
| `score` | one, `s1` | Title, composer, key, meter, base note length (`L:`), tempo, how the voices are grouped |
| `voice` | from `v1` | Name, clef, instrument number, order |
| `bar` | from `b1` | `order`, `parts` (for each voice: `voice`, `text` and, when there are any, `lyrics`), `start` and `end` (bar lines), `ending` (which ending), `key`, `meter`, `tempo` (only when they change), `newLine` (line break) |
| `output` | from `o1` | A saved file: its file id in the work, format, name, and the bars it holds |

```json
{ "order": "a3", "parts": [{ "voice": "v1", "text": "\"G\"G2 [GBd]2 (3ABc d2", "lyrics": "ve Ma-ri-a gra-ti-" }, { "voice": "v2", "text": "G,,4 B,,4" }], "start": "|:", "end": "|" }
```

1. **Bar lines are not in the text.** The bar lines of the voices cannot drift apart. Key and meter changes are fields too, and apply to all voices together.
2. **The id and the number are separate.** The screen and the person use the bar number. The AI's operations use the id. `read_concept` writes both (`bar 7 (b12)`).
3. **Notes have no ids.** A note is pointed at with the bar id, the voice id, its place in the bar, which note of the chord it is, and its text. If the bar changed after it was sent, `describeSelection` shows the old text and the text now.
4. **The round trip was tested.** ABC was split into bars, joined again and read again with abcjs. For the long piece every note was the same. For the short piece the notes, lengths, lyrics and repeats were the same. The only difference was one extra invisible bar line when the first ending starts a line. The splitting code of this test kept the key change in the bar text, not in a field.
5. **Joining makes a position table.** It says which range of the text is which bar and voice. The picking in section 2.3 works with this table.

### 3.3 Checks

- If the length of a voice in a bar does not fit the meter, it is saved with a notice. It is not refused, because there are pickup bars and bars still in draft.
- The `warnings` of abcjs are turned into bars and voices and given to the AI.
- A bar text with a bar line or a line break in it is refused, with a message to send it as separate bars.

## 4. The AI's operations

| Operation | What it does |
| --- | --- |
| `score.set` | Changes the values of the piece, such as title, key, meter and tempo |
| `score.load` | Takes a whole ABC text and splits it into voices and bars. For a new piece or ABC the person gave |
| `voice.add`, `voice.set`, `voice.remove` | Handle voices |
| `bars.add` | Adds several bars after a bar. The text for each voice is divided by `\|` and stored bar by bar |
| `bars.set` | Changes the voice texts and lyrics of several bars in a row. Only the given voices change |
| `bars.remove`, `bars.move`, `bars.copy` | Remove, move and copy bars |
| `bars.transpose` | Moves the picked bars and voices by a number of semitones |
| `output.add`, `output.remove` | Record a file the screen made as an output, and remove it |

`bars.add` and `bars.set` are the center. The AI writes several bars at once in the ABC it knows, and they are stored bar by bar. Transposing is computed, because the AI easily makes mistakes when it moves notes one by one.

The limits are 600 bars, 12 voices, 2,000 characters in one bar of one voice, and 200,000 characters in all. The AI's picture holds up to 240 cells (bars times voices) at a time, because of the 2 second limit of the isolated runner. Above that the answer asks for a range of bars.

## 5. The person's screen

The music fills the screen. At the top there are only icons for play and stop, speed, zoom and save. There are no buttons to edit notes.

- Clicking **a note, a note in a chord, a lyric or a chord symbol** picks it.
- Clicking **an empty place in a bar** picks that bar of that voice. Clicking the bar number picks that bar of all voices.
- **Dragging** picks the notes in the box. Shift and click picks from the last one picked. Ctrl and click adds or removes one. Esc clears everything.
- **Listening.** If something is picked, only that range is played. Otherwise it plays from the start. Each voice can be muted. The notes being played are colored.
- **Sending.** When something is picked, a text box and [Send] appear at the top, as in the other plugins. The space for this box is kept even when nothing is picked. In a simulation the music moved down when the box appeared, and the next click missed.

- **Link marks (first version, rawdev 2026-12-14: add the basic feature that links records of other plugins as text).** A small link mark shows what has a link to records on other screens: next to the bar number for a bar, next to the voice name for a voice, and next to the title for the whole piece. Clicking it unfolds the name of the link and the text of its targets (for example the text of a story scene) inside the screen. Section 6 item 5 has the details.

The look of the screen is shown to rawdev as a picture for approval before it is built.

## 6. What the AI reads (proposal)

1. **`read_concept`.** The values of the piece, the voices, and for each bar its number, id and the ABC text of each voice. It can be narrowed to bar ids.
2. **`read_image`.** The view takes `from`, `to` (bar ids) and `voices`. Without a view the whole piece is drawn. `aiGuide` says to look at a long piece about 8 bars at a time. Whether the notes are right can be known from the text, so the picture is only for overlaps and how easy it is to read.
3. **What was picked.** For example, it goes like this.

```text
Picked: bar 7 (b12), Right hand (v1), notes 2 to 3: [GBd]2 (3A
Whole bar now: "G"G2 [GBd]2 (3ABc d2
Harmony in this bar: G. Left hand (v2): G,,4 B,,4
The person's words: make this softer
```

   If the person picked one note of a chord, that note is written too. The other voices of the same bar are given with it, so the AI can check the harmony.

4. **The AI cannot hear.** `aiGuide` says not to pretend to have listened, and to ask the person to listen.

5. **Links to records on other screens (first version).** They use the links the core already has (the core record `link`, [Memos, outputs and work files](../design/memos-and-files.md) section 1 item 9), and the core does not change. For example, bar 12 points to a scene of a story, and a voice points to a character.
   - **Making.** The AI makes them with `core.link.add`. `from` is the piece (`s1`), a voice (`v1`) or a bar (`b12`). When several bars belong to one scene, the AI makes one link from the first bar and writes the range in its label, because a link has only one starting record. The range is text, so it does not change by itself when bars are added or moved. The screen has no button to make links.
   - **How the AI reads them.** `read_concept { link }` reads only the text of the targets. For a request like "make it darker to fit this scene", the AI does not have to read the whole story. When this screen is read, its outgoing links follow the text, one line each (the core does this).
   - **The person's screen.** It reads links with `readLinks` only when the host's `capabilities().links` is true, and draws the marks and the unfolded text with the shared code `@aic/plugin-sdk/links`. Opening the target screen is done from the host's link box on the right.
   - **Links from other screens.** The piece, voices and bars can all be read with the `scope` of `read_concept`, so other screens can point to them. A note is not a record, so a link points to its bar. The core does not let a bar be deleted while a link from another screen points to it. When `bars.remove` or `score.load` is rejected for this, the AI changes the link first.
   - **Limit.** A link points only to records in the same work.

## 7. Outputs (proposal)

ABC, SVG and PNG use the output feature of the core. The screen makes MIDI, WAV and MusicXML and adds them as work files. They are made only when the person saves. A WAV over 10MB goes to the work folder.

## 8. The first version

**In.** Several voices, lyrics, chord symbols, repeats and endings, key and meter changes, the picking and listening of section 5, the operations of section 4, marks for links to records on other screens (section 6 item 5), export to ABC, SVG, PNG, MIDI, WAV and MusicXML, and importing ABC text.

**Not in.**

- The person dragging notes or entering them with a keyboard. abcjs can drag notes, but this screen is for changing music by telling the AI.
- Real instrument sounds, automatic accompaniment from chord symbols, guitar tablature and percussion music.
- Importing MusicXML or MIDI, and ABC books with several pieces.
- Turning a photo of sheet music into ABC.

MusicXML export is in the first version, because it is the best format for passing the music to MuseScore. The condition is that the files are seen to open in a real editor.

## 9. What was made and checked

**Tested (2026-12-14).**

- A piece sounds the same after it is split and joined again. Transposing, MIDI and MusicXML have the same notes and times as abcjs reads.
- In a real core and Edge: clicking every note picks that note, one tone of a chord, lyrics, chord symbols, bars, ranges, dragging, sending, the marks on changed bars, the text of links, playing, and saving all six file formats.
- A piece with 100 bars and 4 voices is drawn, and its sound starts within 0.5 seconds.

**Not checked yet.**

- A person listening to the sound.
- Opening the MIDI and MusicXML files in real programs.
- Having the AI write 16 bars and change them with ten requests, and measuring the time from sending to the screen changing. Computing one operation takes about 0.5 seconds.

abcjs, musicxml-io and fflate are all MIT. Their copyright notices and license texts are in `ui/THIRD_PARTY_LICENSES.txt`, and the README names the sources.

## 10. Decided (rawdev, 2026-12-14)

1. **The plugin id and name.** `rawdev.score`, with the screen name "Sheet Music". It is a personal plugin, not an official one.
2. **The folder.** `plugins/rawdev-score/`. In `packages/` it would make everyone's install package larger, and only some people use sheet music.
3. **Storage.** One record per bar (section 3).
4. **Sound.** Start with a simple computed sound. Real instrument sounds need a separate study of their size and license.
5. **Automatic accompaniment from chord symbols.** Off in the first version.
6. **MusicXML export.** In the first version, on the condition that the files are seen to open in an editor.
