# External connections

> English translation of [the Korean original](../../ko/design/external-links.md). The Korean file is the source.

External connections let a text output made in an AIC work be sent to an outside tool (drawing, design, video, documents, record services) to make a representation. What the person then touches up in that tool is read back as reports, so the concept can be fixed. The company that makes the outside tool (the "vendor" below) puts no code inside AIC. It adds four tools to its own MCP server (`aic_describe`, `aic_send`, `aic_update`, `aic_observe`). On the AIC side, four parties take part. The person makes connections by editing the connection definition file or with the [Connect] button on a plugin screen, signs in, chooses the settings only a person chooses, and handles reports on the external connection default screen. The AI sends outputs, updates and observes them, and reads reports through MCP tools. A plugin declares a connection address in its manifest and starts connection and sign-in from its own screen. The vendor prepares the four tools and an authorization server.

This document describes the overall flow. Sign-in (OAuth), API keys and `secrets.json`, the vendor message table, and the security policy are in [Authentication and security of external connections](external-links-auth.md). The input and output schemas of the four tools a vendor implements are in the public document [link-tools.md](../plugins/link-tools.md). What a service company needs to prepare on its MCP server and authorization server is in the public guide https://aic.aiakiv.net/connect.md.

## 1. The general external connection plugin

1. External connections are handled by the `link` module inside the core process. It connects to the vendor's MCP server as a client of the official MCP TypeScript SDK. It does not run in the isolated runner, and vendor code does not run inside AIC.
2. Inside a work, an external connection appears as one "external connection instance". The instance's package is `aic.link` (now 0.2.0, data version 1), and its content holds the connection name and the settings the person chose (`chosen`). One work can have several instances of the same connection. The AI adds one by giving `add_instance` a connection name and a `title`.
3. The `link` module does not know the DB. The core passes it only the bundle to send and that instance's connection (definition and credentials). The module calls the tool, checks the response against the schema, and returns it. The core does the saving. Other instances' connections, other works' data, and concept records never reach the module.
4. AIC does not send on its own or poll on a schedule. It calls the vendor only when the AI asks. The vendor server does not contact AIC first either.
5. Reports do not change AIC's text or concept. The AI reads the reports, decides with the person, switches to the concept instance, and fixes it with ordinary operations.
6. There is no code for a specific service in the core. The first customer is the AiAkiv process log plugin (`aic.process-log`).

Why: if vendor code does not run inside AIC, outside services can be attached regardless of plugin isolation. If the core does the saving, outside calls do not get mixed into the storage operations of the history.

## 2. Connection definitions and connections.json

