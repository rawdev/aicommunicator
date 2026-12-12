# Task Tree manual

This is the full manual for the Task Tree (`aic.plan`) screen. Both you and AI read it. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and AI reads it with `read_plugin_manual`.

## What this screen is for

You give a rough outline in your own words, AI breaks it down into branches of an action plan, and AI attaches questions only where you need to decide. At the top is the result you want (the goal) and the conditions to keep. Below it, sub-goals and tasks continue as branches.

This screen solves two problems. First, when AI asks you about every detail, you end up writing the action plan yourself. Second, when questions pile up in the chat one after another, you have to remember which work each question is about and what the answer changes. In Task Tree, AI writes down the method and a short reason for the details it can decide itself and goes ahead. Only what you alone can decide becomes a question on that branch. Answers stay on the question cards, so a new AI conversation does not ask the same question again.

If you only want to split ideas lightly, the Tree (`aic.tree`) screen fits better. Use Task Tree for a plan with task status, questions and answers, dependencies, and result checks.

## What is on the screen

The screen starts simple so the work gets most of the space. Things that do not always need to be visible sit behind icons or in folded panels. Hover over an icon to see its name.

- **Goal panel**: The goal name is at the top. Press ▸ before the name to show the aim and conditions. If there are questions waiting for an answer, questions for AI to decide, or branches in progress, small chips gather in one line below it: "Waiting for answer: (question)", "AI to decide: (question)" and "In progress: (branch)". Press one to unfold the tree to that place.
- **Icons at the right of the goal line**: Expand all, Collapse all, the Record button (a red dot in a white circle), Playback (the panel of recordings and playback sequences), What the marks mean (?, only shown when there are changes not settled yet), and the change history panel. While the panel is closed, a dot appears on the change history icon when another participant adds a new entry, and a count appears when there are items removed by AI or hidden notices. So you know something new arrived without opening the panel.
- **Always shown above the tree**: Things you need to see at a glance are never hidden. "Read-only" appears when this is not the screen being edited, conflicts appear when you need to pick a side, and notices appear when the core has any. You can hide notices with [Hide]. Hidden notices are in the change history panel, and [Show above the tree] brings them back.
- **Tree panel**: Each branch line has a fold toggle, a drag handle (⠿), the name, a status selector, marks, and a ⋯ menu. The branch id (like `t3`) shows next to ⋯ when you hover, and it is also at the top of [Details] as "Id t3". Questions are yellow cards under their branch, and an answered question is folded into one line with the question and the answer.
- **Box for telling AI**: When you select a branch or a question, a box appears right below the goal panel, above the tree. When you scroll down the tree, it stays at the top of the screen. It disappears when nothing is selected. See "Pointing AI to a branch or question" below.
- **Change history panel**: It starts hidden and opens on the right when you press the change history icon. It holds the change history, items removed by AI, and hidden notices.
- **Playback panel**: It starts hidden and opens on the right when you press the Playback icon. It lists the playback sequences and the recordings. See "A picture that plays by itself" below.
- **While recording**: A red bar stays at the top of the tree, every branch line has a focus icon, and a small picture of the frame being recorded sits at the bottom right. Press ▾ on the small picture to fold it.
- When the window is narrow, the change history panel and the playback panel move below the tree. On screens without a mouse, the ⋯ menu is always visible and you see the branch id in [Details].

When you first open the screen, only the first level under the goal is unfolded, plus branches that are in progress or have a question waiting for an answer. What you fold, unfold and open stays only on your screen and is not saved. AI reads everything, whatever is folded.

### Marks next to a branch

| Mark | Meaning |
| --- | --- |
| Blue background | The status is "In progress" |
| Line through the name | The status is "Done" |
| Waiting for answer | A question without an answer is making this branch wait |
| AI to decide | A question you left to AI with "AI may decide" is making this branch wait |
| ⇠ N | This branch needs the results of N branches first (dependency). Hover to see their names |
| N question(s) folded | N questions waiting for an answer are in the folded part below |
| Yellow dot (Folded part changed) | A branch or question folded below has a change by another participant that is not settled yet |
| Blue dot (Details changed) | A result, dependency or link to another screen of this branch has a change that is not settled yet |
| Blue outline | You selected it to tell AI about it |
| New, Edited, Moved | Another participant changed it and it is not settled yet. Press [Edited] to see the text before the change |

## Working with the goal

