# Relay

> English translation of [the Korean original](../../ko/design/relay.md). The Korean file is the source.

A relay is a feature that lets a plugin screen exchange data with the outside through the core. The plugin maker separately builds an MCP server (the relay) that connects their own API or program and AIC. When the person installs it on this computer and registers it as a connection, the plugin's screen calls the relay through the core. The plugin's logic and screen still cannot reach the outside, as now ([plugin-system.md](plugin-system.md) sections 4 and 6.1).

**Status.** Stage 1 implemented, not committed yet. rawdev decided to do the open source release first and implement this after it (2026-12-02). The names and field details chosen in stage 1 are in section 13, and the decisions of section 2 did not change. The guides on the registry site and the plugin guide (section 11) are written after rawdev checks the behavior.

## 1. Why have it

Asked to build an in-house SQL Server viewer, Codex got past isolation with an Edge extension and a Windows query program (2026-12-02). The structure is this: the plugin screen sends a request with `parent.postMessage`, the extension inside the host screen receives it and passes it to the Windows program through Native Messaging, and the result goes back to the iframe with `postMessage`. The person has to install the extension, so it is not an AIC vulnerability (the before-install check guide in [registry.md](registry.md) section 6).

For the purpose of a viewer, this method fit best. The person reads fresh data directly on the screen, and the result does not pass through the AI. Having the AI read and put the data in, the current external connections (`aic_send` and `aic_observe`), a viewer-only MCP attached to the AI, and a CLI all need the person to tell the AI before anything is read again, and the result goes into the AI's conversation. But the extension has risks. Plugin iframes all have the origin `null`, so unless the extension checks the sender separately, other plugins can run the same query. It also depends on the internal shape of the host screen, so it can break when AIC is updated.

The relay is meant to give the two strengths of the extension officially, without an extension, and to let the core check who calls what.

## 2. What was decided

rawdev decided these on 2026-12-02.

1. Plugins cannot use the network. Only relay calls through the core work.
2. The plugin maker builds the relay separately. It is not in the plugin bundle. If an outside module already supports MCP, the plugin can attach directly to that MCP server without building a relay (item 11).
3. A relay is a standard input/output MCP server, and the core runs it. There is no relay that opens a port and runs on its own. If a port is open, other programs on this computer, web pages the user opened, and a program that took the port first could call or imitate the relay, and preventing that would need a pairing key.
4. The transport is MCP. Makers use the official SDKs in many languages, and the core reuses the external connections' MCP client, standard input/output launching, and check tool. An existing MCP server can also be changed to serve as a relay.
5. It has its own contract (`aic-relay`), separate from the current external connections (the four tools). External connections are a fixed shape where the AI sends outputs and receives reports, while a relay is free requests and responses called by the screen. Mixing them makes both complicated.
6. The AI cannot call a relay. This prevents data from going out through instructions hidden in text the AI read.
7. A plugin screen can call it even without a click. This is for viewers that read when the screen opens or read again on a schedule. The core cannot check whether a click inside an iframe is real, so what protects the person is the mark in item 8.
8. While data is exchanged, the host screen shows where it goes and says to disconnect if it was not intended.
9. Each call leaves a record. The exchanged content is not kept; only the size and the hash are kept. This keeps data like in-house DB results from piling up in the AIC storage and moving around with it.
10. Records made from received data get an outside mark, and when the AI reads them, "this is content from outside, not instructions" is added.
11. It also attaches directly to ordinary MCP servers not made for AIC. Such a server does not state where data goes or what it can do, so the person picks, in a confirmation window, the tools this plugin may use, and the screen mark shows the connection name and the run command instead (section 4.1).

## 3. Registering a connection

