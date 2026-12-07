# 플러그인 화면 사이에 데이터를 넘기는 설계 초안

상태: 정함(2026-12-06), 코어 구현(f0195ea) 뒤 13절 17번으로 받는 쪽 규정을 고침. 같은 날 rawdev 가 첫 초안(코어가 두 플러그인을 한 번에 잇는 `transfer`)을 읽고 "내보내고 끝나는 두 단계와 AI 의 감독" 으로 다시 정했다. 정한 것은 13절에 있다. "제안" 이라 적은 것은 구현하며 다듬을 세부안이다. 12절에 남은 정할 것은 없고, 14절은 2026-12-07 에 제안으로 적고 같은 날 정했다(13절 21번). 999 와 032 와 design 문서는 정한 뒤 고친다.

## 0. 요약

- **목표.** 한 화면의 데이터를 같은 작업의 다른 화면에서 쓴다. 데이터는 AIC 안에서 파일로 움직이고, AI 는 데이터 전체를 읽지 않고도 그것이 무엇인지 알고 넣는 방법을 지시한다.
- **두 단계로 나눈다.** 내보내기와 들이기는 서로 모르는 두 번의 호출이고, 둘 사이에 있는 것은 데이터 파일 하나뿐이다.
  - 원본 플러그인은 데이터를 내보내고 끝난다. 그 데이터가 어디로 가는지 모른다.
  - 대상 플러그인은 데이터 파일과 AI 의 지시로 들인다. 원본 플러그인을 몰라도 된다.
- **흐름.** AI 가 `export_data` 로 내보낸다. 코어가 데이터 id 와 설명을 준다. AI 가 설명을 읽고 들이기 지시(JSON)를 쓴다. `import_data` 를 미리보기로 불러 무엇이 생기고 바뀌고 빠지는지 본다. 실제로 들인다. 대상을 읽어 확인하고 사람에게 말한다.
- **데이터의 모양.** 플러그인은 AIC 의 JSON 모양 다섯 가지(나무, 표, 그래프, 목록, 파일) 가운데 하나로 내보내고, 그 안의 칸은 플러그인이 정한다. 플러그인 사이에는 표준 형식(Markdown, CSV, OPML 등)을 쓰지 않는다. 공통 형식은 데이터의 모양과 파일까지이고, 칸의 뜻을 해석하는 것은 AI 다.
- **받는 쪽이 받는 것을 밝히고 AI 가 그대로 바꾼다.** 대상 플러그인은 받는 칸(종류, 꼭 있어야 하는지, 정해진 값)과 받는 파일(형식)을 `describe()` 에 정확히 밝힌다. AI 는 데이터를 그 규정에 맞게 바꾸는 지시를 쓰고, 코어는 지시대로 칸을 바꾼 뒤 규정과 견주어 맞지 않으면 들이지 않는다. 대상 플러그인은 규정에 맞는 데이터만 받는다(4절, 8.1절, 13절 17번).
- **크기 한도를 두지 않는다.** 데이터는 AIC 의 임시 폴더 안에서 파일로 움직이고 AI 는 id 와 설명만 다룬다. 실제 한도는 플러그인 실행기의 메모리와 시간뿐이고, 큰 데이터는 나눠 들인다(6절).
- **잠깐 쓰고 버리는 파일이다.** 데이터 파일은 AIC 의 data 폴더 안의 임시 폴더(`<AIC data 폴더>/exchange/`)에만 있다. DB, 작업의 저장소, 작업 폴더에는 두지 않는다. 코어를 켜거나 끌 때, 그리고 마지막으로 쓴 뒤 하루가 지나면 지운다. 화면에 보이지 않고 history 에도 들지 않는다(3.4절, rawdev 2026-12-06).
- **AIC 의 내부 기능이다.** 이 PC 의 경로를 받거나 돌려주지 않으므로 원격 참여자도 두 도구를 쓴다(7절). 데이터 파일은 임시 폴더에만 있다. 들인 그림이 10MB 를 넘으면 코어가 보통의 작업 파일 규칙대로 작업 폴더의 그 화면 폴더에 쓰지만, 그 경로는 누구에게도 보이지 않는다.
- **그림은 줄이거나 거절하지 않는다.** 그림도 파일이므로 크기 때문에 작게 그리거나 들이기를 거절하지 않는다. 대상은 보통의 작업 파일 규칙(10MB 까지 DB, 넘으면 작업 폴더, 한도 1GB)대로 저장한다(3.3절, rawdev 2026-12-06).
- **그대로 두는 것.**
  - 플러그인은 보여 주고 공유하며, 만드는 일은 AI 가 한다(rawdev 2026-11-25, 2026-12-05). 내보내기는 공유이고, 무엇을 어디에 어떻게 넣을지는 AI 가 정한다.
  - 플러그인끼리 직접 주고받지 않는다(rawdev 2026-12-04, table.md). 플러그인은 다른 인스턴스의 record 를 읽지 못한다.
  - 들인 내용은 보통의 조작과 같이 검사(`validate`), 변경 기록, 커서를 거친다.
  - 원본이 바뀌면 따라 바뀌는 "살아 있는 연결" 은 하지 않는다. 필요하면 AI 가 다시 내보내고 들인다.

## 1. 지금

1. **구조는 AI 가 옮긴다.** AI 가 한 화면을 `read_concept` 나 `read_content` 로 읽고, 다른 화면에서 `apply_operation` 으로 다시 만든다. 작은 것은 이것으로 충분하다. 가지 200개짜리 마인드맵이나 500행 표에서는 느리고, AI 의 입력과 출력을 많이 쓰고, 옮기는 동안 틀릴 수 있다.
2. **그림, 소리, 영상은 작업 파일로 옮긴다.** record 가 파일 id(`file-3`)를 가리키면 다른 화면도 같은 id 를 가리킬 수 있다. 예를 들어 표 화면의 `source.set` 은 다른 화면이 작업에 넣은 CSV 파일의 id 를 받는다(table.md 3.3절, rawdev 2026-12-04).
3. **고른 것은 글로 간다.** 사람이 화면에서 골라 보낸 선택은 그 플러그인의 `describeSelection` 이 쓴 글로 AI 에게 간다(032 30절). 그 글을 다른 화면의 범위로 쓰는 것은 AI 의 일이다.
4. **이미 있는 연결.** HTML 디자인과 HTML 슬라이드는 `data-aic-screen` 표시로 같은 작업의 다른 화면을 저장한 HTML 파일 안에 넣는다. 파일을 저장할 때 코어가 그 화면의 같은 기준 상태를 엮는다(032 30절 15번, html-design.md 17절, html-slides.md 22절, rawdev 2026-12-05).
5. **기다리던 요청.** 애니메이션은 SVG 그림 화면의 그림을 들이는 코어 계약을 요청해 두었고(animation.md 10절 2번), HTML 디자인은 지난 결과물 들이기(`page.adopt`)를 후속으로 두었다(html-design.md 1절).

빠진 것은 구조를 가진 데이터를 넘기는 방법이다.

## 2. 두 단계

```text
원본 화면 --export_data--> 데이터 파일(data-4) + 설명
                                 |
                       AI 가 설명을 읽고 지시를 쓴다
                                 |
대상 화면 <--import_data(data-4, 지시, preview)-- 미리보기 확인
대상 화면 <--import_data(data-4, 지시)-- revision 하나
                                 |
                       AI 가 대상을 읽어 확인하고 사람에게 말한다
```

1. **내보내기는 읽기다.** 커서가 필요 없고 원본 화면에 아무것도 적지 않는다(3절).
2. **AI 가 지시한다.** 한 플러그인에서 나온 데이터를 다른 플러그인이 모두 받을 수는 없다. 어느 부분을, 어느 칸을 어느 칸으로, 무엇을 버리고, 어디에 넣을지는 AI 가 설명을 보고 정한다(4절).
3. **들이기는 보통의 쓰기다.** 미리보기로 먼저 보고, 실제 들이기는 `apply_operation` 처럼 커서를 쥐고 검사와 변경 기록을 거치며 `restore` 로 되돌릴 수 있다(5절).
4. **둘은 따로 부른다.** 한 데이터를 두 화면에 들일 수도 있고, 내보내기만 하고 들이지 않을 수도 있다. 원본과 대상을 한 번에 잇는 도구는 두지 않는다.

## 3. 내보내기(`export_data`)

### 3.1 도구(제안)

```json
{
  "document": "d1",
  "instance": "p2",
  "scope": { "selection": "sel12" },
  "doing": "Exporting the picked branches"
}
```

- `scope` 는 셋 가운데 하나이거나 없다.
  - 없으면 화면 전체.
  - `{ "records": ["n3", "n4"] }`: AI 가 `read_concept` 로 읽고 고른 id. 코어가 그 인스턴스의 record 인지 확인한다.
  - `{ "selection": "sel12" }`: 사람이 이 AI 에게 보낸 선택(`shareSelection`, `read_selection`). 선택은 이미 보낸 사람과 받는 AI 대화가 정해진 것이므로 "누구의 고른 것인가" 를 따로 정하지 않는다. 코어는 선택의 `records` 와 `payload` 를 그대로 플러그인에 넘긴다. record 로 나타나지 않는 고른 것(표의 셀, HTML 요소, 스토리의 문단)은 `payload` 로 플러그인이 읽는다.
- `picture: { format: "svg" | "png", size?, view? }` 를 주면 플러그인의 내보내기 함수 대신 지금의 `renderOutput` 과 PNG 그리기로 그림을 만들어 `file` 모양으로 내보낸다(3.3절). 그림을 내는 화면이면 모두 된다.
- 내보내기는 읽기이므로 커서가 필요 없고, 편집 인스턴스가 아닌 화면에서도 된다.
- **어느 상태를 내보내나.** 사람 화면과 같은 상태, 곧 AI 의 상태에 다른 참여자의 아직 공통에 들지 않은 변경을 얹은 상태다. 선택을 설명할 때(`describeSelection`)와 같은 규칙이다(032 30절 3번). 사람이 방금 만든 가지를 고르고 보냈는데 내보낸 데이터에 없으면 안 되기 때문이다. 얹은 변경이 있으면 설명에 그 revision 들을 적는다.

### 3.2 플러그인 함수(제안)

