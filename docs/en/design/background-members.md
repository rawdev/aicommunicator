# Background members of a discussion

> English translation of [the Korean original](../../ko/design/background-members.md). The Korean file is the source.

> As of December 31, 2026, discussions use the [shared permissions](background-permissions.md). Section 7 records tests of the previous version. Section 9 describes current behavior.

2026-12-26. Codex and the choice of model and effort were added on 2026-12-28. In a discussion ([taking turns](turn-taking.md)), a background AI can have a role instead of a chat window. For each turn of that role, AIC runs the Claude Code or Codex installed on this computer once, without a window. That run reads, saves one answer and ends. The aim is less work: fewer chat windows to open and fewer lines to paste. The readers are developers who change AIC.

## 1. What is decided

- **Open chat windows stay the default.** A background member is used only when the user said so or picked it in the window. Only the person at this computer presses [Start].
- **It only gives opinions.** The leading conversation and the roles of a joint work (`make`) need a chat with a window. A background member gets no tool that changes files or runs commands.
- **Both programs read folders only through AIC.** The read-only sandbox in Codex can read the entire disk. AIC disables the native file and shell tools of both programs and runs them in an empty folder. The core checks every request for the one folder approved for the current role.
- **Model and effort are picked for each member.** Without a pick, the default of the program is used. An AI gives them only when the user said so.
- **Each turn is a new run.** It does not continue an earlier run. `read_changes` gives the texts of the discussion and its own earlier answers. There is no failed resume, no id to store and no growing conversation. In return, it reads the files again in each turn.
- **The AI reads and writes with the tools of AIC itself.** The other way, in which the core passes the texts and saves the answer, was not chosen because the core would have to know the operations of the plugin.
- **App permission checks remain active.** Claude Code runs with `dontAsk` and Codex with `approval_policy="never"`. Both can deny a request even if the person has allowed it in AIC.

## 2. Asking and starting

- `chats` of `ask` and `change` takes `{ name, background: 'Claude Code' | 'Codex', model?, effort?, permissions? }`. A row that also has `chat` is refused. The screen sends `assign` with `background: 'claude' | 'codex'`, `model` and `effort`.
- **The list of models.** For Codex it is what `model/list` gives for the signed-in account, without the hidden ones. Claude Code has no command that lists models, so `fable`, `opus`, `sonnet` and `haiku` are written in the code. These names always mean the newest one, and the efforts are the five from `low` to `max`. A model in a request is compared with ids and names without looking at case, spaces or hyphens. If there is none, the refusal lists all that can be used. An effort can be picked without a model. [Start] checks again.
- **`change` changes only what it names.** With the same program, a model or effort that is left out stays. An empty text sets the default again. An effort that the new model does not have becomes the default. `assign` from the screen is different: it always sends everything that should stay.
- New requests use `chats[].permissions` to describe the proposed access and the reason. For folder access, use Check folder to see the real path. The restrictions for [joint work](joint-work.md) and login directories apply. Replacing the directory at that path requires new consent. The old `folder` is a suggestion as described in section 9.
- **Start with the settings the person confirmed.** [Start] and [Try again] include the displayed billing method for each program (`pays`), the permissions for each role (`permissions`) and the settings identifier (`seen`). If the account, billing method or displayed default model changes, the core returns `turn_changed` and the screen refreshes. When the program identifies the default model, the discussion keeps using that model. An old screen that cannot display permissions cannot start the discussion (`turn_make_unseen`).
- Refusals: `turn_background_make` (in a joint work), `turn_background_missing` (no program, not signed in, or not checked), `turn_background_model` (no such model or effort), `turn_folder`, `background_permissions` (incompatible choice), `background_folder_changed` (changed real path), `turn_not_failed` (a retry for a member that has not stopped).

## 3. Running and stopping

