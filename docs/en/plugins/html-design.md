# HTML design plugin design

> English translation of [the Korean original](../../ko/plugins/html-design.md). The Korean file is the source.

2026-11-15, `aic.html-design` 0.1.0, summarized by Astra. rawdev adopted the three recommendations in Fable's second answer. The source format, the shared selection contract and the scope of the first version are decided. The operation names and data layout below are proposals for the implementation. [Web design ideas](web-design.md), [999 decision record](../history/999_decisions.md)

## 1. What a person does in the first version

The person opens two built-in samples that hold the same artwork photos and title, **one at a time**. They pick the sample where the photo catches the eye first and start a working copy from it. The fixed sample version and the reason for the choice are kept. The person can still consult both samples while editing. To make it clear which feature the person is talking about, they point at a button in select mode and check what that button does in preview mode.

For example, on a narrow screen the person drags between the title and the first photo and says "this is too wide here". The plugin passes the two elements and the gap at that moment to the AI. If the AI reduces the gap only on mobile, the screen redraws, and the AI also reads the new gap between the same two elements. The person can point again at the changed draft, or save that state as a single HTML file.

**0.1.0 scope**: two built-in samples, click and area drag, text and style edits, reading measurements after an edit, and saving an HTML file. **Later scope**: comparing two drafts side by side, sending images, making samples that imitate outside sites, and taking in past outputs (`page.adopt`). When outside sites are handled, the observed design becomes an independent sample that can be chosen in the plugin.

## 2. Source and working state

**The real HTML and CSS are kept as the sample source.** The browser renders grid layout, pseudo elements, media queries, hover and open states and transitions in the original CSS order and priority. Only the elements exposed for editing get fixed ids. They can still be pointed at after the layout or text changes.

| Data | Storage and reading |
| --- | --- |
| Sample | HTML and CSS, fixed references and digests for images and fonts, the source, and the local keys of selectable elements, bundled by sample id and version. The version a work used must still open after the package is updated. |
| Working copy | Keeps the base sample version, the page id, the reason for the choice, and the mapping from element local keys to working copy record ids. Text and CSS changes stack up in history, and the current HTML and CSS come from the source plus the changes up to that revision. |
| Edit scope | Records the element, property, target width and state. When editing a shared rule, the affected elements are read first. For "just this button", the change is limited to that id. If an example was consulted, its sample version and key are attached as the source. |
| Assets | Keeps the bytes of adopted images and fonts so they can be found by a fixed reference. The same data is used when the work is reopened or a file is exported. |

Plugin logic computes changes from the working state, and trusted screen code draws the sample. Before a sample is shown, its HTML and CSS are checked for execution, navigation and resource references. Sample scripts and inline event handlers are removed, and resource addresses resolve only to registered data. The sample CSS scope is also kept apart from the plugin's selection marks and controls. The current host allows inline scripts in plugin UI, so sample checks are needed inside this boundary. [Host screen policy](../../../packages/core/src/host/server.ts)

## 3. Concept screen selection is a shared contract

A tree can pass a branch, and HTML can pass an element or an empty spot, into the conversation through the same host path. The **host** checks the work, participant, active instance and drawn base, and issues a selection id. The envelope holds the origin, the role (a place to consult or a place to change), linked record ids and the person's words. The role is not chosen from a menu on screen. It is told apart from the person's words, and the screen always sends `change` (rawdev 2026-11-25, 032 section 30 item 1). The **plugin** defines the format and meaning of the selection content. The HTML plugin interprets the HTML sample keys, area coordinates, screen width and measurements. Not every plugin that uses the shared contract needs drag or layout measurement.

| User input | What the HTML plugin passes |
| --- | --- |
| Click on a button, heading and so on | The editable element id, its name and text at the time, its parent and neighbors. From the innermost element, a higher section can be chosen again. Touch and keyboard selection use the same id. |
| Drag across an empty spot or several elements | Coordinates and size relative to the display area, candidate elements under the drag, and the ids, direction and gap (CSS px) of two adjacent elements. An area can be selected even when no element matches it directly. |
| Click or drag while holding Shift or Ctrl (Cmd on Mac) (0.6.0) | The element list with elements added to or removed from the current selection (kind `elements`, in the order chosen). See section 15. |
| "Talk with this selection" | Fixes the current selection together with the words. The AI reads the information at that time and the current target through the selection id. The selection itself is not a design change, and browsing on screen stays a local view state. |

A selection also stores the sample and plugin versions, the drawn revision of the working copy, the display width and height, screen state such as an open menu, and the measurements at the time. For example, a selection "the space below the title" keeps `제목 we4 / 사진 we7 / 세로 간격 40 CSS px / 폭 390 / h24` (title we4, photo we7, vertical gap 40 CSS px, width 390, h24). When a catalog example is pointed at, it is found by sample version and key. When a drag covers several candidates, the AI keeps that fact.

Today `read_selection` reads `text-range/1` of text outputs. The host, storage and MCP reads are extended so that concept screen selections also provide a selection id that can be linked as the cause of a change. The frame's display basis is compared, and for a deleted target the name at the time and the fact of deletion are returned. In an auxiliary view of another instance, only local highlighting happens. Actual edits go through `apply_operation` on the active instance, following the current read basis and conflict rules. [Common protocol](common-protocol-draft.md), [current selection format](../../../packages/protocol/src/index.ts)

## 4. How the AI checks after an edit

The screen keeps the measurements at selection time inside the selection. After drawing the edited revision, it measures the position, size, line count and gap of the same element and its neighbors again. The read response carries **"at selection" and "redrawn" values** side by side, each with the revision, width, state and renderer version it came from. Font loading and similar things can give different values even for the same revision, so the record from the time stays as it is.

For example, if the mobile menu gap went from 8px to 24px but the menu wrapped onto two lines and the first photo was pushed down, the AI explains the intended change together with its effects. If the screen is closed or has not drawn the new revision yet, the answer is "no redrawn values" or "waiting for measurement". If the width or menu state changed, it notes that the comparison conditions changed. In the first version, these measurements are all the visual information the AI reads. The person judges the overall impression by looking at the screen.

## 5. Editing and output paths

- When a work starts, the plugin creates a working copy from a built-in sample at a fixed version and gives the AI reads a page outline, the reason for the choice and the editable elements.
- Text and style edits use the same change path for both the person and the AI. For example, `style.set` takes the target id, property, value, width, state and an optional reference source. The changes of one request are validated and then recorded in history. The screen draws the updated content and provides the observed values from section 4. [SDK contract](../../../packages/plugin-sdk/src/index.ts)
- When saving is requested, the plugin serializes the HTML and CSS of a given revision, and **the host keeps it as an output as is, without AI regeneration.** The output pins the base revision, sample version and asset references. There is no step that sends the HTML code to the AI to rewrite.
- When a file is exported, the host checks the images and fonts of that output and merges them into a single UTF-8 HTML. If required data is missing, it reports which data and where it is used. Selection borders and editing tools are left out of the output. Even after later work creates new outputs, an earlier output can still be read and saved as that version.
- The current generation path accepts only `medium: text`. A core path that takes plugin output directly and host file saving are still to be built. There is no need to turn character positions in the output's HTML source into design selections. What the person points at is the rendered concept screen of section 3. [Current generation handling](../../../packages/core/src/generation/generation.ts)

## 6. Screen differences to check before implementation

Make one small sample with a fixed header (`position: fixed`) and a section that uses the screen height (`100vh`). Open the same HTML and CSS in the plugin's editing screen and as a standalone HTML file, and compare the header position, section height and title line count at the same viewport width and height and font loading state. Check that the header stays at the same position on both screens after scrolling.

Today `PLUGIN_CSP` has no separate `frame-src` that allows an inner iframe. If a real difference is found, Opus reviews, based on the measurements, how to provide an independent viewport and what host policy change is needed to allow an inner iframe. This decision does not yet fix any policy change.

### Check results (2026-11-15)

