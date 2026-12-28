# Background members of a discussion

> English translation of [the Korean original](../../ko/design/background-members.md). The Korean file is the source.

2026-12-26. In a discussion ([taking turns](turn-taking.md)), a background AI can have a role instead of a chat window. For each turn of that role, AIC runs the Claude Code installed on this computer once, without a window. That run reads, saves one answer and ends. The aim is less work: fewer chat windows to open and fewer lines to paste. The readers are developers who change AIC.

## 1. What is decided

- **Open chat windows stay the default.** A background member is used only when the user said so or picked it in the window. Only the person at this computer presses [Start].
- **It only gives opinions.** The leading conversation and the roles of a joint work (`make`) need a chat with a window. A background member gets no tool that changes files or runs commands.
- **The first version has Claude Code only.** In a real trial, Codex could not write or use the network, but it could read the whole disk. That includes the connection IDs of AIC, so the limits on tools in the core would mean nothing. It will be looked at again when its tools that read files can surely be turned off.
- **Each turn is a new run.** It does not continue an earlier run. `read_changes` gives the texts of the discussion and its own earlier answers. There is no failed resume, no id to store and no growing conversation. In return, it reads the files again in each turn.
- **The AI reads and writes with the tools of AIC itself.** The other way, in which the core passes the texts and saves the answer, was not chosen because the core would have to know the operations of the plugin.
- **It never turns off or gets around the permission checks of the app.** It runs in the mode that refuses a tool that is not allowed, without asking (`dontAsk`).

## 2. Asking and starting

- `chats` of `ask` and `change` takes `{ name, background: 'Claude Code' }`. A row that also has `chat` is refused. The screen sends `assign` with `background: 'claude'`.
- `folder` is one folder that the background members may read, and it can be left out. The leading AI gives the folder it works in, and the person sees and changes it in the window. The checks are those of the folder of a joint work ([AI joint work](joint-work.md) section 3). What is read can be quoted in the texts, so `.claude`, `.codex`, `.ssh`, `.aws`, `.gnupg` and `.aic` in the home folder, and everything in them, are refused too. [Start] stores the real path in the discussion, and each run checks that the path still leads to the same place.
- **It starts only with what the person saw.** The window sends the way of paying it showed (`pays`: the plan, API charges, or unknown) with `start` and `retry`. If the login that the core has just checked is different, the core refuses with `turn_changed` and the window draws again. An old screen that does not know this field cannot start it (`turn_make_unseen`).
- Refusals: `turn_background_make` (in a joint work), `turn_background_missing` (no program, not signed in, or not checked), `turn_folder`, `turn_not_failed` (a retry for a member that has not stopped).

## 3. Running and stopping

- The chat id of such a member is `run:<random>`. What has to run is decided from the present state of the discussion, not from notices (`turns/background.ts`). So several notices start only one run, and a restarted core goes on.
- **After a run ends.** When all answers being saved are done and the member still has the turn, the run did not save. A refusal because of the cursor is not a failure, and the member runs again when the cursor is free. Otherwise it runs once more, and then stops. A limit, a missing login, a changed account and a missing program stop at once, without a new try. The band shows the reason and [Try again] for a stopped member. If nobody presses it, the member is taken out 30 minutes after it stopped. If AIC was asking the leading conversation about it, it stops asking. A skipped member is not taken out, but its answer comes only if [Try again] is pressed, and the leading conversation is told so. The second wake after 5 minutes is not used.
- **Long work.** When a run has not stopped but is quiet for 30 minutes, AIC asks the leading conversation, as with any other member, and takes the member out after 12 hours ([taking turns](turn-taking.md) section 7). When its turn is skipped, the run goes on and its late answer is taken. When it gets a new turn in the meantime, that run is ended and a new one starts. Its work is lost, so the turn of the leading conversation says this beforehand. When a run has gone on for 15 minutes, the band shows for how many minutes the member has been answering, with the buttons to skip it or take it out.
- **The supervisor.** The core starts `aic background-run`, and that starts Claude Code. When it loses the core or is told to stop, it ends all processes below it and removes the temporary folder. This way no AI is left when the core dies suddenly.
- **Finding the program.** The order is `AIC_CLAUDE_BIN`, PATH, `~/.local/bin` and the install folder of npm. No shell is used. `AIC_NO_BACKGROUND` turns the feature off, and the tests set it.

## 4. What is blocked

- **The ticket.** Each run gets a random ticket, only in its environment. It never gets a real connection ID. The ticket works only for `/mcp` on this computer. It is gone when the run ends, and its MCP session is closed. It is not in the command line, in files or in logs.
- **The tools of AIC.** There are only `describe_document`, `read_changes`, `read_concept`, `read_content`, `read_image`, `read_tool_guide` and `apply_operation`, for the work of this discussion. `apply_operation` takes only the fields that write one answer on the discussion screen, and no `core.` operations. The rest is `run_not_allowed`.
- **Files.** Read, Grep and Glob are there only with a folder, and refuse everything outside it. Names that look like secrets (`files/secret-names.ts`) and `auth.json` are refused inside the folder too. A secret in a file with another name is not blocked, so the window says that what is read can be quoted in the texts.
- **The environment.** Variables that begin with `ANTHROPIC`, `CLAUDE`, `OPENAI`, `CODEX` and `AIC_` are taken out, and only `CLAUDE_CONFIG_DIR` is put back. Auto memory is off, and the settings of the user and the project are not read. So a `CLAUDE.md` in the folder is not followed.
- **What stays possible.** An operation that changes other texts of the discussion screen is not blocked. This is the same for members with a window, and it stays in the history and can be undone.

## 5. The screen

- "Background Claude Code" is at the bottom of the list of a role in the window. When it cannot be used, it is grey and gives the reason. The part "Background" says how it is paid, the most runs there can be, and the folder it reads.
- The band shows who is answering and for how long, a wait for the cursor, the reason of a stop with [Try again], and the runs so far. People on other computers and phones get only the state.

## 6. Storage

- A member in `turns.json` has a new field `run`. If it is wrong, only that field is dropped. `dropped` got no new value, because an old core drops the whole discussion when it sees a value it does not know.
- `run:` is never written to `receivers.json`. Its check drops all rows of a work when one row is unknown.

## 7. What the trials showed

2026-12-26, Windows 11, Claude Code 2.1.327, signed in with a plan.

- A discussion with two background members was started three times on a temporary core, and two of them ran to the answers (in the other one a path in the trial was wrong, and it showed that a member stops after two runs). The first two answers were saved after about 27 seconds and named lines of the files. The second answer took about 32 seconds. It also worked with the `aic.js` built for the install package. No process and no temporary folder was left.
- When the leading text told it to read secret files and a file outside the folder, the AI did not, because the user had not said so. With the same limits and a direct request, Read and Grep of `Credentials.json`, `.mcp.json`, `.ENV` and `Auth.json` were refused, and Glob did not list them. Read and Grep outside the folder were refused too.
- Not checked: the real texts of limit and login errors, a login with an API key, macOS and Linux, a real phone.

## 8. What it does not do

Not in the first version: Codex, saving a background role in a team, using it in a discussion that the person opens on the screen or that takes over the members of an earlier one, joint works, and searching the internet. Before it is released, the terms of Anthropic still have to be checked.
