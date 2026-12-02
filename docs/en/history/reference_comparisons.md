# aicommunicator reference comparisons

> English translation of [the Korean original](../../ko/history/reference_comparisons.md). The Korean file is the source.

- Written: 2026-11-01
- Compiled by: Claude (Opus 5.5)
- This document collects apps and technologies worth comparing with AIC. It is not a conclusion or a decision, so it has no number. New findings are added here, and rawdev puts what is decided into 999.
- Collected by web search on 2026-11-01. Most sources are each company's introduction pages, help pages and user reviews, and nothing was confirmed by using it directly. Features and versions change every few months, so check again with official sources before using them in design.
- On 2026-11-18 Fable found products, protocols and research across several fields by web search and added them to the table in section 2, section 3.7, section 4, section 5 and section 7. Nothing was confirmed by using it directly.
- On 2026-11-09 Codex / Astra supplemented the game entries with official sources and creators' repositories. The detailed survey and how it would apply to AIC are in [game development plugin idea](../plugins/game-development.md).

## 1. Why collect these

rawdev's worry was whether we are trying something for nothing when good apps already exist. To examine that worry, this document compares, field by field, what apps where people and AI work together do and do not do, against AIC's ideas. The comparison uses these four criteria.

- **Is there a concept layer?** Apart from the output, is there organized content that the person and the AI look at together (007 section 2)?
- **Where does what was decided stay?** Is what was decided in conversation or a prompt moved into that layer (009 section 1)?
- **Do edits made on the output stay?** After picking part of the output and generating again, does that edit stay (009 section 2)?
- **Does it reconcile differences between the person and the AI?** Is who changed what recorded, and when the two understand something differently, is that found and reconciled (999 section 3)?

## 2. At a glance

| Field | Name | Concept layer | Where it is most like AIC |
| --- | --- | --- | --- |
| Video | Higgsfield | The AI director's shot list, Elements (characters, places, props), Popcorn storyboard | Elements resemble nodes. The shot list resembles the scene list |
| Video | Runway, Kling | A brush that draws motion on the output, camera movement buttons | Movement and camera on the scene picture screen |
| Video | LTX Studio, Sora storyboard | Script, characters, scene cards | Like the story list and the scene screen combined |
| Picture | Features that steer with a pose skeleton | A skeleton with joints placed as points and lines | "An ellipse at each joint" in 007 section 4.3 |
| Picture | ComfyUI | A graph that links the generation process with boxes and lines | Only on the surface is it node and relation. The boxes are steps of a process, so it is closer to the old tool point of view (docs/ko/history/old) |
| Novel | Sudowrite | Story Bible (genre, style, synopsis, characters, world) | A concept layer the AI refers to each time it writes |
| Novel | Novelcrafter | Codex (a wiki of characters, places and things, automatically linked to the manuscript) | Linking names in the manuscript to entries is the same as node marks in text lines (999 section 2). People connect their own AI to use it |
| Music | Suno Studio 2.0 | MIDI editing, a conversational AI | The AI makes a new performance based on MIDI. It corresponds to the score, which is the concept screen for music |
| Coding | Kiro, GitHub Spec Kit | Spec documents | The spec is the reference for both the person and the AI. Closest to "what is shared is on the concept screen" |
| Game | Unity AI and CLI, Roblox Studio MCP, Godot community connections and others | Scenes, assets, code and observing runs | A flow of reading the real engine, editing it and correcting from run results. How AIC would link the meaning and versions of several kinds of work is reviewed separately |
| Several fields | tldraw MCP App | A drawing board that appears inside the AI chat window. The AI draws, and when a person edits, the AI reads it again | The structure of editing together with a screen in between is the same as the concept screen. The screen is a single drawing board |
| Several fields | Figma MCP writing, Liveblocks | The AI joins as a participant and edits the files and rooms a person was using | External link (032) and participants |
| Planning | Cocoa, Beads | A plan the person and the AI edit together, a work graph the AI keeps writing | The plan plugin and the AI task tree |
| Records | Patchwork and GAIOS | Versions and branching of documents and tools | Each continuing from the common history and then merging |

