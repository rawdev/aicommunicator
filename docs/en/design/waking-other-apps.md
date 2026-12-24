# Waking other AI apps: Grok Build and Antigravity

> Decided by rawdev on 2026-12-24: "내가 grok이 없어. 이 내용은 문서에 남기기로 하자. 필요한 누군가가 개발하게" (I do not have Grok. Let us keep this in a document, so that someone who needs it can build it). Nothing here is built yet. This document is the research and the to-do list for the person who builds it.

AIC wakes idle Claude Code and Codex conversations by itself. Other AI apps can connect through MCP and read and edit a work, but they do not wake when the person sends something from the screen or when their turn comes in a discussion. This document says what is needed to add Grok Build and Google Antigravity.

**How far this was checked.** On 2026-12-24 we only read the official documents, the public source and the issues. We did not run either app. Both change often, so start with "Check first" below before you build.

## 1. How waking works now

| App | How | Code |
|---|---|---|
| Claude Code 2.1.327 or later | `aic bridge` puts a short text into the inbox of the conversation | `packages/cli/src/bridge-wake.ts`, `claude-inbox.ts` |
| Claude Code (spare way) | The AI runs `aic watch` in the background, and the app calls the AI again when the command ends | `packages/cli/src/watch.ts` |
| Codex | A watcher started by the core puts notices into the conversation with `codex queue` | `packages/cli/src/watch-codex.ts` |

A new app needs something like one of these three. Either a program outside can put a text into a conversation, or the app calls an idle AI again when a background command ends. The rules of waking are in [taking turns](turn-taking.md) section 5 and [AI tools](ai-tools.md) section 5.

## 2. Grok Build

### What we found

- **There is no documented command that puts a text in from outside.** We found nothing like `codex queue`. `grok -p "..." -r <session>` continues the session in another process. It does not wake the window that is open.
- **An idle conversation wakes when a background command ends.** The [background tasks document](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/20-background-tasks.md) says that commands and subagents start a new turn when they end, `monitor` on each line of output, and `/loop` on its timer. `aic watch` prints one line and ends, so it fits as it is.
- **Conversations can be told apart.** Grok gives `GROK_SESSION_ID` to the MCP servers and commands it starts ([source](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-mcp/src/servers.rs)). It can do the job that `CODEX_THREAD_ID` does for Codex.
- **The app name in MCP is `grok-shell-<server name>`.** It is `grok-shell-aic` when the server is registered as `aic`. This is in the same source file.
- **It also reads the MCP servers of Claude Code.** By default it starts the servers in `~/.claude.json` too. Someone who registered AIC in Claude Code may already see the tools in Grok. Check with `grok inspect`.
- **The source has a way for several windows to share one conversation.** Several clients connect by socket to one process called the leader, and a turn sent from one window shows in the others ([source](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/leader/mod.rs)). Connecting there may allow putting a text in from outside. It is not documented as a way for other programs to connect, so a new version may break it.

### Check first

None of this needs a code change.

1. See whether the AIC tools show in Grok, and have it read a work.
2. Ask the AI to run `aic watch --document <work id>` with `background: true` and end its turn.
3. Send a selection from the AIC screen. If Grok starts a new turn and calls `read_selection`, this way can be built.
4. See whether it still wakes after 5 and 30 idle minutes, and what happens when you send something while a turn runs.

### Order of work

1. **Know the conversation.** `aic bridge` tells the core `GROK_SESSION_ID`, and the core trusts it only from a connection on this computer. Choose a new prefix for the conversation number, such as `grok:`.
2. **Wake it with `aic watch`.** `wake` in `start_work` gives a command as it does for Claude Code, and the AI runs it in the background. With this, selections of the person and the question box arrive.
3. **Let it into discussions.** Change the places in section 4, so that members, the receiving chat and the question box know the new kind of conversation.
4. **Take the command away from the AI.** Look at connecting to the leader only after the steps above work.

## 3. Antigravity

### What we found

