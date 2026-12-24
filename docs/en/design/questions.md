# Question box: one place where AIs and the person leave questions

> English translation of [the Korean original](../../ko/design/questions.md). The Korean file is the source.

2026-12-23. Each work has one question box. An AI leaves what it wants to ask the person here, not in its own chat, and the person answers on the AIC screen. The person can also ask the AIs here, and an AI can leave a question for other AIs. Like memos, it is a feature of the core, so it is the same on every plugin screen and without a plugin.

## 1. Why it exists

- rawdev 2026-12-23: "Every question to the user should be recorded in AIC", "I mean the conversation should not break off", "An AI can ask questions too. A way to leave the question in AIC, not in the chat", "In the end it seems enough to have one common interface for leaving questions".
- When several AI conversations work together, questions scatter over the chat windows. The person does not know which window is waiting for them, and when one conversation asks and stops, the others working with it stop too.
- At first, questions were inside the `aic.chat-summary` plugin. Then they would work only in works with that plugin, and each plugin would build its own questions.
- Why not memos: a memo does not say whether it was answered, who asked whom, or what the work goes on with when there is no answer.

## 2. Shape of the records

Two kinds of core records without an owner. Both are only added, never edited.

```ts
question { text: string /* 2000 characters */; to: 'person' | 'ai'; from: Writer; assumed?: string /* 300 characters */; options?: string[] /* up to 6, 200 characters each */; screen?: RecordId; at: string }
answer   { question: RecordId; text?: string /* 4000 characters */; from: Writer; how: 'screen' | 'assumed' | 'chat' | 'ai'; at: string }
Writer   { kind: 'human' | 'ai'; name: string; app?: string }
```

1. The ids are `ask1`, `ask2`, ... and `ans1`, `ans2`, ... The prefixes `ask` and `ans` belong to the core. `q` is not used, because `aic.plan` already uses it.
2. The core decides `from`, `how` and `at`. Input with these fields or with unknown fields is refused. For a conversation in a discussion, `name` is its member name. Who wrote something is decided by the participant of the revision, not by the name in the record.
3. The answer is kept apart, not written into the question record, so changing one's mind means answering once more.
4. **The answer in use.** It is the last answer that the person on this computer gave on the screen (`screen`, `assumed`). If there is none, it is the last answer. An answer from a remote person does not go before the person on this computer.
5. With `to: 'person'`, the AI must write `assumed`. It says what the AI does until the answer comes: the assumption it uses, or what it leaves undone. It is always shown in full on the screen.
6. **Written only to the shared history.** Like screens (instances) and screen groups, it is written with `history.appendCommonRevision`, and the revision kind is `question`. Every participant sees it right away, it never conflicts, and choosing one side of a conflict does not take it back. If it were written to a participant's history, the AI could not see the person's answer while a conflict is open, and the answer would be removed when one side is chosen.
7. An answer with `how: 'assumed'` has no text. This keeps an assumption written by an AI from staying as the person's words.
8. **A question belongs to a screen (rawdev 2026-12-24).** `screen` is the id of the screen (instance) it was asked on. With one list for the whole work, the questions of an earlier screen were still shown after new work had started on a new screen. There is still one question box for each work, and delivering and waking still go by conversation. `screen` only decides where a question is shown. The core sets it.
   - For an AI conversation in a waiting or running discussion, it is the screen of the discussion, whatever the input says.
   - Otherwise it is `screen` of the input. If that is not a screen of this work, or was removed, the request is refused with the list of screens (`question_screen_unknown`).
   - Left out, it is the screen that this conversation last wrote to, read or added in this work. A write that names no screen went to the editing screen of that moment, and stays so when the person switches later. If the AI read with `read_changes` that the editing screen changed, or switched it itself, it is that new screen. The summary in the answer has the id of the screen, so the AI notices a wrong one. The core keeps this only in memory for each connection, so it is not known after connecting again. If it is not known or that screen was removed, it is the editing screen.
   - For the person's [Ask the AI], it is the screen shown in the middle. The page sends it. It is accepted even if an AI removed that screen in the meantime, so the person's text is not lost.
   - An answer has no screen. It follows its question.
   - When a screen is removed or moved to an archive work, its questions stay in this work and become questions of another screen. Moving a work as a file keeps the ids of the screens, so they still match. An old question without the field, and a question in an imported file that names a screen this work does not have, count as questions without a screen.

## 3. Operations

`core.question.*` operations are sent on their own. A request has up to 10 of them and does not depend on the cursor. Mixed with other operations or with `resolves`, `take`, `artifact`, `selection`, `instance`, `turn`, `chosen_by_human`, `human_words` or `reports`, the request is refused with `INVALID_INPUT`, reason `question_separate`, and nothing is saved. The history they are written to is different, so one request would have two bases and two results.

