# Process Log Manual

This is the detailed manual for both people and AI. People open it with [설명서] (Manual) in the plugin window of the AIC screen. The AI reads it with `read_plugin_manual`.

## What this screen does

Process Log (`aic.process-log`) is a screen for writing down, as process memos, what you and the AI decided while working and why. Use it in long jobs when you want to look up later what was decided and why.

Writing a memo and saving to AiAkiv are two different things. A memo is kept in this AIC work only. It is in AiAkiv only after the AI made a write-up and sent it through the AiAkiv external connection, after you confirmed it. When you only want a memo, say "write it down" or "note it in the process log". When you want it in AiAkiv, say "save it to AiAkiv". If the AI cannot tell, it writes the memo and asks.

You can stop after writing memos. Or the AI can turn the memos you chose to keep into a write-up and make it an output. If an AiAkiv external connection is set up, the write-up is saved to AiAkiv after you confirm it. This plugin knows nothing about the network or AiAkiv. Sending to AiAkiv is done by the external connection in the AIC core.

The write-up is written in the language you use with the AI, the same language as the memos. The guide text the AI reads is in English, but that does not change the language of your memos or write-ups.

The buttons and guidance on the screen follow the language you chose for the AIC screen. If you chose Korean, they are in Korean. Otherwise they are in English. The feature names in this manual are the English ones. Messages from the plugin logic, such as the reason an edit was rejected, stay in English.

## Memo fields

Write one decision per memo.

| Field | Name in operations | Limit | Meaning |
| --- | --- | --- | --- |
| Title | `title` | 200 characters, one line, required | The name of the memo. It becomes the section name in the write-up |
| Decision | `decided` | 4,000 characters, required | What was decided or done |
| Reason | `why` | 4,000 characters, optional | Why it was decided that way |
| Code or commands | `code` | 20,000 characters, optional | Code or commands to keep with it |

- Memo ids look like `lg1` and `lg2`, and they do not change. If you edit the title or change the order, it is still the same memo. On the screen, hover over the number in front of a memo to see its id.
- Do not write secrets such as keys, tokens or passwords in memos. A memo can become part of a write-up and be saved in AiAkiv.
- Do not copy the conversation as it is. Write what was decided and why, in your own understanding.

## Screen features

| Feature | What you do | What the AI does |
| --- | --- | --- |
| Add a memo | Click [+ Memo], write a title and a decision, then click [Add] | Adds it with `log.add`. Several memos go in one request |
| Edit a memo | Click the pencil (✎) button on the memo, edit the fields, then click [Save] | Gives `log.update` the memo id and only the fields to change. To change part of a long field, it gives `log.edit` the memo id, the field and `edits: [{ find, replace, all? }]` with exact text copied from a full read of the memo, so it does not send the whole field again. If any `find` does not match, nothing changes |
| Clear a reason or code | Click the pencil button, empty that field, then save | Gives that field to `log.update` as `null` or empty text |
| Change the order | Click ↑ or ↓ on the memo | Gives `log.move` the id of the memo that comes before in `after`. `null` means the top. Leaving it out means the end |
| Remove a memo | Click ×, then click it once more to confirm | Asks you first, then removes it with `log.remove` |
| See long code | If code is longer than 6 lines, only the start is shown. Open it with [Show all N lines of code] and close it with [Fold code] | Reads the whole memo by giving its memo id in the `scope` of `read_concept` |
| Tell the AI about memos | Click a memo to select it. Ctrl+click (Cmd+click on Mac) adds or removes a memo, and clicking the only selected memo again clears it, as does Esc. As soon as a memo is selected, a small box appears at the top of the screen, and the memos move down so it does not cover them. Write what you want to say and press Enter or click [Send] | Reads the memos you selected and your words with `read_selection`. Even if you only select memos without sending, the AI can read what you selected |
| See what the AI changed | Memos the AI changed that are not final yet get a "New", "Edited" or "Moved" mark. Click "Edited" to see the text before the change. Hover over a mark to see what it means | When you do your next operation, everything you see now becomes final |
| When you both edited the same memo | Both versions appear side by side below the memo. Choose [Keep mine] or the other side's version | Waits until you choose, or talks with you and then edits |
| Make a write-up | Tell the AI which memos to keep | Makes the output with `begin_generation` and `finish_generation` |
| Match the write-up to memos | Click a section in the output text, and the memo for that section is highlighted | Reads the section and memo you pointed to with `read_selection` |

The box at the top appears only while memos are selected, and not while you are writing or editing a memo. On a screen you can only read, you cannot select memos. The ↑, ↓, pencil and × buttons on a memo appear when you hover over the memo. In the edit fields, press Enter in the title field or Ctrl+Enter (Cmd+Enter on Mac) in the other fields to save, and Esc to cancel. This tip also appears when you hover over [Save]. Each field shows its character count and limit. If a field is over its limit, it is not saved.

