# aicommunicator overall picture (draft)

> English translation of [the Korean original](../../ko/history/005_overall_picture.md). The Korean file is the source.

- Written: 2026-10-29
- Discussion: rawdev, Claude (Fable 5.1)
- Organized by: Claude
- Previous document: [004 representing the engine, interfaces and use cases](004_engine_interfaces_and_use_cases.md)
- Stage: a draft that gathers 001 to 004 into one picture. ChatGPT (Codex), Claude and rawdev finish it by editing it together. Not settled yet.
- How to read: there are three marks in front of sentences. **[Settled]** is what earlier documents closed, **[Proposal]** is what this document added to connect the picture, and **[Question]** is what the three must decide. A sentence without a mark is [Settled].

> Follow-up discussion: [006 comprehensive change sharing and history](006_history_and_shared_changes.md). After reviewing 005, rawdev and Codex defined history as the common base for noticing change, correcting interpretations and recovery. For "JSON without the picture", "unchanged material", the relation between the version read and understanding, and the form of relations and their time interpretation below, 006 takes precedence. The settled marks in this draft are the summary at that time, and should not be read as settling the delivery and execution contracts that 004 left unsettled, or the examples below.

## 1. The picture on one page

```text
        Person                                      AI
   point, drag, speak                    reads the graph and attaches relations
        │  ▲                                        │  ▲
        ▼  │                                        ▼  │
 ┌─ purpose app ──────────┐           ┌─ AI-side interface ─────────┐
 │ layers views over the  │           │ JSON of nodes and relations │
 │ material, decides what │           │ answers with additions,     │
 │ a drag means           │           │ edits and decision requests │
 └───────────┬────────────┘           └───────────┬────────────────┘
             │                                    │
 ┌───────────┴────────────────────────────────────┴────────────────┐
 │ Common base (engine): same thing has the same id, current       │
 │ version, change delivery, bundling a click and words into one   │
 │ request, request queue                                          │
 └───────────────────────────────┬─────────────────────────────────┘
                                 │
 ┌───────────────────────────────┴─────────────────────────────────┐
 │ Shared state: graph (node, relation). Decision list next to it   │
 └───────────────────────────────┬─────────────────────────────────┘
                                 │ pieces point to it
 ┌───────────────────────────────┴─────────────────────────────────┐
 │ Material: manuscript, picture, table, note, vector drawing.      │
 │ Does not change within a work                                    │
 └─────────────────────────────────────────────────────────────────┘

 Views (layout, representative piece, bound direction) live on the app side, outside the graph.
```

The person and the AI hold only the shared state in common. Material is the base the graph attaches to, and each side may hold views differently (002 section 4). The common base connects the two in the middle. The purpose app is the person-side interface, and the JSON is the AI-side interface.

## 2. What each layer holds

| Layer | What it holds | Where | Source |
| --- | --- | --- | --- |
| Material | Kind (manuscript, picture, table, note, vector drawing) and content. Unchanged within a work. Free words during conversation become note material | Storage | 002 3.5 |
| Piece | Material id, range, and the literal expression if it is text. A picture piece has only the region | Storage | 002 3.5 |
| node | id, who (person or AI), list of pieces. No name field or description field. Whether it is an object or an event is read from the context of relations | Graph | 002 3.4, 003 section 1 |
| relation | Source node, target node, a free-word name, who, optionally a holding interval. One relation per same (source, target, name). No relation points to a relation | Graph | 002 3.4 |
| Decision list | Related ids, two or three options, creation time. When answered it becomes a relation and the item disappears | Outside the graph, stored | 002 section 4 |
| View | Layout, representative piece, which direction is bound to the graph | Outside the graph, app side | 002 5.1, 5.2 |
| Common base | Same thing has the same id, current version, delivering changes to both sides, bundling a click, words and the version at that time into one request, request queue | Server | 003 section 6, 004 section 3 |
| Purpose app | Draws views layered over the material, decides whether a drag is meaning or layout, the starting shape | Person side | 003 section 6, 004 section 4 |
| AI | Reads the graph JSON without the picture and answers with additions, edits and decision requests. No deletion. A response carries the version it was based on | AI side | 002 5.4 |

There are two operating rules. The AI attaches relations, and if the user says nothing they are confirmed. The AI does not directly change what a person made but puts it on the decision list (002 section 4, 5.4).

