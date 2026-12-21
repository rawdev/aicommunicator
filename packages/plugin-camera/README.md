# Camera

Camera (`aic.camera`) is a concept screen for photos you hand to the AI. Open the AIC screen on your phone, press [Take photo], and the photo becomes a file of the work. Select one or more photos and send them to the AI with a few words. The AI reads the photos and can put them into another screen of the work, for example as a picture in a note. Every feature of the screen is in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to add a Camera screen to your work. The AI gives `plugin: "aic.camera"` to `create_document` or `add_instance`.
2. Open the AIC screen on your phone and go to the Camera screen. Press [Take photo].
3. Select the photos, write what you want in the box at the top and press [Send].

The screen sends nothing to the internet. Photos are uploaded only to your AIC, by the AIC screen itself.

## Records and operations

| Type | Id prefix | Content |
| --- | --- | --- |
| photo | `ph` | `file` (work file id), `caption` (optional), `added` (optional time), `order` |

The operations are `photo.add`, `photo.caption`, `photo.move` and `photo.remove`. The selection the screen sends is `{ format: "aic.camera/selection-1", rev, photos: [photo ids] }`.

## Files

- `src/logic.ts`: operations, validation, the text the AI reads, the selection description, the SVG and HTML outputs and `read_content`.
- `screen/`: the sources of the screen. `screen/page.mjs` puts them together into `ui/index.html`. After you change `src/` or `screen/`, run `node packages/plugin-camera/build.mjs`.
- `ui/index.html`: the built screen, kept in the repository like the other packages.
- `check/core.check.mjs`: clicks through the screen with the real core and a headless Edge or Chrome, on a phone-sized and a computer-sized window.

## Tests

```
node --import tsx --import ./tests/test-env.mjs --test "packages/plugin-camera/src/*.test.ts"
node --import tsx packages/plugin-camera/check/core.check.mjs
```
