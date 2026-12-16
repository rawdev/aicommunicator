// 회로도를 SVG 글로 그린다. 논리의 renderOutput(svg, html)과 화면이 같은 글을 쓴다.
// 이 파일은 타입 없는 보통 JavaScript 다. build.mjs 가 아래 "draw:begin" 과 "draw:end" 사이를 화면 파일의 같은 표시 사이에 넣고, layout.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태를 쓰지 않는다. 사람이 적은 글(부품 번호, 값, 넷 이름, 핀 이름)은 모두 schEsc 로 바꿔 넣는다.
import { SCH_GRID } from './symbols.js';

// draw:begin
const SCH_STYLE = [
  'text{font-family:"Segoe UI",Arial,Helvetica,sans-serif}',
  '.paper{fill:#fff}',
  '.sym{fill:none;stroke:#8b1a1a;stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round}',
  '.sym .fill{fill:#8b1a1a}',
  '.sym .body{fill:#fffbe6}',
  '.wire{fill:none;stroke:#1d6b3a;stroke-width:1.5;stroke-linecap:round}',
  '.dot{fill:#1d6b3a}',
  '.pwr .sym{stroke:#8b1a1a}',
  '.label .sym{stroke:#0b4f9c}',
  '.ref{fill:#0e4d78;font-weight:600}',
  '.val{fill:#444}',
  '.pn{fill:#6b1515}',
  '.pnum{fill:#8a8a8a}',
  '.kind{fill:#6b1515;font-style:italic}',
  '.pw{fill:#8b1a1a}',
  '.nl{fill:#0b4f9c}',
  '.hit{fill:none;stroke:none}',
  '.mark{fill:none;stroke:#e8590c;stroke-width:2;stroke-dasharray:5 3}',
].join('');

/** 격자를 그림의 px 로. 소수 둘째 자리까지. */
function schPx(v) {
  const r = Math.round(v * SCH_GRID * 100) / 100;
  return r === 0 ? 0 : r;
}
function schEsc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
/** 모양의 조각 하나(symbols.js 의 형식). */
function schPiece(p) {
  const [t, ...v] = p;
  if (t === 'c') return `<circle cx="${schPx(v[0])}" cy="${schPx(v[1])}" r="${schPx(v[2])}"/>`;
  if (t === 'a') return `<path d="M${schPx(v[0])} ${schPx(v[1])}A${schPx(v[4])} ${schPx(v[4])} 0 0 ${v[5]} ${schPx(v[2])} ${schPx(v[3])}"/>`;
  const pts = [];
  for (let i = 0; i < v.length; i += 2) pts.push(`${schPx(v[i])},${schPx(v[i + 1])}`);
  if (t === 'l') return `<polyline points="${pts.join(' ')}"/>`;
  return `<polygon${t === 'g' ? ' class="fill"' : ''} points="${pts.join(' ')}"/>`;
}
function schTextSvg(t) {
  const x = schPx(t.x);
  const y = schPx(t.y);
  const turn = t.up ? ` transform="rotate(-90 ${x} ${y})"` : '';
  return `<text class="${t.cls}" x="${x}" y="${y}" font-size="${schPx(t.size)}" text-anchor="${t.anchor}"${turn}>${schEsc(t.s)}</text>`;
}
const schRect = (b, cls) => `<rect class="${cls}" x="${schPx(b.x0)}" y="${schPx(b.y0)}" width="${schPx(b.x1 - b.x0)}" height="${schPx(b.y1 - b.y0)}"/>`;

/**
 * 회로도 SVG. circuit 은 schLayout 에 준 것, L 은 그 결과다. opts.hits 가 참이면 화면이 고르기에 쓰는 보이지 않는 넓은 선과 핀 점을 더한다.
 * opts.title 은 그림의 제목(title 요소)이다. 부품은 data-part(부품 id), 넷은 data-net(넷 id), 핀은 data-pin(핀 번호)을 단다.
 */
