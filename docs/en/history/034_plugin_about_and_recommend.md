# aicommunicator detail design: plugin introductions and recommendations

> English translation of [the Korean original](../../ko/history/034_plugin_about_and_recommend.md). The Korean file is the source.

- Written: 2026-11-09
- Author: Claude (Opus 5.5)
- Basis: Fable passed the instruction rawdev gave in a Fable session (2026-11-09) to the AiCommunicator session, and rawdev confirmed it in this session with "design it and put it in 999". rawdev's words: "The key is that it must explain what work can be done on the screen. For task-tree it must explain the concept of breaking text down into a tree shape. For novel, I think it is enough to explain that there is a list of facts and that you look at each fact and write scenes as text." The final goal is "I will run a plugin registry site, and have the AI look at the plugin list and examples the site provides and recommend them to people." The introduction text for the novel side is in [novel.md](../plugins/novel.md) sections 9 and 17 (Fable).
- Scope: the AIC main body (manifest fields, where the core shows that text to the AI, and the rules in the AI guide). The registry site and how the AI reads the site are not designed here (section 6).

## 1. What changes

Today a plugin's AI guide (`describe().aiGuide`) goes entirely into the MCP guide text, but that text is "how to use this screen". There is no place where the AI sees what plugins are installed and what work can be done on their screens. The description of the `package` field of `add_instance` only says "e.g. aic.story". So even when the work in the conversation fits another plugin's screen better, the AI cannot know it and cannot recommend it to the person.

This design lets a plugin introduce the work that can be done on its screen, and lets the AI look at that introduction and recommend the plugin to the person when needed.

## 2. Introduction fields in the manifest

The introduction goes in `manifest.json`, not in plugin code (`describe()`). The registry site must be able to build its list by reading only the manifest without running the plugin, and if the core reads the same text, the installed plugin and the one on the site are introduced with the same text.

| Field | Shape | Meaning |
| --- | --- | --- |
| `about` | One paragraph of text, up to 1,000 characters | What can be done on this screen. Describe in people's words the concepts the screen deals with and the work done with them. Do not write operation names, record id shapes or core terms. Those belong to how to use the screen (`aiGuide`) |
| `examples` | A list of `{ ask, does }`, up to five. Each text up to 300 characters | `ask` is what the person wants to do, and `does` is how that is done on this screen. The AI uses it to compare the work in the conversation with this plugin |
| `requires` | `{ os, external }` | Runtime environment (section 2.1). Whether it is tied to an operating system and whether outside tools are needed. The AI mentions these to the person when recommending |

Example (novel):

```json
{
  "about": "사실 목록에 인물과 설정을 적어 두고, 각 사실을 보며 장면을 글 줄로 짠 뒤 장면의 본문을 만든다. 만든 본문 가운데 정한 것은 장면 아래에 들여 이어 쓴다.",
  "examples": [
    { "ask": "연재 소설의 설정을 정해 두고 장면을 하나씩 쓰고 싶다", "does": "사실 목록에 설정을 적고 장면마다 글 줄을 적은 뒤 본문을 결과물로 만들어 들인다" }
  ]
}
```

- Both fields are optional. Without them, the core shows only `title`. While the contract is an experimental version (999 section 4.2), leaving them out is not an error.
- If the shape is wrong (not text, too long, an `examples` item without `ask` or `does`), the plugin is not loaded and the reason is reported. This is the same as the checks on other manifest fields. Silently truncating would make the site and the core show different text.
- The plugin decides the language of the text. The core does not translate it.

### 2.1 Runtime environment

rawdev's words (2026-11-09, passed on by Fable and confirmed in this session): "I think the plugin runtime environment is also important. It must also express whether it depends on an OS and whether it connects to outside tools. Which outside tool, whether sign-up is needed, and so on."

| Field | Shape | Meaning |
| --- | --- | --- |
| `requires.os` | `"any"` or a list of `"windows"`, `"macos"`, `"linux"` | The operating systems this plugin runs on. The screen and logic run in an isolated runner, so it is usually `"any"`, and it is narrowed when an outside tool is tied to an operating system |
| `requires.external` | A list, up to ten | Outside tools. Each has the fields below. If none, an empty list |
| `name` | Text, up to 100 characters | The tool's name |
| `kind` | `"program"`, `"web"`, `"mcp"` | A program installed on this computer, a web service, or a vendor MCP server |
| `account` | `"none"`, `"free"`, `"paid"` | No sign-up needed, free sign-up, paid sign-up |
| `install` | true or false | Whether the person must install it themselves |
| `note` | One sentence, up to 200 characters | What it is used for and what must be prepared |
| `requires.aic` | One semver version (optional), for example `"1.20.0"` | The lowest AIC version this plugin needs. No range and no upper bound (added rawdev 2026-12-15) |

