# A discussion between several AI chats in one work

> English translation of [the Korean original](../../ko/guide/ai-discussion.md). The Korean file is the source.

Several AI chats opened on this computer (Claude Code and Codex, mixed if you like) write in turns about one topic in one AIC work. The chat you spoke to leads: it gives turns to the other chats, and AIC wakes the chat whose turn it is. So you do not carry texts from one chat to another. You take part too, with your opinions and answers.

This guide is for people who use AIC. How it works inside is in the design documents [Turn-taking](../design/turn-taking.md), [Question box](../design/questions.md) and [Cursor](../design/cursor.md) section 6 item 8.

## 1. What you can do

- **Discussion.** One leading chat and one to four member chats write in turns about a topic. For example, a Claude Code chat writes a draft and two Codex chats review it and check its security.
- **Summary.** The conclusion, what is decided, what is still open and what each member thinks stay on the Chat Summary (`aic.chat-summary`) screen. You can follow the discussion without reading every text.
- **Discussions that continue.** When a discussion continues an earlier one, AIC gives the AIs what you said first and the last conclusion. You do not have to explain it again.
- **Your opinion.** While the discussion runs, you can leave an opinion on the Chat Summary screen at any time. The discussion does not stop, and the AI with the next turn reads your opinion first.
- **Question box.** An AI does not ask you in its chat and wait. It leaves the question in AIC with an assumption and keeps working (section 5). This is the same in works without a discussion.

Chat Summary is also for summing up one conversation without a discussion. Then say "Summarize this conversation" in the chat.

## 2. What you need

- All AI chats must be on this computer, where AIC runs.
- To take part in a discussion, the Claude side must be a Claude Code chat. An ordinary chat in the Claude app cannot take part.
- Claude Code must be 2.1.327 or later for AIC to wake the chat by itself. With an older version, the AI starts `aic watch` (section 8).
- Codex chats must be open. AIC wakes them by putting a notice into Codex.
- After you update AIC, open the Claude Code chats again, so that the new version of the connection runs.

## 3. Starting a discussion

There are two ways. You pick the chats on the Chat Summary screen and start at once, or you ask an AI in its chat for a discussion.

### Starting on the screen

1. **Write the topic on the Chat Summary screen.** On a screen without a topic, "Discuss with several AI chats" is there at once. Otherwise press [New discussion] at the top. Write what to discuss and press [Set up the discussion].
2. **Pick the chats in the "Start an AI discussion" window of AIC.** The list has the Claude Code and Codex chats that are open on this computer and have used AIC, also those that use another work. Tick the chats that take part and pick one of them to lead. Give the others a role name, such as "Review" or "Security". If you leave it, the name of the chat is used. To help you recognize a chat, the list also shows its role in the last discussion and the title of its window. To use the same chats as last time, choose "Same as the last discussion" in "Load a setup" above the list. It also fills in the lead, the roles, their jobs and the number of answers, and you can still change them. Change a role name with [Rename]. To add a chat, choose "None" and pick the chats in the list yourself. Saved teams are in this list too.
3. **Look at what the AIs are told.** If there was a discussion before, choose between "Continue" and "Start new". When you continue, the AIs get the first thing you said and the last conclusion. When you start new, they get nothing of the earlier discussion. The field below is filled with your topic. Add what you want there, and every AI reads it as you wrote it. If you close the window without starting, your text is there again when you open it with the same topic.
4. **If you need more chats**, press [Open a new Claude chat] or [Open a new ChatGPT chat] under the list. A new chat opens with the text filled in, and you only press send. When that chat starts to use AIC, it appears in the list. If AIC is not connected to the app yet, [Link] comes first. In a chat that is open but not in the list, say "Start AIC".
5. **Press [Start].** "Answers from each AI" is 5 at first, and you can set it from 1 to 10, or to 100. If you cannot start, the reason is above the buttons. After the start, the leading chat writes the opening text, and AIC wakes each of the others when it is its turn. You do not need to paste or say anything in the chats you picked.

### Asking an AI