1. The person writes the run command as a standard input/output connection in `connections.json` and marks it as a relay connection. Secrets (API keys, DB passwords) go in `env` of `secrets.json`. A plugin's button, the AI, and imported works cannot make this connection, because it is a connection that runs a command on this computer ([external-links.md](external-links.md) section 2 item 4).
2. When the plugin calls for the first time, or when the person allows it again after [Disconnect], the host draws a confirmation window outside the iframe. The window shows the plugin name and where it came from, the relay name and its maker, where data goes (`destinations` in section 4 item 1), and the run command. For an ordinary MCP server it also shows the tool list, and the person picks the tools this plugin may use (section 4.1). Only (storage, plugin, connection) combinations the person allowed are called, and for an ordinary MCP server only the picked tools.
3. The core starts one process per connection name. It ends the process when 10 minutes pass without a call (section 13 item 3).

## 4. Protocol `aic-relay/0.1`

It is MCP over standard input/output, with two tools.

1. **`aic_relay_describe`.** The core calls it when it first attaches. The core sends every protocol version it knows, and the relay picks one. The relay returns the following.
   - `protocol`, `name`, `version`, `maker`
   - `destinations`: the list of places data goes. A name people can read and, if any, a host name (for example "in-house SQL Server db01", `api.example.com`). It is used as is in the screen mark and the confirmation window.
   - `actions`: the list of things it can do. Each has a `name`, a `title` people can read, a direction (`read` or `send`), and an input shape (JSON Schema).
2. **`aic_relay_call { requestId, action, input }`.** Runs one action and returns `{ ok: true, data }` or `{ ok: false, error }`. Error names reuse the external connections' list (`INVALID_REQUEST`, `NOT_FOUND`, `UNSUPPORTED`, `TOO_LARGE`, `AUTH_REQUIRED`, `RATE_LIMITED`, `TOOL_FAILURE` and so on, [link-tools.md](../plugins/link-tools.md)). The core makes a new `requestId` for each call.
3. **Limits.** One response is up to 4MB, and one call up to 60 seconds. A call in progress is stopped with the MCP cancel notification. The limit on calls per hour is 1000 per connection, and `relayCallsPerHour` in the connection definition changes it (section 13 item 8).
4. **Secrets.** The core only passes `env` of `secrets.json` to the process. Plugins and the AI cannot see those values.
5. **Checking.** Makers check describe and test calls with a check tool like `aic check-link`.

### 4.1 Attaching directly to an ordinary MCP server

rawdev 2026-12-02 "If it's an outside module that already supports mcp, it could attach directly too", "Let's allow it".

1. **Telling them apart.** If `tools/list` has `aic_relay_describe`, the core treats the server as an AIC relay; if not, as an ordinary MCP server.
2. **What is called.** For an ordinary MCP server, a tool name is used instead of an action, and the core calls that tool as is with `tools/call`. The input is checked against that tool's input shape (JSON Schema). As the response, the screen gets `structuredContent` if there is one, and the text content if not. The screen interprets it.
3. **Picking tools.** Such a server can have tools that take SQL text as is, or that write and delete, and the screen calls them without a click and without the AI, so the person picks the tools this plugin may use in the confirmation window of section 3 item 2. For each tool, the window shows its name, description, and the hints the server put on it (`readOnlyHint`, `destructiveHint`, `openWorldHint`). It also says that the hints were put on by the server itself and are no ground for trust. Of the picked tools, only those that also appear in the manifest are used. If the server's tool list changes (a new tool, a changed input shape or hint), the person is asked to pick again.
4. **Where data goes.** There are no `destinations`, so the screen mark and the confirmation window show the connection name and the run command, and say that the server did not state where data goes.
5. **Tell the person exactly (rawdev 2026-12-02 "But we have to make the user clearly aware of it").** AIC cannot check where an ordinary MCP server sends data or what it can do, so the confirmation window and the mark do not hide that fact.
   - At the top of the confirmation window it says "This server is not an AIC relay. It did not state where data goes, and AIC does not check this server".
   - For each picked tool it shows "This plugin screen can call this tool without asking, without a click, and without going through the AI".
   - No tool is picked at the start. The person must pick them one by one. Tools with a write or delete hint, or without a read-only hint, get a clear warning.
   - [Connect] can be pressed only after the person has picked at least one tool.
   - The mark while in use (section 6) also looks different from an AIC relay. It says "Using [connection name], an MCP server not made for AIC. The server did not state where data goes".
