// 토론의 역할이 맡은 일과 공통 규칙, 저장한 팀(discussion-teams.md). AI 의 요청과 사람의 창에서 온 것을 검사해 토론에 적을 것으로 만든다. 사람이 쓰거나
// 고치거나 저장한 글만 사람의 것(by: person)이다. 언제 적는지는 turns.ts 가, 팀의 파일은 teams.ts 가 안다.
import type { RoleText, TalkTeam, TalkView, TurnRequest, TurnSettings, TurnSetup } from '@aic/protocol';
import { sameName, seenName } from '../activity/receivers.ts';
import { AicError } from '../engine/engine.ts';
import { permissionRequest } from '../background/permissions.ts';
import { plain, talkGaps } from '../talks/talks.ts';
import { BACKGROUND_AIS, BACKGROUND_ENGINES, type RunPick } from './background.ts';
import { BACKGROUND_REFUSALS } from './background-text.ts';
import { CHAT_ASKED_MAX, JOB_ASKED_MAX, JOB_MAX, RULES_ASKED_MAX, TEAM_NAME_MAX, TEAM_RULES_MAX } from './roles.ts';
import { TURN_REFUSALS } from './text.ts';

type Ask = Extract<TurnRequest, { do: 'ask' | 'change' }>;
const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);
const invalid = (text: string, reason?: string) => new AicError('INVALID_INPUT', text, reason);
const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** 토론 하나의 역할마다 맡은 일과 공통 규칙. 앞서 적어 둔 것과 견줄 때도 쓴다. */
export interface RoleTexts {
  jobs: ReadonlyArray<{ name: string; job: RoleText }>;
  rules?: RoleText;
}

/** 그 이름의 팀. 꼭 맞는 것이 없으면, 한쪽이 다른 쪽을 품은 이름의 팀이 하나뿐일 때 그것이다. */
export function teamNamed(teams: readonly TalkTeam[], name: string): TalkTeam | null {
  const exact = teams.find((t) => sameName(t.name, name));
  const asked = seenName(name);
  if (exact || !asked) return exact ?? null;
  const near = teams.filter((t) => seenName(t.name).includes(asked) || asked.includes(seenName(t.name)));
  return near.length === 1 ? near[0] : null;
}

/**
 * ask 나 change 가 부른 팀과 쓸 역할. members 는 팀의 역할 가운데 일부여도 되고, 팀에 없는 이름은 jobs 에 맡은 일이 있어야 한다. 아니면 모자란 것을 모두 적어 거절한다.
 * 글을 저장하기 전에 부른다.
 */
export function askedTeam(turn: Ask, teams: () => readonly TalkTeam[], work: { people: readonly string[]; talks: readonly TalkView[] }, app: string): { team: TalkTeam; names: string[] } {
  // 고치는 요청은 빠진 칸을 그대로 두므로 모자란 것이 없다
  const gaps = turn.do === 'ask' ? talkGaps(turn, work.talks) : null;
  const all = teams();
  const name = turn.team ?? '';
  const team = teamNamed(all, name);
  if (!team) throw refuse('turn_team_unknown', TURN_REFUSALS.teamUnknown([...name].slice(0, TEAM_NAME_MAX).join(''), all, gaps));
  const members = turn.members ?? [];
  const has = (list: readonly string[], name: string) => list.some((x) => same(x, name));
  const roles = team.roles.map((r) => r.name).filter((r) => has(members, r));
  const clash = team.roles.filter((r) => !members.length || roles.includes(r.name)).find((r) => [...work.people, app].some((x) => same(x, r.name)));
  if (clash) throw refuse('turn_team_clash', TURN_REFUSALS.teamClash(team.name, clash.name));
  const extra = members.filter((m) => !has(roles, m));
  const jobs = (turn.jobs ?? []).filter((j) => j.job.trim()).map((j) => j.name);
  if (!roles.length || !extra.every((m) => has(jobs, m)) || members.some((m, i) => has(members.slice(0, i), m))) throw refuse('turn_team_roles', TURN_REFUSALS.teamRoles(team, { wrong: members.length > 0, asked: sameName(team.name, name) ? null : [...name].slice(0, TEAM_NAME_MAX).join('') }, gaps));
  return { team, names: [...roles, ...extra] };
}

