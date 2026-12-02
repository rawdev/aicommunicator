# The four AIC link tools (aic-link/0.1): public document draft

> English translation of [the Korean original](../../ko/plugins/link-tools.md). The Korean file is the source.

- Written: 2026-11-08
- Author: Claude (Opus 5.5)
- Readers: outside tool vendors who want to add AIC support to their own MCP server, and rawdev, who builds the first example server.
- Based on: the "review changes" section and section 6 of the [common plugin protocol draft](common-protocol-draft.md). The detailed design on the AIC side is in [032](../history/032_common_protocol_detail_design.md).
- Status: experimental version. AIC promises a stable version after its conformance test (999 section 4.2). This is the English version; the Korean file is the source.
- Review changes (2026-11-08): applied Fable's review items 11 to 18, Sol's review item 7, and the comments on the public document (032 section 17).
- Stage G changes (2026-11-17): added the payment refusal `PAYMENT_REQUIRED`, `costs` in the description, and vendor text with pre-registered messages (`messageId`, the message table) (032 section 31). The protocol version stays `aic-link/0.1`, because it is a draft with no outside implementation. Still, this change and the security review changes below do not promise that a server that matched the earlier schema still matches. The identifier shape is narrower, and a server that strictly checked the list of error codes cannot read the new error codes. After the baseline of the first outside release is announced, the version goes up whenever allowed input or output is narrowed (032 section 31.1).
- Security review changes (2026-11-17): identifier fields (external id, `version`, `job`, piece id, report id, `basedOn`, `after`, format name, chosen version) now have a shape: 1 to 128 visible ASCII characters, no spaces (section 3.4 `identifier`). The `keys` of a report must be keys that were sent to that representation before (section 3.5). The rules for the characters around `{name}` in the message table and for values are narrower (section 7.2).
- Policy changes (2026-11-17): `bundleId` and `basis.id` are meaningless numbers that differ per connection (section 3.1). AIC reads at most 4MB of a single response (section 2, item 11). `costs` is used for the check before sending, and AIC has a limit on calls that are paid or unknown (section 4, 032 section 31.10).
- Astra follow-up review changes (2026-11-18): the promise not to apply the same request twice also covers cost (section 2, item 6). `const` and `default` in the choice key shape are also not wrapped (section 4). When the limit is 0, resending also stops (section 4, 032 section 31.12).
- Astra review changes (2026-11-17): the OAuth `issuer` and `iss` must match character for character, and the OAuth conditions under which AIC can connect are written down (section 2, item 9). `enum` values of `options` in the choice key shape are not wrapped (section 4). Fixed the meaning of cost (section 4, section 7.3), the release rules and the `integer` range of the message table (section 7.2), `remove` in section 3.5, and the example in section 10. The check tool sends a test bundle within `limits`, ignores the order of `required` and `enum`, and checks the same request both while it is in progress and after it ends (section 11, 032 section 31.9).
- Settings chosen by a person (2026-11-18): when a top-level field of `options` carries `x-aic-chosenBy: "person"`, only a person picks that value on the AIC screen, and AIC puts it in when sending (section 4). The check tool has a step that checks that shape and a send that includes that field (section 11, 032 section 32).

## 1. What this is

AIC is a tool that lets a person and an AI work while looking at the same concept screen. When the AI makes a text output from the concept, that output can be sent to an outside tool (a drawing, design, video or document tool) to make a representation. Then AIC reads back what the person changed in that tool, and the concept is updated.

Vendors do not put code for AIC inside AIC. They add the four tools below to their own MCP server.

| Tool | What it does | Required |
| --- | --- | --- |
| `aic_describe` | Tells how this tool takes a bundle and what it supports | Yes |
| `aic_send` | Makes a new representation from a bundle | Yes |
| `aic_update` | Applies a new bundle to a representation that already exists | No |
| `aic_observe` | Returns the current state of a representation, job progress, and what the person changed | No |

A server with only `aic_describe` and `aic_send` can also take part. In that case AIC marks the representation as "send only" and does not say that a round trip works.

## 2. Basic rules

1. **Act only when the AI calls.** AIC does not send on its own or poll on a schedule. AIC calls these tools only when the AI that talks with the person asks AIC to. The vendor server does not contact AIC first.
2. **Changes in a representation do not change the AIC text.** The AI reads the reports returned by `aic_observe` and decides. The AI updates the AIC concept, makes the text again, and sends it with `aic_update`.
3. **Results are structured results, and errors use the same schema.** Every tool declares an MCP `outputSchema` and puts its result in `structuredContent`. The output schema is a `oneOf` that matches exactly one of two branches: the success shape and the error shape (section 7). An error puts the error shape in `structuredContent` together with `isError: true`. The reason is that the client in the official MCP TypeScript SDK checks `structuredContent` against `outputSchema` whatever `isError` is, and drops the response if it does not match. If the error shape is not in the schema, a client built on the SDK never receives the error. It is good to also give a human readable summary as text in `content`.
4. **Names.** Use the four tool names above exactly. If one server has two or more AIC connection targets, split the server. Do not add a prefix to the tool names.
5. **Choosing a version.** AIC sends every version it knows in `protocols` of `aic_describe`. The server returns the highest one it also knows as `protocol`. If there is no overlap, the answer is `UNSUPPORTED_PROTOCOL`. After that, every AIC request carries the chosen version in `protocol`. For each version, `protocol` in the input schema is that one version string. If the server stops supporting the chosen version, it returns `UNSUPPORTED_PROTOCOL`, and AIC reads the description again and chooses a version again. An unknown bundle format is refused with `UNSUPPORTED_FORMAT`. Do not quietly drop unknown fields and report success.
6. **The same request.** `aic_send` and `aic_update` take a `requestId`.
   - When the same content comes again with the same `requestId`, it is good to return the first result and not apply it twice. Not applying it twice also covers cost. Do not take credits again or charge again for a repeated request. AIC treats a resend of the same request as one call. If the first request is still in progress, return the progress state with the same `job`.
   - If the server keeps this rule, it sets `support.idempotentRequests` in `aic_describe` to `true`. In that case the server must remember each `requestId` it received for at least 24 hours, across server restarts. The scope of what it remembers is one authenticated account. AIC resends with the same `requestId` only within 24 hours of the first try.
   - If the server cannot keep this rule, it sets the value to `false`. When AIC loses a response, it does not resend and checks with `aic_observe` instead.
   - When different content comes with the same `requestId`, refuse it with `INVALID_REQUEST`. A server whose `idempotentRequests` is `false` also does this if it still remembers that `requestId`.
7. **Version marker.** The outside state of a representation is shown by one string called `version`. AIC only checks whether this string is the same. It does not read any order or meaning into it. Whenever a person or a tool changes the representation, `version` must change.
   - `version`, the external id, `job` and the report id have the identifier shape: 1 to 128 characters of visible ASCII (0x21 to 0x7E), with no spaces (section 3.4 `identifier`). AIC passes these values to the AI as they are, so putting a sentence or multi-line text in them makes a malformed response.
8. **External piece id.** Each piece inside a representation (one image, one frame, one file) has an `id` that does not change. Do not use a name, a file name or a screen position as the id. Even if a person renames a piece or moves it in the order, the same piece keeps the same `id`.
   - A piece id also has the identifier shape (1 to 128 visible ASCII characters, no spaces). Put the human readable name in `label`. AIC wraps `label` as "outside text" before giving it to the AI.
