# How to use AIC

> English translation of [the Korean original](../../ko/guide/usage_guide.md). The Korean file is the source.

- Started: 2026-11-14, rawdev
- This collects good orders of use, by kind of work, learned while actually using AIC. It grows as we use it.
- It is not a design document. What to build and how is in the numbered documents and [999](../history/999_decisions.md). This file only says in what order a person should use things.
- What the AI does at the start of a conversation (introducing AIC to a first-time user, telling a returning user about the last work) is decided in [032](../history/032_common_protocol_detail_design.md) and 999. This file starts after that.

## 0. Starting up and using two computers

Run every command with PowerShell in the repository folder. The repository can be at any path. If the execution policy blocks a script, put `powershell -ExecutionPolicy Bypass -File` in front of it.

| Task | Command |
| --- | --- |
| Start the core server (4320) | `scripts\server.ps1` |
| Start the novel AI (doc-2) | `scripts\novel-ai.ps1` |
| Start the AI for another work | `scripts\novel-ai.ps1 -Document doc-3 -Title 디자인` |
| Compare the data version on this computer and in Google Drive | `node --import tsx scripts/sync-status.mjs` |

- When the server starts, it prints a line `화면: http://127.0.0.1:4320/#key=...` (screen address). Open this address in Chrome. When the server is restarted, restart the novel AI too.
- When switching between the desktop and the laptop, data moves through a Google Drive folder (`D:/sync/aic`) ([035 section 13](../history/035_install_design.md)). Put `{"dir": "D:/sync/aic"}` in `data\sync.json` once on each computer. Then the server pulls newer data left by the other computer when it starts, and uploads every 5 minutes while running and when it stops (Ctrl+C).
- Order for changing computers: stop the server on the computer you were using with Ctrl+C, then wait for Google Drive sync to finish, then on the other computer use `sync-status.mjs` to check that the version in Google Drive is the same as the version recorded in AiAkiv, then start the server. If you tell Claude in the development session "I'm moving to the laptop", it stops the server and writes the AiAkiv record for you.
- If the server does not start, follow the message. If the server is running on the other computer, stop it there. If data changed on both computers, choose with `scripts\server.ps1 -Take remote` (use the Google Drive data and keep this computer's data in `data\backups`) or `-Take local` (use this computer's data).
- The steps for setting up the laptop for the first time are in AiAkiv `evt_14f28942230f48e2b725d86f0e133f2c`. Get the repository (`git clone -b stage2`), run `npm install` and `npm run build`, create `data\sync.json`, and start the server. The data then comes from Google Drive.

## 1. Novel

1. **Make a plan (if needed).** Attach the task tree plugin (`aic.plan`) and make a plan for writing the novel. If the plan is already in your head, skip this.
2. **Set the main concepts.** Set the main concepts of the novel with the tree plugin (`aic.tree`) and memos. Nodes are branches of the concept, and stickers put on nodes become memos.
   1. The person puts in a few important ones first, and lets the AI fill in the rest.

To attach a plugin, tell the AI something like "attach the tree plugin". If you do not know which plugins exist, ask "tell me which plugins I can use".

## 2. Using two or more AIs

Even without a discussion, when several AI chats use one work, each thing you send from the screen goes to one chat only. The "Goes to" button in the top bar shows which chat, and you can press it to choose one yourself.

- If you do not choose (automatic), AIC picks the leading chat of a discussion, then a chat that said it will receive, then the chat that used this work most recently, and skips a chat that cannot receive. A chat you chose is never skipped.
- Another AI still reads it if you say "Read what I sent from the screen" in its chat.
- Your answer to an AI's question goes to the AI that asked. To say something to all AIs in a discussion, write it in the opinion box of AI Discussion.

The details are in section 8 of [A discussion between several AI chats in one work](ai-discussion.md).
