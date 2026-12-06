// HTML 발표의 데이터 들이기(draft_plugin_exchange.md, plugin-guide.md 3.12절, html-slides.md 23절). 다른 화면이 picture 로 내보낸 그림과 작업의
// 그림 파일을 받아 file.add 처럼 img 로 넣는 것, 넣는 곳(slide, element, 없을 때), 요소 뒤에 여럿을 넣는 차례, 같은 원본에서 다시 들일 때 앞의 그림의
// 파일만 바꾸는 것(크기 속성도), 5만자를 넘게 된 페이지의 알림, 거절을 본다. 들이기는 실제 코어의 넘기기(Exchanges)로 한다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Exchanges, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { stopPngRenderer } from '../../core/src/render/png.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { AIAKIV_MAX } from './deck.ts';
import { htmlSlides } from './load.ts';

let n = 0;
const rid = () => `sx-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };
test.after(() => stopPngRenderer());

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-slides-exchange-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));

/** 페이지 둘: 제목 페이지와, 빈 틀(div)과 문단이 있는 페이지. */
const SLIDES = ['<h1>Launch</h1>', '<div class="hole"></div><p>After</p>'];

/** p1 은 원본(시험 패키지), p2 는 HTML 발표다. p1 에 노드를 두고 p2 에 발표 자료를 쓴 뒤 p2 를 편집 인스턴스로 둔다. */
async function setup(source: LoadedPlugin = exchangePlugin('tree'), sourceSteps: (addFile: (data: string, name: string) => Promise<string>) => Promise<Step[]> = async () => [{ op: 'node.add', input: { name: 'Root' } }], slides = SLIDES) {
  const w = await world('sqlite::memory:', [source, htmlSlides]);
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: htmlSlides.manifest.id }));
  const ex = new Exchanges(w.engine, w.reads, new ConceptScreens(w.engine, w.reads), new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  let files = 0;
  const addFile = async (data: string, name: string) => {
    files += 1;
    const p = path.join(fileDir, `${n}-${files}.bin`);
    fs.writeFileSync(p, data);
    return ((await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file as { id: string }).id;
  };
  await add(await sourceSteps(addFile));
  await switchTo('p2');
  await add([{ op: 'deck.write', input: { slides, css: '.aic-slide{background:#fff}', title: 'Launch', lang: 'en' } }]);
  /** p2 의 페이지(차례대로). */
  const pages = async () =>
    w.tx(async (t) => {
      const view = await w.engine.history.view(t, w.ai.participant);
      const deck = [...view.values()].find((r) => r.owner === 'p2' && r.type === 'deck')!;
      return (deck.content as { order: string[] }).order.map((id) => ({ id, ...(view.get(id)!.content as { html: string; files: Record<string, string> }) }));
    });
  const importReal = async (data: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const preview = (data: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, instance: 'p2', preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  return { ...w, ex, add, switchTo, pages, importReal, preview, addFile };
}

const thrown = async (p: Promise<unknown>, code: string, reason?: string): Promise<AicError> => {
  try {
    await p;
  } catch (e) {
    const err = e as AicError;
    assert.equal(err.code, code, err.message);
    if (reason) assert.equal(err.reason, reason, err.message);
    return err;
  }
  return assert.fail(`no ${code}`);
};
const okOf = (r: unknown) => {
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  return r as Record<string, any>;
};
const imgs = (html: string) => html.match(/<img\b[^>]*>/g) ?? [];
/** html 안에서 태그가 tag 인 첫 요소의 번호. */
const keyOf = (html: string, tag: string) => new RegExp(`<${tag}\\b[^>]*data-aic-key="(e\\d+)"`).exec(html)![1];

test('describe().data: 그림 파일(png, jpeg, svg, webp, gif, 한 번에 20)을 slide 와 element 로 받고 내보내지는 않는다', () => {
  const d = runner.call(htmlSlides, 'describe', []) as any;
  assert.equal(d.data.exports, undefined);
  const [im] = d.data.imports;
  assert.deepEqual([im.shape, im.files], ['file', { mediaTypes: ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'image/gif'], max: 20 }]);
  assert.deepEqual(Object.keys(im.place), ['slide', 'element']);
  assert.deepEqual(Object.keys(im.options), ['alt', 'name', 'insert']);
  assert.deepEqual(im.example.place, { mode: 'slide', at: 'sl3' });
  assert.match(d.aiGuide, /import_data takes a file, such as a picture another screen exported with export_data picture, and puts it on the page given in at \(place slide\)/);
  assert.match(d.aiGuide, /use data-aic-screen when the screen should be placed as it is at save time and stay interactive/);
});

test('그림 들이기 slide: 미리보기는 남기지 않고, 실제 들이기는 그 페이지 끝에 img 를 넣는다. 같은 원본에서 다시 들이면 앞의 그림의 파일만 바꾸고 자리는 그대로다', async () => {
  const w = await setup();
  const [s1, s2] = await w.pages();
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const before = await w.latest();
  const p = okOf(await w.preview(pic.data, { place: { mode: 'slide', at: s1.id }, options: { alt: 'Plan tree' } }));
  assert.deepEqual([p.items, p.create, p.change], [1, {}, { slide: 1 }]);
  assert.match(p.summary, /^File file-\d+ \("ex\.svg"\) added as asset:ex at the end of page 1\.$/);
  assert.equal(await w.latest(), before);
  const done = okOf(await w.importReal(pic.data, { place: { mode: 'slide', at: s1.id }, options: { alt: 'Plan tree' } }));
  assert.deepEqual(done.ids, { picture: s1.id });
  const file = done.files.picture as string;
  let [x1, x2] = await w.pages();
  assert.deepEqual(x1.files, { ex: file });
  assert.match(x1.html, /<h1 data-aic-key="e\d+">Launch<\/h1>\n<img src="asset:ex" alt="Plan tree" data-aic-key="e\d+">$/);
  assert.equal(x2.html, s2.html);
  // 원본이 바뀐 뒤 다시 내보내 다른 페이지를 주어 들여도 앞의 그림을 바꾼다(img 는 하나, 파일은 새것)
  await w.switchTo('p1');
  await w.add([{ op: 'node.add', input: { name: 'Child' } }]);
  const again = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  await w.switchTo('p2');
  const re = okOf(await w.importReal(again.data, { place: { mode: 'slide', at: s2.id } }));
  assert.deepEqual(re.ids, { picture: s1.id });
  assert.notEqual(re.files.picture, file);
  assert.match(re.summary, new RegExp(`^Picture ${re.files.picture} \\("ex\\.svg"\\) replaced the earlier picture of asset:ex \\(was ${file}\\) on page 1\\. It keeps its place\\.$`));
  [x1, x2] = await w.pages();
  assert.deepEqual(x1.files, { ex: re.files.picture });
  assert.equal(imgs(x1.html).length, 1);
  assert.equal(x2.html, s2.html, '준 페이지에는 넣지 않는다');
  // 넣은 페이지를 지우면 다음 들이기는 새로 넣는다(코어는 지금 있는 record 만 imported 로 넘긴다)
  await w.add([{ op: 'slide.remove', input: { slide: s1.id } }]);
  const fresh = okOf(await w.importReal(again.data, { place: { mode: 'slide', at: s2.id } }));
  assert.deepEqual(fresh.ids, { picture: s2.id });
  assert.match(fresh.summary, /added as asset:ex at the end of page 1\./);
});

test('그림 들이기 element: 빈 틀이면 안에 넣는다. PNG 를 다른 크기로 다시 들이면 img 의 width, height 를 바꾼다. 놓을 곳이 없으면 마지막 페이지 끝이다', async () => {
  const w = await setup();
  const dims = async (data: string) => {
    const f = ((await w.engine.exchange!.files.read(data, w.documentId)).data.files as Array<{ width: number; height: number }>)[0];
    return `width="${f.width}" height="${f.height}"`;
  };
  const [, s2] = await w.pages();
  const hole = keyOf(s2.html, 'div');
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 400 } });
  const done = okOf(await w.importReal(pic.data, { place: { mode: 'element', at: hole } }));
  assert.deepEqual(done.ids, { picture: s2.id });
  let [, x2] = await w.pages();
  assert.match(x2.html, new RegExp(`<div class="hole" data-aic-key="${hole}"><img src="asset:ex-\\d+x\\d+" alt="ex-\\d+x\\d+\\.png" width="\\d+" height="\\d+" style="display:block;width:100%;height:100%;object-fit:contain" data-aic-key="e\\d+"></div><p data-aic-key="e\\d+">After</p>`));
  assert.ok(imgs(x2.html)[0]!.includes(await dims(pic.data)), imgs(x2.html)[0]!);
  assert.match(done.summary, new RegExp(`inside element ${hole} \\(div\\), which was empty, on page 2`));
  const big = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 800 } });
  const re = okOf(await w.importReal(big.data, { place: { mode: 'element', at: hole } }));
  assert.match(re.summary, /replaced the earlier picture of asset:ex-\d+x\d+ \(was file-\d+\) on page 2\. It keeps its place\./);
  [, x2] = await w.pages();
  assert.equal(imgs(x2.html).length, 1);
  assert.notEqual(await dims(big.data), await dims(pic.data));
  assert.ok(imgs(x2.html)[0]!.includes(await dims(big.data)), `새 크기로: ${imgs(x2.html)[0]}`);
  assert.match(imgs(x2.html)[0]!, /object-fit:contain/, '틀을 채우는 모양은 그대로');
  // 놓을 곳이 없으면 file.add 처럼 마지막 페이지 끝이다. 다른 원본(새 열쇠)이므로 새로 넣는다
  const w2 = await setup();
  const svg = await w2.ex.exportData(w2.ai, { instance: 'p1', picture: { format: 'svg' } });
  const plain = okOf(await w2.importReal(svg.data));
  const list = await w2.pages();
  assert.equal(list.length, 2);
  assert.deepEqual(plain.ids, { picture: list[1].id });
  assert.match(list[1].html, /<p data-aic-key="e\d+">After<\/p>\n<img src="asset:ex" alt="ex\.svg" data-aic-key="e\d+">$/);
  assert.match(plain.summary, /at the end of page 2\.$/);
});

const SVG = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20" fill="${fill}"/></svg>`;