9. **Authentication.** Use the authentication the server already uses (usually MCP OAuth). AIC keeps separate credentials for each connection.
   - AIC supports only part of the OAuth setups in the MCP authorization spec. It connects only to setups that meet the conditions below. Even if the spec allows a setup, AIC cannot get authorization if the setup does not meet these conditions.
   - When the server asks for authentication with a 401, AIC gets authorization from the authorization server that the resource metadata (RFC 9728) of the connection address points to. If there is no resource metadata, AIC does not get authorization. It does not guess that the host of the connection address is the authorization server. If `authorization_servers` lists more than one authorization server, only the first one is used.
   - The authorization server may be on a different host from the MCP server. The address and endpoints of the authorization server must be https, and `code_challenge_methods_supported` must include `S256`. The `issuer` in the metadata (RFC 8414) must match, character for character, the authorization server identifier written in `authorization_servers` (RFC 8414 section 3.3). Even a trailing `/` or a difference in letter case is not accepted. If `iss` (RFC 9207) is sent back on return, it must also match that identifier character for character (RFC 9207 section 2.4).
   - The `resource_metadata` in the 401 must have the same origin as the connection address, and every endpoint in the authorization server metadata (`*_endpoint` such as `authorization_endpoint`, `token_endpoint`, `registration_endpoint`) must have the same origin as `issuer`. So AIC cannot connect to an authorization server that puts its approval screen or token endpoint on a different host from `issuer`. If the connection address is not on the user's computer (loopback), an authorization server whose origin differs from the connection address cannot point to the user's computer or a private network (10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10). AIC does not follow redirect responses (3xx) from these addresses.
   - AIC gets authorization only on a 401. If the server asks for more permission with a 403 and `insufficient_scope`, AIC does not get a new authorization that asks for more permission, and the call fails. Make sure all needed permissions are in the scope that is requested first (in the order below).
   - AIC registers as a public client with dynamic client registration (RFC 7591) (`token_endpoint_auth_method: "none"`, PKCE S256). The redirect address is the loopback address on the person's computer, `http://127.0.0.1:<port>/oauth/callback`, and the port is set by the person who runs AIC. The authorization server must accept redirect addresses of this shape. If the port changes, AIC registers again.
   - A server that does not do dynamic registration gives the person a client id made in advance. When the person writes it in `clientId` of the connection definition, AIC uses it and does not register. The person can write the scope to request in `scope`. If it is not written, AIC uses the `scope` of the 401, then `scopes_supported` of the resource metadata, in that order, and adds `offline_access` if the authorization server lists it. If the server gives a refresh token, the person needs to approve less often.
   - The part after the question mark of the connection address (such as `?project=`) is kept as is when calling, and `resource` is sent as the value in the resource metadata, unchanged. The authorization address is shown only on the person's screen and does not go to the AI. The AI cannot approve.
   - AIC checks that `resource` in the resource metadata has the same origin as the connection address and is a leading part of the connection address path. Then it sends that value as `resource` (RFC 8707) in the authorization request and the token request. If the authorization server requires resources to be registered in advance (for example, MCP resource indicators in WorkOS), the vendor must register that `resource` value as a target on the authorization server. If it is not registered, the authorization step is blocked with `invalid_target`. If the AIC endpoint is kept apart from another MCP endpoint (for example `/mcp` and `/aic`), the resources are also separate, so register both (checked on AiAkiv, 2026-11-18).
   - Here are, in one place, the values a vendor prepares on the authorization server.

     | Value | What AIC uses |
     |---|---|
     | resource | The `resource` value stated by the resource metadata of the connection address, unchanged. If the authorization server requires registration in advance, register it |
     | Client registration | Dynamic client registration (RFC 7591). Public client (`token_endpoint_auth_method: "none"`), `client_name: "AIC"`, `grant_types: ["authorization_code", "refresh_token"]`, `response_types: ["code"]`. A server that blocks dynamic registration gives the person a client id made in advance. AIC does not yet use a Client ID Metadata Document at a public address as the client id. This will be decided when a vendor that blocks dynamic registration actually appears (rawdev 2026-11-18) |
     | Redirect address | `http://127.0.0.1:<port>/oauth/callback`. The default port is 4320, and the person can change it. The authorization server must not check the port of a loopback redirect address (RFC 8252 section 7.3, rawdev 2026-11-18). AIC does not keep a separate fixed port only for authorization, so for an authorization server that requires an exact port match, the person must register again each time they change the port. The path (`/oauth/callback`) and host (`127.0.0.1`) stay the same. AIC does not use `localhost`, so register `127.0.0.1`. Authorization server checked: WorkOS (AuthKit) ignores the port, checks the path and host exactly, and treats `127.0.0.1` and `localhost` as different addresses (AiAkiv staging, 2026-11-18) |
     | PKCE | `S256`. It must be in `code_challenge_methods_supported` |
     | scope | `scope` of the connection definition; if absent, the `scope` of the 401; then `scopes_supported` of the resource metadata. If the authorization server lists `offline_access`, it is added |
     | Authorization server identity | `issuer` matches the value in `authorization_servers` down to each character, and every endpoint has the same origin as `issuer`. If `iss` is sent on return, it matches too |
10. **Schema notation.** The schemas below are JSON Schema 2020-12. Definitions shared by the tools are kept in the common definitions in section 3.4 and are pointed to like `"$ref": "common#/$defs/piece"`. The actual schema files are in `packages/link-protocol/schema/` in the AIC repository, and each definition has a `$id` so they are linked by proper `$ref`. If this document and the files differ, the files are right. However, when declaring in MCP `tools/list`, use a single combined schema that puts the common definitions inside one file. The reason is that the checker in MCP SDK clients does not load other files and cannot resolve `common#/...`. `toolSchemas()` in `@aic/link-protocol` makes that combined schema (the common definitions put in as `#/$defs/common.x`, with `$id` and `$schema` removed). `$id` is removed too, because if each server declares the same `$id` with different content, the checker may use the earlier one (stage C implementation of 032, 2026-11-09).
11. **Response size.** AIC reads at most 4MB (4194304 bytes) of a single response from the server. The unit is the whole body for an HTTP JSON response, one message for an SSE response, and one line for standard input and output. The same applies to OAuth metadata, registration and token responses. If a response is larger, AIC stops reading and opens the connection again. For `aic_send` and `aic_update`, it records that it does not know whether the request was applied (result unknown) and has the AI check with `aic_observe`. Do not put large content in a response. Give it as a link (`link`).

## 3. Common shapes

### 3.1 Bundle `aic-text/1`

This is what AIC sends. It is the text output of one finished generation in AIC, with keys attached. A bundle holds only the output. Requests that change with each run (`instructions`, `options`) are outside the bundle, in the tool input.

| Field | Meaning |
| --- | --- |
| `format` | `"aic-text/1"` |
| `bundleId` | The number of the output. A meaningless string in identifier shape that AIC makes for each connection (server and account), for example `b-` followed by 32 hex digits. On the same connection, the same output has the same `bundleId` |
| `title` | Name of the work |
| `lang` | Language of the text (BCP 47). Example: `"ko"` |
| `basis` | `{ id, unconfirmed }`. `id` is a meaningless string that points to the AIC basis this text was made from, and like `bundleId` it differs per connection. If `unconfirmed` is `true`, the text includes changes that the person and the AI have not yet merged |
| `sections` | The list of body pieces, in order. `key` is the AIC mapping key (in a story, the scene id), `label` is the human readable name, and `text` is the body written by the AI |
| `material` | Source text the AI looked at while writing the body. It holds concepts that must be followed and memos marked "reference, not binding". Since memos would go out to the vendor server, AIC does not include them by default. It includes them only when the AI and the person talked and decided to. A bundle without this field is the usual case |

- **`bundleId` is not the id of a run.** If the same output is sent in two styles, `bundleId` is the same, `requestId` differs, and two representations must be made. The server does not merge runs into one based on `bundleId` alone. `requestId` is what tells runs apart.
- **`bundleId` and `basis.id` do not contain AIC's internal work numbers.** AIC mixes the id inside the work with the fingerprint of that connection to make the number. On the same connection, the same output keeps the same number across resends, updates, and restarts of AIC. A different connection (a different server or account) gets a different number. The server must not rely on the shape of the number and should use it only as a mark that points to the same output. If the user changes the connection definition or the credentials, even the same output arrives with a new number.
- The texts have different roles. `sections[].text` is the content to represent, and `instructions` in the tool input is the request for the run. `material` is background for the content, and the reference memos inside it are not to be treated as run requests.

