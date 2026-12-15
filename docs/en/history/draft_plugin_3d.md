# Draft design for a 3D rough draft (storyboard) plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_3d.md). The Korean file is the source.

Status: draft. What is decided is the direction of a 3D storyboard and the scope of the first version (rawdev 2026-12-14: "확정해", "Make it final"), drawing the person's screen with Three.js (rawdev 2026-12-14), the id and the folder. The rest is not yet decided by rawdev. The first draft, written on 2026-12-06, was a screen where the AI builds meshes from parts. On 2026-12-08 rawdev said "메쉬를 만드는 것보다 차라리 본 애니메이션을 컨트롤 하는게 더 적합하지 않을까" ("wouldn't controlling bone animation fit better than making meshes?"), and this draft was rewritten in that direction (sections 1 and 2). The test results in section 3 (actually running WebGL and software drawing inside a plugin screen) are used as they are. On 2026-12-14 rawdev said they see this plugin as a rough draft, like the cartoon storyboards drawn in SVG, and not as a finished 3D screen, and that the point of AIC is fast communication with the AI. So cuts are now at the center, and the first version is divided again (sections 1.4, 1.5 and 11). Open questions are collected in section 14. 999, 032 and the design documents will be updated after decisions are made.

## 0. Summary

- **Purpose.** This is a storyboard made in 3D. The AI quickly makes, for each cut, who is where in what pose and where the camera looks from. The person picks on the screen and speaks, and the AI fixes only that part at once. It is not a tool for making finished 3D screens or games. Finishing is the work of a video-making AI, an AI that writes a renderer in code, or tools such as Blender (sections 1.4 and 2.5).
- **Fast communication is the measure (rawdev 2026-12-14: "aic의 관점이 빠른 ai와의 소통이야", "The point of AIC is fast communication with the AI").** A shape is made once, and after that only a few values change (section 1.5).
- **The AI makes shapes with short code (decided, rawdev 2026-12-14).** Things that are hard to build from basic shapes, such as a monster, a crane or a building, are written by the AI as code. The code runs once in an isolated place, each part keeps a name so the person can pick it, and if joints are written with it, the shape can move (sections 3.10 and 5.8). For people, the plugin's mannequin is used.
- **Importing files moves to the second version (decided, rawdev 2026-12-14).** Plain grey shapes are enough for a rough draft. The design for importing glTF, VRM and BVH stays in section 10.
- **The AI checks with numbers and pictures.** With `read_concept` it reads numbers: each joint's world position and angle, whether it is past its rotation range, whether the feet touch the floor, and whether body parts cut into each other. With `read_image` it sees a picture of one moment, or of several moments in one picture (section 8).
- **Picking gets the most care (rawdev 2026-12-06: "선택이 잘되는게 중요해", "picking working well is important").** Clicking the body picks the joint that moves that part, and the time bar picks moments, ranges and keyframes. The rules are the same as aic.story and aic.animation (section 7).
- **Drawing.** The person's screen draws with Three.js (rawdev 2026-12-14, "Three.js 로 정해", "Go with Three.js"). The bone math (multiplying joints in order, placing hands and feet at a target, values between keyframes), the triangles of the mannequin and props, and the SVG the AI sees live in one file, `src/draw.js`. Three.js only takes the result and draws it, so the person and the AI see the same pose (section 4).
- **The records are the source (rawdev 2026-12-14).** There is one set of rules for turning objects and motion into records, and the screen builds the scene only from records. The AI changes records, and the plugin's code applies them to Three.js (section 5.7).
- **Cuts are at the center, and MP4 is in the first version (decided, rawdev 2026-12-14).** The scene is divided into cuts, and the camera moves in each cut. The agreed draft is exported as MP4 for a video-making AI, or an AI reads the record values and builds the finished work in code (sections 5.6 and 9).
- **Exporting glTF (GLB) and BVH is also in the first version (rawdev 2026-12-14: "glTF, BVH 같이 넣자", "Let's put glTF and BVH in too").** The shapes and motion of the draft can be taken to Blender, Unity or Godot and worked on there. The screen makes the files, so the core does not change (section 9 item 3). Importing stays in the second version.
- **Not an official plugin (rawdev 2026-12-08).** rawdev publishes it to the registry site under a personal account. So its id does not start with `aic.` but with rawdev's site account name: `rawdev.threejs-storyboard`, and it is not kept in this repository's `packages/plugin-*` (section 12).

## 1. Purpose

### 1.1 The first purpose (rawdev 2026-12-06)

rawdev: "이 플러그인 목적을 먼저 상기 해야해. 이것으로 게임이나 그런 것을 만들게 아냐. 목적은 ai가 3d를 생성해내고, 사용자가 디테일하게 선택해서 ai와 대화하는거야." ("Remember the purpose of this plugin first. It is not for making games or things like that. The purpose is that the AI generates 3D, and the user picks in detail and talks with the AI.")

### 1.2 The change of direction (rawdev 2026-12-08)

The first draft was a screen where the AI makes meshes from boxes, cylinders and pushed outlines. In the same week, after looking at how AI makes 3D (Blender MCP, Text To Cad, games made with AI) and at a Godot relay, rawdev asked two things.

- "3d 플러그인에 bone 적용해서 움직일 수 있을까?" ("Could we apply bones in the 3D plugin and move them?")
- "지금 플러그인으로 적당한게 메쉬를 만드는 것보다 차라리 본 애니메이션을 컨트롤 하는게 더 적합하지 않을까해" ("For a plugin as it is now, I think controlling bone animation would fit better than making meshes.")

Then, after checking whether models can be brought in from standard files, rawdev said "이 방향으로 초안 다시 써" ("rewrite the draft in this direction").

### 1.3 What this purpose requires

1. **The AI can control things and check them itself.** The operations match how the AI thinks (joint names, angles, time, target positions), and the AI can check the result with numbers and pictures.
2. **The person can point at exactly what they mean.** Joints, a point on the body, props, moments, ranges and keyframes can be picked, and they reach the AI as ids and numbers.
3. **What the person sees and what the AI sees are the same.** Same bones, same angles, same moment, same view, same ids. Where they differ, section 4.4 says where.

Physics, sound, game controls, photo-like pictures and detailed meshes are not the purpose. Playback only needs to be good enough for the person to watch the motion and pick from it.

### 1.4 A rough draft, not the finished work (rawdev 2026-12-14)

rawdev: "three.js가 완성된 3d화면을 만드는 것을 목표로 하는거야? 난 우리 카툰 스토리 보드를 만들때 svg로 만드는 것처럼 그냥 초안이라고 봤어" ("Is Three.js here to make a finished 3D screen? I saw it as just a rough draft, the way we make our cartoon storyboards in SVG").

1. **What it does.** Before the finished work is made, it settles what is where, who does what in which pose, and where the camera is and how it moves.
2. **What is better than an SVG storyboard.** A scene made once is used again from other angles. In SVG a new angle means a new drawing, and in 3D only the camera values change. The same people and places also stay the same from cut to cut.
3. **Shapes may be rough.** Size, position, outline and movement are enough. Materials, reflections and shadows are the work of the tool that finishes it.

### 1.5 The measure is fast communication with the AI (rawdev 2026-12-14)

rawdev: "aic의 관점이 빠른 ai와의 소통이야" ("The point of AIC is fast communication with the AI"). What to include is decided by one thing: does it shorten the time from the person picking and speaking to the screen changing?

1. **Shapes and values are separate.** The code of a shape is written once at the start. Moving, turning, poses, colors and cameras are values, so the AI writes little. For the monster in section 3.10, the shape code is 1,794 characters, and a pose with an arm raised and the mouth open is 212.
2. **What was picked is the address.** What the person clicked goes to the AI as the cut, the moment, the character, and the name of the joint or part. The AI does not have to look for the place in long code.
3. **The AI reads only that cut.** `read_concept` and `read_image` can be narrowed to one cut. What values can confirm is not checked with a picture.
4. **The screen changes only what changed.** There is no rebuild or reopening, and playback goes on (section 5.7 item 4).
5. **Rough first.** The AI first places every cut with boxes and mannequins and shows it, and then shapes the things the person picks. `aiGuide` says to work in this order.
6. **Slow work happens once, at the end.** An MP4 is made only when the person asks.
7. **The time is measured.** Section 13 item 6 measures from the moment the person sends to the moment the screen changes. The number to compare with is the 14 to 18 minutes one fix of the draft took in the first video of section 2.5. Our own time is not measured yet.

## 2. Why bones instead of meshes, and the answers to the first three questions

### 2.1 Why controlling bones fits this plugin better

1. **It is something the AI does well.** The AI is weak at making shapes with many curved surfaces, like people or animals, from parts and numbers. Pose and motion are work with numbers (joint angles, time, keyframes, target positions), and the AI handles those well.
2. **There is a lot to pick, in detail.** Joints, moments, ranges and keyframes can be picked together, which makes it easy to point narrowly, as in "the left knee looks awkward at this moment". This is the same kind of picking rawdev settled on in aic.animation, with the stress on "선택을 디테일하게" ("detailed picking").
3. **The work splits cleanly with outside tools.** Outside tools (Blender, and generation services or web services that add bones automatically) are good at making models. AIC becomes the place where people and the AI move that model and talk about it. Because the plugin does not make meshes itself, the big problem of the earlier draft, "the AI cannot see large meshes", also gets smaller. What matters to the AI is not the mesh but the bones.

(2026-12-14) The first reason still holds for detailed shapes. But a test showed that the AI makes the rough shapes a draft needs well with short code (section 3.10), so the AI now makes shapes too (section 5.8). Moving them with bones stays as it was.

### 2.2 Are 15,000 triangles enough? (question of 2026-12-06)

1. **The person's screen has no limit.** WebGL drew 1,000,000 triangles at 60 frames per second on the GPU (section 3.3). Even a large imported character is drawn as it is on the person's screen.
2. **The mannequin and props go into the AI's picture as they are.** The mannequin is about 4,000 triangles (proposal), and props are around 12 for a box and 224 for a sphere.
3. **An imported character appears in the AI's picture as one capsule per bone.** Plugin logic cannot read file bytes, so it does not know the mesh (plugin-system.md section 5). So at import the screen measures the body thickness around each bone and stores it, and the AI's picture draws the human shape as capsules of that thickness. This is judged to be enough for talking about poses. That it differs from what the person sees is written in section 4.4 and in the `read_image` answer. To make them look the same, the core needs a way to draw 3D (question 2 in section 14).

### 2.3 How are models made? (question of 2026-12-06)

