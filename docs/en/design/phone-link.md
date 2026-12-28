# The phone app connection

> English translation of [the Korean original](../../ko/design/phone-link.md). The Korean file is the source.

2026-12-25. A phone app connects to AIC on this computer over the home network and sends photos and requests, and one Claude Code or Codex chat that the person chose answers them. This document describes the core side and the protocol of the messages with the app (version 1). **The app is not published yet.** Only the core side is in this repository.

## 0. What is decided

| Item | Decision | Decided by |
| --- | --- | --- |
| Where it works | Only on the home network. Nothing is made for connecting from outside | rawdev 2026-12-25 |
| Where it goes | Into AIC itself, not into a plugin. Plugins are for showing screens | rawdev 2026-12-25 |
| Connecting | The app scans the QR code once, the first time. There is no step to allow it on the PC, no list of phones and no certificate | rawdev 2026-12-25 |
| Words written in the app | Taken as words the person wrote on the PC. Text in photos and notes stays content, not instructions | rawdev 2026-12-25 |
| The switch | It is saved, and goes on after AIC is started again. The browser's local network connections are not encrypted and start turned off ([install-and-cli.md](install-and-cli.md) section 12), but this connection is encrypted | rawdev 2026-12-25 |
| Who answers | One Claude Code or Codex chat that the person keeps open. The chat that was asked last takes all requests. AIC does not start an AI without the person knowing. Codex was added on 2026-12-28 | design |

The local network connections for the browser (`aic lan on`) were not used, for two reasons. They send the connection ID, which can change every work, without encryption. And they have no place to keep an answer until the phone comes back for it.

## 1. The port and the QR code

1. **A port of its own.** One more http server is opened, apart from the one for the screen and MCP. It takes only `POST /p`. It has none of the core's other routes and takes no connection ID, so works cannot be read or listed through this port.
2. **The port number.** When it is turned on for the first time, ports 4330 to 4349 are tried in order and the first free one is taken. The number is in the QR code, so it does not change after that. If another program uses it later, AIC still starts normally, the phone window shows the reason, and it tries again every 5 seconds. A new QR code made at that time also picks a new number.
3. **Addresses.** One server is opened for each home network address of this computer: `192.168.x.x`, `10.x.x.x` and `172.16-31.x.x`. The other side must be in these ranges too, or be this computer. The browser's local network connections still take only `192.168.x.x`. When the addresses change, it follows within 5 seconds (it shares `host/lan.ts`).
4. **The text of the QR code.** `aicphone:1/<port>/<secret>/<address>[,<address>...]`
   - The secret is 32 random bytes written as 43 characters of base64url.
   - There are at most 4 addresses, in the order `192.168`, `10`, `172.16-31`. The app tries them in this order and remembers the one that worked.
   - No app registers the name `aicphone`. The code is read only inside our app, so the secret does not reach another app or a web search.
5. **One secret per PC.** There is not one for each phone. [New QR code] changes the secret. Every phone that used the old one is cut off at once, and open requests are cancelled and their words and photos deleted. This is what to do when a phone is lost.
6. **Turning it off.** Connections are cut at once. The secret stays, so the app connects again by itself when it is turned on. When AIC stops, connections on this port are also cut without waiting, because one connection that sent only half of its body would keep AIC from ever stopping. The app can send everything again.

## 2. One encrypted message

`POST /p` over HTTP/1.1 with `Content-Type: application/octet-stream`. Everything is inside the encryption, the action and the status too. KB and MB in this document are in units of 1024.

Two keys are made from the secret (the 32 decoded bytes, not the 43 characters), one for each direction.

- `up = HMAC-SHA256(secret, "aic-phone/1 up")`: phone to PC
- `down = HMAC-SHA256(secret, "aic-phone/1 down")`: PC to phone

