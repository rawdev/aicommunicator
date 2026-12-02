// 스토리 0.3.0 의 시각, 세계선, 달력, 메타데이터와 0.3.1 의 장면 세계선(docs/ko/plugins/novel.md 16절, 16.13절). 코어를 거쳐 조작하고 읽는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotOf } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, story, world, type World } from '../conformance/helpers.ts';

const content = async (w: World, id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content)) as Record<string, any> | undefined;
const body = async (w: World) => (await w.concept(w.ai)).body as any;
const snap = (w: World) => w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant))) as Promise<any>;

/** 사실 셋(시각 둘, 시각 없음 하나)과 장면 둘. */
async function withFacts() {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'row.add', as: '$늦은', input: { list: 'fact', lines: ['[철수](' + s.$철수 + ')가 죽는다'], time: { text: '2040년' } } },
      { op: 'row.add', as: '$이른', input: { list: 'fact', lines: ['[영희](' + s.$영희 + ')가 태어난다'], time: { text: '1999년 12월 31일' } } },
    ]),
  );
  return { w, s, r, late: r.ids.$늦은, early: r.ids.$이른, plain: s.$사실 };
}

test('사실의 시각은 글로 적고 절대시간 구간으로 저장한다. 사실은 일어난 차례로 나오고 시각 없는 사실은 뒤에 온다', async () => {
  const { w, r, late, early, plain } = await withFacts();
  const c = await content(w, early);
  assert.deepEqual(c!.time.written, { world: null, text: '1999년 12월 31일' });
  assert.equal(BigInt(c!.time.hi) - BigInt(c!.time.lo), 86_400_000_000_000n, '하루의 구간');
  assert.equal(c!.time.lo, String(BigInt(Date.UTC(1999, 11, 31)) * 1_000_000n), '축의 0 은 1970년 1월 1일 0시');
  const b = await body(w);
  assert.deepEqual(b.facts.map((f: any) => f.id), [early, late, plain]);
  assert.equal(b.facts[0].time.shown, '1999년 12월 31일');
  assert.equal(b.facts[2].time, null);
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.indexOf(`(${early})`) < text.indexOf(`(${late})`) && text.indexOf(`(${late})`) < text.indexOf(`(${plain})`), text);
  assert.ok(text.includes(`(${early}) * [time 1999년 12월 31일]`), text);
  assert.match(r.summary ?? '', /Time 2040년/);
  // 시각이 있는 사실을 옮기면 order 만 바뀐다
  const mv = ok(await w.apply(w.ai, r.revision, [{ op: 'row.move', input: { row: late, after: null } }]));
  assert.match(mv.summary ?? '', /It has a time, so its shown position does not change/);
  assert.deepEqual((await body(w)).facts.map((f: any) => f.id), [early, late, plain]);
  // 시각을 지우면 시각 없는 사실들 사이의 순서(order)로 돌아간다
  ok(await w.apply(w.ai, mv.revision, [{ op: 'row.update', input: { row: late, time: null } }]));
  assert.deepEqual((await body(w)).facts.map((f: any) => f.id), [early, late, plain]);
  assert.equal((await content(w, late))!.time, undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('읽지 못하는 시각 글은 거절하고 그 달력의 모양 보기를 알려 준다', async () => {
  const { w, r, plain } = await withFacts();
  for (const text of ['둘째 날 아침', '1999년 13월', '1999년 2월 30일']) {
    const f = fail(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: plain, time: { text } } }]), 'INVALID_INPUT');
    assert.match(f.summary ?? JSON.stringify(f), /time_unreadable/);
    assert.match(f.summary ?? JSON.stringify(f), /Write it from the largest unit, like "1999년 3월 4일"/);
  }
  // "쯤" 과 "?" 는 글로만 남는다
  ok(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: plain, time: { text: '1999년쯤?' } } }]));
  assert.equal((await content(w, plain))!.time.written.text, '1999년쯤?');
  assert.equal((await body(w)).facts.find((f: any) => f.id === plain).time.shown, '1999년');
});

