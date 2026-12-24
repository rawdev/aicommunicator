// 한 데이터 폴더에서 코어를 켜는 프로세스를 하나로 하는 표시 파일(2026-12-25). PC 를 켠 직후 Claude 와 Codex 가 저마다 aic bridge 를 부르고, bridge 는
// 코어가 답하지 않으면 켠다. 코어는 켜기를 다 마친 뒤에야 포트를 열므로, 그 전에는 서로를 모른 채 여섯이 함께 플러그인과 저장소를 올렸다.
// 준비되기까지 36초가 걸렸고 Claude Code 는 30초에 연결을 그만두었다. 그래서 코어를 켜는 프로세스가 무거운 일보다 먼저 이 파일을 만들고,
// 코어가 답하면(run.json 을 쓴 뒤) 지운다. 파일이 있으면 다른 프로세스는 켜지 않고 그 코어를 기다린다.
// 파일이 남아도 켜기를 막지 않는다: 적힌 프로세스가 없거나, 컴퓨터를 켜기 전에 적었거나, 적은 지 오래되었으면 버린다. 폴더에 쓰지 못하면 표시 없이 켠다(까닭은 뒤의
// assertDataWritable 이 알린다). 표시가 없는 옛 버전과 함께 켜지면 전처럼 포트가 하나만 남긴다.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const startLockFile = (data: string) => path.join(data, 'start.lock');

/** 다른 프로세스가 켜는 중이라 켜지 않고 끝난 코어의 종료 코드. startBackground 는 이것을 실패로 보지 않는다. */
export const ALREADY_STARTING_EXIT = 75;

/** 이보다 오래된 표시는 버린다. 멈춘 프로세스나, 갑자기 꺼진 뒤 같은 번호를 받은 다른 프로그램이 켜기를 계속 막지 않게 한다. */
export const START_LOCK_MAX_AGE_MS = 10 * 60_000;

/** 만든 직후라 아직 내용이 없는 파일을 켜는 중으로 보는 시간. */
const EMPTY_GRACE_MS = 5_000;

export interface StartLock {
  /** 이 프로세스가 끝난 뒤 코어를 켤 프로세스에 표시를 넘긴다(다시 켜기). 그 프로세스가 takeStartLock 으로 이어 갖는다. */
  handOver(pid: number): void;
  /** 표시를 지운다. 여러 번 불러도 되고, 그사이 다른 프로세스의 것이 되었으면 두고 온다. */
  release(): void;
}

/** 이 프로세스가 쥔 표시의 파일. 번호만 같은 남은 표시(컨테이너는 켤 때마다 같은 번호를 받는다)와 가린다. */
const held = new Set<string>();

/** 그 번호의 프로세스가 있는가. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 다른 사용자의 프로세스면 신호를 보낼 수 없을 뿐 켜져 있다
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface Mark {
  /** 켜는 중인 프로세스의 번호. 0 이면 아직 적지 않았다. null 이면 버릴 표시다. */
  pid: number | null;
}

function readMark(data: string): Mark | null {
  const file = startLockFile(data);
  try {
    const written = fs.statSync(file).mtimeMs;
    const age = Math.abs(Date.now() - written);
    const text = fs.readFileSync(file, 'utf8');
    if (text === '') return { pid: age < EMPTY_GRACE_MS ? 0 : null };
    const pid = Number(text.split(' ')[0]);
    const beforeBoot = written < Date.now() - os.uptime() * 1000;
    const live = Number.isInteger(pid) && pid > 0 && age < START_LOCK_MAX_AGE_MS && !beforeBoot && alive(pid) && (pid !== process.pid || held.has(file));
    return { pid: live ? pid : null };
  } catch {
    return null;
  }
}

/** 이 데이터 폴더에서 지금 코어를 켜고 있는 프로세스의 번호(아직 적지 않았으면 0). 없으면 null 이다. */
export function startingPid(data: string): number | null {
  return readMark(data)?.pid ?? null;
}

/**
 * 코어를 켜는 프로세스가 된다. 앞의 코어가 이 프로세스에 넘긴 표시(handOver)가 있으면 이어 갖는다. 다른 프로세스가 켜는 중이면
 * null 이다. 프로세스가 끝나면 표시는 저절로 지워진다. 폴더에 쓰지 못하는 것처럼 표시를 만들 수 없으면 아무것도 막지 않는 표시를 돌려준다.
 */
export function takeStartLock(data: string): StartLock | null {
  const file = startLockFile(data);
  const mine = `${process.pid} ${randomUUID()}`;
  const read = () => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };
  const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  for (let i = 0; i < 25; i += 1) {
    try {
      fs.mkdirSync(data, { recursive: true });
      const handed = !held.has(file) && read()?.split(' ')[0] === String(process.pid);
      fs.writeFileSync(file, mine, handed ? {} : { flag: 'wx' });
      held.add(file);
      const release = () => {
        process.off('exit', release);
        held.delete(file);
        try {
          if (read() === mine) fs.rmSync(file, { force: true });
        } catch {
          // 이미 없거나 지우지 못했다. 남아도 이 프로세스가 끝나면 버려진다
        }
      };
      process.on('exit', release);
      const handOver = (pid: number) => {
        if (read() === mine) fs.writeFileSync(file, `${pid} ${randomUUID()}`);
        release();
      };
      return { release, handOver };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        const mark = readMark(data);
        if (mark && mark.pid !== null) return null;
        if (mark) discard(data);
      }
      // Windows 에서는 방금 지운 파일의 이름을 잠깐 다시 쓰지 못한다(EPERM, EBUSY). 조금 뒤에 다시 한다
      pause(20);
    }
  }
  return startingPid(data) === null ? { release: () => undefined, handOver: () => undefined } : null;
}

/**
 * 버릴 표시를 지운다. 여럿이 함께 지우다 하나가 그사이 새로 만든 표시까지 지우지 않게, 지우는 프로세스를 다른 파일로 하나만 정하고 지우기 바로 앞에
 * 다시 읽는다. 표시를 치우는 곳은 여기뿐이라, 다시 읽은 뒤에 새 표시로 바뀌지 않는다.
 */
function discard(data: string): void {
  const guard = `${startLockFile(data)}.clean`;
  try {
    fs.writeFileSync(guard, '', { flag: 'wx' });
  } catch {
    try {
      // 지우던 프로세스가 갑자기 끝났다
      if (Math.abs(Date.now() - fs.statSync(guard).mtimeMs) > EMPTY_GRACE_MS) fs.rmSync(guard, { force: true });
    } catch {
      // 그사이 다 치웠다
    }
    return;
  }
  try {
    if (readMark(data)?.pid === null) fs.rmSync(startLockFile(data), { force: true });
  } catch {
    // 지우지 못하면 부르는 쪽이 다시 한다
  } finally {
    fs.rmSync(guard, { force: true });
  }
}
