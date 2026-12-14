# Draft design for a floor plan plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_floorplan.md). The Korean file is the source.

Status: tested and written on 2026-12-14. On the same day rawdev approved section 10 as recommended. The first version, 0.1.0, is in `plugins/rawdev-floorplan/`. Section 9 lists what was tested and what is not checked yet. The numbers in section 2 come from the code tested before it was built.

## 0. Summary

- **Purpose.** This is a rough draft screen where the AI and the person look at the same floor plan and quickly settle the size and layout of rooms. It is not a construction drawing (section 1).
- **Storage.** The AI writes rooms as rectangles, and the plugin stores walls as records. Neighbouring rooms share one wall record, so moving one wall changes the rooms on both sides (section 3).
- **Test results.** A two-story house with 5 rooms on each floor and an office with 30 rooms were tested with a temporary core and a real browser. All 141 picks were right, with no CSP violations and no console errors. The first drawing of the office takes 1.4 seconds in the isolated runner, which leaves little room under the 2 second limit (section 2).
- **Handing over to other tools.** The exported JSON opened in the openPlan3D web app. Putting the ground floor into three.js storyboard as a shape also passed in the logic of that plugin (section 2.5).
- **Recommended first version.** Several floors, a 3D view to look around, SVG and PNG, openPlan3D JSON, and stage code for the storyboard. DXF and GLB come in the next version (section 8).

## 1. Purpose and scope

1. **What it does.** You settle by talking where the rooms go, how big they are, where doors and windows are, whether the furniture fits and whether people can get through.
2. **How it differs from finished tools.** Pascal Editor and openPlan3D are editors where a person draws walls and picks materials and models to finish a design. This plugin has no drawing tools. The person clicks a wall or an empty place in the picture and says what they want, and the AI changes only that. The new areas and any new problem come back at once as numbers. When the layout is settled, a file goes to a finished tool.
3. **What it does not do.** No structure, services, building code checks, cost estimates or realistic rendering. The notices look only at sizes and do not mean that a building standard is met. The guide text says so too.
4. **How features are judged.** A feature goes in if it shortens the time from picking and speaking to a changed screen.

### An example of use

1. The person writes in the chat "Draw a two-story house, with the living room to the south". The AI sends one `plan.draw` for each floor.
2. The person clicks the wall between the living room and the bedroom and sends "make the living room 40 cm wider". The AI gets the wall id, the areas on both sides, the walls that move with it and the furniture that follows it.
3. The AI sends `wall.move`. The areas of four rooms change, and the doors and the wardrobe follow.
4. If the person says "2 m more", the plugin rejects it and answers that 20 cm is the most, because past that the bedroom door does not fit. The AI asks whether to move the door.
5. The person clicks the red exclamation mark (the way to the toilet is 57 cm wide) and says "not so narrow". The AI moves the sink.

## 2. Tests

### 2.1 Conditions

- A test plugin was put into a temporary core (another port, `AIC_NO_BROWSER=1`, a temporary data folder) and tested with mouse input in headless Edge. Only this one PC was used.
- The **house** has two floors with 5 rooms each (8.6 x 7.8 m, 89 records). The **office** has 30 rooms, 91 walls and 140 pieces of furniture (30 x 20 m, 312 records).
- three.js, the same version as in the storyboard, is only in the screen. The screen bundle is about 599 KB and the logic about 51 KB.

### 2.2 Speed

Times in the isolated runner (QuickJS) include loading the logic.

| Item | House | Office |
| --- | --- | --- |
| Computing the first drawing of one floor | 232 ms, 170 ms | 1,408 ms |
| Computing a wall move | 181 ms | 814 ms |
| Computing a furniture move | 110 ms | 203 ms |
| Rejecting a wall move that is too far and finding the limit | see below | 989 ms |
| Making the content for the screen | 229 ms | 1,119 ms |
| SVG for the AI | 36 ms, 8.7 KB | 150 ms, 49 KB |
| Size of the stored content | 11 KB | 40 KB |
| First drawing through the core (each floor) | 261 ms, 229 ms | 1,537 ms |