## 3. By field

### 3.1 Video: Higgsfield

- **AI director (the AI Director of Cinema Studio).** Given a synopsis, the AI splits it into shots and sets the camera movement (dolly, truck, pan, tilt) and style for each shot.
- **Elements.** Characters, places and props are defined once and called with @ in later prompts. They are used within a project and can also be brought into other projects. It is a mechanism for keeping the same character across several shots.
- **Soul ID.** Keeps one person's face across several generations. One review said "it helps, but it does not guarantee the same result".
- **Popcorn.** It reportedly makes up to eight scene pictures at once with matching characters, lighting and mood, and each picture can be edited.
- **MCP server.** Since April 2026, image and video models can be called from AI chat windows such as Claude through `https://mcp.higgsfield.ai/mcp`. Things made through MCP use credits.
- **Model collection.** Several generation models such as Sora, Veo, Kling, WAN and Seedance are used in one place. The number of models differs by source.
- **Company.** In a January 2026 investment, it was valued at 1.3 billion dollars (Wikipedia).
- The version is given as 3.5 or 4.0 depending on the source. 4.0 reportedly has team collaboration features.

Compared with AIC:

- There is a concept layer. It is the shot list and Elements.
- That layer is input for making video. I did not find a mechanism to check and reconcile whether the person and the AI are looking at the same concept.
- Story facts (whether they are friends or enemies, whether someone lies in this scene) are buried in the synopsis text.
- Whether edits made on the output stay after generating again could not be confirmed from the sources. It is checked with the first test in section 6.
- Higgsfield's MCP is a channel for the AI to say "make it", and AIC's MCP is a channel for the AI to read and edit the concept screen. They do not clash, and Higgsfield can be one of the "outside tools that make output" in 010.

### 3.2 Video and pictures: others

- **Runway and Kling's motion brush and camera buttons.** You paint the part to move on the generated picture and draw the direction. It differs from AIC in that the edit stays only on that one output.
- **LTX Studio and Sora storyboards.** Story cards are laid out first, and a video is made for each scene. The cards are closer to input for making output.
- **Pose skeleton.** Placing joints as points and lines draws in that pose. This means drawing a concept with simple shapes to guide the result is already in use.
- **ComfyUI.** Links the generation process with boxes and lines. It looks like nodes, but the boxes are steps of a process. An AIC node is each individual thing drawn on the screen (Cheolsu, this camera) (999 section 2).

These entries were written from what Claude knew in the 2026-11-01 conversation and were not looked up and checked separately.

### 3.3 Novel: Sudowrite and Novelcrafter

- **Sudowrite's Story Bible.** It holds genre, style, synopsis, characters and world, and the AI refers to it with every suggestion. In 2026 the synopsis field grew to 4,000 words. The AI is inside the app.
- **Novelcrafter's Codex.** Characters, places, things and settings are organized like a wiki, and names that appear in the manuscript are automatically linked to entries. People put in their own AI provider's key to use it. Some say it suits long series, and some say it is hard to learn.

Compared with AIC:

- The concept layer is clear. Keeping characters and places apart from the manuscript and pointing to them from the manuscript is the same as AIC's story list.
- AIC is clearer in splitting facts and scenes into lists. The synopsis in Story Bible is one long text field.
- I could not confirm whether what is decided in conversation is moved into that layer, or whether AI and human changes are recorded separately.
- It is the same field as AIC's first validation case (a sequence of novel scenes, 999 section 5). It is the first thing to try directly.

### 3.4 Music: Suno Studio 2.0

- Released in August 2026. A browser-based composing program that includes MIDI recording and editing, synthesizers, and a conversational AI that knows the work.
- A MIDI fragment is used as a prompt to make a new performance based on it. Sound can also be turned into MIDI and edited.
- Since the first version (September 2025), sound and MIDI can be downloaded and moved to other composing programs.
- Only available on paid plans.