| Feature | What you do | What AI does |
| --- | --- | --- |
| Create the goal | In empty work, press [Write the goal], write the goal and conditions, then press [Create]. You can also just tell AI | Leave out `parent` in `task.add` and give `title`, `aim`, `conditions`. Write them as you understood the person. There is only one goal |
| Rename the goal | Press the goal name to open an input. Edit it, then press Enter or click outside to save | Give the goal id and a new `title` to `task.update` |
| Edit the aim and conditions | Press ▸ before the goal name to unfold, press [Edit], change the two fields and press [Save]. In these two fields Enter adds a new line | Give `aim` and `conditions` to `task.update` |

When the goal changes, AI checks the branches below again and tells you which branches it changed and which it kept. The goal cannot be removed or moved. For a different goal, add another Task Tree instance.

## Working with branches

| Feature | What you do | What AI does |
| --- | --- | --- |
| Add a branch below | In the branch's ⋯ menu, press [+ Branch below], write a name and press Enter | Give `parent` and `title` to `task.add`. It can also give `method` (the chosen method and a short reason), `aim`, `conditions` and `status`. To add under a branch made in the same request, use the `$name` given with `as` as `parent` |
| Rename | Press the name to open an input. Enter or clicking outside saves, Esc cancels | Give `task` and a new `title` to `task.update`. The id stays the same |
| Change the status | Choose To do, In progress or Done in the selector next to the name | Give `todo`, `doing` or `done` as `status` in `task.update` |
| Edit the aim, conditions and method | Press [Details] in the ⋯ menu, press [Edit], change the three fields and press [Save] | Give only the fields to change to `task.update`. Empty text clears the field |
| Move under another branch | Drag ⠿ and drop it on the middle of another branch | Give `task` and a new `parent` to `task.move` |
| Change the order among siblings | Drag ⠿ and drop it on the top or bottom edge of another branch, or press [↑ Move up] or [↓ Move down] in the ⋯ menu | Give the same `parent` and `after` (the id of the sibling before, `null` for the front) to `task.move` |
| Move out one level | Press [← Move out one level] in the ⋯ menu. The branch goes right after its parent | Give the grandparent branch as `parent` and the parent as `after` to `task.move` |
| Remove a branch | Press [× Remove branch] in the ⋯ menu. It changes to "Remove?", and you must press it again within 3 seconds | Ask the person first, then send `task.remove` |
| Fold and unfold | Press ▾ or ▸ before a branch. The Expand all and Collapse all icons at the right of the goal line change everything at once. Press the line of an answered question to unfold it, and ▾ before the card folds it again | This only changes your screen, so AI has nothing to do |
| See details | Press [Details] in the ⋯ menu to show the aim, conditions, method, dependencies, results and links to other screens | All of it is in the text of `read_concept` |

When you remove a branch, the branches below it, their questions, options, results and links to other screens, and the dependencies connected to those branches are removed with it. If another question was waiting on that branch, the branch is taken out of its waiting list.

Being higher in the tree does not mean doing it first. Nesting (which branch something is under) and the order of work are different things. Only dependencies, described below, show the order of work. The order among siblings is just the order they are shown in.

## Working with dependencies

A dependency is a connection that says "this branch needs the result of that branch".

| Feature | What you do | What AI does |
| --- | --- | --- |
| Add a dependency | Under "Needs first" in [Details], choose a branch in the "+ Branch needed first" selector | Give `from` (the waiting branch), `to` (the branch needed first) and `note` (why it is needed) to `dep.add` |
| Edit the note | Not on the screen. Tell AI | Give `dep` and `note` to `dep.update`. If the ends change, it is a different dependency, so use `dep.remove` and `dep.add` |
| Remove a dependency | Press [×] on that line twice | Send `dep.remove` |

[Details] also shows "Waited on by". Dependencies are not added between an ancestor and a descendant, because the parent already includes the child's result. A dependency that would go round in a loop (a cycle) is rejected.

## Working with questions and options

A question is a card attached to a branch. The card has the question, why (the reason AI cannot decide it itself), the impact, the waiting branches, and the options with AI's recommendation. Unlike a branch, a question is not work to do, and options are not sub-tasks to do at the same time.

