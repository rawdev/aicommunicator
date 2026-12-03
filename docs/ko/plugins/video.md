# 동영상 플러그인 설계 (aic.video)

mp4 동영상을 사람과 AI 가 함께 편집하는 화면이다. 사람은 보고, 가리키고, 말한다. 편집은 AI 가 한다. 원본 파일은 고치지 않고, 편집은 JSON 기록으로 쌓는다. 장면을 합성하는 계산은 `src/compose.js` 하나이고, 논리(AI 가 읽는 글과 그림), 화면의 미리 보기, 완성 mp4 가 같은 계산을 쓴다.

## 1. rawdev 가 정한 것 (2026-12-03)

- mp4 를 보고 편집하는 플러그인을 새로 만든다. id 는 `aic.video`, 화면 이름은 "Video", 폴더는 `packages/plugin-video` 다(추천대로).
- 사람이 직접 편집하는 기능은 줄이고, 사람이 가리키고 AI 가 편집하는 기능을 늘린다("사람이 직접 편집하는 기능은 최소화하고 사람이 지정하고 ai가 편집하는 기능을 최대화 해줘").
- 가리키기와 편집을 모두 할 수 있는 만큼 자세하게 한다("가능하면 자세히 사람이 지적할 수 있어야 하고 가능하면 자세히 ai가 편집할 수 있어야 해"). 그래서 편집 범위에 여러 줄 겹치기, 키프레임, 효과, 장면 전환, 글자, 소리 줄을 넣고, 미리 보기는 캔버스에 직접 합성한다.
- 두 단계로 만든다. 1단계는 편집과 가리키기, 캔버스 미리 보기, AI 를 위한 정지 장면이다. 2단계는 완성 mp4 만들기다(추천대로).
- 완성 mp4 는 화면이 WebCodecs 로 만드는 방법과 AI 가 ffmpeg 로 만들어 넣는 방법을 함께 둔다(추천대로).
- AI 를 위한 정지 장면은 화면이 저절로 떠서 작업의 파일로 올린다(추천대로).
- 화면이 만든 완성 mp4 는 첫 버전에서 `addFile` 로 올리므로 작업 폴더의 `aic-files/` 에 들어간다. `aic-outputs/` 에 넣으려면 `saveOutput` 이 화면이 만든 파일을 받는 코어 변경이 필요하고, 그것은 나중에 요청한다(추천대로, 12절).

## 2. 무엇을 보여 주고 무엇을 공유하나

플러그인은 보여 주기와 고른 것 공유만 한다. 편집 내용은 AI 가 만든다. 사람의 버튼은 원본 넣기, 재생, 가리키기, 보내기, 표시 남기기, 완성 파일 만들기와 내려받기뿐이다. 클립을 끌어 자르거나 글자를 치는 도구는 두지 않는다.

AI 는 영상을 보지 못한다. 그래서 AI 에게는 네 가지로 보인다.

1. 글: 완성 설정, 줄과 클립(원본의 몇 초부터 몇 초가 완성 영상의 몇 초에 오는지), 키프레임, 효과, 장면 전환, 글자, 소리, 표시. 시각은 초와 시간 표기(`00:01:02.15`, 마지막은 장면 번호)를 함께 적는다.
2. 정지 장면: 화면이 원본에서 떠서 올린 작은 JPEG(7절). `read_content` 로 본다.
3. 그림: `read_image` 가 받는 SVG. 시간 순서로 장면을 늘어놓은 이야기판과 한 순간의 합성 그림(6절).
4. 사람이 가리킨 곳: 선택 설명과 그때 뜬 장면 그림(8절).

## 3. 장면을 합성하는 계산 (src/compose.js)

`compose:begin` 과 `compose:end` 사이를 `build.mjs` 가 `ui/index.html` 의 같은 표시 사이에 넣는다(효과음의 synth.js, PNG 의 draw.js 와 같은 방법). 시험이 둘이 같은지 본다.

