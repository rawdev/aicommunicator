import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importViaCore } from '../../../packages/cli/src/transfer.ts';
import type { ReferenceImage, Shot } from '../src/draw.js';
import { transferReferenceLinks } from '../tools/link-reference-images.mts';
import { openBrowser, openCore, type Any } from './open.mts';

const [archive, from, to, probe, adjustments] = process.argv.slice(2);
assert.ok(archive && from && to, 'Pass a local work archive, the 2D and 3D screen IDs, optional comma-separated cut numbers, and optional JSON overrides');
const two = fileURLToPath(new URL('../../rawdev-2d-storyboard/', import.meta.url));
const core = await openCore('reference-copy', { empty: true, prepare(home) {
  const plugin = path.join(path.dirname(home), 'plugin-rawdev.2d-storyboard');
  fs.mkdirSync(plugin);
  for (const name of ['manifest.json', 'dist', 'ui']) fs.cpSync(path.join(two, name), path.join(plugin, name), { recursive: true });
} });
let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
try {
  const imported = await importViaCore(core.url, core.human, 'Default', archive, false);
  assert.equal(imported.works.length, 1);
  const document = imported.works[0].id;
  async function api<T = Any>(route: string, value?: object): Promise<T> {
    const res = await fetch(`${core.url}/api/documents/${encodeURIComponent(document)}/${route}`, {
      headers: { authorization: `Bearer ${core.human}`, ...(value ? { 'content-type': 'application/json' } : {}) },
      ...(value ? { method: 'POST', body: JSON.stringify(value) } : {}),
    });
    const body = await res.json() as T & { ok?: boolean; summary?: string };
    assert.ok(res.ok && body.ok !== false, body.summary ?? `${route}: ${res.status}`);
    return body;
  }
  const data = async (instance: string) => {
    const result = await api(`concept?instance=${instance}`);
    return result.withOthers ?? result.body;
  };
  const before = await data(to);
  const source = await data(from);
  const overrides = adjustments ? JSON.parse(fs.readFileSync(adjustments, 'utf8')) as Record<string, ReferenceImage[]> : {};
  const args = { url: core.url, human: core.human, document, from, to, overrides };
  const planned = await transferReferenceLinks(args);
  console.log(JSON.stringify({ copied: true, shots: before.shots.length, duration: before.length, sourceShots: source.shots.length, sourceFrames: source.frames.length, planned }));
  assert.ok(planned.cuts > 0);
  const written = await transferReferenceLinks({ ...args, apply: true });
  assert.equal(written.cuts, planned.cuts);
  const after = await data(to);
  assert.deepEqual(after.shots.map(({ references: _refs, ...cut }: Shot) => cut), before.shots);
  assert.deepEqual(await data(from), source);
  const has = after.shots.filter((shot: Shot) => shot.references?.some(({ file }) => file));
  assert.equal(has.length, written.cuts);
  assert.equal((await transferReferenceLinks(args)).cuts, 0, 'running the import again preserves existing cut anchors');
  const now = await api(`concept?instance=${to}`);
  if (now.editing?.id !== to) await api('switch', { to, base: now.base });

  browser = await openBrowser({ ...core, doc: document }, { flags: (process.env.AIC_CHECK_BROWSER_FLAGS ?? '').split(' ').filter(Boolean) });
  const b = browser;
  await b.open();
  await b.alone(1100, 740);
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('#references:not([hidden])'))`), 'reference panel');
  const chooseCut = async (cut: Shot) => {
    await b.frame(`document.querySelector('.cut[data-shot="${cut.id}"] .go').click()`);
    const first = cut.references?.find(({ t }) => t === 0)?.file ?? '';
    await b.waitFor(() => b.frame(`document.querySelector('#references').dataset.file === ${JSON.stringify(first)}`), `cut ${cut.id} reference`);
    if (first) await b.waitFor(() => b.frame(`Boolean(document.querySelector('.ref-picture img')?.naturalWidth)`), `cut ${cut.id} loaded pixels`);
  };
  const cuts = probe ? probe.split(',').map(Number).map((n) => after.shots[n - 1] as Shot & { start: number }) : has.slice(0, 4);
  for (const cut of cuts) await chooseCut(cut);
  for (const cut of [...cuts].reverse()) await chooseCut(cut);
  const pairs = cuts.slice(0, -1).map((cut: Shot, i: number) => [cut, cuts[i + 1]] as const).filter(([cut, next]: readonly [Shot, Shot]) => {
    return after.shots[after.shots.findIndex((item: Shot) => item.id === cut.id) + 1]?.id === next.id && cut.references?.[0]?.file !== next.references?.[0]?.file;
  });
  for (const [cut, next] of pairs) {
    await chooseCut(cut);
    await b.press('#play-all');
    await b.waitFor(() => b.frame(`Boolean(document.querySelector('.cut[data-shot="${next.id}"].on')) && document.querySelector('#references').dataset.file === ${JSON.stringify(next.references?.find(({ t }: ReferenceImage) => t === 0)?.file ?? '')}`), `playback transitions into ${next.id}`, 20_000);
    await b.press('#time .ic');
  }
  console.log(JSON.stringify({ verified: cuts.map((cut: Shot & { start: number }) => ({ index: after.shots.findIndex((item: Shot) => item.id === cut.id) + 1, start: cut.start, references: cut.references })), playbackBoundaries: pairs.length }));
  const early = before.shots[0] as Shot;
  const base = (await api(`concept?instance=${to}`)).base;
  await api('operations', { requestId: 'reference-copy-resize-earlier-cut', base, instance: to, steps: [{ op: 'shot.set', input: { id: early.id, length: early.length + .5 } }] });
  const resized = await data(to);
  for (const cut of cuts) {
    const same = resized.shots.find((item: Shot) => item.id === cut.id);
    assert.deepEqual(same.references, cut.references);
    if (cut.id !== early.id) assert.equal(same.start, Math.round((cut.start + .5) * 10000) / 10000);
    await chooseCut(same);
  }
  await b.open();
  await b.alone(1100, 740);
  await chooseCut(cuts.at(-1)!);
  console.log('The copied work retained its 2D source and cut IDs. Imported references displayed in both directions and after resizing and reopening.');
} finally {
  await browser?.close();
  await core.close();
}