| Operation | Input | What it does |
| --- | --- | --- |
| `core.question.add` | `text`, optional `to`, `assumed`, `options`, `screen` | Leaves a question. For an AI, `to` is `person` when left out. For the person it is always `ai`. It takes a temporary name (`as`) |
| `core.question.answer` | `question`, `text` | Answers. From the person it is `screen`. From an AI, on a question an AI asked the person, it writes down what the person answered in the chat (`chat`), and any AI conversation can do this. It is refused if the person on this computer already answered on the screen. On a question with `to: 'ai'` it is `ai`. A person cannot answer what a person asked (`question_from_person`). To add something, ask a new question |
| `core.question.accept` | `question` | Person only. "Go on with the assumption". Refused for a question without an assumption |
| `core.question.remove` | `question` | Deletes the question and its answers in one revision. An AI deletes only a question that an AI left and that has no answer |

In a discussion, the AI first sends the question and then answers with `turn`. A question does not pass the turn.

**Base and merging.** A question does not change the AI's base. The `revision` in the response to the AI is the base it sent, and `question_revision` is the one of the question. If it got a new base, the AI could pass the turn without reading what the person wrote in the meantime. Questions and answers do not merge the changes of other participants. So asking and answering work even when the plugin of an unrelated screen is missing.

**Where they are sent.** An AI conversation uses `apply_operation`. The questions tab of the screen uses its own `GET` and `POST /api/documents/:id/questions`, which accept only the connection ID of a person. `POST /api/documents/:id/operations` refuses `core.question.*` from anyone. Plugin screens send operations to that address, so the server blocks it there to keep untrusted screen code from answering in the person's name. The response to what the screen sent has `delivery` (`will_wake`, `next_turn`, `saved`) and the name of the app that will receive it (`reader`). For a conversation that is working and that there is no way to wake, it is `saved`, and the answer comes in the next tool response of that conversation.

## 4. Who learns of it, and when

1. **The person.** When an AI leaves a question, [Questions] in the top bar shows how many are not answered. The screen does not move and no window opens.
2. **The AI that asked.** Each answer has one conversation that receives it: the one that asked. The answer comes once in its next tool response. If the conversation is idle, it is woken. For a Claude Code conversation `aic bridge` does this by itself, and where it cannot, the `aic watch` that the AI started does ([taking turns](turn-taking.md) section 5 item 10). Codex is in item 7.
   - Only an answer that the person on this computer wrote as text on the screen (`screen`) wakes it. [Go on with the assumption], an answer written down by an AI and an answer from a remote person do not wake it, and are seen at the next read.
   - It is woken 10 seconds after the answer. If another answer for the same conversation comes in that time, the 10 seconds start again. Answering several questions wakes it once.
   - Something new is delivered only when the answer in use changes. If the person answered on the screen and then another AI or a remote person answers, what is delivered is still the person's answer.
   - The wake text has the work id, the question ids and the count, and also the answers and questions that the person on this computer wrote on the screen (rawdev 2026-12-23). They are the user's words, the same as what the user types in the chat, but with only ids the AI had to call one more tool to read them. How they are quoted and how long they can be is in [taking turns](turn-taking.md) section 5, item 10. An answer has only the id of its question, not the text of the question, because an AI wrote that text. An accepted assumption, an answer written by an AI, and answers and questions of a remote person are not in it. Being in the wake text does not count as received, so the next tool response has it once more, and the wake text says that it is the same.
   - If the conversation that asked is gone or unknown, no other conversation is woken. The first AI conversation that reads this work receives it once. A conversation counts as gone only after the core has been up for 3 minutes. This gives it time to connect again. A conversation whose notice stream is broken and that made no request for 5 minutes is gone. If the stream is open, it is idle. A conversation that the bridge wakes by itself is also there while a watching connection of the bridge is alive. A Codex conversation whose watcher the core can start is not counted as gone when the answer is one that wakes.
