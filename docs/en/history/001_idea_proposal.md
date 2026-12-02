# aicommunicator idea proposal

> English translation of [the Korean original](../../ko/history/001_idea_proposal.md). The Korean file is the source.

- Written: 2026-10-28
- Proposed by: rawdev
- Organized by: Codex
- Revised: 2026-10-28
- Stage: idea proposal and scope of the first validation
- This revision: `entity` and `action` are defined as shared recognition tags attached to free expressions

## 1. Summary of the proposal

aicommunicator is software in which people and AI work together on images, shapes and tables that the user uploads. Things that people and AI both recognize as objects get the tag `entity`, and things they both recognize as actions get the tag `action`. When the AI's interpretation is shown on the screen, the user can hide or add marks, correct their meaning and extent, and move or rotate entities while stating the intent in speech or text.

The core value is **letting people and AI point at the same objects and actions, and check and correct each other's interpretation on the screen**. We do not define every kind of `entity` and `action` in advance. The specific meaning is worked out together through free expression, conversation, manipulation and the context of the work.

This idea started in the Contents discussion about writing novels, but it is proposed as an independent project that applies to many kinds of work: image review, design discussion, table analysis, review of event flows and so on. It aims to be software usable in a browser and on an ordinary screen, and it does not assume dedicated hardware.

## 2. Starting point and the problem

When visual material is discussed in a chat, the user describes the object again in words, such as "the small square at the top right" or "the third item in the second row". Even when the AI pictures a different object, or reads the same object differently, the difference may only show up after the user reads the answer.

Beyond looking at the material together, the following need to be shared.

1. What object are we talking about right now?
2. How did the AI interpret the extent and meaning of that object?
3. Which expression is being read as an action, and how was its meaning understood?
4. Which part did the user correct, and what do they want to change?
5. After that correction, what is the current state that both the person and the AI take as the basis?

Early in the discussion the interest was in how to represent and transmit things: raster images, vector shapes, JSON deltas and so on. Later the user concluded that the center is recognizing entities and sharing their content, and added the concept of `action` for the actions to be shared. The representation format is treated as a means that supports a shared understanding of objects and actions.

## 3. Direction given by the user

Below is the product direction the user stated directly in this conversation. It is kept separate from the concrete design proposals in later sections.

- The project name is `aicommunicator`.
- The approach is software only.
- We build a server and provide MCP.
- The user uploads images, shapes and tables.
- The server passes the material to the AI, and the AI interprets it and recognizes entities.
- When the AI returns the recognition result to the server, the entities are shown on the screen.
- The user hides entities that are not needed, and shows or adds entities that are needed.
- The user moves and rotates entities, and gives detailed commands in speech or text.
- This is treated as a core concept for general communication between AI and people.
- An object that a person recognizes in common with the AI is an `entity`, and an action recognized in common is an `action`.
- We do not predefine every object or action one by one. We tag them with the concepts `entity` and `action`.
- An `action` can be expressed with text, a change in an entity's image, a connecting line between entities, and so on.
- The meaning of a specific action is worked out together through the work context, conversation and manipulation.

The direction given in the earlier discussion also carries over. Text and pictures must be viewable together, and the user must be able to point at a specific part of a picture and explain it. Pictures do not need to fit a fixed format. We do not force every mark to be registered as a formal entity from the start.

## 4. The center of the product: shared recognition of entity and action

### 4.1 Settled concepts

| Tag | What is recognized in common |
| --- | --- |
| `entity` | An object that people and AI point at and talk about together |
| `action` | An action that people and AI point at and talk about together |

A tag is a shared clue about how to read an expression. For example, the `action` tag is a clue that says "read this as an action". The fact that a tag is attached does not mean the specific meaning has been agreed. People and AI align their interpretation through context.

The core of what the user said is as follows.

> "If you define every action one by one, there is no end. Just as we don't define every entity, we attach a tag to action as one concept called action."

The user then confirmed the summary that tags are attached to free expressions and the meaning is aligned through conversation and manipulation. This is recorded as the settled direction of this revision.

### 4.2 entity: an object pointed at together

In this project an entity is **something that can keep being pointed at as the same object during conversation and manipulation**. All of the following can be entities.