- A wall move in the house finished in 312 ms through the core, and the screen changed within about 0.6 seconds after that.
- The first drawing of the office is inside the limit of 2 seconds for each call, but a slower computer may go past it. Most of the time is the check of passage widths. The limits and splitting in section 3.5 handle this.
- The way to find the limit for a rejection was fixed once during the tests (section 2.4). The time for a rejection in the house was not measured again after the fix.

### 2.3 Picking

| Item | Result |
| --- | --- |
| House: 17 pieces of furniture, 9 doors and windows, 17 walls, 5 rooms | all 48 right |
| Office: 21 pieces of furniture, 12 doors, 30 walls, 30 rooms | all 93 right |
| 16 cm from where walls meet | house 14 of 15 and office 15 of 15 picked that wall or the wall it touches. The other one was a place that really has a doorway |
| Clicking a table on a rug again and again | table, then rug, then room |
| Dragging a box | picked the dining table and four chairs together |
| Clicking in 3D | two walls, a plant and a chair were right. Only four clicks were tried |
| CSP violations, console errors | 0 |

One position was chosen for each wall, piece of furniture and room. Random positions and touch input were not tested.

### 2.4 Moving a wall

- Moving the north wall of the living room by 40 cm changed the living room from 19.8 to 21.8, the kitchen from 14.1 to 15.5, the bedroom from 11.8 to 10.5 and the hall from 12.8 to 10.8 m². Doors and furniture placed against the wall followed.
- Moving only one piece (`only`) made a step in the wall, and the rooms stayed closed.
- The tests found two mistakes, now fixed. First, searching for the limit by halving skipped a blocked stretch in the middle and answered 100 cm instead of 20 cm. The search must go up from 0 to the first place that blocks. Second, a move of exactly 100 cm made a wall with a door disappear and silently removed the door. A move that makes a door or window disappear must be rejected. Both cases go into the tests of the implementation.

### 2.5 Handing over

| Item | Result |
| --- | --- |
| Feeding the room finding code of openPlan3D | the number of rooms matches ours on all three floors. Rooms joined without a wall are sent as one room |
| Opening in the openPlan3D web app | the JSON of the house opened. The walls, doors, windows, stairs and furniture of the ground floor were right, and it showed two floors. The upper floor and its 3D view were not opened |
| Putting it into three.js storyboard | 3,306 characters of code for the ground floor passed `model.add` and `prop.add`, with 19 parts and 1,020 triangles. Only the logic of that plugin was used, not its real screen |
| Putting the office into the storyboard | 24,423 characters, over the limit of 20,000. Pick rooms and send them in parts |
| DXF, GLB, Pascal Editor | not made and not opened |

### 2.6 Tools that were looked at

Checked by reading the source and the license files (2026-12-14).

- **openPlan3D** (theLodgeStudio, MIT). It uses cm with y pointing down, which is close to our storage. A wall is the two ends of a centre line, and a room is a list of wall ids. It can import JSON. The format has no version number, so a change on their side can break our export.
- **Pascal Editor** (Pascal Group Inc., MIT). It uses metres and a structure of buildings, levels, walls and zones. Most of the models and textures that come with it have no license written down, so we do not take them.
- **ArchLang** (ChanMeng666, MIT). A language in which an AI writes a floor plan as text. Readers of its public post asked for inside dimensions, feet and several floors.
- The two editors are large and have their own screens, so they do not go into the plugin. We draw the picture ourselves.

## 3. What is stored

### 3.1 Comparing two ways

A living room and a bedroom share a wall, and that wall moves 40 cm.

| | Store rooms | Store walls |
| --- | --- | --- |
| Stored | a rectangle for each of the two rooms | one wall w1. The wall lists of both rooms contain w1 |
| Moving the wall | change the numbers of both rooms. Missing one leaves a gap or an overlap | change only w1 and both rooms change |
| Doors | you must decide whose door it is, and it may be stored twice | it sits on the wall and is stored once |
| The person clicks a wall | the wall has no id | the AI gets the wall id |
| The AI writes the first plan | easy: a name and x, y, w, d | hard: the ends must match exactly |

**Recommended: the AI writes rooms and the plugin stores walls.** `plan.draw` lines up the sides of the rectangles and joins shared sides into one wall. Differences within 6 cm are lined up.

### 3.2 Records

