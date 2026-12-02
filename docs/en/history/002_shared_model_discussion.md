# aicommunicator shared model discussion summary: entity, event, relation

> English translation of [the Korean original](../../ko/history/002_shared_model_discussion.md). The Korean file is the source.

- Written: 2026-10-28
- Discussion: rawdev, Claude (Fable 5.1)
- Organized by: Claude
- Stage: evaluation of the 001 proposal and settling the core concepts
- Previous document: [001 idea proposal](001_idea_proposal.md)
- Next document: [003 sharing, change, representation and purpose apps](003_shared_state_and_purpose_apps.md). It merged entity and event into node and added the sharing of change. Where the two differ, 003 wins.
- This summary: `action` is removed, `relation` is added, and `event` is added, closing the model at three concepts. No "description" field. A node is a piece of the material, and meaning lives in relations. No judgment state; silence counts as confirmation. A separate list of items where the AI asks for a decision. The first case is the structure layer of a novel. Test the communication before building anything.

## 1. Summary

The direction of the 001 proposal is carried over as is: software only, our own server and MCP, no predefined kinds, people and AI point at the same thing and correct interpretations. What changed in this discussion is as follows.

| 001 | 002 | Reason |
| --- | --- | --- |
| Two tags: `entity`, `action` | Three concepts: `entity`, `event`, `relation` | `action` used one name for three things: change inside a picture, static relations, and user operations. Verbs go to event, and relations and roles go to relation. |
| Name and description for each item | No description field | A description was text not attached to anything, so it was vague. A piece of text becomes a node and is attached with a "description" relation. |
| An entity is a region the AI recognized | Every node is a piece of the material | A piece of a picture, a word, a sentence, a vector shape. There are no abstract fields, and everything becomes something you can point at. |
| The first validation is one image | The first case is the structure layer of a novel, starting with a one-day experiment without code | It is what the user does every day, and the material (Contents facts, scenes, world lines) already exists. |

The conclusion is a property graph with two node kinds (entity, event) and one edge kind (relation). The graph is the shape for storage and for the AI to read, and the screen is marks layered over the material.

## 2. Evaluation of 001

There are two good points. Not predefining kinds is the right choice. In event extraction research, schemas with fixed kinds such as ACE were criticized as too narrow, and current models handle open vocabulary well. Separating the source, the screen display and the meaning, state versions, handling late responses, and sending the source image only for the first interpretation are also right as they are.

There were three weaknesses.

1. **Too little structure.** With only entity and action, what the AI receives is a bundle of labeled regions, and it cannot assemble "what did what to what". event fills this gap.
2. **action names three things with one name.** Change that happens inside a picture, a static relation between two objects (containment, before and after), and user operations. Section 4.4 of 001 only separated the operations.
3. **No treatment of agreement.** It only said "showing something does not mean agreement". The discussion concluded the opposite. If the user says nothing, that is confirmation, and only things that are ambiguous for the AI and need the user's decision go into a separate list (section 4).

## 3. Settled concepts

### 3.1 One-sentence definitions and tests that separate them

For people and AI to tag by the same standard, each definition needs a test next to it that decides "is it this or not".

| Concept | Definition | Test |
| --- | --- | --- |
| `entity` | Something that can keep being pointed at as "that one" while the conversation and manipulation go on | Is it the same thing even when its name, position and shape change? |
| `event` | Something that happened. Entities take part with a share, and before and after it differ | Can you say "before this" and "after this"? |
| `relation` | Something that holds between two nodes. Its name is a free word, and it can have the event from which and the event until which it holds | Can you say it is true or false at some point in time? |

The essence of an entity is neither its name nor its region but the continuity the id points to. The same word can be an entity or an event. "The war" pointed at as something that lasts is an entity, and pointed at as something that broke out is an event. The one pointing decides, and the two are connected by a relation.

### 3.2 A node is a piece of the material, and meaning is in relations

Every node is a piece of the material. All meaning is in relations. The open vocabulary remains in only one place: the name of a relation ("description", "knows", "cause", "faces", "contains").

| Material | event | entity | relation |
| --- | --- | --- | --- |
| Picture | The whole picture | A part of the picture (a set of pixel positions or a sub-picture) | What the AI attaches between pieces, including attaching a piece of text as a "description" |
| Novel | A sentence | A word | The act that happens to an entity inside an event, roles, "knows", order |
| Vector drawing | The whole drawing | A shape | Same |

