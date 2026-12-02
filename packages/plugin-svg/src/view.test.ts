// 보기 조건(view): read_image 로 그림의 한 부분만 크게 본다(image-editing.md 12.11절, 코어 032 30절 13번).
// 플러그인의 renderOutput 을 바로 불러 영역과 거절을 확인하고, 코어의 ConceptScreens 로 실제 PNG 가 그 부분인지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { AicError, pluginSnapshot } from '../../core/src/index.ts';
import { ConceptScreens, pluginViews } from '../../core/src/concept/concept.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { svgPlugin } from './load.ts';

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(svgPlugin, method as 'describe', args as []) as any;
const render = async (w: World, view: unknown) => callExtra('renderOutput', [await snap(w), { format: 'svg', revision: 'h1', view }]);
const head = (svg: string) => /^<svg [^>]*>/.exec(svg)![0];
const box = (svg: string) => /viewBox="([^"]*)"/.exec(svg)![1];

async function blank(width = 100, height = 100) {
  const w = await world('sqlite::memory:', [svgPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { width, height, reason: '시험' } }]));
  return w;
}
const add = async (w: World, op: string, input: Record<string, unknown>) => ok(await w.apply(w.ai, await w.latest(), [{ op, as: '$a', input }])).ids.$a;

async function refused(job: () => Promise<unknown>): Promise<AicError> {
  try {
    await job();
  } catch (e) {
    assert.ok(e instanceof AicError, String(e));
    return e;
  }
  throw new Error('거절되지 않았다');
}

test('밝힌 보기: describe().views 에 조각, 사각형, 부품, node 넷이 있고 코어가 그대로 읽는다', async () => {
  const w = await blank();
  const views = pluginViews(w.engine, svgPlugin);
  assert.deepEqual(views.map((v) => Object.keys(v.input)), [['piece', 'margin'], ['region', 'margin'], ['part', 'alone', 'margin'], ['node', 'margin']]);
  assert.deepEqual(views.map((v) => v.example), [{ piece: 'q.2' }, { region: { x: 16, y: 16, w: 32, h: 32 } }, { part: 'pt3', alone: true }, { node: 'nd1' }]);
  for (const v of views) assert.ok(v.summary.length > 0);
});

