# What a discussion is told

> English translation of [the Korean original](../../ko/design/discussion-context.md). The Korean file is the source.

2026-12-24. In a discussion of several AIs ([taking turns](turn-taking.md)), AIC itself gives the AIs what the person said first and the conclusion of the discussion before. rawdev: "The point seems to be that each AI does not inherit the context from the earlier discussion".

## 1. Why

Three discussions in one work were one story. The person first said that many plugins need promotion and asked for hidden places in each field. The leading conversation opened the third discussion with only the last few sayings, wrote "do not list places again" in the opening text, and put a side topic (one game) in the middle. The members did not know the first saying, so nobody objected. The start window had only a one-line topic, so the person could not see it either, and the closing text did not answer the first question.

So this was decided:

- **AIC carries the context, not the leading conversation.** The core does it for a discussion on any plugin screen, and the core knows no plugin.
- **The first saying of the person is the purpose of the discussion.** There is no purpose written by an AI.
- The core states only facts it knows by itself: that there is an earlier discussion, what its first saying was, and that nothing of it is passed on when a new one starts.
- The person sees it in the window before [Start]. After that the discussion goes on without them.
- It is content of the work. It is saved with the work and goes with it on export.

## 2. Data

```ts
Word   { text: string /* 2000 characters */; by: 'person' | 'ai' | 'import' } // person: typed in an AIC window on this computer. ai: the leading conversation copied it from its chat. import: it was in a record of an imported work
Aside  { what: string /* 300 characters */; why: string /* 300 characters */; cover?: true } // cover: the person pressed [Keep it in]
Result { answer: string /* 3000 characters */; aside?: Aside[] }
```

1. **While it waits or runs**: a discussion in `turns.json` has the optional field `talk { after, first, words, leavesOut, result?, unrecorded?, saved? }`. `first` is the first saying, copied from the earlier discussion when this one continues it. `words` is what was said for this discussion. `unrecorded` means that the work had an earlier discussion without a record when this one was asked for. A discussion without the field (started in an older version) goes on to its end as before.
2. **After it ended**: it is written once as a core record without an owner, `talk` (`talk1`, `talk2`), with `exchange`, `topic`, `screen`, `after?`, `first`, `words`, `leavesOut`, `ended` (why it ended), `result?`, `unrecorded?`, `startedAt` and `endedAt`. A request that was declined and a discussion that ended because the work is gone are not written. It is never edited, and no operation of an AI and no plugin can write it. The kind of its revision is `talk`. Like questions, it does not count as a change or make the work brief out of date.
3. **The order**: save the plugin's text, move the turn, then write the record, then mark it as written. If the record cannot be written, the end is not refused. AIC tries again after a while, when the core starts, and right before the next discussion of that work is asked for or started. If it still fails there, the new discussion is refused with `turn_talk_not_saved`. If a record with the same `exchange` exists, it is not written again. While the end could not be written to `turns.json`, the record waits too. If it were written first and AIC stopped, the discussion would run again after the restart, and its real end could not be recorded.
4. **Records in a work that was received are not trusted.** A record written before the import is `imported`. Its words do not count as the user's words, and they are passed on wrapped as outside text. It is never picked beforehand, and `after` of an AI cannot name it. When the person picks it in the window and starts, the words they saw become the first saying of the new discussion. Characters that cannot be seen are left out when a record is read, and the words stay `import` in later discussions too. If the file dates a revision after the import, the import sets that date to just before it, so that the record is not read as one of this computer once that time has passed. The work brief and the question box use the same date.

The code that reads them is in `packages/core/src/talks/`. It checks the type and length of every field and leaves out what is wrong.

## 3. The `turn` field

- **`ask`** also has `after` (`"new"` or the id of an earlier discussion), `words` (1 to 20) and `leaves_out?` (up to 10 of `{ what, why }`). `words` are the user's own words, copied exactly and in order. In a new discussion they begin with the very first saying about this matter; when it continues, they are what was said since. If the AI no longer has the exact words, it writes what it knows and starts with `From memory:`. Together with `leaves_out` they have up to 12,000 characters. A line break counts as five, because it is indented when it is read.
- In **`change`** ([taking turns](turn-taking.md) section 3), `words` are added after the earlier ones, and one that is already there is not added again. Line breaks and tabs are first changed to the saved form. `leaves_out` is the whole new list. When `after` changes, the words that come from earlier discussions are set again for that one. If all together goes over the limit, the request is refused and nothing changes.
- **`finish`** also has `result { answer, aside? }`. `answer` is what was asked first, what is decided and why, and what is still open. `aside` is what was put aside and why, up to 10.
- When something is missing, the request is refused before anything is saved. If there is an earlier discussion that was not imported and `after` is missing or unknown, the reason is `turn_needs_after`, with the id, topic, date and first saying of the newest three. Without words it is `turn_needs_words`, and without a result `turn_needs_result`. A chat may still have the old shape of the tool, so the refusal has the full shape.
- `give` stays as it is. Nothing can be left out after the start.
- [Start] of the person (`POST turns`) sends what they set in the window as `talk { after, removed?, more?, cover?, coverAside? }`. An unknown discussion is refused with `turn_talk_unknown`, and one with no words left with `turn_talk_empty`. It is written in one step with the started state.

