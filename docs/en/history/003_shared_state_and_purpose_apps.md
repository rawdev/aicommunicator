# aicommunicator discussion summary: sharing, change, representation and purpose apps

> English translation of [the Korean original](../../ko/history/003_shared_state_and_purpose_apps.md). The Korean file is the source.

- Written: 2026-10-28
- Discussion: rawdev, Codex
- Organized by: Codex
- Previous document: [002 shared model discussion summary](002_shared_model_discussion.md)
- Stage: revision of concepts after 002 and the direction of use. The implementation contract is not settled.

## 1. Simplified to node and relation

Rather than splitting entity and event into separate kinds in the storage structure, the direction was set to unify them as `node`. Whether something is an object or an event is understood from the context of its expressions and relations. A relation connects nodes.

> A node is the unit that people and AI point at as the same thing. Pieces of material are connected to that node, and the meaning between nodes is expressed with relations.

A node itself and the pieces of material that express it are kept apart. The same character may appear in many places in the manuscript and still point to the same node. Whether something is an event is not decided only by the unit of material, such as a whole picture or a sentence.

Cycles are allowed by default. Mutual influence and mutual reference can be expressed as they are. They are checked only when a cycle creates a contradiction for the task at hand, for example when a relation is read as a strict order. An implementation that follows stored links must prevent infinite loops.

## 2. The core is the process of sharing, changing and representing

The user summed up AIC as **an app for sharing, changing and representing**. When a problem appears in that process, the AI or the person must be able to notice it quickly.

```text
share → change → represent → share again
```

Beyond aligning the first understanding, the core is keeping the current content, which changes during the work, shared between both. It must be visible whether both point at the same object, whether a change was delivered, and whether they understand the meaning differently.

## 3. Is the current sharing enough?

AIC must be able to check whether the current sharing is enough. The standard is whether both understand the objects and content needed for the work they are trying to do together right now.

- If something the person meant to share is missing, it is a sharing gap.
- If the same content is understood differently, the interpretation must be shared again.
- If both sides know that a part is not yet decided, that is also a shared state.

Whether sharing is enough is not judged only by whether the AI can answer questions. Making up answers that were never decided is not AIC's duty. In the communication experiment, we check that both point at the same nodes and relations and understand together both what is expressed and what is undecided.

The 002 experiment continues, but if understanding required adding the picture, we look for what information was missing. We do not conclude that the cause is only a lack of relations.

## 4. How to check: the AI represents everything it understood

The first checking method the user proposed is for the AI to explain everything it currently understands. Two routes for this representation stay open.

1. Represent it as text in the AI app.
2. Send the whole result to the AIC app and represent it on the screen.

When the person looks at what the AI understood and finds differences, those differences are shared again. This is a repeat of the existing sharing process.

```text
person represents → AI represents everything it understood → person corrects and represents the difference → AI represents the updated understanding
```

What needs to be made concrete is the scope of "everything" and the form in which it is returned. Whether to explain everything every time, or only on request or when there is a large change, is not decided yet.

## 5. Change during the work must also be visible

Even after sharing is done once, the person and the AI keep making changes as they work. Both sides must keep track of what content they are working with now, and be able to notice what changed and how.

We discussed using the current working board as the basis of the sharing scope, aligning the whole understanding first and then passing changes along. The exact scope of a board and the change delivery contract are later design items.

Rather than asking the user to learn how to edit a graph, we consider a screen that shows the changed objects, positions and content on top of the original material. Highlighting changes, showing before and after, and short explanations are possible ways to represent this.

A change arriving is kept apart from a person seeing it or the AI interpreting it. It must be possible to check which state the next task is based on. The operating rule in 002 that silence counts as confirmation does not by itself guarantee that a change was actually noticed.

## 6. Why purpose apps are needed

The user judged that if this process is the core of AIC, many apps suited to different purposes should appear. Even on the same sharing base, what to show and how to manipulate it so that the meaning is clear differs by task.

We proposed a structure where the common base handles object identity, current state and change delivery, and each purpose app handles the representation and manipulation suited to its work. This is the direction of the division of roles, and it does not settle a common API or an app extension structure.

The graph can be used as the internal representation and as a helper screen viewed when needed. The main screen for ordinary users should look familiar for the work at hand.

## 7. First validation case: listing novel scenes

From the experience of building a novel app themselves, the user concluded that the core was the listing of scenes. The first case was set as an app where the person and the AI look at and change the scene listing together.

We validate that they share the same scenes and order, and that when a scene is added, edited or moved, the change is clearly visible to both sides. They discuss the structure while looking at the content of the selected scene and the needed context together.

## 8. Two examples of extended use

The user named game making and video as areas where AIC is especially needed. Below are simple examples to explain the possibility. They do not change the first validation target or settle integration with those production tools.

### Game making

The user and the AI point together at the character, the door and the guard in a game scene, and share the action and relation "when the door opens, the guard runs this way". When the user changes a movement path or a spawn position, the AI receives that change too, and changes the AI proposes are also shown on the scene and the path, so parts that differ from the intent can be pointed at and fixed right away.

### Video

The user and the AI look together at the order of cuts and the content of each cut. When the user expresses an order and a screen change, such as "put this cut first and zoom in slowly here", the changed cut order and the zoom segment are shown on the screen to check that the intent was understood the same way, and then corrected again.