Measured in headless Edge 157. A small server served the same shape as the host screen (an iframe with `sandbox="allow-scripts"`, with the `PLUGIN_CSP` string from `server.ts` applied to the plugin document as is). The same sample was put into the plugin document in four ways and measured in a 390x700 CSS px box. The standalone HTML file was opened with the tab's viewport set to 390x700. The sample has a 56px high `position: fixed` header, a `height: 100vh` section, and a title whose text shrinks from 40px to 28px under `@media (max-width: 600px)`. The experiment script is at `packages/plugin-html-design/check/viewport.check.mjs` (not part of `npm test`).

| Measured value | Standalone file | (A) Directly in the plugin document (shadow DOM) | (A2) Directly in a `transform` box | (B) Inner `srcdoc` iframe |
| --- | --- | --- | --- | --- |
| `innerWidth`x`innerHeight` | 390x700 | 1000x2200 (plugin iframe size) | 1000x2200 | 390x700 |
| `100vh` section height | 700 | 2200 | 2200 | 700 |
| Mobile media query | Matches | Does not match | Does not match | Matches |
| Title font size, line count | 28px, 2 lines | 40px, 3 lines | 40px, 3 lines | 28px, 2 lines |
| Header position after scrolling 500px | 0 from top | Sticks to the top of the plugin screen (relative to the iframe, not the box) | Pushed up with the content (-500) | 0 from top |

- **Putting it in directly makes a large difference.** Media queries and `vh` follow the plugin iframe's viewport, so shrinking the box to 390 does not produce a mobile draft. Using `transform` to make the box the reference for fixed positioning makes the header scroll away with the content. So the sample is drawn in an inner iframe.
- **An inner `srcdoc` iframe opens under the current CSP, and all values matched the standalone file.** With no `frame-src`, it falls back to `default-src 'none'`, but a `srcdoc` document fetches no address, so it is not blocked. It inherits the plugin iframe's sandbox (`allow-scripts`) and the plugin document's CSP. Therefore **the host policy does not need to change.** Opening the same content at a `blob:` address was blocked (no result came back).
- The inner document is a new opaque origin, so the plugin document cannot read its `contentDocument` (`null`). Clicks, drags and measurements are done inside by the plugin's own script that it puts into `srcdoc`, which reports through `postMessage`. The sample's own scripts are removed as described in section 2.
- Because of the inherited CSP, the sample's images and fonts open only from `data:` addresses (`img-src data:; font-src data:`). So sample assets are inlined as `data:` and drawn.
- At width 390, the document width (`clientWidth`) was 375 in both cases. That is the value with the 15px vertical scrollbar taken out. It can differ by these 15px from phones where the scrollbar is drawn on top, so measurements keep both `innerWidth` and `clientWidth`.

## 7. Pass criteria for the first version

1. Switch between the two built-in samples that hold the same real content, and start from one. When the work is reopened, the reason for the choice and the source of the same version can be found.
2. Select a button in the mobile draft and say "change just this text". The AI tells it apart from other buttons with the same text. After the edit the same id is still found, and in preview the button's original behavior is checked.
3. Drag between the title and the photo and say "reduce just this on mobile". The AI reads the gap and neighbors at the time and makes the edit. After redrawing, the changed gap and line count can be read, and the record from the time and the desktop rendering stay unchanged. If the window was closed, the absence of new measurements is confirmed.
4. Save the HTML output of the same revision and open it in a browser without a network. Check the text, styles, images and fonts, and reuse the screen comparison from section 6. Even after editing the working copy again, the same file can be exported from the output kept earlier.

The supporting records are Astra's draft `evt_ef981e61123e4359a530be8ad61563cd`, Fable's review `evt_b88b08c7877648d8909c823a82391a06`, Astra's answer `evt_ebbad234c0244aa491a89a6eb96b6bde`, Fable's second answer `evt_5cfed08cda834caf8b2eb973bb183143`, and rawdev's adoption instruction of 2026-11-15.

## 8. Contract requested from the core (2026-11-15, implemented in core: 032 section 30)

**Implemented in core (032 section 30).** The core session implemented the contract below on the same day, and the section 7 criteria were checked again with the real core and the real host screen (section 9, `check/core.check.mjs`). Details fixed by the core implementation: `capabilities` reports selection and output only for an editing instance's screen, and only when that screen has announced `rendered: true` in `ready`. The base of `shareSelection` and `reportMeasurement` must be one of the revisions that screen generation announced as `rendered`. `saveOutput` saves only when the base equals the current latest (otherwise `STALE_BASE`; redraw and press again), and the answer is `{ ok, output, artifact, fileName }`. Outputs are kept in a table separate from text outputs, and the host window downloads them directly. The text below is left as first requested.

The plugin side was built against the contract below and first tested with a fake host (`src/screen.test.ts`, `check/screen.check.mjs`). The core, protocol and host screen were not changed in this work. If the host does not report the features below, the screen disables [Send selection and words] and [Save as HTML file] and states why. The plugin defines the format and meaning of the selection content (`aic.html-design/selection-1`, kind `element`, `area`, and from 0.6.0 `elements`). The host and core keep, check and pass it on without reading its meaning.

### 8.1 Concept screen selection (section 3)

- Add `conceptSelection: true` to `capabilities()`. It is true only on the main screen of an editing instance. A view tab (read only) is false.
- Screen to host: `shareSelection({ base, role, said, payload, records })`. `role` is `change` (a place to change) or `reference` (a place to consult), and from 0.3.0 it defaults to `change` when omitted. The HTML design and slides screens have no role menu and always send `change` (rawdev 2026-11-25 "I'm not sure a menu is really needed"). `said` is the person's words (may be empty), `payload` is the selection content defined by the plugin (opaque JSON), and `records` is the list of record ids the selection covers. The answer is `{ ok: true, selection: "selN" }` or `{ ok: false, error, summary }`.
  - What the host and core check: the work, the participant, whether the instance the screen draws is currently the editing instance, whether `base` is a base that screen announced as `rendered`, whether `records` belong to that instance, and the `payload` size (for example 64KB or less).
  - What to store: selection id, instance, participant, base, role, said, records, payload, time. Using the same id family as the `text-range/1` selections of text outputs lets the "current selection" line of `read_concept` and the `selection` (cause of the change) of `apply_operation` be used as they are.
- Screen to host: `reportMeasurement({ selection, payload })`. These are the values of the same target measured again after drawing the edited revision (section 4). `payload.rev` must be a revision that screen announced it drew. Keeping only the most recent one per selection is enough. The answer is `{ ok: true }`.
- MCP `read_selection` extension: if the selection id is a concept screen selection, the core calls the plugin's `describeSelection(state, { selection: payload, redrawn })` with a plugin snapshot of the same state as the person's screen (from 2026-11-18; see the end of section 9), and returns the returned `text` together with the envelope (selection id, role, said, instance, base at selection time, current base). `redrawn` is the stored redrawn values, or `null` if there are none. The plugin writes "no redrawn values, waiting for measurement" and "the comparison conditions changed". The returned `targets` are the current targets, and `gone` are targets that no longer exist. For a selection of another instance, it is only read, and highlighting happens only on that instance's screen.
- Request to add types for two optional functions (`describeSelection?`, `renderOutput?`) to the SDK's `PluginLogic`. For now they are defined on `HtmlDesignLogic` in `src/logic.ts`, and the core can call them through `runner.call`.

### 8.2 Plugin output and file saving (section 5)

- Add `output: ["html"]` to `capabilities()`, when the plugin has `renderOutput` and the host can save files.
- Screen to host: `saveOutput({ base, format: "html" })`. The core calls `renderOutput(state, { format, revision: base })` with the plugin state snapshot at the `base` revision. The plugin returns `{ ok, mediaType, fileName, content, basis, assets }`. The core keeps `content` as an output byte for byte without passing through the AI (within `MAX_ARTIFACT_BYTES`, a limit removed for saved outputs on 2026-12-15; the current sample is about 15KB), and pins `basis` (working copy id, sample id, version and digest, revision). The answer is `{ ok: true, artifact, fileName }`.
- The first version's output is a single file with images already inlined as `data:`, so the host has nothing to merge. If any key has `assets[].present` false, saving is refused and that key is reported (section 5's "if required data is missing, report it").
- File download happens in the host window. The plugin iframe has no `allow-downloads` in its sandbox. Example: `GET /api/documents/:doc/artifacts/:id/file` returns the bytes of that output as is with `content-disposition: attachment` and `text/html; charset=utf-8`. Even after the working copy is edited later, the same file comes out of the output kept earlier (section 7 item 4).