1. Connection definitions live only in the file `data/connections.json` on this computer. It can be changed with `--connections <file>` when starting the core. The core reads the file again on every call. If the file does not exist, there are no connections.
2. A connection name has the form `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, because it stays in the instance record and in the history.
3. The fields are as follows. If there is an unknown field, the whole file is rejected as unreadable.

   | Field | Standard input/output (`"transport": "stdio"`) | HTTP (`"transport": "http"`) |
   | --- | --- | --- |
   | How to connect | `command` (required), `args` (list of strings, empty list if left out), `cwd`, `env` (non-secret values) | `url` (http or https) |
   | Common optional fields | `title`, `messages` (relative path to the message table file), `paidCallsPerHour` (0 to 10000) | Same |
   | OAuth optional fields | None | `clientId` (ASCII without spaces, up to 256 characters), `scope` (ASCII words separated by single spaces, up to 1024 characters) |

   ```json
   {
     "md-folder": { "transport": "stdio", "command": "node", "args": ["D:/aic/tools/md-server/server.js"], "title": "md 폴더" },
     "aiakiv": { "transport": "http", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "messages/aiakiv.json" }
   }
   ```

4. Only the person makes connections. The AI, imported history and imported works cannot make connections. There is one exception. For an HTTP connection with an https address declared in a plugin manifest, the core adds it to the file when the person presses [Connect] in the host's confirmation window (section 10). A standard input/output connection is always made only by the person editing the file.
5. The AI and the screen see only the connection name, `title` and method (the connection list of `describe_document`). Addresses, commands and credentials are not shown.
6. **The connection fingerprint.** It is the sha256 hash of the connection definition (without the message table path and `paidCallsPerHour`) and the credentials (without what was obtained by OAuth) (`connectionBinding`). It is kept in descriptions, run records and representations. If the person changes the definition or the API key, the fingerprint changes, and representations made before that are neither observed nor updated (`INVALID_STATE`, reason `connection_changed`). If the definition is put back the way it was, they work again. Editing the message table, changing limits or getting a new token leaves the fingerprint as it is.
7. Calling with a connection name that has no definition gives `TARGET_NOT_FOUND`, reason `connection_undefined`.

Why: a standard input/output connection runs a command on this computer. If history or AI input could decide the command, just importing someone else's work could run a command. The fingerprint exists because the vendor's promise to recognize repeated requests holds only within one authenticated account. It keeps the same external id on a different server or account from being mistaken for the same representation.

## 3. HTTP and standard input/output connections

1. **HTTP connections.** They connect with MCP's HTTP transport. The part of the connection address after the question mark (such as `?project=project-b`) is not removed; it is called as is. One connection is kept open and reused per (storage, connection). This keeps one connection from carrying another storage's token. Authentication is by the headers in `secrets.json` (API key) or by OAuth.
2. **Standard input/output connections.** They launch the server process with `command` and `args`. There is one per connection name. If a process were launched per storage, the jobs the server remembers would be split. Authentication values are passed through the env in `secrets.json`. There is no OAuth.
3. The time limit for one call is 60 seconds.
4. Connection failures such as connection refused, name lookup failure or missing command are failures where nothing was sent (`not_sent`). Timeouts and disconnects before a response are cases where the result is unknown (`no_response`).
5. Only up to 4MB of one received response is read (details in [Authentication and security section 5](external-links-auth.md)).

## 4. Reading the description and read_link

1. `aic_describe` tells what the tool accepts and supports. AIC sends all protocol versions it knows, and the server picks one (now `aic-link/0.1`). Descriptions are stored in `link_descriptions` and given a number (such as `ld1`).
2. The core reads the description at four times: on the first send or observe when no description is saved, when the fingerprint of the saved description differs from the current connection, when the AI calls `read_link(refresh: true)` (only on the editing instance, without taking the cursor), and right after an `UNSUPPORTED_PROTOCOL` rejection. It also reads it when the person starts a connection from a plugin screen (section 10). It does not read it in `add_instance`, so that an instance can be added even if the connection cannot be reached right now.
3. `read_link` returns the saved description and its number, the list of representations, unfinished run records, the cost and the number of paid calls, the state of the message table, and the settings the person chooses. Any participant can read it.
4. **Support level.** A server with only `aic_describe` and `aic_send` can still be connected. In that case the representation is marked "send only", and AIC does not claim that round trips work.

## 5. Bundles and comparisons

1. **Bundle.** It is made from the output of a finished generation. The format is `aic-text/1`. `sections` holds, in the order of the output's mapping, the key (scene id), the scene name at the time it was made, and the text of that part. Missing scenes are not included. The bundle is saved as a blob, and the run record holds its digest.
2. **`bundleId` and `basis.id`.** They are meaningless numbers: `b-` and `g-` followed by 32 hex digits. They are hashes made from the connection fingerprint, the work id and the output id (the generation id for basis), so the same output on the same connection always has the same number, and on a different connection a different number. What tells runs apart is not `bundleId` but the vendor `requestId` (UUID), made new for each run. If the same text is sent in two styles, `bundleId` is the same and there are two representations.
3. **Source text.** The source text of the generation (including reference memos) is not included by default. The `material` field is added only when the AI, after talking with the person, gives `include_material: true`, because memos would go out to the vendor's server. Including it used to be the default, but this changed on 2026-11-17.
4. **`instructions` and `options`.** What changes from run to run goes outside the bundle, in the tool input. Run requests are written only in `instructions`. Reference memos in the material are not copied into the run request.
5. **Three comparisons.** Before an update, the AI looks separately at whether the concept changed after the output was made (`read_artifact`), whether the text applied to the representation differs from the text of the new output (`dry_run`, `read_reports`), and whether it changed outside since the last check (the observed version and reports).

6. The second comparison gives each key one of "same, changed, new, needs checking, not in the new output". Only the text of the part is compared, not the scene name. The applied base of a key is the latest run record where that key's result is `applied`. If there is an attempt with an unknown result or an unfinished run after the applied base, it is "needs checking".

## 6. Sending and updating

1. **Who.** Sending (`send_artifact`), updating (`update_representation`) and observing (`observe_representation`) are called only by an AI participant connected through MCP. If the person calls them, the result is `PERMISSION_DENIED`. The external connection instance must be the editing instance (otherwise `INVALID_STATE`, reason `not_editing_instance`), and the conversation must hold the cursor. `send_artifact` does not take an instance; it sends to the current editing instance.
2. **Call order.** The outside call sits between two storage operations.
   - Storage operation A: check the request, make and fix the bundle, and record the run record (`transmissions`) as `requested`. It also records the AI request id, a hash of the request arguments, the vendor `requestId`, and the digest of the whole request to send to the vendor.
   - Outside call: outside the transaction, call `aic_send` or `aic_update` with exactly the request fixed in A.
   - Storage operation B: record the state of the response, the representation's external id and link, the result version, the pieces and mapping, and the result for each key.
3. **Order of checks.** After the editing instance, version, output, format, bundle limits and the key rules for updates, it checks in order: settings the person chooses (`person_option`, `person_option_stale`, section 9), the paid call limit (`paid_call_limit`), and the description number (`cost_unconfirmed`, section 8). A rejection leaves no run record. The cost check comes last so that, after the person has confirmed a cost, the request is not rejected for some other reason.
4. **Run state.** It starts as `requested` and changes to the response's `status` (`accepted`, `running`, `done`, `partial`, `failed`, `conflict`). If the connection fails before sending, it is `failed` (`not_sent`). If there is no response after sending, or `TOOL_FAILURE`, it is `unknown`. If the response breaks the schema or rules, it is `unknown` (`invalid_response`). If the core stopped between A and B (found when the core starts, and on reads for a `requested` older than 120 seconds), it is `unknown` (`interrupted`). A finished state never changes again. Each change adds one line to `transmission_events`.
5. **One run in progress per representation.** An update from another request gets `INVALID_STATE`, reason `transmission_in_progress`.
6. **Same request id.** If the same AI request id comes again, no new record is made. A finished record returns the saved response as is; one in progress returns the current record. If the arguments differ, it is `REQUEST_ID_REUSED` (reason `request_id_reused`). To retry a `failed` run, use a new request id.
7. **Runs with an unknown result.** If the description has `idempotentRequests: true`, it is within 24 hours of the first attempt, and the connection fingerprint is the same, the fixed request is sent again with the same vendor `requestId`. Otherwise the AI is told to check by observing. Exactly-once execution is not promised. If even the external id of the first send is unknown, the AI attaches the representation the person found in the tool, using `transmission` and `externalId` of `observe_representation`.
8. **Updates.** If `apply` is left out, the "changed" and "new" keys are sent. "Needs checking" keys are included only when the AI states them after checking by observing. `remove` has no default. If there is no key to send, it is `INVALID_INPUT`, reason `nothing_to_update`. An update is made only when the fingerprint is the same as the connection that made the representation.
9. **External base version.** The AI passes the `expectedVersion` returned by `dry_run` and `read_reports` as is. If another request saved an outside change in the meantime, it is rejected with `INVALID_STATE`, reason `stale_external_version`. The core does not quietly raise the AI's value to the latest, because that would overwrite the person's edits that the AI has not read. If no version is known, it is `external_version_unknown`. If the vendor does not support conditional writes, the AI must write `unguarded: true` to update, and it is kept in the run record and on the screen as an "update without check".
10. **Call limits and late results.** If the vendor gives `RATE_LIMITED` and `retryAfter`, they go into the AI response as is. The core does not wait and resend on its own. A result that finishes late is attached to the original run record and does not change the current concept.

## 7. Observing, reading and handling reports

1. **Observing.** `observe_representation` gets the representation's current state, job progress and what the person touched up, and records them in one storage operation. It does not change outside state, so no earlier record is needed. It is done only when the fingerprint is the same as the connection that made the representation.
2. **A report comes in only once.** The same report is recognized by the representation and the vendor report id. If different content comes with the same id, the first one is kept as is, and the new original is added to a "different content with the same id" list and shown as a violation of the vendor rules.
3. **The base of a report.** The base run record is found by tracing back from the report's `basedOn` version. If that is not the run last applied to the representation, it is "based on an old sent version". If it reaches nothing, it is "base unknown". It is never attached to the latest send at will.
4. **`read_reports`.** For each representation it returns, in one block, the name and link, support level, last run record, applied state for each key, last observation, the `expectedVersion` to use for updates, the mapping table (including marks for deleted scenes), unhandled reports, and the number of handled reports. The range is one of representation, instance or scene. Reading is not switching, so it works from any instance.
5. **`settle_reports`.** The handling is one of `applied`, `deferred` (later) and `ignored` (not applied), and a reason is required. Handling is only appended, and the last line is the current handling. The person also records in the same place with [Applied] [Later] [Not applied] on the external connection default screen, and the next AI sees it with `read_reports`. If report ids are written in the `reports` field of `apply_operation`, they are kept as the cause of that revision.

Why: so that an AI in a new session learns about unhandled reports with a single `read_reports`, and does not apply reports already handled again.

## 8. Payment required notices and the paid call limit

1. **Declaring costs.** The vendor writes `free`, `paid` or `unknown` in `costs: { send, update? }` of `aic_describe`. If the field is missing, it is `unknown`. The cost at that time is kept in the first event of the run record and shown in the AI response and on the screen as "paid work". AIC does not take amounts and does not get involved in pricing.
2. **Confirmation before sending.** If `costs.send` for sending or `costs.update` for updating is `paid` or `unknown`, the AI confirms with the person and then passes the description number read with `read_link` as `description_id`. If the number is missing or differs from the current description, it ends with no run record as `INVALID_STATE`, reason `cost_unconfirmed`, and `details` has the current description number and cost. Free calls go without a number. If the fingerprint of the last saved description differs from the current connection, the cost is shown as "not yet checked" (`costs: null`, `costsUnchecked: true`) and the AI is told to read again. This is so an old server's cost is not shown as if it were current.
3. **Paid call limit.** Sends and updates whose cost is `paid` or `unknown` call the vendor at most 20 times per hour per connection fingerprint. This is changed with `paidCallsPerHour` in the connection definition, and 0 blocks all. Going over gives `RESOURCE_LIMIT` with no run record, reason `paid_call_limit`, and `details.paidCalls` has the count. The count is read from the run records of all works, so it stays the same after the core restarts. Resending the same request counts as one call. But if the limit is 0, resending a paid or unknown request with an unknown result also stops, and the AI is told to check by observing.
4. **What is shown.** `read_link` and the person's screen show "Calls AIC recognized as paid or unknown: N in the last hour (limit M), T in total" and "This is a count AIC computed from the conditions the vendor declared, not an actual charge".
5. **Payment required.** The vendor reports it with the error `PAYMENT_REQUIRED`, which promises "nothing was applied", and `payment: { reason, url? }` (`reason` is `payment_method_required`, `credits_exhausted` or `plan_unsupported`). The payment page address (https only) is not given to the AI. It is shown only as [Open payment page] on the external connection default screen. The AI gets only the core's text saying that payment is needed and the person must check it on the external connection screen. For rejections of calls without a run record (reading the description, observing), the core keeps the last notice per instance in the process and puts it on the screen.
6. The AI has no tools for payment, sign-up or opening addresses, and none will be added.

Why: to keep the AI from repeating calls that cost money without the person knowing, and to keep payment addresses from being recommended to the person through the AI.

## 9. Connection settings the person chooses

1. The vendor can attach `x-aic-chosenBy: "person"` to a field in the top-level `properties` of `options` in `aic_describe`, so that only the person chooses that field. In the first version, a choosable field has `type` `"string"`, its `enum` is a set of distinct choice keys (`^[A-Za-z0-9_-]{1,64}$`), and it is not in `required`. Names to show to the person go in `x-aic-labels`.
2. The chosen value is kept in `chosen: { "<field>": "<choice key>" }` in the content of the external connection instance. It is per work (instance) and is not part of the connection fingerprint. A change is kept in the history as the person's change and appears in the AI's `read_changes`.
3. It is changed with the list box on the external connection default screen, or with `chooseExternalOption` on a plugin screen (section 10). The host API is just `POST /api/documents/:doc/link-option`. Calling it with the AI key gives `PERMISSION_DENIED`, reason `person_only`. If the value is a choice key not in the current description, it is `INVALID_INPUT`, reason `person_option_unknown`. "Not chosen" is always allowed.
4. When sending, the core puts the chosen values into `options`. If the `options` from the AI contain that field, it is `INVALID_INPUT`, reason `person_option`. If a chosen value can no longer be chosen in the current description, it is not quietly dropped; the request is rejected with `INVALID_STATE`, reason `person_option_stale`. Fields not chosen are not sent.
5. A field that carries the mark but has the wrong shape is also rejected with `person_option` if the AI fills it in (it is neither chosen on the screen nor sent). The vendor attached the mark so that only the person chooses it.
6. The AI only reads them, with `read_link` and `personOptions` of `describe_document`.
7. One work can have two instances of the same connection, each with a different value (for example, a different project to save to). The AI switches to the instance it will send to, then sends (AiAkiv evt_ce150c61dbec4179b30de4f70e352e15, 2026-11-18).

Why: to keep the AI from moving settings such as the save location through prompt injection. AiAkiv uses this to let the person choose the project to save to. If nothing is chosen, it goes to the account's Main project.

## 10. Starting an external connection from a plugin screen

A plugin that needs an external connection lets the person finish connecting, signing in and choosing the person's settings on its own screen. When Process Log is added, AiAkiv sign-in and project choice need to be right there.

1. **manifest.** Put `connect` in an item of `requires.external[]` with `kind: "mcp"`.

   ```json
   { "name": "AiAkiv", "kind": "mcp", "account": "free", "install": false,
     "connect": { "connection": "aiakiv", "url": "https://mcp.aiakiv.com/aic", "title": "AiAkiv", "messages": "link/aiakiv-messages.json" } }
   ```

   `url` is https and up to 500 characters. To connect a tool that runs on this computer, `http://127.0.0.1` and `http://localhost` are accepted. Traffic inside this computer does not cross an outside network, and no public certificate can be issued for these addresses. Internet addresses must be https (rawdev 2026-12-05; before that this was written as "accepted for testing"). User info (`user@`), the part after `#`, spaces, control characters and backslashes are not accepted; the part after the question mark is accepted. `messages` is a `.json` inside the plugin folder. The check is done by `packages/manifest` (public name `aicommunicator-plugin-check`), and the core checks again before writing.
