// 시험의 도우미. 실제 코어 엔진과 격리 실행기(QuickJS)에 논리를 올려 돌린다.
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { schematic } from './load.ts';
import { modelOf, type Circuit } from './model.ts';
import type { Layout } from './layout.js';
import type { Box } from './symbols.js';
import { operate } from './ops.ts';

export type Any = Record<string, any>;
export const fresh = () => world('sqlite::memory:', [schematic]);
export const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
export const snap = async (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant), 'p1'));
export const call = (method: string, args: unknown[]) => runner.call(schematic, method as 'describe', args as []) as any;
export const read = async (w: World, scope: Any | null = null) => call('project', [await snap(w), scope, []]);
export const circuitOf = async (w: World): Promise<Circuit> => modelOf(await snap(w)).circuit;
export const start = async (steps: OperationStep[]) => { const w = await fresh(); ok(await send(w, steps)); return w; };
export const one = async (w: World, op: string, input: Any, as?: string) => { const r = ok(await send(w, [{ op, input, ...(as ? { as } : {}) }])); assert.doesNotMatch(r.summary, /[—·$]|undefined|NaN|\[object/, r.summary); return Object.assign(r, { text: r.summary, id: as ? r.ids[as] : '' }); };
/** 거절되고 아무것도 바뀌지 않았는지 본다. */
export async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT') {
  const before = [await w.latest(), JSON.stringify(await snap(w))];
  const f = fail(await send(w, [{ op, input }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input)}`);
  assert.doesNotMatch(f.summary, /[—·]|undefined|NaN|\[object/, f.summary);
  assert.deepEqual([await w.latest(), JSON.stringify(await snap(w))], before);
  return f.summary;
}
/** 부품 번호로 record id */
export const partId = (c: Circuit, ref: string) => { const id = Object.keys(c.parts).find((k) => c.parts[k].ref === ref); assert.ok(id, ref); return id; };
export const netId = (c: Circuit, name: string) => { const id = Object.keys(c.nets).find((k) => c.nets[k].name === name); assert.ok(id, name); return id; };
export const netByName = (c: Circuit, name: string) => c.nets[netId(c, name)];

/** 코어 없이 논리만으로 그린 회로. 계산을 시험할 때 쓴다 */
export function drawn(...steps: { op: string; input: unknown }[]): Circuit {
  const n: Record<string, number> = {};
  return steps.reduce<Circuit>((c, s) => operate(c, s.op, s.input, (p) => `${p}${(n[p] = (n[p] ?? 0) + 1)}`).circuit, { parts: {}, nets: {} });
}

/** KiCad 의 S 식(.kicad_sch, 넷리스트). 목록은 배열, 따옴표 글은 글, 나머지 낱말도 글이다 */
export type S = string | S[];
export function sexpr(text: string): S[] {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/g) ?? [];
  let i = 0;
  const next = (): S => {
    const t = tokens[i];
    i += 1;
    if (t === '(') {
      const list: S[] = [];
      while (tokens[i] !== ')') { assert.ok(i < tokens.length, 'S 식의 괄호가 닫히지 않았다'); list.push(next()); }
      i += 1;
      return list;
    }
    return t.startsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, '$1') : t;
  };
  const top = next();
  assert.equal(i, tokens.length, 'S 식 뒤에 남은 글이 있다');
  return top as S[];
}
/** 목록 안에서 머리가 head 인 목록들 */
export const kids = (list: S, head: string): S[][] => (Array.isArray(list) ? list.filter((x): x is S[] => Array.isArray(x) && x[0] === head) : []);
/** 머리가 head 인 첫 목록의 둘째 값(글) */
export const value = (list: S, head: string): string | undefined => kids(list, head)[0]?.[1] as string | undefined;

/**
 * 그림을 잰다. 선의 길이의 합(격자), 다른 넷의 선이 엇갈리는 곳의 수, 서로 겹치는 것(부품의 몸통과 글, 전원 기호, 넷 이름표)의 목록.
 * 같은 부품의 몸통과 그 부품의 글은 견주지 않는다. 겹침은 0.05 칸 넘게 들어간 것만 센다.
 */
export function drawingStats(L: Layout) {
  let length = 0;
  for (const w of L.wires) length += Math.abs(w.a[0] - w.b[0]) + Math.abs(w.a[1] - w.b[1]);
  const flat = L.wires.filter((w) => w.a[1] === w.b[1]);
  const tall = L.wires.filter((w) => w.a[0] === w.b[0]);
  let crossings = 0;
  for (const a of flat) {
    for (const b of tall) {
      if (a.net === b.net) continue;
      const [x, y] = [b.a[0], a.a[1]];
      if (x > Math.min(a.a[0], a.b[0]) && x < Math.max(a.a[0], a.b[0]) && y > Math.min(b.a[1], b.b[1]) && y < Math.max(b.a[1], b.b[1])) crossings += 1;
    }
  }
  const items: { owner: string; what: string; box: Box }[] = [];
  L.parts.forEach((p, i) => {
    // 두 핀 부품의 몸통은 핀 끝까지이므로 양 끝의 줄 한 칸을 뺀다(핀 끝에서 옆으로 돌린 전원 기호가 그 줄에 닿는 것은 겹침이 아니다. layout.js 와 같다)
    const b = p.body;
    const body = p.boxed || p.pins.length !== 2 ? b : p.pins[0].d[0] !== 0 ? { ...b, x0: b.x0 + 1, x1: b.x1 - 1 } : { ...b, y0: b.y0 + 1, y1: b.y1 - 1 };
    items.push({ owner: `part ${i}`, what: `${p.ref} body`, box: body });
    for (const t of p.texts) if (t.box) items.push({ owner: `part ${i}`, what: `${p.ref} text ${t.s}`, box: t.box });
    p.powers.forEach((g, j) => items.push({ owner: `power ${i} ${j}`, what: `supply symbol at ${p.ref}.${g.pin}${g.texts.length ? ` (${g.texts[0].s})` : ''}`, box: g.box }));
  });
  L.labels.forEach((l, j) => items.push({ owner: `label ${j}`, what: `label ${l.texts[0]?.s} at ${L.parts[l.part].ref}.${l.pin}`, box: l.box }));
  const overlaps: string[] = [];
  const e = 0.05;
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const [a, b] = [items[i], items[j]];
      if (a.owner === b.owner) continue;
      if (a.box.x0 < b.box.x1 - e && b.box.x0 < a.box.x1 - e && a.box.y0 < b.box.y1 - e && b.box.y0 < a.box.y1 - e) overlaps.push(`${a.what} and ${b.what}`);
    }
  }
  return { length, crossings, overlaps, labeled: L.labeled.length };
}