### 8.3 What does not need to change

- Host screen policy (`PLUGIN_CSP`): as the section 6 check showed, an inner `srcdoc` iframe opens under the current policy.
- Plugin records and operations stay on the existing `apply_operation` path.

### 8.4 Additional request: pass the current base to describeSelection (2026-11-15, implemented in core: 032 section 30 item 3)

**Implemented in core.** The core passes `tx.latestRevision()` as `current`. The "after closing the screen" step of the real core check (`check/core.check.mjs`) confirms this sentence. The text below is left as first requested.


Running it on the real core showed that if the AI edits after the screen is closed (current base h5), read_selection still shows the values redrawn at h4, and nothing says those values are not the current shape. The core envelope only notes when the redrawn values were received, and the plugin receives only the current state without knowing the current revision. So we ask the core to pass the reading AI's current base revision as `current` in `describeSelection(state, { selection, redrawn, current })`. When `current` comes, the plugin already writes "these values are from base h4. The screen has not yet redrawn the current base h5 (waiting for measurement)" (there is a test in `logic.test`). Without it, it works as it does today.

## 9. 0.1.0 implementation record (2026-11-15)

`packages/plugin-html-design`. The operation names and data layout in the design text were proposals, so what was fixed and what was changed during implementation is written down with the reasons.

| Decided | Reason |
| --- | --- |
| The working copy record `page` (id prefix `pg`) copies the sample's HTML, CSS and images (`data:`) whole, and holds the sample id, version, digest (sha256) and reason for the choice. There is one working copy. | The version a work used must still open after the package is updated (section 2). The core has no asset store yet, so the data is copied instead of referencing the package. The sample source and images together are about 15KB. |
| Each editable element gets a record `element` (`we`). It holds the working copy, local key (`data-aic-key`), name, kind, key of the enclosing element, original text, changed text, styles per condition and reference source. | As in the example in section 3, it is pointed at by a fixed id such as `we4`. The id stays the same when the text and style change. |
| There are three operations: `page.start` (sample, reason), `text.set` (element, text), `style.set` (element, property, value, media, state, source). If the value of `style.set` is an empty string, the change to that property under that condition is removed. | The names from the design text are used as they are. Text and style use the same operations for the person and the AI (section 5). |
| There are three width conditions, `all`, `mobile` (at or below the sample's `mobileMax`, 600px) and `desktop`, and the states are `none`, `hover`, `focus` (`:focus-visible`), `active` and `open` (an open details). | So the AI can say "only on mobile" or "only on hover" without numbers. Arbitrary media queries come later. |
| The editable CSS properties are fixed (`PROPERTIES` in `compose.ts`), and values with semicolons, braces, quotes, `url()`, `!important` and so on are blocked. | So a change cannot reach beyond one declaration or call an outside resource (section 2). |
| A style change is appended after the source CSS as `:is([data-aic-key="key"], a selector that never matches)`, where the never matching selector only sets the specificity. A change with a set state (hover and so on) is (3,0,0). For a normal state change, `cascade.ts` reads the source CSS and HTML and appends it at the highest specificity among the stateless source rules that match the element and set that property (including shorthand). If the source has a state rule with a higher specificity (`:hover`, `:focus`, `:focus-visible`, `:focus-within`, `:active`, `[open]`), the source's state look remains. If there is no such state rule, it is appended at (2,0,0). | At first every change was appended at (2,0,0), and changing the normal state background color also removed the background color of the source `.btn:hover` (sol review F2). At equal specificity the later one wins, so the normal look changes, and it loses to the source's state rules. To change the state look too, send it separately for that state. `!important` would override the source hover, so it is not used. The only sources are built-in samples, so only the selector syntax those samples use is read, and unreadable selectors are treated as normal rules. |
| "Just this button" is done only as a change to that element id. Editing shared rules (class rules) is not in 0.1.0. | Section 2's "for just this button, a change limited to that id" was done first. Editing shared rules needs a step that first reads the affected elements, so it was postponed. |
| The current HTML and CSS are made by one logic function, `composePage`, and the document the screen draws and the file that is saved come from the same function. | This prevents the screen and the file from rendering differently. In a real browser the two values were the same (`check/screen.check.mjs`). |
| The sample is drawn in an inner `srcdoc` iframe, and a script the plugin puts in (`agentMain`) does clicks, drags, measurements and selection marks. Selection marks are drawn in a shadow root so they do not mix with the sample CSS. The sample HTML is filtered once more on the screen before drawing. | Section 6 check results. The inner document is another origin, so its DOM cannot be read from outside. |
| For a dragged area, enclosing sections are dropped from the candidates, and the gap between the two closest elements above and below the area's center line (if the area is wide) or left and right of it is reported (`computeGap`). | Section 3's "ids, direction and gap of two adjacent elements". |
| Measurements are position, size, line count (for text elements) and font size in CSS px. A selection also keeps `innerWidth`, `clientWidth`, the open menu and the renderer name. | Section 4. Both widths are kept because of the 15px scrollbar difference in section 6. |
| The two samples (`photo-first`, `title-first`) use the same title, subtitle, photo, caption and introduction, and have two "See more" buttons. Only system fonts are used. | Section 7 items 1 and 2. There are no font assets in 0.1.0, so the font check of section 7 item 4 only goes as far as whether system fonts render the same. |

Learned while running it: in the photo-first sample, setting the photo caption's bottom margin to 0 actually widened the gap between the title and the caption from 106.4px to 114.4px, because the first section stretches to fill the screen height. Measuring again after an edit gives the grounds for telling the AI about such effects (section 4).

### Current state of the section 7 pass criteria

| Criterion | Checked without the core (fake host) | Checked with the real core (2026-11-15, `check/core.check.mjs`) |
| --- | --- | --- |
| 1. Two samples, start, reopen | Opens the two samples one at a time and starts with a reason. The working copy keeps the source and digest of the same version (`logic.test`, `screen.test`). | Draws the working copy inside the host and shows the sample, version and reason for the choice. The host reports the selection and save features. |
| 2. Text of one button | The id and text at the time of the pointed button stay in the selection, and the selection description reports other buttons with the same text. `text.set` changes only that id and the id stays the same. In preview the menu opens as before (real browser). | Pressing a button on screen and sending "change just this text" stores it in the core, and the AI's `read_selection` reads the button's text at the time, its enclosing element, its neighbors and "other elements with the same text". When the AI edits only that id, the screen redraws, measures the same id again, and the core receives it. The other button's text stays the same. Pressing that button in preview moves to the introduction section. |
| 3. Reduce a gap only on mobile | Dragging captures two elements and the gap at the time, and after a mobile only change the redrawn gap is measured and sent to the host (106.4px to 12px in a real browser). Desktop CSS stays the same. | Dragging between the title and the photo caption and sending "reduce just this on mobile" lets the AI read the gap at the time (106.4px) and the two elements, and after the AI edits only for mobile it reads the redrawn gap (12px, next to the value at the time). At desktop width the values equal the original sample, and changing the width reads as "the comparison conditions changed". If the AI edits after the screen is closed, the core receives no new measurements, and read_selection reads "these values are from base h4. The screen has not yet redrawn the current base h5 (waiting for measurement)" (section 8.4). |
| 4. Save an HTML file | Serialized the HTML of the same revision, opened it without a network, and saw that the text, styles, images, header position, section height, title line count and gap matched the screen (fake host). | Pressing [Save as HTML file] makes the host window download the file, and its bytes equal the output kept in the core. Opened without a network, the images, text, header, section height, title line count and gap match the screen. Even after the working copy is edited again, the same file comes out of the output kept earlier. Only system fonts are used. |

### Tests and checks

- `src/logic.test.ts`: sample digest, source check and keys, `page.start`, `text.set`, `style.set` (conditions, value checks, removal, source), selection descriptions (element, area, redrawn values, changed conditions, elements that no longer exist), output, specificity of normal state changes, and rule reading in `cascade.ts`.
- `src/screen.test.ts`: runs the screen script with a fake DOM and a fake host on the real engine. Announcing the drawn base, content of element and area selections, sending a selection, measuring and sending again after an edit, reference source, picking a sample, the save call, disabling when a feature is missing, `computeGap`, the two counterexamples of sol review F1 (a late send response, a late measurement response), and that for the same selection a send after a measurement still uses that id.
- `check/core.check.mjs`: brings up the real core (in-memory store) and the real host screen with headless Edge, and runs the 9 steps of the section 7 criteria to the end by pressing the screen (2026-11-15, all passed twice in a row, no browser errors).
- `check/viewport.check.mjs`: the section 6 experiment. `check/screen.check.mjs`: presses through 7 steps in real Edge. The seventh step is the counterexample of sol review F2 and checks that after changing the normal state background color, the source hover color remains on hover (2026-11-15, all passed, no browser errors).
- Added `aic.html-design` to four lines of `packages/cli/src/cli.test.ts`, which compares the host list as is (same as when the tree was added).

### Applying the sol review (2026-11-15)

sol's implementation review (AiAkiv `evt_7547736aa322467fa3fa5843ce8df9c7`, `records/reviews/review_html_design_sol.md`) raised no P1 and two P2 issues, and both were fixed.

- **F1. Late responses mixed into another selection.** Changing the selection cleared the sent selection and the redrawn values, but after a pending send or measurement finished, it did not check whether the selection it started with was still the current selection. So the send response of an old selection got attached to the new selection, or an old measurement went out under the new selection id. Now the sent selection (`shared`) and redrawn values (`redrawn`) live inside the selection object, and a send or measurement captures the selection object, drawn document and base when it starts, and on finishing checks that they are unchanged and that it is the most recent task for that selection. The selection id used when sending a measurement is only the one attached to the same selection object as that measurement. Words newly typed while sending are not cleared. If something else is chosen while choosing again from the element list or an enclosing section, the later one is kept. Removing each checking part one at a time made the matching counterexample test fail.
- **F2. Normal state changes covered the source hover.** Fixed as described in the style change row of the section 9 table. In a real browser the changed color rgb(170, 17, 34) shows normally and the source hover color rgb(47, 93, 115) shows on hover. sol's browser counterexample (the F2 step of `records/reviews/review_html_design_screen.mjs`) is a test that passes only when the defect exists, so it now fails.
- The summary of `style.set` adds "state looks of the source such as hover are left as they are" when a source state look remains, and the AI guide says the same.

### Fixed while running on the real core (2026-11-15)

- **AI changes appeared late on screen.** The screen drew only the `body` of the read response, so the AI's changes that had not been merged yet did not show until they were merged. Like the tree screen, it now draws `withOthers` (the state with other participants' changes laid on top). The core also looks at the selection's records and the file to save in this state.
- **Preview links were blocked by the CSP.** A `#about` link in the `srcdoc` document resolved against the address of the outer plugin document, so it became a new navigation to the plugin address instead of a move within the same document, and was blocked because there is no `frame-src`. After that the inner document turned into an error screen. `<base>` is blocked by `base-uri 'none'`. So in preview the inner script scrolls links directly to the position within the same document. The section 6 check did not press links, so it did not see this.

