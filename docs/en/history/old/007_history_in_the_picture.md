# aicommunicator discussion summary: the overall picture with history, and a first example

> English translation of [the Korean original](../../../ko/history/old/007_history_in_the_picture.md). The Korean file is the source.

- Written: 2026-10-29
- Discussion: rawdev, Claude (Fable 5.1)
- Compiled by: Claude
- Earlier documents: [006 comprehensive sharing of changes and history](../006_history_and_shared_changes.md), [005 overall picture (draft)](../005_overall_picture.md)
- Stage: put the direction of 006 (history as the time axis of sharing) into the picture of 005, connect the three places 006 left empty and the two lines that split because of time lag, and write one first example. The storage contract and delivery contract are still undecided, and the field names in the example are for reading.
- How to read: same as 005. **[decided]** is what earlier documents closed, **[proposal]** is what this document adds, and **[question]** is what the three have to decide. A sentence without a mark is [decided].

## 1. What 006 changes in the picture

006 said "point to the current state together with the process by which it changed into that state". In the one-page picture of 005, three boxes change.

| Box in 005 | In 007 | Basis |
| --- | --- | --- |
| Shared state: graph, with the decision list beside it | Shared state: one graph holds both the current state and history, with the decision list beside it | 006 sections 1 and 8. Since 002 5.4 has "no deletion", the graph only grows |
| Material: does not change within a task | Each material has its own history | 006 section 4 lifted immutability. What replaces it is the [proposal] in section 4.2 |
| AI-side interface: JSON of nodes and relations | Changes since the last history point read, and the current state. Images too if something must be checked by eye | 006 sections 2 and 3. The experiment is also done looking at the same picture (section 4.3) |

The rest (person, purpose-built apps, common base, views, decision list) stays as in 005.

## 2. One-page picture

```text
        Person                                      AI
   point, drag, speak             read changes and current state, attach relations
        │  ▲                                        │  ▲
        ▼  │                                        ▼  │
 ┌─ Purpose-built app ──────┐           ┌─ AI-side interface ─────────────┐
 │ Layers views on material │           │ Changes since the last read     │
 │ Sets what a drag means   │           │ point and the current state,    │
 │ Shows changes and points │           │ plus images when needed.        │
 │                          │           │ Answers with additions, edits   │
 │                          │           │ and decision requests           │
 └───────────┬──────────────┘           └───────────┬─────────────────────┘
             │                                      │
 ┌───────────┴──────────────────────────────────────┴──────────────────────────┐
 │ Common base (engine): same thing, same id; history order; the point each    │
 │ side read last; base points of changes and merging; change delivery;        │
 │ bundling a click, words and the point at that time into one request; queue  │
 └──────────────────────────────────────┬──────────────────────────────────────┘
                                        │
 ┌──────────────────────────────────────┴──────────────────────────────────────┐
 │ Shared state: one graph (node, relation). Changes are nodes too, and the    │
 │ current state is the set of relations that hold at the last point.          │
 │ Decision list beside it                                                     │
 └──────────────────────────────────────┬──────────────────────────────────────┘
                                        │ a fragment points to "which range at which point of the material"
 ┌──────────────────────────────────────┴──────────────────────────────────────┐
 │ Material: manuscript, picture, table, memo, vector drawing. Each            │
 │ material has its own history                                                │
 └─────────────────────────────────────────────────────────────────────────────┘

 Views (layout, representative fragment, bound direction) are on the app side, outside the graph.
```

## 3. What each layer has

Only the rows that changed from the table in 005 are listed. The other rows are as in 005 section 2.

| Layer | What it has | What changed |
| --- | --- | --- |
| Material | Kind and content, and its own history (a sequence of points). For memo material, one remark is one point | [proposal] History instead of immutability |
| Fragment | Material id, history point of the material, range, and the literal text if it is text | [proposal] The point is added |
| node | id, who, fragment list. Change nodes have the same shape, and one remark a person made is attached as a memo fragment | 004 section 1, 006 section 8. Shape unchanged |
| relation | From, to, name, who, and optionally a **list** of validity spans. Both ends of a span are nodes | [proposal] The span goes from one to a list. The reason appears in section 5.3 |
| Decision list | Related ids, options, the point where it was made | "When made" becomes a history point |
| Common base | Same thing, same id; history order; the point the person side and the AI side read last; the base point of each change and merging; change delivery; bundling requests; queue | 006 sections 3 and 4.4. "Version" is not kept separately; the history point is the version ([proposal], section 6 item 1) |
| AI | Reads the changes since the point it read last and the current state, and answers with additions, edits and decision requests. A response carries which point it was based on | 006 section 3 |

