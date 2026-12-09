// 스토리 0.2.0 의 본문 문단(docs/ko/plugins/novel.md 3절에서 6절, 12절). 들이기(body.adopt)는 코어의 건네기를 거치지 않고
// 플러그인을 직접 불러 CallContext.artifact 를 흉내 내어 본다(novel.md 13절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, revisionSeq } from '@aic/protocol';
import { SNIPPET_MAX, textSnippet } from '@aic/plugin-sdk';
import { Generations, snapshotOf } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, story, world, type World } from '../conformance/helpers.ts';

const content = async (w: World, who: 'ai' | 'human', id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, who === 'ai' ? w.ai.participant : w.human.participant)).get(id)?.content)) as Record<string, any> | undefined;

/** 장면 1 에 문단 둘, 장면 2 에 표시가 든 문단 하나. */
async function withBody() {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'para.add', as: '$b1', input: { scene: s.$장면1, text: '역 앞은 눈이었다. [영희](' + s.$영희 + ')는 늦었다.' } },
      { op: 'para.add', as: '$b2', input: { scene: s.$장면1, text: '기차가 들어왔다.' } },
      { op: 'para.add', as: '$b3', input: { scene: s.$장면2, text: '[장면 1](' + s.$장면1 + ') 의 눈을 떠올린다.' } },
    ]),
  );
  return { w, s, r, b1: r.ids.$b1, b2: r.ids.$b2, b3: r.ids.$b3 };
}

const snap = (w: World) => w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant))) as Promise<any>;
const sceneJson = async (w: World, scene: string) => ((await w.concept(w.ai)).body as any).scenes.find((x: any) => x.id === scene);

