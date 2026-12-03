// AI 가 보는 그림(docs/ko/plugins/video.md 6절). 논리는 영상을 풀지 못하므로 화면이 올린 정지 장면(frame)으로 그린다.
// - 이야기판(storyboard): 줄마다 클립 띠, 클립마다 대표 장면, 글자, 표시, 시간 눈금.
// - 한 순간(at): composeAt 의 목록대로 원본의 가장 가까운 정지 장면을 놓아 합성하고, 쓴 장면이 원했던 시각에서 얼마나 떨어졌는지 적는다.
// - 장면 모음(contact sheet): 한 원본이나 한 클립의 정지 장면을 시각 차례로.
// 그림 파일은 asset:<파일 id> 로 넣고 코어가 data: 주소로 바꾼다(plugin-guide 3.6절). 그림은 <image href> 에만 둔다.
import { composeAt, vcClipEnd, vcClipLength, vcItemBox, vcR3, vcSceneDigest, vcTimecode, VC_CHAR, VC_LINE, type SceneItem } from './compose.js';
import { clipLabel, nearestFrame, sourceLabel, type FrameContent, type Model, type Node } from './model.ts';
import { fmt, q, sec, srcTc, tc } from './values.ts';

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => String(vcR3(v));
const FONT = 'font-family="sans-serif"';

export interface Drawn { svg: string; assets: Array<{ key: string; file: string }>; notes: string[] }

/** asset 키를 모은다. 키는 파일 id 그대로다(글자, 숫자, -). */
class Assets {
  private map = new Map<string, string>();
  use(file: string) { this.map.set(file, file); return `asset:${file}`; }
  list() { return [...this.map.keys()].sort().map((key) => ({ key, file: this.map.get(key)! })); }
}

/** 미디어 항목이 쓸 그림 파일: 그림 원본은 그 파일, 영상은 원본 시각에 가장 가까운 정지 장면. */
function pictureFor(m: Model, it: SceneItem): { file: string; frame: Node<FrameContent> | null; gap: number } | null {
  if (!it.source) return null;
  const src = m.sourceById.get(it.source)?.c;
  if (!src) return null;
  if (src.kind === 'image') return { file: src.file, frame: null, gap: 0 };
  if (it.time === null || it.time === undefined) return null;
  const near = nearestFrame(m, it.source, it.time);
  return near ? { file: near.frame.c.file, frame: near.frame, gap: near.gap } : null;
}

function filterDefs(id: string, effects: SceneItem['effects']): string {
  const parts: string[] = [];
  for (const fx of effects) {
    const a = fx.amount;
    if (fx.kind === 'brightness') parts.push(`<feComponentTransfer><feFuncR type="linear" slope="${n(1 + a)}"/><feFuncG type="linear" slope="${n(1 + a)}"/><feFuncB type="linear" slope="${n(1 + a)}"/></feComponentTransfer>`);
    else if (fx.kind === 'contrast') { const s = 1 + a; const b = 0.5 - 0.5 * s; parts.push(`<feComponentTransfer><feFuncR type="linear" slope="${n(s)}" intercept="${n(b)}"/><feFuncG type="linear" slope="${n(s)}" intercept="${n(b)}"/><feFuncB type="linear" slope="${n(s)}" intercept="${n(b)}"/></feComponentTransfer>`); }
    else if (fx.kind === 'saturation') parts.push(`<feColorMatrix type="saturate" values="${n(Math.max(0, 1 + a))}"/>`);
    else if (fx.kind === 'grayscale') parts.push(`<feColorMatrix type="saturate" values="${n(1 - Math.min(1, Math.max(0, a)))}"/>`);
    else if (fx.kind === 'blur' && a > 0) parts.push(`<feGaussianBlur stdDeviation="${n(a)}"/>`);
  }
  return parts.length ? `<filter id="${id}" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">${parts.join('')}</filter>` : '';
}

function regionShape(r: { shape: string; x: number; y: number; w: number; h: number }) {
  return r.shape === 'ellipse' ? `<ellipse cx="${n(r.x + r.w / 2)}" cy="${n(r.y + r.h / 2)}" rx="${n(Math.abs(r.w / 2))}" ry="${n(Math.abs(r.h / 2))}"/>` : `<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}"/>`;
}

