# aicommunicator discussion conclusion: the concept screen

> English translation of [the Korean original](../../ko/history/007_concept_screen.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Claude (Opus 5.5)
- Organized by: Claude
- Previous document: [006 comprehensive change sharing and history](006_history_and_shared_changes.md)
- Current decisions: [999 settled decisions](999_decisions.md)
- The old 007 to 011 are kept in the [old](old/) folder. They are documents from the period when nodes and relations were seen as tools that make up the work, and tools were thought to grow by agreement from an empty state. This document replaces that idea.
- What comes after this document is built up again through several AIs.

## 1. The core of AIC

- The core of AIC is to have the AI and the user draw the same result, that is, the same concept.
- The core is how to express that concept on the screen. This screen is called the concept screen.
- Nodes and relations are concepts for manipulating that screen, after the way of expressing it (the screen) has been decided.
- So the idea that tools grow from an empty screen by agreeing on nodes and relations, and that the screen is decided as a result, was wrong. For each kind of work, the concept screen comes first.

## 2. The result and the concept screen

The shared screen and the result are different.

- In ordinary work, you talk with the AI in text while looking at and editing the result directly. For a novel you look at the text, for music the sound, for a picture the picture.
- AIC has you look at the concept screen, not the result, while you talk with the AI in text or through tools.

If you only look at and fix the result, when the result is wrong, what the AI understood differently is buried in the result. You receive a three-page text and only after reading it do you find out that the AI thought Cheolsu and Younghee were strangers. On the concept screen that shows up first. A score is not sound, but just by looking at a score you can tell whether two people are thinking of the same piece. It is the same here.

The result does not come out once at the end. It is made from time to time whenever the user wants. Two things are checked with an intermediate result.

- **Is the object the two recognize the same?** Even if things looked right on the concept screen, a mismatch may show up in the result.
- **Are the tools enough?** If a mismatch that showed up in the result could not appear on the concept screen at all, the screen failed to hold it.

The concept screen is simple on purpose. It draws what must not go wrong in that work, and the AI fills in the rest when it makes the result. How much detail to draw is decided by what matters in that work.

## 3. node and relation

- A node is each single thing drawn on the concept screen. Cheolsu, this note, this camera are each a node. A node is not a kind.
- A relation is a relationship between nodes, or the position and movement of a node.
- The frame of the screen is not a node. Facts and scenes of a story are the lines of a list, and nodes are the characters and places that appear in those lines.

## 4. Examples of concept screens

### 4.1 Story (novel, video, game, cartoon)

- Screen: lists of facts and scenes
- node: unique characters and unique places (Cheolsu, Seoul)
- relation: relationships between nodes. Something like "related"

For example, the screen looks like this. Bold words are nodes.

| List | Line |
| --- | --- |
| Fact | The summer he was ten, **Cheolsu** played alone at the **stream** |
| Fact | The spring he was twenty, **Cheolsu** met **Younghee** again at **Seoul Station** |
| Scene | 1. **Cheolsu** waiting in front of **Seoul Station** |
| Scene | 2. **Younghee** arrives |
| Scene | 3. The **stream** in the summer he was ten. Recalled in scene 1 |

Relations connect Cheolsu and Younghee as "related", and Cheolsu and the stream as "related", roughly. Whichever line he appears in, Cheolsu is one and the same node. The lists carry the flow of the story.

If you make the text of scene 2 as a result partway through, two things may show up. If the AI thought of the two as enemies and the user thought of them as friends, the objects they recognized were different. And if "related" alone could not show friends and enemies on the screen, the tools were not enough.

### 4.2 Music

- Screen: sheet music
- node: notes
- relation: the position of a node

### 4.3 Images, video scenes

- Screen: the camera, objects, and the actions of objects
- node: the camera, and simple shapes that stand for objects. A character can be a single circle, or, if the character's pose matters, an ellipse for each joint.
- relation: movement or animation

If a character was drawn as one circle and the pose was wrong in an intermediate result, that means the pose matters in that work, and the character must be drawn with an ellipse for each joint.

## 5. What we keep from earlier decisions

The decisions below are used as they are for changes to the concept screen. The details are in 999 section 3.

- The AI is at the center of the work. AIC is the channel connecting the AI and the person, and even if more people join, it connects as person, AI, person.
- The content of the concept screen is history, and it is stored in the DB. Every node and relation on the screen has an id, and the person and the AI point at the same thing with that id.
- There is one common history, and when the person and the AI start editing, each continues into their own history. The last state of each history appears on the screen.
- If the person says nothing, it is confirmed. When the two differ, the person gives the command and the AI fixes it, and that correction is itself the process of merging.
- AIC finds differences by comparing ids, and the AI explains them by adding the meaning. A difference that collides on the same id is not confirmed until the person chooses.
