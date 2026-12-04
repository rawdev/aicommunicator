# 표와 차트 플러그인 설계 (aic.table)

AI 가 만든 데이터 표와 그 표로 그린 차트를 사람과 AI 가 함께 보는 화면이다. 사람은 셀, 행, 열, 차트의 막대나 점이나 계열을 골라 말과 함께 AI 에 보낸다. 표의 내용과 차트의 모양은 AI 가 정하고, 플러그인은 보여 주기와 고른 것 공유만 한다. 차트를 그리는 계산은 `src/chart.js` 하나이고, 논리(AI 가 보는 그림, SVG 저장)와 화면이 같은 글을 쓴다.

## 1. rawdev 가 정한 것 (2026-12-04)

- 플러그인 하나로 표와 차트를 함께 한다. id 는 `aic.table`, 화면 이름은 영어로 "Table & Chart", 폴더는 `packages/plugin-table`. 한 화면에 표 여러 개와 그 표로 만든 차트 여러 개를 둔다(추천대로).
- 첫 버전의 차트: 막대(세로, 가로, 쌓은 막대), 선, 영역, 원, 도넛, 산점도, 거품. 히스토그램, 히트맵, 막대와 선 겹치기는 넣지 않는다.
- 데이터는 AI 가 열 정의(이름, 종류)와 JSON 행으로 넣고, CSV 글을 통째로 넣을 수도 있다. 사람은 셀을 고치지 않고 정렬과 거르기(보기만 바뀜)를 하며, 셀, 행, 열, 차트의 막대나 점이나 계열을 골라 AI 에 보낸다(추천대로).
- 내보내기: 표를 CSV 로, 차트를 SVG 와 PNG 로. 차트는 외부 라이브러리 없이 SVG 로 직접 그린다. 파일은 작업 폴더의 이 화면 폴더(`aic-screens/aic.table/<instance id>/`)에 저장한다.
- CSV 저장 기능을 만든다. 데이터가 아주 크면 일부만 화면에 보이고, 전체는 이 컴퓨터에 CSV 로 둔다(rawdev "데이터가 아주 크다면 일부만 화면에 보여주고 로컬에 csv로 저장하게 해줘").
- 일부만 보여 주는 방법은 AI 가 고른다(rawdev "일부만 보여주는 방법은 ai가 선택하게 해"). 처음 몇 행, 끝 몇 행, 몇 행마다 하나, 무작위 표본, 조건에 맞는 행, 상위 몇 개, 묶어서 합친 값 등 어떤 방법이든 AI 가 고르고 그 방법을 글로 적는다. 플러그인은 방법을 정해진 목록으로 막지 않는다.
- `"workFolder": "required"` 는 넣지 않는다. 큰 데이터를 쓸 때만 폴더가 필요하고, AI 가 `describe_document` 를 읽으면 코어가 기본 폴더를 정해 준다.
- 다른 화면의 데이터는 AI 가 옮기거나 작업의 파일 id 를 함께 가리킨다. 플러그인끼리 직접 주고받는 기능은 코어에 열지 않는다(rawdev 2026-12-04).

## 2. 무엇을 보여 주고 무엇을 공유하나

AI 에게는 세 가지로 보인다.
1. 글(`project`): 표마다 이름, 열(이름, 종류, 단위), 행 수, 전체 데이터 파일이 있으면 그 파일 이름과 전체 행 수와 보이는 부분을 고른 방법, 숫자 열의 최솟값과 최댓값과 평균, 글 열의 서로 다른 값 수, 처음 20행. 차트마다 종류, 쓰는 표, x 와 y 와 크기와 묶음 열.
2. 그림: `read_image` 와 `read_content` 가 받는 차트 SVG(보기 `{ chart }`, 없으면 모든 차트를 차례로).
3. 사람이 고른 곳: 선택 설명(9절).

행 전체는 `read_content` 의 범위 `table:<표 id>` 로 CSV 글로 읽는다(`offset`, `limit` 로 나눠 읽기).

## 3. 데이터

### 3.1 표 (record `table`)

```json
{
  "name": "Monthly sales",
  "columns": [
    { "key": "month", "name": "Month", "type": "date" },
    { "key": "region", "name": "Region", "type": "text" },
    { "key": "sales", "name": "Sales", "type": "number", "unit": "USD" }
  ],
  "note": "Numbers from the 2026 report",
  "source": null,
  "csv": null
}
```

