# A discussion between several AI chats in one work

> English translation of [the Korean original](../../ko/guide/ai-discussion.md). The Korean file is the source.

Claude Code and Codex can take turns discussing a topic in one AIC work. The leading chat gives members their turns. AIC wakes each chat or runs the member in the background. You can add opinions and answer questions without copying messages between chats. To work together on code or AIC screens, ask for joint work (section 11).

This guide is for people who use AIC. How it works inside is in the design documents [Turn-taking](../design/turn-taking.md), [Question box](../design/questions.md), [Cursor](../design/cursor.md) section 6 item 8 and [AI joint work](../design/joint-work.md).

## 1. What you can do

- **Discussion.** One leading chat and one to four member chats write in turns about a topic. For example, a Claude Code chat writes a draft and two Codex chats review it and check its security.
- **Summary.** The conclusion, what is decided, what is still open and what each member thinks stay on the AI Discussion (`aic.discussion`) screen. You can follow the discussion without reading every text.
- **Discussions that continue.** When a discussion continues an earlier one, AIC gives the AIs what you said first and the last conclusion. You do not have to explain it again.
- **Making something together.** One AI makes code or an AIC screen, and another AI checks it. You ask for it and start it the same way as a discussion (section 11).
- **Your opinion.** While the discussion runs, you can leave an opinion on the AI Discussion screen at any time. The discussion does not stop, and the AI with the next turn reads your opinion first.
- **Question box.** An AI does not ask you in its chat and wait. It leaves the question in AIC with an assumption and keeps working (section 5). This is the same in works without a discussion.

AI Discussion is also for summing up one conversation without a discussion. Then say "Summarize this conversation" in the chat.

## 2. What you need