- The chat id of such a member is `run:<random>`. What has to run is decided from the present state of the discussion, not from notices (`turns/background.ts`). So several notices start only one run, and a restarted core goes on.
- **After a run ends.** When all answers being saved are done and the member still has the turn, the run did not save. A refusal because of the cursor is not a failure, and the member runs again when the cursor is free. Otherwise it runs once more, and then stops. A permission denial, a limit, a missing login, a changed account and a missing program stop at once, without a new try. The band shows the reason and [Try again] for a stopped member. If nobody presses it, the member is taken out 30 minutes after it stopped. If AIC was asking the leading conversation about it, it stops asking. A skipped member is not taken out, but its answer comes only if [Try again] is pressed, and the leading conversation is told so. The second wake after 5 minutes is not used.
- **Long work.** When a run has not stopped but is quiet for 30 minutes, AIC asks the leading conversation, as with any other member, and takes the member out after 12 hours ([taking turns](turn-taking.md) section 7). When its turn is skipped, the run goes on and its late answer is taken. When it gets a new turn in the meantime, that run is ended and a new one starts. Its work is lost, so the turn of the leading conversation says this beforehand. When a run has gone on for 15 minutes, the band shows for how many minutes the member has been answering, with the buttons to skip it or take it out.
- **The supervisor.** The core starts `aic background-run`, and that starts Claude Code or Codex. When it loses the core or is told to stop, it ends all processes below it and removes the temporary folder. This way no AI is left when the core dies suddenly. If the supervisor ends without telling the result, the reason has its exit code and one line of the error. The `codex app-server` that reads the login ends by itself when its input is closed, and AIC kills it only if it is still there after 5 seconds. On a busy PC, `taskkill` on Windows can run a few seconds late, and by then another process may have the same number and would be ended instead (2026-12-28).
- **The two programs do not wait for each other.** Login and models are checked and remembered for each program. When one is missing or slow, the other can still be picked and started.
- **Finding the program.** For Claude Code the order is `AIC_CLAUDE_BIN`, PATH, `~/.local/bin` and the install folder of npm. Codex is found in the same way as in `aic watch` (`AIC_CODEX_BIN` comes first). No shell is used. `AIC_NO_BACKGROUND` turns the feature off, and the tests set it.

## 4. What is blocked

