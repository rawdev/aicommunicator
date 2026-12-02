// sol 리뷰: 기존 화면 시험의 가짜 DOM/실제 코어 준비 코드를 재사용해 선택 수명 경계를 고정한다.
// 통과는 현재 결함이 재현됐다는 뜻이다. 구현과 기존 시험은 바꾸지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'packages/plugin-html-design/src');
const source = fs.readFileSync(path.join(dir, 'screen.test.ts'), 'utf8');
const marker = "test('샘플은 sandbox";
if (!source.includes(marker)) throw new Error('기존 화면 시험 준비 코드를 찾지 못했다');
const prefix = source.slice(0, source.indexOf(marker)).replace('return { w, calls, posted,', 'return { answers, w, calls, posted,');
const cases = String.raw`
test('F1a: 옛 선택 공유의 응답이 새 선택에 붙고 새 요소 측정을 옛 선택 id로 보낸다', async () => {
  const t = await setup();
  try {
    await t.agent({ type: 'ready', m: { measured: {}, texts: {}, viewport: VP, open: [] } });
    const title = t.idOf('title'), cta = t.idOf('cta');
    const pick = (key: string) => t.run('onPick(' + JSON.stringify([key]) + ',' + JSON.stringify({ measured: { [key]: { x: 1, y: 2, width: 30, height: 20 } }, texts: {}, viewport: VP, open: [] }) + ')');
    pick('title');
    let release!: (v: unknown) => void;
    t.answers.shareSelection = () => new Promise(r => release = r);
    const pending = t.run('shareSelection()');
    pick('cta');
    assert.equal(t.get('shared'), null);
    release({ ok: true, selection: 'sel-old-title' });
    await pending;
    await t.settle();
    assert.equal(t.get('selection.payload.element'), cta);
    assert.equal(t.get('shared.payload.element'), title, '현재 선택과 다른 옛 공유 응답을 받아들였다');
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: cta, property: 'padding-top', value: '18px' } }]));
    await t.run('refresh()');
    await t.agent({ type: 'ready', m: { measured: {}, texts: {}, viewport: VP, open: [] } });
    await t.answerMeasure({ cta: { x: 20, y: 300, width: 140, height: 50 } });
    const report = t.calls.filter(c => c.method === 'reportMeasurement').at(-1)!;
    assert.equal(report.params.selection, 'sel-old-title');
    assert.deepEqual(Object.keys(report.params.payload.measured), [cta], '제목 선택 id에 버튼의 측정을 보낸다');
  } finally { await t.w.storage.close(); }
});

test('F1b: 옛 측정의 응답을 기다리다 새 선택을 공유하면 옛 요소 측정을 새 선택 id로 보낸다', async () => {
  const t = await setup();
  try {
    await t.agent({ type: 'ready', m: { measured: {}, texts: {}, viewport: VP, open: [] } });
    const title = t.idOf('title'), cta = t.idOf('cta');
    const pick = (key: string) => t.run('onPick(' + JSON.stringify([key]) + ',' + JSON.stringify({ measured: { [key]: { x: 1, y: 2, width: 30, height: 20 } }, texts: {}, viewport: VP, open: [] }) + ')');
    pick('title');
    await t.press(t.side(), '선택과 말을 보내기');
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: title, property: 'font-size', value: '36px' } }]));
    await t.run('refresh()');
    await t.agent({ type: 'ready', m: { measured: {}, texts: {}, viewport: VP, open: [] } });
    const req = t.toAgent.filter(m => m.type === 'measure').at(-1)!;
    assert.deepEqual(req.keys, ['title']);
    pick('cta');
    await t.press(t.side(), '선택과 말을 보내기');
    assert.equal(t.get('shared.id'), 'sel2');
    await t.answerMeasure({ title: { x: 20, y: 400, width: 300, height: 80 } });
    const report = t.calls.filter(c => c.method === 'reportMeasurement').at(-1)!;
    assert.equal(t.get('selection.payload.element'), cta);
    assert.equal(report.params.selection, 'sel2');
    assert.deepEqual(Object.keys(report.params.payload.measured), [title], '버튼 선택 id에 제목의 측정을 보낸다');
  } finally { await t.w.storage.close(); }
});

`;

const transient = path.join(dir, '.sol-review-' + randomUUID() + '.test.ts');
try {
  fs.writeFileSync(transient, prefix + cases);
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', transient], { cwd: root, stdio: 'inherit', windowsHide: true });
  process.exitCode = await new Promise<number>((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally { fs.unlinkSync(transient); }
