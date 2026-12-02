# aicommunicator discussion summary: representing the engine, interfaces and use cases

> English translation of [the Korean original](../../ko/history/004_engine_interfaces_and_use_cases.md). The Korean file is the source.

- Written: 2026-10-29
- Discussion: rawdev, Codex
- Organized by: Codex
- Previous document: [003 sharing, change, representation and purpose apps](003_shared_state_and_purpose_apps.md)
- Stage: organizing concepts and usage flows. Below, the user's ideas and Codex's proposals are kept apart. The execution method and detailed contracts are not settled.

## 1. The process of change is also shared as nodes and relations

After 003 was written, the user judged that the process of change itself must also appear as nodes and relations. In addition to the shared content, the process by which that content changes also becomes something the person and the AI point at together.

For example, "moved scene A after scene B" can be represented as one node and connected to the moved object, the reference scene, and the before and after states. The person and the AI can point at that change and say "why did we move it?", "let's revert only this one", or "this is where we understood it differently". This is an explanatory example and does not fix required storage items.

Instead of adding change or action as a separate required kind, it is represented with the existing nodes and relations. The direction of 003, which allows cycles by default, continues.

The user's phrase "in the end AIC represents itself with AIC" was summarized as meaning that the sharing process of AIC itself can be seen, pointed at and corrected inside AIC. The focus is on meaningful changes to handle together, and it does not require an endless expansion of recording the act of recording.

## 2. The engine that drives the interface is also represented with the same structure

The user stated explicitly that not only content and change, but also the interfacing engine discussed earlier, is represented as node and relation structure.

So connections and behavior rules like the following also become things to share.

- Connect the object the user pointed at with the speech that follows.
- Pass the bundled request to the AI.
- Represent on the screen the objects the AI understood and the changes it proposed.
- Represent things as an image, a scene listing, a fact table and so on, according to the purpose of the work.

The user and the AI can look at the structure of the engine together and discuss changes such as "keep the selection until the next utterance" or "show this case as a table". These sentences are examples to explain the possibility, not a settled list of commands or behaviors.

From this view, a template can hold not only the screen layout but also the way input is interpreted, the flow of exchange with the AI, and the way results are represented. Examples likewise become concrete cases that show that structure.

Representing a structure and actually running it are kept apart. An execution base that reads nodes and relations and connects them to screens and behavior is needed. Which expressions are read as executable, which functions they connect to, and how to apply structure changes made during execution are later design items. It was not decided that any node or descriptive sentence automatically becomes an executable command.

## 3. The interface that connects clicks with chat or voice

### 3.1 The user's idea

The user proposed the following two methods.

1. A script on the AI side polls a queue, and the app puts the user's clicks and chat into the queue.
2. Turn on the microphone and click the screen while talking. The polling script picks up the clicks on the screen, and the AI interprets them together with the voice conversation.

The core is using two inputs together: pointing at an object with a click and expressing intent in speech or text.

### 3.2 Codex proposal: bundle them into one request

Example:

> Clicking scene A while saying "this one", then clicking scene B while saying "move it after this one."

The proposal is to connect the click order, the pointed objects, the utterance and the state at that time, and deliver them as one request. A part of an image not yet identified as a node can be delivered as a position or selected region and interpreted later.

The app records a click immediately and shows a selection mark. Rather than calling the model on every click, we consider handling clicks bundled with the related chat or utterance. Clicks that are just looking around need to be told apart from work requests.

If voice and clicks are received in the same app, it is easy to bundle them on the same timeline. Even if the speech recognition result comes late, it must be linked to the object at the time of the utterance, not the latest selection when the result arrives. If voice is received in the AI app and clicks in AIC, a separate channel is needed to link the two inputs.

The AI's response is also returned as screen marks, in addition to voice or text. For example, if it highlights the moved object and the destination, or shows the result of the change, the user can point at another position and correct it by saying "here". It was not decided to require a separate approval button at every step.

### 3.3 Proposed execution flow and remaining questions

The proposed basic flow is as follows.