/** 역할마다 하나인 칸(jobs, chats)의 이름. names 는 검사한 참가자 이름이다. */
function eachRole<T extends { name: string }>(list: readonly T[], names: readonly string[], what: string): Array<{ name: string; of: T }> {
  return list.map((x, i) => {
    const name = names.find((n) => same(n, x.name));
    if (name === undefined) throw refuse('turn_name', TURN_REFUSALS.noSuchName([...x.name].slice(0, TEAM_NAME_MAX).join(''), [...names]));
    if (list.findIndex((y) => same(y.name, x.name)) !== i) throw invalid(`${what} has the member "${name}" twice. This request changed nothing`);
    return { name, of: x };
  });
}

/** 요청에 적힌 맡은 일과 규칙. 적히지 않은 것은 없고, 빈 글로 없앤 것은 null 이다. */
export interface AskedTexts {
  jobs: Array<{ name: string; job: RoleText | null }>;
  rules?: RoleText | null;
}

/** 요청의 jobs 와 rules 의 검사. */
export function askedTexts(turn: TurnSettings, names: readonly string[]): AskedTexts {
  const text = (raw: string, max: number, what: string): RoleText | null => (raw.trim() ? { text: plain(raw, max, what), by: 'ai' } : null);
  return {
    jobs: eachRole(turn.jobs ?? [], names, 'jobs').map(({ name, of }) => ({ name, job: text(of.job, JOB_ASKED_MAX, `The job of "${name}"`) })),
    ...(turn.rules === undefined ? {} : { rules: text(turn.rules, RULES_ASKED_MAX, 'rules') }),
  };
}

/** 요청의 chats 의 검사. 사용자가 대화를 부른 역할과, 백그라운드 AI 가 맡을 역할과, 요청한 AI 가 새 대화창을 열어 맡길 역할(opening)로 나눈다. 모델과 강도가 있는 것인지는 background.ts 의 pickedRun 이 본다. 빈 글은 기본값이라는 말이라 그대로 둔다. */
export function askedChats(chats: NonNullable<TurnSettings['chats']>, names: readonly string[]): { chats: Array<{ name: string; chat: string }>; background: Array<{ name: string } & RunPick>; opening: string[] } {
  const rows = eachRole(chats, names, 'chats');
  if (rows.some(({ of }) => [of.chat, of.background, of.open].filter((x) => x !== undefined).length !== 1)) throw invalid(BACKGROUND_REFUSALS.one);
  if (rows.some(({ of }) => of.background === undefined && (of.model !== undefined || of.effort !== undefined))) throw invalid(BACKGROUND_REFUSALS.modelAlone);
  if (rows.some(({ of }) => of.permissions !== undefined && !of.background)) throw invalid('Only a background member can propose permissions.');
  return {
    chats: rows.flatMap(({ name, of }) => (of.chat === undefined ? [] : [{ name, chat: teamLabel(of.chat, CHAT_ASKED_MAX, `The chat for "${name}"`) }])),
    background: rows.flatMap(({ name, of }) => {
      const engine = BACKGROUND_ENGINES.find((x) => BACKGROUND_AIS[x].app === of.background);
      return engine ? [{ name, engine, ...(of.model === undefined ? {} : { model: of.model.trim() }), ...(of.effort === undefined ? {} : { effort: of.effort.trim() }), ...(of.permissions ? { permissions: permissionRequest('discussion', of.permissions) } : {}) }] : [];
    }),
    opening: rows.filter(({ of }) => of.open).map(({ name }) => name),
  };
}

/** 앞의 것(had)에 요청에 적힌 것을 얹는다. 같은 글이면 누가 썼는지를 지킨다. */
export function withAsked(had: RoleTexts, asked: AskedTexts): RoleTexts {
  const over = (old: RoleText | undefined, text: RoleText | null) => (text && old?.text === text.text ? old : (text ?? undefined));
  const named = (name: string) => (j: { name: string }) => same(j.name, name);
  const mine = asked.jobs.flatMap(({ name, job }) => {
    const text = over(had.jobs.find(named(name))?.job, job);
    return text ? [{ name, job: text }] : [];
  });
  const jobs = [...had.jobs.filter((j) => !asked.jobs.some(named(j.name))), ...mine];
  const rules = asked.rules === undefined ? had.rules : over(had.rules, asked.rules);
  return { jobs, ...(rules ? { rules } : {}) };
}

