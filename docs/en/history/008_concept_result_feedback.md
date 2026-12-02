# aicommunicator discussion conclusion: going back and forth between the concept screen and the result

> English translation of [the Korean original](../../ko/history/008_concept_result_feedback.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Codex
- Organized by: Codex
- Previous document: [007 the concept screen](007_concept_screen.md)
- Current decisions: [999 settled decisions](999_decisions.md)

## 1. The gap between the concept screen and the result

AIC has a concept screen to narrow the gap between an idea conveyed in text and the actual result. But even when looking at the same concept screen, the person and the AI may understand its meaning differently, and the concept they understood may not be reflected as is in the generated result.

The role of the concept screen is not to remove every difference in advance. It is to make differences, when they appear, easier to find, point at precisely and fix together than when talking in text only. The concept screen is the starting point for making the result and also the basis for corrections.

The order of design stays the same. Decide what must be understood together, decide the screen that expresses it, and then handle nodes and relations to manipulate that screen. Picking out more objects from the result also happens within this flow.

## 2. What gets corrected

Finding a mismatch in the result does not always mean the concept screen must be made more detailed.

| Situation | What is corrected |
| --- | --- |
| What was wanted was not expressed enough | Make what is wanted concrete through conversation and the concept screen |
| The result did not follow what was already expressed | Fix the result based on that expression |
| A look that newly appeared in the result is preferred | Reflect the look the user chose in the concept |

For example, in a scene where Cheolsu approaches Younghee, say Cheolsu is running in the result. If it was already decided that he walks, fix the result. If it was not decided whether he walks or runs, make it concrete with this edit. If the user says the running looks better, that choice is reflected in later work.

The user does not need to pick this distinction from a separate menu every time. The user points and speaks, and the AI shows what it is fixing according to the context.

Not everything absent from the concept screen was left to the AI. It may have already been decided in conversation. When correcting, check the screen and the related conversation together.

## 3. A part selected in the result also becomes a node

The user can look at the result and touch or click a part of it to handle that part as a node. Even things not expressed on the concept screen can be picked out through the result as objects to talk about and manipulate.

| Part selected in the result | What the user says | Object handled together |
| --- | --- | --- |
| A sentence in the text | "Cheolsu is lying at this point" | The situation and meaning related to that sentence |
| An arm in an image | "Lower this arm" | The selected arm and its pose |
| A specific segment of a video | "Make this movement slower" | The movement in that segment |

Distinguish whether the selection points to an existing node or is a new object to handle. If Cheolsu is selected in an image, it can be linked to the existing Cheolsu node. If the arm, which was not handled separately before, is selected, the arm can be handled as a new node. It is not limited to creating the same object again on every click.

The selected position alone does not decide the user's intent or the extent of the object. If it is unclear whether pressing the arm means the whole arm or the hand, the selected extent is shown on the screen and aligned in conversation.

This does not define a node as a kind of tool. It means that a concrete object to point at and handle together now arises from the result.

## 4. Making things concrete by going back and forth between concept and result

The work goes like this.

1. Express together what to make through conversation and the concept screen.
2. Make a result when needed.
3. The user selects part of the result and states the intent.
4. Link the selected part to an existing node or handle it as a new node.
5. Fix the concept or the result according to that intent.
6. Check that the edit is kept in the next result.

The concept screen and the result are distinct, but the result also becomes input that makes the concept concrete. There is less need to make the concept screen hold every requirement from the start.

The level of detail of the representation fits the work. "Walks over" may be enough as a short text next to the movement path. If the work needs the pose checked and adjusted directly again and again, a joint representation may be needed. A wrong pose in a result alone does not immediately call for a screen that edits every joint.

## 5. Keep the basis of the selection and the edit

A node made from a result needs a basis for finding which part of which result it pointed at. The related concept and the user's intent for the edit must also be checkable together.

When the result is made again, the position of sentences, the layout of the image and the length of the video may change. The coordinates or segments of the earlier result cannot be taken to mean the same object in the new result. Keeping the earlier selection and the edit intent is a basis for finding and checking that object in the next result, and does not guarantee an automatic mapping.

History is used to check and revert what was selected and what was fixed with what intent. Keeping history alone does not guarantee that the meaning is understood the same way, or that the next result follows the intent.

How to express the selected extent, how to link it to an existing node, how to find the object again in a regenerated result, and the storage structure are not decided yet.

## 6. Check with a small round trip

The following experiment can be done with one scene of a novel.

1. Share the lists of facts and scenes and make the text.
2. The user selects one sentence of the text and says "this is not the first time they met".
3. The AI checks the characters and facts related to the selected sentence.
4. If the text broke a fact already decided, fix the text. If it is a fact decided for the first time, also reflect it on the concept screen.
5. Make the text again and check together that the corrected relationship is kept.

What to see in the experiment is whether both understood the selected part as the same object, whether they can check together what was fixed, and whether an edit given once remains a valid common basis in the next result.