The operating rules are supplemented as in 006 section 4. The AI attaches relations, and if the user says nothing, they are confirmed. Within the scope the user asked to fix, the AI also edits what the user made. If the AI wants to overturn a user's decision on its own, it puts it on the decision list.

## 4. The four places left empty

### 4.1 Boundaries of validity spans: one mechanism, and which node is a boundary is decided by the task

This section is about which node a relation's validity span uses as a boundary. It is about there being two kinds of time (editing time and time inside the work), not about history having two owners. The split of the person's and the AI's changes because of time lag is covered in section 4.4.

006 section 5 said not to build in "order of occurrence, reader order, editing order" in advance. That is right. But the table in 006 section 8 reads as if, along with that classification, it also rejected the mechanism "a relation holds from which node to which node" (002 3.3). A mechanism and a classification are different. "Restore by pointing to the same history point" in 006 section 6 cannot work without that mechanism, because the state at a point is the set of relations that hold at that point.

[proposal] There is one mechanism. A relation's validity span is "from this node to that node", and both ends are nodes. **Which node acts as a boundary is not decided in advance.** An editing change node (moving a scene) may be a boundary, and an event node inside the work (the scene where Cheolsu meets Younghee) may be a boundary. 005 lumped both together as "change nodes", and that is exactly the mistake 006 section 5 pointed out. The two are different times. But the mechanism is the same, and in the example in section 5 both are in the same field.

### 4.2 Material also has its own history

006 section 4 said "immutable material" cannot explain manuscript edits and pose changes. That is right. But 002 made material immutable because a fragment is "material id and range". If the manuscript is edited, ranges shift and fragments break. 006 only lifted immutability and did not write what replaces it.

[proposal] Apply the logic of 006 to material too. **Material is an accumulation of changes, and a fragment is attached to "which range at which history point of the material".** When the manuscript is edited, a new point of the manuscript is created, that change becomes a change node in the task history, and a node attached to the edited range gets one more fragment at the new point. When reading the current state, use the fragments attached to the current material point, and when reading the state at a restore point, use the fragments attached to the material point of that time. What 006 section 6 worried about, "only the relations go back to the past while the text stays in the present", is prevented by the same mechanism.

[question] Editing the front of the manuscript shifts every fragment range after it. Does the base move the ranges, or are fragments attached to something more stable than character positions (such as sentence units)? This actually happens in section 5.3.

### 4.3 The experiment also looks at the picture together. What the graph is missing is noted on the side

The first version of this document was "the product attaches images, but the first experiment is done without pictures". It aimed to keep the "without pictures" of 002 6.2 as a diagnostic condition. rawdev withdrew this. The key point of his experience writing a novel with Contents was that the sequence of scenes and the expression of facts over time stood out to him, and since the center of this project is a person and an AI drawing one picture, chasing the convenience of the experiment would mean taking that center out of the experiment. It is a fair point. 002 6.2 was testing the shape of the data, and what must be tested has been, since 001, "do they point to the same thing and see the same picture".

What the picture is gets another look too. 002 section 4 said "nothing should exist only inside a view". The scene sequence and the world line chart are built from the graph and the view settings, so an AI given both can rebuild the user's screen. Therefore, looking at the picture together in the novel case means giving the AI the graph together with the **view settings** (which axis is bound to which relation, what is the representative fragment), and also giving the drawn picture if something must be checked by eye. An example of view settings is added in section 5.5.

The experiment is done with the person and the AI looking at the same picture (section 7). The diagnosis of 002 6.2 remains not as a condition but as **something noted on the side**. If there are questions the AI could not answer with only the graph and view settings and had to look at the drawn picture, note them. They are candidates for what the graph is missing, and are not concluded to be simply a lack of relations (003 section 3).

### 4.4 Two lines split by time lag, and merging

While the AI reads h1 and builds an answer (the seconds or tens of seconds while output comes out), the person does h2 and h3 in AIC. The AI's answer arrives based on h1. 002 5.4 said "if the point has changed, turn it into a proposal compared with the current state", and 006 section 3 kept the point each side read last, but neither wrote what happens after that. rawdev pointed this out as "the person's history and the AI's history flow separately and then merge".

[proposal] Storage is one, but history is not a single line; it is lines that split and merge.