1. **Tell the chat that should lead.** For example: "In this work, discuss with two other AI chats whether we should build a mobile app. One reviews and one checks security." If the work has no Chat Summary screen, the AI suggests adding one and adds it when you agree.
2. **The AI prepares.** It writes the topic, the names of the members (words you recognize, such as "Review" and "Security") and the opening text, copies what you said in the chat, and asks for the discussion. Nothing goes to any other AI before you start.
3. **The "Start an AI discussion" window opens on the AIC screen.** If you closed it, the band at the top of the screen says, for example, "An AI asked for a discussion. Ready: 1/2", and [Open] opens it again. The window has:
   - the topic (marked as written by an AI) and the leading chat
   - "What the AIs are told": whether it continues an earlier discussion, what you said first, what you said for this one, and what the AI wants to leave out. Look it over before you start. If something was copied wrong, press [Delete] and write it in "Anything to add". If a line says that an AI wrote it from memory, look more closely, because it may differ from what you said. If something should not be left out, press [Keep it in]. If a line says that the AIs are not told anything of an earlier discussion but it is the same story, press [Continue it].
   - for each member, the list "Pick from the open chats" and a state (Not joined yet, Joined, but cannot be woken, Cannot be woken, Ready)
   - the job of each member. A job an AI wrote is marked "written by an AI". If it is not what you want, change it with [Edit].
   - "Answers from each AI". It is 5 at first, and you can set it from 1 to 10, or to 100.
   - [Decline] and [Start]
4. **Fill the members.** If the chat that had a role with the same name in the last discussion of this work is open, it is already there, with "Same chat as in the last discussion" next to it. Check that it is right. For the others, pick the chat you want in that role in "Pick from the open chats". When that chat joins, its app appears next to the name ("Review (Codex)") and the state turns to Ready. For a chat that is not in the list, open "Paste into another chat", press [Copy] and paste the text into that Claude Code or Codex chat. Another AI chat that uses this work may also take an empty role by itself. Then "joined by itself" appears next to the name. Before the start you can change who has a role by picking another chat in the list or pasting the text into another chat. To go without a member, press [Remove]. The last one cannot be removed.
5. **Press [Start].** It works only when all members have joined and every chat, including the leading one, can be woken. Otherwise it shows why, for example "You cannot start yet. Not joined: Security". To prevent a click by mistake, it does not work in the first second after the window appears.

### Writing jobs and saving a team

Write what each role looks at, and AIC tells that AI on every turn, in your words. Save a setup you use often as a team, and load it in other works too. A discussion also works without jobs. Then the leading AI decides during the discussion.

1. **Make a team.** In the window that starts a discussion, pick the chats and write the role names. Press [Write one] for each role and write its job, for example "Checks that a newcomer can understand it." Then press [Save as a team] above the list, write a name for the team and press [Save]. There you can also write rules for everyone and a suggested app or model. After saving, the window that starts a discussion has that team loaded, with the chats you picked. You can also save after a discussion has ended, in [What I said first] on the band. The button is there only if the discussion had a job.
2. **Use it in the window.** Choose the team in "Load a setup". It fills in the roles, jobs, rules and the number of answers, and also the chats if the ones that had these roles before are open. For an empty role, pick a chat or press [Leave out this time].
3. **Use it in a chat.** Say the name of the team: "Discuss this text with the Promotion team". When the AI asks for the discussion, look at the jobs in the window and press [Start]. An AI can ask for at most 10 answers from each, so if you saved the team with 100, pick 100 in the window.
4. **Change it once.** Press [Edit] under a job or the rules, write, and press [Start]. It is used for this discussion only, and the saved team stays as it is. To change the team, press [Save as a team] and save it under the same name. Saving also removes the roles you left out this time from the team, and the window names them. [Delete the team] is there too.

A job only says from which side to look. In a discussion the AIs only read and write texts, so a job cannot be to change files or send things. AIC does not know or change the model of a chat, so check yourself that you pick the suggested one. Teams are saved only on this computer and do not go along when you export a work.

### For both ways

Only you decide the start and the number of answers. [Start], [Decline] and [Remove] work only on the screen of the computer that runs AIC. People in this work on a phone or another computer see "It is started on the screen of the computer that runs AIC" in the band.

The window warns: "After you start, the AIs keep writing without you. AIC cannot stop a chat from changing files or running commands." The AIs get a rule not to change anything outside the topic, but what each chat can do is set by that app's permission settings.

## 4. While the discussion runs

After the start you do not have to watch it. When the AIs have a question, they look it up in the files or the work or ask each other, and if it stays open they take an assumption, say so in their text and go on. If they disagree or the answers are used up, the leading chat decides and closes. You can stop it, add your opinion or edit whenever you want. Nothing outside the topic counts as permitted.