```text
click + chat/voice
-> the app links the object, the words and the state at that time
-> a script waiting on the queue receives it
-> the AI interprets
-> the interpretation and change are represented on the screen
-> the user points and continues correcting
```

The phrase "the AI waits" needs to be made concrete by separating the waiting script from the model call. The proposed setup calls the model when there is input and lets the script wait when there is none. Long polling is a candidate for the initial delivery method, and its adoption is not settled.

We consider keeping the processing position and request identification so that a request is not missed and the same change is not applied twice when the connection drops. If an external AI app is used, we must also check whether a new AI run can start after a change arrives. Change notification and the actual model run are separate responsibilities.

The scope of bundling clicks and utterances, how to decide that an utterance has ended, how to point at several objects in order, and how to ask back about an ambiguous object are not decided yet.

## 4. The starting conversation sets the shape of the joint work

The user judged the starting conversation to be important. The question is not a simple greeting or a prompt format, but how to start the representation of the joint work: whether to start by showing one image, or to continue with a fact table as in the novel Contents, and so on.

The user compared providing templates with having enough examples and letting the AI make a suitable shape. Codex proposed using examples as starting points while the person and the AI change the representation as they work.

| The user's starting intent | Example of the first representation |
|---|---|
| Let's talk while looking at this picture | Mark the objects and interpretations on the image |
| Let's sort out what happened | A table that adds and connects facts |
| Let's look at the story flow together | The scene listing and the content of the selected scene |
| I don't know how to organize it yet | Put the material down and the AI proposes a small first representation |

The starting shape does not fix later representations. Even with the same material, depending on the purpose of the work, a table can be opened next to the image, or a fact table can be seen again as a scene listing. When the representation changes, the identity of the objects already shared must be kept.

For example, when someone says "I want to organize my novel", the AI may first show the scene order, and when the user says "what matters is who knows what", it can represent it again as a fact table by character. This does not mean a scene listing is always best for any novel work. The first validation case in 003 is kept, but other starts suited to the purpose of the work stay open.

Examples can show the user possible starting forms, and show the AI the link between purpose and representation. Codex's proposal is that examples representing the same material for different purposes are also useful.

This starting structure is itself part of the engine represented with nodes and relations in section 2.

## 5. Use cases given by the user

The user named the following seven areas. The shared objects and changes below are examples Codex added to make the idea concrete. They are not a classification that fixes node kinds or relation names.

| Use case | What can be pointed at together | Examples of changes handled together |
|---|---|---|
| 1. Novel | Scenes, characters, facts and relations | Scene order, what a character knows, content edits |
| 2. Drawing images | Objects, regions and shapes in the image | Position, size, color and composition |
| 3. Drawing cartoons | Panels, characters, speech balloons and actions | Panel order, dialogue, pose and gaze |
| 4. 3D modeling | Objects, parts, space and materials | Form, placement, rotation and size |
| 5. Sheet music | Notes, measures, voices and performance marks | Pitch, rhythm, dynamics and progression |
| 6. Video rendering: image + cartoon + 3D | Cuts, camera, motion and time | Cut transitions, viewpoint, movement and timing |
| 7. Game: 3D modeling + image + novel | Characters, space, story and actions | Scene composition, movement paths, rules and reactions |

As in the user's combined examples, each area is not only a standalone use. Several kinds of material and work flows can be connected in one piece of work.

## 6. Use cases added by Codex and proposals to widen the scope

The following four areas are Codex's additions. They are kept apart from the user's list and are not settled as priority implementation targets.

| Added case | What can be pointed at together | Examples of changes handled together |
|---|---|---|
| 8. Building web and app UI | Screens, buttons, input fields and screen links | Layout, state, screen transitions depending on input |
| 9. Spatial design | Objects and spaces in architecture, interiors and stages | Position, size, circulation and visible range |
| 10. Tables and data analysis | Table items, calculations and chart ranges | Grouping, basis of comparison, calculation and interpretation |
| 11. Building work flows and tools | Input, processing, results and link conditions | Processing order, conditions and how results are represented |