| Record | Content |
| --- | --- |
| floor | name, order, ceiling height, thickness of outer and inner walls, the width a passage should have |
| wall | the two ends of the centre line, the kind (`wall`, or `open` for a border without a wall), and the thickness if it is set for this wall |
| room | name, ordered list of wall ids |
| opening | kind (door, window, opening), wall id, position on the wall, width, hinge and swing side |
| item | name, position, size, direction, and the wall it stands against if there is one |

- Units are cm, x goes east and y goes south. Directions are north, south, east and west.
- Areas, inside sizes and room shapes are not stored. They are computed from the walls. The area is measured to the inner faces of the walls.
- There is no record for corners. Walls with the same end point touch.

### 3.3 Ids

- Ids do not change when a wall moves or a room gets a new name.
- When a wall is split, one part keeps the id. When two are joined, the older id stays.
- When a room is made inside another one, the first room shrinks and keeps its id.

### 3.4 Several floors

Floors are records on the same screen. With one screen for each floor you could not match the stairs or see the walls below. When an upper floor is drawn, the walls below are shown faintly. A notice says when stairs do not match between floors.

### 3.5 Limits

- Up to 10 floors, and 60 rooms and 300 pieces of furniture on each floor.
- The check of passage widths is limited by the amount of work, not by the number of rooms, because the time depends more on the area and the furniture. If some rooms were not checked, the answer says so, and reading one of those rooms checks it. The person's screen has no time limit, so it looks at every room.
- Reading a large building as a whole gives a short list. Several floors with more than 450 rooms and items are not put into one picture. The answer asks for one floor.

### 3.6 Shapes the first version cannot handle

- Curved walls.
- A room that floats in the middle of another room without touching a wall, or a corridor that goes all the way around. You can draw it if you split the corridor with a border without a wall.
- Slanted walls can be stored and moved. Only walls at right angles can go to the storyboard.

## 4. Checks

**Rejected.** The drawing would not make sense. Nothing changes, and the answer says what blocks it and how far it can go.

- A room is not closed, walls cross, rooms overlap or are too small
- A door or window is wider than its wall or outside it, or a wall move makes a door disappear
- A room floats inside another room

**Only a notice.** This is fine for a while in a draft. The screen shows an exclamation mark, and the answer to the AI lists what is new.

- Furniture goes into a wall, furniture overlaps, an opening door hits furniture or another door, doors and windows overlap
- A room has no way in, the house has no door to the outside, furniture blocks the way to something
- A passage is narrower than the set width. 60 cm for a home and 80 cm for an office are proposed, and you can change them. Chairs, rugs and plants do not count as blocking
- Stairs do not match between floors

## 5. The person's screen

- It only shows, picks and sends. There are no tools to draw or to drag things around.
- The top has the name of what is picked and a field for words. The bottom has buttons for floors, 2D and 3D, and units. The rest is the picture.
- Clicking a **wall** shows it strongly and shows faintly the walls in the same line that move with it. Click the floor to pick a **room**. Click **doors, windows and furniture** directly. Clicking an **empty place** sends the AI the room and the position.
- When things overlap, the top one is picked first, and clicking the same place again goes to the one below. Shift or Ctrl adds, and dragging picks several pieces of furniture and doors.
- Outside dimensions are between wall centres. The dimensions that appear when a room is picked are between inner faces. Areas are in m², and a button adds pyeong or ft².
- The **3D** view has no roof and can be turned. Outer walls that hide the inside become transparent. You can pick in 3D too. When an upper floor is selected, it is stacked on the floors below.

## 6. Operations and what the AI reads

| Operation | What it does |
| --- | --- |
| `plan.draw` | draws one floor with rooms, doors, windows and furniture |
| `rooms.add`, `room.set`, `rooms.merge`, `room.remove` | adds, renames, joins and removes rooms |
| `wall.move` | moves a wall by a direction and cm. The whole straight line by default, only that wall with `only` |
| `wall.set`, `wall.add` | opens up a wall or changes its thickness, and adds a wall that does not divide rooms |
| `openings.add`, `opening.set` | places doors and windows by naming two rooms or one side of a room |
| `items.add`, `item.set` | places furniture by position or "against this wall of this room" |
| `remove` | removes doors, windows, furniture and walls that were added on their own |
| `floor.set`, `floor.remove` | changes the name, order, height, wall thickness and passage width of a floor, or removes a floor |
| `output.add`, `output.remove` | writes a file saved from the screen into the work, or takes it out |