The reason there is no "description" field is that a description was text not attached to anything, so what to write was vague. When a description is needed, a piece of text becomes a node and is attached with a "description" relation. Then the description also becomes something you can point at.

The verb is in the event. The sentence "Cheolsu climbs over the wall" is the event, Cheolsu and the wall are entities in it, and the share each takes in the event is a relation. ACE and the Simple Event Model have the same shape and do not tag the verb separately.

### 3.3 State change is expressed with relations

A state is the set of relations that hold now, and a state change is a relation starting or ending at some event. "The chair faces the window" is a relation between the chair and the window, and it holds from the "turn the chair" event. "Cheolsu knows this fact" is a relation between a character and a fact, and it holds from the event where he learned it. So if a relation has the optional items "from this event, until this event", the state at any point can be read by collecting the relations that hold then, without storing before and after states separately. Question 6 in section 13 of 001 (specifying the before and after states of an image change) is solved by this.

The one thing relations alone cannot cover is a change of appearance. When the user redraws the chair in a picture turned, the change in region and shape is display, not meaning, so the piece needs a separate display version. This is the implementation item that 001 wrote down as "screen state and change history", not a concept.

### 3.4 Uniqueness

Within one context, an entity and a relation must each exist only once. This is not a convenience but the condition for sharing to work. If the same thing exists as two nodes, the person and the AI point at different ones while believing they talk about the same thing.

- **The unit of context** is one board (one work, or the work on one picture). The same thing on another board may be a different node. Links across boards come later and are AiAkiv's entity's job.
- **One entity has many pieces.** In a novel, "Cheolsu" appears hundreds of times as a word, but there is one node, and the occurrences are a list of pieces. Making a node for each word and tying them with "same as" relations makes nodes and relations grow together, so the AI can no longer read it in one go.
- **An expression and an id are different.** The word "Cheolsu" is a piece, not an id. If a novel has two Cheolsus, there are two entities, and both have pieces that say "Cheolsu". The other way round, one entity has pieces with many expressions, such as "Cheolsu", "he", "the son" and "Mr. Kim". Which entity a piece belongs to is the AI's judgment, not the letters, and ambiguous ones go to the decision list as "which one is this Cheolsu?". That is why an entity has no name field. A name is also an expression, so having one would mix it with the id again. On the screen, each entity has a different color or mark so you can see which entity a piece belongs to, and two with the same expression are told apart by a "description" relation (Cheolsu next door) or by their own pieces.
- **Merging and splitting.** Whether two pieces are the same thing is proposed by the AI and agreed by the user. When merging, one id stays and the other becomes an alias pointing to it, so old references do not break. Splitting can be undone the same way.
- **A relation is one when (source, target, name) are the same.** This rule gathers disagreements in one place. If the AI tries to attach something that conflicts with a "cause" relation a person made, no new line is created. That one relation stays, and a question goes to the decision list. A case where the holding interval differs (knowing, forgetting and knowing again) can be handled by putting the interval in the key, but it is rare, so it can be left out at first. Several "description" relations are different relations from the start because their target nodes differ.
- **Both ends of a relation are an entity or an event.** There are no relations that point to relations. To say "this relation gave rise to that relation", raise the first relation to an event. The JSON the AI receives stays simple and no cycles appear.
- **An event containing events** (a scene containing sentences, a part containing scenes, a sub-picture inside a picture) is connected with a "contains" relation instead of a parent field on the node. Structure is also built by the same flow of attaching relations and agreeing.

### 3.5 Minimum information per item

Common to all: id, kind, who (person or AI), which revision. No judgment state (section 4). An entity has a list of pieces (which part of the material). An event has a piece (the whole picture or a sentence) and optionally an order or time. A relation has a source, a target, a name and optionally a holding interval. Nothing else.

**Expressions are stored as pieces.** A piece has both where it is in the material (material id and range) and what is written there. A text piece stores the literal expression together with the range. This is duplication, but it is cheap, and it is what lets the AI read only the graph without the material (the experiment condition in 6.2). A picture piece has only the region and does not store pixels. The meaning of a picture piece comes from attaching a text piece with a "description" relation. Since an expression is not an identity (3.4), which piece is shown as the representative on the screen is a choice of the view, not a field of the entity.