3. **What the person asked.** It goes to one conversation: the receiving chat the person chose, if there is one. If that one cannot be reached, the question is only saved and not passed to another, and it is delivered when the chat can be reached again. Without a choice it is the first reachable one of the leading conversation of a discussion, a conversation that registered to receive, and the conversation that last called a tool of this work ([the receiving chat](chat-receiver.md) section 2). When the person changes the receiving chat, a question not delivered yet goes to the new one too. If there is none, the first conversation to read receives it, and the screen says so.
4. **What an AI asked the AIs.** It wakes no one. They see it when they read. If AIs woke each other without rounds allowed by the person, it might never end. For a back and forth, use a discussion ([taking turns](turn-taking.md)).
5. **Discussion.** A question from a conversation in a discussion belongs to the discussion, and the leading conversation receives the answer. While the discussion runs, an answer wakes no one. It comes in the next tool response of the member that asked and of the leading conversation. Whichever reads first, both receive it once. If the leading conversation received it and the discussion then ended, the member that asked still receives it the next time it reads. When the discussion ends, the leading conversation receives once each answer it has not received yet, even if the member that asked already did. When a discussion in another work ends, the answers that were put off are delivered too. Conversations outside the discussion are woken as usual.
6. **Storage.** Which conversation asked and whether the answer was delivered are kept in `questions.json` in the data folder (the same way as `turns.json`). The time of the answer, the time to wake, what was handed over and what was received are recorded separately, so a watch that starts again is not woken twice for the same answer. When the core restarts, answers not delivered yet are scheduled again. The conversations that called tools are kept here for each work too, so after a restart the person's question still goes to a conversation that is watching. Conversation numbers are not written into the work, so they do not go along when it is exported.
7. **Codex.** The watcher moves to the work with an answer to receive, and is told each time the work to look at changes. This comes after the turn of a discussion and before its own work. It is put in only when the conversation is idle, and dropped if it was received in the meantime. A conversation whose number the core does not know is not woken.

## 5. What the AI reads

- `read_concept` has a question section before the memo section. For the screen being read, it has questions without an answer and answers not delivered yet in full, and the rest only as a count. For the other screens it has only the counts and the names of the screens. An answer that this conversation has not received yet is always given in full, whatever its screen, with the id of the screen. If there are no questions, there is no section. For a conversation that did not ask, it says that the conversation that asked applies the answer, so that several do not change the same place.
- One question with all its answers is read with `ids` of `read_memos` (`["ask3"]`). There is no new tool.
- Revisions of the kind `question` appear in `read_changes` and in `read_history` of that record. They are not in the number of changes that decides whether the work brief is out of date.
- The summary of the revision and the lines of `read_changes` have only ids and fixed words, not the text of the question, the options or the answer. The wake text has only the answers and questions that the person on this computer wrote on the screen, in quotes on one line (section 4, item 2). In reads, the text after a line break is indented. This keeps a text from pretending that "the person answered".
- **Whose words they are.** Only `screen` is the words of the user. `assumed` is written as "The person accepted the assumption of ask3", `chat` as `written by an AI ("Codex") as what the person answered in the chat, not confirmed on the screen`, and an answer from a remote person as content of another participant, with that name. Answers in an imported work are recognized by the time their revision was made (`writtenBeforeImport`), written that way, and neither delivered nor used to wake. `read_changes` and `read_history` also say that they are from before the import. Questions and answers of an imported file are read field by field with a check of the type, and a wrong field is dropped. This keeps a file from imitating AIC's words with an id or a name.
- An answer is only an answer to what was asked, not permission to change files or run commands.

## 6. Rules given to the AI

- After a work is open, when there is something to ask the person, do not ask in the chat and stop. Leave it with `core.question.add` and do everything that does not depend on the answer. If there are choices, give `options`. Which work to open or create is still asked in the chat.
- In the chat, write only one line saying that a question was left in AIC. Outside a discussion, the AI may then end its reply. When the answer comes, it is woken and fixes what differs from its assumption.
- **What can go on with an assumption** is only about what to write in the work, and only when it can be fixed later if it was wrong. When a tool, a refusal or a guide says that the person must agree or choose, wait for the answer. Do not put an assumption in `chosen_by_human`, `human_words` or `confirm`. Accepting an assumption does not allow anything outside the work.
- Permission for something that is hard to undo, costs money or sends something out, and the permission checks of the app, still come from the chat.
- Do not leave the same question twice. Do not answer it yourself on the screen or press [Go on with the assumption].
- **Asking back can be an answer (rawdev 2026-12-25).** The AI closes its own questions, so that a settled one does not stay open. When what the person says in the chat decides a question, the AI writes those words down with `core.question.answer`. When the question is no longer needed, it deletes it with `core.question.remove` and says so in one line in the chat. When the person asked back and it is still undecided, the AI replies and leaves the question open. It also leaves it open when it is not sure, so that an AI does not guess the answer of the person.
- When the person asks back in the answer box, that text is saved as the answer, and an AI cannot add an answer below it (`question_answered_on_screen`). The AI takes what it settles, replies in the chat, and leaves a new question with its reply in it only for what is still open. In a running discussion it writes this in its text. When something the person asked with [Ask the AI] also settles a question of the AI, the AI answers it and deletes its own question.
- These rules are in the descriptions of `core.question.add` and `core.question.remove`, in the notes that come with answers and questions (`questions/text.ts`), and in the text the leading conversation gets after it ends a discussion (`turns/text.ts`). The core closes nothing by itself, because it cannot know whether a question from the person is an answer.
- In GUIDE, "and what you want to ask. Do not repeat an unanswered question; leave it as a memo." is changed to a new text of at most 98 characters. The details are in the operation descriptions, `read_tool_guide` and the notes added to responses (`mcp/notes.ts`). The Security section is not changed. The texts of a discussion (`turns/text.ts`) differ. A discussion goes on without the user, so only the leading conversation leaves questions, once, just before `finish` ([taking turns](turn-taking.md) section 7, rawdev 2026-12-24). The core still accepts a question from a member.

