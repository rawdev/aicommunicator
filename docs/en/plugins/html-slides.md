# HTML slides plugin design

> English translation of [the Korean original](../../ko/plugins/html-slides.md). The Korean file is the source.

2026-11-17, `aic.html-slides` 0.1.0, organized by Opus. It takes some of the features of the [HTML design plugin design](html-design.md) so that people and AI edit a multi-page HTML slide deck while pointing at the same screen. The saved file presents in full screen, and each page moves on through a next-page link.

## 1. What rawdev decided (2026-11-17)

| Item | Decision |
| --- | --- |
| Plugin | Made as a new plugin separate from HTML design, `aic.html-slides` (`packages/plugin-html-slides`). The HTML design source (editing text and styles, value checks, priority computation, the pointing script) is taken in at build time. HTML design stays a single page. |
| Page shape | Drawn at 16:9, 1920×1080 CSS px, and scaled down or up to fit the viewing window. Leftover space is black bars. The layout is the same on any screen. |
| Page navigation | Next and previous navigation (links, keyboard, click) is added to every page automatically. Links inside a page can be changed to point to next, previous, first, last or a specific page. |
| Full screen | Real full screen happens only in the saved HTML file. The core and host are not changed. Inside AIC there is a presentation preview that fills the plugin area. |
| Page length | If the source of one page is 50,000 characters or less, it can be saved to AiAkiv and viewed on the AiAkiv web. If it is over, that page is marked as not usable with AiAkiv. AiAkiv is not required, so editing and saving are not blocked even over 50,000 characters. |

## 2. What a person does in the first version

The person opens the two built-in slide samples (light lecture, dark keynote) one after the other, writes why they chose one, and starts the deck. The page layouts of the sample (cover, title and list, picture and description, closing) become the first pages. When adding a page, the person picks one of the layouts of that sample, and can remove pages or change their order.

The edit screen shows one page large at a time. In pointing mode, if the person clicks a title or drags between two elements and says "this is too wide", the selection and measured values go to the AI the same way as in HTML design. Measured values are not the size seen on the screen but CSS px on the page's 1920×1080 basis, so they are the same even if the plugin area size differs.

Clicking [Presentation preview] removes the side panel and top row, and the page fits the whole plugin area. The right arrow, space, a click on an empty part of the page, or a "Next" link in the page moves on, and Esc returns to the edit screen. When the file received with [Save as HTML file] is opened in a browser, it behaves the same, plus a [Full screen] button and the F key give a full-screen presentation.

## 3. What is taken from HTML design and what differs

| Taken | Different |
| --- | --- |
| Original check (`sourceProblems`), value check (`valueProblem`) and the list of changeable properties | There are no width conditions (mobile, desktop). The page size is fixed. |
| Changing text, changing styles per state, priority computation for normal-state changes (`cascade.ts`) | The open state (`details`) is not used in the samples. The states are normal, hover, keyboard focus and pressed. |
| Drawing in an inner srcdoc iframe, with a bundled script doing clicks, drags and measurements (html-design.md section 6) | Measured values are on the basis of the visible page, 1920×1080 CSS px. They are divided by the scale the screen shrank it to. |
| The core contracts for sending selections, sending re-measured values and saving output (032 section 30) | The selection format is `aic.html-slides/selection-1` and includes the page id and number. |

The logic imports HTML design's `src/compose.ts` and `src/cascade.ts` by relative path and bundles them with esbuild. The screen code (pointing script and side panel) is copied and edited, because the measurement basis and page switching differ.

## 4. Data

| record | Content |
| --- | --- |
| `deck` (prefix `dk`) | The base sample `{id, version, digest, title}`, the reason for the choice, the sample's theme CSS, picture assets (`data:` addresses), page order `order` (list of slide ids). There is one deck. |
| `slide` (prefix `sl`) | The deck it belongs to, the page layout `{sample, version, key}`, and that layout's HTML. The original HTML is copied for each page. |
| `element` (prefix `se`) | The slide it belongs to, the key in the layout, name, kind (text, link, image, block), the key of the wrapping element, the original text, the changed text, styles per state, reference source, and for links the original target and the changed target. |

In the HTML of the screen and the file, `data-aic-key` is the element record id. Even if several pages use the same layout, keys do not clash, so even with all pages in one document the change CSS applies to that one element only. Priority is computed from the layout's original HTML and the theme CSS, and only the selectors use record ids.

## 5. Operations

| Operation | Input | What it does |
| --- | --- | --- |
| `deck.start` | `sample`, `reason` | Copies the sample at a fixed version and makes the sample's default pages. |
| `slide.add` | `layout` (layout key), `after` (slide id, last if omitted) | Copies a sample layout and adds a page. |
| `slide.remove` | `slide` | Deletes the page and its elements. Links that pointed to this page are turned to "next", and this is written in the summary. The last remaining page is not deleted. |
| `slide.move` | `slide`, `after` (slide id, first if null) | Changes the order. |
| `text.set` | `element`, `text` | The same as HTML design. |
| `style.set` | `element`, `property`, `value`, `state`, `source` | The same as HTML design, without `media`. |
| `link.set` | `element`, `target` | Changes the target of a link element to `next`, `prev`, `first`, `last` or a slide id. Giving the original target restores it. |

## 6. Page navigation and the presentation document

The screen and the saved file use a document produced by the same function (`deckDocument`). The document contains every page as `<section class="aic-slide" id="slide id">`, and each page gets a navigation row made by the plugin, `<nav class="aic-nav">` (previous, number, next). The theme CSS sets how the navigation row looks.

Links inside a page resolve to `href="#slide id"`. Next and previous resolve by the order at that time, so when pages move, links follow. Previous on the first page and next on the last page show dimmed in the navigation row and do nothing when clicked.

A short script bundled in the document (`DECK_RUNTIME`) shows the pages.

- It fits the 1920×1080 stage at `min(창 폭/1920, 창 높이/1080)` (window width / 1920, window height / 1080) times and centers it. Leftover space is a black background.
- Only one page shows at a time. `#slide id` links, the right arrow, space, PageDown and a click on an empty area go next; the left arrow and PageUp go back; Home and End go to the first and last.
- If the file address has `#slide id`, it starts on that page, and it changes the # part of the address when moving. Where the address cannot change, as with srcdoc, it does not change it.
- The edit screen picks a page with `window.aicDeck.go(id)` and receives the `aic-deck-show` event when the page changes. In pointing mode, the pointing script takes clicks first, so the page does not move on.

## 7. Full screen

The navigation row of the saved file has a [Full screen] button, and the F key also works. If `document.fullscreenEnabled` is false, the button is hidden. The plugin iframe has no full-screen permission, so the button does not show inside AIC. This follows the decision in section 1. If `allow="fullscreen"` is added to the host's iframe, the same code will work inside AIC too (later).

## 8. Page length and AiAkiv