`exportData(state, { scope })` 를 선택 함수로 더한다(plugin-system.md 5절). 돌려주는 것은 3.3절의 모양 가운데 하나이고, 칸의 뜻과 데이터에 담지 않은 것을 함께 적는다.

```json
{
  "shape": "tree",
  "fields": { "name": "Branch name", "color": "Branch color: red, orange, yellow, green, teal, blue, purple, gray, or none", "stickers": "Memo ids attached as stickers" },
  "roots": [ { "id": "n1", "name": "Launch", "children": [ { "id": "n2", "name": "Risks", "color": "red", "children": [] } ] } ],
  "notIncluded": [ { "what": "playback sequences", "count": 2 }, { "what": "recordings", "count": 1 } ]
}
```

- `fields` 는 이 데이터의 항목이 가진 칸과 그 뜻이다. 대상 플러그인과 AI 가 이것을 보고 칸을 맞춘다.
- `notIncluded` 는 원본에 있었지만 데이터에 담지 않은 것이다. 항목은 `{ what, count?, note? }` 이고 `what` 은 사람이 알아볼 영어 낱말이다.
- 거절은 지금처럼 `{ error, summary }` 다(예: 빈 화면, 지워진 record 만 고른 선택).
- 선택 함수를 더하는 것은 호환되는 변경이므로 계약 버전 `0.1` 은 그대로 둔다(plugin-system.md 12절).

### 3.3 AIC 의 JSON 모양(제안)

모든 데이터는 `{ shape, fields, notIncluded, ... }` 를 지니고, 몸통은 모양마다 다르다. 항목마다 `id` 를 두고 플러그인의 칸은 항목의 칸으로 그대로 둔다. 코어는 모양과 `id` 와 `children`, `from`, `to` 같은 뼈대만 보고 칸의 뜻은 읽지 않는다.

| 모양 | 몸통 | 쓰는 화면 |
| --- | --- | --- |
| `tree` | `roots: [{ id, ...칸, children: [...] }]` | 마인드맵, 트리, 계획 |
| `table` | `columns: [{ key, name, type, unit? }]`, `rows: [[...]]`, 또는 큰 표면 `rowsFile`(작업 파일 id) | 표 |
| `graph` | `nodes: [{ id, ...칸 }]`, `edges: [{ id, from, to, ...칸 }]` | 순서도 |
| `list` | `items: [{ id, ...칸 }]` | 스토리의 장면과 문단, 과정 기록, 코드 조각, SVG 그림과 애니메이션의 부품, 효과음, 영상의 자막 |
| `file` | `files: [{ key, mediaType, bytes, name, width?, height?, file? }]` | 그림(코어가 만든 것), 이미 있는 작업 파일(WAV, 영상 원본, PNG 원본) |

- 마인드맵의 잇는 선처럼 나무에 담기지 않는 것은 플러그인이 나무 옆에 칸을 더해 담는다(예: `links: [{ from, to, label }]`). 그 칸도 `fields` 에 뜻을 적는다.
- `file` 의 항목에 `file` 이 있으면 이미 있는 작업 파일을 id 로 가리키는 것이고 바이트를 복사하지 않는다. 없으면 코어가 만든 그림이고, 그 그림도 데이터 파일과 함께 임시 폴더에 있는 임시 파일이다.
- 그림은 크기 때문에 줄이거나 거절하지 않는다. 파일이기 때문이다(rawdev 2026-12-06). 대상 화면이 `file` 을 들이면 그 그림은 보통의 작업 파일 규칙대로 저장된다. 10MB 까지는 DB 에 들고, 10MB 를 넘으면 코어가 작업 폴더 안 그 화면의 폴더(`aic-screens/<플러그인 id>/<인스턴스 id>/`)에 쓴다. 한도는 1GB 다(work-folder.md 2절 14번, 12절 33번). 3D 텍스처 같은 다른 파일도 같다.
- 표의 `rowsFile` 도 복사하지 않고 작업 파일 id 를 가리킨다. 지금 표 화면이 큰 데이터를 다루는 방법(`source`)과 같다.

### 3.4 데이터 파일(제안)

데이터 파일은 한쪽에서 다른 쪽으로 건네는 동안만 있는 임시 파일이다. 데이터를 주고받는 데 데이터베이스를 쓸 까닭이 없기 때문이다(rawdev 2026-12-06).

1. **두는 곳.** 코어가 내보낸 JSON 을 AIC 의 data 폴더 안의 임시 폴더(예: `<AIC data 폴더>/exchange/`)에 파일로 둔다. `picture` 로 만든 그림도 같은 곳의 임시 파일이다. DB, 작업의 저장소, 작업 폴더에는 두지 않는다.
2. **id.** 이 코어 안의 차례 번호로 `data-4` 처럼 쓴다. 파일에는 만든 작업, 만든 참여자, 원본 인스턴스, 그때의 revision, 범위, 모양을 함께 적는다.
3. **지우는 때.** 코어를 켤 때와 끌 때 폴더를 비운다. 그 사이에는 마지막으로 내보내거나 들인 뒤 하루가 지난 파일을 지운다. 들인 바로 뒤에는 지우지 않는다. AI 가 한 데이터를 여러 화면에 들이거나 나눠 들일 수 있기 때문이다.
4. **같은 코어에서만 쓴다.** AI 는 자기가 붙은 코어에서 `export_data` 와 `import_data` 를 모두 부르므로, 한 데이터 파일은 만든 코어에서만 쓰인다. 같은 서버 DB 저장소를 쓰는 다른 코어는 이 파일이 필요 없다.
5. **보이지 않고 남지 않는다.** 데이터 파일은 어느 화면에도 보이지 않고 history 에도 들지 않는다. history 에는 들이기가 있었다는 것(원인)과 그로 생긴 변경만 남는다(5.4절 3번). 지운 뒤에 그 데이터 id 로 들이려 하면 `data_not_found` 로 거절하고, AI 는 다시 내보낸다.

### 3.5 설명

`export_data` 는 데이터의 내용이 아니라 설명을 돌려준다. 코어가 모양을 알기 때문에 숫자와 표본은 코어가 만들고, 칸의 뜻은 플러그인의 `fields` 를 옮긴다.

```json
{
  "data": "data-4",
  "from": { "instance": "p2", "plugin": "aic.mindmap", "revision": "h120", "scope": { "selection": "sel12" } },
  "shape": "tree",
  "counts": { "items": 214, "roots": 1, "depth": 5, "byDepth": [1, 6, 31, 98, 78] },
  "fields": { "name": "Branch name", "color": "Branch color ...", "stickers": "Memo ids attached as stickers" },
  "samples": [ { "id": "n1", "name": "Launch" }, { "id": "n2", "name": "Risks", "color": "red", "stickers": ["memo3"] } ],
  "notIncluded": [ { "what": "playback sequences", "count": 2 } ],
  "parts": { "suggested": 1 },
  "note": "Included changes by other participants not yet merged: h121"
}
```

- `counts` 는 모양마다 다르다. 나무는 항목 수, 깊이, 깊이마다의 수, 표는 행과 열의 수, 그래프는 노드와 선의 수, 목록은 항목 수, 파일은 파일 수와 바이트다.
- `samples` 는 앞의 몇 항목이다(제안: 다섯, 긴 글은 200자에서 자른다). 나무는 위쪽 두 층을 먼저 보인다.
- `parts` 는 한 번에 들이기에 큰 데이터를 몇으로 나누기를 권하는지다(6절).
- AI 가 내용을 더 보아야 하면 원본 화면을 지금처럼 `read_concept` 로 읽는다. 데이터 파일 전체를 돌려주는 도구는 두지 않는다.

## 4. AI 의 일: 들이기 지시

데이터의 뜻을 해석하는 것은 AI 다. 대상 화면은 받는 것을 정확히 밝히고(8.1절), AI 는 설명(3.5절)과 그 규정을 보고 데이터를 규정에 맞게 바꾸는 지시를 JSON 으로 쓴다. 코어는 지시대로 바꾸고 규정과 견준다. 지시의 말은 모든 플러그인이 함께 쓰는 작은 목록이고, 플러그인마다 다른 것은 `options` 에만 둔다(13절 16번).

| 칸 | 뜻 | 누가 쓰나 | 예 |
| --- | --- | --- | --- |
| `select` | 데이터의 어느 부분인가 | 코어가 자른다 | `{ "subtree": "n2" }`, `{ "rows": [0, 499] }`, `{ "items": ["it3", "it4"] }`, `{ "depth": 2 }` |
| `map` | 데이터의 칸을 대상의 칸으로, 필요하면 값도 바꾼다 | 코어가 바꾼다 | `{ "name": "title" }`, `{ "shape": { "to": "kind", "values": { "rect": "process", "diamond": "decision" }, "else": "process" } }` |
| `drop` | 넣지 않을 데이터의 칸. 대상이 받는 칸이라도 사람이 원하지 않으면 뺀다 | 코어가 뺀다 | `["color"]` |
| `place` | 어디에 넣나. 대상이 밝힌 방법 가운데 하나 | 코어가 규정과 견주고 플러그인이 넣는다 | `{ "mode": "append" }`, `{ "mode": "replace", "at": "tb2" }`, `{ "mode": "under", "at": "t3" }` |
| `options` | 대상 플러그인만의 선택. 대상이 밝힌 것만 | 코어가 규정과 견주고 플러그인이 쓴다 | `{ "keepStickers": true }` |

`map` 의 값은 대상 칸의 이름이거나, 값도 바꿀 때는 `{ to, values?, else?, as? }` 다(제안).

- `to`: 대상 칸의 이름.
- `values`: 데이터의 값에서 대상의 값으로. 대상 칸에 정해진 값의 목록이 있을 때 쓴다.
- `else`: `values` 에 없는 값이 왔을 때 쓸 값. 없으면 그 항목은 규정에 맞지 않는 것으로 거절된다.
- `as`: `text`, `number`, `boolean`, `lines` 가운데 하나로 값의 종류를 바꾼다. 바뀌지 않는 값(글 "abc" 를 수로)은 거절된다. `lines` 는 글을 줄바꿈(`\r\n` 과 `\n`)에서 나눠 글의 목록(`texts`)으로 한다. 글 끝의 줄바꿈이 만드는 마지막 빈 줄 하나는 빼고, 가운데의 빈 줄은 빈 글로 남긴다. 빈 글을 받지 않는 대상은 플러그인이 그 줄을 빼고 `dropped` 에 적는다(스토리가 그렇다). 이미 글의 목록이면 그대로 두고, 수와 true, false 는 한 줄의 목록이 된다. 거꾸로 `text` 는 글의 목록을 `\n` 으로 이어 한 글로 한다. 그래서 과정 기록의 `decided`(글)를 스토리의 `lines`(글의 목록)로, 스토리의 `lines` 를 과정 기록의 `decided` 로 넘길 수 있다. `lines` 는 값 하나를 바꾸는 `values` 와 함께 쓰지 않는다(13절 20번).