- **The ticket.** Each run gets a random ticket, only in its environment. It never gets a real connection ID. The ticket works only for `/mcp` on this computer. It is gone when the run ends, and its MCP session is closed. It is not in the command line, in files or in logs.
- **Default AIC tools.** There are only `describe_document`, `read_changes`, `read_concept`, `read_content`, `read_image`, `read_tool_guide` and `apply_operation`, for the work of this discussion. `apply_operation` takes only the fields that write one answer on the discussion screen, and no `core.` operations. The rest is `run_not_allowed`.
- **Folder access.** Only a role with permission gets `list_files`, `read_file` and `search_files`. Only relative paths are accepted. Listings and searches exclude links and protected files. Files with ordinary names may still contain sensitive data, and other roles may see quoted text.
- **Claude Code web tools.** Select `WebSearch` and `WebFetch` separately. AIC sets both `--tools` and `--allowedTools`, disables native file tools, and checks `permission_denials` even on exit code 0.
- **Codex tools.** Codex runs in an empty folder with `--ignore-user-config`, `--ignore-rules` and read-only access. See "What stays possible" below for the user’s `AGENTS.md`. It runs with shell, file tools, image viewing, subagents, apps, plugins and hooks disabled. The core also removes model-specific tools from the catalog. Only a combined web grant enables `web_search="live"`. Otherwise it is `disabled`.
- **The tool check of Codex.** A new version of Codex can have tools that AIC does not know. So before a run, AIC connects Codex with the same arguments to a fake server on this computer and collects the names of the tools. If there is one name that is not allowed, or if AIC cannot check, it does not run Codex and shows the reason. Codex 0.180 puts the tools that ask or tell the user something in a group named `message_user`. AIC does not allow the whole group, only the names it knows (2026-12-29). It checks twice: once with a folder that holds only a fake login and the OpenAI server setting, and once with the folder of the user and another server name. This way it sees the tools that come only with an OpenAI login and those that come from the folder of the user, and never sends the real login to the fake server. No AI is called, so it uses no allowance. Only good results are remembered, while the core runs, for each program, version, model, effort, kind of login and list. The cache key also includes the web setting and allowed AIC tools. A web grant requires the check to find `web__run` or `web_search`.
- **The login of Codex.** The run does not read the settings of the user, so AIC reads where the login is kept (`cli_auth_credentials_store`) and passes it on. Otherwise the run could use another account than the one shown in the window.
- **The environment.** Variables that begin with `ANTHROPIC`, `CLAUDE`, `OPENAI`, `CODEX` and `AIC_` are taken out, and only `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is put back, whichever fits the program. For Claude Code, auto memory is off, and the settings of the user and the project are not read. So a `CLAUDE.md` in the folder is not followed.
- **What stays possible.** An operation that changes other texts of the discussion screen is not blocked. This is the same for members with a window, and it stays in the history and can be undone. Codex reads `~/.codex/AGENTS.md` of the user, and no way to turn this off was found. AIC cannot notice that an API key was replaced by another key, or that the account changed to one of another company with the same email and kind of plan, because Codex gives the same answer. A tool that comes only with a company plan would not show in the check, because Codex ends when the fake login names a company plan.

## 5. The screen

- Each selected background role shows the model, effort, billing, permission choices and warning. Program names and colors distinguish participants. Check marks show the selected permissions. The Background section summarizes charges and maximum runs.
- The band shows who is answering, with the program and the picked model and effort, and for how long, a wait for the cursor, the reason of a stop with [Try again], and the runs so far. Use Role permissions to inspect or revoke a grant. People on other computers and phones get only the state.

## 6. Storage

- The proposal is stored in `run.permissions` and the actual grant in `run.grant` for each member in local `turns.json`. Revocation sets the grant to `null`. Ending removes it. It includes the assignment, execution conditions and identity of the approved directory. The `rolePermissions` marker prevents reviving revoked access during migration. The `logins` field supports billing display and recovery of old discussions.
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

Saving background roles in a team, adding them directly to a new or reused discussion, joint work, posting to websites and running commands are out of scope. The terms of Anthropic and OpenAI were read on 2026-12-29, before the release: no sentence clearly forbids it and none clearly allows it for a plan login. AIC starts the unmodified program with the login of the user and never reads or passes on the login tokens.

## 9. Applying permissions to discussion roles

The core checks each discussion role's [background permissions](background-permissions.md) before every turn.

On December 31, 2026, a temporary Windows discussion used Claude Code (Haiku) and Codex (GPT-5.6-Luna) with subscription accounts. Each role could read a different folder with a text file of the same name. Each program ran once. Both distinct test strings appeared in the saved answers.

Before the 1.35.0 release, we ran each program in a separate temporary discussion on Windows. We granted web search and page access without folder access. Both programs found [section 5.2.2.8 of RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.8) and saved answers explaining when a shared cache must revalidate a response.

Claude Code reported successful calls to `WebSearch` and `WebFetch`. The latter returned a summary of the page. Codex reported a successful search but did not identify page opening as a separate action. We compared both answers with the source to verify the combination of `proxy-revalidate` and `public` and its meaning.

- **Requests and changes.** In `ask` or `change`, the leading chat can include `permissions?: PermissionRequest` for each background member in `chats`. Show the role's job and the reason for each request. Discussions allow requests for web search, reading web pages and reading a folder. These settings do not apply to chats with windows or joint work.
- **Member selection.** Selecting background Claude Code or Codex immediately shows the [notice about possible permission interruptions](background-permissions.md) and program limits below that role. If a required action is denied, name the member and the action in the discussion bar and explain how to check permissions and press [Try again].
- **Start window.** Show the common choices below each role's model and effort. Two roles using the same program can have different folders. Show that members already see this work's screens, memos and discussion. With web access, even file excerpts quoted by another member may leave the computer. The core accepts only the choices the local person confirms with Start.
- **Earlier settings.** New requests replace the discussion-wide `folder` in section 2 with `permissions.readFolder` per role. Treat an old `folder` as a suggestion only for Claude Code roles that could previously read it. Leave the choice off until confirmed. Reject requests mixing the two forms. Discussions already running keep their original scope until they end, including after recovery. They gain neither web access nor folder access for Codex.
- **Turns and retries.** Keep the discussion tools and answer limits in section 4 as the default. Check the current member's grant before adding tools on each turn. Skipping a turn or adding rounds leaves it unchanged. Removing a member clears the grant. Have the person choose again when bringing a member back or assigning a different AI.
- **Revocation and end.** [Role permissions] in the band shows each role’s permissions. [Revoke] stops that role. It stays stopped until the person grants access again. After choosing permissions, press [Grant again] for a role between turns or [Try again] for one that stopped during its turn. Grants expire when the discussion ends. Continuing an earlier discussion or loading a team requires fresh choices.