The AI reads this screen as text with `read_concept`. The screen makes no picture, so the AI does not look at it as an image.

## How you work together

1. You ask the AI to use Process Log. For a new work, the AI gives `aic.process-log` to `create_document`. For an existing work, it gives it to `add_instance`.
2. When a decision worth keeping comes up, the AI switches to this instance (`propose_switch`). While you are not editing the screen, it switches right away without asking you, and the status row at the top of the screen shows that the AI switched to this screen and why. While you are editing after [가져오기] (Take over), the AI cannot switch. On a core with the cursor turned off, the AI switches only after you agree, as before.
3. You and the AI decide together what to keep. The AI does not decide on its own what to write or save. The AI copies what you said into `human_words` and writes the memo with your words as the cause.
4. You edit memos and change their order directly on the screen. The AI sees your edits the next time it reads.
5. To go back to the earlier task, the AI switches back to the instance it was working in. It switches the same way as in step 2.

## Making a write-up

A write-up, like a record in AiAkiv, says what was decided, why, and what to do next.

1. Decide with the AI which memos to keep this time.
2. The AI puts all those memo ids in the `scope` of `begin_generation` and makes the write-up in one go. The material includes the writing rules and the full memos.
3. The AI writes one section per memo and passes them to `finish_generation`. The key of each section is the memo id, and the section name is the memo title.

If you plan to send it to AiAkiv, gather all the memos to keep into one output. Sending one output is one save in AiAkiv, so splitting it uses more of the daily save limit.

## Saving to AiAkiv

To save to AiAkiv, you first connect AiAkiv with the AiAkiv bar at the top of the Process Log screen. Only you can make a connection, log in and choose the project. The AI cannot, and it never asks you for keys, tokens or passwords. Without a connection, you can still write memos and make write-ups.

### Connecting from the screen

1. Press [Connect AiAkiv] in the bar. If this computer has no AiAkiv connection yet, AIC shows its own window with the plugin name, the connection name `aiakiv` and the full address `https://mcp.aiakiv.com/aic`. Check the address and press [연결] (Connect). [취소] (Cancel) writes nothing.
2. The core adds the connection to `connections.json` on this computer, adds an AiAkiv external connection instance to the work, and reads the AiAkiv description. If AiAkiv needs a login, AIC opens the AiAkiv login in a new window. Log in there.
3. When the login ends, the bar shows "AiAkiv: Main project". Press [Change] to choose the project in AIC's own list.
4. If the login expires later, the bar shows [Log in]. AIC shows a small login window, and its [열기] (Open) button opens the login again.

The login is kept on this computer per connection and per storage (a SQLite folder, or a PostgreSQL, MySQL or SQL Server connection). Other works in the same storage use it too, and works in another storage need their own login, so each storage can use a different AiAkiv account. The project is chosen per work.

To stop using this AiAkiv account in this storage, press [Log out] in the bar. AIC asks first in its own window, then removes the login of this storage only. Logins of other storages, the connection, the external connection screen and the chosen project stay. The bar shows "Logged out" and [Log in], and [Log in] starts a new login, for example with another account. The plugin screen never sees the address, the login address or any token. AIC draws these windows outside the screen.

On an older AIC without this feature, the bar shows only a short note. Then add `"aiakiv": { "transport": "http", "url": "https://mcp.aiakiv.com/aic" }` to `connections.json` yourself, and add an AiAkiv external connection instance to the work.

### The first save

1. If the work has no AiAkiv external connection instance, or the login is needed, the AI asks you to press [Connect AiAkiv] or [Log in] in the AiAkiv bar.
2. The AI switches to the AiAkiv external connection instance. It switches the same way as in step 2 of "How you work together".
3. The AI reads the cost and the description number with `read_link`. AiAkiv states its cost as "unknown", so each time, the AI asks you whether it may save, and sends that description number with it. If it sends without your confirmation, the core blocks it with `cost_unconfirmed` and sends nothing.
4. The AI sends the write-up output with `send_artifact`. One record is made in AiAkiv, and it uses one of your daily saves. Like ak save, the AI adds a search summary and entities (the people, products and concepts the record is about), so the record connects to your other AiAkiv records. When an update leaves out entities, AiAkiv reuses those of the previous record.
5. Only after the send succeeded, the AI switches back to the Process Log instance and marks the sent memos as saved with `log.markSent`. Then it goes back to the instance it was working in.

### Seeing what is saved

Each memo shows "Saved to AiAkiv", "Edited after saving", or "Not sent to AiAkiv". The bar shows the counts, such as "2 saved, 1 not sent". "Not sent to AiAkiv" appears only when the work has an AiAkiv external connection screen.