The source of one page is an HTML file holding only that page. It includes the theme CSS, the change CSS of that page's elements, and that page's HTML (pictures resolved as `data:`), and does not include the navigation script or other pages. Length is measured as JavaScript string length.

- At 50,000 characters or less, it is a page that can be saved to AiAkiv and viewed on the AiAkiv web. Over that, it is marked as a page that cannot use AiAkiv.
- Editing and file saving work regardless of length. An operation that makes the length go over 50,000 characters reports that at the end of the summary.
- The page list on the screen and the AI's concept text show the length and AiAkiv usability of each page.
- Actually saving to AiAkiv and the viewing feature of the AiAkiv web are outside this plugin (later). This plugin provides the function that makes the page source (`pageSource`) and the length. When the AI reads only one page with scope, the page's source is appended at the end of the concept text.

## 9. Selection and output

The selection format `aic.html-slides/selection-1` adds `slide` (id) and `number` (which page) to the HTML design selection and removes `state` and width conditions. The kinds are `element`, `area`, and from 0.5.0 `elements` (elements picked together on one page, section 20). `viewport` is `{ width: 1920, height: 1080, scale }`. Re-measured values are measured on the same page. If the person is looking at another page, measurement waits until they return to that page. The core describes the selection in the same state as the person's screen (the AI's state with changes by other participants not yet in the common state laid on top) (2026-11-18, 032 section 30 item 3). So even if the person points right after moving a page or editing text, the page number and text read the same as on the screen.

`renderOutput({format: 'html'})` produces a single HTML file with all pages, the navigation script and the full-screen button. Selection marks and editing tools are not included. The file name is `<샘플 id>-slides.html` (sample id).

## 10. Acceptance criteria for 0.1.0

1. Looking at the two samples in turn and starting from one makes a 4-page deck.
2. After adding, removing and moving pages, the numbers and the next and previous links in the navigation row follow the new order. Changing a link to a specific page goes to that page.
3. Pointing at an element and changing its text and style gives re-measured values on the 1920×1080 basis.
4. In the presentation preview and the saved file, keyboard, clicks and links move on, and the saved file goes full screen in a real browser.
5. Page lengths show in the list and in the concept text, and pages over 50,000 characters are marked as not usable with AiAkiv.
6. `npm test` passes.

## 11. Later

- Real full screen inside AIC (`allow="fullscreen"` on the host iframe, a core change).
- The link for saving pages to AiAkiv and the viewing feature of the AiAkiv web.
- The AI making new layouts from an empty page, inserting pictures, presenter notes.

## 12. Implementation record (2026-11-17, Opus)

Implemented as `packages/plugin-html-slides` (aic.html-slides 0.1.0). The core, protocol and host were not changed. It uses the selection and output contracts of 032 section 30 as is.

| File | What it does |
| --- | --- |
| `src/samples.ts` | Samples `light-lecture@1` and `dark-keynote@1`. The same four layouts (cover, list, picture, closing) and text, differing only in theme CSS. The digest is computed ahead of time and written in, and a test checks it. |
| `src/deck.ts` | Resolving links, turning keys into record ids, change CSS (priority by HTML design's `cascade.ts`), stage CSS, the navigation script `DECK_RUNTIME`, the presentation document `deckBody`, the page source `pageSource`. |
| `src/logic.ts` | The seven operations of section 5, AI reading (length and AiAkiv usability per page, the source when narrowed to one page), `describeSelection`, `renderOutput`. |
| `ui/index.html` | Based on the HTML design screen, with a page list and adding, moving, deleting, choosing link targets and the presentation preview added. Measurement divides the box on the visible page by the scale to give values on the 1920×1080 basis. |
| `check/core.check.mjs` | Clicks through the criteria of section 10 with the real core (SQLite in memory, port 4471) and Edge. It starts from choosing a sample in an empty work. |

The page sources of the built-in samples are 2,731 to 4,262 characters (light lecture). The picture and description page, which has one picture as `data:`, is the longest.

### Status against the criteria of section 10

| Criterion | Tests (`npm test`) | Real core and Edge (`check/core.check.mjs`) |
| --- | --- | --- |
| 1 | `deck.start` and the sample check | Looking at the two samples in turn and starting on the screen |
| 2 | Navigation row and links after adding, moving and deleting, `link.set` | Numbers and links after adding and moving with screen buttons, the AI's `link.set` |
| 3 | Other pages with the same layout do not change, styles per state, `describeSelection` | The gap sent by dragging between the title and subtitle is 28px on the page basis, and the re-measured value after the AI added margin is 68px |
| 4 | Content and determinism of `renderOutput` | Keys, empty-area clicks, links and Esc in the presentation preview. The saved file opened at 1280×720 without network has the same layout, moves on with keys, and goes full screen with [Full screen] |
| 5 | Page length and pages over 50,000 characters | Length and the AiAkiv save mark in the page list |
| 6 | `npm test` passes | |

### What was fixed while running with the real core

- Right after adding a page, the notice to go to the added page was lost while the screen drew the new document, so the redrawn document stayed on the previous page. It was fixed so that when the inner document reports it is ready and differs from the page the screen chose, the screen sends it to that page.

### After the selection description state matched the person's screen (2026-11-18)

The state the core passes to `describeSelection` changed from the reading AI's state to the same state as the person's screen (commit b1fdc43). Before, if the person moved a page and then pointed at that page and sent it, the AI read it in the order before merging, like "page 3 then, page 2 now". The plugin's `describeSelection` only reads the state it is given, so it was not changed.

- The same sentences as HTML design were added to the AI guidance (learn of it through aic watch or the current selection and read it with read_selection; the description is in the same state as the person's screen; operating on the basis of the response merges the person's changes).
- A step was added to `check/core.check.mjs`. Right after the person moves the second page to third on the screen and edits that page's title (the AI's state still has the order before the move and the old text), pointing at that title and sending it makes read_selection read it as "page 3", without a "text now" line or "page N then, page M now", and note that the person's revision was laid on top. After the AI edits on the basis of the response, there are no changes laid on top. All seven steps passed.

### Manual and sample (2026-11-18, 037)

Following the two-level description of 037, `docs/manual.md` and the sample `samples/first-week-lecture.json` were included and listed in the manifest's `manual` and `samples`. The sample is made by `check/sample.make.mjs`. With an in-memory core and headless Edge, the person clicks the real host screen, the AI operates through `Engine.apply` with `humanWords` and `selection` attached, and the result is fetched through the same host API that `aic export-sample` calls (`GET /api/documents/<작업 id>/sample` (work id), with the person's connection ID). `aic plugin pack` passes without notices, and it shows through [Manual] and [Read sample] in the plugin window.

The sample record does not include the measured values from pointing and re-measuring, because measurements are not revisions. So the sample introduction says only that the selection caused the operation. The AI guidance had no sentences assuming other plugins, so it was not changed.

