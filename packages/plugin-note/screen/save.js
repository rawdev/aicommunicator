// 노트를 파일로 저장한다(note-plugin-design 6절). 화면이 파일을 만들어 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에
// 둔다(downloadFile). 화면과 같은 그리기(render.js, marks.js)로 보이지 않는 곳에 노트를 한 번 더 그려서 만든다.
// - HTML: SDK 의 htmlPage 로 혼자 열리는 쪽 하나. 스크립트가 없고(CSP 의 script-src 'none') KaTeX 글꼴과 그림은 data: 주소로 안에 든다.
//   다른 쪽에 iframe 으로 넣어도 노트 너비(800px)에 맞게 보인다.
// - PNG: 같은 마크업을 SVG 의 foreignObject 에 담아 그림(img)으로 읽고 canvas 에 그린다(2026-12-21 headless Edge 에서 확인: 샌드박스 안에서도
//   canvas 가 더럽혀지지 않고 같은 노트는 같은 픽셀이 나온다). 글꼴과 그림이 모두 data: 주소라 바깥을 읽지 않는다.
import { htmlPage } from '@aic/plugin-sdk/html-page';
import { noteHtml } from './render.js';
import { buildCards, boxOf, drawInk, mathParts, numberMarks, paintMarks } from './marks.js';
import { drawStrokes } from './strokes.js';
import { call } from './host.js';
import { byId, el, num, toast } from './dom.js';
import { t } from './lang.js';
import NOTE_CSS from './note.css';

const pause = () => new Promise((r) => { setTimeout(r, 0); });
/** PNG 의 가장 긴 변(px, 배율을 곱한 뒤). 브라우저의 canvas 한도 안이다. */
const PNG_MAX_SIDE = 16000;
const PNG_SCALE = 2;

/** 파일 이름으로 쓸 글. 호스트도 고치지만 보이는 이름을 미리 맞춘다. */
export function fileName(title, ext) {
  const base = String(title || 'Note').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Note';
  return `${base}.${ext}`;
}

/** 저장 파일에 남기지 않는 속성(화면이 고르기와 칠하기에 쓰는 것). */
const SCREEN_ATTRS = ['data-s', 'data-e', 'data-n', 'data-columns', 'data-error', 'data-file', 'data-stroke', 'data-layer'];

/**
 * 보이지 않는 곳에 노트를 그려 마크업과 크기를 낸다. withMarks 면 열린 첨삭을 칠하고 여백에 카드를 둔다(버튼 없이).
 * withDrawings 면 화면에서 보이는 층의 선을 그린다(번호와 누르는 선 없이). 선은 첨삭을 칠한 뒤의 블록 자리에 그린다.
 * app 은 화면의 상태다: { model(), byId(id), pics, pictures(), layers() }.
 */
export async function sheetMarkup(app, withMarks, withDrawings = false) {
  await app.pictures();
  const model = app.model();
  const host = el('div', { class: 'export-host', 'aria-hidden': 'true' });
  const open = withMarks && model.marks.some((m) => m.state === 'open');
  const sheet = el('div', { class: `sheet export${open ? ' with-margin' : ''}` });
  const note = el('article', { class: 'note' });
  const margin = el('aside', { class: 'margin' });
  sheet.append(note, margin);
  host.append(sheet);
  document.body.append(host);
  try {
    note.innerHTML = noteHtml(model, { byId: app.byId, pics: app.pics, files: model.files, mathParts: open ? mathParts(model.marks) : new Map() });
    if (open) {
      const n = numberMarks(model.marks, model.blocks);
      const at = paintMarks(note, model.marks, n);
      drawInk(note, model.marks, at);
      const tops = new Map();
      for (const m of model.marks) {
        if (m.state !== 'open') continue;
        const els = at.get(m.id) ?? [note.querySelector(`[data-block="${CSS.escape(m.block)}"]`)].filter(Boolean);
        const box = els.length ? boxOf(els, note) : null;
        tops.set(m.id, box ? box.y : 0);
      }
      const bottom = buildCards(margin, model.marks, n, tops, app.byId, null);
      sheet.style.minHeight = `${Math.ceil(bottom + 24)}px`;
    } else margin.remove();
    if (withDrawings) drawStrokes(note, model.strokes ?? [], { show: app.layers?.() ?? { ai: true, me: true }, badges: false, hit: false });
    for (const e of sheet.querySelectorAll('*')) for (const a of SCREEN_ATTRS) e.removeAttribute(a);
    const r = sheet.getBoundingClientRect();
    return { sheet, markup: sheet.outerHTML, width: Math.ceil(r.width), height: Math.ceil(r.height), host };
  } catch (err) {
    host.remove();
    throw err;
  }
}

/** 저장 파일의 CSS. 노트의 CSS 에 수식이 있으면 KaTeX 의 CSS(글꼴 포함)를 더한다. */
export function sheetCss(markup) {
  const katex = /class="katex/.test(markup) ? byId('katex-css').textContent.trim() : '';
  return [NOTE_CSS.trim(), katex].filter(Boolean).join('\n');
}

/** 혼자 열리는 HTML 쪽. */
export function pageHtml(title, markup) {
  return htmlPage({
    title,
    meta: 'Made with Note (aic.note), a plugin of AiCommunicator',
    body: [`<main class="note-page">${markup}</main>`],
    css: `${sheetCss(markup)}\nbody { margin: 0; background: #eef0f3; }\n.note-page { padding: 24px 12px; }`,
    csp: { 'font-src': ['data:'] },
  });
}

