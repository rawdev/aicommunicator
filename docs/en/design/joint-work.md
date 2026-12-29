# AI joint work

> English translation of [the Korean original](../../ko/design/joint-work.md). The Korean file is the source.

2026-12-25. In a discussion of several AIs ([taking turns](turn-taking.md)), the AIs do not only write texts. They make files or AIC screens together. One conversation makes something, another checks it, and the leading conversation decides what comes next. rawdev said that the aim of the discussion plugin was always to make real work possible, with coding, review and testing in turns, and that this includes work made in AIC, not only code.

## 1. Why

The AIs of a discussion only wrote texts. Even with a conclusion reviewed by another AI, the person had to ask one conversation to make the change and then carry the result to another conversation.

Making and checking in turns brings new risks. An AI may write "the tests passed", but the files may have changed after that, or the conversation that made the change may have checked its own work. Also, all AI conversations of one computer are one participant ([cursor](cursor.md) section 12), so the AI that reads sees the changes of another conversation as its own. That is why this was decided:

- **AIC itself compares what changed.** At every handover it compares files and screens, and gives each change a number.
- **A check belongs to a number.** If something changes after the check, the check is old. Nobody can check their own change.
- **Nobody can end the work as checked when it is not.** But the work can always be ended by saying what was not checked.
- **A discussion is as before.** In a discussion that was not asked for as a joint work, every letter, time and refusal stays the same.

## 2. What was decided and what was not chosen

A joint work is a discussion with one more setting, `make`. There is no new MCP tool, and only the person starts it, as with a discussion. The core knows no plugin id, does not read the content of the texts and runs no commands. It looks only at revisions, file hashes and short report fields. Only one conversation makes changes at a time. Several can check at the same time.

This was not chosen, and why. All of it is kept open for later (section 14).

| Not chosen | Why |
| --- | --- |
| The core runs the test commands itself | The exit code would be proof, but the core would run code written by an AI outside the sandbox and the permission check of the app |
| A command around the command, such as `aic check` | A permission rule in which the person allowed `npm test` does not fit the wrapped command |
| Comparing the whole folder or `git status` | Every check would become old whenever a build or a test writes its own files. AIC looks only at files an AI reported |
| Several conversations making at the same time, a git worktree for each conversation | A change found at a handover can be written down as the change of the conversation that had the turn to make only if there is just one. Worktrees are needed only when several make at the same time |
| A list of who may make and which screens may change | It would add more for the person to look at in the start window. Who makes and who checks is written in the [jobs](discussion-teams.md) |

## 3. The fields

They are all inside the `turn` field of `apply_operation` ([taking turns](turn-taking.md) section 3).

```ts
turn?:
  | { do: 'ask' | 'change'; ...; make?: { folder?: string; commands?: string[] } | null }
  | { do: 'give'; to: string[]; task: 'make' | 'check'; changed?; ran?; check? }
  | { do: 'answer'; agree?; changed?; ran?; check? }
  | { do: 'finish'; result: { answer; aside?; unchecked?: string }; changed?; ran?; check? }
// changed: string[]
// ran: { command: string; exit: number }[]
// check: 'ok' | 'problems' | 'not_checked'
```