## 3. One round: share, change, represent, share again

Go once around the process of 003 with the first case (the novel scene listing).

**Share.** The person puts down the manuscript and says "let's look at the story flow together". The app picks the scene listing as the first shape (004 section 4). The AI reads the manuscript, makes a node for each scene with the manuscript range attached as a piece, and attaches "before" relations between scenes and "appears in" relations between character nodes and scenes. The app shows scene borders and character colors layered over the manuscript. The person fixes only what is wrong, and answers or skips the decision list ("which character is this 'he'?").

**Change.** There are two ways. One is for the person to point at scene A, then scene B, and say "after this one". The app bundles (A's id, B's id, the words, the version at that time) into one request and puts it in the queue, and the AI reads it and answers with a change to the "before" relation. The other is for the person to drag a scene directly. In the scene listing, up and down is the direction bound to the graph, so the order changes and that change is delivered to the AI.

**Represent.** The common base checks that the base version of the response is the same as the current one, then applies it to the graph. If it differs, it turns the response into a proposal compared with the current state (002 5.4). The change itself also remains as a node "moved A after B" (004 section 1). The app highlights the changed scenes and puts the AI's questions on the decision list.

**Share again.** When the person looks and the meaning differs, they point at that spot and correct it. If they doubt that sharing is enough, they say "show me everything you understood", and the person compares the representation the AI made from the graph (003 section 4). If both sides know that something is not yet decided, that is also a shared state (003 section 3).

## 4. Where the two things 004 added sit in the picture

**Change node.** It is in the shared state. A change node has the same shape as other nodes. The person's words "after this one" are attached as a piece of note material, and it is connected to the moved object and the reference scene with relations. [Proposal] The change node takes over the role of time that the event of 002 had. The holding interval of a relation becomes "from this change node until that change node". Then the definition in 002 3.3, "a state is the set of relations that hold now", stays alive even after merging into node.

**The engine's self-representation.** [Proposal] It is in the common base layer. The starting shape (004 section 4), the rules for bundling clicks and words (004 section 3), and the bound direction of a view (002 5.2) are engine settings, and these settings are kept as a graph with the same shape as the work graph. The execution base is code, and the settings that code reads are a graph. The person and the AI point at and correct the settings graph in the same way. [Question] How do we reconcile this with the rule that a node must be a piece of material (002 3.5)? Keeping settings text as note material fits, but then the execution base is effectively reading note text, which must be reconciled with "it was not decided that any descriptive sentence becomes an executable command" in 004 section 2.

## 5. What the three must decide

Each item is written with its position in the picture. The order is such that earlier items narrow later ones.

1. **The unit of work and the version** (common base layer). 002 used `판` (board) in two senses: the unit of context (one work) and a number (which revision). [Proposal] Call the unit of context "work" and the number "version". [Question] Are links across works (a novel character continuing as a cartoon and game character, 004 section 7) in the current scope, or later, as 002 said?
2. **Holding interval** (graph layer, an optional item of relation). [Question] Do we use change nodes as boundaries, as proposed in section 4? If so, does a change node need an order or time field, or are "before" relations between change nodes enough?
3. **Recording that a change was seen** (common base layer). 002 has no judgment state and treats silence as confirmation. 003 section 5 says a change arriving must be kept apart from a person seeing it. [Proposal] Do not revive judgment states. The common base keeps one last-read version for the person side and one for the AI side. "Seen" is not the state of an item but a read position.
4. **The material of engine rules** (common base layer). The [Question] in section 4. Which material is a node of the settings graph a piece of? What does the execution base read from the settings graph to act?
5. **Who calls the AI** (AI-side interface). [Question] Is it a script of an external AI app that checks the queue periodically (004 section 3), does the server call the model directly, or both?
6. **One full example** (whole). Write one set of JSON for nodes, relations, the decision list and change nodes, with three scenes and two characters. It becomes the input to the 002 6.2 experiment, and items 1 to 4 above show up in a real shape.

## 6. How to edit this document

ChatGPT and Claude add their proposals or objections under each item as "Proposal (ChatGPT):" and "Proposal (Claude):", citing the numbers of earlier documents as grounds. When rawdev chooses, the [Proposal] and [Question] marks are removed and only that sentence remains. When all three are closed, this document becomes the first guide in the README, and 001 to 004 remain as discussion records.
