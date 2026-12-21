import assert from 'node:assert/strict';
import { openBrowser, openCore, type Any } from './open.mts';

const core = await openCore('references', { empty: true });
let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
try {
  const result = await core.apply(['First', 'Gap', 'Last'].map((name, index) => ({ op: 'shot.add', as: `$cut${index}`, input: { name, length: 1.4 } })), { done: true });
  const [first, gap, last] = ['0', '1', '2'].map((i) => result.ids[`$cut${i}`]);
  browser = await openBrowser(core, { flags: (process.env.AIC_CHECK_BROWSER_FLAGS ?? '').split(' ').filter(Boolean) });
  const b = browser;
  await b.open();
  await b.alone(1100, 740);
  const board = async () => {
    const current = await core.person(`concept?instance=${core.instance}`);
    return current.withOthers ?? current.body;
  };
  let sequence = 0;
  const apply = async (steps: object[]) => {
    const { base } = await core.person(`concept?instance=${core.instance}`);
    const response = await core.person('operations', { instance: core.instance, base, requestId: `reference-check-${++sequence}`, steps });
    assert.ok(response.ok, JSON.stringify(response).slice(0, 600));
    return response;
  };
  const file = () => b.frame(`document.querySelector('#references').dataset.file`);
  const shot = (id: string) => b.frame(`document.querySelector('.cut[data-shot="${id}"] .go').click()`);
  const playhead = async (local: number, length: number) => {
    const point = await b.frame(`(() => { const rect = document.querySelector('#lanes .lane .inner').getBoundingClientRect(); return {x: rect.left + (rect.width * ${local / length}), y: rect.top + rect.height / 2}; })()`);
    await b.click(point);
  };

  await shot(first);
  await b.press('[data-tool="references"]');
  assert.match(await b.frame(`document.querySelector('#ref-add').title`), /start showing it at the playhead/);
  assert.match(await b.frame(`document.querySelector('#ref-replace').parentElement.title`), /existing reference image/);
  async function upload(button: string, color: string) {
    await b.press(button);
    await b.frame(`(() => {
    const input = document.querySelector('#ref-image-input');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d');
    context.fillStyle = ${JSON.stringify(color)};
    context.fillRect(0, 0, 24, 24);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'reference.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  }
  await upload('#ref-add', '#68a876');
  const firstFile = await b.waitFor(async () => (await board()).shots.find((cut: Any) => cut.id === first).references?.[0]?.file, 'file connected from the screen') as string;
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('.ref-picture img')?.naturalWidth)`), 'reference pixels');
  await b.press('#ref-open-original');
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('dialog[open] img')?.naturalWidth)`), 'original image in the viewer');
  await b.press('dialog[open] button');
  await upload('#ref-replace', '#527cad');
  const reference = await b.waitFor(async () => {
    const entry = (await board()).shots.find((cut: Any) => cut.id === first).references?.[0];
    return entry?.file !== firstFile && entry?.t === 0 && entry.file;
  }, 'image replaced in place') as string;
  assert.ok((await core.person('files')).files.some((item: Any) => item.id === firstFile));
  await apply([{ op: 'shot.references', input: { id: last, references: [{ t: .6, file: reference }] } }]);
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('[aria-label="Next reference"]:not(:disabled)'))`), 'next thumbnail');
  await b.press('#play-all');
  const disabledHint = await b.frame(`(() => {
    const button = document.querySelector('#ref-add');
    const rect = button.getBoundingClientRect();
    const hoverTarget = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { disabled: button.disabled, hoverTitle: hoverTarget.closest('.ref-upload-hint')?.title, tabIndex: hoverTarget.closest('.ref-upload-hint')?.tabIndex };
  })()`);
  assert.deepEqual(disabledHint, { disabled: true, hoverTitle: 'Pause playback to edit reference images.', tabIndex: 0 });
  await b.waitFor(async () => (await file()) === '' && await b.frame(`Boolean(document.querySelector('.cut[data-shot="${gap}"].on'))`), 'empty cut clears image during playback');
  await b.waitFor(async () => (await file()) === reference && await b.frame(`Boolean(document.querySelector('.cut[data-shot="${last}"].on'))`), 'image starts midway through last cut');
  await b.waitFor(() => b.frame(`document.querySelector('#time .ic').title === 'Play (Space)'`), 'end of playback');
  await playhead(.2, 1.4);
  assert.equal(await file(), '', 'scrub before the image start');
  await playhead(.9, 1.4);
  assert.equal(await file(), reference);
  await b.frame(`(() => {
    document.querySelector('#references details').open = true;
    document.querySelector('.ref-entry input').value = '0.7';
    document.querySelector('.ref-entry button').click();
  })()`);
  assert.match(await b.frame(`document.querySelector('.ref-entry input').title`), /Seconds after the start of this cut/);
  await b.waitFor(async () => (await board()).shots.find((cut: Any) => cut.id === last).references?.[0]?.t === .7, 'moved reference start');
  await b.frame(`Array.from(document.querySelectorAll('#references button')).find((button) => button.textContent === 'Pin image').click()`);
  await shot(gap);
  assert.equal(await file(), reference);
  await b.frame(`Array.from(document.querySelectorAll('#references button')).find((button) => button.textContent === 'Follow playhead').click()`);
  assert.equal(await file(), '');
  await shot(first);
  await b.press('#repeat-playback');
  await b.press('#time .ic');
  await b.waitFor(() => b.frame(`Number(document.querySelector('#time .clock b').textContent) >= 1`), 'first repeat pass');
  await b.waitFor(() => b.frame(`Number(document.querySelector('#time .clock b').textContent) < .4 && document.querySelector('#time .ic').title === 'Pause (Space)'`), 'repeat wraps the playhead');
  assert.equal(await file(), reference);
  await b.press('#time .ic');
  await b.press('#repeat-playback');

  const split = await apply([{ op: 'shot.split', as: '$right', input: { id: last, t: .8 } }]);
  const right = split.ids.$right;
  assert.deepEqual((await board()).shots.find((cut: Any) => cut.id === right).references, [{ t: 0, file: reference }]);
  await apply([{ op: 'shot.set', input: { id: last, length: .5 } }, { op: 'shot.order', input: { ids: [right], after: null } }]);
  const shortened = (await board()).shots.find((cut: Any) => cut.id === last);
  assert.equal(shortened.length, .5);
  assert.deepEqual(shortened.references, [{ t: .7, file: reference }]);
  await b.waitFor(() => b.frame(`document.querySelector('#cuts .cut').dataset.shot === '${right}'`), 'reordered cut');
  await shot(last);
  assert.equal(await file(), '');
  await b.waitFor(() => b.frame(`document.querySelector('.ref-entries').textContent.includes('past cut end')`), 'shortened cut retains an unavailable start warning');
  await b.open();
  await b.alone(1100, 740);
  await shot(right);
  await b.waitFor(async () => (await file()) === reference && await b.frame(`Boolean(document.querySelector('.ref-picture img')?.naturalWidth)`), 'reference follows the cut after reopening');
  await apply([{ op: 'shot.remove', input: { id: right } }]);
  assert.ok((await core.person('files')).files.some((item: Any) => item.id === reference), 'deleting a cut preserves original work files');
  assert.deepEqual(b.problems, []);
  console.log('Reference images passed: add, replace, retime, play, gap, scrub, pin, repeat, split, shorten, reorder, reopen, and delete.');
} finally {
  await browser?.close();
  await core.close();
}