2. **Host calls.** A plugin screen makes four calls. `name` is `requires.external[].name`, and the screen code cannot pass an address or connection name. The core decides by reading again the package manifest of that screen instance.

   | Call | What it does |
   | --- | --- |
   | `connectExternal({ name })` | If there is no connection, shows the host confirmation window and on [Connect] adds it to `connections.json`. If the work has no active instance of that connection, adds one as the person's change, and reads the description. If sign-in is needed, opens the authorization window |
   | `externalState({ name })` | Reads the current state without calling outside: `connection`, `storage`, `defined`, `instance`, `approval` (`needed` or `none`), `signedIn`, `described`, `choices` |
   | `chooseExternalOption({ name, field })` | The host shows values and names in its own list window, and when the person chooses, changes it through `link-option` |
   | `disconnectExternal({ name })` | The host shows a sign-out confirmation window, then removes that connection's sign-in from the work's storage ([Authentication and security section 3](external-links-auth.md)) |

3. **Confirmation window.** The host draws it outside the iframe. It shows the plugin name and maker, the connection name, the address, the storage where the sign-in will be used, and "This lets the work's outputs be sent to this address". The plugin screen cannot draw or click this window. The list window is drawn by the host for the same reason.
4. **Writing the connection definition.** It is written only in the request where the person pressed [Connect] (`confirmed: true`). Other entries stay as they are; it writes to a temporary file and then swaps it in. The message table is first copied to `messages/<connection name>.json`. If a connection with the same name and same address exists, it uses that one without a window.
5. **Reasons for rejection.** There are `no_connect` (the manifest has no such `connect`), `connection_name_taken` (another connection with the same name, or a message table with different content), `connections_file_invalid`, `confirm_required`, `messages_unreadable`, `cancelled`, `instance_inactive`, `plugin_blocked`, and rejections from reading the description. The host answers overlapping calls with `external_busy` and choosing before connecting with `not_connected`.
6. **Permissions.** The four calls and the core path (`GET` and `POST /api/documents/:doc/external`, with body `action` either `connect` or `disconnect`) work only with a person participant's key. The AI key gets `PERMISSION_DENIED`, reason `person_only`. They are not in MCP. On a view screen only `externalState` works, and `capabilities().external` is `{ connect: false, disconnect: false }`. On the main screen it is `{ connect: true, disconnect: true }` even when the AI holds the cursor, because connecting and signing in are the person's tasks and have nothing to do with the cursor.
7. **Notifications.** When sign-in finishes or becomes needed, when the description has been read, and when a setting the person chooses has changed, the core sends a `link` notification, and the host sends `{ aic: 1, event: "external" }` to the plugin screen. The screen reads `externalState` again. When sign-in finishes, the core reads the description once more so that the choosable fields show right away.
8. **Left open.** For a connection that already exists, a `connectExternal` called without a click also adds an instance and reads the description. Whether to check the person's click at the browser level is not decided. That the host draws the list window, and "sign-in per connection, chosen settings per work", are Opus's proposals and are recorded as not yet confirmed by rawdev (032 section 44.1, items 3 and 4).

