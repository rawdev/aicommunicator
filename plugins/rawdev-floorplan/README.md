# Floor Plan

Floor plans for AiCommunicator (AIC). It is for talking about a layout, not for finished drawings: the AI draws the rooms, walls, doors and furniture, you look at them from above or in 3D, pick a wall, a door, an item, a room or an empty place, and say what should change. The AI then changes only that.

A personal plugin by rawdev. It is not one of the official AIC plugins and is installed separately from the plugin site.

## On the screen

- Click a wall, a door, a window, an item or the floor of a room to pick it. When things lie on each other, click again to pick the one below.
- Click an empty place in a room to send that place too, for example "put a desk here".
- Drag to pick several items and doors. Shift or Ctrl and click adds or takes away. Esc clears.
- The wheel changes the size, and dragging with the right button moves the picture. With fingers, one moves and two change the size.
- Below are the floors, 2D and 3D, the unit (m², pyeong or ft²), and Save.
- An orange mark shows what needs a look, such as a door that hits a desk or a way that is too narrow. Press it to pick what it is about.

You cannot draw or drag things on the screen. Tell the AI what you want, and it makes the change.

## What the AI does

The AI writes rooms, and the plugin keeps walls. Two rooms next to each other share one wall, so when the AI moves it, both rooms change, and the doors and the furniture against it follow. When a wall cannot go that far, the answer says how far it can go and what is in the way.

The marks only compare sizes. They are not a check of building codes, structure or fire safety. Ask an architect before you build.

## Files

- SVG, PNG and an HTML page, with all floors or only one.
- A project file for openPlan3D (JSON), where you can go on with materials and models. That format has no version number, so a later openPlan3D may not open it.
- The AI can also read a floor as shape code for the three.js storyboard plugin, to use it as a stage. It is a copy and does not follow later changes.

## Limits

10 floors, and 60 rooms and 300 items on each floor. Walls are straight. A room that touches no other wall, such as one in the middle of a hall, cannot be drawn unless open lines divide the space around it.

## Build and test

`npm ci`, then `npm run build` and `npm test`. `check/screen.check.mts` opens the screen in a real browser. Run the build before you pack or publish.

## Credits

Three.js 0.187.0, https://threejs.org, Copyright © 2010-2026 three.js authors. MIT License, full text in `ui/THIRD_PARTY_LICENSES.txt`.
