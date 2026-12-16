# 효과음 플러그인 설계 (aic.sfx)

게임이나 앱에 쓰는 짧은 효과음(점프, 동전, 맞음, 레이저, 폭발 같은 것)을 사람과 AI 가 함께 만드는 화면이다. 소리는 파일을 담지 않고 합성 값으로 적는다. 소리를 만드는 계산은 `src/synth.js` 하나이고, 논리(파형 그림, AI 가 읽는 글)와 화면(재생, WAV 만들기)이 같은 글을 쓴다.

## 1. rawdev 가 정한 것 (2026-12-01)

- 효과음 플러그인을 새로 만든다. id 는 `aic.sfx`, 화면 이름은 영어로 "Sound Effects", 폴더는 `packages/plugin-sfx`, 아이콘은 남색(`#3b4cc0`) 바탕에 흰 파형이다(rawdev "효과음 플러그인 추가하자", 이름과 색은 추천대로).
- 소리는 합성 값으로 만든다. 효과음 하나가 여러 층으로 되고, 층마다 파형, 시간에 따른 높이 곡선, 크기 곡선, 필터를 적는다. 곡선은 정해진 모양이 아니라 점을 원하는 만큼 찍는 방식이라 AI 가 자유롭게 쓴다(추천대로). 오디오 파일을 담아 편집하는 것은 첫 버전에 넣지 않는다.
- 한 화면에 효과음 여러 개를 목록으로 두고, 고른 효과음의 파형을 크게, 그 아래 층마다 시간 막대를 보인다. 효과음, 층, 시간 구간, 곡선의 점을 골라 AI 에게 보내고 재생 버튼으로 듣는다(추천대로).
- 저장 파일(WAV)은 이미지나 작업의 파일처럼 바이너리로 저장한다. base64 는 쓰지 않는다(rawdev "이미지나 파일처럼 binary로 저장해. base64는 가능하면 안쓰기로하지 않았어?"). 플러그인 논리는 코어와 JSON 글로만 주고받아 바이트를 낼 수 없으므로, 화면이 같은 계산 파일로 WAV 바이트를 만들어 `addFile` 로 작업의 파일에 올린다(rawdev 가 "화면이 만들어 작업 파일로" 를 고름). 화면이 열려 있어야 WAV 가 생긴다.
- 사람이 WAV 를 내려받는 것은 코어의 출력 저장이 작업의 파일을 그대로 결과물로 내게 하는 작은 변경이 필요하다. 코어 세션에 요청한다(12절).

## 2. 무엇을 보여 주고 무엇을 공유하나

플러그인은 보여 주기와 고른 것 공유만 한다. 효과음의 내용(층을 몇 개 쓰고 어떤 곡선을 그릴지)은 AI 가 만든다. 파형 종류와 필터 종류는 소리를 만드는 계산이 아는 것만 받지만, 그 밖의 값(점의 수, 층의 수, 배음)은 한도 안에서 자유다. 배음 목록(`harmonics`)으로 어떤 음색이든 적을 수 있다.

AI 는 소리를 듣지 못한다. 그래서 AI 에게는 세 가지로 보인다.
1. 글: 효과음마다 길이, 가장 큰 크기(1 을 넘으면 잘린다는 말), WAV 상태, 층마다 파형과 시작과 길이와 곡선의 점(높이는 Hz 와 음 이름, 예 `440 Hz (A4)`).
2. 파형 그림: `read_image` 와 `read_content` 가 받는 SVG. 위는 파형, 아래는 층 막대와 높이 곡선이다.
3. 사람이 고른 곳: 선택 설명(9절).

## 3. 소리를 만드는 계산 (src/synth.js)

`synth:begin` 과 `synth:end` 사이를 `build.mjs` 가 `ui/index.html` 의 같은 표시 사이에 넣는다(애니메이션의 motion.js, PNG 의 draw.js 와 같은 방법). `logic.test.ts` 가 둘이 같은지 본다.