## 11. The external connection default screen

1. When an external connection instance is the editing instance, the host draws it instead of an iframe. It does not edit the concept and has no send or update buttons.
2. The header has the names of the connection and the tool, the protocol, the support level, the cost and the number of paid calls, a sign-in line ("This sign-in is used only in storage <name>") with [Open] or [Sign out], list boxes for the settings the person chooses, and payment notices.
3. For each representation it shows the state, the last check, the number of unhandled reports and an [Open] link. When expanded, it has the mapping table, reports and run records. The vendor's free text is shown only to the person, as "Text sent by the vendor (not shown to the AI)".
4. Outside links open in a new window (`noopener noreferrer`) only when they are http(s), and the destination host is written next to the button.
5. The screen reads with `GET /api/documents/:id/link/:instance` and sends report handling with `POST /api/documents/:id/reports/settle`. When an external connection record is added, a notification (SSE) of kind `link` is sent.
6. **Indicator while talking (rawdev 2026-12-05, not implemented yet).** While the core calls an outside tool through an external connection, the host screen shows which connection this computer is talking to, whatever screen the person is looking at. The person should know that this computer is exchanging something with an outside tool. The reason is the same as for the relay indicator ([relay.md](relay.md) section 6). For now a call only leaves a run record on this screen after it is sent. The look, the wording and which calls are shown are decided during implementation.

