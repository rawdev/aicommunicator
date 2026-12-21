# three.js game editor 0.10.0

An AIC plugin for laying out game scenes from models and animations made in Blender. Import GLB models and skeletal animations, place them in scenes and maps, review them, and ask the AI to arrange the scene.

The plugin does not contain game logic. The AI writes the game code in your project and uses other AIC plugins, such as Flowchart and Code Viewer, to discuss behavior. The game code loads the scene package that this plugin exports.

## What you can do

- **Scene view.** Click objects or ground points, Shift-click for more, and describe the change in the top bar. The AI edits records with object operations. Locks, before and after comparison and conflict handling are built in.
- **Asset library.** Register GLB models, PBR textures and library ZIPs. Keep versions, combine LOD sets, generate pines and procedural wood, and bind materials to single surfaces or UV areas.
- **Map Editor.** View the scene as a 2D plan or in 3D. Mark points, paths and areas, and ask the AI for terrain, paths or review zones.
- **Model Editor.** Inspect a GLB, isolate parts and place numbered pins on surfaces to describe changes.
- **Animation Editor.** Play skeletal clips, step frames, mark a frame range and pin a pose. Ask for Blender revisions from the top bar.
- **Physics data.** Ask the AI to give objects a body type and collider shape. Collision shapes shows them as wireframes. The data goes into the scene package for the game's physics library.
- **Behavior.** Select a model and ask about its behavior. The AI follows its AIC links to Flowchart and Code Viewer and works in the game code.

## Exports

The Files menu offers:

- **Preview GLB**: the visible scene at the current detail level.
- **Placement JSON**: placements, maps and library records, without mesh files.
- **Scene package ZIP**: `scene.json` plus the original GLB and texture files the placements use, under `assets/`. Game code loads this.

`scene.json` lists each object with `id`, `name`, `kind`, `position`, `rotation`, `scale`, `color`, `assetKey`, `note`, `sourceId`, and its files, parts and paint when it has them. Objects that take part in physics also carry `physics`: `body` (static, dynamic or kinematic), `shape` (box, sphere, capsule, convex or mesh), and `size`, `offset`, `mass`, `friction` and `restitution` when set. A missing box, sphere or capsule size is computed from the model bounds at export. The editor only stores and shows physics. The game computes it with a library such as Rapier. It also lists terrain and paths under `maps`. Units are metres, Y is up and rotations are XYZ degrees. Game code finds objects by id, name, assetKey or note. See [the manual](docs/manual.md) for the full shape.

Only files that a placement uses go into the package, and each is the full original. Check that you may redistribute them before sharing.

## Documents

- [Manual](docs/manual.md): how to use each view and what the AI does.
- [Development](docs/development.md): build, tests and file layout.

## License

MIT. See [LICENSE](LICENSE) and [ui/THIRD_PARTY_LICENSES.txt](ui/THIRD_PARTY_LICENSES.txt).
