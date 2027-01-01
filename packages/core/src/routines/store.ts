// 실행은 작업의 기록, 내보내기, AI가 읽는 설계에 포함하지 않는다.
// 현재 진행 중인 실행만 매번 교체한다. 이전 결과는 실행이 바뀔 때 한 번만 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { checkRoutine, resumable, running, type Routine, type RunSummary, type RoutineProgress, type StepProgress } from '@aic/protocol/routine';
import { AicError } from '../engine/engine.ts';
import type { Machine } from './machine.ts';
import { targetKey, type Bindings, type Design, type Target } from './roles.ts';

type Archive = { plan: Routine; view: RoutineProgress };
export type Past = { version: string; summary: RunSummary; laps: number };
export type Execution = {
  design: Design;
  machine: Machine;
  seats: Bindings;
  past: Past[];
  revoked?: string[];
  revision: number;
};
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const invalid = () => new AicError('INVALID_STATE', 'Cannot read or save this local execution. Check the AIC data folder.', 'routine_storage');
export const summary = ({ id, state, started, finished, calls, files, reason }: RoutineProgress): RunSummary =>
  ({ id, state, started, finished, calls, files, reason });
export const live = (e: Execution) => running(e.machine.view.state) || resumable(e.machine.view.state);

export class RunStore {
  private readonly dir?: string;
  private readonly rows = new Map<string, Execution>();
  private readonly memory = new Map<string, Archive | Record<string, StepProgress>>();
  private readonly unavailable = new Set<string>();
  constructor(data: string | undefined, private readonly log: (message: string) => void) {
    if (!data) return;
    this.dir = path.join(data, 'routine-runs');
    if (!fs.existsSync(this.dir)) return;
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      try {
        const row = this.read(name) as Execution;
        if (checkRoutine(row.design.plan).errors.length || this.name(row.design) !== name ||
            !Number.isSafeInteger(row.revision) || !row.machine.view.id || !Array.isArray(row.past)) throw invalid();
        this.rows.set(targetKey(row.design), row);
      } catch {
        this.unavailable.add(name);
        log('Failed to verify an execution. It will not run or be overwritten.');
      }
    }
  }
  private name(target: Target, id?: string) {
    return digest(targetKey(target)) + (id ? '-' + digest(id) : '') + '.json';
  }
  private read(name: string): unknown {
    const row = JSON.parse(fs.readFileSync(path.join(this.dir!, name), 'utf8'));
    if (row.format !== 1 || digest(JSON.stringify(row.data)) !== row.digest) throw invalid();
    return row.data;
  }
  private write(name: string, data: unknown) {
    if (!this.dir) return;
    const dest = path.join(this.dir, name), tmp = dest + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const payload = JSON.stringify(data);
      fs.writeFileSync(tmp, '{"format":1,"digest":"' + digest(payload) + '","data":' + payload + '}', { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(tmp, dest);
    } catch {
      throw invalid();
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { this.log('Could not remove a temporary execution file.'); }
    }
  }
  private forget(name: string) {
    this.memory.delete(name);
    if (this.dir) {
      try { fs.rmSync(path.join(this.dir, name), { force: true }); }
      catch { this.log('Could not remove an old execution file.'); }
    }
  }
  private forgetRun(d: Design, id: string, laps: number) {
    this.forget(this.name(d, id));
    for (let i = 0; i < laps; i++) this.forget(this.name(d, id + '.' + i));
  }
  all() { return [...this.rows.values()]; }
  get(target: Target) {
    if (this.unavailable.has(this.name(target))) throw invalid();
    return this.rows.get(targetKey(target));
  }
  current(e: Execution) { return this.rows.get(targetKey(e.design)) === e; }
  save(e: Execution) {
    // 먼저 바퀴별 결과를 확정한다. 중간에 꺼져도 현재 실행이 가리키는 파일은 모두 읽을 수 있다.
    for (const lap of e.machine.retired ?? []) {
      const name = this.name(e.design, e.machine.view.id + '.' + lap.index);
      if (this.dir) this.write(name, lap.marks);
      else this.memory.set(name, lap.marks);
    }
    delete e.machine.retired;
    // 할 일 없음으로 끝나면 기존 결과 20개를 그대로 유지한다.
    const expired: Past[] = [];
    if (!live(e) && e.machine.view.state !== 'nothing') {
      let count = 1;
      e.past = e.past.filter(row => {
        if (row.summary.state !== 'nothing') count++;
        if (count <= 20) return true;
        expired.push(row);
        return false;
      });
    }
    e.revision++;
    this.write(this.name(e.design), e);
    this.rows.set(targetKey(e.design), e);
    for (const old of expired) this.forgetRun(e.design, old.summary.id, old.laps);
  }
  start(d: Design, seats: Bindings, machine: Machine): Execution {
    const prior = this.get(d);
    const e: Execution = { design: d, machine, seats, past: [], revision: 0 };
    let discard: Past | undefined;
    if (prior && prior.design.origin === d.origin) {
      const view = prior.machine.view;
      const first = { version: prior.design.version, summary: summary(view), laps: view.earlier?.length ?? 0 };
      const before = prior.past.slice();
      if (view.state === 'nothing') {
        if (before[0]?.summary.state === 'nothing') {
          first.summary.count = (before.shift()!.summary.count ?? 1) + 1;
        }
        discard = { ...first };
        first.laps = 0;
      } else {
        const name = this.name(d, view.id);
        const archive = { plan: prior.design.plan, view };
        if (this.dir) this.write(name, archive);
        else this.memory.set(name, archive);
      }
      e.past = [first, ...before];
    }
    this.save(e);
    if (discard?.laps) this.forgetRun(d, discard.summary.id, discard.laps);
    return e;
  }
  history(e: Execution, id: string): Archive {
    if (e.machine.view.id === id) return { view: e.machine.view, plan: e.design.plan };
    const prior = e.past.find(row => row.summary.id === id);
    if (!prior || prior.summary.state === 'nothing') throw invalid();
    const name = this.name(e.design, id);
    try {
      const archive = (this.dir ? this.read(name) : this.memory.get(name)) as Archive;
      if (archive.view.id !== id) throw invalid();
      return archive;
    }
    catch { throw invalid(); }
  }
  earlier(e: Execution, view: RoutineProgress, index: number, key: string): StepProgress {
    if (!Number.isSafeInteger(index) || !view.earlier?.[index]?.steps.includes(key)) throw invalid();
    const name = this.name(e.design, view.id + '.' + index);
    try {
      const data = (this.dir ? this.read(name) : this.memory.get(name)) as Record<string, StepProgress>;
      if (!Object.hasOwn(data, key)) throw invalid();
      return data[key];
    } catch { throw invalid(); }
  }
  remove(e: Execution) {
    if (!this.current(e)) return;
    this.rows.delete(targetKey(e.design));
    this.forget(this.name(e.design));
    this.forgetRun(e.design, e.machine.view.id, e.machine.view.earlier?.length ?? 0);
    for (const old of e.past) this.forgetRun(e.design, old.summary.id, old.laps);
  }
}
