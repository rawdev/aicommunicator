// 외부 결과 메모(032 8절, 11절, 21절). 플러그인이 없는 도구의 결과를 코어 메모로 남긴다. 그림은 blob 이고 record 와 원인에는
// digest 만 남는다. 형식과 크기 검사는 코어가 하고, 고치기는 외부 결과를 그대로 둔다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { GenerationStartOk } from '@aic/protocol';
import { Generations, MEMO_DATA_VERSION, MEMO_IMAGE_MAX_BYTES, sniffImage } from '../../packages/core/src/index.ts';
import { fail, ok, sample, world, type World } from './helpers.ts';

/** 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64');
/** 그 형식의 첫 바이트를 단 n 바이트. 내용 검사는 첫 바이트만 본다. */
const shaped = (head: number[], n: number) => Buffer.concat([Buffer.from(head), Buffer.alloc(n - head.length, 7)]);

const add = (w: World, base: string, external: unknown, text = '바깥 도구의 결과') => w.apply(w.ai, base, [{ op: 'core.memo.add', as: '$m', input: { text, external } }]);
const contentOf = (w: World, id: string) => w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content as any);

test('외부 결과의 그림은 그 저장 작업의 blob 이고, 메모 record 와 원인(cause.ops)에는 digest 와 형식과 크기만 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(await add(w, s.rev, { tool: 'Midjourney', link: 'https://example.com/a', note: '수채화 시안', image: { mediaType: 'image/png', data: b64(PNG) } }));
  const memo = r.ids.$m;
  assert.deepEqual(await contentOf(w, memo), {
    text: ['바깥 도구의 결과'],
    external: { tool: 'Midjourney', link: 'https://example.com/a', note: '수채화 시안', image: { mediaType: 'image/png', digest: sha(PNG), size: PNG.length } },
  });
  const stored = await w.tx(async (t) => ({ bytes: await t.blobBytes(sha(PNG)), rev: await t.revision(r.revision), changes: await t.changesOf(r.revision) }));
  assert.ok(stored.bytes && stored.bytes.equals(PNG), '그림 바이트가 그대로 blob 에 있다');
  const cause = JSON.stringify(stored.rev!.cause);
  assert.ok(!cause.includes(b64(PNG)), '원인에 그림 바이트가 없다');
  assert.match(cause, new RegExp(sha(PNG)));
  assert.ok(!JSON.stringify(stored.changes).includes(b64(PNG)));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('형식 검사: 선언과 다른 내용, svg, png 라고 한 html, 2MB 초과, base64 아님, http(s) 가 아닌 link, 모르는 칸은 거절하고 아무것도 남기지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const cases: Array<[unknown, string, string]> = [
    [{ tool: 'X', image: { mediaType: 'image/jpeg', data: b64(PNG) } }, 'INVALID_INPUT', 'image_content_mismatch'],
    [{ tool: 'X', image: { mediaType: 'image/svg+xml', data: b64('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') } }, 'INVALID_INPUT', 'image_type_unsupported'],
    [{ tool: 'X', image: { mediaType: 'text/html', data: b64('<html><script>alert(1)</script></html>') } }, 'INVALID_INPUT', 'image_type_unsupported'],
    [{ tool: 'X', image: { mediaType: 'image/png', data: b64('<html><script>alert(1)</script></html>') } }, 'INVALID_INPUT', 'image_content_mismatch'],
    [{ tool: 'X', image: { mediaType: 'image/png', data: b64(shaped([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], MEMO_IMAGE_MAX_BYTES + 1)) } }, 'RESOURCE_LIMIT', 'image_too_large'],
    [{ tool: 'X', image: { mediaType: 'image/png', data: '@@@@' } }, 'INVALID_INPUT', 'image_data_invalid'],
    [{ tool: 'X', link: 'javascript:alert(1)' }, 'INVALID_INPUT', 'external_link_invalid'],
    [{ tool: 'X', link: 'data:text/html,<script>alert(1)</script>' }, 'INVALID_INPUT', 'external_link_invalid'],
    [{ tool: '' }, 'INVALID_INPUT', 'external_invalid'],
    [{ tool: 'X', script: 'x' }, 'INVALID_INPUT', 'external_invalid'],
    [{ tool: 'X', image: { mediaType: 'image/png', data: b64(PNG), url: 'https://x' } }, 'INVALID_INPUT', 'external_invalid'],
  ];
  for (const [external, code, reason] of cases) fail(await add(w, s.rev, external), code, reason);
  assert.equal(await w.latest(), s.rev, '거절된 요청은 revision 을 남기지 않는다');
  // 정확히 2MB 는 받는다. 네 형식 모두 첫 바이트로 알아본다
  const jpeg = shaped([0xff, 0xd8, 0xff, 0xe0], MEMO_IMAGE_MAX_BYTES);
  ok(await add(w, s.rev, { tool: 'X', image: { mediaType: 'image/jpeg', data: b64(jpeg) } }));
  assert.equal(sniffImage(shaped([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 10)), 'image/gif');
  assert.equal(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(sniffImage(Buffer.from('<svg/>')), null);
});

test('그림을 넣은 요청이 뒤에서 거절되면 그 저장 작업의 blob 도 남지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const other = shaped([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 64);
  fail(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', input: { text: '그림', external: { tool: 'X', image: { mediaType: 'image/png', data: b64(other) } } } },
      { op: 'core.memo.remove', input: { memo: 'memo99' } },
    ]),
    'TARGET_NOT_FOUND',
  );
  assert.equal(await w.tx((t) => t.blobBytes(sha(other))), null);
});