test('문단을 더하고 고치고 옮기고 지운다. 앞 글자는 b 이고 장면 안에서만 순서가 있다', async () => {
  const { w, s, r, b1, b2 } = await withBody();
  assert.match(b1, /^b\d+$/);
  assert.deepEqual((await sceneJson(w, s.$장면1)).body.map((x: any) => x.id), [b1, b2]);
  const head = ok(await w.apply(w.ai, r.revision, [{ op: 'para.add', as: '$b0', input: { scene: s.$장면1, after: null, text: '맨 앞 문단' } }]));
  const b0 = head.ids.$b0;
  assert.deepEqual((await sceneJson(w, s.$장면1)).body.map((x: any) => x.id), [b0, b1, b2]);
  const mv = ok(await w.apply(w.ai, head.revision, [{ op: 'para.move', input: { para: b0, after: b2 } }]));
  assert.deepEqual((await sceneJson(w, s.$장면1)).body.map((x: any) => x.id), [b1, b2, b0]);
  const up = ok(await w.apply(w.ai, mv.revision, [{ op: 'para.update', input: { para: b2, text: '기차가 늦게 들어왔다.' } }]));
  assert.deepEqual(await content(w, 'ai', b2), { scene: s.$장면1, order: (await content(w, 'ai', b2))!.order, text: ['기차가 늦게 들어왔다.'] });
  const rm = ok(await w.apply(w.ai, up.revision, [{ op: 'para.remove', input: { para: b0 } }]));
  assert.equal(await content(w, 'ai', b0), undefined);
  // 사실 줄에는 본문이 없고, 다른 장면의 문단 뒤에 넣거나 옮길 수 없다
  fail(await w.apply(w.ai, rm.revision, [{ op: 'para.add', input: { scene: s.$사실, text: '글' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rm.revision, [{ op: 'para.add', input: { scene: s.$장면2, after: b1, text: '글' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rm.revision, [{ op: 'para.move', input: { para: b1, after: (await sceneJson(w, s.$장면2)).body[0].id } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rm.revision, [{ op: 'para.move', input: { para: b1 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rm.revision, [{ op: 'para.update', input: { para: 'b999', text: '글' } }]), 'TARGET_NOT_FOUND');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('장면을 지우면 문단이 함께 지워지고, 다른 문단 속 그 장면의 표시는 보통 글이 된다', async () => {
  const { w, s, r, b1, b2, b3 } = await withBody();
  const d = ok(await w.apply(w.ai, r.revision, [{ op: 'row.remove', input: { row: s.$장면1 } }]));
  assert.equal(await content(w, 'ai', b1), undefined);
  assert.equal(await content(w, 'ai', b2), undefined);
  assert.deepEqual((await content(w, 'ai', b3))!.text, ['Scene 1 의 눈을 떠올린다.']);
  assert.match(d.summary ?? JSON.stringify(d), /2 body paragraphs/);
});

test('node 이름을 바꾸면 표시한 문단만 따라 바뀌고, node 를 지우면 문단의 표시는 보통 글이 된다', async () => {
  const { w, s, r, b1, b2 } = await withBody();
  const plain = await content(w, 'ai', b2);
  const n = ok(await w.apply(w.ai, r.revision, [{ op: 'node.update', input: { node: s.$영희, name: '순이' } }]));
  const body = (await sceneJson(w, s.$장면1)).body;
  assert.equal(body.find((x: any) => x.id === b1).display, '역 앞은 눈이었다. 순이는 늦었다.');
  assert.deepEqual(await content(w, 'ai', b2), plain);
  ok(await w.apply(w.ai, n.revision, [{ op: 'node.remove', input: { node: s.$영희 } }]));
  assert.deepEqual((await content(w, 'ai', b1))!.text, ['역 앞은 눈이었다. 순이는 늦었다.']);
});

test('전체 읽기에는 본문의 머리만, 좁혀 읽기에는 문단 전부가 나온다. JSON 은 둘 다 전부다', async () => {
  const { w, s, b1, b2, b3 } = await withBody();
  const all = await w.concept(w.ai);
  assert.match(all.text, /Body: 2 paragraphs\. First paragraph: 역 앞은 눈이었다\./);
  assert.ok(!all.text.includes(`${b2} *:`) && !all.text.includes(`${b2}:`), '전체 읽기는 문단 id 를 늘어놓지 않는다');
  assert.equal(((all.body as any).scenes.find((x: any) => x.id === s.$장면1)).body.length, 2);
  const one = await w.concept(w.ai, s.$장면1);
  assert.ok(one.text.includes(`Body ${b1} *: 역 앞은 눈이었다. [영희](${s.$영희})는 늦었다.`), one.text);
  assert.ok(one.text.includes(`${b2} *: 기차가 들어왔다.`), one.text);
  assert.ok(!one.text.includes(`${b3} *:`), '범위 밖 장면의 문단은 없다');
  // 본문이 없는 장면은 좁혀 읽을 때만 (없음)이고, 전체 읽기에는 줄을 더하지 않는다
  const r2 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.add', as: '$s3', input: { list: 'scene', lines: ['빈 장면'] } }]));
  assert.match((await w.concept(w.ai, r2.ids.$s3)).text, /Body \(none\)/);
  assert.ok(!(await w.concept(w.ai)).text.includes('Body (none)'));
});

test('본문을 쓰지 않은 작업의 전체 읽기에는 본문 줄이 없다(0.1.0 과 같다)', async () => {
  const w = await world();
  await sample(w);
  const text = (await w.concept(w.ai)).text;
  assert.ok(!text.includes('Body'), text);
});

test('범위 읽기의 records 에 문단이 들고, 문단에 붙은 스티커와 그 메모가 범위에 닿는다', async () => {
  const { w, s, r, b1 } = await withBody();
  const st = ok(
    await w.apply(w.ai, r.revision, [
      { op: 'core.memo.add', as: '$m', input: { text: '이 문단은 너무 짧다' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: b1 } },
    ]),
  );
  const view = await w.concept(w.ai, s.$장면1);
  assert.ok(view.text.includes(`memo ${st.ids.$m}, attached to paragraph ${b1} of scene 1`), view.text);
  assert.ok(view.text.includes('이 문단은 너무 짧다'), '문단의 스티커 메모가 범위에 든다');
  // 문단을 지워도 스티커는 대상이 지워진 채 남는다(029 6절)
  ok(await w.apply(w.ai, st.revision, [{ op: 'para.remove', input: { para: b1 } }]));
  const sticker = ((await w.concept(w.ai)).body as any).stickers.find((x: any) => x.id === st.ids.$st);
  assert.equal(sticker.targetGone, true);
});

test('생성 재료에 "정한 본문" 이 있고 sections.content 에 문단이 든다. 본문이 없는 장면의 content 는 0.1.0 과 같다', async () => {
  const { w, s, b1 } = await withBody();
  const prep = runner.call(story, 'prepareGeneration', [await snap(w), { targets: [s.$장면1, s.$장면2] }, 'text']) as any;
  assert.ok(prep.material.includes(`Settled body ${b1}: 역 앞은 눈이었다.`), prep.material);
  // 재료의 머리말은 영어지만 본문은 사람이 쓰는 언어로 쓰라고 맨 앞에 적는다
  assert.match(prep.material, /^Write the body text in the language the person writes in/);
  const c1 = JSON.parse(prep.sections[0].content);
  assert.deepEqual(c1.body.map((x: any) => x.id), [b1, (await sceneJson(w, s.$장면1)).body[1].id]);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.add', as: '$s3', input: { list: 'scene', lines: ['빈 장면'] } }]));
  const p3 = runner.call(story, 'prepareGeneration', [await snap(w), { targets: [r.ids.$s3] }, 'text']) as any;
  assert.deepEqual(Object.keys(JSON.parse(p3.sections[0].content)), ['title', 'lines']);
  assert.ok(!p3.material.includes('Body') && !p3.material.includes('Settled body'), '본문이 없는 장면은 재료에 본문 줄이 없다');
  assert.ok(prep.records.includes(b1));
});

test('결과물에서 고른 글을 담은 문단이 후보에 나온다. 문단을 고친 뒤 옛 글을 고르면 문단 후보가 없다', async () => {
  const { w, s, r, b1 } = await withBody();
  const run = async (text: string) => runner.call(story, 'interpretSelection', [await snap(w), { text, targets: [s.$장면1] }]) as any;
  const found = await run('영희는 늦었다');
  assert.deepEqual(found.candidates.map((c: any) => c.id), [s.$영희, b1]);
  assert.equal(found.candidates[1].why, 'The selected text is in this paragraph');
  assert.equal(found.candidates[1].label, `paragraph ${b1} of scene 1`);
  ok(await w.apply(w.ai, r.revision, [{ op: 'para.update', input: { para: b1, text: '역 앞은 비였다.' } }]));
  assert.deepEqual((await run('눈이었다')).candidates, []);
});

test('사람과 AI 가 다른 문단을 고치면 부딪히지 않고, 같은 문단을 고치면 부딪힌다', async () => {
  for (const same of [false, true]) {
    const { w, r, b1, b2 } = await withBody();
    const base = (await w.concept(w.human)).base;
    const h0 = ok(await w.apply(w.human, base, [{ op: 'node.add', input: { name: '사람 것' } }]));
    ok(await w.apply(w.ai, r.revision, [{ op: 'para.update', input: { para: b1, text: 'AI 의 문장' } }]));
    const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'para.update', input: { para: same ? b1 : b2, text: '사람의 문장' } }]));
    const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음 일' } }]));
    assert.deepEqual(h2.conflicts.map((c) => c.record), same ? [b1] : [], same ? '같은 문단' : '다른 문단');
  }
});

test('validate: 문단의 장면은 장면 줄이어야 한다', async () => {
  const { w, s, b1 } = await withBody();
  const sn = await snap(w);
  sn.records[b1] = { ...sn.records[b1], content: { ...sn.records[b1].content, scene: s.$사실 } };
  const v = runner.call(story, 'validate', [sn, [b1]]) as any[];
  assert.deepEqual(v.map((x) => x.code), ['para_not_in_scene']);
  assert.deepEqual(runner.call(story, 'extractRefs', [sn.records[b1]]).map((x: any) => x.kind).sort(), ['node_mark', 'parent']);
});

/** body.adopt 를 플러그인에 직접 부른다. 코어가 하듯 CallContext.artifact 에 결과물의 구간을 넣는다. */
function adopt(sn: any, sections: Array<{ key: string; label: string; text: string }>, input: Record<string, unknown> = {}, unconfirmed = false) {
  return runner.call(story, 'plan', [sn, { op: 'body.adopt', input }, { tempNames: [], stepIndex: 0, artifact: { id: 'art3', unconfirmed, sections } }]) as any;
}

test('body.adopt: 줄마다 문단이 되고 빈 줄은 버리며 앞뒤 공백을 지운다. 같은 결과물을 두 번 들이면 같은 문단이다', async () => {
  const { w, s } = await withBody();
  const sn = await snap(w);
  const text = '첫 줄이다.\n\n   \n  "대화도 한 줄이다."  \r\n\t마지막 줄.\n';
  const a = adopt(sn, [{ key: s.$장면2, label: 'Scene 2', text }]);
  const b = adopt(sn, [{ key: s.$장면2, label: 'Scene 2', text }]);
  assert.equal(canonicalJson(a), canonicalJson(b));
  const added = a.changes.filter((c: any) => c.after !== null);
  assert.deepEqual(added.map((c: any) => c.after.text), [['첫 줄이다.'], ['"대화도 한 줄이다."'], ['마지막 줄.']]);
  assert.ok(added.every((c: any) => c.prefix === 'b' && c.after.scene === s.$장면2));
  assert.equal(a.summary, `Adopted from output art3: Scene 2 (3 paragraphs, replaced)`);
});

test('body.adopt: replace 는 옛 문단을 지우고 append 는 뒤에 붙인다. 모두 조작 하나의 변경이다', async () => {
  const { w, s, b1, b2 } = await withBody();
  const sn = await snap(w);
  const rep = adopt(sn, [{ key: s.$장면1, label: 'Scene 1', text: '새 문단' }]);
  assert.deepEqual(rep.changes.filter((c: any) => c.after === null).map((c: any) => c.id).sort(), [b1, b2].sort());
  const app = adopt(sn, [{ key: s.$장면1, label: 'Scene 1', text: '붙는 문단\n또 붙는 문단' }], { mode: 'append' });
  assert.equal(app.changes.filter((c: any) => c.after === null).length, 0);
  assert.match(app.summary, /Scene 1 \(2 paragraphs, appended\)/);
  // 붙인 문단의 순서 값은 지금 마지막 문단 뒤다
  const lastKey = `${sn.records[b2].content.order} ${b2}`;
  const orders = app.changes.map((c: any) => c.after.order);
  assert.ok(orders[0] > lastKey && orders[1] > orders[0], JSON.stringify(orders));
  assert.equal(adopt(sn, [{ key: s.$장면1, label: 'Scene 1', text: '글' }], { mode: 'merge' }).error, 'INVALID_INPUT');
});

test('body.adopt: 지워진 장면은 건너뛰고 요약에 남는다. 모두 지워졌거나 artifact 가 없으면 변경 없이 거절한다', async () => {
  const { w, s } = await withBody();
  const sn = await snap(w);
  const part = adopt(sn, [
    { key: s.$장면1, label: 'Scene 1', text: '들일 글' },
    { key: 's9', label: 'Scene 5', text: '지워진 장면의 글' },
  ], {}, true);
  // 확정 안 된 변경이 든 결과물이어도 요약에는 적지 않는다. 코어의 read_changes 줄이 적는다(032 18절)
  assert.equal(part.summary, `Adopted from output art3: Scene 1 (1 paragraph, replaced). Skipped Scene 5 because it was removed`);
  // 결과물의 글이 빈 장면은 지금 문단을 지우지 않고 건너뛴다
  const empty = adopt(sn, [{ key: s.$장면1, label: 'Scene 1', text: '  \n\n' }, { key: s.$장면2, label: 'Scene 2', text: '글' }]);
  assert.equal(empty.changes.filter((c: any) => c.after === null).length, 1, '장면 2 의 문단 하나만 바뀐다');
  assert.match(empty.summary, /Skipped Scene 1 because its text in the output is empty/);
  assert.equal(adopt(sn, [{ key: s.$장면1, label: 'Scene 1', text: ' ' }]).error, 'INVALID_INPUT');
  const none = adopt(sn, [{ key: 's9', label: 'Scene 5', text: '글' }]);
  assert.equal(none.error, 'INVALID_INPUT');
  assert.ok(!('changes' in none));
  const bare = runner.call(story, 'plan', [sn, { op: 'body.adopt', input: {} }, { tempNames: [], stepIndex: 0 }]) as any;
  assert.equal(bare.error, 'INVALID_INPUT');
  assert.match(bare.summary, /artifact_required/);
  // 코어를 거쳐도 artifact 칸이 없으면 변경 없이 거절된다
  const latest = await w.latest();
  fail(await w.apply(w.ai, latest, [{ op: 'body.adopt', input: {} }]), 'INVALID_INPUT');
  assert.equal(await w.latest(), latest);
});

test('body.adopt 를 코어로: 생성으로 만든 결과물을 artifact 칸으로 건네 한 revision 으로 들이고, 원인에 건넨 것이 남는다', async () => {
  const { w, s, b1, b2 } = await withBody();
  const gens = new Generations(w.engine, w.reads);
  const base = ok(await w.apply(w.human, await w.latest(), [{ op: 'node.add', input: { name: '사람' } }])).revision;
  const g = await gens.begin(w.ai, { requestId: 'gen-1', base, scope: [s.$장면1, s.$장면2], medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(w.ai, { generation: g.generation, body: `<<${s.$장면1}>>\n눈이 그쳤다.\n\n영희가 내렸다.\n\n<<${s.$장면2}>>\n그날을 떠올린다.` });
  assert.ok(f.ok, JSON.stringify(f));
  const before = await w.latest();
  const r = ok(await w.engine.apply(w.ai, { requestId: 'adopt-1', base: before, steps: [{ op: 'body.adopt', input: {} }], artifact: { id: f.artifact, keys: [s.$장면1] } }));
  assert.equal(revisionSeq(r.revision), revisionSeq(before) + 1, '한 revision 이다');
  const body1 = (await sceneJson(w, s.$장면1)).body;
  assert.deepEqual(body1.map((x: any) => x.display), ['눈이 그쳤다.', '영희가 내렸다.']);
  assert.equal(await content(w, 'ai', b1), undefined);
  assert.equal(await content(w, 'ai', b2), undefined);
  assert.equal((await sceneJson(w, s.$장면2)).body.length, 1, '건네지 않은 장면은 그대로다');
  const cause = await w.tx(async (t) => (await t.revision(r.revision))?.cause);
  assert.deepEqual((cause as any).artifact, { id: f.artifact, keys: [s.$장면1] });
  const changes = await w.reads.readChanges(w.ai);
  assert.ok(JSON.stringify(changes).includes(`Adopted from output ${f.artifact}: Scene 1 (2 paragraphs, replaced)`), JSON.stringify(changes));
  // describe 에 usesArtifact 로 나온다
  const d = runner.call(story, 'describe', []) as any;
  assert.equal(d.operations.find((o: any) => o.op === 'body.adopt').usesArtifact, true);
});

test('문단 고침의 요약은 바뀐 곳과 그 둘레를 보인다. 바뀐 곳이 문단 뒤쪽이어도 read_changes 에 나온다', async () => {
  const { w, s, r, b1 } = await withBody();
  const long = '철수는 여자를 보고도 일어서지 못했다. 사진 속 누나는 단발머리에 교복을 입고 있었다.';
  const a = ok(await w.apply(w.ai, r.revision, [{ op: 'para.update', input: { para: b1, text: long } }]));
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'para.update', input: { para: b1, text: long.replace('사진 속 누나는 단발머리에 교복을 입고', '누나가 떠나던 새벽에 두르고 간 빨간 목도리를, 여자가 그대로 두르고') } }]));
  assert.equal(b.summary, `${b1}: from "...도 일어서지 못했다. 사진 속 누나는 단발머리에 교복을 입고 있었다." to "...도 일어서지 못했다. 누나가 떠나던 새벽에 두르고 간 빨간 목도리를, 여자가 그대로 두르고 있었다."`);
  assert.match((await w.reads.readChanges(w.ai)).text, /빨간 목도리/);
  // 긴 문단의 가운데 한 낱말만 바꾸면 그 둘레만 보인다
  const c = ok(await w.apply(w.ai, b.revision, [{ op: 'para.update', input: { para: b1, text: long.replace('교복', '사복') } }]));
  assert.match(c.summary ?? '', /^b\d+: from "\.\.\.[^"]*빨간 목도리[^"]*" to "\.\.\.[^"]*사진 속[^"]*사복[^"]*"$/);
  const d = ok(await w.apply(w.ai, c.revision, [{ op: 'para.update', input: { para: b1, text: long.replace('교복', '정장') } }]));
  assert.equal(d.summary, `${b1}: from "...속 누나는 단발머리에 사복을 입고 있었다." to "...속 누나는 단발머리에 정장을 입고 있었다."`);
  // 같은 글이면 바뀐 것 없음, 보이는 글은 같고 표시만 다르면 그렇다고 적는다
  const same = ok(await w.apply(w.ai, d.revision, [{ op: 'para.update', input: { para: b1, text: long.replace('교복', '정장') } }]));
  assert.equal(same.summary, `${b1}: nothing changed`);
  const marked = ok(await w.apply(w.ai, same.revision, [{ op: 'para.update', input: { para: b1, text: long.replace('교복', '정장').replace('철수', `[철수](${s.$철수})`) } }]));
  assert.match(marked.summary ?? '', new RegExp(`^${b1}: only the marks in the text changed "철수는 여자를`));
});

// ── 찾아 바꾸기(para.edit, body.edit, line.edit, rawdev 2026-12-09) ──────────────────────────────
// 글 전체를 다시 보내지 않고 정확한 글을 찾아 바꾼다. 찾기는 read_concept 가 보이는 글(표시 포함)에서 하고, 결과는 para.update 와 같은 길로
// 다시 읽는다. 하나라도 실패하면 아무것도 바뀌지 않는다.

const paraEdit = (w: World, base: string, para: string, edits: unknown) => w.apply(w.ai, base, [{ op: 'para.edit', input: { para, edits } }]);
const bodyEdit = (w: World, base: string, input: Record<string, unknown>) => w.apply(w.ai, base, [{ op: 'body.edit', input }]);
const changed = (w: World, revision: string) => w.tx(async (t) => (await t.changesOf(revision)).map((c) => c.record).sort());

test('para.edit: 찾은 곳만 바꾸고 표시는 그대로이며, read_concept 가 보인 글(표시 포함)을 그대로 찾는다. 요약에는 바뀐 곳만 있다', async () => {
  const { w, s, r, b1, b3 } = await withBody();
  const a = ok(await paraEdit(w, r.revision, b1, [{ find: '눈이었다', replace: '비였다' }]));
  assert.deepEqual((await content(w, 'ai', b1))!.text, ['역 앞은 비였다. ', { node: s.$영희 }, '는 늦었다.']);
  assert.equal(a.summary, `${b1}: 1 edit: "역 앞은 비였다. [영희](${s.$영희})는 늦었다."`);
  // 좁혀 읽은 글의 표시를 그대로 찾아 바꾼다. 다른 글자의 표시와 새 표시도 update 처럼 읽는다
  const shown = (await w.concept(w.ai, s.$장면1)).text;
  assert.ok(shown.includes(`역 앞은 비였다. [영희](${s.$영희})는 늦었다.`), shown);
  const m = ok(
    await paraEdit(w, a.revision, b1, [
      { find: `[영희](${s.$영희})는`, replace: `[그녀](${s.$영희})는` },
      { find: '늦었다', replace: `[철수](${s.$철수})보다 늦었다` },
    ]),
  );
  assert.deepEqual((await content(w, 'ai', b1))!.text, ['역 앞은 비였다. ', { node: s.$영희, text: '그녀' }, '는 ', { node: s.$철수 }, '보다 늦었다.']);
  assert.match(m.summary ?? '', new RegExp(`^${b1}: 2 edits: ".*\\[그녀\\]\\(${s.$영희}\\)는.*"; ".*\\[철수\\]\\(${s.$철수}\\)보다 늦었다\\."$`));
  // 장면을 가리키는 표시는 지금 번호로 보이고, 고친 뒤에도 장면 표시로 남는다
  ok(await paraEdit(w, m.revision, b3, [{ find: '눈을', replace: '비를' }]));
  assert.deepEqual((await content(w, 'ai', b3))!.text, [{ row: s.$장면1 }, ' 의 비를 떠올린다.']);
  // 같은 요청에서 만든 문단도 $이름으로 고친다
  const made = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'para.add', as: '$new', input: { scene: s.$장면2, text: '새 문단의 첫 글' } },
      { op: 'para.edit', input: { para: '$new', edits: [{ find: '첫', replace: '둘째' }] } },
    ]),
  );
  assert.deepEqual((await content(w, 'ai', made.ids.$new))!.text, ['새 문단의 둘째 글']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('para.edit: 찾지 못하거나 여러 곳에 맞거나 뒤의 고칠 곳이 실패하면 아무것도 바꾸지 않고 다시 읽는 방법을 준다. all 이면 모두 바꾼다', async () => {
  const { w, s, r, b1, b2 } = await withBody();
  const base = ok(await w.apply(w.ai, r.revision, [{ op: 'para.update', input: { para: b2, text: '사과 두 개와 사과 한 개' } }])).revision;
  const before = await content(w, 'ai', b2);
  const notFound = fail(await paraEdit(w, base, b2, [{ find: '배', replace: '감' }]), 'INVALID_INPUT');
  assert.ok(notFound.summary.includes(`${b2}: edits[0]: find matches no place (0 matches)`), notFound.summary);
  assert.ok(notFound.summary.includes(`Read it again with read_concept and scene ${s.$장면1} in scope`), notFound.summary);
  assert.match(fail(await paraEdit(w, base, b2, [{ find: '사과', replace: '감' }]), 'INVALID_INPUT').summary, /edits\[0\]: find matches 2 places/);
  assert.match(fail(await paraEdit(w, base, b2, [{ find: '', replace: '감' }]), 'INVALID_INPUT').summary, /find is empty/);
  const second = fail(await paraEdit(w, base, b2, [{ find: '두 개', replace: '세 개' }, { find: '두 개', replace: '네 개' }]), 'INVALID_INPUT');
  assert.match(second.summary, /edits\[1\]: .*Edits apply in order/);
  // 한 요청의 앞 단계가 맞아도 뒤 단계가 실패하면 앞 단계도 남지 않는다
  fail(
    await w.apply(w.ai, base, [
      { op: 'para.edit', input: { para: b1, edits: [{ find: '역 앞은', replace: '역 뒤는' }] } },
      { op: 'para.edit', input: { para: b2, edits: [{ find: '없는 글', replace: '글' }] } },
    ]),
    'INVALID_INPUT',
  );
  assert.equal(await w.latest(), base, '거절된 요청은 revision 을 남기지 않는다');
  assert.deepEqual(await content(w, 'ai', b2), before);
  assert.deepEqual((await content(w, 'ai', b1))!.text[0], '역 앞은 눈이었다. ');
  const all = ok(await paraEdit(w, base, b2, [{ find: '사과', replace: '감', all: true }]));
  assert.deepEqual((await content(w, 'ai', b2))!.text, ['감 두 개와 감 한 개']);
  assert.equal(all.summary, `${b2}: 1 edit: "감 두 개와 감 한 개" (2 places)`);
});

test('para.edit: 입력의 모양, 없는 문단, 빈 글, 없는 대상을 가리키는 표시는 거절한다', async () => {
  const { w, s, r, b2 } = await withBody();
  for (const edits of [undefined, [], [{ find: '기차' }], [{ find: '기차', replace: '배', extra: 1 }], [{ old_string: '기차', new_string: '배' }], Array.from({ length: 51 }, () => ({ find: '기차', replace: '배' }))]) {
    fail(await paraEdit(w, r.revision, b2, edits), 'INVALID_INPUT');
  }
  fail(await paraEdit(w, r.revision, 'b999', [{ find: '기차', replace: '배' }]), 'TARGET_NOT_FOUND');
  fail(await paraEdit(w, r.revision, s.$장면1, [{ find: '기차', replace: '배' }]), 'INVALID_INPUT');
  const empty = fail(await paraEdit(w, r.revision, b2, [{ find: '기차가 들어왔다.', replace: ' ' }]), 'INVALID_INPUT');
  assert.match(empty.summary, new RegExp(`${b2} would be empty after the edits\\. To remove it, use para\\.remove`));
  const gone = fail(await paraEdit(w, r.revision, b2, [{ find: '기차', replace: '[배](n99)' }]), 'TARGET_NOT_FOUND');
  assert.match(gone.summary, new RegExp(`${b2}: Cannot find n99`));
  assert.equal(await w.latest(), r.revision);
});

/** 본문 세 문단에 지명이 네 번 나온다. 장면 1 의 b4 에 두 번(표시 둘레), 장면 2 의 b5 에 한 번, b6 에는 없다. b1 에도 한 번이다. */
async function withPlace() {
  const b = await withBody();
  const { w, s, r } = b;
  const p = ok(
    await w.apply(w.ai, r.revision, [
      { op: 'para.update', input: { para: b.b1, text: '오사카 역 앞은 눈이었다.' } },
      { op: 'para.add', as: '$b4', input: { scene: s.$장면1, text: `[영희](${s.$영희})는 오사카에서 왔다. 오사카는 추웠다.` } },
      { op: 'para.add', as: '$b5', input: { scene: s.$장면2, text: `[철수](${s.$철수})는 오사카 이야기를 꺼냈다.` } },
      { op: 'para.add', as: '$b6', input: { scene: s.$장면2, text: '바다를 보았다.' } },
    ]),
  );
  return { ...b, rev: p.revision, b4: p.ids.$b4, b5: p.ids.$b5, b6: p.ids.$b6 };
}

test('body.edit: 여러 장면의 문단에서 지명을 한 조작으로 모두 바꾼다. 표시는 그대로이고 바뀐 문단만 revision 에 든다. 요약은 곳과 문단의 수와 짧은 글이다', async () => {
  const { w, s, rev, b1, b4, b5 } = await withPlace();
  const r = ok(await bodyEdit(w, rev, { edits: [{ find: '오사카', replace: '오키나와', all: true }] }));
  assert.deepEqual((await content(w, 'ai', b1))!.text, ['오키나와 역 앞은 눈이었다.']);
  assert.deepEqual((await content(w, 'ai', b4))!.text, [{ node: s.$영희 }, '는 오키나와에서 왔다. 오키나와는 추웠다.']);
  assert.deepEqual((await content(w, 'ai', b5))!.text, [{ node: s.$철수 }, '는 오키나와 이야기를 꺼냈다.']);
  assert.deepEqual(await changed(w, r.revision), [b1, b4, b5].sort(), '맞은 곳이 없는 문단(b2, b3, b6)은 바뀌지 않는다');
  const snip = (text: string) => textSnippet(text, text.indexOf('오키나와'), text.indexOf('오키나와') + '오키나와'.length);
  assert.equal(
    r.summary,
    `Body text of all scenes: 3 paragraphs changed. edits[0]: 4 places in 3 paragraphs: ` +
      `${b1} "${snip('오키나와 역 앞은 눈이었다.')}"; ${b4} "${snip(`[영희](${s.$영희})는 오키나와에서 왔다. 오키나와는 추웠다.`)}"; ${b5} "${snip(`[철수](${s.$철수})는 오키나와 이야기를 꺼냈다.`)}"`,
  );
  // 장면을 주면 그 장면의 문단만 본다. 고칠 곳은 차례대로 앞의 결과에서 찾는다
  const two = ok(
    await bodyEdit(w, r.revision, {
      scenes: [s.$장면2],
      edits: [
        { find: '오키나와', replace: '나하', all: true },
        { find: '나하 이야기', replace: '나하의 바다 이야기' },
      ],
    }),
  );
  assert.deepEqual((await content(w, 'ai', b5))!.text, [{ node: s.$철수 }, '는 나하의 바다 이야기를 꺼냈다.']);
  assert.deepEqual((await content(w, 'ai', b4))!.text, [{ node: s.$영희 }, '는 오키나와에서 왔다. 오키나와는 추웠다.'], '범위 밖 장면은 그대로다');
  assert.match(two.summary ?? '', new RegExp(`^Body text of Scene 2 \\(${s.$장면2}\\): 1 paragraph changed\\. edits\\[0\\]: 1 place in 1 paragraph: ${b5} "[^"]*나하[^"]*"\\. edits\\[1\\]: 1 place in 1 paragraph: ${b5} "`));
  // all 이 없으면 범위 전체에서 한 곳에만 맞아야 한다
  const one = ok(await bodyEdit(w, two.revision, { edits: [{ find: '추웠다', replace: '따뜻했다' }] }));
  assert.deepEqual(await changed(w, one.revision), [b4]);
  assert.deepEqual((await content(w, 'ai', b4))!.text, [{ node: s.$영희 }, '는 오키나와에서 왔다. 오키나와는 따뜻했다.']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('body.edit: 여러 곳에 맞거나 어디에도 없거나 뒤의 고칠 곳이 실패하면 아무것도 바꾸지 않는다. skipMissing 이면 없는 것은 건너뛴다', async () => {
  const { w, s, rev, b1, b4, b5 } = await withPlace();
  const before = await Promise.all([b1, b4, b5].map((id) => content(w, 'ai', id)));
  const many = fail(await bodyEdit(w, rev, { edits: [{ find: '오사카', replace: '오키나와' }] }), 'INVALID_INPUT');
  assert.ok(many.summary.includes('body.edit in all scenes: edits[0]: find matches 4 places'), many.summary);
  assert.ok(many.summary.includes(`The places are in ${b1}, ${b4} (2), ${b5}`), many.summary);
  const none = fail(await bodyEdit(w, rev, { edits: [{ find: '교토', replace: '나라', all: true }] }), 'INVALID_INPUT');
  assert.match(none.summary, /edits\[0\]: find matches no place \(0 matches\).*read_concept.*skipMissing: true/);
  const later = fail(
    await bodyEdit(w, rev, {
      edits: [
        { find: '오사카', replace: '오키나와', all: true },
        { find: '없는 글', replace: '글' },
      ],
    }),
    'INVALID_INPUT',
  );
  assert.match(later.summary, /edits\[1\]: find matches no place.*Edits apply in order/);
  // 다른 조작과 한 요청이면 그 조작도 남지 않는다
  fail(
    await w.apply(w.ai, rev, [
      { op: 'para.edit', input: { para: b1, edits: [{ find: '눈이었다', replace: '비였다' }] } },
      { op: 'body.edit', input: { edits: [{ find: '오사카', replace: '오키나와' }] } },
    ]),
    'INVALID_INPUT',
  );
  assert.equal(await w.latest(), rev);
  assert.deepEqual(await Promise.all([b1, b4, b5].map((id) => content(w, 'ai', id))), before);
  // skipMissing 이면 없는 고칠 곳은 건너뛰고 요약에 적는다
  const skip = ok(
    await bodyEdit(w, rev, {
      skipMissing: true,
      edits: [
        { find: '교토', replace: '나라', all: true },
        { find: '오사카', replace: '오키나와', all: true },
      ],
    }),
  );
  assert.match(skip.summary ?? '', /^Body text of all scenes: 3 paragraphs changed\. edits\[0\]: no place, skipped\. edits\[1\]: 4 places in 3 paragraphs: /);
  // 문단이 비게 되면 거절한다
  const empty = fail(await bodyEdit(w, skip.revision, { edits: [{ find: '바다를 보았다.', replace: '' }] }), 'INVALID_INPUT');
  assert.match(empty.summary, /would be empty after the edits\. To remove it, use para\.remove/);
});

test('body.edit: 입력의 모양과 범위가 틀리면 거절한다', async () => {
  const { w, s, rev } = await withPlace();
  const edits = [{ find: '오사카', replace: '오키나와', all: true }];
  fail(await bodyEdit(w, rev, { scenes: [], edits }), 'INVALID_INPUT');
  fail(await bodyEdit(w, rev, { scenes: s.$장면1, edits }), 'INVALID_INPUT');
  fail(await bodyEdit(w, rev, { scenes: [s.$사실], edits }), 'INVALID_INPUT');
  fail(await bodyEdit(w, rev, { scenes: ['s999'], edits }), 'TARGET_NOT_FOUND');
  fail(await bodyEdit(w, rev, { edits, skipMissing: 'yes' }), 'INVALID_INPUT');
  fail(await bodyEdit(w, rev, { edits: [{ find: '오사카', to: '오키나와' }] }), 'INVALID_INPUT');
  fail(await bodyEdit(w, rev, {}), 'INVALID_INPUT');
  const empty = ok(await w.apply(w.ai, rev, [{ op: 'row.add', as: '$s3', input: { list: 'scene', lines: ['빈 장면'] } }]));
  const no = fail(await bodyEdit(w, empty.revision, { scenes: [empty.ids.$s3], edits }), 'INVALID_INPUT');
  assert.match(no.summary, /There is no body text in Scene 3/);
  assert.equal(await w.latest(), empty.revision);
});

test('body.edit: 문단이 많아도 요약에는 고칠 곳마다 문단 세 개, 모두 열 개까지의 짧은 글만 있고 문단 전체는 없다', async () => {
  const { w, s, r } = await withBody();
  const long = (k: number) => `${'앞의 긴 문장이다. '.repeat(30)}오사카${k}번지와 교토 ${'뒤의 긴 문장이다. '.repeat(30)}나라와 고베와 오사카.`;
  const made = ok(await w.apply(w.ai, r.revision, Array.from({ length: 20 }, (_, k) => ({ op: 'para.add', input: { scene: s.$장면2, text: long(k) } }))));
  const words = ['교토', '나라', '고베', '번지', '앞의 긴'];
  const e = ok(
    await bodyEdit(w, made.revision, {
      scenes: [s.$장면2],
      edits: [{ find: '오사카', replace: '오키나와', all: true }, ...words.map((x) => ({ find: x, replace: `${x}!`, all: true }))],
    }),
  );
  const summary = e.summary ?? '';
  assert.match(summary, /^Body text of Scene 2 \([^)]+\): 20 paragraphs changed\. edits\[0\]: 40 places in 20 paragraphs: /);
  // 고칠 곳마다 세 문단, 모두 열 개까지. 넷째 고칠 곳은 하나만, 다섯째부터는 수만 적는다
  assert.equal(summary.split('; 17 more not shown').length - 1, 3);
  assert.match(summary, /edits\[3\]: 20 places in 20 paragraphs: b\d+ "[^"]*"; 19 more not shown\. edits\[4\]: 20 places in 20 paragraphs\. edits\[5\]: 600 places in 20 paragraphs$/);
  assert.equal(summary.match(/ "/g)?.length, 10);
  assert.ok(summary.length < 10 * (SNIPPET_MAX + 15) + 600, `${summary.length}`);
  assert.ok(!summary.includes('앞의 긴 문장이다. 앞의 긴 문장이다. 앞의 긴 문장이다. 앞의 긴'), '문단 전체를 싣지 않는다');
});

test('body.edit: 장면 300개에 문단 20개씩(문단 6000개)의 지명을 한 조작으로 바꿔도 실행기의 기본 한도(2초, 64MB, 8MB) 안이다', () => {
  const records: Record<string, any> = { n1: { id: 'n1', type: 'node', owner: 'p1', content: { name: '영희', kind: '인물', note: '' } } };
  for (let i = 0; i < 300; i += 1) {
    const sid = `s${i + 1}`;
    records[sid] = { id: sid, type: 'row', owner: 'p1', content: { list: 'scene', order: `V${String(i).padStart(4, '0')}` } };
    for (let k = 0; k < 20; k += 1) {
      const bid = `b${i * 20 + k + 1}`;
      const text = [`${'이야기의 문장이다. '.repeat(6)}`, { node: 'n1' }, `는 오사카에 갔다. [${i}-${k}] ${'뒤의 문장이다. '.repeat(6)}`];
      records[bid] = { id: bid, type: 'para', owner: 'p1', content: { scene: sid, order: `V${String(k).padStart(4, '0')}`, text } };
    }
  }
  const t0 = Date.now();
  const out = runner.call(story, 'plan', [{ records }, { op: 'body.edit', input: { edits: [{ find: '오사카', replace: '오키나와', all: true }] } }, { tempNames: [], stepIndex: 0 }]) as any;
  const ms = Date.now() - t0;
  assert.equal(out.error, undefined, out.summary);
  assert.equal(out.changes.length, 6000);
  assert.deepEqual(out.changes[0].after.text, ['이야기의 문장이다. '.repeat(6), { node: 'n1' }, `는 오키나와에 갔다. [0-0] ${'뒤의 문장이다. '.repeat(6)}`]);
  assert.match(out.summary, /^Body text of all scenes: 6000 paragraphs changed\. edits\[0\]: 6000 places in 6000 paragraphs: b1 "[^"]*"; b2 "[^"]*"; b3 "[^"]*"; 5997 more not shown$/);
  console.log(`  큰 본문 고치기: ${ms}ms (실행기 호출, 한도는 2000ms)`);
});

test('line.edit 로 글 줄의 일부를 바꾸고, line.update 의 요약은 줄 전체가 아니라 바뀐 곳과 그 둘레만 적는다', async () => {
  const w = await world();
  const s = await sample(w);
  const line = await w.tx(async (t) => [...(await w.engine.history.view(t, w.ai.participant)).values()].find((x) => x.type === 'line' && (x.content as { parent: string }).parent === s.$장면1)!.id);
  const e = ok(await w.apply(w.ai, s.rev, [{ op: 'line.edit', input: { line, edits: [{ find: '도착한다', replace: '늦게 도착한다' }] } }]));
  assert.deepEqual((await content(w, 'ai', line))!.text, [{ node: s.$영희 }, '가 늦게 도착한다']);
  assert.equal(e.summary, `${line}: 1 edit: "[영희](${s.$영희})가 늦게 도착한다"`);
  const nf = fail(await w.apply(w.ai, e.revision, [{ op: 'line.edit', input: { line, edits: [{ find: '떠난다', replace: '온다' }] } }]), 'INVALID_INPUT');
  assert.ok(nf.summary.includes(`${line}: edits[0]: find matches no place`) && nf.summary.includes('Read it again with read_concept'), nf.summary);
  assert.match(fail(await w.apply(w.ai, e.revision, [{ op: 'line.edit', input: { line, edits: [{ find: `[영희](${s.$영희})가 늦게 도착한다`, replace: '' }] } }]), 'INVALID_INPUT').summary, /To remove it, use line\.remove/);
  fail(await w.apply(w.ai, e.revision, [{ op: 'line.edit', input: { line: s.$장면1, edits: [{ find: '가', replace: '나' }] } }]), 'INVALID_INPUT');
  // line.update: 긴 줄의 가운데 낱말만 바꾸면 요약에는 그 둘레만 있다
  const long = `${'가'.repeat(100)} 중간 낱말 ${'나'.repeat(100)}`;
  const a = ok(await w.apply(w.ai, e.revision, [{ op: 'line.update', input: { line, text: long } }]));
  assert.equal(a.summary, `${line}: from "영희가 늦게 도착한다" to "${'가'.repeat(80)}..."`);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'line.update', input: { line, text: long.replace('중간', '가운데') } }]));
  assert.equal(b.summary, `${line}: from "...${'가'.repeat(11)} 중간 낱말 ${'나'.repeat(8)}..." to "...${'가'.repeat(11)} 가운데 낱말 ${'나'.repeat(8)}..."`);
  const same = ok(await w.apply(w.ai, b.revision, [{ op: 'line.update', input: { line, text: long.replace('중간', '가운데') } }]));
  assert.equal(same.summary, `${line}: nothing changed`);
  const marked = ok(await w.apply(w.ai, same.revision, [{ op: 'line.update', input: { line, text: `[영희](${s.$영희}) 다음` } }]));
  const mark = ok(await w.apply(w.ai, marked.revision, [{ op: 'line.update', input: { line, text: `영희 다음` } }]));
  assert.equal(mark.summary, `${line}: only the marks in the text changed "영희 다음"`);
});

test('describe: para.edit, body.edit, line.edit 가 있고, 고치기의 설명과 AI 지침은 일부를 바꿀 때 고치기 조작을 쓰라고 적는다', () => {
  const d = runner.call(story, 'describe', []) as any;
  const op = (name: string) => d.operations.find((o: any) => o.op === name);
  for (const name of ['para.edit', 'body.edit', 'line.edit']) assert.ok(op(name), name);
  assert.deepEqual(Object.keys(op('para.edit').input), ['para', 'edits']);
  assert.deepEqual(Object.keys(op('body.edit').input), ['scenes', 'edits', 'skipMissing']);
  assert.deepEqual(Object.keys(op('line.edit').input), ['line', 'edits']);
  assert.match(op('para.update').summary, /To change part of it, use para\.edit/);
  assert.match(op('line.update').summary, /To change part of it, use line\.edit/);
  assert.match(d.aiGuide, /change them with para\.edit and the exact text you read/);
  assert.match(d.aiGuide, /use body\.edit once/);
  assert.match(d.aiGuide, /you do not need to read again/);
});