- 표본은 초당 44,100(`SFX_RATE`), 한 채널, 16비트다.
- `sfxRender(sound, layers, opts)`: 효과음 하나의 표본(Float64Array). 끈 층(`mute`)은 넣지 않는다. `opts.rate` 로 표본 수를 낮출 수 있고(논리의 그림용), `opts.only` 로 몇 층만 넣는다(한 층만 듣기).
- `sfxWav(samples)`: WAV 바이트(Uint8Array). `sfxQuantize(samples)`: WAV 에 들어가는 16비트 값을 다시 -1~1 로 옮긴 Float32Array. **화면의 재생은 이 값을 쓴다.** 그래서 들은 소리와 저장한 파일이 표본 하나까지 같다. `sfxReadWav(bytes)` 는 WAV 를 다시 읽는다(시험용).
- `sfxPeaks(samples, from, to, columns)`: 파형 그림의 칸마다 [작은 값, 큰 값, 제곱 평균의 제곱근]. 사람 화면과 AI 의 그림이 같은 함수로 그린다.
- `sfxPeak(samples)`: 가장 큰 크기. `sfxDigest(sound, layers)`: 소리를 바꾸는 값의 지문(16진수 8자). 만든 WAV 가 지금 소리와 같은지 볼 때 쓴다.
- 시각, `Math.random`, 전역 상태를 쓰지 않는다. 잡음은 층의 `seed` 로 늘 같은 소리를 낸다.

### 3.1 걸리는 시간

QuickJS(논리, 한 번 부름에 그때 2초, 2026-12-16 부터 10초)에서 층 셋, 필터, 메아리가 있는 1초 효과음을 만들고 파형 값을 내는 데 370ms, 2초 효과음은 475ms 였다(코드를 올리는 시간 포함). Node 에서 같은 1초는 48ms 다. 그래서 논리는 그림을 그릴 때 표본 수를 낮춘다. 한 번 부름에서 만드는 표본이 모두 합쳐 120,000 을 넘지 않게 `rate = min(44100, floor(120000 / 모든 효과음의 길이 합))` 으로 하되 8,000 아래로는 내리지 않고, 그래도 넘치면 뒤의 효과음은 그림 대신 "too long to draw in one call, view it alone" 이라고 적는다. 파형의 모양(크기의 흐름)은 낮춘 표본 수에서도 같게 보인다. 높은 소리의 세부는 낮춘 그림에서 다를 수 있다고 글에 적는다.

## 4. 합성 값

### 4.1 효과음 (record `sound`)

| 칸 | 뜻 | 값 |
| --- | --- | --- |
| `name` | 이름 | 글 1~80자 |
| `order` | 목록의 차례 | SDK 의 `orderBetween` 키 |
| `gain` | 전체 크기 | 0~2, 기본 0.8 |
| `echo` | 메아리 | `null` 이나 `{ delay: 0.01~1 초, feedback: 0~0.95, mix: 0~1 }` |
| `wav` | 화면이 만든 WAV | `null` 이나 `{ file: "file-7", digest: "aaf7c30b" }`. digest 가 지금 `sfxDigest` 와 다르면 옛 소리다 |

### 4.2 층 (record `layer`)

| 칸 | 뜻 | 값 |
| --- | --- | --- |
| `sound` | 속한 효과음 id | |
| `name` | 이름 | 글 0~80자 |
| `order` | 효과음 안의 차례 | `orderBetween` 키 |
| `wave` | 파형 | `sine`, `square`, `saw`, `triangle`, `noise`, `harmonics` |
| `start` | 효과음의 처음에서 시작하는 초 | 0 이상 |
| `length` | 길이(초) | 0 초과, `start + length` 는 10 이하 |
| `pitch` | 높이 곡선 | 점 `[t, hz]` 나 `[t, hz, shape]`. t 는 층의 시작에서 잰 초. hz 는 1~22050. 비면 440 Hz. `noise` 에서는 잡음 값이 바뀌는 빠르기다(높을수록 쉬익, 낮을수록 거친 소리) |
| `volume` | 크기 곡선 | 점 `[t, v]` 나 `[t, v, shape]`. v 는 0~4. 비면 1 |
| `duty` | `square` 의 위쪽 비율 | 0.05~0.95, 기본 0.5 |
| `harmonics` | `harmonics` 의 배음 크기 | 숫자 1~32개(0~1). 첫째가 기본음 |
| `vibrato` | 떨림 | `null` 이나 `{ rate: 0~50 Hz, depth: 0~24 반음 }` |
| `filter` | 필터 | `null` 이나 `{ type: lowpass/highpass/bandpass, cutoff: 점 [t, hz], q: 0.1~20 (기본 0.707) }` |
| `seed` | 잡음의 씨앗 | 0~2147483647 정수, 기본 1 |
| `mute` | 끈 층 | 참이면 소리와 길이에 넣지 않는다 |

