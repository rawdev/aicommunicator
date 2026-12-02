# Task Tree

Task Tree (`aic.plan`) is a concept screen where AI turns the outline you set into an action plan. You write the result you want and the conditions to keep at the top, and AI splits the work into branches below it. For details it can decide itself, AI writes the method and a reason and goes ahead, and it attaches questions only where you need to decide. The design is in section 9 of [task-tree.md](../../docs/en/plugins/task-tree.md) (in Korean). Every feature of the screen and common problems are in the [manual](docs/manual.md), which you can also open with [설명서] (Manual) and [예제 읽기] (Read sample) in the plugin window of the AIC screen.

## Getting started

The core program loads this package once it is built. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask AI to create new work with Task Tree. AI must give `plugin: "aic.plan"` to `create_document`, because the core rejects the request without it when there is more than one plugin. To add it to existing work, add it with `add_instance` and switch to it with [옮기기] (Switch) in the bar at the top of the screen.
2. Tell AI the result you want and the conditions that matter. You can also write them yourself with [Write the goal] on the screen. AI writes them at the top as it understood them, so check that they match what you meant.
3. When AI breaks down the branches, check that the whole plan matches what you have in mind. At first only the first level is unfolded, plus branches in progress and questions waiting for an answer. Press ▸ to unfold more.

## Answering questions

A question card shows why AI cannot decide it itself, what changes depending on the answer, the options with AI's recommendation, and the branches waiting for the answer. There are three ways to answer.

- Press [Choose this] next to an option.
- Use [Write your own answer] to give a direction AI did not offer.
- Leave it to AI with [AI may decide]. What AI chooses and its reason are written on the same card.

You can also answer in the conversation, and AI moves the answer onto the card. Answers stay in the tree, so the same question does not come up again. If the goal changes and a question needs a new decision, write what changed in [Ask again].

## Working with branches

- Press a name to rename it. Change the status (To do, In progress, Done) in the list next to it.
- The ⋯ menu on a branch line holds the branch tools. In [Details] you see and edit the aim, conditions, method, branches needed first and results.
- Add a branch below with [+ Branch below] in the ⋯ menu, and attach a question with [+ Question].
- Drag ⠿ and drop it on the middle of another branch to put it under that branch. Drop it on the top or bottom edge to put it before or after. The ⋯ menu also has Move up, Move down and Move out one level.
- Press [× Remove branch] in the ⋯ menu twice to remove the branch and the branches below it.

The screen starts simple so the work gets most of the space. The goal's aim and conditions, answered questions and the change history panel are folded and open when you press them. The icons at the right of the goal line expand or collapse everything and open the change history panel.

Being higher in the tree does not mean doing it first. A branch that needs the results of other branches shows a "⇠ N" mark. Things AI changed that are not settled yet carry a mark, as in the Story List screen, and a yellow dot appears when something inside a folded branch changed.

## Pointing AI to a branch or question

Press an empty part of a branch line or a question card to select it. A box appears below the goal at the top of the screen and stays there while you scroll. Write what you want and press Enter or [Send], and the selection and your words go to AI together. Hold Ctrl or Shift to select more than one, and press Esc to clear the selection.

## A picture that plays by itself

The outline can expand, collapse and move the view by itself, as a moving SVG file without scripts that you put in a slide.

1. Press the Record button at the right of the goal line, a red dot in a white circle. Expand and collapse branches as usual, and press the focus icon on a branch line to move the frame to that branch and what is shown under it. While recording, the dot becomes a red square. Press it again to stop.
2. The recording becomes the selection, so the box at the top opens. Write "make this play smoothly" and send it. AI reads the recording and writes a playback sequence.
3. Open the Playback panel with its icon at the right of the goal line. Select the playback sequence, press [Play] to check it, change the steps if you want, and press [Save animated SVG].

The picture shows only the branches (status mark, name, the number of questions waiting for an answer, and the number of branches hidden under a folded branch). Questions, options, results, dependencies and links are not drawn. See "A picture that plays by itself" in the [manual](docs/manual.md).

## For plugin developers

Record types, operation names and inputs, the text AI reads, and the AI guide are in section 9 of [task-tree.md](../../docs/en/plugins/task-tree.md). The logic is `src/logic.ts`, the screen is `ui/index.html`, and the tests in `src/*.test.ts` run with `npm test`. To run the screen end to end in a real browser, use `node packages/plugin-plan/dev/screen.check.mjs` (it needs Edge or Chrome).

Playback (version 0.2.0) adds two record types and five operations.

| Record | Id prefix | Content |
| --- | --- | --- |
| sequence | `sq` | `name`, `width`, `height`, `play` (the checked playback sequence) |
| recording | `rec` | `name`, `recording` (`start` and `events`) |

The operations are `sequence.add`, `sequence.update`, `sequence.remove`, `recording.add` and `recording.remove`. They do not refer to branches, so removing a branch is never blocked; steps that point to a missing branch are skipped. `renderOutput` makes SVG only: the still picture of the whole plan without `sequence` in the view, and the moving SVG of one playback sequence with `view: { sequence: "sq1" }`. Since version 0.2.3 both also take `transparent: true`, which leaves out the white background rectangle so the SVG sits on the slide or page behind it; without it the output is the same as before. A `transparent` that is not true or false is rejected with `INVALID_INPUT`. The screen sends it when the person ticks [Transparent background] next to [Save animated SVG], and keeps that choice only on the screen and in the browser's `localStorage`, never in the work. Where `localStorage` cannot be used (the host's iframe has `sandbox="allow-scripts"` without `allow-same-origin`, so browsers refuse it), the box starts off each time the screen opens. The screen saves the moving SVG only when the host declares `outputView` in `capabilities()`.

- `src/picture.js`: the picture (layout and drawing) given to the shared playback module `@aic/plugin-sdk/sequence`. It is plain JavaScript without types, and the logic and the screen use the same text. `build.mjs` puts this text between `picture:begin` and `picture:end` in `ui/index.html`, and the text of `packages/plugin-sdk/src/sequence.js` between `sequence:begin` and `sequence:end`. After you change the picture or the module changes, run `node packages/plugin-plan/build.mjs`. `src/sequence.test.ts` checks that the copies are the same.

## Not available yet

- A branch can point to an item in another screen, such as a scene in Story List, but it cannot yet show that item's current name or open that screen. It shows the name written when the link was made.