- 열의 `type` 은 `number`, `text`, `date`(ISO 8601 글, `2026-03` 이나 `2026-03-01` 이나 시각까지), `bool`. 모르는 종류는 `text` 로 본다(거절하지 않는다).
- `key` 는 영문자, 숫자, `_`, `-`. 없으면 이름에서 만든다.
- 셀 값: 숫자, 글, 참과 거짓, `null`(빈 칸). 열 종류와 다른 값은 거절하지 않고 그대로 두며, 글과 화면에 "맞지 않는 값" 으로 표시한다.

### 3.2 행 (record `rows`)

행은 표마다 하나 이상의 조각 record 에 배열의 배열로 둔다(`{ table, part, rows: [[...], ...] }`). 조작 하나의 글 한도(1MB)와 논리 한 번 부름의 시간(2초) 안에 들도록 조각을 나눈다. 조각 크기와 화면 전체 한도(행 수, 셀 수)는 구현에서 QuickJS 로 재어 정하고 13절에 적는다. 출발점은 표 하나에 행 5,000, 화면 전체에 셀 200,000 이다.

### 3.3 큰 데이터 (표의 `source`)

한도를 넘는 데이터는 표에 다 넣지 않는다.

1. AI 가 전체 데이터를 CSV 파일로 이 화면의 폴더(`describe_document` 의 이 화면 `screen_folder.full_path`)에 쓴다. 임시 폴더는 쓰지 않는다.
2. `add_file` 로 그 파일을 작업에 넣는다. 10MB 가 넘으면 코어가 그 자리에 둔 채로 쓴다.
3. AI 가 보여 줄 부분을 고르고, 그 행을 표에 넣고, `source.set { table, file, rows: <전체 행 수>, shown: "<고른 방법>" }` 을 보낸다. 예: "every 1,000th row", "first 500 rows", "the 50 regions with the highest sales", "daily totals of the hourly data".
4. 화면은 표 위에 "Showing 2,340 of 2,340,112 rows: every 1,000th row" 와 파일 이름을 보인다. 차트는 보이는 부분으로 그리고, 차트 아래에 같은 줄을 작게 적는다. `project` 글과 선택 설명에도 보이는 부분이라는 것을 적는다.

플러그인 논리는 파일의 바이트를 읽지 못한다. 그래서 고르는 일은 파일을 읽을 수 있는 AI 가 한다. 셸이 없는 AI 는 `read_content` 가 주는 텍스트 파일의 앞부분만 볼 수 있으므로, 그때는 처음 몇 행을 보이고 그렇게 적는다(aiGuide 에 쓴다).

`source.set` 의 `file` 은 작업의 파일이면 어느 것이든 받는다. 이 화면이 넣은 파일이 아니어도 되고, 다른 화면이 작업에 넣은 CSV(예: 질의 결과)의 파일 id 를 그대로 가리킬 수 있다(rawdev 2026-12-04). 코어는 그 화면의 record 가 가리키는 파일만 그 화면에서 내려받게 하므로, `source.set` 으로 가리키면 이 화면의 [CSV 저장]도 그 파일을 원본 그대로 저장한다. 다른 화면의 데이터를 이 화면에 보이는 방법은 둘이다. AI 가 행을 읽어 이 화면의 표로 옮기거나(`table.add`, `table.csv`, `rows.set`), 같은 파일 id 를 이 화면의 표에서도 가리킨다. 플러그인끼리 데이터를 직접 주고받는 기능은 두지 않는다(1절).

### 3.4 차트 (record `chart`)

```json
{
  "name": "Sales by month",
  "table": "<표 id>",
  "kind": "line",
  "x": "month",
  "y": ["sales"],
  "group": "region",
  "size": null,
  "stacked": false,
  "title": "Sales by month",
  "xLabel": null,
  "yLabel": "USD"
}
```

- `kind`: `bar`(세로 막대), `hbar`(가로 막대), `line`, `area`, `pie`, `donut`, `scatter`, `bubble`. 이 계산이 그리는 것만 받고, 다른 이름은 그릴 수 있는 종류를 적어 거절한다. 흔한 다른 이름(`column`, `barh`, `doughnut`, `point`)은 저장할 때 바꾼다.
- `y` 는 열 여러 개(계열 여러 개). `group` 은 한 글 열의 값마다 계열을 나눈다. `stacked` 는 막대와 영역에서 쌓는다.
- 원과 도넛은 `x` 가 이름, `y` 첫 열이 값이다. 산점도는 `x`, `y` 가 숫자 열, 거품은 `size` 가 세 번째 숫자 열이다.
- 색은 계열 차례대로 정해진 색 여덟 가지(색약에도 구분되는 것)를 쓰고 넘치면 돌려 쓴다. 차트의 `colors` 로 AI 가 계열 색을 줄 수 있다.