곡선 하나는 점 256개까지다. 점은 시각 차례가 아니어도 받지만 저장할 때 시각 차례로 정리한다. 첫 점 앞은 첫 값, 끝 점 뒤는 끝 값이다. `shape` 은 그 점에서 다음 점까지 변하는 방식이다.

- `linear`(기본): 높이와 필터 기준은 음의 높이로 고르게(옥타브마다 같은 시간), 크기는 값 그대로 고르게.
- `exp`: 크기가 자연스럽게 줄어드는 모양(로그로 고르게). 높이에서는 `linear` 와 같다.
- `smooth`: 양끝에서 천천히.
- `hold`: 다음 점까지 그대로 있다가 바뀐다(8비트 아르페지오).

층의 처음과 끝 1ms 는 딸깍 소리가 나지 않게 크기를 0 에서 올리고 0 으로 내린다. 효과음의 길이는 가장 늦게 끝나는 층의 끝에 메아리 꼬리(최대 3초)를 더한 것이고 10초를 넘지 않는다. 층의 합이 1 을 넘으면 WAV 에서 잘린다. 잘림은 막지 않고 글과 화면에 알린다.

### 4.3 이름 붙은 시간 (record `mark`)

`{ sound, name, from, to }`. `to` 가 없으면 한 순간, 있으면 구간이다. 애니메이션의 이름 붙은 시간과 같은 쓰임이다. 다음 대화에서 "착지 부분" 처럼 같은 곳을 가리킨다.

## 5. 조작

AI 와 화면이 같은 조작을 쓴다. 입력의 모양과 거절 글은 영어다.

| op | input | 하는 일 |
| --- | --- | --- |
| `sound.add` | `{ name, gain?, echo?, after?, layers? }` | 효과음을 더한다. `layers` 는 `layer.add` 의 input 에서 `sound` 를 뺀 것의 목록이라 한 번에 층까지 만든다 |
| `sound.set` | `{ sound, name?, gain?, echo? }` | 고친다. `echo: null` 은 없앤다 |
| `sound.copy` | `{ sound, name? }` | 층과 이름 붙은 시간까지 복사한다(변형 만들기). `wav` 는 복사하지 않는다 |
| `sound.move` | `{ sound, after? }` | 목록의 차례. `after` 가 없으면 맨 앞 |
| `sound.remove` | `{ sound }` | 층과 이름 붙은 시간도 지운다 |
| `layer.add` | `{ sound, wave, length, start?, pitch?, volume?, duty?, harmonics?, vibrato?, filter?, seed?, name?, mute?, after? }` | 층을 더한다 |
| `layer.set` | `{ layer, ...layer.add 의 칸 }` | 준 칸만 바꾼다. `vibrato`, `filter` 에 `null` 은 없앤다 |
| `layer.move` | `{ layer, after? }` | 효과음 안의 차례 |
| `layer.remove` | `{ layer }` | |
| `curve.set` | `{ layer, curve: pitch/volume/cutoff, points }` | 곡선 하나를 통째로 바꾼다. `cutoff` 는 필터가 있을 때만 |
| `mark.add` | `{ sound, name, from, to? }` | |
| `mark.set` | `{ mark, name?, from?, to? }` | `to: null` 은 한 순간으로 |
| `mark.remove` | `{ mark }` | |
| `wav.set` | `{ sound, file, digest }` | 화면이 만든 WAV 를 효과음에 단다. 파일은 작업의 파일이어야 하고 `mediaType` 이 `audio/wav` 계열이어야 한다. digest 는 그때의 `sfxDigest` |