| Feature | What you do | What AI does |
| --- | --- | --- |
| Attach a question | In a branch's ⋯ menu, press [+ Question], write the question, why, impact and options (one per line), then press [Attach]. The waiting branch is that branch | Give `task`, `text`, `why`, `impact`, `options` (`[{ title, detail }]`), `recommend` (the position of the option, from 0) and `blocks` (a list of waiting branch ids; the attached branch if left out) to `question.add` |
| Answer by choosing an option | Press [Choose this] on the option you want | When the person answers in the conversation, put it into the tree by giving `choice` (the option id) to `question.answer` |
| Write your own answer | Press [Write your own answer], write it, then press [Answer] or Enter. Shift+Enter adds a new line | Write it in `text` of `question.answer`. If the person chose an option and added words, give both `choice` and `text` |
| Leave it to AI | Press [AI may decide]. The card turns purple and shows "AI to decide" | For a question left to it, AI writes `delegated: true`, the chosen `choice` and the reason `text` with `question.answer`. The card then shows "AI decided, you left it to AI" |
| Change the answer | Press [Switch to this] on another option, or edit your words with [Edit answer] | Send `question.answer` again |
| Ask again | Press [Ask again], write what changed, then press [Ask again] | Give `reason` to `question.reopen`. The answer is cleared and the old answer stays in the history |
| Edit a question | Not on the screen. Tell AI | Edit `text`, `why`, `impact`, `recommend` (an option position or option id) and `blocks` with `question.update` |
| Add an option | Press [+ Option] on the card, write the name and details, then press [Add] | Give `question`, `title` and `detail` to `option.add` |
| Edit an option | Not on the screen | Send `option.update` |
| Remove an option | Press [×] on the option twice. The option chosen as the answer cannot be removed | Send `option.remove`. Removing the chosen option is rejected until the question is asked again |
| Remove a question | Press [×] on the card twice | Send `question.remove`. As a rule, answered questions are kept |

An answered question is folded into one line with the question and the answer. Press it to show the reason, options, [Edit answer] and [Ask again]. It stays unfolded while you are editing it or while it has a conflict. The card of an answered question does not show "Waiting branches". That information stays in [Details] of the attached branch as "Waits for the answer to". When a question is asked again, the card shows "Asked again because".

A question about a fact only you know (where the room is, what you have at home) has no options. Answer it with [Write your own answer].

## Working with results

A result is the outcome of the work, connected to a branch. Write what was done and where it is, and check whether it matches the intent.

| Feature | What you do | What AI does |
| --- | --- | --- |
| Add a result | Press [+ Result] in [Details], write the result and a note, then press [Add] | Give `task`, `text`, `check`, `note`, and `artifact` if there is an output, to `result.add` |
| Choose whether it matches the intent | Choose Not checked, Meets, Partly or Differs in the selector before the result line. Meets is green, Partly is blue and Differs is red | Give `unchecked`, `meets`, `partial` or `differs` as `check` in `result.update`. For partial, write what is left in `note` |
| Edit the result text | Not on the screen | Edit `text` and `note` with `result.update` |
| Remove a result | Press [×] on the result line twice | Send `result.remove` |

A branch does not become done by itself when all the branches below it are done. AI sees the line "All sub-branches are done. Check whether the aim is met" at the top of the read, checks whether the aim of the branch above is met, and only then sets it to done. Status and result checks are progress information, not approval.

## Pointing AI to a branch or question

You can point to a branch or a question and tell AI about it without writing its name or id in the conversation.

| Feature | What you do | What AI does |
| --- | --- | --- |
| Select | Press an empty part of a branch line (not the name, the status selector or a button) or of a question card. It gets a blue outline, and a box with [Send] appears below the goal panel. Press with Ctrl, Shift or Cmd held down to add or remove more items. Press the same item again, press [×] in the box, press an empty part of the screen or press Esc to clear the selection | Even before you send anything, `read_selection` shows what you selected now. AI checks with you if it is not sure that "this one" in the conversation means it |
| Send with your words | Write what you want in the box, then press Enter or [Send]. The selection and your words go to AI together, and the box is cleared | `read_selection` shows the selected branches and questions with their path, status, aim, conditions, method, questions, options and waiting branches as they are now, and your words. If something was removed after you sent it, AI sees that it was removed |

The box does not appear while you drag a branch, on a screen that is read-only, or on a core that does not take selections.

## Using it with other screens

One piece of work can hold Task Tree together with other plugins (Tree, Story List, HTML Design and so on). Task Tree points to content in other screens by id instead of copying it.

| Feature | What you do | What AI does |
| --- | --- | --- |
| Link to an item in another screen | Not on the screen. Tell AI | Give `task`, `record` (a record id in another instance, for example `n3`), `label` (the current name of that item) and `note` to `link.add` |
| See it | "Links to other screens" in [Details] shows the id, name and note | To read the current content of the item, read that instance with `instance` in `read_concept` |
| Remove it | Press [×] on that line twice | Send `link.remove` |

