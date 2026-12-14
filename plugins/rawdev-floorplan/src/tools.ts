// 시험의 도우미. 실제 코어 엔진과 격리 실행기(QuickJS)에 논리를 올려 돌린다.
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { floorplan } from './load.ts';
import { operate } from './ops.ts';
import type { House, Plan } from './plan.ts';

export type Any = Record<string, any>;
export const fresh = () => world('sqlite::memory:', [floorplan]);
export const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
export const snap = async (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant), 'p1'));
export const call = (method: string, args: unknown[]) => runner.call(floorplan, method as 'describe', args as []) as any;
export const read = async (w: World, scope: Any | null = null) => call('project', [await snap(w), scope, []]);
export const houseOf = async (w: World): Promise<House> => (await read(w)).json.house;
export const planOf = async (w: World, f = 'f1'): Promise<Plan> => (await houseOf(w)).floors[f];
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
export const idOf = (list: Record<string, { name: string }>, name: string) => { const id = Object.keys(list).find((k) => list[k].name === name); assert.ok(id, name); return id; };

/** 코어 없이 논리만으로 그린 건물. 계산을 시험할 때 쓴다 */
export function drawn(...steps: OperationStep[]): House {
  const n: Record<string, number> = {};
  return steps.reduce<House>((h, s) => operate(h, s.op, s.input, (p) => `${p}${(n[p] = (n[p] ?? 0) + 1)}`).house, { floors: {}, order: [] });
}