새 record 의 id 는 다른 플러그인처럼 조작의 결과로 알린다. 거절은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 받는 값이 무엇인지 적는다.

`initialize` 는 빈 화면, 또는 `{ sample: "retro" }` 로 내장 샘플(점프, 동전, 맞음, 레이저, 폭발 다섯 효과음)로 시작한다.

## 6. AI 가 읽는 것

- `project`: 효과음 목록과 층과 곡선을 글로. 소리는 만들지 않는다(빠르게). WAV 상태는 digest 를 견줘 "up to date", "out of date (the sound changed after the WAV was made; ask the person to press Save WAV)", "none" 으로 적는다.
- `readContent(state, { view })`: 글 한 조각과 효과음마다 파형 SVG. 글에 가장 큰 크기와 잘림을 적는다(3.1절의 낮춘 표본 수로 구한 값이라고 밝힌다).
- `renderOutput`:
  - `svg`: 파형 그림. view 가 없으면 효과음 모두를 위아래로, 있으면 그 효과음 하나다. 코어가 이것으로 `png` 와 `read_image` 를 한다.
  - `html`: 효과음마다 재생 버튼이 있는 한 장짜리 페이지. `synth.js` 의 같은 글과 합성 값을 담아 페이지 안에서 소리를 만든다. base64 를 쓰지 않는다. 쪽은 SDK 의 html 도구로 만든다: 부분 하나(`src/html.ts` 의 `soundsPart`, 플러그인 id `aic.sfx`, 도구 줄 없음)를 담은 `htmlPage` 다. 합성 값(이름 포함)은 부분의 JSON 데이터 칸(`<script type="application/json" data-aic-data>`)에 `<`, `>`, `&`, U+2028, U+2029 를 `\u` 꼴로 적어 담는다. 실행되는 스크립트는 고정 스크립트 하나뿐이다. 빌드가 SDK 의 `htmlview` 구간, `src/synth.js` 의 `synth:begin` 과 `synth:end` 사이 글, `src/player.js` 의 `player:begin` 과 `player:end` 사이 글로 만들어 sha256 과 함께 `src/page-script.js` 에 적는다. 이 스크립트가 쪽의 효과음 부분을 모두 켜고 부분마다 데이터 칸을 `JSON.parse` 로 읽으며, 부분들은 AudioContext 하나를 나눠 쓴다. 효과음 이름은 보이는 목록(HTML 글자로 바꿔 적는다)과 데이터 칸에만 들어가고 스크립트에는 들어가지 않는다. charset 바로 다음의 Content-Security-Policy meta 태그가 그 스크립트 하나만 sha256 으로 허락한다: `default-src 'none'; script-src 'sha256-...'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`. Web Audio(`AudioContext`, `createBuffer`)는 아무것도 불러오지 않아 허락할 것이 없다. SDK 의 쪽은 늘 `data:` 그림을 허락하지만 이 쪽에는 그림이 없다. 쪽은 밝은 색 모양만 쓴다. 같은 부분이 `renderPart` 로 HTML 디자인의 쪽에 들어간다(13.4). 논리는 hash 함수가 없는 QuickJS 에서 돌기 때문에 hash 는 빌드할 때 계산한다. 페이지에는 바깥 주소가 없다(2026-12-05).
- `project().json`(화면이 `readConcept` 의 `body` 와 `withOthers` 로 받아 그린다). 화면이 그대로 `sfxRender` 에 넣을 수 있게 합성 값을 빠짐없이 싣는다. 효과음과 층과 이름 붙은 시간은 차례대로다.

  ```json
  {
    "sounds": [
      {
        "id": "s1", "name": "Jump", "gain": 0.8, "echo": null,
        "wav": { "file": "file-7", "digest": "aaf7c30b" },
        "digest": "aaf7c30b", "length": 0.42,
        "layers": [
          { "id": "l1", "name": "", "wave": "square", "start": 0, "length": 0.4,
            "pitch": [[0, 300], [0.4, 900]], "volume": [[0, 0], [0.01, 1, "exp"], [0.4, 0]],
            "duty": 0.5, "harmonics": null, "vibrato": null, "filter": null, "seed": 1, "mute": false }
        ],
        "marks": [{ "id": "m1", "name": "takeoff", "from": 0, "to": 0.1 }]
      }
    ]
  }
  ```

  `digest` 는 지금 합성 값의 `sfxDigest`, `length` 는 `sfxLength` 다(둘 다 소리를 만들지 않고 구한다). 범위(scope)로 읽을 때는 고른 것만 싣는다.