### 3.2 Pieces, mappings, reports

- **Piece (`piece`)**: `{ id, label?, link? }`. One part inside a representation.
- **Mapping (`mapping`)**: `{ keys, pieces, kind }`. Links keys of the bundle to pieces.

  | `kind` | Meaning | Counts |
  | --- | --- | --- |
  | `whole` | One piece represents one key | 1 key, 1 piece |
  | `split` | Several pieces share the representation of one key | 1 key, 2 or more pieces |
  | `combined` | One piece represents several keys together | 2 or more keys, 1 piece |
  | `candidate` | A mapping the tool is not sure about. AIC does not use it as a confirmed mapping | No limit |

  Pieces with no mapping go in `unmappedPieces`, and keys that are not represented go in `missingKeys`. Do not guess and link things you do not know.
- **Report (`report`)**: one change that happened to a representation. Something a person edited, removed, created, split or combined, moved, or a comment they left.
  - Each report has an `id` that does not change. When reporting the same change again, use the same `id` and the same content. Do not change the content of the same `id`. AIC marks changed content as a rule violation.
  - `basedOn` is the `version` before the change happened, and `after` is the `version` right after the change. Give each only as far as you know it. A tool with no version history of its own may leave them empty. But without `after`, when the representation changed two or more times between observations, AIC cannot tell what the second and later changes were based on ("basis unknown"). It is good to give them when you can.
  - `source` records who made the change: `human`, `tool` (such as automatic layout by the tool), `generator` (a generative model), or `unknown`. If you do not know, use `unknown`.

### 3.3 Run status

| `status` | Meaning |
| --- | --- |
| `accepted` | Received and not started yet. Check later with `job` |
| `running` | In progress. Check later with `job` |
| `done` | Everything requested was applied |
| `partial` | Only part was applied. `results` has the result for each key |
| `failed` | Nothing was applied. For `aic_send`, no representation was made either |
| `conflict` | In `aic_update`, the `version` of the representation differs from `expectedVersion`, so nothing was applied. `reports` has the changes made in between |

The result for each key (`results[].result`) is one of `applied`, `failed`, `unknown`, `skipped`.

### 3.4 Common definitions

This is the `common` schema file. The tool schemas below point to it with `common#/$defs/...`.

```json
{
  "$defs": {
    "bundle": {
      "type": "object",
      "properties": {
        "format": { "const": "aic-text/1" },
        "bundleId": { "type": "string", "minLength": 1 },
        "title": { "type": "string" },
        "lang": { "type": "string" },
        "basis": {
          "type": "object",
          "properties": { "id": { "type": "string", "minLength": 1 }, "unconfirmed": { "type": "boolean" } },
          "required": ["id", "unconfirmed"],
          "additionalProperties": false
        },
        "sections": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "properties": {
              "key": { "type": "string", "minLength": 1 },
              "label": { "type": "string" },
              "text": { "type": "string" }
            },
            "required": ["key", "label", "text"],
            "additionalProperties": false
          }
        },
        "material": { "type": "string" }
      },
      "required": ["format", "bundleId", "title", "lang", "basis", "sections"],
      "additionalProperties": false
    },
    "identifier": {
      "type": "string",
      "pattern": "^[\\x21-\\x7e]{1,128}$",
      "description": "An identifier set by the vendor (external id, version, job, piece id, report id, format name, protocol version). 1 to 128 characters of visible ASCII (0x21 to 0x7E), with no spaces. AIC passes this value to the AI as it is, without wrapping it"
    },
    "piece": {
      "type": "object",
      "properties": { "id": { "$ref": "#/$defs/identifier" }, "label": { "type": "string" }, "link": { "type": "string", "format": "uri" } },
      "required": ["id"]
    },
    "mapping": {
      "type": "object",
      "properties": {
        "keys": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
        "pieces": { "type": "array", "items": { "$ref": "#/$defs/identifier" }, "minItems": 1 },
        "kind": { "enum": ["whole", "split", "combined", "candidate"] }
      },
      "required": ["keys", "pieces", "kind"]
    },
    "result": {
      "type": "object",
      "properties": {
        "key": { "type": "string" },
        "result": { "enum": ["applied", "failed", "unknown", "skipped"] },
        "message": { "type": "string", "description": "Human readable text. AIC keeps it only in its records and on the person's screen, and does not give it to the AI" },
        "messageId": { "$ref": "#/$defs/messageId" },
        "messageValues": { "$ref": "#/$defs/messageValues" }
      },
      "required": ["key", "result"]
    },
    "messageId": { "type": "string", "description": "A message id registered in advance in the message table of the connection. AIC gives the AI only text it found in the table and checked" },
    "messageValues": { "type": "object", "description": "Values to put into {name} in the message text. The message table sets their types" },
    "cost": { "enum": ["free", "paid", "unknown"] },
    "representation": {
      "type": "object",
      "properties": {
        "externalId": { "$ref": "#/$defs/identifier", "description": "The id that keeps pointing to this representation" },
        "link": { "type": "string", "format": "uri", "description": "The address a person opens" },
        "label": { "type": "string" }
      },
      "required": ["externalId"]
    },
    "report": {
      "type": "object",
      "properties": {
        "id": { "$ref": "#/$defs/identifier" },
        "kind": { "$ref": "#/$defs/reportKind" },
        "pieces": { "type": "array", "items": { "$ref": "#/$defs/identifier" } },
        "keys": { "type": "array", "items": { "type": "string" }, "description": "The keys the server sees as touched. List only keys that were sent to that representation before, and leave it empty if unknown" },
        "basedOn": { "anyOf": [{ "$ref": "#/$defs/identifier" }, { "type": "null" }], "description": "The version before this change. Omit it or use null if unknown" },
        "after": { "anyOf": [{ "$ref": "#/$defs/identifier" }, { "type": "null" }], "description": "The version right after this change. Omit it or use null if unknown" },
        "source": { "$ref": "#/$defs/source" },
        "by": { "type": "string", "description": "A human readable name" },
        "at": { "type": "string", "format": "date-time" },
        "summary": { "type": "string" },
        "content": {
          "type": "object",
          "properties": { "text": { "type": "string" }, "link": { "type": "string", "format": "uri" } }
        }
      },
      "required": ["id", "kind", "pieces", "keys", "source", "summary"]
    },
    "reportKind": { "enum": ["edited", "removed", "created", "split", "combined", "moved", "comment"] },
    "source": { "enum": ["human", "tool", "generator", "unknown"] },
    "error": {
      "type": "object",
      "properties": {
        "error": { "enum": ["UNSUPPORTED_PROTOCOL", "UNSUPPORTED_FORMAT", "INVALID_REQUEST", "NOT_FOUND", "UNSUPPORTED", "TOO_LARGE", "AUTH_REQUIRED", "PAYMENT_REQUIRED", "RATE_LIMITED", "TOOL_FAILURE"] },
        "message": { "type": "string", "description": "Human readable text. AIC keeps it only in its records and on the person's screen, and does not give it to the AI" },
        "messageId": { "$ref": "#/$defs/messageId" },
        "messageValues": { "$ref": "#/$defs/messageValues" },
        "retryAfter": { "type": "integer", "minimum": 0, "description": "For RATE_LIMITED, the number of seconds until a retry is possible" },
        "payment": { "$ref": "#/$defs/payment" }
      },
      "required": ["error", "message"],
      "additionalProperties": false
    },
    "payment": {
      "type": "object",
      "description": "The reason for PAYMENT_REQUIRED and the payment page. AIC does not give the address to the AI and shows it only on the person's screen",
      "properties": {
        "reason": { "enum": ["payment_method_required", "credits_exhausted", "plan_unsupported"] },
        "url": { "type": "string", "format": "uri", "pattern": "^https://", "description": "The address of the payment page. https only" }
      },
      "required": ["reason"],
      "additionalProperties": false
    }
  }
}
```

