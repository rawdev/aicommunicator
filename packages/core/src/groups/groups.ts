// 화면 그룹(032 43.2절). 그룹은 공통 record(type group, owner 없음, id g1)이고 인스턴스 record 의 group 칸이 그 그룹을 가리킨다. 그룹과 인스턴스
// record 는 공통에만 있으므로 부딪힘이 없다. 그룹을 바꾸는 일은 모두 이름 바꾸기처럼 공통 history 에 바로 넣는 revision 하나다(kind instance).
// 사람만 바꾼다. AI 는 add_instance 의 group 으로 제안만 하고(엔진의 addInstance), 그 그룹은 사람이 확정하거나 푼다.
import { isRevisionId, type GroupsRequest, type OperationResponse, type RecordId } from '@aic/protocol';
import { AicError, groupNameProblem, instanceListProblem, movedInstance, type Engine, type RequestContext } from '../engine/engine.ts';
import type { ChangeRow, DocTx, StoredRecord } from '../store/store.ts';
import { GROUP_PREFIX, GROUP_TYPE, nextGroupOrder, type GroupContent, type InstanceContent } from '../switch/editing.ts';

const ACTIONS: ReadonlySet<string> = new Set(['add', 'rename', 'remove', 'move', 'confirm', 'order']);

/** AI 키가 엔진까지 왔을 때의 거절 글. 서버는 AI 키를 403 으로 막는다. */
const PERSON_ONLY = 'The person makes and changes screen groups on the screen. The AI suggests a group only with group in add_instance';

/** 한 번의 그룹 바꾸기가 쓸 것. */
interface Planned {
  changes: ChangeRow[];
  summary: string;
  cause: Record<string, unknown>;
  group?: RecordId;
}

/** 그 화면을 그룹 g 에 넣거나(g 가 null 이면 그룹 밖으로) 바꾼 내용. group 칸은 그룹 밖이면 두지 않는다. */
function withGroup(c: InstanceContent, g: RecordId | null): InstanceContent {
  const { group: _group, ...rest } = c;
  return g ? { ...rest, group: g } : rest;
}

export class ScreenGroups {
  constructor(private readonly engine: Engine) {}

  /** 그룹 하나를 바꾼다(032 43.2절 2번, 3번). 요청의 모양은 저장 작업 밖에서 본다. */
  async change(ctx: RequestContext, req: GroupsRequest): Promise<OperationResponse> {
    const problem = shapeProblem(req);
    if (problem) return this.engine.failure(ctx, new AicError('INVALID_INPUT', problem));
    return this.engine.event(ctx, req, async (tx, _plugin, merged) => {
      await this.engine.requirePerson(tx, ctx, PERSON_ONLY);
      const groups = await this.engine.groupState(tx);
      const instances = new Map((await tx.commonRecordsOfType('instance')).filter((r) => r.owner === null).map((r) => [r.id, r]));
      const planned = await this.plan(tx, req, groups, instances);
      const rev = await this.engine.history.appendCommonRevision(
        tx,
        { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause: planned.cause, summary: planned.summary, changes: planned.changes },
        [],
      );
      const created = planned.changes.filter((c) => c.before === null).map((c) => c.record);
      const out = await this.engine.success(ctx, tx, req.base, rev, { changes: planned.changes, ids: {}, created, summary: planned.summary, notices: [] }, merged);
      return planned.group ? { ...out, group: planned.group } : out;
    });
  }