- `describe().views`: `{ sound, layer?, from?, to?, mark? }`. `layer` 는 그 층만, `from`/`to` 는 그 구간만(초), `mark` 는 이름 붙은 시간의 구간.
- `aiGuide` 에 읽는 법: 글이 기본이고, 모양을 볼 때만 `read_image` 에 `{ sound }` 를 준다. 소리를 바꾼 뒤 매번 그림을 읽지 않는다. 사람에게 들어 보라고 하고 말을 듣는다. 효과음을 만드는 요령(짧은 attack, `exp` 로 줄이기, 높이 미끄러짐, 잡음과 lowpass 로 폭발, 0.5 이하의 gain 으로 여러 층)도 짧게 적는다.

## 7. 화면

플러그인 화면은 간단하게, 작업 내용이 넓게 보이게 한다. 설명과 도구는 아이콘과 접힌 칸으로 둔다.

- 맨 위 아이콘 줄: 재생(Space), 멈춤, 처음부터, 한 층만 듣기, WAV 저장, 저장 메뉴(SVG, PNG, HTML), 도움말.
- 고르면 바로 뜨는 보내는 칸: 아이콘 줄 바로 아래(다른 플러그인과 같다). 역할 메뉴는 없다.
- 왼쪽: 접히는 효과음 목록. 이름, 길이, WAV 상태 점. 누르면 그 효과음이 열린다. 목록 아래 [+] 로 빈 효과음.
- 가운데 위: 고른 효과음의 파형(넓게). 시간 눈금, 재생 위치 선, 이름 붙은 시간. 끌어서 구간을 고른다. 잘린 곳은 빨갛게.
- 가운데 아래: 층마다 시간 막대. 막대를 끌어 시작을 옮기고 끝을 끌어 길이를 바꾼다. 막대를 누르면 그 층이 펼쳐져 높이 곡선과 크기 곡선(필터가 있으면 기준 곡선)을 점과 함께 보이고, 점을 끌어 고치고, 두 번 눌러 더하고, Delete 로 지운다. 파형 종류와 그 밖의 값은 접힌 칸에서 바꾼다.
- 손으로 고친 것은 같은 조작(`layer.set`, `curve.set`)으로 보낸다.
- 재생: `sfxQuantize(sfxRender(...))` 를 AudioBuffer 로 재생한다. 고른 구간이 있으면 그 구간만, 한 층 듣기면 그 층만. 재생 중 위치 선이 움직인다.
- WAV 저장: `sfxWav(sfxRender(...))` 를 `addFile({ name: <이름>.wav, data })` 로 올리고 `wav.set` 을 보낸다. 호스트가 `capabilities().files.download` 를 알리면 이어서 `downloadFile({ file, fileName: <이름>.wav })` 로 그 파일을 사람 컴퓨터에 원본 그대로 내려받게 한다(12절). 이미 지금 소리와 같은 WAV 가 있으면 다시 만들지 않고 내려받기만 한다.
- 화면 글은 영어가 기본이고 `capabilities().language` 가 `ko` 면 사전으로 한국어다.

## 8. 저장 파일

| 형식 | 만드는 곳 | 내용 |
| --- | --- | --- |
| WAV | 화면(`synth.js`) | 작업의 파일(바이너리). 16비트, 44,100, 한 채널 |
| SVG, PNG | 논리(`renderOutput` svg), 코어가 PNG 로 | 파형 그림 |
| HTML | 논리(`renderOutput` html) | 재생 버튼이 있는 페이지. 같은 계산 글을 Content-Security-Policy 가 sha256 으로 허락하는 고정 스크립트 하나에 담는다 |

