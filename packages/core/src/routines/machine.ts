// 브라우저나 AI가 다음 단계를 정하지 않는다. 한 번에 한 전이만 하고, 호출자가 다음 전이 전에 저장한다.
import { assigned, flatten, running, valueOfType, type Routine, type RoutineProgress, type Step, type StepProgress, type Test, type Value, type Verdict } from '@aic/protocol/routine';
import { z } from 'zod';
import { emptyContext, handoffLimit, priorNote, rememberNote, rememberValues, type LocalContext } from './context.ts';

type Loop = Extract<Step, { do: 'loop' }>;
type Frame = {
  items?: string[] | number;
  blocked?: boolean;
  // 병렬 갈래는 시작 당시의 값과 그 갈래에서 직접 변경한 값만 읽는다.
  before?: Record<string, Value>;
  previous?: Record<string, string>;
  judgment?: Verdict[];
  fix?: string;
  from?: string;
};
export type Job = {
  id: string;
  role: string;
  key: string;
  stage: 'ready' | 'sent' | 'read';
  tries: number;
  saving?: boolean;
  titles?: string[];
  received?: string;
};
export type Machine = {
  view: RoutineProgress;
  // 이전 버전에서 저장한 실행에는 이 칸이 없다.
  context?: LocalContext;
  // 다음 바퀴가 시작되면 저장소가 지난 결과만 따로 기록한다.
  retired?: { index: number; marks: Record<string, StepProgress> }[];
  frames: Record<string, Frame>;
  jobs: Record<string, Job>;
  serial: number;
  unmet: Record<string, Verdict[]>;
};

export function machine(plan: Routine, id: string, now: number, context = emptyContext()): Machine {
  const values = Object.fromEntries(plan.vars.flatMap(v => v.first === undefined ? [] : [[v.name, v.first]]));
  return {
    context,
    view: { id, state: 'running', started: now, calls: 0, values: { ...values, ...context.kept }, marks: {}, written: {}, files: [] },
    frames: {}, jobs: {}, serial: 0, unmet: {},
  };
}

const nested = (s: Step) => 'inside' in s ? s.inside : s.do === 'if' ? [...s.then, ...s.else ?? []] : [];
function parents(steps: Step[], key: string): Step[] {
  for (const s of steps) {
    if (s.key === key) return [s];
    const path = parents(nested(s), key);
    if (path.length) return [s, ...path];
  }
  return [];
}
const complete = (m?: StepProgress) => m?.state === 'done' || m?.state === 'skipped' || m?.state === 'stuck';
const brief = (s: string) => [...s.replace(/\s+/g, ' ').trim()].slice(0, 100).join('');
const empty = (v?: Value) => v === undefined || v === '' || (Array.isArray(v) && !v.length);

function matches(test: Test, vars: Record<string, Value>) {
  const left = vars[test.var];
  if (test.is === 'empty') return empty(left);
  if (test.is === 'filled') return !empty(left);
  const raw = test.to;
  const right = raw && typeof raw === 'object' && 'var' in raw ? vars[raw.var] : raw;
  if (left === undefined || right === undefined) return false;
  switch (test.is) {
    case '=': return JSON.stringify(left) === JSON.stringify(right);
    case '!=': return JSON.stringify(left) !== JSON.stringify(right);
    case 'has': return (Array.isArray(left) || typeof left === 'string') && typeof right === 'string' && left.includes(right);
    case '<': return left < right;
    case '<=': return left <= right;
    case '>': return left > right;
    case '>=': return left >= right;
  }
}

// 함께 시작한 다른 갈래의 값은 합류하기 전까지 읽지 않는다.
function scope(plan: Routine, run: Machine, key: string) {
  const { view } = run;
  const path = parents(plan.steps, key);
  const excluded = new Set<string>();
  let values = view.values;
  for (const [i, parent] of path.entries()) {
    if (parent.do !== 'together' || !path[i + 1]) continue;
    const branch = path[i + 1];
    const local = new Set(flatten([branch]).map(s => s.key));
    for (const other of flatten(parent.inside)) if (!local.has(other.key)) excluded.add(other.key);
    values = { ...run.frames[parent.key].before };
    for (const [name, source] of Object.entries(view.written)) {
      if (local.has(source)) values[name] = view.values[name];
    }
  }
  return { values, path, excluded };
}

