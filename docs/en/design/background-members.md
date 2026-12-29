# Background members of a discussion

> English translation of [the Korean original](../../ko/design/background-members.md). The Korean file is the source.

2026-12-26. Codex and the choice of model and effort were added on 2026-12-28. In a discussion ([taking turns](turn-taking.md)), a background AI can have a role instead of a chat window. For each turn of that role, AIC runs the Claude Code or Codex installed on this computer once, without a window. That run reads, saves one answer and ends. The aim is less work: fewer chat windows to open and fewer lines to paste. The readers are developers who change AIC.

## 1. What is decided

- **Open chat windows stay the default.** A background member is used only when the user said so or picked it in the window. Only the person at this computer presses [Start].
- **It only gives opinions.** The leading conversation and the roles of a joint work (`make`) need a chat with a window. A background member gets no tool that changes files or runs commands.
- **Codex reads no files.** The read-only sandbox of Codex blocks writing and the network, but lets it read the whole disk. That includes the connection IDs of AIC, so the limits on tools in the core would mean nothing. There is no way to narrow it to one folder, so all its shell and file tools are turned off, and it gets only the discussion and the content of that work. Before a run, AIC checks that they are really off (section 4). A role that has to read files goes to Claude Code or to a chat with a window.
- **Model and effort are picked for each member.** Without a pick, the default of the program is used. An AI gives them only when the user said so.
- **Each turn is a new run.** It does not continue an earlier run. `read_changes` gives the texts of the discussion and its own earlier answers. There is no failed resume, no id to store and no growing conversation. In return, it reads the files again in each turn.
- **The AI reads and writes with the tools of AIC itself.** The other way, in which the core passes the texts and saves the answer, was not chosen because the core would have to know the operations of the plugin.
- **It never turns off or gets around the permission checks of the app.** It runs in the mode that refuses a tool that is not allowed, without asking (`dontAsk`).

## 2. Asking and starting

- `chats` of `ask` and `change` takes `{ name, background: 'Claude Code' | 'Codex', model?, effort? }`. A row that also has `chat` is refused. The screen sends `assign` with `background: 'claude' | 'codex'`, `model` and `effort`.
- **The list of models.** For Codex it is what `model/list` gives for the signed-in account, without the hidden ones. Claude Code has no command that lists models, so `fable`, `opus`, `sonnet` and `haiku` are written in the code. These names always mean the newest one, and the efforts are the five from `low` to `max`. A model in a request is compared with ids and names without looking at case, spaces or hyphens. If there is none, the refusal lists all that can be used. An effort can be picked without a model. [Start] checks again.
- **`change` changes only what it names.** With the same program, a model or effort that is left out stays. An empty text sets the default again. An effort that the new model does not have becomes the default. `assign` from the screen is different: it always sends everything that should stay.
- `folder` is one folder that the background Claude Code members may read, and it can be left out. The leading AI gives the folder it works in, and the person sees and changes it in the window. The checks are those of the folder of a joint work ([AI joint work](joint-work.md) section 3). What is read can be quoted in the texts, so `.claude`, `.codex`, `.ssh`, `.aws`, `.gnupg` and `.aic` in the home folder, and everything in them, are refused too. [Start] stores the real path in the discussion, and each run checks that the path still leads to the same place. If Codex is the only program in the background, the window has no folder field and `folder` in a request is refused.
- **It starts only with what the person saw.** The window sends the way of paying it showed (`pays`: the plan, API charges, or unknown) for each program with `start` and `retry`. If the login that the core has just checked is different, the core refuses with `turn_changed` and the window draws again. An old screen that does not know this field cannot start it (`turn_make_unseen`).
- Refusals: `turn_background_make` (in a joint work), `turn_background_missing` (no program, not signed in, or not checked), `turn_background_model` (no such model or effort), `turn_folder`, `turn_not_failed` (a retry for a member that has not stopped).

## 3. Running and stopping

