# Floor Plan manual

You and the AI read this manual together. You open it with [Manual] in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

This is a personal plugin by rawdev. It is not one of the official AIC plugins.

## What this screen does

It shows a floor plan that you and the AI talk about. The AI draws the rooms, walls, doors, windows and furniture. You look at the plan from above or in 3D, click a wall, a room or a piece of furniture, and say what should change. The AI changes only that, and what belongs to it follows. When a wall moves, the rooms on both sides, the doors in it and the furniture against it change too.

It is for settling a layout, not for a finished drawing.

Use it when:

- you plan a house, a flat, an office or a shop and want to compare how rooms could lie
- you want to know if your furniture fits, and if people can still get past it
- you want to show an architect or your family what you mean
- you need a place for a story or a game, and later a stage for a 3D storyboard

Something else fits better when:

- you need a drawing to build from, or a check of building rules. Ask an architect.
- you want to choose materials, wallpaper and real furniture models. Save the plan as an openPlan3D project and go on there.
- you need curved walls or a roof. This plugin does not have them.

**The plugin only compares sizes.** It does not check building codes, structure, fire safety, light or accessibility. A plan without marks is not a plan that is safe or allowed.

## What a plan is made of

| Thing | What it is | Id |
| --- | --- | --- |
| Floor | One level of the building, with its ceiling height, wall thickness and the width people need to pass | `f1` |
| Room | A name and the walls around it. It can have a use and a color | `r1` |
| Wall | A straight wall. Two rooms next to each other share one wall | `w1` |
| Door, window, gap | Something in a wall. If the wall moves, it moves along | `d1` |
| Item | Furniture, a fixture or stairs, at its real size | `i1` |
| Saved file | A project file you saved from the screen, kept with the work | `ex1` |

An id never changes. You do not need to know it. You click the thing, and the AI gets the id.

Some rules are good to know.

- **Lengths are in cm.** North is up, east is right.
- **The area of a room is measured inside its walls.** Two rooms of 400 x 300 cm on paper do not have 12 m² each, because the walls take some of it.
- **A line without a wall.** A living room and an open kitchen can be two rooms with no wall between them. The plan shows a dashed line there.
- **The numbers around the plan** go from the middle of one wall to the middle of the next. When you click a room, the sizes you see are inside the walls.

## The screen

- **Plan**: the large area. It shows one floor, from above or in 3D.
- **Sentence box**: at the top. Without a pick it says how to pick. With a pick it shows the name and size, and you can write what should change and press [Send].
- **Buttons** at the bottom:
  1. The floors, when there is more than one. With many floors, or on a small screen, this is a list. A floor that was changed while you looked at another one is marked.
  2. [2D] and [3D].
  3. The unit. Each press goes on to the next: m², m² with pyeong, ft².
  4. [Show all of it] fits the whole plan to the screen.
  5. [Save].
- **Orange mark**: something to look at, such as a door that hits a desk. Point at it to read it. Click it to pick what it is about. A number means that several things are close together.
- **Link mark**: a small chain. The AI connected this room, wall or item to something on another screen of the same work, such as a scene of a story. Click it to read the text there.

After a change, what is new or different is yellow for about four seconds. When the AI wants to show you something, it is drawn in red. Press Esc to clear it.

On an upper floor, the walls of the floor below are shown faintly, so you can see if walls and stairs line up.

### Mouse, touch and keyboard

| What you do | From above (2D) | In 3D |
| --- | --- | --- |
| Click or tap | Picks what is there | The same |
| Click the same place again | Picks the thing below, such as the rug under a table, and then the room | No change |
| Shift + click, Ctrl + click (Cmd on a Mac) | Adds it to what is picked, or takes it out | The same |
| Drag with the left button | Picks all items, doors and windows in the box | Turns the view |
| Drag with the right button | Moves the plan | Moves the view. Shift + drag does it too |
| Wheel | Goes closer or farther | The same |
| One finger | Moves the plan | Turns the view |
| Two fingers | Move and zoom | The same |
| Arrow keys, + and -, 0 | Move, zoom, show all of it | Turn, zoom, show all of it |
| Esc | Closes a menu, or clears what is picked | The same |
| Ctrl + Z, Ctrl + Y | Undo, redo | The same |

For the arrow keys and the zoom keys, click the plan first.