- **Turns.** The leading chat writes and gives the turn to one or more members. At the start it goes to all of them unless the leading chat chose otherwise. Members who get the turn together answer without waiting for each other, and when all have answered, the turn goes back to the leading chat. AIC wakes the chat whose turn it is.
- **Answers.** The number is how many times each member answers. With 5, each member answers up to five times. The opening text of the leading chat does not count. When the answers are used up, the leading chat writes the last text and reports in its chat. 100 answers each can take hours and use much of your AI plan. The discussion ends earlier when all agree, and you can press [Stop] at any time. An AI can ask for at most 10; only you can pick 100.
- **Permissions.** The AIs are told to use only reading tools for which the app asks no permission, and commands you already allowed. What they could not check that way they write as unchecked. The app may still ask for a permission and stop (section 10).
- **The band.** The band at the top shows "AI discussion, round 2/5" and "Waiting for: Review (Codex)", "The chat that leads is deciding what is next.", or "The chat that leads is writing the opening text." right after a start on the screen. When there are unanswered questions, [Questions: N] appears too.
- **Seeing what they were told.** [What I said first] in the band shows what the AIs of this discussion were told. It is only on the screen of the computer that runs AIC.
- **Stop.** [Stop] in the band makes AIC wake no one any more. What was written stays. An AI that is working at that moment has to be stopped in its own chat. People in this work on a phone or another computer can also press [Stop].
- **Asking it to wrap up.** Tell the leading chat "Wrap it up", and it writes the conclusion and ends, even while it waits for answers.
- **Pictures.** When a picture says it better than words, such as a layout, a flow or two proposals side by side, an AI adds up to two pictures to its text. They are under that text in the original texts of Chat Summary, and a click opens them larger. The AI with the next turn sees the new pictures together with the texts. You can also ask for one in the topic or in an opinion, such as "Compare the two proposals in a picture". You cannot add a picture to your own opinion.
- **Adding your opinion.** On the Chat Summary screen, write in the box under the topic and press [Send]. You need no turn, and the discussion does not stop. The leading chat takes your opinion into the conclusion, what is decided and what is still open, or writes why it does not follow it. An opinion added in the last round may come when the members have no answers left. You cannot change or remove a saved opinion, so write another one. If it says the opinion is not saved yet because an AI is writing, your text is still in the box; press [Send] again a little later.
- **Selections from the screen.** While the discussion runs, the leading chat usually gets a selection you send from the screen. The button in the top bar shows which chat gets it, and you can press it to choose another one (section 8).
- **Agreement.** When the members agree, the leading chat writes the whole conclusion as one text and asks all of them to confirm. If all agree, it ends with "All agreed, and it ended." An agreement of the AIs is only their opinion. It is not your approval. You decide.

## 5. Question box

When an AI asks in its chat and stops, the other chats in the discussion wait for that answer too. So an AI leaves anything it wants to ask you in the AIC question box, writes the assumption it uses until the answer comes, and keeps working. In its chat it writes only one line saying it left a question. A discussion is different: members leave no questions and write their assumption in the text, and the leading chat leaves the few questions only you can answer, all at once just before it ends.

- Press [Questions] in the top bar to open the question tab in the right panel. The number shows how many are unanswered.
- A question belongs to the screen where it was asked. The question tab shows the questions of the screen you are looking at, and the questions of other screens are folded under "Other questions in this work: N" below. You can answer them there too. If only other screens have questions to answer, [Questions] shows a dot instead of a number. Questions from a discussion are on the discussion screen.
- Each question shows who asked ("Codex", or "Review (Codex)" in a discussion), the question, and the assumption as "Without an answer: ...". Choices appear as buttons that put their text into the answer box.
- Write an answer and press [Answer]. If the assumption is fine, press [Go on with the assumption]. Answered questions move to a folded section, and [Answer again] adds an answer if you change your mind.
- When you answer, the chat that asked wakes up and fixes what differs from its assumption. After sending you see "Answer sent. Codex reads it soon", or "It is read at the next turn" while a discussion runs. If you see "Ask the AI in its chat to read it", there is no way to wake it now, so say it in that chat.
- To ask the AI something yourself, write in "Ask the AI" at the bottom of the question tab.
- People on a phone or another computer can read and answer too. Their answers do not wake the AI right away; an AI sees them when it next reads this work.

