// 설계창, 플러그인의 QuickJS, 로컬 담당 선택 창이 같은 형식을 검사한다. 실행 권한과 대화 식별자는 여기에 넣지 않는다.
import type { BackgroundEngine, PermissionRequest } from './index.ts';

export type Assignment =
  | { mode: 'background'; engine: BackgroundEngine; model?: string; effort?: string }
  | { mode: 'existing' | 'new'; engine: BackgroundEngine };

export type Role = { key: string; name: string; about: string } & (
  | { part: 'lead' }
  | { part: 'work' | 'evaluate' | 'record' | 'loop'; ai: Assignment; permissions?: PermissionRequest }
);
export type Worker = Exclude<Role, { part: 'lead' }>;
export type Value = string | number | boolean | string[];
export type VarKind = 'text' | 'number' | 'yesno' | 'list';
export type Variable = { name: string; type: VarKind; first?: Value; keep?: boolean };
type From = { var: string };
export type Test = { var: string; is: '=' | '!=' | '<' | '<=' | '>' | '>=' | 'has' | 'empty' | 'filled'; to?: Value | From };
type Base = { key: string; title: string };
export type Step =
  | (Base & { do: 'task'; role: string; does: string; gives: string; uses: string[]; sets?: string[] })
  | (Base & {
      do: 'loop';
      role: string;
      inside: Step[];
      conditions: { key: string; text: string }[];
      laps: number;
      after: 'stop' | 'go_on';
    })
  | (Base & { do: 'for'; inside: Step[]; laps: number } & ({ each: string; as: string } | { count: number | string; as?: string }))
  | (Base & {
      do: 'if';
      when: Test[] | { ask: string; role: string; uses: string[] };
      join?: 'all' | 'any';
      then: Step[];
      else?: Step[];
    })
  | { do: 'set'; key: string; name: string; to: Value | From | { add: number } | { push: string } }
  | (Base & { do: 'together'; inside: Step[] })
  | { do: 'end'; key: string; why: string }
  | { do: 'goto'; key: string; to: string; times: number }
  | (Base & { do: 'call'; routine: string; give: Record<string, Value | From>; take: Record<string, string> });
export type Timer = { every: 'minutes'; n: number } | { every: 'day'; time: string; days?: string[] } | { once: string };
export type Routine = Base & {
  goal: string;
  rules?: string;
  vars: Variable[];
  roles: Role[];
  steps: Step[];
  takes?: string[];
  returns?: string[];
  start: { by: 'person' } | { by: 'timer'; at: Timer } | { by: 'call' };
};
export const routineLimits = { routines: 20, roles: 12, variables: 30, steps: 60, tasks: 30, depth: 3, text: 4000, list: 200 };
export function assigned(step: Step): string | undefined {
  if (step.do === 'task' || step.do === 'loop') return step.role;
  if (step.do === 'if' && !Array.isArray(step.when)) return step.when.role;
}
export function flatten(steps: Step[]): Step[] {
  return steps.flatMap((s): Step[] => [
    s,
    ...('inside' in s ? flatten(s.inside) : s.do === 'if' ? [...flatten(s.then), ...flatten(s.else ?? [])] : []),
  ]);
}