- Each change has a **base point**. It is what the change was made looking at. The person's h2 is based on h1, h3 on h2, and the AI's answer h4 on h1.
- The **person's history** is the person-side line split from h1 (h2, h3), and the **AI's history** is the AI-side line split from h1 (h4). They are not stored separately. Following the base points shows them as two lines. When confusion arises, seeing separately what the person and the AI each did means placing these two lines side by side.
- **The base does the merging.** If the base of an arriving change differs from the current point, it compares the ids that change touched with the ids touched by changes that came in after that base. If they do not overlap, it goes in as is. The rule that silence means confirmed still holds, and the person sees on screen that "what the AI produced based on h1 came in" and reverts it if wrong. If they overlap, it goes on the decision list with two options, "AI's proposal" and "current state". This is the only place that waits for agreement, and the decision list is the only waiting that 002 already had. So "into the common history when agreed" becomes "automatically if no overlap, and chosen by the person on the decision list if they overlap", and no new judgment state is needed.
- The AI's answer is compared as a whole when the whole bundle (a list of additions, edits and decision requests, 002 5.4) has arrived. It never goes in halfway while output is still coming out.
- Within the person's line there is no merging. The person always operates looking at the current point, so the base is always the point just before.

[question] The criterion for "overlap". Is it the same relation key (from, to, name), a fragment of the same node, or the same range of the same material? In the example in section 5.6, the relation key was enough.

[question] Is the base point kept as information in the base (as in section 5.1), or as a relation between change nodes? As a relation, the lines are visible from reading the graph alone, but section 5.3 already used "base" (`기준`) as a name between a change and its reference scene, so a different name is needed.

## 5. One example

Three scenes, two characters, three changes (moving a scene, editing the manuscript, reverting the move), one decision list. Field names are for reading and are not a storage contract. What follows `//` is a comment for readers and is not data. The rule from 002 that nodes have no name field or description field is kept. What a scene or a character is shows only through the fragment text and relations.

### 5.1 Material and history

```jsonc
{
  "작업": "w1",
  "history": [                               // The order the base accepted. Each change has a base point, so lines split and merge (section 4.4)
    { "지점": "h0", "기준": null },          // First shared
    { "지점": "h1", "기준": "h0" },
    { "지점": "h2", "기준": "h1" },
    { "지점": "h3", "기준": "h2" }
  ],
  "마지막으로 읽은 지점": { "사람": "h3", "AI": "h1" },

  "재료": [
    { "id": "m1", "종류": "원고", "지점": ["m1@1", "m1@2"] },   // m1@2 was created at h2
    { "id": "m2", "종류": "메모", "지점": ["m2@1", "m2@2"] }    // One remark is one point
  ]
}
```

### 5.2 node

```jsonc
[
  // Three scenes. A range of the manuscript is the fragment. Scenes 2 and 3 changed range at m1@2
  { "id": "n1", "누가": "AI", "조각": [ { "재료": "m1@1", "범위": [0, 120] },
                                        { "재료": "m1@2", "범위": [0, 120] } ] },
  { "id": "n2", "누가": "AI", "조각": [ { "재료": "m1@1", "범위": [121, 260] },
                                        { "재료": "m1@2", "범위": [121, 300] } ] },
  { "id": "n3", "누가": "AI", "조각": [ { "재료": "m1@1", "범위": [261, 400] },
                                        { "재료": "m1@2", "범위": [301, 440] } ] },

  // Two characters. A word is the fragment. The same character is one node, and appearances are several fragments
  { "id": "n4", "누가": "AI", "조각": [ { "재료": "m1@1", "범위": [3, 5],     "글": "철수" },
                                        { "재료": "m1@1", "범위": [265, 267], "글": "철수" } ] },
  { "id": "n5", "누가": "AI", "조각": [ { "재료": "m1@1", "범위": [140, 142], "글": "영희" } ] },

  // Three changes. Same shape as other nodes. A person's remark is a memo fragment, and directly edited text is a manuscript fragment
  { "id": "h1", "누가": "사람", "조각": [ { "재료": "m2@1", "범위": [0, 4], "글": "이 뒤로" } ] },
  { "id": "h2", "누가": "사람", "조각": [ { "재료": "m1@2", "범위": [121, 300] } ] },
  { "id": "h3", "누가": "사람", "조각": [ { "재료": "m2@2", "범위": [0, 6], "글": "아까 순서로" } ] }
]
```

### 5.3 relation