```
request: 0x01 | nonce (12 random bytes) | AES-256-GCM(up, nonce, aad = "aic-phone/1 up", plain) | tag (16)
answer:  0x01 | nonce (12 random bytes) | AES-256-GCM(down, nonce, aad = "aic-phone/1 down" followed by the 12 nonce bytes of the request, plain) | tag (16)
plain:   length of head (4 bytes, big endian) | head (UTF-8 JSON) | bytes (the rest, may be empty)
```

An answer is tied to the nonce of its request, so it cannot be used as the answer to another one. `bytes` is a photo, a picture or the JSON of a request.

- Head of a request: `{ "run": string or null, "do": string, ... }`
- Head of an answer: `{ "status": number, "run": string, "now": time of the PC (ms), "error"?: string, ... }`

**No replay.** The PC makes a random `run` each time it is turned on or makes a new secret, and remembers the nonces it saw in that run. When `run` is missing or different, nothing is done and the answer is 412. The app sends the message again with the `run` of that answer and a new nonce. A nonce seen before gets 403. After 200,000 nonces a new run starts.

**What is visible outside the encryption.**

| HTTP status | When |
| --- | --- |
| 200 with an encrypted body | Every message that could be opened |
| Empty 403 | It could not be opened (another secret, damaged, another version), the nonce was seen before, there is an `Origin` header, or it is not `POST /p` |
| Empty 413 | The message is too long |
| Empty 503 | Too many connections, or more than four bodies being read at once |

Anyone on the same network can send a 403. So the app only says to scan the QR code again, and does not delete its secret or its requests.

**Connection limits.** 16 connections in all and 6 from one address. The headers must come within 10 seconds and a message within 60 seconds.

**Test vector.** Both sides check themselves against the same file, `packages/core/src/phone/vector.json`. It has the plain and the encrypted bytes of one request and one answer, made from a fixed secret and fixed nonces. The values are used only in tests.

## 3. Actions, requests and states

### 3.1 Actions

| `do` | More in the head | `bytes` | Head of the answer |
| --- | --- | --- | --- |
| `hello` | `app` (version of the app), `note` (version of aic.note in the app) | | `name` (of the computer), `aic` (version), `note` (version of aic.note on the PC, or null), `noteProblem` (only when there is one), `chat` |
| `photo` | `sha` (SHA-256 of the bytes, in hex) | JPEG, at most 3 MB | |
| `send` | `id` | JSON of the request, at most 4 MB | `state` |
| `states` | `ids` (at most 20) | | `chat`, `requests` (for each id `state`, `times`, `answerNo?`, `answer?`, `reason?`, `late?`). An id the PC does not have gets `state: "unknown"` |
| `picture` | `id`, `sha` | | `type`. The picture is in `bytes` |
| `cancel` | `id` | | `state` |
| `result` | `id`, `answerNo`, and `applied: true` or `refused` (the reason, at most 2,000 characters) | | `state` |

- `noteProblem` is `missing` (no aic.note on the PC), `blocked` (stopped by a warning of the plugin site) or `older` (older than the one in the app).
- `chat` is `ready` (can be woken now), `away` (the registered chat cannot be reached) or `none` (no chat takes requests).
- `status` in the head: 200; 400 wrong form; 404 no such request, picture or action; 409 send the photo first; 412 another run; 415 not a JPEG; 429 five requests are waiting already; 500 the PC cannot do it now (the app tries again later).
- **Everything may be sent twice.** The same `id` is one request and the same `sha` one photo. `cancel` and `result` for something finished change nothing, and neither does a `result` for an earlier `answerNo`.

### 3.2 The JSON of a request

```json
{
  "id": "24 characters of 0-9 and a-f, made by the phone",
  "words": "what the person wrote, 1 to 10,000 characters",
  "noteText": "the note as text",
  "noteVersion": "h12",
  "photos": [{ "sha": "...", "block": "bk7" }],
  "about": "text of what the person picked",
  "blocks": ["bk3"],
  "replyTo": "id of an earlier request"
}
```

