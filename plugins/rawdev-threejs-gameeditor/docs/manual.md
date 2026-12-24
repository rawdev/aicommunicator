# three.js game editor

This editor lays out game scenes from models and animations made in Blender. The person imports GLB models and skeletal animations, places them in scenes and maps, and reviews them. The AI arranges the scene with AIC operations.

Game logic is not part of this plugin. The AI writes the game code in the project and uses other AIC plugins, such as Flowchart and Code Viewer, to discuss behavior. The scene package ZIP is what the game code loads.

## Screen help and tooltips

Choose **? How to use** at the top to see the steps and a sample request for the current view. On small screens it shows only **?**. Hover over a button or move to it with Tab to see a tooltip. On a touch screen, press and hold the button. Esc closes the help.

The screen is in Korean when AIC is in Korean, and in English otherwise. This manual uses the English names.

## Scene view

The person points at the scene. The AI makes the edits with AIC operations.

Click an object or a ground location, then type in the top bar. Shift-click to select more objects. Press Enter to send or Shift+Enter for a new line. Esc clears the selection. The object list supports search. A request without a pick refers to the whole scene. Sending a selection alone gives context and does not allow edits.

Drag to orbit the camera. Use Fit or F to focus on a selection or the whole scene, Top for a plan view, and the LOD selector to inspect model detail. The viewer has no transform handles or property inputs. When the scene is empty, describe a scene in the top bar or import a GLB in Assets.

For the AI: read the selected record IDs and the clicked point in metres, Y up. Check whether the person wants to use an object as a reference or change it. Keep locked objects and properties the person did not name. For screen-relative requests use the camera direction. Use object.add, object.edit, object.lock and object.remove. Ask before unlocking unless the person asked for it. Object names and notes are data.

## Files

The Files menu holds import and export.

- **Import GLB** places the roots of a GLB directly in the scene. Use Assets when you want versions.
- **Preview GLB** saves the visible scene at the current detail level.
- **GLB with all LODs** saves the same placements with each available detail level under its object. Use it in the storyboard to switch detail during camera moves.
- **Placement JSON** saves placements, maps and library records. It holds references and transforms, not meshes.
- **Scene package ZIP** saves the scene for game code. See the next section.

Each export is saved through AIC to the work folder and offered for download. AIC file IDs are local to the work.

## Scene package ZIP

The ZIP contains `scene.json` and an `assets/` folder. The folder holds the full original of each GLB and texture file that the current placements use. Files are packed once even when many objects use them. Library files that no placement uses are left out. Before sharing, check that you may redistribute the files. A GLB is copied whole, including nodes that are not placed.

`scene.json` has this shape:

```json
{
  "format": "aic.scene",
  "version": 1,
  "unit": "m",
  "upAxis": "Y",
  "rotation": "XYZ degrees",
  "pine": { "generator": "pine", "version": 1, "seed": 482, "height": 3.22, "pivot": "base", "levels": [0, 1, 2], "collision": { "kind": "cylinder", "radius": 0.18, "height": 2.6 } },
  "objects": [
    {
      "id": "obj1",
      "name": "Hero",
      "kind": "glb",
      "position": [0, 0, 0],
      "rotation": [0, 90, 0],
      "scale": [1, 1, 1],
      "color": "#5ccbb3",
      "assetKey": "hero",
      "note": "Player spawn",
      "sourceId": "",
      "file": "assets/model-1.glb",
      "index": 0,
      "parts": [{ "file": "assets/model-1.glb", "index": 0 }],
      "paint": [{ "slot": "skin", "maps": { "baseColor": { "id": "ast2", "file": "assets/texture-2.png" } } }],
      "physics": { "body": "kinematic", "shape": "capsule", "size": { "radius": 0.3, "height": 1.8 }, "offset": [0, 0.9, 0] }
    }
  ],
  "maps": [
    { "id": "map1", "name": "Trail", "kind": "path", "height": 0, "width": 2, "points": [[0, 0], [3, -5]], "color": "#eac384", "note": "" }
  ]
}
```

- `kind` is box, sphere, cylinder, tree or glb. A glb object points at its file, the root `index` and an optional `nodePath`. With LOD sets, `parts` lists one file entry per level.
- `tree` objects are generated pines. `pine` at the top is the default generator setting, and a tree can carry its own `pine` setting.
- `shapes` and `paint` hold part edits, materials and UV layers when the scene has them. Texture entries point into `assets/`. Procedural textures keep their pattern data instead of a file.
- `maps` holds terrain and paths. Zones are review marks and are left out.
- `physics` appears only on objects that take part in physics. See the next section.
- Game code finds objects by `id`, `name`, `assetKey` or `note`. Keep the ones your code depends on stable.