- **The app (Antigravity App) has one way.** A sidecar, a background program that the app starts, can send a text to an existing conversation with `agentapi send-message <conversation_id> <prompt>` ([sidecar document](https://antigravity.google/docs/sidecars/)). The document does not say what happens when the conversation is idle, running or closed.
- A sidecar inside a plugin runs while the plugin is on. One that is placed in the user's folder by itself runs only after the person turns it on. A sidecar in a plugin of the workspace folder (`.agents/plugins/`) does not run.
- **Using it outside a sidecar is not supported.** [Issue 1303](https://github.com/google-antigravity/antigravity-cli/issues/1303) quotes an answer that `agentapi` is internal and is not meant to be called directly. [Issue 2000](https://github.com/google-antigravity/antigravity-cli/issues/2000) asks for an official way to send a text from outside and is still open. If that comes, it is the simplest way.
- **The CLI (`agy`) does not run sidecars.** There is a report that sending with a hidden command of the CLI returned the answer to the sender and split the record of the conversation ([issue 2252](https://github.com/google-antigravity/antigravity-cli/issues/2252)). Do not use it.
- An open report says that a CLI conversation does not wake when a background command ends ([issue 977](https://github.com/google-antigravity/antigravity-cli/issues/977)). Whether the `aic watch` way works must be checked for each version.
- The conversation number is in `conversationId`, which hooks get, and in the environment variable `ANTIGRAVITY_CONVERSATION_ID`. We could not confirm that MCP servers get it too.
- Another public project built the same thing. The [waker sidecar of agent-bus](https://github.com/scottbaggett/agent-bus/pull/110) sends from inside the sidecar and never takes the token of the app out.

### Check first

1. With the smallest possible sidecar, send one line to an idle conversation and see whether a new turn starts.
2. Send to a conversation with a running turn, one whose window is closed and one that was deleted. Write down the exit codes and what happened.
3. See whether the app gives the conversation number to `aic bridge` in its environment. If not, a hook has to tell it.

### Order of work

1. Make an Antigravity plugin with a sidecar. The sidecar listens to the notices of the core and puts only what is for conversations of this app in with `agentapi send-message`. The logic is that of `watch-codex.ts`; only the sending differs.
2. Choose the prefix of the conversation number and change the places in section 4.
3. The person installs the plugin. If `aic setup` puts it in, it first shows what it turns on and asks.

## 4. What to change in AIC

Several places now assume "Codex or else Claude Code". A new app changes them together.

| File | What to change |
|---|---|
| `packages/core/src/cursor/cursor.ts` | `appKind`, `appTitle`: decide the kind of app from its name in MCP |
| `packages/core/src/host/server.ts` | `turnChatOf`: makes the conversation number (`codex:...`, `claude:...`). `isCodexChat` and `turns.unreachable`: decide whether that conversation can be woken now |
| `packages/core/src/host/start-guide.ts` | `WORK_CLIENTS`, `GUIDE_CLIENTS`, `wakeFor`: the way of waking that `start_work` gives. The headers that carry the conversation number (`CHAT_HEADER`, `CODEX_THREAD_HEADER`) |
| `packages/core/src/activity/receivers.ts` | `receiverApp`, and the shapes of numbers accepted when `receivers.json` is read |
| `packages/core/src/questions/delivery.ts` | The name of the app that read a question |
| `packages/core/src/turns/`, `packages/core/src/mcp/` | The texts that refuse a conversation without a known number, and the conditions of `join_work` |
| `packages/cli/src/bridge.ts` | Read the conversation number from the environment and send it as a header |
| `packages/cli/src/setup.ts` | `CLIENTS`: registering with `aic setup <app>` |

To avoid changing this list again for each app, we suggest first making one table that holds the name, the number prefix and the way of waking of each app.

## 5. Rules to keep

- **Use the wake texts that exist.** `turnWakeText` for a turn, `questionWakeText` for the question box, `selectionWakeText` for a selection. Never put the text of another AI into a wake text. The AI reads it with `read_changes`.
- **One notice wakes once.** Ask the core again right before sending whether the notice is still valid. When it is not known whether it was sent, do not send it again.
- **Send when the conversation is idle.** If a text sent during a turn interrupts the work in that app, wait until the turn ends.
- **Do not warn right after sending.** Codex took notices some seconds later. Wait 60 seconds before warning ([taking turns](turn-taking.md) section 5 item 4).
- **Do not turn off the permission checks of the app.** AIC never sets `--always-approve` of Grok or gives an approval in Antigravity for the person.
- **Do not let tokens and connection IDs out.** Use a local token of the app only inside a program of that app, and never write it in a file, log or screen of AIC.
- **Say so when a conversation cannot be woken.** Do not show a conversation as the receiving chat when it is not known whether it can be woken.

## 6. How to know it is done

- A selection sent from the screen, an answer in the question box, a cursor passed with [Allow] and a turn in a discussion all reach an idle conversation.
- The same notice never wakes it twice, also after the core restarts.
- With two conversations of the same app open, only the one that should receive wakes.
- A discussion of 3 rounds with Claude Code or Codex runs to its end.
- When the app is closed, the screen says that it cannot be woken.
- The automatic tests run without the real app. Follow how `packages/cli/src/watch.test.ts` makes a fake Codex.

If you want to build this, please say so first in GitHub [Discussions](https://github.com/rawdev/aicommunicator/discussions), so that two people do not build the same thing. Telling us only what happened when you ran the checks also helps. We add the results to this document.
