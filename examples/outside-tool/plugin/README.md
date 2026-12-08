# Outside tool example (plugin)

The AIC plugin of the outside tool example. It keeps the boxes of an AIC work and the boxes of the example editor the same, through the relay in `../relay`. How to run the whole example is in `../README.md`. The rules it follows are in section 4.10 of `aic plugin guide`.

The id is `example.outside-tool`. It is not published to the plugin site.

## Files

- `manifest.json`: the id, version, title, the relay entry in `requires.external` (`kind: "relay"`, connection `outside-tool-example`, the seven actions the screen calls).
- `logic.js`: the records (`box` and one `link`), the AI's operations (`box.add`, `box.set`, `box.remove`) and the screen's operations (`tool.link`, `tool.add`, `tool.take`, `tool.removed`). No build step.
- `src/reconcile.js`: the comparison. A pure file: the same records and the same scene always give the same plan. The tests of the AIC source check it alone.
- `build.mjs`: copies the comparison into `ui/index.html` between `// reconcile:begin` and `// reconcile:end`. Run `node build.mjs` after changing `src/reconcile.js`. It uses only Node's own modules.
- `ui/index.html`: the screen. It reads the editor through the relay, compares, sends, and writes what the person did in the editor.
- `docs/manual.md`: the manual the person and the AI read.

## Supported features

- Records the AI reads and changes: yes. Each box of the editor is one record. The AI changes records with `box.add`, `box.set` and `box.remove`; the screen sends the change to the editor while it is open.
- The AI shows a place (show): yes. The screen marks the boxes, and calls `reveal` so the editor selects and scrolls to them too.
- Focus from an output: no. The plugin makes no output.
- Sending a selection: no. Selecting a box on this screen or in the editor sets a pick with `setPick`, so the AI reads it with `read_selection` when the person says "this". There is no send box.
- Data between screens (exportData, importData): no.
- Outputs: no.
- Playback, one HTML file: no.
- Files of the work: no.
- Outside data (relay, external connection): yes. The relay `outside-tool-example` reads the editor's scene and selection and sends values, new boxes, removals and selections to it. What the editor does for each:
  - `read_scene`: gives the boxes with their editor ids, record ids and bases, the boxes the person removed, the scene's link and a change number. With `since` equal to the change number it answers only `changed: false`.
  - `read_selection`: gives the editor ids the person selected.
  - `set_boxes`: sets values, record ids and bases. A box whose values are not `expect` any more is skipped, so a recent change of the person is never overwritten.
  - `create_boxes`: makes boxes for records. A record id that is already on a box makes nothing new, so a second send does nothing.
  - `delete_boxes`: removes boxes (again only when they still hold `expect`) and forgets removals the screen has taken in.
  - `reveal`: selects boxes in the editor and scrolls to them.
  - `link_scene`: makes the scene follow this work. It clears the record ids and bases a work linked before wrote on the boxes.
- Undo keys inside the screen: yes. Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y go to the host. The undone values reach the editor at the next comparison.
