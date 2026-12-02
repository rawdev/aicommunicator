# AIC plugin SDK (@aic/plugin-sdk)

Shared helpers and types for the logic of AIC plugins. The official plugins in this repository import it, and the core uses the same types and helpers. The package is private: it is not published to npm. A plugin bundles what it uses into its single logic file at build time (for example with esbuild), because the logic runs in an isolated runner that cannot load other files.

To make a plugin, read the plugin guide first: [packages/cli/plugin-guide.md](../cli/plugin-guide.md). You can also print it with `aic plugin guide`. The guide is the contract. This package only gives you its types and a few helpers.

## What it exports

`@aic/plugin-sdk` (`src/index.ts`):

- **Order values.** `orderBetween(left?, right?)` makes an order value that sorts between two sort keys, whatever new id is added to it. `sortKey(order, id)` makes the sort key, and `boundAfterOrder(order)` gives the left bound to use when the id is still a temporary name.
- **Marks in text.** `Segment` is the stored form of text with marks such as `[Tom](n1)`. `parseMarks(text)` splits text into plain text and marks, `formatMarks(segments, names)` writes segments back as text for the AI, and `plainText(segments, names)` writes them without marks for people. `MarkNames` tells them the current names.
- **The logic contract.** The types `PluginLogic`, `Description`, `OperationDescription`, `ViewDescription`, `StateSnapshot`, `WorkFileFacts`, `CallContext`, `PlanResult` (`PlanOk`, `PlanFail`), `Violation`, `ProjectResult`, `ProjectFail`, `GenerationPrep`, `SelectionCandidates` and `SelectionDescription`.
- **Testing.** `checkDeterministic(run, serialize)` runs the same input twice and tells you whether the result is the same. Plugin logic must be deterministic.

`@aic/plugin-sdk/sequence` (`src/sequence.js`, types in `src/sequence.d.ts`):

- The shared playback module for screens that fold and unfold, such as the mind map and the tree. It checks a playback sequence (`checkSequence`), makes its timeline (`sequenceTimeline`), turns it into one moving SVG without scripts (`animatedSvg`), gives the screen a recorder for what the person unfolds, folds and zooms (`createRecording`), and turns a recording into a first sequence (`sequenceFromRecording`). It also exports `SEQUENCE_GUIDE`, `SQ_EASES`, `SQ_SECONDS`, `SQ_LIMITS` and `SQ_PREFIX`.
- The file has no imports, so a screen can hold a copy of it between `// sequence:begin` and `// sequence:end`, and a plugin outside this repository can copy the file into its own folder. Section 3.10 of the plugin guide explains how to use it.

## Tests

```bash
node --import tsx --test packages/plugin-sdk/src/index.test.ts packages/plugin-sdk/src/sequence.test.ts
```
