// 조각들을 SVG 글로 그린다(docs/ko/plugins/png-editing.md 6절). 원본 그림 파일은 바꾸지 않고, 조각마다 보이는 곳(clip), 지운 곳(holes),
// 배치, 색 바꾸기를 SVG 의 mask 와 filter 로 입힌다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(renderOutput: 코어가 PNG 로 만들고 AI 가 read_image 로 본다)와 화면(ui/index.html 이
// 사람에게 보이는 그림)이 같은 글을 쓴다. build.mjs 가 아래 "draw:begin" 과 "draw:end" 사이를 화면 파일의 같은 표시 사이에 넣고,
// logic.test.ts 가 둘이 같은지 본다. 그래서 사람이 본 그림과 저장한 PNG 와 AI 가 본 그림이 같다.
// 시각, 난수, 전역 상태를 쓰지 않는다. 받는 값은 논리가 검사한 것이다(숫자, id, 색, 그림의 주소). 그래도 속성 값은 한 번 더 걸러 적는다.

// draw:begin
/** 숫자를 소수 셋째 자리까지 적는다. */
function pdNum(v) {
  const r = Math.round(Number(v) * 1000) / 1000;
  return Number.isFinite(r) ? String(r === 0 ? 0 : r) : '0';
}

/** 행렬의 숫자는 여섯째 자리까지 적는다(돌림과 크기의 곱이라 자릿수가 더 필요하다). */
function pdMat(m) {
  return 'matrix(' + m.map((v) => { const r = Math.round(Number(v) * 1e6) / 1e6; return Number.isFinite(r) ? String(r === 0 ? 0 : r) : '0'; }).join(' ') + ')';
}

/** id 와 키에는 영문, 숫자, 밑줄, 줄표만 남긴다. */
function pdName(s) {
  return String(s).replace(/[^A-Za-z0-9_-]/g, '_');
}

/** 색은 #rrggbb 만 적는다. 모양이 틀리면 검정이다. */
function pdColor(s) {
  return /^#[0-9a-f]{6}$/.test(String(s)) ? String(s) : '#000000';
}

function pdIsIdentity(m) {
  return !m || (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0);
}

/**
 * 그림의 주소(href)는 셋만 적는다. 같은 그림 안의 #id, 코어가 그릴 때 작업의 파일로 바꿔 넣는 asset:<키>(png-editing.md 13.4절),
 * data:image/png, jpeg, gif 의 base64 주소다. 그 밖이면 빈 글이다. 수 MB 의 글이라 앞만 견주고, 속성을 끝내는 따옴표와 < 가 없는지만 본다.
 */