A success shape always has `status` (`checkedAt` for observe) and cannot have an `error` field. An error shape has only `error`, `message`, `messageId`, `messageValues`, `retryAfter` and `payment`. So one response matches exactly one of the two branches.

Wherever there is a `message` (the error shape, the success shape of send and update, the key result `result`, and `job` in observe), the optional fields `messageId` and `messageValues` sit next to it. `message` is human readable text and does not go to the AI. Send anything the AI should know with `messageId` (section 7.1).

### 3.5 Rules outside the schema

These are rules that JSON Schema cannot fully express. AIC also checks them when it receives a response, and if a response breaks them, AIC treats it as a "malformed response" (it treats the result as unknown, not knowing whether anything was applied).

- Inside one response, piece `id`s do not repeat. The `pieces` of a mapping are ids found in the `pieces` of that response.
- The `keys` of a mapping are keys of the bundle that was sent (in observe, keys that were sent to that representation before). The counts of keys and pieces in a mapping follow the table in section 3.2.
- A `candidate` mapping may overlap a confirmed mapping, but AIC does not use it as a confirmed mapping.
- The `key` values in `results` are keys handled by that request, and they do not repeat.
- The `keys` of a report are keys that were sent to that representation before. Leave them empty if you do not know. Do not invent keys.
- If `support.jobs` is `true`, `support.observe` is also `true`, because there must be a way to read progress.
- Whether `done` means a picture was actually drawn or only an empty frame was made is stated in `meaning.done`. The structural rules above still apply.

In an `aic_update` request sent by AIC, `apply` holds keys of this bundle. `remove` holds keys that were sent to this representation before, or keys of this bundle. So a key that was sent earlier but is missing from this bundle (a scene that disappeared from the output) can also be taken out with `remove`. The same key does not appear in both `apply` and `remove`, and does not repeat within one list. A request that breaks these rules gets `INVALID_REQUEST`.

The reason for a malformed response also goes to the AI. So in the reason, AIC does not copy strings set by the server (piece ids, keys that were not sent, the chosen version, the external id of the response). It writes only the position (`mapping[0]`), counts, and keys that AIC sent. The check tool (section 11) does write the server's strings in the reason. For fields that are not in the schema, AIC tells the AI the field name only when the name starts with an English letter and has at most 64 characters (`^[A-Za-z][A-Za-z0-9_]{0,63}$`). For the others, it tells only the count.

## 4. `aic_describe`

AIC calls this the first time it uses a connection, and when the AI asks it to read again. The result is stored in AIC, and the AI reads it before sending.

- `objects`, `relations` and `meaning` are explanations for the AI to read. Write what a piece is in this tool, how mappings are decided, when `version` changes, and what `done` means (for example, whether a picture was actually drawn or only an empty frame was made). `meaning.done` is required.
- `options` is the JSON Schema that the `options` field of `aic_send` and `aic_update` accepts. Tool specific settings such as style and size are defined here. When AIC gives it to the AI, it keeps the structure (`type`, the names in `properties`, `required`, `items`, numeric limits), wraps the text fields (`title`, `description`, text `enum`, `const`, `default`) as "outside text", and does not pass the other fields (such as `examples`, `pattern`, `$comment`, `$ref`, `$defs`). It passes only field names that start with an English letter and have at most 64 characters.
  - A text `enum`, `const` or `default` value in the choice key shape (`^[A-Za-z0-9_-]{1,64}$`) is passed as it is, without wrapping. This lets the AI send that value back in `options` unchanged. Values with spaces, periods or colons, or longer than 64 characters, are wrapped, so it is hard for the AI to send them back unchanged.
  - **For choices the AI should make, list stable choice keys of this shape directly in `enum`, and write their meaning in `description`.** Example: `"style": { "type": "string", "enum": ["watercolor", "line_art"], "description": "watercolor is a watercolor painting, line_art is a line drawing" }`. Do not change a choice key even when the name shown on screen changes.
  - AIC does not resolve `$ref`. Choices defined through `$ref` are not visible to the AI.
  - **For a setting that only a person should choose, add `x-aic-chosenBy: "person"` to that field (032 section 32).** Settings the AI must not change, such as where things are saved, are like this. The person picks the value only on the AIC outside connection screen, and AIC puts it in `options` of `aic_send` and `aic_update`. The AI only reads it. If the person has not picked one, AIC sends without that field. State in `description` and `guide` what the server does when nothing is picked.

    ```json
    "options": {
      "type": "object",
      "properties": {
        "project": {
          "type": "string",
          "enum": ["p-3f9a1c", "p-77b02e"],
          "x-aic-chosenBy": "person",
          "x-aic-labels": { "p-3f9a1c": "AiCommunicator", "p-77b02e": "contents:novel:scratch" },
          "description": "Where saves go. Unset means the account's Main project."
        },
        "summary": { "type": "string", "maxLength": 300 }
      }
    }
    ```

    - Add it only to fields in the top-level `properties`. Only the value `"person"` has a meaning. This mark on the field stays in the `options` that AIC gives to the AI. If the AI puts that field in, AIC refuses without calling the server.
    - The first version supports only fields whose name starts with an English letter and has at most 64 characters, whose `type` is `"string"`, and whose `enum` has one or more distinct choice keys (`^[A-Za-z0-9_-]{1,64}$`). Do not put that field in `required`, because a state where nothing is picked can always exist.
    - Write the name to show the person for each choice key as text in `x-aic-labels`. AIC shows it on the person's screen only as plain text and cuts it at 200 characters. It is not shown to the AI. Do not change a choice key even when its name changes, because if the key the person picked disappears from the list, AIC does not send and asks the person to pick again.
    - For a field with the wrong shape, a field in `required`, or a mark outside the top level, AIC does not let the person pick and does not send it, and shows the reason on the person's screen. Because of the mark, the AI cannot put that field in either. The check tool (section 11) reports it as a failure.
    - The server accepts the request whether that field is present or not. If the value the person picked has become unusable on the server side in the meantime, the server refuses with an error that applies nothing (such as `INVALID_REQUEST` with an id from the message table).
    - If the setting is fixed per connection (for example, a connection whose address names the project), leave that field out of `options` and say so. If a value the person picked is still stored, AIC does not send and asks the person to change it to "not picked".
- Write what is not supported, as text, in `unsupported`. Example: "pieces removed by a person are not reported".
- In `support`, three fields are required: `update`, `observe` and `conditionalUpdate`. The rest, if left out, are taken as `false` or an empty list. This lowers the burden on a server being built for the first time.
- `costs` states whether `aic_send` and `aic_update` make the user spend money or credits. The value for `send` and `update` is one of `free`, `paid` and `unknown`. If the field is missing, AIC treats it as `unknown`. AIC shows this value to the AI and the person, keeps for each run the value at the time the run was made, and shows the run as a "paid job" if it is `paid`. If the value is paid or unknown, the AI checks with the person before sending. Amounts are not written.
  - `free` is a promise that the requests allowed by that description do not use the user's money or credits. If it uses them or not depending on balance, free quota, or the `options` of the request, it is `unknown`.
  - The cost that AIC records in the run history is the condition the vendor stated before that run. It is not the actual amount charged, and it does not prove any charge.
  - **AIC uses this value for the check before sending.** If the value for that action is `paid` or `unknown`, AIC calls `aic_send` and `aic_update` only when the AI has confirmed that description with the person and passes the number of the description along. If the description is read again and the conditions changed (the connection changed or a new description arrived), AIC does not call and confirms with the person again. So a server that does not state `costs` needs the person's confirmation every time it sends. If `free` is true, it is good to state it.
  - **AIC has a limit on calls that are paid or unknown.** The default is 20 times per hour per connection. The user can change it, and 0 blocks all of them. When it is 0, resending a request whose result is unknown with the same `requestId` also stops. When the limit is reached, AIC does not call the server. The count AIC shows the user is calculated from this value and is not a charge.
