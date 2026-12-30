# AI Agents

AI Agents (`aic.agent`) is a screen where several AI chats do one piece of work by a plan. The AI you talk to writes the plan: roles, steps, what each step hands to the next and where the work goes back when a check finds problems. You pick a chat for each role in the window of AIC and press [Start]. The screen shows each role as a desk, the lines between the desks, and what each desk is doing now.

The plugin does not run the turns. The core of AIC decides whose turn it is, wakes the chats and shows [Start] and [Stop]. The plugin keeps the plan, checks that each request with the `turn` field of `apply_operation` follows it, and gives the AI that leads the next turn to send in the first line of its read ("Next:").

The manual for people and AI is [docs/manual.md](docs/manual.md). A whole plan, with one round back and a final pass, is [samples/library-email.json](samples/library-email.json). Open them with [설명서] (Manual) and [예제 읽기] (Read sample) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

Tell the AI, for example, "Have three AI chats write the welcome email: one writes, one reads it as a new member, one checks the facts." It writes the plan here, shows it to you in the chat and asks AIC for the turns. Pick a chat for each desk and press [Start].

This plugin needs an AIC with turns that wait for quiet members (`hold`) and tell a plugin about the seats. On an older AIC the operations that write texts are refused with that reason.

## Records

| Record | Holds |
| --- | --- |
| plan | Title, goal, rules, the plan it goes on from, state (draft, asked, finished, stopped), and why it stopped with the steps that were left |
| role | Name, what it does, part (lead, work, evaluate) and order |
| step | Key, role, kind (write, make, check), title, what it gets and gives, when it is done, the steps it needs, and where it goes back |
| say | A text of an AI with its turn, the steps it reports or gives, the outcome of each, the opinions it took up, and what AIC recorded about changes and checks |
| opinion | An opinion of the person about the plan or some steps |

The writer, the app, the time and the facts about changes are taken only from the core, so one AI cannot write in the name of another or of the person. Texts and opinions are only added. A plan changes only before [Start]; after that a new plan goes on from it.

## Operations

| Operation | What it does |
| --- | --- |
| `plan.write` | Writes or rewrites a whole plan before [Start]. A plan that breaks a rule is refused with every problem named |
| `run.say` | Adds a text. An AI needs the `turn` field in the same request, and the turn must follow the plan |
| `opinion.add` | Adds an opinion of the person from the screen |
| `plan.remove` | Removes a plan that does not run |

The rules of a plan, the turns and the limits are in the manual.

## Tests

```bash
node --import tsx --import ./tests/test-env.mjs --test packages/plugin-agent/src/*.test.ts tests/e2e/agent.test.ts
```

`logic.test.ts` runs the rules of a plan, the turns, the refusals, the reads and the layout on the real core engine and the isolated runner. `screen.test.ts` loads the screen script on a fake DOM against the core's real reads and operations. `lang.test.ts` checks the Korean dictionary. `agent.test.ts` runs two plans over MCP through the real turns of the core: one with text only, and one that changes files with a step of the AI that leads and one round back. `check/sample.make.mjs` makes the sample again, and `check/screen.check.mjs` opens the screen in a real browser in English and Korean, light and dark, wide and narrow, and takes screenshots.