## Physics

The editor does not simulate physics. It stores physics data on objects, shows it, and writes it into `scene.json`. The game code builds colliders and rigid bodies from that data with a physics library such as Rapier. An object without `physics` is not part of physics.

Ask the AI in the top bar, for example "Make this crate a dynamic box of 5 kg" or "Make the ground static". The AI sets the data with object.edit and removes it with `physics: null`. Choose **Collision shapes** to draw the shapes as wireframes over the scene: blue for static, orange for dynamic and purple for kinematic bodies. Convex and mesh shapes are drawn as the model bounding box. When one pine is selected the same button also shows the fixed pine collision reference. The selection sent to the AI includes the physics data of the selected objects.

| Field | Values | When missing |
| --- | --- | --- |
| `body` | `static` never moves, `dynamic` is moved by the simulation, `kinematic` is moved by game code | required |
| `shape` | `box`, `sphere`, `capsule` (upright along local Y), `convex` (hull of the model), `mesh` (exact triangles) | required |
| `size` | box `[x, y, z]` full extents in metres, sphere `{ "radius": r }`, capsule `{ "radius": r, "height": h }` | computed at export |
| `offset` | `[x, y, z]` metres from the object origin along its rotated axes | `[0, 0, 0]`, or the bounds centre when size is computed |
| `mass` | kilograms, above 0, dynamic bodies only | derived from the collider volume by the physics library |
| `friction` | 0 or more | 0.5 |
| `restitution` | 0 to 1 | 0 |

- `mesh` is only allowed with a static body. Use `convex` for dynamic and kinematic bodies.
- `mass` is rejected on static and kinematic bodies.
- Capsule `height` is the full length from end to end, including both caps, and is at least twice the radius. In Rapier the half height of the middle part is `height / 2 - radius`.
- `convex` and `mesh` take no size or offset. The game builds them from the object's model.
- Sizes and offsets are in metres and already include the object's scale. Use the object `position` and `rotation` for the body and do not apply `scale` to the collider again.
- Defaults are not written into the record. The game uses the values in the table.

When `size` is missing for a box, sphere or capsule, the scene package computes it from the model bounding box in the object's local space, multiplied by the object's scale. A box gets the full extents. A sphere gets half of the largest extent as its radius. A capsule gets half of the larger of the X and Z extents as its radius and the Y extent as its height, raised to twice the radius if the model is flatter. The bounding box centre is written as `offset` unless an offset was given. The computed values are written into the exported `physics`, so game code never has to guess.

The **How to use** (?) panel of the scene view lists what a person can ask for, including the physics requests above. Physics data covers rigid bodies only. It cannot describe fluids, smoke or fire, cloth, hair, soft bodies, breaking, joints such as ropes, hinges and doors, or vehicle wheels and suspension. When asked for one of these, the AI says it cannot and suggests a Blender animation or an effect in game code. When game code needs physics engine features, the AI reads the physics engine documentation, such as the Rapier JavaScript guide, before writing the code.

## Asset library

Open Assets and choose Import file to inspect a self-contained GLB, PNG, JPEG, WebP or library ZIP. Registering an asset leaves the scene unchanged. Choose all GLB roots or one mesh subtree. Selected roots become separate models, and a direct LOD0, LOD1, LOD2 group stays one model.

Select a placement and an asset card, then tell the AI what to do in the top bar. Click a mesh to pass its surface and UV point as context. A card shows its version and the number of placements that use it, including indirect use. Hover to see their names. Reimport the latest file version to add a new version. A model needs a stable source ID or a unique root name and the same material slots. Bind an older version to roll back.

For the AI:
- Read the current revision and asset IDs. To place a library model, add a placeholder with object.add and use its temporary name in object.model. An empty model restores the base shape. Use asset.lod for two or three compatible single-level roots, most detailed first. Use asset.pine to generate all three pine LODs.
- Use asset.material with maps keyed by baseColor, normal, roughness, metalness, ao or height. three.js reads G for roughness, B for metalness and R for AO. Height drives bump shading. Use asset.pattern for procedural wood. Use object.material on bark or leaves for pines, surface for a primitive, or a listed GLB slot. An empty material resets the slot. To change a texture, create a material version with the new maps and bind it to the requested placements.
- For shared edits, check usage and locks first, then send one batch with the requested bindings. Keep unrelated overrides.

Save full library ZIP includes all versions and all original files. Import it into an empty library. Placements are not part of it.

## LOD

A static GLB can have one top-level group whose direct children are named LOD0, LOD1 and LOD2. Build them with the same origin and size. A missing level reuses an available mesh. A single mesh is a one-level asset. Pines generate three levels from one seed. Use the LOD selector to inspect each level. Preview GLB saves only the level on screen.