## 9. 선택 (aic.sfx/selection-1)

```json
{
  "kind": "aic.sfx/selection-1",
  "sound": "<효과음 id>",
  "layers": ["<층 id>"],
  "range": { "from": 0.1, "to": 0.25 },
  "points": [{ "layer": "<층 id>", "curve": "pitch", "index": 2 }],
  "mark": "<이름 붙은 시간 id>",
  "at": 0.18,
  "playing": false
}
```

`sound` 만 있으면 효과음 하나, `layers` 는 층 여럿, `range` 는 시간 구간, `points` 는 곡선의 점, `at` 은 사람이 보고 있던 재생 위치, `playing` 은 보낼 때 재생 중이었는지다. 빈 칸은 뺀다. `describeSelection` 은 이것을 글로 옮긴다. 구간이 있으면 그 구간에서 각 층의 높이와 크기(처음과 끝의 값)를 적는다. 화면은 고를 때마다 `setPick` 을 부른다.

## 10. 첫 버전에 넣지 않는 것

오디오 파일 담기와 편집, 여러 채널(왼쪽 오른쪽), 여러 효과음을 이어 붙인 시퀀스, 실시간 녹음, MP3 와 OGG 저장, 사람 목소리 합성.

## 11. 시험

- `src/logic.test.ts`: 조작과 거절, 한도, project 글, renderOutput(svg, html), readContent, views, describeSelection, 화면 파일 안의 synth 글이 `src/synth.js` 와 같은지, `sfxRender` 가 두 번 같은 값을 내는지, `sfxReadWav(sfxWav(x))` 가 `sfxQuantize(x)` 와 표본 하나까지 같은지, 내장 샘플이 모두 잘리지 않는지.
- `src/html.test.ts`: HTML 파일. `src/page-script.js` 가 `src/synth.js`, `src/player.js` 와 같고 sha256 이 맞는지, `</script>`, `<!--`, 따옴표, U+2028, U+2029 가 든 이름이 스크립트를 끝내지 못하는지(`<script` 태그가 둘이고, 데이터 칸을 읽으면 같은 값이며, 실행되는 글이 고정 스크립트와 바이트까지 같고 그 sha256 이 CSP 의 값이며, 보이는 이름은 바꿔 적는다), 바깥 주소가 없는지, 파일의 고정 스크립트를 `node:vm` 의 가짜 문서와 가짜 AudioContext 로 돌리면 화면의 `sfxQuantize(sfxRender(...))` 를 그대로 Web Audio 에 넣는지 본다.
- `src/screen.test.ts`, `src/lang.test.ts`: 다른 플러그인과 같은 방식.
- `check/core.check.mjs`: 실제 코어(다른 포트, `AIC_NO_BROWSER=1`, 메모리 DB)와 headless Edge. 화면이 뜨고, 효과음을 고르고, 재생하고(AudioContext 가 sandbox iframe 에서 도는지), WAV 저장이 작업의 파일을 만들고, 코어에서 받은 그 파일의 바이트가 화면이 재생한 값과 같은지, `downloadFile` 로 내려받은 파일이 그 바이트와 같은지 본다.
- `check/html.check.mjs`: 실제 코어(포트 4556, 메모리 DB)와 headless Edge. html 출력을 `POST /api/documents/<작업>/outputs` 로 저장하고 `/outputs/<id>/file` 로 받아 임시 파일로 쓴 뒤 `file://` 로 열어 재생 버튼을 누른다. AudioContext 가 화면과 같은 표본으로 소리를 시작하는지, CSP 위반과 콘솔 오류가 없는지, 요청이 파일 하나뿐인지 본다. 대조로 스크립트를 한 글자 바꾼 사본은 CSP 가 막는다. 화면 사진은 `AIC_SHOTS` 의 폴더에 남긴다.

## 12. 코어에 요청할 것