/** 글을 폭 안에서 어림해 줄로 나눈다(SVG 는 글자를 재지 못한다). */
function wrapGuess(text: string, size: number, width: number): string[] {
  const per = Math.max(4, Math.floor(width / (size * VC_CHAR)));
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const w of para.split(/(\s+)/)) {
      if ((line + w).trimEnd().length <= per || line === '') line += w;
      else { out.push(line.trimEnd()); line = w.trimStart(); }
      while (line.length > per) { out.push(line.slice(0, per)); line = line.slice(per); }
    }
    out.push(line.trimEnd());
  }
  return out;
}

function textItem(it: SceneItem): string {
  const s = it.text!;
  const lines = wrapGuess(s.value, s.size, s.width);
  const lh = s.size * VC_LINE;
  const top = (-lines.length * lh) / 2 + lh / 2;
  const anchor = s.align === 'left' ? 'start' : s.align === 'right' ? 'end' : 'middle';
  const ax = s.align === 'left' ? -s.width / 2 : s.align === 'right' ? s.width / 2 : 0;
  const box = s.box ? lines.map((l, i) => { const w = l.length * s.size * VC_CHAR; const x0 = s.align === 'left' ? ax : s.align === 'right' ? ax - w : -w / 2; const pad = s.box!.padding; return `<rect x="${n(x0 - pad)}" y="${n(top + i * lh - lh / 2)}" width="${n(w + pad * 2)}" height="${n(lh)}" fill="${esc(s.box!.color)}"/>`; }).join('') : '';
  const stroke = s.stroke && s.stroke.width > 0 ? ` stroke="${esc(s.stroke.color)}" stroke-width="${n(s.stroke.width * 2)}" stroke-linejoin="round" paint-order="stroke"` : '';
  const tspans = lines.map((l, i) => `<tspan x="${n(ax)}" y="${n(top + i * lh)}">${esc(l)}</tspan>`).join('');
  return `<g transform="translate(${n(it.x + it.offset.x)} ${n(it.y + it.offset.y)}) rotate(${n(it.rotate)}) scale(${n(it.scale || 0.0001)})" opacity="${n(it.opacity)}">${box}<text font-family="${esc(s.font)}" font-size="${n(s.size)}" font-weight="${s.weight}"${s.italic ? ' font-style="italic"' : ''} fill="${esc(s.color)}"${stroke} text-anchor="${anchor}" dominant-baseline="middle">${tspans}</text></g>`;
}

/**
 * 한 순간을 정지 장면으로 합성한 SVG. 영상 클립은 그 원본 시각에 가장 가까운 정지 장면을 쓰고 떨어진 정도를 notes 에 적는다.
 * 정지 장면이 없으면 그 자리에 빗금과 "no frame" 을 그린다. 모자이크는 SVG 로 그리지 못해 빗금으로 표시한다.
 */