The name (`label`) is the name written when the link was made, so it does not follow later changes to the item's name. When the item is removed, the core shows a notice.

AI can only edit the one instance being edited at the time. To edit another screen, switch screens. You propose a switch by pressing an instance name in "이 작업의 화면" (Screens in this work) on the left, and AI answers with `answer_switch`. AI switches with `propose_switch` and writes a `reason`; the switch happens right away without waiting for your agreement. AI switches only when the work you asked for needs that screen. After the switch, your screen shows the "AI 가 고치는 중" (AI is editing) bar with [가져오기] (Take back), and the status line says "AI 가 이 화면으로 옮김(이유)" (AI switched to this screen (reason)). After you take the cursor back with [가져오기] (Take back), AI's switch is rejected; if `switched` in the response is false, the switch did not happen. On a core with the cursor turned off (`AIC_CURSOR=off`), the old behavior applies: [옮기기] (Switch) and [그대로 두기] (Keep) appear at the top of your screen, and the switch happens only when you agree. [보기] (View) only shows the content in the right panel.

If AI notices while working in another screen that the plan needs to change, it leaves a core memo that points to the branch (for example a memo containing `[](t4)`) and edits the plan after coming back to Task Tree. The sample `meeting-outline` shows this flow.

## A picture that plays by itself

The outline can expand, collapse and move the view by itself, in an order you decide. You use it to put a plan that explains itself step by step into a slide.

1. **You record.** Press the Record button at the right of the goal line (a red dot in a white circle), then show what should happen: expand this branch, focus on that one, collapse another. The screen has no zoom, so the focus icon on a branch line stands for zooming in: it moves the frame to that branch and what is shown under it. [Show the whole outline] on the red bar moves the frame back to everything shown. While recording, the dot turns into a red square and the circle's edge blinks red. Press that button (or [Stop] on the bar) to stop. The screen saves the recording with the time of each action.
2. **AI refines.** The finished recording is selected, so write "make this play smoothly" in the box at the top and send it. AI reads the recording and writes a playback sequence: it removes what you opened and closed again by mistake, sets how long each step takes and how long the picture rests, and makes a focus and an expand move together. You can also ask for a sequence in words alone, without recording.
3. **You check and fix.** Open the Playback panel, select the playback sequence and press [Play]. In the same place you change the order of the steps, remove a step, change its length, rename it, and choose between playing once and repeating. You can also tell AI what to change.
4. **You save.** [Save animated SVG] saves one SVG file without scripts. Tick [Transparent background] next to it first if the picture should sit on the slide or page behind it instead of on white. In HTML Slides, put it into a slide with [Insert file]; it starts over each time the slide shows. In any page, `<img src="...">` plays it.

| Feature | What you do | What AI does |
| --- | --- | --- |
| Record | Press the [Record what you expand, collapse and focus] button, a red dot in a white circle. Expand and collapse with ▸ and ▾, Expand all, Collapse all or the chips under the goal, and press the focus icon on a branch line. Press the button again (now a red square) to stop. The recording becomes the selection, so the box to tell AI appears at the top | Reads the recording with `read_selection` or `read_concept` |
| See the frame while recording | The small picture at the bottom right shows what the recording would show now: the branches as they are folded and the area of the last focus. Press its title to fold or unfold it | Nothing |
| Make it play smoothly | With the recording selected, write words such as "make this play smoothly" in the box at the top and press Enter. [Ask AI to refine] on a recording in the Playback panel selects it again and opens the box | Writes a playback sequence with `sequence.add` |
| Play | Open the Playback panel, select a recording or a playback sequence and press [Play]. [Play again] starts it over and [Close] or Esc closes it. A recording plays as it was recorded | Nothing. AI reads the steps as text |
| Use a recording as it is | Select the recording and press [Turn into a sequence as is] | Gives `recording` to `sequence.add` |
| Change the steps | Select a playback sequence. Each step has its length in seconds and the [Move step up], [Move step down] and [Remove step] icons. The button under the list switches between playing once and repeating. [Rename] changes the name | Gives `steps`, `loop`, `hold` or `name` to `sequence.update` |
| Save the moving picture | Select a playback sequence and press [Save animated SVG]. The file name is the goal's name, a hyphen, and the name of the sequence. Tick [Transparent background] next to the button for a file with no background. The box is off at first and keeps your choice while the screen is open | Nothing. You save on the screen |
| Delete a recording or a playback sequence | Select it and press [×] twice | Asks the person first, then `recording.remove` or `sequence.remove` |

