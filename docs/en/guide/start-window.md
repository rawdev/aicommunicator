# Starting AIC from an icon

> English translation of [the Korean original](../../ko/guide/start-window.md). The Korean file is the source.

Double-click the AIC icon on your desktop, and AIC turns on and opens the start window. Pick the AI app (Claude, ChatGPT or both) and a chat, and AIC opens that app. When the AI connects, the window turns into the work screen. You do not need the icon. You can still say "Let's work with AIC" in an AI chat.

This guide is for people who use AIC. How it works inside is in the design document [Start window and desktop icon](../design/start-app.md).

## 1. Making the icon

After you install AIC with `npm i -g aicommunicator`, run this once.

```
aic app install
```

- On Windows an `AIC` icon appears on the desktop, on macOS `AIC` appears in `~/Applications`, and on Linux AIC appears in the application menu.
- Running it again still leaves one icon. If a file that AIC did not make is in the same place, AIC does not overwrite it and says so.
- An AIC run with `npx` sits in a folder that may soon be deleted, so it makes no icon and tells you to install AIC globally first.
- To remove the icon, run `aic app remove`.
- To open only the start window without the icon, run `aic app`.

## 2. Steps in the start window

1. **Which AI app do you want to use?** Pick [Claude], [ChatGPT] or [Both]. The window remembers your last choice and picks it first next time. An app that is not on this computer is greyed out, with [Get it].
2. **Connect.** If AIC is not connected to that app yet, [Connect] appears. You only do this once. After connecting, quit the app completely and open it again, so that the app can see AIC.
3. **Which chat do you want to use?** Pick one of three. Whatever you pick, the line to send is always below, with [Copy].
   - **A new chat**: the app opens a new chat with the first message filled in. You press send yourself.
   - **A chat that is open now**: open chats that have used AIC are listed with their names and works. Click one, and AIC puts the first message into it. A chat that AIC cannot reach is marked "Send it yourself"; copy the line below and send it there.
   - **An earlier chat**: if you picked ChatGPT, your Codex chats are listed. Click one, and AIC puts the first message into it and opens it in the app. Claude cannot list them, so the window tells you to open that chat yourself and send the line below.
4. **Waiting for the connection.** When the AI of that app connects to AIC, you see "is connected. Opening the work screen." and the start window becomes the work screen. If it has not connected after 60 seconds, the window shows three things to check (did you send the first message, did you quit the app completely and open it again, did you allow it when the app asked to use the AIC tools) and [Connect AIC again].

The first message has only a fixed line and the work id. The name of the work and the connection ID are not in it. If the app asks whether it may use the tools, it still asks.

## 3. Using both apps

With [Both], you start one app first. The button for the second app appears after the first app opens a work, so that both meet in the same work. When both are ready, you see "Both are ready". To let the two AIs discuss, ask for a discussion in one of the chats, then press [Start] on the work screen ([A discussion between several AI chats in one work](ai-discussion.md)).

If you reload or reopen the window while the first app is already working on a work, [Continue with that chat] appears. Press it to go on with that work without starting again.

## 4. Turning AIC off

Closing the start window leaves AIC on. To turn it off, press [Turn off AIC] in the start window. If the AIs are in a discussion or an AI is editing a work, it asks first. To use AIC again, double-click the icon again.

## 5. When you are stuck

| What you see | What to do |
| --- | --- |
| Nothing appears when you double-click the icon | You may have changed to a new version of Node or installed AIC again somewhere else. Run `aic app install` again in a command window |
| A notice that an older AIC is running | Turn it off with `aic stop` and press the icon again |
| A browser page says AIC could not start | Read the reason on that page (the port, the Node version and so on) |
| "AIC could not be connected" | Paste the text shown below it into an AI chat and ask for help |
| The first message is not filled in a new chat | [Copy] the line below and send it in that chat |
| "AIC could not confirm whether the message went in" | It could end up there twice, so look at that chat first and send the line only if it is not there |
| With [Both], Claude opens an ordinary chat, not Claude Code | This happens when AIC is registered only for ordinary chats in the Claude app. An ordinary chat cannot take part in a discussion. Register AIC for Claude Code too with `aic setup claude-code` in a command window, and Claude opens a new Code chat |
| "Not connected yet" | Check the three things shown and press [Connect AIC again] |

## 6. What was checked

On Windows 11, AIC started from the icon without a command window, and an idle Claude Code chat that was picked woke up within one or two seconds and started. Whether the real Claude and ChatGPT apps open a new chat with the message filled in, whether the first message goes into a real Codex chat, whether a chat window inside the Claude desktop app wakes, and whether the icon works when clicked on macOS and Linux have not been checked yet.
