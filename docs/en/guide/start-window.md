# Starting AIC from an icon

> English translation of [the Korean original](../../ko/guide/start-window.md). The Korean file is the source.

Double-click the AIC icon on your desktop, and AIC turns on and opens a small manager window. In it you open the work screen, restart AIC or turn it off. You do not need the icon. You can still say "Let's work with AIC" in an AI chat.

This guide is for people who use AIC. How it works inside is in the design document [Manager window and desktop icon](../design/start-app.md).

## 1. Making the icon

After you install AIC with `npm i -g aicommunicator`, run this once.

```
aic app install
```

- On Windows an `AIC` icon appears on the desktop, on macOS `AIC` appears in `~/Applications`, and on Linux AIC appears in the application menu.
- Running it again still leaves one icon. If a file that AIC did not make is in the same place, AIC does not overwrite it and says so.
- An AIC run with `npx` sits in a folder that may soon be deleted, so it makes no icon and tells you to install AIC globally first.
- To remove the icon, run `aic app remove`.
- To open the window without the icon, run `aic app`.

## 2. The manager window

- **Open the AIC screen**: opens the work screen in a new window.
- **Restart**: turns AIC off and on again. The window comes back by itself when AIC is on. An AIC started with `aic start` in a terminal has no such button; stop it in that terminal and start it again.
- **Turn off**: turns AIC off. To use it again, double-click the icon again.

To install a new version, press [Turn off], run `npm i -g aicommunicator`, then double-click the icon. On Windows the install can fail while AIC is on. If you already installed it while AIC was on, press [Restart] to start the new version. When the new version is on, a work screen that was open shows "AIC has changed. Reload to see the new screen" at the top; press [Reload].

If the AIs are in a discussion or an AI is editing a work, the window asks before it restarts or turns off AIC. Closing the window leaves AIC on.

How to let several AI chats discuss is in [A discussion between several AI chats in one work](ai-discussion.md).

## 3. Working on several works at once

You only need one AIC running. AIC saves the history (the record of changes) of each work separately, so you can work on several works at once and they do not mix.

- **Each AI chat can work on a different work.** You can make slides in one chat and write a story in another. Do not start a second AIC. All the chats connect to the one that is running.
- **Each browser tab can have a different work open.** Open one more screen with [Open the AIC screen] in the manager window or with `aic open`, then click the work name in the top bar and choose another work.
- **Say the name of the work you want.** If you do not, the AI continues the work you opened most recently on the screen. When you use several chats, say something like "Let's continue the story work".

Several chats can also use the same work. Then only one side edits at a time, and the others wait for their turn. The AI chats on this computer share one AI history in that work. For things that have nothing to do with each other, it is better to make separate works. To let several chats exchange opinions in one work, see [the discussion guide](ai-discussion.md).

## 4. When you are stuck

| What you see | What to do |
| --- | --- |
| Nothing appears when you double-click the icon | You may have changed to a new version of Node or installed AIC again somewhere else. Run `aic app install` again in a command window |
| The AIC picture is on many "Console Window Host" rows in Task Manager | These are not AICs. They belong to other programs, and an icon made earlier causes this. Run `aic app install` again in a command window, then close and open Task Manager |
| Windows says it cannot find a shortcut when you press the icon | This happens after the data folder was moved or deleted. Run `aic app install` again in a command window |
| A notice that an older AIC is running | Turn it off with `aic stop` and press the icon again |
| A browser page says AIC could not start | Read the reason on that page (the port, the Node version and so on) |
| "AIC did not start within 30 seconds" | Double-click the icon to start it. If that does not work either, paste the last part of `core.log` in the data folder into an AI chat and ask for help |
| "AIC is off now" | It was turned off somewhere else or went off by itself. Double-click the icon, and AIC turns on and the window comes back |

## 5. What was checked

On Windows 11, AIC started from the icon without a command window, and the three buttons of the manager window worked. Whether [Restart] starts a newly installed version, and whether the icon works when clicked on macOS and Linux, have not been checked yet.