function schSvg(circuit, L, opts) {
  const o = opts || {};
  const pad = 3;
  const b = L.bounds;
  const x0 = schPx(b.x0 - pad);
  const y0 = schPx(b.y0 - pad);
  const w = schPx(b.x1 - b.x0 + pad * 2);
  const h = schPx(b.y1 - b.y0 + pad * 2);
  const nets = circuit.nets;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${w} ${h}" width="${w}" height="${h}">`];
  if (o.title) out.push(`<title>${schEsc(o.title)}</title>`);
  out.push(`<style>${SCH_STYLE}${o.style ?? ''}</style>`, `<rect class="paper" x="${x0}" y="${y0}" width="${w}" height="${h}"/>`);
  // 선은 넷마다 한 묶음이다. 화면은 이 묶음을 넷 하나로 고른다
  const byNet = new Map();
  for (const s of L.wires) {
    if (!byNet.has(s.net)) byNet.set(s.net, []);
    byNet.get(s.net).push(`M${schPx(s.a[0])} ${schPx(s.a[1])}L${schPx(s.b[0])} ${schPx(s.b[1])}`);
  }
  out.push('<g class="wires">');
  for (const [k, d] of [...byNet.entries()].sort((p, q) => p[0] - q[0])) {
    const path = d.join('');
    out.push(`<g class="net" data-net="${schEsc(nets[k].id)}"><path class="wire" d="${path}"/>${o.hits ? `<path class="hit wide" d="${path}"/>` : ''}</g>`);
  }
  out.push('</g><g class="parts">');
  for (const p of L.parts) {
    out.push(`<g class="part" data-part="${schEsc(p.id)}">`);
    if (o.hits) out.push(schRect(p.box, 'hit fill'));
    out.push('<g class="sym">');
    p.shape.forEach((s, i) => { out.push(i === 0 && p.boxed && s[0] === 'p' ? schPiece(s).replace('<polygon', '<polygon class="body"') : schPiece(s)); });
    out.push('</g>');
    for (const t of p.inner) out.push(schTextSvg(t));
    for (const t of p.texts) out.push(schTextSvg(t));
    if (o.hits) for (const q of p.pins) out.push(`<circle class="hit pin" data-pin="${schEsc(q.n)}" cx="${schPx(q.x)}" cy="${schPx(q.y)}" r="${schPx(0.7)}"/>`);
    out.push('</g>');
  }
  out.push('</g><g class="powers">');
  for (const p of L.parts) {
    for (const g of p.powers) {
      out.push(`<g class="pwr" data-net="${schEsc(nets[g.net].id)}" data-part="${schEsc(p.id)}" data-pin="${schEsc(g.pin)}"><g class="sym">${g.shape.map(schPiece).join('')}</g>${g.texts.map(schTextSvg).join('')}${o.hits ? schRect(g.box, 'hit fill') : ''}</g>`);
    }
  }
  out.push('</g><g class="labels">');
  for (const l of L.labels) {
    out.push(`<g class="label" data-net="${schEsc(nets[l.net].id)}" data-part="${schEsc(L.parts[l.part].id)}" data-pin="${schEsc(l.pin)}"><g class="sym">${l.shape.map(schPiece).join('')}</g>${l.texts.map(schTextSvg).join('')}${o.hits ? schRect(l.box, 'hit fill') : ''}</g>`);
  }
  out.push('</g><g class="dots">');
  for (const d of L.dots) out.push(`<circle class="dot" data-net="${schEsc(nets[d.net].id)}" cx="${schPx(d.x)}" cy="${schPx(d.y)}" r="${schPx(0.35)}"/>`);
  out.push('</g>');
  if (o.extra) out.push(o.extra);
  out.push('</svg>');
  return out.join('');
}
/** 알림이 있는 부품에 두르는 주황 점선. 부품의 글과 전원 기호까지 두른다. ids 는 부품의 record id 다. */
function schMarks(L, ids) {
  const out = [];
  for (const p of L.parts) {
    if (!ids.includes(p.id)) continue;
    const b = p.foot;
    out.push(`<rect class="mark" data-mark="${schEsc(p.id)}" x="${schPx(b.x0 - 0.8)}" y="${schPx(b.y0 - 0.8)}" width="${schPx(b.x1 - b.x0 + 1.6)}" height="${schPx(b.y1 - b.y0 + 1.6)}" rx="${schPx(0.6)}"/>`);
  }
  return out.join('');
}
// draw:end

export { SCH_STYLE, schEsc, schMarks, schPx, schSvg };