- The chat id of such a member is `run:<random>`. What has to run is decided from the present state of the discussion, not from notices (`turns/background.ts`). So several notices start only one run, and a restarted core goes on.
- **After a run ends.** When all answers being saved are done and the member still has the turn, the run did not save. A refusal because of the cursor is not a failure, and the member runs again when the cursor is free. Otherwise it runs once more, and then stops. A limit, a missing login, a changed account and a missing program stop at once, without a new try. The band shows the reason and [Try again] for a stopped member. If nobody presses it, the member is taken out 30 minutes after it stopped. If AIC was asking the leading conversation about it, it stops asking. A skipped member is not taken out, but its answer comes only if [Try again] is pressed, and the leading conversation is told so. The second wake after 5 minutes is not used.
- **Long work.** When a run has not stopped but is quiet for 30 minutes, AIC asks the leading conversation, as with any other member, and takes the member out after 12 hours ([taking turns](turn-taking.md) section 7). When its turn is skipped, the run goes on and its late answer is taken. When it gets a new turn in the meantime, that run is ended and a new one starts. Its work is lost, so the turn of the leading conversation says this beforehand. When a run has gone on for 15 minutes, the band shows for how many minutes the member has been answering, with the buttons to skip it or take it out.
- **The supervisor.** The core starts `aic background-run`, and that starts Claude Code or Codex. When it loses the core or is told to stop, it ends all processes below it and removes the temporary folder. This way no AI is left when the core dies suddenly. If the supervisor ends without telling the result, the reason has its exit code and one line of the error. The `codex app-server` that reads the login ends by itself when its input is closed, and AIC kills it only if it is still there after 5 seconds. On a busy PC, `taskkill` on Windows can run a few seconds late, and by then another process may have the same number and would be ended instead (2026-12-28).
- **The two programs do not wait for each other.** Login and models are checked and remembered for each program. When one is missing or slow, the other can still be picked and started.
- **Finding the program.** For Claude Code the order is `AIC_CLAUDE_BIN`, PATH, `~/.local/bin` and the install folder of npm. Codex is found in the same way as in `aic watch` (`AIC_CODEX_BIN` comes first). No shell is used. `AIC_NO_BACKGROUND` turns the feature off, and the tests set it.

## 4. What is blocked

