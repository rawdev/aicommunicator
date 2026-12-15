# three.js storyboard

A 3D storyboard for AiCommunicator (AIC). It is for drafts, not finished work: who is where in which pose, and where the camera looks from, cut by cut.

A personal plugin by rawdev. It is not one of the official AIC plugins and is installed separately from the plugin site. It uses the Three.js library and is not affiliated with the Three.js project. It needs AIC 1.20.0 or later, and an older AIC does not install it.

## Files it makes

The Export button on the screen makes these files and puts them in the work folder. The AI can save HTML, PNG and SVG too when you ask for it.

- MP4: one cut, or all cuts in order. This is the file to give to a video AI.
- HTML: one page with every cut. It opens in a browser without internet, and each cut can be played and turned. From the Export button a page keeps every shape and can be up to 100 MB. A page saved by the AI can hold 7 MB. In a larger scene the shapes with the most points become plain boxes in it, and the page and the file name say so.
- PNG and SVG: a picture of what you see now.
- GLB: the 3D scene, or only what you picked, for Blender, Unity, Godot and other tools. Light and background color are not in it.
- BVH: the skeleton and one motion of one character.

After a GLB or BVH is made, a small box on the screen says what is different in the file. It stays until you close it.

## Code that the AI writes

Shapes that a box or a mannequin cannot show, such as a monster, are made by a short piece of JavaScript that the AI writes.

- When it runs: only while the operations `model.add` and `model.set` are carried out, when that operation changes the code. The points it makes are kept in the work, and everything after that reads those points. Opening a work, reading it, drawing a picture or receiving a work from someone else never runs the code.
- Where it runs: inside the logic of this plugin, in the sandbox that AIC runs plugin logic in (QuickJS). It does not run in the browser or as Node.js code.
- What it cannot reach: there is no network, no file, no process, no clock and no random number there. Built-in objects are frozen before the code starts, so it cannot change how the rest of the plugin works. The work is checked again in a fresh sandbox before anything is saved.
- Limits: 20,000 characters of code, 50,000 triangles, 1,000,000 characters of stored points, 100 parts and 100 joints for one shape. All shapes in one storyboard can take 5,000,000 characters of stored points together, and a detailed monster takes about 60,000. AIC stops one operation after 2 seconds or 64 MB of memory.

You can read the code of a shape at any time: ask the AI, or look at the work data.

## Credits

Three.js 0.187.0, https://threejs.org, Copyright 2010-2026 three.js authors, MIT License. The full text is in `ui/THIRD_PARTY_LICENSES.txt` and in every HTML file the plugin makes. This plugin is not affiliated with the Three.js project.
