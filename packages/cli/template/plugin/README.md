# List

This plugin was made from the AIC plugin starter template. It has a list screen where you add, rename, delete and reorder named lines. There is no build step. Edit the files and install them right away.

## Files

- `manifest.json`: the id, version, title, introduction (about), examples, and where it runs (requires).
- `logic.js`: the shape of the records and the operations. The core calls it in the isolated runner.
- `ui/index.html`: the screen the person sees. It talks to the host screen only through postMessage.
- `docs/manual.md`: the detailed manual. The person opens it with [Manual] in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`. The `manual` field of the manifest points to this file.
- `LICENSE`: the MIT License. Put the year and your name in its copyright line. To use another license, change this file and the license field of the manifest together.

## Supported features

Agree on this list with the person before you change the code, and keep it up to date (section 1.2 of `aic plugin guide`). Mark each feature yes, no or later. If the content lives in an outside tool, write what the tool does for each one.

- Records the AI reads and changes: yes
- The AI shows a place (show): no
- Focus from an output: yes
- Sending a selection: no
- Data between screens (exportData, importData): no
- Outputs: no
- Playback, one HTML file: no
- Files of the work: no
- Outside data (relay, external connection): no
- An MCP server for the AI in its chat app (requires.external[].ai): no. If yes, name the chat apps you tested it with
- Undo keys inside the screen: no

## Order of work

1. Write the title, about and examples in `manifest.json` to fit what this plugin does.
2. In `logic.js`, change the shape of the records, the operations (OPERATIONS), and the aiGuide and operations of describe.
3. In `ui/index.html`, draw those records and make the buttons the person presses send operations.
4. In `docs/manual.md`, write what the screen can do, the operations the person and the AI use, and where people often get stuck. Export a work you really used with `aic export-sample <work id> --out samples/<name>.json` and list it as a sample in the `samples` field of the manifest.
5. Check with `aic plugin pack <this folder>`. It also loads the logic and checks that describe answers.
6. Install on this computer with `aic plugin install <this folder>` and restart the core. Repeat steps 5 and 6 after every change.
7. To publish to the site, raise the version in the manifest and VERSION in `logic.js` together, then run `aic plugin publish <this folder>`.

If you change the shape of the records, raise dataVersion in the manifest. After that, works made before the change no longer open with this plugin.

Write every text in this plugin in English: the introduction, the manual, the sample titles, the AI guide and the text on the screen.

Read how to make a plugin and the rules to keep with `aic plugin guide`.