| Method | What | First version |
| --- | --- | --- |
| The plugin's mannequin | A human shape made of capsules and boxes, 21 joints, height and proportions changed with numbers | Yes |
| Shapes the AI writes as code | Things that are hard to build from fixed shapes, such as a monster, a car or a building. With joints, they move | Yes (section 5.8) |
| A file the person picked | glTF 2.0 (GLB, and .gltf with the data embedded), VRM 0.x and 1.0, BVH | Second version (section 10) |
| Props the AI makes | Box, sphere, cylinder, cone, plane. They can be attached to a joint (a cup in the hand) | Yes |
| Files to convert first | FBX, Collada. The screen tells the person to convert them to glTF with Blender or FBX2glTF | A message only, in the second version |
| Receiving from other screens | The `table` of data exchange (draft_plugin_exchange.md) as keyframes | After the first version (section 10.5) |

- The plugin does not invent models or motion. The plugin shows and shares, and the AI does the controlling (rawdev 2026-11-25).
- `extrude`, `lathe` and `mesh` from the earlier draft are not operations. The AI does the same work with functions it calls in its code (section 5.8).

### 2.4 Can the AI look at the picture and control the character? (question of 2026-12-06)

There are three ways to check, and they work with the core's current contract.

1. **With numbers (`read_concept`).** For each joint: its world position, its angle, and whether it is past its rotation range. Also relations the plugin computes (feet and floor, body parts cutting into each other, the distance between a hand and a prop). The AI's vision is coarse and cannot find a foot floating 2 cm in a picture (section 8.1).
2. **With pictures (`read_image`).** View conditions give a moment (`time`), a named pose (`pose`), several moments in one picture (`strip`), a view, and joint name labels (`labels`) (section 8.2).
3. **With the person's picks (`describeSelection`).** The joints, moments and ranges the person picked, and the view they were looking from, reach the AI. The AI calls `read_image` with the same moment and view and sees the picture the person saw (section 8.3).

There is also work the AI will often get wrong: setting joint angles one by one to put a hand at a wanted position. So there is an operation that computes arm and leg angles from a target position (`pose.reach`, section 6). It plays the same role as `object.place` in the earlier draft.

### 2.5 The role of this plugin in how people really work (2026-12-14)

rawdev gave two videos and asked whether our plugin could have a role in them. The captions of both were read in full.

**1. Giving a draft made with Claude and Three.js to a video-making AI** (Chase AI, youtube.com/watch?v=a23gfI0mVqw). It is a 25-second monster film with 12 cuts, made in five steps: shot list, grey 3D draft, reference pictures, video generation, and fixing. The 3D draft is turned into a video and given to the video-making AI as a guide. The author spends the most time on the draft and says not to go on until you are happy with it. The first build took about 40 minutes and one fix took 14 (75 and 18 with Blender). The video is sponsored by a video generation service, and the numbers compare one work, one time.

- **Our role: the whole second step.** The plugin holds the shot list as cut records, makes the draft, lets the person pick and fix, and exports an MP4. The author did this without a plugin, so our value is not that it can be made, but that it can be picked and fixed at once.

**2. An alley video for which GPT-6.3 Astra wrote even the renderer** (코드깎는노인, youtube.com/watch?v=F-zxapuRPiE). One request and about two hours of work gave a 40-second video of walking through a Japanese alley, and a version you can walk through in a browser. It is about 3,400 lines of C++ and graphics code and 960 pictures in 4K, with light calculated through three bounces.

- **The quality of the picture is not our role.** This is a finished work, not a draft. We do not try to match it.
- **Our role: agreeing before a two-hour job is started.** This way of working has no place for the person to step in, and if the result is not right, the long job runs again. The width of the alley, where the shops and the vending machine stand, where the camera walks and how fast, and the direction of the sun can be settled first in a rough draft. After that the AI reads the positions, sizes and camera values with `read_concept` and writes the code of the finished work. For this use the record values matter more than the MP4.
- **What it cannot do.** It cannot take in a finished world made of code and let the person pick and fix it, because that code is not made of our records.

In both videos the finished work costs a lot of time and money. So a draft where people and the AI agree quickly is needed before it, and this plugin does that work. Handing a draft to a real video-making AI or a code-writing AI was not tested (section 13 item 7).

## 3. Test: what works in a plugin screen?

Sections 3.1 to 3.7 are the test done on 2026-12-06. At that time the plan was a screen that draws meshes, so the speed of bending meshes with bones (skinning) was not measured. That was measured with Three.js on 2026-12-14 (section 3.8).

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
3. Where objects cut into each other, back-to-front painting draws the area near the crossing line wrongly, and searching the drawn list also differs at 1.4% of points. WebGL compares depth at every pixel, so it draws crossing lines correctly, and it differed from the ray test at only 1 point. The mannequin's capsules overlap at the joints, so this difference matters.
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
2. The person's screen should use WebGL. Software drawing cannot handle the large meshes and textures of imported characters, or the capsules that overlap at the joints.
3. With the core's current method, the AI's picture ends at about 15,000 to 20,000 flat-colored triangles. The mannequin, the props and the capsule picture of imported characters fit within this.

### 3.8 Three.js (2026-12-14)

rawdev said "three.js로 플러그인 화면에서 되는지 시험해봐" ("Test whether Three.js works in a plugin screen"), so this was done under the same conditions as section 3.1 (a temporary core, a test plugin, Edge, the same PC). Three.js 0.187.0 was bundled into the screen file with esbuild, without changing it. It ran without a window, without a window and with the GPU off, and in a visible window, with the same results.

| Triangles (bent by 22 bones) | One frame, GPU | One frame, GPU off | One pick (bent on the CPU and tested) |
| --- | --- | --- | --- |
| 10,080 | 0.5 ms | 3.4 ms | 5 ms |
| 100,128 | 0.7 ms | 11.7 ms | 40 ms |
| 499,968 | 4.2 ms | 53 ms | 200 ms |

1. **It works.** It runs unchanged under the sandbox and PLUGIN_CSP. With only the needed parts bundled it is about 630KB (about 160KB with gzip), and it passes the checks of `aic plugin pack`.
2. **Our own bone math can be the only one.** When the joint angles our code computes are put into Three.js bones, the world positions of the joints match our math within a trillionth of a meter.
3. **Picking is right.** In three poses, the middle of each bone was clicked. 61 of 63 clicks gave that bone, and in the other 2 the spot was hidden, so the part in front was picked. Clicking with a real mouse and dragging to turn the view also work.
4. **Reading a GLB as is loses the textures.** Three.js fetches each texture again from a `blob:` address, and PLUGIN_CSP blocks that. Only the colors go missing and no error appears, so this needs care. A .gltf with `data:` contents fails to load. Both were solved without changing Three.js (section 10.1 item 2).
5. **The screen can be encoded as video.** Turning 60 WebGL pictures into H.264 with `VideoEncoder` took 0.3 seconds (0.7 seconds with the GPU off).
6. **Not checked.** The test GLB was written by Three.js itself. Files from Blender, VRoid or Mixamo, and browsers other than Edge, were not tried (section 13 item 5).

### 3.9 Turning objects and motion into records (2026-12-14)

rawdev said "animation과 object를 명확히 record로 변환 할 수 있어야해" ("It must be possible to convert animations and objects clearly into records"). So a Three.js scene was turned into records, a scene was built again from those records alone, and the two were compared (node, Three.js 0.187.0). The scene has 30 nested objects (each with its own position, angle and size), a character with 22 bones, a camera, a light, and motion in which every joint swings fast. The world positions of all objects and bones were compared at 400 moments of the motion.

| Motion | Reduced to | Keys per joint | Largest angle difference | Largest position difference | Size of the whole motion | Largest single joint |
| --- | --- | --- | --- | --- | --- | --- |
| 5 s, 151 frames | Not reduced | About 145 | 0.04 degrees | 0.6 mm | 91 KB | 4 KB |
| 30 s, 1,801 frames | 0.5 degrees | About 590 | 0.50 degrees | 18 mm | 378 KB | 22 KB |
| 30 s, 1,801 frames | 1 degree | About 405 | 0.99 degrees | 33 mm | 260 KB | 15 KB |
| 30 s, with small shaking | 1 degree | About 420 | 0.99 degrees | 33 mm | 270 KB | 16 KB |

1. **Every object comes back.** Names, parents, positions, angles and sizes are the same. With angles written to 0.01 degrees and positions to 0.1 mm, the difference is under 1 mm.
2. **Converting again gives the same records.** When the scene built from records was turned into records again, every character matched. Values do not drift by going back and forth.
3. **Motion differences stay within the limit used for reducing.** But a small angle difference grows along a chain of joints and is larger at the fingertips. So the limit must cover both the angle and the position of the hands and feet (section 5.7 item 6).
4. **Each joint must be stored separately.** Every time a record changes, the core keeps its full content from before and after in the change history. With a whole motion in one record, each fix to one elbow would add hundreds of KB. Split by joint, it adds less than a few tens of KB.
5. **Limit of the test.** The motion was made by code. Real motion capture files were not measured.

### 3.10 Shapes the AI writes as code (2026-12-14)

rawdev said "저 상태라면 3d 물체의 형태가 미리 정해진거잖아?" ("Then the shapes of the 3D objects are fixed in advance, aren't they?"), so shapes were made with code written by the AI. It ran in the same runner the core uses for plugin logic (QuickJS) with the same limits (2 s, 64MB, 1MB stack), and the AI (Opus) wrote the code.

| Shape | Code | Triangles | Parts | Joints | Time to make | Stored size |
| --- | --- | --- | --- | --- | --- | --- |
| Snail | 1,309 characters | 8,544 | 6 | None | About 0.25 s | 751 KB (not made compact) |
| Monster | 1,794 characters | 7,568 | 10 | 19 | About 0.2 s | 171 KB (shared points, written as whole numbers of 1 mm) |

1. **Rough shapes need only short code.** The first snail had a shell that was far too big. After looking at the picture, one line was changed and it was right.
2. **They move.** The monster's code wrote joints together with the shape, and which joint each point follows was set automatically by distance. After that, 212 characters of joint values raised an arm, opened the mouth and bent the tail. The left hand went from 0.95 m to 2.84 m high. Recalculating every point took about 35 ms in QuickJS. A sharply bent elbow shows a crease, which is fine for a draft.
3. **The same code gives the same shape.** Two runs matched in every character.
4. **Bad code is stopped.** `fetch`, `window` and `require` failed because they do not exist, endless code stopped at 2 seconds, and code that keeps taking memory stopped at the limit after about 3.5 seconds.
5. **Not checked.** Running it through an operation in a real plugin, drawing and picking it on the Three.js screen, and the time from the person's request to the change on the screen were not checked.

## 4. Drawing method (proposal)

### 4.1 The person's screen uses Three.js (decided by rawdev 2026-12-14)