test('작업의 그림 파일 여럿(file 데이터): 요소 뒤에 데이터의 차례로 넣는다. options.name 은 하나일 때만, 없는 페이지와 요소, 다른 mode 는 지시의 잘못이다', async () => {
  const w = await setup(exchangePlugin('file'), async (addFile) => {
    const a = await addFile(SVG('#f00'), 'red.svg');
    const b = await addFile(SVG('#00f'), 'blue.svg');
    return [{ op: 'node.add', input: { name: 'red.svg', file: a } }, { op: 'node.add', input: { name: 'blue.svg', file: b } }];
  });
  const [s1] = await w.pages();
  const h1 = keyOf(s1.html, 'h1');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const named = await thrown(w.preview(out.data, { place: { mode: 'element', at: h1 }, options: { name: 'pic' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(named.message, /options\.name names one picture, but the data has 2/);
  const noElement = await thrown(w.preview(out.data, { place: { mode: 'element', at: 'e99' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(noElement.message, /place\.at/);
  const noSlide = await thrown(w.preview(out.data, { place: { mode: 'slide', at: 'sl99' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(noSlide.message, /place\.at/);
  // 규정에 없는 mode 는 코어가 먼저 거절한다
  await thrown(w.preview(out.data, { place: { mode: 'block', at: s1.id } }), 'INVALID_INPUT');
  // 제목(h1) 뒤에 둘을 차례로 넣는다. 원본 파일을 그대로 쓰므로 새 파일을 만들지 않는다
  const done = okOf(await w.importReal(out.data, { place: { mode: 'element', at: h1 } }));
  assert.equal(done.files, undefined);
  const [x1] = await w.pages();
  assert.match(x1.html, new RegExp(`<h1 data-aic-key="${h1}">Launch</h1><img src="asset:red" alt="red\\.svg" data-aic-key="e\\d+"><img src="asset:blue" alt="blue\\.svg" data-aic-key="e\\d+">$`));
  assert.deepEqual(done.ids, { n1: x1.id, n2: x1.id });
  assert.deepEqual(Object.keys(x1.files), ['red', 'blue']);
  assert.match(done.summary, new RegExp(`added as asset:red after element ${h1} on page 1\\. File file-\\d+ \\("blue\\.svg"\\) added as asset:blue after element e\\d+ on page 1\\.$`));
});

test('그림 들이기: 5만자 가까운 페이지가 넘게 되면 요약 끝에 알린다', async () => {
  // 페이지 소스의 길이는 페이지 글의 길이에 따라 곧게 늘므로 두 번 써 보고 5만자에서 조금 모자라게 다시 쓴다
  const pad = (k: number) => [SLIDES[0], `<p>${'x'.repeat(k)}</p>`];
  const w = await setup(undefined, undefined, pad(10000));
  const length = async () => ((await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as any).slides[1].length as number;
  const l1 = await length();
  await w.add([{ op: 'deck.write', input: { slides: pad(20000) } }]);
  const l2 = await length();
  const per = (l2 - l1) / 10000;
  await w.add([{ op: 'deck.write', input: { slides: pad(10000 + Math.floor((AIAKIV_MAX - 10 - l1) / per)) } }]);
  const near = await length();
  assert.ok(near <= AIAKIV_MAX && near > AIAKIV_MAX - 20, String(near));
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const p = okOf(await w.preview(pic.data));
  assert.match(p.summary, /at the end of page 2\. Pages sl\d+ \(\d+ characters\) are now over 50,000 characters and cannot use AiAkiv\.$/);
  // 처음부터 넘어 있던 페이지는 다시 알리지 않는다
  const done = okOf(await w.importReal(pic.data, { place: { mode: 'slide', at: (await w.pages())[1].id }, options: { name: 'pic-2' } }));
  assert.match(done.summary, /are now over 50,000 characters/);
  const more = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const again = okOf(await w.preview(more.data, { place: { mode: 'slide', at: (await w.pages())[1].id } }));
  assert.doesNotMatch(again.summary, /50,000/);
});

test('그림 들이기: 발표 자료가 없으면 거절한다', async () => {
  const tree = exchangePlugin('tree');
  const w = await world('sqlite::memory:', [tree, htmlSlides]);
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: htmlSlides.manifest.id }));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: 'Root' } }]));
  const ex = new Exchanges(w.engine, w.reads, new ConceptScreens(w.engine, w.reads), new WorkFiles(w.engine, w.reads));
  const pic = await ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const err = await thrown(ex.importData(w.ai, { data: pic.data, instance: 'p2', preview: true }), 'INVALID_STATE');
  assert.match(err.message, /There is no deck\. Start one with deck\.write first/);
});
