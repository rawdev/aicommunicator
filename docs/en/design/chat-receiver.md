# The receiving chat: which AI conversation gets what the person sends from the screen

> English translation of [the Korean original](../../ko/design/chat-receiver.md). The Korean file is the source.

> 2026-12-23, decided by rawdev: "이것을 명시적으로 하는게 좋을 듯해" (it would be better to make this explicit), "만들기" (build it), "AI가 직접 참여를 결정하게도 해. AI가 AIC에 요청하면 AIC에서 등록하는거야" (let the AI decide to take part by itself too; the AI asks AIC, and AIC registers it). This document replaces the choice of the receiving conversation in [taking turns](turn-taking.md) section 5 items 8 and 12.

## 1. What was decided

- What the person sends from the screen of a work goes to **one conversation**. The screen always shows which one.
- The person can choose the receiving conversation. Then only that one receives. If it cannot be woken, the notice is **not passed to another conversation**, and the screen says so.
- Without a choice it is automatic. Automatic can pass on, but it shows to whom and why.
- An AI registers itself in a work by asking AIC (`join_work`). The person has nothing to paste or allow. An AI cannot change what the person chose.
- An AI can also take a free role of a discussion that waits for its start. Only the person still presses [Start].

This is about three things: a **selection** the person sent, a **switch proposal** that needs the AI's answer, and a **question of the person** in the question box. The rest (a turn in a discussion, an answer in the question box, a cursor passed on, the result of a start) has its receiver from the beginning and stays as it is.

## 2. Who receives

1. **The conversation the person chose.** If there is one, only that one. This holds during a discussion too, before the leading conversation.
2. Without a choice (automatic), while a discussion waits or runs and its leading conversation watches this work: **the leading conversation**.
3. **A conversation that registered to receive.** The latest of those that called `join_work { receive: true }`.
4. The conversation that **last called a tool** of this work.

In items 3 and 4, a conversation that has no way to receive is passed over. The waiting times and conditions (15 seconds, at once for a closed chat window, 30 seconds after the core starts, 2 minutes after `aic watch` ended) are those of [taking turns](turn-taking.md) section 5 item 12. The receiver is chosen when the notice arises. A conversation that registered to receive and then closed does not get questions of the person either, even a Codex conversation whose watcher the core could start.

- This rule applies in the same way to `aic bridge`, `aic watch` and the Codex watcher. Before, Codex conversations and conversations with `aic watch` always received too, so one thing sent could wake two.
- When the Codex watcher put a notice in but the conversation did not take it within 60 seconds (`uncertain`), what was already handed over belongs to that conversation for 2 minutes. Passing it on at once would wake two for one thing. What arises after that goes to another conversation.
- The watching of a chosen conversation covers all works where the person chose it, without a limit. No other conversation receives there, so leaving one out would mean that nobody receives it.
- A conversation without a known number (an older bridge, `aic watch` without `--chat`) cannot be chosen. If the receiver is known and is not this conversation, it gets nothing. Only when no receiver could be found does it get the notice as before. This prevents that nobody receives it.
- The rule that hides a notice from the members after the `aic watch` of the leading conversation received it and ended (section 5 item 8) stays as it is in automatic.
- **An AI on another computer**: it is not in the list. In automatic nothing changes. While the person has chosen a conversation, it does not get what the person of this computer sends. What a person on another computer sends is as before.
- This decides only the waking. A conversation that was not chosen still reads it with `read_selection` when the person says in the chat "read what I sent from the screen".
- When the person chooses or changes, selections and proposals not read yet, and questions of the person not delivered yet, go to the newly chosen conversation. If the earlier conversation was already woken, both may see the same thing. A text that was put in cannot be taken back.

## 3. An AI registers itself: `join_work`

```ts
join_work { document: string; name: string; receive?: boolean }
→ { ok: true, you: { name, receives: boolean }, receiver: { name, chosen_by: 'person' | 'auto' } | null, chats: { name, app }[], note }
```

- `name` is a short name by which the person knows which chat window it is ("Document cleanup"). 1 to 30 characters, one line, in the person's language. Control characters and names without a visible character are refused. The name is stored in composed form (NFC). Names that differ only in decomposed Hangul, invisible characters, the number of spaces, or upper and lower case are the same name. A name that another conversation of the same work uses is refused, with the names in use. The name of a conversation that is already closed can be used again. Calling again changes the name.
- Calling a tool is enough to be in the list. `join_work` gives a name and asks to receive.
- `receive: true` is item 3 of section 2. An AI uses it by itself when it judges that it is the conversation working with the person in this work. `false` takes it back. Left out, it stays as it is. If the person chose another conversation, the registration works, but `receives` is false and the note tells why. The AI does not try to change that.
- Only Claude Code and Codex conversations on this computer. A remote one is refused with `join_remote`, and one without a known number with `join_unknown_chat`, with what to do.
- For a work that does not exist it is refused with `TARGET_NOT_FOUND` and nothing is written. Calling another tool on such a work leaves nothing in the list either. Work ids are made in order, so an entry left behind would belong to the work that gets that id later.
- The note says separately whether this conversation receives and whether AIC can wake it now. If it is the receiver but cannot be woken, the note gives the `aic watch` command. If another conversation still has a selection not read yet, it says that this one receives from the next one on.
- It does not change the content of the work, the revision or the cursor.
- When to call it: when a conversation that is not registered calls `describe_document`, the answer says so in one line. The instructions (GUIDE) do not get longer.