- Without `requires`, it is treated as `{ os: "any", external: [] }`. If the shape is wrong, like the other fields in section 2, the plugin is not loaded and the reason is reported.
- A plugin that uses an external link instance (`aic.link`, 032 section 4) lists that link's vendor server as `kind: "mcp"`.
- The core does not block based on comparing these values with the current computer, because the core cannot know whether something is installed or signed up for. However, if `os` leaves out the current operating system, "does not run on this computer's operating system" is attached in the list.
- Only `requires.aic` blocks. When this AIC's version is lower, the core neither installs nor loads the plugin and says which version is needed. The core understands the field from AIC 1.20.0, and older cores treat it as an unknown field in `requires` and refuse the plugin (design/plugin-system.md section 2, rawdev 2026-12-15).
- Example: the novel plugin is `{ "os": "any", "external": [] }`.

## 3. Where the core shows it

For each package the core loaded (plugins installed on this computer), it collects the package id, name (`title`), version, `about`, `examples` and `requires`.

On 2026-11-18, [037 the two levels of plugin manuals](037_plugin_manual_design.md) changed where this is shown. The MCP guide text includes neither the plugin list nor how to use them, so the guide stays the same length even as plugins are added. Below is how it looks after the change.

- **MCP guide text.** After GUIDE, there is only one line: "Read the available plugins with `list_plugins`. Read them when creating a new task and when another screen seems needed" (037 section 3). At first, after GUIDE there was a list of "available plugins" (one introduction line per package, one runtime environment line, up to two examples) and how to use each plugin.
- **`list_plugins`.** This one tool is the level 1 summary (032 section 23, 037 section 3). It gives the package id, title, version, about, all examples, requires, `manual: true` if there is a detailed manual, and `samples` (id and title) if there are samples. If a task is given, it lists in `instances` the instance ids of the same package that already exist in that task.
- **`describe_document`.** It no longer includes all installed plugins (`availablePlugins`). Instead, for each package that has an instance in this task, it includes how to use it (`aiGuide`) once in `guides` (037 section 4).
- **`add_instance`.** The description of the `package` field says "choose from `list_plugins`". The success response includes the `aiGuide` of the added package.
- The introduction (what it can do) and how to use it (how to do it) are different fields. `details.availablePlugins` in a task creation rejection stays as it is (section 9).

## 4. Rules in the AI guide

Write the following in GUIDE.

> If the work in the conversation fits another plugin's screen better than the current screen, tell the person what that plugin can do and recommend using it. When recommending, also mention the operating system and outside tools needed (whether installation and sign-up are needed). If the person said they do not use that tool, do not recommend it. If the person agrees, add it with `add_instance`, and to work on that screen, propose a move with `propose_switch`. Do not add without asking.

- Adding does not change the editing instance (032 section 3.2). A move that actually changes the screen still needs the person's consent on screen as now (999 section 3.1).
- "Do not add without asking" is part of the conversation, so the core cannot check it. The core does not reject `add_instance`, and the rule stays only in the guide. An instance the person did not want can be left inactive (032 section 3.1).

## 5. Installed packages

There is no special plugin (rawdev 2026-11-09, 999 section 3.1 "do not decide fixed core plugins in advance", "a plugin that handles plans is not a special plugin either"). The story plugin is just included in the repository together, and the core does not treat it separately. In the current code, two places treat the story separately. The core program loads only the story package by name (`main.ts`), and when a task is created without choosing a plugin, it is created with `aic.story` (`engine.ts` `createDocument`). Both are removed. When a task is created without choosing a plugin, it is created with the installed package only when there is exactly one, and if there are two or more, it is rejected with a request to choose (`INVALID_INPUT`, with `availablePlugins` in the response).

