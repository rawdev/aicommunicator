# aicommunicator open questions

> English translation of [the Korean original](../../ko/history/open_questions.md). The Korean file is the source.

- Written: 2026-10-30
- Compiled by: Claude
- This document collects questions that are not decided yet. They are not conclusions, so they have no number. Once decided, they move to 999 and the next numbered document and are removed from here.
- On 2026-10-30 rawdev set the core again. The core of AIC is the concept screen, which makes the AI and the user picture the same concept, and node and relation are concepts for operating that screen ([007 concept screen](007_concept_screen.md)). So several decisions made before that stopped being in effect. What comes after 007 is built again through several AIs. Below is what to look at again at that time.

## 1. Decisions made from the tool point of view

old/008 to old/011 saw node and relation as definitions of the tools that make up the work (kinds such as fact and scene), and assumed people and AIs would grow the tools by agreeing on them, starting from an empty state or a template. Now each kind of work has a concept screen first, and a node is each individual thing drawn on the screen. So the following are to be looked at again.

- **Agreement.** The decision to agree before using a new node or relation came about when a node was a kind. If a node is an individual thing like Cheolsu, there is no agreement each time Cheolsu is added to the screen. The remaining question is what is agreed on. For example, if the story screen's only relation is "related" and it becomes necessary to split friend from enemy, does adding a new relation need agreement?
- **Templates and plugins.** The direction is decided that concept screens are provided as plugins and that many developers add and share them (999 section 4.2, rawdev 2026-11-01). The remaining questions are the scope of each screen's contract, how far ordinary users can change a screen, and compatibility between plugins. The draft design is in [010](010_plugin_architecture_draft.md).
- **Tools are only added, tool ids and template ids, additions of tools pile up in history.** All are decisions about tool definitions. Look at them again together with how the screen changes when an intermediate result shows that "tools are not enough", and how that change is recorded. An example is changing a character from one circle into ellipses at each joint.
- **A relation is something done to one, two, or three or more nodes.** On the three screens of 007, relations are relationships, positions, and movement or animation. The position of a note is about one node, and movement is also about one node. Check whether this decision still holds.
- **AIC does not have every technique for special situations, and agrees in advance.** Check how this fits with the decision that each kind of work has a concept screen first.
- **The engine is also expressed with nodes and relations (004).** Check whether this still holds.

## 2. Decisions from the period when nodes were seen as the content of the work

002 to 004 saw a node as an individual thing like Cheolsu. Since a node is now again an individual thing, these decisions are closer than they were under the tool point of view. However, back then the screen was a graph, and now the concept screen comes first.

- **A node is a piece of material and meaning lies in relations, a node has no name field and no description field.** This is the decision that took the text "Cheolsu" in the manuscript as a node. Cheolsu on a concept screen can exist without a manuscript.
- **Within one task, the same thing is one.** In the story example of 007, Cheolsu is one node whichever line he appears in. This is the closest decision.
- **Linking several concept screens.** The direction is decided that one task uses several plugins such as story editing and scene editing (999 section 4.2, rawdev 2026-11-01). The remaining questions are the contract that links the same target with each screen's representation, editing responsibility for data, and meaning mapping between different plugins. It is not a decision that every screen uses one general-purpose graph.
- **The AI puts only ambiguous things on the decision list.** Under the decision that silence means confirmed, there must be a way for the AI to ask without interrupting the work when it is unsure.
- **Cycles are allowed, the process of change is also shared as nodes and relations, a single link has a period.** History handles change, so check whether to keep these.

## 3. To be decided while designing

This is the direction rawdev set before implementation on 2026-10-30. The need for ids and the features of nodes were only worked through in the head and may be wrong, so the following is checked while designing.

- **Ids of frames and plugins.** Decide whether frames such as the story's fact lines and scene lines, a measure in a score, or the camera of a scene picture are seen as nodes. Even if they are not nodes, add ids if they are needed. On 2026-11-01 rawdev said that it seems not only frames but plugins too should be managed with the same id scheme. New screens keep being added (999 section 4.2), so it must be possible to know from history, with the same ids, which screen was attached and what it made. The three AIs decided the details on the same day (012 section 3.2). A plugin instance in a task is in the same id scheme as a record `p1` owned by the core, and the package and version are the content of that record and are not in the id scheme. Whether to call frames nodes is still open.
- **How to link a part picked from the output to a node.** For text, it is easy if the output is made with scene line marks attached. For pictures, a model that cuts out the clicked area and a generation model that draws following the layout of the concept screen are needed. Video is the hardest. It is decided according to how the concept screen is implemented.

## 4. History bundles and AiAkiv integration

On 2026-11-01 rawdev described the direction of keeping and passing the DB's history over the network, and the idea of storing one history bundle as one AiAkiv event if possible. The original is the full JSON of the bundle's history, the summary is the meaning the AI explains, and entities are based on nodes. The draft design is in [010 sections 8.4 and 8.5](010_plugin_architecture_draft.md).

- The scope of work bundled into one event and when it is stored. How to tell the whole task from a part of it.
- Can the full original JSON be stored in AiAkiv and read again? Size, attachments, entity format and the contract for preventing duplicates must be checked.
- How to map a node's task ID and unique ID to entities. How to handle renaming, different people with the same name, and several screen representations of the same node.
- How to keep resources outside the JSON, such as images and audio, together with it. The scope of keeping the original record must be told apart from the scope of full task recovery.
- How to decide the network storage target, access scope, and whether to store automatically. The current discussion is not a request to actually run a store.