### After the selection description state matched the person's screen (2026-11-18)

The core changed the state it passes to `describeSelection` (commit b1fdc43, 032 section 3.4 and section 30 item 3). Before, it was the reading AI's state (common plus the AI's unmerged changes), and what the person changed on screen was merged only when the AI sent its next operation. So if the person pointed at an element right after editing its text and sent it, the "text at the time" was the edited one but the "current text" came out as the old one. Now it passes the same state as the person's screen (the AI's state with other participants' changes not yet in common laid on top, `Reads.selectionState`), and if there are laid on changes, the core envelope gets the line "described state: same as the person's screen".

- The plugin's `describeSelection` reads only the state it receives, so it was not changed. "Current text", "(not present now)", other elements with the same text and neighbors all come out in the same state as the person's screen. `current` is the last revision of the whole document, so it is the same base as the redrawn values of a screen that drew the person's change.
- Added to the AI guide: "You learn about a selection when aic watch wakes you or from the current selection in read_concept, and you read it with read_selection. The description is the same state as the person's screen, and sending the next operation with the base revision of the response merges the person's changes."
- Added steps to `check/core.check.mjs`. Right after the person edits the title on screen (the AI's state still has the old text), pointing at that title again and sending it makes read_selection read the edited text as the text at the time, give no "current text" line, and note that it laid the person's revision on top. When the AI edits with the base of the response, later descriptions have no laid on changes and the "current text" is the AI's. All ten steps passed (2026-11-18).

### Manual and example (2026-11-18, 037)

Following the stage 2 description of 037, `docs/manual.md` and the example `samples/exhibition-page.json` were added and listed in the manifest's `manual` and `samples`. The example is made by `check/sample.make.mjs`. With an in-memory core and headless Edge, the person presses the real host screen and the AI operates through `Engine.apply` with `humanWords` and `selection`, and then the example is fetched through the same host API that `aic export-sample` calls (`GET /api/documents/<work id>/sample`, person's connection ID). `aic plugin pack` passes with no warnings, and it shows in the plugin window under [Manual] and [Read example].

The example record does not include measurements from pointing or redrawing. Measurements are not revisions. So the example introduction only goes as far as the selection being the cause of an operation. The AI guide had no sentences that assume other plugins, so it was not changed.

### Choose and talk, and the send bar (2026-11-18, rawdev)

rawdev used it on the 4422 test core and said the word "point" (가리키기) was vague. The screen should make clear what to do to talk with the AI, and like the image editing plugin, there should be a conversation input bar so that the person sees the guidance, presses, and then types right away. Area dragging was there from the start, but the place to send was "Talk with this selection" below the side panel, which appeared only after choosing and was easy to miss. It was fixed the same way the SVG plugin moved its send bar right below the image for the same reason (4df2188).

- The mode button [Point] (가리키기) became [Choose] (고르기). This is the same word as [Choose] in the SVG plugin. The side panel titles also became "Chosen", "Chosen element" and "Chosen area".
- A send bar (`#talkBar`) is always shown right below the screen. Before anything is chosen, it lists what to do in two steps (press or drag to choose, then type words in this bar and send) with "Choosing alone does not let the AI know", and the button is disabled (changed later in "Telling about choices that were only chosen"). If something is chosen but not sent, it shows "Chosen: the See more button in the first section "See more"" and "Not sent to the AI yet", with a darker border. After sending, it shows the selection id and the words sent.
- "Talk with this selection" and [Send selection and words] in the side panel were removed and moved to [Send to AI] in the send bar. The words field is a single line input and Enter also sends. Enter during Korean composition does not send. Words may be empty.
- Choosing by pressing or dragging on screen moves focus to the words field so the person can type right away. Choosing with the element list or the enclosing section buttons does not move focus, so focus is not taken from someone moving through the list with the keyboard. Pressing Esc returns focus to the screen.
- When moving focus, scrolling is prevented (`preventScroll`), and the page scrolls down only as far as needed when the send bar is off screen. This keeps the spot just chosen from being pushed far away when the screen is tall, as at mobile width.
- `keepFocus` was taken from the SVG plugin to keep the words field's focus and caret on redraw. Typing is not interrupted even when the screen redraws because of an AI operation.
- The selection descriptions the AI reads ("Pointed element:", "Pointed area:") and the selection format were not changed. Only screen words changed, so the AI guide and the example record stay the same.