1. The npm package `three` is used unchanged, and `build.mjs` bundles it into the screen file. It is not forked, because every new version would have to be merged, and the parts that need changing can be swapped in through openings Three.js provides. Three.js draws with WebGL 2. If that is missing, show "This browser cannot draw 3D" and show only the joint list and the time bar.
2. Shading is one light and an ambient level. The mannequin and props get one brightness per face so the edges between parts are visible.
3. **Three.js only draws.** `draw.js` computes the pose and motion and puts them into the Three.js bones and camera. The Three.js motion player (`AnimationMixer`) is not used, because with two sets of math the person and the AI could see different poses. The mesh of an imported character is a Three.js `SkinnedMesh`, which the GPU bends.
4. The GPU paints the textures of imported files. The PNG and JPEG pictures inside a GLB are unpacked into Blobs and read with `createImageBitmap`. This was confirmed to work under PLUGIN_CSP (section 3.8).
5. The floor is drawn as a light grid at y=0, so the person can see whether the feet touch the floor.

### 4.2 What `src/draw.js` does

As in aic.png, aic.mindmap and aic.animation, the math lives in one source file, `src/draw.js`. `build.mjs` copies the marked part into the screen file, and a test checks that the two are the same. No time, random numbers or global state, because logic runs inside QuickJS.

1. **The pose at a moment.** Compute values between the clip's keyframes. Joint rotations are converted to quaternions and joined smoothly (spherical interpolation), and the whole-body position is joined in a straight line. The joining style is `linear`, `ease` or `step` (hold until the next key), set per key. This does in 3D what `src/motion.js` does in aic.animation.
2. **Multiplying joints in order.** Starting from the rest pose, multiply each joint's rotation in order from the parent down. This gives each joint's world position and direction, and the rotations to put into the Three.js bones.
3. **Placing hands and feet at a target.** Compute the angles of two joints, the upper and lower arm (or the thigh and shin), from the target position and the direction the elbow (or knee) should point (`pose.reach`, section 6). If the result is past the rotation range, use the nearest value inside the range and say so.
4. **Triangles of the mannequin and props.** Split the mannequin's capsules and boxes and the props' shapes into triangles, and move the ones attached to a joint along with that joint.
5. **Capsules of an imported character.** For each bone, make a capsule from that bone to its child joint, with the thickness measured at import. The AI's picture and the check for body parts cutting into each other use these.
6. **Relations.** Compute the distance between the feet and the floor, body parts that are not neighbors cutting into each other (the distance between capsules), the distance between a hand and a prop, and joints past their rotation range (section 8.1).
7. **View.** The position, direction and matrix are built from the camera values. The Three.js camera on the screen and the AI's SVG use the same values.
8. **What a pick means.** On the screen, the Three.js `Raycaster` finds the first triangle hit by the ray through the clicked point. `draw.js` returns the joint that moves that triangle and the clicked position. For the mannequin, that is the joint of the capsule. For an imported mesh, it is the bone with the largest total weight on that triangle's vertices. Joint marks (small spheres) are picked the same way. A click takes 40 ms at 100,000 triangles, which is enough. Pointing happens often while the mouse moves, so large meshes use the id picture from section 3.5 for it.
9. **The AI's SVG.** Write the same triangles as `polygon` elements, painted from far to near.

### 4.3 The picture the AI sees

1. It keeps the core's current method. `renderOutput` writes SVG and the core makes a PNG with resvg.
2. It draws the mannequin, props and shapes made by code. For a cut, only what the camera sees is drawn. Above 15,000 triangles (proposal), the mannequin and props use fewer segments, and shapes made by code turn into one box per part, starting with the ones that look smallest in the picture. The `read_image` answer says so.
3. With the view condition `skeleton` on, bones are drawn on top as lines and joints as dots.
4. **A later method (question 2 in section 14).** If the core gets a way to take a 3D scene and draw it, the AI's picture matches the person's screen, including the mesh and textures of imported characters. This changes the core contract, so the core session decides it.

### 4.4 Where the person's and the AI's pictures differ (first version)

| What | Person's screen | AI's picture |
| --- | --- | --- |
| Body of an imported character (second version) | The file's mesh and textures | One capsule per bone, one color |
| Imported motion | The same. Both are made from the keys in the records | The same |
| Crossing lines of overlapping capsules | Correct | A back face can show a little near the crossing line |
| Edge smoothing | The GPU's method | resvg's method |

What is the same: bone positions and angles, props, the view, the moment and ids. Picking follows the person's screen.

## 5. What is stored (proposal)

### 5.1 Rules for space and time

- Right-handed. y is up, x is right, z is toward the front (the default camera). A character faces +z by default.
- Lengths are in meters. The mannequin's default height is 1.7. If an imported file uses another unit (BVH often uses centimeters), it is scaled at import.
- Time is in seconds. The screen also shows frame numbers, at 30 frames per second by default (`fps`).
- A joint's rotation is written in degrees, as how far it turned from the rest pose. Each joint has three names in words about the human body (section 5.3).

### 5.2 Record kinds

| Kind | Fields | Meaning |
| --- | --- | --- |
| `character` | `name`, `source`, `skeleton`, `map`, `position`, `rotation`, `proportions`, `color`, `hidden` | One character. It holds the skeleton |
| `pose` | `name`, `character`, `joints`, `root` | One named pose |
| `clip` | `name`, `length`, `fps`, `source` | One motion. The keys are held by `track` |
| `track` | `clip`, `target`, `channel`, `keys` | How the angle or position of one joint (or one prop) changes in one motion (section 5.7) |
| `model` | `name`, `code`, `joints`, `parts`, `mesh` | One shape the AI wrote as code (section 5.8). Several characters and props can use it |
| `prop` | `name`, `parent`, `shape`, shape fields, `position`, `rotation`, `scale`, `color`, `attach`, `hidden` | One object without joints |
| `camera` | `target`, `yaw`, `pitch`, `distance`, `fov`, `projection` | The scene's default view. Only one |
| `shot` | `name`, `action`, `length`, `play`, `camera`, `hide` | One cut (section 5.6). It is the center of this plugin |
| `light` | `yaw`, `pitch`, `ambient` | One directional light and the ambient level. Only one |
| `scene` | `background`, `floor`, `active`, `shots` | Background color, whether to draw the floor, the pose, clip or cut to show when opened, and the order of the cuts. Only one |

- **No record per joint.** The skeleton is held in one field, `skeleton`, of the `character`. If dozens of joints became nodes, the change history would grow fast, and the AI would have trouble finding what the person made in `read_concept` (as happened with 498 memos, ai-tools.md). A joint is pointed at by its name inside the character (`key`). Example: `leftLowerArm` of `c1`.
- **`skeleton`**: the list of joints. Each joint has `key` (a name unique within the character), `parent`, `rest` (position and rotation in the rest pose), `limits` (rotation range, in degrees), `radius` (capsule thickness) and `standard` (the standard name, section 5.3).
- **`source`**: one of `"mannequin"`, `{ model }` (a code shape with joints) and `{ file, format }`. `file` is a work file id, and `format` is `gltf`, `vrm` or `bvh` (second version).
- **`map`**: a table from the file's bone names to standard names (section 10.3). The mannequin has none.
- **`proportions`** (mannequin): proportions such as `height`, `shoulders`, `armLength` and `legLength`. Changing them changes the joint positions of the rest pose.
- **`joints`** (poses): only the changed values per joint, as in `{ "<key>": [x, y, z] }`. These are degrees turned from the rest pose, in x, y, z order. Joints not written stay in the rest pose. In operations the AI may also write words like `{ "bend": 40 }`, but only `[x, y, z]` is stored.
- **`root`**: the position and rotation of the whole body (the hips joint).
- **`keys`** (`track`): `[[t, x, y, z]]`, in time order. If the joining style is not `linear`, it is written fifth. `target` is `{ character, joint }` or `{ prop }`, and `channel` is `rotation` or `position`. One track has up to 2,000 keys (proposal).
- **`source`** (imported clip): `{ file, name, tolerance, error, frames }`. It says which motion of which file it is, what limit was used to reduce it, and how large the real difference is.
- **`attach`** (prop): `{ character, joint, offset? }`. The prop moves with that joint. A cup in the hand, a hat on the head.
- A prop's `shape` is `box` (`size`), `sphere` (`radius`), `cylinder` and `cone` (`radius`, `height`), `plane` (`size`), `model` (`model`, the id of a shape made by code), or `group` (no shape, only for grouping).

### 5.3 Joint names and rotation words

1. **Standard names.** VRM's humanoid bone names are used. The mannequin's 21 joints are `hips`, `spine`, `chest`, `neck`, `head`, and on the left and right sides `shoulder`, `upperArm`, `lowerArm`, `hand`, `upperLeg`, `lowerLeg`, `foot` and `toes` (with the side in front, as in `leftUpperArm`). Fingers are not in the first version's mannequin. An imported character keeps its finger bones if it has them.
2. **Rotation words.** So the AI does not mix up x, y and z, each joint has three names in words about the human body.
   - `bend`: bending and straightening. Bending the elbow or knee is +.
   - `side`: moving away from and toward the body. Moving away is +.
   - `twist`: twisting around the bone. Turning outward is +.
   The plugin decides which direction these three are for each joint. `read_concept` writes the same value both with these names and as `[x, y, z]`.
3. **Rotation range.** The mannequin uses common human ranges by default (for example, elbow `bend` 0 to 150, `side` 0). An imported character uses the same defaults, by standard name. Going past the range is not blocked, only reported (section 5.5).

### 5.4 What is not stored

The view the person turned to, the moment being played, whether it is playing, what is picked, and what is under the pointer are screen state. They are not stored and do not enter the change history. When several people are on the work, each sees it from their own view and moment.

### 5.5 Checks (`validate`)

- Errors: an unknown joint name, a value that is not a number, keys not in time order, a key outside the clip length, a size of 0 or less, a prop attached to a missing character or joint, a skeleton whose parent chain loops back into itself, a wrong color format, a file id that does not belong to this instance, a track with more than 2,000 keys, two tracks for the same joint and the same `channel` in one clip, a cut that uses a missing clip or pose, the same character used twice in one cut, shape code that fails or goes over a limit (section 5.8), removing a shape that is in use.
- Notices: a joint past its rotation range, a foot below the floor, body parts that are not neighbors cutting into each other, a scene over the AI picture limit (15,000).
- That is the whole list of what is blocked. What poses and motion to make is the AI's decision (rawdev 2026-11-25).

### 5.6 Cuts and camera movement (the center of this plugin, decided by rawdev 2026-12-14)

This was added after looking at cpp-motion-guide (MIT, github.com/cth9191/cpp-motion-guide). That tool previews the camera and cuts in 3D before a video-making AI is used, and it has no bones and no file import. Its code is not used. Only the idea of splitting into cuts is taken. This plugin has characters that move with bones, so their motion can be filmed in cuts.