## 4. 조작

이름은 구현에서 다듬되 아래를 덮는다.

| 조작 | 하는 일 |
| --- | --- |
| `table.add`, `table.set`, `table.remove` | 표를 만들고, 이름, 열, 메모를 바꾸고, 지운다(그 표의 차트도 함께 지울지는 거절 글로 알리고 `cascade` 로) |
| `rows.set` | 표의 행 전체를 바꾼다. `rows`(JSON 배열의 배열이나 열 key 를 가진 객체 배열) 또는 `csv`(CSV 글, 첫 줄이 머리) |
| `rows.append`, `rows.update`, `rows.remove` | 행 더하기, 셀 몇 개 바꾸기, 행 지우기 |
| `table.csv` | CSV 글로 표 하나를 한 번에 만든다. 열 종류는 값으로 짐작하고 `columns` 로 덮을 수 있다 |
| `source.set`, `source.clear` | 큰 데이터의 전체 파일, 전체 행 수, 보이는 부분을 고른 방법(3.3절) |
| `csv.set` | 화면이 만든 CSV 파일을 표에 적는다(7절). AI 도 쓸 수 있다 |
| `chart.add`, `chart.set`, `chart.remove`, `chart.order` | 차트 |

CSV 읽기: RFC 4180(따옴표, 따옴표 안의 줄바꿈, 두 따옴표), 쉼표와 탭과 세미콜론 구분자 짐작, 앞의 BOM 무시.

## 5. AI 가 읽는 것

- `project`: 2절의 글. 길어지면 표마다 처음 20행만, 열이 많으면 처음 30열만 적고 줄인 것을 적는다.
- `readContent`: 범위 `table:<id>`(CSV 글, `offset`, `limit`), `chart:<id>`(그 차트의 SVG 와 그 차트가 쓴 값의 표 글).
- `views`: `{ chart: "<id>" }`.
- aiGuide: 열과 행을 넣는 법, CSV 로 넣는 법, 한도와 큰 데이터의 길(3.3절, 고르는 방법은 AI 가 정하고 `shown` 에 사람이 알아볼 영어 글로 적는다), 차트 종류와 열을 짝짓는 법, 사람이 고른 것을 읽는 법, CSV 저장은 사람이 화면에서 한다는 것, `add_file` 답에 `full_path` 가 있으면 그 경로를 사람에게 알리기.

## 6. 그리는 계산 (src/chart.js)

`chart:begin` 과 `chart:end` 사이를 `build.mjs` 가 `ui/index.html` 의 같은 표시 사이에 넣는다(sfx 의 synth.js, 순서도의 layout.js 와 같은 방법). `logic.test.ts` 가 둘이 같은지 본다.

- `tcChartSvg(chart, table, rows, opts)`: SVG 글. 축, 눈금(보기 좋은 숫자), 날짜 축, 범례, 제목, 빈 칸 건너뛰기, 음수, 값이 하나뿐인 경우. 막대와 점과 조각마다 `data-series`, `data-row` 를 붙여 화면이 고른 것을 알아낸다.
- `tcNiceTicks`, `tcFormat`(숫자와 날짜 글), `tcColors`.
- 점이 아주 많으면(예: 산점도 2만 점) 그리는 시간을 재고 한도를 정한다.
- 시각, `Math.random`, 전역 상태를 쓰지 않는다.

## 7. 화면

화면은 간단하게, 작업 내용이 넓게 보이게 한다. 설명과 도구는 아이콘과 접힌 칸으로 둔다.