`photos` (at most 4), `about`, `blocks` (at most 300) and `replyTo` may be missing. Unknown fields are dropped.

### 3.3 States

| State | Meaning | Next |
| --- | --- | --- |
| `waiting` | The PC has it | `read` when the chat reads it. `failed` when no chat reads it within a day |
| `read` | The AI has read it | `answered` when it answers. `failed` when it does not answer within 30 minutes |
| `answered` | The PC keeps the answer | `done` when the phone has put it into the note. Deleted when nobody takes it within 30 days |
| `done`, `failed`, `cancelled` | Finished | |

1. **The app checks whether an answer fits the note,** because the note is on the phone. The PC checks only form and size. When the app sends `refused`, the AI gets the reason and may answer once more. The request goes back to `read` when the AI is waiting for the outcome, and otherwise to `waiting`, and the chat is told again. A second refusal makes it `failed` with that reason.
2. **Finished requests are deleted.** The words, photos, pictures and answer go, and only the state stays. The id stays for a day after `done` and `cancelled`, and for 30 days with the reason after `failed`. This way the same request is not taken twice, and the app can show the reason even when it comes back later.
3. **After a new QR code** open requests are `cancelled`. An app that connects again sends them as new requests with new ids.
4. **Limits.** At most 5 requests wait or are being read. A photo that belongs to no request is deleted after 60 minutes. The `phone/` folder holds at most 200 MB.

### 3.4 Where it is kept

In `phone/` in the data folder. `phone-link.json` holds the switch, the port, the secret, the receiving chat and when a phone last used it. Each request has a folder (`state.json`, `request.json`, photos and pictures), and photos that belong to no request yet are in `photos/`. Nothing of this goes into the storage of works or into exports. `phone-link.json` is one of the secret file names that an AI cannot put into a work, and the secret is hidden in `core.log`. When the file cannot be read, the connection starts turned off, and the log does not show the content. Without a data folder the state is in memory and the requests are in a temporary folder that is deleted at the end. The receiving chat is written as `claude:<number>` or `codex:<number>`. An older number without this beginning is read as a Claude Code chat.

## 4. The AI's tool `phone_request`

One tool that takes no work, with four actions. All but `register` work only in the registered chat (`phone_not_registered`).

| `action` | What it does |
| --- | --- |
| `register` | This chat takes the requests from now on, and the earlier chat no longer does. Called only when the person asks for it in this chat |
| `read` | Reads one request and marks it `read`. Without `id` it is the one that waited longest. Gives the person's words, what they picked, the text of the note, how to answer, and the photos |
| `answer` | Gives `say` (words for the person), `steps` (what goes into the note) or both to the phone, and waits up to 20 seconds |
| `fail` | Ends the request with a `reason` (at most 2,000 characters) that the person reads in the app |

1. **Reading text and photos in parts.** The text of the note comes 40,000 characters at a time, and `text_from` reads the rest. Photos are the originals, not made smaller. One answer holds at most 7 MB of images; a photo that does not fit is read with `photo`. For small letters, `crop` gives one part of a photo in full size.
2. **What counts as the person's words.** Only `words`, written in the app. The text of the note and of what they picked is put between marks that are new for each call, and is called content.
3. **The form of an answer.**

   ```json
   {
     "say": "words for the person, not kept in the note",
     "steps": [{ "op": "block.add", "input": { "kind": "text", "text": "..." }, "as": "$first" }],
     "pictures": [{ "name": "$picture1", "sha": "...", "type": "image/png", "width": 1200, "height": 900 }]
   }
   ```

   At most 60 `steps` and 200,000 characters in all. The AI gives paths of PNG or JPEG files on this computer in `pictures` (at most 4, 3 MB each), and the core turns them into the form above. A picture that no step uses, a `$pictureN` that was not given, and names of secret files are refused.