| Material | Entity examples |
| --- | --- |
| Photo | A chair, a person, a window, a region the user marked |
| Free drawing | One line, a group of several strokes, a mark the user gave a meaning to |
| Shape | One shape, a connector line, a group of several shapes |
| Table | A cell, a row, a column, a range, a specific item |
| Event flow diagram | An event, a character, a relation between events, an undecided segment |

An image region the AI finds becomes an entity candidate. When the user names it ("this part is the workbench") or corrects its extent, the conversation continues from that correction. The person can add objects the AI missed.

Below is a proposal for information that could be managed for the implementation. Predefining each kind of object, or a complete description of meaning, is not a condition for registration. The storage format and required fields will be decided separately before implementation.

| Information | Purpose |
| --- | --- |
| Unique ID | Keeps the same object even when its name or position changes. |
| Link to the source | Finds the evidence, such as an image region, a shape ID, or a table row or cell. |
| Name and description | Holds the AI's interpretation and the meaning the user gave. |
| Relations | Holds the relations needed, such as connection, containment, order and cause. |
| Screen state | Manages visibility, position, size, rotation and so on. |
| Source of the interpretation | Separates what the AI proposed from what the person corrected. |

Showing something on the screen does not count as the user agreeing with that interpretation. The proposal is to manage the display state and the meaning the user confirmed separately.

### 4.3 action: an action recognized together

`action` is a concept tag attached to free expressions. It does not assume listing every action name and rule, or creating a separate format for each action.

| Example expression | How it is shared |
| --- | --- |
| Text or a short sentence | Point at the expression as an action and explain its meaning. |
| A change in an entity's image | The change itself is the expression of the action. |
| A connecting line between entities | Mark the line as an action and align its meaning in context. |
| A freely drawn stroke or mark | The user gives it a meaning to express an action. |

This table shows example expressions. It is not a list of supported actions or a closed classification.

For example, the user draws a curve, tags it `action`, and explains "this is the movement of this person crossing over to here". The AI points at that mark and returns its interpretation, and the user aligns the meaning by fixing the shape or the explanation. There is no need to register a "crossing over" action format before this.

An image change, text and a connecting line may express the same meaning, or different meanings depending on the situation. A line is not given a fixed meaning just because it connects two entities. We have also not settled on a design that limits the participants of an `action` to exactly two, or requires fixed start and end fields.

### 4.4 Boundary between the concept and the implementation contract

IDs, coordinates, tags and change formats for storing and passing screen elements can be decided for the implementation. This is kept separate from defining the meaning of every object and action in the world in advance.

A user's drag or an MCP tool call is an operation on the software. It can be linked to an `action` expressed in the material, but we do not automatically declare every operation to be a semantic `action`. How an operation is read as an expression of an action is designed to include the context and the user's explanation.

## 5. Basic flow of use

### 5.1 Uploading material and the first interpretation

The user uploads an image, shape or table into the workspace. When the AI reads the material and proposes objects and action expressions, the server draws marks at those positions: outlines, names, numbers, tags and so on. The marking style is chosen with overlap and the nature of the material in mind, and is not settled yet.

If the shape or table has its own source structure, the proposal is to keep its IDs and data and give them to the AI together with an image where visual interpretation is needed. Converting all structured material to images is not required.

### 5.2 Sorting out the shared objects and actions

The user hides unneeded marks, adds missing objects or action expressions, and fixes wrong tags, descriptions and regions. Merging several marks into one, or splitting one mark, can be considered later.

The proposal is to define hiding as a change of screen display. It is treated as a separate state from deletion, exclusion from the AI's interpretation, or a change of access rights. Whether hidden objects are included in the AI's later judgment must be decided together with experience of use.

### 5.3 Combining manipulation and language

The user selects entities and moves or rotates them while adding explanations such as "make it face the window", "let's show this event earlier" or "group these items together".

The proposed work context passed to the AI is as follows.

- The ID and current content of the selected `entity` or `action` expression.
- The tags, related descriptions and conversation context.
- Changes the user made, such as moving, rotating, lines or image changes.
- The linked speech or text command.
- Related entities and the needed part of the source material.
- The state version the task is based on.

As the initial plan, rather than sending every coordinate to the AI during a drag, the end of the manipulation and the explanation are bundled as one expression of intent. The AI should not settle the meaning too early, before the user finishes explaining.

