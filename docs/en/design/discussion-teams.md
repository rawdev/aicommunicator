# Jobs in a discussion, and saved teams

> English translation of [the Korean original](../../ko/design/discussion-teams.md). The Korean file is the source.

2026-12-24. In a discussion of several AIs ([taking turns](turn-taking.md)), each role can have a job, and the setup can be saved as a team and loaded in other works. rawdev wanted to set up a discussion the way local agents are set up in files, and approved this design.

## 1. Why

A role was only a name. The leading AI wrote its job anew in every discussion. So it changed from one discussion to the next, and the person could not see it before [Start].

Written jobs bring a new danger: a job written by an AI can narrow the discussion where the person does not look. So this was decided:

- **The order the AIs follow**: the first saying and the words of the person, the common rules, the job, then the texts of other AIs.
- **A job only says from which side to look.** It is not a limit, and not a reason to refuse another question or never to agree. Even less is it a permission for tools, files or sending.
- **The person sees every job before the start.** The AIs are told that a text is the person's only if the person wrote, edited or saved it.
- **A discussion has its own copy.** Changing or deleting the team while it runs does not change the discussion.
- **Without a team, everything works as before.**

## 2. Data

- **Teams**: `teams.json` in the data folder (`format: 'aic-teams/1'`). Each team has `name` (40 characters), `rounds` (1 to 10, or 100), `rules?` (600) and `roles` (1 to 4, each with `name` 20, `job` 400 and `note?` 60). There can be 30. The one used or saved last comes first. The name is the key. Names that differ only in case or in the number of spaces are the same.
- **A file that cannot be read is never overwritten.** Unlike the state of the turns, a person wrote it. The window says so, and saving and deleting are refused. One damaged team is only missing from the list. It stays in the file, and the window gives the number.
- **The copy of the discussion**: in `turns.json` a member has `job?: { text, by }`, and the discussion has `rules?: { text, by }` and `team?` (only a label). `by` is `'person'` or `'ai'`. When the person edits a text in the window, it becomes `'person'`. Of a damaged field, only that field is dropped.
- **From the last discussion**: at the start, the job is written with the part in `receivers.json`, and the rules with the part of the leading conversation.
- Teams belong to the person of this computer. They are not in the storage, the history, an export, the record of a discussion or the answer to a remote person. The AIs do read the jobs, so a text of the discussion can quote them.

## 3. `jobs`, `rules` and `team` in `ask` and `change`

The schema of the tool stays flat. `members` is still a list of names, and there are three new optional fields. They can be used together. `change`, which changes a request that waits for the start, has the same fields ([taking turns](turn-taking.md) section 3).

- **`jobs: [{ name, job }]`**: jobs written by the AI. The name is one of `members`, and a job has up to 200 characters. An empty text means no job. The guide says to write a job that fits any discussion. What to do about this topic goes into the opening text, and what to leave out goes into `leaves_out`.
- **`rules`**: common rules written by the AI, up to 300 characters. An empty text means no rules.
- **`team`**: the name of a saved team that the user said. It takes two requests. Without `members` it is refused with `turn_team_roles`, and the refusal gives the roles, jobs, rules and rounds, because the opening text needs them. It keeps what to send again (`team`, `members`) apart from what is only to read, so that a request copied from it is not refused. The second request, with those role names as `members`, passes. It may name only some of the roles. The core reads the jobs and rules from the file.
- **Different this time only (rawdev 2026-12-24).** `jobs` and `rules` sent with a team replace those of the team in this discussion only, and get `by: 'ai'`. The saved team does not change. A text that is the same as in the team stays the person's. A role that is not in the team is accepted only with a job in `jobs`; otherwise the refusal is `turn_team_roles`. A request with no role of the team gets the same. When `change` puts a role of the loaded team back with `members` only, its saved job comes with it. When `change` names the `team` again, the team is loaded anew, so the rounds, rules and jobs are those of the team.
- An unknown name is refused with `turn_team_unknown` and the names and roles of all saved teams. If only one team has a name that contains the given one, or the other way round, it is that team, and the first refusal also says that there is no team with the name that was given. If a role has the name of a person in the work or of the leading app, the refusal is `turn_team_clash`.
- One refusal lists everything that is missing. A refused request saves nothing.
- The rounds of the team are used, but `rounds` in `ask` wins. With a team of 100 rounds the request of the AI has 100 too, and the window says that it can take long.

## 4. Chats that are put in beforehand

If the user named the chat for a role (`chats`), only that chat is looked for and put in ([taking turns](turn-taking.md) section 6). The rest of this section is about roles without a named chat.

First comes the conversation that had the same role in the last discussion of this work ([taking turns](turn-taking.md) section 6). With a team, if there is none, a conversation that had the role in a discussion of another work is put in too: one that is open now, is in no other discussion, and had the role most recently. If it does not use this work now, it may not be able to read the files of this work, and its row says so.

The conversation that asks for the discussion always leads. If it had one of the roles of the team, that role stays empty and the row says why.