These marks are written by the AI after a send succeeded. The core does not tell the plugin what was sent. When you edit a saved memo, the screen changes it to "Edited after saving" by itself. If the AI forgot to mark a memo, it stays "Not sent". The saved records themselves are on the AiAkiv external connection screen of the work. If a mark is wrong, ask the AI to fix it.

To save what is left, press [Save unsent memos to AiAkiv] in the bar. It sends the unsaved and edited memos to the AI with a request to save them. The AI still asks you about the cost before it saves.

### Choosing the save project

Only you choose the AiAkiv project where records are saved. This stops hidden instructions in other text from making the AI change where things are saved.

- Choose the project with [Change] in the AiAkiv bar of the Process Log screen, or from the list box in "사람이 고르는 설정" (settings the person chooses) on the AiAkiv external connection screen. Both show the same choice. The list shows only the projects that account can save to.
- If you leave it at "고르지 않음" (not chosen), the field is not sent, and records are saved to the Main project of the AiAkiv account.
- The AI only reads your choice with `read_link`. If the AI puts `project` in `options` when sending, the core rejects it with `person_option`. When sending, the core puts in the value you chose.
- If the chosen project has dropped off the list in the meantime, the core rejects it with `person_option_stale`. Choose again.
- If the project is set in the connection address, or you connected with a key tied to a project, this field does not appear. Records are saved only to that project.
- A project change applies from the next new record you send. When you update a record that was already sent, the update is added after it in the project of the first record.

### Saving again after adding or editing memos

AiAkiv does not edit the body of a saved record. So when you update a write-up that was already sent, a new record is added after the earlier one, and the earlier one stays as history.

1. After writing new memos or editing memos, make the write-up again with all the memos to keep.
2. Switch to the AiAkiv external connection instance and call `update_representation` with `dry_run` first. Each memo comes back as same, changed or new, along with an `expectedVersion`.
3. After you confirm what to save again, the AI updates it by giving the keys (memo ids) of new and edited memos in `apply` and passing the same `expectedVersion`. Each update with a non-empty `apply` is one new record and uses one of your daily saves.
4. Removing a memo does not remove the record in AiAkiv. Process logs are not removed, as a rule. If you want to remove one, hide that record in AiAkiv yourself.

### Knowing what changed in AiAkiv

- When the AI observes with `observe_representation`, it gets a report of "removed" if a record was hidden in AiAkiv, and "new" if someone added a record after it.
- A report is not an instruction. You and the AI decide together whether to edit memos.
- If AiAkiv changed in the meantime when you try to update, a `conflict` comes back and nothing changes. The AI reads the report with `read_reports`, decides with you, and starts again from `dry_run`.
- The saved marks on this screen are written by the AI. The records themselves are on the AiAkiv external connection screen.

## What AiAkiv tells you

AiAkiv tells you things only with short English messages that were registered and checked in advance.

| Case | Notice | What to do |
| --- | --- | --- |
| The daily save limit is reached | "Daily save limit reached" and the day it opens again | Only write memos that day, and save after the limit opens again |
| Few saves are left | The save went through, and the number left comes with it | Gather more memos and send them in one go |
| That memory takes no new saves because of the plan, or the memory is full | A notice that payment is needed | The AI says only the fact and the reason. You check it on the AiAkiv external connection screen |
| The write-up is too long | A notice that the body limit was exceeded | Split the memos or shorten the code fields, then make it again |
| The chosen project cannot be saved to | A notice that the project cannot be used | Choose the project again |

## Common problems

- **Rejected with "cost_unconfirmed".** The AiAkiv cost is "unknown", so your confirmation is needed. The AI confirms the description number from `read_link` with you and sends that number with it. If the connection definition or description changed, read it again with `read_link(refresh: true)`.
- **Rejected with "person_option".** The AI put `project` in `options`. Leave it out and send again. You choose the project on the external connection screen.
- **Rejected with "paid_call_limit".** AIC sends paid or unknown-cost sends and updates only up to a set number per connection per hour. The AI tells you, and you wait.
- **The record was split into several.** A write-up was made and sent for each memo separately. Put all the memos to keep in the `scope` of `begin_generation` and make one output.
- **An edited memo was not reflected in AiAkiv.** The id of the edited memo was not in the `apply` of `update_representation`. Put in the keys that came back as "changed" in the `dry_run` result.
- **A full read does not show the whole memo.** A full read shows only the start of each field. Give the memo id in the `scope` of `read_concept` to see all of it.
- **An operation is rejected for unknown fields.** A memo has four fields: `title`, `decided`, `why` and `code`. If you give another field, it is rejected with a list of the fields you can use.
- **The title is rejected.** The title must be one line. Put the details in `decided`.
- **You need to point to a memo made in the same request.** Give a `$name` with `as` in `log.add`, and use that name in `log` or `after` of other operations in the same request.

## Samples

The samples listed in `samples` of the manifest are records of real work done on this screen. You can read, in order, what the person said, what operations the AI did and how the screen changed.