### 5.4 The AI response and the next task

The AI sends results to the server: revised interpretations, added or changed `entity` and `action` expressions, changes of connection and placement, and so on. The server checks them and reflects them on the screen. The user looks at the result and continues by fixing or reverting it.

How AI proposals are previewed and applied is an item for the initial design. We do not assume a confirmation step for every small manipulation.

## 6. Representative scenarios

### Discussing a room layout while looking at a photo

The user uploads a photo of a room. The AI marks the desk, the chair and the window. The user fixes the name of a wrongly recognized object and adds the missing lamp. The user selects the chair, changes its direction and says "so that the window is straight ahead when I sit". The AI interprets the selection and the manipulation together and returns a layout proposal.

Moving the actual pixels of an object in a photo, and marking a target position and direction on top of the source, have different implementation scopes. At first we test whether target marks alone are enough to share the intent. Actual photo editing is considered as a separate stage.

### Reviewing items while looking at a table

The user uploads a table, selects some rows and explains "these items have the same cause". The AI proposes a group and description based on the selected rows and their content. The user removes some from the group or adds other items.

If the source table exists, row and cell identifiers are kept. If it is an image of a table, we consider how far the recognized cells and text can be made editable.

### Reviewing the event flow of a novel

The user talks with the AI while looking at the event flow. When the user points at a specific connection in the flow diagram and says "the motive for moving on to here is weak", the AI reviews the related events and the manuscript together.

Moving an event must be distinguished by what it changes: the screen layout, the actual order in which events happen, or the order in which they are revealed to the reader. Each meaning is decided by the user's explanation and the work context, and a change of position alone does not settle that a fact of the story changed.

This scenario comes from the user's own experience of writing a novel: "most of the work is looking at the event flow and talking with the AI". The plan is to add the link to the manuscript after the initial common features are validated.

## 7. System roles and the MCP connection

| Part | Responsibility |
| --- | --- |
| User screen | Showing, selecting and correcting the material and the `entity` and `action` expressions, manipulation, speech and text input, checking results |
| aicommunicator server | Material, the current state of tags and expressions, IDs, change history, screen sync, providing MCP |
| AI | Interpreting and proposing object and action expressions, interpreting user intent, producing revisions |
| App or host that connects AI execution | Connects screen events with AI calls and drives the tool call flow |

An initial example of the MCP-based flow follows. Tool names and contracts are not settled.

1. The AI calls a tool that reads the work material.
2. The server returns the image and the needed structure and state information.
3. After interpreting objects and action expressions, the AI calls a tool that registers tags, expressions and descriptions.
4. The server stores the result and updates the user's screen.
5. The user's manipulations and commands become the context of the next AI task.

MCP can deliver image content as a tool result. However, providing tools does not mean that every event on the user's screen automatically starts an AI run. Whether to connect an external AI host, have the app call the AI directly, or support both, is decided separately. Image result handling and the call flow are validated on the host we choose.

The direction is for aicommunicator to have its own service and MCP. Merging screen manipulation and app management into AiAkiv's memory MCP is not assumed.

## 8. Design proposals for sharing state

### Separate the source, the screen display and the meaning

Separate the source coordinates of an image from the zoomed coordinates on the screen. Moving an entity's name label must also be distinguished from changing the source region the entity points to. The user must be able to understand on the screen which of these they manipulated.

Moving and rotating a shape can be applied to the actual shape state. For an object in a photo, whether the result of a manipulation is shown as a guide mark on the source, as a separated object, or as an image edit is decided stage by stage.

### Work from the latest state

The proposal is to give a unique ID to each expression pointed at with `entity` and `action`, and to give the work state a version. We must handle the case where an AI response arrives late, after the user corrected an object, and would overwrite it with the old interpretation. We consider re-reviewing old responses, or presenting them as a proposal compared with the current state.

### Use images and structure together

The first interpretation needs the source image. After that, we consider passing the selected entities, the current state and the changes, and providing the related region or the current screen again when a visual check is needed.

We do not assume that the AI can always restore or remember the pixels of an earlier image from JSON or entity IDs alone. The amount of structure information and the cost of sending images are also checked in real use.

## 9. Relation to AiAkiv