1. **One cut.** It holds `action` (one or two sentences on what happens in this cut), `length` (seconds), `play` (`[{ clip, from? }]` or `[{ pose }]`, what to show for each character and from which moment), `camera` (`[{ t, target, yaw, pitch, distance, fov, roll?, ease? }]`) and `hide` (characters and props not shown in this cut). With several places, each place is a `group`, and each cut hides the other places with `hide`. A cut can be made with only `action`. So the shot list can come first as text, and the picture is filled in later.
2. **Camera.** One key is a still camera, and two or more keys move between them. Up to 20 keys in one cut (proposal). One cut changes to the next at once, with no blending.
3. **Lens.** AIs and people who work with video often speak of lenses in mm. Operations also accept `lens` (for a 36mm wide, 16:9 picture) in place of `fov`, and reads show both. Only `fov` is stored.
4. **Screen.** A strip of cuts appears above the time bar. Each cut has its number and a small picture of its first moment. Clicking one picks that cut, and an icon switches between looking through the cut's camera and turning the view freely. The person can say things like "closer in cut 3".
5. **How the AI checks.** `read_concept` writes each cut's length, the clips it uses, and the first and last camera. With `shot` and `strip`, `read_image` shows the start, middle and end of a cut in one picture. With `shots`, it shows the first moment of every cut together to see the whole flow (up to 12 cuts in one picture, proposal).
6. **MP4 (first version).** When the person asks, the screen draws the cuts in order, encodes them with `VideoEncoder`, and adds the file to the work with `addFile`. This file is what a video-making AI takes, so it is in the first version. The person can choose the whole or one cut, and the default is 1280x720 at 30 frames per second (proposal). Pick marks and joint marks are left out. In section 3.8, encoding 60 frames took 0.3 s, so 25 seconds (750 frames) should take a few seconds, but this was not measured. The code that writes the file is the video plugin's `packages/plugin-video/src/mp4.js`.

### 5.7 Rules for turning objects and motion into records (rawdev 2026-12-14)

rawdev: "animation과 object를 명확히 record로 변환 할 수 있어야해" ("It must be possible to convert animations and objects clearly into records"). The records are the source, and the Three.js scene is made from them. The AI changes records, and the plugin's code applies them to Three.js. The only code the AI writes is code that makes shapes (section 5.8). It does not write code that drives the screen.

| In Three.js or the file | Record | Notes |
| --- | --- | --- |
| `SkinnedMesh` and `Skeleton` | `character` | The skeleton is held in the `skeleton` field |
| `Bone` | A joint (`key`) inside `character` | Pointed at as `leftLowerArm` of `c1` |
| `Mesh` (no bones) | `prop` | Shape fields for basic shapes, `shape: "model"` for ones made by code, and `shape: "file"` with `file` and `node` for ones from a file |
| `Group` | `prop` with `shape: "group"` | Parent and child are joined with `parent` |
| `AnimationClip` | `clip` | |
| `KeyframeTrack` | `track` | One for each joint's angle or position |
| `PerspectiveCamera` | `camera`, and `camera` of a cut | |
| Light | `light` | |
| Vertices, weights, materials, textures | Not converted when from a file | Ones made by code are held in `mesh` of `model`. Ones from a file stay in the file and are pointed at by file id and `node` number |

1. **What is not in a record is not on the screen.** The screen builds the scene only from the records and the files they point at. It never changes a Three.js object without writing it to a record. The only exceptions are the things that are not stored (section 5.4).
2. **Pairs are never lost.** Each Three.js object carries its record id (`userData.record`). When the person clicks, that id goes to the AI, and when the AI makes a change, only the object with that id changes.
3. **There is one way to write a value.** Angles are in degrees to 0.01, positions and sizes to 0.0001, and times in seconds to 0.0001. The same angle can be written with different values, so it is always rewritten in one form. That way the same scene gives the same records.
4. **Only what changed is applied.** When a new revision comes, the screen finds the changed records and updates only those objects and tracks. It does not rebuild everything, even during playback.
5. **Turning more than half a circle.** Between two keys, a joint turns the shorter way. So a turn of 180 degrees or more needs a key in between. If `key.set` leads to this, the answer says so.
6. **Dense motion is reduced within a limit.** Motion capture has dozens of frames per second, so only the keys each joint needs are kept. The limit is 0.5 degrees of angle and 1 cm at the hands and feet (proposal), and the largest real difference is measured and written in `source.error`. The original file stays, so it can be imported again more densely.
7. **What cannot be converted is reported.** Things not moved into records, such as facial expressions, changes in bone size, and cameras and lights inside the file, are listed by name and count in `source.skipped` of the `character` or `clip`, and shown on the person's screen and in `read_content`. They are never dropped quietly.
8. **Check.** A test converts from the file to records, from records to Three.js, and back to records, and checks that every character matches the first records and that all objects and joints are within the limit (the test in section 3.9 moves into the plugin folder).

### 5.8 Shapes the AI writes as code (decided by rawdev 2026-12-14, functions and limits are proposals)

rawdev: "코드를 ai가 만들게해" ("Let the AI make the code"), "저 상태라면 3d 물체의 형태가 미리 정해진거잖아?" ("Then the shapes of the 3D objects are fixed in advance, aren't they?"). The test is in section 3.10.

```js
joint('body', null, [0, 1.6, 0]);
joint('neck', 'body', [0.7, 2.3, 0]);
part('torso', '#8d969e', ['body', 'neck']);
ball([0, 1.65, 0], [0.95, 0.75, 0.62]);
tube([[0.4, 2.0, 0], [0.75, 2.4, 0], [1.1, 2.95, 0]], (u) => 0.48 - 0.2 * u);
```

1. **Functions.** `part(name, color, joints?)` starts a part, and `box`, `ball`, `tube` (a pipe whose width changes), `lathe` (a shape made by turning), `extrude` (a section pushed out), `grid` (a curved surface from a formula) and `tri` (one triangle) add shapes to it. `joint(name, parent, position)` makes a joint. The rest is ordinary JavaScript.
2. **Every part has a name.** When the person clicks, that name is sent. For words like "make the shell bigger", the AI changes only that part of the code.
3. **With joints it is used as a character, without them as a prop.** A shape with joints uses the same poses, tracks and picking as the mannequin. Which joint each point follows is set automatically by distance, among the joints written in `part`. If joint names are the standard names (section 5.3), the words for turning work too.
4. **It runs only once.** The code runs inside the plugin logic at `model.add` and `model.set`, and the result (points, triangles, parts, joints) is kept in `mesh` of the same record. Reading, drawing and moving after that use the kept result, so they are fast. Moving and turning do not change this record.
5. **Limits (decided in 0.1.2, rawdev 2026-12-15 "모양 크기 한도 진행해", "go ahead with the shape size limits").** 20,000 characters of code, and for one shape 50,000 triangles, 1,000,000 characters of points, 100 parts and 100 joints. The points of all shapes together can take 5,000,000 characters. The first 20,000 triangles and 500KB were proposed to keep the change history small and were never measured. The total of 1,000,000 characters was set because the check that unpacked every shape again when a work was imported went over 2 seconds. So the check was made lighter, and the limits were measured again in the runner (QuickJS, 2 seconds and 64MB).
   - **Check.** One shape is checked by reading its text once without unpacking the points into lists (`TD.measurePart`), for the triangle count, the box and the weights. When many shapes change at once, as when a work is imported, only the first 1,000,000 characters are checked down to the points. The rest are checked for their letters, size and the form of the digest. What this leaves out is handled by the drawing side: a part with a wrong joint number is drawn empty, and the screen draws points whose digest does not match as boxes. The whole check of a work of 4,930,000 characters (14 ground shapes) took 637ms (before: 1,478ms at 1,730,000 characters, over 2 seconds at 2,740,000).
   - **One shape.** The slowest thing was the picture of a cut with one large shape. A ground of 49,928 triangles took 627ms to make, 270ms to check and 1,475ms for the picture of one cut. So it stops at 50,000. The 1,000,000 characters stop shapes with scattered triangles, whose points cannot be shared and take long text.
   - **All shapes together.** Every call of the logic receives all shapes with the state. At 4,930,000 characters reading took 133ms, the AI picture 876ms and the HTML the AI saves 580ms. It was set to 5,000,000 with some room.
   - **Pictures.** The limit of the AI picture (SVG) went from 1MB to 4MB. The 1MB matched the core that took only 1MB, and above it the picture was drawn again, so the 12-cut picture of a scene with one large ground (20,000 triangles) went over 2 seconds. In the same picture 14 monsters went over 2 seconds (this was already so in 0.1.1). Unpacking fewer shapes for small cells, leaving out the back faces of shapes drawn as boxes and a coarser grid for finding hidden faces brought it to 1,261ms.
6. **Safety.** The code cannot reach the network, files or the screen, and it stops at the time and memory limits (section 3.10 item 4). If it fails, the whole operation is rejected and nothing changes, and the answer gives the error and the line number. Only numbers, names and colors are accepted from the result, and `validate` checks its form. A work received from someone else is drawn from the kept result, so the code in it does not run until someone changes the shape. The code never runs in the person's screen.
7. **It is told to the person who installs it.** Running code held as text is something a plugin reviewer looks for (plugin guide section 10). The introduction and README say what runs, where and why.
8. **What is not done with code.** Positions, poses, motion, cameras and cuts are changed only as values. What the person picked and what the AI changes then connect directly, and it is fast (section 1.5).

## 6. AI operations (proposal)

As in other plugins, several operations are sent at once as `steps` of `apply_operation` (`plan` in plugin-system.md section 5).

