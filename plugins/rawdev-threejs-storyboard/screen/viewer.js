// HTML 파일(renderOutput 의 html, src/html.ts)의 보기. 파일 하나로 혼자 열리고 인터넷을 쓰지 않는다(docs/ko/history/draft_plugin_3d.md 9절 2번).
// 그리기와 손 조작은 사람의 화면과 같은 코드(stage.js, look.js, hand.js, time.js)다. 고르기, 말하기, 관절 표시, 내보내기는 없다.
// 컷의 목록은 논리가 글을 바꿔 적어 페이지에 이미 넣었고, 여기서 더하는 작업의 글은 글 노드로만 들어간다. html.mjs 가 이 파일을 묶어 고정 스크립트를 만든다.
import { htmlViewData, htmlViewParts } from '@aic/plugin-sdk/html-page';
import { TD } from '../src/draw.js';
import { boxesOf } from './boxes.js';
import { el, icon, iconButton, once, relabel } from './dom.js';
import { watchHands } from './hand.js';
import { fitFrame } from './look.js';
import { canDraw, Stage } from './stage.js';
import { isTextOnly } from './thumb.js';
import { advance, lengthOf, whenOf } from './time.js';
import { decodeLinkedGlb, fromGlbBase64, linkedFiles } from './linked-glb.js';