/** 마크업을 PNG 로. 실패하면 던진다. */
export async function pngBlob(sheet, width, height, css) {
  const scale = Math.min(PNG_SCALE, PNG_MAX_SIDE / Math.max(width, height));
  if (scale < 0.5) throw new Error(t('The note is too long for one picture. Save it as an HTML page.'));
  const wrap = document.createElement('div');
  wrap.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  const style = document.createElement('style');
  style.textContent = `${css}\n.sheet { margin: 0 !important; }`;
  wrap.append(style, sheet.cloneNode(true));
  const xhtml = new XMLSerializer().serializeToString(wrap);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.scale(scale, scale);
  g.drawImage(img, 0, 0);
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  if (!blob) throw new Error(t('Could not make the picture'));
  return blob;
}

/**
 * app 은 화면의 상태와 도구다: { model(), caps(), title(), readOnly(), send(steps, quiet), refresh(), pictures(), pics, byId(id) }.
 */
export function makeSave(app) {
  let busy = false;
  let withMarks = true;
  let withDrawings = true;
  const say = (text) => {
    const s = byId('status');
    s.dataset.busy = text ? `...${text}` : '';
    if (text) s.textContent = text;
  };

  async function run(work, words) {
    if (busy) return;
    busy = true;
    say(words);
    await pause();
    try { await work(); } catch (err) { toast(err.message, true); } finally { busy = false; say(''); }
  }

  /** 만든 파일을 작업에 넣고 결과물로 적은 뒤 작업 폴더에 둔다. */
  async function keep(name, format, blob) {
    const added = await call('addFile', { name, data: blob });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? t('Could not add the file to the work'), true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, format, name } }];
    let wrote = await app.send(steps, true);
    // 만드는 동안 AI 가 노트를 고쳤으면 다시 읽고 한 번 더 적는다
    if (!wrote) { await app.refresh(); wrote = await app.send(steps); }
    if (!wrote) return;
    await download(added.file.id, name);
  }

  async function download(file, name) {
    const r = await call('downloadFile', { file, fileName: name });
    if (r?.ok) toast(r.savedTo === 'folder' ? t('Saved {name} to the work folder: {path}', { name: r.fileName ?? name, path: r.path ?? r.fileName ?? name }) : t('Downloaded {name}', { name: r.fileName ?? name }));
    else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? t('Could not save the file'), true);
  }

  const saveHtml = () => run(async () => {
    const s = await sheetMarkup(app, withMarks, withDrawings);
    s.host.remove();
    const html = pageHtml(app.title(), s.markup);
    await keep(fileName(app.title(), 'html'), 'html', new Blob([html], { type: 'text/html' }));
  }, t('Making the HTML page'));

  const savePng = () => run(async () => {
    const s = await sheetMarkup(app, withMarks, withDrawings);
    let blob;
    try { blob = await pngBlob(s.sheet, s.width, s.height, sheetCss(s.markup)); } finally { s.host.remove(); }
    await keep(fileName(app.title(), 'png'), 'png', blob);
  }, t('Making the picture'));

  const again = (o) => run(() => download(o.file, o.name), t('Saving the file'));

  /** 저장 메뉴의 줄들. close 는 메뉴를 닫는다. */
  const rows = (close) => {
    const files = app.caps().files ?? {};
    const can = files.addFile === true && files.download === true;
    const off = !can ? t('This version of AIC cannot save files made by a screen. Update AIC') : app.readOnly() ? t('Files can be saved while this screen is open for your work') : busy ? t('Wait until the file being made is done') : '';
    const go = (fn) => () => { close(); void fn(); };
    const outputs = app.model().outputs ?? [];
    const hasMarks = app.model().marks.some((m) => m.state === 'open');
    const box = el('input', { type: 'checkbox', id: 'withMarks', on: { change: (ev) => { withMarks = ev.target.checked; } } });
    box.checked = withMarks;
    const shown = app.layers?.() ?? { ai: true, me: true };
    const hasDrawings = (app.model().strokes ?? []).some((x) => !x.lost && shown[x.layer] !== false);
    const draw = el('input', { type: 'checkbox', id: 'withDrawings', on: { change: (ev) => { withDrawings = ev.target.checked; } } });
    draw.checked = withDrawings;
    return [
      el('button', { type: 'button', role: 'menuitem', 'data-save': 'html', disabled: Boolean(off), on: { click: go(saveHtml) } }, t('HTML page (.html), opens on its own')),
      el('button', { type: 'button', role: 'menuitem', 'data-save': 'png', disabled: Boolean(off), on: { click: go(savePng) } }, t('PNG picture (.png)')),
      hasMarks && el('label', { class: 'm-check' }, box, t('Include corrections')),
      hasDrawings && el('label', { class: 'm-check', title: t('The drawings of the layers shown on the screen') }, draw, t('Include drawings')),
      off && el('p', { class: 'm-note' }, off),
      outputs.length > 0 && files.download === true && el('p', { class: 'm-head' }, t('Saved before ({n})', { n: num(outputs.length) })),
      ...(files.download === true ? outputs.slice(-8).reverse().map((o) => el('button', { type: 'button', role: 'menuitem', title: t('Save {name} to the work folder again', { name: o.name }), on: { click: go(() => again(o)) } }, o.name)) : []),
    ].filter(Boolean);
  };
  return { rows, saveHtml, savePng };
}
