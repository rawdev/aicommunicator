// 토론의 역할이 맡은 일과 공통 규칙, 저장한 팀(discussion-teams.md). AI 의 요청과 사람의 창에서 온 것을 검사해 토론에 적을 것으로 만든다. 사람이 쓰거나
// 고치거나 저장한 글만 사람의 것(by: person)이다. 언제 적는지는 turns.ts 가, 팀의 파일은 teams.ts 가 안다.
import type { RoleText, TalkTeam, TalkView, TurnRequest, TurnSetup } from '@aic/protocol';
import { sameName, seenName } from '../activity/receivers.ts';
import { AicError } from '../engine/engine.ts';
import { plain, talkGaps } from '../talks/talks.ts';
import { JOB_ASKED_MAX, JOB_MAX, TEAM_NAME_MAX, TEAM_RULES_MAX } from './roles.ts';
import { TURN_REFUSALS } from './text.ts';

type Ask = Extract<TurnRequest, { do: 'ask' }>;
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

/** ask 가 부른 팀. 역할의 이름을 그대로 준 요청만 지나가고, 아니면 모자란 것을 모두 적어 거절한다. 글을 저장하기 전에 부른다. */
export function askedTeam(turn: Ask, teams: () => readonly TalkTeam[], work: { people: readonly string[]; talks: readonly TalkView[] }, app: string): TalkTeam {
  if (turn.jobs) throw invalid(TURN_REFUSALS.teamOrJobs, 'turn_team_or_jobs');
  const gaps = talkGaps(turn, work.talks);
  const all = teams();
  const name = turn.team ?? '';
  const team = teamNamed(all, name);
  if (!team) throw refuse('turn_team_unknown', TURN_REFUSALS.teamUnknown([...name].slice(0, TEAM_NAME_MAX).join(''), all, gaps));
  const clash = team.roles.find((r) => [...work.people, app].some((x) => same(x, r.name)));
  if (clash) throw refuse('turn_team_clash', TURN_REFUSALS.teamClash(team.name, clash.name));
  const members = turn.members ?? [];
  if (members.length !== team.roles.length || !team.roles.every((r) => members.some((m) => same(m, r.name)))) throw refuse('turn_team_roles', TURN_REFUSALS.teamRoles(team, { wrong: members.length > 0, asked: sameName(team.name, name) ? null : [...name].slice(0, TEAM_NAME_MAX).join('') }, gaps));
  return team;
}

/** ask 의 jobs. names 는 검사한 참가자 이름이다. */
export function askedJobs(jobs: NonNullable<Ask['jobs']>, names: readonly string[]): RoleTexts {
  return {
    jobs: jobs.map((j, i) => {
      const name = names.find((n) => same(n, j.name));
      if (name === undefined) throw refuse('turn_name', TURN_REFUSALS.noSuchName([...j.name].slice(0, TEAM_NAME_MAX).join(''), [...names]));
      if (jobs.findIndex((x) => same(x.name, j.name)) !== i) throw invalid(`jobs has the member "${name}" twice. This request changed nothing`);
      return { name, job: { text: plain(j.job, JOB_ASKED_MAX, `The job of "${name}"`), by: 'ai' } };
    }),
  };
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
  if (!Array.isArray(s.jobs) || !s.jobs.every(isJob) || !optional(s.rules) || !optional(s.team)) throw invalid('setup is { jobs: [{ name, job, by?: "ai" }], rules?, team? }');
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
  const rules = setup.rules?.trim() ? by(plain(setup.rules, TEAM_RULES_MAX, 'rules'), stored.map((s) => s.rules)) : undefined;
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