**Free words are pieces of note material.** The word "wall" that the AI attached to a picture region, and "workbench" that the user said while drawing a stroke, are not pieces of the manuscript. Since every node must be a piece of material, those words must also be material, so note is one of the material kinds. Words left in conversation and labels the AI attached are note material, and "workbench" is a piece of it. This fits "what is not in the graph does not exist". Words in conversation exist only when they become pieces and remain in a note, and the rest is thrown away. This is the same role as in the first idea, where the AiAkiv DB holds notes.

Gathering what is stored gives the following.

| Stored | What it has |
| --- | --- |
| Material | Kind (manuscript, picture, table, note, vector drawing), content, unchanged within a board |
| Piece | Material id, range, and the literal expression if it is text |
| Node (entity, event) | id, kind, list of pieces, who, revision. An event optionally has an order or time |
| relation | Source, target, name, optionally a holding interval, who, revision |
| Decision list | Related ids, options, creation time. Outside the graph |
| View | Layout and choice of representative piece for each view. Outside the graph |

### 3.6 Mapping to Contents

| 002 | Contents |
| --- | --- |
| entity | Characters, places, objects |
| event | Facts, scenes, sentences |
| relation | Links such as before and causes, participant roles, "knows", "contains" |

With event, the aicommunicator work DB and the new Contents DB meet at the same unit. AiAkiv is also a graph of entities and memories, so all three have the same structure.

## 4. The essence of sharing

"Sharing" has three layers.

1. **Sharing of reference.** Point at the same thing with the same id. The app guarantees this. When a person points, it becomes an id, and the AI speaks only in ids.
2. **Sharing of content.** Both read the pieces and relations attached to that id as the same thing. If something the AI knows is not in the graph, it is not shared. **What is not in the graph does not exist.** Words exchanged in a chat remain only when they are written into the graph, and words not written are thrown away. What comes up in the process is handled by the AI, and the app receives and shows only the shared core concepts.
3. **Sharing of decisions.** If the user says nothing, what is in the graph is confirmed. There are no judgment states such as proposed and fixed. That would put one more job, judging, on the person, and only clutter the screen. Instead there is a separate **list of things that are ambiguous for the AI and need the user's decision**. Each item has related ids and two options (three if needed), and when the user picks one, the answer becomes a relation in the graph and the item disappears. Not answering does not block the work. The list is kept outside the graph, because it is not shared content but questions not yet decided. It is still stored, so that a new AI session does not create the same question again. A slightly different interpretation of meaning is fine. As the boundary object concept says, sharing the same object makes work possible even when the meanings differ a little, and when a difference shows, the user corrects it or the AI puts it on the list.

The source is kept. It is not a state but "who made it". What a person made or corrected by hand was a decision, not silence, so if the AI wants to change it, it does not change it directly but puts it on the decision list. The AI may correct what it made itself.

What is not shared is also decided: the pixels of the material (sent only for the first interpretation and for visual checks), the layout of views, and the chat log. Only one side needs to have these three.

The condition for seeing the same picture is that **nothing must exist only in a view**. Tables, charts, vector drawings and sentences made from the graph are built from the graph and the view settings, so if the AI receives those two, it can rebuild the user's screen. The exceptions are a background photo and a manuscript a person wrote. These two are not made from the graph. They are the **material** the graph attaches to.

## 5. Storage and screen

### 5.1 One graph, many views

Representations must be varied. Pictures, sentences, tables, charts and vector drawings all draw the same graph in different ways, and an edit in any view puts the same change into the graph. One id is a region in a picture, a row in a table, a bar in a chart and a phrase in a sentence. Whichever view the user points in, the AI receives the same node.

Material and views are kept apart. Material (a background photo, a manuscript, an uploaded table) does not change within a board, and entities and events hold which part of the material they are attached to. Sentence views also split in two. Sentences made from the graph are a view, and a manuscript a person wrote is material. This is the distinction between facts and body text in Contents.

Storage goes into Postgres as two tables: a node table and an edge table. Edges carry a name, a holding interval and who, so it is a property graph. The decision list is one small table next to them.

### 5.2 Layout belongs to the view

Position in a picture, column order in a table and axes in a chart are stored separately for each view. Only when position has meaning does the user attach it as a relation ("is on the left"). This way the AI does not read moving a node in a picture as a change of fact.

