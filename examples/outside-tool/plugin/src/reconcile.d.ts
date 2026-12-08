// Types of reconcile.js for the tests of the AIC source.

export interface OtValues {
  name: string;
  x: number;
  y: number;
  color: string;
}
export interface OtWorkBox extends OtValues {
  id: string;
  toolId: string | null;
}
export interface OtWork {
  link: string | null;
  boxes: OtWorkBox[];
}
export interface OtSceneBox extends OtValues {
  id: string;
  aicId: string | null;
  base: OtValues | null;
}
export interface OtScene {
  link: string | null;
  boxes: OtSceneBox[];
  removed: Array<{ id: string; aicId: string | null; base: OtValues }>;
}
export interface OtSend {
  create: Array<OtValues & { aicId: string }>;
  set: Array<Partial<OtValues> & { id: string; expect?: OtValues; aicId?: string; base?: OtValues }>;
  remove: Array<{ id: string; expect?: OtValues }>;
  forget: string[];
}
export interface OtStep {
  op: 'tool.take' | 'tool.removed' | 'tool.add';
  input: Record<string, unknown>;
}
export interface OtConflict {
  kind: 'both_changed' | 'changed_here_removed_there' | 'removed_here_changed_there';
  box: string;
  toolId: string;
  here: OtValues | null;
  there: OtValues | null;
  base: OtValues | null;
}
export interface OtPlan {
  link: 'none' | 'elsewhere' | 'linked';
  send: OtSend;
  steps: OtStep[];
  waiting: number;
  conflicts: OtConflict[];
  problems: Array<{ kind: 'bad_box' | 'same_tool_id'; toolId: string | null; count?: number }>;
  toolOf: Record<string, string>;
  recordOf: Record<string, string>;
}

export function otValues(o: OtValues): OtValues;
export function otSame(a: OtValues | null | undefined, b: OtValues | null | undefined): boolean;
export function otReconcile(work: OtWork | null, scene: OtScene | null, opts: { canWrite: boolean }): OtPlan;
export function otChoose(c: OtConflict, side: 'tool' | 'work'): { send: OtSend; steps: OtStep[] };
export function otCalls(send: OtSend): Array<{ action: 'create_boxes' | 'set_boxes' | 'delete_boxes'; input: Record<string, unknown> }>;