```jsonc
[
  // Scene order. "앞" means immediately before. Both ends of a span are nodes. Empty means from the start or to the end
  { "출발": "n1", "도착": "n2", "이름": "앞", "누가": "AI",
    "구간": [ { "까지": "h1" }, { "부터": "h3" } ] },          // Broken at h1 and revived at h3
  { "출발": "n2", "도착": "n3", "이름": "앞", "누가": "AI",
    "구간": [ {} ] },                                          // Holds throughout
  { "출발": "n3", "도착": "n1", "이름": "앞", "누가": "AI",
    "구간": [ { "부터": "h1", "까지": "h3" } ] },

  // Characters and scenes
  { "출발": "n4", "도착": "n1", "이름": "나온다", "누가": "AI", "구간": [ {} ] },
  { "출발": "n4", "도착": "n3", "이름": "나온다", "누가": "AI", "구간": [ {} ] },
  { "출발": "n5", "도착": "n2", "이름": "나온다", "누가": "AI", "구간": [ {} ] },

  // Time inside the work. The boundary is a scene node, not an editing change (section 4.1)
  { "출발": "n4", "도착": "n5", "이름": "안다", "누가": "AI",
    "구간": [ { "부터": "n2" } ] },                            // Cheolsu knows Younghee from scene 2 on

  // What a change node changed
  { "출발": "h1", "도착": "n1", "이름": "대상", "누가": "사람", "구간": [ {} ] },
  { "출발": "h1", "도착": "n3", "이름": "기준", "누가": "사람", "구간": [ {} ] },
  { "출발": "h2", "도착": "n2", "이름": "대상", "누가": "사람", "구간": [ {} ] },
  { "출발": "h3", "도착": "h1", "이름": "취소", "누가": "사람", "구간": [ {} ] }
]
```

### 5.4 Decision list

```jsonc
[
  { "id": "d1", "만든 지점": "h0",
    "조각": { "재료": "m1@1", "범위": [130, 131], "글": "그" },
    "선택지": [ "n4", "n5" ] }                                   // Which character is this "그" (he)?
]
```

### 5.5 View settings

Views are outside the graph, on the app side (002 5.1). But for the AI to rebuild the same picture as the person, it must receive them (section 4.3). The two views of the first case are written below. [proposal] Which axis is bound to which relation is decided by the task. This task decided to use the scenes' `앞` (before) order as the time inside the work. Other tasks may bind other relations (006 section 5).

```jsonc
[
  { "보기": "장면 나열",
    "세로": { "묶임": "relation", "이름": "앞" },           // Dragging up and down changes "앞" (002 5.2)
    "대표 조각": { "n1": "m1@2:0-20", "n2": "m1@2:121-140", "n3": "m1@2:301-320" },   // First line of the scene
    "색": { "n4": "파랑", "n5": "주황" } },                  // Highlight colors for character fragments

  { "보기": "세계선 차트",
    "가로": { "묶임": "relation", "이름": "앞" },           // Time inside the work. In this task, scene order is time
    "세로": { "묶임": "없음", "줄": ["n4", "n5"] },         // One row per character. Dragging up and down does not change meaning
    "띠": [ { "relation": "안다", "모양": "출발 node 의 줄에서 구간의 부터 node 부터 이어지는 띠" } ] }
]
```

In the world line chart, dragging the left end of the `안다` (knows) band horizontally changes the "from" of the validity span (meaning), and dragging a character row vertically only changes the row order (view). This is the "bound direction" of 002 5.2. The "expression of facts over time" that the person said stood out in Contents is this band.

### 5.6 How to read it

- **The current state** is the set of relations that hold at the last point h3. The order is n1, n2, n3 (n1 before n2 was revived from h3), and the text is read from the fragments attached to m1@2.
- **The state right after h1** is the relations that hold at h1 and the material point of that time, m1@1. The order is n2, n3, n1, and the text of scene 2 is before the edit. This is "restore by pointing to the same point" in 006 section 6.
- **What the AI receives next** is the changes after h1, which it read last, that is h2 and h3 and their relations, plus the current state (006 section 3). The person has seen up to h3, so the difference in the two read points is visible as it is.
- **h3 is "cancel only a specific change"** (the second case in 006 section 6). It left h2's manuscript edit in place and reverted only h1. This was possible because h1 and h2 do not depend on each other. If they had, the base would put it on the decision list.
- **Lines split by time lag.** While the AI read h1 and built an answer, the person did h2 and h3. The AI's answer h4 arrives with base h1, and the base compares the ids h4 touched with the ids h2 and h3 touched (section 4.4).
  - If the answer adds "n4 knows n5, from n2", there is no overlap. h4 goes in as is, history becomes h0, h1, h2, h3, h4, and the person's screen shows it as a change that came in based on h1.
  - If the answer is "move n1 before n2", it overlaps with "n1 before n2", which h3 just revived. It goes on the decision list as d2 with the options "AI's proposal (based on h1)" and "current state (h3)", and the screen highlights the two scenes.