4. **Operations that may be used.** `block.add`, `mark.add`, `stroke.add`, `block.set` and `cells.set`. The last two only on blocks the person picked. The AI is told these rules, and the app refuses what breaks them. The app gets the pictures with `picture`, tries all steps on a copy of the note, puts them in as one change, saves, and only then sends `result`.
5. **The description of the operations comes only from the `aic.note` installed on the PC.** A description sent by the phone is not taken, because a description is an instruction to the AI and this one would come from the network. Without `aic.note` on the PC, or when it is blocked, the AI is told to answer with words only, and an older version is pointed out. `phone/guide.ts` is the only place in the core that knows `aic.note`.
6. **Questions are answers too.** The AI asks with `say`, not in the chat on the PC, and the person's reply comes as a new request with `replyTo`.

## 5. The receiving chat and waking it

1. **Which chat can register.** One Claude Code or Codex chat on this computer. When a new chat registers, the earlier one no longer takes requests. A refusal gives the reason and what to do, and the earlier registration stays. A chat on another computer is refused with `phone_remote` and another AI app with `phone_other_app`.
   - **Claude Code**: `aic bridge` must be able to wake it by itself (`phone_no_inbox`), and the bridge must be a version that knows phone requests (`phone_old_bridge`).
   - **Codex**: the core must know the number of the conversation. If it does not, the AI is told to call `start_work` with `codex_thread` and try again (`phone_codex_unknown`). Then the core starts the watcher of that conversation (`aic watch --thread`) and waits up to 20 seconds for it to connect. If it does not, the answer refuses with the reason (`phone_codex_watch`). A conversation for which the person started `aic watch --thread` by hand is refused too, because the watcher of the core cannot connect.
2. **How long it lasts.** It stays when the core is started again. For Claude Code it ends when the chat window is closed, and a request that chat was reading waits again. While only the connection is lost, the state is `away`. Codex connects with a new session each time it is woken, so a closed session does not say that the conversation ended. Its registration therefore stays when Codex is closed, and ends when another chat registers. The state is `away` while the watcher is neither `ready` nor `waiting`.
3. **The same Claude Code chat open in two windows.** The window that was pushed aside uses a number of its own. If that window registered and then gets the number of the chat back, the registration moves to that number, and the request it was reading goes on (`Phone.adopt`).
4. **The order.** Requests are announced one at a time, the oldest first, and the next one is not announced while one is being read. If it is not read within 5 minutes it is announced once more, and after another 5 minutes it is marked `late` and the next one follows. When the chat calls `phone_request`, late ones are announced again from the start. Nothing is announced while the chat cannot be reached.
5. **The wake text.** The core uses the existing `start` notice to make the bridge read `/api/watch-waiting` again, and the request is in the `phone` field of that answer. The bridge puts the person's words in quotes and says to call `phone_request` with `read` first. It also says that this is not a permission.
6. **It does not count toward the bridge giving up.** The bridge gives up when no tool is called after two notices ([turn-taking.md](turn-taking.md) section 5 item 11). If phone requests counted, notices of discussions and works would stop too while nobody is at the PC.
7. **How Codex is woken.**
   - **The notice.** The core sends a `phone` notice only to the watcher connection of the receiving chat, and the watcher reads `/api/watch-waiting?thread=<number>`. Another conversation does not even learn that there is a request. This runs apart from the notices of works, so requests come even when no work is being watched.
   - **When it is queued.** The watcher waits until the conversation is idle, and reads once more right before queueing that the request is still valid. It is not queued at the same time as another notice. One announcement is queued only once. The id of the request and the number of the announcement are kept in `codex-watch.sqlite`, and the words are not.
   - **Time while it is busy.** While the conversation is too busy for the request to be queued, the 5 minutes of item 4 do not run. Otherwise a request that comes during long work would be late before it was even queued.
   - **When the watcher is started.** Besides registering, it is started when the core starts, when the person turns the phone app connection on, and when a request comes while the chat cannot be reached. It is not started while the connection is off.