- `composeAt(project, t)`: 완성 영상의 시각 `t` 에 보이는 것의 목록이다. 아래 줄부터 위 줄 차례로, 클립마다 원본, 원본의 시각, 위치와 크기와 회전과 투명도와 잘라 내기, 효과, 장면 전환의 섞는 정도를 낸다. 글자 클립은 글과 모양을 낸다. 화면도 이 목록대로 그린다.
- `audioAt(project, t)`: 그 시각에 들리는 클립마다 원본의 시각과 소리 크기다. 미리 보기의 소리와 완성 파일의 소리가 이것을 쓴다.
- `drawFrame(ctx, list, images)`: 목록을 캔버스 2D 에 그린다. 논리는 부르지 않는다(논리에는 캔버스가 없다). 미리 보기와 2단계의 mp4 만들기가 같은 함수를 쓴다.
- `timelineLength`, `sourceTimeAt`, 키프레임 값 구하기, 시간 표기 같은 도우미도 이 파일에 둔다.
- 시각, `Math.random`, 전역 상태를 쓰지 않는다.
- 시각은 초(숫자, 1ms 로 반올림)로 적는다. 그리는 시각은 완성 영상의 장면 `k` 에 대해 `k / fps` 다. 원본의 장면을 고를 때는 원본의 장면 한가운데를 찾는다(원본 fps 를 알 때).

## 4. 기록

### 4.1 완성 설정 (record `project`, 하나)

`initialize` 가 만든다. `width`, `height`(16~3840, 짝수), `fps`(1~60), `background`(색), `name`.

### 4.2 원본 (record `source`)

| 칸 | 뜻 |
| --- | --- |
| `file` | 작업의 파일 id |
| `name` | 이름 |
| `kind` | `video`, `image`, `audio` |
| `meta` | 화면이 알아낸 것. `null` 이나 `{ duration, width, height, fps, hasAudio }`. 논리는 mp4 안을 읽지 못하므로 화면이 처음 열 때 채운다(`source.probe`) |
| `order` | 목록 차례 |

### 4.3 줄 (record `track`)

`kind`(`video`, `text`, `audio`), `name`, `order`(위 줄이 아래 줄 위에 그려진다), `hidden`, `muted`, `volume`.

### 4.4 클립 (record `clip`)

| 칸 | 뜻 |
| --- | --- |
| `track` | 줄 |
| `source` | 원본(글자 클립은 `null`) |
| `start` | 완성 영상에서 시작하는 시각 |
| `in`, `out` | 원본의 몇 초부터 몇 초까지(그림과 글자는 `in` 이 0 이고 `out` 이 길이) |
| `speed` | 0.1~10. 길이는 `(out - in) / speed` |
| `reverse` | 거꾸로 재생 |
| `freeze` | `null` 이나 원본의 시각. 그 장면에 멈춘 채 길이만큼 있다 |
| `transform` | 기본 `x`, `y`(완성 화면의 픽셀, 클립 가운데), `scale`, `rotate`(도), `opacity`, `crop`(`{ left, top, right, bottom }`, 원본 픽셀), `fit`(`contain`, `cover`, `none`) |
| `volume`, `muted` | 클립의 소리 |
| `fadeIn`, `fadeOut` | 화면과 소리가 서서히 나타나고 사라지는 초 |
| `text` | 글자 클립만. 글, 글꼴, 크기, 굵기, 기울임, 색, 테두리, 그림자, 배경 띠, 줄 맞춤, 너비 |

### 4.5 키프레임 (record `key`)

`target`(클립이나 효과), `prop`, `t`(클립 안의 초), `value`, `ease`. `prop` 은 `x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `volume`, 그리고 효과의 `amount` 와 `region` 이다. `ease` 는 애니메이션 플러그인과 같은 다섯 가지(`linear`, `ease-in`, `ease-out`, `ease-in-out`, `hold`)다. 값을 구하는 규칙도 애니메이션 플러그인과 같다.

### 4.6 효과 (record `effect`)

`clip`, `kind`(`brightness`, `contrast`, `saturation`, `blur`, `mosaic`, `grayscale`), `amount`, `region`(`null` 이면 클립 전체, 아니면 `{ shape: "rect" | "ellipse", x, y, w, h }` 완성 화면의 픽셀), `order`.

### 4.7 장면 전환 (record `transition`)

같은 줄의 맞닿은 두 클립 사이에 둔다. `before`, `after`, `kind`(`crossfade`, `fade-black`, `fade-white`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe-left`, `wipe-right`), `length`. 이음매를 가운데로 두 클립이 반씩 겹친다. 원본에 남은 장면이 모자라면 끝 장면을 멈춰 채우고 글에 그렇다고 적는다.

### 4.8 표시 (record `mark`)

`name`, `from`, `to`(`null` 이면 한 순간), `note`. 사람과 AI 가 모두 남긴다.

### 4.9 정지 장면 (record `frame`)

