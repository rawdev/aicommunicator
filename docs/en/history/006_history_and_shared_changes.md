# aicommunicator discussion summary: comprehensive change sharing and history

> English translation of [the Korean original](../../ko/history/006_history_and_shared_changes.md). The Korean file is the source.

- Written: 2026-10-29
- Discussion: rawdev, Codex
- Organized by: Codex
- Previous document: [005 overall picture (draft)](005_overall_picture.md)
- Stage: after reviewing 005, this organizes the direction the user gave and the proposals that make it concrete. The DB structure, transfer format and execution contract are not settled.
- How to read: section 1 is the direction settled this time. The behavior examples and concrete handling methods in later sections are design proposals, and the relation names and classifications in the examples are not fixed rules.

## 1. Direction settled in this discussion

AIC lets people and AI point, as the same thing, not only at the current state but also at **the process by which it changed into that state.** History is not only a record for checking afterwards, but a common base for noticing change, correcting interpretations, recovery and adjusting collaboration rules.

The user set the direction as follows.

- Combine related information such as text and position changes, and exchange it as one change.
- AIC must hold the amount of change in its DB in the form of history. People recognize the situation through changes on the screen, and the AI must also be able to recognize those changes.
- Do not force a predefined format on relations. The AI and the person decide together the format and meaning of a relation that fits the situation.
- Through history, the person and the AI can point at exactly the same recovery point.
- Communication problems, such as differences in interpreting collaboration rules, can also be handled to a large extent by checking and fixing the history of that time together.

This direction continues 003's share → change → represent → share again, and 004's discussion of representing changes and the engine itself as nodes and relations. Rather than first adding a separate device for each problem, we check how far the shared change history can solve them.

## 2. One change is connected to comprehensive information

In the review of 005, Codex said that original, screen and view information are needed in addition to JSON. But JSON is a transfer format and original, screen and view are the content of information, so treating them as mutually exclusive kinds was inaccurate.

The core is not choosing one format but **whether the information needed to understand the work is exchanged as a connected bundle**. JSON can hold text, coordinates, shapes, relations, image references and so on. If there is enough information to rebuild the screen, that is used, and when it is necessary to check how things actually look, a rendered image can also be linked. The concrete format is not decided yet.

For example, if the user points at a character and says "move them over there and make them look at the door", the following could be connected.

| Examples of what to connect | What to understand together |
| --- | --- |
| The selected character and door, and the words of the instruction | What was pointed at, and what change was requested |
| The state and position at the time of the request | Which state the request was based on |
| Changes in position, direction, text and relations | What changed and how |
| The shape or screen after the change | How the result was actually represented |

This table is not a set of required fields or a closed list. The needed information differs by task. "At once" means the related information is connected and interpreted as one piece of work. It does not settle an implementation that sends the whole DB every time or puts everything in one transfer packet.

## 3. History is the channel through which the AI recognizes change

A person notices change by seeing the before and after difference and movement on the screen. The AI can be given the changes since the state it knew, and the current result, to update its understanding.

For example, what the AI receives connects like this.

> In the last checked state, A was to the left of the door. After that, the user moved A to the right and said "they are waiting for someone coming in". Now A is to the right of the door, looking at the door.

In this example the position change and the meaning the user gave are read together. When a visual judgment is needed, such as pose or composition, the related representation or the before and after screens are also checked. Changes the AI made are connected to history and the current state in the same way and represented to the person.

**History existing in the DB is kept apart from history delivered to the AI.** Codex proposed that when the AI starts the next task, it receives the related changes since the point it last read and updates its current understanding. The queue or waiting script from 004 could handle the connection, but who calls and how it is delivered are not settled.

Recording the scope and point delivered helps find gaps. However, the fact that something was shown on the screen or delivered to the AI does not settle that the person saw it or that the AI understood it correctly. Differences in interpretation are checked in the process of representing the result again and correcting it.

## 4. Keep what changed and which request it followed together

The current state is the state that the person and the AI handle together. Whether the person raises the arm or the AI raises the arm, the link between the changed representation and the object must continue.

The descriptions in 005, "material is unchanged within a work" and "views are on the app side", are not enough to explain a manuscript edit or a pose change in a storyboard. Keeping the original and making a new version is also possible, but keeping the original must not be read as meaning that representations cannot be edited during the work. Whichever storage layer a representation is in, the changes needed to understand and recover that work must be connected.

The user asked how to define the difference between data confirmed by the AI and data confirmed by the person. Codex's operating proposal is as follows.

- Share the currently applied state, and link to history who made or changed what and which request it followed.
- Within the scope the user told it to change, the AI may also change content the user wrote.
- When the AI, on its own judgment, wants to overturn a user's decision, it shows the difference and asks for a decision.

This is a proposal that makes concrete 002's "the AI does not directly change what a person made". Beyond whether the author is the AI or the person, it also considers whether the change carried out a user request or was proposed by the AI on its own. The concrete format for keeping the source and the request is not decided yet.

## 5. The format and meaning of relations are decided together during the work