### Picking and talking, and the send panel (2026-11-18, rawdev)

rawdev tried it on the 4422 test core and said the word "pointing" was vague. The screen must make clear what to do to talk with the AI, and like the image editing plugin it should have a conversation input field so the person reads the guidance, clicks, and writes right away. Area dragging was there from the start, but the place to send was "Talk with this selection" at the bottom of the side panel, which only appeared after picking and was easy to miss. It was fixed the same way the SVG plugin moved its send panel right below the picture for the same reason (4df2188).

- The mode button [Point] (가리키기) was renamed [Pick] (고르기). It is the same word as [Pick] in the SVG plugin. The side panel headings also changed to "Picked", "Picked element" and "Picked area".
- A send panel (`#talkBar`) is always right below the slide. Before picking, it writes the steps in two lines (click or drag to pick, write a message in this panel and send) and "Picking alone does not tell the AI", with the button disabled (changed later in "Reporting pick-only"). After picking without sending, it writes "Picked: the title "Painting Landscapes with Light" on page 1" and "Not yet sent to the AI", with a darker border. After sending, it writes the selection id and the message sent.
- "Talk with this selection" and [Send selection and message] in the side panel were removed and moved to [Send to the AI] in the send panel. The message field is a single-line input and Enter also sends. Enter while composing Korean characters does not send. The message can be empty.
- Clicking or dragging on the slide to pick moves focus to the message field so the person can write right away. Picking from the element list or wrapping-area buttons does not move focus, so it does not steal focus from someone moving through the list with the keyboard. Pressing Esc returns focus to the slide so the arrow keys move pages.
- When moving focus, scrolling is prevented (`preventScroll`), and only when the send panel is off screen does it scroll just enough to show it. This keeps the place just picked from being pushed far away when the screen is long, as at mobile width.
- `keepFocus` from the SVG plugin was brought in so that the focus and cursor of the message field are kept on redraw. Even when the AI's operations redraw the screen, the message being written is not interrupted.
- The selection descriptions the AI reads ("Pointed element:", "Pointed area:") and the selection format were not changed. Only the screen words changed, so the AI guidance and the sample record stay as they are.

