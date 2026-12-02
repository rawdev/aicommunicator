# aicommunicator discussion conclusion: from the result back to the concept screen

> English translation of [the Korean original](../../ko/history/009_result_back_to_concept_screen.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Claude (Opus 5.5)
- Organized by: Claude
- Previous document: [008 going back and forth between the concept screen and the result](008_concept_result_feedback.md)
- Current decisions: [999 settled decisions](999_decisions.md)
- The field names in the examples are for reading, not a storage contract.

008 organized the round trip of looking at and fixing the result. This document decides where what is gained in that round trip stays. The answer is the concept screen.

## 1. What is shared is on the concept screen

- Whether the person and the AI are drawing the same concept is checked on the concept screen (007 section 1). So what must be kept together must be on the concept screen.
- What was decided in conversation is also moved to the concept screen. Conversation is the way of deciding, and the concept screen is where what was decided stays.
- The AI does the moving. When the person says "this is not the first time they met", the AI adds "The winter they were twelve, Cheolsu and Younghee lived in the same village" to the fact list and shows it on the screen. If the person says nothing, it is confirmed (999 section 3).
- So the person knows what was shared just by looking at the screen, without rereading the conversation. When the AI makes the result again, it also reads from the screen what it must keep.
- What is not on the screen is what the AI filled in when making the result. If what it filled in is liked, it is moved to the screen (the third case in 008 section 2), and otherwise it is fixed.

## 2. A node picked from the result also appears on the concept screen

008 section 3 said that a part selected in the result is handled as a node. That node does not stay only on the result. It also appears on the concept screen.

- When you press Cheolsu in an image, it links to the Cheolsu node on the concept screen. Cheolsu's circle is highlighted on the screen.
- When you press Cheolsu's arm, which was not handled separately before, and say "lower this arm", the arm becomes a new node. On the concept screen, one arm is drawn attached to Cheolsu's circle. The other joints stay inside the circle.
- When you press one sentence of the text and say "Cheolsu is lying at this point", "Cheolsu lies" is added to the scene line that sentence depicts. If the lie matters in the story, it is also added as a fact line.

There are two reasons for this.

- The concept is not split between two places. If the arm is only on the result, the person cannot tell what was decided about the arm even by looking at the concept screen.
- The arm remains even when the result is made again. The new result is made from the concept screen, so if the arm is on the concept screen, the AI knows the arm is something to keep in the new result too. The problem 008 section 5 worried about, that "a position in an earlier result does not mean the same object in the new result", is solved through the node on the concept screen instead of carrying positions over. The AI uses that node to find where the arm is in the new result. This does not guarantee a match, so it is checked together in the next result (item 6 of 008 section 4).

## 3. The representation gets detailed only where needed

- The concept screen is simple at first. A character is one circle.
- Only the places where a mismatch showed up in the result get detailed. If the arm was wrong, only the arm becomes a node. One wrong pose does not change it into a screen that draws every joint (008 section 4).
- If the same place keeps going wrong and the pose itself becomes important in that work, then the character is drawn with an ellipse for each joint. "If the pose matters" in 007 section 4.3 is read with this meaning.

Picking things out of the result is the way the concept screen gets detailed. The concept screen does not hold everything from the start. It grows through round trips as much as that work needs.

## 4. Corrections come in four cases

One case is added to the three cases of 008 section 2. The fourth is when the concept screen has no way at all to show that thing.

| Situation | What is corrected | Example |
| --- | --- | --- |
| What was wanted is under-expressed on the screen | Add content to the screen | It was not decided whether he walks or runs. Add "walks" |
| The result did not follow what is expressed on the screen | Fix the result | It was decided he walks, but Cheolsu runs in the result |
| A look that newly appeared in the result is better | Move that look to the screen | The running looks better. Change to "runs" |
| The screen has no way to show it | Extend the screen's means of representation | The only relation is "related", so friends and enemies cannot be told apart. Allow "friend" and "enemy" in relations |

- The first and the fourth differ. In the first, content is added with existing representations. In the fourth, that representation does not exist, so the screen must change. "Are the tools enough?" in 007 section 2 is the fourth.
- The arm in section 2 is between the first and the fourth. Attaching an arm to a character drawn as one circle extends the representation a little. The person does not need to choose which case it is. The AI shows what it is fixing (008 section 2), and the person sees the result on the screen.
- In the fourth case, how the person and the AI decide to extend the screen's representation, and whether an extended representation is also used in other work, are not decided yet.

## 5. What remains in history

The history of 999 section 3 is used as is. This document adds three things.

- **A result is made at one point of history.** For each result, keep which point's concept screen it was made from. Then you can know that "there was no arm when this result was made".
- **What is picked from the result is a change in history.** Which part of which result was pressed, what the person said, and what was created or changed on the concept screen as a result, are kept together.
- **Extending the screen's representation is also a change in history.** This is the fourth case in section 4.

Written in a shape for reading, it looks like this.

```jsonc
[
  { "지점": "h5", "누가": "AI", "일": "결과물 만들기",
    "결과물": "img1", "만든 화면": "h4" },
  { "지점": "h6", "누가": "사람", "일": "결과물에서 집기",
    "결과물": "img1", "선택": "철수의 왼팔 부분", "말": "이 팔을 내려",
    "생긴 것": [ { "id": "n7", "그림": "팔", "붙은 node": "n1" } ] },
  { "지점": "h7", "누가": "AI", "일": "화면 고치기",
    "바뀐 것": [ { "id": "n7", "값": "내린 팔" } ] },
  { "지점": "h8", "누가": "AI", "일": "결과물 만들기",
    "결과물": "img2", "만든 화면": "h7" }
]
```

(The Korean keys and values above are sample data kept as written. In order, the keys mean: point, who, job, result, screen it was made from, selection, words, what was created, drawing, attached node, what changed, value. "사람" means person, "결과물 만들기" making a result, "결과물에서 집기" picking from a result, "화면 고치기" fixing the screen, "철수의 왼팔 부분" the left arm part of Cheolsu, "이 팔을 내려" lower this arm, "팔" arm, "내린 팔" lowered arm.)

- n1 is Cheolsu's circle, and n7 is the arm created at h6 through the result.
- img1 was made from the screen at h4, and img2 from the screen at h7. Check together whether the arm is lowered in img2.
- How to write which extent "the left arm part" of img1 covers is not decided (008 section 5).

## 6. Experiment

Done with a scene picture, in the same shape as the novel experiment in 008 section 6.

1. Put one camera and two circles (Cheolsu, Younghee) on the concept screen, and attach "Cheolsu walks to Younghee" as a movement.
2. The AI makes a result picture.
3. The person presses Cheolsu's arm in the picture and says "lower this arm".
4. See whether an arm node appears on the concept screen attached to Cheolsu's circle, and whether the other joints stay as they were.
5. Make the result again. See whether the arm is lowered in the new picture.
6. Give a new AI session only the concept screen and have it make the result. If the arm is lowered even without the conversation log, what was shared stayed on the concept screen.

Item 6 is the test of this document. Pictures and text come out differently every time they are made, so we do not check whether the same result comes out. We check whether, even when made from the concept screen alone without the conversation log, what is on the concept screen (the lowered arm) is kept.