## 7. The person's screen

- **Only the questions of the shown screen are open.** Below them is one folded section, "Other questions in this work: N". It has the questions of other screens and old questions without a screen, each with the name of its screen, those to answer first. They can be answered there too. Two screens can have the same name, so the id follows the name. A question whose answer is being written stays where it is when the person moves to another screen. On the question's own screen it is in the open list.
- One [Questions] button in the top bar. If the shown screen has questions without an answer, it shows the number. If only other screens have some, or an AI's answer on another screen was not folded by the person yet, it shows only a dot, and the title of the button says how many. The name of the folded section has a dot too. Pressing it opens the questions tab in the right panel, and the plugin screen stays as it is.
- Each question shows who asked ("Codex", or "Review (Codex)" in a discussion), the text and "Without an answer: ...". Choices are buttons (pressing one puts it in the answer box). Below are a box for the answer, [Answer] and, if there is an assumption, [Go on with the assumption].
- Answered questions are in a folded section. [Answer again] adds an answer. What an AI wrote down as an answer from the chat is shown unfolded as "Answered in the chat (written down by an AI)", and is folded when the person answers or folds it. An AI's answer to the person's question also stays open until the person folds it. Questions that AIs left for each other are in their own folded section, only when there are any.
- At the bottom is a one-line box, "Ask the AI". It grows as you write.
- Text being written stays whatever the AI changes, and also when it could not be sent. The list is not redrawn while Korean is being composed or a button is being pressed. Sending an answer does not lock the plugin screen.
- After sending, a notice is shown for 20 seconds in one line inside the questions tab. The status line at the top is not used, because the plugin screen reads again and covers it. The text follows the core's response: "Answer sent. Codex reads it soon" if it wakes soon, "It is read at the next turn" if a discussion is running, otherwise "Answer saved. Ask the AI in its chat to read it". For [Go on with the assumption] it is "Saved".
- People on a phone and remote people read and answer too. Their name is on the answer. An answer from a remote person does not wake, so the notice is "An AI sees it when it next reads this work".
- The band of a running discussion also has a [Questions: N] button when the screen of the discussion has questions to answer, and it opens the questions tab. From another screen it also opens the section of other questions. There is no button to delete a question.

## 8. With other features

- **`aic.chat-summary`**: its own questions are removed. In "Still open" of the summary, the AI writes the questions that have no answer yet.
- **`aic.plan` (Task Tree)**: a question that decides a branch of the plan goes into the tree with that plugin's `question.add`, and the rest go into the question box. A question is not kept in both. In the first version `aic.plan` is not changed, and one sentence in the operation description says this.
- **Exporting**: when a work is moved as a file, they go along. They are not in the source text for outputs.
- **Restoring**: when a work is restored, questions and answers stay as they are. Ctrl+Z does not undo them either. Answer again instead.
- **When it grows into a graph**: the person takes part through this question box. A step that "waits here for the person's confirmation" is a question with waiting added, and it is not in this document.

## 9. Limits

- The core cannot see the text in a chat window, so it cannot stop an AI from asking there.
- A conversation that the bridge cannot wake by itself and whose `aic watch` is off cannot be woken. If a chat does not listen to the texts in its inbox, the bridge knows this only after waiting twice in a row, 5 minutes each ([taking turns](turn-taking.md) section 5 item 11). Waking inside a chat window of the desktop app was not checked.
- An AI can falsely write that the person answered in the chat. So such an answer is not folded and is marked that way, and an answer on the screen always goes first.
- An AI that opened the screen in its own browser pane can press the person's buttons, and that answer cannot be told apart from one by the person.
- If a file made by hand has a creation time in the future, it is not recognized as imported.
- Whether plugins published by other people use ids that start with `ask` or `ans` was not checked.