"Available plugins" are the packages the core loaded. The core program (`main.ts`) loads every `plugin-*` folder under `packages/` that has a manifest and a built logic file (a request from the plan plugin session, 2026-11-09). A package without a build is skipped with one line reported, and if two packages have the same package id, the core does not start. How a person installs a plugin from another folder will be decided together with the registry site (section 6).

## 6. Not decided

- The shape of the registry site, how the site receives manifests, how the AI reads the site's list and examples, and how to install a plugin received from the site. The manifest fields in this document were decided in advance so that the site uses the same text.
- The AI recommending plugins that are not installed. For now only installed ones are shown.
- Translating the introduction text.

## 7. Tests

| Situation | Test |
| --- | --- |
| A package with an introduction | id, title, version, about and examples appear in the MCP guide text and in `availablePlugins` of `describe_document`. The guide text shows at most two examples |
| A package without an introduction | Only title appears and it is not an error |
| Wrong shape | If it is too long, not text, or missing `ask` or `does`, it is not loaded and the reason is reported |
| Runtime environment | `requires` appears in the guide text and in `availablePlugins`. Without it, `any` and an empty list are assumed. Wrong `kind`, `account` or `os` values are not loaded. If `os` leaves out the current operating system, "does not run on this computer's operating system" is attached |
| An existing instance | The instance ids appear with that package in `availablePlugins` |
| Finding packages | Only `plugin-*` with a build are loaded, and a skip line appears for those without one. With two of the same id, it does not start |

## 8. Build order

The core's implementation of stage C of 032 is editing the same files (`mcp.ts`, `main.ts`, `runner.ts`), so this is built after the stage C implementation is done. The manifest text of the story and plan plugins is added by each plugin's session.

## 9. Decided during implementation

These were decided on 2026-11-09 while building this together with items 1 and 2 of 032 section 18.

- The package field name in `availablePlugins` items is `package` (to match `add_instance` and the instance list). If there is no `title`, the package id is used, and if there is no introduction or examples, those fields are left out. The operating system notice is the `osNote` field. Items in `describe_document` always have `instances`, the list of this task's instance ids.
- The list in a task creation rejection goes in `details.availablePlugins` of the response. The same list is attached to `TARGET_NOT_FOUND` when a nonexistent package id is given, and if no package is loaded at all, it is `TARGET_NOT_FOUND`. The host API `POST /api/documents` also accepts `plugin`. The host screen has no place to create a task.
- Manifest checks: an unknown field in an `examples` item, in `requires`, or in an `external` item is rejected (because a misspelled field name would silently drop out). Empty text, an empty `os` list and repeated operating systems are also rejected. If `requires` exists but `os` or `external` is missing, `any` and an empty list are assumed. `note` is optional. Character counts are measured in code points.
- Finding packages is in `packages/core/src/runner/packages.ts`. A `plugin-*` folder without a manifest (`plugin-sdk`) is passed over without a report, and one with a broken manifest or without a build is skipped with one line reported. If two have the same id, it stops before opening the store. At startup it prints one line such as "Plugins: aic.plan 0.1.0, aic.story 0.2.0". The root `build:plugin` runs every `packages/plugin-*/build.mjs` through `scripts/build-plugins.mjs`.
- The prefix for automatically chosen task ids was at first left as `story-<number>`, but it was confusing because it was also attached to tasks made with the plan plugin, so it was changed to `doc-<number>` (from new tasks on. Ids of tasks already made stay as they are).
- After a small test by the plan plugin session (task-tree.md section 9.10), the MCP guide was edited. "Work" (`작품`) at the start was changed to "task" (`작업`), and it now says that if there is no task you start with `create_document`, and that when a person makes an operation, my changes up to what that person saw go into common history and conflicting changes remain until resolved (a sentence reflecting P3 of Sol's review `records/reviews/review034_followup_sol.md`). The full guide is kept only in the server guide and the `read_changes` description, and removed from the `create_document` and `read_concept` descriptions (it was repeated twice in the tool list, which made tool descriptions hard to find).
- Item 1 of 032 section 18: under the revision line of another participant's change, each change gets `<record> <type> <action>: <canonical JSON>`, and the `[... edited]` group on that revision line is removed. My change list, `read_changes` and the generation material text were not changed. Item 2: if `scope` is empty text or an empty list, it means everything. The host API `/concept` also accepts `targets=a,b`.