Building work flows and tools includes the case of representing and changing the AIC engine itself.

Codex also proposed widening the scope of two existing items.

- From sheet music to music production: share not only the score but also performance, timbre, tracks and change over time.
- From video rendering to video production: before rendering, also share cut editing, camera, motion, sound and timing.

These are proposals about names and scope, not settled items replacing the original items the user gave.

## 7. The key point when connecting different representations

For example, a character in a novel may continue as a cartoon character, a 3D model and a game character. Then both sides must understand together what is kept as the same object and what is connected as a separate object.

They may be seen as several representations of the same character, or the original and adapted characters may be kept apart and connected with a relation. They are not merged into one node automatically just because their names or looks are similar. This is decided together in the work context.

When organizing use cases, we write "what is pointed at together" and "what changes are handled together" along with the area name. The purpose is to confirm AIC's role of handling objects, interpretations, changes and work rules together even when the screens and materials differ.

## 8. What to make concrete next

- The scope a starting example covers: material and screen, how inputs are linked, how the AI's results are represented.
- How the execution base reads an engine structure represented with nodes and relations.
- The unit that bundles clicks, chat and voice, and how ambiguity is shown on the screen.
- How far change delivery and AI calls are handled by an external AI app or by AIC.
- How little of the flow needs to be implemented in the first novel case to validate sharing and re-sharing.

The first validation case stays the novel scene listing from 003. The list of use cases here organizes the room for expansion, and it is not a plan to implement every area at once.

## 9. Similar products and research: where they overlap with AIC

- Researched on: 2026-10-29
- Research and comparison: Codex
- Basis: the official product guides, official repositories and research papers linked below.

The user saw the Chrome features of Gemini and Claude as similar to AIC. In the official material we confirmed features for talking while looking at the same material together, manipulating objects on the screen, and passing on work flows.

Gemini in Chrome is a feature integrated into Chrome, and Claude in Chrome is a browser extension. The two products are not both called the same kind of extension.

### 9.1 Features confirmed and comparison with AIC

In the table below, "Feature confirmed" is a description based on the source, and "Where it overlaps with AIC" is Codex's comparative interpretation. Products, developer examples and research prototypes are kept apart.

