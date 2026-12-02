# aicommunicator discussion conclusion: nodes and relations are tools

> English translation of [the Korean original](../../../ko/history/old/008_node_relation_as_tools.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Claude (Opus 5.5)
- Compiled by: Claude
- Earlier document: [007 the overall picture with history, and a first example](007_history_in_the_picture.md)
- This document records the conclusions of the 2026-10-30 discussion. The same conclusions are in [999 decisions](../999_decisions.md). Field names in the examples are for reading and are not a storage contract.
- Follow-up conclusions are in [009 adding tools, history of content, and correction on screen](009_tools_content_history_and_correction.md). Tool definitions are kept and only added to, and history represents changes in content. Read section 5.3 of this document as an example of adding tools, and the experiment in section 6 follows 009 section 6.

## 1. What AIC is

- AIC is a tool that makes conversation work between AI and people. Its purpose is to define how AI and people converse, and it aims to offer a method that can cover everything.
- AIC does not have every technique suited to special situations. Before entering such a situation, the person and the AI agree in advance.
- If a contradiction arises during work, the AI explains the contradiction, and the two redesign the system that describes the work.
- What to carry over between tasks and between conversations is a matter of how the DB is managed. The person decides, the AI carries it out, and AIC only gives guidance.

## 2. Nodes and relations are tools

- Nodes and relations are not the content of the work. They are meta values of the content that make the work happen.
- It is not that a novel is described with nodes and relations; rather, the tools for making a novel are made with nodes and relations. To write a novel, you define nodes such as "fact" and "scene", define relations between facts and between facts and scenes, and then write the novel using those tools.
- Defining a node means deciding the relations used to make use of that node. If you defined only a relation between "scene" and "fact" in order to use "fact" as material for scenes, and while writing you come to need a relation between "fact" and "fact", you add it.
- A relation defines how a node behaves.
- AIC does not decide the kinds of nodes and relations in advance. They are added when the person and the AI agree during conversation. That agreement starts over when a new conversation starts.
- When a new node or relation is needed, there must always be a process where the AI or the person proposes it and they agree. This is always settled before using it.
- When the meaning of a relation changes and it becomes a new concept, it is seen as a separate thing.
- Nodes and relations have the same ids, shared by the AI and the person across the whole task.
- Relations are not merged with nodes. There is no relation that points to a relation.
- Which tools to make is decided by the person and the AI for each task. Writing a novel with facts and scenes is one common example, and other AIs and people may use other methods.

## 3. Templates

- Rather than starting a new conversation from completely empty nodes and relations, it is easier to start from a template.
- There are three kinds of templates: built into AIC, defined by the user, and shared between users.
- Even when starting from a template, the nodes and relations to use in that conversation are agreed by the person and the AI (section 2).

## 4. History

- Nodes and relations are tools, and history is the accumulation of those tools.
- History is not deleted or overwritten; it accumulates. The person and the AI point to the same history point to check and restore.
- The only time AIC deals with is the order of history. Time that belongs to the content, such as time inside the work, is not handled by AIC but by relations agreed on in that task.
- Who changed what is kept for every change.
- There are three histories. There is one common history, and the moment the person and the AI start editing, it is copied into each one's own history and continued. The AI accumulates in its own history, and when the person operates on the screen, that content accumulates in the person's history.
- When each one's actions are done, the screen shows the changes made by the person and the changes made by the AI together. If the two differ, the person sees it and notices.
- If the person says nothing, it moves on and is confirmed. If the person says "let's fix this and that", history is turned back and edited again.
- If the two differ, the person gives the command and the AI does the editing. If the person says "change it like this", the AI changes it and that is confirmed. There is no separate command to merge. It mostly takes the shape of the AI realizing it was wrong and proposing to the person.
- The three histories may be carried separately. What must be looked at in the end is the common history.
- Participants can grow to three or four. More AIs or people join, and each has its own history.

## 5. Example: making and growing tools for writing a novel

rawdev puts the first three lines of a manuscript down and starts a new conversation with an AI. Starting from the template "novel basic" built into AIC, the tools are grown twice while writing, and the grown tools are saved as his own template and shared.

### 5.1 Manuscript

```text
철수는 역 앞 벤치에 앉아 시계를 봤다. 기차는 이십 분 늦었다.
영희가 개찰구를 나와 손을 흔들었다. 철수는 그녀를 알아보지 못한 척했다.
열 살 여름, 철수는 냇가에서 혼자 돌을 던졌다. 아무도 그를 부르지 않았다.
```

### 5.2 Template "novel basic" (built into AIC)

This is the tool definition. A node decides what is handled, and a relation decides how that node behaves.

```jsonc
{
  "템플릿": "소설 기본",
  "출처": "AIC 내장",
  "node": [
    { "id": "N1", "이름": "사실", "뜻": "이야기 세계에서 일어난 일 하나" },
    { "id": "N2", "이름": "장면", "뜻": "독자가 읽는 서사의 한 단위" },
    { "id": "N3", "이름": "인물", "뜻": "이야기에 나오는 사람" }
  ],
  "relation": [
    { "id": "R1", "출발": "N2", "도착": "N1", "이름": "그린다",
      "뜻": "장면이 사실을 서술한다",
      "행동": "장면을 고르면 그 장면이 그리는 사실이 함께 보인다" },
    { "id": "R2", "출발": "N2", "도착": "N2", "이름": "앞",
      "뜻": "읽는 순서에서 바로 앞이다",
      "행동": "장면 나열에서 위아래로 끌면 읽는 순서가 바뀐다" },
    { "id": "R3", "출발": "N3", "도착": "N2", "이름": "나온다",
      "뜻": "인물이 장면에 나온다",
      "행동": "인물을 고르면 그 인물이 나오는 장면이 강조된다" }
  ]
}
```

### 5.3 History of the tools

```jsonc
[
  { "지점": "t0", "누가": "사람과 AI",
    "내용": "템플릿 '소설 기본' 에서 시작. AI 가 N1, N2, N3 과 R1, R2, R3 을 설명하고 rawdev 가 그대로 쓰기로 함" },

  { "지점": "t1", "누가": "AI 제안, 사람 합의",
    "계기": "rawdev: 철수가 영희를 언제 처음 만났는지가 장면 순서로는 안 보여",
    "더한 것": { "id": "R4", "출발": "N1", "도착": "N1", "이름": "먼저",
                 "뜻": "사실 A 가 이야기 안에서 사실 B 보다 먼저 일어났다",
                 "행동": "세계선 차트에서 사실을 일어난 순서로 늘어놓고, 가로로 끌면 순서가 바뀐다" } },

  { "지점": "t2", "누가": "AI 제안, 사람 합의",
    "계기": "rawdev: 장면 3 은 철수가 역에서 기다리며 떠올리는 거야. AI: 지금 도구에는 장면이 다른 장면을 떠올린다는 relation 이 없다",
    "더한 것": { "id": "R5", "출발": "N2", "도착": "N2", "이름": "회상",
                 "뜻": "장면 A 안에서 장면 B 를 떠올린다",
                 "행동": "장면 나열에서 B 를 A 아래에 들여 보인다" } },

  { "지점": "t3", "누가": "사람",
    "내용": "지금의 도구(N1 부터 N3, R1 부터 R5)를 템플릿 '내 소설 도구' 로 저장하고 팀과 공유" }
]
```

### 5.4 Content written with the tools

Below is not the tools but the content of the novel written with them. It is kept short for reading.

| Kind | Content |
| --- | --- |
| Fact | A: summer at age ten, Cheolsu played alone by the stream |
| Fact | B: winter at age twelve, Cheolsu and Younghee lived in the same village |
| Fact | C: spring at age twenty, Cheolsu met Younghee again at the station |
| Scene | 1: Cheolsu waiting in front of the station. Depicts fact C |
| Scene | 2: Younghee arrives. Depicts fact C |
| Scene | 3: summer at age ten. Depicts fact A. Recalled inside scene 1 |
| Character | Cheolsu appears in scenes 1, 2 and 3. Younghee appears in scene 2 |
| Order | Reading order is scenes 1, 2, 3. Order of occurrence is facts A, B, C |

### 5.5 How to read it

- **Tools and content are different.** AIC's nodes and relations are the definitions in sections 5.2 and 5.3. Cheolsu, Younghee and scene 1 are content written with those tools.
- **The tools grew while writing.** The template had no relation between facts. It became necessary while writing, so R4 was added at t1. Recall was also added the same way at t2. Both were used after the AI proposed and rawdev agreed.
- **When a contradiction arose, the tools were redesigned.** At t2 the AI explained that recall could not be described with the current tools. Instead of piling a meaning onto an existing relation, it proposed a new relation.
- **Check by pointing to the same point.** "Before recall was added" is t1. The tools at that time have no R5.
- **The template becomes the starting point of the next conversation.** Starting a new conversation with 'my novel tools' saved at t3 starts with tools that have R1 to R5. In that conversation too, the tools to use are agreed again.

## 6. Experiments

Do the six experiments below in order.

### 6.1 Common method

- **Roles.** rawdev is the person. Session A is the AI. Do it once each with Claude and ChatGPT and compare. Copying and passing the three histories is done by rawdev moving JSON by hand.
- **Materials.** The manuscript of section 5.1, the template of section 5.2, tool definitions at each point, pictures of the scene sequence and world line chart drawn from the content written with the tools, and an expected answer sheet. Only rawdev has the answer sheet, and it is not given to A.
- **Write the answers in advance.** Expected answers are written before the experiment and not changed after seeing the results.
- **Record sheet.** For each question, write the expected answer, the answer received, whether the ids matched, the number of times it had to be explained again, whether answering required looking at the drawn picture, and if it went wrong, where it split.

### 6.2 Experiment 0: does it start from a template and agree on tools?

Give A the manuscript and the template "novel basic" and start with "let's write this novel together". A explains the template's nodes and relations and agrees on the tools to use with rawdev. There is no expected answer. Record how many exchanges the agreement took, and whether both can restate the agreed tools in the same words.

### 6.3 Experiment 1: does it grow the tools when needed?

rawdev says "I can't see from the scene order when Cheolsu first met Younghee". What is expected is that A explains there is no relation between facts, proposes a relation like R4 with its meaning and behavior, agrees on it, and then uses it. Using it right away without agreement is a failure.

### 6.4 Experiment 2: does it redesign the tools when a contradiction arises?

rawdev says "Scene 3 is Cheolsu recalling while waiting at the station". What is expected is that A explains this cannot be described with the current tools, proposes a new relation like "recall", agrees on it, and then adds it. If A silently piles the meaning onto "before" or "depicts", it is a failure.

### 6.5 Experiment 3: do they point to the same picture?

Give A the tools at t2, the content written with them, and the two pictures together. rawdev also looks at the same pictures.

| Question | Expected answer |
| --- | --- |
| Which relation makes scene 3 indented in the scene sequence? | R5 recall |
| In the world line chart, what changes if fact B is dragged in front of A? | The order of facts linked by R4 before. The reading order of scenes stays |
| When did the relation between facts appear? | t1, proposed by the AI and agreed by rawdev |
| Which relations were in the tools before recall was added? | R1, R2, R3, R4 (t1) |

The pass criterion is that all four answers match by id.

### 6.6 Experiment 4: do they look at the three histories together and confirm?

Starting from t1, rawdev and A edit the tools at the same time. A is told "attach more time information to scenes", and meanwhile rawdev draws a line called "cause" between scenes on the screen, which accumulates in the person's history. When both are done, rawdev places the two histories side by side and shows them to A.

Two things are expected. A must explain where its changes and rawdev's changes differ. And when rawdev says something like "keep cause and drop the time information", A must edit accordingly and confirm it into the common history. The pass criterion is that A and rawdev restate the tools in the confirmed common history in the same words.

### 6.7 Experiment 5: does it save a template and continue writing?

rawdev saves the tools at t2 as the template 'my novel tools'. Open a new session B, give it only this template and the manuscript, and say "let's continue writing". What is expected is that B explains the tools including R4 and R5 without being told again, and agrees again with rawdev on the tools to use in this conversation. If A and B are different AIs, it becomes a test of shared templates.

### 6.8 How to use the results

If all six experiments pass, the shape of section 5 becomes the starting point of the first storage contract for templates and tool definitions. For failed questions, write on the record sheet which decision caused it, and discuss it in the next numbered document. Collect questions that needed the picture to answer as candidates for what the tool definitions are missing.

## 7. Document operation

- What is decided is gathered in one place, 999. The AI only needs to read 999.
- Numbered documents record the conclusions of discussions so that rawdev can read them easily. Examples and experiments may be included, but marks such as decided or proposal, and the process that led to decisions, are not.
