// 스토리 0.2.0 의 본문 문단(docs/ko/plugins/novel.md 3절에서 6절, 12절). 들이기(body.adopt)는 코어의 건네기를 거치지 않고
// 플러그인을 직접 불러 CallContext.artifact 를 흉내 내어 본다(novel.md 13절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, revisionSeq } from '@aic/protocol';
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