`file`(JPEG), `source` 와 `at`(원본의 시각) 또는 `timeline` 과 `at`(완성 영상의 시각, 그때의 편집 지문 `digest`), `why`(`auto`, `want`, `selection`), `region`(가리킨 영역을 그려 넣었으면 그 모양).

### 4.10 장면 요청 (record `want`)

AI 가 "이 시각의 장면을 보고 싶다" 고 남긴다. `source` 와 `at` 또는 `timeline` 과 `at`. 화면이 열려 있으면 장면을 떠서 `frame` 을 만들고 요청을 지운다.

### 4.11 완성 파일 (record `render`, 2단계)

`file`, `digest`(만들 때의 편집 지문), `by`(`screen` 이나 `ai`), `width`, `height`, `fps`, `duration`.

## 5. 조작

이름과 입력의 세부는 구현에서 정하고 13절에 적는다. 사람의 화면이 보내는 것은 `source.add`, `source.probe`, `frame.add`, `want.fill`, `mark.*`, `render.set` 뿐이다. 나머지는 AI 가 보낸다(막지는 않는다).

- `project.set`
- `source.add`, `source.probe`, `source.rename`, `source.remove`
- `track.add`, `track.update`, `track.move`, `track.remove`
- `clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`. 옮기거나 지울 때 뒤를 당기는 `ripple` 을 받는다.
- `text.add`(글자 클립), `captions.add`(자막 여러 줄을 한 번에)
- `key.set`(한 순간의 여러 속성을 한 번에, 애니메이션 플러그인과 같게), `key.update`, `key.remove`
- `effect.add`, `effect.update`, `effect.remove`
- `transition.set`, `transition.remove`
- `mark.add`, `mark.update`, `mark.remove`
- `want.add`, `want.remove`, `frame.add`, `frame.remove`
- `render.set`, `render.clear`(2단계)

## 6. AI 가 읽는 것

- `project` 글: 2절의 넷 가운데 첫째인 글이다. 클립마다 지금 원본의 장면이 있는지, 완성 파일이 지금 편집과 같은지를 적는다.
- `read_content`: 글과 정지 장면 그림. 보기 조건(view)은 `{ at }`, `{ from, to }`, `{ clip }`, `{ source }`, `{ frame }` 이다. 한 번에 그림 8장 한도를 넘으면 범위를 좁히라고 적는다.
- `read_image`: 기본은 이야기판(줄마다 클립 띠, 클립마다 대표 장면, 글자, 표시). `{ at }` 이면 그 순간을 원본의 가장 가까운 정지 장면으로 합성한 그림과, 쓴 장면이 원했던 시각에서 얼마나 떨어졌는지를 적는다.
- AI 지침(`aiGuide`)에 쓰는 순서를 적는다. 사람이 가리킨 곳을 읽고, 필요한 장면을 `want.add` 로 청하고, 편집하고, 정지 장면으로 결과를 확인한다.

## 7. 정지 장면

- 편집할 수 있는 사람 화면만 뜬다. 원본의 장면은 편집이 바뀌어도 그대로라서 원본의 시각으로 적어 다시 쓴다.
- 저절로 뜨는 것: 클립마다 `in`, 가운데, `out` 의 원본 장면, 원본마다 10초 간격의 장면. 긴 변 320 픽셀, JPEG 품질 0.7.
- 한 작업의 정지 장면은 400장까지다. 넘으면 저절로 뜨는 것을 멈추고 글에 적는다.
- 요청(`want`)과 선택(8절)의 장면은 긴 변 640 픽셀이고, 완성 영상의 장면이면 합성한 그림이다.

## 8. 가리키기 (aic.video/selection-1)

- 시각: 장면 하나 단위. 앞뒤 한 장면씩 넘기는 키(쉼표, 마침표, 화살표).
- 구간: 시간 막대에서 끌어 고르고 장면 단위로 맞춘다.
- 영역: 멈춘 장면 위의 네모, 점, 손으로 그은 선. 구간을 고른 채 그리면 그 구간 동안의 영역이다. 두 시각에 그리면 움직임으로 보낸다.
- 소리 구간: 소리 파형에서 고른다.
- 기록: 클립, 줄, 글자, 효과, 키프레임, 전환, 표시. Ctrl 로 여럿.
- 보낼 것: 완성 영상의 시각과 구간, 그 아래 클립마다 원본의 시각, 영역(완성 화면의 픽셀과, 그 아래 클립의 원본 픽셀), 재생 중이었는지, 고른 기록. 보낼 때 그 순간(구간이면 처음, 가운데, 끝)의 합성 장면에 영역을 그려 `frame` 으로 올리고 선택에 넣는다.
- 고르면 바로 작업 영역 위쪽에 말 칸과 [Send] 가 나온다. 고르기만 한 것은 `setPick` 으로 알린다.

