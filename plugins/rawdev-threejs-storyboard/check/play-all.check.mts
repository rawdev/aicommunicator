import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser, openCore, sleep } from './open.mts';

const packageDir = process.env.AIC_CHECK_PLUGIN_DIR;
const core = await openCore('play-all', { empty: true, prepare(home) {
  if (!packageDir) return;
  for (const file of ['manifest.json', 'dist/logic.js', 'ui/index.html']) {
    fs.copyFileSync(path.join(packageDir, file), path.join(home, file));
  }
} });
let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
try {
  browser = await openBrowser(core, { flags: (process.env.AIC_CHECK_BROWSER_FLAGS ?? '').split(' ').filter(Boolean) });
  const b = browser;
  await b.open();
  await b.alone(900, 650);
  assert.equal(await b.frame(`document.querySelector('#play-all').disabled`), true);
  const created = await core.apply(['First', 'Middle', 'Last'].map((name, i) => ({
    op: 'shot.add', as: `$cut${i}`, input: { name, action: `Text for ${name}`, length: 1.2 },
  })), { done: true });
  const ids = ['0', '1', '2'].map((i) => created.ids[`$cut${i}`]);
  const selected = () => b.frame(`document.querySelector('#cuts .cut.on')?.dataset.shot`);
  const playing = () => b.frame(`document.querySelector('#time .ic').title === 'Pause (Space)'`);
  const time = () => b.frame(`document.querySelector('#time .clock b').textContent`);
  await b.waitFor(() => b.frame(`!document.querySelector('#play-all').disabled && document.querySelectorAll('#cuts .cut').length === 3`), 'the Play all button is enabled');
  await b.press(`.cut[data-shot="${ids[1]}"] .go`);
  assert.equal(await selected(), ids[1]);
  const lateInCut = await b.frame(`(() => {
    const rect = document.querySelector('#lanes .lane .inner').getBoundingClientRect();
    return { x: rect.left + rect.width * .75, y: rect.top + rect.height / 2 };
  })()`);
  await b.click(lateInCut);
  assert.ok(Number(await time()) > .75, 'scrub into the selected cut');
  await b.press('#play-all');
  assert.equal(await selected(), ids[1]);
  assert.equal(await playing(), true);
  assert.ok(Number(await time()) < .6, 'playback starts at the beginning of the selected cut');
  await b.press('#play-all');
  await b.press('#time .ic');
  const pausedAt = await time();
  await sleep(300);
  assert.equal(await time(), pausedAt);
  assert.equal(await playing(), false);
  await b.press('#time .ic');
  await b.waitFor(async () => (await selected()) === ids[2] && (await playing()), 'playback advances to the last cut');
  await b.waitFor(async () => !(await playing()) && (await time()) === '1.20', 'playback stops at the end of the last cut');

  await b.press(`.cut[data-shot="${ids[0]}"] .go`);
  await b.press('#play-all');
  await b.waitFor(async () => (await selected()) === ids[0] && (await playing()), 'playback can still start from the first cut');
  await b.waitFor(async () => (await selected()) === ids[1] && (await playing()), 'the first cut advances to the middle cut');

  await b.press(`.cut[data-shot="${ids[1]}"] .go`);
  await b.press('#time .ic');
  await b.waitFor(async () => !(await playing()) && (await time()) === '1.20', 'single-cut playback still stops on its own');
  assert.equal(await selected(), ids[1]);
  assert.deepEqual(b.problems, []);
  console.log('Play all passed: starts from the selected or first cut, advances to the end, pauses and resumes, and leaves single-cut playback available.');
} finally {
  await browser?.close();
  await core.close();
}