In the review of 005, Codex proposed separating the order of occurrence in the story, the order shown to the reader, and the editing order of the joint work. The user pointed out that this is a piecemeal approach, and that the format of relations must be decided by the AI and the person to fit the situation.

So these three orders are only a distinction that can be found in one novel case. AIC does not adopt a direction of building in three kinds of relation or time axes in advance. Some work needs other distinctions, and some work needs no distinction.

How to express and read a relation, and in which context and with which meaning to use it, are decided together during the work. The process of changing that format or meaning is also linked to history. That reduces carelessly reading past relations with the current interpretation, and lets both check together "what meaning was it used with at that time?".

This does not mean that a contract to connect execution is unnecessary. How to connect relations and rules decided for the situation to actual behavior is a later design item. Open meaning is not a reason to treat any sentence as automatically executed.

## 6. Check and recover by pointing at the same history point

The user saw that DB history lets the person and the AI fix exactly the same recovery point. Rather than guessing "the state a while ago" in words, the direction is to point at a specific change or state on the screen, and for the AI to refer to the same point.

For this, history must keep the information needed to rebuild the work state of that time. If only relations go back while pictures and text stay in the present, it may not be recovering the state the user pointed at. This does not mean saving every screen pixel every time. How to keep the changes needed for rebuilding and the links between material and representations is not decided yet.

Codex proposed that the following two intents must be distinguishable.

- Go back to the whole state at a specific point.
- Keep the other later work and undo only a specific change.

In the second case, later changes may depend on earlier ones, so we must check which results need to change together. It is not settled that a selected change can always be undone independently.

History becomes **a base for finding where understanding diverged and recovering while looking at the same state**, rather than a device that proves real understanding. A separate confirmation button for every change is not assumed.

## 7. Communication rules are also corrected by looking at the actual history

The user pointed out that the problem of interpreting engine rules is not unique to AIC but is a problem of communication in general, and saw that history can handle it to some degree as well.

For example, if the rule "keep the selection until the next utterance" was applied but the selection was released unexpectedly, it must be possible to see together the selection at the time of that request, the utterance, the rule being applied, what the AI interpreted, and the result.

> "The problem is that the selection was released here. In this case I meant to keep it until the next request."

When the person points at the actual history and corrects it, the interpretation of the rule and the changed result are shared again. That correction also continues into the next history. Rather than deciding every exception in advance with abstract explanations, the differences that show up in real cases are fixed together.

Codex proposed showing an earlier intent again as a small behavior case, and linking the rule of that time to a request in progress while applying a changed rule by default from the next request. These are handling candidates that can be linked to history, not an execution policy settled in this discussion.

History does not automatically decide an ambiguous meaning. But it reveals ambiguity as concrete cases and provides the basis for carrying on agreed corrections and results. It must also be possible to tell apart which rule was actually applied from the reason the AI explained later, and intent that is not in the record is not filled in afterwards as if it were fact.

## 8. Changes to reflect in the overall picture

The structure that lets the current state, the changes that led to it, and the words and rules that interpreted those changes be pointed at together goes at the center. The direction of representing history itself with the nodes and relations discussed in 004 continues. The user is shown the related changes and points on a screen suited to the work, such as a scene listing, a storyboard or a table.

```text
A person's manipulation or words, or an AI's change
              ↓
A change that links object, representation, relation, request and the rule at that time
              ↓
Applied to the current shared state and history
              ↓
The person checks on the screen / the AI reads the related changes and results
              ↓
Point at the same history point to correct interpretations or recover
              ↓
Corrections and recovery are also shared as the next change
```

This picture is a conceptual flow. It does not settle how amounts of change and states are stored, whether there are snapshots, the size of delivery bundles, handling of concurrent changes, the recovery algorithm or the DB schema.

When reading 005, the following items are updated to the direction of this document.

| Expression or question in 005 | Summary in this discussion |
| --- | --- |
| The AI reads the graph JSON without the picture | It reads objects, relations and the representations needed for the work, combined. Concrete formats such as JSON and images are means |
| Material is unchanged, views are on the app side | Keeping the original is kept apart from being editable, and changes to related representations must also be sharable and recoverable |
| How change nodes take over the role of time | Do not fix a specific classification of time and order. Decide the format and meaning of relations together during the work |
| Record "seen" through the last read version | The delivery point and scope are used to check for gaps, and differences in understanding are checked and corrected at a common point in history |
| Interpreting and applying engine rules | Correct meaning and behavior by looking together at the history of the rule at that time and the actual behavior |

## 9. What to make concrete next

- The scope bundled into one meaningful change, and the information needed to rebuild the state at that time.
- How to link the point the AI last read with the related history after it.
- How to keep the past context when the format or meaning of a relation changes.
- How to represent choosing a recovery point and undoing a specific change on the work screen.
- How to link the actual behavior the execution base records with the interpretations the AI and the user explained.

The first validation case, the novel scene listing, is kept. Codex proposed applying scene moves, manuscript edits and interpretation corrections to a small example, and checking whether the same flow carries over to stick figure pose changes. This is a validation candidate, and does not mean starting implementation or choosing technology.