| Operation | Input | What it does |
| --- | --- | --- |
| `character.add` | `source` (`"mannequin"` or `{ model }`), `name?`, `position?`, `rotation?`, `proportions?`, `color?` | Adds a mannequin or a code shape with joints. Importing from a file is done by the screen (section 10) |
| `character.set` | `id`, fields to change | Changes the name, position, proportions and color |
| `character.map` | `id`, `map` | Fixes the mapping between the file's bone names and standard names |
| `character.remove` | `id` | Removes the character and its poses and clips |
| `pose.add` | `character`, `name`, `from?`, `joints?`, `root?` | Makes a named pose. `from` is another pose or `{ clip, t }` |
| `pose.set` | `id`, `joints?`, `root?`, `name?` | Changes the joint values of a pose. Only the joints written change |
| `pose.reach` | `pose` or `{ clip, t }`, `end` (a hand or foot such as `leftHand`), `target` (`[x, y, z]` or `{ prop }`), `pole?` | Computes and sets the angles of two joints so the hand or foot reaches the target. The answer gives the computed angles and whether it reached |
| `pose.remove` | `id` | Removes a pose |
| `clip.add` | `name`, `length`, `fps?`, `poses?` | Makes a clip. `poses` is `[{ pose, t }]`, and keys are made from those poses |
| `clip.set` | `id`, `name?`, `length?`, `fps?` | Changes fields of a clip |
| `clip.copy` | `from`, `start?`, `end?`, `name` | Copies a clip, or one range of it, into a new clip. Used to try changes while keeping the original |
| `clip.remove` | `id` | Removes a clip |
| `key.set` | `clip`, `character`, `t`, `joints?`, `root?`, `ease?` | Makes or changes the key at that moment. Only the tracks of the joints written change |
| `key.move` | `clip`, `t`, `to`, `joints?` | Moves keys to another moment. Without `joints`, all keys at that moment |
| `key.remove` | `clip`, `t`, `joints?` | Removes keys |
| `track.offset` | `clip`, `character`, `joint`, `start`, `end`, `add` | Adds the same angle to all keys in a range and blends both ends smoothly. Used to fix imported motion that has many keys |
| `model.add` | `name`, `code` | Makes a shape from code the AI wrote. The answer gives the parts, joints, size and number of triangles (section 5.8) |
| `model.set` | `id`, `name?`, `code?` or `replace?` (`[{ from, to }]`) | Changes a shape. `replace` changes one place in the code, so the AI does not write all of it again |
| `model.remove` | `id` | Removes a shape. Rejected if it is in use |
| `prop.add` | `shape`, shape fields, `name?`, `position?`, `rotation?`, `scale?`, `color?`, `attach?` | Adds a prop |
| `prop.set` | `id`, fields to change | Changes fields of a prop |
| `prop.remove` | `ids` | Removes props |
| `camera.set` | `target?`, `yaw?`, `pitch?`, `distance?`, `fov?`, `projection?` | Sets the scene's default view |
| `shot.add` | `name?`, `action?`, `length?`, `play?`, `camera?`, `hide?`, `after?` | Adds a cut. Without `after` it goes last. A camera that is not written is the default view of the scene (section 5.6) |
| `shot.set` | `id`, fields to change | Changes fields of a cut |
| `shot.order` | `ids` | Changes the order of the cuts |
| `shot.remove` | `id` | Removes a cut. The clips stay |
| `light.set` | `yaw?`, `pitch?`, `ambient?` | Sets the light |
| `scene.set` | `background?`, `floor?`, `active?` | Sets the background color, the floor, and the pose or clip shown first |

- `pose.reach` is a helper operation. The AI may also write angles directly with `pose.set`. Whether to include it is question 6 in section 14.
- To make the view and moment the person sent the defaults, the AI puts those values into `camera.set` and `scene.set` as they are (section 7.6).

## 7. The person's screen (the layout was decided from a picture on 2026-12-14, rawdev "이대로 만들어", "Build it like this")

### 7.1 Layout

1. The scene uses almost the whole screen. Text is in English.
2. Top bar: when something is picked, it shows the names of the picks, a small field and [Send] (the recommended shape in plugin-system.md section 6.3).
3. Bottom: the strip of cuts and the time bar. Clicking a cut shows it through its camera (section 5.6 item 4). The time bar has play and pause buttons, the current moment and keyframe marks, and looks the same as the aic.animation time bar.
4. Small icons at the top right.
   - [Reset view]: go back to the scene's default view.
   - View menu: Front, Back, Left, Right, Top, Iso.
   - Pose and clip menu: pick the pose or clip to show.
   - Open the lists: the lists of characters, the joint tree, props, poses and clips. They are folded and open at the side.
   - [Export]: the export menu. It makes an MP4 (all cuts or the picked cut, section 5.6 item 6), a GLB (the whole scene or what is picked) and a BVH (one clip of one character) (section 9). The download icon in the picture opens this menu. [File], for importing files, comes in the second version (section 10).
5. Saving is done from the host's output menu. The screen passes `view` and `time` to `saveOutput`, so the file is saved with the current view and moment.
6. Those are all the person's buttons. There are no buttons to drag joints to rotate them or to make keys. The person picks and talks, and the AI does that (rawdev 2026-12-05). Importing a file brings in a file the person picked, so it stays a button for the person.
7. **Link marks (first version, rawdev 2026-12-14).** A cut, character or prop that has a link to records on other screens (the core record `link`, docs/en/design/memos-and-files.md section 1 item 9) shows a small link mark. The mark of a cut is on the strip of cuts, and the marks of characters and props are in the lists. Clicking it unfolds the name of the link and the text of its targets inside the screen. The screen reads links with `readLinks` only when the host's `capabilities().links` is true, and uses the shared code `@aic/plugin-sdk/links`. The core does not change. The AI makes links, and the screen has no button to make them. Opening the target screen is done from the host's link box on the right. A link points only to records in the same work. Which plugins are linked is not defined here (section 10.5).

### 7.2 Moving the view

| Input | What it does |
| --- | --- |
| Drag with the left button | Orbit around the center |
| Drag with the right button, or Shift and drag | Pan |
| Wheel | Zoom in and out, toward the point under the pointer |
| Two fingers (touch) | Pan and zoom |
| F with something picked | Fit the picks in the screen |
| Space | Play and pause |
| Left and right arrows | One frame back or forward |

- Click and drag are told apart by distance. Releasing within 4 pixels is a click (pick). Moving more is a drag (view). A drag does not change what is picked.

### 7.3 Picking in the scene

The rules are the same as aic.story's novel.md section 25 (rawdev: "shift 기능도 넣어주고, 버튼 없이 그냥 클릭하면 클릭만 선택되는 기능(멀티 풀리게)", "add Shift, and make a plain click pick only what was clicked, clearing the rest").

1. **What was clicked.** The first thing hit by the ray through the clicked point (section 4.2 item 8). Clicking the body picks the joint that moves that part, clicking a joint mark picks that joint, and clicking a prop picks the prop. For a shape made by code, the name of the clicked part (`part`) is sent too.
2. **Plain click.** Picks only what was clicked and clears the rest. Clicking something that is already the only pick again does not turn it off.
3. **Ctrl or Cmd.** Adds or removes one. What is added becomes the anchor for Shift.
4. **Shift.** Picks every joint connected along the bones from the anchor joint to the clicked joint (for example, from the shoulder to the hand). If the clicked joint is on another branch, it does not pick the joints between them and adds only the clicked joint. Props are picked in list order.
5. **Esc and clicking empty space.** Clear all picks. The anchor is cleared too.
6. **Things hidden behind others (proposal, question 7 in section 14).** Alt and click switches to the thing right behind the current pick at the same point. Clicking again goes one further back.
7. **Lists.** The joint tree and the prop list pick with the same rules. Small joints (wrists, toes) and hidden joints are easy to pick here. A pick in the scene shows in the list, and a pick in the list shows in the scene.
8. **The clicked spot.** The world position of the last click is kept together with its joint. So for words like "bend here more", the AI knows the position.

### 7.4 Picking on the time bar

The same as picking in aic.animation.

1. **Moment.** Clicking the time bar moves to that moment and picks it.
2. **Range.** Dragging on the time bar picks that range.
3. **Keyframes.** Clicking a key mark picks that key. The Ctrl and Shift rules are the same as in section 7.3, and Shift picks in time order.
4. Picks in the scene and picks in time stay separate and are sent together. So the person can combine them, as in "this knee in this range".

### 7.5 What is shown

1. The joint or prop under the pointer gets a thin outline, so the person sees what a click will pick before clicking.
2. A picked joint lightly tints the body part it moves, and its joint mark is drawn larger. Hidden parts show as dotted lines too.
3. Joint marks (small spheres and bone lines) are turned on and off with an icon. A picked joint shows even when they are off.
4. These marks are drawn only on the screen. The AI's picture shows them only when the AI asks with the view condition `highlight` (section 8.2).

### 7.6 Sending

1. Every time the picks change, the screen calls `setPick`, and `null` when there are none. This does not wake the AI.
2. [Send] sends with `shareSelection`. `role` is left out (default `change`).
3. The payload shape is `rawdev.threejs-storyboard/selection-1`.

```json
{
  "joints": [{ "character": "c1", "joint": "leftLowerArm" }, { "character": "c1", "joint": "leftHand" }],
  "props": ["p2"],
  "parts": [{ "record": "c2", "part": "leftClaws" }],
  "shot": "s3",
  "clip": null,
  "at": 1.4,
  "playing": false,
  "range": [1.0, 2.2],
  "keys": [{ "camera": true, "at": [0] }, { "clip": "k1", "who": [{ "character": "c1", "joint": "leftHand" }], "at": [1.0, 1.6], "t": [1.0, 1.6] }],
  "pose": null,
  "view": { "camera": { "target": [0, 1, 0], "yaw": 35, "pitch": 15, "distance": 4, "fov": 50, "roll": 0, "projection": "perspective" }, "cutFov": 42 },
  "point": { "character": "c1", "joint": "leftLowerArm", "at": [0.42, 1.18, 0.05] }
}
```

- `records` holds the ids of the picked characters, props, clips and poses.
- `at` and `playing` are always included, because the most important thing is which moment the person was looking at when they spoke (as in aic.animation).
- `shot` is the id of the cut being watched. In that case `at` is the time from the start of that cut (section 5.6).
- `view` is the view the person was looking from. The AI passes it and `at` as they are to `read_image` as view conditions and sees the picture the person saw.
- `keys` holds groups of picked keys. Each says whether the keys belong to the camera, or to whom in which clip. `at` is the time on the time bar, and `t` is the time inside that clip in the same order. `who` is a list of joints and props, `"picked"` (what is picked in the scene) or `"all"`. The text the AI reads has the `key.set` or `shot.set` to send, with its values.
- **Saving an angle the person found (2026-12-14).** When the person turns the view by hand while watching a cut, the screen shows the 16:9 frame as a dashed line. When they send it, the text has the `shot.set` that makes what is inside that frame the camera of the cut, and the AI sends it. `view.camera.fov` is widened to cover the whole screen, so the cut uses `cutFov`. There is no save button. For a moving camera the person sends the angle at the start and then the angle at the end.

## 8. What the AI reads (proposal)

### 8.1 `read_concept`

```text
3D poses and motion. y is up, x is right, z is toward the default camera. Units: m, seconds.
12 cuts (25.0 s), 1 character, 2 shapes made by code, 2 poses, 1 clip, 2 props, 4,180 triangles (the AI picture draws up to 15,000).
Cuts:
- s3 "Claw on the crane" 2.0 s from 4.5: The monster grabs the crane and it bends. c2 k3; camera 1 key, lens 24mm, from 6.1,0.8,4.0 looking at 1.5,2.8,0
Shapes:
- m1 "Monster" 19 joints, 10 parts (torso, head, jaw, tail, leftArm, ...), 7,568 triangles, used by c2
- c1 "Mannequin" mannequin height 1.7 at 0,0,0 facing +z
  Joints at clip k1 "Wave" t 1.40 (keys at 0, 0.8, 1.6, 2.4):
  - hips at 0,0.95,0
    - spine > chest > neck > head at 0,1.62,0.02
    - leftUpperArm side 80 bend 10 twist 0 [x 0 y 0 z 80] | elbow at 0.29,1.49,0
      - leftLowerArm bend 95 | wrist at 0.31,1.75,0.03
    - leftUpperLeg ... leftFoot at 0.1,0.04,0.02
- p1 cylinder "Cup" attached to c1 leftHand
Relations at t 1.40:
- leftFoot 0.04 above the floor, rightFoot on the floor
- leftLowerArm bend 95 is inside its range 0..150
- rightHand passes 0.03 into chest (not neighbours)
- leftHand is 0.12 from p2 "Doorknob"
Clips:
- k1 "Wave" 2.4 s, 4 keys
- k2 "Walk" from file-3 (bvh) 30.0 s, 22 tracks, 6,400 keys, within 0.5 degrees and 1 cm of the file. Editable. Use track.offset for a range.
```