export function momentSvg(m: Model, t: number, longSide = 960, assets = new Assets()): Drawn {
  const scene = composeAt(m.cp, t, m.ix);
  const W = scene.width;
  const H = scene.height;
  const notes: string[] = [];
  const defs: string[] = [];
  const body: string[] = [];
  let k = 0;
  for (const it of scene.items) {
    k += 1;
    const wipe = it.wipe ? `<clipPath id="w${k}"><rect x="${n(it.wipe.x)}" y="${n(it.wipe.y)}" width="${n(it.wipe.w)}" height="${n(it.wipe.h)}"/></clipPath>` : '';
    if (wipe) defs.push(wipe);
    const open = it.wipe ? `<g clip-path="url(#w${k})">` : '<g>';
    if (it.type === 'text') { body.push(`${open}${textItem(it)}</g>`); continue; }
    const pic = pictureFor(m, it);
    const cw = it.srcW! - it.crop!.left - it.crop!.right;
    const ch = it.srcH! - it.crop!.top - it.crop!.bottom;
    const place = `translate(${n(it.x + it.offset.x)} ${n(it.y + it.offset.y)}) rotate(${n(it.rotate)})`;
    const whole = it.effects.filter((fx) => !fx.region);
    const image = (filter: string) => pic
      ? `<svg x="${n(-it.w! / 2)}" y="${n(-it.h! / 2)}" width="${n(it.w!)}" height="${n(it.h!)}" viewBox="${n(it.crop!.left)} ${n(it.crop!.top)} ${n(cw)} ${n(ch)}" preserveAspectRatio="none"><image href="${assets.use(pic.file)}" x="0" y="0" width="${n(it.srcW!)}" height="${n(it.srcH!)}" preserveAspectRatio="none"${filter}/></svg>`
      : `<rect x="${n(-it.w! / 2)}" y="${n(-it.h! / 2)}" width="${n(it.w!)}" height="${n(it.h!)}" fill="#808080" fill-opacity="0.45" stroke="#d03030" stroke-width="3"/><text x="0" y="0" ${FONT} font-size="${n(Math.max(14, H / 30))}" fill="#ffffff" text-anchor="middle" dominant-baseline="middle">no frame of ${esc(it.clip)} yet</text>`;
    const fw = filterDefs(`f${k}`, whole);
    if (fw) defs.push(fw);
    const mosaic = (list: SceneItem['effects']) => (list.some((fx) => fx.kind === 'mosaic') ? `<rect x="${n(-it.w! / 2)}" y="${n(-it.h! / 2)}" width="${n(it.w!)}" height="${n(it.h!)}" fill="url(#hatch)"/>` : '');
    body.push(`${open}<g transform="${place}" opacity="${n(it.opacity)}">${image(fw ? ` filter="url(#f${k})"` : '')}${mosaic(whole)}${it.tint && it.tint.amount > 0 ? `<rect x="${n(-it.w! / 2)}" y="${n(-it.h! / 2)}" width="${n(it.w!)}" height="${n(it.h!)}" fill="${it.tint.color}" opacity="${n(it.tint.amount)}"/>` : ''}</g></g>`);
    let r = 0;
    for (const fx of it.effects) {
      if (!fx.region || !pic) continue;
      r += 1;
      const fid = `f${k}r${r}`;
      const fd = filterDefs(fid, [...whole, fx]);
      if (fd) defs.push(fd);
      defs.push(`<clipPath id="c${k}r${r}">${regionShape(fx.region)}</clipPath>`);
      body.push(`<g clip-path="url(#c${k}r${r})">${open}<g transform="${place}" opacity="${n(it.opacity)}">${image(fd ? ` filter="url(#${fid})"` : '')}${mosaic([fx])}</g></g></g>`);
    }
    if (!pic) notes.push(`${it.clip}: no frame of ${it.source} captured yet${it.time !== null && it.time !== undefined ? ` (wanted source ${sec(it.time)}; ask with want.add { "source": "${it.source}", "at": ${fmt(it.time)} })` : ''}`);
    else if (pic.frame) notes.push(`${it.clip}: used ${pic.frame.id} at source ${sec(pic.frame.c.at)}, ${pic.gap < 0.0005 ? 'the exact time' : `${sec(vcR3(pic.gap))} from the wanted ${sec(it.time!)}`}`);
    if (it.effects.some((fx) => fx.kind === 'mosaic')) notes.push(`${it.clip}: mosaic is shown as hatching in this picture`);
  }
  const scale = Math.min(1, longSide / Math.max(W, H));
  const cap = [`${tc(t, m.p.fps)}, composed from captured frames${notes.length ? '' : ''}`, ...notes].slice(0, 8);
  const capH = 18 * cap.length + 10;
  const svgW = Math.round(W * scale);
  const svgH = Math.round(H * scale + capH);
  const hatch = '<pattern id="hatch" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="16" fill="#000000" fill-opacity="0.35"/></pattern>';
  const caption = cap.map((l, i) => `<text x="8" y="${n(H * scale + 18 + i * 18)}" ${FONT} font-size="13" fill="#1f2328">${esc(l)}</text>`).join('');
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}"><defs>${hatch}${defs.join('')}</defs><rect width="${svgW}" height="${svgH}" fill="#ffffff"/><g transform="scale(${n(scale)})"><rect width="${W}" height="${H}" fill="${esc(scene.background)}"/><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" overflow="hidden">${body.join('')}</svg></g>${caption}</svg>`,
    assets: assets.list(),
    notes,
  };
}

const TRACK_H: Record<string, number> = { video: 64, text: 34, audio: 30 };
const MAX_THUMBS = 80;

