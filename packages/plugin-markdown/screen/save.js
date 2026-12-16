// .md 파일 열기와 저장하기(draft_plugin_markdown.md 7절). 사람이 고른 .md 파일은 호스트가 올리고(pickFile) 화면이 그 글을 읽어 doc.set 으로 넣는다.
// 저장은 화면이 파일을 만들어 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에 둔다(downloadFile). HTML 은 Mermaid 와 KaTeX 가
// 브라우저에서만 돌아서 화면이 만든다. 그린 문서와 그림의 SVG, 수식의 글과 CSS 를 담고 스크립트는 넣지 않는다. 바깥 주소는 불러오지 않는다.
import { MD_FILE_ID, MD_MAX_BYTES, mdUtf8Bytes } from '../src/md.js';
import { renderHtml } from './render.js';
import { fillDiagram, renderMermaid } from './diagram.js';
import { call } from './host.js';
import { byId, el, esc, many, toast } from './dom.js';
import DOC_CSS from './doc.css';

const pause = () => new Promise((r) => { setTimeout(r, 0); });

/** 파일 이름으로 쓸 글. 호스트도 고치지만 보이는 이름을 미리 맞춘다. */
export function fileName(title, ext) {
  const base = String(title || 'Document').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Document';
  return `${base}.${ext}`;
}

function decodeBytes(bytes, mediaType) {
  const m = /charset=([^;\s]+)/i.exec(mediaType ?? '');
  try {
    return new TextDecoder(m ? m[1] : 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}
function bytesOfDataUrl(url) {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
  r.readAsDataURL(blob);
});

/** 작업 파일의 글 전체. 원본을 받고, 받지 못하면 호스트가 주는 앞 20,000자가 전체일 때만 쓴다. */
async function readWholeText(file) {
  const r = await call('readFile', { file: file.id, original: true });
  if (r?.ok && r.blob) return decodeBytes(new Uint8Array(await r.blob.arrayBuffer()), r.mediaType);
  if (r?.ok && typeof r.dataUrl === 'string') return decodeBytes(bytesOfDataUrl(r.dataUrl), r.mediaType);
  const t = await call('readFile', { file: file.id });
  if (t?.ok && typeof t.text === 'string' && t.text.length < 20000) return t.text;
  throw new Error(r?.summary ?? 'AIC did not give the text of the file');
}

/**
 * app 은 화면의 상태와 도구다: { model, md, doc(), caps, readOnly(), send(steps), refresh(), confirm(text, go) }.
 */
export function makeSave(app) {
  let busy = false;
  const say = (text) => { byId('status').textContent = text; };

  async function run(work, words) {
    if (busy) return;
    busy = true;
    say(words);
    await pause();
    try { await work(); } catch (err) { toast(err.message, true); } finally { busy = false; say(''); app.drawStatus(); }
  }

  /** .md 파일을 열어 문서를 바꾼다. 문서가 비어 있지 않으면 화면 안에서 먼저 묻는다. */
  const open = () => run(async () => {
    const picked = await call('pickFile', { accept: ['text'] });
    if (!picked?.ok) {
      if (!picked?.cancelled) toast(picked?.summary ?? picked?.error ?? 'Could not open the file', true);
      return;
    }
    const f = picked.file;
    if (f.kind !== 'text') { toast(`${f.fileName} is not a text file. Open a Markdown (.md) file`, true); return; }
    let text = await readWholeText(f);
    text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    if (mdUtf8Bytes(text) > MD_MAX_BYTES) { toast(`${f.fileName} is larger than 1 MB, the limit of a document`, true); return; }
    const title = f.fileName.replace(/\.(md|markdown|mdown|mkd|txt)$/i, '');
    const go = async () => {
      const res = await app.send([{ op: 'doc.set', input: { text, title } }]);
      if (res) toast(`Opened ${f.fileName}`);
    };
    if (app.doc().text.trim() === '') await go();
    else app.confirm(`Replace the document with ${f.fileName}? The document now on the screen can be brought back with undo.`, 'Replace', go);
  }, 'Opening the file');

  /** 만든 파일을 작업에 넣고 결과물로 적은 뒤 작업 폴더에 둔다. */
  async function keep(name, format, blob) {
    const added = await call('addFile', { name, data: blob });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, format, name } }];
    let wrote = await app.send(steps, true);
    // 만드는 동안 AI 가 문서를 고쳤으면 다시 읽고 한 번 더 적는다
    if (!wrote) { await app.refresh(); wrote = await app.send(steps); }
    if (!wrote) return;
    const r = await call('downloadFile', { file: added.file.id, fileName: name });
    if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName ?? name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? name}`);
    else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true);
  }

  const saveMd = () => run(async () => {
    const d = app.doc();
    await keep(fileName(app.title(), 'md'), 'md', new Blob([d.text], { type: 'text/markdown' }));
  }, 'Saving the .md file');

  const saveHtml = () => run(async () => {
    const html = await pageHtml(app);
    await keep(fileName(app.title(), 'html'), 'html', new Blob([html], { type: 'text/html' }));
  }, 'Making the HTML page');

  /** 저장해 둔 파일을 다시 작업 폴더에 둔다. */
  const again = (o) => run(async () => {
    const r = await call('downloadFile', { file: o.file, fileName: o.name });
    if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName ?? o.name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? o.name}`);
    else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true);
  }, 'Saving the file');

  /** 저장 메뉴의 줄들. close 는 메뉴를 닫는다. */
  const rows = (close) => {
    const files = app.caps().files ?? {};
    const can = files.addFile === true && files.download === true;
    const empty = app.doc().text === '';
    const off = !can ? 'This version of AIC cannot save files made by a screen. Update AIC' : app.readOnly() ? 'Files can be saved while this screen is open for your work' : empty ? 'The document is empty' : busy ? 'Wait until the file being made is done' : '';
    const go = (fn) => () => { close(); void fn(); };
    const outputs = app.doc().outputs ?? [];
    return [
      el('button', { type: 'button', role: 'menuitem', 'data-save': 'md', disabled: Boolean(off), on: { click: go(saveMd) } }, 'Markdown file (.md)'),
      el('button', { type: 'button', role: 'menuitem', 'data-save': 'html', disabled: Boolean(off), on: { click: go(saveHtml) } }, 'HTML page (.html), opens in any browser'),
      off && el('p', { class: 'm-note' }, off),
      outputs.length > 0 && files.download === true && el('p', { class: 'm-head' }, `Saved before (${many(outputs.length, 'file')})`),
      ...(files.download === true ? outputs.slice(-8).reverse().map((o) => el('button', { type: 'button', role: 'menuitem', title: `Save ${o.name} to the work folder again`, on: { click: go(() => again(o)) } }, o.name)) : []),
    ].filter(Boolean);
  };
  return { open, rows, saveMd, saveHtml };
}

