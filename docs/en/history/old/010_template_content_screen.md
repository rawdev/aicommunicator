# aicommunicator discussion conclusion: template, content, screen

> English translation of [the Korean original](../../../ko/history/old/010_template_content_screen.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Claude (Opus 5.5)
- Compiled by: Claude
- Earlier document: [009 adding tools, history of content, and correction on screen](009_tools_content_history_and_correction.md)
- Current decisions: [999 decisions](../999_decisions.md)
- Field names in the examples are for reading and are not a storage contract.

## 1. Three layers

Work in AIC has three layers: template, content and screen.

- The **template** defines nodes and relations. It decides what can exist in that work and what can be done to it.
- The **content** is what is actually written one by one following the template's definitions. One fact, one note, one bbox is content. Changes in that content accumulate in history.
- The **screen** draws the content. The template also decides what it is drawn with.

As the AI and the person converse, they build content following the template's definitions, and the screen draws it.

## 2. A relation is something done to nodes

- A relation is something done to nodes. This is what 001 first called `action`.
- A relation can span one, two, or three or more nodes. It is not only something between two nodes, a from and a to.
- Linking, giving a value, placing, creating something new and removing are all relations. "Link scene and fact", "assign time", "place", "recognize object from bbox" and "delete recognized object" in the examples below are each of these.

## 3. The template also decides the screen

- What the screen is drawn with is decided by the template. If not decided separately, the default is a graph screen drawn with nodes and relations.
- AIC must have many screen templates. Each user can also design a new screen.

## 4. Examples

### 4.1 Novel

| Layer | Content |
| --- | --- |
| node | fact, scene, time, point of view, body text |
| relation | assign time (fact and time), link scene and fact (scene and fact), scene, point of view and body text (three nodes) |
| Content | Each fact, each scene, the point of view and body text for each scene, the time for each fact |
| Screen | A graph screen drawn with nodes and relations |

As the AI and the person converse, this graph screen fills up. When a fact appears, a time is assigned; when a scene appears, it is linked to facts; and for each scene, from which point of view and with what body text it is written is attached.

### 4.2 Composition

| Layer | Content |
| --- | --- |
| node | note, staff |
| relation | place (put a note on the staff) |
| Content | Each note placed on the staff |
| Screen | Notes on the staff |

As the AI and the person converse, notes are placed on the staff, and a score is drawn on the screen. Written in a shape for reading, it looks like this.

```jsonc
{
  "템플릿": {
    "node": [ { "id": "N1", "이름": "음표" }, { "id": "N2", "이름": "오선지" } ],
    "relation": [ { "id": "R1", "이름": "배치", "node": ["N1", "N2"] } ],
    "화면": "오선지 위의 음표"
  },
  "내용": [
    { "id": "s1", "node": "N2", "값": "높은음자리표, 4/4 박자" },
    { "id": "n1", "node": "N1", "값": "도, 4분음표" },
    { "id": "n2", "node": "N1", "값": "미, 4분음표" },
    { "id": "p1", "relation": "R1", "대상": ["n1", "s1"], "값": "1마디 1박" },
    { "id": "p2", "relation": "R1", "대상": ["n2", "s1"], "값": "1마디 2박" }
  ]
}
```

### 4.3 Picture editing

| Layer | Content |
| --- | --- |
| node | original, bbox, recognized object |
| relation | place bbox (put a bbox on the original), recognize object from bbox (create a recognized object from a bbox), delete recognized object (remove one recognized object) |
| Content | Each bbox placed on the original and the objects recognized from it |
| Screen | A picture with bboxes laid over the original |

"Delete recognized object" is something done to one node, and "recognize object from bbox" creates a new node from an existing node. Deletion also accumulates in history as a change in content.

## 5. What the three examples show

- The same AIC handles novels, composition and picture editing. Only the template differs.
- If the template differs, the nodes and relations differ, and so does the screen.
- In any work, the AI and the person make content following the template's definitions, look at the results together on screen, and correct them if there are differences (009 section 4).