/** 이야기판. from 과 to 사이의 시간을 1600 픽셀에 놓는다. */
export function storyboardSvg(m: Model, from: number, to: number, assets = new Assets()): Drawn {
  const W = 1600;
  const L = 150;
  const lane = W - L - 10;
  const len = Math.max(0.001, to - from);
  const x = (t: number) => L + ((t - from) / len) * lane;
  const out: string[] = [];
  const fps = m.p.fps;
  const notes: string[] = [];
  out.push(`<text x="10" y="20" ${FONT} font-size="14" font-weight="600" fill="#1f2328">${esc(`Storyboard ${sec(from)} to ${sec(to)} (${vcTimecode(from, fps)} to ${vcTimecode(to, fps)}), output ${m.p.width}x${m.p.height} at ${fmt(fps)} fps`)}</text>`);
  // 눈금
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const step = steps.find((s) => len / s <= 16) ?? 3600;
  let y = 32;
  out.push(`<line x1="${L}" y1="${y + 18}" x2="${W - 10}" y2="${y + 18}" stroke="#9aa0a6"/>`);
  for (let t = Math.ceil(from / step) * step; t <= to + 1e-9; t += step) out.push(`<line x1="${n(x(t))}" y1="${y + 12}" x2="${n(x(t))}" y2="${y + 18}" stroke="#9aa0a6"/><text x="${n(x(t) + 2)}" y="${y + 10}" ${FONT} font-size="10" fill="#5f6771">${esc(`${fmt(t)}s`)}</text>`);
  y += 22;
  // 표시
  const marks = m.marks.filter((mk) => mk.c.from <= to && (mk.c.to ?? mk.c.from) >= from);
  if (marks.length) {
    for (const mk of marks) {
      const a = x(Math.max(from, mk.c.from));
      const b = mk.c.to === null ? a + 2 : x(Math.min(to, mk.c.to));
      out.push(`<rect x="${n(a)}" y="${y}" width="${n(Math.max(2, b - a))}" height="14" fill="#c25e00" fill-opacity="0.18" stroke="#c25e00"/><text x="${n(a + 3)}" y="${y + 11}" ${FONT} font-size="10" fill="#8a4200">${esc(`${mk.id} ${mk.c.name}`)}</text>`);
    }
    y += 18;
  }
  let thumbs = 0;
  for (const t of [...m.tracks].reverse()) {
    const h = TRACK_H[t.c.kind] ?? 34;
    out.push(`<rect x="0" y="${y}" width="${W}" height="${h}" fill="${t.c.kind === 'audio' ? '#eef6f0' : t.c.kind === 'text' ? '#f6f2ea' : '#eef1f8'}"/><text x="8" y="${y + h / 2 + 4}" ${FONT} font-size="12" fill="#1f2328">${esc(`${t.id} ${t.c.kind} ${t.c.name}`.slice(0, 22))}${t.c.hidden ? ' (hidden)' : ''}${t.c.muted ? ' (muted)' : ''}</text>`);
    for (const c of m.clipsByTrack.get(t.id) ?? []) {
      const s0 = c.c.start;
      const s1 = vcClipEnd(c.c);
      if (s1 < from || s0 > to) continue;
      const a = x(Math.max(from, s0));
      const b = x(Math.min(to, s1));
      const w = Math.max(2, b - a);
      const clipId = `cp${c.id.replace(/[^A-Za-z0-9]/g, '')}`;
      out.push(`<clipPath id="${clipId}"><rect x="${n(a)}" y="${y + 2}" width="${n(w)}" height="${h - 4}"/></clipPath>`);
      out.push(`<rect x="${n(a)}" y="${y + 2}" width="${n(w)}" height="${h - 4}" rx="3" fill="${c.c.source ? '#3b6fd4' : '#a0702a'}" fill-opacity="0.25" stroke="${c.c.source ? '#3b6fd4' : '#a0702a'}"/>`);
      if (c.c.source && t.c.kind === 'video') {
        const src = m.sourceById.get(c.c.source)?.c;
        let file: string | null = null;
        if (src?.kind === 'image') file = src.file;
        else if (src) {
          const mid = composeAt(m.cp, Math.min(s1 - 0.001, (s0 + s1) / 2), m.ix).items.find((i) => i.clip === c.id);
          const st = mid?.time ?? c.c.in;
          file = nearestFrame(m, c.c.source, st)?.frame.c.file ?? null;
        }
        if (file && thumbs < MAX_THUMBS && w > 12) {
          thumbs += 1;
          out.push(`<g clip-path="url(#${clipId})"><image href="${assets.use(file)}" x="${n(a)}" y="${y + 2}" width="${n(Math.min(w, (h - 4) * 16 / 9))}" height="${h - 4}" preserveAspectRatio="xMidYMid slice"/></g>`);
        }
      }
      const label = c.c.source ? `${c.id} ${m.sourceById.get(c.c.source)?.c.name ?? ''}` : `${c.id} ${c.c.text?.value ?? ''}`;
      out.push(`<text x="${n(a + 3)}" y="${y + h - 6}" ${FONT} font-size="10" fill="#1f2328" clip-path="url(#${clipId})">${esc(label.slice(0, 80))}</text>`);
      if (m.effectsByClip.get(c.id)?.length) out.push(`<text x="${n(b - 16)}" y="${y + 12}" ${FONT} font-size="9" font-weight="700" fill="#8a2be2">fx</text>`);
      for (const list of m.keysByTarget.get(c.id)?.values() ?? []) for (const k of list) { const kx = x(s0 + k.c.t); if (kx >= L && kx <= W) out.push(`<path d="M${n(kx)} ${y + 3}l3 3-3 3-3-3z" fill="#c25e00"/>`); }
    }
    for (const tr of m.transitions) {
      const b = m.clipById.get(tr.c.after);
      if (!b || b.c.track !== t.id) continue;
      const cx = x(b.c.start);
      if (cx < L || cx > W) continue;
      const half = (m.ix.half.get(tr.id) ?? tr.c.length / 2) / len * lane;
      out.push(`<path d="M${n(cx - half)} ${y + 2}L${n(cx + half)} ${y + h - 2}M${n(cx - half)} ${y + h - 2}L${n(cx + half)} ${y + 2}" stroke="#d03030" stroke-width="2"/>`);
    }
    y += h + 2;
  }
  if (!m.tracks.length) { out.push(`<text x="10" y="${y + 16}" ${FONT} font-size="13" fill="#5f6771">No tracks yet.</text>`); y += 24; }
  if (thumbs >= MAX_THUMBS) notes.push(`Only the first ${MAX_THUMBS} clips have pictures; narrow the view with from and to`);
  const H = y + 8;
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${out.join('')}</svg>`, assets: assets.list(), notes };
}

/** 정지 장면 모음. frames 는 보일 것(많으면 고르게 골라 48 장까지), label 은 장면마다 밑에 적을 글. */
export function sheetSvg(title: string, frames: Array<{ frame: Node<FrameContent>; label: string }>, assets = new Assets()): Drawn {
  const cols = 6;
  const cw = 260;
  const chh = 146;
  const pad = 8;
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const W = cols * (cw + pad) + pad;
  const H = 30 + rows * (chh + 22 + pad) + pad;
  const out: string[] = [`<text x="${pad}" y="20" ${FONT} font-size="14" font-weight="600" fill="#1f2328">${esc(title)}</text>`];
  frames.forEach((f, i) => {
    const cx = pad + (i % cols) * (cw + pad);
    const cy = 30 + Math.floor(i / cols) * (chh + 22 + pad);
    out.push(`<rect x="${cx}" y="${cy}" width="${cw}" height="${chh}" fill="#000000"/><image href="${assets.use(f.frame.c.file)}" x="${cx}" y="${cy}" width="${cw}" height="${chh}" preserveAspectRatio="xMidYMid meet"/><text x="${cx}" y="${cy + chh + 15}" ${FONT} font-size="11" fill="#1f2328">${esc(f.label.slice(0, 44))}</text>`);
  });
  if (!frames.length) out.push(`<text x="${pad}" y="56" ${FONT} font-size="13" fill="#5f6771">No frames captured yet.</text>`);
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${out.join('')}</svg>`, assets: assets.list(), notes: [] };
}