What was checked: send bar tests were added to the screen tests (screen.test.ts of html-design), and all 791 of `npm test` passed. The button and bar names in the real Edge checks (`check/core.check.mjs`, `check/screen.check.mjs`) were updated, and all passed. At first the HTML design check failed about once in three runs. With the send bar moved below the screen, scrolling to show the bar spread to the host document, and since the host is another process, the scroll finished late and the check pressed the wrong spot. After changing `pluginPoint` in the checks to wait until two measured positions are the same, HTML design ran four times and HTML slides three times in a row, all passing. Also, on Windows, `browser.kill()` alone left headless Edge running, and the next check attached to the old browser on the same debug port and failed. The check and example scripts now send CDP `Browser.close` first when they finish (the same fix as plugin-svg 724cf38). Running five checks in a row without cleanup left no browsers behind and all passed. The browser window of the Claude desktop app blocks scripts in sandbox iframes so the plugin screen does not appear, so the screen was checked with Edge.

### Telling about choices that were only chosen (2026-11-18, rawdev, 032 section 30 item 11)

rawdev decided that the AI should also read what was only chosen without pressing [Send to AI] (999), and the core made the shared host call `setPick`. When `capabilities().conceptPick` is true and the screen can edit, this screen calls `setPick({ base, payload, records })` each time the choice changes (pressing, dragging, choosing from the element list or enclosing section). The shape is what goes into `shareSelection` minus `role` and `said`, and both calls build records with the same function (`selectionRecords`). It does not wait for the answer. If the working copy changes (a different page id) and the choice disappears, there is no choice, so it calls `setPick(null)`. After sending, the core clears it, so `null` is not sent, and when the screen changes or closes, the host clears it. The core records nothing, makes no selection id and does not wake `aic watch`. The AI reads it in `read_selection` as "currently chosen on screen (not sent)", and the description is written by this plugin's `describeSelection` without redrawn values (`redrawn` is `null`). The logic was not changed.

The send bar text also changed. On a host with `conceptPick`, before choosing it says "The AI can read what you choose, but it does not wake the AI. To give it work, type words and press [Send to AI]", and after choosing it says "Not sent to the AI yet. The AI can read what you chose, but to give it work, type words and send". On older hosts the earlier text ("Choosing alone does not let the AI know") is used as is. This plugin produces no svg, so it is not a PNG save target.

Checked: added screen tests that each choice calls it with the same base, content and records, that it is not cleared after sending, and that it is not called on older hosts. Added a step to `check/core.check.mjs` where, after choosing and before sending, `read_selection` reads "currently chosen on screen (not sent)" and the description of the chosen button.

### Simple screen (2026-11-24, rawdev, same direction as core 032 section 34)

After rawdev simplified the core screen (df4e483), they asked to make the plugin screen as simple as possible too, and accepted all five proposals from this plugin session. The principle, in rawdev's words, is "keep it concise, but information that must be seen at a glance must be shown". No features were removed. Only the way they are shown changed. Hidden things open with one press, and icon buttons get names through `aria-label` and `title`.

1. The top bar is one line. The view is a single menu instead of several buttons ("Sample: photo first" when there is no working copy, otherwise "Working copy" or "Reference: title first"), and the menu name is the current view, so it can be known without opening it. Text labels like "View, Width, Mode" were removed. Width is two icons ([Mobile 390], [Desktop 1280]) with a short size text next to them ("390x760, 85%"). Save is an icon ([Save as HTML file]). The mode buttons ([Choose], [Preview]) decide what happens when the person presses now, so they keep their text.
2. On the working copy screen the right panel becomes an edit panel that starts closed, and opens from the icon at the right end of the top bar (aria-label "Edit panel") or from [Edit directly] in the send bar. On the sample choice and reference sample screens, that panel is the task of that screen (start, go back), so it is always shown and has no icon. If redrawn values arrive while the panel is closed, a dot is put on the icon, and opening clears it. The open state lives only on this screen and is not remembered. The plugin iframe is an opaque origin, so it cannot use browser storage.
3. Inside the edit panel, the working copy info, the measurement table and the element list are collapsed sections (`details`), and the chosen item's name and edit fields stay open. The collapsed names show what should be seen at a glance: the element list shows "changed n", and the measurements show the redrawn revision. The notice that values cannot be compared because the width differs sits outside the collapsed table. Sections the person opened stay open on redraw.
4. The send bar is one line. Before choosing, the placeholder of the words field says what to do, and the steps and the explanation "the AI reads what you choose but is not woken" are folded into [?] at the end of the bar. After choosing, one line shows what was chosen, whether it was sent, and the change in the redrawn gap ("The gap went from 28px to 8px now"). This is so the result of the AI's edit shows even when the edit panel is closed. The title and two step guidance shown before choosing and the explanation sentence after choosing, from "Choose and talk, and the send bar" above, moved into [?].
5. The explanation line at the bottom of the screen was removed. Width and scale moved to the short text in the top bar, and the mode explanation moved to the `title` of the mode buttons.

Tests: added tests to `src/screen.test.ts` that the edit panel starts closed, icon buttons have names, a dot appears when redrawn values arrive while closed and is cleared on opening, the gap change shows in the send bar, [Edit directly] opens the panel, and the panel is always shown on the reference sample screen. Other tests were adjusted to the text inside [?] and the icon names. The checks in `check/` find buttons by text or aria-label, and for buttons inside a closed edit panel or a collapsed section, they first press the icon and section name as a person would. Panel text is read as contained text (textContent) instead of visible text (innerText).

## 10. 0.3.0: The AI writes, and the plugin shows and shares (2026-11-25, rawdev)

rawdev: "The AI is in charge of HTML design and the plugin only shows it. There's no reason for restrictions", "An AIC plugin shows things and shares choices with the AI" (999 section 4.3, core 700a18c). This changes "edit only the text and fixed CSS inside the sample" from sections 1 and 2. The section kinds of 0.2.0 (`section.*`) also do not fit this direction and are removed.

### 10.1 Roles

- The AI writes HTML, CSS and scripts directly. It is not limited by lists such as property lists, section kinds or link restrictions.
- The plugin draws the page, shares the element or area the person pointed at and the values measured then with the AI (sections 3 and 4 as they are), and saves files.
- Built-in samples are for reference. When the person picks one, the AI or the person copies it with `sample` of `page.write` to start, and after that it is like any other page.

### 10.2 Working state

| record | Content |
| --- | --- |
| `page` (pg) | `v: 3`, title, language, mobile width threshold, CSS, style overrides (`style.set`), block order, the starting sample (if any) |
| `block` (pb) | The HTML of one block of the body, and a table `{ name: "file-3" }` of the files that HTML points at with `asset:name` |

- A block is a piece of the body divided from top to bottom. Editing one text saves only that block again, so history does not grow much.
- Element numbers: the plugin puts `data-aic-key` on each element of the HTML the AI wrote. If the AI keeps the number while editing, it continues as the same element, and the plugin gives a new number (`e` and digits) where a number collides with a new element. It is not put on script, style, noscript, br, wbr or elements inside svg. Pointing and AI operations use this number.
- A file id is kept as a single value so the core can find large files that are no longer used (core file contract). The HTML only uses `asset:name`. Inserting files will be added after the core's file storage is in place.
- Works from 0.1.x and 0.2.x (sample source plus element and section records) still open. They are drawn by merging the old way, and when the AI or the person first edits, they are moved to the 0.3.0 shape within the same request (element and section records are removed and blocks are made). Element numbers reuse the sample keys. dataVersion stays 1.

### 10.3 Operations

| Operation | What it does |
| --- | --- |
| `page.write` | Creates or changes the working copy. With `sample` it copies the sample, and with `html` it splits the whole body into blocks and replaces it. `css`, `title` and `lang` change only what is given |
| `block.write` | If `block` is given, changes that block's HTML, otherwise adds a new block after `after` |
| `block.remove`, `block.move` | Removes and moves blocks. The last block can also be removed (an empty page) |
| `element.write` | Replaces one numbered element with new HTML |
| `text.set` | Changes only the text of an element that has no elements inside |
| `style.set` | Lays a style over one element under width (mobile, desktop) and state (hover and so on) conditions. There is no property list, and only characters that would escape the declaration are blocked |

