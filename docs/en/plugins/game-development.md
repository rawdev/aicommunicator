# Game development: research on how AI works and plugin ideas centered on scenes and assets

> English translation of [the Korean original](../../ko/plugins/game-development.md). The Korean file is the source.

- Research date: 2026-11-09
- Direction set by: rawdev. Scene composition and asset management through game tools, and several plugins working together for game design.
- Research and proposal: Codex / Astra.
- We checked official documents, the makers' public repositories and research papers. This is not the result of installing the tools or running a real game production experiment. Below, confirmed features are kept apart from design proposals for AIC, and nothing here changes 999 or any implementation contract.

## 1. Conclusions from the research

In the cases checked so far, beyond writing code, AI supports a loop of **reading the project and scene, then writing code or operating the editor, then running the game, then reading the screen, state and errors and fixing them**. This loop can be seen in the official features of Unity and Roblox and in community link tools for Godot. The sources below show that the features exist. They do not prove how widely they are used across the industry or how reliable fully automatic production is.

The proposal for AIC is to make scene composition and asset management the center of game work, while linking rules, story, audiovisual production, code and play testing to the related screens. The game engine handles the real scenes and running, and AIC links the targets and work intent handled across several tools. We do not put the whole game into one giant plugin, and we do not require every game to use the same set of plugins.

## 2. Development methods and cases checked

### 2.1 Combining AI that reads the project with engine control

Unity's official Assistant documentation separates Ask mode, which reads the project, from Agent mode, which changes objects and assets. It uses the current project as context, not only the code. [Unity Assistant documentation](https://docs.unity.com/en-us/engine/6000.3/manual/packages-list/packages-all/pack-safe/com-unity-ai-assistant)