/** 고르게 k 개를 고른다. */
export function spread<T>(list: T[], k: number): T[] {
  if (list.length <= k) return list;
  const out: T[] = [];
  for (let i = 0; i < k; i += 1) out.push(list[Math.round((i * (list.length - 1)) / (k - 1))]);
  return [...new Set(out)];
}

/** 원본의 정지 장면 가운데 클립이 쓰는 구간 [in, out] 의 것. */
export function clipFrames(m: Model, clipId: string): Node<FrameContent>[] {
  const c = m.clipById.get(clipId);
  if (!c || !c.c.source) return [];
  const lo = Math.min(c.c.in, c.c.freeze ?? c.c.in);
  const hi = Math.max(c.c.out, c.c.freeze ?? c.c.out);
  const fps = m.sourceById.get(c.c.source)?.c.meta?.fps ?? 30;
  return (m.framesBySource.get(c.c.source) ?? []).filter((f) => f.c.at >= lo - 0.5 / fps && f.c.at <= hi + 0.5 / fps);
}

/** 원본의 시각을 그 클립이 쓰는 완성 영상의 시각으로(거꾸로와 빠르기를 따라). 클립 밖이면 null. */
export function timelineOf(m: Model, clipId: string, at: number): number | null {
  const c = m.clipById.get(clipId)?.c;
  if (!c || c.freeze !== null) return null;
  const u = c.reverse ? (c.out - at) / c.speed : (at - c.in) / c.speed;
  if (u < -0.001 || u > vcClipLength(c) + 0.001) return null;
  return vcR3(c.start + u);
}

export { Assets, esc, vcItemBox, vcSceneDigest, clipLabel, sourceLabel, q, srcTc };