**A free role in a discussion.** With only a name and no code, as in `turn { do: 'join', as: '<name>' }`, a conversation takes a role that **nobody has taken yet** in a discussion that waits for its start. If somebody has it, or the user named a chat for it ([taking turns](turn-taking.md) section 6), the request is refused. A line with a code (one the person pasted) replaces the conversation as before. So the person can give a role that an AI took by itself to another chat at any time. The conversation that asked for the discussion cannot take one. A conversation outside the discussion that reads a work with a waiting discussion is told the names of the free roles and how to take one, in the note of `turn`. A role for a new chat that the asking AI opens ([taking turns](turn-taking.md) section 6) is not among them, so that no other chat takes it first. The new chat takes it with only the name. No other conversation is woken to be asked, because before the start nothing is sent to any AI. The confirmation window shows "The AI joined by itself" on a role taken this way.

## 4. Storage

`receivers.json` in the data folder (`format: 'aic-receivers/1'`). For each work it has the name of the storage, the work id, the time the work was created, the conversation the person chose, the numbers and names of the registered conversations, the time each asked to receive, the numbers shown for conversations without a name, and the part of each in its last discussion (the role and [its job](discussion-teams.md)). It is written in the same way as `turns.json` and does not go along with an export. It is deleted when the work goes to the trash, when its storage is removed, or when another work has the same id. The choice and the names stay after a restart of the core. The watchers of chosen Codex conversations are not all started with the core. One is started when the person of this computer opens the screen of that work, or when someone sends something from the screen.

**The part in a discussion** is `part: { leads, role, at }`. `at` is when that discussion started, and `role` is null for the conversation that led. It is written when a discussion starts, whether an AI asked for it or the person opened it on the screen. A declined request changes nothing. In one work, one role belongs to one conversation: when another one takes the role, the part of the earlier one is cleared. Conversations that are not in the new discussion keep theirs. An old file without this field is still read, and if only this field is damaged, only the field is dropped. It is used to put the same chats into the next discussion ([writing in turns](turn-taking.md) section 6) and for the name of a conversation (section 6).

The number of a Claude Code conversation stays the same when the same chat is opened again ([discussions](turn-taking.md) section 4). So the choice stays when the person closes the chosen chat window and opens it again. If the number changed, after `/clear` or because Claude Code gave no session number, the person chooses again. Registering with the same name does not take over the choice, because an AI could take what belongs to another by using its name.

## 5. API

`GET /api/documents/:id/receiver` and `POST /api/documents/:id/receiver { chat: string | null }` (null is automatic). Only the person of this computer. An AI is refused with `person_only`, a remote person with `local_only`. The answer of POST is the same as that of GET. On a change, `event: receiver` is sent only to the screens on which the person of this computer has that work open. Connections of an AI or of another computer do not get it.

The answer is a `ReceiverView` (packages/protocol). It does not carry the number of a conversation. It gives a short key (`id`) that is made differently for each work. The answer to sending a selection (`concept-selections`) also carries the same `receiver` for the person of this computer.

Each conversation has `last` (its part in the discussion that started last in this work, or null if it was not in it) and `title` (the title of the chat window, or null if it is not known). `title` goes only to the screen of the person of this computer. It is not given to an AI (the answer of `join_work`, the wake texts, MCP) or to a person on another computer, and it is written to no file or log. The answer of `join_work` has only the names.

## 6. The person's screen

- One button in the top row: "Goes to: Document cleanup (auto)". When there is little room the text is shortened and the title shows it. Its width is always the same, so the buttons next to it do not move when conversations come and go. It is there as long as a work is open.
- Before, there was a separate eye icon next to it, and a red text scrolled in the news line at the top when notices were off. Both are gone and this one button took their place (rawdev 2026-12-24 "합치기", merge them). Since `aic bridge` wakes conversations by itself, "off" only means that no conversation has this work open, which is normal while the person just looks at it. The eye stays only on remote screens and with old cores, which cannot read the receiver ([host screen](host-screen.md) section 6).
- The texts when no conversation of the list receives are below. The warning color is used only when a conversation should get what is sent but cannot be woken. The decision uses both `ReceiverView` and the activity (`GET /activity`) (`receivingState` in `host.js`).