export function taskData(plan: Routine, run: Machine, key: string) {
  const { values, path, excluded } = scope(plan, run, key);
  const step = path.at(-1)!;
  const { marks } = run.view;
  const uses = step.do === 'task' ? step.uses : step.do === 'if' && !Array.isArray(step.when) ? step.when.uses : [];
  const inputs = Object.fromEntries(uses.map(k => [k, excluded.has(k) || marks[k]?.state === 'stuck' ? null : values[k] ?? marks[k]?.result ?? null]));
  const loops = path.filter(s => s.do === 'loop' || s.do === 'for').map(s => ({
    key: s.key, lap: marks[s.key].lap, max: marks[s.key].max,
    ...(s.do === 'loop' && run.frames[s.key]?.fix ? { correction: run.frames[s.key].fix, previous: run.frames[s.key].previous?.[key] } : {}),
  }));
  const previousWork = priorNote(run, path);
  const common = { inputs, loops, unmet: run.unmet, ...(previousWork ? { previousWork } : {}) };
  if (step.do === 'task') return {
    ...common, task: step.does, output: step.gives,
    sets: Object.fromEntries((step.sets ?? []).map(name => [name, plan.vars.find(v => v.name === name)!.type])),
  };
  if (step.do === 'if' && !Array.isArray(step.when)) return { ...common, question: step.when.ask };
  if (step.do !== 'loop') throw Error('Not an AI step');
  return {
    ...common, conditions: step.conditions, restartAt: step.inside.map(s => s.key), previousJudgment: run.frames[key].judgment,
    results: flatten(step.inside).map(s => {
      const m = marks[s.key];
      return { key: s.key, state: m?.state, output: m?.result, decision: m?.branch };
    }),
  };
}

function write(plan: Routine, view: RoutineProgress, source: string, name: string, value: Value) {
  const v = plan.vars.find(v => v.name === name);
  if (!v || !valueOfType(value, v.type)) throw Error('Invalid variable ' + name);
  view.values[name] = value;
  view.written[name] = source;
}

const reason = z.string().trim().min(1).max(4000);
const summary = z.string().trim().min(1).max(100).optional();
const handoff = z.string().trim().max(handoffLimit).optional();
const blocked = z.strictObject({ status: z.literal('stuck'), reason, permission: z.boolean().optional(), summary });
const output = z.strictObject({
  status: z.literal('done'), output: z.string().trim().min(1).max(100000), sets: z.record(z.string(), z.unknown()).optional(), summary, handoff,
});
const decision = z.strictObject({ status: z.literal('done'), answer: z.boolean(), reason, summary, handoff });
const judgment = z.strictObject({
  status: z.enum(['done', 'more', 'stop']), reason, summary, handoff,
  checks: z.array(z.strictObject({ key: z.string(), met: z.boolean(), reason })).min(1).max(60),
  from: z.string().optional(), fix: reason.optional(),
});
type Answer = z.infer<typeof blocked | typeof output | typeof decision | typeof judgment>;