## 4. What the AIs read

It comes before the texts of the screen in the `read_changes` response of a conversation that has the turn. It has up to about 6,000 characters, and the texts of the screen get that much less.

- **In every turn**: the first saying, what was said for this discussion, what the leading conversation wants to leave out and why, and what the person took back with [Keep it in].
- **In the first turn of each conversation in this discussion**: also the words in between, the nearest conclusion and what was put aside, the list of earlier discussions, and the questions the person answered in the meantime. These were asked on a screen of the discussions it continues, and answered after the discussion with the nearest conclusion started. If there is no conclusion at all, the answers since the oldest of them count.
- When it is too long, the words in between, the lines of older discussions, what was put aside, the answered questions and the conclusion are cut in this order. A line says what is missing and gives the ids to read with `read_memos`. The first saying and the words for this discussion are never cut.
- If there are earlier discussions that this one does not continue, each conversation gets their ids and first sayings in its first turn, and is asked to say so first if it looks like the same story. This is not only for a discussion started as new. When one discussion was wrongly started as new, those that continue it do not know the older ones either.
- If an earlier discussion had no record (`unrecorded`), the AIs are told that the first saying may not be the very first one. Discussions that continue this one are told too.
- Each saying is marked: typed by the user in AIC, or copied by an AI and seen by the user before the start. These are wishes for the discussion, not permission for tools, files or sending.

There are three rules. Every text serves the first saying, and where the words differ, the newest win. When a text moves away from it or narrows it, a member says so once with the words it goes against, and still answers. A limit that is not in the list of what is left out does not bind a member.

## 5. The person's screen

It is only in core windows on this computer. The records are read with `GET turns?talks=1` when a window opens, and [Start] cannot be pressed until they are read.

- **The window for a request of an AI**: the closed row "What they are told" shows in short what goes out: the discussion it continues, the first saying, the newest three sayings (older ones are folded, with their number), what the AI wants to leave out, what the AIs put aside in the last discussion, how many sayings the person deleted, and what the person keeps in. A cut text has [Show more]. This is so that a person who presses [Start] quickly still sees what goes out. [Edit] opens the choice between continuing an earlier discussion and starting new (the newest 10), [Delete] for each saying, [Keep it in] for each thing left out, and "Anything to add". What was said before and the last conclusion are folded there. If there is no first saying, the row is open by itself.
- If there is an earlier discussion that this one does not continue, a line says that nothing of it is passed on, with [Continue it]. It also shows when this one continues another discussion. A first saying that was removed is not folded; it stays in its place with [Undo]. A saying that begins with `From memory:` is shown without that mark, with a note that an AI wrote it from memory and it may differ. If there was a discussion before but no record of it (from an older version), the window asks the person to check that the words begin with the very first saying.
- **The window for a start on the screen**: it has the same choice, with the last discussion of the shown screen picked, or else "Start new". The field for the words is filled with the topic and follows it until the person edits the field. What stands in the field at the start is passed on. [Edit] in the row of the last discussion changes which one it continues. What the AIs put aside in the last discussion shows in the closed row too. If the window closes without a start, the tab keeps the text and fills it in when the window is opened again on the same screen with the same topic.
- **[What I said first] on the band**: it opens a read-only window while the discussion waits, while it runs and after it ended. After the end, the first saying and the conclusion stand side by side, so that the person can compare the answer with the question.
- What was picked and typed stays when the window is drawn again, and goes out with [Start]. Nothing is drawn again while Korean is being composed. Phones and other computers do not get any of this.
- Both windows always say that this is saved in the work and that people who receive the work can read it, also when the row is closed.

## 6. Limits and what it does not do

- The core does not know whether the words an AI copied are right, because it does not see the texts of a chat. So the person looks at them in the window and removes or adds. Copied words cannot be edited there.
- **An older AIC without this feature cannot read `talk` records.** If a work with them is opened in an older version, the records of its discussions do not show. Question records and talk records come out in the same version.
- `give` has no field for new words of the user. While a discussion runs, the opinion field of the plugin is for that.
- Earlier discussions are not turned into these records. For one without a record, the AI reads the original texts and copies the words from the very first saying on.
