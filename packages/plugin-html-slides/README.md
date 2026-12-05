# HTML Slides

HTML Slides (`aic.html-slides`) is a concept screen where the AI writes a multi-page HTML presentation and you point at places on it. The AI writes the HTML of each page, the deck CSS and any scripts, and the screen does not limit what it writes. The screen shows the pages and shares what you point at with the AI. The design is in [html-slides.md](../../docs/en/plugins/html-slides.md) (in Korean). Element numbers, pick and talk, and measurement come from [HTML Design](../plugin-html-design/README.md).

## Getting started

The core program loads this package automatically once it is built. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with HTML Slides. The AI gives `create_document` the value `plugin: "aic.html-slides"`.
2. Tell the AI what the deck is about. The AI writes the pages with `deck.write`.
3. Or compare the two built-in samples with [밝은 강의] (light lecture) and [어두운 발표] (dark keynote) in the menu at the far left of the top bar, and press [Start a deck from this sample]. The samples are only references; four pages are copied (cover, list, picture and closing) and the AI changes them from there.

## Working with pages

- Pick a page with the previous and next page icons in the top bar, or from the page list in the edit panel. You can also turn pages with the arrow keys. The top bar always shows which page you are on.
- Ask the AI to write or rewrite a page. [Add a sample layout after this page] copies a sample layout (cover, title and list, picture and description, or closing) as a new page. [Move earlier] and [Move later] change the order. [Remove this page] asks once more and removes it.
- A navigation bar with previous, page number and next is added below every page, and it follows the order when you change it. The AI can turn it off.
- When you point at a link inside a page, you can set "Page the link goes to" to next, previous, first, last or a specific page.
- Each page shows its source length. A page of 50,000 characters or fewer can be saved to AiAkiv and viewed there. A longer page can still be edited and saved.

## Pick and talk, and editing

- In [Pick] mode, click a title or a link on the slide to pick that element. Drag from an empty spot or across several elements to pick an area.
- After you pick, the cursor moves to the send bar at the top, just below the icon bar. Write your message and press [Send to AI] or Enter, and the picked place and your message go to the AI. The AI can read what you picked without sending, but that does not wake the AI. So when you have an unsent selection, the bar tells you.
- Measurements are in CSS px on the 1920×1080 page, not the shrunken size on the screen.
- Every element has a number (`data-aic-key`) that is unique in the deck, so you and the AI point at the same element.
- You can also edit the text and styles of the picked element yourself in the edit panel. The edit panel starts closed so you see the slide wider. Open it with the icon at the far right of the top bar or with [Edit directly] in the send bar. You can limit a style to normal, hover, keyboard focus or while pressed.
- After a change, the same target is measured again, and the values at selection and the redrawn values are shown side by side.

## Presenting

- [Presentation preview] hides the side panel and fills the plugin area with the page. Turn pages with the right arrow, Space, a click on an empty spot or links inside a page, and press Esc to go back.
- The save icon in the top bar ([Save as HTML file]) keeps a single HTML file with all pages and downloads it. Open this file in a browser to turn pages the same way, and present in full screen with the [전체화면] (Full screen) button in the navigation bar or the F key.
- Real full screen does not work inside the AIC screen, because the host does not allow full screen for plugin screens.
- A page can hold other screens of the work: the AI writes `<div data-aic-screen="p3"></div>` and the editing screen shows a box there. When the deck is saved as HTML, AIC puts those screens in at the same revision and they stay interactive on their pages. In that file the page navigation is a fixed script that the build makes (`src/deck-runtime.js`, written to `src/deck-source.js` by `build.mjs`), and the scripts the AI wrote are left out. The logic is in `src/screens.ts`; the core joins the screens (`packages/core/src/concept/compose.ts`).

## Check scripts

This check presses through the criteria in sections 10 and 13 of the design with a real core and host screen, including that scripts in the pages cannot reach the plugin screen or the host. It is not part of `npm test` and needs Edge or Chrome.

```bash
node --import tsx packages/plugin-html-slides/check/core.check.mjs
```

This check saves a deck with other screens through a core in the same process, downloads the file and opens it from the disk in headless Edge or Chrome. It turns pages with the keys and the navigation bar, and checks that each screen fits on its page, zooms and moves correctly on the shrunk page, and that clicks inside a screen do not turn the page. `AIC_SHOTS` names a folder for screenshots and the file.

```bash
node --import tsx packages/plugin-html-slides/check/compose.check.mjs
```

## Manual and sample

The full manual is in [docs/manual.md](docs/manual.md). You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

The sample `samples/first-week-lecture.json` is a record of you and the AI working on a real core and host screen, exported the same way as `aic export-sample`. Your part is done by clicking on the screen, and the AI's part is done with operations, as with `apply_operation`. To make the sample again after the screen or the operations change, run the command below. It needs Edge or Chrome.

```bash
node --import tsx packages/plugin-html-slides/check/sample.make.mjs
```