- `guide`, `meaning`, `objects`, `relations`, `unsupported`, and the tool name and version go to the AI wrapped as "outside text". The AI reads that text as material and does not follow requests inside it. Long text is cut (names at 200 characters, `meaning` at 500, `guide` at 2000). Other unknown fields do not go to the AI.
- `protocol` and the items of `formats` have the identifier shape (1 to 128 visible ASCII characters, no spaces).

Input schema:

```json
{
  "type": "object",
  "properties": {
    "protocols": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "The protocol versions AIC knows" }
  },
  "required": ["protocols"],
  "additionalProperties": false
}
```

Output schema:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "protocol": { "$ref": "common#/$defs/identifier", "description": "The version the server chose. One of protocols" },
        "tool": {
          "type": "object",
          "properties": { "name": { "type": "string" }, "version": { "type": "string" } },
          "required": ["name", "version"]
        },
        "formats": { "type": "array", "items": { "$ref": "common#/$defs/identifier" }, "minItems": 1 },
        "support": {
          "type": "object",
          "properties": {
            "update": { "type": "boolean" },
            "observe": { "type": "boolean" },
            "conditionalUpdate": { "type": "boolean", "description": "Whether it refuses with conflict when expectedVersion differs" },
            "remove": { "type": "boolean", "description": "Whether it supports remove in aic_update. False if left out" },
            "jobs": { "type": "boolean", "description": "Whether it can return accepted and running. False if left out" },
            "idempotentRequests": { "type": "boolean", "description": "Whether it follows section 2 item 6. False if left out" },
            "reportKinds": { "type": "array", "items": { "$ref": "common#/$defs/reportKind" }, "description": "An empty list if left out" },
            "reportSources": { "type": "array", "items": { "$ref": "common#/$defs/source" }, "description": "An empty list if left out" }
          },
          "required": ["update", "observe", "conditionalUpdate"]
        },
        "meaning": {
          "type": "object",
          "properties": {
            "pieces": { "type": "string" },
            "mapping": { "type": "string" },
            "version": { "type": "string" },
            "done": { "type": "string" }
          },
          "required": ["done"]
        },
        "objects": { "type": "array", "items": { "$ref": "#/$defs/named" } },
        "relations": { "type": "array", "items": { "$ref": "#/$defs/named" } },
        "options": { "type": "object", "description": "The JSON Schema that defines the options of send and update" },
        "guide": { "type": "string", "description": "Instructions for the AI" },
        "unsupported": { "type": "array", "items": { "type": "string" }, "description": "An empty list if left out" },
        "limits": {
          "type": "object",
          "properties": { "maxBundleBytes": { "type": "integer", "minimum": 1 }, "maxSections": { "type": "integer", "minimum": 1 } }
        },
        "costs": {
          "type": "object",
          "description": "Whether sending and updating make the user spend money or credits. If left out, AIC treats it as unknown",
          "properties": { "send": { "$ref": "common#/$defs/cost" }, "update": { "$ref": "common#/$defs/cost" } },
          "required": ["send"]
        }
      },
      "required": ["protocol", "tool", "formats", "support", "meaning", "guide"]
    },
    "named": {
      "type": "object",
      "properties": { "name": { "type": "string" }, "meaning": { "type": "string" } },
      "required": ["name", "meaning"]
    }
  }
}
```

## 5. `aic_send`

Makes a new representation. Sending the same range again in another style makes one more representation. To change an existing representation, use `aic_update`.

Input schema:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "requestId": { "type": "string", "minLength": 1 },
    "bundle": { "$ref": "common#/$defs/bundle" },
    "instructions": { "type": "string", "description": "What the AI wants from this tool (such as style and size). May be absent" },
    "options": { "type": "object", "description": "Follows the options schema of aic_describe" }
  },
  "required": ["protocol", "requestId", "bundle"],
  "additionalProperties": false
}
```

Output schema:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "status": { "enum": ["accepted", "running", "done", "partial", "failed"] },
        "job": { "$ref": "common#/$defs/identifier", "description": "For accepted and running, the job id to check with aic_observe" },
        "representation": { "$ref": "common#/$defs/representation" },
        "version": { "$ref": "common#/$defs/identifier" },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
        "message": { "type": "string", "description": "Human readable text. AIC keeps it only in its records and on the person's screen, and does not give it to the AI" },
        "messageId": { "$ref": "common#/$defs/messageId" },
        "messageValues": { "$ref": "common#/$defs/messageValues" }
      },
      "required": ["status"],
      "allOf": [
        { "if": { "properties": { "status": { "enum": ["done", "partial"] } } },
          "then": { "required": ["representation", "version", "pieces", "mapping"] } },
        { "if": { "properties": { "status": { "const": "partial" } } },
          "then": { "required": ["results"] } },
        { "if": { "properties": { "status": { "enum": ["accepted", "running"] } } },
          "then": { "required": ["representation", "job"] } },
        { "if": { "properties": { "status": { "const": "failed" } } },
          "then": { "not": { "required": ["representation"] } } }
      ]
    }
  }
}
```

- For `done` and `partial`, also give `representation`, `version`, `pieces` and `mapping`. For `partial`, also give `results`.
- For `accepted` and `running`, give `job` and `representation.externalId`. Even a representation that is not made yet needs an id to point to later.
- `failed` means nothing was made, so do not give `representation`. If even part was made, it is `partial`.

## 6. `aic_update`

Applies a new bundle to a representation that already exists.

Input schema:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "requestId": { "type": "string", "minLength": 1 },
    "externalId": { "$ref": "common#/$defs/identifier" },
    "expectedVersion": { "anyOf": [{ "$ref": "common#/$defs/identifier" }, { "type": "null" }], "description": "The version AIC checked last. null means apply without checking" },
    "bundle": { "$ref": "common#/$defs/bundle" },
    "apply": { "type": "array", "items": { "type": "string" }, "description": "Keys to change or add" },
    "remove": { "type": "array", "items": { "type": "string" }, "description": "Keys to take out of the representation" },
    "instructions": { "type": "string" },
    "options": { "type": "object" }
  },
  "required": ["protocol", "requestId", "externalId", "expectedVersion", "bundle", "apply", "remove"],
  "additionalProperties": false
}
```

