# AIC documents

> English translation of [the Korean original](../ko/README.md). The Korean file is the source.

[한국어](../ko/README.md)

Design documents are written in Korean first and then translated into [English](../en/README.md) under the same file
names. If the two languages differ, the Korean file is the one to follow.

## Using AIC

- [How to use AIC](guide/usage_guide.md): good working orders we learned from real use, grouped by kind of work.
- [Starting AIC from an icon](guide/start-window.md): how to turn AIC on, restart it and turn it off with the desktop icon, and how to work on several works at once.
- [A discussion between several AI chats in one work](guide/ai-discussion.md): how to start a discussion, add your opinion while it runs, answer the question box, and what to do when you are stuck.
- Installation and the full `aic` command are in [packages/cli/README.md](../../packages/cli/README.md) (English).

## Design by feature

These documents describe how each feature works today. If you are new, start with the overview.

- [Overview](design/overview.md): how concept screens, works, plugin instances, participants, the core, the host
  screen, MCP and stores fit together.
- [Storage](design/storage.md): SQLite, PostgreSQL, MySQL, SQL Server, choosing a store, cache, export and import.
- [History and merging](design/history-and-merge.md): record, revision, shared history and overlay, conflicts and undo.
- [Memos, results and files](design/memos-and-files.md): the memo box, results and sharing, work files, output files.
- [Instances and switching](design/instances-and-switching.md): plugin instances, switching, view tabs, screen groups
  and archiving.
- [Cursor](design/cursor.md): the rule that lets only one side edit at a time, and multiple AI conversations.
- [Host screen](design/host-screen.md): screen layout, the waiting box, language, tips.
- [AI tools](design/ai-tools.md): the MCP tools the AI uses, starting work, waking the AI.
- [Taking turns](design/turn-taking.md): how several AI chats write in turns in a discussion the person started, and
  the Chat Summary plugin.
- [What a discussion is told](design/discussion-context.md): how AIC passes the person's first words and the last
  conclusion on to the next discussion.
- [Jobs and saved teams](design/discussion-teams.md): how each role of a discussion gets a job, and how a setup is
  saved as a team and used again.
- [The receiving chat](design/chat-receiver.md): which AI chat gets what the person sends from the screen, and how an AI
  registers itself in a work.
- [Waking other AI apps](design/waking-other-apps.md): research and a to-do list for whoever wants to add Grok Build or
  Antigravity (not built yet).
- [Question box](design/questions.md): where the AI and the person leave questions and answers.
- [External links](design/external-links.md) and [authentication and security of external links](design/external-links-auth.md):
  sending to, editing on and observing other services, OAuth and API keys.
- [Plugin structure](design/plugin-system.md): manifest, where logic runs, screen isolation, manuals.
- [The manager window and the desktop icon](design/start-app.md): double-click an icon to turn AIC on, and restart it or turn it off in a small window.
- [Installation and the aic command](design/install-and-cli.md): the install package, starting the core, notices about
  new versions and withdrawn plugins.
- [Plugin registry site](design/registry.md): publishing, versions, the withdrawal procedure.

## Plugins

- [Plugin design list](plugins/README.md): the design of each official plugin and the external link specification
  [link-tools.md](plugins/link-tools.md).
- The guide for making plugins is [packages/cli/plugin-guide.md](../../packages/cli/plugin-guide.md). `aic plugin guide`
  shows the same text, and `aic plugin new` creates a starter template.

## Design discussion records

- [Discussion record list](history/README.md): numbered discussions 001 to 038 and the [999 decision record](history/999_decisions.md).
- Experiment records and review reports are kept as written in [records](../../records/) (Korean only).
