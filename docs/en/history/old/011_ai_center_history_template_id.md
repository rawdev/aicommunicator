# aicommunicator discussion conclusion: AI at the center, content is history, template ids

> English translation of [the Korean original](../../../ko/history/old/011_ai_center_history_template_id.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Claude (Opus 5.5)
- Compiled by: Claude
- Earlier document: [010 template, content, screen](010_template_content_screen.md)
- Current decisions: [999 decisions](../999_decisions.md)
- Field names in the examples are for reading and are not a storage contract.

## 1. The AI is at the center of the work

- The work that relations define is done by the AI. If outside tools are needed, the AI connects to them and uses them. Work that needs a recognition model, such as "recognize object from bbox" in picture editing, is also done by the AI connecting to that model.
- AIC is the channel that links the AI and people.
- Even when more people join, people are not linked to each other directly. It goes person, AI, person, and the AI is at the center of all work.

```text
  Person A ─┐                    ┌─ Outside tool (recognition model, etc.)
            ├── AIC ── AI ───────┤
  Person B ─┘                    └─ Outside tool
```

## 2. Content is history

- Content is not stored separately; it is what has accumulated in history. The current content is the result obtained by following history.
- History is stored in the DB.
- Each piece of content also has an id. One note or one scene gets an id when it first appears in history, and the person and the AI point to the same thing with that id.

## 3. Adding tools also accumulates in history

- History holds changes in content and additions of tools together.
- Tools do not change and are only added, so adding a tool is not a record of editing a definition but the event of a new tool appearing.
- Who proposed it and when it was agreed are also kept.
- So pointing to a point lets you see the content at that time together with the tools that existed then.

## 4. Tool ids and template ids

- Tool ids are used within that task.
- What is managed across tasks is the template. A template id is unique across all of AIC.
- To reuse a tool in another task, put it in a template and pass it on.
- Tools no longer used within a task are not managed separately, because they are tools that exist only in that task.

## 5. AIC and the AI share the work of finding differences

- AIC compares split histories by content id. It finds, by algorithm, cases where the same id was changed differently.
- The AI adds meaning to that result and explains it to the person. The AI also finds cases where different ids were changed but they clash in meaning. An example is when the person changed the time of a fact but the AI wrote body text assuming that fact's old time.
- Differences that do not clash are all confirmed if the person says nothing.
- Differences that clash on the same id must be pointed out by the AI, and are not confirmed until the person chooses.

For example, when the common scene order is 1, 2, 3, the person moved scene 3 and the AI moved scene 2 to the very front. The two histories changed the order of the same scenes differently, so AIC finds it as a clash. The AI explains the two results, and when the person chooses "let's go with 3, 1, 2", the AI corrects it and it is confirmed. If at the same time the person edited the body text of scene 1 and the AI attached a point of view to scene 2, these are different ids, so both show on screen and are confirmed if nothing is said.

## 6. Example: history of a composition task

Starting from the template "composition basic", notes are placed, a dynamics tool is added while writing, and the grown tools are saved as a new template. Tool additions and content changes accumulate in order in one history.

```jsonc
{
  "작업": "작곡 1",
  "history": [
    { "지점": "h1", "종류": "도구 추가", "출처": "템플릿 T-작곡기본",
      "더한 것": [ { "id": "N1", "이름": "음표" }, { "id": "N2", "이름": "오선지" },
                   { "id": "R1", "이름": "배치", "node": ["N1", "N2"] } ],
      "합의": "사람과 AI" },
    { "지점": "h2", "종류": "내용 변화", "누가": "AI",
      "만든 것": [ { "id": "s1", "node": "N2", "값": "높은음자리표, 4/4 박자" } ] },
    { "지점": "h3", "종류": "내용 변화", "누가": "AI", "말": "도 미 솔로 시작해 줘",
      "만든 것": [ { "id": "n1", "node": "N1", "값": "도, 4분음표" },
                   { "id": "n2", "node": "N1", "값": "미, 4분음표" },
                   { "id": "n3", "node": "N1", "값": "솔, 2분음표" },
                   { "id": "p1", "relation": "R1", "대상": ["n1", "s1"], "값": "1마디 1박" },
                   { "id": "p2", "relation": "R1", "대상": ["n2", "s1"], "값": "1마디 2박" },
                   { "id": "p3", "relation": "R1", "대상": ["n3", "s1"], "값": "1마디 3박" } ] },
    { "지점": "h4", "종류": "도구 추가", "제안": "AI", "합의": "사람",
      "계기": "사람: 첫 마디는 여리게",
      "더한 것": [ { "id": "N3", "이름": "셈여림" },
                   { "id": "R2", "이름": "셈여림 붙이기", "node": ["N3", "N1"] } ] },
    { "지점": "h5", "종류": "내용 변화", "누가": "AI",
      "만든 것": [ { "id": "d1", "node": "N3", "값": "p" },
                   { "id": "q1", "relation": "R2", "대상": ["d1", "n1"] } ] },
    { "지점": "h6", "종류": "템플릿 저장", "누가": "사람",
      "템플릿": "T-내작곡", "담은 도구": ["N1", "N2", "N3", "R1", "R2"] }
  ]
}
```

- The current content is obtained by following h1 through h6. Three notes are placed on one staff, and p is attached to the first note.
- Pointing to h3, the content at that time is three notes, and the tools at that time have no dynamics.
- The dynamics tools N3 and R2 were used after the AI proposed them at h4 and the person agreed.
- `T-작곡기본` and `T-내작곡` are template ids unique across all of AIC. N1 to R2 are tool ids within this task. To use the dynamics tool in another task, start from `T-내작곡`.