### 3D

The 3D view has no roof, so you look in from above. Outer walls on your side become see-through, and a click goes past them to what is behind. An upper floor stands on the floors below it. You can pick only on the floor you chose with the buttons.

## What you do and what the AI does

On the screen you look, pick, send and save. There are no tools to draw or to drag a wall. The AI makes every change, so you always say it in words. The right side of this table is for the AI.

| You want to | You do | Operation of the AI |
| --- | --- | --- |
| Start a plan, or add a floor | Say what you need | `plan.draw` |
| Make a room larger or smaller | Click the wall or the room and say how much | `wall.move` |
| Take a wall away and keep two rooms | Click the wall and say it | `wall.set` |
| Put a wall back, or make it thicker | The same | `wall.set` |
| Add a half wall | Say where | `wall.add` |
| Add a room, or cut one out of a large room | Say where and how large | `rooms.add` |
| Change the name, use or color of a room | Click the room | `room.set` |
| Make one room out of two | Pick both rooms | `rooms.merge` |
| Remove a room | Click the room | `room.remove` |
| Add a door, a window or a gap | Click the wall and say it | `openings.add` |
| Move a door, change its width, or let it open the other way | Click the door | `opening.set` |
| Add furniture | Click the empty place and say what goes there | `items.add` |
| Move, turn or change furniture | Click it, or drag a box around several | `item.set` |
| Remove doors, windows, furniture or a half wall | Pick them | `remove` |
| Change the ceiling height, the wall thickness or the width to pass | Say it | `floor.set` |
| Remove a floor | Say it | `floor.remove` |
| Save a picture or a page | Press [Save], or ask | `save_output` |
| Save an openPlan3D project | Press [Save] | `read_content` gives the same content as text |
| Keep a list of saved project files with the work | Nothing. The screen does it | `output.add`, `output.remove` |

Ask the AI for `describe_document` with the name of an operation to see all its fields.

## Working together

This order saves the most time.

1. **Rooms first.** Say the total size, the rooms and what matters to you, for example "the kitchen is open to the living room". The AI draws the floor in one step.
2. **Look at the areas.** Is each room about as large as you want? Move walls now, before furniture is in the way.
3. **Doors and windows.** Walk through the plan in your head, from the front door to each room.
4. **Furniture at its real size.** Measure the things you own. The large ones decide the layout: bed, sofa, wardrobe, dining table, fridge.
5. **The orange marks.** Go through them one by one. Fix them, or say that one is fine.
6. **3D**, to get a feeling for it.
7. **The next floor**, over the same outline.
8. **Save**, or go on in another tool.

Good questions for the AI to ask before it draws:

- How large is it in all, or how long and how wide is the outline?
- Which rooms, and which of them should be next to each other?
- Where is north, and where is the street or the entrance?
- Is this a new plan, or a place that exists? Which walls cannot move?
- Which large pieces of furniture have to fit?

If you have a photo or a scan of a plan, you can give it to the AI in your chat, if your AI app takes pictures. The plugin itself does not read pictures. Compare the numbers afterwards, because an AI can misread them.

## Picking and saying

Words like "that wall" are hard to understand in a conversation. So pick first. The AI gets what you picked, its size, what is on the other side and what moves with it.

| Pick | Then say, for example |
| --- | --- |
| A wall | "Move this 40 cm to the kitchen side" |
| A room: click its floor | "This should be about 12 m²" |
| An empty place in a room | "Put a desk here" |
| A door | "Let it open the other way" |
| A window | "Make it 60 cm wider" |
| An item | "Turn it so that it faces the window" |
| Several items: drag a box around them | "Move all of this to the bedroom" |
| Two rooms: Shift + click | "Make one room out of these" |
| An orange mark | "Fix this", or "This is fine" |

After you press [Send], the box says "sent" with a number such as `sel2`. If your AI app does not answer by itself, tell it in the conversation that you sent something. You can also send without words, and explain in the conversation.

**A straight line of walls moves together.** When you click a wall, the walls in line with it get a light color. They move with it, so the walls stay straight. If only the one you clicked should move, say "only this piece". The line then gets a step.

**When something does not fit.** If a wall cannot go as far as you said, nothing changes, and the AI tells you how far it can go and what is in the way. Then you choose: a smaller move, or first move the door that blocks it.

