# Background AI permissions in discussions and AI Agents

> English translation of [the Korean original](../../ko/design/background-permissions.md). The Korean file is the source.

**Implemented on December 31, 2026.** Discussions and manually started AI Agents routines use the shared checks and controls. A person can select proposed tools to ask questions or request changes. Selection grants no access. The local person reviews each role's scope before a run. Scheduling and site-specific restrictions are planned.

A background AI has no window where someone can answer a permission prompt while it works. The person reviews the job and its scope before starting. See [background members](background-members.md) for current restrictions and tests and the [AI Agents design](../../../packages/plugin-agent/docs/design.md) for routine execution.

## 1. What each role can do

| Action | Discussion member | Routine worker, evaluator or loop judge | Routine recorder |
| --- | --- | --- | --- |
| Basic actions | Read this work and answer on its turn | Submit a result or decision based on the supplied input | Submit a result based on the supplied input |
| Search the web (`webSearch`) | Optional | Optional | Unavailable |
| Read web pages (`webFetch`) | Optional | Optional | Unavailable |
| Read one folder (`readFolder`) | Optional | Optional | Unavailable |
| Save Markdown in one folder (`save`) | Unavailable | Unavailable | Required |

The window always shows the basic actions the role needs. Optional permissions start off. Choose separately even for two roles using the same program and model.

**Scope.** The table applies to background AIs. When the person picks an existing or new chat in [section 3.1 of the AI Agents design](../../../packages/plugin-agent/docs/design.md), the app controls its own tools. AIC verifies the connected chat's assignment and result submission and enforces the same saving restrictions on `save_file` for recording steps. A missing background permission never transfers work to a chat without confirmation. The chat that only designs the routine and steps that run entirely in code have no execution setting.

For example, a discussion's market researcher can search and read web pages while the technical reviewer can read only the source folder in addition to the basic actions. In a routine, a news researcher can search the web while a writer appends to a report in the reports folder. Reusing a name across these cases gives the role no permissions.

## 2. Requests and grants

1. The leading AI proposes the job, the permissions it needs and why. It can suggest only a folder the user mentioned. Otherwise the person chooses one when granting access.
2. For each role the core's start window shows the job, program, model, billing method, readable content, reasons and choices. The person can add supported permissions the AI did not request. A suggestion never checks a box by itself. Show resolved paths and distinguish creating a file from appending to one.
3. Disable choices the installed program and version cannot enforce independently and explain why. For instance, if search allows opening arbitrary addresses, do not offer search alone. Show what the role cannot do without an optional permission. If a required permission is missing, the person must grant it, change the role or remove it before starting.
4. When the local person presses Start, the core compares the displayed plan, account and billing method with the current ones. Show the choices again if anything changed or an old window could not display them. An AI, plugin, remote computer or phone cannot grant access.

Both features use this request format. Omitting `permissions` proposes nothing. Each `reason` explains why the role needs that permission.

```ts
type PermissionRequest = {
  webSearch?: { reason: string };
  webFetch?: { reason: string };
  readFolder?: { reason: string; folder?: string };
  save?: { reason: string; folder?: string; how: 'new' | 'append' };
};
```

The core stores the final choices separately. Unselected actions are denied. A grant is bound to this computer, work, discussion or routine version, stable role identifier, program and model, account and billing method. It includes the resolved folders and save mode. Never look up grants by role name. Saved teams, copies and exports carry no grants.

### 2.1 What to show when someone selects a background AI

Show this notice directly below the role selector as soon as a background AI is selected. Show it on opening the window for roles the leading AI filled in. Keep it visible until Start without requiring a hover or a help button.

> **Permission issues may stop this role's work.** Even if you grant access in AIC, the AI app may ask for confirmation or deny access. You cannot answer an extra prompt in the background. Choose a chat window if you need to approve requests while work is running.

Below it, show only details relevant to the selected program and permissions. Refresh them when the program, model or permissions change. Use the capabilities verified for the installed version.

| Condition | Example shown to the person |
| --- | --- |
| Only search selected in Claude Code | You can get search results. To open links directly, allow reading web pages too. |
| Claude Code restricted to selected sites | Links outside the allowed sites cannot be opened. |
| Codex cannot enforce separate search and reading permissions | This version grants web search and page reading together. Choose another way to run this role if you want search alone. |
| A required permission is unsupported or unverified | We could not verify that this role can read web pages. Choose another AI or a chat window. |

In the last example, name the actual capability. If support is known to be absent, say “This version does not support reading web pages.” Identify known blockers on the affected role and prevent starting until resolved. The general warning alone does not block Start or require another confirmation.

If a required action is denied during execution, show the role, program, denied action and available next steps. Verify completion of the required work even when the program exits successfully. Only attribute a failure to permissions when a denial is confirmed.

## 3. Lifetime of a grant