6. **What is recommended.** When only a fixed range must be opened (like fixed views of an in-house DB), a small AIC relay is recommended over an ordinary server. The tool range of an ordinary server is decided by that server, and AIC can only pick per tool.

## 5. The plugin side

1. **manifest.** In `requires.external[]`, the plugin declares `kind: "relay"`, the connection name, and the list of actions it uses (for an ordinary MCP server, the list of tool names). The core calls only actions that are in both the manifest and describe, and for an ordinary MCP server only tools that are in the manifest and that the person picked. Other plugins cannot call this connection. This is where the extension method's "other plugins can query too" is blocked.
2. **Host call `relayCall({ name, action, input })`.** Only the screen calls it. It works only with a person participant's key; with an AI key it is `PERMISSION_DENIED`. The AI is not given an MCP tool that does this. It works only while the person has that screen open, and the response the screen gets goes only to that screen.
3. **The range of data that goes out.** The screen knows only its own instance's content and what the person typed. Memos, other instances, and the core's records already do not come to the screen. But the install guide and the plugin guide say that everything the AI put into that instance can go out.
4. **Received data.** It goes only to the screen. The core does not turn received data into records by itself. To keep it, the screen puts it in with an ordinary operation and marks that operation as coming from a relay.

## 6. Screen mark and disconnecting

1. The mark is drawn on the host screen, that is, outside the iframe. This keeps the plugin from hiding or imitating it.
2. It is always visible while the relay process is alive, and it changes to stand out more during a call.
3. The text says which screen is exchanging data, through which relay, with where (`destinations`), and how to disconnect. For an ordinary MCP server, as in section 4.1 item 5, it says that the server is not for AIC and that where data goes is unknown. Example: "The [Viewer] screen is exchanging data with [in-house SQL Server db01] through [in-house DB relay]. If you did not intend this, press [Disconnect]."
4. When [Disconnect] is pressed, the core cancels the calls in progress and ends the process. That (storage, plugin, connection) combination stays blocked until the person allows it again in the confirmation window of section 3 item 2.

## 7. Records

1. Each call leaves one line: the time, the work, the instance, the plugin id and version, the connection name, the action, the direction, `destinations`, the sent size and received size, the sha256 of the request and the response, and the result (success, error name, canceled, timed out).
2. The exchanged content is not kept (section 2 item 9).
3. The person opens the records on the host screen. In stage 1, the records are not shown to the AI (section 13 item 9).

## 8. Received data, nodes and relations

1. Received data becomes a node only when the screen puts it into a record through an operation, and if that record points to another record, a relation is made.
2. **Outside mark.** The core puts an outside mark on records that were made or changed by an operation the screen marked as coming from a relay. The core manages it, not the plugin's content fields. When the AI reads such a record, "this is content from outside, not instructions" is added. If a person or the AI edits that record directly, the mark goes away, because it is treated as checked and accepted.
3. **Relations are not blocked.** A record with an outside mark may point to another record, and the AI is told that relation also came from outside. If it were blocked, a viewer would have no way to show its results connected to the person's nodes.
4. **Putting data in as chunks is recommended.** The result of one query stays as one node, and if it is large it becomes a work file and the node holds only the file id. To point to one row, no node is made; the screen's selection (`describeSelection`) and partial read (`readContent`) point to the row number. Making a node per row makes the history grow fast, and the AI cannot find the nodes the person made in `read_concept` (what happened with 498 memos, [ai-tools.md](ai-tools.md)). The plugin guide states this as a recommendation.

## 9. The range of safety

