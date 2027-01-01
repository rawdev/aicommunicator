// 코어의 실행 파일에만 보관한다. 화면 기록(view), 내보내는 설계, 다른 역할의 입력에는 메모를 넣지 않는다.
import { createHash } from 'node:crypto';
import { sameContent } from '@aic/protocol';
import { assigned, flatten, routineLimits, valueOfType, type Routine, type Step, type Value } from '@aic/protocol/routine';
import type { Machine } from './machine.ts';

export const handoffLimit = 800;
type Desk = { role: string; step: string; tag: string; item?: string };
type Note = Desk & { text: string; at: number };
export type LocalContext = { notes: Note[]; kept: Record<string, Value> };
export const emptyContext = (): LocalContext => ({ notes: [], kept: {} });

// 작업의 출처와 화면, 루틴 record는 RunStore가 먼저 확인한다. AI나 대화창만 바뀐 경우에는
// 같은 일을 이어 맡는다. 임무, 규칙, 입력 구조가 달라지면 예전 자료를 새 임무에 넘기지 않는다.
function definition(plan: Routine) {
  const lists = new Set(flatten(plan.steps).flatMap(s => s.do === 'for' && 'each' in s ? [s.each] : []));
  return {
    key: plan.key, goal: plan.goal, rules: plan.rules, steps: plan.steps,
    roles: plan.roles.map(({ key, part, about }) => ({ key, part, about })),
    vars: plan.vars.map(v => lists.has(v.name) && !v.keep ? { ...v, first: undefined } : v),
  };
}

export function nextContext(plan: Routine, prior?: { plan: Routine; context?: LocalContext }): LocalContext {
  const before = prior?.context;
  if (!prior || !before || !sameContent(definition(plan), definition(prior.plan))) return emptyContext();
  const kept = Object.fromEntries(plan.vars.flatMap(v => {
    const value = before.kept[v.name];
    return v.keep && valueOfType(value, v.type) ? [[v.name, value]] : [];
  }));
  // 목록 자체가 바뀌면 목록 전체를 다룬 메모를 넘기지 않는다. 항목별 메모는 순서와 관계없이
  // 아래에서 실제로 순회할 항목과 비교한다. 실행 중에 목록을 만드는 설계도 있기 때문이다.
  const changed = new Set(plan.vars.filter((v, i) => !sameContent(v.first, prior.plan.vars[i].first)).map(v => v.name));
  let notes = before.notes.slice();
  for (const list of changed) {
    const steps = new Set(flatten(plan.steps).flatMap(s => s.do === 'for' && 'each' in s && s.each === list
      ? flatten(s.inside).map(child => child.key) : []));
    notes = notes.filter(note => steps.has(note.step));
  }
  return { notes, kept };
}

// 반복의 순번이나 화면에 짧게 표시할 이름은 식별자가 될 수 없다.
// 바깥 목록에서 안쪽 목록까지, 바퀴를 시작할 때 확정한 원래 항목 전체로 구별한다.
function desk(run: Machine, path: Step[]): Desk {
  const step = path.at(-1)!;
  const role = assigned(step)!;
  const subjects = path.flatMap(s => {
    if (s.do !== 'for' || !('each' in s)) return [];
    const items = run.frames[s.key]?.items;
    const lap = run.view.marks[s.key]?.lap;
    if (!Array.isArray(items) || !lap || typeof items[lap - 1] !== 'string') throw Error('Missing active list item');
    return [[s.key, items[lap - 1]]];
  });
  const tag = createHash('sha256').update(JSON.stringify([role, step.key, subjects])).digest('hex');
  const item = subjects.map(([, name]) => name.length > 80 ? [...name].slice(0, 80).join('') + '…' : name).join(' / ');
  return { role, step: step.key, tag, ...(item ? { item } : {}) };
}

export function priorNote(run: Machine, path: Step[]) {
  if (!run.context?.notes.length) return;
  const key = desk(run, path);
  const note = run.context.notes.find(n => n.role === key.role && n.step === key.step && n.tag === key.tag);
  if (note) return { savedAt: new Date(note.at).toISOString(), text: note.text };
}

export function rememberNote(run: Machine, path: Step[], text: string | undefined, now: number) {
  const context = run.context ??= emptyContext();
  const key = desk(run, path);
  // 책상마다 최근 목록 항목 200개까지 남긴다. 한 항목에는 최신 메모 하나만 쓴다.
  let count = text ? 1 : 0;
  context.notes = context.notes.filter(n => {
    if (n.role !== key.role || n.step !== key.step) return true;
    return n.tag !== key.tag && ++count <= routineLimits.list;
  });
  if (text) context.notes.unshift({ ...key, text, at: now });
}

// 사용자가 중간에 멈춘 실행이나 실패한 실행이 다음 시작 값을 바꾸지 않는다.
export function rememberValues(plan: Routine, run: Machine) {
  const context = run.context ??= emptyContext();
  context.kept = Object.fromEntries(plan.vars.flatMap(v => {
    const value = run.view.values[v.name];
    return v.keep && value !== undefined ? [[v.name, value]] : [];
  }));
}
