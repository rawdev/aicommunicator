// 사람이 저장한 토론 팀(역할과 맡은 일, 횟수, 공통 규칙). 이 컴퓨터의 데이터 폴더의 teams.json 이고 DB, history, 내보내기, log, 다른 컴퓨터의 답에는 넣지 않는다.
// 차례의 상태와 달리 사람이 쓴 글이라, 읽지 못하는 파일은 덮어쓰지 않고 틀린 줄도 그대로 둔다. 파일의 때를 놓치지 않게 부를 때마다 읽는다.
import fs from 'node:fs';
import path from 'node:path';
import type { TalkTeam, TalkTeamsRead } from '@aic/protocol';
import { onlyAppName, sameName } from '../activity/receivers.ts';
import { AicError } from '../engine/engine.ts';
import { plain } from '../talks/talks.ts';
import { JOB_MAX, TEAM_RULES_MAX } from './roles.ts';
import { teamLabel } from './setup.ts';
import { memberName, personRounds, TURN_MEMBERS_MAX } from './turns.ts';

export const TEAMS_MAX = 30;
export const TEAM_NOTE_MAX = 60;
const FORMAT = 'aic-teams/1';

const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);
const invalid = (text: string, reason = 'team_invalid') => new AicError('INVALID_INPUT', text, reason);
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** 팀 하나의 검사. 창에서 온 것과 파일의 줄이 함께 지난다. 틀렸으면 던진다. */
export function teamOf(raw: unknown): TalkTeam {
  const t = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  try {
    const roles = Array.isArray(t.roles) ? t.roles : [];
    if (roles.length < 1 || roles.length > TURN_MEMBERS_MAX) throw invalid(`A team has 1 to ${TURN_MEMBERS_MAX} roles`);
    const team: TalkTeam = {
      name: teamLabel(t.name),
      rounds: personRounds(t.rounds ?? null)!,
      ...(blank(t.rules) ? {} : { rules: plain(t.rules, TEAM_RULES_MAX, 'rules') }),
      roles: roles.map((x) => {
        const r = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
        const name = memberName(typeof r.name === 'string' ? r.name : '');
        if (onlyAppName(name)) throw invalid(`"${name}" is only the name of an app. Give the role a name that says what it does`, 'team_role_app');
        if (blank(r.job)) throw invalid(`The role "${name}" has no job`, 'team_job_empty');
        return { name, job: plain(r.job, JOB_MAX, `The job of "${name}"`), ...(blank(r.note) ? {} : { note: teamLabel(r.note, TEAM_NOTE_MAX, 'A note') }) };
      }),
    };
    team.roles.forEach((r, i) => {
      if (team.roles.findIndex((x) => sameName(x.name, r.name)) !== i) throw invalid(`Role names must differ: "${r.name}"`, 'team_role_same');
    });
    return team;
  } catch (e) {
    if (e instanceof AicError && !e.reason) throw invalid(e.message);
    throw e;
  }
}

/** 파일의 줄 하나. 틀린 줄은 team 이 null 이고 raw 를 그대로 다시 적는다. */
interface Row {
  raw: unknown;
  team: TalkTeam | null;
}

export class Teams {
  /** 데이터 폴더가 없는 코어와 시험은 메모리에 둔다. */
  private memory: unknown[] = [];

  constructor(
    private readonly file: string | null = null,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** 화면이 보는 모양. 읽지 못하는 파일이면 readable 이 false 다. */
  view(): TalkTeamsRead {
    const rows = this.rows();
    return { teams: (rows ?? []).flatMap((r) => (r.team ? [r.team] : [])), readable: rows !== null, damaged: (rows ?? []).filter((r) => !r.team).length };
  }

  /** 쓰려고 읽는다. 읽지 못하는 파일이면 거절한다. */
  list(): TalkTeam[] {
    return this.known().flatMap((r) => (r.team ? [r.team] : []));
  }

  /** 저장한다. 같은 이름이면 그 팀을 바꾸고, 저장한 팀이 맨 앞이다. */
  save(raw: unknown): void {
    const team = teamOf(raw);
    const rows = this.known();
    const at = rows.findIndex((r) => r.team && sameName(r.team.name, team.name));
    if (at < 0 && rows.filter((r) => r.team).length >= TEAMS_MAX) throw refuse('team_full', `AIC keeps up to ${TEAMS_MAX} teams. Nothing was saved. Remove one first`);
    this.write([{ raw: team, team }, ...rows.filter((_, i) => i !== at)]);
  }

  remove(name: string): void {
    const rows = this.known();
    const at = rows.findIndex((r) => r.team && sameName(r.team.name, name));
    if (at < 0) throw new AicError('TARGET_NOT_FOUND', 'There is no saved team with this name any more. Nothing changed', 'team_gone');
    this.write(rows.filter((_, i) => i !== at));
  }

  /** 이 팀으로 토론을 시작했다. 맨 앞으로 옮긴다. 옮기지 못해도 토론은 그대로다. */
  used(name: string): void {
    try {
      const rows = this.known();
      const at = rows.findIndex((r) => r.team && sameName(r.team.name, name));
      if (at > 0) this.write([rows[at], ...rows.filter((_, i) => i !== at)]);
    } catch {
      // 차례만 그대로 남는다
    }
  }

  private known(): Row[] {
    const rows = this.rows();
    if (!rows) throw refuse('team_unreadable', 'AIC cannot read the saved teams (teams.json in the data folder), so it did not change them. The person has to repair or move that file');
    return rows;
  }

  /** 읽지 못하면 null 이다. 까닭의 글에는 파일의 글이 섞일 수 있어 log 에 적지 않는다. */
  private rows(): Row[] | null {
    let list = this.memory;
    if (this.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { format?: unknown; teams?: unknown } | null;
        if (raw?.format !== FORMAT || !Array.isArray(raw.teams)) return null;
        list = raw.teams;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
        list = [];
      }
    }
    return list.map((raw) => {
      try {
        return { raw, team: teamOf(raw) };
      } catch {
        return { raw, team: null };
      }
    });
  }

  private write(rows: Row[]): void {
    const teams = rows.map((r) => r.raw);
    if (!this.file) {
      this.memory = structuredClone(teams);
      return;
    }
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ format: FORMAT, teams }, null, 2)}\n`);
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.log(`teams.json could not be written: ${(e as Error).message}`);
      throw refuse('team_not_saved', 'AIC could not write teams.json, so nothing changed. Check the free space of the disk');
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}