## What the orange marks mean

A mark does not stop anything. It only says that two sizes do not go together.

| Mark | What to do |
| --- | --- |
| An item goes into a wall | Move it, or look up its real size |
| Two items overlap | Move one. If that is how it should be, such as a lamp on a table, leave it |
| A door hits an item or another door | Let it open the other way, change the side of the hinge, or use a sliding door |
| Two doors or windows overlap on one wall | Move one along the wall |
| There is no way into a room, or no door from outside | Add a door or a gap |
| Furniture blocks the way | Move what stands there |
| The way is only some cm wide | Move the things that are named, or make the room larger |
| Stairs are missing on one floor, or do not line up | Put an item named Stairs at the same place on both floors |

People need 60 cm to pass when nobody says otherwise. That is for a home. For an office or a shop, 80 cm or more is better, and a wheelchair needs more than that. Tell the AI which width you want. It sets `passage` for the floor.

Chairs, rugs and plants do not count as being in the way. If another thing is easy to push aside, say so, and the AI marks it as `loose`.

## Files

Press [Save] at the bottom. A message then says where the file is. The first time, AIC may ask which folder on your computer to use for this work.

| File | What is in it |
| --- | --- |
| SVG | A picture made of lines. You can make it larger without blur |
| PNG | A picture. Its long side is 2400 |
| HTML | One page that opens in any browser without internet. You can zoom and move each floor |
| openPlan3D project (JSON) | All floors, for https://openplan3d.com |

With more than one floor, the menu has [Pictures and page: only this floor]. Pictures use the unit you chose. The orange marks are not in the saved files.

**openPlan3D.** Open the program in your browser, and use File, Import. There you can choose materials and furniture models. Some things are different there:

- Furniture becomes the nearest thing openPlan3D has, at your size. A thing it does not know becomes a storage box.
- Rooms with no wall between them become one room with both names.
- The format has no version number. A later openPlan3D may not open the file.

## A stage for the three.js storyboard

With the plugin "three.js storyboard" you can use the plan as the place of a story. Say "Use this floor as the stage of the storyboard".

For the AI:

1. In the floor plan, call `read_content` with the view `{ "as": "storyboard", "floor": "f1" }`. You get code, and a text that says which point of the plan becomes 0, 0.
2. In the storyboard, send the code as it is with `model.add`, and place it with `prop.add` at 0, 0, 0.
3. A plan position x, y in cm becomes x = (x - middle x) / 100 and z = (y - middle y) / 100 in meters. South is the front.
4. Link the rooms to the cuts that happen in them with `core.link.add`. The plan then shows a link mark in each of these rooms.

The stage is a copy. When the plan changes, read the code again and replace it with `model.set`. Doors and glass are left open, so that a camera can look through. Slanted walls and items that are turned by other angles than 90 degrees are left out, and the text names them. If a floor is too long for one model, read it in parts with `rooms`.

## Examples for the AI

Rooms are drawn on the middle lines of the walls. Rooms next to each other share the same number, and there is no gap for the wall.

A small flat, 8 x 5.7 m:

```json
{ "op": "plan.draw", "as": "$flat", "input": {
  "name": "Flat",
  "rooms": [
    { "name": "Living", "x": 0, "y": 0, "w": 500, "d": 420 },
    { "name": "Kitchen", "x": 500, "y": 0, "w": 300, "d": 420 },
    { "name": "Hall", "x": 0, "y": 420, "w": 600, "d": 150 },
    { "name": "Bath", "x": 600, "y": 420, "w": 200, "d": 150 }
  ],
  "open": [["Living", "Kitchen"]],
  "doors": [
    { "room": "Hall", "side": "west", "entry": true, "width": 95 },
    { "between": ["Hall", "Living"], "along": 120 },
    { "between": ["Hall", "Bath"], "width": 70 }
  ],
  "windows": [{ "room": "Living", "side": "north", "width": 200 }],
  "items": [
    { "name": "Sofa", "room": "Living", "against": "west", "w": 210, "d": 90 },
    { "name": "Dining table", "x": 640, "y": 220, "w": 140, "d": 80 }
  ]
} }
```

"The bath is too small." The hall gives 40 cm:

```json
{ "op": "wall.move", "input": { "room": "Bath", "side": "west", "by": 40 } }
```

