// 저장한 토론 팀의 검사와 teams.json. 사람이 쓴 글이라 읽지 못하는 파일은 덮어쓰지 않고, 틀린 줄도 파일에 그대로 남긴다. 토론에 쓰는 흐름은 turns.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TalkTeam } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';
import { JOB_MAX, TEAM_NAME_MAX, TEAM_RULES_MAX } from './roles.ts';
import { teamNamed } from './setup.ts';
import { TEAM_NOTE_MAX, teamOf, Teams, TEAMS_MAX } from './teams.ts';

const team = (name = '홍보 토론 팀', more: Partial<TalkTeam> = {}): TalkTeam => ({ name, rounds: 5, rules: '근거를 적는다', roles: [{ name: '조사', job: '사실인지 본다', note: '권장: Claude Fable' }, { name: '반대', job: '약한 곳을 찾는다' }], ...more });
const refused = (fn: () => unknown, reason: string) => assert.throws(fn, (e: unknown) => e instanceof AicError && e.reason === reason, reason);
function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-teams-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'teams.json');
}

test('저장, 바꾸기, 지우기, 쓴 팀을 앞으로. 이름은 빈칸과 대소문자가 달라도 같은 팀이다. 다시 읽어도 같다', (t) => {
  const file = folder(t);
  for (const teams of [new Teams(), new Teams(file)]) {
    assert.deepEqual(teams.view(), { teams: [], readable: true, damaged: 0 });
    teams.save(team('Promo Team'));
    teams.save(team('둘째'));
    const names = () => teams.view().teams.map((x) => x.name);
    assert.deepEqual(names(), ['둘째', 'Promo Team']);
    teams.used('promo  team');
    assert.deepEqual(names(), ['Promo Team', '둘째']);
    teams.used('없는 팀');
    teams.save(team('PROMO team', { rounds: 100, rules: ' ' }));
    assert.deepEqual(teams.view().teams[0], { name: 'PROMO team', rounds: 100, roles: team().roles }, '빈 규칙은 없는 것이다');
    teams.remove('둘째');
    refused(() => teams.remove('둘째'), 'team_gone');
    assert.deepEqual(names(), ['PROMO team']);
  }
  assert.equal(new Teams(file).list()[0].name, 'PROMO team');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['teams.json'], '임시 파일이 남지 않는다');
});

test('검사: 길이, 보이지 않는 글자, 빈 일, 앱 이름뿐인 역할, 겹친 이름, 횟수. 거절하면 아무것도 저장하지 않는다', () => {
  const teams = new Teams();
  const role = (name: string, job = '본다', note?: string) => ({ name, job, ...(note === undefined ? {} : { note }) });
  const bad: Array<[unknown, string]> = [
    [null, 'team_invalid'], [{}, 'team_invalid'],
    [team(' '), 'team_invalid'], [team('두\n줄'), 'team_invalid'], [team('가\u200b'), 'team_invalid'], [team('가'.repeat(TEAM_NAME_MAX + 1)), 'team_invalid'],
    [team('팀', { rounds: 11 }), 'team_invalid'], [{ ...team(), rounds: undefined }, 'team_invalid'],
    [team('팀', { rules: '가'.repeat(TEAM_RULES_MAX + 1) }), 'team_invalid'], [{ ...team(), rules: 3 }, 'team_invalid'],
    [team('팀', { roles: [] }), 'team_invalid'], [team('팀', { roles: ['가', '나', '다', '라', '마'].map((n) => role(n)) }), 'team_invalid'],
    [team('팀', { roles: [role('조"사')] }), 'team_invalid'], [team('팀', { roles: [role('가'.repeat(21))] }), 'team_invalid'],
    [team('팀', { roles: [role('Claude Code 2')] }), 'team_role_app'], [team('팀', { roles: [role('codex')] }), 'team_role_app'],
    [team('팀', { roles: [role('조사', ' \n ')] }), 'team_job_empty'], [team('팀', { roles: [role('조사', '가'.repeat(JOB_MAX + 1))] }), 'team_invalid'], [team('팀', { roles: [role('조사', '가\u202e')] }), 'team_invalid'],
    [team('팀', { roles: [role('조사', '본다', '가'.repeat(TEAM_NOTE_MAX + 1))] }), 'team_invalid'], [team('팀', { roles: [role('조사', '본다', '두\n줄')] }), 'team_invalid'],
    [team('팀', { roles: [role('Sol'), role('sol')] }), 'team_role_same'],
  ];
  for (const [raw, reason] of bad) refused(() => teams.save(raw), reason);
  // 모으면 길어지는 글자(U+0958)는 모은 길이로 본다. 그대로 저장하면 다시 읽을 때 틀린 팀이 된다
  refused(() => teams.save(team('\u0958'.repeat(25))), 'team_invalid');
  refused(() => teams.save(team('팀', { roles: [role('조사', '본다', '\u0958'.repeat(40))] })), 'team_invalid');
  assert.deepEqual(teams.view(), { teams: [], readable: true, damaged: 0 });
  // 풀어 쓴 한글(macOS 의 파일 이름)은 모은 길이가 맞으면 받는다
  assert.equal(teamOf(team('각'.repeat(TEAM_NAME_MAX).normalize('NFD'))).name, '각'.repeat(TEAM_NAME_MAX));
  const most = team('가'.repeat(TEAM_NAME_MAX), { rules: '가'.repeat(TEAM_RULES_MAX), roles: ['가', '나', '다', '라'].map((n) => role(n, '가'.repeat(JOB_MAX), '가'.repeat(TEAM_NOTE_MAX))) });
  assert.deepEqual(teamOf(most), most);
});