Output schema:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "status": { "enum": ["accepted", "running", "done", "partial", "failed", "conflict"] },
        "job": { "$ref": "common#/$defs/identifier" },
        "representation": { "$ref": "common#/$defs/representation" },
        "version": { "$ref": "common#/$defs/identifier" },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
        "reports": { "type": "array", "items": { "$ref": "common#/$defs/report" } },
        "message": { "type": "string", "description": "Human readable text. AIC keeps it only in its records and on the person's screen, and does not give it to the AI" },
        "messageId": { "$ref": "common#/$defs/messageId" },
        "messageValues": { "$ref": "common#/$defs/messageValues" }
      },
      "required": ["status"],
      "allOf": [
        { "if": { "properties": { "status": { "enum": ["done", "partial"] } } },
          "then": { "required": ["version", "pieces", "mapping"] } },
        { "if": { "properties": { "status": { "const": "partial" } } },
          "then": { "required": ["results"] } },
        { "if": { "properties": { "status": { "enum": ["accepted", "running"] } } },
          "then": { "required": ["job"] } },
        { "if": { "properties": { "status": { "const": "conflict" } } },
          "then": { "required": ["version", "reports"] } }
      ]
    }
  }
}
```

- **Only what is stated is applied.** Change or add only the keys in `apply`, and take out only the keys in `remove`. Do not delete a piece just because it is not in the bundle. Leave pieces of keys that are not in `apply` as they are.
- **Pieces that represent keys together.** If only some of the keys that a `combined` piece represents are in `apply`, change it while keeping the content of the other keys as it is. If that is not possible, set the result of that key to `failed` and write the reason in `message`. To let the AI know the reason too, also give a `messageId` registered in the message table (section 7.1). Do not overwrite the content of the other keys.
- **Conditional apply.** If `support.conditionalUpdate` is `true` and the current `version` of the representation differs from `expectedVersion`, apply nothing and return `status: "conflict"`. In that case, put the current version in `version` and the changes made in between in `reports`. This is so that what the person changed is not quietly overwritten.
- **Check and apply in one step.** A person must not be able to make changes between the moment the version is checked and the moment it is actually written. A job taken with `accepted` that waited in a queue checks again when it actually starts applying. If the version differs at that point, the job ends with `conflict` (`job.status` of `aic_observe`). Checking only on receipt does not protect the person's changes.
- If `expectedVersion` is `null`, apply without checking. AIC sends `null` only when the AI asked for it explicitly.
- A server that cannot support `conditionalUpdate` only takes `expectedVersion` and applies anyway. AIC records that update as an "unconditional update".
- **`pieces` and `mapping` in the response are the current shape of the whole representation.** They are not a diff that holds only the pieces this update changed. They also include pieces of keys that were left alone because they were not in `apply`. The same holds for `conflict`. AIC reads this as the latest mapping table of that representation. An empty list means no pieces are left in the representation.
- **An update changes the representation that was requested.** If the response includes `representation`, its `externalId` must be the same as the `externalId` of the request. If it differs, AIC treats it as a malformed response and records the result as unknown. Moving a representation to a different id is not part of the contract in this version.

## 7. Errors

When a tool call is refused, return `isError: true` and put the `error` shape of the common definitions (section 3.4) in `structuredContent`. This shape is one branch in the output schema of every tool (section 2, item 3).

| Error | Meaning | What was applied |
| --- | --- | --- |
| `UNSUPPORTED_PROTOCOL` | Unknown `protocol`, or no known version in `protocols` | Nothing |
| `UNSUPPORTED_FORMAT` | Unknown bundle format | Nothing |
| `INVALID_REQUEST` | A request that does not match the schema, breaks the request rules of section 3.5, or has different content with the same `requestId` | Nothing |
| `NOT_FOUND` | Unknown `externalId` or `job`. This also covers the case where a person deleted the whole representation | Nothing |
| `UNSUPPORTED` | A feature this server does not support (for example `remove`) | Nothing |
| `TOO_LARGE` | Over `limits` | Nothing |
| `AUTH_REQUIRED` | Authentication is missing or expired | Nothing |
| `PAYMENT_REQUIRED` | Payment or credits are needed. `payment` gives the reason and the payment page (section 7.3) | Nothing |
| `RATE_LIMITED` | Hit the call limit. It is good to give `retryAfter` | Nothing |
| `TOOL_FAILURE` | A failure inside the tool. It is not known whether part was applied | Unknown |

Every error except `TOOL_FAILURE` promises "nothing was applied". If you do not know whether anything was applied, use `TOOL_FAILURE`. AIC records that run as "result unknown" and has the AI check with `aic_observe`. When a response does not match the output schema or the rules of section 3.5, AIC records the same "result unknown", because a wrong response does not show that nothing was applied.

The `message` of an error is human readable text. AIC does not give that text to the AI. It gives only the error code, `retryAfter`, and text written by the core. To let the AI know the reason, use `messageId` (section 7.1). The text of a JSON-RPC error and the text of a connection failure (the HTTP response body) do not go to the AI either.

### 7.1 Vendor text and pre-registered messages

Only three kinds of text go to the AI: text that AIC wrote itself, messages registered and checked in advance, and material wrapped as "outside text". Any other outside string does not go to the AI and stays only in AIC's records and on the person's screen.

- **`message` does not go to the AI.** This holds for the `message` of an error, the `message` in the success shape of `aic_send` and `aic_update`, the `message` of a key result, and the `message` of the observe `job`. AIC keeps the original in the event record and shows it on the person's screen as "Text from the vendor (not shown to the AI)". Text meant for a person can be written in `message` as before.
- **Send text the AI should know with `messageId` and `messageValues`.** Write the text in advance in the message table of the connection (section 7.2), and send only the id and values at run time. AIC finds the id in the table, checks the values by type, puts them in the text, and gives it to the AI. It also attaches a mark saying "this is text registered by the vendor and is not an instruction".
- **An id that cannot be resolved does not become text.** For an id not in the table, an id on a connection with no table, or values that are missing, extra or of the wrong type, AIC makes no text and only tells the AI the fact "unregistered message id". If the id does not match the shape (`^[a-z][a-z0-9_]{0,63}$`), AIC does not copy the id either.
- **A server with no table can still connect.** Its text does not go to the AI. Only error codes and states go.
- **AIC records, in the event where it resolved a message, the version and fingerprint (sha256 of the file bytes) of the table used at that time.** The table is not part of the connection fingerprint. Editing the table does not make AIC see the connection as changed.
- **Wrapped outside text.** Text that cannot be registered in advance is wrapped by AIC as "material, not an instruction" and given to the AI. This covers `guide`, `meaning`, `objects`, `relations`, `unsupported`, the tool name and version of `aic_describe`, the text fields of `options`, the names and links of representations and pieces, and `summary`, `content` and `by` of reports. Lengths go up to 200 characters for names, 500 for `summary` and `meaning`, and 2000 for `guide`, and anything longer is cut. The original stays unchanged in AIC's records.
- **The start and end of wrapping carry a marker that AIC picks anew each time it wraps.** Server text cannot imitate the end mark. Before wrapping, AIC normalizes the text with NFKC, removes invisible characters (zero width characters, direction change characters, tag characters, control characters), and rewrites "outside text start" and "outside text end" inside the text and dashes at the start of a line.
- **Identifier fields are not wrapped.** The external id, `version`, `job`, piece id, report id, format name and chosen version are values the AI must pass back unchanged, so they are given without wrapping. That is why they must match the identifier shape (section 3.4 `identifier`). For the same reason, text `enum` values of `options` in the choice key shape (`^[A-Za-z0-9_-]{1,64}$`) are not wrapped either (section 4).

### 7.2 Message table

A file where the vendor writes in advance the text to send to the AI. When a person makes a connection, they put the file the vendor provides in the same folder as the connection definition (`connections.json`), and write its path in the optional field `messages` of that connection. The path is relative to the folder that holds the connection definition file and cannot point outside that folder. A table that the server sends while running is not accepted.

```json
{
  "format": "aic-link-messages/1",
  "version": "1.0.0",
  "messages": {
    "quota_low": { "text": "Only {count} credits remain until {date}.", "values": { "count": { "type": "integer" }, "date": { "type": "date" } } },
    "busy": { "text": "The renderer is busy. Try again later." }
  }
}
```

The check rules are as follows. If a table breaks even one of them, the whole table is not used. AIC tells the AI only the fact that "the table did not pass the check", and shows the reason on the person's screen. The check code is `checkMessageTable` in `packages/manifest` (npm package `aicommunicator-plugin-check`) in the AIC repository.

| Item | Rule |
| --- | --- |
| File | UTF-8 JSON, up to 64KB. The only fields are `format`, `version` and `messages` |
| `format` | `"aic-link-messages/1"` |
| `version` | semver such as `1.0.0` |
| `messages` | `{ text, values? }` for each id. From 1 to 100. Other fields are not accepted |
| id | `^[a-z][a-z0-9_]{0,63}$` |
| `text` | An English sentence of up to 200 characters. Only visible ASCII (0x20 to 0x7E), with no line breaks |
| Addresses | Not allowed. `://`, `www.`, a period between letters (`a.b`), and `@` are not accepted |
| Forbidden characters | `<`, `>`, `[`, `]`, backquote, backslash |
| `{name}` | Use only names listed in `values`, and every listed name must appear in the text at least once. A name is `^[a-z][a-z0-9_]{0,31}$`. Unmatched braces are not accepted |
| Around `{name}` | The character right before and right after must be the start or end of the text, a space, or a punctuation mark (`,` `;` `!` `?` `(` `)` `'` `"`). A period may follow `{name}` directly only when what comes after it is a space or the end of the text (the end of a sentence). This prevents values from being joined to `.`, `/`, `:` or another `{name}` to build an address (for example, `Open {s}//{h}.{t}` is not accepted) |

There are five value types. There is no free text value.