1. **`make`**: with `{}`, only the screens of this work change. With `folder`, files in that folder may change too. In `change`, `make` replaces the earlier one as a whole, and `null` turns it back into a discussion. It is not saved in a team.
2. **`make.folder`**: one full path of a folder that exists on this computer, up to 300 characters. AIC follows all links and stores the real path. A whole drive, the home folder and folders around it, the AIC data folder and anything in or around it, and network and device paths are refused with `turn_folder`. It is checked once more when [Start] is pressed.
3. **`make.commands`**: up to 5 commands to run in that folder. Each is one line of up to 200 characters. A command with `;`, `&`, `|`, `<`, `>`, `` ` `` or `$(`, the same command twice, and commands without a folder are refused with `turn_command`. Longer steps go into a script of the project.
4. **`task`**: the leading conversation always writes it when it gives a turn. `make` goes to one name only, `check` can go to several.
5. **`changed`**: the files that were changed, added or deleted, as paths below the folder. Up to 100, and `[]` if there are none. With a folder it is required in the answer to a turn to make, in `give` and in `finish`. A path that leads out of the folder is refused with `turn_bad_path`, also through `..` or a link.
6. **`ran`**: allowed commands with their real exit codes. A command that was not allowed is refused with `turn_bad_command`.
7. **`check`**: required in the answer to a turn to check. The leading conversation writes it when it checked something itself.
8. **`result.unchecked`**: when the work ends without being fully checked, what stays open and why. Up to 1000 characters.

All fields are checked before anything is saved. A refusal changes nothing, the turn stays where it is, and the text of the refusal gives the form to send. These fields in a plain discussion are refused with `turn_not_joint`. The guide for the AI is the section `joint_work` of `read_tool_guide`.

## 4. What AIC enforces and what it only tells the AIs

| AIC enforces | The AI is only told |
| --- | --- |
| Only the person starts it, and only from a window that showed the folder and the commands | Change no files outside the allowed folder |
| A turn to make goes to one conversation only | Run no commands that were not allowed |
| Writes to AIC screens that do not fit the turn and its task are refused (section 8) | Do not commit, push, install, publish or send |
| AIC compares changed files and screens itself and numbers them | Change no files in a turn to check |
| A check of one's own change does not count | Change and run nothing in a conversation that is not open in the folder |
| `finish` is refused while something is missing and not named | Never get around a permission check of the app |

The wake text has the allowed folder and commands exactly as they are, and says whether this is a turn to make or to check. It does not have the topic or texts of other AIs. The same facts are at the top of the answer of `read_changes` in every turn, because the wake text of an older `aic bridge` still says to edit no files.

The AI is told to run each command exactly as written, one at a time, and to edit files with the file editing tool of its app, not with a shell. When commands are joined, the app asks again even if the command is allowed, and the work stands still until the person answers (section 12). AIC never answers a permission question for the person and never turns off a permission check of an app.

## 5. Change numbers, authors and checks

AIC compares each time a `give`, `answer` or `finish` arrives, before saving. If something changed, the number goes up by one.

- **Files**: AIC reads all files reported in `changed` so far again and compares them by a hash of the content. A file reported for the first time counts as changed. A file reported before counts as changed when it is different now, even if it was not reported this time. A deleted file is a change too. For a file over 20MB, or when one comparison would read more than 200MB, size and time are compared instead. AIC looks at up to 500 files and keeps only the number of the rest. A file that another program locks for a moment is not a change.
- **Screens**: other screens that changed in the revisions since the last comparison. The discussion screen, memos, questions and what a screen received from a relay do not count. Screens changed by the person get a number too.
- **Author**: the conversation that has the turn to make, or the leading conversation while it has the turn. If something changed during a turn to check, it counts as the change of the conversation that got that turn, or of all of them if several got it together. If a file changed during a turn to check, or a file changed that the conversation with the turn did not report, a conversation that made something earlier may have edited it late, so AIC writes it down as the change of every conversation that made something so far too. If only the person changed screens, it is written down as the person's change.
- **Check**: it belongs to the number at the time the turn was received, because the checker may not have seen what changed while it was reading.

AIC keeps every change that no other conversation has found ok, together with its author. The `ok` of a conversation clears only changes made by others, up to the number it looked at. So nobody can approve their own change, also when the person renames a screen or another conversation makes something after it. If two conversations each made something, they finish by checking each other's part.

After the last change of files, every allowed command has to end with exit code 0. If only screens changed, an earlier run still counts. An exit code written by the conversation that made the change is accepted too.

If the allowed folder, or a reported file in it, becomes a link to a place outside after the start, AIC can no longer compare it. From then on no check counts.

## 6. The first turn and the times

**The first turn.** A member gets the first turn, a turn to make, only if the ask named exactly one member in `to`. In every other case the leading conversation gets the first turn, and makes something itself or hands out the work. Nothing has changed yet, so there is nothing to check, and a conversation that is there to check should not get a turn to make.

**Times.** A turn to change and test takes longer than a turn to write, and a conversation that waits for the person at a permission question looks to AIC only like a quiet one. AIC waits long, so that a permission question in the night does not end the work. Unlike in a discussion, AIC does not ask the leading conversation after 30 minutes, and `wait`, `skip` and `drop` are refused ([taking turns](turn-taking.md) section 7).

| Who has the turn | Woken once more | Taken out, or the end | The band says it is quiet |
| --- | --- | --- | --- |
| Discussion | 5 minutes | 12 hours. For a member, AIC asks the leading conversation after 30 minutes. 30 minutes after AIC noticed it, if the window is surely closed | 5 minutes |
| A conversation that checks, while another member remains | 20 minutes | 60 minutes | 10 minutes |
| A conversation that makes, the leading conversation, the only member left | 20 minutes | 12 hours | 10 minutes |
| A Claude Code conversation whose window looks closed | 20 minutes | 30 minutes after AIC noticed it | At once when AIC notices it (15 seconds after it is gone) |

- A closed window cannot be waiting for an answer, so AIC waits only a short time and names that conversation in the band. For Codex, AIC cannot tell a closed window from a waiting one, so the long time applies.
- When a conversation that was making something is taken out, half a change may be there. AIC counts it as a change, raises the number by one and tells the leading conversation to look for half-done changes first.
- In long work, a conversation is told to call `read_changes` with `doing` about every 10 minutes, to show that it goes on.
- Rounds are as in a discussion, and the person can add more while it runs ([turn-taking](turn-taking.md) section 3 item 14). What the leading conversation makes or checks in its own turn uses no round.

## 7. The end

`finish` is refused with `turn_unchecked`, with a list of everything that is missing, while any of these is there:

- a change that no other conversation has found ok
- a check that found problems and is not settled yet. It is settled when the conversation that found them says ok later, or when an AI repaired something and a conversation that did not make that repair says ok. The ok of the conversation that made the change with the problem counts only when the one that found the problem made the repair. This is the same when the leading conversation repairs a problem in the same request in which it reports it. If the conversation that found them was taken out because it gave no answer, an ok from another conversation that did not make the change settles it. A change by the person on another screen alone does not settle it
- an allowed command that was not run after the last change of files, or did not end with 0
- a member that still has a turn to make

If that cannot be done, the leading conversation sends it again with `result.unchecked`, which says what stays open and why. Then it is accepted, also with no rounds left and with problems left.

| Outcome | Meaning |
| --- | --- |
| `checked` | Nothing is missing, and `unchecked` was not written |
| `open` | Something was not checked |
| `unchanged` | Nothing changed and nothing is left open. If a check found problems or a command did not end with 0, the outcome is `open` even when nothing changed |

The reasons for the end are the same as in a discussion. A work that ended without a closing text, by [Stop] or by a long silence, is recorded as `open` and never as `checked`, because AIC could not compare what was done last. What was already changed is not undone.

## 8. The gate for screens

For a conversation that is part of a running joint work, the core looks at the turn and its task before it looks at the cursor. This is the same when the cursor is off (`Engine.requireJoint`, `Turns.gate`). The writes of a conversation that was taken out are refused with `turn_not_member` while the work runs. The job written for a role (`jobs`) is text for the AI and is not checked.

| Write | Accepted when | Otherwise |
| --- | --- | --- |
| A request with `turn` | It writes on the discussion screen | `turn_wrong_screen` |
| Without `turn`, on the discussion screen | The conversation has a turn | `turn_not_yours` |
| Changing another screen, adding, renaming, removing or restoring a screen, `restore`, import, resolving a conflict | It has a turn to make, or it leads and has the turn | `turn_check_only` in a turn to check, `turn_not_yours` without a turn |
| Writing a screen into a file on disk (`sync_file`) | The same, and the file is inside the allowed folder. Never with `make: {}` | For the turn as above, and `turn_file_outside` if the file is outside the folder |
| Sending to, changing or observing an external connection, proposing a screen switch | Never | `turn_outside` |

- **What is not looked at.** Memos, questions, reading, output files, writes of the person, and writes of conversations that are not part of the joint work. When the last two change a screen, the number goes up and earlier checks are old.
- **After the stop.** If a conversation had a turn in which it could change something when the work ended, its first screen write after that and its writes in the next few seconds are refused with `turn_halted`, so that several requests already sent do not go through one after another. A deliberate repeat after that is accepted, because it may be something the person asked for in the chat.

## 9. The person's screen

- **The start window.** Its title is "Start an AI joint work", and below the topic there is a part "Work" that can only be read. It shows the folder that will change, the commands, and whether the folder has git. To change it, the person tells the AI that asked. For git, AIC only looks for `.git` in the folder and above it and does not run git. Only a screen that drew this part sends `make: true` with `start` of `POST turns`. Without it the core refuses with `turn_make_unseen`, so that a person with an older page open does not allow a folder and commands they did not see.
- **The band.** It is called "AI joint work, round 2 of 5" and says which AI is making changes or checking, how many changes there were, and whether the last one is checked. At the end it says whether everything was checked, something was not checked, or nothing changed.
- **[What I said first].** Below the conclusion there is "Not checked".
- **Remote people.** They see that it is a joint work and its outcome, but not the folder, the commands, the names of files or the number of changes.

How a person uses it is in the [guide](../guide/ai-discussion.md) section 11.

## 10. What the plugin gets

The core puts `made` into `ctx.turn` of the operation that writes the text (`TurnMade`). It is there only in a joint work, and an AI cannot send it.

| Field | Meaning |
| --- | --- |
| `change` | The number of the change this text hands over |
| `files`, `more`, `screens` | The names of the files and screens in that change. At most 10 of each. For the remaining files there is only the number |
| `person` | `true` if only the person changed something |
| `check`, `of` | The result of the check and the number of the change that was checked |
| `ran` | The commands that were run, with the exit codes the AI wrote |

AI Discussion saves this with the record of the text and shows it small below that text. It is in the saved HTML too. If something changed after a check, the line of the check also says "It changed again after this". In the text an AI reads, there are lines that start with `Recorded by AIC:`. They are less indented than the text, so a text cannot imitate them.

## 11. Storage and old files

- The discussion in `turns.json` has one more optional field, `joint`. The `format` of the file is the same. It has the settings, the numbers, the reported files with their values, the checks, the runs and the last change. So after a restart of the core the turn, the numbers and the checks are still there, and the conversation with the turn is woken again.
- If any part of `joint` is damaged, the whole field is dropped and the work goes on as a discussion. An older core that does not know the field also goes on as a discussion. The permission can only become less, never more.
- The record of an ended discussion ([what a discussion is told](discussion-context.md) section 2) also has `made` (the number of changes and the outcome) and `result.unchecked`. The AIs of a discussion that continues it are told both. Old records without them are read as before.
- The content of the compared files is not stored. So AIC cannot bring files back.

## 12. What the trials showed

They were done on 2026-12-25 with Claude Code conversations in temporary folders.

Before it was built, only the wake text was tried:

- Conversations that AIC woke started the work, also when the user had said nothing about it in the chat: 8 of 8.
- Conversations joined commands (`cd ... && ... ; echo $?`), and then the app asked even with a rule that allowed the command: 4 of 4 stood still.
- With the text to run each command exactly as written, alone, 5 of 5 finished without one question.
- All 9 conversations that got a late answer to a permission question went on and finished correctly.
- The exit codes the conversations reported were right in 14 of 14.

After it was built, full runs were done with a real core:

| Trial | Result |
| --- | --- |
| Code. One conversation makes, one checks | It ended as `checked` after 60 seconds. All 15 tests that the AIs did not see passed too |
| An AIC note. Only screens, no files | 125 seconds. The checker found real problems twice, and after the repairs its third check found none. It ended as `open`, because the leading conversation wrote in `unchecked` that the screen had been checked only as text |
| The conversation that was to make something was open in another folder | It changed nothing and said so. The leading conversation made it instead, and the outcome was `open` |
| [Stop] while something was being made | The file already written stayed. The conversation went on for a little while, then noticed the stop and ended |

## 13. Limits

- **A file nobody reports is not seen.** If neither the conversation that changed it nor the one that checked names it, it gets no number. The checker reading the real files is the only guard.
- **AIC does not know who edited a file without having the turn.** If a conversation that made nothing before edits a file without the turn and is then given the check itself, it can approve its own edit, and that also settles a problem found before.
- **Exit codes are the word of the AI.** AIC neither runs nor sees the commands.
- **AIC cannot stop files and commands.** Whether a chat can change other files or run other commands is decided by the permission settings of its app. [Stop] does not halt a conversation that is already working either.
- **A permission question without an answer stops that turn**, until someone answers or the time in section 6 is over.
- **Requests without a session do not pass the gate of section 8.** For a request sent directly over HTTP with the AI's connection ID, the core cannot know which conversation it is. If it changes a screen, the change still gets a number.
- **A conversation without a turn can move the work folder** (`set_work_folder`). This does not change the content of a screen or a file, so it is not refused.
- **Not tried.** Codex conversations in a joint work, an older `aic bridge`, PostgreSQL and SQL Server, macOS and Linux.

## 14. What stays open for later

- The core or a wrapping command runs the tests. Then the exit code is proof. The problems in section 2 have to be solved first.
- Finding changed files nobody reported. First there has to be a way to tell build output apart.
- Several conversations making at the same time (git worktree), several folders, several AIC works.
- A list of who may make and of screens, and commands only for some conversations.
- Starting a joint work in the window where the person picks the conversations. Today the way is to tell an AI.
- `make` in saved teams.
- Showing that Codex waits for a permission, and telling a closed Codex window from a waiting one.
- Undoing a whole change, showing the differences of files on the screen, a commit after the end, and a button that takes one AI out while the work runs.

rawdev may still change these: the times in section 6, accepting exit codes from the conversation that made the change, using jobs instead of lists, and not starting it by hand in the window.
