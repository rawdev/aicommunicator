// 화면 그룹(032 43.2절). 그룹은 공통 record(type group, owner 없음, id g1)이고 인스턴스 record 의 group 칸이 그 그룹을 가리킨다. 그룹과 인스턴스
// record 는 공통에만 있으므로 부딪힘이 없다. 그룹을 바꾸는 일은 모두 이름 바꾸기처럼 공통 history 에 바로 넣는 revision 하나다(kind instance).
// 사람만 바꾼다. AI 는 add_instance 의 group 으로 제안만 하고(엔진의 addInstance), 그 그룹은 사람이 확정하거나 푼다.
// 그룹은 폴더처럼 겹친다(instances-and-switching.md 8절 6번, rawdev 2026-12-17). 그룹 record 의 parent 가 든 그룹이고, 5단계까지다. 이름은 같은
// 부모 안에서만 겹치지 않으면 된다. 그룹을 지우면 그 화면과 그 안의 그룹은 한 단계 위로 간다.
import { isRevisionId, type GroupsRequest, type OperationResponse, type RecordId } from '@aic/protocol';
import { AicError, groupNameProblem, instanceListProblem, movedInstance, type Engine, type RequestContext } from '../engine/engine.ts';
import type { ChangeRow, DocTx, StoredRecord } from '../store/store.ts';
import { GROUP_DEPTH_MAX, GROUP_PREFIX, GROUP_TYPE, GroupTree, nextGroupOrder, withParent, type GroupContent, type InstanceContent } from '../switch/editing.ts';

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
    const tree = new GroupTree(groups);
    const groupOf = (id: unknown) => {
      const g = groups.find((x) => x.id === id);
      if (!g) throw new AicError('TARGET_NOT_FOUND', `Group ${String(id)} is not in this work`, 'group_unknown');
      return g;
    };
    const nameOf = (g: StoredRecord) => (g.content as GroupContent).name;
    /** 요약에 쓰는 그룹. 경로로 적는다. 맨 위 그룹은 경로가 이름이라 옛 요약과 같다. */
    const label = (g: StoredRecord) => `${g.id} "${tree.path(g.id)}"`;
    const where = (p: RecordId | null) => (p ? `group ${label(tree.get(p)!)}` : 'the top level');
    // 이름은 같은 부모 안에서만 겹치지 않으면 된다(rawdev 2026-12-17)
    const nameTaken = (name: string, parent: RecordId | null, except?: RecordId) => {
      const same = tree.children(parent).find((g) => g.id !== except && nameOf(g).trim() === name);
      if (!same) return;
      const inside = parent ? ` in ${where(parent)}` : '';
      throw new AicError('INVALID_INPUT', `There is already a group named "${name}"${inside} (${same.id})`, 'group_name_taken', undefined, { group: same.id });
    };
    const tooDeep = (what: string) =>
      new AicError('INVALID_INPUT', `${what} would be deeper than ${GROUP_DEPTH_MAX} levels. Groups nest up to ${GROUP_DEPTH_MAX} levels`, 'group_too_deep', undefined, { max: GROUP_DEPTH_MAX });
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
        const parent = req.parent === undefined || req.parent === null ? null : groupOf(req.parent);
        if (parent && tree.depth(parent.id) + 1 > GROUP_DEPTH_MAX) throw tooDeep(`Group "${name}" in ${where(parent.id)}`);
        nameTaken(name, parent?.id ?? null);
        const rows = screens(req.instances ?? []);
        const id = await tx.nextId(GROUP_PREFIX);
        const content: GroupContent = withParent({ name, order: nextGroupOrder(groups), suggested: false }, parent?.id ?? null);
        const moved = moveChanges(rows, id);
        const changes: ChangeRow[] = [{ record: id, type: GROUP_TYPE, owner: null, before: null, after: content }, ...moved];
        const with_ = moved.length ? `, with ${moved.map((c) => c.record).join(', ')}` : '';
        const inside = parent ? ` in ${where(parent.id)}` : '';
        // 안에 만든 그룹은 부모와 경로를 원인에 남긴다. 그때의 경로라 나중에 이름이 바뀌어도 그 revision 의 글은 그대로다
        const nested = parent ? { parent: parent.id, path: `${tree.path(parent.id)}/${name}` } : {};
        return { changes, summary: `Group added: ${id} "${name}"${inside}${with_}`, cause: { addGroup: { group: id, name, instances: moved.map((c) => c.record), ...nested } }, group: id };
      }
      case 'rename': {
        const g = groupOf(req.group);
        const name = req.name!.trim();
        const from = nameOf(g);
        if (from === name) throw new AicError('INVALID_INPUT', `Group ${g.id} is already named "${name}"`);
        nameTaken(name, tree.parent(g.id), g.id);
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: { ...(g.content as GroupContent), name } }];
        return { changes, summary: `Group renamed: ${g.id} from "${from}" to "${name}"`, cause: { renameGroup: { group: g.id, from, name } }, group: g.id };
      }
      case 'remove': {
        // 그룹만 지우고 그 화면과 그 안의 그룹은 한 단계 위(지운 그룹의 부모)로 간다. 화면의 record 는 그대로다. 맨 위 그룹이면 화면은 그룹
        // 밖으로, 안의 그룹은 맨 위로 간다. 올라간 그룹의 이름이 그곳의 그룹과 같으면 지우지 않는다(이름은 같은 부모 안에서 겹치지 않는다)
        const g = groupOf(req.group);
        const up = tree.parent(g.id);
        const kids = tree.children(g.id);
        for (const k of kids) {
          const clash = tree.children(up).find((x) => x.id !== g.id && nameOf(x).trim() === nameOf(k).trim());
          if (clash) {
            throw new AicError(
              'INVALID_INPUT',
              `Group ${label(g)} was not removed. Its group ${k.id} "${nameOf(k)}" would move up next to ${clash.id} with the same name in ${where(up)}. Rename one of them first`,
              'group_name_taken',
              undefined,
              { group: clash.id },
            );
          }
        }
        const members = [...instances.values()].filter((r) => (r.content as InstanceContent).group === g.id);
        const out = moveChanges(members, up);
        const lifted: ChangeRow[] = kids.map((k) => ({ record: k.id, type: GROUP_TYPE, owner: null, before: k.content, after: withParent(k.content as GroupContent, up) }));
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: null }, ...lifted, ...out];
        const left = out.length ? `. Its screens ${out.map((c) => c.record).join(', ')} are now ${up ? `in ${where(up)}` : 'outside groups'}` : '';
        const raised = lifted.length ? `. Its groups ${lifted.map((c) => c.record).join(', ')} are now ${up ? `in ${where(up)}` : 'at the top level'}` : '';
        const cause = { removeGroup: { group: g.id, name: nameOf(g), instances: out.map((c) => c.record), ...(lifted.length ? { groups: lifted.map((c) => c.record) } : {}), ...(up ? { parent: up } : {}) } };
        return { changes, summary: `Group removed: ${label(g)}${left}${raised}`, cause, group: g.id };
      }
      case 'move': {
        if (req.instances === undefined) {
          // 그룹 옮기기(rawdev 2026-12-17). 자기 안이나 자기 아래 그룹 안으로는 가지 않고(group_cycle), 가장 깊은 자손까지 5단계 안이어야 한다
          const g = groupOf(req.group);
          const to = req.parent === null || req.parent === undefined ? null : groupOf(req.parent);
          const toId = to?.id ?? null;
          if (toId && (toId === g.id || tree.descendants(g.id).includes(toId))) {
            throw new AicError('INVALID_INPUT', `Group ${label(g)} cannot go inside itself or a group inside it`, 'group_cycle');
          }
          const before = req.before === undefined || req.before === null ? null : groupOf(req.before);
          if (before && (before.id === g.id || tree.parent(before.id) !== toId)) throw new AicError('INVALID_INPUT', `before must be another group in ${where(toId)}`);
          const from = tree.parent(g.id);
          if ((toId ? tree.depth(toId) : 0) + tree.height(g.id) > GROUP_DEPTH_MAX) throw tooDeep(`Group ${label(g)} with the groups inside it, in ${where(toId)},`);
          if (from !== toId) nameTaken(nameOf(g).trim(), toId, g.id);
          // 차례. before 가 있으면 그 앞이고, 부모가 바뀌면 새 부모의 맨 뒤다. order 는 작업 전체의 차례라 같은 부모 안의 차례가 그대로 따라온다
          const orders = new Map<RecordId, number>();
          if (before) {
            const list = groups.filter((x) => x.id !== g.id);
            list.splice(list.indexOf(before), 0, g);
            list.forEach((x, i) => orders.set(x.id, i + 1));
          } else if (from !== toId) {
            const last = Math.max(0, ...groups.filter((x) => x.id !== g.id).map((x) => Number((x.content as GroupContent).order) || 0));
            if ((Number((g.content as GroupContent).order) || 0) <= last) orders.set(g.id, last + 1);
          }
          const changes: ChangeRow[] = [];
          for (const x of groups) {
            const c = x.content as GroupContent;
            const order = orders.get(x.id) ?? c.order;
            const after = x.id === g.id ? withParent({ ...c, order }, toId) : { ...c, order };
            if (order !== c.order || (x.id === g.id && from !== toId)) changes.push({ record: x.id, type: GROUP_TYPE, owner: null, before: x.content, after });
          }
          if (changes.length === 0) throw new AicError('INVALID_INPUT', `Group ${g.id} is already there`);
          const moved = from !== toId ? (to ? `into ${where(toId)}` : 'to the top level') : `within ${where(toId)}`;
          const at = before ? `, before ${before.id} "${nameOf(before)}"` : '';
          const cause = { moveGroup: { group: g.id, name: nameOf(g), from, parent: toId, ...(before ? { before: before.id } : {}), ...(toId ? { path: `${tree.path(toId)}/${nameOf(g).trim()}` } : {}) } };
          return { changes, summary: `Group moved: ${label(g)} ${moved}${at}`, cause, group: g.id };
        }
        const g = req.group === null || req.group === undefined ? null : groupOf(req.group);
        const changes = moveChanges(screens(req.instances!), g?.id ?? null);
        if (changes.length === 0) throw new AicError('INVALID_INPUT', g ? `The screens are already in group ${g.id}` : 'The screens are already outside groups');
        const ids = changes.map((c) => c.record);
        const summary = g ? `Screens moved to group ${label(g)}: ${ids.join(', ')}` : `Screens taken out of their groups: ${ids.join(', ')}`;
        const nested = g && tree.parent(g.id) ? { path: tree.path(g.id) } : {};
        return { changes, summary, cause: { moveToGroup: { instances: ids, group: g?.id ?? null, ...(g ? { name: nameOf(g), ...nested } : {}) } }, ...(g ? { group: g.id } : {}) };
      }
      case 'confirm': {
        // 그룹마다 따로 확정한다. AI 가 경로로 제안한 위 그룹들은 저마다 [확정] 이 있다(rawdev 2026-12-17)
        const g = groupOf(req.group);
        if (!(g.content as GroupContent).suggested) throw new AicError('INVALID_INPUT', `Group ${g.id} is not a group suggested by the AI`);
        const changes: ChangeRow[] = [{ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: { ...(g.content as GroupContent), suggested: false } }];
        return { changes, summary: `Group confirmed: ${label(g)}`, cause: { confirmGroup: { group: g.id, name: nameOf(g) } }, group: g.id };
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

/**
 * 그룹 이름의 모양이 틀린 까닭. 맞으면 null 이다. / 는 AI 가 add_instance 의 group 에 적는 경로의 나눔표라 이름에 넣지 않는다(rawdev 2026-12-17
 * 폴더 나무). 넣으면 그 그룹을 경로로 가리킬 수 없다.
 */
function nameProblem(name: unknown): string | null {
  return groupNameProblem(name, 'name') ?? ((name as string).includes('/') ? 'name cannot have /, which separates the groups of a path' : null);
}

/** 요청의 모양이 틀린 까닭. 맞으면 null 이다. */
function shapeProblem(req: GroupsRequest): string | null {
  if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) return 'requestId and base are required';
  if (typeof req.action !== 'string' || !ACTIONS.has(req.action)) return 'action is add, rename, remove, move, confirm or order';
  const groupId = typeof req.group === 'string' && req.group !== '';
  const idOrNull = (v: unknown) => v === null || (typeof v === 'string' && v !== '');
  switch (req.action) {
    case 'add':
      if (req.parent !== undefined && !idOrNull(req.parent)) return 'parent is a group id, or null for the top level';
      return nameProblem(req.name) ?? (req.instances === undefined ? null : instanceListProblem(req.instances));
    case 'rename':
      return groupId ? nameProblem(req.name) : 'group is required';
    case 'remove':
    case 'confirm':
      return groupId ? null : 'group is required';
    case 'move':
      // instances 가 있으면 화면을 group 에 넣는다. 없으면 그룹 group 을 parent 안으로 옮긴다(rawdev 2026-12-17)
      if (req.instances === undefined) {
        if (!groupId || req.parent === undefined) return 'To move a group give group and parent (a group id, or null for the top level). To move screens give instances and group';
        if (!idOrNull(req.parent)) return 'parent is a group id, or null for the top level';
        return req.before === undefined || idOrNull(req.before) ? null : 'before is a group id';
      }
      if (req.parent !== undefined || req.before !== undefined) return 'To move screens give instances and group. parent and before are for moving a group';
      if (!(req.group === null || groupId)) return 'group is a group id, or null to take the screens out of their groups';
      return instanceListProblem(req.instances);
    case 'order':
      if (!Array.isArray(req.groups) || req.groups.length === 0 || req.groups.some((g) => typeof g !== 'string' || g === '')) return 'groups must be a list of group ids';
      return new Set(req.groups).size === req.groups.length ? null : 'groups has the same group twice';
  }
  return null;
}