The user saw that the way AiAkiv links entities and memories resembles this idea. aicommunicator is proposed as a service that extends that linking to the objects on the current screen and to direct manipulation.

| Area | Proposed role |
| --- | --- |
| aicommunicator work DB | Source material, tags, expressions and descriptions of `entity` and `action`, selection, layout and display state, change history |
| AiAkiv | Notes and context to be looked up later, memories about related entities |

This division of roles and the integration are implementation proposals, not settled. We do not assume that one screen entity maps one to one to one AiAkiv entity, or that every change on the screen is automatically saved to long-term memory. The rules for linking and saving are decided separately.

When integrating with AiAkiv, the access scope is decided by the signed-in account and server permissions. Hiding something on the screen is not used as a way to change the access scope of memories. The existing ownership and sharing principles of personal memory and team memory are kept.

## 10. Proposed scope of the first validation

The first goal is to check **whether pointing at the same objects and action expressions and correcting interpretations actually reduces the burden of explaining**.

At first, the proposal is to connect the following flow end to end on one work screen.

1. Upload one image.
2. Show the objects and action expressions the AI recognized on the screen.
3. The user hides marks or shows them again, and adds or corrects `entity` and `action` tags and expressions.
4. Select an entity and mark the intent to move or rotate it, or express an `action` with text, lines and so on.
5. Link a text explanation or command to the selection and change to align the meaning.
6. The AI returns a revision, and the user checks, corrects or reverts it on the screen.

Voice input, links to the source structure of shapes and tables, and linking entities across several pieces of material are proposed for the next validation stage. This order is a development proposal, not a decision to reduce the final scope the user set.

The initial validation observes the following. Numeric targets are set after usage experiments.

- Does the number of conversation turns needed to describe an object go down?
- When the AI understood a different object, can the user notice and fix it quickly?
- After the expressions and interpretations of `entity` and `action` are corrected, does the next response keep them?
- Without a predefined list of actions, can the user's expressions be understood and corrected in context?
- Does combining moving and rotating with an explanation make intent easier to convey?
- When there are many marks, do hiding and selecting help the user focus on the work?
- Do waiting time and AI call cost fit the real work flow?

## 11. Not yet decided

- The first form to run: a standalone web app, a screen used together with an external AI, or a combination of the two.
- Who calls the AI, and how far MCP hosts are supported.
- The model, framework, screen library, DB and deployment method.
- The look and density of entity marks, and the rule for choosing what is shown by default.
- The rule for including hidden objects in later AI context.
- How user corrections and AI guesses are shown and kept.
- What moving and rotating mean for each kind of material, and how far the actual result is applied.
- How voice input is passed, and the rule for bundling manipulation and speech.
- The storage contract and MCP tool contract for `entity` and `action` tags, expressions, descriptions and changes.
- The concrete way of pointing at and correcting an `action` expressed with text, lines or image changes.
- How much context is needed to convey an interpretation, and how to confirm when the meaning is ambiguous.
- When to integrate with AiAkiv, and the rule for saving to long-term memory.

## 12. Related concepts and prior work

The related concepts are visual grounding (linking words to objects in an image), joint attention (focusing on the same object) and common ground (understanding built up by checking and correcting together). This proposal's direction is to connect these on a software work screen.

### 12.1 References on shared recognition and transmission