// 형식 오류는 요청을 소모하지 않는다. 같은 담당이 같은 호출에서 수정할 수 있다.
export function parseAnswer(plan: Routine, step: Step, raw: string): Answer {
  if (raw.length > 100000) throw Error('Keep the JSON result under 100000 characters.');
  let data;
  try { data = JSON.parse(raw); } catch { throw Error('Submit a JSON string in the requested format, without a code fence.'); }
  const schema = data?.status === 'stuck' ? blocked : step.do === 'task' ? output : step.do === 'if' ? decision : judgment;
  const result = schema.safeParse(data);
  if (!result.success) throw Error('Check result fields: ' + result.error.issues.slice(0, 4).map(i => i.path.join('.') + ' ' + i.message).join(', '));
  const answer = result.data;
  if ('output' in answer && step.do === 'task') {
    const sets = answer.sets ?? {};
    const names = step.sets ?? [];
    if (Object.keys(sets).length !== names.length || names.some(name => !Object.hasOwn(sets, name) || !valueOfType(sets[name], plan.vars.find(v => v.name === name)!.type))) {
      throw Error('Return exactly the declared sets, with the specified types and within the variable limits.');
    }
  }
  if ('checks' in answer && step.do === 'loop') {
    if (step.conditions.length !== answer.checks.length || step.conditions.some(c => !answer.checks.some(v => v.key === c.key)))
      throw Error('Report every condition exactly once.');
    if (answer.status === 'done' && answer.checks.some(c => !c.met)) throw Error('Only choose done when all conditions are met.');
    if (answer.status === 'more' && (!answer.fix || !step.inside.some(s => s.key === answer.from)))
      throw Error('Choose a direct child key for from and specify fix.');
  }
  return answer;
}

function skip(run: Machine, list: Step[], now: number, pendingOnly = false) {
  for (const step of flatten(list)) {
    const m = run.view.marks[step.key];
    if (pendingOnly && complete(m)) continue;
    run.view.marks[step.key] = { state: 'skipped', at: now, finished: now };
    delete run.jobs[step.key];
  }
}

export function stopAt(run: Machine, state: 'paused' | 'failed' | 'stopped' | 'limit' | 'ended', now: number, key?: string, issue?: string, reason?: string) {
  const view = run.view;
  Object.assign(view, { state, where: key, issue, reason, finished: state === 'paused' || state === 'limit' ? undefined : now });
  for (const [k, m] of Object.entries(view.marks)) {
    if ((k === key || m.state === 'running' || m.state === 'waiting' || m.state === 'paused' || m.state === 'limit') && !complete(m)) {
      m.state = state;
      m.finished = now;
      if (k === key) {
        m.issue = issue;
        if (reason) { m.result = reason; m.summary = brief(reason); }
      }
    }
  }
}

function clearChildren(run: Machine, parent: Loop | Extract<Step, { do: 'for' }>, list: Step[]) {
  const { view } = run;
  const turn = view.marks[parent.key];
  const marks: Record<string, StepProgress> = {};
  if (parent.do === 'loop') {
    marks[parent.key] = { ...turn, state: 'done', finished: turn.decided };
  }
  for (const s of flatten(list)) {
    const m = view.marks[s.key];
    if (m && (m.result !== undefined || m.branch !== undefined || m.files?.length)) marks[s.key] = m;
    delete run.view.marks[s.key];
    delete run.jobs[s.key];
    delete run.frames[s.key];
    delete run.unmet[s.key];
  }
  const steps = Object.keys(marks);
  if (steps.length) {
    const laps = view.earlier ??= [];
    (run.retired ??= []).push({ index: laps.length, marks });
    laps.push({ key: parent.key, lap: turn.lap!, ...(turn.item ? { item: brief(turn.item) } : {}), steps });
  }
}

function select(run: Machine, step: Extract<Step, { do: 'if' }>, answer: boolean, now: number) {
  Object.assign(run.view.marks[step.key], { branch: answer, decided: now });
  skip(run, answer ? step.else ?? [] : step.then, now);
}

function nextLap(run: Machine, step: Loop) {
  const frame = run.frames[step.key];
  const m = run.view.marks[step.key];
  frame.previous = Object.fromEntries(flatten(step.inside).flatMap(s => {
    const r = run.view.marks[s.key]?.result;
    return r ? [[s.key, r]] : [];
  }));
  frame.judgment = m.checks;
  delete frame.blocked;
  clearChildren(run, step, step.inside.slice(step.inside.findIndex(s => s.key === frame.from)));
  run.view.marks[step.key] = { state: 'running', lap: m.lap! + 1, max: m.max, at: m.at };
}