What to know:

- The picture is the outline as on the screen, and it shows only the branches: one box per branch with its status mark and name, the goal as a dark box, an amber "? n" mark on a branch with n questions waiting for an answer, and "+n" inside a folded branch for the n branches hidden under it. Questions, options, results, dependencies and links to other screens are not drawn.
- In a playback sequence, `node` and the ids in `folded` are branch ids (like `t3`). Folding a branch hides the branches under it. Folding a branch without branches under it does nothing.
- What counts as folded while recording is every branch that has branches under it and is not unfolded on your screen. Questions you fold or unfold are not recorded.
- A plan can hold several playback sequences (up to 30) and recordings (up to 20), each with a name. Ids look like `sq1` and `rec1`.
- A recording stays after AI makes a sequence from it. Delete it when you no longer need it.
- The moving picture is 1280 by 720 pixels unless AI sets `width` and `height`. It is drawn on a white background, or on none when you tick [Transparent background].
- By default it plays once and stays on the last picture. A program that cannot play it, such as a printed page or a PNG picture, shows the last picture.
- When a branch is removed later, the steps that point to it are skipped, and the step list and the text AI reads say so. The rest still plays. Removing a branch is never blocked by a playback sequence.
- In a recording and in a box target, positions are in layout units with the top left of the goal at 0, 0. To the right and down are positive. Each level of branches is indented by 32.
- Saving the moving SVG needs an AIC version whose screen accepts a view when it saves. On an older version the save button does not appear.
- AI does not save files, but it can look at the pictures with `read_image`: with `view: { "sequence": "sq1" }` it sees the last picture of that sequence, and without a view the whole plan with every branch unfolded, drawn at full size. Adding `"transparent": true` to the view leaves out the white background, for both pictures. AI reads the plan itself as text with `read_concept`, because the picture shows only branch names and status marks. It looks at a picture only after it writes or changes a playback sequence, or when you ask how the picture looks.

The text AI reads lists them like this at the end of a full read.

```text
Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)
- (sq1) Build first: 4 steps, 4.5 s, plays once, 1280x720 pixels
  start: folded (t2) Build it, (t5) Announce it; view all
  1. 0-1s wait 1 s
  2. 1-1.9s view branch (t2) Build it
  3. 1-1.6s unfold (t2) Build it, together with the step before
  4. 1.9-4.5s wait 2.6 s

Recordings (what the person did on the screen; boxes are in layout units with the top left of the goal at 0, 0)
- (rec1) Recording 1: 2 actions over 1.5 s
  start: folded (t2) Build it, (t5) Announce it; view all
  at 0.8s unfold (t2) Build it
  at 1.5s view box x 32, y 55, w 121, h 78 (whole branches inside: (t2) Build it, (t3) Inner work)
```

Write a playback sequence.

```json
[
  {
    "op": "sequence.add",
    "input": {
      "name": "Build first",
      "start": { "folded": ["t2", "t5"], "view": "all" },
      "steps": [
        { "do": "wait", "seconds": 1 },
        { "do": "view", "target": { "node": "t2", "with": "branch" } },
        { "do": "unfold", "node": "t2", "together": true },
        { "do": "wait", "seconds": 2.6 }
      ]
    }
  }
]
```

Change only what changes. Fields you leave out stay as they are, and `steps` replaces the whole list.

```json
[{ "op": "sequence.update", "input": { "sequence": "sq1", "loop": true, "hold": 3 } }]
```

### The shape of a playback sequence

This is the guide AI follows. It is the same text for every screen that plays by itself. Where it says node, read branch.