/** 팀의 일과 규칙. 사람이 저장한 것이다. */
export const teamTexts = (team: TalkTeam): RoleTexts => ({
  jobs: team.roles.map((r) => ({ name: r.name, job: { text: r.job, by: 'person' } })),
  ...(team.rules ? { rules: { text: team.rules, by: 'person' } } : {}),
});

/** POST turns 의 setup 칸의 모양. 없으면 undefined 다. 어느 역할의 것인지는 chosenSetup 이 본다. */
export function turnSetup(raw: unknown): TurnSetup | undefined {
  if (raw === undefined) return undefined;
  const s = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const optional = (v: unknown) => v === undefined || typeof v === 'string';
  const isJob = (j: unknown) => typeof (j as { name?: unknown } | null)?.name === 'string' && typeof (j as { job?: unknown }).job === 'string' && [undefined, 'ai'].includes((j as { by?: string }).by);
  if (!Array.isArray(s.jobs) || !s.jobs.every(isJob) || !optional(s.rules) || ![undefined, 'ai'].includes(s.rulesBy as string | undefined) || !optional(s.team) || !optional(s.folder)) throw invalid('setup is { jobs: [{ name, job, by?: "ai" }], rules?, rulesBy?: "ai", team?, folder? }');
  return raw as TurnSetup;
}

/**
 * 사람이 창에서 본 일과 규칙 모두. 이것이 그대로 토론에 적힌다. names 는 남은 역할이고 stored 는 이미 적어 둔 것이다(앞의 것이 먼저). 같은 역할의 같은 글이면
 * 누가 썼는지를 지키고, 아니면 사람이 쓴 것이다. 창이 연 뒤에 다른 토론이 시작했거나 역할의 이름을 바꿨으면 견줄 것이 없으므로, 창이 AI 의 글이라고 한 것도 AI 의 것으로
 * 둔다. 빈 글은 맡은 일이 없는 것이다.
 */
export function chosenSetup(setup: TurnSetup, names: readonly string[], stored: readonly RoleTexts[]): RoleTexts & { team?: string } {
  const by = (text: string, found: Array<RoleText | undefined>): RoleText => ({ text, by: found.find((t) => t?.text === text)?.by ?? 'person' });
  const jobs = setup.jobs.flatMap((j, i) => {
    const name = names.find((n) => same(n, j.name));
    if (name === undefined) throw refuse('turn_job_role', `There is no role ${JSON.stringify([...j.name].slice(0, TEAM_NAME_MAX).join(''))} in this discussion now. Nothing was started`);
    if (setup.jobs.findIndex((x) => same(x.name, j.name)) !== i) throw invalid(`The role "${name}" has two jobs. Nothing was started`);
    if (!j.job.trim()) return [];
    const job = by(plain(j.job, JOB_MAX, `The job of "${name}"`), stored.map((s) => s.jobs.find((x) => same(x.name, name))?.job));
    return [{ name, job: j.by === 'ai' ? { ...job, by: 'ai' as const } : job }];
  });
  const ruled = setup.rules?.trim() ? by(plain(setup.rules, TEAM_RULES_MAX, 'rules'), stored.map((s) => s.rules)) : undefined;
  const rules = ruled && setup.rulesBy === 'ai' ? { ...ruled, by: 'ai' as const } : ruled;
  const team = setup.team?.trim() ? teamLabel(setup.team) : undefined;
  return { jobs, ...(rules ? { rules } : {}), ...(team ? { team } : {}) };
}

/** 한 줄의 이름. 팀의 이름과 메모에 쓴다. NFC 로 모은 뒤에 길이를 본다. 모으면 길어지는 글자가 있어, 저장한 것을 다시 읽을 때 틀린 팀이 되지 않게 한다. */
export function teamLabel(raw: unknown, max = TEAM_NAME_MAX, what = 'The name of a team'): string {
  const text = plain(typeof raw === 'string' ? raw.normalize('NFC') : raw, max, what);
  if (text.includes('\n')) throw invalid(`${what} is one line. This request changed nothing`);
  if (!/[^\p{M}\s]/u.test(seenName(text))) throw invalid(`${what} has no character that can be seen. This request changed nothing`);
  return text;
}