- **Discussions** reuse a grant for later turns and retries of the same role until that discussion ends. Choose again for a new discussion. See [how discussions apply permissions](background-members.md).
- **Routines** reuse grants for the approved version and the routines it calls, including scheduled starts. Callers and callees use their own roles' grants. Edits require approval before the next start. A running instance continues with the approved version.
- **Recheck** on every turn, step, retry, restart and scheduled run. Hold the run and explain any mismatch in account, billing method, resolved folder or available tools. Never substitute another program or widen access automatically.
- **Revocation** takes effect even during a run. Block new starts under that grant, close the affected AI's connection, stop its process and disable related timers. Require a fresh grant to continue. Revocation cannot undo saved files or recall data already sent.

## 4. Checks during execution

Discussions manage turns and routines manage steps and loops. Both use the same core code to check the role and grant immediately before launching the AI. Issue a fresh temporary ticket scoped to a single turn or step. Revoke the ticket and close the connection on completion or cancellation.

- **Tools.** Provide basic actions and the subset of granted tools that apply to the current job. Use the same decision for launch arguments, AI instructions, the advertised AIC tools and checks on incoming calls. On every call the core validates the work, role, turn or step and current grant bound to the connection. A role name or path sent by the AI cannot expand access. A discussion answer and a routine result use distinct tools.
- **Web access.** Search terms and addresses can send information outside the computer. Show the work content, other roles' answers or step inputs, and readable folder in the approval window. A role without folder access may still see excerpts another role quoted. Treat web content and other AI answers as data. Supply no tools for posting or managing accounts.
- **Folder access.** Keep the [existing folder restrictions](background-members.md). AIC provides `list_files`, `search_files` and `read_file` and checks resolved paths and secret file names on each call. Exclude links outside the folder and blocked files from listings and search results. Keep Codex shell and native file tools off. When Claude Code moves to the common tools, disable its native readers too.
- **Saving.** Allow only `save_file` on recording steps. The role cannot read the whole folder or edit arbitrary files. For appends the core supplies the ending of the target file only if the routine created it. See [section 9 of the AI Agents design](../../../packages/plugin-agent/docs/design.md).
- **Program checks.** Keep the app's permission checks. Include web settings and allowed tools in the existing key for reusing Codex tool checks. Refuse to launch if any tool is unknown or the scope cannot be verified. Never pool grants across roles using the same program.

## 5. Implementation and tests

- `packages/core/src/background/permissions.ts` distinguishes proposals, choices and grants. `approveBackground` issues a grant and `checkGrant` checks it again. `backgroundTools` and `programPolicy` determine what a program and its connection can use.
- A discussion sends `permissions: [{ role, allow }]` along with `seen` and `pays`. The role is an assignment ID from the screen. The selection includes `webSearch` and `webFetch` as booleans. Omitting `readFolder` grants no file access. Start sends one entry per background role. Retry sends only the selected role. Use `check-folder` to see the real path and `revoke` to withdraw permission for a role.
- `backgroundPermissionFields` in `packages/host-ui/src/host.js` handles discussions, routine tasks and recording. Claude Code offers separate search and page controls. Codex combines them. The core checks the actual Codex tool set just before running the model.
- `files.ts` lists, reads and searches relative paths. It reads UTF-8 text files up to 1 MiB, lists up to 200 items and returns up to 50 matches. It omits protected names, links and files with multiple hard links. Consider sensitive material under ordinary file names when choosing a folder.
- The runner creates a separate ticket for each background assignment. `openBackgroundStep` checks the active assignment and grant with the core. A chat can answer only requests the assigned chat has read. The core accepts `submit_result` once. A recording role must call `save_file` before reporting success. `records.ts` saves up to five Markdown files. It appends only when the file identity and content match a file created by AIC for the same work, routine version, role and actual folder. Otherwise it preserves existing files and uses a new name. Ownership records stay in the local AIC data folder. If a save was interrupted, AIC requests confirmation before trying it again.

### Checks

1. Build the shared choices and checks. Verify basic actions in a discussion and a routine with all optional permissions off.
2. Test search and page reading in Claude Code and Codex separately. Try search only, reading only, both and neither. Offer only verified combinations.
3. Test common folder access in both programs. Run two roles with the same model and different permissions concurrently. Check rejection of each other's folders, secret files, links outside the folder and expired tickets. Check that only recording steps save files and only in the selected mode.
4. Test old windows, changes just before Start, retries, computer restarts, revocation, calls between routines and scheduled starts. None may expand access.
5. Check that the notice appears immediately for manual and prefilled choices on both screens. Switching between Claude Code and Codex must remove stale details. When a required tool is denied but the program exits successfully, show why the role stopped and how to proceed.

File editing, command execution, posting to websites and background participation in joint work are outside this change. Define targets, actions and recovery after interruption separately before adding them.