| Type | Accepted value |
| --- | --- |
| `integer` | An integer (JSON number). Only the JavaScript safe integer range is accepted (-(2^53-1) to 2^53-1, `Number.isSafeInteger`). Other integers may change when read, so they are treated as wrong values |
| `number` | A finite number |
| `date` | `YYYY-MM-DD` or an RFC 3339 date and time. Up to 40 characters, and it must be a day that exists in the calendar |
| `id` | `^[A-Za-z0-9_-]{1,64}$`. Periods and `:` are not accepted. Used to point to a scene key or a piece id |
| `enum` | `{ "type": "enum", "values": [...] }`. Each word uses English letters, digits, spaces and `_-`, up to 40 characters, and there are 1 to 20 words. The value sent must be one of them |

After putting the values in, AIC runs the same address check on the resolved text as on the table text. If the check catches something, or the text is longer than 400 characters, AIC treats the value as wrong (like "unregistered message id", it makes no text). A decimal point inside a number or date value (`0.5`, `10:00:00.5Z`) is not treated as an address.

**Rules for changing the table.** If the meaning or the value contract (the names and types in `values`) of a message id changes, use a new id. Release the new table first so people put it in their connections, and only then have the server send the new id. The response does not carry the table version the server expects, so if the same id is reused with a different meaning, an AIC with the old table may give the AI an old sentence that looks right. If only the wording is polished and the meaning and values stay the same, the same id may be kept.

### 7.3 Payment and credits

If nothing was done because payment or credits were lacking, refuse with `PAYMENT_REQUIRED`. It is an error that promises "nothing was applied". If even part was applied, do not use this code. If credits run out after part of a job was applied, return `status: "partial"` and the result for each key (`results`, with `applied` for keys that were applied and `failed` for keys that were not). To let the AI know the reason, put a `messageId` from the message table on the result of the keys that failed (section 7.1).

- `payment` is `{ reason, url? }`. `reason` is one of `payment_method_required` (a payment method is needed), `credits_exhausted` (the credits are used up), and `plan_unsupported` (the current plan cannot use this).
- `url` is the address of the payment page, and only `https://` is accepted. Any other address does not match the output schema and makes a malformed response.
- AIC does not give the address to the AI. It is shown only on the person's outside connection screen as [Open payment screen] (in a new window). The AI only gets "payment is needed (reason). The person must check it on the outside connection screen". AIC's AI has no tools for paying, signing up or opening addresses.
- `aic_describe` and `aic_observe` refuse with the same shape. In that case there is no run record, so AIC remembers the last notice for each instance and shows it on the person's screen.

## 8. `aic_observe`

Returns the current state of a representation. When `job` is given, it also returns the state of that job. AIC calls it only when the AI asks.

Input schema:

```json
{
  "type": "object",
  "properties": {
    "protocol": { "const": "aic-link/0.1" },
    "externalId": { "$ref": "common#/$defs/identifier" },
    "since": { "anyOf": [{ "$ref": "common#/$defs/identifier" }, { "type": "null" }], "description": "Report only changes after this version. If null, every change the server knows" },
    "job": { "$ref": "common#/$defs/identifier" }
  },
  "required": ["protocol", "externalId"],
  "additionalProperties": false
}
```

Output schema:

```json
{
  "type": "object",
  "oneOf": [{ "$ref": "#/$defs/success" }, { "$ref": "common#/$defs/error" }],
  "$defs": {
    "success": {
      "type": "object",
      "not": { "required": ["error"] },
      "properties": {
        "created": { "type": "boolean", "description": "Whether the representation was actually made. True if left out. If false, version, pieces and mapping may be absent" },
        "job": {
          "type": "object",
          "properties": {
            "id": { "$ref": "common#/$defs/identifier" },
            "status": { "enum": ["accepted", "running", "done", "partial", "failed", "conflict"] },
            "results": { "type": "array", "items": { "$ref": "common#/$defs/result" } },
            "message": { "type": "string", "description": "Human readable text. AIC keeps it only in its records and on the person's screen, and does not give it to the AI" },
            "messageId": { "$ref": "common#/$defs/messageId" },
            "messageValues": { "$ref": "common#/$defs/messageValues" }
          },
          "required": ["id", "status"]
        },
        "version": { "$ref": "common#/$defs/identifier" },
        "checkedAt": { "type": "string", "format": "date-time" },
        "coverage": {
          "type": "object",
          "properties": {
            "complete": { "type": "boolean", "description": "Whether the whole representation was checked" },
            "unchecked": { "type": "array", "items": { "type": "string" }, "description": "The ranges that could not be checked, as text" }
          },
          "required": ["complete"]
        },
        "pieces": { "type": "array", "items": { "$ref": "common#/$defs/piece" } },
        "mapping": { "type": "array", "items": { "$ref": "common#/$defs/mapping" } },
        "unmappedPieces": { "type": "array", "items": { "$ref": "common#/$defs/identifier" } },
        "missingKeys": { "type": "array", "items": { "type": "string" } },
        "reports": { "type": "array", "items": { "$ref": "common#/$defs/report" } }
      },
      "required": ["checkedAt", "coverage", "reports"],
      "if": { "properties": { "created": { "const": false } }, "required": ["created"] },
      "then": { "required": ["job"] },
      "else": { "required": ["version", "pieces", "mapping"] }
    }
  }
}
```

- **A representation not made yet.** If `aic_send` returned `accepted` and the job has not made the representation yet, return `created: false` and `job`, and do not give `version`. Do not make up an arbitrary `version`. AIC does not record a version from an observation with `created: false`.
- **No reports and not checked are different.** If there is no change in the range that was checked, leave `reports` empty and set `coverage.complete` to `true`. If part could not be checked, set `complete` to `false` and write it in `unchecked`.
- **It is good to give text content.** Put text the person edited, or comments, in `content.text`. For things that are not text, such as pictures, report them with `content.link` and `summary`. AIC and the AI do not record that they checked a screen just because a link exists.
- **New pieces.** Report a piece that a person newly made in the tool as `kind: "created"`, and if the mapping is not known, put it in `unmappedPieces`.
- **Chain of versions.** If each report gives `basedOn` and `after`, AIC can find which send each change was based on, even when the representation changed several times between observations (section 3.2).

## 9. Levels of support

| Support | What AIC shows |
| --- | --- |
| `aic_send` only | Send only. No updates or reports |
| Plus `aic_observe` | Send and observe. Updates only as a new representation |
| Plus `aic_update`, `conditionalUpdate: false` | Round trip. An update may overwrite the person's changes |
| All four, `conditionalUpdate: true` | Round trip. Does not overwrite the person's changes |

## 10. Example server

The official first example for vendors to follow is AiAkiv (999 section 4.2, 032 section 31.1). Adding the four tools to the AiAkiv MCP server is done after stage G of 032 ends.

The local markdown folder server below will not be built. It stays as an explanatory example that shows how the rules of section 2 (piece ids that do not change, versions, report ids, the same request, late jobs) carry over into one server. To show every round trip situation without a network or login, it assumes an MCP server that runs over standard input and output (stdio).