However, layout in Contents was layout that carried meaning, namely order. So for each view we decide **which direction is bound to the graph**. In the event flow diagram, dragging along the time axis changes the time of a fact (meaning), and dragging perpendicular to it changes only the view. Dragging up and down in a scene list changes the scene order. Layout, the most frequent action, becomes input directly, and tidying that carries no meaning can be done on the same screen.

### 5.3 Show the three on one screen

The core the app must implement is showing entity, event and relation on one screen. Over the material, an entity shows as a highlight of its pieces, an event as a border, and a relation as a line or tag connecting two pieces. There are no judgment marks. The graph shows as it is, and the only separate thing is the list where the AI asks for decisions. Hiding when there are many marks is as in section 5.2 of 001.

A screen that draws the graph as nodes and lines is not the main screen. It conflicts with the requirement that "pictures must have no fixed format". A helper screen that is turned on when needed is enough. Having a graph does not mean adding kinds and going back to an ontology. Only two node kinds and one edge kind are fixed, and whenever we want more kinds, we first ask "can't this be written as a relation name?".

### 5.4 The AI attaches relations and the user agrees

In all cases the AI attaches relations, the user agrees by saying nothing, and only fixes or reverts what is wrong. The AI does not touch what a person made (to change it, it puts it on the decision list), fills gaps, and when unsure it does not ask in chat but puts two options on the decision list. The way for the user to add a relation directly by drawing a line stays open. Then the AI turns the user's one-word remark into the relation name.

The AI does not draw regions in pixels. A segmentation model produces candidate pieces and numbers them, and the AI points by number and only attaches relations. Models are inaccurate at choosing pixel positions, and Set-of-Mark and Label Studio's integration with SAM show that this approach already works.

The AI response comes back as a list of additions and edits, and a list of decision requests. There is no deletion. A response carries the revision it was based on, and if the revision changed, the server turns it into a proposal compared with the current state.

### 5.5 What replaces the text interface

The experience of using Contents was that "arranging facts and scenes properly was all there was to it, and every interface was text, which was uncomfortable". This means the concepts to share already existed and worked well, so what changes is only how you point and correct. There were three text interfaces, and each changes as follows.

| What was done with text | What replaces it |
| --- | --- |
| Describe the object again in words, and read the answer to check that the AI understood correctly | Pointing. The app turns it into an id and sends it, so there is no describing and no checking |
| Read the AI's answer as chat text and find which scene it means | The answer appears on the screen directly as a change to the graph, and only questions come to the decision list. There may be no chat box at all |
| Write corrections as text, fill in input fields | Drag and drop and a short remark. The AI fills the fields |

## 6. First case and experiment

### 6.1 The structure layer of a novel

The first case is a novel, narrowed to "the structure of a novel". The manuscript is text, and reading and writing text is the work itself, not a burden of the interface. What was uncomfortable was explaining the structure in text (which scene, which fact comes after which, who knows what at that time), and structure is made of order and relations, so it fits pictures and pointing.

Even in the manuscript there is one thing better than text. It is not changing the text but pointing at a phrase in it. If you select a range and say "the motive is weak here", the manuscript is material and the selected range becomes an entity.

A good test subject meets four criteria. What is shared must be structure or space. It must be something the user does every day, so that they can feel whether the burden went down. The AI's misunderstandings must be quickly visible. And the material must already exist. The structure of a novel meets all four. The second candidate is designing aicommunicator's own screens with the Contents screens kind, but there is no material for it now. The room photo in 001 is the weakest, because it is not daily work.

### 6.2 A one-day experiment without code

Test the communication before building.

1. Put one existing world line chart screen as the background.
2. Extract about thirty facts and scenes of one part into JSON in the shape of this document. Nodes hold only the position or text of their pieces, and meaning is only in the relation list.
3. Give a new AI session only the JSON, without the picture, and ask only by id. For example, "what breaks if this fact moves after that scene?"
4. See whether both point at the same thing without rewriting explanations, and whether the proposals come back as ids.
5. Then give the picture and the JSON together, have it attach one more relation, and compare with what a person would have attached.

If it works, that JSON shape becomes the first graph design. If reading only the graph gives the same answer as the user, sharing is sufficient. If the picture is needed to get the answer, relations are missing.

## 7. Similar concepts

Researched on 2026-10-28. These were found in addition to section 12 of 001.

