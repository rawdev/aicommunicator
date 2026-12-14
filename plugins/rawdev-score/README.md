# Sheet Music

Sheet music for AiCommunicator (AIC). It is for drafts, not finished scores: the AI writes the music, you see the notes, listen, pick a note, a bar or a range, and say what should change. The AI then changes only those bars.

A personal plugin by rawdev. It is not one of the official AIC plugins and is installed separately from the plugin site.

## On the screen

- Click a note, one tone of a chord, a lyric or a chord symbol to pick it. Click an empty place in a bar to pick that bar in one voice, or the bar number to pick it in all voices.
- Drag over notes to pick several. Shift and click picks from the earlier pick to here. Ctrl and click adds or takes away. Esc clears.
- Space or the play button plays what you picked, or the whole piece. You can turn voices off and change the speed.
- Save as ABC, MIDI, WAV, MusicXML, SVG or PNG, the whole piece or only the picked bars.

The sound is made on the screen by simple calculation. It is not a recording of a real instrument, and nothing is loaded from the internet. Chord symbols are shown but not played.

The full manual is [docs/manual.md](docs/manual.md). You open it with [Manual] in the plugin window of the AIC screen.

## Limits

600 bars, 12 voices, and 200,000 characters of music. The AI cannot hear the music.

## Build and test

`npm ci`, then `npm run build` and `npm test`. `check/screen.check.mts` opens the screen in a real browser. Run the build before you pack or publish.

## Credits

All under the MIT License, full texts in `ui/THIRD_PARTY_LICENSES.txt`:

- abcjs 6.7.3, https://www.abcjs.net, Copyright (c) 2009-2026 Paul Rosen and Gregory Dyke
- musicxml-io 0.14.0, https://github.com/tan-z-tan/musicxml-io, Copyright (c) 2025 Makoto Tanji
- fflate 0.8.4, https://github.com/101arrowz/fflate, Copyright (c) 2026 Arjun Barrett