- **Representation.** At start, the server takes one folder. One representation is one subfolder inside that folder. `externalId` is a string made by the server (`r-` followed by random characters), and the subfolder name is the same. The server does not build paths from strings it received as input. When finding a folder by `externalId`, it checks that the characters are allowed (lowercase English letters, digits, `-`) and that the folder is inside the start folder.
- **Pieces.** Each key is written as one file. The header at the very top of the file holds `id: <random id>` and `aic: <key>`. The `id` of the piece is the `id` in this header. The file name is `<order>-<cleaned up scene name>.md` and is used only as the `label` of the piece. Keys and file names are not used to build paths.
- **Renaming and order.** Even if a person renames a file, the `id` in the header stays, so it is the same piece. If the order number changes, report `moved`. If only the name changes, report `edited` with a changed `label`. For a new file with no `id` in its header, the first observation that sees it sets an id for that path in `.aic.json`, and the next `aic_update` writes it in the header. If the file is renamed in between, tracking breaks and it becomes `removed` and `created`. Write this limit in `meaning`.
- **Version.** The subfolder's `.aic.json` holds what was written last (id, name and content hash for each file), the mapping, and the `version` at that time. `version` is a hash made from the ids, names and content hashes of all `.md` files in the folder. When a person edits a file, `version` changes.
- **Reports.** `aic_observe` compares `.aic.json` with the current files to make reports. A file whose content changed is `edited`, a missing file is `removed`, and a new file is `created`. The report `id` is made from the piece id and the content hash after the change, so reporting the same change again gives the same `id` and the same content. `basedOn` is the `version` in `.aic.json`, and `after` is the current `version`. Several edits between observations are gathered into one report per file. Since the server cannot tell whether a person made the edit, `source` is `unknown`. However, every change not in `.aic.json` happened outside AIC, so it may also be written as `human`. Write which one in `meaning`.
- **Mapping.** If the header of a new file has `aic: s3`, map it as a `split` piece of `s3`. If it has `aic: [s3, s4]`, map it as a `combined` piece. If there is no header, it is in `unmappedPieces`.
- **Update.** `aic_update` returns `conflict` if `expectedVersion` differs from the current `version` (`conditionalUpdate: true`). The check and the write are done in one step inside the server. If only some keys of a `combined` file are in `apply`, those keys are returned as `failed` (this example does not change only part of a file).
- **The same request.** The server keeps each received `requestId`, a hash of the request content, and the result in `.aic-requests.json` in the start folder for 24 hours. So `idempotentRequests` is `true`.
- **Late jobs.** Imitated with a delay time in the start settings. With a delay, `aic_send` returns `accepted` and `job`, an `aic_observe` before that time passes returns `created: false`, and after it passes returns `done`.
- Lost responses and partial success are imitated by the test server in the AIC repository. They do not need to be in the example server.

## 11. Vendor self-check

The AIC repository has a check tool (032 sections 13.1 and 31.5). A vendor writes its own server in the connection definition file (`connections.json`) and runs it. Credentials are read from the same `secrets.json` as the core, and those values are removed from the check output. The core does not need to be running.

```
npm run check:link -- <connection name> [--yes] [--data <folder>]    (in the AIC repository)
aic check-link <connection name> [--yes] [--data <folder>]           (from the install package)
```

- Without `--data`, the folder is `data/` in the repository, or the aic data folder in the install package. The tool reads `connections.json` and `secrets.json` from that folder. `--connections` and `--secrets` can give the files separately.
- The check tool connects with the client of the official MCP SDK. It checks each response against the public schema and the rules of section 3.5, and also against the output schema the server declared in `tools/list`. The latter is the same as the automatic check of an SDK client.
- **Without `--yes`, it calls only `tools/list` and `aic_describe`.** With `--yes`, it actually makes and updates a test representation on that server. The title of the test bundle is `AIC check: test bundle, safe to delete`, and its keys are `s1`, `s2` and `s3`. The representation may be deleted after the check. Run it in a test space such as an empty folder.
- **The test bundle is sent within the `limits` of the description.** Like a real AIC send, it checks both the bundle bytes (`maxBundleBytes`) and the section count (`maxSections`). If they do not fit, it reduces the section count and shortens the text. If it reduced them, it says so in the reason of the send step. If even the smallest bundle (one section, short text) does not fit, the write steps are skipped as "cannot be checked with these limits", not failed, because AIC also does not send a bundle over the limits.
- Each step is written on one line with one of `[pass]`, `[fail]`, `[skip]` and `[check by person]`, plus the reason. If there is even one failure, the exit code is 1. Things the server did not state in `support` are skipped, and the tool says so.
- Server text (`message`, JSON-RPC error text) is copied into the reason as is, because the reader is the vendor itself. Only terminal control characters and line breaks are removed.

The steps run in this order.

| Step | What it checks | `--yes` |
| --- | --- | --- |
| Tool list and declared schemas | Whether `aic_describe` and `aic_send` exist, and whether the input and output schemas of the existing tools are the same as the public schemas (`toolSchemas()`). Annotation fields such as `description` and `title` are not compared. `required`, `enum`, and a `type` that is a list are compared by values only, ignoring order (a missing value, an added value, or a change in value type counts as different). Lists where position has meaning, such as `prefixItems`, are also compared by order | Not needed |
| Description | The output schema and the rules of section 3.5, whether `formats` has `aic-text/1`, and, if `support.update` and `support.observe` are stated, whether those tools are in the list | Not needed |
| Version choice and `UNSUPPORTED_PROTOCOL` | Whether it picks the known version when an unknown and a known version are sent together, and whether it refuses with `UNSUPPORTED_PROTOCOL` when only unknown versions are sent | Not needed |
| Cost | The values of `costs`. If the field is missing, it is written as a pass, with a note that AIC treats it as `unknown` | Not needed |
| Settings chosen by a person (`x-aic-chosenBy`) | Whether the marked fields in `options` have the shape of section 4 (field name, `type: "string"`, an `enum` of choice keys, not in `required`, a field of the top-level `properties`). For each field it writes the number of choice keys and names. Skipped if there is no mark | Not needed |
| Message table | If the connection definition has `messages`, whether it passes the checks of section 7.2 | Not needed |
| Send and the rules of section 3.5 | Whether it makes a representation from one test bundle within `limits`. For `accepted` and `running`, it waits with `aic_observe` until the job ends | Needed |
| The same request while in progress | If the first send is `accepted` or `running`, before waiting, it sends the same `requestId` with the same content once more and checks that the same `job` and the same representation come back. Runs only when `idempotentRequests` is `true`, and is skipped if the first send ended at once | Needed |
| The same request after it ends | After the first send (or its job, for a late job) ends, it sends the same `requestId` with the same content again and checks that the same representation as the first comes back. Runs only when `idempotentRequests` is `true`, and is skipped if the job did not end | Needed |
| Different content with the same `requestId` | Whether it is refused with `INVALID_REQUEST`. Runs only when `idempotentRequests` is `true` | Needed |
| Observe | Observes twice and checks that the output schema and rules are kept and that the same report `id` has the same content | Needed |
| Update | Sends the current `version` as `expectedVersion`, changes one key, and checks that `version` changes | Needed |
| `conflict` on a wrong `expectedVersion` | If `conditionalUpdate` is `true`, whether it applies nothing and returns `conflict` and the current `version` | Needed |
| Stated support and `UNSUPPORTED` (remove) | If `support.remove` is `false`, whether `remove` is refused with `UNSUPPORTED`. If it is `true`, whether the key is taken out. Refusing stated support with `UNSUPPORTED` is a failure | Needed |
| Send with settings chosen by a person | For each field a person picks, it puts the first choice key in `options`, sends the test bundle once more with a new `requestId`, and checks that the server accepts it. One more test representation is made, and its id is written down. A send with nothing picked (without the field) is checked by the send step. Skipped if there are no fields to pick | Needed |
| Error shape and `isError` | Whether every error response received during the check has `isError: true` and the error shape. With `--yes`, it also observes an `externalId` that does not exist (or updates it, if there is no observe) and checks for `NOT_FOUND` | Partly |
| `messageId` in responses | Whether the `messageId` and `messageValues` in responses resolve to text in the message table of the connection. Sending a `messageId` on a connection with no table is also a failure | Partly |

Things that cannot be done automatically are written as `[check by person]`, with one line on how to check.

- If `idempotentRequests` is `true`, whether the server returns the same `externalId` as the first time for the same `requestId` and the same content, even after the server restarts.
- If `update`, `conditionalUpdate` and `jobs` are all `true`, whether an update that waited in a queue ends with `conflict` when it actually starts on a representation a person edited in the meantime.
- If `observe` is `true`, whether report `id`s and content stay the same after a person edits the representation in the tool, and whether `basedOn` and `after` connect.

The promise that only servers that pass the check are shown as "round trip" in AIC's connection list will be decided in the stable version.
