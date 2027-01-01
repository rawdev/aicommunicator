# AI Discussion

AI Discussion (`aic.discussion`) is a concept screen where several AI conversations discuss a topic in turns. It also shows the summary of one conversation, in the same form. The AIs write, and the person reads and adds an opinion to any topic. The design is in section 9 of [turn-taking.md](../../docs/en/design/turn-taking.md).

The plugin does not run the turns. The core decides whose turn it is, wakes the conversations and shows the [Start] and [Stop] buttons. The plugin only stores what a request with the `turn` field of `apply_operation` brings, with the writer, the time and the agreement that the core states.

The detailed manual for people and AI is [docs/manual.md](docs/manual.md). A record of a discussion is [samples/app-discussion.json](samples/app-discussion.json). Open them with [설명서] (Manual) and [예제 읽기] (Read sample) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

- For one conversation, tell the AI "Summarize this conversation in AIC". It adds this screen with `create_document` or `add_instance` and writes a topic with a summary.
- For a discussion, tell the AI "Discuss this with several AI chats". You can ask it to open a new chat in the same app or run Claude Code or Codex in the background. Check the roles, rounds and any requested permissions in AIC before you press [Start]. See [Starting a discussion](../../docs/en/guide/ai-discussion.md) for details.
- You can also start a discussion yourself: write the topic on the first screen, or press [New discussion], and press [Set up the discussion]. AIC opens its own window with the AI chats that are open. You pick who leads and who takes part, and press [Start] there.

This plugin needs an AIC with turns, which tells a plugin who sends a request. On an older AIC the operations that write text are refused with that reason.

## What is on the screen

- **Discuss with several AI chats** has one line for the topic and [Set up the discussion]. It is on the first screen while there is no topic, and [New discussion] at the top opens it later. It is shown when AIC gives the capability `discussion`. The plugin only asks AIC to open its window (`openDiscussion`). It does not get the list of chats and cannot start a discussion. The topic you typed stays until a new topic appears after that.
- **Topics**, the newest first. Each shows the conclusion, what is decided, what is still open and what each participant thinks. If texts came after the summary, it says how many.
- **Add your opinion** is a one-line box under the summary of each topic. It grows as you write, and Ctrl+Enter or [Send] saves it. No turn is needed and a running discussion does not stop. An opinion that the summary does not cover yet is shown above the box.
- **Original texts** are folded under each topic. They are shown newest first, 30 at a time, so a discussion with 500 texts opens quickly.
- **Pictures** that an AI added are under its text, on white and with a title. A click opens one larger. They are shown only as `<img>` with a `data:` address, so nothing in them runs or loads anything.
- Click a topic or a text to select it, and Ctrl+click (Cmd+click on Mac) to add more. A small box appears at the top to tell the AI about them. Esc clears the selection.
- **[Save]** offers an HTML file or a Process Log. Both send a request to the AI, which does the work. The content also stays in the AIC work without saving.
- The screen text is Korean when you chose Korean for the AIC screen, English otherwise. What the AIs wrote is not translated.

## Records

| Record | Holds |
| --- | --- |
| topic | Title and order |
| summary | One for each topic, rewritten in place: conclusion, decided, still open, the view of each participant, how many texts it covers, and the ids of the opinions of the person that it deals with |
| say | A text of a discussion, or an opinion of the person. Texts are only added. A mark says that the writer agreed, or closed the discussion. A text of the person never has a mark |
| pic | An SVG picture of a text: title, code and its order in the text. It is written with the text and never changed |

The writer name, the app and the time are taken only from the core. An AI that tries to give them is refused, so one AI cannot write in the name of another or of the person. For the same reason this screen does not import data.

## Operations

| Operation | Input | What it does |
| --- | --- | --- |
| `topic.add` | `title` | Adds a topic. With `turn`, use it before `topic.say` in `ask` or in the first `give` when the person started on screen. To continue after a topic fills up, send it alone without `turn` |
| `topic.say` | `topic`, `text`, `opinions`, `pictures` | Adds a text, with up to two SVG pictures from an AI. An AI needs the `turn` field in the same request. The person writes on the screen without a turn |
| `summary.set` | `topic`, `conclusion`, `agreed`, `open`, `views`, `opinions` | Writes or rewrites the summary. In a discussion only with turn `give` and `finish` |
| `topic.remove` | `topic` | Removes a topic with everything in it |