test('장면의 시각은 time 이 아니라 meta.time 이고, row.update 는 준 것만 바꾼다', async () => {
  const { w, s, r, early } = await withFacts();
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: s.$장면1, time: { text: '1999년' } } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: s.$장면1 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: early, meta: { facts: [early] } } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: s.$장면1, meta: { facts: [s.$장면2] } } }]), 'INVALID_INPUT');
  const t = ok(await w.apply(w.ai, r.revision, [{ op: 'row.update', input: { row: early, title: '탄생' } }]));
  assert.equal((await content(w, early))!.time.written.text, '1999년 12월 31일', '제목만 고치면 시각은 그대로다');
  ok(await w.apply(w.ai, t.revision, [{ op: 'row.update', input: { row: early, title: '' } }]));
  assert.equal((await content(w, early))!.title, undefined);
});

test('장면의 메타데이터: 다루는 사실과 시점. 장면의 시각은 사실에서 오고, 여러 사실이면 가장 이른 것부터 가장 늦은 것까지다', async () => {
  const { w, s, r, early, late } = await withFacts();
  const m = ok(
    await w.apply(w.ai, r.revision, [
      { op: 'row.update', input: { row: s.$장면1, meta: { facts: [late, early], pov: s.$철수 } } },
      { op: 'row.update', input: { row: s.$장면2, meta: { time: { text: '2001년 5월' } } } },
    ]),
  );
  assert.match(m.summary ?? '', /Point of view of scene 1: 철수/);
  const sc = (await body(w)).scenes;
  const one = sc.find((x: any) => x.id === s.$장면1);
  assert.deepEqual(one.meta, { facts: [early, late], pov: s.$철수, time: null, worlds: [] }, '사실은 일어난 차례로');
  assert.equal(one.timeFrom, 'facts');
  assert.equal(one.timeTo, late);
  assert.equal(one.time.shown, '1999년 12월 31일');
  const two = sc.find((x: any) => x.id === s.$장면2);
  assert.equal(two.timeFrom, 'own');
  assert.equal(two.time.shown, '2001년 5월');
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`[facts ${early}, ${late}. point of view 철수(${s.$철수}). time 1999년 12월 31일 ~ until ${late} (from facts)]`), text);
  const prep = runner.call(story, 'prepareGeneration', [await snap(w), { targets: [s.$장면1] }, 'text']) as any;
  assert.ok(prep.material.includes('Facts this scene covers: '), prep.material);
  assert.ok(prep.material.includes('Point of view: 철수'), prep.material);
  // 생성 재료의 장면 내용은 그대로라 메타데이터를 바꿔도 옛 결과물이 "장면이 바뀜" 으로 보이지 않는다
  assert.ok(!prep.sections[0].content.includes('meta'));
  // 사실이나 인물을 지우면 메타데이터에서 빠진다. 장면은 남는다
  ok(await w.apply(w.ai, m.revision, [{ op: 'row.remove', input: { row: late } }, { op: 'node.remove', input: { node: s.$철수 } }]));
  const after = (await body(w)).scenes.find((x: any) => x.id === s.$장면1);
  assert.deepEqual(after.meta, { facts: [early], pov: null, time: null, worlds: [] });
  assert.equal(after.timeTo, null);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('세계선과 달력: 지구 달력을 바탕으로 만든 달력으로 적고, 달력을 바꾸면 보이는 글만 바뀐다', async () => {
  const { w, s, r, plain } = await withFacts();
  const cal = ok(
    await w.apply(w.ai, r.revision, [
      {
        op: 'calendar.set',
        as: '$제국력',
        // 원년을 2001년에 두면 윤년이 지구와 맞는다. 윤년 규칙은 이 달력의 연도로 세므로 다른 해에 두면 2월 29일이 어긋난다
        input: { data: { base: 'earth', name: '제국력', epoch: { text: '2001년' }, eras: [{ name: '제국력', start: { text: '2001년' }, direction: 1 }, { name: '제국 이전', direction: -1 }] } },
      },
      { op: 'world.add', as: '$제국', input: { name: '제국', calendar: '$제국력' } },
      { op: 'world.add', as: '$항구', input: { name: '항구' } },
    ]),
  );
  const calId = cal.ids.$제국력;
  const empire = cal.ids.$제국;
  const port = cal.ids.$항구;
  assert.match(calId, /^cal\d+$/);
  assert.match(empire, /^w\d+$/);
  // world 를 빼면 사실의 첫 세계선(이름 차례로 항구보다 제국이 먼저)의 달력으로 읽는다
  const u = ok(await w.apply(w.ai, cal.revision, [{ op: 'row.update', input: { row: plain, meta: { worlds: [port, empire] }, time: { text: '제국력 3년 3월' } } }]));
  assert.match(u.summary ?? '', /World lines of fact f\d+: 제국, 항구/);
  const f = (await body(w)).facts.find((x: any) => x.id === plain);
  assert.deepEqual(f.meta.worlds, [empire, port]);
  assert.equal(f.time.shown, '제국력 3년 3월');
  assert.equal(f.time.shownIn[port], '2003년 3월', '항구는 지구 달력이라 같은 값이 다르게 보인다');
  assert.deepEqual(f.time.written, { world: empire, text: '제국력 3년 3월' });
  const before = (await content(w, plain))!.time;
  // 달력을 바꿔도 저장된 시각은 그대로다
  const cu = ok(await w.apply(w.ai, u.revision, [{ op: 'world.update', input: { world: empire, calendar: 'earth' } }]));
  assert.deepEqual((await content(w, plain))!.time, before);
  assert.equal((await body(w)).facts.find((x: any) => x.id === plain).time.shown, '2003년 3월');
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes('World lines and calendars'), text);
  assert.ok(text.includes(`(${calId}) * calendar 제국력: 12 months a year`), text);
  // 손 실험(2026-11-09): 달 수만 보여서는 만든 달력이 맞게 들어갔는지 알 수 없었다. 윤년, 원년, 연호를 모두 적는다
  assert.ok(text.includes('leap years: in years that match "4,!100,400", add 1 day to 2월. Year 1 (its first day) is 2001년 1월 1일 on the Earth calendar. Eras: 제국력 (counted from 2001년 1월 1일), 제국 이전 (counted backward)'), text);
  const ns = ok(await w.apply(w.ai, cu.revision, [{ op: 'row.add', input: { list: 'scene', lines: ['새 장면'], meta: { pov: s.$영희 } } }]));
  assert.match(ns.summary ?? '', /Point of view of the new scene: 영희/);
  // 쓰는 세계선이 있거나 기본 달력이면 달력을 지울 수 없다
  const back = ok(await w.apply(w.ai, ns.revision, [{ op: 'world.update', input: { world: empire, calendar: calId } }]));
  fail(await w.apply(w.ai, back.revision, [{ op: 'calendar.remove', input: { calendar: calId } }]), 'INVALID_STATE');
  const d = ok(await w.apply(w.ai, back.revision, [{ op: 'calendar.setDefault', as: '$설정', input: { calendar: calId } }]));
  assert.match(d.ids.$설정, /^cfg\d+$/);
  assert.equal((await body(w)).defaultCalendar, calId);
  fail(await w.apply(w.ai, d.revision, [{ op: 'world.update', input: { world: empire, calendar: 'earth' } }, { op: 'calendar.remove', input: { calendar: calId } }]), 'INVALID_STATE');
  fail(await w.apply(w.ai, d.revision, [{ op: 'calendar.set', input: { calendar: 'earth', data: { base: 'earth', name: 'x' } } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, d.revision, [{ op: 'calendar.set', input: { data: { base: 'earth', months: [] } } }]), 'INVALID_INPUT');
  // 세계선을 지우면 사실의 세계선에서 빠지고, 그 세계선으로 적은 시각은 남아 기본 달력으로 보인다
  ok(await w.apply(w.ai, d.revision, [{ op: 'world.remove', input: { world: empire } }]));
  const g = (await body(w)).facts.find((x: any) => x.id === plain);
  assert.deepEqual(g.meta.worlds, [port]);
  assert.equal(g.time.written.world, empire);
  assert.equal(g.time.shown, '2003년 3월', '남은 첫 세계선 항구의 지구 달력');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('사실이 없는 긴 시간은 보통 간격의 열 배를 넘으면 띠로 줄인다', async () => {
  const w = await world();
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'row.add', input: { list: 'fact', lines: ['하나'], time: { text: '2000년 1월 1일' } } },
      { op: 'row.add', input: { list: 'fact', lines: ['둘'], time: { text: '2000년 1월 2일' } } },
      { op: 'row.add', input: { list: 'fact', lines: ['셋'], time: { text: '2000년 1월 3일' } } },
      { op: 'row.add', as: '$넷', input: { list: 'fact', lines: ['넷'], time: { text: '2040년 1월 3일' } } },
      { op: 'row.add', input: { list: 'fact', lines: ['시각 없음'] } },
    ]),
  );
  const tl = (await body(w)).timeline[''];
  assert.equal(tl.length, 5);
  assert.deepEqual(tl.filter((x: any) => x.gap), [{ fact: r.ids.$넷, gap: 'gap of ≈ 40년' }]);
});