- [Eye2Eye: Seeing Eye to Eye, CHI 2026](https://arxiv.org/html/2603.12701v1): a study that connects joint attention, correctable per-object memory and visual feedback. It was built as an AR prototype. aicommunicator refers to its interaction concepts, but does not adopt the dedicated hardware setup.
- [Set-of-Mark Prompting, 2023](https://arxiv.org/abs/2310.11441): a method that attaches marks such as numbers, masks and boxes to image regions to help the model refer to objects. It is a technical reference for marking entities, and it does not replace a whole product in which people correct meaning and keep a shared state.
- [MCP official tools specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx): a reference for image content and tool call input and output design. What real hosts support is checked separately.

### 12.2 Products and research compared from the entity and action view

Researched on: 2026-10-28. The factual descriptions below are based on the linked official product documents and research papers. The judgment of similarities and differences with aicommunicator is Codex's comparison.

| Case and type | Function or proposal checked | Parts close to aicommunicator | Differences to compare and scope checked |
| --- | --- | --- | --- |
| [DrawTalking, UIST 2024](https://arxiv.org/html/2401.05631v4), research prototype | Gives names and meanings by speech to freely drawn objects, and builds an interactive world by commanding actions between objects. | Free drawing, combining pointing and explanation, linking the meaning of objects and actions. | The implementation focuses on running supported actions to make animations and simulations. It should be compared with this idea, which tries to build shared understanding even with action expressions that are not executed. |
| [Semantic Ink, University of Waterloo, 2026](https://uwspace.uwaterloo.ca/items/fd29407c-3b0e-48be-b5db-8360c4f4d81c), research system based on a thesis | Interprets free annotations on a canvas to make adjustable UI, and extracts the edited results into reusable tools. | The AI interprets the user's visual expression, and the user adjusts the result to make the intent concrete. | It centers on graphic editing, and the study uses a classification of intents and adjustable items. Its internal classification and user experience should be compared with this idea, which does not predefine every object and action. |
| [Action Genome, CVPR 2020](https://arxiv.org/abs/1912.06992), representation and dataset research | Represents changes in objects and the relations between them during an action as a spatio-temporal scene graph. | A representation view that treats an action as something that happens between several objects, and as change. | It is not a communication product where people tag freely and correct meaning with the AI. We do not read it as research that validated a naming rule calling both act and reaction an action tag. |
| [Microsoft Ink Canvas](https://support.microsoft.com/en-us/surface/introducing-microsoft-ink-canvas), product | Provides annotation on images, free handwriting and sketching, and passing a selected region to Copilot as context. | The user works with the AI while pointing at a specific part of visual material. | In the official description we checked, the whole flow of showing interpretations with entity and action tags and keeping a shared state was not confirmed. This does not prove the feature is absent. |

The DrawTalking [project page](https://ktrosenberg.github.io/drawtalking/) also shows action examples and a prototype demo. The Semantic Ink paper is public in the repository above, and it was not confirmed as a generally released product.

### 12.3 What this idea needs to validate

From the comparison, we judge DrawTalking to be an especially close reference for the interaction style, and Semantic Ink for having the AI interpret and adjust free marks. Action Genome can be referenced for its view of expressing relations and changes between objects as actions.

aicommunicator takes the following combination as the target of validation.

- Attach the shared recognition tags `entity` and `action` to free material and expressions.
- Do not require completing a list of specific actions or registering the meaning of each kind.
- Point at and correct together actions expressed by text, connecting lines and image changes.
- Use an action for explanation and sharing intent even if it is not completed as an executable command.
- Show the AI's interpretation on the screen, and keep the user's corrections as the context of the next task.
- Check that this flow works across many kinds of material and work, including images, shapes and tables.

This combination is the validation point of the current proposal, not a claim that novelty or exclusive differentiation has been proven. In this search we did not find a product identical to the whole flow. Because the search scope and public material are limited, we do not conclude that no identical product exists.

This document is an idea proposal based on the user's idea. Differentiation from prior work, general productivity effects and the feasible implementation scope will be validated through prototypes and the user's work.

## 13. Topics for further discussion with Claude

### Settled direction to carry over

- It is an independent project approached with software only.
- Objects are handled with the shared recognition tag `entity`, and actions with `action`.
- We do not require predefining or registering every kind of object and action.
- Expressions stay open: text, image changes, lines, free drawings and so on.
- People and AI point at and correct tagged expressions together to align their specific meaning.
- The user hides, adds and corrects the AI's recognition results, and combines manipulation with speech and text.

### Open design questions

1. What is the simplest screen for attaching tags to free expressions and showing the AI's interpretation?
2. How can the user naturally select and correct an action expressed with text, connecting lines or image changes?
3. Which context from the conversation and manipulation must be passed so that both sides keep the same meaning?
4. What interaction lets the user fix a wrong interpretation by the AI without a long explanation?
5. Which single case do we use first to validate that shared recognition of objects and actions reduces the burden of explaining?
6. When an image change itself expresses an action, what is a good way for the user to specify the before and after states?
7. Compared with DrawTalking and Semantic Ink, what is the real benefit of sharing only expressions and interpretations without executing actions?

The focus of the discussion is shared understanding through free expression and the way of correcting it. The task of defining action kinds as a complete list is not required.