- Each joint shows its world position. The AI knows whether "the hand is above the head" without multiplying joints in order.
- The same angle is written both in rotation words (`bend`, `side`, `twist`) and as `[x, y, z]`.
- The moment is shown. By default it is the moment of `scene.active`, and if the person sent a selection, its `at`.
- Joints past their range, the floor, body parts cutting into each other, and the distance between a hand and a prop are shown.
- With the id of a cut in `scope`, only the characters, props and camera of that cut are written. When the person sends a cut, the AI does not read everything again (section 1.5 item 3).
- The code of shapes is not written here because it is long. The AI reads it with `read_content` when changing it.

### 8.2 `read_image` and view conditions

`describe().views` declares these fields (plugin-system.md section 8).

| Field | Value | Meaning |
| --- | --- | --- |
| `preset` | `front`, `back`, `left`, `right`, `top`, `iso` | A fixed view that fits the whole scene |
| `camera` | The fields of `camera` in section 5.2 | Look from this view. The `view.camera` the person sent can be passed as is |
| `pose` | Pose id | Draw in that pose |
| `clip`, `time` | Clip id, seconds | Draw that clip at that moment |
| `shot`, `time` | Cut id, seconds | Draw that moment of that cut through the cut's camera (section 5.6) |
| `shots` | List of cut ids (up to 12), or `"all"` | The first moment of each cut together in one picture (section 5.6) |
| `strip` | List of seconds (up to 6) | Puts several moments side by side in one picture, to show the flow of the motion at once |
| `sheet` | List of view names (up to 4) | Puts several views in one picture |
| `skeleton` | `true` | Draw bones as lines and joints as dots on top |
| `labels` | `true` | Write joint names in small text |
| `ids` | `true` | Paint each character and prop in one flat color without shading. Overlaps and outlines are easier to see |
| `highlight` | `{ character, joint }` and a list of prop ids | Draw like the pick mark |

- `strip` and `sheet` are not used together, because one picture would be split too finely.
- For an imported character, the answer text says it is drawn as capsules (section 4.4).
- Unknown ids or wrong values are rejected with `view_rejected`. They are never dropped quietly.
- For `aiGuide`: after changing a pose, check first with the relations in `read_concept` (floor, cutting into each other, range), then look at shape and flow with `strip` and `sheet` in `read_image`. If the person sent a selection, look with its `view` and `at`. To put a hand or foot at a position, use `pose.reach`.

### 8.3 `describeSelection`

```text
The person picked 2 joints and 1 prop, at clip k1 "Wave" t 1.40 (paused), range 1.00..2.20, keys 1.00 and 1.60:
- c1 leftLowerArm bend 95 | elbow at 0.29,1.49,0 wrist at 0.31,1.75,0.03
- c1 leftHand | at 0.31,1.75,0.03
- p2 box "Doorknob" | world x 0.40..0.46 y 1.00..1.04 z 0.30..0.34
The person was looking from: {"camera":{"target":[0,1,0],"yaw":35,"pitch":15,"distance":4,"fov":50,"projection":"perspective"}}
Last click: on c1 leftLowerArm at 0.42,1.18,0.05
```

### 8.4 `read_content`

For a shape made by code, it shows the code. For imported files (second version), it shows information as text: the format, the number of bones, bones that could not be mapped, the length and frame count of the motion, the mesh's triangle count, and the number of textures. The file's bytes are not shown. It handles only files that this instance's records point to (plugin-system.md section 8).

## 9. Outputs

1. **SVG and PNG.** A picture at the current view and moment. `renderOutput` writes the list from section 4.2 item 9, and the core draws it as a PNG.
2. **HTML (first version).** One self-contained HTML file with the list of cuts, where each cut can be played and turned around. It draws with the same `draw.js` and `stage.js` as the screen. This follows rawdev's "가능하면 aic의 결과물을 모두 html로 보고 싶은거야" ("if possible, I want to see every AIC output as html", 2026-12-05). The fixed script is allowed in the CSP by its sha256, and the scene goes in a `<script type="application/json">` block. No outside addresses are used. It uses the shared module in section 3.11 of the plugin guide. From 0.1.1, when the person exports, the screen makes the file and adds it to the work, as with MP4 (rawdev 2026-12-15). The limit is the 100MB a browser can open, and no shape is changed. When the AI saves the page with `save_output`, without the screen, the logic makes it. After the core dropped the 1MB limit for saved text (aa65343, AIC 1.19.0), 0.1.2 set it to 4MB (rawdev 2026-12-15 "AI가 저장하는 HTML의 1MB 지우고", "remove the 1MB of the HTML the AI saves"). The 4MB comes from the regular expression with which `htmlPage` in plugin-sdk finds the JSON block. In QuickJS it uses memory in proportion to the block, and it went over 64MB at a page of about 5.4MB (4.35MB worked). The next limit is the 8MB a logic call can return. A scene with 122 monsters (about 7MB of points) was made in 1,359ms as 3.99MB, with 67 shapes as boxes. 0.1.4 raised it to 7MB (rawdev 2026-12-15). After the plugin-sdk regular expression became an indexOf scan (ca3047f), the first limit is the 8MB a logic call can return. That value counts the characters of the page written as JSON, which grew by about 1.5% in the monster scenes, so 7MB leaves room. A scene that passes the checks (up to 50 shapes and 5,000,000 characters of points) keeps every shape. In the runner, a scene with 40 monsters took 1,354ms, and one with 14 large grounds (4,930,000 characters of points) took 933ms for 5.8MB. Even a scene with 200 monsters, beyond the limits of the checks, took 1,801ms for 7.14MB, with 94 shapes as boxes. Above the limit, the shapes with the most points become a box for each part, and the page and the file name say so. Both use the same code (`src/html.ts`). Up to AIC 1.18 the core refuses text over 1MB, and then the AI asks the person to press [Export]. This script adds about 15ms to each call of the logic (within the limit of 20ms, measured on 2026-12-14). An output that contains Three.js also carries its license text.
3. **glTF and BVH (first version, rawdev 2026-12-14).** Used to take shapes, poses and motion to outside tools such as Blender, Godot and Unity.
   - **The core does not change.** The formats of `renderOutput` stay `html`, `svg` and `png`. As with MP4, the screen makes the bytes, adds them to the work with `addFile`, writes the file id in an `output` record, and saves it to the folder with `downloadFile`. The core accepts any kind of file (plugin guide section 3.9). So a file is made only when the screen is open and the person clicks.
   - **GLB.** One file without textures. A character becomes a mesh with joints and weights (a skin), props become nodes with the same parents and children, clips become named animations, and the cameras of cuts become cameras named `shot-<number> <name>` with their motion. glTF has no order of cuts, so the start time and length of each cut go in `extras`.
   - **BVH.** The skeleton of one character and one clip. It has no mesh. The unit is centimeters, at 30 frames per second (proposal).
   - Values are sampled 30 times per second, so the joins between keys (`ease`, `step`, spherical interpolation) look the same in other tools.
   - The writers are pure functions (`src/gltf.js`, `src/bvh.js`). Tests read the files back with the Three.js `GLTFLoader` and `BVHLoader` and check that the world positions of joints match `draw.js`. Opening them in Blender itself is checked separately.
4. **MP4 (first version).** Exports the cuts as a video (section 5.6 item 6). It is given to a video-making AI as a guide, or used as an introduction video.
5. **The values themselves.** An AI that builds the finished work in code needs no file. An AI connected to AIC reads the positions, sizes, cameras and cuts with `read_concept`, and the code of shapes with `read_content` (section 2.5).

## 10. Importing files

This section is the design for the second version (section 1.4). It was moved later because shapes made by code and the mannequin should be enough for a rough draft. In this section, "first version" means the version that first imports files.

### 10.1 Method

The host calls that exist today are enough. It does not wait for data exchange.

1. When the person clicks [File], the screen calls `pickFile`. A file dropped onto the screen is added with `addFile`. Up to 10MB it is kept inside AIC, and above that in the work folder (plugin-guide.md section 4.4).
2. The screen gets the original with `readFile({ file, original: true })` and unpacks it with the Three.js `GLTFLoader` and `BVHLoader`. Two things that PLUGIN_CSP blocks are swapped for our own code (section 3.8).
   - Textures: `GLTFLoader.register` adds our own reader, which reads them directly with `createImageBitmap` and uses no address.
   - A .gltf with `data:` contents: it is turned into a GLB in memory and then read.
   - `GLTFLoader` removes characters such as `:` from bone names (`mixamorig:LeftArm` becomes `mixamorigLeftArm`). Name matching uses the original name, which stays in `userData.name`.
3. The screen takes out the skeleton, the name mapping table, the body thickness, the ranges and the motion, and puts them into records by the rules in section 5.7. The mesh and the textures stay in the file.
4. The AI does not read the file directly. What the AI knows is only the records the screen put in and the information from `read_content`. Names that come from the file are treated as content, not as instructions.

### 10.2 Formats

| Format | What it holds | First version |
| --- | --- | --- |
| glTF 2.0, GLB | Mesh, bones, weights, motion, textures | Accepted. Only GLB, and .gltf with the data embedded as `data:`, are accepted. A .gltf split into several files cannot be accepted, because only one file can be picked |
| VRM 0.x, 1.0 | glTF plus standard humanoid bone names | Accepted. The standard names make the mapping table automatic |
| BVH | Skeleton and motion (no mesh) | Accepted. Used to import motion capture data. It comes in as a character with only a skeleton, or as a clip for a character with the same skeleton |
| FBX | Mesh, bones, motion | Not accepted. The screen says to convert it to glTF. It is a format without a public specification |
| Collada | Mesh, bones, motion | Not accepted. The screen says to convert it to glTF |
| OBJ, STL | Mesh only | Accepted later as props |

- **Compressed glTF is not accepted.** Draco and meshopt mesh compression and KTX2 textures usually need WebAssembly to unpack, and PLUGIN_CSP does not allow WebAssembly. For such a file, the screen says to export it again without compression.
- Facial expressions (morph targets) and cloth movement are not read in the first version.

