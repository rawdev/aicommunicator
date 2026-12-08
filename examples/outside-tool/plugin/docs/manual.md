# Outside tool example manual

This screen works with the example editor, a small program that runs on the person's computer next to AIC. The editor holds a scene of boxes. This screen holds the same boxes as records of the AIC work, and it keeps the two the same while it is open. The person edits in the editor; the AI edits the records; the screen carries each change to the other side.

It is a reference example for plugin makers (section 4.10 of `aic plugin guide`). It is not published to the plugin site.

## Before you start

The example editor and its relay must run on this computer. `examples/outside-tool/README.md` in the AIC source says how: start the editor with a key, register the relay as `outside-tool-example` in `connections.json` and the key in `secrets.json`, install this plugin and restart the core. The first time the screen calls the relay, AIC asks the person to allow it.

## What the screen can do

| Feature | What the person does | What the AI does |
| --- | --- | --- |
| Link the work to the scene | Press [Link] once. A second work can take the scene over with [Link to this work] | Nothing. It tells the person to press [Link] when `read_concept` says the work is not linked |
| Add a box | Press [New] or [Copy] in the editor | `box.add` |
| Move, rename or recolor a box | Drag it or change it in the editor | `box.set` with only what changes |
| Remove a box | Press [Delete] in the editor | `box.remove` |
| Point at boxes | Select them in the editor or click them on this screen | Calls `read_selection` when the person says "this" |
| Show boxes to the person | Nothing | `show_on_screen` with record ids. The screen marks them and the editor selects them |
| Undo | Ctrl+Z on this screen or the host's undo button | Nothing. The undone values go back to the editor too |

## How the two sides stay the same

- The screen compares three values for each box: the record, the box in the editor, and the values both last had in common (the base). The editor keeps the base and the record id on each box.
- If only the record changed, the screen sends the new values to the editor. If only the editor changed, the screen puts the editor's values into the record, marked as relay data. If both changed, nothing is overwritten: the screen lists the box under "Changed on both sides" with two buttons, and the person chooses.
- The screen compares when it opens, when the work changes, and every 6 seconds while it is visible. [Read the editor now] compares at once.
- Changes reach the editor only while this screen is open. A change the AI makes while the screen is closed goes to the editor the next time the screen opens.
- While the AI or another person holds the cursor, the screen does not write. Changes made in the editor wait in the editor, and the screen shows how many are waiting. They come in after the cursor is free. Nothing is lost.

## Where people get stuck

- **"The relay is not registered."** The connection `outside-tool-example` is missing or does not have `"relay": true`. See the README.
- **The status says the editor did not answer.** The editor is not running, or the key in `secrets.json` differs from the key the editor was started with. Restart the core after changing `secrets.json`.
- **Taking the cursor.** When the person's change in the editor comes in, the screen writes it into the work, and that write takes the cursor for the person, as any edit on the screen does. Press [Done] at the top of the host screen to give it back before the AI continues.
- **Two works and one scene.** The scene follows one work at a time. Linking another work to it takes it over, and the first work then shows [Link to this work].
- **A copied work.** A copy of a work (a sample, a saved copy) keeps the link, so both count as linked to the scene, and a change in one reaches the other through the editor. Keep only one of them open while the editor runs. This example has no way to unlink a copy.