"I want to close the kitchen." First the wall, then a sliding door in it. Send both in one request, in this order. The answer to the first one says that there is no way into the kitchen, and the second one solves it. The wall id comes from the pick of the person or from `read_concept`:

```json
{ "op": "wall.set", "input": { "wall": "w2", "kind": "wall" } }
```

```json
{ "op": "openings.add", "input": { "openings": [{ "between": ["Living", "Kitchen"], "slide": true, "width": 90 }] } }
```

"A fridge in the corner, and a worktop next to it." `along` is measured from the north or west corner of the room to the middle of the item:

```json
{ "op": "items.add", "input": { "items": [
  { "name": "Fridge", "room": "Kitchen", "against": "east", "along": "start", "w": 70, "d": 68 },
  { "name": "Worktop", "room": "Kitchen", "against": "east", "along": 180, "w": 200, "d": 60 }
] } }
```

"A small pantry in the corner of the kitchen." A room inside another room is cut out of it. It has to touch a wall. It needs a door too, again in the same request:

```json
{ "op": "rooms.add", "input": { "rooms": [{ "name": "Pantry", "x": 680, "y": 300, "w": 120, "d": 120 }] } }
```

```json
{ "op": "openings.add", "input": { "openings": [{ "room": "Pantry", "side": "west", "slide": true, "width": 70 }] } }
```

More hints for the AI:

- **Look at your work.** Use `read_image` with the view `{ "floor": "f1", "marks": true }` after you draw, and `{ "room": "r3" }` for one room.
- **Do not draw a floor again for a small change.** With `replace` every id on it is new, and links and picks of the person are lost.
- **Put furniture against a wall** with `room` and `against` where you can. It then follows the wall. An item with only `x` and `y` stays where it is.
- **Stairs** go up toward their back. With `turn` 0 that is north. Put an item named Stairs at the same place on both floors.
- **Give common names**, such as Sofa, Double bed, Desk, Fridge or Toilet. They get their own picture. For another name, `kind` chooses the picture.
- **Tell the person about every new notice** in plain words. Offer a fix, and leave it if the person says it is fine.

## When you get stuck

- **I cannot write in the box.** Pick something first. If the text says that the AI or another window is working, wait until it is done.
- **The AI says it cannot change the work.** You hold the turn to edit. Press [Done] at the top of the AIC screen.
- **I click and get the rug, or the table on it.** Click the same place again to get the one below. This works from above, not in 3D.
- **I cannot hit a thin wall or a small item.** Zoom in with the wheel.
- **The area is smaller than I said.** Areas are measured inside the walls. Tell the AI if your number is meant inside the walls.
- **A wall moved, and one behind it in the same line moved too.** Say "only this piece".
- **The furniture did not follow the wall.** It was placed by its position and not against the wall. Say "put it against this wall".
- **A room has no mark, but I think it is too narrow.** The marks use the width set for the floor. Ask for a larger one.
- **The AI says the width was not checked in some rooms.** On a large floor the AI gets only a part of the check. Your screen always checks every room.
- **3D does not open.** The browser has no WebGL 2, or graphics acceleration is off. The plan from above still works.
- **A picture of all floors is refused.** The building is too large for one picture. Save one floor at a time.
- **I cannot make a link to a scene.** Only the AI makes links. Pick the room and say what it belongs to.

## Limits

| What | At most |
| --- | --- |
| Floors | 10 |
| Rooms | 60 on each floor |
| Items | 300 on each floor |
| Doors, windows and gaps | 300 on each floor |
| Walls | 400 on each floor |
| Corners of one room | 24 |
| Side of a rectangle room | at least 50 cm |
| Distance from 0, 0 | 100 m |
| Rooms and items in one picture of several floors | 450 |
| Saved project files in the list | 30 |
| Things you can pick at once | 200 |

These things are not here:

- curved walls, roofs and sloped ceilings
- a room that stands in the middle of another room without touching a wall. Divide the space around it with lines without a wall.
- dragging walls or furniture with the mouse
- a photo or a drawing as a background, and reading drawing files
- DXF and GLB files
- pipes, wires, heating and costs

## Credits

The 3D view draws with Three.js, https://threejs.org, Copyright 2010-2026 three.js authors, MIT License. This plugin is not affiliated with the Three.js project or with openPlan3D.
