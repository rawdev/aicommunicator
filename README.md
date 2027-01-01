# AiCommunicator (AIC)

[한국어](README.ko.md) | [Website](https://aic.aiakiv.net) | [Install](https://aic.aiakiv.net/install) | [Plugins](https://aic.aiakiv.net) | [Design](https://aic.aiakiv.net/design) | [Community](https://github.com/rawdev/aicommunicator/discussions) | [npm](https://www.npmjs.com/package/aicommunicator)

**Work with your AI on the same screen.**

AIC (aicommunicator) shows your work on a screen in your browser. You and your AI both read and change that screen,
so you talk about the same thing. It is for people who work with an AI chat app (Claude Code, Claude Desktop, Codex
or Gemini CLI). AIC runs on your own computer.

A short animation of the steps below is at [aic.aiakiv.net/about](https://aic.aiakiv.net/about). The design of AIC on one
page, with mind maps and flowcharts you can zoom, is at [aic.aiakiv.net/design](https://aic.aiakiv.net/design).

## Why

1. **Text alone is easy to misread.** When you work with an AI only in a chat, the work exists only as text. You and
   the AI can picture different things from the same words.
2. **The AI puts the work on a shared screen.** With AIC, the AI puts the work on a screen in your browser, called the
   **concept screen**. A story becomes a list of facts and scenes, a plan becomes a task tree, a design becomes the
   real HTML page, a sound becomes layers and curves. Now you and the AI look at the same thing.
3. **You point at the part you mean.** You select a part of the screen (a scene, a branch, a part of a picture) and
   send it with a few words, such as "Make this one shorter". The AI gets your words and the exact part you
   selected.
4. **The AI changes exactly that part.** The other parts stay as they were. You can also edit the screen yourself,
   and the AI reads what you changed.
5. **Decisions stay on the screen.** What is decided in the conversation is moved onto the screen, and anything that
   is not on the screen is not decided yet. A new chat session reads the screen and continues from there.
6. **Outputs come from the screen.** Text, slides, pictures and files are made from the screen when you want them,
   so you can check that you and the AI mean the same thing before anything is built.

Whoever makes a change, it is the same work. AIC keeps the history of changes, merges your changes and the AI's, and
shows a conflict when both changed the same thing.

One running AIC handles several works at once. Each work has its own history, so they do not mix, and each AI chat and
each browser tab can be on a different work. See
[Working on several works at once](docs/en/guide/several-works.md).

The AI can leave its questions on the AIC screen, each with what it will do if you do not answer. You can read and
answer them under [Questions] when it suits you.

## What you can do with it

Each kind of screen is a plugin. One work can use several screens, for example a story list and a mind map, and
switch between them. AIC comes with these official plugins:

| Plugin | Screen |
| --- | --- |
| Story List (`aic.story`) | Facts and scenes for a story. The AI drafts the text of each scene from them. For novels, screenplays and serials. |
| Task Tree (`aic.plan`) | A goal broken into a tree of sub-goals and tasks. The AI asks questions only on the branch where it needs your taste. |
| Tree (`aic.tree`) | Names split into a tree, with memos attached as stickers. For lightly splitting ideas. |
| Mind Map (`aic.mindmap`) | A topic in the center with branches on both sides. You see a whole line of thinking at once. Saves as SVG. |
| HTML Design (`aic.html-design`) | Pick one of two web page samples and edit it by pointing at elements or regions. Saves one HTML file. |
| HTML Slides (`aic.html-slides`) | A multi-page HTML presentation you edit together. Saves one HTML file to present in a browser. |
| SVG Image (`aic.svg`) | One small SVG picture such as an icon. You point at parts while you talk. Saves as SVG. |
| Animation (`aic.animation`) | Motion for small SVG pictures, with keyframes and a timeline. Saves an animated SVG or HTML file. |
| PNG Image (`aic.png`) | One PNG picture. Select parts, lift them out, move or recolor them. The original pixels stay. Saves as PNG. |
| Sound Effects (`aic.sfx`) | Short sound effects for games and apps, such as a jump or a coin, made from layers of waves with pitch and volume curves. Saves each sound as a WAV file. |
| Code Viewer (`aic.code-viewer`) | Code kept as named snippets, such as SQL stored procedures, C++, C#, Java, Python or shell scripts. Line numbers, syntax colors, find and copy. |
| Process Log (`aic.process-log`) | Decisions and their reasons, written down while working and turned into a write-up. It can save the write-up to AiAkiv through an external connection. |
| Flowchart (`aic.flowchart`) | Boxes and arrows for the flow of a task or a program, placed for you. Reads and writes Mermaid flowchart text. Saves as SVG or PNG. |
| Video (`aic.video`) | Video editing where you point and the AI edits: clips on several tracks, keyframes, effects, transitions, titles and captions, previewed frame by frame. Your screen captures still frames so the AI can see the video. |
| Table & Chart (`aic.table`) | Tables the AI makes from your data, and bar, line, area, pie, scatter and bubble charts drawn from them. You point at cells, rows, bars and series, several together, and the AI sorts and filters when you ask. For large data the screen shows a part the AI chooses. Saves CSV, SVG and PNG files. |
| Markdown (`aic.markdown`) | A Markdown document drawn as a page, with tables, colored code, Mermaid diagrams and math. You select a heading, a paragraph, a table cell, code lines or a box in a diagram and tell the AI what to change. Saves as a .md file or as one HTML file. |
| Log (`aic.log`) | A saved log file, or lines the AI adds at the end. The AI reads the first lines and sets the format, so each line shows its time and level and errors stand out. |
| Note (`aic.note`) | One page of text, headings, math, tables, charts and pictures that the AI writes and corrects like a teacher. You accept or dismiss each correction. Draw on it with the pen; your drawings and the AI's are kept in two layers you can show or hide. Tell the AI you will read it on a phone, and it makes the note in phone width. Saves as one HTML page or PNG. |
| Camera (`aic.camera`) | Photos you take with your phone on the AIC screen. Select one or more and send them to the AI, which can use them in other screens, for example as a picture in a note. |
| AI Agents (`aic.agent`) | Ask your AI to design a routine, review it and start it on your computer. Each role can use a background AI, an existing chat or a new chat. See the status and summary on each desk. Select it to inspect results or discuss a change. |
| AI Discussion (`aic.discussion`) | Two to five AI chats discuss a topic in turns, and you read the summary (the conclusion, what is decided and what is still open) and add your opinion. It also keeps the summary of a single AI chat. They can also make something together, such as code, a document or an AIC screen: one makes a part, another checks it. Saves as one HTML page or as memos in a Process Log. |

Mind Map, Tree, Task Tree and Flowchart can also record how you unfold and focus the picture, and save it as an
animated SVG. More plugins are on the [plugin site](https://aic.aiakiv.net). Anyone can make a plugin, use it on
their own computer, or publish it there.

## Videos

Short videos of AIC in use, about a minute each. New episodes are added at
[aic.aiakiv.net/about](https://aic.aiakiv.net/about).

| | |
| --- | --- |
| [![Episode 1: From an idea to code on one shared screen](https://i.ytimg.com/vi/HDueCgpCDrY/mqdefault.jpg)](https://www.youtube.com/watch?v=HDueCgpCDrY)<br>[Episode 1: From an idea to code on one shared screen](https://www.youtube.com/watch?v=HDueCgpCDrY) | [![Episode 2: From a mind map to a cartoon](https://i.ytimg.com/vi/4P3Gat7cyNk/mqdefault.jpg)](https://www.youtube.com/watch?v=4P3Gat7cyNk)<br>[Episode 2: From a mind map to a cartoon](https://www.youtube.com/watch?v=4P3Gat7cyNk) |
| [![Episode 3: Plan it, then run it](https://i.ytimg.com/vi/U8DaIM5IJTM/mqdefault.jpg)](https://www.youtube.com/watch?v=U8DaIM5IJTM)<br>[Episode 3: Plan it, then run it](https://www.youtube.com/watch?v=U8DaIM5IJTM) | [![Episode 4: From code to a flowchart](https://i.ytimg.com/vi/zX19A3Kw9HI/mqdefault.jpg)](https://www.youtube.com/watch?v=zX19A3Kw9HI)<br>[Episode 4: From code to a flowchart](https://www.youtube.com/watch?v=zX19A3Kw9HI) |
| [![Episode 5: Design a page by pointing](https://i.ytimg.com/vi/_vxTCLhgCYw/mqdefault.jpg)](https://www.youtube.com/watch?v=_vxTCLhgCYw)<br>[Episode 5: Design a page by pointing](https://www.youtube.com/watch?v=_vxTCLhgCYw) | [![Episode 6: Make a slide deck together](https://i.ytimg.com/vi/99LcfAa-yjg/mqdefault.jpg)](https://www.youtube.com/watch?v=99LcfAa-yjg)<br>[Episode 6: Make a slide deck together](https://www.youtube.com/watch?v=99LcfAa-yjg) |
| [![Episode 7: Write a story together](https://i.ytimg.com/vi/h-4G7WRne9s/mqdefault.jpg)](https://www.youtube.com/watch?v=h-4G7WRne9s)<br>[Episode 7: Write a story together](https://www.youtube.com/watch?v=h-4G7WRne9s) | [![Episode 8: Edit a video by pointing](https://i.ytimg.com/vi/jc2XTSZ1hi4/mqdefault.jpg)](https://www.youtube.com/watch?v=jc2XTSZ1hi4)<br>[Episode 8: Edit a video by pointing](https://www.youtube.com/watch?v=jc2XTSZ1hi4) |
| [![Episode 9: Read the numbers together](https://i.ytimg.com/vi/a9VYjlKCRg4/mqdefault.jpg)](https://www.youtube.com/watch?v=a9VYjlKCRg4)<br>[Episode 9: Read the numbers together](https://www.youtube.com/watch?v=a9VYjlKCRg4) | [![Episode 10: Set the work folder](https://i.ytimg.com/vi/p6wK_-vcMcs/mqdefault.jpg)](https://www.youtube.com/watch?v=p6wK_-vcMcs)<br>[Episode 10: Set the work folder](https://www.youtube.com/watch?v=p6wK_-vcMcs) |
| [![Episode 11: Choose where your works are saved](https://i.ytimg.com/vi/_IAPry0ATpI/mqdefault.jpg)](https://www.youtube.com/watch?v=_IAPry0ATpI)<br>[Episode 11: Choose where your works are saved](https://www.youtube.com/watch?v=_IAPry0ATpI) | [![Episode 12: Make your own plugin](https://i.ytimg.com/vi/plZCfgRVu64/mqdefault.jpg)](https://www.youtube.com/watch?v=plZCfgRVu64)<br>[Episode 12: Make your own plugin](https://www.youtube.com/watch?v=plZCfgRVu64) |
| [![Episode 13: Connect AiAkiv with a login](https://i.ytimg.com/vi/1oEcpSMlR-s/mqdefault.jpg)](https://www.youtube.com/watch?v=1oEcpSMlR-s)<br>[Episode 13: Connect AiAkiv with a login](https://www.youtube.com/watch?v=1oEcpSMlR-s) | [![Episode 14: Make a wrapper for your tool](https://i.ytimg.com/vi/4YNlNFtns7Q/mqdefault.jpg)](https://www.youtube.com/watch?v=4YNlNFtns7Q)<br>[Episode 14: Make a wrapper for your tool](https://www.youtube.com/watch?v=4YNlNFtns7Q) |

## When it fits

AIC fits when:

- You and the AI shape one piece of work over many turns, such as a story, a plan, a mind map, slides, a web page
  design, an icon or a picture.
- You want to point at a part ("this scene", "this branch", "this part of the picture") instead of describing it in
  words.
- Misunderstandings keep happening because the work exists only as chat text.
- You want the decisions kept in one place that a later chat session can read.

AIC does not fit when you ask a one-off question or want a short answer, when the work is writing a program (Code
Viewer keeps and shows snippets, but AIC is not a coding tool), or when you cannot install programs on your computer.

## Where it runs and what it can reach

- AIC runs on your computer. Its screen opens in your browser at http://127.0.0.1:4320 by default, and the AI
  connects to the MCP server `aic` at the same address.
- By default only your computer can connect. To open the screen on your phone, press the phone button in the top bar,
  turn on [Allow connections from your phone] and scan the QR code. `aic lan on` and `aic lan off` do the same in a
  terminal. It works on a home network with `192.168.x.x` addresses. Turn it on only on a network you trust, because
  the connection is not encrypted. It is off again after you stop AIC and start it.
- By default, your works are saved in one file on your computer (`aic.sqlite`). There is no automatic backup, so
  save a copy from the screen when it matters. You can also export one work to a file to give it to someone. If you
  want, you can keep works in PostgreSQL, MySQL or SQL Server instead.
- Your AI chat app still talks to its own AI service as usual. What the AI reads from AIC becomes part of that chat.
- When you send something from the screen, AIC wakes an idle Claude Code chat by itself (Claude Code 2.1.327 or
  later), using the inbox that Claude Code gives to that chat. To turn this off, set `AIC_WAKE=watch`. How it works
  and what has not been checked yet are in [packages/cli/README.md](packages/cli/README.md).
- A plugin's logic runs in an isolated runner with no files, no network and no timers. A plugin's screen runs in a
  frame that cannot connect outside. So a plugin you get from the site cannot read files on your computer or send
  your work outside. This protection is strongest in a recent Chrome or Edge. In other browsers, a few ways to connect
  may still be open.
- This isolation is on purpose and will stay. Plugins on the site are made to work inside it. A changed copy of AIC
  that removes the isolation loses this protection, and the risk belongs to the person who runs it.
- You can connect an outside tool that receives an output from a work (for example AiAkiv). Only you set these up,
  and the AI sends only when it is working with you.
- The site can suspend or remove a published plugin, for example after a report, and AIC tells you if one you
  installed was removed.

## Install

You need Node.js 22.13 or later.

```bash
npm i -g aicommunicator
aic setup claude-desktop   # or claude-code, codex, gemini-cli
```

Restart your AI chat app and tell the AI something like "Let's make a presentation with AIC". The AI opens the
screen in your browser. The address of the screen carries your connection ID, so the page at `http://127.0.0.1:4320` alone
shows no work. If the screen does not open, or it says there is no connection ID, run `aic open` in a terminal: it
opens the screen with the connection ID. Your data folder is `%USERPROFILE%\.aic` on Windows (an older install keeps using
`%LOCALAPPDATA%\aic` if it is already there) and `~/.aic` on macOS and Linux.

You can also let your AI install it. Give it this line:

```text
Read https://aic.aiakiv.net/install.md and install AIC on this computer.
```

The full guide for users, including every `aic` command, is [packages/cli/README.md](packages/cli/README.md). To
update, see [aic.aiakiv.net/update.md](https://aic.aiakiv.net/update.md).

## For AI

If you are not sure AIC fits your work, give your AI this line. The AI reads what AIC is and tells you whether it
fits.

```text
Read https://aic.aiakiv.net/about.md and tell me what AIC is and whether it fits what I am doing.
```

An AI that reads this README should read [aic.aiakiv.net/about.md](https://aic.aiakiv.net/about.md) for the same
facts as plain text, with the main MCP tools and what to read next.

## How it is built

- **Core** (`packages/core`): a local server. It keeps every work as a history of changes, merges the person's and
  the AI's edits, runs plugin logic in a sandbox, and serves the MCP tools the AI calls.
- **Host screen** (`packages/host-ui`): the browser page. It shows the plugin screen, the memo box, the outputs and
  the history, and lets you switch between screens of one work.
- **Plugins** (`packages/plugin-*`): each one is a concept screen with its own records, operations, screen and
  guide for the AI.
- **The AI** connects through the `aic` MCP server. It reads the screen, sends operations, and answers what you
  point at. A cursor makes sure only one side edits at a time.
- **External links**: a plugin can send its result to another service through four MCP tools that the service
  implements. The spec is [link-tools.md](docs/en/plugins/link-tools.md).

The design, by feature, is in [docs/en/design](docs/en/design/overview.md). The same design on one page, with mind maps and flowcharts you can zoom, is at https://aic.aiakiv.net/design (the file is [design/aic-design.html](design/aic-design.html)).

## Run from source

```bash
npm ci
npm start        # starts the core from source on port 4320
npm test         # builds the plugins, then runs all tests
npm run typecheck
```

`npm run build` makes the install package in `packages/cli/dist`.

## Make a plugin

A plugin is a screen that you and the AI look at together: the AI makes the content, and the plugin shows it and
lets you pick parts and send them to the AI. You do not need a plugin for a tool that only answers what it is asked,
such as a database, a search or a data API. Connect the tool's MCP server to your AI app, and the AI reads the
answers, judges them and puts what you should see on a screen such as Table & Chart (`aic.table`). Make a plugin for an
outside tool only when the tool chooses or changes things (you work in it, or it decides on its own) and the AI must
learn what it chose. Such a plugin talks to the tool through a relay (section 1.3 of the plugin guide).

Have your AI make one for you:

```text
Read https://aic.aiakiv.net/create.md and make an AIC plugin by following it. What I want: [write what you want here].
```

Or run `aic plugin new` to start from the template, and read `aic plugin guide`
([packages/cli/plugin-guide.md](packages/cli/plugin-guide.md)). The guide covers the manifest, the logic that runs
in the core, the screen, the AI guide, testing, and publishing to [aic.aiakiv.net](https://aic.aiakiv.net). The
official plugins in `packages/plugin-*` are full examples, and the design of each one is in
[docs/en/plugins](docs/en/plugins/README.md).

## Repository layout

| Path | What is there |
| --- | --- |
| `packages/` | The core, the host screen, the `aic` command, the plugin SDK and manifest checks, the link protocol, and the official plugins |
| `tests/` | Conformance, end-to-end, storage and browser tests |
| `docs/en/`, `docs/ko/` | Documents in English and Korean with the same file names. `guide/` is for users, `design/` is the current design by feature, `plugins/` is the design of each plugin, `history/` is the numbered design discussion and the decision log `999_decisions.md` |
| `records/` | Experiment logs and review reports, kept as they were written (Korean only) |
| `proto/` | The first throwaway screen prototype |
| `scripts/` | Development helpers |

Korean is the original language of the design documents. When the two differ, the Korean file is the source.

## Community

Ask questions, share ideas and show what you made in [GitHub Discussions](https://github.com/rawdev/aicommunicator/discussions). If you made a plugin, post it in
Show and tell with the address of its page on the [plugin site](https://aic.aiakiv.net).

## Support

AIC is free. If it helps you, you can sponsor its developer on [GitHub Sponsors](https://github.com/sponsors/rawdev).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, do not open a public issue; follow
[SECURITY.md](SECURITY.md).

## License

The code is licensed under the [MIT License](LICENSE). Each package has its own `LICENSE` file. Documents and
examples are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Third-party plugins state
their own license in their manifest.