export function answerStep(plan: Routine, run: Machine, key: string, answer: Answer, now: number) {
  const { view } = run;
  const path = parents(plan.steps, key);
  const step = path.pop()!;
  const m = view.marks[key];
  if (!running(view.state) || !run.jobs[key]) throw Error('Inactive step');
  const text = 'output' in answer ? answer.output : answer.reason;
  Object.assign(m, { summary: brief(answer.summary ?? text), result: text, finished: now, issue: undefined });
  view.state = 'running';
  if (answer.status === 'stuck') {
    const loop = path.findLast(s => s.do === 'loop');
    if (!loop || step.do === 'loop' || answer.permission || m.files?.length) {
      stopAt(run, 'paused', now, key, answer.permission ? 'permission' : 'stuck', text);
      return;
    }
    m.state = 'stuck';
    // 막힌 이유를 후속 단계가 작업 결과로 오인해 기록하지 않도록 판단 역할에 넘긴다.
    run.frames[loop.key].blocked = true;
    delete run.jobs[key];
    if (step.do === 'if') skip(run, nested(step), now);
    return;
  }
  delete run.jobs[key];
  if ('output' in answer) {
    for (const [name, value] of Object.entries(answer.sets ?? {})) write(plan, view, key, name, value as Value);
    m.state = 'done';
  } else if ('answer' in answer && step.do === 'if') {
    m.state = 'running';
    delete m.finished;
    select(run, step, answer.answer, now);
  } else if ('checks' in answer && step.do === 'loop') {
    m.decided = now;
    m.checks = answer.checks;
    if (answer.status === 'more') {
      Object.assign(run.frames[key], { from: answer.from, fix: answer.fix });
      if (m.lap! < m.max!) return nextLap(run, step);
    }
    if (answer.status !== 'done') {
      if (step.after === 'stop') {
        stopAt(run, answer.status === 'more' ? 'limit' : 'ended', now, key, 'loop', answer.reason);
        return;
      }
      run.unmet[key] = answer.checks.filter(c => !c.met);
    }
    m.state = 'done';
  } else throw Error('Answer does not match the step');
  // 전문에서 추출한 표시용 앞부분은 다음 AI에게 자동으로 보내지 않는다.
  if (answer.status === 'done') rememberNote(run, [...path, step], answer.handoff ?? answer.summary, now);
}

// 다시 맡기면 이전 임무의 번호를 재사용하지 않는다. 저장된 문서는 다시 쓰지 않는다.
export function retry(plan: Routine, run: Machine, now: number, extra?: number) {
  const { view } = run;
  const step = flatten(plan.steps).find(s => s.key === view.where);
  if (view.state === 'limit' && step?.do === 'loop') {
    const m = view.marks[step.key];
    if (extra) {
      m.max! += extra;
      nextLap(run, step);
    } else {
      run.unmet[step.key] = m.checks!.filter(c => !c.met);
      m.state = 'done';
    }
  } else if (view.state !== 'paused') throw Error('Not paused');
  for (const [key, m] of Object.entries(view.marks)) {
    if (m.state !== 'paused' && m.state !== 'limit') continue;
    m.state = 'running';
    delete m.finished;
    delete m.issue;
    const job = run.jobs[key];
    if (job) {
      job.stage = 'ready';
      job.id = view.id + '.' + ++run.serial;
      job.tries = 0;
      delete job.received;
      m.at = now;
      delete m.summary;
      delete m.result;
    }
  }
  Object.assign(view, { state: 'running', where: undefined, reason: undefined, issue: undefined, finished: undefined });
}

function forItem(plan: Routine, run: Machine, step: Extract<Step, { do: 'for' }>) {
  const m = run.view.marks[step.key];
  const list = run.frames[step.key].items!;
  const item = typeof list === 'number' ? m.lap! : list[m.lap! - 1];
  if (step.as) write(plan, run.view, step.key, step.as, item);
  m.item = String(item);
}

