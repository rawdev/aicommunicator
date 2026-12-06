// HTML 디자인의 데이터 들이기(draft_plugin_exchange.md, plugin-guide.md 3.12절, html-design.md 18절). 다른 화면이 picture 로 내보낸 그림과 작업의
// 그림 파일을 받아 file.add 처럼 img 로 넣는 것, 넣는 곳(block, element, 없을 때), 요소 뒤에 여럿을 넣는 차례, 같은 원본에서 다시 들일 때 앞의 그림의
// 파일만 바꾸는 것(크기 속성도), 거절을 본다. 들이기는 실제 코어의 넘기기(Exchanges)로 하므로 코어의 견주기, file.add, validate 를 모두 지난다.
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
import { earlierAsset, imageNode, resizeImages } from './files.ts';
import { htmlDesign } from './load.ts';

let n = 0;
const rid = () => `hx-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };
test.after(() => stopPngRenderer());

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-design-exchange-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));

/** 덩어리 둘: 제목 덩어리와, 빈 틀(div)과 문단이 있는 덩어리. */
const PAGE = '<section><h1>Launch</h1></section>\n<section><div class="hole"></div><p>After</p></section>';

/** p1 은 원본(시험 패키지), p2 는 HTML 디자인이다. p1 에 노드를 두고 p2 에 작업본을 쓴 뒤 p2 를 편집 인스턴스로 둔다. */
async function setup(source: LoadedPlugin = exchangePlugin('tree'), sourceSteps: (addFile: (data: string, name: string) => Promise<string>) => Promise<Step[]> = async () => [{ op: 'node.add', input: { name: 'Root' } }]) {
  const w = await world('sqlite::memory:', [source, htmlDesign]);
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: htmlDesign.manifest.id }));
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
  await add([{ op: 'page.write', input: { html: PAGE, title: 'Launch', lang: 'en' } }]);
  /** p2 의 덩어리(차례대로). */
  const blocks = async () =>
    w.tx(async (t) => {
      const view = await w.engine.history.view(t, w.ai.participant);
      const page = [...view.values()].find((r) => r.owner === 'p2' && r.type === 'page')!;
      return (page.content as { order: string[] }).order.map((id) => ({ id, ...(view.get(id)!.content as { html: string; files: Record<string, string> }) }));
    });
  const importReal = async (data: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const preview = (data: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, instance: 'p2', preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  return { ...w, ex, add, switchTo, blocks, importReal, preview, addFile };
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

test('describe().data: 그림 파일(png, jpeg, svg, webp, gif, 한 번에 20)을 block 과 element 로 받고 내보내지는 않는다', () => {
  const d = runner.call(htmlDesign, 'describe', []) as any;
  assert.equal(d.data.exports, undefined);
  const [im] = d.data.imports;
  assert.deepEqual([im.shape, im.files], ['file', { mediaTypes: ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'image/gif'], max: 20 }]);
  assert.deepEqual(Object.keys(im.place), ['block', 'element']);
  assert.deepEqual(Object.keys(im.options), ['alt', 'name', 'insert']);
  assert.match(d.aiGuide, /import_data takes a file, such as a picture another screen exported with export_data picture, and puts it into the block given in at/);
  assert.match(d.aiGuide, /use data-aic-screen when the screen should be placed as it is at save time and stay interactive/);
});

test('files.ts: 앞의 asset 찾기(이름, 원래 파일 이름, 번호와 크기를 뺀 줄기), img 의 크기 바꾸기, asset 의 img 찾기', () => {
  const files = { photo: 'file-1', ex: 'file-2', 'ex-400x100-2': 'file-3' };
  assert.equal(earlierAsset(files, undefined, 'ex.svg', undefined), 'ex');
  assert.equal(earlierAsset(files, undefined, 'ex-800x200.png', undefined), 'ex-400x100-2', '줄기가 같은 것 가운데 뒤의 것');
  assert.equal(earlierAsset(files, { 'file-1': { kind: 'image', mediaType: 'image/png', bytes: 1, fileName: 'shot.png', large: false, originalRemoved: false } }, 'shot.png', undefined), 'photo');
  assert.equal(earlierAsset(files, undefined, 'other.svg', undefined), null);
  assert.equal(earlierAsset(files, undefined, 'ex.svg', 'photo'), 'photo');
  assert.equal(earlierAsset(files, undefined, 'ex.svg', 'nope'), null);
  const html = '<p data-aic-key="e1">x</p><img src="asset:ex" alt="a" width="400" height="100" style="max-width:100%;height:auto" data-aic-key="e2"><img src="asset:photo" width="5" height="5">';
  assert.equal(resizeImages(html, 'ex', 800, 200), html.replace('width="400" height="100"', 'width="800" height="200"'));
  assert.equal(imageNode(html, 'ex')!.key, 'e2');
  assert.equal(imageNode(html, 'photo'), undefined, '번호가 없는 img 는 찾지 않는다');
});

test('그림 들이기 block: 미리보기는 남기지 않고, 실제 들이기는 그 덩어리 끝에 img 를 넣는다. 같은 원본에서 다시 들이면 앞의 그림의 파일만 바꾸고 자리는 그대로다', async () => {
  const w = await setup();
  const [b1, b2] = await w.blocks();
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const before = await w.latest();
  const p = okOf(await w.preview(pic.data, { place: { mode: 'block', at: b1.id }, options: { alt: 'Plan tree' } }));
  assert.deepEqual([p.items, p.create, p.change], [1, {}, { block: 1 }]);
  assert.match(p.summary, new RegExp(`^File file-\\d+ \\("ex\\.svg"\\) added as asset:ex at the end of block ${b1.id}\\.$`));
  assert.equal(await w.latest(), before);
  const done = okOf(await w.importReal(pic.data, { place: { mode: 'block', at: b1.id }, options: { alt: 'Plan tree' } }));
  assert.deepEqual(done.ids, { picture: b1.id });
  const file = done.files.picture as string;
  let [x1, x2] = await w.blocks();
  assert.deepEqual(x1.files, { ex: file });
  assert.match(x1.html, /<h1 data-aic-key="e2">Launch<\/h1><\/section>\n<img src="asset:ex" alt="Plan tree" data-aic-key="e\d+">$/);
  assert.equal(x2.html, b2.html);
  // 원본이 바뀐 뒤 다시 내보내 다른 덩어리를 주어 들여도 앞의 그림을 바꾼다(img 는 하나, 파일은 새것)
  await w.switchTo('p1');
  await w.add([{ op: 'node.add', input: { name: 'Child' } }]);
  const again = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  await w.switchTo('p2');
  const re = okOf(await w.importReal(again.data, { place: { mode: 'block', at: b2.id } }));
  assert.deepEqual(re.ids, { picture: b1.id });
  assert.notEqual(re.files.picture, file);
  assert.match(re.summary, new RegExp(`^Picture ${re.files.picture} \\("ex\\.svg"\\) replaced the earlier picture of asset:ex \\(was ${file}\\) in block ${b1.id}\\. It keeps its place\\.$`));
  [x1, x2] = await w.blocks();
  assert.deepEqual(x1.files, { ex: re.files.picture });
  assert.equal(imgs(x1.html).length, 1);
  assert.equal(x2.html, b2.html, '준 덩어리에는 넣지 않는다');
  // 넣은 덩어리를 지우면 다음 들이기는 새로 넣는다(코어는 지금 있는 record 만 imported 로 넘긴다)
  await w.add([{ op: 'block.remove', input: { block: b1.id } }]);
  const fresh = okOf(await w.importReal(again.data, { place: { mode: 'block', at: b2.id } }));
  assert.deepEqual(fresh.ids, { picture: b2.id });
  assert.match(fresh.summary, /added as asset:ex at the end of block/);
});

test('그림 들이기 element: 빈 틀이면 안에 넣는다. PNG 를 다른 크기로 다시 들이면 img 의 width, height 를 바꾼다. 놓을 곳이 없으면 맨 아래 새 덩어리다', async () => {
  const w = await setup();
  const dims = async (data: string) => {
    const f = ((await w.engine.exchange!.files.read(data, w.documentId)).data.files as Array<{ width: number; height: number }>)[0];
    return `width="${f.width}" height="${f.height}"`;
  };
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 400 } });
  const done = okOf(await w.importReal(pic.data, { place: { mode: 'element', at: 'e4' } }));
  let [, x2] = await w.blocks();
  assert.match(x2.html, /<div class="hole" data-aic-key="e4"><img src="asset:ex-\d+x\d+" alt="ex-\d+x\d+\.png" width="\d+" height="\d+" style="display:block;width:100%;height:100%;object-fit:contain" data-aic-key="e\d+"><\/div><p data-aic-key="e5">After<\/p>/);
  assert.ok(imgs(x2.html)[0]!.includes(await dims(pic.data)), imgs(x2.html)[0]!);
  assert.match(done.summary, /inside element e4 \(div\), which was empty/);
  const big = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 800 } });
  const re = okOf(await w.importReal(big.data, { place: { mode: 'element', at: 'e4' } }));
  assert.match(re.summary, /replaced the earlier picture of asset:ex-\d+x\d+/);
  [, x2] = await w.blocks();
  assert.equal(imgs(x2.html).length, 1);
  assert.notEqual(await dims(big.data), await dims(pic.data));
  assert.ok(imgs(x2.html)[0]!.includes(await dims(big.data)), `새 크기로: ${imgs(x2.html)[0]}`);
  assert.match(imgs(x2.html)[0]!, /object-fit:contain/, '틀을 채우는 모양은 그대로');
  // 놓을 곳이 없으면 file.add 처럼 맨 아래 새 덩어리(figure)다. 다른 원본(새 열쇠)이므로 새로 넣는다
  const w2 = await setup();
  const svg = await w2.ex.exportData(w2.ai, { instance: 'p1', picture: { format: 'svg' } });
  const plain = okOf(await w2.importReal(svg.data));
  const list = await w2.blocks();
  assert.equal(list.length, 3);
  assert.deepEqual(plain.ids, { picture: list[2].id });
  assert.match(list[2].html, /^<figure data-aic-key="e\d+"><img src="asset:ex" alt="ex\.svg" data-aic-key="e\d+"><\/figure>$/);
});

const SVG = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20" fill="${fill}"/></svg>`;

