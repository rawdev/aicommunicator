# AI task tree: a concept screen that leads from an outline to an execution plan

> English translation of [the Korean original](../../ko/plugins/task-tree.md). The Korean file is the source.

- Written: 2026-11-03
- Idea: rawdev
- Summarized by: Codex / Astra
- This document records the problem and idea rawdev described, and adds an initial structure for solving it with a screen. Detailed behavior and implementation order are reviewed in later design work.

## 1. Starting point

The person draws the overall outline of a task, and the AI must turn that outline into a concrete execution plan. But if the AI asks the person every time it has to decide a detail, the person ends up building the execution plan in its place. rawdev felt this burden in real use when working with several AIs, especially Opus.

When questions pile up one after another in the chat window, the person also has to remember again where each one belongs in the whole task, why it must be decided now, and what changes with each choice.

If the task is laid out as a tree and the conversation follows its branches, the person can keep the overall outline while stepping in to judge only the parts that need it. The AI continues the work by making the rest concrete.

## 2. A shared concept screen

At the top of the screen are the result the person wants to achieve and the important conditions. Below that, the AI lays out sub goals, execution plans, needed questions and alternatives. The person folds and unfolds branches to move between the whole and the details.

```text
개발자들이 개념 화면을 추가하고 공유할 수 있게 한다
├─ 플러그인을 만들 수 있게 한다
│  ├─ 공통 연결 방식 정리
│  ├─ 작은 예제 플러그인 만들기
│  └─ 작성자가 스스로 확인할 검사 준비
├─ 플러그인을 공유할 수 있게 한다
│  └─ 공유 범위는 어디까지인가? ← 사람이 정할 방향
│     ├─ 설치 파일을 공유한다
│     └─ 검색과 배포 공간까지 제공한다
│        각 대안에 AI의 추천 이유와 작업 범위를 표시
└─ 다른 개발자가 실제로 써 보게 한다
   ├─ 설치부터 첫 화면까지 확인
   └─ 막힌 부분을 모아 앞의 계획을 수정
```

