// 시험의 도우미. 실제 코어 엔진과 격리 실행기(QuickJS)에 논리를 올려 돌린다.
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { schematic } from './load.ts';
import { modelOf, type Circuit } from './model.ts';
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
