// 효과음 HTML 부분(renderOutput 의 html 과 renderPart, docs/ko/plugins/sfx.md 8절)의 재생. 이 파일은 타입 없는 보통 JavaScript 다.
// build.mjs 가 synth.js 의 "synth:begin" 과 "synth:end" 사이, SDK 의 html-page.js 의 "htmlview" 표시 사이, 이 파일의 "player:begin" 과
// "player:end" 사이를 이어 붙여 고정 스크립트를 만들고(@aic/plugin-sdk/html-script), 그 글과 sha256 을 src/page-script.js 에 적는다.
// html.test.ts 가 같은 목록으로 다시 만들어 그 파일과 같은지 본다. 고정 스크립트에는 작업의 글(효과음 이름 같은 것)이 들지 않는다.
// 합성 값은 효과음 부분의 데이터 칸(<script type="application/json" data-aic-data>)에서 htmlViewData 로 읽는다.
// 한 쪽에 효과음 부분이 여럿 들 수 있다(코어가 html 디자인의 쪽에 화면을 넣을 때, 032 30절 15번). 부분마다 켜고 소리 장치는 하나를 같이 쓴다.
// 표시 사이의 글은 브라우저에서 synth.js 와 htmlview 의 표시 사이 글과 함께 돈다(sfxQuantize, sfxRender, SFX_RATE, htmlViewData 는 거기에 있다).

// player:begin
/** 쪽의 효과음 부분이 같이 쓰는 소리 장치(AudioContext)와 지금 나는 소리. 어느 부분에서 누르든 앞의 소리를 멈추고 새 소리를 낸다. */
const sfxAudio = { context: null, playing: null };

/**
 * 효과음 부분 하나(root)를 켠다. 고정 스크립트의 htmlViewParts 가 쪽의 효과음 부분마다 부른다. 버튼을 누르면 화면처럼
 * sfxQuantize(sfxRender(...)) 를 Web Audio 로 낸다. 데이터 칸이 없거나 틀리면 아무것도 하지 않는다.
 */
function sfxPartStart(root, win) {
  const sounds = htmlViewData(root);
  if (!Array.isArray(sounds)) return;
  const cache = new Map();
  const play = (i) => {
    const s = sounds[i];
    if (!s) return;
    let data = cache.get(i);
    if (!data) {
      data = sfxQuantize(sfxRender(s, s.layers));
      cache.set(i, data);
    }
    if (!data.length) return;
    if (!sfxAudio.context) sfxAudio.context = new (win.AudioContext || win.webkitAudioContext)();
    const context = sfxAudio.context;
    if (context.state === 'suspended') context.resume();
    if (sfxAudio.playing) {
      try { sfxAudio.playing.stop(); } catch (e) {}
    }
    const buffer = context.createBuffer(1, data.length, SFX_RATE);
    buffer.copyToChannel(data, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    sfxAudio.playing = source;
  };
  root.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => play(Number(b.dataset.i))));
}
// player:end

/** 고정 스크립트의 마지막 문장. 쪽의 효과음 부분을 모두 켠다. build.mjs 와 html.test.ts 가 같이 쓴다. */
const SFX_SCRIPT_START = "htmlViewParts(document, window, 'aic.sfx', sfxPartStart);";

export { SFX_SCRIPT_START, sfxPartStart };