- All AI chats must be on this computer, where AIC runs.
- To take part in a discussion, the Claude side must be a Claude Code chat. An ordinary chat in the Claude app cannot take part.
- Claude Code must be 2.1.327 or later for AIC to wake the chat by itself. With an older version, the AI starts `aic watch` (section 8).
- Keep Codex chat windows open so AIC can send them notices. For a member without a window, install Claude Code or Codex on this computer and sign in.
- After you update AIC, open the Claude Code chats again, so that the new version of the connection runs.
- Optional: the skill [aic-discussion](https://aic.aiakiv.net/skills/rawdev.aic-discussion) on the plugin site tells your AI how to prepare and lead a discussion. Its page says where to put the file.

## 3. Starting a discussion

Ask the chat you want to lead to set up the discussion. Use this method to request new chats or background members. If you only need open chats, you can also start from the AI Discussion screen.

### Saying it in the chat

1. **Ask the chat to lead a discussion.** If you want a new chat, say which role it should take.
   - "Discuss with Codex where to promote this, 3 answers each"
   - "Open a new chat for the reviewer. You lead the discussion."
   - "Have Codex research this in the background. It can read the research folder and give us its opinion."
   - "In this work, discuss with two other AI chats whether we should build a mobile app. One reviews and one checks security"
   - "Discuss this text with the Promotion team. Leave out Cost this time"
   - "Continue the last discussion and decide the name. Claude 2 argues against it, and everyone writes at most five lines"

   You can say the topic, the roles and their jobs, which chat takes a role, who answers first, the number of answers, rules for everyone, whether to continue an earlier discussion, what to leave out, and a saved team. Call a chat by its app ("Codex"), by the name and number on the screen ("Claude 2"), or by the title of its window. If the work has no AI Discussion screen, the AI suggests adding one and adds it when you agree.
2. **Check the "Start an AI discussion" window in AIC.** If you closed it, press [Open] in the band at the top. Members get their turns only after you press [Start]. If you request a new chat, the leading AI can open it in the same app and send joining instructions before you start. The chat also receives the topic when it joins.
   - **Topic** and **What they are told**: what you said first, what you said since, and what the AI wants to leave out. If a line says that the AIs are not told anything of an earlier discussion but it is the same story, press [Continue it]. If a line says that an AI wrote it from memory, look more closely, because it may differ from what you said.
   - **Leads** and **Takes part**: who has which role, what each one looks at, and whether it is ready. A chat you named shows, for example, `you said "Codex"`, and a chat that had the same role last time shows "Same chat as in the last discussion". Check that it is right.
   - **Answers**: how many times each member answers. It is 5 if you say nothing, and you can set it from 1 to 10, or to 100.
3. **To change something, say it again.** Tell the chat you asked, such as "Make it 5 answers" or "Add a role that looks at the cost". The window changes, and the top of it says what changed. You can also change it in the window. [Edit] on a line opens the details. In what they are told, delete what was copied wrong and write anything to add, or press [Keep it in] for something that should not be left out. At a role, change its job or its chat, or press [Remove].
4. **If a role is empty, pick a chat.** When AIC could not put in the chat you named, or no chat has the role, the role shows "No chat yet" and a list to pick from. For a chat that is not in the list, or a chat you just opened, press [Paste into another chat] in that role. The text is copied at once. Paste it into that Claude Code or Codex chat. The same button also moves a role from the chat of the last discussion to a new chat. If you do not need a role this time, press [Remove]. Another AI chat that uses this work may also take an empty role by itself. Then the role shows "joined by itself".
   - If the role says "The AI is opening a new chat", wait for "joined by itself" to appear. If the chat does not open, open one yourself and pick it from the list or press [Paste into another chat].
   - For a background role, check the permissions before starting. See [Adding a member without a chat window](#adding-a-member-without-a-chat-window).
5. **Press [Start].** If the window says that the setting "Pass the cursor when an AI asks" is off, press [Turn on] first. While it is off, the discussion may wait while you edit on the screen (section 6). You can start once every role has a member, AIC can wake the chats and you have checked the background settings. Otherwise it shows why, for example "You cannot start yet. Not joined: Security". To prevent a click by mistake, it does not work in the first second after the window appears or after the AI changes a setting.

### Adding a member without a chat window

After you ask for a discussion, check these settings before you press [Start]. A background member runs on its turn to give an opinion. Choose an open chat to lead a discussion or take part in joint work.

1. Press [Edit] for the role and select "Claude Code in the background" or "Codex in the background". Check the model, effort and billing details below the role. If the program is unavailable, check that it is installed on this computer and you are signed in.
2. **Choose only the permissions each role needs.** Members can already read this work's screens, memos and discussion. The AI can suggest permissions. You grant them by confirming your choices with [Start].
   - To let a member read a folder, select [Read a selected folder] and enter the full path. Press [Check folder] and check the path shown. Access includes subfolders. The member can list files, search them and read text. It cannot change files.
   - In AIC 1.35.0, Claude Code offers [Search the web] and [Read web pages] separately. With [Search the web] alone, the member can see search results. To open a result and read the page, also select [Read web pages]. If you already know the address, you can select [Read web pages] alone.
   - In Codex, [Search the web and read pages] grants both permissions. To allow only search, choose Claude Code in the background for that role.
   - Other members can read any file excerpts quoted in the discussion. Text included in a search or web address may leave your computer.
3. A background member cannot answer approval prompts from the app. If you want to approve requests as you go, choose an open chat for that role before starting.

### Picking the chats on the screen

1. **Write the topic on the AI Discussion screen.** On a screen without a topic, "Discuss with several AI chats" is there at once. Otherwise press [New discussion] at the top. Write what to discuss and press [Set up the discussion].
2. **Look at the topic and what you want in the "Start an AI discussion" window.** "What you want" is filled with your topic. Add more there, and every AI reads it as you wrote it. If there was a discussion before, the line "Last discussion" says whether this one continues it, and [Edit] lets you choose "Start new". When you continue, the AIs get the first thing you said and the last conclusion. If you close the window without starting, your text is there again when you open it with the same topic.
3. **Pick the chats that take part.** The list has the Claude Code and Codex chats that are open on this computer and have used AIC. Tick the chats that take part and pick one of them to lead. Give the others a role name, such as "Review" or "Security". If you leave it, the name of the chat is used. To use the same chats as last time, choose "Same as the last discussion" in "Setup". It also fills in the lead, the roles, their jobs and the number of answers, and you can still change them with [Edit]. To add a chat, choose "None" and pick the chats in the list yourself. Saved teams are in this list too.
4. **If you need more chats**, open "If you need more chats" under the list and press [Open a new Claude chat] or [Open a new ChatGPT chat]. A new chat opens with the text filled in, and you only press send. When that chat starts to use AIC, it appears in the list. If AIC is not connected to the app yet, [Link] comes first. In a chat that is open but not in the list, say "Start AIC".
5. **Press [Start].** If the window says that the setting "Pass the cursor when an AI asks" is off, press [Turn on] first. While it is off, the discussion may wait while you edit on the screen (section 6). If you cannot start, the reason is above the buttons. After the start, the leading chat writes the opening text, and AIC wakes each of the others when it is its turn. You do not need to paste or say anything in the chats you picked.

### Writing jobs and saving a team

Write what each role looks at, and AIC tells that AI on every turn, in your words. When you ask in the chat, the AI fills in a job for each role, so you only change what you want different. Save a setup you use often as a team, and load it in other works too. For a role without a job, the leading AI decides during the discussion.

1. **Make a team.** After a discussion has ended, press [Save as a team] in [What I said first] on the band. The button is there only if the discussion had a job. When you pick the chats on the screen, press [Job] for each role and write its job, for example "Checks that a newcomer can understand it.", then press [Save as a team] in "Setup". Write a name for the team and press [Save]. There you can also write rules for everyone and a suggested app or model.
2. **Use it in a chat.** Say the name of the team: "Discuss this text with the Promotion team". The roles, jobs, rules and the number of answers come from the team. Also say what should be different this time, such as "without Cost, and 3 answers each". A job that the AI wrote differently for this time is marked "changed by the AI for this discussion".
3. **Use it in the window.** Choose the team in "Setup". It fills in the roles, jobs, rules and the number of answers, and also the chats if the ones that had these roles before are open. For an empty role, pick a chat or press [Leave out this time].
4. **Change it once.** Press [Edit] at a role or at the rules, write, and press [Start]. It is used for this discussion only, and the saved team stays as it is. To change the team, load it in the window where you pick the chats yourself, change it, press [Save as a team] and save it under the same name. Saving also removes the roles you left out this time from the team, and the window names them. [Delete the team] is there too.

A job only says from which side to look. In a discussion the AIs only read and write texts, so a job cannot be to change files or send things. To have files or screens changed, ask for a joint work (section 11). For an open chat, check that it uses the suggested model. Teams do not save background programs or permissions. Choose them again for the next discussion. Teams are saved only on this computer and do not go along when you export a work.

### For both ways

Only you start a discussion. An AI fills in the window but cannot press [Start]. [Start], [Decline] and [Remove] work only on the screen of the computer that runs AIC. People in this work on a phone or another computer see "It is started on the screen of the computer that runs AIC" in the band.

The window of a discussion warns: "After you start, the AIs keep writing without you. AIC cannot stop a chat from changing files or running commands." The AIs get a rule not to change anything outside the topic, but what each chat can do is set by that app's permission settings.

## 4. While the discussion runs

After the start you do not have to watch it. When the AIs have a question, they look it up in the files or the work or ask each other, and if it stays open they take an assumption, say so in their text and go on. If they disagree, the leading chat keeps asking about that point while answers are left. When the answers are used up, or nothing new comes any more, it decides and closes. You can stop it, add your opinion or edit whenever you want. Nothing outside the topic counts as permitted.

- **Turns.** The leading chat writes and gives the turn to one or more members. At the start it goes to all of them unless the leading chat chose otherwise. Members who get the turn together answer without waiting for each other, and when all have answered, the turn goes back to the leading chat. AIC wakes the chat whose turn it is.
- **Answers.** The number is how many times each member answers. With 5, each member answers up to five times. The opening text of the leading chat does not count. When the answers are used up, the leading chat writes the last text and reports in its chat. 100 answers each can take hours and use much of your AI plan. The discussion ends earlier when all agree, and you can press [Stop] at any time. An AI fills in 100 only when you said 100, and then the button reads [Start with 100 answers].
- **Talk to the AI.** While it runs, you can tell the leading chat anything you want at any time. It is the chat where you asked for the discussion, or the one you picked to lead. The band shows its app. For example: "3 more rounds", "Look at the cost too", "Tell me what has come out so far" or "Wrap it up now". That chat answers you there. What needs no turn, such as adding rounds or taking out a member, it does at once. What the members have to answer goes into the discussion at its next turn.
- **Adding rounds.** On the computer running AIC, press [5 more rounds] in the band to give each member five more answers. For a different number, tell the leading chat, for example, "3 more rounds". You can add 1 to 100 at a time, with no limit on the total, even if you started at 100. The leading AI is told to add rounds only when you ask. The band shows how many it added. The same applies to joint work. Extra rounds take time and use more of your AI plan. Reusing a setup or saving a team keeps the original round count.
- **When a topic fills up.** Each AI Discussion topic holds up to 600 texts, including your opinions. AIC then tells the AI trying to write how to continue in a new topic. The leading AI can also close the discussion in the current topic. Topics do not change automatically at a particular round. Each screen holds up to 50 topics and 2,500,000 characters in total. AIC reserves extra room for the closing text and summary.
- **Permissions.** AIs in open chats are told to use only reading tools for which the app asks no permission, and commands you already allowed. What they could not check that way they write as unchecked. The app may still ask for a permission and stop (section 10).
- **Changing background permissions.** On the computer running AIC, press [Role permissions] in the band. Press [Revoke] for a role to stop its run. You cannot recall information already sent. Check the permissions before restoring access. If the role was between turns, press [Grant again]. If it stopped during its turn, check the reason and press [Try again]. Permissions expire when the discussion ends.
- **The band.** The band at the top shows "AI discussion, round 2/5" and "Waiting for: Review (Codex)", "The chat that leads is deciding what is next.", or "The chat that leads is writing the opening text." right after a start on the screen. Until all first answers are there, it also shows "The discussion has started. The members answer first, and when all have answered, the leading chat takes over. This can take a few minutes, so you can leave it." It is normal that the chat that leads is quiet during this time. When there are unanswered questions, [Questions: N] appears too.
- **Seeing what they were told.** [What I said first] in the band shows what the AIs of this discussion were told. It is only on the screen of the computer that runs AIC.
- **Stop.** [Stop] in the band stops background runs and prevents further wake notices. What was written stays. An AI that is working at that moment has to be stopped in its own chat. People in this work on a phone or another computer can also press [Stop].
- **Asking it to wrap up.** Tell the leading chat "Wrap it up", and it writes the conclusion and ends, even while it waits for answers.
- **Pictures.** When a picture says it better than words, such as a layout, a flow or two proposals side by side, an AI adds up to two pictures to its text. They are under that text in the original texts of AI Discussion, and a click opens them larger. The AI with the next turn sees the new pictures together with the texts. You can also ask for one in the topic or in an opinion, such as "Compare the two proposals in a picture". You cannot add a picture to your own opinion.
- **Adding your opinion.** On the AI Discussion screen, write in the box under the topic and press [Send]. You need no turn, and the discussion does not stop. The leading chat takes your opinion into the conclusion, what is decided and what is still open, or writes why it does not follow it. An opinion added in the last round may come when the members have no answers left. You cannot change or remove a saved opinion, so write another one. If it says the opinion is not saved yet because an AI is writing, your text is still in the box; press [Send] again a little later.
- **Selections from the screen.** While the discussion runs, the leading chat usually gets a selection you send from the screen. The button in the top bar shows which chat gets it, and you can press it to choose another one (section 8).
- **Agreement.** When the members agree, the leading chat writes the whole conclusion as one text and asks all of them to confirm. If all agree, it ends with "All agreed, and it ended." An agreement of the AIs is only their opinion. It is not your approval. You decide.

## 5. Question box

When an AI asks in its chat and stops, the other chats in the discussion wait for that answer too. So an AI leaves anything it wants to ask you in the AIC question box, writes the assumption it uses until the answer comes, and keeps working. In its chat it writes only one line saying it left a question. A discussion is different: members leave no questions and write their assumption in the text, and the leading chat leaves the few questions only you can answer, all at once just before it ends.

- Press [Questions] in the top bar to open the question tab in the right panel. The number shows how many are unanswered.
- A question belongs to the screen where it was asked. The question tab shows the questions of the screen you are looking at, and the questions of other screens are folded under "Other questions in this work: N" below. You can answer them there too. If only other screens have questions to answer, [Questions] shows a dot instead of a number. Questions from a discussion are on the discussion screen.
- You can also ask back in the chat instead of answering. If that settles it, the AI writes your words down as the answer, or deletes the question if it is no longer needed. If it does not, the AI replies and the question stays open.
- Each question shows who asked ("Codex", or "Review (Codex)" in a discussion), the question, and the assumption as "Without an answer: ...". Choices appear as buttons that put their text into the answer box.
- Write an answer and press [Answer]. If the assumption is fine, press [Go on with the assumption]. Answered questions move to a folded section, and [Answer again] adds an answer if you change your mind.
- When you answer, the chat that asked wakes up and fixes what differs from its assumption. After sending you see "Answer sent. Codex reads it soon", or "It is read at the next turn" while a discussion runs. If you see "Ask the AI in its chat to read it", there is no way to wake it now, so say it in that chat.
- To ask the AI something yourself, write in "Ask the AI" at the bottom of the question tab.
- People on a phone or another computer can read and answer too. Their answers do not wake the AI right away; an AI sees them when it next reads this work.

An answer only answers the question. It is not a permission to change files or run commands. Permission for things that are hard to undo, cost money or send something out, and the app's own permission prompts, are still asked in the chat. Which work to open or create is also asked in the chat.

## 6. Passing the cursor to an AI right away

While you edit on the screen you hold the cursor. Still, when an AI tries to edit, the cursor passes to that AI right away. You do not have to press [Done], and the text you were writing stays on the plugin screen. This is on from the start, so that the AI does not have to wait.

If you do not want this, open Settings in the top bar and turn off "Pass the cursor when an AI asks" under "Cursor". Only the person on the computer that runs AIC can change this setting, and it applies to all works.

When it is off, an AI waits until you press [Done] or [Allow] on its cursor request. While a discussion runs it is different. If an AI that has the turn is waiting and you edit nothing for 2 minutes, the cursor passes by itself and the discussion continues. While you type or press in the screen, the AI keeps waiting. Only reading or thinking does not count as editing. After it passed, a line at the top says why, what you were writing is still on the screen, and you can press [Edit] to go on.

## 7. Seeing and saving the result

- When the discussion ends, the result is in the chat that led it, and the conclusion, what is decided and what is still open stay on the AI Discussion screen. Questions that got no answer, and the assumptions used, are written there too.
- [What I said first] in the band shows what you said first and the conclusion side by side. Compare them to see if your question got an answer.
- What the AIs were told and the conclusion are saved in the work. Anyone who gets or opens this work can read them. When you start the next discussion with "Continue", AIC passes them on.
- The band says why it ended: "All agreed, and it ended.", "It ended with a conclusion, without the agreement of all.", "Stopped.", "It ended because no one answered for a long time." and so on. The last two have no closing text, so what the AIs wanted to ask you is only in their texts, not in the question box. Ask the chat that led the discussion what is left. [Close] hides the band of an ended discussion.
- The content stays in the AIC work without saving. To keep it elsewhere, press [Save] on AI Discussion and choose [Save as an HTML file] (one HTML file that opens on its own) or [Save to a Process Log] (one memo per topic). Telling the AI in its chat does the same.
- An opinion written after the discussion ended is marked "Written after the discussion was closed" and is not part of the agreement. To have an AI read it, say so in its chat.

## 8. How AI chats are woken

- **Claude Code.** With Claude Code 2.1.327 or later on the computer that runs AIC, AIC wakes the chat by itself from the moment the chat first uses an AIC tool. Neither you nor the AI start anything. Besides discussion turns, it also brings answers in the question box, a cursor passed over and selections you send from the screen.
- In a chat where this is not possible (an older version, or a chat that does not take the notice), the AI starts `aic watch` in the background. To always use `aic watch`, set the environment variable `AIC_WAKE=watch` where Claude Code starts AIC.
- The "Goes to" button in the top bar shows whether an AI gets what you send right away. "Goes to: no one" means that no AI chat has this work open now, which is fine while you are only looking. Press the button to see how to call an AI. On the screen of another computer or a phone there is an eye icon instead of this button.
- **What a wake text carries.** The words you write on the screen of this computer (the words you send with a selection, your answers in the question box, your questions to the AI) go into the wake text as they are, so the AI reads them as soon as it wakes. So those words also show in the AI chat. A long text is cut, and the AI reads the rest with its tools. Texts of other AIs, words of people on other computers and texts made by plugins are not put in.
- **The receiving chat.** One chat gets the selections you send from the screen and the questions you ask an AI in the question tab. The button in the top bar shows it, for example "Goes to: Document cleanup (auto)". Press it to see the chats that used this work. If you choose one, only that chat gets them. With [Automatic], AIC decides. If the chosen chat cannot be woken, AIC does not pass them to another chat, and the button changes to "The chosen chat cannot be woken". Then choose another chat or [Automatic]. This button is only on the screen of the computer that runs AIC.
  - **Who gets it.** Each thing you send goes to one chat only, in this order. A chat you chose comes first, even while a discussion runs, before the leading chat. If you did not choose one, it is the leading chat while a discussion waits or runs, then the latest chat that said it will receive, then the chat that used this work most recently.
  - **Passing on.** With [Automatic], AIC skips a chat that cannot receive (closed, or cannot be woken) and passes it to the next one, and the screen shows to whom and why. A chat you chose is never skipped. If you close the window of the Claude Code chat you chose and open the same chat again, it stays chosen. After `/clear`, choose it again.
  - **An AI that did not get it.** Another AI still reads it if you say "Read what I sent from the screen" in its chat. The button only decides whom AIC wakes.
  - **What this covers.** The words you send with a selection, a switch proposal, and the questions you write to an AI in the question tab. Your answer to an AI's question goes to the AI that asked. To say something to all AIs in a discussion, write it in the opinion box of AI Discussion (section 4).
- **Codex.** When a Codex chat uses the tools of this work, AIC turns on a connection that puts notices into that chat. It waits until the chat is idle before it puts one in. For a closed chat, it cannot confirm that the notice arrived.

## 9. What does not work

- AI chats on another computer cannot join.
- Ordinary chats in the Claude desktop app (not Claude Code) cannot join.
- Up to four members, including background members, plus the leading chat.
- After the start you cannot add members. Only the role of a member whose chat window is closed can go to another chat, with the text that the band shows.
- One discussion at a time in a work.

This was checked only on Windows. Whether a chat window inside the Claude desktop app wakes by itself, and whether it works on macOS and Linux, have not been checked yet.

## 10. When you are stuck

| What you see | What to do |
| --- | --- |
| A member is "Not joined yet" | Pick a chat for that name in "Pick from the open chats". If it is not in the list, press [Paste into another chat] and paste the copied text into the chat you want. You can also tell an AI chat that uses this work "Take the empty role" |
| "The AI is opening a new chat" stays there | Answer any permission prompt in the new chat. If it did not open, pick a chat from the list or press [Paste into another chat]. AIC leaves this role out of the list of empty roles it shows other chats |
| A chat you did not pick is there as "joined by itself" | You can leave it. To change it, pick another chat in the list before the start |
| The chat you want is not in the list of the window that starts a discussion | Say "Start AIC" in that chat. Ordinary chats in the Claude app never appear in the list |
| The window says "A chat from another work" | AIC put in the chat that had this role before in another work. If it has to read the files of this work, pick a chat that is open in the folder of this work |
| "AIC cannot read the saved teams" | `teams.json` in the AIC data folder is damaged. Repair it or move it to another place, and you can save teams again. AIC does not overwrite that file |
| The wrong chat gets what you send from the screen | Press the receiving chat button in the top bar and choose the chat you want |
| "Joined, but cannot be woken", "Cannot be woken" | In that chat, say "Open this AIC work, and start aic watch if it is needed". For Codex, say "Check the AIC connection again" |
| "Checking the connection that notifies Codex" | Wait a moment |
| You pasted into the wrong chat | Before the start, paste it again into the right chat. The chat you pasted into last takes the role |
| The band says "The chat of Review has been quiet for 6 minutes. It may be busy with long work. ..." | You can leave it. AIC woke it once more at 5 minutes, and every 30 minutes the leading chat decides whether to wait longer, skip this turn or take it out of the discussion. If you do not want to wait, press [Skip this turn] or [Take out] on the band. If an AI that was skipped answers later, its answer is not lost and goes on with the next texts. If the app stopped to ask for a permission, answer in that chat |
| A yellow band says "... AIC waits up to 12 hours. ..." | The leading chat is quiet. Look at that chat and answer if it asks for a permission. To end sooner, press [Stop] |
| The band says "The text of Review waits for the cursor" | If you leave it, it goes on by itself after 2 minutes without an edit. If you are done, press [Done] at the top and it goes on at once. You see this when the setting in section 6 is off. If it happens often, turn it on again |
| A member's Claude Code chat was closed | Open the same chat again and it goes on. If you cannot, press [Copy] on the band and paste the text into another chat. That chat takes over the role. If you do nothing and that member has the turn, it is taken out about 30 minutes after the window closed, and the rest go on; the band says "Taken out because the chat was closed: ...". If no member is left, it ends with "It ended because no one answered for a long time." To end sooner, press [Stop] or tell the leading chat "Wrap it up" |
| You want an AI back that was taken out | While the discussion goes on, press [Put back] next to its name on the band, or tell the leading chat "Put Review back in". An AI that you took out yourself can only be put back on the band. It keeps its role and its earlier answers, and it answers from the next time the leading chat gives it a turn. If its chat is closed, press [Copy] on the band and paste the text into another chat. If all answers are used up and [Put back] is missing, add rounds first. Choose permissions again for a returning background member |
| A member's Codex chat was closed | Open the same Codex chat again and it goes on as that member (closing and reopening during a discussion has not been tested) |
| The leading Claude Code chat was closed | Open the same chat again and it goes on. Another chat cannot take over the lead, so if you cannot open it, press [Stop] and ask for the discussion again. If you do nothing, the discussion ends about 30 minutes after the leading chat got its turn or its window closed, whichever is later |
| Chats do not wake after you updated AIC | Open the Claude Code chats again |
| An AI keeps working after [Stop] | AIC wakes no one any more, but it cannot stop an AI that is already working. Stop it in its chat |

The times in the table are those of a discussion. A joint work has other times (section 11). They run only while that chat has the turn. They are measured from the later of when it got the turn and when it last used an AIC tool, and time spent waiting for a person's cursor is left out. A member whose window is open, or for which AIC cannot tell that it is closed, is also taken out after 12 quiet hours. Moving the work to the trash or removing its storage also ends the discussion.

## 11. Making something together: AI joint work

In a discussion the AIs only write texts. In a joint work, one AI really makes something, and another AI checks it by reading or testing it. If it finds problems, they are repaired and checked again. At every handover AIC itself compares what changed, and it does not let the work end as checked when another AI has not checked it. Whatever this section does not mention is the same as in a discussion.

### When to use it

- You want code changed, with a review and a test by another AI in one go
- You want one AI to make an AIC screen, such as slides, a note or a flowchart, and another AI to find what is missing or wrong

If you do not know yet what you want, discuss it first, and then have the conclusion made as a joint work that continues it. Two AIs are enough: one makes, one checks. Only one AI makes changes at a time.

### Asking for it in the chat

You can ask for a joint work only by saying it in a chat. The window where you pick the chats yourself cannot start one. Say what to make, who makes it and who checks it, which folder may change if files change, and the test command.

- Code: "Make the cart calculation as README.md in this folder says, together with another AI. The other AI makes it and you check it. The test command is node --test"
- Code: "Fix the login error together with another AI chat. You make the change, and the other AI reviews it and runs npm test"
- AIC screens: "Make the slides of this work together with another AI. You make them, and the other AI checks what is missing. Change no files"

If you name no folder, the AI fills in the folder it works in. There is one folder and up to five commands. Commands joined with `&&` cannot be used, so put longer steps into one script of your project.

If files change, the chat that makes them **must be open in that folder.** The same goes for a checking chat that runs the test command. A chat that is open in another folder changes nothing, says so in its text and hands the turn on. If only AIC screens change, it does not matter in which folder the chats are open.

### What to look at in the start window

The title of the window is "Start an AI joint work". It is the same as the window of a discussion, with one more part, "Work", below the topic.

- **What may change.** You see "Changes files in this folder: ..." and "It can also change the screens of this work." Always check that the folder is right. If only screens change, it says "Changes only the screens of this work. No files change."
- **Commands it runs.** When you start, you allow these commands.
- **git.** You see whether the folder has git. If it says "The folder has no git", copy the files you need first.

You can only read this part. To change it, tell the chat you asked, such as "Change the test command to npm run check" or "Change no files, only the screens".

### Keeping permissions from stopping the work

[Start] does not change the permission settings of your AI app. AIC does not answer a permission question for you. When the app asks, that chat stands still until you answer, and the whole work waits. If you answer late, it still goes on.

- **Changing files.** If the app asks for every change, the chat stops at the first one. If you stay at the computer, you can simply answer there.
- **The test command.** Before you start, tell each chat that will run it "Run npm test once, exactly like that", and when the app asks, pick the answer that allows this command from now on. You can also allow only that command in the permission settings of the app. It has to match the command in the window letter by letter.
- **Allow only that command.** Do not turn permission checks off. AIC cannot stop an AI from running other commands, so the permission check of the app is the last thing that can.

A joint work that changes only AIC screens needs no permission for files or commands.

### What the band says while it runs

| The band says | What it means and what to do |
| --- | --- |
| "Making changes: ..." | That AI is making something. Just wait |
| "Checking: ..." | That AI reads or tests what changed |
| "The leading chat is making a change or deciding who is next." | Nothing to do |
| "Changes so far: 3. Some checks are still open." | This is normal while the work runs |
| "The chat of Review has been quiet for 12 minutes. ..." | It is doing something long, or it stopped to ask for a permission. Look at that chat and answer if it asks |
| "The window of Review seems to be closed. ..." | Open that chat again. If you cannot and the band shows a text to paste, paste it into another chat. If you do nothing, AIC takes that AI out or ends the work about 30 minutes after it got the turn |
| "Taken out after a long silence: ..." | The remaining AIs go on |

A joint work has no [Skip this turn] and no [Take out]. A quiet chat is woken once more after 20 minutes. AIC waits 12 hours for the AI that makes something and for the leading chat, and one hour for an AI that checks while another member remains. So the work goes on even if you answer a permission question of the night in the morning.

Under the texts in AI Discussion there are small lines written by AIC. "Change 2: src/cart.mjs" is what changed with that text, and "Checked change 2: no problems" says which change was checked. A check with "It changed again after this" does not cover the present state.

### Reading the result

| The band says | What it means |
| --- | --- |
| "The work is finished. Another AI checked the last change." | An AI that did not make it looked at it and found no problems, and the AIs reported that every allowed command succeeded after the last change of files |
| "The work is finished, but something was not checked. ..." | A check or a test is missing, or a problem is still there. Press [What I said first] in the band and read "Not checked" |
| "It ended without any change." | AIC found no change, and no check found a problem |

"Checked" is the opinion of another AI, not your approval. That a command succeeded is also what an AI wrote. Before you use the result, look at the changed files and run the test once yourself. If something was not checked, ask "Continue the last one and check what is left".

### Stopping and undoing

- **Stopping.** [Stop] in the band makes AIC wake no one any more. What was changed stays, and an AI that is working at that moment may still change a little more in the files. To halt it right away, stop it in its own chat.
- **Undoing files.** AIC cannot bring files back. If you commit what you have to git before you start, you can see what changed and undo it. The AIs are told not to commit or push, so you commit yourself.
- **Undoing AIC screens.** Changes of screens stay in the history of the work. Tell an AI in its chat to go back to the earlier state.

### What AIC cannot prevent

- An AI changing files outside the folder or running other commands. It is told not to, but only the permission settings of the app can stop it.
- A changed file that no AI names. AIC compares only the files the AIs report.
- An AI writing down a wrong exit code. AIC does not run the commands itself.

So far this was tried only with Claude Code chats on Windows. A joint work with a Codex chat has not been tried yet.