코어가 하는 일은 이 차례다.

1. `select` 로 자른다(6절).
2. `drop` 의 칸을 빼고 `map` 대로 칸 이름과 값을 바꾼다. 한 칸을 빼면서 바꾸거나, 두 칸을 같은 대상 칸으로 바꾸면 지시가 틀린 것이다. `map` 에 없는 칸은 이름이 그대로 간다. 뼈대(`id`, `children`, `from`, `to`, 표의 열 열쇠 밖의 것, 파일의 열쇠)는 건드리지 않는다.
3. 대상이 밝히지 않은 칸과 옆 칸은 코어가 빼고 `dropped` 에 칸 이름과 수를 적는다. AI 가 모든 칸을 하나하나 버리라고 적지 않아도 되게 하려는 것이고, 무엇이 빠졌는지는 미리보기에서 보인다.
4. 모든 항목을 규정과 견준다. 꼭 있어야 하는 칸이 없거나, 종류가 다르거나, 정해진 값 밖의 값이거나, 받지 않는 파일 형식이면 아무것도 들이지 않고 `data_not_accepted` 로 거절한다(5.5절). 거절에는 맞지 않는 항목과 칸과 값을 앞 20개까지 싣는다. AI 는 `map` 을 고쳐 다시 부른다.
5. `place` 의 방법과 `options` 의 이름과 종류를 규정과 견준다.
6. 규정에 맞는 데이터와 `place`, `options` 만 대상 플러그인에 넘긴다.

예: 사람이 마인드맵에서 "위험" 가지를 골라 보내고 "이걸 계획의 출시 준비 아래에 넣어 줘" 라고 했을 때. 계획이 `title` 은 꼭 있어야 하는 글로 밝혔고 `color` 와 `stickers` 는 받지 않는다면, 코어가 그 둘을 빼고 `dropped` 에 적는다.

```json
{
  "select": { "subtree": "n2" },
  "map": { "name": "title" },
  "place": { "mode": "under", "at": "t3" }
}
```

## 5. 들이기(`import_data`)

### 5.1 도구(제안)

```json
{
  "document": "d1",
  "instance": "p5",
  "data": "data-4",
  "instructions": { "select": { "subtree": "n2" }, "map": { "name": "title" }, "place": { "mode": "under", "at": "t3" } },
  "preview": true,
  "base_revision": "h121",
  "request_id": "r-32",
  "human_words": "put the risks under launch preparation in the plan"
}
```

- `preview: true` 면 쓰지 않고 결과만 돌려준다. 빼면 실제로 들인다.
- 쓰기 도구의 공통 칸(`request_id`, `base_revision`, `doing`, `done`, `tip`)과 원인 칸(`human_words`, `selection`)은 `apply_operation` 과 같다(ai-tools.md 1절).

### 5.2 플러그인 함수(제안)

`importData(state, { data, instructions }, ctx)` 를 선택 함수로 더한다.

- `data` 는 코어가 4절의 차례로 자르고 바꾸고 견준 데이터다. 항목에는 대상이 밝힌 칸만, 밝힌 종류와 값으로 있다. 그래서 플러그인은 다른 플러그인의 칸 이름을 알 필요가 없다.
- `instructions` 에는 `place` 와 `options` 만 남는다(큰 표의 `rowsFile` 처럼 코어가 자르지 못한 `select` 는 남긴다). 둘 다 이미 규정과 견주었다. 플러그인은 `place.at` 의 record 가 있는지처럼 상태를 보아야 아는 것만 검사하고, 맞지 않으면 `INVALID_INPUT` 으로 거절한다.
- 돌려주는 것은 `plan` 과 같은 `{ changes, summary }` 에 `dropped`(버린 것, `{ what, count?, note? }`)를 더한 것이다. 새 record 는 `plan` 처럼 임시 이름과 `prefix` 로 만들고 코어가 id 를 정한다.
- **임시 이름과 똑같은 글.** 코어는 저장할 때 내용 안의 글 값 가운데 새 record 의 임시 이름과 정확히 같은 것을 진짜 id 로 바꾼다(`apply_operation` 과 같다). 들이는 글은 다른 화면에서 사람이 쓴 것이라, 그런 글이 우연히 있으면 id 로 바뀐다. 코어는 그 글과 record 를 가리키는 값을 가리지 못한다. 그래서 데이터의 글 값 가운데 이 들이기에서 진짜 id 로 바뀐 임시 이름과 똑같은 것이 있으면 아무것도 들이지 않고 `data_not_accepted` 로 거절하며, 그 항목과 칸과 값을 싣는다. 미리보기와 실제 들이기가 같다. 같은 꼴이라도 이 들이기가 쓰지 않은 이름이면 글 그대로 들어간다. 이 검사는 모든 플러그인에 같으므로 플러그인이 들이는 글을 따로 거절하지 않아도 된다(2026-12-07, 스토리가 하던 거절은 뺐다).
- 대상 플러그인은 원본 플러그인을 모른다. 모양과 `fields` 와 지시만 본다.

### 5.3 미리보기

1. 코어는 실제 들이기와 같은 차례로 `importData` 를 부르고 `validate` 까지 돌린 뒤 저장하지 않는다. `base_revision` 을 주면 실제 들이기처럼 먼저 기준을 보고, 쓸 수 없는 기준(없는 기준, 옮긴 뒤에 도착한 옛 기준, 내 history 의 끝보다 앞선 기준 같은 것)이면 실제 들이기와 같은 코드와 까닭과 글로 거절한다. 이때도 아무것도 쓰지 않는다. 그래서 미리보기가 된 기준으로 실제 들이기가 기준 때문에 거절되는 일이 없다. 빼면 가장 새 revision 이다.
2. 돌려주는 것: 만들고 바꾸고 지울 record 의 종류마다의 수, 새로 생길 것의 앞 몇 개의 이름, `dropped`, `validate` 의 알림과 오류, 지금 대상 화면에서 바뀌는 곳(예: `replace` 로 사라질 표의 행 수).
3. 미리보기는 커서를 쥐지 않는다. 쓰지 않기 때문이다.
4. AI 는 미리보기가 사람의 뜻과 맞는지 보고, 사람이 만든 것을 지우거나 바꾸게 되면 먼저 묻는다.

### 5.4 실제 들이기

1. `apply_operation` 과 같은 쓰기다. 기준까지 다른 참여자의 변경을 합치고, 커서를 쥐며(cursor.md 4절), 대상은 편집 인스턴스여야 한다(아니면 `not_editing_instance`, AI 는 먼저 `propose_switch` 로 옮긴다).
2. 받은 변경은 대상 플러그인의 `validate`, 참조 색인, 변경 기록을 지나 revision 하나로 저장된다. 그 revision 하나로 되돌릴 수 있다(`restore`, 사람의 Ctrl+Z).
3. revision 의 원인(`cause`)에 `importData: { data, from: { instance, plugin, revision }, instructions }` 를 적는다. 데이터 파일은 곧 지워지므로 history 에 남는 것은 이 원인과 바뀐 record 뿐이다. `tool` 칸은 지금처럼 AI 의 대화창 이름이다.
4. 응답: 새 revision(다음 요청의 기준), 요약, `dropped`, 새로 생긴 record(`read_changes` 의 `New records` 와 같은 모양).
5. 들인 뒤 AI 는 대상을 `read_concept` 나 화면의 aiGuide 가 권하는 방법으로 읽어 확인하고, 무엇을 넣었고 무엇이 빠졌는지 사람에게 한두 문장으로 말한다.

### 5.5 거절(제안)

| reason | 코드 | 때 |
| --- | --- | --- |
| `export_unsupported` | `UNSUPPORTED_CAPABILITY` | 원본에 `exportData` 가 없고 `picture` 도 주지 않았다 |
| `import_unsupported` | `UNSUPPORTED_CAPABILITY` | 대상에 `importData` 가 없다 |
| `data_not_found` | `TARGET_NOT_FOUND` | 데이터 id 가 이 작업의 것이 아니거나 이미 지워졌다(코어를 다시 켰거나 하루가 지났다). AI 는 다시 내보낸다 |
| `shape_not_accepted` | `UNSUPPORTED_CAPABILITY` | 대상이 그 모양을 받지 않는다. `details` 에 받는 모양을 싣는다 |
| `instructions_invalid` | `INVALID_INPUT` | 지시의 모양이 틀렸거나, `place` 의 방법이나 `options` 가 대상이 밝힌 것이 아니거나, 플러그인이 지시를 거절했다. 대상의 규정을 싣는다 |
| `data_not_accepted` | `INVALID_INPUT` | 바꾼 데이터가 대상의 규정에 맞지 않는다(꼭 있어야 하는 칸이 없다, 종류가 다르다, 정해진 값 밖이다, 받지 않는 파일 형식이다). 데이터의 글이 이 들이기에서 진짜 id 로 바뀐 임시 이름과 똑같을 때도 그렇다(5.2절). 맞지 않는 항목과 칸과 값을 앞 20개까지, 그리고 대상의 규정을 싣는다 |
| `part_too_large` | `RESOURCE_LIMIT` | 고른 부분이 실행기의 한도를 넘었다. 나눌 수를 함께 알린다(6절) |
| `not_editing_instance` | `INVALID_STATE` | 대상이 편집 인스턴스가 아니다(실제 들이기만) |
| `folder_missing` | `INVALID_STATE` | 10MB 를 넘는 파일을 들이는데 정한 작업 폴더가 이 PC 에 없다(실제 들이기만). 원격 참여자에게는 폴더 경로를 뺀 글로 답한다(draft_participant_cursor.md 2.3절) |
| `folder_unavailable` | `UNSUPPORTED_CAPABILITY` | 10MB 를 넘는 파일을 들이는데 이 코어에 작업 폴더 기능이 없다(실제 들이기만) |
| (커서) | `INVALID_STATE` | `apply_operation` 과 같은 `cursor_with_other_ai`, `cursor_with_person` 등(cursor.md 5절) |
| (기준) | `apply_operation` 과 같다 | `base_unknown`, `switched_since_base`, `base_behind_own_end`, `base_regressed`. 미리보기도 `base_revision` 을 주면 같은 코드와 까닭으로 거절한다(5.3절) |
| (플러그인의 거절) | 플러그인이 낸 코드 | `exportData` 나 `importData` 가 거절했다. 032 30절 15번처럼 어느 화면인지 붙인다 |

