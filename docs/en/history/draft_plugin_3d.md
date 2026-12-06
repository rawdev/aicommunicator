# Draft design for a 3D screen plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_3d.md). The Korean file is the source.

Status: draft (2026-12-06), not yet decided by rawdev. Section 3 is the result of actually running WebGL and software drawing inside a plugin screen on the same day. From section 4 on, it is a proposal based on those numbers. After the first version of this draft, rawdev restated the purpose the same day, asked three questions, and said data sharing becomes more important for 3D. So sections 1 (purpose) and 2 (answers to the three questions) were added, textures and large scenes were measured, and the proposal for the person's screen changed from software drawing to WebGL. Open questions are collected in section 14. 999, 032 and the design documents will be updated after decisions are made.

## 0. Summary

- **Purpose.** This is not a tool for making games. It is a screen where the AI makes 3D, and the person picks parts of it in detail and talks with the AI about them (rawdev 2026-12-06, section 1).
- **The AI makes the models.** It uses basic shapes, groups, shapes made by pushing or turning a 2D outline, and small vertex lists. Models and textures from other screens or outside files do not get a separate path into the 3D screen. They come through plugin data exchange (draft_plugin_exchange.md) (sections 2.2 and 10).
- **The AI looks while it makes.** It checks with numbers (each object's world extent, and whether objects touch, overlap or float), pictures (`read_image` with a chosen view, four views in one picture, id labels), and descriptions of what the person picked (sections 2.3 and 8).
- **Test result.** Inside a plugin screen (sandbox iframe and PLUGIN_CSP), WebGL2 turns on and drew 1,000,000 triangles at 60 frames per second on the real GPU. Software drawing with Canvas2D reached its limit around 10,000 triangles, and with textures it took 20 ms per frame for 200 triangles and 1.2 seconds for 1,000, which is not usable (section 3).
- **Proposed drawing method.** The person's screen draws with WebGL. Making triangles, the view math and picking (ray test) live in one file, `src/draw.js`, and the SVG the AI sees is made from the same triangles. Because of the SVG size limit, the AI's picture goes up to about 15,000 triangles in flat colors. For the AI to see textures and large models the same way, the core needs a way to draw 3D (section 4, question 2 in section 14).
- **Picking gets the most care (rawdev 2026-12-06: "선택이 잘되는게 중요해", "picking working well is important").** A click picks the first object hit by the ray through that point. The rules are the same as aic.story (plain click, Ctrl or Cmd, Shift, Esc), and the person can pick down to a face of an object and the clicked position (section 7).
- **The person's part is viewing, picking, sending and saving.** Orbit, pan and zoom are screen state and are not saved.
- **The proposed plugin id is `aic.3d` (section 12).**

## 1. Purpose (rawdev 2026-12-06)

rawdev: "이 플러그인 목적을 먼저 상기 해야해. 이것으로 게임이나 그런 것을 만들게 아냐. 목적은 ai가 3d를 생성해내고, 사용자가 디테일하게 선택해서 ai와 대화하는거야." ("Remember the purpose of this plugin first. It is not for making games or things like that. The purpose is that the AI generates 3D, and the user picks in detail and talks with the AI.")

From this purpose, the design must keep three things.

1. **The AI can make things and check them itself.** The operations match how the AI thinks (parts, sizes, positions), and the AI can check the result with numbers and pictures.
2. **The person can point at exactly what they mean.** Objects, groups, faces and the clicked position can be picked, and they reach the AI as ids and numbers.
3. **What the person sees and what the AI sees are the same.** Same triangles, same view, same ids. Where they differ, section 4.4 says where.

Fast-moving scenes, physics, sound and game controls are not the purpose. Speed only needs to be enough that turning the view does not stutter.

## 2. rawdev's three questions (2026-12-06)

### 2.1 Are 15,000 triangles enough for general modeling?

The answer has parts.

1. **For scenes the AI builds from parts, usually yes.** A box is 12 triangles, a cylinder 96, a sphere 224, and a vase made by turning an outline about 800. A chair of about 8 parts is about 400, a room with 20 pieces of furniture about 8,000, and a street of 200 box buildings about 2,400.
2. **For general models, no.** As rough, commonly known sizes: a simple low-poly model has thousands, a game character 10,000 to 100,000, a detailed product or car 100,000 to 1,000,000, and a 3D scan millions. Models imported from outside easily go over 15,000.
3. **15,000 was the limit of software drawing.** It came from the size Canvas2D can draw at 30 fps without a GPU and the size where the AI's SVG fits in 1MB. If the person's screen draws with WebGL, the limit on the person's side goes away (1,000,000 triangles at 60 fps on the GPU, section 3.3).
4. **The limit that stays is the AI's picture.** With the core's current method (the plugin writes SVG and the core draws it with resvg), the AI's picture goes up to about 15,000 to 20,000 triangles. For larger scenes, the AI's picture uses fewer segments or draws objects as bounding boxes, and says so. For the AI to see large models the same way, the core needs a way to draw 3D (section 4.3, question 2 in section 14).

### 2.2 How are models made?

| Method | What | First version |
| --- | --- | --- |
| The AI makes them | Basic shapes (box, sphere, cylinder, cone, plane), groups and repeats, a pushed 2D outline (`extrude`), a turned outline (`lathe`), small vertex lists (`mesh`) | Yes. This is the main method |
| From other screens | Table rows as bars or points, list items as objects in a row, a scene from another 3D screen, a picture from the PNG screen as a texture | After data exchange is built (section 10) |
| Importing outside files | glTF, later STL and OBJ. Models made by outside 3D generation tools also come in this way | No. They come in as the `file` shape of data exchange (section 10.4) |

- The plugin does not invent models. The plugin shows and shares, and the AI makes things (rawdev 2026-11-25).
- The AI is good at building with numbers and parts. Shapes with many curved surfaces, like a face or a car body, are hard to make from parts and numbers. Those models should be made in outside tools and imported, which is why data sharing matters (rawdev 2026-12-06: "3d 플러그인이 되면, 데이터 공유가 더 중요해져", "once there is a 3D plugin, data sharing becomes more important").

### 2.3 Can the AI look at the picture while it makes things? Does the plugin give enough?

For scenes the AI builds from parts, the core's current contract is enough. There are three ways to check.

1. **With numbers (`read_concept`).** Each object's world extent, and relations the plugin computes (touching, overlapping, floating with nothing under it, gaps to neighbors). The AI's vision is coarse and cannot find a 1 cm gap in a picture. Checking placement with numbers is exact (section 8.1).
2. **With pictures (`read_image`).** View conditions give a view name (front, top, side, iso), camera values, four views in one picture (`sheet`), id labels (`labels`), drawing only some objects (`only`), and pick marks (`highlight`). Shape, proportion and overall look are checked in pictures (section 8.2).
3. **With the person's picks (`describeSelection`).** The objects and faces the person picked, the clicked position, and the view they were looking from reach the AI. The AI calls `read_image` with that view and sees the picture the person saw (section 8.3).

There are gaps.

- Textures and large models do not appear as they are in the AI's picture. Textures are drawn as flat colors, and large models with fewer segments or as bounding boxes. The texture pictures themselves are shown separately through `read_content` (section 4.3). Removing this gap needs a way for the core to draw 3D (question 2 in section 14).
- Plugin logic cannot read the bytes of work files (plugin-system.md section 5). So for a large model that came in as a file, the logic does not know its triangles, and the AI's picture and `read_concept` show only the extent and triangle count recorded at import (section 10.4).

## 3. Test: what works in a plugin screen?

### 3.1 Conditions and method

1. **Conditions.** The test ran under the same conditions as a plugin screen. A test plugin `rawdev.bench3d`, made from the starter template, was put into a temporary core (another port, `AIC_NO_BROWSER=1`, data in a temporary folder), and only its screen file was replaced with the test screen. The host screen opened it in a `sandbox="allow-scripts"` frame and the core served it with PLUGIN_CSP. The test also confirmed that the frame's sandbox value was `allow-scripts`.
2. **Browser.** Edge 158 only. Chrome is not installed on this PC. Three runs:
   - without a window (`--headless=new`)
   - without a window and with the GPU turned off (`--headless=new --disable-gpu`)
   - with a visible window
3. **This PC.** AMD Ryzen 9 3900X, NVIDIA GeForce RTX 2080 Ti.
4. **What the test screen did.**
   - Create `webgl2`, and if that fails, `webgl`.
   - Read the name of the drawing device with `WEBGL_debug_renderer_info`.
   - Draw one box whose faces have different brightness, and read back a few pixels to check that it really drew.
   - Build scenes of spheres and boxes in several sizes and draw them. One pass reads one pixel after every frame, so it waits until drawing ends. The other pass draws in step with `requestAnimationFrame`, like a normal screen.
   - Draw the same scene with Canvas2D in the same frame. It moves the vertices in JavaScript, drops faces that face away, paints each face with one brightness, and paints the farthest triangles first.
   - Measure picking and textures (sections 3.5 and 3.6).
5. The test files are kept in this session's temporary folder, not in the repository.

### 3.2 Does WebGL turn on?

| Run | Context | Drawing device | Box |
| --- | --- | --- | --- |
| Without a window | `webgl2` (WebGL 2.0) | ANGLE (NVIDIA GeForce RTX 2080 Ti, Direct3D11) | Drawn, 3 face brightness levels |
| Without a window, GPU off | `webgl2` (WebGL 2.0) | ANGLE (Microsoft Basic Render Driver, Direct3D11). Software | Drawn, 3 face brightness levels |
| Visible window | `webgl2` (WebGL 2.0) | ANGLE (NVIDIA GeForce RTX 2080 Ti, Direct3D11) | Drawn, 3 face brightness levels |

1. The sandbox and the CSP do not block WebGL. The CSP blocks loading from addresses and has nothing to do with drawing.
2. Edge 158 uses the real GPU even without a window.
3. With the GPU off, it switches to the Windows software device (Microsoft Basic Render Driver), not SwiftShader. WebGL2 still turns on and draws the same picture.
4. The pixels read back are almost the same for WebGL and Canvas2D. The center of the box is (85,34,26) in WebGL and (85,34,25) in Canvas2D, and the other points also match within 1. This is because the math is the same (same light direction, same brightness formula).

### 3.3 Drawing speed

Average time per frame (milliseconds), and frames per second when drawn with `requestAnimationFrame`. The picture is 640x480.

| Triangles | WebGL, GPU | WebGL, GPU off | Canvas2D, GPU | Canvas2D, GPU off |
| --- | --- | --- | --- | --- |
| 1,000 | 0.23 ms, 60 fps | 1.35 ms, 60 fps | 1.49 ms, 60 fps | 2.63 ms, 60 fps |
| 3,000 | 0.34 ms, 60 fps | 1.90 ms, 60 fps | 4.61 ms, 60 fps | 8.29 ms, 60 fps |
| 10,000 | 0.44 ms, 60 fps | 3.04 ms, 60 fps | 16.2 ms, 59 fps | 28.0 ms, 34 fps |
| 30,000 | 0.83 ms, 60 fps | 5.79 ms, 60 fps | 49.5 ms, 20 fps | 89.4 ms, 17 fps |
| 100,000 | 0.27 ms, 59 fps | not measured | not measured | not measured |
| 300,000 | 1.02 ms, 63 fps | not measured | not measured | not measured |
| 1,000,000 | 1.76 ms, 63 fps | not measured | not measured | not measured |

- The GPU columns are from the visible window run. The run without a window gave the same sizes (Canvas2D at 10,000 triangles: 15.6 ms). The GPU off columns are from the run without a window and with the GPU off. From 100,000 up, only WebGL was measured, 60 frames each, in the visible window run.
- In a run while other sessions used 100% of the CPU, Canvas2D at 30,000 triangles slowed to 89 ms. The numbers move by about this much.
- Canvas2D time grows almost in proportion to the triangle count: about 1.6 ms per 1,000 triangles (2.8 ms with the GPU off).
- WebGL with the GPU off was not measured at 1,000,000. At 30,000 it was 5.8 ms.

### 3.4 The picture the AI sees

The AI sees a screen through `read_image`: the core draws the plugin's SVG into a PNG with resvg. Plugin logic runs inside QuickJS (plugin-system.md sections 4 and 8). So the same scene code as the screen test was run in QuickJS (with the same per-call limits: 64MB memory, 1MB stack) to make an SVG, and that SVG was drawn with resvg.

| Triangles | Making the SVG in QuickJS | SVG size | resvg 512px | resvg 1024px |
| --- | --- | --- | --- | --- |
| 1,000 | 35 ms | 59 KB | 7 ms | 18 ms |
| 3,000 | 44 ms | 176 KB | 13 ms | 27 ms |
| 10,000 | 134 ms | 566 KB | 39 ms | 65 ms |
| 30,000 | 396 ms | 1,647 KB | 112 ms | 170 ms |

1. The time stays within the 2-second limit of one call.
2. **Size is the first limit.** Plugin output text is limited to 1MB (plugin-system.md section 7). With the test's SVG shape (one `polygon` per triangle, positions in steps of 0.1, `rgb()` colors, a stroke that covers seams), it goes over 1MB at about 19,000 triangles. Writing positions as integers, colors as `#rrggbb` and dropping the stroke gives about 35 bytes per triangle, which fits about 30,000.
3. The picture drawn by resvg matched the Canvas2D and WebGL pictures on the screen in the position, shape and brightness of every object (the three pictures were checked side by side by eye).

### 3.5 Picking

In the same screen, 4,800 points (every 8 pixels across and down) were tested with three methods, comparing results and time.

- **Search the drawn list.** Walk the list of triangles that software drawing painted, from the front, and pick the object of the first triangle that contains the point.
- **Ray test.** Compute where the ray through the point meets every triangle and pick the nearest object. This is the reference, independent of the drawing method.
- **WebGL id picture.** Draw object ids as colors into an offscreen picture once, and read the one pixel that was clicked.

| Scene | Drawn list, per pick | Ray test, per pick | WebGL id picture, per pick | Points that differ from the ray test |
| --- | --- | --- | --- | --- |
| 3,000, 8 objects | 0.011 ms | 0.05 ms | 0.3 ms | drawn list 0, id picture 0 |
| 10,000, 28 objects | 0.043 ms | 0.15 ms | 0.3 ms | drawn list 0, id picture 0 |
| 30,000, 52 objects | 0.099 ms | 0.42 ms | 0.4 ms | drawn list 0, id picture 0 |
| 10,000, 27 objects cutting into each other | 0.071 ms | 0.28 ms | 2 ms | of 643 points on objects: drawn list 9 (1.4%), id picture 1 |

1. When objects do not cut into each other, all three methods picked the same object at every point.
2. The id picture looks at the pixel center, so the ray test was measured again at pixel centers to compare the same points. When it was first measured at pixel corners, 7 to 38 points differed at object edges. In picking, even half a pixel changes the result at an edge.
3. Where objects cut into each other, back-to-front painting draws the area near the crossing line wrongly, and searching the drawn list also differs at 1.4% of points. WebGL compares depth at every pixel, so it draws crossing lines correctly, and it differed from the ray test at only 1 point. Models the AI builds from parts often cut into each other, like legs going into a tabletop.
4. All times are under 1 ms. It is fast enough to run on every click, and on every mouse move to mark the object under the pointer. The times were measured while the CPU was not busy. When it was busy they were 2 to 10 times slower.

### 3.6 Textures

The test measured whether textures (pictures on objects) can be drawn in software. A 512x512 picture was put on every triangle of a curved plane.

| Triangles | Canvas2D, no texture | Canvas2D, clip and draw the picture per triangle | Canvas2D, pattern fill | resvg 1024px, clip and draw the picture per triangle |
| --- | --- | --- | --- | --- |
| 200 | 0.8 ms | 18 to 21 ms | 280 ms | 4.4 s |
| 1,000 | 1.9 ms | 1.2 s | 1.2 s | 21 s |
| 2,000 | 3.2 ms | not measured | not measured | 43 s |
| 5,000 | not measured | not measured | not measured | 105 s |

1. Canvas2D tops out at a few hundred textured triangles. Drawing only the needed part of the picture did not make it faster.
2. resvg takes about 20 ms per textured triangle. 5,000 goes over the 60 seconds the core gives one picture. The resvg test ran while the CPU was busy, so it may have been slower, but the difference in scale is clear.
3. WebGL does not have this problem, because the GPU paints textures.

### 3.7 Conclusion

1. WebGL works in a plugin screen. Nothing blocks it, and without a GPU it draws with the Windows software device.
2. The person's screen should use WebGL. Software drawing cannot handle large models (section 2.1), parts that cut into each other (section 3.5 item 3) or textures (section 3.6).
3. With the core's current method, the AI's picture ends at about 15,000 to 20,000 flat-colored triangles. For the AI to see textures and large models the same way, the core needs a way to draw 3D.

## 4. Drawing method (proposal)

### 4.1 The person's screen uses WebGL

1. Draw with `webgl2`, and if that is missing, `webgl`. If both are missing, show "This browser cannot draw 3D" and show only the object list.
2. Shading is one light and an ambient level. Each face gets one brightness (first version) so the edges between parts are visible.
3. Depth is compared at every pixel, so parts that cut into each other are drawn correctly.
4. The GPU paints textures. Work files come in through `readFile` (section 10.3).

### 4.2 What `src/draw.js` does

As in aic.png and aic.mindmap, the drawing math lives in one source file, `src/draw.js`. `build.mjs` copies the marked part into the screen file, and a test checks that the two are the same. No time, random numbers or global state, because logic runs inside QuickJS.

1. Split shapes, outline shapes (`extrude`, `lathe`) and `mesh` into triangles. The number of segments comes from `detail`.
2. Apply the position, rotation and scale of each group to move everything into world space, and compute each object's extent.
3. Compute relations between objects (touching, overlapping, floating, gaps) (section 8.1).
4. Build the view matrix from the camera values. The screen's WebGL and the AI's SVG use the same matrix.
5. **Picking.** Find the object, face and position of the first triangle hit by the ray through the clicked point. The result does not depend on the GPU, and it picks the same object WebGL draws (section 3.5 item 3). It took 0.05 to 0.42 ms per pick. If it gets slow on large imported models, build a triangle grouping table for those models only to speed it up (later).
6. **The AI's SVG.** Write the same triangles as `polygon` elements, painted from far to near.

### 4.3 The picture the AI sees

1. The first version keeps the core's current method. `renderOutput` writes SVG and the core makes a PNG with resvg.
2. It draws up to 15,000 triangles (proposal). Above that it uses fewer segments, then draws the smallest objects as bounding boxes, and the `read_image` answer says so.
3. Textured faces are painted with the object's `color`, and with `labels` on, the picture says something like "textured: file-3". The texture pictures themselves are shown by `readContent`, which shows the picture files the scene uses. If there are only a few flat textured faces, such as plane and box faces, each face can go into the SVG as one picture (about 20 ms per face, section 3.6 item 2). How many to allow will be measured during implementation.
4. **A later method (question 2 in section 14).** The core gets a way to take a 3D scene and draw it, as it does for SVG. The plugin passes triangles, colors, texture file ids and the camera, and the core draws them with depth comparison in a separate process, as it runs resvg. Then the AI's picture matches the person's screen, including textures, large models and crossing lines. This changes the core contract, so the core session decides it.

### 4.4 Where the person's and the AI's pictures differ (first version)

| What | Person's screen | AI's picture |
| --- | --- | --- |
| Crossing lines of parts that cut into each other | Correct | A back face can show a little near the crossing line |
| Textures | The picture is applied | Painted with the object's color. The picture is seen separately with `read_content` |
| Scenes over 15,000 triangles | As is | Fewer segments or bounding boxes, and it says so |
| Edge smoothing | The GPU's method | resvg's method |

What is the same: object positions, shapes, colors, the view and ids. Picking follows the person's screen.

## 5. What is stored (proposal)

### 5.1 Space rules

- Right-handed. y is up, x is right, z is toward the front (the camera).
- Lengths have no fixed unit. The scene can carry a unit name for display only (`unit: "m"`).
- Rotations are in degrees and are applied in x, y, z order. These values are easy for the AI to read and write.
- A shape's origin is its center. A plane lies flat at y=0 and faces up. Cylinders and cones have their height along y.

### 5.2 Record kinds

| Kind | Fields | Meaning |
| --- | --- | --- |
| `object` | `name`, `shape`, shape fields, `position`, `rotation`, `scale`, `color`, `texture`, `group`, `order`, `detail`, `hidden` | One object |
| `group` | `name`, `position`, `rotation`, `scale`, `group`, `order`, `hidden` | A group. Its position, rotation and scale apply to the objects and groups inside |
| `camera` | `target`, `yaw`, `pitch`, `distance`, `fov`, `projection` | The scene's default view. Only one |
| `light` | `yaw`, `pitch`, `ambient` | One directional light and the ambient level. Only one |
| `scene` | `background`, `unit` | Background color and unit name. Only one |

- `shape` and shape fields
  - `box`: `size: [width, height, depth]`
  - `sphere`: `radius`
  - `cylinder`, `cone`: `radius`, `height`
  - `plane`: `size: [width, depth]`
  - `extrude`: `profile: [[x, y], ...]` (a closed 2D outline), `depth`. Walls from a floor plan, a flat letter shape
  - `lathe`: `profile: [[r, y], ...]`, `segments`. A vase, a cup, a turned column
  - `mesh`: `vertices: [[x, y, z], ...]`, `faces: [[i, j, k], ...]`. Up to 5,000 triangles per object (proposal)
  - `model` (later): `file` (work file id, glTF), `bounds`, `triangles`. The extent and triangle count recorded at import (section 10.4)
- `position`, `rotation` and `scale` are three numbers each, relative to the group. `color` is `#rrggbb`.
- `texture` (section 10.3): `{ file, repeat?, faces? }`. `file` is a work file id. Whether it is in the first version is question 5 in section 14.
- `detail` is `low`, `normal` or `high`. A sphere has 120, 224 or 992 triangles, and a cylinder 48, 96 or 192.
- `order` is the order inside the group. The object list and Shift picking use this order (section 7.3).
- **Face names.** So picks and textures can point at faces, each shape names its faces. A box has `top`, `bottom`, `left`, `right`, `front`, `back`. A cylinder has `top`, `bottom`, `side`. An `extrude` has `cap`, `base`, `side-<n>` (the n-th edge of the outline). A `mesh` uses triangle numbers.

### 5.3 What is not stored

The view the person turned to, what is picked, and the object under the pointer are screen state. They are not stored and do not enter the change history. When several people are on the work, each sees it from their own view.

### 5.4 Checks (`validate`)

- Errors: an unknown `shape`, a value that is not a number, a size of 0 or less, an outline that is not closed or crosses itself, `faces` numbers out of range, a missing group, a group that contains itself, a wrong color format, a file id that does not belong to this instance.
- Notices: an object that is only behind the camera and cannot be seen, an object more than 1,000 times bigger or smaller than the others, a scene over the AI picture limit (15,000).
- That is the whole list of what is blocked. What goes where is the AI's decision (rawdev 2026-11-25).

## 6. AI operations (proposal)

As in other plugins, several operations are sent at once as `steps` of `apply_operation` (`plan` in plugin-system.md section 5).

| Operation | Input | What it does |
| --- | --- | --- |
| `object.add` | `shape`, shape fields, `name?`, `position?`, `rotation?`, `scale?`, `color?`, `group?`, `after?`, `detail?` | Adds an object |
| `object.set` | `id`, fields to change | Changes fields of an object |
| `object.place` | `id`, `on?`, `beside?`, `align?`, `gap?` | Puts an object on top of another, next to it, or lined up with it. The plugin computes the position from extents |
| `object.copy` | `id`, `count?`, `offset?`, `rotate?` | Makes several copies at a fixed step (a row of chairs, a row of pillars) |
| `object.remove` | `ids` | Removes objects |
| `group.add` | `name`, `members?`, `group?`, `position?`, `rotation?`, `scale?` | Makes a group and puts objects in it |
| `group.set` | `id`, fields to change | Changes fields of a group |
| `group.remove` | `id`, `keepMembers?` | Removes a group. With `keepMembers`, its contents move to the parent group |
| `order.move` | `id`, `group?`, `after?` | Moves to another group or changes the order |
| `camera.set` | `target?`, `yaw?`, `pitch?`, `distance?`, `fov?`, `projection?` | Sets the scene's default view |
| `light.set` | `yaw?`, `pitch?`, `ambient?` | Sets the light |
| `scene.set` | `background?`, `unit?` | Sets the background color and unit name |

- `object.place` reduces mistakes when the AI adds heights. It helps and does not block: the AI may also write a position directly with `object.set`. Whether to include it is question 7 in section 14.
- To make a view the person sent the default view, the AI puts those view values into `camera.set` as they are (section 7.5).

## 7. The person's screen (proposal, shown to rawdev as a picture before building)

### 7.1 Layout

1. The scene uses almost the whole screen. Text is in English.
2. Top bar: when something is picked, it shows the names of the picks, a small field and [Send] (the recommended shape in plugin-system.md section 6.3).
3. Small icons at the top right.
   - [Reset view]: go back to the scene's default view.
   - View menu: Front, Back, Left, Right, Top, Iso.
   - Open the object list. The list is folded and opens at the side.
4. Saving is done from the host's output menu. The screen passes its current view to `saveOutput` as `view`, so the file shows exactly what the person sees.
5. Those are all the person's buttons. There are no buttons to make, move or recolor objects. The person picks and talks, and the AI does that (rawdev 2026-12-05).

### 7.2 Moving the view

| Input | What it does |
| --- | --- |
| Drag with the left button | Orbit around the center |
| Drag with the right button, or Shift and drag | Pan |
| Wheel | Zoom in and out, toward the point under the pointer |
| Two fingers (touch) | Pan and zoom |
| F with something picked | Fit the picks in the screen |

- Click and drag are told apart by distance. Releasing within 4 pixels is a click (pick). Moving more is a drag (view). A drag does not change what is picked.
- The view lives only on the screen (section 5.3).

### 7.3 Picking

The rules are the same as aic.story's novel.md section 25 (rawdev: "shift 기능도 넣어주고, 버튼 없이 그냥 클릭하면 클릭만 선택되는 기능(멀티 풀리게)", "add Shift, and make a plain click pick only what was clicked, clearing the rest").

1. **What was clicked.** The first triangle hit by the ray through the clicked point (section 4.2 item 5). It is the same object WebGL draws there.
2. **Plain click.** Picks only the clicked object and clears the rest. Clicking an object that is already the only pick again does not turn it off.
3. **Ctrl or Cmd.** Adds or removes one. What is added becomes the anchor for Shift.
4. **Shift.** Picks from the anchor to the clicked object in object list order (groups expanded, `order` in section 5.2), including the anchor. Shift again from the same anchor replaces the earlier Shift range with the new one, and keeps what Ctrl picked. Without an anchor it adds just one.
5. **Esc and clicking empty space.** Clear all picks. The anchor is cleared too. While picking faces, Esc first goes back to picking objects.
6. **Picking faces (proposal, question 3 in section 14).** Double-clicking a picked object switches to picking faces inside it. Items 2 to 5 work the same for faces (Shift uses the face order in section 5.2). This is for talking about something smaller than an object, like "round this face" or "put a picture on this face".
7. **Object list.** Picks with the same rules as the scene. Hidden, very small and hidden-by-setting objects, and groups, are picked here. A pick in the scene shows in the list, and a pick in the list shows in the scene.
8. **Objects behind others (proposal, question 4 in section 14).** Alt and click switches to the object right behind the current pick at the same point. Clicking again goes one further back. Knowing every object the ray hits, in order, is a strength of the ray test.
9. **Groups.** A click in the scene always picks an object. Groups are picked in the list.

### 7.4 What is shown

1. The object under the pointer (or the face, while picking faces) gets a thin outline, so the person sees what a click will pick before clicking. Finding it on every mouse move takes under 1 ms (section 3.5).
2. Picks get an outline in a clear color and a light tint. Parts hidden behind other objects show as a dotted outline, so a pick never seems to disappear.
3. These marks are drawn only on the screen. The AI's picture shows them only when the AI asks with the view condition `highlight` (section 8.2).

### 7.5 Sending

1. Every time the picks change, the screen calls `setPick`, and `null` when there are none. This does not wake the AI.
2. [Send] sends with `shareSelection`. `role` is left out (default `change`).
3. The payload shape is `aic.3d/selection-1`.

```json
{
  "objects": ["o3", "o7"],
  "groups": ["g2"],
  "faces": [{ "object": "o7", "face": "top" }],
  "view": { "camera": { "target": [0, 0.5, 0], "yaw": 35, "pitch": 25, "distance": 9, "fov": 50, "projection": "perspective" } },
  "point": { "object": "o7", "face": "top", "at": [1.2, 0.8, -0.4] }
}
```

- `records` holds the ids of the picked objects and groups, in pick order. For a picked face, it holds that face's object id.
- `view` is the view the person was looking from. The AI passes it as is to `read_image` as the view condition and sees the picture the person saw.
- `point` is the world position of the last click. It tells the AI where "one more here" means.

## 8. What the AI reads (proposal)

### 8.1 `read_concept`

```text
3D scene. y is up, x is right, z is toward the default camera. Units: m.
14 objects, 2 groups, 3,120 triangles (the AI picture draws up to 15,000).
Camera: target 0,0.5,0 yaw 35 pitch 25 distance 9 fov 50 perspective
Light: yaw 30 pitch 50 ambient 0.25. Background #ffffff
- g1 group "Table" at 0,0,0
  - o1 box "Top" size 2,0.1,1 at 0,0.75,0 color #8b5a2b | world x -1..1 y 0.7..0.8 z -0.5..0.5
  - o2 cylinder "Leg" r 0.05 h 0.7 at -0.9,0.35,-0.4 | world x -0.95..-0.85 y 0..0.7 z -0.45..-0.35
Relations:
- o2 touches o1 (top of o2 at y 0.7 = bottom of o1)
- o5 "Lamp" floats: nothing under it, 0.12 above o1
- o6 overlaps o7 by 0.05 in x
```

- Each object shows its extent in world space (`world`). The AI can decide "on top of" or "next to" without multiplying group positions and rotations.
- Relations are computed from bounding boxes (proposal). The AI knows what touches, floats and overlaps without a picture. Whether to compute them from the real surfaces instead of bounding boxes will be decided during implementation.
- The triangle count and the AI picture limit are shown.

### 8.2 `read_image` and view conditions

`describe().views` declares these fields (plugin-system.md section 8).

| Field | Value | Meaning |
| --- | --- | --- |
| `preset` | `front`, `back`, `left`, `right`, `top`, `bottom`, `iso` | A fixed view that fits the whole scene |
| `camera` | The fields of `camera` in section 5.2 | Look from this view. The `view.camera` the person sent can be passed as is |
| `sheet` | List of view names (up to 4) | Puts several views in one picture. One call shows front, top, side and iso |
| `only` | List of object and group ids | Draw only these |
| `highlight` | List of object and group ids, or `{ object, face }` | Draw an outline like the pick mark |
| `labels` | `true` | Write each object's id in small text. Used to match objects in the picture with ids |

- Unknown ids or wrong values are rejected with `view_rejected`. They are never dropped quietly.
- For `aiGuide`: after placing objects, check first with the extents and relations in `read_concept`, then check shape and proportion with a `sheet` in `read_image`. If the person sent a selection, look from its `view`.

### 8.3 `describeSelection`

```text
The person picked 2 objects, 1 group and 1 face, in this order:
- o3 sphere "Lamp shade" in g2 "Lamp" | world x 0.8..1.2 y 1.1..1.5 z -0.2..0.2
- o7 box "Shelf" | world x 1..2 y 0.6..0.7 z -0.5..0.5
- g2 group "Lamp" (2 objects)
- face top of o7 "Shelf" (y 0.7, x 1..2, z -0.5..0.5)
The person was looking from: {"camera":{"target":[0,0.5,0],"yaw":35,"pitch":25,"distance":9,"fov":50,"projection":"perspective"}}
Last click: on o7 face top at 1.2,0.8,-0.4
```

### 8.4 `read_content`

Shows the texture picture files the scene uses, as pictures. This is needed because textures appear only as colors in the AI's picture (section 4.3 item 3). It shows only files that this instance's records point to (plugin-system.md section 8).

## 9. Outputs

1. **SVG.** `renderOutput` writes the list from section 4.2 item 6 as `polygon` elements. To keep it small, positions are integers or steps of 0.1, and colors are `#rrggbb` (section 3.4 item 2).
2. **PNG.** The core draws the SVG with resvg. The plugin has nothing extra to do.
3. **HTML (proposal, question 8 in section 14).** A self-contained HTML file with the same `draw.js` and the scene JSON, so it can be turned around. This follows rawdev's "가능하면 aic의 결과물을 모두 html로 보고 싶은거야" ("if possible, I want to see every AIC output as html", 2026-12-05). The fixed script is allowed in the CSP by its sha256, and the scene goes in a `<script type="application/json">` block. No outside addresses are used. Textures use the current way the core puts originals in when saving (`asset:<key>`, memos-and-files.md section 9 item 11).

## 10. Exchanging data with other screens

### 10.1 Principles

rawdev: "3d 플러그인이 되면, 데이터 공유가 더 중요해져. 텍스쳐 같은 문제도 한번에 해결될 듯 해" ("once there is a 3D plugin, data sharing becomes more important. Problems like textures will probably be solved at once", 2026-12-06).

1. The 3D screen does not get its own path for receiving textures and model data. It relies on plugin data exchange (draft_plugin_exchange.md).
2. The source screen exports AIC JSON with `export_data` (one of five shapes: `tree`, `table`, `graph`, `list`, `file`). The AI reads the description, writes import instructions, previews with `import_data`, and then imports. The 3D plugin and the source plugin do not know each other.
3. Data files live only in a temporary folder inside the AIC data folder, never in the DB or the work folder. They are deleted when the core starts or stops, and after a day (section 3.4 of that draft).
4. The instruction words are the common `select`, `map`, `drop` and `place`, plus `options` for 3D only (section 13 item 16 of that draft).

### 10.2 `data` in `describe()`

```json
{
  "data": {
    "exports": {
      "shape": "tree",
      "summary": "Groups and objects of the 3D scene",
      "fields": {
        "name": "Object or group name",
        "shape": "box, sphere, cylinder, cone, plane, extrude, lathe, mesh or model",
        "size": "Shape fields such as size, radius, height, profile, vertices, faces",
        "position": "x, y, z inside the parent group. y is up",
        "rotation": "Degrees around x, y, z, applied in that order",
        "scale": "x, y, z",
        "color": "#rrggbb",
        "texture": "Work file id of the picture on the object",
        "world": "Computed extent in world space: x, y, z ranges"
      }
    },
    "imports": [
      { "shape": "tree", "summary": "A scene from another 3D screen. Groups stay groups", "instructions": { "select": "subtree", "place": "append, under a group id, or replace the whole scene" } },
      { "shape": "table", "summary": "Each row becomes an object: 3D bars or points", "instructions": { "map": "columns to x, y, z, size, color, name", "options": "shape (box or sphere), scale per column" } },
      { "shape": "list", "summary": "Each item becomes an object laid out in a row or a grid", "instructions": { "map": "item fields to name, shape fields, color", "options": "arrange (row or grid), gap" } },
      { "shape": "file", "summary": "Pictures become textures on objects. glTF becomes a model object (later)", "instructions": { "select": "file keys", "place": "on objects or faces for textures, under a group for models", "options": "repeat" } }
    ]
  }
}
```

- The export scope is the whole scene, record ids, or a selection the person sent. Picked faces (`faces`) are exported as their objects.
- Not included (`notIncluded`): the view the person turned to. `camera`, `light` and `scene` go in side fields next to the tree.
- For a picture, the core's `picture` exports SVG or PNG as the `file` shape. The 3D plugin has nothing extra to do.
- `graph` (nodes as spheres, edges as cylinders) needs a layout step, so it comes later.

### 10.3 How a texture comes in

1. The source screen exports a picture as the `file` shape. For example, a picture from the PNG screen, or a picture of any screen drawn with `picture`. The picture is a temporary file in the AIC temporary folder.
2. The AI reads the description (file count, bytes, names, width and height) and writes instructions. For example: `{ "select": { "files": ["img1"] }, "place": { "mode": "on", "at": ["o3", { "object": "o7", "face": "top" }] }, "options": { "repeat": [2, 2] } }`.
3. The preview shows which objects and faces get the picture.
4. On import, the core stores the picture under the normal work file rules. As decided in section 13 item 15 of that draft, pictures are not shrunk: up to 10MB they go in the DB, above that in the screen's folder inside the work folder (`aic-screens/aic.3d/<instance id>/`), and the limit is 1GB. The 3D plugin's `importData` writes that file id into the object's `texture`.
5. The person's screen gets the picture with `readFile` and applies it with WebGL. The screen gets the reduced picture, or the original for a file in the work folder (memos-and-files.md section 9). The AI sees the picture with `read_content`, and as a color in `read_image` (section 4.3 item 3).

### 10.4 Model data

1. **Small models as JSON.** Another 3D screen, or a screen that makes models, exports `tree` or `list` items with `mesh` `vertices` and `faces`. The logic knows the triangles, so the AI's picture, extents and relations all work. Over 5,000 triangles per object (proposal), the preview says so.
2. **Large models as files (later).** A glTF comes in as the `file` shape and is stored as a work file, and an object with `shape: "model"` points to that file id. The person's screen gets it with `readFile` and draws it with WebGL.
   - Plugin logic cannot read file bytes. So the data must carry the extent and triangle count at import for the model to appear in `read_concept`, relations and the AI's picture (as a bounding box). If the source cannot give those fields, the extent is unknown.
   - For the AI to see the shape of a large model, the core method in section 4.3 item 4 is needed.
   - The data exchange draft has no way yet to wrap a file that has no source screen, such as a glTF file the person added to the work (question 6 in section 14).
3. **Standard formats with the outside of AIC.** glTF is used only for exchange with tools outside AIC. Between plugins, AIC JSON and the `file` shape are used. Exporting glTF needs a new output format in the core, because the output formats today are only `html`, `svg` and `png`. STL comes after that.

## 11. Not in the first version

1. Shadows, reflections, transparency
2. Importing large models (glTF, STL, OBJ). Section 10.4 item 2
3. Smooth shading. Each face has one brightness, so spheres show their facets
4. Handles for the person to drag, move or rotate objects
5. Motion. Moving pictures are the job of aic.animation
6. Several lights, colored lights
7. Making new shapes by adding and subtracting parts (boolean operations)
8. Textures are decided in question 5 of section 14

## 12. Plugin id

The proposal is `aic.3d`. The screen name (`title`) is "3D Scene" and the folder is `packages/plugin-3d`.

- It is short and says what it is. It follows the id rule (lowercase letters, digits and `-`, 2 to 40 characters).
- `aic.scene` was also considered, but aic.story already uses "scene", which could confuse the AI and people.

## 13. Order of work and tests

1. **`src/draw.js`.** Triangle splitting (shapes, `extrude`, `lathe`, `mesh`), group math, extents and relations, the view matrix, the ray test, the SVG painting order. Tested in node:
   - The same input gives the same result.
   - The ray test picks the same objects as the test reference (the 4,800 points in section 3.5).
   - The SVG of a 15,000-triangle scene fits in 1MB and is made in QuickJS within 2 seconds.
2. **Logic.** Records, operations, `validate`, `project` (with relations), `renderOutput`, `views` (with `sheet`), `describeSelection`, `readContent`. Tested with `logic.test.ts` like other plugins.
3. **Screen proposal.** Before building, show the layout in section 7.1 to rawdev as one picture.
4. **Screen.** WebGL, moving the view, picking (objects, faces, list), sending. `build.mjs` copies in `draw.js`, and a test checks that the two copies are the same.
5. **Real-browser check.** Runs with a temporary core and Edge, like `tests/browser/plugin-isolation.check.mts`. Run Edge without a window, with the GPU off, and with a visible window.
   - Compute where objects are on the screen and click them. Check the results of plain click, Ctrl, Shift, Esc, Alt and double-click through the content of `setPick`, and check that the order rules match novel.md section 25.
   - A drag of more than 4 pixels does not change the picks.
   - Clicking near an edge (1 to 2 pixels from the object border) and near crossing lines of parts that cut into each other picks the object shown on the screen. The test (only the test) reads the WebGL id picture and compares it with the ray test.
   - After [Send], check that the `read_selection` text, and `read_image` called with that text's `view`, show the same positions and shapes as the screen.
   - Compare a screenshot of the screen with the `read_image` PNG pixel by pixel, and check that the only differences are those in the table in section 4.4.
   - Measure frames per second while orbiting a large scene (100,000 triangles).
6. **Let the AI build.** Ask the AI to make a room, a chair, a vase and so on, and check whether it can fix them using only the relations in `read_concept` and `sheet` pictures. Add the operations and reads that turn out to be missing.
7. **Data exchange.** Add `exportData` and `importData` after draft_plugin_exchange.md is built. Check texture import in a real browser.
8. **Manual and samples.** A sample exported with `aic export-sample` from a real work, an icon, `aiGuide`.

## 14. Open questions

1. **Drawing the person's screen.** WebGL (proposal), or the software drawing of the first draft. Software drawing makes the person's and the AI's pictures fully identical, but it cannot handle large models, crossing lines or textures (section 3.7).
2. **The AI's picture.** Use the core's current SVG method in the first version (proposal), and decide whether to add a way for the core to take and draw a 3D scene when textures and large models come in (section 4.3 item 4). If it is added, the core session decides the contract.
3. **Picking faces.** Double-click a picked object to pick its faces (proposal), or a small switch at the top (Object, Face).
4. **Picking objects behind others.** Whether to add Alt and click to switch to the object behind at the same point.
5. **Textures in the first version or not.** If included, they are built together with `file` import in data exchange. Section 13 item 15 of the data exchange draft (pictures are not shrunk, above 10MB they go to the screen folder, the limit is 1GB) applies to 3D textures as it is. That decision started as section 12 item 2 of that draft (what to do with large pictures). What remains for 3D is at what size to show large pictures on the screen and to the AI. The screen gets the reduced picture (the original for work folder files), and the AI's picture shows a color.
6. **Files without a source screen.** Whether data exchange should get a way to wrap and import a file the person added to the work, such as a glTF or a picture. Today that draft needs a screen that exports.
7. **Placement helpers.** Whether to include `object.place` (`on`, `beside`, `align`).
8. **HTML output.** Whether the first version includes an HTML file that can be turned around.
9. **The person moving objects.** Not in the first version (proposal). The person picks and tells the AI, and the AI moves it.
10. **Plugin id.** `aic.3d` (proposal) or `aic.scene`.

## 15. What rawdev said

- 2026-12-06: asked whether a 3D screen plugin is possible, and said it is a "간단한 렌더링 기능" ("simple rendering feature"). Asked to test WebGL first and then write a design draft (relayed by the core session).
- 2026-12-06, during the first test: "선택이 잘되는게 중요해" ("picking working well is important"). That is why the picking test in section 3.5 was added and sections 7.3 and 7.4 are detailed.
- 2026-12-06 (relayed by the core session): "3d 플러그인이 되면, 데이터 공유가 더 중요해져. 텍스쳐 같은 문제도 한번에 해결될 듯 해" ("once there is a 3D plugin, data sharing becomes more important. Problems like textures will probably be solved at once"). That is why textures and models come in through data exchange (section 10).
- 2026-12-06, after reading the first draft: "이 플러그인 목적을 먼저 상기 해야해. 이것으로 게임이나 그런 것을 만들게 아냐. 목적은 ai가 3d를 생성해내고, 사용자가 디테일하게 선택해서 ai와 대화하는거야." ("Remember the purpose of this plugin first. It is not for making games or things like that. The purpose is that the AI generates 3D, and the user picks in detail and talks with the AI.") And three questions: "삼각형 15k가 일반 모델링에서 충분해?" ("Are 15k triangles enough for general modeling?"), "모델 생성을 어떻게 해?(불러오기, ai 가 생성)" ("How are models made? Importing, or the AI generating?"), "ai가 생성하면 그림을 보고 생성할 수 있어? (플러그인이 충분한 인터페이스를 제공해?)" ("When the AI generates, can it look at the picture while generating? Does the plugin give a good enough interface?"). Sections 1 and 2 are the answers. Textures and large scenes were measured, and the proposal for the person's screen changed to WebGL.
- 2026-11-25: "aic 플러그인은 보여주고 선택사항을 ai와 공유하는거야" ("an AIC plugin shows things and shares what is picked with the AI"). On 2026-12-05 rawdev called simple buttons for people and detailed picking "우리의 일관된 설계 철학이야" ("our consistent design philosophy").
- 2026-11-24: keep plugin screens simple, and propose before changing a screen.
- 2026-11-25: plugin guide text and screen text are written in English.
- novel.md section 25: "shift 기능도 넣어주고, 버튼 없이 그냥 클릭하면 클릭만 선택되는 기능(멀티 풀리게)" ("add Shift, and make a plain click pick only what was clicked, clearing the rest").
- 2026-12-05: "가능하면 aic의 결과물을 모두 html로 보고 싶은거야" ("if possible, I want to see every AIC output as html").