| When | Button | Color |
|---|---|---|
| No AI has this work open | Goes to: no one. If the AI is at another work, the title and the list name that work | normal |
| The conversation that leads a discussion receives, but it is not in the list because it has not used this work yet (`why` is `leads_discussion` and `receiver` is null) | Goes to: the chat that leads | normal |
| An AI that is not in the list is watching (an AI on another computer, a conversation without a known number) | Goes to: <the name of that AI>, or "an AI not in the list". The title and the list say that it gets only selections and screen-switch proposals, not questions | normal |
| An AI on another computer was woken and is working, so it is not watching for a moment | Goes to: no one (AI is busy) | normal |
| The connection of a conversation is being checked | Goes to: no one (connecting) | normal |
| Conversations have this work open but none can be woken. The same when the conversation automatic chose (`receiver`) cannot be woken: for 30 seconds after it starts, the core still chooses such a conversation because it may come back. If another conversation can receive then, it is passed on soon, so the button shows the connecting state | Goes to: no one (asleep) | warning |
| The chosen conversation cannot be woken | The chosen chat cannot be woken | warning |

- When no conversation of this computer has this work open (no one, or an AI on another computer works or watches), pressing the button shows what to do below [Automatic]: what is sent is saved, and to have an AI get it right away, say `Open the AIC work "<title>"` in an AI chat, with [Copy].
- The line of a conversation that cannot be woken says what to do. It names `aic watch` only for a Claude Code conversation, where turning it on helps. For Codex it adds the reason the watcher left (`note`, without the number of the conversation). For an app that cannot be woken it says to ask in the chat after sending.
- Pressing it opens the list. At the top is [Automatic], with the receiving conversation when it is automatic now. Below, each conversation has its name and app, its state (receives at once, checking the connection, cannot be woken, closed), the last time it used this work, and its role in a discussion. The one used last is at the top. A closed conversation is shown only when it is the chosen one. A conversation without a known number is a line that cannot be chosen, with the note that it can be chosen after the chat window is opened anew. A conversation that cannot be woken can be chosen too, with the note that it receives when it connects.
- **The name of a conversation (rawdev 2026-12-24).** It is chosen in this order: the name the AI wrote with `join_work`, the role in its last discussion, the name of the app. If the name the AI wrote is only the name of an app with or without a number ("Claude", "Codex", "ChatGPT", "Claude 2"), the role comes first, because such a name does not tell which chat window it is. A role is not used if it is itself only the name of an app with or without a number, if it is the same as the name another shown conversation wrote, or if another conversation has that role now in a waiting or running discussion. Two conversations never get the same name. The stored names do not change. Without a name and a role it is "Claude Code", or "Claude Code 1" and "Claude Code 2" when there are two or more of the same app. The number does not change within a work. The button, the list, the question box, the lists of a discussion and the answer of `join_work` all use this name.
- A line of the list also has, in small text, the role in the last discussion if it is not the name already ("Role in the last discussion: Review", or "Led the last discussion") and the title of the chat window ("Chat title: Table design"). If its part in the current discussion is the same, the part in the last one is left out, because a running discussion is already noted as the last one when it starts.
- **The title of the chat window.** This is the title the person sees in the app. The core reads it from files the two apps keep (`activity/chat-titles.ts`). For Claude Code it is `name` in `<CLAUDE_CONFIG_DIR or ~/.claude>/sessions/<process number>.json` (seen with 2.1.355). For Codex it is `thread_name` in the last line with the same full conversation number in `<CODEX_HOME or ~/.codex>/session_index.jsonl`. **Neither file is documented by its app.** A new version of an app may move them or change their shape. If a file is missing, cannot be read, has another shape or is far too large, there is no title, and only the role and the name are shown. If a file cannot be read for a moment because the app is writing it, it is read again the next time. It causes no error and does not stop the person from choosing. An older bridge does not send the process number, so its chat has no title. A file is read again only when it changed, and is never written. A title is made one line, without characters that cannot be seen, and at most 60 characters long. A title that is only the text AIC filled into a new chat does not tell chats apart, so it is not used, also when the app shortened it. The Korean text starts with the name of the work. If it is cut before the name ends, it cannot be told from a text the person wrote, so it is shown. Only a core started with `aic` reads these files.
- After sending a selection: "Document cleanup (Claude Code) receives it". When automatic passed it on: "Codex receives it. Document cleanup (Claude Code), used last, is closed". When the chosen conversation cannot be woken: "The selection is saved, but the chosen chat cannot be woken. Change the receiving chat", with a button that opens the list. A change within 38 seconds after sending is shown too. That covers the first 30 seconds after the core starts and the 5 seconds between its checks.
- When something is sent and no AI gets it now, the screen says so at that moment: "The selection is saved. No AI chat gets it now. In a chat, ask the AI to open this work", with [Show how], which opens the list. It is used for a selection, a selection in the text of an output, a question, and a proposal to switch screens that waits for the AI. It is not shown when an AI gets it or when the screen does not know who gets it. Questions go only to conversations in the list, so when only an AI outside the list is there, the screen says that this AI does not get questions.
- Choosing and changing is not content of the work, so undo does not cover it.

## 7. What it does not do

- The screen does not call a conversation that has never used this work. The person asks the AI in that chat to open the work.
- One thing sent is not given to several conversations. For several opinions, use a discussion.
- A name is what an AI wrote, so it proves nothing. The core decides the kind of app.