```text
Playback sequence: a mind map or tree that plays by itself, as a list of steps that run one after another.

Shape:
{ "start": { "folded": [ids folded at the start], "view": target },
  "steps": [ step, ... ],
  "loop": false,
  "hold": 2 }
"loop": true plays again from the start after resting "hold" seconds on the last picture. Without it the picture plays once and stays on the last picture.

Steps:
- { "do": "unfold", "node": id } shows what is under that node. The new nodes come out of it and fade in, and the lines grow with them.
- { "do": "fold", "node": id } hides what is under that node. The nodes go back into it and fade out.
- { "do": "view", "target": target } moves the view.
- { "do": "wait", "seconds": n } keeps the picture still.
Unfold, fold and view also take "seconds" (default 0.6 for unfold and fold, 0.9 for view), "ease" ("linear", "ease-in", "ease-out" or "ease-in-out", the default) and "together": true, which starts the step at the same time as the step before it instead of after it ends. Unfold and fold steps that start together move as one change, with the ease of the first and the longest of their lengths. Only one view step may run in such a group.

Targets:
- "all": everything shown at that moment.
- { "node": id, "with": "node" }: that node alone.
- { "node": id, "with": "branch" }: that node and everything shown under it. "branch" is the default.
- { "box": { "x": n, "y": n, "w": n, "h": n } }: a fixed area in layout units, as a recording writes it.
A node target and "all" keep fitting the view when later steps unfold or fold. A box stays where it is.

Limits: at most 200 steps, 600 seconds in all (with "hold"), and 0.05 to 60 seconds for each step. Unknown fields are refused. A step whose node no longer exists is skipped and reported, not refused.

When you turn a person's recording into a sequence:
- Remove what the person opened and closed again right away, and view moves they undid. Keep what they meant to show, in their order.
- Move the view to a node before you unfold it, or give the unfold "together": true right after the view step so the two move as one.
- Replace box targets with node targets wherever a node or a branch covers the same area. A node target still fits after the work changes.
- The more new text a step shows, the longer the wait after it: about one second for every three or four new nodes, so people can read them.
- Most steps take 0.4 to 1.2 seconds. Keep waits between 0.5 and 3 seconds.
- End on the picture that should stay. A printed copy or a still picture shows the last state.
```

In `sequence.add` and `sequence.update`, give `start`, `steps`, `loop` and `hold` as separate fields of `input`, next to `name`. When a sequence is wrong, the operation is rejected with one sentence that says which field is wrong and what it must be.

## How you work together

1. You say what you want to achieve and the conditions that matter. AI writes the goal, aim and conditions as it understood them. You check on the screen whether AI understood correctly.
2. AI breaks down the first action plan into branches in one request. For details it can decide itself, it writes the method and a short reason in `method`, and it makes research branches for what it can learn by reading material or testing. It attaches questions only where you need to decide, and lists the waiting branches.
3. You answer on the question cards: choose an option, write your own answer, or leave it to AI. You can also move, remove and rename branches at any time.
4. AI reads your changes with `read_changes` and fixes the branches affected by your answers in the same request. For questions left to it, AI chooses and writes its reason. AI does not go ahead on branches waiting for an answer; it works on other branches meanwhile.
5. Finished work is connected to its branch as a result and checked. Text to keep, such as a draft or a calculation, goes into the core memo box; when the result points to it, you can read it in the memo box.
6. When the goal or conditions change, AI checks the plan below again. If an answer needs to be given again because the grounds changed, AI writes what changed with `question.reopen` and asks again.

## What to ask the person first

- Anything where the plan depends on the person's taste, goal or limits (budget, what counts as fair, things the family decides). Ask with a question card.
- Facts only the person knows (places, things they have, dates). Ask without options.
- Removing a branch, because the branches, questions and results below it are removed too.
- Asking an answered question again. Ask only when you can write why you are asking again.

Some things AI decides without asking: the detailed method within a settled goal, what can be learned by looking it up, and what can be calculated. AI decides them and leaves the reason in `method`. A question that only says "What should I do?" is not attached.

## The text AI reads

`read_concept` writes summary lines at the top and the tree, indented, below them.

```text
Questions waiting for an answer: (q2) Which room is it, and from what time can we use it? (branch t6, waiting branches t7, t8)
AI to decide (the person left it to AI): (q3) Should the four books mix genres? (branch t2, waiting branches t5)
In progress: (t3) Make a list of candidate books for grades 3 and 4
All sub-branches are done. Check whether the aim is met: (t9) Take sign-ups

Goal (t1) Run four children's reading classes in the summer break [to do]
  Aim: ...
  Conditions: ...
- (t2) Choose a book for each class [to do]
  Method: ...
  Question (q3) Should the four books mix genres? [left to AI, AI to decide]
    Option (o4) Two story books and two nonfiction books [recommended]: ...
  - (t3) Make a list of candidate books for grades 3 and 4 [done]
    Result (rs1) [partly] Wrote a draft list of candidates in a memo
      Note: Only the topics of the nonfiction books are decided
```

After a branch line, the brackets hold the status and "waiting for answer" or "AI to decide". A dependency appears as "Needs first (dp1): (t5) Choose four books [to do]", and a link to another screen as "Link to another screen (lk1): n1 \"name\"". Your own changes that are not in the shared history yet carry ` *`.

A full read ends with the playback sequences and the recordings, if there are any (see "A picture that plays by itself"). A narrowed read leaves them out.