데이터는 만든 작업 안에서만 들인다(제안). 작업마다 저장소가 다를 수 있기 때문이다(032 2절).

## 6. 크기와 나눠 들이기

1. **1MB 같은 한도를 두지 않는다.** 데이터는 AIC 의 임시 폴더 안에서 파일로 움직이고, AI 는 id 와 설명만 다룬다. AI 의 입력과 출력이 데이터 크기를 따라 늘지 않는다.
2. **실제 한도는 플러그인 실행기다.** `exportData` 와 `importData` 는 지금의 격리 실행기 안에서 돈다. 한 번의 호출은 2초, 64MB, 돌려주는 값 8MB 이고, 요청 하나의 조작 처리는 10초다(plugin-system.md 4절). 이것은 구현의 문제이고 사람에게 보이는 한도가 아니다.
3. **나눠 들이는 방법(제안).** AI 가 지시의 `select` 로 부분을 나눠 여러 번 들인다.
   - 코어는 내보낼 때 데이터 파일의 바이트와 항목 수로 권하는 나눔(`parts.suggested`)과 나누는 단위(나무는 위쪽 가지, 표는 행 구간, 그래프는 노드 묶음, 목록은 항목 구간)를 설명에 적는다.
   - 들일 때 코어는 데이터 파일에서 `select` 의 부분만 잘라 `importData` 에 넘긴다. 플러그인은 전체를 받지 않는다.
   - 부분마다 revision 하나다. 사람과 AI 가 부분마다 확인하고 되돌릴 수 있다.
   - 한 부분이 그래도 크면 `part_too_large` 로 거절하고 더 잘게 나누라고 알린다.
   - 그래프처럼 뒤 부분이 앞 부분의 항목을 가리키면, 코어가 데이터 id 와 대상 인스턴스마다 "데이터 항목 id 에서 만든 record id 로" 의 표를 들인 revision 의 원인에 남기고 다음 `importData` 에 `ctx.imported` 로 넘긴다. 그래서 선이 앞에서 만든 노드를 가리킬 수 있다.
4. 코어가 저절로 잘라 여러 번 부르는 방법도 있지만, AI 가 부분마다 미리보기를 보고 감독할 수 있도록 AI 가 나누는 쪽을 제안한다.

## 7. 원격 참여자와 이 PC 에서만 하는 일

원격 참여자는 코어를 켠 PC 의 경로, 폴더, 저장소, 플러그인 설치에 닿는 도구와 화면을 쓰지 못한다(draft_participant_cursor.md 2.3절, `local_only`). 막힌 MCP 도구는 `add_file`, `set_work_folder`, 그리고 `save_output` 의 `to_folder` 다. 데이터를 넘기는 일은 데이터 공유라서 원격에서도 되어야 하고, 이 규칙과 부딪히지 않아야 한다(rawdev 2026-12-06). 그래서 AIC 의 내부 기능으로 둔다(rawdev 2026-12-06).

1. **원격 사람과 원격 AI 도 쓴다.** `export_data` 와 `import_data` 는 `local_only` 목록에 넣지 않는다. 코어 안에서 화면의 데이터를 파일로 두고 다른 화면에 넘길 뿐이고, 이 PC 의 경로를 받지도 돌려주지도 않는다.
2. **AIC 안에서만 일한다.** 데이터 파일은 AIC 의 data 폴더 안의 임시 폴더에만 있고(3.4절), 들인 결과는 작업의 record 와 작업 파일이다. 이 PC 에서 부르든 원격에서 부르든 같다. 원격 참여자는 이 PC 의 경로를 주지도 받지도 않는다. 들인 파일이 10MB 를 넘으면 코어가 보통의 작업 파일 규칙대로 자기 작업 폴더의 그 화면 폴더에 쓴다(3.3절). 경로는 코어가 정하고 부른 쪽이 주지도 보지도 않으므로 원격에서 불러도 된다. 코어는 AIC 의 data 폴더와 작업 폴더의 `aic-` 폴더 밖의 파일 시스템에 닿지 않는다.
3. **그림은 코어가 만든다.** `picture` 로 내보낸 그림은 코어가 `renderOutput` 으로 만들어 임시 폴더에 둔다. `add_file`, `save_output` 의 `to_folder`, 화면 폴더의 `full_path` 에 기대지 않는다. 그래서 내보내기와 10MB 까지의 들이기는 작업 폴더가 없는 코어와 작업에서도 같게 돈다. 10MB 를 넘는 파일을 들일 때는 다른 큰 작업 파일과 같은 거절을 쓴다. 정한 작업 폴더가 이 PC 에 없으면 `folder_missing`, 폴더 기능이 없는 코어면 `folder_unavailable` 이다(5.5절, work-folder.md 15절 8번).
4. **이미 있는 작업 파일은 id 로만 가리킨다.** 작업 폴더에 있는 큰 작업 파일(WAV, 영상 원본, 큰 CSV)은 데이터에 id 로만 들고 바이트를 읽거나 복사하지 않는다. 대상 화면도 그 id 를 가리킨다.
5. **답에 이 PC 의 경로를 싣지 않는다.** 설명, 미리보기, 응답, 거절의 글에는 인스턴스 id, record id, 데이터 id, 파일 id, 파일 이름만 적는다. 폴더 경로, 화면 폴더의 경로, data 폴더의 경로, 저장소의 접속 정보는 이 PC 의 참여자에게도 싣지 않는다. 같은 응답이 원격에도 가기 때문이다.

## 8. 플러그인 쪽 계약과 지금 플러그인의 목록

### 8.1 `describe()` 의 `data`(제안)

받는 쪽의 규정(`imports`)은 플러그인이 받아들이는 데이터와 파일을 정확히 적은 것이다. AI 는 이것만 보고 데이터를 바꿀 수 있어야 하고, 코어는 이것으로 바꾼 결과를 검사한다(4절, 13절 17번).

```json
{
  "data": {
    "exports": { "shape": "tree", "summary": "Branches as a tree", "fields": { "name": "Branch name", "color": "...", "stickers": "..." } },
    "imports": [
      {
        "shape": "tree",
        "summary": "Each item becomes a branch",
        "fields": {
          "name": { "type": "text", "required": true, "about": "Branch text" },
          "color": { "type": "text", "values": ["red", "orange", "yellow", "green", "teal", "blue", "purple", "gray"], "about": "Branch color" },
          "stickers": { "type": "ids", "about": "Memo ids of this work, kept only with options.keepStickers" }
        },
        "extras": { "links": "Lines between branches: from, to, label" },
        "place": {
          "append": { "about": "Under the center" },
          "under": { "about": "Under the branch given in at", "at": "required" },
          "replace": { "about": "Replace the whole map" }
        },
        "options": { "keepStickers": { "type": "boolean", "about": "Attach the stickers again. Ask the person first" } },
        "example": { "select": { "subtree": "n2" }, "place": { "mode": "under", "at": "n7" } }
      },
      { "shape": "list", "summary": "Each item becomes a branch", "fields": { "name": { "type": "text", "required": true, "about": "Branch text" } }, "place": { "append": { "about": "Under the center" } } }
    ]
  }
}
```

- **`fields`** 는 항목이 가질 수 있는 칸이다. 칸마다 `type`(`text`, `number`, `boolean`, `id`, `ids`, `texts`, `json`), `required`(빼면 없어도 된다), `values`(정해진 값의 목록, 있으면 그 밖의 값은 받지 않는다), `about`(뜻, 영어)을 적는다. `id` 와 `ids` 는 같은 작업의 record, 메모, 작업 파일의 id 다. `json` 은 모양을 코어가 보지 않는 값이고, 그 모양은 `about` 에 적는다.
- **모양마다 칸이 붙는 곳.** 나무는 노드, 목록은 항목이다. 그래프는 `fields` 가 노드이고 `edgeFields` 가 선이다. 표는 `fields` 가 열이고 열 열쇠가 칸 이름이다. 열이 정해지지 않은 표(새 표를 만들거나 `at` 의 표에 맞추는 것)는 `fields` 대신 `columns: "open"` 을 적고, 그때 코어는 `map` 과 `drop` 만 하고 열을 견주지 않는다. 열을 맞추는 것은 표 플러그인이 `at` 의 표를 보고 한다.
- **`files`** 는 `file` 모양에만 쓴다. `{ "mediaTypes": ["image/png", "image/jpeg", "image/svg+xml"], "max": 1 }` 처럼 받는 형식과 한 번에 받는 수를 적는다. 3D 모델 화면이라면 텍스처로 받는 그림 형식을 여기에 적는다. AI 는 원본 그림을 `export_data` 의 `picture.format` 으로 그 형식에 맞춰 내보낸다.
- **`extras`** 는 받는 옆 칸(나무 옆의 `links` 같은 것)과 그 뜻이다. 밝히지 않은 옆 칸은 코어가 빼고 `dropped` 에 적는다.
- **`place`** 는 받는 넣는 방법과 그 뜻이다. `at` 이 꼭 있어야 하면 `"at": "required"`, 없어도 되면 `"optional"`, 받지 않으면 뺀다.
- **`options`** 는 받는 선택과 그 종류다. 밝히지 않은 선택은 받지 않는다.
- `example` 은 그대로 보내면 되는 지시다.

코어는 이것을 `describe_document` 에 작업의 모든 활성 화면에 대해 싣는다. AI 가 어느 화면에서 어느 화면으로 넘길 수 있는지 한 번에 보게 하려는 것이다. 규정이 틀린 항목은 코어가 빼고 그 까닭을 알린다(보기 조건 `views` 를 다루는 방법과 같다).