(The sample tree above reads, in English: "Let developers add and share concept screens", with branches "Let them make plugins" (organize the common connection method, make a small example plugin, prepare checks authors can run themselves), "Let them share plugins" (the question "How far should sharing go?", a direction for the person to decide, with alternatives "share install files" and "also provide search and a distribution space", each showing the AI's reason for recommending it and the work scope), and "Have other developers actually try it" (check from install to the first screen, collect where they got stuck and revise the earlier plan).)

The items and alternatives in this example are for explanation. They do not newly decide AIC's development order or distribution scope.

Pressing a question shows not only that question but also **which goal it came from and which branches change depending on the choice**. The person can answer the question, fix a goal further up, or hand over the scope by saying "you decide this much".

## 3. The AI makes the execution plan

If the tree becomes a screen that increases the number of questions, it does not solve the original problem. The AI first makes a plan it can carry out within the current goals and conditions, and picks out the parts where a question is needed.

| Situation | What to do on screen and in conversation |
| --- | --- |
| The AI can choose the detailed method within a decided goal | The AI writes the method with a short reason and proceeds. It does not hand the choices to the person every time |
| It can be found out by reading material or testing | Make the research or test a sub task. Do not ask the person to find the answer |
| The plan changes depending on the user's taste, goal or allowed scope | Attach a question to that branch and show the AI's recommendation, the differences between alternatives and their effects together |
| A certain branch is waiting for an answer | Mark the work that depends on that decision, and continue with other branches that can proceed independently |

When the AI asks, it does not just write "What should I do?". The goal as it currently understands it, why it is hard to decide by itself, and the recommended direction and its effects should come through briefly. The person must also be able to write a direction the AI did not offer.

What has already been answered is reflected in the tree, and the same question is not repeated. When a higher goal or the grounds change and a new judgment is needed, the AI explains what changed. Unanswered questions stay in place, but work that truly needs an answer is not carried out with a made up answer.

This division of roles is meant to reduce needless asking back. It does not change existing rules that protect user permissions or the person's changes.

## 4. The flow of talking along one branch

1. The person states the overall goal and important conditions.
2. The AI puts the outline it understood and a first execution plan in the tree. The person checks whether the whole matches what they had in mind.
3. The AI makes the branches it can take on concrete and proceeds. There is no need to expand every detail to the end in advance.
4. Points that need the person's judgment appear as questions on the relevant branch. The person points at that spot and talks.
5. When an answer comes in, the AI fixes that plan and the affected branches together. The answer to the question does not remain only in the conversation record.
6. Execution results are linked to that task. If a result differs from the intent, go back to that branch or a higher goal and fix it.

At any step, the person can create new branches, merge them, move them elsewhere, or explain again from the higher goal. The breakdown the AI made first does not become the only right answer for the task.

## 5. Information needed on screen

At first, it is enough to see the overall outline, the branch currently being worked on, and the points that need the person's judgment. The remaining details are read by expanding. Even on a folded branch, a mark remains showing that there is a question waiting for an answer or the effect of a higher change.

For each task, the person can see its name, what it aims to achieve, the conditions to keep, the method the AI chose with a short reason, and linked outputs. For a question, they can see why it is asked, the alternatives, the recommendation, and the scope that changes depending on the answer. In the change history, the person's input and the parts the AI made concrete are told apart.

Containment of tasks and execution order are kept apart. Being higher in the tree does not by itself mean running first. When the result of another branch is needed, that dependency is expressed as a link. The same task is not copied into several branches to be managed differently; the same target is referenced.

Alternatives are also kept apart from sub tasks that must be done together. Showing two alternatives side by side does not mean running both. Whether something is running or waiting for an answer is task progress information, and it does not create a new approval state shared across AIC.

## 6. The AI reads the same tree

When the AI works on a certain branch, it must be able to read not only the content of that branch but also the higher goals and conditions, related questions and answers, other linked tasks, and the changes since it last read. Folding on screen must not make conditions the AI needs disappear.

When a higher goal changes, lower plans that may be affected are checked again. The whole goal is not marked as achieved just because sub tasks are finished; whether the results meet the higher purpose is checked.

This tree expresses a plan and the grounds for judgment to be reviewed together. Not every internal thinking step of the AI needs to be recorded. It leaves explanations a person can understand and fix.

## 7. Relation to AIC plugins

This screen is handled as a concept screen plugin for AI work. The goals, tasks, questions and so on shown in the tree are defined, once the screen is settled, as targets for operating that screen. The common core is not changed to express every task as a tree.

The logic module needs operations that express adding, moving and splitting branches, applying questions and answers, choosing alternatives, references between tasks, and linking outputs. The concrete record structure and operation names will be decided after testing the screen flow. The basic containment relation must have no cycles, and a target's id must be kept when a branch is moved or renamed.

It can be used together with other plugins, such as story or scene editing, in one work. For example, choosing "raise the tension of the arrival scene" in the tree leads to that scene on the story screen, and the result of editing that scene is checked again on the task branch. The content of other screens is not copied into the tree as a separate source; existing targets are referenced. The actual links will be implemented according to the common plugin contract and the support stage.

The plan tree and the flow of history are different things. The tree is how the current work is understood and divided, and history is how that tree and its content changed. Moving a branch does not reorder the time order of history. Running outside tools is left to the existing AI and execution tools, and this screen shares plans, questions and results.

## 8. A small trial

First, check whether the AI makes an execution plan from only a large outline given by the person, and whether the person designs fewer details in its place. Do a task of similar size in an ordinary conversation and on the tree screen, and record the following.

- The number of questions the AI handed to the person though it could have resolved them, and the burden of answering them.
- The time it took the person to understand a question's position and effect and to judge.
- Cases where the AI reduced questions but wrongly assumed the user's intent.
- Whether changing the higher direction leads to changes in related lower plans and results.
- Whether a new AI session reads the tree, does not repeat the same questions, and continues the work.

At first, one round of "give the outline, the AI breaks down the plan, a question and answer on one branch, check the execution result, change the higher direction" is enough. If only the number of questions drops and rework increases, it is not seen as a success.

## 9. Implementation design

2026-11-09, Opus. Following rawdev's decision that "once the design is done, Opus implements it" (2026-11-09), this decides the record structure and operation names that section 7 postponed. The package is `packages/plugin-plan` and the id is `aic.plan`. As in 999 section 3.1, this plugin is not a special plugin either. Fixing the plan is also a plugin switch, and if the plan must change while working in another plugin, the AI leaves a core memo pointing at that branch.

**Guide text is in English (0.1.3, 2026-11-25).** rawdev decided "Make it a rule that all guide text is in English when building plugins" and "Make the prompts all English too", so the manual, the names and descriptions of examples, aiGuide and markGuide, operation descriptions, summaries and refusal sentences produced by the logic, the labels of read_concept, and the screen text were translated into English. The Korean summaries and labels written in section 9 of this document (for example "가지 더함(t9 아래)", "답 기다림") record the meaning, and the actual text is English (for example "Branch added (under t9)", "Waiting for answer"). The aiGuide says that what the AI writes into the work follows the language the person uses. The records inside the example file were left as they are. The name (title) was also changed from "작업 트리" to "Task Tree" by rawdev's decision ("make the title English too", passed on by the core session). In text, other plugins are called by their English names, such as Tree, Story List and HTML Design.

### 9.1 What rawdev decided

2026-11-09, all three as recommended.

| No. | Question | Decision | Reason |
| --- | --- | --- | --- |
| 1 | Should each instance have one tree root, or allow several? | One | The screen in section 2 has one result to achieve and its conditions at the top, and unfolds below it. With several roots, which goal's conditions apply to which branch would have to be decided again. Different goals get one more plan instance (`add_instance`) |
| 2 | Should a question be a kind of branch, or a separate record attached to a branch? | Separate | A question is not work to run, and an alternative is not a sub task to do at the same time (section 5). If they were the same kind, questions and alternatives would mix into calculations like "all sub branches are done". A question has the branch it is attached to, and separately points at the branches waiting for its answer |
| 3 | Should a way to point at targets of other plugins (story scenes and so on) be added now? | Add it now, but point only by id | The core already gives record ids that are unique across the whole work, and raises a notice when the target of a weak reference is removed. So a branch pointing at `s3` with a weak reference works without changing the core. This plugin cannot read records of other instances, so the target's name shows the name written when it was pointed at, and the AI reads that instance with `read_concept`. Showing the target's current name and opening its screen is the "shape of reading" that 999 section 3.1 postponed to the stage 5 detailed design |

What item 3 postponed was partly solved by the core's links (2026-12-11). When the AI makes a link (`lnk1`, [memos, results and work files](../design/memos-and-files.md) section 1 item 9) from a branch to a set of records on other screens, the person sees the targets' current names in the link section of the right panel and clicks one to point at it on its screen, and the AI reads only the targets with `link` of `read_concept`. This plugin's `link` record (`lk`) and its screen did not change, so the name shown on a branch is still the name written when it was pointed at.

### 9.2 record

The owner of every record is the plan instance. The id prefixes were chosen so they do not collide with the story plugin.

| type | Prefix | Content | References |
| --- | --- | --- | --- |
| `task` branch | `t` | `parent` (null for the root), `order`, `title`, `aim` (what it aims to achieve), `conditions` (conditions to keep), `method` (the chosen method and a short reason), `status` | `parent` |
| `question` question | `q` | `task` (attached branch), `order`, `text` (what is asked), `why` (why it is hard to decide alone), `impact` (scope that changes with the answer), `recommend` (recommended alternative id or null), `blocks` (ids of branches waiting for the answer), `answer`, `reopened` | `task`, `blocks`, `recommend`, `answer.choice` |
| `option` alternative | `o` | `question`, `order`, `title`, `detail` (differences and work scope) | `question` |
| `dep` dependency | `dp` | `from`, `to`, `note`. "from needs the result of to" | `from`, `to` |
| `result` result | `rs` | `task`, `order`, `text` (what was done and where it is), `artifact` (an 033 output id, optional), `check` (`unchecked`, `meets`, `partial`, `differs`), `note` | `task` |
| `link` target on another screen | `lk` | `task`, `record` (a record id of another instance), `label` (name when pointed at), `note` | `task`, `record` (weak reference) |

Decisions and reasons:

- **Containment is only `task.parent`.** The id stays the same when the parent changes. `validate` refuses cycles and a second root.
- **Execution order is expressed only by `dep`.** The `order` of siblings is only the display order. Dependency cycles and dependencies between an ancestor and a descendant are refused. A parent already includes its children's results, so a dependency between them would duplicate meaning.
- **`status` has three values: `todo` (to do), `doing` (in progress), `done` (done).** Whether a branch waits for an answer is not stored but computed from the `blocks` of open questions. As in section 5, it is progress information, not an approval state of the core. A parent does not become done by itself when all its sub branches are done. The AI read shows "all sub branches are done; check whether the purpose was achieved" (section 6).
- **The answer is the `answer` field of the question record.** It is `{ choice, text, delegated }`, where `choice` is an alternative id of that question, `text` is a direction or remark the person wrote directly, and `delegated` means it was handed over with "you decide this much". A delegated question shows as "the AI's turn to decide" until the AI writes its choice into the same field. After the AI chooses, `delegated` stays true, so the read shows who decided with "decided by the AI, delegated by the person". The summary at that point is "the AI decided a delegated question", not "answer changed" (section 9.10 item 1). This field is what keeps the answer in the tree rather than only in the conversation (section 4 step 5). Asking again (`question.reopen`) clears the answer and writes what changed in `reopened`. The old answer remains in history.
- **There are four result checks.** `unchecked` (not checked), `meets` (meets it), `partial` (partly achieved), `differs` (differs from the intent). For `partial`, what remains is written in `note` (section 9.10 item 5).
- **Alternatives are not executed.** The AI turns the work of the chosen alternative into branches. Alternatives not chosen stay under the question to show what was not chosen.
- **Answered questions are kept.** They can be removed, but the AI guide says to keep them. The answer must be in the tree so the same question is not repeated.
- **Removing a branch also removes the branches under it, the questions, alternatives, results and other screen targets attached to them, and the dependencies connecting those branches.** They are taken out of the `blocks` of other questions. The number removed is written in the summary.
- **The content of one branch is one record.** If the AI changes the status while the person edits the name, it becomes a conflict on the same record. Splitting out the status would add operations and make the AI err more easily, so it will be split only if conflicts actually happen often.
- **Text fields are plain text.** No markup inside the text is used. To mention another branch, link a dependency or write the id in the text like `(t3)`.

### 9.3 Operations

| Operation | Input | What it does |
| --- | --- | --- |
| `task.add` | `parent` (null for the root), `after`, `title`, `aim`, `conditions`, `method`, `status` | Makes a branch. If a root already exists, null is refused |
| `task.update` | `task`, `title`, `aim`, `conditions`, `method`, `status` | Changes only the given fields. An empty string clears that field |
| `task.move` | `task`, `parent`, `after` | Moves it under another parent or within the same parent. It cannot be moved under itself |
| `task.remove` | `task` | Removes it together with related items by the rules above. The root cannot be removed |
| `dep.add`, `dep.remove` | `from`, `to`, `note` / `dep` | Links and unlinks a dependency |
| `dep.update` | `dep`, `note` | Changes only the note. If either end changes, it is a different dependency, so unlink and link again (section 9.10 item 4) |
| `question.add` | `task`, `text`, `why`, `impact`, `options` (`[{ title, detail }]`; omitted for a question about facts only the person knows), `recommend` (index of the alternative, from 0), `blocks` (the attached branch when omitted) | Makes a question and its alternatives at once |
| `question.update` | `question`, `text`, `why`, `impact`, `recommend` (an alternative index or alternative id, told apart by format), `blocks` | Edits it. It takes an index, so the AI can write it in the order it saw in the read |
| `question.answer` | `question`, `choice`, `text`, `delegated` | Writes the answer. At least one of the three is needed |
| `question.reopen` | `question`, `reason` | Asks again. What changed must be written |
| `question.remove` | `question` | Removes the question and its alternatives |
| `option.add`, `option.update`, `option.remove` | `question`, `after`, `title`, `detail` / `option` | Alternatives. An alternative chosen as the answer cannot be removed before asking again |
| `result.add`, `result.update`, `result.remove` | `task`, `text`, `artifact`, `check`, `note` / `result` | Links an execution result to that branch and records whether it matches the intent |
| `link.add`, `link.remove` | `task`, `record`, `label`, `note` / `link` | Points at a target on another screen by id (section 9.1 item 3) |

### 9.4 Text the AI reads

A full read first gathers, one line each at the top, the questions waiting for an answer, the questions that are the AI's turn to decide, the branches in progress and the branches whose purpose should be checked, and then writes the tree with indentation.

```text
답을 기다리는 질문: (q1) 공유 범위는 어디까지인가? (가지 t3, 기다리는 가지 t3)
하는 중: (t5) 공통 연결 방식 정리

목표 (t1) 개발자들이 개념 화면을 추가하고 공유할 수 있게 한다
  이루려는 것: ...
  조건: ...
- (t2) 플러그인을 만들 수 있게 한다 [할 일]
  - (t5) 공통 연결 방식 정리 [하는 중]
    방법: 032 의 계약을 따른다. 이미 정해져 있어서
    결과 (rs1) [맞음] 032 13절의 시험이 통과함
- (t3) 플러그인을 공유할 수 있게 한다 [할 일, 답 기다림]
  먼저 있어야 할 것: (t2) 플러그인을 만들 수 있게 한다
  질문 (q1) 공유 범위는 어디까지인가? [답 없음]
    이유: ...  달라질 범위: ...
    대안 (o1) 설치 파일을 공유한다 [추천]: ...
    대안 (o2) 검색과 배포 공간까지 제공한다: ...
```

(Since 0.1.3 the actual read text is in English, for example "Waiting for answer". The sample above shows the original Korean layout: a "questions waiting for an answer" line, an "in progress" line, then the goal (t1) with "aim" and "conditions", and each branch with its status in brackets, method, result, "needs first" dependencies, and questions with reason, scope, and alternatives marked [recommended].)

The plugin does not join text by adding punctuation. A result is one line, "result (rs1) [meets] text", and a note, if any, goes on its own "note: ..." line below. Notes for dependencies and other screen targets also go on separate lines below. An answered question gets no "waiting branches" line (the data is kept for asking again). The summary of linking and unlinking a dependency is written without particles, like "first (t7) set the date, then (t11) send the invitation mail" (section 9.10 items 2, 3 and 8).

The `scope` of a narrowed read takes the ids of branches, questions, options and results, and they can be mixed. For a branch it writes that branch and all branches below it, the branches above it up to the root (name, aim, conditions), the questions and answers attached there, and one line for each branch linked by dependency (section 6). For a question it writes all its options, the chosen answer and the name of its branch. For an option or a result it writes that one and the name of its branch, not the rest of the branch (rawdev 2026-12-12, so that core links can point at them). Dependencies, external links, play orders and recordings are not accepted, because they are not content or the branch already shows them. Whether something is folded on screen does not affect reading. My changes not yet in common are marked with ` *` as in the story plugin. The JSON holds all records in lists by kind for the screen to use.

### 9.5 AI guide

Sent out as the describe `aiGuide`. It turns the table in section 3 and the flow in section 4 into guidance.

- Write the outline the person gave into the root's name, aim and conditions. Write it with the meaning you understood so the person can check your understanding on screen.
- Decide detailed methods within a decided goal yourself, write the method with a short reason in `method`, and proceed. Do not ask about things that can be found by reading material or testing; make them research or test branches.
- Ask only when the plan changes depending on the person's taste, goal or allowed scope. With a question, write the reason, alternatives, recommendation, the scope that changes, and the branches waiting for the answer.
- Do not proceed on a branch waiting for an answer with a made up answer. Meanwhile, proceed with other independent branches.
- When the person answers in conversation, move it into the tree with `question.answer` and fix the affected branches in the same request. If they say "you decide", record it as `delegated` and write your choice and reason together.
- Do not ask an answered question again. If a higher goal or the grounds changed and a new judgment is needed, write what changed in `question.reopen`.
- Containment is not execution order. If the result of another branch is needed, link it with `dep.add`. Do not copy the same work into two branches.
- Alternatives are not sub tasks. Make branches only for the work of the chosen alternative.
- Link execution results to that branch with `result.add`, and write in `check` whether they match the intent. Even when all sub branches are done, change the higher branch to done only after checking that its purpose was achieved.
- When a higher goal changes, check the lower plans again, and tell the person in your answer which branches you changed and which you left. The core builds the change record from the operations.
- You may also edit fields the person wrote (conditions, names, remarks in answers) when sorting out contradictions or applying the person's answer. Do not change the meaning, and tell the person you edited them. Do not make edits that only rewrite the person's words in your style. The person sees the text from before your change until your change is confirmed, so they can revert it.
- Attach a question about facts only the person knows without alternatives. In that case there is no recommendation either.
- Do not copy targets on other screens; point at their record id with `link.add`.
- If the plan must change while you are working in another plugin, leave a core memo pointing at that branch, and fix it when the person switches to this screen (999 section 3.1).
- This tree is a plan and the grounds for judgment to review together. Do not write down every step of your thinking.

### 9.6 Screen

- The screen is kept concise, but what must be seen at a glance is shown (rawdev 2026-11-24). The work content uses the screen widely, and explanations, tools and lists that need not always be visible go into icons or collapsed panels. Icon names are in title and aria-label. No features are removed, and hidden things open with one press.
- The root's name is at the top. The aim and conditions unfold from the ▸ before the name and are edited there. Chips for questions waiting for an answer, questions that are the AI's turn to decide, and branches in progress show in one line only when there are any. The tree is below that.
- The icons on the right of the root line are expand all, collapse all, mark explanation (only when there are unconfirmed changes), and the change record panel. The change record panel (change record, things the AI removed, hidden notices) starts hidden. If a new record from another participant arrives while the panel is closed, a dot is put on the icon, and things the AI removed and hidden notices show as counts.
- Text saying the screen is read only, conflicts the person must resolve, and core notices show above the tree. Notices start visible and the person can hide them.
- For the same plugin, the host does not reload the screen when the work changes and only sends change. So the new record dot starts fresh when the instance and root differ.
- At first, only the first level under the root and the path to branches in progress and branches with questions waiting for an answer are expanded. Folding and unfolding are screen state and are not saved.
- Next to a folded branch, the number of questions waiting for an answer below it and a mark that there are unconfirmed changes by other participants remain (section 5). "Changed inside the fold" (yellow dot) is added only when a branch below it or a question attached there changed. If the branch's own results, dependencies or other screen targets changed, "something changed in details" (blue dot) is added. If both, both are added (section 9.10 item 8). The meaning of each dot is in title and aria-label. Dependencies show as "⇠ N" with the names in title. Branch ids show on mouse hover and in details.
- An answered question folds into one line with the question and answer and unfolds when pressed. It stays unfolded while being edited or when there is a conflict. The card of an answered question does not show "waiting branches", and the details of that branch show it as "branches that waited before the answer". The result checks meets, partial and differs have different colors.
- The branch in progress is highlighted. A branch waiting for an answer gets a "waiting for answer" mark.
- The branch tools (details, branch below, question, up, down, move out one level, remove) are gathered in one ⋯ menu. It closes by pressing outside the menu or with Esc. The status selector and drag handle stay on the line.
- Expanding details shows and edits the aim, conditions, method, dependencies, results and other screen targets.
- Questions show as cards below the branch. They show the reason, the scope that changes, alternatives and recommendation, and the branches waiting for the answer, and the person answers by choosing an alternative, writing directly, or with "the AI may decide". An answered question shows its answer and has [Ask again].
- The person can add branches, rename, change status, move up and down, drag under another branch, move out one level, and remove (press twice).
- The change record, marks for unconfirmed changes and the "before change" view, conflict cards, and things the AI removed work the same way as on the story screen. The drawn base notice (032 section 10.3) is the same too. If the instance read is not the editing instance, or `capabilities().edit` read when the screen loaded is false (auxiliary view, when the cursor is with the AI, 032 section 21 and section 33 item 7), the screen is read only and the editing buttons are hidden. When the cursor comes back, the host reloads the screen.
- Pointing at a branch and talking to the AI (0.1.4, 2026-11-25). rawdev decided "When a specific node or a work area is selected in each plugin, make a window to send to the AI appear" (passed on by the core session). Pressing an empty spot on a branch line or question card (not the name, a button or a selector) makes it chosen and draws a blue border. Pressing while holding Ctrl, Shift or Cmd adds or removes, and pressing the one chosen item again, an empty spot, Esc or the panel's [×] clears it. Only when something is chosen, one words field and [Send] appear right below the goal panel (the top icon bar), above the tree (0.1.5, rawdev 2026-11-25 "The send to AI window is at the bottom of the screen so it's hard to see. Put it at the top if possible"), and it stays stuck to the top of the screen while scrolling down the tree. When the words field appears or disappears, the screen is moved by the amount the tree is pushed so the pressed line stays in place (if the screen is too short to scroll that far, it gets pushed). Typing and pressing Enter (not sent during Korean composition) or [Send] sends the choice and words through `shareSelection`. There is no side panel to choose between a place to change and a place to consult, so role is always `change`. What is only chosen is also reported with `setPick`. It does not appear while dragging, on a read only screen, or on a core without `capabilities().conceptSelection`. The selection content is `{ format: 'aic.plan/selection-1', rev, tasks, questions, labels }`, and the logic's `describeSelection` writes, in the current state, the chosen branch's path, status, aim, conditions, method, sub branches, attached questions, waiting, branches needed first and results, and for a chosen question its answer, reason, scope that changes, alternatives and recommendation, and waiting branches. Things removed since then are written as "removed since" with the names in labels. Choosing is done only with the mouse.
- Language of screen text (0.1.6, 2026-11-25). rawdev decided to put a language choice (Korean, English) on the AIC screen and have official plugin screens follow it (passed on by the core session, 032 section 36), so the screen text shows in Korean only when `capabilities().language` is `ko`. For any other value or none, it is English. The English text is the original and goes through `tr('English', { name })`, and Korean is looked up in a dictionary inside index.html (`<ko-dictionary>`). This screen uses the name `t` as a branch variable, so the function name is `tr`, and when the same English has two meanings it is `trIn('context', ...)` (Details in the menu is "자세히", Details in the alternative field is "설명"). The Korean text uses the text from before it was translated into English (before e8361ea), and the text for choosing and the words field was newly written. Text from the logic (summaries, refusal sentences, summaries of conflicting changes) and core notices show in English as is. The manifest, manual, examples and AI guidance stay in English. `src/lang.test.ts` checks that the dictionary has nothing missing or left over, and the screen tests check that no English text remains on the Korean screen.

### 9.7 What is built

- The logic is in `packages/plugin-plan/src/logic.ts`. Putting it in `logic/` like the story plugin would place it outside the check scope of the root `tsconfig.json`, so it is in `src/` to get type checks without changing the root settings. The build makes `dist/logic.js` with the same `build.mjs` as the story plugin.
- Tests are in `src/*.test.ts` inside the package so `npm test` finds them. The tests build the logic first, so the root `package.json` `pretest` is not changed.
- The core program (`packages/core/src/main.ts`) loads every built package among `packages/plugin-*` (034 section 5, changed by the core session). The root `npm run build:plugin` also builds this package. The manual check core `packages/plugin-plan/dev/serve.ts`, which runs together with the story plugin, and `dev/screen.check.mjs`, which runs the screen to the end in a real browser (Edge, Chrome), are not part of `npm test`. The screen check runs on the real core program when `AIC_CORE=main` is given (2026-11-09, 14 steps passed). New works are created with the person's connection ID, and after each AI write the cursor is taken back as if the person had pressed [Take back] (032 section 33). After the screen was simplified (2026-11-24), it runs 14 steps including the ⋯ menu, folded questions, the change record panel and the dot on its icon.
- When another participant changes something inside a folded branch, it is not expanded and gets "changed inside the fold". The story screen expands body text the AI changed, but doing the same in the tree would open the whole plan the AI first laid out and break the initial shape of section 9.6. The mark next to a folded branch is also drawn, so it does not conflict with the drawn base notice (032 section 10.3).

### 9.8 One round of the small trial

On 2026-11-09, one round of section 8's "give the outline, the AI breaks down the plan, a question and answer on one branch, check the execution result, change the higher direction" was run. The AI side was Opus with the MCP tools (`create_document`, `describe_document`, `read_concept`, `apply_operation`), and the person side used the same HTTP operations as the screen. **Opus also played the person**, so the person's burden and judgment time could not be measured. A trial with rawdev as the person remains to be done.

The task was "make an introduction document so that a person using the task tree for the first time can start alone (within one page, following the Korean writing rules)", and the output is `packages/plugin-plan/README.md`.

| Step | What happened |
| --- | --- |
| Outline | The goal and conditions were written in the root |
| Plan breakdown | In one request, the AI laid out six branches, one dependency and one question. It wrote methods and reasons on four branches, and decided where to put the document without asking and set it to "done" (because a person opening the package sees it first and it does not mix with the numbered document rules) |
| Question and answer | There was one question, "who reads it". Two branches would differ in depth depending on the answer, so they were made to wait. The person chose the recommended alternative and added a remark. The AI wrote "answer of q1" in the method of the waiting branches and proceeded |
| Execution result | The document was written and the result was linked to the root and the check branch. The rule check was left as "meets", and the part the person must read and check was left as "unchecked", and the root was not changed to done |
| Higher direction change | The person added "developers also find here how to get to the design and tests" to the goal. The AI added a branch for developers, turned the finished check branch back to to do, and linked a dependency to the new branch. It kept the earlier answer (users first) and wrote why in the method of the new branch |

Observations on the questions of section 8:

- **Questions handed over though the AI could have done them**: judged to be none. But the same model played the AI and the person, so this judgment may be biased.
- **Position and effect of questions**: the question card had the reason, scope that changes and waiting branches together, so it was answered with one press. The time taken was not measured.
- **Wrong assumptions**: none. But "the developer part later, separately", added to the person's answer, conflicted with the later goal change. The guide had no rule for that case, so the AI judged "follow the newly changed words and note it in method", and this rule was added to the guide.
- **When the higher direction changed**: the lower branches, dependencies and results were fixed together. The only rework was reopening one check branch. However, the summary of the goal change showed only the first 40 characters, so the added end did not show in the change record. It was fixed to show the changed spot and its surroundings, like the story paragraph summary.
- **Does a new AI session repeat the same questions**: the answer stays in the tree, so there is no reason to repeat. But in the `read_concept` tree right after the person answered, the question still shows as "no answer", and the answer is only in the "other participants' changes" list below. This is the core's behavior where changes merge only when the AI sends its next request. "The answer in that list is the current answer" was added to the guide, and whether to lay other participants' changes on the tree in the AI read is passed on as a question for the core.

Other things seen:

- The opening of the core MCP guide text says "design a work", assuming the story plugin. It is awkward on the plan screen. That is for the core side.
- The browser inside the desktop app does not run scripts in sandbox iframes, so even the story screen did not open. The screen was checked with Edge (`dev/screen.check.mjs`, 14 steps passed).

### 9.9 Introduction explained to the AI (`about`)

2026-11-09, rawdev's request passed on by Fable. A plugin explains to the AI in one paragraph what can be done on its screen, and the AI reads that text and recommends a plugin that fits what the person wants to do. rawdev's words were "For something like task-tree, it has to explain the concept of breaking text down into a tree shape". How to use the screen (operation names, id shapes) is not written here. That is the job of the guide in section 9.5 (`aiGuide`). The fields and their rules follow section 2 of [034](../history/034_plugin_about_and_recommend.md) and were put into `about` and `examples` of `manifest.json`. The model on the novel side is section 17 of [novel.md](novel.md).

> A screen that breaks goals and conditions a person wrote in text down into a tree shape. At the top are the result to achieve and the conditions to keep, and below them the AI unfolds sub goals and execution plans as branches. The AI writes the method and a short reason for details it can decide itself and proceeds, and attaches questions and alternatives to a branch only where it needs to know the person's taste or allowed scope. The person looks at the overall outline, chooses branches, answers questions or hands them to the AI, moves branches, or fixes the goals above. The AI makes the remaining branches concrete according to the answers and fixed goals, links execution results to the branch, and checks whether they meet the purpose. It fits when you want to set only the direction of a large task and leave the execution plan to the AI, and when you want questions not to scatter through the conversation but to show which task they belong to.

`examples` (what the person wants to do and what is done on this screen):

- Wants to state only the broad direction of development work and have the AI make the execution plan: when the goal and conditions are written at the top, the AI unfolds sub goals and tasks as branches, and the person checks whether the whole matches their thinking.
- The AI asks so much that it is easy to lose track of which task a question is about: questions attach to the relevant branch with the reason, alternatives, recommendation and scope that changes, and answers stay in the tree so the same question is not repeated.
- The goal changed midway and the plan must be redone: fixing the goal above makes the AI check and fix the affected branches and questions, and the change record keeps what changed.

The runtime environment (`requires`, rawdev 2026-11-09, the shape proposed in novel.md section 17) is `os: "any"`, `external: []`. The task tree has only a screen and logic and uses no outside tools or accounts. Linking execution results to branches only points, with text and ids, at results made by other screens or the AI. The field names will be adjusted if the core session decides them.

### 9.10 A small trial with an AI that does not know the design

On 2026-11-09, rawdev said "Run the small trial yourself", so it was run again with less bias than in section 9.8. The AI side was a new agent that had not read this plugin's design or source and saw only the MCP tool descriptions. The person side was Opus using the same HTTP operations as the screen and looking at screenshots. The core was the real core program (`main.ts`, loading the story plugin and the task tree together). The task, unrelated to the task tree, was "prepare next month's in-house AI workshop (half a day, 20 people, 500,000 won)", and the AI made draft files and linked them to branches as results.

| Step | What happened |
| --- | --- |
| Outline | The person said it in one sentence. The AI made a task tree work with `create_document` and wrote the goal and conditions in its own words |
| Plan breakdown | In two requests, it laid out thirteen branches, nine dependencies and two questions, and linked five drafts as results. About ten things, such as the time, the place, not using paid accounts and the number of survey items, were decided without asking and written in the methods. Company rules became a research branch to check with IT instead of a question. In drafts waiting for an answer, sentences that read as if the answer were already decided were removed |
| Question and answer | There were two questions: "success criteria" (a matter of the goal) and "facilitator" (budget and people's time). For one, the person chose the recommendation and added "the last 30 minutes with their own work material"; the other was handed over with "the AI may decide". The AI chose for the delegated question and wrote the reason, and when the added remark conflicted with its own earlier decision of "example material only", it followed the person's words and wrote it in the method. Until the answer about the rules came, it added a check item to have sensitive material removed |
| Execution result | Nine drafts were made and linked. Items that are finished only when the person sends or fills them were left as "unchecked" with the reason |
| Higher direction change | The person appended "online video call, 40 people" to the end of the conditions without removing the earlier "about 20 people". The AI noticed the conflict, cleaned up the conditions field and told the person, and fixed thirteen branches and nine drafts in one request. It also stated what did not need fixing (the two earlier answers, the date, mail already sent) with reasons |
| New session | Another agent that did not know the earlier conversation continued with only "please continue" and IT's answer. It did not ask the two earlier answers or the root conditions again, and did not remove drafts no longer used but noted that they were not used. It attached one question about a fact only the person knows (whether IT's answer mentioned tools) |

Observations on the questions of section 8:

- **Questions handed over though the AI could have done them**: none. The three questions were about the goal, people's time, and a fact only the person knows. The facilitator question was handed over by the person, so it was close to something the AI could have decided.
- **Wrong assumptions**: nothing the person saw as wrong. It read "the second week of next month" as December 9 and 10 and asked whether that was right, and it read "4 hours is fine" as an upper limit on the meeting length and said it moved the end time earlier.
- **When the higher direction changed**: lower branches, dependencies, results and drafts were fixed in one request. Rework was only where the changed conditions actually reached.
- **New session**: it did not repeat the same questions. The answers and the reasons in the methods left in the tree were enough to take over.
- **Burden on the person**: the person pressed once for each of the two questions and fixed one line of conditions. The AI separately pointed out in the conversation the things it cannot do in the person's place (sending mail, deciding the date, booking).

What the AI said was confusing and what was seen on screen. On the plugin side:

1. When the AI answers a question the person handed over with "the AI may decide", the summary says "answer changed" and reads as if it changed the person's answer.
2. Answered questions still show "waiting branches", which makes it unclear whether they are still waiting.
3. Joining the `text` and `note` of a result puts two periods.
4. There is no operation to edit a dependency's note, so it had to be unlinked and linked again, and the id changed.
5. There were only three result checks (meets, differs, unchecked), so "partly achieved" was written as "differs". It looks like a failure on screen.
6. A question about facts only the person knows needs no alternatives, but the AI thought alternatives were required (they may be omitted in the input). It was also confusing that `recommend` is an index in `question.add` but an id in `question.update`.
7. In the guide, where the "summary" in "write the changed branches in the summary" is was unclear. The guide also did not say whether the AI may rewrite the conditions field the person last edited.
8. On screen, even a leaf branch where only the result changed gets "changed inside the fold". A dependency the AI removed shows with ids and wrong particles, like "t11 은 t7 를 기다림" (t11 waits for t7).

rawdev left these eight items to Fable, Fable decided them (2026-11-09), and they were implemented as decided and written into sections 9.2 to 9.6.

Core side (passed to the core session): there was no guidance on when my changes enter the common history, so the AI got confused twice. The server guidance and the two plugins' guidance were repeated for every tool in the tool list, making it 59KB. The id of a work made with the task tree is "story-1". When there is no work, `read_changes` is refused, but the guidance says to call it first. The opening of the guidance says "design a work", assuming the story plugin.

### 9.11 Recording and animated pictures (0.2.0, 2026-11-25)

rawdev said "It's about putting an automatically playing mind map or tree animation into html slides. It plays by itself, but which parts open, zoom and fold has to be controlled in advance" and "Have a recording mode, and when recording ends, the AI takes care of making it flow smoothly according to the scenario". After seeing it working in the mind map (0.2.0, d2b35d9), it was decided to "attach it to both" the tree and plan (passed on by the core session). The method uses the common module of 032 section 39 (`@aic/plugin-sdk/sequence`) as is.

1. **Shape of the picture.** The task tree had no picture output, so the shape of the animated picture was newly decided. It is an indented outline like the screen. Each branch is one box with a status mark (an empty circle for to do, a blue circle for in progress, a green check and strikethrough for done) and its name. A lower branch is indented 32 to the right and placed under the upper branch, and connected by a line that comes down from below the upper branch's status mark and bends. The top branch (the goal) is a dark box. If there are questions waiting for an answer, a yellow "? count" is drawn, and a folded branch gets "+number of hidden branches" on the right inside its box. Questions, options, results, dependencies and links are not drawn (they would exceed what can be read in one animated picture). Coordinates have (0, 0) at the top left of the first top branch, and expanding pushes the lower lines down, so the top branch does not move. The default size is 1280x720, the maximum scale is 2, and the margin is 32. Layout and drawing are one file, `src/picture.js`, and the logic and the screen use the same text (build.mjs puts it into the screen).
2. **Expanding, folding, and the viewed area.** The folded set is the branches that have sub branches but are not expanded on screen. The screen is an outline (an HTML list) and has no zoom, so while recording each branch gets a "look here" icon that records the box of that branch and what is visible below it as the viewed area, and "view all" records the box of everything visible. While recording, the scene being made is shown as a small preview.
3. **record and operations.** Same as the mind map. `sequence` (sq, name, size, play order) and `recording` (rec, name, recording), and the operations `sequence.add`, `sequence.update`, `sequence.remove`, `recording.add`, `recording.remove`. dataVersion stays the same (only record kinds were added).
4. **Output.** `renderOutput` is newly added. It outputs only svg; with `view: { sequence }` it is the animated SVG of that play order, otherwise a still SVG of the fully expanded outline. The play order name goes into the file name.
5. **Decided during implementation.** Each time the screen draws, it compares the folded set with the previous one and records expands and folds (it catches expanding a branch line, expand all, collapse all and moving). The starting viewed area of a recording is "all". When recording ends, it sends `recording.add` and opens the words field at the top with that recording chosen. The playback panel goes into the right panel and has the list, preview, step editing (order, remove, seconds), play once and repeat, rename, and saving the animated SVG (only when `capabilities().outputView` exists). So that the preview and the saved file are the same text, no comments are put in the animated SVG, and the revision and play order id go into `basis`. A still picture without view is sized so the whole outline fits at scale 1 (a margin of 32, each side 160 to 3840). The file name was `task-tree-<play order name>.svg` and was changed to the goal's name in 0.2.1 (section 9.12).
6. **Checks.** 46 tests (12 in the new `src/sequence.test.ts`, 4 added screen tests), 21 check steps with the real core and a headless browser (recording is kept in the core and read by `read_selection`, the play order the AI wrote moves in the preview, stops at the end, and starts from the beginning when replayed, the saved file is the same text as the preview, it plays in an `<img>` on a normal page), and pack passed. Comparing the first frame of a replay with one screenshot failed about once in three times, so it was changed to take the shot again a few times within the first 1.5 seconds of pause. Not done: Firefox and Safari, putting the saved SVG into HTML Slides and playing it, and looking at the new playback panel in Korean and dark mode in a real browser.

### 9.12 What the core session reported after actually using it (0.2.1, 2026-11-26)

The core session used 0.2.0 with the real core and an AI (Sonnet 5.5) and reported one problem and one suggestion (032 section 39.3, 0098ac2).

1. **Choices being refused.** When an AI change came in while something remained chosen, the host status line kept showing "The base of the choice is not a revision this screen announced it drew", and at that base the AI could not read the screen's choice with `read_selection`. This was because `updateQuick()` at the end of `render()` sent `setPick` for the new base through `syncPick()` first and announced `rendered` after that. The host accepts only bases it was told were drawn, so it refused, and since `pickKey` had already changed, it was not sent again. This order had existed since 0.1.x. `render()` now aligns only the words field with `updateQuick(false)` and calls `syncPick()` after announcing `rendered` (same as mind map 0.2.0). One screen test was added (it was confirmed to fail when the old order is restored).
2. **File names.** Like the mind map and tree, the top name goes first. An animated SVG is `<goal name>-<play order name>.svg`, and a still picture is `<goal name>.svg`. In both the goal name and the play order name, characters that cannot be used in file names are replaced and they are shortened to 40 characters. If nothing of the goal name remains, it is `task-tree`, and if nothing of the play order name remains, it is its id.

### 9.13 Shape of the record button (0.2.2, 2026-11-26)

rawdev said "Make the record button more intuitive. Don't people usually use a red dot on a white circle?", and the core session decided the same shape for the mind map, tree and task tree and sent it. The record button is a white circle (white background, thin gray border, white even in dark mode) with a red dot of `var(--del)` in the center (45% of the diameter). While recording, the dot becomes a red square with rounded corners, the circle's border turns red, and it blinks slowly (no blinking with `prefers-reduced-motion`). The icons are `ICONS.record` and `ICONS.recordStop`, and the button gets `data-icon="record"` for styling. Button size, `rec-on` and aria text stay the same. The focus button on branch lines was not changed.

### 9.14 Saving with a transparent background (0.2.3, 2026-11-26)

rawdev wanted the background of animated pictures to be transparent, and of the two ways the core session asked about, chose "choose when saving". The three plugins (mind map, tree, task tree) have the same shape.

- Next to [Save animated SVG] in the playback panel there is a checkbox "Transparent background" (Korean "투명 배경"). The default is off (white background, the same file as before). Turning it on adds `transparent: true` to the view of `saveOutput`.
- When `transparent` in the view is true, `renderOutput` removes only `background` from the draw given to the common module (`clearDraw`) and outputs an SVG without the background rectangle. picture.js also goes into the screen file, so it was not changed. It works for both animated SVG (`{ sequence, transparent }`) and still pictures (`{ transparent: true }`; without sequence it is a still picture). If it is not a boolean, it is INVALID_INPUT. The result with it off is byte for byte the same as 0.2.2.
- `transparent` is declared in views so the core's checkView accepts it, and the AI can also use the same field for read_image and saving outputs (the second item of views and the AI guidance text).
- The choice is kept in a screen variable and localStorage (`aic.plan.transparentBg`). It is not put in the work data or records. However, the host opens the plugin screen only with `sandbox="allow-scripts"` (no allow-same-origin), so it has no origin and the browser is likely to block localStorage. In that case it is remembered only while the screen is open and starts off when reopened. This was not checked in a real browser.

0.2.4 (2026-11-26): the 0.2.3 bundle on the site contained the dist/logic.js of 0.2.2 (build.mjs was not run again before packing). So the transparent background did not work, and giving only `{ transparent: true }` for a still picture caused a view.sequence error. The site cannot replace an uploaded version, so the same source was packed again as 0.2.4. From now on, `node packages/plugin-plan/build.mjs` is run right before pack, and VERSION is checked in dist/logic.js inside the bundle.

### 9.15 How the AI reads the screen (0.2.5, 2026-11-26)

Core 5952746 decided that "the plugin writes in aiGuide what to read with and when" (rawdev 2026-11-26 "read image is good but read contents is also good. Can we mix them appropriately? This is something the plugin author should propose."). If the aiGuide does not say, the core has the AI look at the picture after every drawing operation. rawdev accepted the task tree's proposal.

- Measured values: for the sample kimchi-day (11 branches), the read_concept text is 2,363 characters, and the picture is 513x549, so fetched at the default 512px it is about 330 tokens (estimated as width x height / 750). reading-class (13 branches) has 3,018 characters of text. The picture is not expensive, but it has only branch names and status marks, while questions and answers, dependencies, results, links to other screens, play orders and recordings exist only in the text. The layout is an automatically indented list, so there is nothing for the AI to adjust, and with many branches the text in a 512px picture is hard to read.
- Decision: content through read_concept (for large plans, with a branch id as scope). After normal edits, the picture is not read. read_image is used only to see the last scene with `{ "sequence": id }` after writing or changing a play order, and when the person asks how the picture or a saved file looks. Recordings through read_selection.
- No readContent. What the picture adds to the text is only the automatic layout, so there is no reason to send them mixed.

### 9.16 Moving data (2026-12-07, core exchange batch 2)

The plan gives a tree and takes a tree or a list. The import calls `task.add`, `task.update`, `dep.add` and `dep.update` one after another, as a plan does, so the field checks and limits are the same as for operations. One sentence about this was added to aiGuide.

- **What it gives.** A tree from the goal, or from the picked branches (`records` or a sent selection). Each branch has `title`, `aim`, `conditions`, `method`, `status`, `questions` (the question, why, impact, options and the answer) and `results` (text, check, note); empty fields are left out. A picked branch under another picked branch is merged into the upper one. A selection with only questions is refused with a request to pick the branch. `deps` beside the tree holds only dependencies whose both ends were exported. `notIncluded` lists links to other screens on the exported branches, playback sequences, recordings, and dependencies with one end outside the exported branches, each only when there are some.
- **What it takes.** A tree or a list with `title` (required), `aim`, `conditions`, `method` and `status` (`todo`, `doing`, `done`); a tree may also carry `deps`. Places: `append` (under the goal) and `under` (under the branch in `at`); there is no `replace` and no `options`. An empty plan takes a tree with one root and makes that root the goal; more roots, or a list, are refused with a request to write the goal first. Questions, answers and results are not taken: an answer is the person's decision in the plan where it was made, so if this plan needs a decision the AI asks again. When the data has them, the core removes them and lists them in `dropped`. A dependency is added only when both ends were imported now or in an earlier import; one refused by the plan's rules (cycles, ancestor and descendant) does not stop the import and is listed in `dropped` with the reason.
- **Importing again** from the same screen changes only the changed fields of the branches made before, with `task.update`, and keeps their place. Fields the data does not carry are not cleared. An existing identical dependency is updated with `dep.update` only when the data has a note and it differs.
- **Speed.** As in the tree (`tree.md` section 9), `childrenOf` makes each sort key once and skips the sort when the siblings are already in order, and the import's state (`stepper`) carries the table `KIDS` (children of each parent in sibling order), updated with every change. States from the core have no table and are scanned as before. A list of 1000 items under the goal took about 3.8 s in the runner, over its 2 s limit; it now takes about 0.25 s alone, and 1000 more items into a plan with 1000 branches take about 0.6 s.
- **Checks.** `src/exchange.test.ts` (8 tests): the declaration and aiGuide; export and its scopes (with the refusal of a selection of only questions); an import into an empty plan and importing again (questions and results listed in `dropped`, a field the person changed and a moved branch kept); `under` and a list from another screen (renamed fields, a status outside the values refused); refusals for an empty plan and dependencies refused by the rules; dependencies when importing again; 1000 items within the runner's default limits, then `validate`, and 1000 more into a plan with 1000 branches (it fails without the table); the import's changes against the same operations sent one at a time to `plan`.

### 9.17 Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of the task tree with `show_on_screen`, the screen paints them in the AI highlight color (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`.

- **What it paints.** A branch paints its row and a question paints its question box. Showing an option paints the question it belongs to. Records that belong to a branch, such as dependencies, results and links, paint that branch. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick is not touched.
- **Bringing it into view.** Folded branches above the place are opened, and an answered question folded to one line is expanded. Then the screen scrolls once to the topmost painted item. The task tree is list-shaped with no scale, so `zoom` is not used.
- **When it clears.** It clears when the person clicks anywhere on the screen outside the painted items. Clicking inside a painted row or question keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it. When the person clears it with a click, the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Clicking the fold button of another branch is a click elsewhere too, so it clears.
- **Records the screen does not know yet.** A branch the screen has not read yet is opened, painted and scrolled to after the screen reads the next change.
- **Recording.** While recording, opened branches are recorded, as with `focus`, because this screen compares the folds at each draw.
- **Checks.** `src/show.test.ts` (4 tests): `supports` in `ready`; opening a folded branch and painting it; scrolling only once; the person's pick and the work staying the same; ignoring the same id; expanding an answered question and an option painting its question; clicking elsewhere versus inside a painted question; `show-clear`; a branch not known yet.
