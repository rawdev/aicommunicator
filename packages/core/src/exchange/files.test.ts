// 데이터 파일(files.ts). 켤 때와 끌 때 비우기, 하루 지난 파일 지우기(함께 둔 그림 포함), 차례 번호, 다른 작업, 임시 폴더를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExchangeData } from '@aic/plugin-sdk';
import type { AicError } from '../engine/engine.ts';
import { DataFiles, type DataMeta } from './files.ts';

const DATA: ExchangeData = { shape: 'list', fields: {}, items: [{ id: 'a' }] };
const meta = (id: string, document = 'doc-1'): DataMeta => ({
  id,
  document,
  participant: 'ai-1',
  instance: 'p1',
  plugin: 'aic.x',
  revision: 'h3',
  scope: null,
  shape: 'list',
  createdAt: new Date(0).toISOString(),
  overlaid: [],
  sidecars: {},
});
const notFound = async (p: Promise<unknown>) => {
  await assert.rejects(p, (e: AicError) => e.reason === 'data_not_found' && e.code === 'TARGET_NOT_FOUND');
};

test('켤 때와 끌 때 폴더를 비운다. 번호는 차례이고 파일이 있는 번호는 건너뛴다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-data-files-'));
  try {
    fs.writeFileSync(path.join(dir, 'data-1.json'), '{}');
    fs.writeFileSync(path.join(dir, 'left.txt'), 'x');
    const files = new DataFiles({ dir });
    await files.open();
    assert.deepEqual(fs.readdirSync(dir), [], '켤 때 비운다');
    fs.writeFileSync(path.join(dir, 'data-1.json'), '{}');
    assert.equal(await files.nextId(), 'data-2', '파일이 있는 번호는 건너뛴다');
    await files.write(meta('data-2'), DATA);
    assert.equal((await files.read('data-2', 'doc-1')).meta.id, 'data-2');
    await notFound(files.read('data-2', 'doc-9'));
    await notFound(files.read('data-7', 'doc-1'));
    await notFound(files.read('../data-2', 'doc-1'));
    await files.close();
    assert.deepEqual(fs.readdirSync(dir), [], '끌 때 비운다');
    assert.ok(fs.existsSync(dir), 'data 폴더의 exchange/ 는 남긴다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('마지막으로 쓴 뒤 하루가 지나면 데이터 파일과 함께 둔 그림을 지운다. 들일 때 시각을 고치면 남는다. 데이터 파일이 없는 새 그림은 남긴다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-data-files-'));
  let clock = Date.now();
  try {
    const files = new DataFiles({ dir, now: () => clock });
    await files.open();
    for (const id of ['data-1', 'data-2']) {
      const side = await files.sidecarPath(id, 0, 'png');
      fs.writeFileSync(side.file, 'png');
      await files.write({ ...meta(id), sidecars: { picture: side.name } }, DATA);
    }
    clock += 20 * 3600_000;
    await files.touch('data-2');
    clock += 5 * 3600_000;
    // 쓰는 중인 그림(데이터 파일이 아직 없다). 그 시각은 지금이다
    const pending = await files.sidecarPath('data-3', 0, 'png');
    fs.writeFileSync(pending.file, 'png');
    fs.utimesSync(pending.file, new Date(clock), new Date(clock));
    assert.deepEqual(await files.sweep(), ['data-1']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['data-2.0.png', 'data-2.json', 'data-3.0.png']);
    // 하루가 지난 파일은 지우는 시계를 기다리지 않고 없는 것으로 본다
    clock += 23 * 3600_000;
    await notFound(files.read('data-2', 'doc-1'));
    await files.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('data 폴더가 없는 엔진은 처음 쓸 때 임시 폴더를 만들고 끌 때 지운다', async () => {
  const files = new DataFiles();
  const dir = await files.folder();
  assert.ok(dir.startsWith(fs.realpathSync(os.tmpdir())) || dir.startsWith(os.tmpdir()));
  await files.write(meta(await files.nextId()), DATA);
  assert.equal(fs.readdirSync(dir).length, 1);
  await files.close();
  assert.equal(fs.existsSync(dir), false);
});