### 8.2 지금 플러그인의 목록(제안)

각 플러그인의 `describe()` 와 `aiGuide`(지금 코드에서 읽음, 2026-12-06)와 docs/ko/plugins 의 문서를 읽고 정했다. 모든 그림 화면은 이 밖에 `picture` 로 `file` 모양을 낼 수 있다(3.1절).

| 플러그인 | 내보내는 모양과 칸 | 받는 것 | 담지 않는 것 |
| --- | --- | --- | --- |
| `aic.mindmap` | `tree`: `title`, `color`, `side`(가운데 바로 아래만), `stickers`(메모 id). 옆 칸 `links`(`from`, `to`, `label`) | `tree`, `list`(항목마다 가지) | 재생 순서, 녹화 |
| `aic.tree` | `tree`: `title`, `stickers`(메모 id) | `tree`, `list` | 재생 순서, 녹화 |
| `aic.plan` | `tree`: `title`, `aim`, `conditions`, `method`, `status`, `questions`(질문, 대안, 답), `results`. 옆 칸 `deps`(`from`, `to`, `note`) | `tree`, `list`(칸 `title`(꼭 있어야 한다), `aim`, `conditions`, `method`, `status`(todo, doing, done). 나무에는 옆 칸 `deps`). 넣는 방법은 `append`(목표 아래)와 `under`. `replace` 는 두지 않는다. 사람이 쓴 질문과 답, 결과를 지우게 되기 때문이다. 질문과 결과는 받지 않는다. 답은 그 계획에서 사람이 정한 것이라 다른 계획에 옮기면 사람이 하지 않은 결정이 되기 때문이다 | 다른 화면의 대상(`link`), 재생 순서, 녹화 |
| `aic.flowchart` | `graph`: 노드 `label`, `kind`(정해진 목록이 없다), 선 `from`, `to`, `label`, `line`. 옆 칸 `direction` | `graph`, `list`(차례대로 이은 상자), `tree`(위에서 아래로 갈라지는 흐름) | 재생 순서, 녹화 |
| `aic.table` | `table`: 열 `key`, `name`, `type`, `unit`, 행. 큰 표는 `rowsFile`. 선택으로 고른 행과 열만 | `table`(새 표 `new`, `at` 의 표에 행 더하기 `append`, 모든 행 바꾸기 `replace`, 열쇠 열로 맞춰 고치기 `update`. 열은 key 로 맞춘다). `update` 는 `options.key` 의 열로 데이터 행과 표 행을 맞추고, 열쇠가 되풀이되거나 비면 아무것도 들이지 않고 거절한다. 데이터에 없는 표 행은 `options.removeMissing` 일 때만 지운다(13절 18번). `append` 의 `options.skipExisting` 은 모든 열이 같은 행이 표에 이미 있으면 더하지 않는다. 목록은 받지 않는다(table.md 14.2절) | 차트 정의, 보이는 부분의 설명 |
| `aic.html-design` | 나중(`list`: 블록의 글) | `file`(그림을 `at` 의 블록에, 3.3절) | |
| `aic.html-slides` | 나중(`list`: 페이지의 글) | `file`(그림을 `at` 의 페이지에), `list`(항목마다 페이지, 나중) | |
| `aic.svg` | `list`: 부품 `kind`, `name`, `parent`, `shape`, 도형 값, `fill`, `stroke`, `strokeWidth`, `opacity`, `place`. 옆 칸 `canvas`(`width`, `height`). 감싼 묶음을 빼고 내보내면 묶음의 배치와 투명도를 부품에 계산해 적는다 | 없음(바깥 SVG 를 들이지 않는다, svg.md 1절) | 이름 붙인 곳(node) |
| `aic.animation` | `list`: SVG 그림의 칸과 `keys`(속성마다 키프레임). 옆 칸 `canvas`(`width`, `height`, `duration`, `loop`) | `list`(SVG 그림과 애니메이션의 부품. 칸은 내보내는 칸과 같고 `kind` 가 꼭 있어야 한다. `parent` 는 같은 데이터의 묶음 항목 id). 넣는 방법은 `append` 와 `group`(`at` 이 꼭 있어야 한다). 부품은 `part.add`, 묶음은 `part.group`, 키프레임은 `key.set` 으로 만든다 | 표시(이름 붙은 순간) |
| `aic.png` | `file`(그림), `list`: 조각과 영역의 이름 | 나중(`file` 그림을 새 그림판으로, 지금 조작으로 되는지 확인 필요) | 지운 곳과 되살린 곳의 기록 |
| `aic.sfx` | `list`: 효과음 `name`, `gain`, 층(`wave`, `length`, `pitch`, `volume` 등), `wav`(작업 파일 id) | 나중(`list` 로 효과음 더하기) | 이름 붙은 시간 |
| `aic.video` | `list`: 자막과 글자 클립의 `start`, `end`, `text`, 표시 | 나중(`list` 를 `captions.add` 로, 자막 칸의 모양은 확인 필요) | 클립, 효과, 키프레임 |
| `aic.story` | `list`: 사실을 보이는 차례로, 그 뒤에 장면을 읽는 차례로. 칸 `kind`(fact, scene), `title`, `time`(적은 글), `group`(묶음 이름), `lines`, `body`. 표시는 보이는 글자로만 적는다. record id 나 선택으로 고른 줄과 문단만 낼 수 있다 | `list`(칸 `title`, `kind`(없으면 장면), `lines`, `body`). 넣는 방법은 `append`, `after`, `group`. 사실은 언제나 사실 목록으로 간다. 시각과 묶음은 받지 않는다. 시각은 이 작업의 달력에, 묶음은 이 이야기의 구조에 매이기 때문이다. 글은 보통 글로 넣고 표시로 바꾸지 않는다. `title` 은 꼭 있어야 하는 칸이 아니다. 사실에는 제목이 드물어서 이 화면이 내보낸 사실을 다시 받을 수 없게 되기 때문이다 | 인물과 장소, 관계, 스티커, 세계선과 달력 |
| `aic.process-log` | `list`: 메모 `title`, `decided`, `why`, `code` | `list`(같은 칸, `title` 과 `decided` 는 꼭 있어야 한다). 넣는 방법은 `append`. 들인 메모에는 보낸 표시가 없다. 이 기록에서 AiAkiv 로 보낸 것이 아니기 때문이다 | 보낸 표시 |
| `aic.code-viewer` | `list`: 조각 `title`, `language`, `source`(원문 그대로) | `list`(칸 `title` 과 `source` 는 꼭 있어야 한다, `language` 는 없으면 제목으로 짐작한다). 넣는 방법은 `append`. 원문은 바이트 그대로 둔다 | |

- 스티커는 내용이 코어 메모이고 플러그인은 그 글을 읽지 못한다. 그래서 메모 id 로 내보내고, 같은 작업의 마인드맵과 트리는 같은 메모 id 를 받아 다시 붙일 수 있다(`options.keepStickers`). 스티커를 붙이기 전에 사람에게 묻는 지금 규칙은 그대로다.
- 마인드맵, 트리, 순서도의 칸 이름은 구현한 이름으로 고쳤다(2026-12-06). 플러그인의 칸 이름과 뜻은 구현할 때 각 플러그인 세션이 `fields` 로 밝힌다. 받는 것은 8.1절의 규정으로 칸마다 종류와 정해진 값까지 적는다. 위 표는 지금 문서에서 읽은 것이다.
- 둘째 묶음(계획, 스토리, 과정 기록, 코드 보기, SVG 그림, 애니메이션)의 칸 이름과 받는 것도 구현한 것으로 고쳤다(2026-12-07). 다시 들일 때 데이터에 없는 칸은 지우지 않는다. 사람이 비운 칸과 AI 가 `drop` 으로 뺀 칸을 데이터로는 가를 수 없어서, 적은 글을 지우지 않는 쪽을 골랐다. 과정 기록은 처음에 받는 것이 없다고 적었지만 목록 받기를 더했다.

## 9. AIC 밖과의 표준 형식

이 설계는 플러그인 사이의 일이다. AIC 밖의 도구와 주고받는 표준 형식은 이 설계와 따로이고, 이미 가진 플러그인이 그대로 쓴다. 순서도의 Mermaid 읽고 쓰기, 표의 CSV 들이기와 저장, 그림 화면의 SVG 와 PNG 저장이 그것이다. 플러그인 사이에서는 표준 형식으로 바꾸지 않고 AIC 의 JSON 모양과 AI 의 지시로 넘긴다. 그래서 첫 초안의 OPML 과 Markdown 목록은 뺀다.

- 첫 초안의 `aic.parts-1` 은 따로 두지 않는다. SVG 그림의 `list` 를 애니메이션이 받으면 된다.
- 첫 초안의 `srt` 도 플러그인 사이에는 필요 없다. 영상의 `list` 로 넘긴다. 바깥의 자막 파일을 읽고 쓰는 일은 필요하면 영상 플러그인이 따로 정한다.

## 10. AI 안내(제안)

### 10.1 코어 안내문(GUIDE)에 더할 단락

ai-tools.md 3절의 단락 표에 "Moving data between screens" 를 "Instances and switching" 뒤에 더한다. 안내문은 영어이므로 더할 글도 영어로 적는다.

```text
Moving data between screens
- To use data of one screen in another screen of this work (a mind map in a task tree, a table in another table, a picture on a slide, branches the person picked under a node), do it in steps. describe_document lists what each screen exports and what it imports.
- 1) export_data with the source screen and a scope: the whole screen, record ids, or a selection the person sent you. It returns a data id and a description (shape, counts, fields and their meaning, samples, what was not included), not the content. Use picture to export a picture of the screen.
- 2) Read the description and the target screen's imports: the fields (type, required, allowed values), files, place and options it accepts. Write instructions that turn the data into exactly that: which part (select), which data field becomes which target field (map; give to, values, else or as to change values, and as lines to split text into lines or as text to join lines), which data fields to leave out (drop), where to put it (place, one of the target's modes) and options. The core converts, leaves out fields the target does not take (listed in dropped), and refuses with data_not_accepted, listing what does not fit; fix map and call again.
- 3) import_data with preview first. Check what would be created, changed and dropped. Ask the person before you replace or remove what they made.
- 4) import_data without preview. It is a normal write: it takes the cursor and can be undone with restore. For large data, follow parts in the description and import one part at a time.
- 5) Read the target screen to check, then tell the person in one or two sentences what went in and what did not.
- Moving is a copy. A later change in the source does not change the target. When the person wants the newer content, export and import again.
- For a few items, reading the source and writing with apply_operation is also fine.
- These tools work the same for people and AIs on other computers. No path of this computer is given or returned. Pictures are never shrunk for size: the target stores them like any work file.
```