test('작업의 그림 파일 여럿(file 데이터): 요소 뒤에 데이터의 차례로 넣는다. options.name 은 하나일 때만, 받지 않는 형식은 코어가 거절한다', async () => {
  const w = await setup(exchangePlugin('file'), async (addFile) => {
    const a = await addFile(SVG('#f00'), 'red.svg');
    const b = await addFile(SVG('#00f'), 'blue.svg');
    return [{ op: 'node.add', input: { name: 'red.svg', file: a } }, { op: 'node.add', input: { name: 'blue.svg', file: b } }];
  });
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const named = await thrown(w.preview(out.data, { place: { mode: 'element', at: 'e2' }, options: { name: 'pic' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(named.message, /options\.name names one picture, but the data has 2/);
  const missing = await thrown(w.preview(out.data, { place: { mode: 'element', at: 'e99' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(missing.message, /place\.at: there is no element e99/);
  // 제목(h1, e2) 뒤에 둘을 차례로 넣는다. 원본 파일을 그대로 쓰므로 새 파일을 만들지 않는다
  const done = okOf(await w.importReal(out.data, { place: { mode: 'element', at: 'e2' } }));
  assert.equal(done.files, undefined);
  const [x1] = await w.blocks();
  assert.match(x1.html, /<h1 data-aic-key="e2">Launch<\/h1><img src="asset:red" alt="red\.svg" data-aic-key="e\d+"><img src="asset:blue" alt="blue\.svg" data-aic-key="e\d+"><\/section>/);
  assert.deepEqual(done.ids, { n1: x1.id, n2: x1.id });
  assert.deepEqual(Object.keys(x1.files), ['red', 'blue']);
  // 글 파일은 그림이 아니므로 코어가 받지 않는다(규정의 mediaTypes)
  const w2 = await setup(exchangePlugin('file'), async (addFile) => [{ op: 'node.add', input: { name: 'notes.txt', file: await addFile('hello', 'notes.txt') } }]);
  const text = await w2.ex.exportData(w2.ai, { instance: 'p1' });
  const refused = await thrown(w2.preview(text.data, { place: { mode: 'block', at: (await w2.blocks())[0].id } }), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(refused.message, /text\/plain is not a media type the target takes/);
});

test('그림 들이기: 작업본이 없으면 거절한다', async () => {
  const tree = exchangePlugin('tree');
  const w = await world('sqlite::memory:', [tree, htmlDesign]);
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: htmlDesign.manifest.id }));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: 'Root' } }]));
  const ex = new Exchanges(w.engine, w.reads, new ConceptScreens(w.engine, w.reads), new WorkFiles(w.engine, w.reads));
  const pic = await ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const err = await thrown(ex.importData(w.ai, { data: pic.data, instance: 'p2', preview: true }), 'INVALID_STATE');
  assert.match(err.message, /There is no working copy\. Start one with page\.write first/);
});