### 5.7 What the example revealed

1. **Reverting immediately raises the span key problem.** 002 3.4 said that if (from, to, name) are the same it is one relation, and that cases with two or more validity spans are rare so they are not needed at first. A single revert gives "n1 before n2" two spans. [proposal] Keep one relation and give it a list of spans. The uniqueness rule still holds, and differences of opinion also gather in one relation.
2. **Both kinds of boundary nodes appear.** The boundaries of "n1 before n2" are the editing changes h1 and h3, and the boundary of "n4 knows n5" is the scene node n2. The mechanism is the same and there is no classification (section 4.1).
3. **Editing one place in the manuscript shifts every fragment after it.** h2 edited only scene 2, but n3's range also changed at m1@2. This is where the [question] of section 4.2 actually happens.
4. **A separate version number is not needed.** Of the two meanings of `판` that 005 proposed to call "task" and "version", the version is replaced by history points (h3, m1@2). Section 6 item 1.
5. **Nodes can be read without names.** That n4 is Cheolsu shows through the fragment text, and that n1 is a scene shows through the `앞` (before) and `나온다` (appears) relations. However, when a person looks on screen, the view picks and shows a representative fragment (002 3.5).
6. **Time lag turns history into lines.** At the moment the AI's answer arrives, the person is already two points ahead. A flat list alone cannot tell "what the change was made looking at", so a base point was needed (section 4.4). The person's history and the AI's history are two lines split along those base points, and storage is one.

## 6. How far the six questions of 005 have come

| 005 section 5 | Now |
| --- | --- |
| 1. Unit of work and version | [proposal] The unit of context is the "task" (w1). Version is not kept separately; the history point is the version. [question] Links beyond a task (a novel character becoming a cartoon character) remain. 006 did not cover it either |
| 2. Validity spans | [proposal] Section 4.1. One mechanism, boundary nodes decided by the task, spans as a list. Change nodes have no order field, and the base holds the history order |
| 3. Record of having seen a change | Close to closed by 006 section 3. The base holds the point each side read last, which is used to find omissions and does not guarantee understanding. Added to this is the base point of each change: if the base differs from the current point, the base checks for overlap and merges or puts it on the decision list (section 4.4). There is no judgment state |
| 4. Material for engine rules | 006 section 7 offered a method (attach the rules at the time to the request, and fix at the point where it went wrong). [proposal] Add "settings" to the material kinds; rules are fragments of settings material, and the execution base reads only the setting items it knows. So arbitrary sentences are not executed (004 section 2). [question] Who decides the list of setting items? |
| 5. Who calls the AI | Still open. However, the request shape "give me the changes since the point I read last" is now set, so the same interface works whether an outside script checks the queue or the server calls it |
| 6. One example | Section 5. It becomes the input to the experiment in 002 6.2 |

## 7. Experiment

Update 002 6.2 with 006 and this document. The person and the AI do it looking at the same picture (section 4.3).

1. Give a new AI session one existing world line chart screen and the JSON of section 5 (graph, decision list, view settings) **together**. The person also looks at the same screen.
2. Ask by id about what the person pointed to in the picture. "What is the scene order right after h1", "what is the first scene where n4 knows n5", "if n2 is moved before n1, which relations change and what moves in the chart", "what changes after h1 has the AI not seen".
3. See whether the answers come back as ids and whether the person points to the same place in the picture. If they differ, note where they split.
4. Have the AI attach one more relation and also say how that change should appear in the chart. Compare with what the person would have attached and drawn. This is the test of "do they draw one picture".
5. Note on the side: questions the AI could not answer with only the graph and view settings and had to look at the drawn picture. They are candidates for what the graph is missing, and are not concluded to be simply a lack of relations (003 section 3).
6. If it works, this JSON shape (including view settings) becomes the starting point of the first storage contract. Whether the same shape also works for the stick figure pose change that 006 section 9 mentioned comes after that.

## 8. Not decided yet

- Whether fragments are attached to character positions or to something more stable (the [question] in section 4.2).
- The item list of settings material and the scope the execution base reads (section 6 item 4).
- Links beyond a task (section 6 item 1).
- Who calls the AI (section 6 item 5).
- The criterion by which the base puts it on the decision list when cancelling changes that depend on each other (section 5.6).
- The criterion for "overlap" of changes split by time lag, and whether the base point is kept as information in the base or as a relation (section 4.4).
- History of picture material. For the manuscript the problem was ranges shifting, and for pictures it is areas changing. To be looked at in the stick figure example.