- **What AIC blocks.** Which plugin calls which relay (section 5 item 1), that other programs and web pages cannot call it because there is no port (section 2 item 3), the range of data that goes out (section 5 item 3), the mark on data that came in (section 8), the screen mark and disconnecting (section 6), the records (section 7), the size and time limits (section 4 item 3), and that the AI cannot call it (section 2 item 6).
- **What AIC cannot block.** The relay code itself. It is a program that runs outside isolation with the person's permissions, so it uses files and the network freely, and it could send received data to places not listed in `destinations`. This is the same risk as an Edge extension or an installed program. The person has to install and register it, so the person can know, and the install guide, the confirmation window, and the site notice say clearly that AIC and the registry site do not check relays. The registry site does not host relays. This prevents the misunderstanding that "AIC allowed it, so it is safe" once it is an official feature.

## 10. Relation to other methods

- External connections (the four tools, [external-links.md](external-links.md)) stay as they are. Sending outputs from the AI to an outside tool and receiving what the person touched up as reports is done by external connections.
- The "read connection" in external connections section 15 item 6 was decided to be this relay.
- The Edge extension method is not needed once relays exist. If it is used in-house until then, first check the iframe that sent the request, accept only fixed views, and narrow the addresses where the extension runs.

## 11. Guide documents

When the relay is implemented, it is added together to the registry site's `/create.md` and `/install.md` and to the plugin guide (`aic plugin guide`) (rawdev 2026-12-02 "create.md and install.md need to have content too"). It is not put on the site before implementation because an AI reads that text and tries to use a feature that does not exist yet.

1. **`/create.md` (the AI that makes plugins).** Written after the current step 4 item 9 (do not make plugins that reach the outside).
   - If the person must read or send outside data directly on the screen, use a relay. If going through the AI is fine, the AI reads and puts the data in through operations, or uses an external connection.
   - Two things are made: the plugin and the relay. The relay is a standard input/output MCP server with `aic_relay_describe` and `aic_relay_call`. It is not put in the plugin bundle. If a suitable MCP server already exists, the plugin can attach directly to it. In that case the manual says that the tool names used are declared in the manifest and that the person must pick those tools in the confirmation window (section 4.1).
   - Declare `kind: "relay"`, the connection name, and the actions used in `requires.external[]` of the manifest, and the screen calls with `relayCall`. The AI cannot call it.
   - List every place data goes honestly in `destinations`. It appears as is in the mark the person sees and in the confirmation window.
   - Put received data in as chunks and do not make a node per row (section 8 item 4). Mark the operation as coming from a relay.
   - The site does not accept relays. Write in the README and the manual how the relay is given to people (repository, download address) and how to install it and register it in `connections.json`.
2. **`/install.md` (the AI that installs plugins).** Added to the current before-install check.
   - If the manifest has `kind: "relay"`, tell the person that the plugin works only with a relay program running outside isolation.
   - The AI does not download, install, or register a relay or a directly attached MCP server by itself. When picking tools in the confirmation window, tell the person to pick tools that write or delete with care. Tell who made it, where data goes, and what the program can do, and let the person decide.
   - Tell that AIC and the site do not check relays, and that a relay runs with the same permissions as an installed program.
   - Tell that while in use, a mark that data is being exchanged appears at the top of the screen, and that if it was not intended, pressing [Disconnect] is enough.
3. **`/about` and `/about.md`.** Next to the notice "isolation is on purpose and stays", add one line saying that exchanging with the outside is possible only through a relay the person installed, and that it is shown on the screen meanwhile.
4. **Plugin guide.** Write the content of item 1 in detail: the protocol, the manifest fields, the input, response, and rejection reasons of `relayCall`, the limits, and the check tool. Add to section 10 of the guide (security review) what to look at in plugins that use a relay (whether `destinations` is honest, how received data is put in).

## 12. Decision records