### 10.2 플러그인마다 `aiGuide` 에 더할 것

각 플러그인의 aiGuide 에 내보내는 모양과 칸, 받는 모양과 지시를 한두 문장으로 더한다. 첫 묶음과 둘째 묶음(11절)에서 넣은 글이다. 실제 aiGuide 의 글은 이보다 조금 길다.

| 플러그인 | 더할 글(영어) |
| --- | --- |
| `aic.mindmap` | export_data gives a tree with name, color, side and stickers (memo ids), and links beside it. import_data takes a tree or a list: map a field to name, place under a node id, append under the center, or replace the whole map. Stickers are kept only with options.keepStickers and after asking the person. |
| `aic.tree` | export_data gives a tree with name and stickers (memo ids). import_data takes a tree or a list: map a field to name and place under a node id or append under the root. |
| `aic.flowchart` | export_data gives a graph: nodes with text and kind, edges with from, to, name and style. import_data takes a graph, a list (boxes joined in order) or a tree (a flow that splits downward); map the text field and, if you can, the kind. |
| `aic.table` | export_data gives a table with columns (key, name, type, unit) and rows; a large table gives rowsFile, a work file id. A sent selection exports only the picked rows and columns. import_data takes a table or a list: a new table, or rows added to or replacing the table given in at, with map from data columns to table columns. |
| `aic.html-design` | import_data takes a file (a picture exported with picture) and puts it into the block given in at as an img with asset:name. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive. |
| `aic.html-slides` | import_data takes a file (a picture exported with picture) and puts it on the page given in at as an img with asset:name. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive. |
| `aic.plan` | export_data gives a tree of branches with title, aim, conditions, method, status, questions (with options and answers) and results, and deps beside it. import_data takes a tree or a list with title (required), aim, conditions, method and status (todo, doing or done), and deps beside a tree; place append (under the goal) or under a branch id. Questions, answers and results are not imported: an answer is the person's decision in the plan where it was made. |
| `aic.story` | export_data gives a list of facts and then scenes with kind, title, time (as written), group, lines and body; marks become the names they show. import_data takes a list with title, kind (fact or scene), lines and body; place append, after a row or group, or into a group. Time and group are not imported and the text stays plain. |
| `aic.process-log` | export_data gives the memos with title, decided, why and code; sent marks are not exported. import_data takes a list with title and decided (required), why and code, and adds each at the end with no sent mark. |
| `aic.code-viewer` | export_data gives the snippets with title, language and source exactly as stored. import_data takes a list with title and source (required) and language; the source is kept exactly. |
| `aic.svg` | export_data gives the parts in drawing order with kind, name, parent, shape, the shape values, fill, stroke, strokeWidth, opacity and place, and canvas. The Animation screen takes this list as it is; export and import instead of reading and drawing again. This screen does not import. |
| `aic.animation` | export_data gives the parts with the SVG fields and keys (keyframes per property), and canvas. import_data takes a list with the same fields, such as the parts of an SVG picture; kind is required and parent is a group item id of the same data; place append or into a group id. |

### 10.3 Claude Code 스킬

설치 때 Claude Code 스킬을 넣는 일은 미뤄 두었다(install-and-cli.md). 이번 보강은 코어 안내문과 aiGuide 로 한다. 모든 대화창이 MCP 안내문과 `describe_document` 를 읽으므로 대화창마다 따로 할 일이 없다.

## 11. 만드는 순서(제안)

1. **코어.** `exportData` 와 `importData` 의 SDK 타입, `describe().data` 의 검사와 `describe_document` 에 싣기, 임시 폴더의 데이터 파일과 지우기(3.4절), 설명 만들기(모양마다의 숫자와 표본), `export_data`(`picture` 포함), `import_data`(미리보기, 실제 들이기, 부분 자르기, `ctx.imported`), GUIDE 단락(10.1절), 플러그인 지침서의 모양 설명.
2. **첫 묶음.**
   - 마인드맵과 트리: `tree` 내보내기, `tree` 와 `list` 들이기.
   - 순서도: `graph` 내보내기, `graph`, `list`, `tree` 들이기.
   - 표: `table` 내보내기(선택으로 고른 행과 열 포함), `table` 과 `list` 들이기.
   - HTML 디자인과 HTML 슬라이드: `file` 그림 들이기(3.3절의 작업 파일 규칙).
   - 시험: 가지 200개 마인드맵을 트리로, 마인드맵에서 골라 보낸 가지를 계획이나 트리의 노드 아래로, 500행 표를 다른 표로 열을 맞춰, 순서도 그림을 슬라이드 페이지로 넘긴다. 미리보기가 아무것도 쓰지 않는지, 실제 들이기가 revision 하나로 되돌려지는지, 나눠 들일 때 뒤 부분의 선이 앞 부분의 노드를 가리키는지, 원격 참여자의 키로 두 도구가 되는지, 10MB 까지의 그림은 DB 에 들고 그보다 큰 그림은 줄이지 않고 그 화면의 폴더에만 쓰이는지, 작업 폴더가 없으면 `folder_missing` 이고 원격 참여자의 글에는 경로가 없는지, 응답에 경로가 없는지 본다.
3. **둘째 묶음(2026-12-07 만듦).** 계획, 스토리, 과정 기록, 코드 보기의 내보내기와 들이기. SVG 그림에서 애니메이션으로 부품 넘기기. 받는 것은 8.2절의 표와 같다. 시험은 플러그인마다의 넘기기 시험과, 임시 코어에서 MCP 도구로 계획, 스토리, 과정 기록, 코드 보기, SVG 그림, 애니메이션 사이를 넘겨 보는 점검(packages/core/check/exchange2.check.mjs)이다.
4. **셋째 묶음.** 효과음, 영상, PNG 그림. 써 본 뒤 필요한 것만 한다.

## 12. 정할 것

없다. 남았던 셋(지시의 말, 다시 들일 때의 id, `data-aic-screen`)은 13절 16번에서 정했다. 14절(AI 가 쓴 데이터 들이기)은 13절 21번에서 정했다.

## 13. 정한 것(rawdev 2026-12-06, 2026-12-07)

첫 초안에서 정한 것(1번에서 6번)과, 같은 날 그 초안을 읽고 다시 정한 것(7번에서 16번), 코어를 만든 뒤 정한 것(17번), 표를 열쇠로 고치는 것을 2026-12-07 에 정한 것(18번), 같은 날 바깥 표시와 `map` 의 `as` 를 정한 것(19번과 20번), AI 가 쓴 데이터를 들이기로 정한 것(21번)이다. 뒤의 것이 앞의 것과 다르면 뒤의 것을 따른다.