## 12. The vendor check tool

1. `aic check-link <connection name>` (inside the repository, `npm run check:link -- <connection name>`) connects to the server, goes through the items in [link-tools.md section 11](../plugins/link-tools.md) in order, and writes the result of each step. Without `--yes` it looks only at `tools/list`, `aic_describe` and the shape of the person's settings. With `--yes` it actually sends and updates a test bundle, so use a test account.
2. An OAuth connection connects with the token of the default storage that the core has already obtained, and the check tool does not get authorization itself. The person signs in first on the core's screen. Vendor text is printed to the terminal, with control characters and known secret values removed.

## 13. Where the code is

In `packages/core/src/link/`: `links.ts` (sending, updating, observing, reports, cost), `connections.ts` (connection definitions and credentials), `client.ts` (MCP connection), `bundle.ts` (bundles), `person.ts` (settings the person chooses), `external.ts` (starting from a plugin screen), `vendor-check.ts` and `check.ts` (check tool). The public schema is `packages/link-protocol`, and the screen is `packages/host-ui/src/host.js`.

## 14. Decision records

- [032 sections 4 to 7](../history/032_common_protocol_detail_design.md): the general external connection plugin, connection definitions, call order, records, bundles, reports.
- [032 sections 19 to 21](../history/032_common_protocol_detail_design.md): connection fingerprint, updates, default screen.
- [032 section 31](../history/032_common_protocol_detail_design.md): payment, cost, message table, check tool, OAuth, policy. [032 section 32](../history/032_common_protocol_detail_design.md): settings the person chooses.
- [032 section 44](../history/032_common_protocol_detail_design.md): starting from a plugin screen. [032 section 46](../history/032_common_protocol_detail_design.md): sign-in per storage.
- [999 section 4.2](../history/999_decisions.md), [link-tools.md](../plugins/link-tools.md), [Draft of the common plugin protocol](../plugins/common-protocol-draft.md), [Design of the AiAkiv process log](../plugins/aiakiv-process-log.md).