The Unity CLI introduction of 2026-07-20 shows cases of reaching a running Editor and a development Player to observe, operate and verify. At the time of research, the latest migration notice marked the MCP server inside the Assistant package as deprecated and told users to move to `unity mcp` of the Unity CLI. This change does not remove MCP itself. So our judgment is that AIC needs a contract that discovers supported features and versions, rather than fixing its link to the current API of a specific package. [Unity CLI introduction](https://unity.com/blog/meet-the-unity-cli), [MCP server migration notice](https://docs.unity.com/en-us/unity-cli/replace-mcp-server-unity-cli)

Roblox Studio's official MCP provides tools for querying the scene hierarchy and instances, editing scripts, searching, inserting and generating assets, starting and stopping play, and screen capture and input. Telling the editing state apart from the running Client and Server state also matters. [Roblox Studio MCP](https://create.roblox.com/docs/studio/mcp)

For Godot, the community project `letsagents/godot-mcp` describes a fix loop using runtime errors, the scene tree, properties, screen capture and input simulation. We checked the features in the maker's repository. This does not mean an official Godot integration or verified stability. [Godot MCP Bridge](https://github.com/letsagents/godot-mcp)

### 2.2 Cleaning up generated assets and using them in the engine

The Meshy documentation presents a flow where, after a model is made, it goes through mesh cleanup, UV, textures, rigging and animation as needed and is then exported. This supports the point that "generation finished" and "ready to use in the engine" must be checked separately. [Meshy post-processing guide](https://docs.meshy.ai/en/webapp/guides/choosing/post-processing)

Asset management in AIC cannot rely only on generation prompts or file lists. It needs a plan that handles together the use in this game, the version actually adopted, size and pivot, dependencies on materials, rigs and animations, and where the asset is used in scenes. There is also no reason to generate every asset with AI. Existing materials, handmade materials and generated materials should be found, compared and used in the same workflow.

### 2.3 Using procedural tools and AI together

The Unreal Engine 5.7 introduction describes PCG environment placement based on areas, splines and points, and parameter control. The AI Assistant in the same document provides questions, C++ generation and step-by-step guidance. PCG itself should not be called generative AI, and this guidance feature alone should not be read as the Assistant editing every scene directly. [Unreal Engine 5.7 announcement](https://www.unrealengine.com/news/unreal-engine-5-7-is-now-available)

Unreal's Remote Control is a link method for handling exposed functions and properties from outside. The existence of this feature does not mean it supports the AIC protocol, but it is a base on which an adapter can be designed. [Unreal Remote Control](https://dev.epicgames.com/documentation/unreal-engine/remote-control-for-unreal-engine)

As an application in AIC, one can imagine a flow where the AI turns an intent like "the exit must be visible from this path" into area and placement rules and parameters, applies them with the engine's placement tool, and then checks the real scene. Not every patch of grass or stone needs to be its own conversation target. It is enough to be able to go down to individual targets when needed.

### 2.4 Verification that returns run results to the AI

The ICML 2026 paper on GameDevBench reports that performance improved on game development tasks when image and video feedback was given. This supports the limits of passing only code and text. We do not generalize the numbers of one experiment into success rates for all current models or genres. [GameDevBench paper](https://proceedings.mlr.press/v306/chi26a.html)

In AIC too, "code written", "it runs", "it works by the set rules" and "a person finds it fun" must not be treated as the same result. Each has different evidence. Whether a door opened for a given input can be observed, but tension or game feel needs a person's play evaluation.

## 3. Proposed production flow in AIC

The following is a design proposal that combines the researched features. It does not claim to be a single method that every studio follows.

1. The person sets the play experience they want and the important conditions. Example: "a short stealth scene where you avoid the guards' sight, get the key and open the exit."
2. The AI splits it into small play segments that can be verified. It starts with movement, sight, collision and progress conditions, using placeholder shapes and existing assets.
3. It runs in the engine, and the person and the AI check the same scene and observations. Rules are not judged implemented just because the screen looks good.
4. The needed assets are generated or brought in and cleaned up, and the adopted version is linked in place of the placeholder.
5. After applying models, animation, sound and UI, the same segment is played again. The effect of visual changes on collision and readability is checked too.
6. Based on small segments that passed, the scope widens. A new AI reads the current state and evidence and continues the work.

This differs from imitating outside sites in web design. Samples that describe game scenes can be used, but verification of physics, timing, sight and input must come back to real engine run results. We do not conclude that the game works just from a plausible screen reproduced in AIC.

## 4. Central screens: scenes and assets

### Scene screen

The person looks at the engine's real scene or a screen taken from that scene, picks characters, areas, cameras, paths and interaction targets, and talks about them. The target and the intent are passed together, as in "let this guard see up to here" or "let the player hide behind this box".

The AIC plugin links the engine identifier, position, related assets and rules, and observed version of the picked target. Whether to receive picks from the engine screen, pick areas on a capture, or use a simplified scene representation is decided by what the link tool actually supports. We do not assume the whole native engine editor can be put inside an iframe.

### Asset screen

Materials are compared and picked on screens that fit their kind, such as thumbnails, 3D previews, animation playback and sound listening. A picked item shows where it is used and the currently adopted version. Rather than a simple file browser, the focus is on showing **what it is used for in this game and what changing it affects**.

When replacing a model, it should be possible to check not only the look but also size, pivot, rig, materials, collision and compatibility with existing animations. Items that the tool does not report are marked as not checked. The plugin explains the meaning of placeholder assets and adopted materials. This is not a plan to add a new common approval state to the core.

Scenes and assets are switched between often, so in the first implementation they can be two views of the same plugin. Asset work that needs a separate production tool and independent editing can be split into another plugin. The number of roles and the number of plugin packages do not need to match.

## 5. How several plugins work together

| Work role | What people look at together | What it links to in other work |
| --- | --- | --- |
| Play rules and balance | Conditions and results, state changes, number tables, small run examples | Targets in scenes, implemented behavior and verification results |
| Story and quests | Characters, facts, events and branches | Characters and places in scenes, progress conditions, dialogue |
| Scenes and levels | The laid-out space, paths, sight and interaction targets | Asset versions, rules, quests |
| Assets, art and animation | Material lists, previews and version comparison | Conceptual targets, real instances in use and sources |
| UI, music and sound | UI samples, screen flow, tracks and sounds and when they play | Game state, input and events |
| Code and engine link | Implementation targets and current applied state, errors | Owning project, engine objects, code version |
| Play testing | Play screens and records, expected behavior and observed results | The rules checked, the versions of scenes, assets and code |
| Planning | Goals, task branches and conditions to check | Related work and evidence of results |

This table breaks down possible roles. Merge or drop them to fit the genre. There is no reason for a story-centered game and an action game to have the same screen layout, and plan is not raised to a required core plugin.

For example, one intent such as "when a guard finds the player, the alarm sounds" spans the rules screen, the guard's position in the scene, the sight display, the alarm sound, code and tests. Each role is linked, but a sound file being made does not mark the alarm rule as implemented.

## 6. The key to working together: several representations of the same target

The following four must be told apart.

| Target | Example | Problem if treated as the same |
| --- | --- | --- |
| Conceptual target | The story character 'Cheolsu' | A change to the character setting is mistaken for replacing the whole model file |
| Reused asset | Cheolsu model v3 | Missing the fact that one file is used in several scenes |
| Placed instance being edited | Cheolsu placed in the alley scene | Trying to move only this placement and changing every use |
| Instance created while running | Cheolsu in test run R | Saving temporary health and position as the original scene setting |

A fitting plan is for each to have its own identifier and to be linked through relations whose meaning is explained and through outside mappings. We do not assume an engine node or Actor is always one-to-one with an AIC node. One asset can spread into several objects or be copied at run time.

A relation expresses a relationship but is not an automatic command. Being linked by "uses" does not mean everything is replaced with a new version, and being linked by "verifies" does not mean a pass. Real work also needs supported operations, input conditions, versions and observations. The plugin explains this meaning, and relation names are not limited to a global fixed list.

## 7. When storing state and history

A project saved in the editor, an editing state not yet saved, and the running game state are told apart. AIC's revision and the outside project version are also separate. Having read the end of history alone does not mean the latest state of the engine was checked.

| Record | Examples of information to keep |
| --- | --- |
| Work intent and concepts | Related targets, conditions, current content and change history |
| Engine project basis | Project identifier, engine and link tool versions, versions or hashes of scenes, code and settings, needed original locations |
| Assets | References and digests of original and derived files, adopted version, import settings, dependent assets, source and terms of use |
| Outside application | Request and base version, target mapping, success, failure and unknown ranges, observation reports |
| Play testing | Run identifier, project and asset versions tested, start conditions, input and seed (if any), observation time, screens, videos and logs, expected and actual results |

Not every frame is piled into the concept history. Test originals are kept as separate materials, and observations of picked moments or ranges are linked to concepts, problems and the evidence for fixes. Physics or network runs are sometimes not fully reproducible, so stored input alone does not guarantee the same result.

The boundary we propose first is that the engine's real scenes and asset originals are managed by the production tool, and AIC manages shared concepts and fixed materials, references and observations. The ownership scope of content brought in to continue from is stated explicitly. A structure where two plugins each claim the same file as the latest original and overwrite it is avoided.

Rolling back AIC state does not automatically restore the engine project or outside generation work. Needed outside corrections are recorded as separate requests, and if the project original and assets are missing, it is not shown as restored from history alone.

## 8. What to be careful about in the current AIC structure

First, **MCP support and AIC protocol support are different.** The engine tools researched each provide their own commands. A vendor link or adapter is needed that provides what AIC requires: meaning descriptions, node and relation mapping, version conditions, and the results of sending, updating and observing. The AI calling an engine MCP directly does not automatically record its meaning and result in AIC history.

Second, working together does not mean several plugins editing each other's data at the same time. The current rule is one editing instance at a time, and switching needs consent and commit. Existing materials and reports of other plugins are read, and switching happens when that content is edited. New runs and observations through outside links also follow the active instance rule of the current protocol.

Third, if things are split too finely, even "fix one guard" means moving between screens many times. We will review first grouping roles that are often edited together, such as scenes and assets, as views of the same plugin, and splitting at points that need independent representations and production tools. The burden of switching is not a reason to secretly bypass the existing consent rules.

Fourth, a change to one target can make other work stale. For example, if the guard model changes, it must be judged again whether existing animations or sight test results are still valid. Candidates for impact are found and shown, but nothing is changed automatically or declared failed just because of a relation. Test results record the versions tested.

## 9. Small experiments to check first

Start with one engine and one short play segment. The first setup centers on the scene and asset views and the engine link, plus one rules or story screen needed to verify working together. Do not make every role in the table into a plugin from the start. The real package boundaries and the choice of engine are matters for a later design.

The example is "a small room where you get the key and open the door, but the alarm sounds if a guard sees you". The following misunderstandings are created on purpose.

| Misunderstanding case | Success criterion |
| --- | --- |
| The scene has a door, but the key condition is not implemented | Finds the difference between visual placement and rule implementation |
| The same guard model is placed in two spots and only one is changed | Tells the scope of the asset apart from the placed instance |
| After replacing a character's look, it gets stuck in the door | Checks the differences in look, collision and size with a real run |
| A reduced health state is observed during play | Does not bring the temporary run state into the original settings |
| After a person changes it in the engine, the AI applies an old basis | Finds the outside version difference and does not overwrite the person's change |
| Part of an application fails or an old test finishes late | Links the result to the original request and version and does not mistake it for the latest completion |
| The plan is done but there is no test of the current version | Tells the plan's representation apart from the evidence of completion |
| A new AI takes over the work | Tells apart the intent, scene, adopted assets, applied state and remaining problems |

The control group uses the same AI and the same engine tools but continues only through conversation and project files. With and without AIC, compare the time to find and correct misunderstandings, the number of times the user explains again, edits to the wrong target, the number of screen switches and the burden of interrupted work. Record engine errors separately from information AIC could not express.

## 10. Later decisions

- Direction for rawdev to decide: the first genre, engine and play segment, the roles of the engine screen and the AIC screen shown to people, and how much plugin switching to accept in the first implementation.
- Details for the AIs to review: links among targets, assets, placements and run instances, meaning descriptions and reading scope, outside versions and application results, test evidence, and the package boundary of the scene and asset views.

The current conclusion is that **a structure of several plugins that centers on scene composition and asset management in game tools and links rules, production materials and play verification is a sound starting point**. The common basis follows [999](../history/999_decisions.md), [common protocol draft](common-protocol-draft.md), [032 outside links](../history/032_common_protocol_detail_design.md) and [033 sharing results](../history/033_shared_artifacts_detail_design.md).