An answer only answers the question. It is not a permission to change files or run commands. Permission for things that are hard to undo, cost money or send something out, and the app's own permission prompts, are still asked in the chat. Which work to open or create is also asked in the chat.

## 6. Passing the cursor to an AI right away

While you edit on the screen you hold the cursor, so an AI waits until you press [Done] or [Allow] on its cursor request. While a discussion runs it is different. If an AI that has the turn is waiting and you edit nothing for 2 minutes, the cursor passes by itself and the discussion continues. While you type or press in the screen, the AI keeps waiting. Only reading or thinking does not count as editing. After it passed, a line at the top says why, what you were writing is still on the screen, and you can press [Edit] to go on.

So that the AI does not wait at all, also outside a discussion, open Settings in the top bar and turn on "Pass the cursor when an AI asks" under "Cursor". It is off at first. When on, the cursor passes to an AI as soon as it tries to edit, even if you have not pressed [Done]. The text you were writing stays on the plugin screen. Only the person on the computer that runs AIC can change this setting, and it applies to all works.

## 7. Seeing and saving the result

- When the discussion ends, the result is in the chat that led it, and the conclusion, what is decided and what is still open stay on the Chat Summary screen. Questions that got no answer, and the assumptions used, are written there too.
- [What I said first] in the band shows what you said first and the conclusion side by side. Compare them to see if your question got an answer.
- What the AIs were told and the conclusion are saved in the work. Anyone who gets or opens this work can read them. When you start the next discussion with "Continue", AIC passes them on.
- The band says why it ended: "All agreed, and it ended.", "It ended with a conclusion, without the agreement of all.", "Stopped.", "It ended because no one answered for 30 minutes." and so on. The last two have no closing text, so what the AIs wanted to ask you is only in their texts, not in the question box. Ask the chat that led the discussion what is left. [Close] hides the band of an ended discussion.
- The content stays in the AIC work without saving. To keep it elsewhere, press [Save] on Chat Summary and choose [Save as an HTML file] (one HTML file that opens on its own) or [Save to a Process Log] (one memo per topic). Telling the AI in its chat does the same.
- An opinion written after the discussion ended is marked "Written after the discussion was closed" and is not part of the agreement. To have an AI read it, say so in its chat.

## 8. How AI chats are woken

- **Claude Code.** With Claude Code 2.1.327 or later on the computer that runs AIC, AIC wakes the chat by itself from the moment the chat first uses an AIC tool. Neither you nor the AI start anything. Besides discussion turns, it also brings answers in the question box, a cursor passed over and selections you send from the screen.
- In a chat where this is not possible (an older version, or a chat that does not take the notice), the AI starts `aic watch` in the background. To always use `aic watch`, set the environment variable `AIC_WAKE=watch` where Claude Code starts AIC.
- The "Goes to" button in the top bar shows whether an AI gets what you send right away. "Goes to: no one" means that no AI chat has this work open now, which is fine while you are only looking. Press the button to see how to call an AI. On the screen of another computer or a phone there is an eye icon instead of this button.
- **What a wake text carries.** The words you write on the screen of this computer (the words you send with a selection, your answers in the question box, your questions to the AI) go into the wake text as they are, so the AI reads them as soon as it wakes. So those words also show in the AI chat. A long text is cut, and the AI reads the rest with its tools. Texts of other AIs, words of people on other computers and texts made by plugins are not put in.
- **The receiving chat.** One chat gets the selections you send from the screen and the questions you ask an AI in the question tab. The button in the top bar shows it, for example "Goes to: Document cleanup (auto)". Press it to see the chats that used this work. If you choose one, only that chat gets them. With [Automatic], AIC decides. If the chosen chat cannot be woken, AIC does not pass them to another chat, and the button changes to "The chosen chat cannot be woken". Then choose another chat or [Automatic]. This button is only on the screen of the computer that runs AIC.
  - **Who gets it.** Each thing you send goes to one chat only, in this order. A chat you chose comes first, even while a discussion runs, before the leading chat. If you did not choose one, it is the leading chat while a discussion waits or runs, then the latest chat that said it will receive, then the chat that used this work most recently.
  - **Passing on.** With [Automatic], AIC skips a chat that cannot receive (closed, or cannot be woken) and passes it to the next one, and the screen shows to whom and why. A chat you chose is never skipped. If you close the Claude Code chat window you chose and open it again, choose it again.
  - **An AI that did not get it.** Another AI still reads it if you say "Read what I sent from the screen" in its chat. The button only decides whom AIC wakes.
  - **What this covers.** The words you send with a selection, a switch proposal, and the questions you write to an AI in the question tab. Your answer to an AI's question goes to the AI that asked. To say something to all AIs in a discussion, write it in the opinion box of Chat Summary (section 4).