To read just one branch of a large plan, give a branch id as `scope` in `read_concept`. You then read that branch and everything below it, the names, aims and conditions of the branches above it up to the root, the questions on them, and one line for each branch connected by dependencies.

`scope` also takes the ids of questions, options and results, and one list can mix them with branch ids. A question comes with its state, all its options and its branch; an option with its state, its question and its branch; a result with its branch. The rest of the branch does not come with them, and what a branch in the list already shows is not repeated. Other ids (dependencies, links to another screen, playback sequences and recordings) are rejected. A link between records (`core.link.add`) can point to the same ids.

The result summary of `apply_operation` and `read_changes` show the ids of new branches and questions (for example `Branch added (under t9): Draw lots and announce the results`). The ids of options or results the person made on the screen appear under the new records in `read_changes`.

The plugin writes these labels and summaries in English. What AI writes into the work (names, questions, options, results) follows the language the person uses.

## Operations at a glance

| Operation | Input | What it does |
| --- | --- | --- |
| `task.add` | `parent` (leave out for the goal), `after`, `title`, `aim`, `conditions`, `method`, `status` | Makes a branch |
| `task.update` | `task`, `title`, `aim`, `conditions`, `method`, `status` | Edits only the given fields |
| `task.move` | `task`, `parent`, `after` | Moves a branch. It cannot move under itself |
| `task.remove` | `task` | Removes a branch and everything below it. The goal cannot be removed |
| `dep.add`, `dep.update`, `dep.remove` | `from`, `to`, `note` / `dep`, `note` / `dep` | Adds a dependency, edits its note, removes it |
| `question.add` | `task`, `text`, `why`, `impact`, `options`, `recommend`, `blocks` | Attaches a question with its options at once |
| `question.update` | `question`, `text`, `why`, `impact`, `recommend`, `blocks` | Edits a question |
| `question.answer` | `question`, `choice`, `text`, `delegated` | Writes the answer. At least one of the three is required |
| `question.reopen` | `question`, `reason` | Asks again |
| `question.remove` | `question` | Removes a question and its options |
| `option.add`, `option.update`, `option.remove` | `question`, `after`, `title`, `detail` / `option` | Handles options |
| `result.add`, `result.update`, `result.remove` | `task`, `text`, `artifact`, `check`, `note` / `result` | Handles results |
| `link.add`, `link.remove` | `task`, `record`, `label`, `note` / `link` | Links to an item in another screen |
| `sequence.add` | `name`, `start`, `steps`, `loop`, `hold`, `width`, `height`, or `recording` instead of `start` and `steps` | Writes a playback sequence. A step whose branch does not exist is skipped and reported |
| `sequence.update` | `sequence`, and any of `name`, `start`, `steps`, `loop`, `hold`, `width`, `height` | Changes only the given fields |
| `sequence.remove` | `sequence` | Removes a playback sequence. Files saved from it stay |
| `recording.add` | `name`, `start`, `events` | Saves what the person recorded. The screen sends it |
| `recording.remove` | `recording` | Removes a recording. Ask the person first |

This example breaks down a first plan in one request.

```json
[
  { "op": "task.add", "as": "$goal", "input": { "title": "Run four children's reading classes in the summer break", "conditions": "90 minutes each, four in total" } },
  { "op": "task.add", "as": "$signup", "input": { "parent": "$goal", "title": "Take sign-ups" } },
  { "op": "task.add", "as": "$flyer", "input": { "parent": "$signup", "title": "Make a flyer", "method": "One page, written for parents" } },
  { "op": "question.add", "input": { "task": "$signup", "text": "If more than 15 children sign up, how should we choose?", "why": "It is the library's policy, so AI cannot decide it", "impact": "The sign-up period and announcement date on the flyer", "options": [{ "title": "First come, first served" }, { "title": "Draw lots" }], "recommend": 0, "blocks": ["$flyer"] } }
]
```

This example shows AI answering a question the person left to it.

```json
[
  { "op": "question.answer", "input": { "question": "q3", "choice": "o4", "delegated": true, "text": "Chose the recommended option because nonfiction classes connect easily to craft activities" } }
]
```

## Change history and changes not settled yet