- The answer to an operation gives the area of each changed room before and after, and any new notices.
- Reading a selection gives the sizes of what was picked, the rooms on both sides, the walls that move with it, its doors, the furniture against it and the notices about it.
- The AI sees the same SVG picture as the person. It can choose a floor or look closely at one room. It works even when the person's screen is closed.

## 7. Other works and files

1. **A stage for three.js storyboard.** A floor or the picked rooms are given as code for `model.add` in the storyboard. The AI reads it and sends it to that work. Walls, the floor and furniture become named parts. It is a copy, so later changes to the plan do not follow. A record link of the core keeps which plan it came from. The storyboard needs no change.
2. **Link marks.** As in the score plugin, `@aic/plugin-sdk/links` is used to show small marks on rooms, walls and furniture that are linked to other works.
3. **Export.**

| Format | First version | Reason |
| --- | --- | --- |
| SVG, PNG, HTML | yes | it uses the drawing code we already have |
| openPlan3D JSON | yes | we saw it open in the web app, and from there you can go on to DXF and PDF |
| storyboard code | yes | it passed in the logic |
| DXF, GLB | next version | not made yet, and it needs its own checks in the tools that receive it |
| Pascal Editor JSON | next version | the format is large and its furniture models differ, so it needs its own work |

## 8. First version

**In.** The storage of section 3, the checks of section 4, the screen of section 5 (with several floors and 3D), the operations of section 6, SVG, PNG, HTML, openPlan3D JSON, storyboard code and link marks.

**Out.** Curved walls, roofs, materials and wallpaper, real furniture models, dragging by the person, a photo or drawing as a background, importing drawing files, DXF, GLB, Pascal JSON, and publishing on the sharing site.

## 9. Built and checked

0.1.0 has everything in section 10. It was checked on this one computer.

- 56 unit tests and the type check passed. The tests include slanted walls and a floor at the limits.
- 23 checks with a temporary core and a real browser (Edge) passed. They cover picking, the screen after the AI moves a wall, 3D, saving, a narrow screen and a browser without WebGL. There were no CSP violations and no screen errors.
- About 48,000 operations in random order succeeded. No room was broken, no door was left on a wall that is gone, and no door disappeared because a wall moved.
- Times in the isolated runner (one call, ms):

| Call | Two-story house | Office | At the limits (60 rooms, 300 items) |
| --- | --- | --- | --- |
| `plan.draw` | 78 | 255 | 456 |
| reading one floor | 70 | 355 | 469 |
| `wall.move` refused | 54 | 164 | 324 |

Decided while building:

- When a move is refused, the distance in the answer goes up to the first place that blocks it. A few walls can move again past that place, and the answer does not say so.
- Only furniture against the moved wall follows it. When furniture against another wall overlaps the moved wall, a mark shows it.
- `room.remove` also removes the furniture in the room. `floor.remove` removes one floor at a time.

Not checked yet:

- How well a real AI draws from the guide text alone.
- Whether people find walls easy to click when they use it themselves, and touch screens.
- Times on slow computers, and browsers other than Edge.
- How it looks on the real storyboard screen. Only files from the code before it was built were opened in the real openPlan3D web app. Files from this version were checked only with the code that reads them there.
- On a screen 390 px wide, the names of small rooms are small and need zooming in.

## 10. Decided (rawdev, 2026-12-14)

| | Question | Decision |
| --- | --- | --- |
| 1 | id, name, folder | `rawdev.floorplan`, "Floor Plan", `plugins/rawdev-floorplan/` |
| 2 | storage | the AI writes rooms, walls are stored |
| 3 | the default when a wall moves | the whole straight line of walls |
| 4 | overlapping furniture and narrow passages | notify, do not reject |
| 5 | width of a passage | 60 cm for a home, 80 cm for an office, can be changed |
| 6 | several floors | in the first version |
| 7 | 3D | in the first version, only to look around and pick |
| 8 | files in the first version | SVG, PNG, HTML, openPlan3D JSON, storyboard code |
| 9 | unit of area | m² by default, a button for pyeong and ft² |