test('external 이 있으면 글을 비울 수 있다. external 없는 빈 글은 그대로 거절된다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { external: { tool: 'Figma', link: 'http://figma.example/f/1' } } }]));
  assert.deepEqual(await contentOf(w, r.ids.$m), { text: [], external: { tool: 'Figma', link: 'http://figma.example/f/1' } });
  fail(await w.apply(w.ai, r.revision, [{ op: 'core.memo.add', input: { text: '  ' } }]), 'INVALID_INPUT');
});

test('고치기(core.memo.update)는 글만 바꾸고 외부 결과를 그대로 둔다. external 을 주면 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(await add(w, s.rev, { tool: 'Midjourney', image: { mediaType: 'image/png', data: b64(PNG) } }));
  const memo = r.ids.$m;
  const before = (await contentOf(w, memo)).external;
  const u = ok(await w.apply(w.ai, r.revision, [{ op: 'core.memo.update', input: { memo, text: '고친 글' } }]));
  assert.deepEqual(await contentOf(w, memo), { text: ['고친 글'], external: before });
  ok(await w.apply(w.ai, u.revision, [{ op: 'core.memo.update', input: { memo, text: '' } }]));
  assert.deepEqual((await contentOf(w, memo)).external, before, '외부 결과 메모는 글을 비워도 된다');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.update', input: { memo, text: 'x', external: { tool: 'Y' } } }]), 'INVALID_INPUT', 'external_not_editable');
  // 보통 메모를 고쳐도 external 이 생기지 않는다
  const plain = ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', as: '$p', input: { text: '보통 메모' } }]));
  ok(await w.apply(w.ai, plain.revision, [{ op: 'core.memo.update', input: { memo: plain.ids.$p, text: '보통 메모 고침' } }]));
  assert.deepEqual(await contentOf(w, plain.ids.$p), { text: ['보통 메모 고침'] });
});

test('AI 읽기 글에는 외부 결과와 링크, 그림의 형식과 크기와 digest 가 나오고 그림 바이트는 없다. 재료 글에는 "그림 있음" 만 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(await add(w, s.rev, { tool: 'Midjourney', link: 'https://example.com/a', image: { mediaType: 'image/png', data: b64(PNG) } }, `[장면 1](${s.$장면1}) 의 그림`));
  // 글 전체는 메모 칸을 고른 read_concept 다. 고르지 않으면 메모의 처음만이다(rawdev 2026-12-09)
  const read = await w.reads.readConcept(w.ai, null, null, { memos: 'all' });
  const line = read.text.split('\n').find((l) => l.startsWith(`- (${r.ids.$m})`))!;
  assert.equal(line, `- (${r.ids.$m}) [장면 1](${s.$장면1}) 의 그림 [External result: Midjourney, link https://example.com/a, has a picture (image/png, ${PNG.length} bytes, digest ${sha(PNG)})]`);
  assert.ok(!read.text.includes(b64(PNG)));
  assert.deepEqual(read.memos.find((m) => m.id === r.ids.$m)!.external, { tool: 'Midjourney', link: 'https://example.com/a', image: { mediaType: 'image/png', digest: sha(PNG), size: PNG.length } });
  const g = (await new Generations(w.engine, w.reads).begin(w.ai, { requestId: 'g1', base: r.revision, scope: [s.$장면1], medium: 'text' })) as GenerationStartOk;
  assert.equal(g.ok, true, JSON.stringify(g));
  assert.ok(g.material.includes(`(${r.ids.$m}) [장면 1](${s.$장면1}) 의 그림 [External result: Midjourney, link https://example.com/a, has a picture]`), g.material);
  assert.ok(!g.material.includes(sha(PNG)) && !g.material.includes(b64(PNG)), '재료 글에는 그림의 digest 와 바이트가 없다');
  // 변경 목록의 요약에도 외부 결과가 보인다
  assert.match((await w.reads.readChanges(w.ai)).text, /external result: Midjourney, has a picture/);
});

test('메모 데이터 버전 2 를 읽기 응답과 describe_document 에 알린다. external 이 없는 옛 모양의 메모는 그대로 읽힌다', async () => {
  const w = await world();
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', input: { text: '옛 모양' } }]));
  const memos = await w.reads.readMemos(w.human);
  assert.equal(memos.memoDataVersion, MEMO_DATA_VERSION);
  assert.equal(MEMO_DATA_VERSION, 2);
  assert.equal(memos.memos[0].display, '옛 모양');
  assert.equal(memos.memos[0].external, undefined);
  assert.equal((await w.reads.describeDocument(w.ai)).memoDataVersion, 2);
});
