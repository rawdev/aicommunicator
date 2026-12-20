// Build the storyboard first, then run this with node --import tsx.
import assert from 'node:assert/strict';
import { TD, type MeshPart, type Vec3 } from '../src/draw.js';
import { openBrowser, openCore } from './open.mts';

const { objectFor, exportGlb, parse } = await import(String(new URL('../../rawdev-threejs-gameeditor/src/model.js', import.meta.url)));
const { sceneRows } = await import(String(new URL('../../rawdev-threejs-gameeditor/test/test-fixtures.mjs', import.meta.url)));
const T = await import(String(new URL('../../rawdev-threejs-gameeditor/node_modules/three/build/three.module.js', import.meta.url)));
// The game editor exporter normally runs in a browser.
class ArrayBufferReader {
  result: ArrayBuffer | null = null;
  onloadend?: () => void;
  readAsArrayBuffer(blob: Blob) { void blob.arrayBuffer().then((value) => { this.result = value; this.onloadend?.(); }); }
}
Object.assign(globalThis, { FileReader: ArrayBufferReader });
const rows = sceneRows();
rows[1].rotation = [17, -33, 12];
rows[1].scale = [-0.8, 1.3, 0.65];
const stage = new T.Group();
const cache = new Map();
for (const [i, row] of rows.entries()) stage.add(objectFor({ ...row, id: `obj${i}` }, new Map(), cache));
// Preview GLB can retain normalized integer coordinates from an imported model.
const quantized = stage.children[1].geometry;
const positions = quantized.getAttribute('position').array as Float32Array;
quantized.setAttribute('position', new T.BufferAttribute(Int16Array.from(positions, (p) => Math.round(p * 32767)), 3, true));
const bytes: ArrayBuffer = await exportGlb(stage);
const source = await parse(bytes);
source.updateMatrixWorld(true);

const core = await openCore('preview-glb', { empty: true });
try {
  const browser = await openBrowser(core, { flags: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    await browser.open();
    await browser.waitFor(() => browser.frame(`!document.querySelector('[data-tool="import"]').disabled`), 'Preview GLB toolbar button');
    const pickFile = (base64: string) => browser.frame(`(() => {
      const input = document.querySelector('#preview-glb');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(base64)}), c => c.charCodeAt(0))], 'scene.glb', { type: 'model/gltf-binary' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const state = async () => {
      const c = await core.person(`concept?instance=${core.instance}`);
      return c.withOthers ?? c.body;
    };
    await pickFile('AAAA');
    await browser.waitFor(() => browser.frame(`document.querySelector('#toast').textContent.includes('Could not import GLB')`), 'invalid GLB error');
    assert.equal((await state()).props.length, 0);
    await pickFile(Buffer.from(bytes).toString('base64'));
    await browser.waitFor(() => browser.frame(`/Imported 40 props/.test(document.querySelector('#toast').textContent)`), '40 imported props');
    const body = await state();
    assert.equal(body.props.length, rows.length);
    assert.equal(body.models.length, rows.length);
    const meshes: Record<string, MeshPart[]> = {};
    for (const model of body.models) {
      const res = await fetch(`${core.url}/api/documents/${core.doc}/files/${model.file}`, { headers: { authorization: `Bearer ${core.human}` } });
      assert.equal(res.ok, true);
      const mesh = TD.fileMesh(await res.text(), model, true);
      assert.ok(mesh, model.name);
      meshes[model.id] = mesh;
    }
    const ix = TD.index(body, meshes);
    const world = TD.worldAt(ix, null);
    for (const [i, row] of rows.entries()) {
      const prop = body.props.find((p: { name: string }) => p.name === row.name);
      assert.ok(prop, row.name);
      assert.equal(prop.shape, 'model');
      assert.deepEqual(prop.position, row.position.map((v: number) => v + 0));
      assert.deepEqual(prop.scale, row.scale);
      assert.ok(TD.qAngle(TD.qFrom(prop.rotation), TD.qFrom(row.rotation)) < 0.01, row.name);
      const matrix = world.props.get(prop.id)!;
      const bounds = new T.Box3();
      for (const part of meshes[prop.model]) {
        const { pos } = TD.unpackPart(part)!;
        for (let j = 0; j < pos.length; j += 3) {
          bounds.expandByPoint(new T.Vector3(...TD.mPoint(matrix, pos.slice(j, j + 3) as Vec3)));
        }
      }
      const root = source.children[i];
      const expectedBounds = new T.Box3().setFromObject(root, true);
      assert.ok(bounds.min.distanceTo(expectedBounds.min) < 0.002, row.name);
      assert.ok(bounds.max.distanceTo(expectedBounds.max) < 0.002, row.name);
      const colors: string[] = [];
      root.traverse((node: { isMesh?: boolean; material: { color: { getHexString(): string } } }) => {
        if (node.isMesh) colors.push('#' + node.material.color.getHexString());
      });
      assert.deepEqual(ix.models.get(prop.model)!.parts.map((p) => p.color), colors, row.name);
    }
    await browser.frame(`document.querySelector('[data-tool="list"]').click()`);
    await browser.waitFor(() => browser.frame(`document.querySelectorAll('#side [data-row^="pr"]').length === 40 && document.querySelector('#problem').hidden && document.querySelector('#card').hidden`), 'rendered models and listed props');
    console.log('Preview GLB opened in the storyboard: 40 visible props with matching transforms, mesh bounds and base colors.');
  } finally {
    await browser.close();
  }
} finally {
  await core.close();
}