/** false면 실행할 코드가 없다. AI 또는 사용자 입력을 기다린다. */
export function advance(plan: Routine, run: Machine, now: number): boolean {
  const { view, frames, jobs } = run;
  if (!running(view.state)) return false;
  const marks = view.marks;
  const many = (list: Step[], parallel = false): boolean => {
    for (const s of list) {
      if (complete(marks[s.key])) continue;
      if (move(s)) return true;
      if (!parallel) return false;
    }
    return false;
  };
  const move = (s: Step): boolean => {
    const k = s.key;
    if (jobs[k]) return false;
    const first = !marks[k];
    const m = marks[k] ??= { state: 'running', at: now };
    const finish = () => {
      m.state = 'done';
      m.finished = now;
      delete frames[k];
      return true;
    };
    const queue = () => {
      jobs[k] = { key: k, role: assigned(s)!, id: view.id + '.' + ++run.serial, stage: 'ready', tries: 0 };
      m.state = 'running';
      m.at = now;
      return true;
    };
    const values = () => scope(plan, run, k).values;
    switch (s.do) {
      case 'set': {
        const vars = values(), value = s.to;
        const old = vars[s.name];
        const next = typeof value !== 'object' || Array.isArray(value) ? value
          : 'var' in value ? vars[value.var]
          : 'add' in value ? Number(old ?? 0) + value.add : [...(old as string[] ?? []), value.push];
        write(plan, view, k, s.name, next);
        return finish();
      }
      case 'end':
        finish();
        for (const parent of parents(plan.steps, k).slice(0, -1)) {
          Object.assign(marks[parent.key], { state: 'done', finished: now });
        }
        skip(run, plan.steps, now, true);
        Object.assign(view, { state: 'nothing', finished: now, reason: s.why, where: k });
        rememberValues(plan, run);
        return true;
      case 'task': return queue();
      case 'if': {
        if (m.branch === undefined) {
          if (!Array.isArray(s.when)) return queue();
          const vars = values();
          select(run, s, s.when[s.join === 'any' ? 'some' : 'every'](t => matches(t, vars)), now);
          return true;
        }
        const branch = m.branch ? s.then : s.else ?? [];
        return branch.every(child => complete(marks[child.key])) ? finish() : many(branch);
      }
      case 'together':
        if (first) {
          frames[k] = { before: { ...values() } };
          return true;
        }
        return s.inside.every(child => complete(marks[child.key])) ? finish() : many(s.inside, true);
      case 'for':
      case 'loop': {
        if (first) {
          const frame: Frame = frames[k] = {};
          m.lap = 1;
          m.max = s.laps;
          if (s.do === 'for') {
            const vars = values();
            const items = 'each' in s ? vars[s.each] ?? [] : typeof s.count === 'number' ? s.count : vars[s.count] ?? 0;
            if (!Array.isArray(items) && (typeof items !== 'number' || !Number.isSafeInteger(items) || items < 0))
              throw Error('Invalid repeat count');
            const size = typeof items === 'number' ? items : items.length;
            frame.items = items;
            m.max = Math.min(size, s.laps);
            m.left = size - m.max;
            if (!m.max) {
              m.lap = 0;
              skip(run, s.inside, now);
              return finish();
            }
            forItem(plan, run, s);
          }
          return true;
        }
        if (s.do === 'loop' && frames[k].blocked) {
          // 같은 바퀴의 다른 갈래에서 이미 시작한 임무는 끝날 때까지 기다린다.
          if (flatten(s.inside).some(child => jobs[child.key])) return false;
          skip(run, s.inside, now, true);
          return queue();
        }
        if (!s.inside.every(child => complete(marks[child.key]))) return many(s.inside);
        if (s.do === 'loop') return queue();
        if (m.lap! >= m.max!) return finish();
        clearChildren(run, s, s.inside);
        m.lap!++;
        forItem(plan, run, s);
        return true;
      }
      default: throw Error('Unsupported step');
    }
  };
  if (plan.steps.every(s => complete(marks[s.key]))) {
    view.state = 'done';
    view.finished = now;
    rememberValues(plan, run);
    return true;
  }
  return many(plan.steps);
}