| Case and type | Feature confirmed or research content | Where it overlaps with AIC |
|---|---|---|
| [Gemini in Chrome](https://support.google.com/gemini/answer/16283624?hl=en): product | Talks based on the content of a shared tab. Guides Live voice conversation and multi-step task requests. | Talking and working while looking at the same material |
| [Claude in Chrome](https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome): product | Supports reading web pages, clicking, typing and navigation. In the classic side panel, the user's actions can be recorded and saved as a flow to repeat. Recording is not common to every side panel experience. | Linking screen objects and actions, and passing on a way of working by user demonstration |
| [tldraw Agent](https://tldraw.dev/starter-kits/agent): developer starter kit | Gathers the user's message, selected shapes, a screen image, structured shape data and the action history as context, and the AI edits the canvas. | Sharing and changing structured objects and visual representations together |
| [DrawTalking](https://ktrosenberg.github.io/drawtalking/): research prototype | An approach that builds an interactive world by drawing and talking. | Linking pointing, speaking and the actions of objects |
| [Eye2Eye](https://arxiv.org/abs/2603.12701): AR research prototype | Proposes a framework for aligning the understanding of people and AI through joint attention, correctable memory and feedback. | Checking whether the same thing was understood and correcting interpretations. This does not mean AIC adopts AR hardware. |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI/blob/master/openapi.yaml): production tool | Provides an API that runs a workflow expressed as nodes and links. | Representing the execution flow itself as structured data. We do not conclude that it is the same as AIC's general node/relation meaning. |

These cases are evidence not that something is the same as AIC as a whole, but that each component has prior work. Codex judges that it is hard to claim as new concepts unique to AIC any of: talking while looking at the same screen, combining clicks and voice, nodes and links, or representing changes.

Browser extensions in particular are quite close comparison targets for AIC. The part about looking at and manipulating the screen together should not be treated as a side feature only, but compared through the actual usage flow.

### 9.2 Three questions to validate AIC's difference

The following items are proposed as validation criteria for AIC. They do not mean we confirmed that the products above lack these features, nor that AIC's uniqueness is proven. Lack of description in official documents alone does not decide that a feature is absent.

1. **Can the user directly correct what the AI understood?** Beyond editing the output, check whether interpretations can be corrected, as in "you understood these two as the same character, but they are different people", and whether the corrected understanding carries on into later work.
2. **Do the shared objects and the context of changes carry on when the representation changes?** When a novel character is also handled in a picture and a game, check whether both keep track of whether it is the same object or an adapted one.
3. **Can the way of collaborating itself be changed together?** Check whether the person and the AI can look at and correct the rules of the engine together, such as how clicks and utterances are bundled and when to represent things as a table.

Using nodes and relations does not by itself answer these questions. We must check how representation, delivery and execution connect in real work.

### 9.3 How to compare on the same task

We proposed a comparison that uses the first case of 003, the novel scene listing, as the common task.

- Start with the same novel material and the same first request.
- Point at two scenes and swap their order.
- If the AI linked two objects wrongly, correct that interpretation and see whether it is reflected in later work.
- Change the representation from the scene listing to a fact table by character, and see whether the objects and context carry over.
- See whether the collaboration rules for linking inputs or representing results can also be changed.

What to compare is whether the work can be done, plus how much the user had to explain again, cases where the wrong object was pointed at, whether interpretation corrections are kept, and whether both sides notice changes and the current state.

If the difference on the same task is small, there is much room to use existing tools. If inconvenience shows up repeatedly, that inconvenience can become a concrete problem for AIC to solve. This is a proposal for later validation, and no actual product comparison experiment was run in this discussion.

## 10. Cartoon use case: storyboards based on stick figures

- Added: 2026-10-29
- The user's idea: the AI draws simple figures with HTML, CSS and so on, and both look at and correct them like a storyboard.
- Document term: stick figure. A simple drawing of a person with a circle for the head and lines for the body and limbs. This example is called "stick-figure-based storyboard".

### 10.1 Aligning the direction on a small shared board

Simple figures and backgrounds express the panel composition, the position and pose of figures, gaze, speech balloons and movement. The person points at the drawing and states the intent, and the AI reflects the direction it understood on the screen.

The starting example Codex proposed is three empty panels and two stick figures. This is a starting example, not a template contract that fixes the number of panels or figures.

Examples of a conversation for correcting together:

- Clicking a figure: "This person is looking toward the door."
- Pointing at an arm: "Raise the hand a little more."
- Selecting two panels: "Let's put a surprised panel between these."
- Drawing a movement arrow: "Run over this way."

The goal is to check quickly by eye the composition and actions the AI understood, and when there is a difference, to point at it on the same screen and share again.

### 10.2 Lines on the screen are kept apart from shared objects

The lines and shapes of a stick figure are a means of representing figures, poses and actions on the screen. It was not decided that every line in the drawing must become a separate node, or that screen elements and semantic nodes are fixed one to one.

Even when the same figure appears in several panels, the identity of the figure and the different pose or action in each panel must be handled together. Even when pointing at part of a figure, such as an arm, it must be possible to link which object and representation is meant.

We consider reflecting both the AI's edits to the representation and the user's direct moves in the same shared state. The change of adding a panel or changing the order can itself be represented with the nodes and relations in section 1.

### 10.3 Representation method and later connections

The user proposed drawing with HTML or CSS. Codex added, as a candidate, representing figures and backgrounds with simple SVG inside HTML. The specific rendering technology and editing method are not settled.

The proposed direction is that even after the direction is aligned in the storyboard and developed into finished art, the links between characters, dialogue, panels and actions carry on. Replacing the drawing does not automatically keep these links, so how to link representations with shared objects is handled in later design.

This example adds a concrete usage flow for the cartoon area. It was not decided to replace the existing first validation case, the novel scene listing.