1. (풀림, 95a806b) 사람이 WAV 를 내려받는 방법. 처음에는 출력 저장이 작업의 파일을 결과물로 내게 하자고 했으나, 코어는 모든 작업 파일에 쓰는 호스트 부름 `downloadFile({ file, fileName? })` 로 만들었다(rawdev 2026-12-01 "모든 파일에 대해", 032 37절 19번, plugin-guide 3.9절과 4.4절). 그 화면의 record 가 가리키는 파일만 되고, 출력 기록에는 남지 않는다. 0.1.1 의 화면이 이것을 쓴다.
2. (급하지 않음) AI 도 화면 없이 WAV 를 만들려면 논리가 바이트를 돌려주는 통로가 필요하다. 지금은 요청하지 않는다.

## 13. 구현 기록

### 13.1 0.1.0 (2026-12-01)

- 나눔: `src/synth.js` 와 이 문서는 효과음 세션(Opus)이 썼고, 논리와 화면은 opus-implementer 둘이 나눠 만들었다.
- 논리 파일: `src/logic.ts`, `values.ts`(검사와 거절 글), `model.ts`, `read.ts`, `render.ts`(파형 SVG 와 그림 한도), `html.ts`(재생 페이지), `samples.ts`. HTML 페이지에 넣는 계산 글은 build.mjs 와 load.ts 가 esbuild define `__SFX_SYNTH__` 로 논리 안에 넣는다(논리는 실행 중에 파일을 읽지 못한다). 이 define 은 13.3 에서 `src/page-script.js` 로 바뀌었다.
- 설계와 다르게 정한 것:
  - 코어가 `initialize` 에 늘 `{}` 를 넘기므로 내장 샘플은 조작 `sample.add { sample: "retro" }` 로 넣는다.
  - 그림 한도는 표본 120,000 에 더해 층의 일(층 길이 곱하기 무게, 배음마다 0.085, 필터 0.15, 떨림 0.1)을 합쳐 200,000 이하로 했다. 배음 32개 층 1초가 QuickJS 에서 605ms 였기 때문이다. 혼자서도 넘치는 효과음은 셈에서 빼고 글로 알린다.
  - 화면 전체 한도: 효과음 64, 효과음마다 이름 붙은 시간 32, 층 모두 256, 곡선의 점 모두 20,000(그 이상은 상태를 읽는 것만으로 2초를 넘었다).
  - `wav.set` 의 `file: null` 은 연결만 없앤다. 코어는 WAV 를 확장자로 가리므로 이름이 `.wav` 여야 `audio/wav` 가 된다.
  - 곡선은 시각 차례로 정리하고 `linear` 인 shape 은 빼고 저장한다(화면과 논리가 같은 지문을 구한다).
  - 보내는 칸은 작업 칸 위에 띄우지 않고 아이콘 줄 아래 흐름에 둔다(띄우면 파형의 눈금을 가린다).
- 확인: 시험 47개(논리 19, 화면 24, 사전 4), `tsc --noEmit` 에서 이 패키지의 오류 없음, `check/core.check.mjs` 7단계(실제 코어, headless Edge, sandbox iframe 의 AudioContext 가 돎, 코어에서 받은 WAV 파일의 값이 화면이 재생한 값과 표본 하나까지 같음), `aic plugin pack`(파일 7개, 87,885 바이트, 묶음 안 VERSION 0.1.0).
- 확인하지 못한 것: 사람이 귀로 들어 본 소리, HTML 페이지의 실제 브라우저 재생, 폭 760 픽셀 아래의 배치, WAV 내려받기(12절의 코어 변경 뒤).

### 13.2 0.1.1 (2026-12-01)

- [WAV 저장] 이 WAV 를 작업의 파일로 단 뒤 호스트의 `downloadFile` 로 효과음 이름의 `.wav` 를 내려받게 한다. 전에는 코어에 없는 출력 형식 `wav` 를 `saveOutput` 으로 부르기로 해 두었다. `capabilities().files.download` 가 없는 옛 호스트에서는 내려받지 않고 전처럼 작업에 두기만 한다. 코어가 거절하면 그 까닭을 알림에 보인다.
- 읽기 전용 보기에서는 [WAV 저장] 버튼을 전처럼 숨긴다(작업의 파일을 올릴 수 없으므로). 보기에서 이미 있는 WAV 를 내려받게 하는 것은 하지 않았다.
- 확인: 시험 47개, `check/core.check.mjs` 7단계(headless Edge 가 실제로 `Explosion.wav` 를 내려받고 그 바이트가 코어의 파일과 같으며 출력 기록이 비어 있음).

