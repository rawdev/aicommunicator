# Story List (aic.story)

Story List is an AIC concept screen for work such as novels, screenplays and serials, where you settle the setting first and then write the scenes one at a time. You and the AI keep a list of facts and a list of scenes, the AI drafts the body text of scenes, and you adopt the draft you choose. It was the first AIC plugin, and it ships with the core. The design is in [docs/en/plugins/story.md](../../docs/en/plugins/story.md).

## What it does

- **Facts** are settled things that apply to the whole story: characters, places, events and the rules of the world.
- **Scenes** are the units in which the story is written. Each scene has short **lines** that say what happens in it. The order of the scene list is the reading order.
- **Body text** is the prose of a scene, kept as a list of paragraphs. You and the AI edit it paragraph by paragraph.
- **Characters and places** (nodes) are what the text points to by name. Two nodes can be linked with a named relation. When you rename a node, the places in the text marked with that name change too.
- **Stickers** attach memos from the AIC memo box to rows, lines, paragraphs and nodes.
- The AI makes the body text of scenes as an **output** with `begin_generation` and `finish_generation`. An output is only a draft. It becomes body text only when you adopt it (`body.adopt`), on the screen with [Adopt] or by telling the AI to go with it.
- Facts and scenes can have a **time** inside the story. Times are stored as absolute time, and a calendar shows them as text. The built-in Earth calendar is used unless you want another one. **World lines** hold worlds with different calendars or different versions of the same story.
- You can switch the scene list between the reading order and the **order of events**, and read the whole body text in **read through**.
- Scenes can be put into **groups** with several levels, like folders (chapters inside a part).
- The text of the screen follows the language of the AIC screen. English is the base, and Korean shows when the host passes `language: "ko"` in `capabilities()`. Facts, scenes and body text are written in the language you write in.

## Records and operations

| record | id prefix | content |
| --- | --- | --- |
| node | `n` | `name`, `kind`, `note` |
| relation | `r` | `a`, `b`, `name` |
| row | `f` (fact), `s` (scene) | `list`, `order`, `title`, `time` (facts), `meta`, `group` (scenes) |
| line | `l` | `parent`, `order`, `text` |
| para | `b` | `scene`, `order`, `text` (one paragraph of body text) |
| group | `g` | `title`, `parent`, `order` |
| sticker | `st` | `memo`, `target`, `basis`, `pos` |
| world | `w` | `name`, `calendar`, `note` |
| calendar | `cal` | `data` |
| settings | `cfg` | `defaultCalendar` |

There are 35 operations: `node.add`, `node.update`, `node.remove`, `relation.add`, `relation.update`, `relation.remove`, `row.add`, `row.move`, `row.update`, `row.remove`, `group.add`, `group.update`, `group.move`, `group.remove`, `line.add`, `line.update`, `line.edit`, `line.remove`, `para.add`, `para.update`, `para.edit`, `para.remove`, `para.move`, `body.edit`, `body.adopt`, `sticker.add`, `sticker.attach`, `sticker.move`, `sticker.remove`, `world.add`, `world.update`, `world.remove`, `calendar.set`, `calendar.remove` and `calendar.setDefault`.

`body.adopt` does not take the output in its input. Attach it to the `apply_operation` request as `artifact: { id, keys }`, where `keys` are the scene ids to adopt.

## How the AI reads it

The screen is all text, so the AI reads it with `read_concept` only. There is no picture for `read_image`, and the plugin has no `renderOutput` or `readContent`. A full read shows the facts in the order of events, the scenes in reading order, and only the start of each body text. To read body text in full, the AI puts scene ids in `scope`. A scene read shows only the facts connected to that scene, or all facts if it has none. `scope` also takes the ids of facts, lines, paragraphs, characters and places, relations, stickers and groups, in one mixed list, and the same ids can be the targets of a link.

## How to use the screen

| What you want to do | How |
| --- | --- |
| Add a fact or a scene | [+ Fact] or [+ Scene] at the head of the list |
| See a row | Click a collapsed row. Only one row is expanded at a time |
| Edit a line or a paragraph | Click it. Enter saves and Esc cancels. Type `[` to pick a name |
| Talk to the AI about something | Expand a row or select a character or place. A box appears at the top center. Hold Ctrl, Cmd or Shift and click to select more than one |
| Adopt a draft | [Adopt] on the expanded scene, or [Adopt all from the latest output] in the [⋯] menu |
| Change the view | The [⋯] menu at the head of the scene list: [List] or [Read through], [Reading order] or [Order of events] |
| Group scenes | [+ Group] in the [⋯] menu, then drag scenes onto the group |
| Make world lines and calendars | The globe button at the head of the fact list |
| Characters, places and relations | The person-shaped button opens the left panel |

## Files

- `logic/index.ts`: records, operations, checks, the text the AI reads, generation material, selection description and the AI guide.
- `logic/calendar.ts`: calendar data, reading and writing times, and the built-in Earth calendar.
- `build.mjs`: bundles the logic into `dist/logic.js`. Run `node packages/plugin-story/build.mjs` after you change the logic.
- `ui/index.html`: the screen. The Korean text is a dictionary (`KO`) inside this file.
- `docs/manual.md`: the detailed manual that people and the AI read together. You open it with the [설명서] (Manual) button in the plugin window, and the AI reads it with `read_plugin_manual`.
- `samples/scene-body.json`, `samples/time-and-groups.json`: records of work actually done on this screen, exported with `aic export-sample`. Do not edit them by hand. If they need to change, do the work again and export it.

## Tests

The tests are in `tests/e2e/` at the repository root (`story-body`, `story-calendar`, `story-group`, `story-lang`, `story-rendered`, `story-selection`, `story-time`) and run with `npm test`.

```bash
node --import tsx --import ./tests/test-env.mjs --test "tests/e2e/story-*.test.ts"
```