test('조각과 사각형: viewBox 와 크기가 그 부분이고, 둘레(margin)를 더하면 넓어지며 그림 밖으로는 나가지 않는다', async () => {
  const w = await blank(64, 64);
  const whole = await render(w, undefined);
  assert.equal(head(whole.content), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">');
  assert.equal(whole.fileName, 'drawing.svg');
  assert.equal(whole.basis.view, undefined);
  // null 은 조건이 없는 것이다
  assert.equal((await render(w, null)).content, whole.content);

  const q2 = await render(w, { piece: 'q.2' });
  assert.equal(head(q2.content), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="32 0 32 32">');
  assert.equal(q2.fileName, 'drawing-view.svg');
  assert.deepEqual(q2.basis.view, { label: 'piece q.2, picture area x 32~64 y 0~32 (32×32)', area: { x: 32, y: 0, w: 32, h: 32 } });
  assert.ok(q2.content.includes('view piece q.2'), '파일의 설명 줄에 무엇을 보였는지 적는다');
  assert.equal(box((await render(w, { piece: 'q' })).content), '0 0 64 64');
  assert.equal(box((await render(w, { piece: 'q.3.2' })).content), '16 32 16 16');
  // 둘레는 그림 안에서만 더해진다
  assert.equal(box((await render(w, { piece: 'q.3.2', margin: 4 })).content), '12 28 24 24');
  assert.equal(box((await render(w, { piece: 'q.2', margin: 10 })).content), '22 0 42 42');

  assert.equal(box((await render(w, { region: { x: 10.5, y: 20, w: 8, h: 4 } })).content), '10.5 20 8 4');
  assert.equal(box((await render(w, { region: { x: -10, y: -10, w: 30, h: 30 } })).content), '0 0 20 20');
  assert.equal(box((await render(w, { region: { x: 60, y: 60, w: 30, h: 30 }, margin: 2 })).content), '58 58 6 6');
});

test('부품: 둘레를 긴 변의 10% 만큼 함께 보고, 가는 선도 알아볼 넓이로 보며, alone 이면 그 부품과 그것을 담은 묶음만 그린다', async () => {
  const w = await blank();
  const rect = await add(w, 'part.add', { shape: 'rect', x: 10, y: 10, w: 20, h: 10, fill: '#ff0000' });
  const circle = await add(w, 'part.add', { shape: 'circle', cx: 20, cy: 15, r: 8, fill: '#0000ff' });
  const line = await add(w, 'part.add', { shape: 'line', x1: 10, y1: 60, x2: 90, y2: 60, stroke: '#000000', strokeWidth: 1 });

  // 20×10 의 둘레는 2 다. 짧은 변 14 는 가장 작은 조각 한 변(8)보다 크므로 그대로다
  const seen = await render(w, { part: rect });
  assert.equal(box(seen.content), '8 8 24 14');
  assert.ok(seen.content.includes(`id="${rect}"`) && seen.content.includes(`id="${circle}"`), '그곳에 보이는 그림 그대로라 위에 덮인 원도 있다');
  assert.equal(seen.basis.view.label, `part ${rect}, picture area x 8~32 y 8~22 (24×14)`);
  // 둘레를 직접 주면 그 값이다
  assert.equal(box((await render(w, { part: rect, margin: 0 })).content), '10 10 20 10');
  assert.equal(box((await render(w, { part: rect, margin: 5 })).content), '5 5 30 20');

  const alone = await render(w, { part: rect, alone: true });
  assert.equal(box(alone.content), '8 8 24 14');
  assert.ok(alone.content.includes(`id="${rect}"`));
  assert.equal(alone.content.includes(`id="${circle}"`), false, '그 부품만 그린다');
  assert.equal(alone.basis.view.label, `part ${rect} (that part only), picture area x 8~32 y 8~22 (24×14)`);

  // 가는 선: 높이가 없는 부품도 짧은 변이 긴 변의 8분의 1 보다 작지 않게 본다
  const thin = box((await render(w, { part: line })).content).split(' ').map(Number);
  assert.ok(thin[2] <= 100 && thin[3] >= thin[2] / 8, `선을 본 영역 ${thin.join(' ')}`);
  assert.ok(thin[1] < 60 && thin[1] + thin[3] > 60, '선이 영역 안에 있다');
  // 선의 영역에는 굵기가 들어 있어, 둘레 0 을 주면 선이 꽉 차게 보인다
  assert.equal(box((await render(w, { part: line, margin: 0 })).content), '9.5 59.5 81 1');

  // 묶음 안의 부품을 alone 으로 보면, 그것을 담은 묶음(배치를 가진 것)은 남고 묶음의 다른 부품은 빠진다
  const group = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: [rect, circle], name: '둘' } }])).ids.$g;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: group, move: [40, 0] } }]));
  const inGroup = await render(w, { part: rect, alone: true });
  assert.equal(box(inGroup.content), '48 8 24 14', '묶음을 옮긴 뒤의 자리다');
  assert.ok(inGroup.content.includes(`<g id="${group}"`) && inGroup.content.includes(`id="${rect}"`));
  assert.equal(inGroup.content.includes(`id="${circle}"`), false);
  // 묶음을 alone 으로 보면 안의 부품이 모두 있고 묶음 밖의 부품은 없다
  const wholeGroup = await render(w, { part: group, alone: true });
  assert.ok(wholeGroup.content.includes(`id="${rect}"`) && wholeGroup.content.includes(`id="${circle}"`));
  assert.equal(wholeGroup.content.includes(`id="${line}"`), false);
});

test('node: 사각형, 조각, 점을 가리키는 node 가 있는 곳을 본다. 점은 둘레를 정해진 넓이로 본다', async () => {
  const w = await blank();
  const region = await add(w, 'node.add', { name: '꽃밭', region: { x: 20, y: 40, w: 40, h: 20 } });
  const piece = await add(w, 'node.add', { name: '오른쪽 위', piece: 'q.2' });
  const point = await add(w, 'node.add', { name: '여기', point: [50, 50] });
  const corner = await add(w, 'node.add', { name: '구석', point: [0, 0] });
  // 40×20 의 둘레는 4 다
  assert.equal(box((await render(w, { node: region })).content), '16 36 48 28');
  assert.equal(box((await render(w, { node: region, margin: 0 })).content), '20 40 40 20');
  // 조각 50×50 의 둘레는 5 이고 그림 밖은 잘린다
  assert.equal(box((await render(w, { node: piece })).content), '45 0 55 55');
  // 점은 둘레 16(가장 작은 조각 둘, 그림 긴 변의 8분의 1 가운데 큰 값)의 정사각형이다
  assert.equal(box((await render(w, { node: point })).content), '42 42 16 16');
  assert.equal(box((await render(w, { node: corner })).content), '0 0 8 8');
  assert.equal(box((await render(w, { node: point, margin: 10 })).content), '40 40 20 20');
  assert.equal((await render(w, { node: point, margin: 0 })).error, 'INVALID_INPUT');
});