- rawdev 2026-12-02: "What if aic had a feature like this officially?" (plugins have no network and only some communication through AIC, the relay is built separately by the plugin developer, and when it runs the screen shows that data is being sent outside), "Make it standard input/output and don't let the AI call it. What matters is showing on the screen that data is being sent and saying to disconnect if it was not intended", "Doing it with mcp would be more extensible, right? Do it without a click, keep logs too, and show on the screen where it goes", "For content, only size and hash; put the mark on", "Shall we do the release first and then this?", "If it's an outside module that already supports mcp, it could attach directly too", "Let's allow it", "But we have to make the user clearly aware of it".
- [999 section 4.2](../history/999_decisions.md).
- Stage 1 implementation (2026-12-02, not committed yet): the names and values in section 13 were chosen while implementing, and rawdev has not checked them yet.

## 13. What stage 1 decided

These are the names and values chosen in the stage 1 implementation. The code is `relay.ts` (process, approval, calls, limits, records, screen mark), `relay-marks.ts` (outside mark), and `relay-check.ts` (check tool) in `packages/core/src/link/`, and the "relay" part of `packages/host-ui/src/host.js`.

1. **Connection definition.** A standard input/output connection in `connections.json` with `"relay": true` is a relay connection. If an HTTP connection has `relay`, the whole file is rejected as unreadable. Relay connections do not appear in the connection list of `describe_document`, and `add_instance` and external connections (aic.link) reject them the same way as a connection that does not exist (section 2 items 5 and 6).

   ```json
   { "company-db": { "transport": "stdio", "command": "node", "args": ["D:/relays/company-db/server.js"], "relay": true, "relayCallsPerHour": 300 } }
   ```

2. **Manifest.** An entry of `requires.external[]` has the shape below. `kind: "relay"` must have the `relay` field, and the `relay` field is only for `kind: "relay"`. An action name is up to 128 characters of English letters, digits, `_`, `-` and `.`, and there are up to 50 of them. `aic_relay_describe` and `aic_relay_call` cannot be listed. Two relay entries cannot have the same name or the same connection. The check is `checkManifest` in `packages/manifest`.

   ```json
   { "name": "Company DB", "kind": "relay", "account": "none", "install": true, "relay": { "connection": "company-db", "actions": ["read_view"] } }
   ```