- The change history panel (open it with the change history icon at the right of the goal line) shows one summary line per revision (how many of what, and what was done). Press a line to see each change, and press [Show older] to see earlier entries. "Not settled" means the change is not in the shared history yet.
- AI's changes are settled up to what you have seen when you do your next action. Until then they carry a "New", "Edited" or "Moved" mark, and pressing [Edited] shows the text before the change. Pressing the What the marks mean icon (?) shows this explanation above the tree. Items removed by AI gather under "Removed by AI" in the change history panel, and when the panel is closed the icon shows their count.
- When you and AI change the same thing in different ways, a conflict card appears. Look at both texts and press [Keep mine] or [Keep (their name)]. The change on the side you did not pick is cancelled as a whole, and the card says what will be cancelled.
- Your changes are not merged into AI's tree until AI sends its next request either; they are in the changes by other participants at the end of `read_concept` and in `read_changes`. If your answer is there, that is the current answer.
- When this is not the screen being edited, a read-only line appears at the top and the edit buttons are hidden. While AI is editing and holds the cursor, "Read-only for now." appears and the edit buttons are hidden too. You can edit again after pressing [가져오기] (Take back) at the top of the host screen or when AI finishes.

## Common problems

- **Tried to make a second goal.** There is only one goal. If it already exists, give `parent` to `task.add`. For a different goal, add another Task Tree instance.
- **Put an option id in `recommend` of `question.add`.** Options have no ids yet at that point, so give the position in `options` (from 0). `question.update` accepts both the position and the option id. A question without options takes no `recommend`.
- **The person answered, but AI's read still shows "no answer".** The person's changes are merged when AI sends its next request. If there is nothing else to do, merge them with an `apply_operation` with empty `steps`. Do not ask again.
- **Guessed the base revision.** Changes the person made in between are not merged and stay pending. Get the base with `read_concept` before an operation, and use the revision from the previous response as the next base.
- **Pointed to a branch made in the same request with `[](t13)` in a memo.** Marks in a memo can only point to items that already exist, so the whole request is rejected. Make the branch first and write the memo in the next request, or write the branch name as text.
- **Connected a dependency the wrong way round.** `from` is the waiting branch and `to` is the branch needed first. The summary reads "first (to), then (from)".
- **A branch chosen in "+ Branch needed first" on the screen was rejected.** The selector also lists branches that already wait for this branch. Choosing one of them would make the dependencies go round in a loop, so it is rejected and the reason shows briefly at the bottom of the screen.
- **Tried to add a dependency between an ancestor and a descendant.** It is rejected, because they are already nested.
- **Tried to remove the option chosen as the answer.** It is rejected. Ask again with `question.reopen` first.
- **Made branches for both options.** Options are not sub-tasks. Make branches only for the work of the chosen option.
- **Set a branch to done because all the branches below it are done.** Check that its aim is met before changing it.
- **An operation on another screen was rejected.** It is not the instance being edited. Switch screens first, then send it.
- **Pressed Enter in the aim or conditions field and it did not save.** In multi-line fields Enter adds a new line. Press [Save]. Name and answer fields save with Enter.
- **Tried to edit question text, option text, result text or a dependency note on the screen.** The screen has no button for these. Ask AI to edit them.
- **A recording is not yet a smooth picture.** It plays what you did, with your pauses cut to at most 3 seconds. Ask AI to refine it, or fix the steps yourself.
- **A step that names a branch that does not exist is skipped, not rejected.** The summary of the operation lists the skipped steps. Check the ids if a step you wrote is skipped.
- **Only one step of a group that starts together may move the view.** Put the unfold after the view step with `"together": true`.
- **Questions and results are missing from the moving picture.** The picture shows only the branches. Write what matters into the branch names, or show the details in another slide.

## Samples

The samples listed under `samples` in the manifest are records of real work done with this screen. You read them with [예제 읽기] (Read sample) in the plugin window, and AI reads them by giving `sample` to `read_plugin_manual`. All three were made on a separate temporary core, and AI also played the person by pressing the real screen. The records themselves are in Korean, the language used in that work.

- `reading-class`: A full round from a rough outline to a plan, three ways of answering (choosing an option, writing your own answer, leaving it to AI), results and checks, and asking a question again after a goal condition changed. It also keeps the moment when AI guessed the base, so the person's answer was not merged, and then merged it with an empty request.
- `kimchi-day`: The person drags branches on the screen, moves them out a level, edits names and the goal, adds and chooses an option, adds and removes branches, and connects a dependency. AI follows that shape, and asks a new question about a shortage it found (kimchi containers) while applying an answer.
- `meeting-outline`: Uses Task Tree and Tree (`aic.tree`) in one piece of work. AI switches screens to write an outline in Tree, leaves a core memo about what to change in the plan, comes back to apply it, and points to an outline node with `link.add`.