test('거절: 틀린 조건은 전체 그림을 내지 않고, 무엇이 틀렸고 어떻게 적는지를 알린다', async () => {
  const w = await blank();
  const rect = await add(w, 'part.add', { shape: 'rect', x: 10, y: 10, w: 20, h: 10, fill: '#ff0000' });
  const node = await add(w, 'node.add', { name: '여기', point: [50, 50] });
  const far = await add(w, 'part.add', { shape: 'rect', x: 500, y: 500, w: 20, h: 10, fill: '#ff0000' });
  const cases: Array<[unknown, string, RegExp]> = [
    ['q.1', 'INVALID_INPUT', /view must be an object/],
    [{}, 'INVALID_INPUT', /Give only one of .* in view\. Read the whole picture without view/],
    [{ margin: 3 }, 'INVALID_INPUT', /Give only one of/],
    [{ piece: 'q.1', part: rect }, 'INVALID_INPUT', /in view \(got: piece, part\)/],
    [{ piece: 3 }, 'INVALID_INPUT', /piece must be a piece id as text/],
    [{ piece: rect }, 'INVALID_INPUT', new RegExp(`${rect} is a part\\. See it with \\{ "part": "${rect}" \\}`)],
    [{ piece: node }, 'INVALID_INPUT', new RegExp(`${node} is a node`)],
    [{ piece: 'q.5' }, 'TARGET_NOT_FOUND', /q\.5/],
    [{ piece: 'q.1.1.1.1.1.1.1.1' }, 'TARGET_NOT_FOUND', /q\.1\.1/],
    [{ piece: 'q.1', alone: true }, 'INVALID_INPUT', /alone is used only when part has a part id/],
    [{ part: rect, alone: 'yes' }, 'INVALID_INPUT', /alone must be true or false/],
    [{ piece: 'q.1', margin: -1 }, 'INVALID_INPUT', /margin must be a number from 0 to 4096/],
    [{ piece: 'q.1', margin: '3' }, 'INVALID_INPUT', /margin must be a number from 0 to 4096/],
    [{ region: [0, 0, 10, 10] }, 'INVALID_INPUT', /region must look like \{ "x": , "y": , "w": , "h": \}/],
    [{ region: { x: 0, y: 0, w: 10 } }, 'INVALID_INPUT', /h of region must be a number/],
    [{ region: { x: 0, y: 0, w: 0, h: 10 } }, 'INVALID_INPUT', /w and h of region must be greater than 0/],
    [{ region: { x: 200, y: 200, w: 10, h: 10 } }, 'INVALID_INPUT', /outside the picture \(100×100\), so there is nothing to see/],
    [{ part: 'pt999' }, 'TARGET_NOT_FOUND', /Part pt999 does not exist/],
    [{ part: 'q.1' }, 'TARGET_NOT_FOUND', /q\.1 is a piece\. See it with \{ "piece": "q\.1" \}/],
    [{ part: node }, 'TARGET_NOT_FOUND', new RegExp(`${node} is a node\\. See it with \\{ "node": "${node}" \\}`)],
    [{ part: far }, 'INVALID_INPUT', /outside the picture \(100×100\), so there is nothing to see/],
    [{ node: 'nd999' }, 'TARGET_NOT_FOUND', new RegExp(`Node nd999 does not exist\\. Existing nodes: ${node}`)],
    [{ node: rect }, 'TARGET_NOT_FOUND', new RegExp(`${rect} is a part\\. See it with \\{ "part": "${rect}" \\}`)],
    [{ node: 7 }, 'INVALID_INPUT', /node must be a node id as text/],
  ];
  for (const [view, code, text] of cases) {
    const r = await render(w, view);
    assert.equal(r.error, code, `${JSON.stringify(view)}: ${r.summary ?? '거절되지 않았다'}`);
    assert.ok(text.test(r.summary), `${JSON.stringify(view)}: ${r.summary}`);
    assert.equal(r.content, undefined);
  }
  // 빈 묶음은 차지하는 곳이 없다
  const g = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: [far], name: '멀리' } }])).ids.$g;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.remove', input: { part: far } }]));
  const empty = await render(w, { part: g });
  if (empty.error) assert.deepEqual([empty.error, /is empty, so there is nothing to see/.test(empty.summary)], ['INVALID_STATE', true], empty.summary);
  // 형식부터 본다: svg 가 아니면 보기 조건이 있어도 형식으로 거절한다
  assert.equal(callExtra('renderOutput', [await snap(w), { format: 'html', view: { piece: 'q.1' } }]).error, 'UNSUPPORTED_CAPABILITY');
  // 그림이 없으면 보기 조건보다 먼저 그림이 없다고 알린다
  const none = await world('sqlite::memory:', [svgPlugin]);
  assert.equal(callExtra('renderOutput', [await snap(none), { format: 'svg', view: { piece: 'q.1' } }]).error, 'INVALID_STATE');
});