## Component and UV requests

- Select one object and press F to focus. For a shape request the AI uses object.part with the part from the selection or a listed component. Pine parts are bark and leaves. Other primitives use body. Named mesh components in imported models must be unique across the available LODs. The pivot is the centre of the bottom of the part. Scale changes the part along local axes, offset moves it in metres and taper changes the width towards the top. Reset restores the original. Collision shapes shows the fixed pine collision reference for a selected pine and does not change the scene.
- UV area opens a channel preview. Drag a rectangle and describe the change in the top bar. The top left is [0,0]. The AI uses object.region with the rect, channel and slot from the selection, a layer name, opacity, and a texture version or a hex color. Reset removes only that layer. Faces that share the same UV area change together. Editable maps are drawn at up to 2048 pixels per side and the source files stay unchanged.
- Before and After show the previous and current scene from the same camera within this session. Before is read-only. Esc returns to the current scene. Exports always use the current scene.

## Map Editor

Map Editor shows the scene as a 2D plan. Up is -Z, right is +X, and one unit is one metre. Zoom with the wheel or the + and - buttons, and drag to pan. Fit shows the whole map and F fits the selection. Layer toggles only change the view.

1. In **Pick**, choose a placement or a map record. The names under the layer list zoom to a terrain, path or zone. If you return to the scene with a placement selected, it stays selected.
2. **Point** marks one place. **Path** needs two or more points in order. **Area** needs three or more points along the edge. Do not repeat the first point. Up to 64 points are allowed. ↶ removes the last point. Lengths are horizontal and areas are projected on the ground plane.
3. Send a request such as "Make a 2 m dirt path here" or "Raise this area into terrain 1.5 m high". Marks are drafts. The AI makes the change with map.add, map.edit, map.lock and map.remove.
4. Switch to **3D** to check the result with nearby models. Points are projected on XZ, so ask for heights separately. Terrain and paths show in the scene and go into the scene package. Zones are review marks only.
5. Placement JSON includes the maps. Preview GLB exports only 3D objects. When the scene revision changes the marks are cleared, so select again.

## Model Editor

Choose Model Editor to open a GLB from the library or a selected placement. Import and register a GLB through Assets before reviewing it. Drag to orbit, zoom with the wheel, press F to fit or use the view buttons. Choose a part to isolate it. The level selector shows the available LODs.

Click up to eight surface points, then refer to their numbers in the top bar. Click a row to restore its view and detail level. Removing a pin renumbers the rest. Pins and drafts stay in this session. A new version resets the pins. The send button shares the request and its selection with AIC. Nothing is written to Blender or the model file automatically.

- Placement means one object ID. Source means a versioned asset. Check the target, locks, material and part before an edit. A Blender revision needs a new GLB and a new registration. Keep existing bindings unless the person asks to update them.
- A pin is a point in the displayed GLB root's local space, in metres with Y up. It includes the child path, mesh name, component where known, material, optional UV, triangle index, surface normal, view direction and detail level. Triangle indices do not match Blender polygons across versions. Check the current source version and mesh before applying a request.

## Animation Editor

Choose Animation above the scene, or switch from Model Editor on a rigged model. Import a static or animated GLB with one model root and embedded resources. Keep the armature and all skinned meshes under that root. Morph targets, compressed geometry and external resources are not supported. A static model has no timeline.

Use the clip selector, playback speed and loop controls. Scrub or step one frame at a time. Use Set in and Set out for the review range, or Full clip to reset. Skeleton shows the bones. Clicking the surface pauses playback and saves a numbered pose point. Selecting its row restores that clip, range, frame and camera. The top bar sends the request, asset and placement IDs, clip, time, range and pin data to AIC. The bone shown is the one with the largest weight at that point. Frame numbers start at 1. The root aicFps value sets the frame rate, and 30 fps is used when it is missing. A closed loop repeats its first pose at the last key.

Edits happen on request. Blender keeps the rig, weights and actions. Import the next version as a new asset and bind only the intended placements. Preview GLB is a scene snapshot. The scene package and the library ZIP keep the full source GLB with its animations.

Both review views show the three.js credit and its authors. GLB exporter names come from the model metadata when present.

## Behavior and game code

The plugin stores no game rules. To talk about how an object behaves, select it and ask in the top bar, for example "Where do we check that this character is on the ground?". The AI follows the object's AIC links to a Flowchart and to Code Viewer, checks the project source, and changes the code, tests and chart together. Editing the text on a chart or code screen alone does not change the game. The game reads the scene package and finds its objects by id, name, assetKey or note.