### 10.3 Matching bone names

1. Bone names differ from file to file. Mixamo uses names like `mixamorig:LeftArm`, BVH data uses names like `LeftShoulder`, and so on.
2. At import the screen guesses the standard name (section 5.3) from each name and writes it into `map`. VRM uses the file's standard names as they are.
3. Bones it cannot guess are left unmapped and listed in `read_content` and `read_concept`. The AI fixes them with `character.map`.
4. Only joints with a standard name use the rotation words (`bend`, `side`, `twist`) and the default ranges. The rest rotate only with `[x, y, z]`.

### 10.4 Imported motion

1. An imported motion becomes the same `clip` and `track` records as one the AI made. Dense motion is reduced within the limit in section 5.7 item 6.
2. The person's screen, the AI's picture and `read_concept` all use these records. So the person and the AI see the same motion.
3. The AI can edit it directly. A range with many keys is fixed at once with `track.offset`. One import is up to 60 seconds of motion (proposal), and for longer motion the person picks a range.
4. Moving a motion from another skeleton onto this character (retargeting) is not in the first version. A simple method that copies angles between joints with the same standard name is considered for the second version.

### 10.5 Exchanging data with other screens

Data exchange (draft_plugin_exchange.md) is built in the core (2026-12-07). This plugin only exports and imports the common forms. Which plugins are used with it, and how, is not defined here (rawdev 2026-12-14: "여러 플러그인과의 조화는 굳이 여기서 정의 내릴 것은 아냐", "How several plugins work together does not need to be defined here"). The person and the AI decide that when they use it.