test('코어로 읽기: read_image 에 view 를 주면 그 부분의 PNG 가 같은 크기로 오고, 모르는 칸과 틀린 값은 받는 보기와 함께 거절된다', async () => {
  const w = await blank(64, 64);
  // 오른쪽 위 조각에만 빨간 사각형, 왼쪽 아래 조각에만 파란 사각형
  const red = await add(w, 'part.add', { shape: 'rect', x: 40, y: 8, w: 16, h: 16, fill: '#ff0000' });
  await add(w, 'part.add', { shape: 'rect', x: 8, y: 40, w: 16, h: 16, fill: '#0000ff' });
  const screens = new ConceptScreens(w.engine, w.reads);

  const whole = await screens.readImage(w.ai, { size: 64 });
  assert.deepEqual([whole.png.width, whole.png.height, whole.png.svgWidth, whole.png.svgHeight], [64, 64, 64, 64]);
  assert.equal(whole.text.includes('보기'), false);

  // 조각 q.2(32×32)를 64 픽셀로 받으면 두 배로 보인다. 빨간 사각형(그림의 40~56, 8~24)이 PNG 의 16~48, 16~48 에 온다
  const q2 = await screens.readImage(w.ai, { size: 64, view: { piece: 'q.2' } });
  assert.deepEqual([q2.png.width, q2.png.height, q2.png.svgWidth, q2.png.svgHeight], [64, 64, 32, 32]);
  assert.ok(q2.text.includes('view {"piece":"q.2"} (this is the picture of this view, not the whole)'), q2.text);
  const img = decodePng(q2.png.bytes);
  assert.deepEqual(img.rgba(32, 32), [255, 0, 0, 255]);
  assert.deepEqual(img.rgba(20, 20), [255, 0, 0, 255]);
  assert.equal(img.alpha(8, 8), 0, '사각형 밖은 비어 있다');
  assert.equal(img.alpha(56, 56), 0);
  // 왼쪽 아래 조각에는 파란 사각형만 있다
  const q3 = decodePng((await screens.readImage(w.ai, { size: 64, view: { piece: 'q.3' } })).png.bytes);
  assert.deepEqual(q3.rgba(32, 32), [0, 0, 255, 255]);
  // 부품 하나: 16×16 에 둘레 1.6 을 더한 19.2 를 64 픽셀로 본다(코어는 SVG 의 원래 크기를 정수로 알린다). 가운데는 빨갛다
  const part = await screens.readImage(w.ai, { size: 64, view: { part: red } });
  assert.deepEqual([part.png.width, part.png.svgWidth], [64, 19]);
  assert.deepEqual(decodePng(part.png.bytes).rgba(32, 32), [255, 0, 0, 255]);

  // 모르는 칸은 코어가 거절하고 받는 칸을 알린다
  const typo = await refused(() => screens.readImage(w.ai, { view: { pieces: 'q.2' } }));
  assert.deepEqual([typo.code, typo.reason], ['INVALID_INPUT', 'view_unknown_key']);
  assert.deepEqual((typo.details as { accepted: string[] }).accepted.sort(), ['alone', 'margin', 'node', 'part', 'piece', 'region']);
  assert.deepEqual((typo.details as { suggestions: object }).suggestions, { pieces: 'piece' });
  // 틀린 값은 플러그인이 거절하고, 코어가 받는 보기를 함께 알린다
  const gone = await refused(() => screens.readImage(w.ai, { view: { part: 'pt999' } }));
  assert.deepEqual([gone.code, gone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  assert.ok(gone.message.startsWith('Part pt999 does not exist.'), gone.message);
  assert.ok(gone.message.includes('Shows one piece enlarged'), '받는 보기 목록이 함께 온다');
});