## 15. Structure of plugins that use outside tools

rawdev organized this on 2026-12-02, using Figma and Unity as examples. It records that a plugin that uses an outside tool can be made without opening plugins to the outside, and what must be made separately in that case.

1. **What the core calls outside.** The core's `link` module is an MCP client, so it cannot call ordinary web APIs (for example the Figma REST API). The only tools it calls are the four: `aic_describe`, `aic_send`, `aic_update`, `aic_observe`. It calls them only through connections the person made (section 2 item 4), only when the AI asks (section 1 item 4), and it sends only that instance's outputs. This is the only door to the outside, and it is in the core, not in a plugin. So it does not conflict with plugin isolation ([plugin-system.md](plugin-system.md) sections 4 and 6.1). What process-log sends to AiAkiv also goes through this door.
2. **Two things are made.** A plugin that uses an outside tool is split into (a) an AIC plugin that runs inside isolation (the screen and logic, `requires.external` in the manifest) and (b) an MCP server that connects that tool and AIC ("wrapper" below). The wrapper is a separate program that is not in the plugin bundle. It has the four tools, puts the outputs it receives into the outside tool, and returns what the person fixed as reports. The specification is in [link-tools.md](../plugins/link-tools.md) and the public guide https://aic.aiakiv.net/connect.md. If the company that makes the outside tool adds the four tools to its own MCP server, that server is the wrapper.
3. **Internet services (for example Figma).** If the wrapper is hosted on https, the person connects it with `connect` in the manifest and [Connect] on the screen, and the core does the sign-in with OAuth (section 10). If the wrapper runs on the person's computer, item 4 applies. What the wrapper can write into Figma depends on the API Figma opens. Whether making screen elements needs a Figma-side plugin running inside the Figma app has not been checked; check it first when building.
4. **Programs on this computer (for example Unity).** The wrapper runs on the person's computer, and there are two ways to connect it. If the wrapper listens over HTTP on an address of this computer (`http://127.0.0.1`), the person connects it with `connect` in the manifest and [Connect] on the screen (section 10 item 1). The person starts the wrapper; AIC does not run it. A key, if there is one, goes in `headers` of `secrets.json`. A standard input/output connection runs a command, so it cannot be made with a plugin's [Connect]; the person writes the command and the project path in `connections.json` (section 2 item 4), and the key goes in `env` of `secrets.json`. A plugin cannot name a command so that a malicious plugin author cannot make the person's computer run a program the person did not want (rawdev 2026-12-05). There are two ways to put things in. Putting in files: the wrapper writes output files (things like WAV, PNG, dialogue JSON) under `Assets` of the Unity project and Unity loads them by itself, and observing reads those files again and returns them as reports. Nothing needs to be installed on the Unity side, so this is the lightest. Editor operations: placing objects in a scene or changing settings. This also needs a C# editor extension inside the Unity project that talks to the wrapper. Whether Unity offers an official way for an outside program to do editor operations has not been checked.
5. **Using it without a connection.** If the MCP server of that tool is already attached to the AI the person uses, the AI can read outputs from AIC (`read_concept`, `save_output`) or receive them and put them into that tool directly. No connection on the AIC side is needed. But reading what the person fixed outside as reports and fixing the concept (section 7) exists only in external connections.
6. **Reading and showing outside data (for example checking DB contents).** For now, the AI reads it with its own tools and puts it into a record through operations. The plugin only shows it, and the result stays in the record, so the condition of the same result for the same input (plugin-system.md section 4) is also kept. The case where the person reads directly on the screen and the result must not pass through the AI was decided to use the relay ([relay.md](relay.md), stage 1 implemented).
7. **Notice.** That plugins cannot reach the outside is on purpose and there is no plan to open it, and that the risk of a modified AIC with isolation removed is carried by the person who uses it, are announced in step 4 item 9 of the registry site's `/create.md` and in `/about` (aic-registry 3995c27, [registry.md](registry.md) section 10).