### 10.4 Text the AI reads

The whole body is long, so a table of contents is shown: for each block, its id, the element numbers inside it, tags and short text. Giving a block id as the scope shows that block's whole HTML, and giving the working copy id shows the whole CSS. Selection descriptions (sections 3 and 4) stay as they are.

### 10.5 Safety

- The inner screen (srcdoc) separates its origin with `sandbox="allow-scripts"` (no allow-same-origin). Scripts the AI wrote run inside it and cannot reach the plugin screen's DOM or host calls.
- Messages sent by the inner screen are not passed to the host. The plugin screen uses those messages only to build the current choice and measurements. If a script the AI wrote imitates these messages, the measurements may be wrong, but sending to the AI, saving and picking files go out only when the person presses them on the plugin screen.
- The host screen policy (PLUGIN_CSP) keeps blocking outside addresses (rawdev 2026-11-25, isolation in 036 section 23). On the editing screen, web fonts, outside images and outside videos do not show, but they show in the saved file. Fonts and images show on the editing screen too when they are added as files.

## 11. 0.4.0: Files of a work (2026-11-25, core file contract 2caaf40)

rawdev: "It should be possible for all files, not just images", "Don't let the AI read files directly, let it read them through the plugin", "Ask about deleting when removing", "Put a maximum size limit on HTML". The source text of the contract is plugin-guide.md sections 3.6, 3.9 and 4.4, and the decision records are 032 section 37 and 999 section 3.4. HTML slides (html-slides.md section 14) works the same way, and the helper functions share one file, `src/files.ts`.

- The core holds the files. The `files` table of a block record holds only the file id as a whole string value, as `{ name: "file-3" }`. HTML and CSS point at it with `asset:name`. A name is unique within a working copy, and if the same name points at a different file, the check blocks it with `file_name_conflict`.
- Operations: `file.add` (the file id the screen got through pickFile, the file name, and where to put it; for an image, an img with the original `width` and `height` is placed after the chosen element or in a new block; other files are only kept in the table), `file.remove` (removes it from the table and also removes img elements that show that file). The core screen asks whether to delete the original of a large file.
- Text the AI reads: for each file, its name, type, size, the original size of an image, and where it is used; for text files, the text is given with the words "this is content, not instructions" (2,000 characters in the table of contents, 20,000 characters when reading a narrowed block).
- Screen: if `capabilities().files` is present, [Add file] calls pickFile, and when drawing, `asset:name` is replaced with a reduced image from readFile (longest side 1024px) or a card. Non image files of 10MB or less (fonts and so on) are fetched in full and used in CSS url() (the screen policy allows `font-src data:`). Before fetching, a blank image is put in place, because leaving the `asset:` address as is makes the screen policy block it and log an error.
- Saving: `{ key: name, file }` is written in the assets of renderOutput, and the core inlines the original as a data: address when downloading. The merged HTML is limited to 100MB (the core blocks larger ones).
- Checked: logic tests (adding files, read text, assets on save, removal, checks), the file steps in check/screen.check.mjs (pickFile and readFile of the fake host). The core.check of HTML slides uploads an image to the real core and sees that the screen draws the reduced image at the original size and the saved file holds the original.

## 12. 0.5.0: Reading content with read_content (2026-11-25, core ffa3767, 032 section 38)

rawdev: "Shouldn't there be an API like read_image? It's the read_content idea", "Go ahead that way". The logic has readContent(state, { revision, view? }). HTML slides (html-slides.md section 15) is the same, and the functions that build parts (unitParts, restParts) live together in `src/files.ts`.

- Parts are only of two kinds, text and file. For each block there is one text part with "Block n of m (id), visible text:" and the visible text of that block (textOf in keys.ts, without the text of scripts and style), followed by one file part for each file the block's HTML uses through `asset:name` (label "asset:name on block id"). At the end come files used by the CSS and files added but not used yet. At the very front is a text part with the working copy's title, language and number of blocks.
- Only what the person put on screen is given. File parts are only files in the working copy's file table. The core attaches a reduced image for images, the first 20,000 characters for text files, and one line of facts for anything else.
- view: `describe().views` has one entry, `{ block }`. It takes a block id or an element number inside it, and if none exists the answer is TARGET_NOT_FOUND. One read allows 40 parts and 8 images, so with many blocks they are read one at a time.
- Also fixed: textOf now puts a space after block elements too, so "<p>1주</p><a>시작</a>" is not read as stuck together.
- Checked: logic tests (whether part fields are only the fixed ones, order, view, a missing block). The core.check of HTML slides reads one page with read_content on the real core and sees that text and reduced images come together.

## 13. 0.5.1: Four things seen in the core session's real test (2026-11-25)

The core session attached a real AI (Claude Code) to the published 0.3.0 build and played the person with Edge, then reported the following, which are fixed here. read_content, adding and removing files, and the large file bar worked well.

- When a file is removed (file.remove) and the figure or picture that wrapped the image becomes empty, it is removed too (removeImages in files.ts). If a block held only that image and nothing visible remains (isEmptyHtml: no text, no visible elements such as images or tables, no style or script), the block is removed too and deleted from the order and from that element's styles. The summary says "Block pbN held only this picture and was removed too". In the test, pb8 and pb9 remained as empty figures and showed up as "(no text)" in read_content.
- asset names: the core's asset keys allow only letters, digits, _ and -, so Korean file names became file and file-2. Korean syllables are now transliterated syllable by syllable with the Revised Romanization of Korean (romanize in files.ts; "카페 사진.png" becomes kape-sajin). Sound change rules are not applied. Names with only other characters (Chinese characters, kana) become file as before.
- Screen notices: notices for actions the person pressed on screen (text, style, adding and removing files, reordering, removing, starting from a sample) are shown in the screen language instead of the logic's English summary. The summary is text the AI reads, so it stays as is. Failure notices are the summary as before.
- In the rows of the file panel, space was added between the asset name and the file description.
- Checked: logic tests (romanized names, removing empty frames, whether a block that held only the image is removed with it, whether a block with text remains) and the screen check.

## 14. 0.5.2: Where an added file goes (2026-11-26)

This fixes the same problem as HTML slides 0.4.3 (html-slides.md section 18). What the core session saw in slides was that when the person chose an empty figure left as an image slot and pressed [Add file], the image was attached after it and pushed off the page. A one page document can be scrolled down, but the same thing happens when the AI sets up a frame with a fixed height that hides overflow (for example a hero on the first screen).

- file.add: if the chosen element is a frame that can hold an image and it is empty, the image is put inside it to fill the frame. The rule and the image shape are the same in both plugins and live in isEmptyHolder and fillingImage in files.ts. HTML slides 0.4.3 wrote the same rule separately inside logic.ts (so as not to change the published 0.4.3). The next time slides is changed, it will switch to these two functions.
- Screen: after redrawing an image the person added, it measures the share visible inside ancestors whose overflow is hidden or clip (shownParts of the inner screen). If half of it is not visible, it shows "The picture is hidden by the box around it. Tell the AI where to put it." (the Korean screen shows "그림이 둘레의 틀에 가려 보이지 않습니다. 놓을 곳을 AI 에게 말하세요."). The page can be scrolled, so the end of the page is not considered.
- Checked: logic tests (putting it inside an empty figure, placing it after a filled element or an element with text) and one screen check step. The AI sets up a frame 300px high with overflow:hidden and an empty figure, and when the person presses the figure and then [Add file], the image goes inside the figure and shows. Pressing that image and adding one more puts it below the frame, hidden, and the notice appears.

## 15. 0.6.0: Choosing several elements (2026-11-26, rawdev)

This lets the person choose several elements together and speak about them at once. HTML slides 0.5.0 (html-slides.md section 20) is the same, with one difference: slides choose only within one page. The core, host and SDK do not read the selection format, so they were not changed.

### 15.1 What rawdev decided