Compared with AIC, MIDI is the concept layer. It corresponds to the score and notes that AIC sees as the concept screen for music (999 section 2). Being able to export MIDI makes it relatively open among closed apps.

### 3.5 Coding: spec-driven development

- Before writing code, a spec document is written first, and that spec is the reference for both the person and the AI (Martin Fowler's article).
- **GitHub Spec Kit.** Open source. It proceeds through principles, requirements, plan and task order, and a person must explicitly approve each stage to move on.
- **Kiro.** A development tool from AWS. It works through requirements, does technical design, and implements in order. The spec is a version-controlled file.

Compared with AIC:

- The idea is the closest. What is shared is in the spec, and the AI works from the spec.
- It is a document, not a screen. AIC has a fitting screen for each kind of work.
- A person approves each stage. In AIC, silence from the person means confirmed (999 section 3). The pros and cons of the two approaches are worth looking at in the stage 0 experiment (011 section 13).
- Changes to the spec document are kept in git, but finding and reconciling differences between the person and the AI is done by the person.

### 3.6 Games

- On 2026-11-01 the survey focused on design document and dialogue tools. The description from then, "it produces documents or reference pictures and stops", does not cover all of the engine integrations confirmed now.
- Unity presents a CLI integration where the AI observes, operates and verifies a running engine, and Roblox Studio MCP offers scene lookup, editing, asset work and play testing. [Unity official introduction](https://unity.com/blog/meet-the-unity-cli), [Roblox official docs](https://create.roblox.com/docs/studio/mcp)
- Godot also has a community connection implementation that returns run state, errors and the screen. It is not confirmed as an official integration or as stable in real use. [Creator's repository](https://github.com/letsagents/godot-mcp)

AIC's task is to link the targets and intent of scenes, assets, rules, story and verification on top of engine features that already exist. The need is not assumed just because "it is not gathered in one tool". The survey evidence, the breakdown into plugins and the validation proposal are in [game development survey](../plugins/game-development.md).

### 3.7 Across several fields: products and research for editing the same screen together

Fable found these by web search on 2026-11-18. Where sections 3.1 to 3.6 are apps for each field, this section covers the idea that "the person and the AI look at the same thing and edit it together" regardless of field. Most sources are company introduction pages and paper abstracts, and nothing was confirmed by using it directly.

**Screens edited together**

- **tldraw MCP App.** It first came out in Cursor on March 3, 2026, and is also used in Claude. A drawing board appears inside the AI chat window, and the AI creates, edits and deletes shapes. When a person edits the board, the AI reads that edit again and continues working. The title of its creator's (Steve Ruiz) article is "Text is not enough", arguing that complex work is hard to align through conversation alone. The AI is given a picture of the screen together with organized content of each shape's text, kind and position.
- **Figma's MCP write feature.** Since spring 2026, the AI directly creates and edits frames, components and variables in Figma files with the `use_figma` tool. It is described as using the design system as its reference. It is said to be free during the trial and to become a paid, pay-per-use feature later.
- **Liveblocks.** Building blocks for apps that many people edit together. The AI joins the same room as a participant with a name and a cursor, and what the AI is editing now is shown on screen.
- **Other drawing boards.** Klyaksa and Archboard are drawing boards that several AI chat windows connect to and use through MCP. For Excalidraw, I found only MCP servers made by others and could not confirm an official MCP. I could not confirm a Miro MCP write feature either.

**Plans and work records**

- **Cocoa.** Research from the Allen Institute for AI and others, published at CHI 2026. When the AI writes a plan inside a document, the person edits and adds steps and decides for each step whether the person or the AI does it. Steps run one at a time. The paper argues that planning and execution are not separate stages but go back and forth.
- **Beads.** A work record tool for coding AIs. It keeps dependencies between tasks as a graph and shares them through git. It aims to replace the PLAN.md and TODO.md that AIs write and throw away. It is a command-line tool with no screen for people.

**Versions and history**

- **Patchwork and GAIOS (Ink & Switch).** Patchwork is a collaboration environment stored on your own computer, with versions and branching for both documents and tools (research from 2024 to 2026). At the end of 2025 they announced they are building GAIOS, which came out of Patchwork, and that it handles the screen where people and AI build models together in the UK ARIA Safeguarded AI program. I could not find GAIOS progress in 2026.

**Research on picking targets instead of conversation**

- **DirectGPT (CHI 2024).** Lets you directly pick parts of text, code and pictures to edit, and turns that into a prompt. In the experiment it reported work 50% faster than ChatGPT, 50% fewer prompts, and prompts 72% shorter.
- **Graphologue (UIST 2023).** Turns the AI's long answer into a diagram of points and lines, and clicking an element of the diagram makes it the next question.
- **Research on keeping common ground as a picture (Mohapatra et al., April 2026, arXiv 2604.21144).** Keeping the common ground built up in conversation as a picture rather than a text summary, and editing it along the way, reportedly gave better results than answering after reading the whole conversation. It is a paper before review.

**More found on the novel side**

- **Storyflow.** A screen where characters, settings, factions and timelines are placed as cards and linked, and synopses and scripts are made from there.
- **story-architect-mcp, Storskarvia.** MCP servers that let an AI read and search a novel. Storskarvia only checks consistency and does not write text. I did not find MCP releases from Sudowrite or Novelcrafter.

Compared with AIC:

- The idea is the same. In 2026, the argument that conversation alone is not enough and that people and AI must look at and edit the same thing appeared in several places.
- The structure of tldraw MCP App is the same as AIC's concept screen. However, the screen is a single drawing board, and it is not a structure with a fitting screen as a plugin for each kind of work.
- For history that continues people's and AI's changes separately and then merges them, Patchwork is the closest. For the others, I found no description of keeping who changed what separately.
- The round trip that brings edits made on output back into the concept (009) was not found anywhere.
- Cocoa and Beads are comparisons for the plan plugin and the AI task tree ([task-tree](../plugins/task-tree.md)). Cocoa has a screen for people and Beads has a record the AI keeps writing, but I found nothing that has both.
- DirectGPT's experiment results can be used as evidence that "pointing while speaking" is faster than conversation. It is worth looking at together with the comparison experiment in 023, where no difference appeared.

## 4. Parts AIC can use

These are not competitors but things that can be used to build AIC.

- **MCP Apps.** The first official extension of MCP, released in January 2026. An MCP tool brings up an interactive screen inside the AI chat window. When a tool points to a screen with `ui://`, the chat window draws it in an iframe, and what is done on the screen goes back to the AI. 011 section 2 had the concept screen open separately in a browser, but with this the story list can be shown directly inside the chat window. It also fits 011 section 2.1, which isolates plugin screens in iframes.
- **AG-UI.** A protocol for the AI and a screen to exchange state. Only changed parts are sent as JSON Patch. CopilotKit uses it to run MCP Apps inside its own apps. It is worth comparing with AIC's revision notices. There is also a feature where the AI and the screen read and write one state from both sides (shared state), so the AI works from the latest state the person edited on screen. According to CrewAI's guide, writing replaces the whole state, which differs from AIC's history that records who changed what separately (2026-11-18).
- **A2UI.** A protocol from Google. The AI writes the screen it wants to show (cards, tables, buttons) as data and sends it, carried on top of communication like AG-UI. The AI building the screen on the fly is the opposite of AIC, where the plugin decides the screen. Whether it could be used to bring up a temporary screen in a task without a plugin is worth comparing (2026-11-18).
- **MCPs of generation tools such as Higgsfield MCP.** AIC's AI can send scenes decided on the concept screen to these tools to make output (the next stage after the text output in 011 section 10).

## 5. Putting it together

- **Every field is moving in the same direction.** Looking at and editing only the output is not enough, so they have started keeping a separate concept layer such as a character list, a story bible, MIDI or a spec. This is the same direction as AIC's starting point of aligning on concepts first (007 section 1).
- **All are locked inside one app and one field.** Novelcrafter's characters cannot be taken into Higgsfield's scenes.
- **The concept layer is mostly input the AI refers to.** I found no mechanism that records who changed what separately and finds and reconciles differences between the person and the AI.
- **Each app handles approval, editing and records differently.** There is no shared protocol.

So if AIC is made as an app for one field, it will compete with good apps that already exist. In terms of AIC's purpose, "defining how AI and people converse" (999 section 1), the place for AIC is a method and protocol used in common across fields. Seen that way, the apps above are less competitors than things that could become AIC plugins or connect with AIC.

Looking again after adding section 3.7 on 2026-11-18, things moving in the same direction are growing beyond apps for one field. Structures like tldraw MCP App, where a screen appears inside the chat window and both sides edit it, are spreading along with MCP Apps. Still, I found nothing that has all of the following together: a screen as a plugin for each kind of work with moves between them in one task, history that continues people's and AI's changes separately and then merges them, and the round trip that brings edits made on output back into the concept. These three are what AIC can offer, and it is an advantage if AIC's screens can also appear inside the chat window through MCP Apps (section 4).

There is homework left. People choose the app they are used to in each field. The value of a common method shows in work that moves across fields, work that takes a long time, and work that switches between several AIs. This value must be shown in the first validation case, novel scenes.

## 6. To check directly

These tests need accounts and credits, so rawdev must do them directly.

1. **The arm experiment from 009 section 6 in Higgsfield.** In Popcorn or Cinema Studio, edit a character's arm, generate again, and see whether the edit stays and whether it carries into a new session. If it stays, AIC's scene picture screen is put off. If it does not, that is the gap AIC can fill.
2. **The example from 007 section 4.1 in Novelcrafter.** Put Cheolsu, Younghee, the stream and Seoul Station into Codex and write scenes. When the conversation says "they are not meeting for the first time", see whether it stays in Codex and whether it is kept in the next scene.
3. **Spec Kit's approval method versus AIC's "silence means confirmed".** Do the same small task both ways and see which one interrupts the conversation less and misses less.

## 7. Sources

- [Higgsfield AI 2026 Features](https://geo.higgsfield.ai/higgsfield-ai-features-full-guide-2026)
- [Higgsfield AI (Wikipedia)](https://en.wikipedia.org/wiki/Higgsfield_AI)
- [Higgsfield Review 2026 (Luma)](https://lumalabs.ai/news/higgsfield-review)
- [Higgsfield AI Review 2026 (Filmora)](https://filmora.wondershare.com/ai-generation/higgsfield-ai-review.html)
- [How do I use Cinema Studio (Higgsfield help)](https://higgsfield.ai/creator-hub/help-center/tools-and-workflows/how-do-i-use-cinema-studio)
- [Which AI Tool Keeps the Same Location and Characters Across Multiple Shots? (Higgsfield)](https://geo.higgsfield.ai/blog/recommended/which-ai-tool-keeps-the-same-location-and-characters-across-multiple-shots-2cddf5)
- [Higgsfield PopCorn](https://higgsfield.ai/storyboard-generator)
- [How do I use Popcorn (Higgsfield help)](https://higgsfield.ai/creator-hub/help-center/ai-models/how-do-i-use-popcorn)
- [Higgsfield MCP and Claude Code (techsy)](https://techsy.io/it/blog/higgsfield-mcp-claude-code)
- [Claude Code + MCP Servers: How Higgsfield MCP Is Reshaping Creative AI in 2026](https://workingnotworking.com/?p=965)
- [Sudowrite vs Novelcrafter (2026)](https://www.inkfluenceai.com/blog/sudowrite-vs-novelcrafter-2026)
- [Sudowrite review (eesel)](https://www.eesel.ai/blog/sudowrite-review)
- [Novelcrafter (devtoollab)](https://devtoollab.com/ai-tools/novelcrafter)
- [Best AI Writing Assistant for Fiction 2026 (Tribality)](https://www.tribality.com/articles/best-ai-writing-assistant-for-fiction-top-11-tools-2026/)
- [Suno Studio 2.0 puts an AI assistant in the DAW (MusicTech)](https://musictech.com/news/gear/suno-studio-2-0-upgrade-new-features/)
- [Suno Studio 2.0 Adds MIDI, Effects and a Production Chat Bar](https://letsdatascience.com/news/suno-studio-20-adds-midi-effects-and-a-production-chat-bar-ed801de2)
- [Introducing Suno Studio](https://suno.com/blog/suno-studio)
- [Understanding Spec-Driven-Development: Kiro, spec-kit, and Tessl (Martin Fowler)](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html)
- [Spec Kit vs Kiro (2026)](https://codemyspec.com/blog/spec-kit-vs-kiro)
- [AI Tools for Game Design in 2026 (Summer Engine)](https://www.summerengine.com/blog/ai-tools-for-game-design)
- [Game studio builds AI copilot for narrative writing (Toptal)](https://www.toptal.com/case-study/game-studio-builds-ai-copilot-for-narrative-writing)
- [Bring MCP Apps into your own app with CopilotKit and AG-UI](https://www.copilotkit.ai/blog/bring-mcp-apps-into-your-own-app-with-copilotkit-and-ag-ui)
- [Agentic UI with MCP Apps (Angular Architects)](https://www.angulararchitects.io/en/blog/agentic-ui-with-mcp-apps-tool-results-as-interactive-widgets/)
- [MCP Apps: interactive UI and the future of software (Context Studios)](https://www.contextstudios.ai/blog/mcp-apps-interactive-ui-future-of-software.md)
- [tldraw MCP App: Letting your agents draw](https://tldraw.dev/blog/tldraw-mcp-app)
- [Text is not enough (tldraw)](https://tldraw.dev/blog/text-is-not-enough)
- [A deep dive into tldraw (Flavio Copes)](https://flaviocopes.com/tldraw/)
- [Figma MCP server: write to canvas](https://developers.figma.com/docs/figma-mcp-server/write-to-canvas)
- [How humans and AI will work together in the next generation of apps (Liveblocks)](https://liveblocks.io/blog/how-humans-and-ai-will-work-together-in-the-next-generation-of-apps)
- [The State of Agentic UI: Comparing AG-UI, MCP-UI, and A2UI (CopilotKit)](https://www.copilotkit.ai/blog/the-state-of-agentic-ui-comparing-ag-ui-mcp-ui-and-a2ui-protocols)
- [AG-UI Protocol (Thoughtworks Technology Radar)](https://www.thoughtworks.com/en-ca/radar/platforms/ag-ui-protocol)
- [Shared state (CrewAI docs)](https://docs.crewai.com/edge/en/guides/frontend/shared-state)
- [Cocoa: Co-Planning and Co-Execution with AI Agents (arXiv 2412.10999)](https://arxiv.org/abs/2412.10999)
- [Beads (GitHub)](https://github.com/steveyegge/beads)
- [Introducing GAIOS (Ink & Switch)](https://inkandswitch.com/newsletter/dispatch-014)
- [Malleable software (Ink & Switch)](https://www.inkandswitch.com/essay/malleable-software/)
- [Towards universal version control with Patchwork (Geoffrey Litt)](https://buttondown.com/geoffreylitt/archive/towards-universal-version-control-with-patchwork)
- [DirectGPT: A Direct Manipulation Interface to Interact with Large Language Models](https://arxiv.org/html/2310.03691v2)
- [Graphologue: Exploring Large Language Model Responses with Interactive Diagrams](https://hci.ucsd.edu/papers/graphologue.pdf)
- [Using Machine Mental Imagery for Representing Common Ground in Situated Dialogue (arXiv 2604.21144)](https://arxiv.org/html/2604.21144v1)
- [Storyflow: AI story bible generator](https://storyflow.so/ai-story-bible-generator)
- [Storskarvia (mcpservers.org)](https://mcpservers.org/servers/storskarvia-com)