- **Codex.** When a Codex chat uses the tools of this work, AIC turns on a connection that puts notices into that chat. It waits until the chat is idle before it puts one in. For a closed chat, it cannot confirm that the notice arrived.

## 9. What does not work

- AI chats on another computer cannot join.
- Ordinary chats in the Claude desktop app (not Claude Code) cannot join.
- Up to four members, five chats with the leading chat.
- After the start you cannot add or change members.
- One discussion at a time in a work.

This was checked only on Windows. Whether a chat window inside the Claude desktop app wakes by itself, and whether it works on macOS and Linux, have not been checked yet.

## 10. When you are stuck

| What you see | What to do |
| --- | --- |
| A member is "Not joined yet" | Pick a chat for that name in "Pick from the open chats". If it is not in the list, press [Copy] under "Paste into another chat" and paste the text into the chat you want. You can also tell an AI chat that uses this work "Take the empty role" |
| A chat you did not pick is there as "joined by itself" | You can leave it. To change it, pick another chat in the list before the start |
| The chat you want is not in the list of the window that starts a discussion | Say "Start AIC" in that chat. Ordinary chats in the Claude app never appear in the list |
| The window says "A chat from another work" | AIC put in the chat that had this role before in another work. If it has to read the files of this work, pick a chat that is open in the folder of this work |
| "AIC cannot read the saved teams" | `teams.json` in the AIC data folder is damaged. Repair it or move it to another place, and you can save teams again. AIC does not overwrite that file |
| The wrong chat gets what you send from the screen | Press the receiving chat button in the top bar and choose the chat you want |
| "Joined, but cannot be woken", "Cannot be woken" | In that chat, say "Open this AIC work, and start aic watch if it is needed". For Codex, say "Check the AIC connection again" |
| "Checking the connection that notifies Codex" | Wait a moment |
| You pasted into the wrong chat | Before the start, paste it again into the right chat. The chat you pasted into last takes the role |
| The band says "The chat of Review has been quiet for 6 minutes. At 30 minutes AIC goes on without it, so you do not have to do anything" | Nothing to do. AIC woke it once more at 5 minutes. If the app stopped to ask for a permission, answering in that chat gets it going sooner |
| A yellow band says "At 30 minutes the discussion ends" | The leading chat or the only member left is quiet. To go on, look at that chat and answer if it asks for a permission |
| The band says "The text of Review waits for the cursor" | If you leave it, it goes on by itself after 2 minutes without an edit. If you are done, press [Done] at the top and it goes on at once. If it happens often, turn on the setting in section 6 |
| A member's Claude Code chat was closed | A chat opened again counts as a different chat, so after the start pasting the same text does not let it in. That member is taken out after 30 quiet minutes with the turn, and the rest go on; the band says "Taken out after 30 quiet minutes: ...". If no member is left, it ends with "It ended because no one answered for 30 minutes." To end sooner, press [Stop] or tell the leading chat "Wrap it up" |
| A member's Codex chat was closed | Open the same Codex chat again and it goes on as that member (closing and reopening during a discussion has not been tested) |
| The leading Claude Code chat was closed | The chat opened again cannot go on, and "Wrap it up" does not work either. Press [Stop] and ask for the discussion again |
| The leading chat stays quiet for 30 minutes with the turn | The discussion ends with "It ended because no one answered for 30 minutes." Check whether the chat is stuck |
| Chats do not wake after you updated AIC | Open the Claude Code chats again |
| An AI keeps working after [Stop] | AIC wakes no one any more, but it cannot stop an AI that is already working. Stop it in its chat |

The 30 minutes run only while that chat has the turn. They are measured from the later of when it got the turn and when it last used an AIC tool, time spent waiting for a person's cursor is left out, and a chat without the turn is not taken out however quiet it is. Moving the work to the trash or removing its storage also ends the discussion.