type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const isKey = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.-]{0,63}$/u.test(v) &&
  !Object.prototype.hasOwnProperty.call(Object.prototype, v) &&
  v !== 'prototype';
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const word = (v: unknown, max = 80) =>
  typeof v === 'string' && !!v.trim() && v.length <= max && !/[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(v);
export const valueOfType = (v: unknown, type: VarKind) => {
  const text = (x: unknown) => typeof x === 'string' && x.length <= routineLimits.text;
  if (type === 'list') return Array.isArray(v) && v.length <= routineLimits.list && v.every(text);
  return type === 'text' ? text(v) : type === 'yesno' ? typeof v === 'boolean' : Number.isFinite(v);
};

export interface DesignCheck {
  errors: string[];
  warnings: string[];
  calls: number;
  high: boolean;
  needsChat: boolean;
  // 같은 대화에 동시에 다른 임무를 맡기지 않도록 함께 움직이는 역할을 기록한다.
  parallel: [string, string][];
}

// 실행 정보는 설계와 분리된다. 이 형식에는 접속 표, 대화 식별자, 로컬 경로나 허락을 넣지 않는다.
export type RunState = 'running' | 'waiting' | 'paused' | 'done' | 'nothing' | 'ended' | 'limit' | 'stopped' | 'failed';
export type StepState = Exclude<RunState, 'nothing'> | 'skipped' | 'stuck';
export type Verdict = { key: string; met: boolean; reason: string };
export type StepProgress = {
  state: StepState;
  at: number;
  finished?: number;
  summary?: string;
  result?: string;
  files?: string[];
  lap?: number;
  max?: number;
  item?: string;
  left?: number;
  branch?: boolean;
  decided?: number;
  checks?: Verdict[];
  issue?: string;
  attempt?: number;
  ai?: Assignment;
};
// 이전 바퀴의 본문은 사용자가 해당 단계를 열 때만 읽는다.
export type EarlierLap = { key: string; lap: number; item?: string; steps: string[] };
export type RoutineProgress = {
  id: string;
  state: RunState;
  started: number;
  finished?: number;
  calls: number;
  where?: string;
  reason?: string;
  issue?: string;
  marks: Record<string, StepProgress>;
  earlier?: EarlierLap[];
  values: Record<string, Value>;
  written: Record<string, string>;
  files: string[];
};
export type RunSummary = Pick<RoutineProgress, 'id' | 'state' | 'started' | 'finished' | 'calls' | 'reason' | 'files'> & { count?: number };
export const running = (s: RunState) => s === 'running' || s === 'waiting';
export const resumable = (s: RunState) => s === 'paused' || s === 'limit';

/** 입력 전체를 저장 전에 검사한다. 이 함수 안에서는 raw를 신뢰하지 않는다. */
export function checkRoutine(raw: unknown, language: 'en' | 'ko' = 'en'): DesignCheck {
  const say = (en: string, ko: string) => (language === 'ko' ? ko : en);
  const errors: string[] = [],
    warnings: string[] = [];
  const result: DesignCheck = { errors, warnings, calls: 0, high: false, needsChat: false, parallel: [] };
  const bad = (where: string, en: string, ko: string) => {
    if (errors.length < 100) errors.push(where + '  ' + say(en, ko));
  };
  const extra = (value: Fields, keys: string, where: string) => {
    const legal = keys.split(' ');
    for (const k of Object.keys(value))
      if (!legal.includes(k)) bad(where, 'Remove unsupported field ' + k, k + ' 항목은 사용할 수 없습니다.');
  };
  const required = (v: unknown, where: string, max = 4000) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max)
      bad(where, 'Enter text up to ' + max + ' characters.', max + '자 이내로 입력하세요.');
  };
  const list = (v: unknown, path: string, max: number, min = 0): unknown[] => {
    if (!Array.isArray(v) || v.length < min || v.length > max)
      bad(path, 'Expected a list with ' + min + ' to ' + max + ' items.', min + '개에서 ' + max + '개까지 넣을 수 있습니다.');
    return Array.isArray(v) ? v.slice(0, max) : [];
  };
  const keyOf = (v: unknown, path: string, used?: Set<string>) => {
    if (!isKey(v))
      bad(
        path,
        'Use a key of up to 64 letters, numbers, underscores, dots or hyphens, without spaces.',
        '이름에는 공백 없이 글자, 숫자, 밑줄, 점, 붙임표를 64자까지 쓸 수 있습니다.',
      );
    else if (used?.has(v)) bad(path, 'Duplicate key ' + v, v + ' 이름이 겹칩니다.');
    else {
      used?.add(v);
      return v;
    }
    return '';
  };
  const invalid = (where: string) => bad(where, 'Check the value and type.', '값과 종류를 확인하세요.');
  const unavailable = (where: string) => bad(where, 'Not available in this version.', '이 버전에서는 아직 쓸 수 없습니다.');
  if (!object(raw)) {
    invalid('routine');
    return result;
  }
  extra(raw, 'key title goal rules vars roles steps takes returns start', 'routine');
  keyOf(raw.key, 'key');
  required(raw.title, say('Title', '루틴 이름'), 150);
  required(raw.goal, say('Goal', '목적'));
  if (raw.rules !== undefined && raw.rules !== '') required(raw.rules, say('Rules', '규칙'));
  if (!object(raw.start) || raw.start.by !== 'person') unavailable(say('Timer or call', '예약이나 다른 루틴에서 시작'));
  else extra(raw.start, 'by', 'start');
  if (raw.takes !== undefined || raw.returns !== undefined) unavailable('takes / returns');

  const vars = new Map<string, VarKind>();
  const ids = new Set<string>();
  for (const [i, v] of list(raw.vars, say('Variables', '변수'), routineLimits.variables).entries()) {
    const place = say('Variable ', '변수 ') + (i + 1);
    if (!object(v)) {
      invalid(place);
      continue;
    }
    extra(v, 'name type first keep', place);
    const k = keyOf(v.name, place, ids);
    if (typeof v.type !== 'string' || !['text', 'number', 'yesno', 'list'].includes(v.type)) invalid(place);
    else {
      const type = v.type as VarKind;
      if (k) vars.set(k, type);
      if (v.first !== undefined && !valueOfType(v.first, type)) invalid(place + ' ' + say('initial value', '처음 값'));
    }
    if (v.keep !== undefined && typeof v.keep !== 'boolean') invalid(place + ' keep');
  }
  const roles = new Map<string, Role['part']>(),
    names = new Set<string>(),
    roleKeys = new Set<string>();
  let leads = 0;
  for (const [i, role] of list(raw.roles, say('Roles', '역할'), routineLimits.roles, 1).entries()) {
    const p = say('Role ', '역할 ') + (i + 1) + (word((role as Fields)?.name) ? ' (' + (role as Fields).name + ')' : '');
    if (!object(role)) {
      invalid(p);
      continue;
    }
    const k = keyOf(role.key, p, roleKeys);
    if (!word(role.name) || names.has(String(role.name).trim()))
      bad(p, 'Enter a unique, single-line name, up to 80 characters.', '다른 역할과 겹치지 않는 이름을 80자 이내로 입력하세요.');
    else names.add(String(role.name).trim());
    required(role.about, p + ' ' + say('mission', '임무'));
    if (typeof role.part !== 'string' || !['lead', 'work', 'evaluate', 'record', 'loop'].includes(role.part)) invalid(p);
    else if (k) roles.set(k, role.part as Role['part']);
    if (role.part === 'lead') {
      leads++;
      extra(role, 'key name about part', p);
      continue;
    }
    extra(role, 'key name about part ai permissions', p);
    const ai = role.ai;
    if (!object(ai)) {
      bad(p, 'Choose how to assign this role.', '실행 방식을 선택하세요.');
      continue;
    }
    const bg = ai.mode === 'background',
      record = role.part === 'record';
    extra(ai, bg ? 'mode engine model effort' : 'mode engine', p);
    if (ai.engine !== 'codex' && ai.engine !== 'claude') invalid(p + ' ' + say('app', '앱'));
    if (!bg && ai.mode !== 'existing' && ai.mode !== 'new') invalid(p + ' ' + say('mode', '실행 방식'));
    if (!bg) result.needsChat = true;
    for (const name of ['model', 'effort'])
      if (bg && ai[name] !== undefined && (!word(ai[name]) || (ai[name] as string).trim() !== ai[name])) invalid(p + ' ' + name);
    const request = role.permissions;
    if (request === undefined && !record) continue;
    if (!object(request) || (record && !object(request.save)) || (!bg && !record)) {
      bad(
        p,
        'Only background roles request read access. A recorder needs a save proposal in every mode.',
        '읽기 권한은 백그라운드에서만 요청합니다. 기록 역할에는 저장 제안이 필요합니다.',
      );
      continue;
    }
    extra(request, record ? 'save' : 'webSearch webFetch readFolder', p);
    for (const [field, v] of Object.entries(request)) {
      if (!object(v)) {
        invalid(p + ' ' + field);
        continue;
      }
      extra(v, field === 'save' ? 'reason folder how' : field === 'readFolder' ? 'reason folder' : 'reason', p);
      if (!word(v.reason, 500))
        bad(p, 'Give a short reason for each requested permission.', '권한마다 요청하는 이유를 한 줄로 적으세요.');
      if (v.folder !== undefined && !word(v.folder, 300)) invalid(p + ' ' + say('folder', '폴더'));
      if (field === 'save' && v.how !== 'new' && v.how !== 'append') invalid(p + ' ' + say('save mode', '저장 방식'));
    }
  }
  if (leads !== 1) bad('lead', 'One design lead is required.', '설계를 맡은 진행 역할은 하나여야 합니다.');

  const variable = (v: unknown, where: string, type?: VarKind) => {
    const found = typeof v === 'string' ? vars.get(v) : undefined;
    if (!found || (type && found !== type))
      bad(where, 'Select a declared variable of the right type.', '종류가 맞는 변수를 먼저 추가하고 선택하세요.');
    return found;
  };
  const value = (v: unknown, type: VarKind | undefined, where: string) => {
    if (object(v)) {
      extra(v, 'var', where);
      variable(v.var, where, type);
    } else if (!type || !valueOfType(v, type)) invalid(where);
  };
  const loopOwners = new Set<string>();
  const tasks = new Set<string>(),
    used = new Set<string>();
  const reads: { where: string; from: string; available: boolean }[] = [];
  let total = 0,
    work = 0;
  type Effects = { roles: Set<string>; writes: Set<string>; calls: number; available: Set<string> };
  const effects = (available: Set<string>): Effects => ({
    roles: new Set(),
    writes: new Set(),
    calls: 0,
    available: new Set(available),
  });
  function collect(out: Effects, other: Effects, together: boolean, where: string) {
    if (together)
      for (const first of out.roles)
        for (const second of other.roles) {
          if (first === second) bad(where, 'Parallel steps share a role.', '함께 하는 단계에는 다른 역할을 선택하세요.');
          else result.parallel.push([first, second]);
        }
    for (const name of other.roles) out.roles.add(name);
    for (const v of other.writes) {
      if (together && out.writes.has(v))
        bad(where, 'Parallel steps both change ' + v, '함께 하는 단계가 같은 변수 ' + v + ' 값을 바꿉니다.');
      out.writes.add(v);
    }
  }
  function walk(rawSteps: unknown, path: string, available: Set<string>, depth = 0, together = false): Effects {
    const out = effects(available);
    // 잘못된 큰 입력도 한도에 도달하면 아래로 더 내려가지 않는다.
    const steps = list(rawSteps, path, routineLimits.steps, together ? 2 : 1);
    for (const [i, s] of steps.entries()) {
      if (++total > routineLimits.steps) {
        bad(path, 'At most 60 steps.', '단계는 60개까지 넣을 수 있습니다.');
        break;
      }
      const p = path + (i + 1) + (object(s) && word(s.title, 150) ? ' (' + s.title + ')' : '');
      if (!object(s)) {
        invalid(p);
        continue;
      }
      const key = keyOf(s.key, p, ids);
      const before = together ? available : out.available;
      const part = effects(before);
      const role = (r: unknown, allowed: Role['part'][]) => {
        if (typeof r !== 'string' || !allowed.includes(roles.get(r)!))
          bad(p, 'Choose an eligible role for this step.', '단계에 맞는 담당 역할을 고르세요.');
        else {
          part.roles.add(r);
          used.add(r);
        }
      };
      const inputs = (input: unknown) => {
        const seen = new Set<string>();
        for (const id of list(input, p + ' ' + say('inputs', '입력'), 90)) {
          const name = keyOf(id, p, seen);
          if (name && !vars.has(name)) reads.push({ where: p, from: name, available: before.has(name) });
        }
      };
      const schema = (keys: string, titled = true) => {
        extra(s, 'do key ' + (titled ? 'title ' : '') + keys, p);
        if (titled) required(s.title, p + ' ' + say('title', '단계 이름'), 150);
      };
      switch (s.do) {
        case 'task':
          schema('role does gives uses sets');
          role(s.role, ['work', 'evaluate', 'record']);
          required(s.does, p + ' ' + say('instructions', '할 일'));
          required(s.gives, p + ' ' + say('result', '결과'));
          inputs(s.uses);
          if (s.sets !== undefined)
            for (const v of list(s.sets, p + ' sets', 30))
              if (variable(v, p)) {
                if (part.writes.has(v as string)) invalid(p + ' sets');
                part.writes.add(v as string);
              }
          if (key) {
            tasks.add(key);
            part.available.add(key);
          }
          part.calls = 1;
          if (++work > routineLimits.tasks) bad(p, 'At most 30 tasks.', '맡기는 일은 30개까지 넣을 수 있습니다.');
          break;
        case 'for':
        case 'loop': {
          const loop = s.do === 'loop';
          schema('inside laps ' + (loop ? 'role conditions after' : 'as ' + (s.each !== undefined ? 'each' : 'count')));
          if (depth >= routineLimits.depth) bad(p, 'Nest repetitions at most three deep.', '반복은 세 겹까지만 넣을 수 있습니다.');
          if (!positive(s.laps)) bad(p, 'Set a positive whole number of laps.', '최대 횟수를 1 이상의 정수로 입력하세요.');
          if (loop) {
            role(s.role, ['loop']);
            if (typeof s.role === 'string') {
              if (loopOwners.has(s.role)) bad(p, 'A judge may own only one loop.', '판단 역할 하나는 반복 하나만 맡을 수 있습니다.');
              loopOwners.add(s.role);
            }
            if (!['stop', 'go_on'].includes(typeof s.after === 'string' ? s.after : '')) invalid(p + ' after');
            const keys = new Set<string>();
            for (const c of list(s.conditions, p + ' ' + say('conditions', '종료 조건'), 60, 1)) {
              if (!object(c)) {
                invalid(p);
                continue;
              }
              extra(c, 'key text', p);
              keyOf(c.key, p, keys);
              required(c.text, p + ' ' + say('condition', '종료 조건'));
            }
          } else {
            if (s.each !== undefined) variable(s.each, p + ' ' + say('list', '목록'), 'list');
            else if (typeof s.count === 'string') variable(s.count, p + ' ' + say('count', '횟수'), 'number');
            else if (!positive(s.count)) invalid(p + ' ' + say('count', '횟수'));
            if (s.each !== undefined || s.as !== undefined) {
              if (variable(s.as, p + ' ' + say('item', '현재 항목'), s.each !== undefined ? 'text' : 'number'))
                part.writes.add(s.as as string);
            }
          }
          const inner = walk(s.inside, path + (i + 1) + '.', before, depth + 1);
          if (!inner.calls) bad(p, 'A repetition needs at least one AI step.', '반복 안에는 AI가 맡은 단계가 있어야 합니다.');
          collect(part, inner, false, p);
          const laps = positive(s.laps) ? s.laps : 0;
          if (laps > 10) result.high = true;
          part.calls = laps * (inner.calls + (loop ? 1 : 0));
          if (loop || positive(s.count)) part.available = inner.available;
          break;
        }
        case 'if': {
          schema('when join then else');
          if (s.join !== undefined && s.join !== 'all' && s.join !== 'any') invalid(p + ' join');
          if (object(s.when)) {
            extra(s.when, 'ask role uses', p);
            role(s.when.role, ['work', 'evaluate']);
            required(s.when.ask, p + ' ' + say('question', '물음'));
            inputs(s.when.uses);
            part.calls = 1;
          } else {
            for (const t of list(s.when, p + ' ' + say('test', '조건'), 30, 1)) {
              if (!object(t)) {
                invalid(p);
                continue;
              }
              const unary = t.is === 'empty' || t.is === 'filled';
              extra(t, unary ? 'var is' : 'var is to', p);
              const kind = variable(t.var, p);
              if (unary) continue;
              if (t.is === 'has') {
                if (kind !== 'list' && kind !== 'text') invalid(p);
                value(t.to, 'text', p);
              } else {
                if (
                  t.is !== '=' &&
                  t.is !== '!=' &&
                  (kind !== 'number' || !['<', '<=', '>', '>='].includes(typeof t.is === 'string' ? t.is : ''))
                )
                  invalid(p);
                value(t.to, kind, p);
              }
            }
          }
          const yes = walk(s.then, path + (i + 1) + say(' yes ', ' 예 '), before, depth);
          const no =
            s.else === undefined || (Array.isArray(s.else) && !s.else.length)
              ? effects(before)
              : walk(s.else, path + (i + 1) + say(' no ', ' 아니오 '), before, depth);
          collect(part, yes, false, p);
          collect(part, no, false, p);
          part.calls += Math.max(yes.calls, no.calls);
          break;
        }
        case 'together': {
          schema('inside');
          const inner = walk(s.inside, path + (i + 1) + '.', before, depth, true);
          collect(part, inner, false, p);
          part.calls = inner.calls;
          part.available = inner.available;
          break;
        }
        case 'set': {
          schema('name to', false);
          const kind = variable(s.name, p);
          if (kind) part.writes.add(s.name as string);
          if (object(s.to) && 'add' in s.to) {
            extra(s.to, 'add', p);
            if (kind !== 'number' || !Number.isFinite(s.to.add)) invalid(p);
          } else if (object(s.to) && 'push' in s.to) {
            extra(s.to, 'push', p);
            if (kind !== 'list' || !valueOfType(s.to.push, 'text')) invalid(p);
          } else value(s.to, kind, p);
          break;
        }
        case 'end':
          schema('why', false);
          required(s.why, p + ' ' + say('reason', '종료 이유'));
          break;
        case 'goto':
        case 'call':
          unavailable(s.do);
          break;
        default:
          invalid(p);
      }
      collect(out, part, together, p);
      for (const ref of part.available) out.available.add(ref);
      out.calls += part.calls;
    }
    return out;
  }

  const path = say('Step ', '단계 ');
  result.calls = walk(raw.steps, path, new Set()).calls;
  if (!Number.isSafeInteger(result.calls))
    bad(path, 'Too many repetitions to count safely.', '최대 실행 횟수를 계산할 수 있도록 반복 횟수를 줄이세요.');
  result.high ||= result.calls > 100;
  for (const r of reads) {
    if (!tasks.has(r.from)) bad(r.where, 'Unknown input ' + r.from, r.from + ' 입력을 찾을 수 없습니다.');
    else if (!r.available)
      warnings.push(r.where + say(' may receive no result from ', '에서 결과를 아직 받지 못할 수 있습니다. ') + r.from);
  }
  for (const [k, part] of roles) {
    if (part === 'loop' && !loopOwners.has(k)) bad(k, 'Give the loop judge one loop.', '판단을 맡을 반복 하나를 연결하세요.');
    else if (part !== 'lead' && !used.has(k)) warnings.push(k + say(' has no step yet.', ' 역할에 맡긴 단계가 없습니다.'));
  }
  return result;
}