## 6. The screen on the PC

The phone window in the top bar has two tabs, "Phone app" and "Phone browser", and draws only one at a time, because with two QR codes in view it is easy to scan the wrong one. The Phone app tab has:

- the switch, when it was last used, and problems with the port or the address
- the QR code. It is shown right away only while no phone has used it. After that the person presses [Show QR code]
- [New QR code]. The first press says what will change, and only the second one makes it
- the state of the receiving chat. When there is none or it cannot be reached, the sentence to write in a Claude Code or Codex chat, with [Copy]

`GET /api/phone` gives the state and the text of the QR code. `POST` with `{ on }` turns it on or off, and `{ renew: true }` makes a new QR code. The answer holds the secret, so reading it too is allowed only to the person on this computer, under the same conditions as turning local network connections on and off ([install-and-cli.md](install-and-cli.md) section 12 item 1). The AI has no tool for it. When something changes, the screen gets a `phone` notice, which never carries the secret.

## 7. What to know

- **Whoever can use a connected phone can give work to the receiving chat.** If that chat may use files and commands, they can try that too. rawdev chose the simple way. The protection is the phone's screen lock and [New QR code]. What the chat app asks permission for is still asked on the PC.
- **If Codex is set to ask for permission at each `phone_request`, no answer reaches the phone until someone answers on the PC.** So when it registers, the AI is told to ask the person to always allow this tool.
- **While the Codex watcher does not know whether an earlier notice of a work was handled (`uncertain`), the state is `away`.** Registering does not work either, until that notice is handled.
- **A photo of the QR code is a secret too.** Whoever has it can connect on the same network.
- **The encryption is between the phone and the PC.** After that, the words, the text of the note and the photos go through the AI chat to the AI service and stay in the chat's history.
- Other programs that run under the same account of this computer are not kept out. This is the same for the other files of AIC.

## 8. What was checked and what was not

The port, the encryption, replay, limits, states, registration and the tool are tested with a test phone on this computer (`phone/test-client.ts`) and a real `aic bridge` process. The Codex side is tested with the real core and the code of the watcher against a fake Codex server. Not checked:

- Requests and answers between a real Codex and a phone. It is also not known whether a woken Codex asks for permission at each `phone_request`.
- macOS and Linux.
- Windows Firewall asking about or blocking the new port. Cancelling the first dialog can make a blocking rule, and then it does not ask again.
- Wi-Fi that keeps devices from talking to each other, such as guest networks. It cannot work there.
- The limit of 16 connections in all. The tests see only the limit for one address.
- Rotation data in photos (EXIF). `crop` does not apply it, so the app has to send an upright JPEG.

## 9. Where the code is

- `packages/core/src/phone/message.ts`: seals and opens one message. `link.ts`: the port, `phone-link.json`, limits, replay. `requests.ts`: states, files and times of requests. `phone.ts`: joins these with the receiving chat. `tool.ts`, `guide.ts`: `phone_request` and how to answer.
- `packages/core/src/host/server.ts`: `/api/phone`, the `phone` notice, and moving the registration in `windows.onTaken`. `packages/core/src/auth/auth.ts`: `phoneAddresses`, `phonePeerAllowed`.
- `packages/core/src/activity/wake-words.ts`: `phoneWakeText`. `packages/cli/src/bridge-wake.ts`, `watch.ts`, `watch-codex.ts`: waking for a phone request.
- `packages/host-ui/src/host.js`: the phone window.
- Tests: `packages/core/src/phone/message.test.ts`, `packages/core/src/phone/requests.test.ts`, `tests/e2e/phone-link.test.ts`, `tests/e2e/phone-codex.test.ts`, `packages/cli/src/watch-codex.test.ts`, `tests/browser/phone-connect.check.mjs`.

## Decision records

- [999 section 4.1](../history/999_decisions.md): the phone app connection works only at home, inside AIC itself, on an encrypted port of its own