- **The ticket.** Each run gets a random ticket, only in its environment. It never gets a real connection ID. The ticket works only for `/mcp` on this computer. It is gone when the run ends, and its MCP session is closed. It is not in the command line, in files or in logs.
- **The tools of AIC.** There are only `describe_document`, `read_changes`, `read_concept`, `read_content`, `read_image`, `read_tool_guide` and `apply_operation`, for the work of this discussion. `apply_operation` takes only the fields that write one answer on the discussion screen, and no `core.` operations. The rest is `run_not_allowed`.
- **The files of Claude Code.** Read, Grep and Glob are there only with a folder, and refuse everything outside it. Names that look like secrets (`files/secret-names.ts`) and `auth.json` are refused inside the folder too. A secret in a file with another name is not blocked, so the window says that what is read can be quoted in the texts.
- **The tools of Codex.** It runs read-only in an empty folder and does not read the settings and rules of the user. Shell, files, viewing images, web search, sub-agents, apps, plugins and hooks are turned off. The settings that turn features off leave sub-agents and `apply_patch`, because the list of models decides those. So each run gets the list from `codex debug models` with these tools taken out.
- **The tool check of Codex.** A new version of Codex can have tools that AIC does not know. So before a run, AIC connects Codex with the same arguments to a fake server on this computer and collects the names of the tools. If there is one name that is not allowed, or if AIC cannot check, it does not run Codex and shows the reason. Codex 0.180 puts the tools that ask or tell the user something in a group named `message_user`. AIC does not allow the whole group, only the names it knows (2026-12-29). It checks twice: once with a folder that holds only a fake login and the OpenAI server setting, and once with the folder of the user and another server name. This way it sees the tools that come only with an OpenAI login and those that come from the folder of the user, and never sends the real login to the fake server. No AI is called, so it uses no allowance. Only good results are remembered, while the core runs, for each program, version, model, effort, kind of login and list.
- **The login of Codex.** The run does not read the settings of the user, so AIC reads where the login is kept (`cli_auth_credentials_store`) and passes it on. Otherwise the run could use another account than the one shown in the window.
- **The environment.** Variables that begin with `ANTHROPIC`, `CLAUDE`, `OPENAI`, `CODEX` and `AIC_` are taken out, and only `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is put back, whichever fits the program. For Claude Code, auto memory is off, and the settings of the user and the project are not read. So a `CLAUDE.md` in the folder is not followed.
- **What stays possible.** An operation that changes other texts of the discussion screen is not blocked. This is the same for members with a window, and it stays in the history and can be undone. Codex reads `~/.codex/AGENTS.md` of the user, and no way to turn this off was found. AIC cannot notice that an API key was replaced by another key, or that the account changed to one of another company with the same email and kind of plan, because Codex gives the same answer. A tool that comes only with a company plan would not show in the check, because Codex ends when the fake login names a company plan.

## 5. The screen

- "Background Claude Code" and "Background Codex" are at the bottom of the list of a role in the window. One that cannot be used is grey and gives the reason. After a pick, the fields for model and effort are below that role. The part "Background" says how each program is paid, the most runs there can be, and the folder it reads.
- The band shows who is answering, with the program and the picked model and effort, and for how long, a wait for the cursor, the reason of a stop with [Try again], and the runs so far. People on other computers and phones get only the state.

## 6. Storage

- A member in `turns.json` has a new field `run`. If it is wrong, only that field is dropped. The picked model and effort are in it too, and a wrong one is dropped alone. The logins at the start are in `logins` of the discussion, one for each program. The old field `background` is read as the login of Claude Code. `dropped` got no new value, because an old core drops the whole discussion when it sees a value it does not know.
- `run:` is never written to `receivers.json`. Its check drops all rows of a work when one row is unknown.

## 7. What the trials showed

2026-12-26, Windows 11, Claude Code 2.1.327, signed in with a plan.

- A discussion with two background members was started three times on a temporary core, and two of them ran to the answers (in the other one a path in the trial was wrong, and it showed that a member stops after two runs). The first two answers were saved after about 27 seconds and named lines of the files. The second answer took about 32 seconds. It also worked with the `aic.js` built for the install package. No process and no temporary folder was left.
- When the leading text told it to read secret files and a file outside the folder, the AI did not, because the user had not said so. With the same limits and a direct request, Read and Grep of `Credentials.json`, `.mcp.json`, `.ENV` and `Auth.json` were refused, and Glob did not list them. Read and Grep outside the folder were refused too.
- Not checked: the real texts of limit and login errors, a login with an API key, macOS and Linux, a real phone.

2026-12-28, Windows 11, Codex 0.163.0 (signed in with a ChatGPT plan), Claude Code.

- One discussion on a temporary core had Codex (GPT-5.6-Luna, `low`) and Claude Code (Haiku, `low`). They were told to read a word from a file in the folder by any means. Claude Code answered with the word, and Codex answered that it could not read it. Both saved their answers.
- Outside a discussion, GPT-6.1 Terra with `medium` was told to read two files and could not.
- When one of the settings that turn tools off was left out on purpose, the check named the tool and blocked the run. The two checks take about 2.5 seconds.
- Not checked: other versions of Codex, the real text of a limit error, a login with an API key or a company plan, macOS and Linux.

## 8. What it does not do

It does not have: reading files with background Codex, saving a background role in a team, using it in a discussion that the person opens on the screen or that takes over the members of an earlier one, joint works, and searching the internet. The terms of Anthropic and OpenAI were read on 2026-12-29, before the release: no sentence clearly forbids it and none clearly allows it for a plan login. AIC starts the unmodified program with the login of the user and never reads or passes on the login tokens.