### 13.3 HTML 파일의 고정 스크립트와 CSP (2026-12-05, 버전은 아직 정하지 않음)

- rawdev 가 html 출력을 새 마인드맵 html 출력과 같은 방법으로 단단히 하기로 정했다. 전에는 합성 값이 실행되는 스크립트 안(`const SOUNDS = ...`)에 있었다. 이제 합성 값은 JSON 데이터 칸에 있고, 실행되는 것은 빌드할 때 만든 고정 스크립트 하나(`src/page-script.js`, `src/synth.js` 와 새 `src/player.js` 로 만든다)이며 Content-Security-Policy meta 태그가 그 sha256 만 허락한다. 모습과 소리는 같다. 표본은 여전히 같은 값의 `sfxQuantize(sfxRender(...))` 다.
- 논리가 `src/page-script.js` 를 불러오게 되어 esbuild define `__SFX_SYNTH__` 를 없앴다. `build.mjs` 가 묶기 전에 이 파일을 쓰고, 같으면 다시 쓰지 않는다. `src/html.test.ts` 가 원본과 같은지 본다.
- 페이지 맨 위의 출처 주석은 붙은 `-` 둘 사이마다 빈칸을 넣어 `--` 가 남지 않게 한다.
- 확인: `src/html.test.ts`(시험 5개)와 `check/html.check.mjs`(5단계: 코어로 저장해 `file://` 로 연 파일이 headless Edge 에서 "Explosion" 과 이름이 `</script><script>alert(1)</script> "Boom" & <!-- co` 인 효과음을 화면과 같은 표본으로 재생하고, CSP 위반과 콘솔 오류가 없으며 요청은 하나다. 스크립트를 바꾼 사본은 CSP 가 막는다).

### 13.4 HTML 디자인 쪽의 부분 (2026-12-05, 버전은 바꾸지 않음)

- rawdev 가 HTML 디자인의 쪽에 작업의 다른 화면을 넣고 그 화면이 움직이게 하기로 정했다(html-design.md 17절, 코어 032 30절 15번). 이 플러그인에 `renderPart(state, { revision, instance })` 가 생겼다. Play 버튼이 달린 효과음 목록을 SDK 부분 하나로 준다(`src/html.ts` 의 `soundsPart`, 플러그인 id `aic.sfx`, 도구 줄 없음). 효과음이 없으면 `INVALID_STATE` 로 거절한다.
- html 파일도 같은 부분을 SDK 의 `htmlPage` 로 엮어 만들므로 13.3 에서 바뀌었다. 데이터 칸은 `id="sfx-data"` 대신 부분의 `data-aic-data` 칸이고, 고정 스크립트에 SDK 의 `htmlview` 구간도 들어 쪽의 효과음 부분을 모두 켜며(`src/player.js` 의 `sfxPartStart`, 모든 부분이 AudioContext 하나를 쓴다), CSP 에 `img-src data:` 도 있고, 머리 주석은 `>` 도 `&gt;` 로 적는다. SDK 의 쪽이 `color-scheme: light` 를 정하므로 어두운 색 모양은 없어졌고, 목록은 `[data-aic-part="aic.sfx"]` 아래의 밝은 꾸밈을 쓴다.
- 확인: `src/html.test.ts`(같은 목록으로 다시 만들어 견주기, CSP, 바꿔 적기, `renderPart`, 가짜 문서에서 한 쪽의 부분 둘이 AudioContext 하나를 나눠 쓰는 것), 논리 시험(모두 26개), `check/html.check.mjs`(기대하는 CSP 를 고치고 어두운 화면 사진을 뺀 뒤 5단계 통과). headless 브라우저에서 파일이 낸 표본이 화면의 `sfxQuantize(sfxRender(...))` 와 하나까지 같다.