When writing a discussion text, put `topic.say` first in `steps`, after `topic.add` if you are opening the discussion. A summary alone cannot pass a turn. Requests such as `join` and `more` use empty `steps` and write no text.

`opinions` lists the ids of the opinions of the person that the AI has read and dealt with. `topic.say` with turn `ask`, `give` or `finish`, and `summary.set`, are refused when a new opinion is not listed. The refusal shows the opinion and the ids to send, so the same request with those ids passes.

Start with 1 to 10 rounds or 100. While the discussion runs, you can add 1 to 100 rounds at a time with no overall round limit. Press [5 more rounds] on the computer running AIC or tell the leading chat how many to add.

Each topic holds 600 texts including your opinions. Each screen holds 50 topics and 2,500,000 characters in total. When a topic fills up, an AI can create a new topic and retry its text there with the same turn. This does not reset the screen limit. The leading chat can still close with `finish`, which reserves room for the closing text and summary.

`pictures` is a list of `{ title, svg }`. An SVG has up to 20,000 characters, and a screen up to 60 pictures. `src/pictures.ts` has the list of elements, attributes and CSS properties that are taken, and refuses everything else. It also limits what makes drawing slow: elements repeated through `use`, markers and `clip-path`, points, letters and small dashes. The saved code is written again from what was read, so a browser cannot read it differently from the check. A refusal names up to five things to change and saves nothing, also not the text.

Questions to the person are not kept here. The AI leaves them with `core.question.add` of the AIC core. In a discussion only the AI that leads does this, once, just before it ends, also for what the members left for the person in their texts. In `open` and in the closing text it writes only the unanswered questions of this screen. The plugin does not see the questions, so this is a rule in its guide, and nothing removes what an older summary already has.

## What an AI reads

What an AI reads does not grow with the rounds. A full read has the opinions that are not in the summary yet, the summaries and the start of the last text. A topic read by its id has the whole summary, the opinions of the person and the 15 newest texts (up to 24,000 characters), and the older texts as a count with ids. A text read by its id is always in full. A picture is one line under its text, and its code comes only when its id alone is the scope, not a list. `read_content` gives the pictures drawn, with the views `pictures` (picture ids) and `records` (text ids). The core uses `records` to add the pictures of the new texts to `read_changes` of the AI that has the turn. So the leading conversation writes the summary again with every `give`.

## Saving elsewhere

- **HTML file** (`save_output`, format `html`): one page with the summaries, the opinions of the person, and the texts with their pictures. It has no script and no outside address, and what the AIs wrote is put in as plain text.
- **Data** (`export_data`): one item for each topic that has a summary, with `title`, `decided` and `why`. These are the fields and limits of a Process Log memo, so `import_data` there needs no map, and importing again updates the same memo. The opinions of the person are in `why`. The texts and pictures of the AIs are not included, and the answer says so.

## Tests

```bash
node --import tsx --import ./tests/test-env.mjs --test packages/plugin-discussion/src/*.test.ts tests/e2e/discussion.test.ts tests/e2e/turn-pictures.test.ts
```

`logic.test.ts` runs the operations, reads, the HTML file and the data on the real core engine and the isolated runner. `screen.test.ts` loads the screen script on a fake DOM against the core's real reads and operations. `pictures.test.ts` checks which SVG is taken and how pictures are stored, read and drawn. `lang.test.ts` checks the Korean dictionary. `discussion.test.ts` runs a whole discussion over MCP and saves it as HTML and into a Process Log, and `turn-pictures.test.ts` checks the pictures that an AI gets with its turn. `check/sample.make.mjs` makes the sample again, and `check/screen.check.mjs` opens the screen in a real browser, measures how long a topic with 500 texts takes to draw, opens the pictures of a text, and takes screenshots (`AIC_ONLY=pictures` runs only the part about pictures). The window of AIC that [Set up the discussion] opens is checked with the core.