/** 페이지의 스토리보드 하나(root)를 켠다. 켜지 못하면 멈춘 그림과 목록이 그대로 남는다. */
async function start(root, win) {
  const data = htmlViewData(root);
  const page = root.querySelector('.page');
  const see = root.querySelector('.see');
  const list = [...root.querySelectorAll('[data-cut]')];
  if (!canDraw()) { root.querySelector('.cuts').prepend(el('p', { class: 'note' }, 'This browser has no WebGL 2, so only the picture of the first cut is shown.')); return; }
  const { models, shots } = data.body;
  // 모양마다 점: 페이지에 든 mesh, 또는 코어가 내려받을 때 넣은 모양 파일의 JSON(src/html.ts 의 JSON 자리). 파일은 받은 작업의 것일 수 있어 형식, 부분, 지문이
  // 맞는 것만 쓴다. 넣지 못해 글 그대로 남았거나 맞지 않으면 상자로 그린다
  const meshOf = (m) => { const x = data.meshes[m.id]; return Array.isArray(x) ? x : x && typeof x === 'object' ? TD.fileMesh(x, m, true) : null; };
  const got = new Map(models.map((m) => [m.id, meshOf(m)]));
  const ix = TD.index(data.body, Object.fromEntries(models.map((m) => [m.id, got.get(m.id) ?? boxesOf(m)])));
  ix.rough = new Set(models.filter((m) => !got.get(m.id)).map((m) => m.id));
  ix.linkedGlb = new Map();
  for (const file of linkedFiles(ix.props.values())) {
    try {
      const bytes = fromGlbBase64(data.glb?.[file] ?? '');
      ix.linkedGlb.set(file, { scene: await decodeLinkedGlb(bytes.buffer) });
    } catch {
      root.querySelector('.cuts').prepend(el('p', { class: 'note' }, `The embedded GLB ${file} could not be read. Showing the original prop.`));
    }
  }

  let watch = { shot: shots[0].id };
  let now = 0;
  let playing = false;
  let through = false;  // 다음 컷으로 이어서 볼지
  let free = null;      // 손으로 바꾼 시점. 없으면 컷의 카메라다
  let lost = false;
  let size = { w: 0, h: 0 };
  const canvas = el('canvas');
  const edge = el('div', { class: 'edge' });
  const words = el('div', { class: 'words', hidden: true });
  const stage = new Stage(canvas);

  // --- 그리기 ---
  const shot = () => ix.shots.get(watch.shot);
  const draw = () => {
    if (lost || !size.w) return;
    const world = TD.worldAt(ix, whenOf(watch, now));
    const text = isTextOnly(shot());
    words.hidden = !text;
    const frame = fitFrame(size.w, size.h);
    // 컷의 카메라로 볼 때는 16:9 의 틀 밖을 가린다. 돌려 보는 동안에는 칸 전체를 쓴다
    edge.hidden = free !== null;
    for (const [k, v] of [['left', frame.x], ['top', frame.y], ['width', frame.w], ['height', frame.h]]) edge.style[k] = `${v}px`;
    stage.setWorld(world);
    stage.render(free ?? world.camera, frame, false);
    root.querySelector('.still')?.remove();
  };
  const redraw = once(draw);

  // --- 컷과 시간 ---
  const play = iconButton('play', 'Play', () => setPlaying(!playing));
  const all = el('button', { type: 'button', class: 'all', on: { click: () => { choose(shots[0].id); through = true; setPlaying(true); } } }, 'Play all');
  const clock = el('span', { class: 'clock' });
  const slider = el('input', { type: 'range', min: '0', step: '0.01', value: '0', 'aria-label': 'Time in this cut', on: { input: () => { setPlaying(false); now = Number(slider.value); tick(); redraw(); } } });
  const back = iconButton('camera', 'Back to the camera of this cut', () => { free = null; update(); });
  /** 지금 순간만 고친다. 재생하는 동안 매 장면 부른다. */
  const tick = () => {
    const length = lengthOf(ix, watch);
    clock.textContent = `${now.toFixed(2)} / ${length.toFixed(2)} s`;
    slider.max = String(length);
    slider.value = String(now);
    const label = playing ? 'Pause' : 'Play';
    if (play.title !== label) { relabel(play, label); play.replaceChildren(icon(playing ? 'pause' : 'play')); }
  };
  const update = () => {
    for (const b of list) { const on = b.dataset.cut === watch.shot; if (b.getAttribute('aria-current') !== String(on)) { b.setAttribute('aria-current', String(on)); if (on) b.scrollIntoView({ block: 'nearest' }); } }
    const s = shot();
    words.replaceChildren(el('b', {}, s.name), el('p', {}, s.action));
    back.disabled = free === null;
    tick();
    redraw();
  };
  const choose = (id) => { setPlaying(false); watch = { shot: id }; now = 0; through = false; free = null; update(); };
  let last = 0;
  function setPlaying(on) {
    if (on === playing) return;
    // 끝에서 다시 누르면 처음부터다
    if (on && now >= lengthOf(ix, watch) - 1e-3) now = 0;
    playing = on;
    last = 0;
    tick();
    if (on) win.requestAnimationFrame(step);
  }
  function step(at) {
    if (!playing) return;
    const next = advance(ix, watch, now, last ? Math.min(0.25, (at - last) / 1000) : 0, through);
    last = at;
    const same = next.watch.shot === watch.shot;
    ({ watch, now } = next);
    if (!next.playing) playing = false;
    if (same) tick(); else update();
    draw();
    if (playing) win.requestAnimationFrame(step);
  }

  // --- 손 ---
  const none = () => {};
  watchHands({
    focusScene: none, closeMenu: none, hoverAt: none, clickAt: none, startDrag: none, endDrag: none,
    look: (fn) => {
      if (!words.hidden) return;
      free = fn(free ?? TD.worldAt(ix, whenOf(watch, now)).camera, fitFrame(size.w, size.h));
      back.disabled = false;
      redraw();
    },
  }, canvas);

  // --- 시작 ---
  canvas.addEventListener('webglcontextlost', () => { lost = true; stage.empty(); });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; stage.setData(ix); redraw(); });
  for (const b of list) { b.disabled = false; b.addEventListener('click', () => choose(b.dataset.cut)); }
  see.append(canvas, edge, words);
  page.append(el('div', { class: 'bar' }, play, clock, slider, back, all));
  root.classList.add('aic-live');
  root.ownerDocument.body.classList.add('aic-live');
  stage.setData(ix);
  update();
  new win.ResizeObserver(() => {
    size = { w: see.clientWidth, h: see.clientHeight };
    stage.resize(size.w, size.h, Math.min(2, win.devicePixelRatio || 1));
    draw();
  }).observe(see);
}

htmlViewParts(document, window, 'rawdev.threejs-storyboard', (root, win) => {
  void start(root, win).catch((error) => win.console.error(error));
});
