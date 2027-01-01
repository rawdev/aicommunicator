# AI Agents

Ask your AI to design a routine and look at the entire flow together. When you are ready, review it on this computer and start it. You can follow its progress on the same desks where you discussed the design.

## Talk to your AI

Start in a connected chat or use the question box. For example, ask “For each company on my list, find recent news and write a brief with sources.” The AI puts both steps inside the same loop.

- Follow the arrows between desks. Separate paths from a parallel group start together. A diamond marks a decision and a dashed arrow returns to the start of a loop. Scroll down to follow longer routines. The title and question box stay in place.
- Select a desk's task name to see the instructions, inputs and expected result. Select the robot or AI name to discuss the role across all its steps. Select the title for the goal, or expand Variables to see the starting values.
- When a selected task or role includes proposed tools, select Web search, Read pages, Read folder or Save file in the details to see why. Ask “Can we use the reports we already have?” Selecting a tool does not give it access.
- Type a question or a change request and press Enter or Send to AI. If the button says **Send with summary**, the question includes the selected desk's status and short summary. AIC does not attach the full result to that question. You can also point at an item and discuss it in your connected chat. Selecting alone does not wake the AI or send a result. If the chat does not respond, ask it to read your selection.
- Hold Ctrl, Command or Shift to select several items. Press Escape to clear your selection. Fold a group to see the rest of a larger routine.

## Discuss an assignment

Select a role that performs work, reviews, judges a loop or records results. Compare its current mode with a preference by choosing **Background AI**, **Existing chat** or **New chat**. Ask for advice or describe the change you want. The AI considers alternatives and edits the design when asked. The lead only designs the routine. A step which runs entirely in code has no AI assignment.

- **Background AI** can stop if an app refuses access or asks for confirmation. Claude Code separates web search and page reading. Codex groups them. If the role needs interactive approvals, discuss using a chat instead.
- **Existing chat** may take previous messages into account. After the AI puts this mode in the design, use Connect existing chat to identify the conversation in AIC.
- **New chat** is connected once for the role. Choose Connect new chat and then open a new chat. Send the invitation there. If the app cannot open, use the invitation shown by AIC. The invitation expires in 15 minutes and is valid once. AIC shows the name after the new chat joins.

Chat apps control their own permissions. Future inputs may stay in the conversation. Connecting a chat sends no task and grants no file access. AIC keeps the connection on this computer for the current design version. If the design changes, connect again.

## Start a run

1. Press **Start**. AIC shows the saved steps, conditions, input values, assigned chats and background programs. Check the scope and billing method before confirming. Tasks start only after you confirm.
2. Review any requests for access. Grant only what the role needs. A recording role needs an approved destination folder and permission to save Markdown files. If you want a different approach, close the review and ask your AI to change the design.
3. Confirm the run. The core handles parallel tasks, conditions, variables and repeats. Each desk shows the mission while it waits, elapsed time while it works, then a short summary. A gray desk was skipped. A lock means the AI could not get access.
4. Select the current step at the top to jump to its desk. Select the task name or summary for the full result, decisions, file names and earlier laps. Use **Variables** to see current values and the steps that changed them.

## If a step stops

- If a chat disconnects before it reads a request, reconnect the same chat. If AIC cannot tell whether it already handled the request, check the chat before retrying.
- **Retry** keeps completed steps. Select the paused desk and choose **Reassign** to use another AI or chat for the remaining work of that role in this run. Review the new assignment and permissions. AIC never switches chats automatically.
- At a loop limit, allow more laps or continue with the current results. If a save is uncertain, check the destination before retrying.
- **Revoke** pauses the run. **Stop** ends it. AIC stops background processes it launched. If a chat is still working, stop that work in its app. Completed files remain on disk.

The core saves progress on this computer, separately from the design. It uses the version you approved even if the design changes during a run. Switching screens leaves the run active. Removing the routine or its screen stops the run. Restoring the routine does not restart it.

The history keeps 20 recent runs and groups consecutive early exits. Reopening AIC restores saved progress. If a background program had additional permissions and AIC could not confirm how it exited, the step pauses for review. Check any saved files before retrying.

## Pick up earlier work

AIC automatically saves a short note in the local run file. A new background AI can pick up the same task even after AIC restarts. Each desk gets only its own latest note for the current item. Changing the order of a company list does not mix the companies’ notes. Each desk keeps up to 200 items. Changing the AI keeps the note. Changing the goal, role mission, rules or steps starts a new set of notes.

Ask the design AI to use `keep: true` when an exact value, such as the last date checked, should start the next run. These values update when the routine finishes, including an early end. A stopped run keeps the last completed values. Other variables return to their initial values.

Before starting, expand the saved notes and values to see what may be reused. To start fresh, select **Clear previous notes and saved values when this run starts** and confirm. Earlier results and files remain available. Keep credentials out of tasks, notes and saved values.

For longer-term recall, you can ask your AI to automatically record important details in AiAkiv. Choose **How to connect** in the run review if you want setup instructions.

<details>
<summary>How to connect</summary>

Choose either method in your AI app.

1. Create a key for the intended project in the [AiAkiv console](https://app.aiakiv.com/app/?view=project.keys). Put it in your AI app's connection settings. Keep it out of chats and routines.
2. From the work folder run `npx aiakiv bind` and select your AI app and project. See the [folder setup guide](https://www.aiakiv.com/docs/folder-binding).

Ask the connected AI to check the project before saving, use stable tags for the work, routine, role, step and item, and recall only records matching all those tags. AIC does not transfer local notes to AiAkiv.

</details>

## Check the limits

A loop shows its maximum laps. The top of the screen shows the planned maximum AI calls, including loop judgments. A shorter list or an early end may reduce it. Retries and extra laps can increase usage. Select a loop to discuss its limit or a condition. Parallel steps need different roles and chats. This version supports manual starts. Schedules, delayed laps, calls to other routines and jumps are planned.

## For the AI

Use `describe_document` for the routine format. Use `read_selection` for the exact role, step, condition, variable, proposed tool or mode. A selection provides context. Answer questions without editing. Consider alternatives and explain a better approach if appropriate. Use `routine.add` for a new design. Before `routine.update` or `role.assign`, read the latest routine by record id and preserve unrelated choices. Remove a routine only when asked. Finish your edit with `done: true` so the person can select the results. Never put private chat identifiers, invitations or grants into the design.