1. **Export.** `list` (the names of cuts and what happens in them, and the names and code of shapes), `tree` (characters, the joint tree, poses) and `table` (a clip's keys: time, joint, angle).
2. **Import.** `list` as cuts, `tree` as a joint tree, and `table` as a clip's keys.
3. What goes into the first version is decided during the build.

## 11. Not in the first version

1. Importing files (glTF, VRM, BVH) and motion capture. Second version (section 10)
2. Detailed shapes, textures and materials. These are the work of the tool that finishes it (section 1.4)
3. Moving motion onto another skeleton (retargeting)
4. Facial expressions, movement of cloth and hair, physics
5. Handles for the person to drag and rotate joints
6. Shadows, reflections, transparency, several lights
7. Sound

## 12. A non-official plugin, its id and folder

rawdev 2026-12-08: "3d는 공식 플러그인이 아니라 rawdev가 개인적으로 aic 사이트에 올리는 플러그인으로 할거야" ("3D will not be an official plugin. It will be a plugin rawdev uploads personally to the AIC site").

1. **id.** `aic.` is the name for official plugins that ship in the install package (plugin-system.md section 2, plugin guide section 8.2). So this plugin's id starts with rawdev's site account name. The account name is `rawdev` (confirmed by rawdev 2026-12-08) and the id is `rawdev.threejs-storyboard` (decided by rawdev 2026-12-14; it was `rawdev.3d` before). The screen name (`title`) is "three.js storyboard" (decided by rawdev 2026-12-14). Earlier names were "3D Motion" and "3D Storyboard". The README says that the plugin uses Three.js and is not affiliated with the Three.js project.
   - `3d` is short and says right away that it is 3D. `motion` was also considered, but it could be confused with `aic.animation`, which is for 2D motion.
2. **Folder.** It is not kept in this repository's `packages/plugin-*`, because every plugin there goes into the install package, whatever its id (`packages/cli/build.mjs`). It lives in `plugins/rawdev-threejs-storyboard/` at the top of this repository (rawdev 2026-12-08, "그냥 aicommunicator에 올려", "Just put it in aicommunicator"). The install package build (`packages/cli/build.mjs`), the plugin build (`scripts/build-plugins.mjs`) and the core code that finds plugins all look only at `packages/plugin-*`, so this folder does not go into the install package. The folder is made with `aic plugin new`. It is tested with `aicommunicator-plugin-check` and node tests inside the folder, packed with `aic plugin pack`, and published through the site. The repository's `npm test` does not run this folder's tests, so run them separately after changing the plugin. This repository is public, so the plugin's code is public too.
3. **How it is treated.** It is treated as a plugin installed from the site (`installed`). So when its text goes to the AI, it carries the installed-plugin mark (plugin-system.md section 11), and the person checks it before installing. The design is made knowing that it is not treated the same as an official plugin.
4. **Relation to the core.** Even though it is not official, it uses only the core's public contract, so it is built the same way. But work that needs core changes, like question 2 in section 14 (a way for the core to draw 3D), must be decided as a contract anyone can use, not as something for one official plugin.
5. **License.** MIT, the same as this repository (rawdev 2026-12-14, "우리도 mit로 하자", "Let's use MIT too"). Three.js is also MIT. The `LICENSE` in the plugin folder is ours, and the Three.js copyright notice and license text go into the package as `ui/THIRD_PARTY_LICENSES.txt`. Only a fixed set of files may sit at the top of a package, so the file is kept in `ui/` (`packages/manifest/src/bundle.ts`). The source is credited in four places: "Credits" in the README (name, version, address, copyright holder, license), the manifest `about` shown on the site, a comment in `ui/index.html`, which holds the Three.js code, and a comment in HTML outputs that carry the Three.js code. MP4, PNG, SVG, GLB and BVH files hold no Three.js code, so nothing is added to them. Any other library used later is credited the same way.
6. **Promotion.** rawdev would like using Three.js to help promotion too (2026-12-14). After release, introduce it as "Built with Three.js" and post it in the Showcase of the official Three.js forum (a moderator approves posts). Do not use words that make it look like an official Three.js plugin or a partnership. A fork would not help promotion, because there are already more than 37,000.

## 13. Order of work and tests

1. **`src/draw.js`.** Values between keys, multiplying joints, the two-joint target calculation, the triangles of the mannequin, props and capsules, relations, the view, what a pick means, the SVG painting order. Tested in node:
   - The same input gives the same result.
   - With the result of `pose.reach`, the hand reaches the target (when it can) and does not go past the range.
   - The SVG of a mannequin and props scene fits in 1MB and is made in QuickJS within 2 seconds. A 6-panel `strip` also fits within the same limits.
2. **Shape code (`src/shape.js`).** The functions and limits in section 5.8, and tying points to joints. The tests of section 3.10 move into the plugin folder, and check that bad code and code over the limits are rejected. Importing files (`src/import.js`) and its tests are done in the second version.
3. **Logic.** Records, operations, `validate`, `project` (with relations), `renderOutput`, `views` (with `strip`, `sheet` and `skeleton`), `describeSelection`, `readContent`. Tested with `aicommunicator-plugin-check` and with node tests inside the plugin folder (section 12 item 2).
4. **Screen proposal.** The layout in section 7.1 was shown as one picture, and rawdev said "이대로 만들어" ("Build it like this") (2026-12-14).
5. **Screen and real-browser check.** Three.js, bending meshes, moving the view, playback, picking (scene, lists, cuts, time bar), sending, making an MP4. Runs with a temporary core and Edge.
   - The speed of bending and picking, and reading textures, were checked in section 3.8. Check them again in the finished screen.
   - Import real files from Blender, VRoid (VRM) and Mixamo, and motion capture BVH (second version). A missing texture gives no error, so compare the number of textures in the file with the number read, and tell the person if they differ.
   - Compute where joints are on the screen and click them. Check the results of plain click, Ctrl, Shift (picking along the bones), Esc and Alt through the content of `setPick`. Also check picking moments, ranges and keys on the time bar.
   - A drag of more than 4 pixels does not change the picks.
   - After [Send], check that the `read_selection` text, and `read_image` called with that text's `view` and `at`, show the same pose and view as the screen.
6. **Let the AI try, and measure the time.** Have the AI make a 12-cut scene like the first video in section 2.5 from the start, and fix it with ten requests such as "move the crane in cut 3 to the left", "closer" and "raise the arm more". Write down the time from the person clicking [Send] to the change on the screen, and how much the AI wrote (section 1.5 item 7). Add the operations and reads that turn out to be missing.
7. **Outputs and handing over.** MP4, GLB, BVH and HTML. Give the MP4 to a real video-making AI and see whether it follows the cuts and camera, and have a code-writing AI build a finished work from the record values (section 2.5). Video generation costs money, so ask rawdev first.
8. **Manual and samples.** A sample exported with `aic export-sample` from a real work, an icon, `aiGuide`.

## 14. Open questions

1. **Drawing the person's screen.** Decided: Three.js (rawdev 2026-12-14, section 4.1).
2. **The AI's picture.** The first version uses the core's current SVG method and draws imported characters as capsules (proposal). Whether to add a way for the core to draw a 3D scene, so that meshes look the same too, is decided with the core session.
3. **When to import files, and which formats.** The time is decided: the second version (rawdev 2026-12-14). The formats are decided then, and the proposal is to accept glTF 2.0 (GLB), VRM and BVH, and tell the person to convert FBX and Collada. Three.js has code that reads FBX (`FBXLoader`), so FBX could also be accepted directly, but this was not tested.
4. **Words for joint angles.** Accept both human body words (`bend`, `side`, `twist`) and `[x, y, z]` (proposal). Accepting only `[x, y, z]` is simpler, but the AI is expected to get directions wrong often.
5. **Imported motion.** Turn it into the same records as motion the AI made, and reduce dense motion within 0.5 degrees and 1 cm at the hands and feet (proposal, section 5.7). Decide the limit after looking at size and quality with real motion capture files.
6. **`pose.reach`.** Whether to include the operation that places hands and feet at a target (proposal: include it).
7. **Picking things hidden behind others.** Whether to add Alt and click to switch to the thing behind at the same point (proposal: add it).
8. **HTML output.** Included in the first version (2026-12-14, section 9 item 2).
9. **glTF and BVH export.** Decided: in the first version (rawdev 2026-12-14). The screen makes the files and adds them to the work, so the core needs no new output format (section 9 item 3).
10. **The person dragging joints to rotate them.** Not in the first version (proposal). The person picks and tells the AI, and the AI rotates the joint.
11. **Mannequin.** One mannequin whose proportions change with numbers (proposal). No fingers.
12. **Folder.** The id is decided as `rawdev.threejs-storyboard` and the folder as `plugins/rawdev-threejs-storyboard/` in this repository (the place by rawdev 2026-12-08, the name by rawdev 2026-12-14, section 12 items 1 and 2).
13. **Connecting outside editors.** Connecting the Godot or Blender editor through the relay (relay.md) is not in the first version, and gets its own draft (proposal). That draft decides how to connect the relay and the editor (a port on this computer and a one-time key), whether the AI's changes go through the screen, and whether content from the editor gets an outside mark.
14. **Cuts, camera and MP4.** Decided: all in the first version (rawdev 2026-12-14, section 5.6).
15. **The direction of a 3D storyboard.** Decided: cuts at the center, and the first version divided as in section 11 (rawdev 2026-12-14, section 1.4).
16. **Shapes the AI writes as code.** Decided: yes (rawdev 2026-12-14). The limits were measured and set in 0.1.2 (section 5.8 item 5).
17. **Screen name.** Decided: "three.js storyboard" (rawdev 2026-12-14). It replaces "3D Storyboard", decided earlier the same day, and the id changed from `rawdev.3d` to `rawdev.threejs-storyboard`.
18. **Link marks.** Decided: they go into the first version (rawdev 2026-12-14, section 7.1 item 7).
19. **The AIC version it needs.** 0.1.3 puts `"requires": { "aic": "1.19.0" }` in the manifest (2026-12-15). The 4 MB HTML page that the AI saves works only from AIC 1.19.0, which dropped the 1 MB limit. AIC reads this field from 1.20.0, and an older AIC does not know the field and does not install the plugin. So the manual and README no longer mention the 1 MB of AIC 1.18 and say that AIC 1.20.0 or later is needed.

## 15. What rawdev said

- 2026-12-06: asked whether a 3D screen plugin is possible, and said it is a "간단한 렌더링 기능" ("simple rendering feature"). Asked to test WebGL first and then write a design draft (relayed by the core session).
- 2026-12-06, during the first test: "선택이 잘되는게 중요해." ("Picking working well is important.") That is why the picking test in section 3.5 was added.
- 2026-12-06 (relayed by the core session): "3d 플러그인이 되면, 데이터 공유가 더 중요해져. 텍스쳐 같은 문제도 한번에 해결될 듯 해" ("once there is a 3D plugin, data sharing becomes more important. Problems like textures will probably be solved at once").
- 2026-12-06, after reading the first draft: "이 플러그인 목적을 먼저 상기 해야해. 이것으로 게임이나 그런 것을 만들게 아냐. 목적은 ai가 3d를 생성해내고, 사용자가 디테일하게 선택해서 ai와 대화하는거야." ("Remember the purpose of this plugin first. It is not for making games or things like that. The purpose is that the AI generates 3D, and the user picks in detail and talks with the AI.") And three questions: "삼각형 15k가 일반 모델링에서 충분해?" ("Are 15k triangles enough for general modeling?"), "모델 생성을 어떻게 해?(불러오기, ai 가 생성)" ("How are models made? Importing, or the AI generating?"), "ai가 생성하면 그림을 보고 생성할 수 있어? (플러그인이 충분한 인터페이스를 제공해?)" ("When the AI generates, can it look at the picture while generating? Does the plugin give a good enough interface?"). Section 2 is the answer.
- 2026-12-08: "image를 보면서 모델링하는 것은 못할까? blender같은 것 쓰면 가능할까?" ("Can't it model while looking at an image? Would it work with something like Blender?"), "고도 엔진 mcp 확인해줘. 플러그인으로 쓸 수 있는지가 핵심이야" ("Check the Godot engine MCP. The key is whether it can be used as a plugin"), "외부 툴 연동돼. 다만 중걔기를 만드는거야" ("Outside tools can be connected. But we build a relay"), "고도 편집기의 상태를 얻어오고, ai가 편집기의 상태를 수정할 수 있으며 그 과정에 고유한 id를 부여할 수 있는가를 물어본거야. 그게 되면 우리 중계기를 만들 수 있어." ("What I asked was whether we can get the Godot editor's state, whether the AI can change the editor's state, and whether a unique id can be given along the way. If that works, we can build our relay.") Testing was put off with "지금은 두기" ("leave it for now") (question 13 in section 14).
- 2026-12-08: "3d 플러그인에 bone 적용해서 움직일 수 있을까?" ("Could we apply bones in the 3D plugin and move them?"), "지금 플러그인으로 적당한게 메쉬를 만드는 것보다 차라리 본 애니메이션을 컨트롤 하는게 더 적합하지 않을까해" ("For a plugin as it is now, I think controlling bone animation would fit better than making meshes"), "표준 file format이나 유명한 file format에서 가져올 수 있어?" ("Can it import from standard or well-known file formats?"), "이 방향으로 초안 다시 써" ("Rewrite the draft in this direction"). Section 1.2 and this whole draft are the result.
- 2026-12-08, during the rewrite: "3d는 공식 플러그인이 아니라 rawdev가 개인적으로 aic 사이트에 올리는 플러그인으로 할거야" ("3D will not be an official plugin. It will be a plugin rawdev uploads personally to the AIC site"). Section 12 is the result. Asked for the site account name, rawdev said "rawdev 맞아" ("Yes, rawdev"), so the id is `rawdev.3d`. Asked where to keep the folder, rawdev said "그냥 aicommunicator에 올려" ("Just put it in aicommunicator"), so it is `plugins/rawdev-3d/` in this repository.
- 2026-12-14: "git에서 cpp-motion-guide 찾아서 확인해봐" ("Find cpp-motion-guide on git and take a look") (section 5.6), "three.js로 플러그인 화면에서 되는지 시험해봐" ("Test whether Three.js works in a plugin screen") (section 3.8), "fork해서 플러그인 만들어도 될려나?" ("Could we fork it to make the plugin?"), "내가 원하는 것은 three.js를 이용해서 홍보도 할 수 있는가야" ("What I want to know is whether using Three.js can also help promotion") (section 12 item 6), "우리도 mit로 하자" ("Let's use MIT too") (section 12 item 5). After hearing the test results, rawdev said "Three.js 로 정해" ("Go with Three.js"), and then "추가로 고민할 게. animation과 object를 명확히 record로 변환 할 수 있어야해" ("One more thing to think about. It must be possible to convert animations and objects clearly into records") (sections 3.9 and 5.7).
- 2026-12-14, after that: "코드를 ai가 만들게해" ("Let the AI make the code"), "저 상태라면 3d 물체의 형태가 미리 정해진거잖아?" ("Then the shapes of the 3D objects are fixed in advance, aren't they?") (section 5.8), "three.js가 완성된 3d화면을 만드는 것을 목표로 하는거야? 난 우리 카툰 스토리 보드를 만들때 svg로 만드는 것처럼 그냥 초안이라고 봤어" ("Is Three.js here to make a finished 3D screen? I saw it as just a rough draft, the way we make our cartoon storyboards in SVG") (section 1.4), with the first video "내 관점은 여기에서 우리 플러그인의 역할을 할 수 있을까야" ("My question is whether our plugin can have a role here"), "초안 고쳐" ("Fix the draft"), "aic의 관점이 빠른 ai와의 소통이야" ("The point of AIC is fast communication with the AI") (section 1.5), and with the second video "astra 6.3이 코드로 만든 장면이야. 여기에서도 우리 것이 역할을 할 수 있을까?" ("This is a scene Astra 6.3 made in code. Can ours have a role here too?") (section 2.5).
- 2026-12-14, after hearing what changed in the draft, to the question whether to make the 3D storyboard direction final: "확정해" ("Make it final") (questions 3, 14, 15 and 16 in section 14). Then "ai가 만든 코드를 우리 code view로도 볼수 있겠다" ("We could also see the code the AI made in our code viewer"), "코드 뷰 뿐만 아니라 마인드 맵도 활용가능해" ("Not only the code view, the mind map can be used too"), "심지어 마인드 맵을 애니메이션 본 정의로도 쓸 수 있을 듯 한데" ("A mind map could even be used to define animation bones"), and "여러 플러그인과의 조화는 굳이 여기서 정의 내릴 것은 아냐" ("How several plugins work together does not need to be defined here") (section 10.5). Asked whether to name the screen "3D Storyboard": "그렇게 해" ("Do that") (question 17 in section 14).
- 2026-12-14, while stage 1 was being built: "플러그인 이름 바꾸자. three.js 3d story board. id는 rawdev.3d.three.js 어때?" ("Let's change the plugin name: three.js 3d story board. How about rawdev.3d.three.js for the id?"). An id must have exactly two parts, the account name and the plugin name, with only lowercase English letters, digits and `-`, so that id cannot be used. rawdev then decided "이름은 three.js story board, rawdev.threejs" ("The name is three.js story board, rawdev.threejs") (section 12 item 1, questions 12 and 17 in section 14). Then "storyboard로 붙여 써" ("Write storyboard as one word"), so the screen name is "three.js storyboard". After that: "id 를 rawdev.threejs-storyboard로 바꿀까? 코어 세션에서 건축 3d 관련 three js활용하자는 이야기가 나오네" ("Shall we change the id to rawdev.threejs-storyboard? In the core session there is talk of using three.js for 3D architecture"), so the id became `rawdev.threejs-storyboard`. The id still tells the plugins apart when more of them use Three.js.
- 2026-12-14, after the name was decided: "출처도 밝혀야겠지?" ("We should credit the source too, right?") (section 12 item 5).
- 2026-12-14: "다른 플러그인을 보여주는 링크 기능 구현가능해?" ("Can we build a link feature that shows other plugins?"). The links already in the core do this and only the marks on the screen need to be made, so: "첫 버전에 넣어" ("Put it in the first version") (section 7.1 item 7, question 18 in section 14).
- 2026-12-14, after the file formats of Three.js were explained: "glTF, BVH 같이 넣자." ("Let's put glTF and BVH in too.") (section 9 item 3). It answered a table of exports, so it was read as exporting.
- 2026-12-15, about the 1MB limit of the HTML file: "플러그인끼리의 데이터교환과 플러그인의 데이터를 분리하자. three.js로 게임도 만드는데 6mb은 못써" ("Let's separate data exchange between plugins from a plugin's own data. People make games with three.js, and 6MB is not enough for that."). When making the file on the screen was proposed: "이대로 진행" ("Go ahead as proposed") (section 9 item 2).
- 2026-12-15, after the reasons for the size limits were checked: ""AI가 저장하는 HTML의 1MB" 지우고, "모양 크기 한도" 진행해" ("Remove the 1MB of the HTML the AI saves, and go ahead with the shape size limits") (section 5.8 item 5, section 9 item 2).
- 2026-11-25: "aic 플러그인은 보여주고 선택사항을 ai와 공유하는거야" ("an AIC plugin shows things and shares what is picked with the AI"). On 2026-12-05 rawdev called simple buttons for people and detailed picking "우리의 일관된 설계 철학이야" ("our consistent design philosophy").
- 2026-11-24: keep plugin screens simple, and propose before changing a screen.
- 2026-11-25: plugin guide text and screen text are written in English.
- novel.md section 25: "shift 기능도 넣어주고, 버튼 없이 그냥 클릭하면 클릭만 선택되는 기능(멀티 풀리게)" ("add Shift, and make a plain click pick only what was clicked, clearing the rest").
- 2026-12-05: "가능하면 aic의 결과물을 모두 html로 보고 싶은거야" ("if possible, I want to see every AIC output as html").