## 9. 화면

- 위쪽은 큰 미리 보기 캔버스, 아래쪽은 시간 막대(줄마다 클립 띠, 소리 파형, 표시, 재생 위치)다. 원본 목록, 선택한 기록의 값, 정지 장면은 아이콘으로 여는 접힌 칸에 둔다.
- 미리 보기는 원본마다 숨은 `<video>` 를 두고 `composeAt` 의 목록대로 캔버스에 그린다. 재생 중에는 시계에 맞춰 각 `<video>` 를 맞추고, 멈춤과 장면 넘기기에서는 필요한 장면으로 옮긴 뒤 그린다. 소리는 WebAudio 로 `audioAt` 의 크기를 따른다.
- 원본은 `readFile({ file, original: true })` 의 `blob` 을 `URL.createObjectURL` 로 건다. 파일이 없거나 바뀌었으면 그 클립 자리에 알림을 그리고 다음 `change` 에서 다시 읽는다.
- AI 가 바꾼 클립과 기록은 점선 테두리로 보인다. 화면 글은 영어이고 `capabilities().language` 가 `ko` 면 한국어로 보인다.

## 10. 완성 mp4 (2단계)

- 화면: mp4 를 읽고 쓰는 라이브러리를 `build.mjs` 가 화면 파일에 넣는다. 원본을 WebCodecs 로 풀고, `drawFrame` 으로 장면마다 그리고, H.264 영상과 AAC 소리로 다시 묶는다. 다 만든 Blob 을 `addFile` 로 올리고 `render.set`. 사람은 `downloadFile` 로 받는다.
- AI: 편집 글을 읽고 ffmpeg 로 만든 파일을 작업 폴더에 두고 `add_file` 로 넣은 뒤 `render.set { by: "ai" }`.
- 한도: 결과 1GB(파일 한도), Chrome 과 Edge 에서 시험.

## 11. 첫 버전에 넣지 않는 것

색 보정 곡선, 크로마키, 모양을 따라 움직이는 영역 추적, 음성 인식 자막, 소리 효과(메아리, 높이 바꾸기), 화면 녹화. AI 가 자막을 쓰려면 사람이 대본을 주거나 AI 가 따로 받아 적어야 한다.

## 12. 코어에 요청할 것

- 화면이 만든 결과 파일(mp4)을 `aic-outputs/` 에 쓰도록 `saveOutput` 이 Blob 을 받는 것. 첫 버전은 `aic-files/` 에 둔다.
- (1단계 구현에서 더함) 화면이 저절로 보내는 조작을 사람의 되돌리기 차례와 합치기에서 빼는 표시. 지금은 정지 장면을 올리는 `frame.add` 와 `want.fill` 이 사람의 조작이라, 사람이 Ctrl+Z 를 누르면 방금 뜬 정지 장면이 먼저 되돌려지고, 그 조작이 AI 의 아직 확인하지 않은 변경을 함께 받아들인다. 화면은 AI 가 바꾼 것의 점선을 화면 안에 따로 기억해 두는 것으로 버티고 있다(13절 12번).

## 13. 구현 기록

1단계(편집과 가리키기, 캔버스 미리 보기, AI 를 위한 정지 장면)를 2026-12-03 에 구현했다. 10절의 완성 mp4 와 `render.*` 조작은 넣지 않았다.