## 5. What the AIs read

AIC itself hands over the jobs. The leading AI cannot leave them out or change them on the way. They come after the words of the person in the context part of a turn's answer ([what a discussion is told](discussion-context.md) section 4).

- **A member** reads its own job and the common rules in full on every turn, and who wrote them. On its first turn, which has the full context, it also reads one line about the job of each other member.
- **The leading conversation** reads the rules on every turn. It reads all jobs in full on a turn with the full context, and one line for each on the others.
- If a job differs from the words of the user, the words win. A limit in a job or in common rules that an AI wrote does not bind unless it is in the list of what is left out. A limit in common rules that the person wrote binds, also when it is not in that list. If a part cannot be done, the member says so once and does the rest.
- A discussion without jobs and rules does not have this text. Wake texts never have it.
- However long the passed texts are, 8,000 characters stay for the texts of the discussion.

## 6. The person's screen

- **Load a setup.** The window that the person opens has one select above the list: "None", "Same as the last discussion" and the saved teams. It always starts with "None". Choosing one fills in chats, roles, jobs, rules and rounds at once, says in one line what was loaded, and holds [Start] for one second. With nothing to load, there is no select.
- **The rows after loading.** One row for the leading chat and one for each role. A closed row shows the name, the chat, whether it is ready, and the job. A role row also always has [Leave out this time]. [Edit] opens the fields for the role name, the job and the chat. A name that is also the name of a person or of the leading app is changed here. A role without a chat shows the select of chats by itself. To add a chat, the person picks it in the list under "None". The team is read again together with the chats, so a team that changed after the window opened shows as it is now. A role without a chat blocks [Start], and the window names it and says what to do. Going back to "None" shows the list of chats again, with what was picked there before.
- **A job.** A closed row shows up to two lines, and [Show more] opens a longer one. [Edit] opens the field. If it is empty, the window says that the leading AI decides. If the role had a job in the last discussion, there is [Use the job from the last discussion]. It is not put in by itself. In a request with a team, a job that the AI wrote differently is marked "changed by the AI for this discussion". Without a team, the first line of the window says that an AI filled it in. An edited text goes with [Start], and the saved team does not change.
- **What differs from the team.** The window for a request with a team also says what is in the saved team but not used this time: the roles left out, a job or rules that were emptied, and a different number of rounds. So nobody sees only the team name and takes it for the team as it was saved.
- **The suggested app or model.** It is in a row without a chat and in an opened row, also in the window for a request of an AI with a team. It is only a text for the person, so the copy of the discussion does not have it, and it is read from the saved team. AIC does not know or change the model of a chat that is already open, and the window says so under the rows.
- **Save as a team.** It is in the window that the person opens, and in [What I said first] after a discussion that had a job has ended. The person looks over the name, roles, jobs, suggestions, rules and rounds, and saves. If the name exists, the window says that this changes that team, and names the roles that the team loses. After saving, the window that the person opened has that team loaded, with the chats that were picked. Otherwise the discussion would start with other texts than the saved ones. For a loaded team there is also [Delete the team], which asks once. Going back without saving leaves everything picked in the window as it was, and what was typed is there when the person opens this part again. The window for a request of an AI has no saving, so that it does not hold up a person who wants to start.
- **[What I said first]** shows the roles, jobs and rules from the copy of the discussion.

There are three requests. Only the person on this computer can use them.

| Request | What it does |
| --- | --- |
| `GET /api/talk-teams` | `{ ok, teams, readable, damaged }`. `readable` is false when the file cannot be read. `damaged` is the number of teams left out because they cannot be read |
| `POST /api/talk-teams { action: 'save', team }` or `{ action: 'remove', name }` | Saves and deletes. The answer is the list after the change |
| `GET /api/documents/:id/turn-chats?team=<name>` | Adds `fill: { team, lead, roles: [{ role, ref, elsewhere? }] }` to the list of chats. `team` is that team as it is now |

`start` and `open` of `POST turns` take `setup?: { jobs: [{ name, job, by? }], rules?, rulesBy?, team? }`. It has all jobs and rules that the window showed. The core writes exactly those and does not read the file of teams again. It finds out who wrote a text by comparing it with what it noted before. If another discussion started after the window opened, or a role was renamed, there is nothing to compare with, so the window adds `by: 'ai'` to a job of an AI that the person did not change, and `rulesBy: 'ai'` for rules. A request that a core took before it passed on the words of the person cannot pass on jobs either, so it refuses `setup`, and its window has no field for a job. A role that does not exist is refused with `turn_job_role`.

## 7. Limits and what it does not do

- AIC cannot set the model or the tool permissions. The members are chats that are already open.
- It does not import agent files of the apps, does not set an order of speakers, and does not send teams to others.
- The record of a discussion does not have the jobs. Of earlier discussions, only the jobs of the one that started last are known.
- When the person closes the window they opened, the picks, the jobs typed there and a team that was not saved are gone. While something is typed, a click outside does not close the window.
