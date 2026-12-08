# Outside tool example

A working example of an AIC plugin that keeps its records the same as the objects of an outside editor, such as Godot, Unity or a drawing program. It shows the rules of section 4.10 of the plugin guide (`aic plugin guide`). Read that section first; this README only says how to run the example.

It is a reference for plugin makers. It is not an npm package and it is not on the plugin site.

There are three parts:

| Folder | What it is |
| --- | --- |
| `tool/` | The example editor. A small Node.js program with no dependencies that stands in for a real editor and its extension. It keeps a scene of boxes (an editor id, a name, x, y and a color) in a JSON file, shows a page where you edit the boxes, and answers an HTTP JSON API on `127.0.0.1` that needs a pairing key |
| `relay/` | The relay. An `aic-relay/0.1` MCP server on standard input and output. AIC starts it and calls it for the plugin's screen. It passes each action on to the editor's API with the key |
| `plugin/` | The AIC plugin `example.outside-tool`. Its screen reads the editor through the relay, compares, sends the work's changes to the editor, and puts the person's editor changes into the work |

## Which file shows which rule

| Rule of section 4.10 | Where |
| --- | --- |
| Compare states, with a base | `plugin/src/reconcile.js` (`otReconcile`). The base is on each box in the editor: `tool/scene.mjs` (`aicId`, `base`) |
| Sends that give the same result when sent twice | `tool/scene.mjs` (`setBoxes` with `expect`, `createBoxes` by record id, `deleteBoxes`) and the screen operations in `plugin/logic.js` (`tool.take`, `tool.add`, `tool.removed`) |
| No echo | `plugin/src/reconcile.js`: equal values only fix the record id and the base on the box |
| New objects, copies and removals | `plugin/src/reconcile.js` (pairs, then records with no box, then boxes with no record) and `tool/scene.mjs` (`editCopy`, `editDelete` and the `removed` list) |
| The cursor | `plugin/ui/index.html` (`canWrite`, the waiting count) |
| Failures | `plugin/ui/index.html` (`relay`, the connection status). Nothing is noted as done until the editor answered |
| The channel between the relay and the editor | `tool/editor.mjs` (`127.0.0.1` only, the key, the Origin and Host checks) and `relay/relay.mjs` (the key from the environment, the address limited to `127.0.0.1`) |
| Marking relay data | `plugin/ui/index.html` (`write` sends `relay: "Example editor"`) |

## Run it

You need Node.js 22.13 or later and AIC. Inside this repository the relay finds the MCP SDK in the repository's `node_modules`. If you copy the example somewhere else, run `npm install` in `relay/` first.

1. **Make a pairing key.** Any random text of 16 characters or more. For example:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
   ```

   Keep it to yourself. Anyone with the key can change the editor's scene.

2. **Start the editor** in a folder where it may keep `scene.json`:

   ```sh
   OUTSIDE_TOOL_KEY=<your key> node examples/outside-tool/tool/editor.mjs
   ```

   On Windows PowerShell: `$env:OUTSIDE_TOOL_KEY = "<your key>"; node examples/outside-tool/tool/editor.mjs`. It listens on `127.0.0.1:4390` (`OUTSIDE_TOOL_PORT` changes the port, `OUTSIDE_TOOL_SCENE` the file). It prints an address with the key after `#`. Open that address in your browser. The key after `#` stays in the browser and is not sent in the address.

3. **Register the relay.** Add this connection to `connections.json` in the AIC data folder. Use the full path of `relay.mjs` on your computer, and the port of step 2:

   ```json
   {
     "outside-tool-example": {
       "transport": "stdio",
       "command": "node",
       "args": ["/full/path/to/examples/outside-tool/relay/relay.mjs"],
       "relay": true,
       "env": { "OUTSIDE_TOOL_URL": "http://127.0.0.1:4390" }
     }
   }
   ```

   Put the key in `secrets.json` in the same folder, never in `connections.json`:

   ```json
   {
     "outside-tool-example": {
       "env": { "OUTSIDE_TOOL_KEY": "<your key>" }
     }
   }
   ```

   If the files already have other connections, add these entries next to them. Section 4.9 of the plugin guide says more about relays.

4. **Install the plugin** and restart the core:

   ```sh
   aic plugin install examples/outside-tool/plugin
   ```

5. **Open it.** Make a new work with the "Outside tool example" screen. The first time the screen calls the relay, AIC shows who made the relay and where the data goes, and asks you to allow it. Press [Connect]. Then press [Link] on the screen. The boxes already in the editor come into the work, and the boxes of the work go to the editor.

## Things to try

- Ask the AI to add three boxes in a row. They appear in the editor within a few seconds.
- Drag a box in the editor. The record in AIC follows. The screen writes it into the work, so you hold the cursor afterwards; press [Done] at the top of the host screen before the AI continues.
- Select a box in the editor and ask the AI "what is this?". The AI reads it with `read_selection`.
- Ask the AI to show you a box. The screen marks it, and the editor selects it too.
- Ask the AI to move a box while it holds the cursor, and at the same time move it somewhere else in the editor. The screen shows the box under "Changed on both sides" and asks which one to keep.
- Copy a box in the editor. The copy becomes a new record; the original keeps its record.
- Remove a box in the editor, then press Ctrl+Z on the AIC screen. The removal is undone in AIC, and the box comes back in the editor as a new box with a new editor id.
- Close the AIC screen, let the AI add a box, and open the screen again. The box goes to the editor once, not twice.

## Limits of this example

- The screen talks to the editor only while it is open. That is a rule of AIC relays: the core calls a relay only for the person's open screen.
- It reads the editor every 6 seconds while the screen is visible. That is 600 calls an hour, under the default limit of 1000 relay calls an hour. Raise `relayCallsPerHour` in `connections.json` if you want to read more often.
- A copy of a work keeps the link to the scene, so both copies count as linked. Keep only one of them open while the editor runs.
- The editor keeps the last 500 boxes the person removed until the screen has taken them in. A removal older than that is not seen; the screen then sends the record to the editor again as a new box.
- It is an example. The editor has no undo of its own, and the board is fixed at 1000 by 600.