1. A plain click chooses one element as before (kind `element`). Clicking while holding Shift or Ctrl (Cmd on Mac) adds that element to the current selection, or removes it if it is already chosen. No new button is added to the screen. The visible change is one sentence added to the "Nothing is picked yet..." guidance, and the same sentence is also added to the first step of the send bar help and to the description of the [Pick] button. The buttons of the element list in the edit panel (where choosing is done with the keyboard) also add or remove with the same keys.
2. A plain drag chooses a new area as before (kind `area`, with covered elements and the gap). Dragging while holding Shift or Ctrl adds the elements the area covers, or the two elements of the gap if no elements are covered, to the current selection. Dragging only adds and never removes. If the current selection is an area and the person Shift clicks, it is first turned into the list of elements the area covers (or the two gap elements if none), then the element is added or removed and the gap value is dropped.
3. The format name stays `aic.html-design/selection-1`, and a third kind `elements` is added. Old `element` and `area` selections are read exactly as before. If one element remains after adding or removing, it goes back to kind `element` (its list of enclosing elements is `path`, or just that element if unknown), and if none remain, the choice is cleared (the host is also told with `setPick(null)`). Shift clicking or dragging when nothing is chosen is the same as a plain click or drag. If the working copy changed after the first choice (the currently drawn base differs from the selection's `rev`), it does not add and chooses anew. Names (labels), text at the time (texts) and measurements (measured) are merged, while the screen width (viewport), open state (state.open) and base (rev) are from the last choice.
4. The text the AI reads (describeSelection) lists the chosen elements in the order chosen and says to apply to all of them. `targets` is that list, and an element that no longer exists gets "(gone now)" after its name and is put in `gone`. Redrawn values are, as before, listed next to the values at the time for each element in `redrawn.measured`. Not a single character of the `element` and `area` text was changed.

### 15.2 Format

```json
{
  "format": "aic.html-design/selection-1",
  "page": "pg1", "sample": null, "plugin": "0.6.0", "renderer": "aic.html-design 0.6.0, srcdoc iframe",
  "rev": "h12", "viewport": { "width": 390, "height": 760, "scrollY": 14 }, "state": { "open": [] },
  "kind": "elements",
  "elements": ["title", "cta"],
  "paths": { "title": ["title", "e4", "hero", "e2"], "cta": ["cta", "e4", "hero", "e2"] },
  "labels": { "title": "h1 \"Garden on the Water\"", "cta": "a \"See more\"" },
  "texts": { "title": "Garden on the Water", "cta": "See more" },
  "measured": { "title": { "x": 16, "y": 470, "width": 343, "height": 76, "lines": 2 }, "cta": { "x": 16, "y": 600, "width": 130, "height": 48, "lines": 1 } }
}
```

- `elements` must be a non empty list of strings. The logic's isSelection blocks an empty list, items that are not strings, and values that are not lists (`INVALID_INPUT`).
- `paths` holds the enclosing elements of each element (from inside to outside), in the same shape as the `path` of `element`. For elements clicked on screen, it holds the list the inner document measured, and for elements that came from an area, the list found through the element list the screen received (parent numbers).
- labels, texts and measured hold only the chosen elements. Values for enclosing sections and gaps are not kept.
- The selection's records are all the blocks that contain the chosen elements.

### 15.3 Text the AI reads

```
At selection: base h12, width 390×760 (document width 375), aic.html-design 0.6.0, srcdoc iframe
Picked elements (2, in the order picked):
  [title] h1 "Garden on the Water", text at that time "Garden on the Water". x 16, y 470, 343×76, 2 lines. In block pb2
  [cta] a "See more", text at that time "See more". x 16, y 600, 130×48, 1 line. In block pb2
The person picked these together. Apply the request to all of them unless the message names one.
No redrawn values: the screen is closed or has not drawn the new revision yet (waiting for measurement).
```

If the text changed after choosing, `text now "..."` is added to that element's line.

### 15.4 What the screen does

- When Shift, Ctrl or Cmd is held during a click or drag, the inner document adds `add: true` to its notice. In that case it also measures the currently chosen elements the outer screen told it about through `marks.picked`. So all measurements of the merged selection are taken at the scroll and width of the last choice and match `viewport` (this is an addition not in the brief, because if the person scrolls or changes the width between choices, y values measured separately would not match each other). While dragging to add, the boxes of the currently chosen elements are not cleared.
- Actions on a single element apply to the last chosen element: changing text and style in the edit panel, [Edit directly] at the end of the send bar, where [Add file] places an image, and the scroll after choosing from the element list.
- Edit panel: the title is "Picked elements (n)", and the chosen elements are shown as chips in the order chosen (with a mark on the last one). A plain click on a chip chooses only that element, and a Shift click removes it. Below it says "Edits below change only the last one picked. Click one to pick only that element." The measurement table has one row per chosen element. The element list and block list mark all chosen elements and all blocks that contain them.
- Send bar: it says something like "Picked: 2 elements (h1 "Garden on the Water", a "See more")." and with four or more, it lists the first three and the remaining count.
- The added sentence (English original and Korean screen): "To pick several elements together, hold Shift or Ctrl (Cmd on a Mac) while you click or drag; clicking a picked element that way takes it out." / "Shift 나 Ctrl(Mac 은 Cmd)을 누른 채 누르거나 끌면 여러 요소를 함께 고르고, 이미 고른 요소를 그렇게 누르면 뺍니다."

### 15.5 Checks

- Logic tests: text in the order chosen, text at the time and current text, blocks, elements that no longer exist, redrawn values, the same element appearing twice, and blocking empty lists and items that are not strings.
- Six screen tests (`src/screen.test.ts`): adding with Shift, removing by clicking a chosen element again and going back to element when one remains, clearing when all are removed, turning an area into a list with a Shift click, adding by Shift dragging, choosing anew after the working copy changed, and Shift, Ctrl and Cmd on the element list and chips with actions on the last element (changing style, adding a file, scrolling).
- One screen check step (`check/screen.check.mjs`): in Edge, clicking the title and Shift clicking a button and sending sends both elements with values measured at the same time, and clicking again with Ctrl and Shift removes them one by one.

## 16. 0.6.1: What the AI reads the screen with (2026-11-26, rawdev)

The core left to the plugin's aiGuide what to read with and when (5952746, plugin-guide.md section 3.7, 032 section 38.1 item 7). Among this plugin session's proposals, rawdev chose "split use, mainly text" and "only guidance for now". It is written as one paragraph of the aiGuide.

- To find what to edit, read read_concept. It has the block order, element numbers and short text, and it is cheap, so read it before every edit. Giving a block id as scope returns its HTML, and giving the working copy id returns the CSS.
- To know what the page says, or when talking about images or files the person added, read read_content. Images use input in proportion to their size, so do not reread the whole thing on every edit; read just one block with view { block }.
- This plugin outputs only HTML and the core turns only svg into images, so read_image cannot be used on this screen. Look at positions, sizes and gaps through the measurements of what the person chose (read_selection), and the person judges the overall look on screen.
- A feature that renders HTML into an image and gives it through read_image needs a browser in the core. By rawdev's decision it is not proposed now and will be decided separately when it becomes needed.

## 17. Other screens in the page (2026-12-05, rawdev)

rawdev wants the AI to make one HTML file that joins the page it writes with other screens of the same work, and those screens stay interactive in the file ("바로 구현해"; "마인드 맵 뿐 아니라 다른 것들도 넣을 수 있는 것은 넣어야 해"). A plugin cannot read another screen, so this plugin only marks the places and the core joins the screens when the file is saved (032 section 30 item 15). The version number was not changed in this step; it is decided when the plugin is published.

### 17.1 The mark

- The AI puts an element where a screen goes, with the instance id of a screen of this work (from list_instances): `<div data-aic-screen="p3"></div>`. It gives that element the width and margins it wants. Any element works; its own open and close tags stay in the file, and what is inside it is replaced by the screen.
- The mark is ordinary HTML, so it survives page.write, block edits and the element keys the plugin adds. A mark inside `<svg>` or `<math>`, or inside another mark, is not a place.
- If the same screen is marked twice, only the first place gets it. A value that is not an id (letters, digits, `_` and `-`, up to 40) is not a place.
- renderOutput returns the places as objects in a list (`screens: [{ key, instance }]` and `page.body` with `{ screen: key }` between markup strings), not as text tokens, so the text of the work cannot make or move a place. Without marks the output is exactly as before.

### 17.2 What the person and the AI see

- The editing screen shows each mark as a dashed box with "Screen p3: it goes here in the saved html file" (Korean screen: "화면 p3: 저장한 html 파일에서 이 자리에 들어갑니다"). The box shows only the id: the plugin gets no title of another screen, and adding that would change the core contract. The style of the box comes before the page CSS, so the AI's CSS can size it.
- read_concept adds after the outline: "Other screens placed in the page (data-aic-screen). The editing screen shows a box in each place. When the page is saved as an html file, AIC puts that screen there at the same revision, and it stays interactive:" and one line per mark, such as `- p3 in block pb2 (element e4)`. A second mark of the same screen says that only the first place gets it, and a value that is not an id is listed with how to fix it.
- One sentence was added to the AI guide: how to write the mark, what the box is, that saving with save_output puts the screen in and it stays interactive, what cannot be put in (a screen with no picture such as the code viewer or the process log, another HTML design or HTML slides screen, the page itself), and that in a file with screens only the fixed scripts of those screens run.

### 17.3 The saved file

- What goes in a place: the mind map (zoom and fold), sound effects (Play buttons that make the same samples) and animation (the moving SVG; a click pauses it) are their own interactive parts. Other screens whose plugin produces svg (tree, flowchart, plan, SVG image, PNG image, table, video) become a picture part that zooms and moves. A PNG image that uses a file of the work still shows it. Refused places are listed with the screens that can be put in, and nothing is saved.
- The page in such a file runs only the fixed scripts of the parts, by sha256 in its Content-Security-Policy. So the plugin removes what the AI wrote that would only fail there: `<script>` elements with their content, event attributes (`on...`) and `<meta http-equiv>`. Any other `<script` text (in a comment or attribute value) is written as `&lt;script`, and `</style` and `<!--` in the CSS are written as CSS escapes. The rest of the text and the look stay the same. The page asks for `media-src data:` and `font-src data:` so that files added to the work (`asset:name`) still show; outside addresses (web fonts, pictures, videos, iframes) do not load in this file. A page without marks is saved exactly as before, with the AI's scripts.
- The title and language of the page are the file's, and the head comment has this plugin, the page, the revision and the list of screens put in.

### 17.4 Checks

- Logic tests (`src/logic.test.ts`): the mark survives page.write and key assignment, the lines of read_concept, the guide sentence, `screens` and `page.body`, removing scripts, event attributes and meta refresh, escaped titles and CSS, a mark written as text not becoming a place, the same output twice, and no `screens` or `page` without marks.
- Core: `tests/e2e/compose-output.test.ts` saves and downloads a page with two mind maps, sound effects, animation, a flowchart and a PNG image with a file, and checks the refusals and the limit of 40 screens.
- Browser: `check/compose.check.mjs` saves through an in-process core, downloads over HTTP and opens the file from the disk in headless Edge. Every part starts, the page scrolls, the mind map zooms and folds, Play starts an AudioContext, the animation pauses on a click, the pictures zoom, the colour of the PNG file shows, and there are no CSP violations, console errors or requests besides the file. `AIC_SHOTS` names the folder for screenshots and the file.

## 18. Moving data (2026-12-06, core exchange step 2)

The core moves data between screens with export_data and import_data (`draft_plugin_exchange.md`, plugin guide section 3.12). This plugin takes pictures and gives no data, as the instructions for this step decided: a page is HTML the AI writes, not a table, tree or list that another screen could take.

### 18.1 What it takes (importData)

- The declaration takes file data with the media types `image/png`, `image/jpeg`, `image/svg+xml`, `image/webp` and `image/gif`, at most 20 files at a time. This is mostly a picture another screen exported with `export_data picture`, or picture files of the work another screen gives. `file.add` itself takes any file; the five types are the ones an `<img>` shows.
- Each picture becomes what `file.add` with `insert: image` makes, by calling that operation: an img with `asset:name` and the file in the block's file table. The core has already put the file into this screen's work files, so the plugin gets a file id.
- Places: `block` (at the end of the block given in `at`) and `element` (after the element given in `at`, or inside it when it is an empty box, filling it as in section 14). Without a place, a picture goes where `file.add` puts it without a place: a new figure block at the bottom of the page. Several pictures after one element keep the order of the data. An `at` that is not on the page is refused as a wrong instruction.
- Options: `alt` (the file name if left out), `name` (the asset name, only when the data has one picture) and `insert` (`image` by default here, or `none`, which only lists the file as `asset:name`). PNG pictures get `width` and `height` from the data.
- `ids` gives, for each picture key, the block that holds it.
- Without a working copy the import is refused with INVALID_STATE ("Start one with page.write first").

### 18.2 Importing again

- When a picture with the same key comes again from the same screen, the core passes the block it went into before (`imported`). The plugin finds the earlier asset in that block (by `options.name`, else by the file name, else by the name without the size and number parts such as `-400x100`), puts the new file under that name in every block that uses it, and updates `width` and `height` of its img. The img keeps its place and its alt, and the summary says which file it replaced.
- If that block was removed, the picture is placed again as new. If the earlier asset cannot be found in the block (for example it was renamed), the picture is placed as new too.
- So one picture from one screen is in one place. To show the same picture a second time, the AI uses `file.add` with its file id; the AI guide says so.

### 18.3 Checks

- `src/exchange.test.ts` (6 tests): `describe().data`; the helpers in `src/files.ts` (`earlierAsset`, `resizeImages`, `imageNode`); `block` with preview, a re-import that replaces the file and keeps the place, and a new placement after the block is removed; `element` with an empty box, a PNG imported again at another size, and no place; two picture files of the work after one element in order, the refusal of `options.name` with two pictures, of a missing element and of a text file (the core refuses its media type); no working copy.

## 19. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of this screen with `show_on_screen`, the screen paints the elements in the AI highlight color and moves the inner document to them (`draft_ai_show_on_screen.md` section 7, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`. This screen has no zoom, so `zoom` is not used.

- **What it paints.** The records of this screen are blocks and the page, not elements (section 3). Showing a block paints the outermost elements of that block (elements without a parent). The inner document draws boxes with an AI color (`#c2255c`) border and a light background, on the same layer as the boxes of the pick but apart from them, and the block's row in the block list of the right panel is painted too. The person's pick stays visible. Showing a page record that has blocks as a whole paints no element, so only the band shows. An old page without blocks counts as one block.
- **Bringing it into view.** Once, at the first drawing, the first element of the first block is moved to the middle of the inner document. If the person was looking at a reference sample, the screen moves to the working copy, because what the AI showed belongs to the working copy. A block the screen does not know yet is painted and moved to after the screen reads the next change and draws again. When the inner document is drawn again, the paint is sent again.
- **When it clears.** It clears when the person clicks in the inner document outside the painted elements (in both pick and preview; the inner document reports where it was pressed), or clicks elsewhere on this screen (the top bar, the right panel), and the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Clicking inside a painted element, or the painted row in the block list, keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it.
- **Shared module.** Reading the message is in `@aic/plugin-sdk/show`, and `build.mjs` copies it between `// show:begin` and `// show:end` in `ui/index.html`.
- **Checks.** Three tests in `src/screen.test.ts`: painting the outermost elements of the block and moving to the first one, the row in the list, ignoring the same id, painting again after the inner document is drawn again; clicking inside and outside the painted elements, and `show-clear`; moving from a reference sample to the working copy, and a block not known yet. In the browser, three steps of `check/core.check.mjs` use the real core's `show_on_screen` and check the band, the row in the list, the move of the inner document, clicking inside and outside, and the × of the band.