1. **플러그인끼리 함께 일하는 것은 AIC 의 가장 강한 기능 가운데 하나다.** 마인드맵이나 순서도의 내용을 다른 곳에서 다시 쓰는 것, 다른 플러그인의 결과를 HTML 디자인이나 HTML 슬라이드에 넣는 것, 한 화면에서 고른 것을 다른 화면의 작업 범위로 쓰는 것이 그 예다.
2. **살아 있는 연결은 하지 않는다.** 원본이 바뀌면 따라 바뀌는 연결은 너무 크다. 필요하면 AI 가 다시 넘긴다.
3. **코어가 옮긴다.** rawdev: "좋네. 코어가 옮기고 표준 위주로 하자." "표준 위주" 는 11번과 12번으로 바뀌었다. 플러그인 사이에는 AIC 의 JSON 모양과 AI 의 지시를 쓰고, 표준 형식은 AIC 밖과 주고받을 때만 쓴다.
4. **AI 안내를 조금 보강한다.** rawdev: "그리고 ai 스킬에 관련된 내용을 조금 보강하면 될것 같아." 여기서 "AI 스킬" 은 코어의 안내문(ai-tools.md)과 플러그인마다의 `aiGuide` 로 읽었다. 설치 때 Claude Code 스킬을 넣는 일은 전에 미룬 그대로다(install-and-cli.md).
5. **원격에서도 넘긴다.** rawdev: "아까 원격은 로컬 파일 막는 부분과 부딪히지 않게 해줘. 데이터 공유는 원격에서도 실행가능해야 할 것 같아." 두 도구는 이 PC 의 경로를 받거나 돌려주지 않고, 원격 사람과 원격 AI 도 쓴다(7절, draft_participant_cursor.md 2.3절).
6. **AIC 의 내부 기능이다.** rawdev: "aic의 내부 기능으로 둬". 넘기며 만들거나 나르는 것은 이 PC 에서 부르든 원격에서 부르든 AIC 안(작업의 record 와 작업 파일, 이 코어의 data 폴더)에만 남는다. 원격 참여자는 이 PC 의 경로를 주지도 받지도 않는다. 데이터 파일은 임시 폴더에만 있다. 10MB 를 넘게 들인 파일은 코어가 보통의 작업 파일 규칙대로 작업 폴더의 그 화면 폴더에 쓰고 경로는 보이지 않는다(15번). 코어는 AIC 의 data 폴더와 작업 폴더의 `aic-` 폴더 밖의 파일 시스템에 닿지 않는다.
7. **두 플러그인을 얽지 않는다. 데이터를 넘기면 끝난다.** rawdev: "네 설계는 2개의 플러그인이 얽혀 있는 것으로 읽혀. 난 데이터를 넘겨주고 끝날 줄 알았거든?" 내보내기와 들이기는 따로 부르는 두 단계이고, 둘 사이에는 데이터 파일 하나만 있다. 원본과 대상을 한 번에 잇는 `transfer` 는 두지 않는다(2절).
8. **고른 것은 이미 AI 대화마다 정해져 있다.** rawdev: "'여러 사람의 요청'을 이해못하겠어. 커서와 작업의 단위를 고려하면 넘기면 끝 아닌가?" 범위는 화면 전체, record id, 또는 사람이 이 AI 에게 보낸 선택이다. 누구의 고른 것인가는 따로 정하지 않는다(3.1절).
9. **AI 가 데이터가 무엇인지 알고 넣는 방법을 지시한다.** rawdev: "데이터 연결에 ai의 역할이 안보이네. ai가 데이터를 모두 볼 수 없지만, 어떤 것인지는 알아야 할것 아냐? 한 플러그인에서 나온 데이터 모두를 다른 플러그인에서 넣을 수 없잖아. json 형태로 데이터가 나오고 ai가 넣는 방법을 지시해야 하지 않겠어?" 데이터는 JSON 모양으로 나오고, 코어는 내용 대신 설명을 주며, AI 가 들이기 지시를 쓴다(3.5절, 4절).
10. **AI 가 감독한다.** rawdev: "aic 내부 기능이지만 ai의 감독은 필요해 보여." 들이기는 미리보기를 먼저 보고, 실제 들이기 뒤에 대상을 읽어 확인하고 사람에게 말한다(5절).
11. **OPML 은 필요 없다.** rawdev: "3번으로 가면 OPML이 필요 없어 보여." 플러그인 사이에는 AIC 의 JSON 모양을 쓴다(9절).
12. **크기 한도를 두지 않고 파일 단위로 넘긴다.** rawdev: "1MB 같은 제한을 두지 않고 aic의 실행 경로를 중심으로 파일 단위로 데이터를 움직이면 사이즈 제한을 둘 필요 있는지 모르겠네." 데이터는 AIC 의 임시 폴더 안에서 id 로 움직이고, 실행기의 한도는 나눠 들이는 것으로 다룬다(6절).
13. **이 방향으로 초안을 고친다.** rawdev: "맞아 그 방향으로 초안 고쳐줘".
14. **데이터 공유의 범위를 좁힌다. 데이터베이스를 쓰지 않는다.** rawdev: "데이터 공유의 범위를 좁히자. 데이터를 주고 받는데 데이터베이스를 써야할 이유를 모르겠어." 데이터 파일은 AIC 의 data 폴더 안의 임시 폴더에만 두는 잠깐 쓰는 파일이다. DB, 작업의 저장소, 작업 폴더에 두지 않는다. 코어를 켜거나 끌 때와 마지막으로 쓴 뒤 하루가 지났을 때 지우고, 들인 바로 뒤에는 지우지 않는다. 내보내기와 들이기는 같은 코어에서 한다. 화면에 보이지 않고 history 에는 들이기의 원인과 변경만 남는다(3.4절).
15. **그림은 줄이지 않는다.** 큰 그림을 내보낼 때 작게 그릴지, 들이기를 거절할지 물었더니 rawdev 가 "파일인데 줄일 필요 있어?" 라고 답했고, 제안을 보고 "수정해." 라고 했다. 그림은 크기 때문에 줄이거나 거절하지 않는다. 대상이 `file` 을 들이면 보통의 작업 파일 규칙대로 10MB 까지는 DB 에, 넘으면 코어가 작업 폴더 안 그 화면의 폴더(`aic-screens/<플러그인 id>/<인스턴스 id>/`)에 쓰고, 한도는 1GB 다. 3D 텍스처도 같다. 그래서 "작업 폴더에 쓰지 않는다" 는 "원격 참여자는 이 PC 의 경로를 주고받지 않고, 데이터 파일은 임시 폴더에만 있다" 로 좁혔다(3.3절, 7절).
16. **남은 셋은 추천대로 한다.** rawdev: "추천대로 하고 푸시해".
    - 지시의 말은 공통의 작은 목록(`select`, `map`, `drop`, `place`)으로 두고, 플러그인마다 다른 것은 `options` 에만 둔다. AI 가 화면마다 새로 배울 것이 적기 때문이다. 표의 거르기도 `select` 의 공통 말로 둔다.
    - 다시 들일 때는 6절의 "데이터 항목 id 에서 만든 record id 로" 의 표를 이어 써서, 같은 항목은 새로 만들지 않고 고친다. 거기 붙인 스티커, 메모의 참조, 계획의 `link` 가 끊기지 않게 하기 때문이다.
    - `data-aic-screen` 은 그대로 둔다. 저장한 HTML 파일을 만들 때만 그 화면의 지금 모습을 넣는 것이고, 원본이 바뀔 때 따라 바뀌는 살아 있는 연결이 아니기 때문이다.
17. **공통 형식은 데이터의 모양과 파일까지이고, 받는 쪽이 받는 것을 밝히고 AI 가 그대로 바꾼다.** rawdev: "데이터는 공통 형식이야. 공통 형식은 [데이터 포맷 + file] 이 한계인 것 같아. 그리고 데이터의 해석은 ai가 해야해. 예를 들어 3d 모델 툴과 플러그인이 존재하면, 이 플러그인이 받아 들일 수 있는 형식은 정해져 있어. 기껏해야 텍스쳐 경로일 거야. 데이터 교환은 플러그인이 받아 들일 수 있는 파일이나 데이터를 명확히 규정하고 ai가 그것대로 바꿔서 전달할 수 있어야 해." 그 정리를 적용하라고 했다("Yes, apply it").
    - 대상 플러그인은 받는 칸의 종류, 꼭 있어야 하는지, 정해진 값과 받는 파일 형식을 `describe().data.imports` 에 밝힌다(8.1절).
    - AI 가 `map` 으로 칸 이름과 값을 바꾸고, 코어가 지시대로 바꾼 뒤 규정과 견준다. 맞지 않으면 아무것도 들이지 않고 `data_not_accepted` 로 거절한다. 대상이 받지 않는 칸은 코어가 빼고 `dropped` 에 적는다(4절, 5.5절).
    - 대상 플러그인은 규정에 맞는 데이터만 받으므로 다른 플러그인의 칸 이름을 알지 않아도 된다(5.2절).
    - 외부 도구와 이어진 플러그인도 같다. 3D 모델 화면이라면 텍스처로 받는 그림 형식을 밝히고, AI 는 원본을 그 형식의 그림으로 내보내 넘긴다. 파일은 AIC 의 작업 파일 id 로 넘기고 이 PC 의 경로는 쓰지 않는다(7절).
18. **표는 열쇠 열로 맞춰 고친다. 열쇠가 모호하면 짐작하지 않고 거절한다(rawdev 2026-12-07).** 표의 행은 조각에 나눠 담겨 id 가 없다. 그래서 같은 원본을 `append` 로 다시 들이면 행이 겹치고, `replace` 는 모든 행을 다시 쓴다. 16번의 "같은 항목은 새로 만들지 않고 고친다" 가 표에는 닿지 않는다. rawdev: "표 문제는 key가 없다면 해결이 안되는 거네". 이어서 rawdev 가 "키가 없다면 (중복 행이 존재한다면) 오류로 처리하는거야?" 라고 물었고, 다음 제안을 보고 "응 초안에 적어둬. 수정해." 라고 했다.
    - 열쇠가 데이터나 표 안에서 되풀이되거나 열쇠 칸이 비면 아무것도 들이지 않고 거절한다. 거절 글에는 문제가 된 열쇠를 앞의 20개까지 행 번호와 함께 적고, 열쇠 열을 더 고르거나 사람에게 데이터를 정리해 달라고 하라고 적는다. 미리보기도 같은 검사를 지나므로 AI 는 쓰기 전에 안다.
    - 열쇠가 없으면 `update` 를 쓰지 못하고, `new`, `append`, `replace` 는 그대로 쓴다.
    - 모든 열이 같은 행을 건너뛰는 것은 AI 가 켜야 쓰는 선택(`options.skipExisting`)으로 둔다. 실제 데이터에는 같은 행이 있을 수 있기 때문이다.

    그래서 표는 `update` 를 받는다(8.2절, table.md 14.5절).
    - `options.key` 는 `map` 뒤의 표 열 key 목록이고 `update` 에 꼭 있어야 한다. 열이 여럿이면 그 값들을 묶어 하나의 열쇠로 본다. 열마다 표에도 데이터에도 있어야 한다.
    - 열쇠가 표에 있는 행은 데이터에 있는 열의 셀만 바꾸고, 데이터에 없는 표의 열은 값을 지킨다. 새 열쇠의 행은 끝에 더한다. 열쇠가 데이터에 없는 표 행은 남기고, `options.removeMissing` 이면 지운다. 미리보기의 요약이 바뀌고 더하고 남기고 지울 행의 수를 적으므로, AI 는 지우기 전에 사람에게 묻는다.
    - 열쇠는 들이기가 셀을 읽는 것처럼 열 종류로 읽은 값으로 견준다. 숫자는 수로 견주고, 글은 쓴 그대로 견주며 대소문자나 빈칸을 고치지 않는다.
    - `skipExisting` 은 `append` 에만 쓴다. 데이터 안에서 되풀이되는 행은 그대로 더하고, 건너뛴 수를 요약에 적는다.
    - 큰 표(`rowsFile`)는 지금처럼 `new` 로만 받으므로 `update` 와 `skipExisting` 도 받지 않는다.
19. **바깥 표시는 들이기가 바꾼 record 모두에 붙는 지금 방법을 그대로 둔다(rawdev 2026-12-07).** rawdev: "2개 모두 추천대로 해줘"(이 항목과 20번).
    - 들인 항목 가운데 중개기 데이터로 만든 record 에서 온 것(바깥 자료, relay.md 8.2절)이 하나라도 있으면, 코어는 그 들이기 revision 의 원인에 중개기를 적는다. 그래서 그 revision 이 바꾼 record 는 바깥 자료가 아닌 항목으로 만든 것까지 모두 바깥 표시를 갖는다.
    - 표시는 record 를 마지막으로 바꾼 revision 의 원인에서 오고, 들이기 하나는 revision 하나이기 때문이다. 항목마다 표시를 가르려면 표시를 record 마다 저장해야 하는데, 그것은 바깥 표시 전체의 저장 방법을 바꾸는 일이라 하지 않는다. 넓게 붙는 쪽이 안전하기도 하다. 바깥 표시가 붙은 내용은 AI 가 지시가 아닌 자료로 읽기 때문이다.
    - 응답의 `outside` 는 바깥 자료였던 항목의 수와 중개기를 알리고, 원인의 `importData.relays` 는 그 중개기를 모두 지닌다. 사람이나 AI 가 그 record 를 직접 고치면 표시가 사라지는 것은 다른 바깥 표시와 같다.