/** 저장하는 HTML 쪽. 늘 밝은 색이고 스크립트가 없다. */
export async function pageHtml(app) {
  const model = app.model();
  const box = document.createElement('article');
  box.className = 'md';
  box.innerHTML = renderHtml(app.md, model);
  // Mermaid 는 밝은 색으로 다시 그린다
  for (const m of box.querySelectorAll('.mmd')) {
    const source = m.querySelector('.mmd-src')?.textContent ?? '';
    fillDiagram(m, source, await renderMermaid(source, 'default'), false);
  }
  // 그림은 원본을 data: 주소로 넣는다
  const cache = new Map();
  for (const p of box.querySelectorAll('.pic[data-file]')) {
    const file = p.getAttribute('data-file');
    if (!MD_FILE_ID.test(file)) continue;
    if (!cache.has(file)) {
      let url = null;
      try {
        const r = await call('readFile', { file, original: true });
        if (r?.ok && r.kind === 'image') url = typeof r.dataUrl === 'string' ? r.dataUrl : r.blob ? await blobToDataUrl(r.blob) : null;
        if (!url) {
          const small = await call('readFile', { file });
          if (small?.ok && typeof small.dataUrl === 'string') url = small.dataUrl;
        }
      } catch { url = null; }
      cache.set(file, url);
    }
    const url = cache.get(file);
    const alt = p.getAttribute('data-alt') ?? '';
    p.innerHTML = url && /^data:image\//.test(url) ? `<img src="${esc(url)}" alt="${esc(alt)}">` : `<span class="pic-note">${esc(alt || file)} (missing picture ${esc(file)})</span>`;
  }
  // 화면에서만 쓰는 것을 뺀다
  for (const n of box.querySelectorAll('.sec, .ln, .hit, .code-warn')) n.remove();
  for (const a of box.querySelectorAll('a.link')) {
    const href = a.getAttribute('data-href') ?? '';
    if (/^(https?:|mailto:)/i.test(href)) {
      a.setAttribute('href', href);
      a.setAttribute('rel', 'noopener noreferrer');
    } else a.replaceWith(...a.childNodes);
  }
  for (const n of box.querySelectorAll('*')) for (const name of [...n.getAttributeNames()]) if (name.startsWith('data-b') || name === 'data-cl' || name === 'data-file' || name === 'data-alt' || name === 'data-href' || name === 'data-sec' || name === 'data-source') n.removeAttribute(name);
  const math = box.querySelector('.katex') !== null;
  const css = [
    DOC_CSS.split('/*DARK*/')[0].trim(),
    'html { background: #fff; } body { margin: 0; } .md .cl { padding-left: 12px; }',
    math ? byId('katex-css').textContent.trim() : '',
  ].filter(Boolean).join('\n');
  const title = app.title();
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`,
    `<title>${esc(title)}</title>`,
    `<style>\n${css}\n</style>`,
    '</head>',
    '<body>',
    box.outerHTML,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