1. **조작 33개.** `project.set`, `source.add`, `source.probe`, `source.rename`, `source.remove`, `track.add`, `track.update`, `track.move`, `track.remove`, `clip.add`, `clip.update`, `clip.move`, `clip.split`, `clip.trim`, `clip.remove`, `text.add`, `captions.add`, `key.set`, `key.update`, `key.remove`, `effect.add`, `effect.update`, `effect.remove`, `transition.set`, `transition.remove`, `mark.add`, `mark.update`, `mark.remove`, `want.add`, `want.remove`, `want.fill`, `frame.add`, `frame.remove` 이다. 모든 조작은 모르는 칸을 받는 칸의 목록과 함께 거절하고, 값이 틀리면 받는 범위를 적어 거절한다.
2. **입력의 모양.** 클립의 놓임(`x`, `y`, `scale`, `rotate`, `opacity`, `crop`, `fit`)은 입력의 맨 위 칸으로 받고 record 에서는 `transform` 에 둔다. `x`, `y` 가 `null` 이면 완성 화면의 가운데이고, 완성 크기를 바꿔도 가운데에 남는다. 길이는 `out`(원본의 시각) 대신 `length`(완성 영상의 초)로도 받고 `out = in + length x speed` 로 바꾼다. 그림과 글자 클립은 `in` 이 늘 0 이다. `clip.add` 와 `text.add` 에 줄이 없으면 맞는 첫 줄을 쓰고 없으면 만든다. 시작이 없으면 그 줄의 끝에 붙인다. `key.set` 은 클립 안의 초(`at`) 대신 완성 영상의 초(`time`)도 받는다. 원본은 사람의 화면이 넣을 때 `meta` 를 함께 보낼 수 있고, 그림 원본의 크기는 논리가 파일의 사실에서 채운다. `want` 를 채우는 조작은 `want.fill` 이고, 정지 장면을 만들고 요청을 지운다.
3. **ripple.** `true`(또는 `"track"`)는 그 줄만, `"all"` 은 모든 줄과 표시를 옮긴다. 다른 줄에서 걸쳐 있는 클립은 옮기지 않으므로 겹치게 되면 검사가 요청 전체를 거절한다. `clip.move` 에는 남긴 틈을 닫는 `close` 를 더했다(그때 `start` 는 틈을 닫은 뒤의 시각이다). 넣는 자리가 다른 클립의 한가운데이면 먼저 `clip.split` 하라고 거절한다.
4. **시각과 장면 번호.** 시각은 1ms 로 반올림해 적으므로 장면 k 의 시작은 `vcR3(k / fps)` 이다(30 fps 의 장면 31 은 1.033초). `vcFrameOf` 는 그 반올림한 시작부터 그 장면으로 본다. 처음에는 1.033초를 장면 30 으로 보아 실제 브라우저에서 장면 넘기기가 멈췄고, 이 규칙으로 고쳤다. 원본의 장면은 한가운데 시각을 고른다.
5. **합성 계산의 모양.** `composeAt` 은 목록만이 아니라 `{ t, frame, width, height, background, items }` 를 낸다(바탕색과 크기가 그리기에 필요해서). `drawFrame(ctx, scene, images, tools)` 의 넷째 인자 `tools` 는 고를 수 있고, `scale`(흐림의 반지름을 캔버스 픽셀로), `canvas(w, h)`(모자이크를 위한 작은 캔버스), `label(item)`(원본이 없을 때의 알림 글)이다. `vcPrepare` 가 줄마다 클립과 장면 전환의 색인을 만들고 화면은 같은 작업이면 다시 쓴다. 숨긴 줄은 그리지 않고 소리는 낸다.
6. **장면 전환.** 반 길이는 두 클립의 길이를 넘지 않게 줄인다. 원본 밖을 쓰는 장면은 끝 장면에 멈추고(`held`) 글과 화면의 알림에 적는다. 길이를 모르는 원본은 `in` 과 `out` 밖을 멈춘 것으로 본다. 맞닿지 않게 된 장면 전환은 지우지 않고 글에 "NOT USED" 와 까닭을 적는다. 클립을 다른 줄로 옮기면 그 장면 전환은 지우고, `clip.split` 은 뒤쪽 장면 전환을 새 클립으로 옮긴다. `fade-black` 과 `fade-white` 는 클립이 놓인 상자만 물들이므로 화면을 꽉 채운 클립이면 화면 전체가 어두워진다. 글자 클립은 물들이지 않고 그만큼 옅어진다. 소리는 모든 종류에서 앞이 줄고 뒤가 커진다.
7. **키프레임을 나눌 때.** `clip.split` 과 `clip.trim` 은 남는 부분의 값을 정하는 키프레임과 그 바로 앞과 뒤의 키프레임 하나씩을 남긴다. 그래서 ease 가 있는 구간을 잘라도 움직임이 하나도 바뀌지 않는다. 처음에는 경계에 linear 키프레임을 더했는데, 시험이 ease-in 구간을 자르면 크기가 바뀌는 것을 잡아 고쳤다. 그 대신 키프레임이 클립 앞이나 뒤의 시각을 가질 수 있다.
8. **효과의 세기.** 종류마다 범위가 다르다: `brightness`, `contrast`, `saturation` 은 -1 에서 1(0 은 그대로), `blur` 는 완성 화면의 픽셀로 0 에서 200, `mosaic` 은 칸의 크기 2 에서 200, `grayscale` 은 0 에서 1. 효과의 `amount` 키프레임도 그 범위로 본다. SVG 그림에서 모자이크는 빗금으로 대신 그리고 그렇다고 적는다.
9. **한 순간의 지문.** 편집 전체가 아니라 그 순간의 장면으로 구한다(`vcSceneDigest`). 그 순간과 상관없는 편집은 완성 영상의 정지 장면을 낡게 하지 않는다.
10. **정지 장면.** 저절로 뜨는 것은 340장에서 멈추고, 나머지 60장은 요청과 선택이 쓴다(합해 400장). 한 번에 8장까지 떠서 한 요청으로 올린다. 같은 원본 장면은 논리도 거절한다. 사람의 화면이 올린 정지 장면은 사람의 변경이라, AI 는 빈 조작으로 합친 뒤에야 `read_content` 에서 찾는다. aiGuide 와 찾지 못했을 때의 거절 글에 그렇게 적었다.
11. **원본 알아보기.** 화면이 원본을 처음 열 때 길이와 크기는 `<video>` 에서, fps 는 소리를 끈 채 잠깐 재생하며 `requestVideoFrameCallback` 의 장면 사이 시간의 가운데 값으로, 소리는 `captureStream` 의 소리 트랙(없으면 `webkitAudioDecodedByteCount`)으로 알아낸다. 흔한 fps(23.976, 25, 29.97, 30 같은 것)와 0.5% 안이면 그 값으로 맞춘다. 처음에 1% 안의 첫 값을 고르게 했다가 30 fps 를 29.97 로 적는 것을 실제 브라우저에서 보고 고쳤다.
12. **AI 가 바꾼 것의 점선.** 읽기 응답의 `othersPending` 에 나온 record 를 화면이 기억해 두고, 사람이 그것을 누를 때 지운다. 화면이 정지 장면을 올리면 AI 의 변경이 함께 받아들여져 `othersPending` 이 비기 때문이다(12절의 요청).
13. **소리 파형.** 시간 막대 아래의 "소리" 줄 하나에 들리는 것을 모두 더해 그린다. 200MB 가 넘는 원본은 통째로 풀어야 해서 그리지 않는다. 소리 구간은 이 줄을 끌어 고른다.
14. **가리키기.** 영역은 `{ at, shape }` 이고 모양은 `rect`, `point`, `path` 다(완성 화면의 픽셀). 구간을 고른 채 그리면 그 구간 동안의 영역이고, 서로 다른 시각에 둘 이상 그리면 움직임이다. 구간을 고르면 재생 위치가 구간의 처음으로 간다. 미리 보기에서 도구 없이 누르면 그 아래 맨 위 클립을 고른다. 보내기의 정지 장면은 `frame.add`(why `selection`, 영역을 그려 넣은 모양)로 올리고 그 id 를 선택의 `frames` 에 넣는다.
15. **보기 조건.** `{ at }`, `{ from, to }`, `{ clip }`, `{ source }`, `{ frame }` 다섯이고, 둘을 섞으면 거절한다. `read_image` 의 기본은 이야기판이고, `{ clip }` 과 `{ source }` 는 정지 장면 모음, `{ frame }` 은 그 장면 하나다. 출력은 svg 만 낸다.
16. **한도.** 원본 200, 줄 32, 클립 2000, 키프레임 10000, 효과 2000, 장면 전환 2000, 표시 500, 정지 장면 400(저절로 340), 장면 요청 100, `captions.add` 한 번에 500줄, 한 조작이 지우거나 옮기는 클립 500, 이름 80자, 글자 클립의 글 2000자, 메모 500자, 완성 영상 6시간, 원본 24시간. 클립 2000개와 키프레임 6000개에서 격리 실행기의 `project` 가 0.4초 안팎, `readContent`(구간)와 `describeSelection` 이 0.2초 안팎이었다(`logic.test.ts`).
17. **처음 상태.** `initialize` 는 완성 설정(1280x720, 30 fps, 검은 바탕)과 영상 줄 "Video 1" 을 만든다.
18. **확인하지 못한 것.** 1GB 같은 큰 원본의 메모리와 끊김, 클립이 많을 때의 재생 매끄러움, 같은 원본을 동시에 쓰는 장면 전환의 재생(원본마다 `<video>` 를 여럿 둔다), 실제로 들리는 소리의 크기, Chrome 과 Edge 밖의 브라우저, 사람이 보는 화면의 모양(어두운 화면 포함)은 실제로 보지 않았다.
