// 효과음 HTML 파일(renderOutput 의 html, docs/ko/plugins/sfx.md 8절)의 재생. 이 파일은 타입 없는 보통 JavaScript 다.
// build.mjs 가 synth.js 의 "synth:begin" 과 "synth:end" 사이와 이 파일의 "player:begin" 과 "player:end" 사이를 이어 붙여 HTML 파일에 넣을
// 고정 스크립트(sfxPageScript)를 만들고, 그 글과 sha256 을 src/page-script.js 에 적는다. html.test.ts 가 그 파일이 두 원본과 같은지 본다.
// 고정 스크립트에는 작업의 글(효과음 이름 같은 것)이 들지 않는다. 합성 값은 HTML 의 <script type="application/json" id="sfx-data"> 에서 읽는다.
// 표시 사이의 글은 브라우저에서 synth.js 의 표시 사이 글과 함께 돈다(sfxQuantize, sfxRender, SFX_RATE 는 거기에 있다).

// player:begin
/** HTML 파일의 재생 버튼을 켠다. 버튼을 누르면 화면처럼 sfxQuantize(sfxRender(...)) 를 Web Audio 로 낸다. 브라우저에서는 고정 스크립트가 부른다. */
function sfxPlayerStart(doc, win) {
  const sounds = JSON.parse(doc.getElementById('sfx-data').textContent);
  let context = null;
  let playing = null;
  const cache = new Map();
  const play = (i) => {
    const s = sounds[i];
    let data = cache.get(i);
    if (!data) {
      data = sfxQuantize(sfxRender(s, s.layers));
      cache.set(i, data);
    }
    if (!data.length) return;
    if (!context) context = new (win.AudioContext || win.webkitAudioContext)();
    if (context.state === 'suspended') context.resume();
    if (playing) {
      try { playing.stop(); } catch (e) {}
    }
    const buffer = context.createBuffer(1, data.length, SFX_RATE);
    buffer.copyToChannel(data, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    playing = source;
  };
  doc.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => play(Number(b.dataset.i))));
}
// player:end

/** synth.js 와 이 파일의 표시 사이 글로 HTML 파일의 고정 스크립트를 만든다. build.mjs 가 부르고 html.test.ts 가 같은지 본다. */
function sfxPageScript(synthRegion, playerRegion) {
  return `\n(function () {\n'use strict';\n${synthRegion}${playerRegion}sfxPlayerStart(document, window);\n})();\n`;
}

export { sfxPageScript };
