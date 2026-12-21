import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readZipEntry } from '../../../packages/core/src/store/bundle.ts';
import { mp4Open } from '../src/mp4.js';
import { openBrowser, openCore, type Any } from './open.mts';

const core = await openCore('video-package', { empty: true });
let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
try {
  const camera = { from: [4, 3, 6], target: [0, 1, 0], fov: 42 };
  const seeded = await core.apply([
    { op: 'prop.add', input: { shape: 'box', size: [2, 2, 2], position: [0, 1, 0] } },
    { op: 'shot.add', as: '$first', input: { name: 'Opening', length: 1.2, camera, action: 'Track slowly toward the opening.' } },
    { op: 'shot.add', as: '$next', input: { name: 'Landing', length: 1.4, camera, action: 'Hold on the arrival.' } },
  ], { done: true });
  const [first, next] = [seeded.ids.$first, seeded.ids.$next];
  const folder = await core.person('folder/default', {});
  assert.ok(folder.ok);
  browser = await openBrowser(core, { flags: (process.env.AIC_CHECK_BROWSER_FLAGS ?? '').split(' ').filter(Boolean) });
  const b = browser;
  await b.open();
  await b.alone(1100, 740);
  const original = new Map<string, Buffer>();
  for (const [index, color] of ['#4269b8', '#85a659'].entries()) {
    const data = await b.frame(`(() => {
      const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 72;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = ${JSON.stringify(color)}; ctx.fillRect(0, 0, 96, 72);
      return canvas.toDataURL().split(',')[1];
    })()`);
    const bytes = Buffer.from(data, 'base64');
    const res = await fetch(`${core.url}/api/documents/${core.doc}/files?name=reference-${index + 1}.png&instance=${core.instance}`, {
      method: 'POST', headers: {authorization: `Bearer ${core.human}`, 'content-type': 'application/octet-stream'}, body: bytes,
    });
    const info = await res.json() as Any;
    assert.ok(res.ok && info.ok, info.summary);
    original.set(info.file.id, bytes);
  }
  const [a, z] = original.keys();
  const { base } = await core.person(`concept?instance=${core.instance}`);
  const applied = await core.person('operations', { requestId: 'seed-package-references', base, instance: core.instance, steps: [{ op: 'scene.references', input: { cuts: [
    { id: first, references: [{ t: 0, file: a }, { t: .65, file: z }] },
    { id: next, references: [{ t: .9, file: z }] },
  ] } }] });
  assert.ok(applied.ok, applied.summary);
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('#references:not([hidden])'))`), 'the seeded references');

  async function exportZip(profile: string, scope: 'all' | 'cut') {
    await b.press('[data-tool="export"]');
    assert.equal(await b.frame(`document.querySelector('[data-export="video-package"]').disabled`), false);
    await b.press('[data-export="video-package"]');
    await b.frame(`(() => {
      const profile = document.querySelector('[aria-label="Video tool profile"]');
      profile.value = ${JSON.stringify(profile)};
      profile.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[aria-label="Cuts to export"]').value = ${JSON.stringify(scope)};
    })()`);
    await b.press('#video-package [data-package-save]');
    assert.equal(await b.frame(`document.querySelector('#video-package').open`), false);
    const name = `Video inputs - ${profile}${scope === 'cut' ? ' - cut 1' : ''}.zip`;
    const found = await b.waitFor(async () => {
      const error = await b.frame(`document.querySelector('#toast.bad:not([hidden])')?.textContent`);
      const file = (await core.person('files')).files.find((item: Any) => item.fileName === name);
      return error || file ? { error, file } : null;
    }, `the ${profile} archive`, 90000);
    assert.ok(found);
    assert.ok(found.file && !found.error, found.error);
    const file = found.file;
    await b.waitFor(() => b.frame(`document.querySelector('#making').hidden`), 'export finishes saving');
    const response = await fetch(`${core.url}/api/documents/${core.doc}/files/${file.id}`, { headers: { authorization: `Bearer ${core.human}` } });
    assert.ok(response.ok);
    const zip = path.join(core.work, `${profile}.zip`);
    fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
    return {
      manifest: JSON.parse((await readZipEntry(zip, 'storyboard.json'))!.toString()) as Any,
      file: (member: string) => readZipEntry(zip, member),
    };
  }

  const runway = await exportZip('runway', 'all');
  assert.deepEqual(runway.manifest.cuts.map((item: Any) => [item.id, item.start, item.duration]), [[first, 0, 1.2], [next, 1.2, 1.4]]);
  assert.equal(runway.manifest.originals.length, 2);
  for (const item of runway.manifest.originals) assert.deepEqual(await runway.file(item.path), original.get(item.id));
  assert.equal(runway.manifest.cuts[0].videoInputs.generationSeconds, 2);
  assert.deepEqual(Object.keys(runway.manifest.cuts[0].videoInputs.images), ['first']);
  assert.equal(runway.manifest.cuts[1].videoInputs.images.first, null);
  const upload = (await runway.file(runway.manifest.cuts[0].videoInputs.images.first))!;
  assert.deepEqual([upload.readUInt32BE(16), upload.readUInt32BE(20)], [1280, 720]);
  assert.equal((await runway.file(runway.manifest.cuts[0].prompt))?.toString(), 'Track slowly toward the opening.');
  const overview = await mp4Open(new Blob([new Uint8Array((await runway.file(runway.manifest.storyboard.path))!)]));
  assert.ok(Math.abs(overview.duration - 2.6) < .05);

  const veo = await exportZip('veo', 'cut');
  assert.equal(veo.manifest.cuts.length, 1);
  assert.equal(veo.manifest.cuts[0].videoInputs.generationSeconds, 4);
  assert.ok(await veo.file(veo.manifest.cuts[0].videoInputs.images.last));

  const general = await exportZip('general', 'cut');
  assert.deepEqual(await general.file(general.manifest.cuts[0].videoInputs.images.last), original.get(z));

  const fireflyFrames = await exportZip('firefly-frames', 'cut');
  assert.equal(fireflyFrames.manifest.cuts[0].videoInputs.generationSeconds, 5);
  assert.ok(await fireflyFrames.file(fireflyFrames.manifest.cuts[0].videoInputs.images.first));
  assert.ok(await fireflyFrames.file(fireflyFrames.manifest.cuts[0].videoInputs.images.last));
  assert.equal(fireflyFrames.manifest.cuts[0].videoInputs.motion, null);

  const firefly = await exportZip('firefly-motion', 'cut');
  assert.deepEqual(firefly.manifest.cuts[0].videoInputs.images, {});
  const motion = await mp4Open(new Blob([new Uint8Array((await firefly.file(firefly.manifest.cuts[0].videoInputs.motion))!)]));
  assert.ok(Math.abs(motion.duration - 5) < .05);
  const saved = await core.person(`concept?instance=${core.instance}`);
  const body = saved.withOthers ?? saved.body;
  assert.deepEqual(body.shots.map((shot: Any) => shot.length), [1.2, 1.4]);
  assert.equal(body.outputs.filter((output: Any) => output.format === 'zip').length, 5);
  console.log('Video packages passed: original stills, full MP4, per-cut files and all five profiles.');
} finally {
  await browser?.close();
  await core.close();
}