- 맨 위 아이콘 줄: 표와 차트 목록 열고 닫기, 차트와 표를 위아래로 함께 또는 하나만 보기, 거르기, CSV 저장, 차트 저장(SVG, PNG), 도움말.
- 고르면 바로 뜨는 보내는 칸: 아이콘 줄 바로 아래(다른 플러그인과 같다).
- 왼쪽: 접히는 목록. 표마다 이름과 행 수, 그 아래 그 표의 차트.
- 가운데 위: 고른 차트(넓게). 가운데 아래: 그 차트의 표. 큰 표는 보이는 행만 그린다(가상 스크롤). 머리는 위에 고정된다.
- 큰 데이터의 표는 위에 3.3절의 줄을 보인다.
- 고르기: 셀 누르기, Shift 나 끌기로 범위, 행 머리로 행, 열 머리로 열, 차트의 막대나 점이나 조각, 범례로 계열. 표에서 고른 행은 차트에서도, 차트에서 고른 것은 표에서도 표시한다. 정렬(열 머리의 아이콘)과 거르기는 보기만 바꾸고 조작을 보내지 않는다.
- CSV 저장: 표에 `source` 가 있으면 `downloadFile({ file: source.file, fileName: <표 이름>.csv })` 로 전체 파일을 이 화면 폴더에 둔다(이미 작업 폴더에 있는 큰 파일은 복사하지 않고 그 경로를 알린다). 없으면 화면이 표의 행으로 CSV(UTF-8, 앞에 BOM, 줄 끝 CRLF, 필요한 칸만 따옴표)를 만들어 `addFile` 로 올리고 `csv.set { table, file, digest }` 을 보낸 뒤 `downloadFile` 한다. 지금 행과 같은 CSV 가 이미 있으면 다시 만들지 않는다. `cancelled` 는 오류로 보이지 않는다.
- 차트 저장: `saveOutput({ format: "svg" | "png", view: { chart } })`. 흰 바탕과 투명 바탕.
- 화면 글은 영어가 기본이고 `capabilities().language` 가 `ko` 면 사전으로 한국어다.
- 읽기 전용 보기(`edit === false`)에서는 고르기와 저장은 되고, 조작을 보내는 것(CSV 를 새로 만들어 올리기)은 하지 않는다. 이미 있는 CSV 와 `source` 파일은 저장할 수 있다.

## 8. 저장 파일

| 형식 | 만드는 곳 | 내용 |
| --- | --- | --- |
| CSV | 화면(`addFile`, `downloadFile`), 큰 데이터는 AI 가 쓴 파일 | 표 하나 |
| SVG, PNG | 논리(`renderOutput` svg, 보기 `{ chart }`), 코어가 PNG 로 | 차트 하나 |

## 9. 선택 (aic.table/selection-1)

```json
{
  "kind": "aic.table/selection-1",
  "table": "<표 id>",
  "chart": "<차트 id>",
  "cells": [{ "row": 3, "column": "sales" }],
  "rows": [3, 4, 5],
  "columns": ["sales"],
  "series": ["sales"],
  "marks": [{ "series": "sales", "row": 4 }],
  "view": { "sort": { "column": "sales", "desc": true }, "filter": "north" }
}
```

`row` 는 표에 넣은 행의 차례(0부터)다. 빈 칸은 뺀다. `describeSelection` 은 고른 셀과 행의 값, 고른 열의 요약(수, 최솟값, 최댓값, 합, 평균), 고른 막대나 점의 x 와 y 값을 글로 옮긴다. 큰 데이터면 "보이는 부분의 행" 이라고 적는다. 너무 많이 고르면 처음 몇 개만 적고 수를 적는다. 화면은 고를 때마다 `setPick` 을 부른다.

## 10. 첫 버전에 넣지 않는 것

사람이 셀 고치기, 히스토그램, 히트맵, 막대와 선 겹치기와 오른쪽 축, XLSX 와 HTML 저장, 사람이 CSV 파일을 끌어 넣기, 화면이 큰 파일에서 직접 일부를 골라 보이기, 수식.

## 11. 시험

- `src/logic.test.ts`: 조작과 거절, 한도, CSV 읽기와 쓰기, project 글, renderOutput(svg, 보기), readContent, views, describeSelection, 화면 파일 안의 chart 글이 `src/chart.js` 와 같은지, 차트 종류마다 SVG 가 그려지는지.
- `src/screen.test.ts`, `src/lang.test.ts`: 다른 플러그인과 같은 방식.
- `check/core.check.mjs`: 실제 코어(다른 포트, `AIC_NO_BROWSER=1`, 메모리 DB)와 headless Edge. 화면이 뜨고, 표와 차트가 보이고, 셀과 막대를 고르고, CSV 저장이 작업 폴더의 이 화면 폴더에 파일을 만들고 그 내용이 표와 같은지, 큰 데이터(10MB 넘는 CSV 를 화면 폴더에 쓰고 add_file)에서 보이는 줄과 CSV 저장이 그 파일 경로를 알리는지, 차트 SVG 와 PNG 저장.