20. **`map` 의 `as` 에 `lines` 를 더하고, `text` 는 글의 목록을 잇는다(rawdev 2026-12-07).** 같은 말("2개 모두 추천대로 해줘")로 정했다. 과정 기록의 `decided` 는 글이고 스토리의 `lines` 는 글의 목록이라, 전에는 AI 가 둘 사이에서 줄을 나누거나 이을 방법이 없었다.
    - `as: "lines"` 는 코어가 글을 줄바꿈(`\r\n` 과 `\n`)에서 나눠 글의 목록으로 한다. 글 끝의 줄바꿈이 만드는 마지막 빈 줄 하나만 빼고, 가운데의 빈 줄은 빈 글로 남긴다. 받는 칸의 규정(`texts`)이 빈 글을 막지 않기 때문이다. 빈 글 줄을 만들지 않는 대상(스토리)은 플러그인이 그 줄을 빼고 `dropped` 에 적는다. 이미 글의 목록이면 그대로 둔다.
    - `as: "text"` 는 글의 목록을 `\n` 으로 이어 한 글로 한다. 그래서 거꾸로도 넘길 수 있다.
    - 바꾸는 것은 대상의 규정과 견주기 전이다(4절의 2번에서 4번). `lines` 는 값 하나를 다른 값 하나로 바꾸는 `values` 와 함께 쓰지 않는다. 빈 값(`null`, 빈 글)은 다른 `as` 처럼 바꾸지 않는다.
21. **`import_data` 는 AI 가 쓴 데이터도 받는다(rawdev 2026-12-07).** rawdev: "제안대로 하는데, 파일 제한이 왜 붙어있어? 파일인데 제한없는 것 아냐?" 자세한 것은 14절이다.
    - AI 가 CLI 같은 AIC 밖에서 얻은 결과를 AIC 의 JSON 모양으로 써서 넘기면, 화면에서 내보낸 데이터와 같은 지시, 규정 견주기, 미리보기, 나눠 들이기, 다시 들이기를 쓴다.
    - 인자에 글로 직접 줄 때만 1MB 한도가 있고, 작업 파일 id 로 줄 때는 작업 파일 규칙만 따른다. 이 PC 의 경로는 받지 않는다.
    - 바깥 표시는 붙이지 않는다(`apply_operation` 과 같다). 받은 데이터에도 데이터 id 를 준다.
    - CLI 를 실행하는 것은 AI 앱이고 AIC 는 아무것도 실행하지 않으므로, 플러그인과 코어의 보안 경계는 그대로다.

## 14. AI 가 쓴 데이터도 들이기(정함, 2026-12-07)

rawdev 가 "데이터 교환이 가능하다는 것은 cli를 ai가 실행시키고 그 결과를 플러그인에 넣는게 가능하다는 뜻이잖아" 라고 했고, 코어 세션이 지금은 반만 그렇다고 답했다. 이어서 rawdev 가 "우리 보안에 위배되지 않는데?" 라고 물었고, 코어 세션의 답(아래 3번)을 본 뒤 "초안에 제안으로 적어줘" 라고 했다.

1. **지금.** `import_data` 는 `export_data` 가 화면에서 만든 데이터 id 만 받는다(5.1절). CLI 를 실행한 결과처럼 AIC 밖에서 얻은 데이터는, AI 가 읽고 `apply_operation` 으로 record 를 쓰거나 `add_file` 로 파일을 넣어서 들인다. 이 방법에는 받는 쪽 규정과 견주기, 미리보기, 나눠 들이기, 다시 들일 때 같은 항목을 고치는 일(13절 16번)이 없다.
2. **제안.** `import_data` 가 데이터 id 대신 AI 가 AIC 의 JSON 모양(3.3절)으로 쓴 데이터도 받는다. 그 뒤는 지금과 같다. `select`, `map`, `drop`, `place`, 규정과 견주기, 미리보기, revision 하나, restore 로 되돌리기다.
   - 작은 데이터는 인자에 글로 직접 받는다. 큰 데이터는 AI 가 작업 폴더의 화면 폴더에 JSON 파일로 쓰고 `add_file` 로 넣은 작업 파일 id 로 받는다. 이 PC 의 경로는 받지 않는다(7절).
   - 1MB 한도는 인자에 글로 직접 줄 때만이다. 인자의 글은 AI 가 대화에서 그대로 써서 보내는 것이라, 데이터가 클수록 AI 의 입력과 출력이 함께 커지기 때문이다(6절 1번이 AI 는 id 와 설명만 다룬다고 정한 까닭과 같다). 파일로 줄 때는 새 한도가 없다. 작업 파일의 원래 규칙(10MB 까지 DB, 넘으면 작업 폴더, 하나 1GB)과 나눠 들이기(6절)를 그대로 따른다.
   - 코어는 받은 데이터가 데이터 파일과 같은 모양인지 먼저 보고, 항목 id 가 없거나 겹치면 거절한다.
   - 다시 들일 때 같은 항목을 찾으려면 AI 가 같은 원본에는 같은 항목 id 를 써야 한다(예: CLI 결과의 파일 이름이나 행의 열쇠). 코어 안내문과 `aiGuide` 에 이것을 적는다.
   - 받은 데이터에도 데이터 id 를 주어, 여러 화면에 들이거나 나눠 들일 때 다시 쓰게 할 수 있다.
3. **보안.** 지금의 경계를 바꾸지 않는다.
   - CLI 를 실행하는 것은 AI 앱이고, 실행할지는 그 앱의 권한 확인이 정한다. AIC 는 아무것도 실행하지 않는다.
   - 플러그인의 logic 과 화면은 여전히 파일, 네트워크, 실행에 닿지 못한다. 바깥으로 나가는 통로는 사람이 허락한 relay 하나이고, AI 는 relay 를 부르지 못한다(relay.md).
   - AIC 가 새로 받는 것은 글과 값뿐이고, AI 가 이미 `apply_operation` 으로 넣을 수 있는 것과 같다. 코어가 규정과 견준 뒤에 받는다.
   - 경로를 받지 않으므로 `add_file` 의 규칙(작업 폴더 밖의 파일은 그림만, 비밀이 담길 수 있는 파일은 거절)이 그대로 지켜지고, 원격 AI 도 같게 쓴다.
4. **바깥 표시.** CLI 결과에는 웹에서 온 글처럼 지시로 읽힐 수 있는 글이 섞일 수 있다. relay 데이터는 바깥 표시가 붙어 AI 가 지시가 아닌 자료로 읽는다(relay.md 8.2절). 제안은 `apply_operation` 과 같게 표시를 붙이지 않는 것이다. 같은 글을 다른 도구로 넣으면 표시가 없으므로, 이 방법에만 붙이면 기준이 어긋나기 때문이다. 이것은 새로 생기는 위험이 아니라 지금도 있는 위험이다.
5. **정한 것.** rawdev 가 "제안대로 하는데, 파일 제한이 왜 붙어있어? 파일인데 제한없는 것 아냐?" 라고 했다. 코어 세션이 1MB 는 인자의 글에만 붙고 파일에는 새 한도가 없다고 답했고, 위 2번에 그 까닭을 적었다. 그래서 넷을 제안대로 한다(13절 21번).
   1. 한다.
   2. 인자의 글은 1MB 까지이고, 파일은 작업 파일 규칙만 따른다.
   3. 바깥 표시를 붙이지 않는다.
   4. 받은 데이터에도 데이터 id 를 준다.
6. **구현(2026-12-07).** 코어에 넣었다.
   - `import_data` 에 `data_json` 과 `data_file` 을 더했다. `data`, `data_json`, `data_file` 가운데 하나만 준다. `data_json` 은 JSON 객체나 그 글이다. AI 가 지시(`instructions`)처럼 객체로 쓰면 글 안의 따옴표를 하나하나 풀어 쓰지 않아도 되기 때문이다. 한도는 그 글(객체면 그 JSON)의 UTF-8 바이트로 재고, 넘으면 `data_json_too_large` 로 화면 폴더에 JSON 파일로 쓰고 `add_file` 로 더해 `data_file` 로 주라고 알린다.
   - `data_file` 은 코어의 작업 파일 읽기로 읽으므로 작업 파일의 규칙(비밀 파일 거절, 작업 폴더의 파일은 폴더와 견준 뒤 읽기)이 그대로다. 읽지 못한 까닭에는 경로를 싣지 않는다. 한 글로 읽을 수 없을 만큼 큰 파일(실행 환경의 글 길이 한도, 약 5억 글자)은 `data_file_too_large` 로 같은 항목 id 를 지킨 여러 파일로 나누라고 알린다.
   - 뼈대 검사는 내보낸 데이터 파일과 같다. 더해서 파일 항목은 이 작업의 작업 파일 id(`file`)를 가리켜야 하고, 형식과 바이트와 크기는 코어가 그 작업 파일에서 채운다. 표의 `rowIndex` 는 받지 않는다. 틀리면 `data_invalid` 이고 고칠 것을 적는다.
   - 받은 데이터는 데이터 파일로 두고 그 id 를 응답의 `data` 에, 내보내기와 같은 설명을 `description` 에 싣는다. 같은 작업에 같은 글이나 같은 작업 파일을 다시 주면(미리보기 뒤의 실제 들이기) 그 데이터 파일을 다시 쓴다. 데이터 파일을 만든 뒤의 거절에는 그 id 를 붙여 같은 데이터를 다시 보내지 않고 고쳐 부르게 한다.
   - 앞서 들인 것의 표는 AI 가 쓴 데이터를 글로 준 것이든 파일로 준 것이든 하나의 원본으로 본다. 그래서 같은 항목 id 면 어느 쪽으로 주어도 앞서 만든 record 를 고친다. 들이기의 원인(`cause.importData.from`)은 `{ written: "text" }` 나 `{ written: "file", file }` 이다.
   - 플러그인과 그 `aiGuide` 는 바꾸지 않았다. 같은 원본에 같은 항목 id 를 쓰라는 말은 코어 안내문(GUIDE)과 `import_data` 의 설명에 적었다.