| Group | Cases | Relation to this proposal |
| --- | --- | --- |
| Representing events with participants and roles | [FrameNet](https://framenet.icsi.berkeley.edu/WhatIsFrameNet) (a frame is an event and its participants), [ACE event extraction](https://arxiv.org/pdf/2210.03419) (triggers and role arguments), [Simple Event Model](https://semanticweb.cs.vu.nl/2009/11/sem/) (only Event, Actor, Place, Time, with kinds borrowed from outside), [imSitu](https://prior.allenai.org/projects/imsitu) (reads one photo as a verb, roles and participants) | Shows that the shape of event and relation is the same conclusion that several fields reached on their own. They share having only a frame without fixing kinds |
| Representing events in narrative | [Narrative event chains](https://web.stanford.edu/~jurafsky/narrative-chains08.pdf), [Story Intention Graph](https://arxiv.org/pdf/1708.09082), [Aeon Timeline](https://www.aeontimeline.com/guides/story/track-characters) (a product for writers that attaches entities to events as participants or observers) | Aeon Timeline is the closest commercial example of the event shape |
| AI marking on pictures | [SketchVLM](https://arxiv.org/abs/2604.22875) (explains by drawing an editable SVG overlay without changing the source), [Set-of-Mark](https://arxiv.org/abs/2310.11441), [Molmo](https://arxiv.org/abs/2409.17146) (a model that points by marking a single pixel), [Label Studio and SAM 2](https://labelstud.io/blog/segment-anything-2) (the model proposes candidate regions and the person corrects them) | SketchVLM has the same structure as "unchanged material + overlay". Evidence for the segmentation candidates + numbers approach |
| Ways of communicating | [DirectGPT](https://arxiv.org/pdf/2310.03691) (building commands by direct manipulation halved the number of prompts and cut their length by 72%), [interactive visual reference benchmark](https://arxiv.org/abs/2608.23978) (current models are weak at asking questions themselves to find the object, and are overconfident), [CoDraw](https://astro.paperswithcode.com/dataset/codraw), [Image Reconstruction Game](https://arxiv.org/pdf/2606.01901) (measures common understanding with a picture as the joint result) | Evidence for bundling manipulation and speech. Evidence for the design where "the person points instead of the AI asking". Reference for validation methods |
| Concept | [Boundary object](https://en.wikipedia.org/wiki/Boundary_object) (Star and Griesemer, 1989: sharing the same object enables collaboration even without sharing meaning) | The screen in this proposal is exactly that. Placed next to common ground from 001 |

## 8. Not yet decided

- Whether to put the holding interval in the uniqueness key of a relation. At first it is not included.
- The shape of decision list items (related ids, options, creation time) and how to handle items left unanswered for a long time.
- How to store the display version of a piece (change of appearance). The "screen state and change history" implementation item of 001.
- The choice of segmentation model and the density of candidate pieces.
- Whether to include hidden items in the AI's next context (same as 001).
- Linking the same thing across boards and the relation to AiAkiv entities. Later.
- The shape of the graph helper screen and when to turn it on.
- Voice input (same as 001).
- The storage contract and the MCP tool contract. Start from the JSON shape of the one-day experiment.

## 9. Mapping to 001

| 001 section | In 002 |
| --- | --- |
| 4.1 two tags | Changed to three concepts in 3.1 |
| 4.2 table of entity management information (including name and description) | Reduced to minimum information in 3.5. No description |
| 4.3 action | Removed. Verbs are events, roles and relations are relations |
| 4.4 boundary between concept and implementation contract | Kept. The display version in 3.3 is on the implementation side |
| 5.2 hiding | Kept |
| 5.3 combining manipulation and language | Kept. "Bound direction" added in 5.2 |
| 5.4 preview and applying AI proposals | No preview. The AI's changes go in directly and silence is confirmation. Only questions go to the decision list |
| 6 photo scenario | Pushed back as the weakest case |
| 6 novel scenario | The first case. Narrowed to the structure layer |
| 8 design for state sharing | Kept. Made concrete in 3.3 and 5.4 |
| 10 scope of the first validation | The one-day experiment without code in 6.2 comes first |
| 13 open question 6 (before and after states) | Solved by 3.3 |
| 13 open question 7 (benefit of actions without execution) | The question changes because action was removed. Relations that are not executed are enough to express state change too |