## 12. 코어에 요청할 것

없음(지금 코어의 `add_file`, `readFile`, `addFile`, `downloadFile`, `saveOutput` 으로 된다).

## 13. 구현 기록

### 13.1 0.1.0 (2026-12-04)

- 나눔: 이 문서는 코어 세션이 썼고, 논리, 화면, 시험, 검사, 설명서는 opus-implementer 하나가 만들었다.
- 파일: `src/chart.js`(차트 계산. `build.mjs` 가 화면 파일의 `chart:begin` 과 `chart:end` 사이에 넣는다), `src/chart.d.ts`(그 타입), `src/logic.ts`(조작, 검사, 읽기, 선택 설명, 그림, `describe()`), `src/values.ts`(입력 검사와 한도), `src/csv.ts`(CSV 읽기), `src/model.ts`(표, 행 조각, 차트의 차례와 지문), `src/read.ts`(AI 가 읽는 글), `src/load.ts`(시험이 실제 격리 실행기로 논리를 올린다).
- 한도와 잰 값(QuickJS 의 실제 격리 실행기):
  - 한 화면에 표 20, 차트 40, 셀 200,000. 표마다 열 100, 행 5,000. 행 조각은 셀 5,000 안팎이라 셀 하나를 바꾸면 조각 하나만 다시 쓴다. 조작 하나의 CSV 글은 1,000,000 글자, `rows.update` 는 셀 5,000 까지. 차트마다 y 열 8, 계열 24, 막대와 점과 조각 6,000.
  - 한도를 꽉 채운 화면(셀 200,000, 차트 40)에서 부름 한 번에 걸린 시간(ms): project 715, 범위를 준 project 712, 보기 없는 그림 352, 차트 하나의 그림 162에서 469, readContent 818, 표 보기의 readContent 158, describeSelection 437, `rows.update` 의 plan 113, `chart.add` 의 plan 95, validate 95. 모두 2초 안이고 그림은 1MB 안이다(`src/logic.test.ts` 가 매번 잰다). 다만 `npm test` 로 모든 시험이 함께 돌 때는 같은 값이 두 배쯤 걸렸다(project 1440, readContent 1724). 한도 안이지만 여유가 작으니, 느린 컴퓨터에서 이 시험이 실패하면 한도를 줄일지 본다.
  - CSV 글 5,000행 40열(2.46MB)은 읽는 것만으로 2초를 넘었다. 그래서 조작 하나의 CSV 글을 1,000,000 글자로 정했다(2,000행 40열 0.98MB 는 798ms, 5,000행 20열 1.02MB 는 963ms).
  - 보기 없는 그림은 어림한 점 50,000 이나 900,000 바이트에서 멈추고(첫 차트는 늘 그린다, 그림은 많아야 8장) 나머지는 보기 `{ chart }` 로 보라고 적는다. `read_concept` 는 차트마다 그리는 점의 수를 적는데, 합이 200,000 점을 넘은 뒤의 차트는 수를 적지 않고 그렇다고 적는다.
  - 선과 영역은 픽셀 칸마다 처음, 가장 위, 가장 아래, 마지막 점만 남긴다(`tcThin`). 5,000행 8계열의 선도 SVG 가 700,000 글자 아래다.
