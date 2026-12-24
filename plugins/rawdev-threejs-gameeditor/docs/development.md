# three.js game editor: development

## Layout

- `manifest.json`, `README.md`, `LICENSE` at the top.
- `src/logic.js` is the AIC record logic: operations, validation, the AI guide and selection text. `build.mjs` copies it to `dist/logic.js`.
- `src/editor.js` is the screen. `build.mjs` bundles it with esbuild and writes `ui/index.html` from `src/ui.html`, the map and model view HTML and CSS.
- `src/package.js` builds the scene package ZIP and computes missing physics sizes from model bounds. The screen measures the bounds and draws the collision shapes in `src/editor.js`. The editor never simulates physics. `src/library.js` resolves asset versions into renderable rows and lists the files they use. `src/transfer.js` reads and writes library ZIPs.
- `src/lod.js` holds the pine generator and LOD switching. `src/detail.js` holds part shapes and UV layers.
- `src/map.js` and `src/map-geometry.js` are Map Editor. `src/model-review.js` and `src/animation.js` are Model Editor and Animation Editor. `src/tooltips.js` holds the tooltips and help in Korean and English. `src/lang.js` holds the English for the other screen text.
- `ui/icon.svg` and `ui/THIRD_PARTY_LICENSES.txt` are shipped. `ui/index.html`, `dist/` and `node_modules/` are build output and are not committed.

The plugin has no game runtime. Game code is written outside the plugin and loads the scene package.

## Build

Run `npm ci`, then `npm run build`. This writes `ui/index.html` and `dist/logic.js`. Run `aic plugin pack` in this folder to make the installable package.

## Tests

`npm test` builds and runs the Node tests:

- `test/test-engine.mjs`: pine LOD geometry, shared meshes, LOD switching and external LOD groups.
- `test/test-logic.mjs`: the operation list and AI guide, object operations and locks, removed logic operations, records that still carry an old `role` field, and physics fields with the mesh, mass and null removal rules.
- `test/test-package.mjs`: the scene package. It checks the `scene.json` fields, that only referenced GLB and texture files are packed once each, that zones stay out, that a missing file fails, that a rebuild does not change an earlier ZIP, and that physics is exported with sizes computed from bounds and scale.
- `test/test-library.mjs`: imports, reimports, materials with six channels, LOD sets, rollback, locks, library ZIP errors, part shapes and UV layers.
- `test/test-map-data.mjs`: map records, measurements, invalid shapes, locks, the selection text and maps in the scene package.
- `test/test-language.mjs`: every Korean text in `src` has English, and the tooltip and help lists match in both languages.

`test/test-fixtures.mjs` builds a plain 40-object test scene. It is not shipped.

Browser tests need the `playwright` module. Set `PLAYWRIGHT_PATH` to its folder if it is not installed here. `EDGE_PATH` defaults to the Windows Edge path.

- `node test/test.cjs` runs the screen in a mock AIC host. It checks the empty screen, selection and sending, a point and surface pick, AI edits and locks, Preview GLB, Placement JSON, GLB import and the scene package ZIP.
- `node test/test-english.cjs` opens every view in English and checks that no Korean is left in the text, the tooltips and the help. It writes pictures to `dist/`.
- `ASSETS=1 node test/test.cjs` covers the asset library: image import and reimport, materials, UV layers, part edits, before and after, GLB subtrees, the scene package and the library ZIP round trip. It writes `dist/assets-package.zip`.
- `node test/test-host.mjs` and `node test/test-model-host.mjs` start a disposable AIC on a loopback port with a temporary data folder. Make the package first and run `ASSETS=1 node test/test.cjs` for the GLB fixture. Set `TEST_AIC_CLI` if the AIC CLI is not next to Node, and `TEST_PACKAGE` if the package file has another name.