function pdHref(s) {
  const v = String(s);
  if (v.length <= 210 && /^(#[A-Za-z0-9_-]{1,200}|asset:[A-Za-z0-9_-]{1,100})$/.test(v)) return v;
  return /^data:image\/(png|jpeg|gif);base64,/.test(v.slice(0, 40)) && v.indexOf('"') < 0 && v.indexOf('<') < 0 ? v : '';
}

/**
 * 모양 하나를 검정으로 그린다. 고른 모양 PNG(kind mask)는 검정에 알파로 저장한 것이라 그대로 쓴다.
 * 보이는 곳(clip)은 알파로 읽는 mask 안에, 지운 곳(holes)은 흰 바탕 위에 검정으로 덮는 mask 안에 넣으므로 둘 다 검정이면 된다.
 */
function pdShape(s) {
  let body = '';
  if (s.kind === 'rect') body = '<rect x="' + pdNum(s.x) + '" y="' + pdNum(s.y) + '" width="' + pdNum(s.w) + '" height="' + pdNum(s.h) + '" fill="#000"/>';
  else if (s.kind === 'ellipse') body = '<ellipse cx="' + pdNum(s.cx) + '" cy="' + pdNum(s.cy) + '" rx="' + pdNum(s.rx) + '" ry="' + pdNum(s.ry) + '" fill="#000"/>';
  else if (s.kind === 'polygon') body = '<polygon points="' + s.points.map((p) => pdNum(p[0]) + ',' + pdNum(p[1])).join(' ') + '" fill="#000"/>';
  else if (s.kind === 'mask') body = '<use href="#m-' + pdName(s.key) + '" x="' + pdNum(s.x) + '" y="' + pdNum(s.y) + '"/>';
  return pdIsIdentity(s.m) ? body : '<g transform="' + pdMat(s.m) + '">' + body + '</g>';
}

/**
 * 색 바꾸기를 filter 의 단계로 적는다. 바꾼 것이 없으면 빈 글이다. 차례는 색조, 채도, 밝기, 색 입히기다.
 * 모든 단계는 입력 하나를 픽셀마다 바꾸는 것(feColorMatrix, feComponentTransfer)만 쓴다. 두 입력을 합치는 단계(feFlood 와
 * feComposite)는 쓰지 않는다. 그림의 한 부분만 그릴 때(보기 조건) filter 의 영역이 그리는 곳 밖에 걸치면 resvg 가 두 입력의 크기가
 * 다르다며 멈추고, 그러면 코어가 함께 꺼진다(2026-11-25 수달 그림의 구역 q.2.1 에서 확인).
 */
function pdFilterSteps(a) {
  let out = '';
  if (a.hue) out += '<feColorMatrix type="hueRotate" values="' + pdNum(a.hue) + '"/>';
  if (a.saturate !== 1) out += '<feColorMatrix type="saturate" values="' + pdNum(a.saturate) + '"/>';
  if (a.brightness !== 1) {
    const k = pdNum(a.brightness);
    out += '<feComponentTransfer><feFuncR type="linear" slope="' + k + '"/><feFuncG type="linear" slope="' + k + '"/><feFuncB type="linear" slope="' + k + '"/></feComponentTransfer>';
  }
  if (a.tint && a.tint.amount > 0) {
    // 색마다 (1 - 양) × 원래 색 + 양 × 입힐 색. 알파는 그대로 두므로 보이는 곳에만 색이 든다
    const c = pdColor(a.tint.color);
    const t = a.tint.amount;
    const keep = pdNum(1 - t);
    const add = (i) => pdNum((parseInt(c.slice(i, i + 2), 16) / 255) * t);
    out += '<feColorMatrix type="matrix" values="' + keep + ' 0 0 0 ' + add(1) + ' 0 ' + keep + ' 0 0 ' + add(3) + ' 0 0 ' + keep + ' 0 ' + add(5) + ' 0 0 0 1 0"/>';
  }
  return out;
}

/** 배치한 그림 파일의 사각형(네 꼭짓점을 감싼 것)이 그리는 곳과 넓이 있게 겹치는가. */
function pdTouches(m, w, h, d) {
  const xs = [m[4], m[0] * w + m[4], m[2] * h + m[4], m[0] * w + m[2] * h + m[4]];
  const ys = [m[5], m[1] * w + m[5], m[3] * h + m[5], m[1] * w + m[3] * h + m[5]];
  return Math.max.apply(null, xs) > d.x && Math.min.apply(null, xs) < d.x + d.w && Math.max.apply(null, ys) > d.y && Math.min.apply(null, ys) < d.y + d.h;
}

/**
 * 그림의 정의(defs)와 조각들(body)을 따로 돌려준다. 화면은 정의를 그림 파일이 바뀔 때만 다시 넣는다.
 * scene: { width, height, images: [{ id, width, height }], pieces: [{ id, image, hidden, matrix, clip, holes, adjust }], area? }
 *   area 는 그림의 한 부분만 그릴 때의 사각형 { x, y, w, h } 다. 없으면 그림판 전체다.
 *   pieces 는 아래에서 위로 그리는 차례다. matrix 는 조각의 배치 행렬 [a, b, c, d, e, f] 다.
 * dataOf(name): 그림 파일 id 나 고른 모양의 key 를 주면 href 에 넣을 주소 전체를 돌려준다(data: 주소나 asset:<그림 파일 id>, 13.4절).
 *   그리는 조각이 쓰는 이름만 묻는다. 그래서 묻는 이름을 모으면 출력에 든 그림을 안다.
 * cull: 참이면 그리는 곳과 겹치지 않는 조각을 넣지 않는다. 파일로 낼 때(pdSvg, 보기 조건)는 꼭 켠다. 그리는 곳 밖에 통째로 나간
 *   조각에 불투명도나 mask 가 있으면 resvg 가 멈추고 코어가 함께 꺼진다(2026-11-25 확인). 화면은 끄는 동안 조각의 요소를 써야
 *   하므로 켜지 않는다(브라우저는 멈추지 않는다).
 */
function pdParts(scene, dataOf, cull) {
  const sizeOf = {};
  for (const im of scene.images) sizeOf[im.id] = im;
  const shown = scene.pieces.filter((p) => !p.hidden && sizeOf[p.image]);
  // 그리는 곳. 그림의 한 부분만 그릴 때(보기 조건)는 scene.area 가 그 사각형이고, 아니면 그림판 전체다
  const drawn = scene.area || { x: 0, y: 0, w: scene.width, h: scene.height };
  const usedImages = {};
  const maskSeen = {};
  let imageDefs = '';
  let maskDefs = '';
  let pieceDefs = '';
  let body = '';
  for (const p of shown) {
    const im = sizeOf[p.image];
    if (cull && !pdTouches(p.matrix, im.width, im.height, drawn)) continue;
    const pid = pdName(p.id);
    if (!usedImages[im.id]) {
      usedImages[im.id] = true;
      imageDefs += '<image id="i-' + pdName(im.id) + '" width="' + pdNum(im.width) + '" height="' + pdNum(im.height) + '" href="' + pdHref(dataOf(im.id)) + '"/>';
    }
    for (const s of p.clip.concat(p.holes)) {
      if (s.kind !== 'mask' || maskSeen[s.key]) continue;
      maskSeen[s.key] = true;
      maskDefs += '<image id="m-' + pdName(s.key) + '" width="' + pdNum(s.w) + '" height="' + pdNum(s.h) + '" href="' + pdHref(dataOf(s.key)) + '"/>';
    }
    const area = ' maskUnits="userSpaceOnUse" x="0" y="0" width="' + pdNum(im.width) + '" height="' + pdNum(im.height) + '"';
    let inner = '<use href="#i-' + pdName(im.id) + '"/>';
    if (p.holes.length) {
      pieceDefs += '<mask id="h-' + pid + '"' + area + '><rect x="0" y="0" width="' + pdNum(im.width) + '" height="' + pdNum(im.height) + '" fill="#fff"/>' + p.holes.map(pdShape).join('') + '</mask>';
      inner = '<g mask="url(#h-' + pid + ')">' + inner + '</g>';
    }
    for (let i = p.clip.length - 1; i >= 0; i -= 1) {
      pieceDefs += '<mask id="c-' + pid + '-' + i + '"' + area + ' mask-type="alpha" style="mask-type:alpha">' + pdShape(p.clip[i]) + '</mask>';
      inner = '<g mask="url(#c-' + pid + '-' + i + ')">' + inner + '</g>';
    }
    let piece = '<g data-piece="' + pid + '"' + (pdIsIdentity(p.matrix) ? '' : ' transform="' + pdMat(p.matrix) + '"') + (p.adjust.opacity !== 1 ? ' opacity="' + pdNum(p.adjust.opacity) + '"' : '') + '>' + inner + '</g>';
    const steps = pdFilterSteps(p.adjust);
    if (steps) {
      // filter 는 배치 밖에서 입히고, 영역은 언제나 그리는 곳(drawn) 그대로다. 조각의 배치 안에 두면 조각이 그리는 곳 밖으로 나갔을 때
      // filter 의 영역이 그리는 곳과 겹치지 않아 resvg 가 멈추고 코어가 함께 꺼진다(2026-11-25 확인). 색만 바꾸는 단계라 배치와 차례를
      // 바꿔도 결과가 같다
      pieceDefs += '<filter id="f-' + pid + '" filterUnits="userSpaceOnUse" x="' + pdNum(drawn.x) + '" y="' + pdNum(drawn.y) + '" width="' + pdNum(drawn.w) + '" height="' + pdNum(drawn.h) + '" color-interpolation-filters="sRGB">' + steps + '</filter>';
      piece = '<g filter="url(#f-' + pid + ')">' + piece + '</g>';
    }
    body += piece;
  }
  return { imageDefs: imageDefs, maskDefs: maskDefs, pieceDefs: pieceDefs, body: body };
}

/** 파일 하나로 저장할 SVG 글. 배경은 칠하지 않아 빈 곳은 투명하다. */
function pdSvg(scene, dataOf) {
  const parts = pdParts(scene, dataOf, true);
  const w = pdNum(scene.width);
  const h = pdNum(scene.height);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><defs>' + parts.imageDefs + parts.maskDefs + parts.pieceDefs + '</defs>' + parts.body + '</svg>';
}
// draw:end

export { pdNum, pdMat, pdName, pdColor, pdIsIdentity, pdHref, pdShape, pdFilterSteps, pdTouches, pdParts, pdSvg };