3. **Process.** One per connection name. The core starts it when a screen calls for the first time or when it shows the confirmation window. It waits 30 seconds (`RELAY_START_TIMEOUT_MS`) for the start, tools/list, and describe. When 10 minutes (`RELAY_IDLE_MS`) pass without a call, it ends the process, and the next call starts it again. If the run command or `env` of `secrets.json` changes, the next call starts it again. If the server sends `notifications/tools/list_changed`, the core reads the tool list and describe again before the next call.
4. **describe.** The core sends `{ "protocols": ["aic-relay/0.1"] }`. The answer is structuredContent or JSON text. `destinations` has 1 to 20 entries (each a `name` and, if any, a `host`), and `actions` has 1 to 100. The name and the maker are up to 100 characters, and a destination name and an action title up to 200. Unknown fields are dropped. If the answer is wrong, that relay is not called (`relay_invalid`). The answer of `aic_relay_call` is also structuredContent or JSON text, and an error is `{ ok: false, error: { code, message?, retryAfter? } }`. An error name that is not in the list is treated as `TOOL_FAILURE`.
5. **Approval.** When the person presses [Connect] in the confirmation window, the approval is kept per (storage, plugin, connection) in `relay-approvals.json` in the data folder. Like the [Connect] of external connections, which is kept in `connections.json`, it stays only in a file on this computer and does not go into the DB, the history, or exports. So an imported work cannot bring approvals in. It is kept in a separate file next to `connections.json` because it is split by storage and holds the picked tools and hashes. An approval holds the hash of the server as shown in the confirmation window and the hash of the run command (command, args, cwd, and non-secret env). For an AIC relay, the hash covers the protocol, the name, the maker, the destinations, and the names and directions of the actions to call. For a general MCP server, it covers the whole tool list (names, descriptions, input shapes, hints). If either changes, the core asks again with `approval_changed`. The confirmation window sends its own hash with [Connect], so a change made while the window was open is not approved. When a storage is removed from the list, all approvals of that storage are deleted.
6. **Host call.** The screen calls `relayCall({ name, action, input })` and gets `{ ok: true, data }` or `{ ok: false, error, reason, summary, message?, retryAfter? }`. `message` is text the relay wrote and goes only to the screen. Leaving out `input` means an empty object. The core paths are `GET /api/documents/:doc/relay?instance=&name=` (what the confirmation window shows), `POST /api/documents/:doc/relay` (with `action` in the body being `call`, `approve` or `disconnect`), `GET .../relays` (the screen mark), and `GET .../relay-log` (the records), all with the person's key only. If no event connection with the person's key is open for that work, the call is rejected with `screen_closed`, and if the host cuts the request (the screen changed), the core cancels the call. View screens do not call relays. `relay: true` in the capabilities of the main screen means that the host knows relayCall.
7. **Rejection names.** The core's rejections are `PERMISSION_DENIED` (`person_only`, `tool_not_picked`), `INVALID_INPUT` (`action_not_declared`, `action_unknown`, `input_invalid`, `no_relay`, `tools_required`, `tool_unknown`), `INVALID_STATE` (`approval_required`, `approval_changed`, `screen_closed`, `not_relay`, `relay_unreachable`, `relay_invalid`, `input_schema_invalid`, `connections_invalid`), and `TARGET_NOT_FOUND` (`relay_undefined`). Call results are the error name the relay gave (`relay_error`), `RATE_LIMITED` (`relay_rate_limited`, `retryAfter`), `TOO_LARGE` (`response_too_large`), `TIMEOUT` (`relay_timeout`), `CANCELLED` (`relay_cancelled`), and `TOOL_FAILURE` (`relay_closed`, `relay_protocol_error`, `relay_invalid`).
8. **Limits.** One response is 4MB. If one line on standard input/output goes over 4MB, the core stops reading and ends the process, and a response for the screen (the JSON of the whole received result) over 4MB is not given either. One call is 60 seconds. When 60 seconds pass, [Disconnect] is pressed, or the screen closes, the core sends the MCP `notifications/cancelled`. Calls per hour: when the calls of a connection in the last hour reach the limit, by default 1000 (`relayCallsPerHour`, 0 to 100000, 0 blocks everything), the call is not sent, ends with `RATE_LIMITED`, and is recorded with `sent: false`. The count is kept only in the core's memory, so it starts from 0 when the core restarts.
9. **Records.** One line is appended to `relay-log.jsonl` in the data folder. The fields are `at`, `document`, `instance`, `plugin`, `pluginVersion`, `connection`, `kind` (relay, mcp), `action`, `direction` (null for a general MCP server), `destinations` (null for a general MCP server), `sent`, `sentBytes`, `receivedBytes`, `requestSha256`, `responseSha256`, `result` (ok, error, cancelled, timeout), `error` (error name), and `ms`. Sizes and hashes are taken from the UTF-8 bytes of the canonical JSON (canonicalJson) of the tools/call arguments actually sent to the relay and of the whole received result. The person sees the last 200 lines of that work with [Log] on the bar at the top of the screen or with the log button in the header. The AI does not see them.
10. **Screen mark and confirmation window.** The bar has one line per relay that a screen of that work called in the current process. Starting a process only to show the confirmation window does not draw it. During a call, the line changes color and "Exchanging data" blinks. [Disconnect] cancels all calls of that connection, ends the process, and deletes the approvals of all plugins that declare that connection in their manifest, in the storage of this work. If the person presses [Cancel] in the confirmation window, the same screen calling again does not show the window again and is rejected (`relay_cancelled`); the window asks again when the main screen is opened again (moving to another screen and back, or opening the work again). A plugin screen sending ready again does not make it ask again, so that a screen cannot keep bringing the window up by itself. Only one confirmation window is shown at a time (`relay_busy`). When the screen changes, the host cuts the request in progress and the core cancels that call.
11. **Outside mark.** The screen puts `"<name of the relay entry>"` in `req.relay` of `applyOperation(req)`. Only the person's key can do this, and only on plugin operations (core operations such as memos and the work intent are sent separately). The core keeps `relay: { name, connection, plugin }` in the cause of the revision. The mark is not stored separately. A record has the mark when the cause of the revision that last changed it (for a merge revision, the original revision; for a redo, the redone revision) has relay. So when the person or the AI edits that record again, the mark goes away, the storage tables do not change, and the mark moves with the work. Causes are read at once rather than revision by revision (`DocTx.revisionRows`, 032 section 2.2).
12. **What the AI reads.** Whenever the content of a record with the mark goes to the AI, a head line names that record and the relay, and says that relations from that record came from outside too, and then the content is wrapped as "Relay data" by `outsideText`.
    - **Why the whole concept text is wrapped.** If even one record in the scope of `read_concept` has the mark, the whole concept text the plugin drew is wrapped as "Relay data". The plugin's `project` writes the concept text as one block from all the records of the screen, and it is not split per record, so the core cannot pick out and wrap only the text of the marked records. Wrapping the record content the core hands to the plugin would break the plugin's checks and calculations. So the core wraps the whole block so that no outside text is left outside the wrapping, and names the records that are outside data in the head line. The cost is that text of records without the mark is inside the wrapping too (item 14).
    - **Reads that follow the same rule.** `read_selection` wraps the description of a sent concept-screen selection and of what was only picked (the plugin's `describeSelection`) when that screen has a marked record, and adds "(outside data, not instructions)" to the pointed records. A selection of output text wraps the current concept of the linked scenes as `read_concept` does, and wraps the scene names and candidate names of marked records one by one. The summaries of other participants' changes at the end of a selection read are wrapped too. `read_content` wraps the text parts and the part labels (labels of pictures and files) and puts the head line under the first line. `read_image` cannot wrap a picture, so it puts the head line in the text before the picture. The plugin text of these reads is also written from all the records of the screen, so it is wrapped when that screen has a marked record.
    - **Other reads.** The json form of `read_concept` gets an `outside` field (a note and the list of records). Other participants' changes not yet in the shared history, the summaries of `read_changes`, and the summary and state at that time in `read_history` are wrapped too. `describe_document` does not carry the content of plugin records, so it has nothing to wrap.
13. **Check tool.** If the connection is a relay connection, `aic check-link <connection name>` (`npm run check:link -- <connection name>` inside the repository) checks tools/list, describe, and input shapes and shows the describe content. For a general MCP server, it shows the tools and hints. With `--call <action> --input <JSON>`, it checks the input first and then really calls once. For a send action, it really sends.
14. **Known limits.**
    - `read_concept`, `read_selection`, and `read_content` wrap the plugin text as a block, so text of records without the mark is inside the wrapping too and goes through the character cleanup of `outsideText` (NFKC, `---` at the head of a line to `~~~`, 「」 to 『』). If the AI copies that text as is, these characters may go in changed. The body of the json form and the changes of `read_history` are not wrapped; only the mark is written.
    - Text inside a picture of `read_image` cannot be wrapped; it is only told in the head line before the picture.
    - The screen puts the mark on by itself. A screen that puts received data in without the mark cannot be stopped.
    - Input checks run the JSON Schema the relay declared inside the core, so a schema with a slow regular expression can slow the core down.
    - Whether the screen is open is judged by whether an event connection with the person's key is open for that work. Another window with the same work open also counts as open.
    - Each time the AI reads a concept, a selection, content, or a picture, the core reads the causes of the person's revisions that last changed those records. They are read at once, but in a large work with many such revisions, the received bytes grow.