Checked: a send panel test was added to the screen tests (html-design's screen.test.ts), and all 791 tests of `npm test` passed. The button and panel names in the real Edge check (`check/core.check.mjs`) were updated and it all passed. At first the HTML design check failed about once in three runs. With the send panel moved to the bottom of the screen, when the check scrolled the panel into view the scroll spread to the host document, and since the host is another process the scroll finished late and the check clicked the wrong place. After fixing the checks' `pluginPoint` to wait until two measured positions match, four HTML design runs and three HTML slides runs in a row all passed. Also, on Windows `browser.kill()` alone left headless Edge running, and the next check attached to the old browser on the same debug port and failed. The checks and sample script now send CDP's `Browser.close` first when they end (the same fix as plugin-svg 724cf38). Running five checks in a row without cleanup left no browsers behind and all passed. The browser window of the Claude desktop app blocks scripts in sandbox iframes, so the plugin screen does not open there, and screen checks were done in Edge.

### Reporting pick-only (2026-11-18, rawdev, 032 section 30 item 11)

rawdev decided that the AI should also be able to read what was picked without clicking [Send to the AI] (999), and the core made a shared host call, `setPick`. When `capabilities().conceptPick` is true and editing is possible, this screen calls `setPick({ base, payload, records })` every time the pick changes (clicking, dragging, picking from the element list and wrapping areas). The form is what goes into `shareSelection` without `role` and `said`, and the records are made by the same function for both calls (`selectionRecords`). It does not wait for an answer. When the deck changes (a different deck id) and the pick disappears, nothing is picked, so it calls `setPick(null)`. After sending, the core clears it, so it does not send `null`, and when the screen changes or closes, the host clears it. The core does not record it, does not make a selection id and does not wake `aic watch`. The AI reads it in `read_selection` as "what is picked on the screen now (not sent)", and the description is written by this plugin's `describeSelection` without re-measured values (`redrawn` is `null`). The logic was not changed.

The text of the send panel also changed. On hosts with `conceptPick`, before picking it says "The AI can read what you pick, but it does not wake the AI. To give it work, write a message and click [Send to the AI]", and after picking it says "Not yet sent to the AI. The AI can read what you picked, but to give it work, write a message and send it". On old hosts it keeps the earlier text ("Picking alone does not tell the AI"). This plugin does not produce svg, so PNG saving does not apply to it.

Checked: a step was added to `check/core.check.mjs` where, after picking and before sending, `read_selection` reads "what is picked on the screen now (not sent)" and the gap between the title and subtitle.

### Simple screen (2026-11-24, rawdev, the same direction as core 032 section 34)

After cutting down the core screen (df4e483), rawdev asked to make plugin screens as simple as possible too, and accepted all five proposals from this plugin's session. The principle, in rawdev's words, is "keep it simple, but information that must be seen at a glance must be shown". No feature was removed; only how things show changed. Hidden things open with one click, and icon buttons have names in `aria-label` and `title`.

1. The top row is one line. The view is one menu instead of several buttons ("Sample: light lecture" when there is no deck, otherwise "Deck" or "Reference: dark keynote"), and the menu name is the current view, so you know it without opening it. Text labels like "View, Width, Mode" were removed. Which page you are on must be seen at a glance, so previous and next page icons and "2 / 4" were newly put on the top row, and if the current page's source exceeds the AiAkiv save limit, "Over AiAkiv limit" is written next to it. The visible scale ("50%") is also written briefly on the top row. Saving is an icon ([Save as HTML file]). The mode buttons ([Pick], [Presentation preview]) keep their text, because they decide what happens on the next click.
2. In the deck view the right panel becomes the edit panel, starts closed, and opens with the icon at the right end of the top row (aria-label "Edit panel") or [Edit directly] in the send panel. In sample picking and the reference sample view, that panel holds the tasks of that view (start, go back), so it is always visible and has no icon. If re-measured values arrive while the panel is closed, a dot is put on the icon and cleared when it opens. The open state is kept only on this screen and not remembered, because the plugin iframe has an opaque origin and cannot use browser storage.
3. Inside the edit panel, the deck information, the measured value table and the element list are collapsed panels (`details`), while the name and edit fields of the picked item, and the page list and page tools (the main tools for editing the deck) stay open. The collapsed names show what must be seen at a glance: "changed n" for the element list, "over AiAkiv limit n" for the page list, and the redrawn revision for measured values. The notice that values cannot be compared because widths differ is placed outside the collapsed table. Panels the person opened stay open on redraw.
4. The send panel is one line. Before picking, the placeholder of the message field says what to do, and the steps and the explanation "the AI reads what you pick but is not woken" are folded into [?] at the end of the panel. After picking, it writes on one line what was picked, whether it was sent, and the change in the re-measured gap ("the gap was 28px and is now 8px"). This is so the result of the AI's edits is visible even when the edit panel is closed. The heading and two-step guidance written before picking, and the explanation sentence after picking, from "Picking and talking, and the send panel" above, moved into [?].
5. The explanation line at the bottom of the screen was removed. The scale moved to the short text on the top row, and the arrow key guidance and mode explanations moved to that text and to the `title` of the mode buttons.

Tests: this plugin has no screen tests, so html-design's screen tests guard the same code instead. The checks in `check/` find buttons by text or aria-label, and for buttons inside a closed edit panel or a collapsed panel, they first click the icon and the panel name as a person would. Panel text is read as the contained text (textContent) instead of the visible text (innerText).

## 13. 0.2.0: The AI writes, and the plugin shows and shares (2026-11-25, rawdev)

rawdev: "The AI handles HTML design, and the plugin only handles showing it. There is no reason for restrictions", "an aic plugin shows things and shares choices with the AI" (999 section 4.3). rawdev approved this direction for both the HTML design and slide deck plugins ("start like this"). It is the same direction as HTML design 0.3.0 (html-design.md section 10, 2329958), and it changes "only the text and set CSS of sample layouts are edited" in sections 1 and 3. "The AI making new layouts from an empty page" in section 11 is also covered by this.

### 13.1 Roles

- The AI writes the HTML of each page and the CSS and scripts of the deck directly. It is not limited by property lists, layout lists or restricted link words.
- The plugin draws pages on the 1920×1080 stage, attaches the navigation row and navigation script (section 6), shares the elements or areas the person pointed to and the values measured at that time with the AI (section 9 as is), and saves to a file.
- The built-in samples are for reference. When the person picks one, it is copied through `sample` of `deck.write` to start, and after that it is the same as a deck the AI wrote. The sample's pictures are put into the HTML and CSS as data addresses.

### 13.2 Work state

| record | Content |
| --- | --- |
| `deck` (dk) | `v: 3`, title, language, CSS, whether to attach the navigation row (`nav`), page order, the sample it started from (if any), the reason for the choice |
| `slide` (sl) | The HTML of one page, the overlays of `style.set` (element number, state, value per property), and the table of files that `asset:이름` (asset:name) points to, `{ 이름: "file-3" }` (name) |

- There is one record per page, so editing one piece of text saves only that page anew. Overlays are also kept in the page record, so two people editing different pages do not conflict.
- Element numbers: HTML design's `keys.ts` is used as is. Numbers are unique within the deck. When a sample is copied, the first page keeps the sample's names (`title`, `start` and so on), and names that clash on later pages get new numbers (`e` and a number).
- Links: `#next`, `#prev`, `#first` and `#last` are resolved by the order at drawing time, and `#페이지id` (page id) goes to that page as is. Even if a page is deleted, links that pointed to it are not changed, and this is reported in the summary (0.1.x turned them to the next page).
- 0.1.x works (copied sample layouts plus element records) open as they are. They are converted to the 0.2.0 form when drawn, and migrated within the same request on the first edit. Element records are deleted, and page records keep their ids with only their content changed. Element numbers are the ids of those element records (se numbers), so pages and elements that old selections pointed to are found by the same numbers after migration. Changed text, link targets and styles go into the HTML and overlays. dataVersion stays at 1.

### 13.3 Operations

| Operation | What it does |
| --- | --- |
| `deck.write` | Makes or changes the deck. With `sample` it copies a sample, and with `slides` (one HTML per page) or `html` (each outermost element of body is one page) it replaces all pages. `css`, `title`, `lang`, `nav` and `reason` change only when given |
| `deck.start` | The 0.1.x name. The same as `sample` of `deck.write` |
| `slide.write` | With `slide`, replaces that page's HTML; without it, adds a new page after `after` |
| `slide.add` | Copies one sample layout and adds it as a new page. Used when a person adds a page on the screen |
| `slide.remove`, `slide.move` | Delete and move pages. The last remaining page is not deleted |
| `element.write` | Replaces one numbered element with new HTML |
| `text.set` | Changes only the text of an element that has no elements inside |
| `style.set` | Overlays a style on one element with a state condition (hover and so on). There is no property list; only characters that escape the declaration (`;`, `{`, `}`, `<`) are blocked |
| `link.set` | Changes the href of an a element to an order word or a page id |

### 13.4 Text the AI reads

It shows a table of contents with, for each page, the id, title, source length and whether it can be saved to AiAkiv, and the element numbers, tags, short text and links inside it. Giving a page id as the range shows that page's full HTML and overlays, and for a single page also appends the page source of section 8. Giving the deck id shows the full CSS. The selection description (section 9) stays as is, and elements are written as `[번호] 태그 "글"` ([number] tag "text"). The record a selection touches is that page.

### 13.5 Safety

The same as HTML design section 10.5.

- The inner screen (srcdoc) separates its origin with `sandbox="allow-scripts"`. Scripts the AI wrote run inside it and cannot reach the plugin screen's DOM or host calls. The navigation script and measurement script also run inside it.
- Messages sent by the inner screen are not passed to the host. Sending to the AI and saving go out only when the person clicks on the plugin screen.
- The host's screen policy (PLUGIN_CSP) blocking outside addresses stays as is (rawdev 2026-11-25). On the edit screen, web fonts and outside pictures do not show; they show in the saved file.
- Deleting a page cannot be undone, so the screen asks once more.

### 13.6 Checks

- 12 tests in `src/logic.test.ts`: copying samples and numbering, pages and scripts the AI wrote, splitting one document into pages, turning off the navigation row, writing, adding, moving and deleting pages, links, text, styles and elements, page length, selection description, saving, migrating old works, checks.
- 9 steps of `check/core.check.mjs` (real core and host): in addition to the 0.1.x steps, scripts in pages the AI wrote run, their origin is `null` and they cannot reach the plugin screen, save requests imitated from the plugin screen and the top window do not create downloads, and deleting a page asks once more.
- `samples/first-week-lecture.json` was remade with a flow where the AI writes the HTML of the schedule page directly.

## 14. 0.3.0: Work files (2026-11-25, core file contract 2caaf40)

The same as HTML design 0.4.0 (html-design.md section 11). Only the differences are written here.

- The file table is kept in `files` of the page record. Names are unique within the deck.
- The place for `file.add` is `element` (after that element) or `slide` (at the end of that page), and if neither is given, the last page. The screen's [Add file] gives the page currently shown if no element is picked.
- Checked: logic tests, and the file step of check/core.check.mjs (a 2000×1200 picture is uploaded to the real core, the screen draws a reduced picture of 1024px or less at width 2000, and the saved file contains the original at width 2000 as a data: address with no asset: left).

## 15. 0.4.0: Content reading with read_content (2026-11-25, core ffa3767)

The same as HTML design 0.5.0 (html-design.md section 12). The unit is the page, the head of a piece is "Page n of m (id), visible text:", and the label of a file piece is "asset:이름 on page n" (asset:name on page n). The view is `{ slide }` (a page id or an element number on it). The navigation row and navigation script are a frame the plugin adds, so they are not put in pieces.

Checked: logic tests, and in the file step of check/core.check.mjs, reading the page with a picture through the real core's ConceptScreens.readContent returns the text "asset:light-map on page" together with the picture bytes.

## 16. 0.4.1: What the core session saw in a real test (2026-11-25)

Fixed the same way as HTML design 0.5.1 (html-design.md section 13). But a page is not removed even if it has only a picture. Removing a page is decided by the person with [Delete this page].

- When a file is removed (file.remove), the figure or picture that wrapped that picture is removed too if it becomes empty (removeImages in files.ts).
- Asset names: the core's asset keys allow only English letters, digits, _ and -, so Korean file names became file, file-2. Korean syllables are now converted syllable by syllable using the Revised Romanization of Korean (romanize in files.ts; "카페 사진.png" becomes kape-sajin). Sound change rules are not applied. Names with only other scripts (Chinese characters, kana) stay as file, as now.
- Screen notices: for work the person clicked on the screen (text, styles, adding and removing files, reordering, deleting, starting from a sample), the notice is shown in the screen language instead of the logic's English summary. The summary is text the AI reads, so it stays as is. Failure notices are the summary, as now.
- Space was added between the asset name and the file description in rows of the file panel.
- Checked: logic tests (romanized names, removing empty frames, Korean file names) and the screen check.

## 17. 0.4.2: Restarting animated SVG when a page appears (2026-11-25)

rawdev 2026-11-25: "What I ultimately wanted is to put a self-playing mind map or tree animation into an html slide. It plays by itself, but which parts expand, zoom and collapse must be controlled in advance". The setup is that the mind map produces an animated SVG without scripts, and the person puts that file into a slide with [Add file]. This plugin's job is to make that picture play from the start when its page comes up.

- Why: in the presentation file only the page being viewed shows, and the rest are `.aic-slide[hidden]{display:none}`. An SVG in `<img>` starts animating when the file opens, so by the time you reach its page it has already finished. SMIL in an `<svg>` inside the document also runs on document time and has finished.
- How: `show` in the navigation script (DECK_RUNTIME in deck.ts) calls replay before showing the page. It adds or changes a parameter `aic-run=N` in the media type of `data:image/svg+xml` addresses so the browser reads it as a new picture. The screen uses the `data:image/svg+xml;base64,` address that readFile gives, and the saved file uses an address of the same form inserted by the core, so it works the same in both. After the page is shown, setCurrentTime(0) is applied to each outermost `<svg>` in the document once right away and once more two frames later. If Edge applies it right away to an svg that just became visible, it stops at the first frame, and if not applied right away, the finished frame shows for two frames. CSS animations in the document are restarted by the browser when they leave display:none.
- Other methods tried (Edge): adding a `#` fragment to the end of the address also restarted it, but it could clash with SVG fragment identifiers (view selection), so it was not used. Cloning and replacing the img did not play on first show (the same picture was reused). setCurrentTime(0), or pause, set and unpause, after one requestAnimationFrame on the svg stopped at the first frame.
- Other pictures are not touched. Changing the address of pictures like PNG and JPEG would decode large photos again. SVG in CSS backgrounds and SVG in `<object>` or `<iframe>` are not replayed. The screen advises putting pictures in as `<img>`.
- Checked: in Edge 158 (headless), with a 4-second SMIL picture, a CSS @keyframes picture and an SMIL svg inside the document on the second page, staying on the first page for 5.5 seconds and coming back showed all three at the end (380/400) before the fix, and after the fix they moved again from near the start (3 to 18). The screen check ("animated SVG" in core.check.mjs) checks that right after returning from another page after 5 seconds on the edit screen the bar is near the start and moves after that, and that the saved file contains the `data:image/svg+xml;base64,` picture and the aic-run expression. Chrome, Firefox and Safari were not checked.

## 18. 0.4.3: Where Add file places things, and showing a newly created deck (2026-11-25)

Fixes two things the core session reported after actually using 0.4.2. In the saved presentation file, the animated SVG of mind map 0.2.0 playing from the start on each slide worked well.

1. The inserted picture did not show. The content of page 2 was a single `<div class="picture">` (height:100%), and the person picked the figure inside it from the element list and clicked [Add file]. Up to 0.4.2 the picture was placed after the picked element, so it was pushed below the frame that filled the page, outside 1920×1080 (overflow hidden), and to the person it looked as if nothing happened.
   - file.add: if the picked element is a frame that can hold a picture (div, figure, picture, section, article, aside, main, header, footer, nav, li, td, th, dd, dt, p, span, a, blockquote) and is empty inside (isEmptyHtml in files.ts), the picture is put inside it. The picture fills the frame with `display:block;width:100%;height:100%;object-fit:contain` and keeps its ratio. The width and height attributes keep the original size. The summary is "inside element eN (figure), which was empty". If it is not empty, it is placed after it as now.
   - Screen: after redrawing, the picture the person inserted is measured, and if more than half of it is outside the page (1920×1080), it shows "The picture went outside the visible part of the page. Tell the AI where to put it." (the Korean screen shows "그림이 페이지의 보이는 영역 밖에 들어갔습니다. 놓을 곳을 AI 에게 말하세요."). Clipping by an ancestor element's overflow is not measured.
2. When the AI first wrote the deck while the person was looking at a reference sample, the screen stayed on the sample. The screen remembers the deck id it read last time, and when a deck is created for the first time or changes to a different one, it moves to the deck view.

Checked: logic tests (putting inside an empty figure, placing after once it is filled, placing after an element that has text) and two screen check steps. The check intercepts the host's file picker with CDP's Page.setInterceptFileChooserDialog and runs exactly as when a person clicks [Add file]. Picking the figure that fills the page and adding puts the picture inside the figure and shows it within the page, and picking that picture and adding another pushes it down and shows the notice. With a separate core that has only one empty work, when the AI does deck.write while the person is viewing a sample, the page the AI wrote shows.

## 19. 0.4.4: The empty frame rule in shared code (2026-11-26)

HTML design 0.5.2 (4650360, html-design.md section 14) moved the empty frame rule into isEmptyHolder and fillingImage in files.ts. The slides logic imports files.ts, so that commit also changed the slides bundle while the version stayed 0.4.3 (the core session's plugin-publish-status reported "same version but the bundle differs"). In 0.4.4 the slides plugin also deletes the same rule in logic.ts and uses the shared functions. It does the same thing as 0.4.3.

## 20. 0.5.0: Picking several elements (2026-11-26, rawdev)

A person can pick several elements on one page together and talk about them at once. The rules are the same as HTML design 0.6.0 (html-design.md section 15), and in slides several elements are picked only within one page. The core, host and SDK do not read the selection format, so they were not changed. The screen's merging functions (combinePick and others) exist separately in the same form in the index.html of both plugins. The screen script is a file that is not bundled, so it cannot be split into files.ts.

### 20.1 What rawdev decided

1. A plain click picks one element as now (kind `element`). Clicking with Shift or Ctrl (Cmd on Mac) held adds that element to the current selection, and removes it if it is already picked. No new button is added to the screen. The visible change is one sentence added to the "You have not picked anything yet..." guidance, and the same sentence was also added to the first step of the send panel's help and to the description of the [Pick] button. The buttons of the element list in the edit panel (where picking is done with the keyboard) also add or remove with the same keys.
2. A plain drag picks a new area as now (kind `area`). Dragging with Shift or Ctrl held adds the elements the area overlaps to the current selection, or, if no element overlaps, the two elements of the gap. Dragging only adds. When the current selection is an area, a Shift click turns it into a list of the elements the area overlaps (or the two elements of the gap if none), then adds or removes, and the gap value is dropped.
3. The format name stays `aic.html-slides/selection-1`, and kind `elements` is added. Old `element` and `area` selections are read exactly as before. If one element remains, it becomes kind `element` (path is that element's list of wrapping elements, or just that element if unknown), and if none remain, the pick is cleared. A Shift click or drag when nothing is picked is the same as a plain click or drag. If the deck changed after the first pick (the current drawn basis differs from the selection's `rev`), a new pick starts. labels, texts and measured are merged, and viewport and rev are from the last pick (slide selections have no state).
4. The text the AI reads lists the picked elements in the order they were picked and tells it to apply to all of them. `targets` is that list. The text for `element` and `area` was not changed by a single character.
5. Several elements are picked only within one page. A Shift click on an element of a page different from the current selection's `slide` (whether on the slide or in the element list) starts a new pick on that page.

### 20.2 Format and the text the AI reads

```json
{
  "format": "aic.html-slides/selection-1",
  "deck": "dk1", "slide": "sl1", "number": 1, "sample": { "id": "light-lecture", "version": "1" },
  "plugin": "0.5.0", "renderer": "aic.html-slides 0.5.0, srcdoc iframe",
  "rev": "h9", "viewport": { "width": 1920, "height": 1080, "scale": 0.5 },
  "kind": "elements",
  "elements": ["title", "subtitle"],
  "paths": { "title": ["title", "page"], "subtitle": ["subtitle", "page"] },
  "labels": { "title": "h1 \"Painting Landscapes with Light\"", "subtitle": "p \"The basics of color and distance\"" },
  "texts": { "title": "Painting Landscapes with Light", "subtitle": "The basics of color and distance" },
  "measured": { "title": { "x": 160, "y": 380, "width": 1100, "height": 132 }, "subtitle": { "x": 160, "y": 540, "width": 400, "height": 53, "lines": 1 } }
}
```

```
At selection: base h9, page sl1 (page 1), page 1920×1080, screen scale 50%, aic.html-slides 0.5.0, srcdoc iframe
Picked elements (2, in the order picked):
  [title] h1 "Painting Landscapes with Light", text at that time "Painting Landscapes with Light". x 160, y 380, 1100×132
  [subtitle] p "The basics of color and distance", text at that time "The basics of color and distance". x 160, y 540, 400×53, 1 line
The person picked these together. Apply the request to all of them unless the message names one.
No redrawn values: the screen is closed, it has not drawn the new revision yet, or the person is looking at another page (waiting for measurement).
```

- `elements` must be a non-empty list of strings (isSelection blocks otherwise). labels, texts and measured hold only entries for the picked elements. The record is that one page.
- If text changed after picking, `text now "..."` is added, and for an element moved to another page after picking, `Now on page n (slN)` is added. A change in page order alone is reported by "page 1 then, page 2 now" on the first line, as now.

### 20.3 What the screen does

- When Shift, Ctrl or Cmd is held, the inner document adds `add: true` to its notice, and also measures the currently picked elements that the outer screen told it through `marks.picked` (only elements on the visible page are measured). This is so that the measured values of the merged selection are all taken at the same scale (an addition not in the brief). While dragging to add, the boxes of the elements picked on this page are not erased.
- Actions on a single element are done on the last picked element: text, link and style changes in the edit panel, [Edit directly] at the end of the send panel, and where [Add file] places the picture.
- The edit panel heading is "Picked elements (n, page m)", and the picked elements show as chips. A plain click on a chip picks only that element, and a Shift click removes it. The measured value table has one row per picked element, and the element list marks all picked elements. The send panel writes something like "Picked: 2 elements on page 1 (...)."
- The added sentence is the same as HTML design: "To pick several elements together, hold Shift or Ctrl (Cmd on a Mac) while you click or drag; clicking a picked element that way takes it out." / "Shift 나 Ctrl(Mac 은 Cmd)을 누른 채 누르거나 끌면 여러 요소를 함께 고르고, 이미 고른 요소를 그렇게 누르면 뺍니다." (the Korean screen text)

### 20.4 Checks

- Logic tests: text in the order picked, text at that time and text now, after pages were moved and after an element moved to another page, elements that no longer exist, redrawn values, and blocking empty lists and non-string items.
- Three screen tests (`src/screen.test.ts`, new in 0.5.0): adding and removing on the same page, becoming element when one remains and clearing when all are removed; a Shift click on another page starting a new pick on that page (both on the slide and in the element list); turning an area into a list with a Shift click, adding by Shift drag, and starting a new pick after the deck changed.
- One step in the real core check (`check/core.check.mjs`): in Edge, clicking two elements on page 1 with Shift to add and sending makes the real core's read_selection read "Picked elements (2, in the order picked)". A Shift click on page 2 starts a new pick on page 2, and clicking it again with Ctrl leaves nothing picked.

## 21. 0.5.1: What the AI reads the screen with (2026-11-26, rawdev)

The same decision as HTML design 0.6.1 (html-design.md section 16). In aiGuide, read_concept is for page order and element numbers (giving a page id as scope gives its HTML and original, and giving the deck id gives the CSS), and read_content is for the visible text of each page and the pictures and files the person inserted (view { slide } for one page). read_image cannot be used, and position, size and gaps are seen through the measured values of what is picked. It also says that the screen tells the person when a picture goes far outside the 1920×1080 page.

## 22. Other screens on a page (2026-12-05, rawdev "슬라이드에도 붙여")

The screens inside an HTML design page (html-design.md section 17) now work in a deck too. When the deck is saved as html, the core puts another screen of the same work, at the same revision, where the AI marked it on a page, and that screen stays interactive in the saved file. The functions that find and clean the marks are HTML design's `src/screens.ts`, and the core's joining (032 section 30 item 15) is the same. The version number was not changed; it is decided when the plugin is published.

### 22.1 The mark and what the AI sees

- The AI puts an empty element with a screen instance id where the screen goes on a page, such as `<div data-aic-screen="p3" style="width:1600px;height:760px"></div>`, and gives it a size and place on the 1920×1080 page. The screen fills that element (section 22.5). Without a height it takes the height its picture needs at the element's width, at most the page height (1080).
- The mark is ordinary HTML, so it survives deck.write, slide.write, element.write, text.set, style.set and the element numbers the plugin adds.
- The editing screen shows each mark as a dashed box with "Screen p3: it goes here in the saved html file". It is the HTML design box, with larger text and border so it reads on a 1920×1080 page. Its style comes before the deck CSS, so the size and place the AI gives win.
- At the end of the outline, read_concept adds "Other screens placed on pages (data-aic-screen). ..." and one line per mark, such as `- p3 on page 2 (sl2), element e7`. A second mark of the same screen says that only the first place gets it, and a value that is not an id is listed with how to fix it.
- One sentence was added to the AI guide: how to write and size the mark, what the box is, that saving puts the screen in and it works on its page, that clicks inside the screen and the keys it uses (Space and Enter) do not turn the page, that each screen goes on one page, what cannot be put in (a screen with no picture, an HTML design or another HTML slides screen, this deck itself), and that a file with screens runs only the page navigation and the fixed scripts of those screens.

### 22.2 renderOutput

- With marks it adds `screens` and `page`. Without any mark the output is byte for byte what it was before this feature (`src/plain-output.test.json` keeps that output for the comparison).
- `page.body` has the same stage and page frames as the normal body. Each page is split on its own, so an unclosed mark on one page does not swallow the next pages. The open and close tags of a mark stay, and what is inside becomes the screen place. A screen goes only into its first place in the whole deck; later marks stay as empty elements. A place is an object in a list, not text, so text on a page cannot make a place.
- Such a file runs only fixed scripts, by sha256 in its CSP, so `<script>` elements, `on...` attributes and `<meta http-equiv>` are removed from every page (the same `composeSafe` as HTML design). `</style` and `<!--` in the CSS are written as CSS escapes. The page asks for `media-src data:` and `font-src data:` so that pictures and fonts added as files show.
- Page navigation (previous, page number, next, keys, full screen button) is still `DECK_RUNTIME`, but it goes in as a fixed script made at build time, not as text of the work. The text between the guard markers in `src/deck-runtime.js` (the function that protects parts) is followed by `DECK_RUNTIME` letter for letter, and `build.mjs` writes that text and its sha256 to `src/deck-source.js`. renderOutput gives them as `page.script` and `page.hash`. For this the core's `page` got `script` and `hash` (032 section 30 item 15); the core computes the sha256 itself and adds it to the CSP. `DECK_RUNTIME` moved, with the page size, to `src/deck-runtime.js`, and `src/deck.ts` exports it again. Its text is unchanged.
- The guard function (`deckPartGuard`) does two things. The navigation script turns to the next page on a click anywhere on the page and on Space, but a click inside a part (folding a mind map, a drag, pausing an animation) and a key the part handles (Enter and Space that fold a node, Space on a toolbar button) belong to that part. So a click coming up from a part, and a keydown that the part handled or that is Space or Enter, stop at the part. The arrow keys still turn pages. And when a page shows (`aic-deck-show`), it sends `aic-view-shown` to the document so that parts started on a hidden page fit before they are drawn.
- CSS for screens comes before the deck CSS. The mark element is a vertical flex box and the part fills it. The SDK keeps a part at most 80% of the window height, but a page is a 1920×1080 that shrinks to the window, so inside slides that limit becomes the page height (1080 pixels). All of it uses `:where()` for low specificity, so the AI's CSS wins.

### 22.3 What changed in the SDK

- **Zoom and move on a shrunk page.** A page shrinks with a CSS transform, so screen pixels and stage pixels differ. When `htmlViewZoom` turns a pointer position into stage pixels, it divides by the ratio of the `getBoundingClientRect` size to `offsetWidth` and `offsetHeight` (a difference within 1 pixel counts as rounding, ratio 1). So the wheel keeps the point under the cursor, and the grabbed point and the middle of two fingers follow the hand. The 5 pixels that separate a drag from a press are screen pixels (so a small shake on a shrunk page does not become a drag). Without a transform nothing changes.
- **Parts started on a hidden page.** Every page but the first is `display: none`, so when the script starts a part its stage has no size. It then does not measure the still picture and waits; when the part first shows (IntersectionObserver, or the document event `aic-view-shown`) it sets the height and fits. A window resize while hidden does nothing, and when it shows again it fits again only if the stage size changed (keeping the zoom if the person moved it). If the size is the same, the view stays, so a mind map keeps its view after a fold. ResizeObserver was not used: it is called again when the height changes, and the browser logs a warning.
- **The page's own fixed script.** `htmlPage` takes `script` and `hash`. They go together, come after the parts' scripts, and the CSP allows that sha256 too.
- The SDK view text changed, so the fixed scripts that carry it were made again (mind map `viewer-source.js`, sound effects `page-script.js`, animation `html-source.js`, the SDK `html-picture-source.js`). Files already saved stay as they are.

### 22.4 Checks

- Logic tests (`src/screens.test.ts`): two decks without marks (one with AI scripts, an `on` attribute, a meta refresh, a title with `</script>`, style changes, a file and links, and a sample with the navigation bar off) give byte for byte the output from before this feature; marks survive the operations and show in read_concept; `screens` and `page` (the build-time script and sha256); a place written as text is not a place; pages are split on their own and a screen goes in once; scripts are removed; the order and escaping of the CSS; with only empty marks, the body without the places equals the normal body; `deck-source.js` equals what is made now and the navigation script runs in strict mode; what `deckPartGuard` stops and what it lets through.
- SDK tests (`packages/plugin-sdk/src/html-page.test.ts`): on a stage scaled by 0.5, 0.25 and 2, the wheel, drag, two fingers, and press against drag; a part started hidden sets its height and fits when it shows, and fits again only when the size changed; the page's own script.
- Core: `packages/core/src/concept/compose.test.ts` checks the page script and hash and the CSP. `tests/e2e/compose-output.test.ts` saves and downloads a deck with a mind map, sound effects, animation, a flowchart and a PNG image with a file, with the CSP listing exactly the sha256 of the four part scripts and the navigation script, and checks that an HTML design page, another deck, the deck itself and the code viewer cannot be put in a deck. An HTML design page still cannot hold a deck.
- Browser: `check/compose.check.mjs` saves through an in-process core, downloads over HTTP and opens the file from the disk in headless Edge. It turns pages with the keys and the navigation bar, and checks that each part starts and fits on its page, that on the shrunk page the mind map zooms under the cursor, drags and folds on a click, Play, pausing the animation, zooming pictures, the colour of the PNG file, zooming after a window resize, that clicks inside parts do not turn the page, and that there are no CSP violations, console errors or requests besides the file. Headless Edge refuses the full screen request, so full screen was not seen in that check.

### 22.5 Screens fill their mark (2026-12-05, rawdev "채우도록 바꿔")

A small mind map used to be drawn at 1x in the middle of a big mark, with a lot of empty space around it. Now a deck with screens puts `data-aic-grow` on its stage (`<div class="aic-stage" data-aic-grow>`, `GROW_STAGE_OPEN` in `src/screens.ts`). A deck without screens, and the `content` stored when the core does not join, keep the plain stage. Inside that attribute the SDK's `htmlViewZoom` fits the picture to fill the stage up to `zoomMax` (4) instead of stopping at 1x, and the first height of a part (`--aic-h`) is the height the picture needs at the stage width, so a mark with only a width gets a matching height (the CSS still caps it at 1080). Zoom limits and the rest of the view are the same, and parts outside `data-aic-grow` (HTML design pages, single html files) behave as before. This covers the parts that use `htmlViewZoom`: the mind map and the SDK picture part (flowchart, PNG, tree and the other picture-only screens). The animation part has no zoom view, so its part CSS does the same under `[data-aic-grow]`: the canvas svg fills the part, keeping its aspect ratio and centred (the svg `viewBox` with the default `preserveAspectRatio`), and in a mark with only a width the part is as tall as the canvas at that width. The screens CSS caps that svg at the page height (1080). Sound effects stay a list of buttons at their natural size. The AI guide now says that the screen is drawn large enough to fill the mark, so the mark should get the free area of the page, such as all the space under the title, with a width and a height. Tests: the SDK test "키워 채우는 곳" and `src/screens.test.ts` (the stage carries the attribute only with screens), and in `check/compose.check.mjs` the marks fill the area under each title, the mind map is drawn at more than 1x after the fit, the PNG fits the stage height, the flowchart mark with only a width gets the height of its picture at that width, and the animation (200×120) is drawn 7 times larger and centred in its 1680×840 mark and gets 1008 pixels of height when the mark has only its width. The HTML design check sees that the animation on a design page keeps its natural size. The animation test `src/html.test.ts` checks that all the new rules sit under `[data-aic-grow]` and the earlier rules are unchanged.

## 23. Moving data (2026-12-06, core exchange step 2)

The core moves data between screens with export_data and import_data (`draft_plugin_exchange.md`, plugin guide section 3.12). Like HTML design (html-design.md section 18), this plugin takes pictures and gives no data, as the instructions for this step decided. The import reuses HTML design's helpers in `src/files.ts` and the deck's own `file.add`.

### 23.1 What it takes (importData)

- The declaration takes file data with the media types `image/png`, `image/jpeg`, `image/svg+xml`, `image/webp` and `image/gif`, at most 20 files at a time, mostly a picture another screen exported with `export_data picture`.
- Each picture becomes what `file.add` with `insert: image` makes, by calling that operation: an img with `asset:name` and the file in the page's file table.
- Places: `slide` (at the end of the page given in `at`, a page id or an element number on it) and `element` (after the element given in `at`, or inside it when it is an empty box, as in section 18). Without a place, a picture goes at the end of the last page, as `file.add` does. Several pictures after one element keep the order of the data. An `at` that is not in the deck is refused as a wrong instruction.
- Options: `alt`, `name` (only with one picture) and `insert` (`image` by default here, or `none`). PNG pictures get `width` and `height` from the data.
- `ids` gives, for each picture key, the page that holds it.
- Without a deck the import is refused with INVALID_STATE ("Start one with deck.write first"), and the same for a deck with no pages.
- The page source includes pictures as `data:` (section 8), so a picture can push a page over 50,000 characters. The summary then ends with the same sentence as other operations.

### 23.2 Importing again

- It works as in HTML design (html-design.md section 18.2): with the page the core passes (`imported`), the plugin finds the earlier asset by `options.name`, the file name or the name without the size and number parts, puts the new file under that name on every page that uses it, and updates `width` and `height` of its img. The img keeps its place. If that page was removed, or the asset is not found, the picture is placed as new.
- One picture from one screen is in one place. To show it on a second page, the AI uses `file.add` with its file id. A picture moved this way is fixed at that moment; to keep a screen as it is when the deck is saved and interactive, the AI uses `data-aic-screen` (section 22). The AI guide says both.

### 23.3 Checks

- `src/exchange.test.ts` (6 tests): `describe().data`; `slide` with preview, a re-import that replaces the file and keeps the place, and a new placement after the page is removed; `element` with an empty box, a PNG imported again at another size, and no place (the end of the last page); two picture files of the work after one element in order, and the refusals of `options.name` with two pictures, of a missing page and element and of a mode that is not declared; a page close to 50,000 characters that goes over (the summary says so, and a page that was already over is not reported again); no deck.

## 24. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows pages of this screen with `show_on_screen`, the screen goes to the page and paints it in the AI highlight color (`draft_ai_show_on_screen.md` section 7, "by slide", plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`. A page always fits the window, so `zoom` is not used.

- **What it paints.** The records of this screen are the deck and its pages, and a page id is the id of that page's section. When a shown page is the page on screen, the inner document draws a 4px border in the AI color (`#c2255c`) around the page, and the page list in the right panel paints the row of each shown page with a left line of the same color (and a light background when it is not the current page). The person's pick stays visible. Showing the deck record paints no page, so only the band shows.
- **Going to the page.** It happens once, at the first drawing. If the current page is not one of the shown pages, the screen goes to the first of them. If the person was looking at a reference sample, the screen moves to the deck. During the presentation preview it neither moves nor paints; it does both when the person comes back to pick mode, so a presentation the person is watching does not change suddenly. A page the screen does not know yet is gone to after the screen reads the next change and draws again.
- **When it clears.** It clears when the person clicks the inner document on a page that is not painted, or clicks elsewhere on this screen (the top bar, the right panel, another page in the list), and the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Clicking inside a painted page, or a painted row in the list, keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it. Clearing does not change the page on screen.
- **Shared module.** Reading the message is in `@aic/plugin-sdk/show`, and `build.mjs` copies it between `// show:begin` and `// show:end` in `ui/index.html`.
- **Checks.** Three tests in `src/screen.test.ts`: going to the page and the AI mark, ignoring the deck and unknown ids, the pick staying the same, the row in the list, not moving twice; clicking the same page versus another page, and `show-clear`; waiting during the presentation preview, and a page not known yet. In the browser, three steps of `check/core.check.mjs` use the real core's `show_on_screen` and check the band, the page gone to, the row in the list, clicking inside the page and another page in the list, waiting during the presentation preview, and the × of the band.