test('31번째 팀은 거절하고, 있는 팀을 바꾸는 것은 된다', () => {
  const teams = new Teams();
  for (let i = 0; i < TEAMS_MAX; i += 1) teams.save(team(`팀 ${i}`));
  refused(() => teams.save(team('하나 더')), 'team_full');
  teams.save(team('팀 0', { rounds: 7 }));
  assert.deepEqual([teams.list().length, teams.list()[0].rounds], [TEAMS_MAX, 7]);
});

test('teams.json: 읽지 못하는 파일은 그렇다고 하고 절대 덮어쓰지 않는다. 틀린 줄은 숨기되 파일에 남긴다. 사람이 고치면 바로 읽는다', (t) => {
  const file = folder(t);
  const logs: string[] = [];
  const teams = new Teams(file, (l) => logs.push(l));
  for (const text of ['{ "비밀 일": ', '[]', 'null', '{"format":"aic-teams/2","teams":[]}', '{"format":"aic-teams/1"}']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(teams.view(), { teams: [], readable: false, damaged: 0 }, text);
    refused(() => teams.save(team()), 'team_unreadable');
    refused(() => teams.remove('홍보'), 'team_unreadable');
    refused(() => teams.list(), 'team_unreadable');
    teams.used('홍보');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  const odd = { name: '틀린 팀', rounds: 5, roles: [{ name: '조사', job: '' }] };
  fs.writeFileSync(file, JSON.stringify({ format: 'aic-teams/1', teams: [odd, team('하나'), 3, team('둘')] }));
  assert.deepEqual([teams.view().teams.map((x) => x.name), teams.view().damaged], [['하나', '둘'], 2]);
  teams.used('둘');
  teams.save(team('셋'));
  teams.remove('하나');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).teams, [team('셋'), team('둘'), odd, 3]);
  assert.deepEqual(logs, []);
});

test('쓰지 못하면 사람에게 알리고 파일과 목록은 그대로다. 맨 앞으로 옮기기만 조용히 실패한다', (t) => {
  const file = folder(t);
  const logs: string[] = [];
  const teams = new Teams(file, (l) => logs.push(l));
  teams.save(team('하나'));
  teams.save(team('둘'));
  const before = fs.readFileSync(file, 'utf8');
  const rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; });
  fs.renameSync = () => { throw new Error('EBUSY'); };
  refused(() => teams.save(team('셋')), 'team_not_saved');
  refused(() => teams.remove('하나'), 'team_not_saved');
  teams.used('하나');
  fs.renameSync = rename;
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['teams.json']);
  assert.ok(logs.length > 0 && !/하나|둘|셋|조사|사실/.test(logs.join('\n')), logs.join('\n'));
});

test('비슷한 이름: 한쪽이 다른 쪽을 품은 팀이 하나뿐이면 그것이고, 둘이면 고르지 않는다', () => {
  const all = [team('홍보 토론 팀'), team('Code Review'), team('Code Audit')];
  const got = (name: string) => teamNamed(all, name)?.name ?? null;
  assert.deepEqual([got(' 홍보  토론 팀 '), got('홍보'), got('홍보 토론 팀으로'), got('code review'), got('code'), got('없음'), got(' '), got('')], ['홍보 토론 팀', '홍보 토론 팀', '홍보 토론 팀', 'Code Review', null, null, null, null]);
});