- 설계와 다르게 정한 것:
  - 화면은 SVG 글을 DOMParser 로 읽지 않는다. `chart.js` 가 만든 요소 나무(scene)를 `createElementNS` 로 그리고, 논리는 같은 나무를 글로 바꾼다(`tcSvgText`). 같은 계산에서 나오므로 화면과 저장한 그림이 같다.
  - 계열 묶음의 `data-series` 는 계열 이름이 아니라 계열의 차례(0부터)다. 계열 id 는 열 key 나 묶음 열의 값이라 속성 값으로 쓰기 어려운 글일 수 있어서, 화면은 차례로 계열 id 를 찾는다.
  - `read_content` 는 범위(`table:<id>`) 대신 보기로 받는다. `{ table, offset, limit }` 는 CSV 로 2,000행까지, `{ chart }` 는 그 차트가 쓴 값과 그림이다. `read_image` 의 보기는 `{ chart, background? }` 다. 코어가 `read_content` 에 보기를 넘기는 방식에 맞췄다.
  - `table.csv` 의 `columns` 는 목록이 아니라 머리 이름에서 종류나 `{ key, name, type, unit }` 로 가는 객체다. 짐작한 열 가운데 몇 개만 덮기 쉽다.
  - 열의 key 를 빼면 이름에서 만들고, 이름을 빼면 key 를 이름으로 쓴다(`{ "key": "price", "type": "number" }` 만 보내도 된다).
  - CSV 파일의 머리 줄에는 열 이름만 쓰고 단위는 넣지 않는다. 화면의 열 머리에는 "Sales (USD)" 처럼 단위를 붙인다.
  - 화면의 행 번호는 표의 차례(0부터)이고 정렬해도 바뀌지 않는다. 정렬은 열 종류에 맞는 값, 맞지 않는 값, 빈 칸으로 나누어, 어느 쪽으로 정렬해도 맞지 않는 값과 빈 칸은 끝에 둔다.
  - 한 번에 한 종류만 고른다(셀, 행, 열, 막대나 점이나 조각, 계열, 표나 차트 전체). 셀은 1,500, 행은 5,000, 막대와 점은 1,500 까지 고르고, 보낼 내용의 JSON 이 60,000 글자를 넘으면 가장 긴 목록을 반씩 줄인다.
  - `build.mjs` 는 플러그인 폴더를 기준으로 묶는다(`absWorkingDir`). 어느 폴더에서 돌려도 `dist/logic.js` 가 같다.
  - `check/core.check.mjs` 는 메모리 DB 가 아니라 임시 data 폴더의 SQLite 로 코어를 켠다. `downloadFile` 과 `saveOutput` 이 작업 폴더의 이 화면 폴더에 쓰는지 보려면 작업 폴더(WorkFolders)를 둘 data 폴더가 있어야 하기 때문이다(동영상의 검사와 같다). 4320 서버와 `data/` 는 쓰지 않는다.
  - `source.set` 의 `file` 은 작업의 파일이면 어느 것이든 받는다(3.3절, rawdev 2026-12-04). aiGuide 에도 다른 화면의 CSV 파일 id 를 가리킬 수 있다고 적었다.
- 확인: 시험 43개(논리 23, 화면 16, 사전 4), `tsc --noEmit` 에서 이 패키지의 오류 없음, `aic plugin pack`(파일 7개, 86,036 바이트, 묶음 안 VERSION 0.1.0), `check/core.check.mjs` 9단계 통과(포트 4561, 4562, 임시 폴더, headless Edge):
  1. 작업 폴더 창 없이 화면이 뜨고 표와 막대 차트가 그려진다. 위쪽 줄은 얇고 아이콘마다 이름이 있다.
  2. 셀을 누르면 차트의 그 행 막대가 표시되고, 말과 함께 보내면 AI 가 셀과 값과 말을 읽는다.
  3. 막대를 누르면 표에서 그 행이 표시되고, AI 가 막대의 x 와 y 를 읽는다.
  4. 열 머리의 정렬은 보기만 바꾸고 revision 은 그대로다.
  5. [CSV 저장]이 만든 파일(BOM, CRLF)이 `aic-screens/aic.table/p1/` 에 있고 표의 행과 같다. 다시 눌러도 새 파일을 만들지 않는다.
  6. AI 가 화면 폴더에 쓴 13,003,532 바이트 CSV 를 `addLocal` 로 넣고 `source.set` 하면 표 위와 차트 아래에 보이는 부분의 줄이 나오고, [CSV 저장]이 복사하지 않고 그 파일의 경로를 알린다.
  7. 차트를 SVG 로, 흰 바탕과 투명 바탕의 PNG 로 화면 폴더에 저장한다(투명 PNG 의 왼쪽 위 점은 알파 0).
  8. 두 번째 표 화면(p2)으로 옮긴 뒤 그 표가 `source.set` 으로 p1 이 만든 CSV 의 파일 id 를 가리키면, p2 의 [CSV 저장]이 그 파일을 `aic-screens/aic.table/p2/` 에 원본 그대로 쓴다.
  9. AIC 화면의 언어를 한국어로 바꾸면 다시 연 화면의 글이 한국어다.
- 확인하지 못한 것: 실제 브라우저에서 끌어서 범위 고르기, Ctrl 과 Shift 로 더하기, 범례와 선 누르기, 거르기 칸, 읽기 전용 보기(가짜 DOM 의 `src/screen.test.ts` 에서만 봤다). 폭이 좁은 창의 배치. 실제 AI 앱에서 MCP 로 쓴 것.
