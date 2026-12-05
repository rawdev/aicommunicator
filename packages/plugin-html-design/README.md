# HTML Design

HTML Design (`aic.html-design`) is a concept screen where you start a design working copy from a built-in HTML sample, and you and the AI point at the same screen to edit it. The design document is [html-design.md](../../docs/en/plugins/html-design.md).

## Getting started

The core program loads this package automatically once it is built. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to create a new work with HTML Design. The AI gives `plugin: "aic.html-design"` to `create_document`.
2. Open the two samples one after the other from the view menu at the left end of the top bar.
3. In the sample you like, write the reason for your choice and click [Start a working copy from this sample].

## Pick and tell, and editing

- In [Pick] mode, click a button or a title to pick that element. Use "Pick a wrapping section" in the edit panel to pick an outer section instead.
- Drag over empty space or across several elements to pick an area. The two elements above and below and the gap between them are picked too.
- After you pick, the cursor moves to the send bar at the top, just below the icon bar. Write your message and click [Send to AI] or press Enter, and what you picked goes to the AI with your message. The AI can read a pick even when you do not send it, but that does not wake the AI, so the bar tells you when a pick is not sent.
- With a keyboard, pick from the elements list in the edit panel.
- In [Preview] mode, links and menus work as in the sample.
- You can also change the text and style of the picked element yourself in the edit panel. The edit panel starts closed so the screen has more room. Open it with the icon at the right end of the top bar or with [Edit directly] in the send bar. A style change can be limited to all widths, mobile only or desktop only, and to a state such as on hover.
- Click an element in [Reference: another sample] to keep it as the reference for your next style change.
- After a change, the screen measures the picked target again and shows "When picked" and "Redrawn" side by side.

## Sending a selection and saving

- [Send to AI] sends what you picked and your message to the AI. With `read_selection`, the AI reads the values at that time together with the values the screen measured again after the change.
- The save icon in the top bar ([Save as HTML file]) keeps the working copy as a single HTML file and downloads it at once. You can download it again from "저장한 파일" (Saved files) in the output tab.
- Both buttons are on only when the host says it supports that feature. They are off in a view tab.
- The page can hold other screens of the work: the AI writes `<div data-aic-screen="p3"></div>` and the editing screen shows a box there. When the page is saved as HTML, AIC puts those screens in at the same revision and they stay interactive. The logic is in `src/screens.ts`; the core joins the screens (`packages/core/src/concept/compose.ts`).

## Check scripts

The scripts in `check/` are not part of `npm test`. They need Edge or Chrome.

```bash
node packages/plugin-html-design/check/viewport.check.mjs
```

```bash
node --import tsx packages/plugin-html-design/check/screen.check.mjs
```

This one clicks through the section 7 criteria to the end with a real core and host screen.

```bash
node --import tsx packages/plugin-html-design/check/core.check.mjs
```

This one saves a page with a mind map, sound effects, an animation, a flowchart and a PNG picture with a file through an in-process core, downloads it and opens the file in a headless browser (zoom, fold, Play, pause, no CSP violations). `AIC_SHOTS` names a folder for screenshots.

```bash
node --import tsx packages/plugin-html-design/check/compose.check.mjs
```

## Manual and sample

The detailed manual is [docs/manual.md](docs/manual.md). You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

The sample `samples/exhibition-page.json` is a record of work by a person and the AI on a real core and host screen, exported the same way as `aic export-sample`. The person's part is done by clicking the screen, and the AI's part is done with operations like `apply_operation`. When the screen or the operations change and you need to make the sample again, run the command below. It needs Edge or Chrome.

```bash
node --import tsx packages/plugin-html-design/check/sample.make.mjs
```