test('옛 작업의 읽기 글은 세계선과 메타데이터 칸이 없어 0.2.0 과 같다', async () => {
  const w = await world();
  await sample(w);
  const text = (await w.concept(w.ai)).text;
  assert.ok(!text.includes('World lines and calendars'), text);
  assert.ok(!/\(f\d+\)( \*)? \[/.test(text), text);
  assert.ok(!/\(s\d+\)( \*)? \[/.test(text), text);
});

test('장면의 세계선(0.3.1): 적으면 그것이고, 없으면 다루는 사실의 세계선을 모은다. 두 판에 함께 쓰이는 사실은 두 세계선에 함께 속한다', async () => {
  const { w, s, r, early, late } = await withFacts();
  const m = ok(
    await w.apply(w.ai, r.revision, [
      { op: 'world.add', as: '$북', input: { name: 'A판' } },
      { op: 'world.add', as: '$아', input: { name: 'B판' } },
      { op: 'row.update', input: { row: early, meta: { worlds: ['$북', '$아'] } } },
      { op: 'row.update', input: { row: late, meta: { worlds: ['$아'] } } },
      // 장면 1 은 공통 사실만 다루지만 A판의 장면이다. 장면 2 는 B판 사실을 다루고 세계선을 적지 않았다
      { op: 'row.update', input: { row: s.$장면1, meta: { facts: [early], worlds: ['$북'] } } },
      { op: 'row.update', input: { row: s.$장면2, meta: { facts: [late] } } },
    ]),
  );
  const north = m.ids.$북;
  const af = m.ids.$아;
  assert.match(m.summary ?? '', /World lines of scene 1: A판/);
  const sc = (await body(w)).scenes;
  const one = sc.find((x: any) => x.id === s.$장면1);
  const two = sc.find((x: any) => x.id === s.$장면2);
  assert.deepEqual([one.meta.worlds, one.worlds, one.worldsFrom], [[north], [north], 'own']);
  assert.deepEqual([two.meta.worlds, two.worlds, two.worldsFrom], [[], [af], 'facts']);
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`[facts ${early}. world lines A판(${north}). time 1999년 12월 31일 (from facts)]`), text);
  // 적은 세계선을 비우면 다시 사실의 세계선을 따른다. 세계선을 지우면 장면의 메타데이터에서 빠진다
  const cl = ok(await w.apply(w.ai, m.revision, [{ op: 'row.update', input: { row: s.$장면1, meta: { worlds: null } } }]));
  const back = (await body(w)).scenes.find((x: any) => x.id === s.$장면1);
  assert.deepEqual([back.worlds, back.worldsFrom], [[north, af].sort((a, b) => (a === north ? -1 : 1)), 'facts']);
  const again = ok(await w.apply(w.ai, cl.revision, [{ op: 'row.update', input: { row: s.$장면1, meta: { worlds: [north] } } }]));
  ok(await w.apply(w.ai, again.revision, [{ op: 'world.remove', input: { world: north } }]));
  const gone = (await body(w)).scenes.find((x: any) => x.id === s.$장면1);
  assert.deepEqual([gone.meta.worlds, gone.worlds], [[], [af]]);
  // 세계선이 아닌 것은 거절한다
  fail(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'row.update', input: { row: s.$장면1, meta: { worlds: [early] } } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});