  private async plan(tx: DocTx, req: GroupsRequest, groups: StoredRecord[], instances: Map<RecordId, StoredRecord>): Promise<Planned> {
    const groupOf = (id: unknown) => {
      const g = groups.find((x) => x.id === id);
      if (!g) throw new AicError('TARGET_NOT_FOUND', `Group ${String(id)} is not in this work`, 'group_unknown');
      return g;
    };
    const nameOf = (g: StoredRecord) => (g.content as GroupContent).name;
    const nameTaken = (name: string, except?: RecordId) => {
      const same = groups.find((g) => g.id !== except && nameOf(g).trim() === name);
      if (same) throw new AicError('INVALID_INPUT', `There is already a group named "${name}" (${same.id})`, 'group_name_taken', undefined, { group: same.id });
    };
    // 넣거나 뺄 화면. 옮긴 화면은 이 작업에 내용이 없으므로 받지 않는다. 지운 화면은 받는다(지운 화면 칸에서도 그룹을 지닌다)
    const screens = (ids: string[]) =>
      ids.map((id) => {
        const r = instances.get(id);
        if (!r) throw new AicError('TARGET_NOT_FOUND', `Instance ${id} is not in this work`);
        const c = r.content as InstanceContent;
        if (c.movedTo) throw movedInstance(id, c.movedTo);
        return r;
      });
    const moveChanges = (rows: StoredRecord[], g: RecordId | null): ChangeRow[] =>
      rows
        .filter((r) => ((r.content as InstanceContent).group ?? null) !== g)
        .map((r) => ({ record: r.id, type: 'instance', owner: null, before: r.content, after: withGroup(r.content as InstanceContent, g) }));

    switch (req.action) {
      case 'add': {
        const name = req.name!.trim();
        nameTaken(name);
        const rows = screens(req.instances ?? []);
        const id = await tx.nextId(GROUP_PREFIX);
        const content: GroupContent = { name, order: nextGroupOrder(groups), suggested: false };
        const moved = moveChanges(rows, id);
        const changes: ChangeRow[] = [{ record: id, type: GROUP_TYPE, owner: null, before: null, after: content }, ...moved];
        const with_ = moved.length ? `, with ${moved.map((c) => c.record).join(', ')}` : '';
        return { changes, summary: `Group added: ${id} "${name}"${with_}`, cause: { addGroup: { group: id, name, instances: moved.map((c) => c.record) } }, group: id };
      }
      case 'rename': {
        const g = groupOf(req.group);
        const name = req.name!.trim();
        const from = nameOf(g);
        if (from === name) throw new AicError('INVALID_INPUT', `Group ${g.id} is already named "${name}"`);
        nameTaken(name, g.id);
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: { ...(g.content as GroupContent), name } }];
        return { changes, summary: `Group renamed: ${g.id} from "${from}" to "${name}"`, cause: { renameGroup: { group: g.id, from, name } }, group: g.id };
      }
      case 'remove': {
        // 그룹만 지우고 화면은 그룹 밖으로 간다. 화면의 record 는 그대로다
        const g = groupOf(req.group);
        const members = [...instances.values()].filter((r) => (r.content as InstanceContent).group === g.id);
        const out = moveChanges(members, null);
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: null }, ...out];
        const left = out.length ? `. Its screens ${out.map((c) => c.record).join(', ')} are now outside groups` : '';
        return { changes, summary: `Group removed: ${g.id} "${nameOf(g)}"${left}`, cause: { removeGroup: { group: g.id, name: nameOf(g), instances: out.map((c) => c.record) } }, group: g.id };
      }
      case 'move': {
        const g = req.group === null || req.group === undefined ? null : groupOf(req.group);
        const changes = moveChanges(screens(req.instances!), g?.id ?? null);
        if (changes.length === 0) throw new AicError('INVALID_INPUT', g ? `The screens are already in group ${g.id}` : 'The screens are already outside groups');
        const ids = changes.map((c) => c.record);
        const summary = g ? `Screens moved to group ${g.id} "${nameOf(g)}": ${ids.join(', ')}` : `Screens taken out of their groups: ${ids.join(', ')}`;
        return { changes, summary, cause: { moveToGroup: { instances: ids, group: g?.id ?? null, ...(g ? { name: nameOf(g) } : {}) } }, ...(g ? { group: g.id } : {}) };
      }
      case 'confirm': {
        const g = groupOf(req.group);
        if (!(g.content as GroupContent).suggested) throw new AicError('INVALID_INPUT', `Group ${g.id} is not a group suggested by the AI`);
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: { ...(g.content as GroupContent), suggested: false } }];
        return { changes, summary: `Group confirmed: ${g.id} "${nameOf(g)}"`, cause: { confirmGroup: { group: g.id, name: nameOf(g) } }, group: g.id };
      }
      case 'order': {
        // 그룹 전체를 새 차례로 받는다. 빠지거나 없는 그룹이 있으면 화면이 옛 목록을 보고 보낸 것이므로 거절한다
        const want = req.groups!;
        const known = new Set(groups.map((g) => g.id));
        if (want.length !== groups.length || want.some((id) => !known.has(id))) {
          throw new AicError('INVALID_INPUT', `groups must list every group of this work once: ${groups.map((g) => g.id).join(', ') || 'there are no groups'}`);
        }
        const changes: ChangeRow[] = [];
        want.forEach((id, i) => {
          const g = groups.find((x) => x.id === id)!;
          if ((g.content as GroupContent).order !== i + 1) changes.push({ record: id, type: GROUP_TYPE, owner: null, before: g.content, after: { ...(g.content as GroupContent), order: i + 1 } });
        });
        if (changes.length === 0) throw new AicError('INVALID_INPUT', 'The groups are already in this order');
        return { changes, summary: `Groups reordered: ${want.join(', ')}`, cause: { orderGroups: { groups: want } } };
      }
    }
    throw new AicError('INVALID_INPUT', `Unknown action ${String(req.action)}`);
  }
}

/** 요청의 모양이 틀린 까닭. 맞으면 null 이다. */
function shapeProblem(req: GroupsRequest): string | null {
  if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) return 'requestId and base are required';
  if (typeof req.action !== 'string' || !ACTIONS.has(req.action)) return 'action is add, rename, remove, move, confirm or order';
  const groupId = typeof req.group === 'string' && req.group !== '';
  switch (req.action) {
    case 'add':
      return groupNameProblem(req.name, 'name') ?? (req.instances === undefined ? null : instanceListProblem(req.instances));
    case 'rename':
      return groupId ? groupNameProblem(req.name, 'name') : 'group is required';
    case 'remove':
    case 'confirm':
      return groupId ? null : 'group is required';
    case 'move':
      if (!(req.group === null || groupId)) return 'group is a group id, or null to take the screens out of their groups';
      return instanceListProblem(req.instances);
    case 'order':
      if (!Array.isArray(req.groups) || req.groups.length === 0 || req.groups.some((g) => typeof g !== 'string' || g === '')) return 'groups must be a list of group ids';
      return new Set(req.groups).size === req.groups.length ? null : 'groups has the same group twice';
  }
  return null;
}
