import { execFile, spawn } from 'node:child_process';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import WebSocket from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { WaitingCursor, WaitingQuestions, WaitingTurn } from '@aic/protocol';
import { codexShellNextSteps } from '../../core/src/data-folder.ts';
import { phoneWakeText, selectionWakeText, WAKE_WORDS_MARK } from '../../core/src/activity/wake-words.ts';
import { questionWakeText } from '../../core/src/questions/text.ts';
import { turnWakeText } from '../../core/src/turns/text.ts';
import { cursorWakeKey, followFocus, observeWatch, questionWakeKey, readPhoneNotice, routineWakeKey, routineWakeText, turnWakeKey, type BridgeNotice, type PhoneNotice, type WatchOptions, type WatchWake, type WorkFrom } from './watch.ts';

const exec = promisify(execFile);

interface Binding {
  requested?: string;
  document?: string;
  pending?: WatchWake;
  /**
   * 이미 Codex 에 넣었고 다시 보내지 않을 알림의 열쇠(turn-taking.md 5절 4번). 차례가 와서 처리를 더 기다리지 않게 된 알림과, 처리된 것으로 본 알림이다.
   * 토론 동안 코어는 참가자에게 사람의 선택과 제안을 잠시 주지 않으므로, 사라졌다가 다시 보여도 두 번 넣지 않는다. 다시 보이면 처리되기를 기다린다.
   */
  held?: string[];
  /** 이미 Codex 에 넣은 휴대폰의 요청의 열쇠(phone-link.md 5절). 작업의 알림과 따로 적는다. */
  phone?: string[];
}
const HELD_MAX = 20;
/** 휴대폰의 요청을 읽지 못했을 때 다시 읽기까지 기다리는 시간. */
const PHONE_RETRY_MS = 2500;

/**
 * 넣은 알림을 Codex 대화가 가져가기를 기다리는 시간. 이 안에 처리되면 경고하지 않는다. 앱에 열려 있는 대화도 넣은 직후에는 이어졌는지 확인되지
 * 않는 일이 많고, 실제로는 7초에서 18초 뒤에 가져갔다(rawdev 의 토론 기록, 2026-12-24). 환경 변수 AIC_CODEX_PICKUP_MS 로 바꾼다.
 */
export const CODEX_PICKUP_MS = 60_000;
const pickupMs = (): number => {
  const n = Number(process.env.AIC_CODEX_PICKUP_MS || NaN);
  return Number.isFinite(n) && n >= 0 ? n : CODEX_PICKUP_MS;
};

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

interface CodexWatchOptions extends WatchOptions {
  url: string;
  data: string;
  thread: string;
  retryPending?: boolean;
  send: (wake: BridgeNotice, delivery: CodexWakeDelivery) => Promise<string | void>;
  log: (message: string) => void;
  /** 연결을 확인한 뒤에만 감시를 시작한다. 알림이나 사용자 대기열을 변경하지 않는다. */
  prepare?: () => Promise<string | void>;
  status?: (state: 'ready' | 'waiting' | 'uncertain', note: string) => void;
}

interface CodexWakeDelivery {
  signal: AbortSignal;
  markPending: () => void;
  /** markPending 뒤에 Codex 가 넣기 전에 거절했다. 넣은 것으로 적은 것을 되돌린다. 곧 다시 넣어 본다. */
  unmarkPending?: () => void;
  /** 넣을 수 있는지 보고 넣기까지를 한 번에 하나만 한다. 작업의 알림과 휴대폰의 요청이 쉬는 대화에 동시에 들어가지 않게 한다. */
  alone?: <T>(put: () => Promise<T>) => Promise<T>;
  /** 대화가 쉴 때까지 기다렸다가 아직 유효할 때만 넣는 알림(커서의 허락, 토론의 차례, 질문함의 답, 휴대폰의 요청). what 은 오류 글에 쓰는 이름이다. */
  whenIdle?: { what: string; isCurrent: () => Promise<boolean>; waiting: () => void };
}

/** codex-watch.sqlite 에 적는 알림. 사람의 말은 적지 않는다. */
function withoutWords(wake: WatchWake): WatchWake {
  if (wake.kind === 'selection') {
    const { selection: _selection, ...rest } = wake;
    return rest;
  }
  if (wake.kind !== 'question') return wake;
  const { words: _words, ...questions } = wake.questions;
  return { ...wake, questions };
}

const IDLE_WHAT = { cursor: 'cursor approval', turn: 'discussion turn', routine: 'AI Agents task', question: 'question box' } as const;
/** 대화가 쉴 때만 넣는 알림의 이름. 바로 넣는 알림이면 null 이다. */
const idleWhat = (wake: WatchWake): string | null => (wake.kind === 'cursor' || wake.kind === 'turn' || wake.kind === 'routine' || wake.kind === 'question' ? IDLE_WHAT[wake.kind] : null);

async function wakeIsCurrent(o: CodexWatchOptions, wake: WatchWake & { document: string }, signal: AbortSignal): Promise<boolean> {
  const { document, key } = wake;
  const url = `${o.url.replace(/\/+$/, '')}/api/documents/${encodeURIComponent(document)}/watch-waiting?thread=${encodeURIComponent(o.thread)}`;
  try {
    const response = await fetch(url, { headers: { authorization: `Bearer ${o.key}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as { ok?: boolean; cursor?: WaitingCursor | null; turn?: WaitingTurn | null; questions?: WaitingQuestions | null; routine?: string | null };
    if (wake.kind === 'routine') return !!body.ok && !!body.routine && routineWakeKey(document, body.routine) === key;
    if (wake.kind === 'question') {
      if (!body.ok || !('questions' in body)) throw new Error('Missing question box information.');
      return Boolean(body.questions && questionWakeKey(document, body.questions) === key);
    }
    if (wake.kind === 'turn') {
      if (!body.ok || !('turn' in body)) throw new Error('Missing discussion turn information.');
      return Boolean(body.turn && turnWakeKey(document, body.turn) === key);
    }
    if (!body.ok || !('cursor' in body)) throw new Error('Missing cursor approval information.');
    return Boolean(body.cursor && cursorWakeKey(document, body.cursor) === key);
  } catch (error) {
    if (signal.aborted) return false;
    throw new CodexNotSentError(`Could not confirm the ${idleWhat(wake)} in AIC. No notification was sent. ${(error as Error).message}`);
  }
}

export async function runCodexWatch(o: CodexWatchOptions) {
  const connectionNote = await o.prepare?.();
  fs.mkdirSync(o.data, { recursive: true });
  const db = new Database(path.join(o.data, 'codex-watch.sqlite'));
  let ownsBinding = false;
  /** 넣은 알림이 처리되기를 기다리는 타이머. 처리되거나 다른 작업으로 옮기면 지운다. */
  let pickup: ReturnType<typeof setTimeout> | undefined;
  try {
    db.exec('CREATE TABLE IF NOT EXISTS binding (thread TEXT PRIMARY KEY, pid INTEGER, state TEXT NOT NULL)');
    const save = db.prepare('UPDATE binding SET state = ? WHERE thread = ?');
    const binding = db.transaction((): Binding => {
      const existing = db.prepare('SELECT pid, state FROM binding WHERE thread = ?').get(o.thread) as { pid: number | null; state: string } | undefined;
      if (existing?.pid && processExists(existing.pid)) throw new Error('This Codex conversation is already being watched from the same AIC data folder.');
      let current: Binding = existing ? JSON.parse(existing.state) : {};
      if (o.retryPending) {
        delete current.pending;
        delete current.held;
        delete current.phone;
      }
      if (current.requested !== o.document) {
        if (current.pending) throw new Error('First run this again with the previous --document to confirm the notification was handled.');
        current = { requested: o.document, document: o.document, held: current.held, phone: current.phone };
      }
      db.prepare('INSERT OR REPLACE INTO binding (thread, pid, state) VALUES (?, ?, ?)').run(o.thread, process.pid, JSON.stringify(current));
      return current;
    }).immediate();
    ownsBinding = true;
    o.status?.(binding.pending ? 'uncertain' : connectionNote ? 'waiting' : 'ready', binding.pending
      ? `A previous notification may already be queued (${binding.pending.kind} ${binding.pending.id}). Check this conversation before using --retry-pending. It will not be sent again automatically.`
      : connectionNote || 'Connected to the Codex conversation. Waiting for AIC notifications.');
    if (binding.pending) o.log(`Waiting for AIC to handle the previous ${binding.pending.kind} ${binding.pending.id} notification.`);
    /** 이미 넣은 알림을 다시 보내지 않게 적는다. 차례는 다시 깨울 때 열쇠가 바뀌므로 적지 않는다. 저장은 부르는 쪽이 한다. */
    const hold = (wake: WatchWake | undefined) => {
      if (!wake || wake.kind === 'turn' || wake.kind === 'routine') return;
      binding.held = [...(binding.held ?? []).filter((key) => key !== wake.key), wake.key].slice(-HELD_MAX);
    };

    // 이 대화의 AI 가 일하는 작업을 따라간다(rawdev 2026-11-29). 작업이 바뀌면 지금 듣던 것을 멈추고 그 작업을 다시 듣는다. 프로세스는 그대로다.
    // 사람이 --document 로 작업을 정해 켰으면 그 작업만 지켜본다. 사람의 화면은 지켜볼 작업이 없을 때 처음 고르는 데만 쓴다(rawdev 2026-12-09).
    // 작업을 가진 뒤(AI 의 작업이든 화면에서 고른 것이든)에는 화면을 따라 옮기지 않고, 이 대화의 AI 가 다른 작업의 도구를 부를 때만 옮긴다. 같은
    // 코어의 다른 AI 대화(Claude Code 같은 것)가 새 작업을 화면에 열었을 때 이 watcher 가 그 작업으로 가 버린 일이 있었다
    const stopAll = new AbortController();
    const onStop = () => stopAll.abort();
    o.signal?.addEventListener('abort', onStop, { once: true });
    if (o.signal?.aborted) onStop();
    let round = new AbortController();
    /** 코어가 대화의 작업을 알려 주는가. 처음 읽기 전에는 모르고(null), 옛 코어면 false 다. */
    let following: boolean | null = o.document ? false : null;
    let followChanged: () => void = () => undefined;
    /** 코어가 마지막으로 알려 준 작업. 지켜보던 작업을 읽지 못하게 되었을 때 다시 고르는 데 쓴다. */
    type Focus = { document: string; from: WorkFrom };
    let latest = null as Focus | null;
    const watchWork = (document: string, from: WorkFrom) => {
      o.log(
        from === 'routine' ? 'Watching the work with an AI Agents task for this chat.' : from === 'turn'
          ? `It is the turn of this conversation in the AI discussion in work ${document}. Watching that work.`
          : from === 'question'
          ? `The person wrote to this conversation in the question box of work ${document}. Watching that work.`
          : from === 'sent'
          ? `The person sent something from the screen of work ${document}, and this conversation receives it. Watching that work.`
          : from === 'screen'
          ? `The AI of this conversation has not called a work tool yet, and the person opened work ${document} on the screen last. Watching that work.`
          : `The AI of this conversation is working in work ${document}. Watching that work.`,
      );
      // 앞 작업에 보낸 알림의 처리는 더 기다리지 않는다. 처리하지 않은 선택은 그 작업으로 돌아오면 다시 보낸다. 차례 때문에 잠깐 옮기는 것이면 AI 가
      // 그 작업을 떠난 것이 아니므로 다시 보내지 않는다
      // 시작 알림이 가리킨 작업으로 옮기는 것만으로는 list_documents 가 그 결과를 읽었는지 알 수 없다.
      // 새 작업에서도 같은 열쇠로 확인해야 두 번 보내지 않고, 이미 읽었으면 ready 로 돌아간다.
      const followingStart = binding.pending?.kind === 'start' && binding.pending.document === document;
      if (!followingStart) {
        if (from === 'turn' || from === 'routine' || from === 'question' || from === 'sent') hold(binding.pending);
        delete binding.pending;
        clearTimeout(pickup);
      }
      binding.document = document;
      save.run(JSON.stringify(binding), o.thread);
      round.abort();
    };
    /** 앞의 넣기가 끝난 뒤에 넣는다. */
    let putting: Promise<unknown> = Promise.resolve();
    const alone = <T>(put: () => Promise<T>): Promise<T> => {
      const next = putting.then(put, put);
      putting = next;
      return next;
    };

    // 휴대폰의 요청은 작업의 순환과 따로 전한다(phone-link.md 5절). 지켜보는 작업이 없거나 작업의 알림이 처리되기를 기다리는 동안에도 온다. 상태는 바꾸지
    // 않는다. 읽지 않은 것은 코어가 다시 알리고 휴대폰에 보인다
    let phoneCalled = false;
    let phoneRing: () => void = () => undefined;
    const phoneSoon = () => {
      phoneCalled = true;
      phoneRing();
    };
    /** 다시 읽으라는 알림이 오거나, ms 를 주었으면 그만큼 지날 때까지 기다린다. */
    const phoneRest = (ms?: number) =>
      new Promise<void>((resolve) => {
        if (phoneCalled || stopAll.signal.aborted) return resolve();
        const timer = ms === undefined ? undefined : setTimeout(() => phoneRing(), ms);
        phoneRing = () => {
          clearTimeout(timer);
          stopAll.signal.removeEventListener('abort', phoneRing);
          resolve();
        };
        stopAll.signal.addEventListener('abort', phoneRing, { once: true });
      });
    const passPhone = async (notice: PhoneNotice): Promise<void> => {
      let busy = false;
      let marked = false;
      const unmark = () => {
        if (!marked) return;
        marked = false;
        binding.phone = binding.phone?.filter((key) => key !== notice.key);
        save.run(JSON.stringify(binding), o.thread);
      };
      const warning = await o.send(notice, {
        signal: stopAll.signal,
        alone,
        unmarkPending: unmark,
        // 넣기 바로 앞에 적는다. 넣었는지 모르게 끝나도 같은 알림을 다시 넣지 않는다
        markPending: () => {
          binding.phone = [...(binding.phone ?? []), notice.key].slice(-HELD_MAX);
          save.run(JSON.stringify(binding), o.thread);
          marked = true;
        },
        whenIdle: {
          what: 'phone request',
          // 코어가 답하지 않으면 넣지 않고, 돌아온 뒤에 처음부터 다시 읽는다
          isCurrent: () => readPhoneNotice({ url: o.url, key: o.key as string, thread: o.thread, busy, signal: stopAll.signal }).then((now) => now?.key === notice.key, () => false),
          waiting: () => {
            if (!busy) o.log(`Waiting for the current Codex turn before sending phone request ${notice.id}.`);
            busy = true;
          },
        },
      }).catch((error: unknown) => {
        if ((error as { notSent?: unknown }).notSent === true) unmark();
        throw error;
      });
      if (warning) o.log(warning);
      if (marked) o.log(`Queued phone request ${notice.id} in Codex.`);
    };
    const watchPhone = async (): Promise<void> => {
      while (!stopAll.signal.aborted) {
        phoneCalled = false;
        let notice: PhoneNotice | null;
        try {
          notice = await readPhoneNotice({ url: o.url, key: o.key as string, thread: o.thread, busy: false, signal: stopAll.signal });
        } catch {
          await phoneRest(PHONE_RETRY_MS);
          continue;
        }
        if (notice && !binding.phone?.includes(notice.key)) await passPhone(notice);
        else await phoneRest();
      }
    };
    /** 휴대폰의 요청을 넣지 못한 까닭. 작업의 알림을 넣지 못한 때처럼 watcher 를 끝내고, 코어가 상태를 알린다. */
    let phoneFailure = null as { error: unknown } | null;
    const phone = watchPhone().catch((error: unknown) => {
      if (stopAll.signal.aborted) return;
      phoneFailure = { error };
      stopAll.abort();
    });
    // 작업을 정해 켰으면 작업은 따라가지 않고 휴대폰의 요청만 듣는다
    const follower = o.document ? followFocus({ url: o.url, key: o.key, thread: o.thread, signal: stopAll.signal }, { phone: phoneSoon, known: () => undefined }) : followFocus({ url: o.url, key: o.key, thread: o.thread, signal: stopAll.signal }, {
      change: (document, from) => {
        latest = { document, from };
        if (document === binding.document) return;
        // 지켜보는 작업이 있으면 화면이 바뀐 것으로 옮기지 않는다
        if (from === 'screen' && binding.document) return;
        watchWork(document, from);
      },
      phone: phoneSoon,
      known: (yes) => {
        following = yes;
        followChanged();
      },
    });
    try {
      for (;;) {
        round = new AbortController();
        const signal = AbortSignal.any([stopAll.signal, round.signal]);
        const result = await observeWatch({ ...o, signal, document: binding.document }, binding.pending?.key, o.thread, binding.held);
        if (stopAll.signal.aborted) return result;
        if (round.signal.aborted) continue;
        // 지켜보던 작업을 읽지 못한다(저장소를 목록에서 뺐거나 열지 못한다). 그 작업을 놓고, 코어가 마지막으로 알려 준 다른 작업이 있으면 그것을,
        // 없으면 아래처럼 AI 의 작업이나 화면에서 연 작업을 기다린다(rawdev 2026-12-09)
        if (result.code === 2 && binding.document && !o.document && following !== false) {
          const gone = binding.document;
          o.log(`${result.line.replace(/\.?$/, '.')} Stopped watching work ${gone}.`);
          delete binding.document;
          delete binding.pending;
          clearTimeout(pickup);
          save.run(JSON.stringify(binding), o.thread);
          if (latest && latest.document !== gone) {
            watchWork(latest.document, latest.from);
            continue;
          }
        }
        // 작업이 여럿인데 아직 어느 작업인지 모르면 끝내지 않고 이 대화의 AI 가 작업 도구를 부르기를 기다린다
        if (result.code === 2 && following !== false) {
          o.log(`${result.line} When the AI of this conversation calls a work tool, or the person opens a work on the screen, that work will be watched.`);
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            followChanged = () => {
              if (following === false) done();
            };
            round.signal.addEventListener('abort', done, { once: true });
            stopAll.signal.addEventListener('abort', done, { once: true });
          });
          followChanged = () => undefined;
          if (stopAll.signal.aborted) return result;
          if (round.signal.aborted) continue;
          return result;
        }
        if (result.code !== 0) return result;
        binding.document = result.document;
        // 처리되지 않은 알림이 있어도 차례가 왔으면(result.wake) 아래에서 차례를 보낸다
        if (binding.pending && !result.wake) {
          const previous = binding.pending;
          if (previous.kind === 'start' && previous.document) binding.document = previous.document;
          hold(previous);
          delete binding.pending;
          clearTimeout(pickup);
          save.run(JSON.stringify(binding), o.thread);
          o.status?.('ready', previous.kind === 'cursor'
            ? 'The previous cursor approval is no longer pending in AIC. Waiting for the next notification.'
            : previous.kind === 'turn'
            ? 'The previous discussion turn is no longer pending in AIC. Waiting for the next notification.'
            : previous.kind === 'question'
            ? 'The previous question box notification is no longer pending in AIC. Waiting for the next notification.'
            : 'The previous notification was handled in AIC. Waiting for the next notification.');
          continue;
        }

        const wake = result.wake!;
        const kept = withoutWords(wake);
        const previous = binding.pending;
        let marked = false;
        let waitingForTurn = false;
        const unmark = () => {
          marked = false;
          if (binding.pending !== kept) return;
          // 보내지 못했으므로 앞에서 처리를 기다리던 알림으로 되돌린다
          if (previous) binding.pending = previous;
          else delete binding.pending;
          save.run(JSON.stringify(binding), o.thread);
        };
        const delivery: CodexWakeDelivery = {
          signal,
          alone,
          unmarkPending: unmark,
          // Put the wake on disk just before queueing. Waiting for a turn is not a send attempt.
          markPending: () => {
            hold(previous);
            binding.pending = kept;
            save.run(JSON.stringify(binding), o.thread);
            marked = true;
          },
        };
        const what = idleWhat(wake);
        if (what && wake.kind !== 'start') {
          delivery.whenIdle = {
            what,
            isCurrent: () => wakeIsCurrent(o, wake, signal),
            waiting: () => {
              if (waitingForTurn) return;
              waitingForTurn = true;
              const note = `Waiting for the current Codex turn before sending ${what} ${wake.id}.`;
              o.log(note);
              o.status?.('waiting', note);
            },
          };
        }
        let warning: string | void;
        try {
          warning = await o.send(wake, delivery);
        } catch (error) {
          if (!marked && signal.aborted) continue;
          // Preserve ambiguous send attempts across restart and clear ones that never reached Codex.
          if ((error as { notSent?: unknown }).notSent === true) unmark();
          throw error;
        }
        if (!marked) {
          if (waitingForTurn && !signal.aborted) o.status?.('ready', `The ${what} is no longer pending in AIC. No notification was sent.`);
          continue;
        }
        // 전송이 끝나기 전에 다른 작업으로 옮겼으면 지난 응답으로 현재 상태를 바꾸지 않는다.
        if (binding.pending !== kept) continue;
        clearTimeout(pickup);
        if (warning) {
          const late = warning;
          o.status?.('waiting', `Queued the ${wake.kind} notification in Codex. Waiting for the conversation to take it.`);
          pickup = setTimeout(() => {
            if (stopAll.signal.aborted || binding.pending !== kept) return;
            o.log(late);
            o.status?.('uncertain', late);
          }, pickupMs());
        }
        o.log(`Queued the ${wake.kind} ${wake.id} notification in Codex. Waiting for it to be handled in AIC.`);
      }
    } finally {
      clearTimeout(pickup);
      stopAll.abort();
      o.signal?.removeEventListener('abort', onStop);
      await follower;
      await phone;
      if (phoneFailure) throw phoneFailure.error;
    }
  } finally {
    try {
      if (ownsBinding) db.prepare('UPDATE binding SET pid = NULL WHERE thread = ?').run(o.thread);
    } finally {
      db.close();
    }
  }
}

export interface AskCodexWatch {
  /** 코어 주소. http://127.0.0.1:4320 같은 것. */
  url: string;
  /** aic watch 가 쓰는 키(AIC_KEY 나 keys.json 의 AI 키). */
  key: string;
  thread: string;
  /** 시험이 바꿔 넣는다. */
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
}

/**
 * Codex 의 셸에서 부른 aic watch(2026-12-08). 셸의 명령은 끝나도 Codex 를 깨우지 못하므로 기다리지 않고, 켜진 코어에 그 대화를 깨우는 watcher 를
 * 켜 달라고 한다(POST /api/codex-watch, start_work 의 codex_thread 와 같은 일). 코어는 사람의 계정으로 돌므로 Codex 의 샌드박스 계정에서 불러도
 * 사람 계정의 Codex 공유 서버를 쓴다. code 0 은 코어가 켰거나 이미 켜 두었고, 1 은 코어에 닿지 못했거나 코어가 켜지 못했다. 던지지 않는다.
 */
export async function askCoreForCodexWatch(o: AskCodexWatch): Promise<{ code: 0 | 1; lines: string[] }> {
  const call = o.fetch ?? fetch;
  // 코어에 닿지 못했거나 코어가 켜지 못했을 때 AI 가 차례로 할 일(rawdev 2026-12-08). 셸의 명령 대신 MCP 로 같은 일을 하게 한다
  const nextSteps = codexShellNextSteps(o.thread, o.platform);
  let res: Response;
  try {
    res = await call(`${o.url.replace(/\/+$/, '')}/api/codex-watch`, {
      method: 'POST',
      headers: { authorization: `Bearer ${o.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ thread: o.thread }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    return { code: 1, lines: [`This is Codex, so aic watch does not wait here. It could not reach AIC at ${o.url} to ask it to wake this conversation (${(e as Error).message}).`, nextSteps] };
  }
  const out = (await res.json().catch(() => null)) as {
    ok?: boolean;
    started?: boolean;
    already?: boolean;
    ready?: boolean;
    note?: string;
    summary?: string;
    error?: string;
    link?: 'known' | 'linked' | 'none' | 'several';
  } | null;
  if (res.status === 401 || res.status === 403) {
    return { code: 1, lines: [`This is Codex, so aic watch does not wait here. AIC at ${o.url} did not accept the request (${out?.summary ?? out?.error ?? `HTTP ${res.status}`}).`, nextSteps] };
  }
  if (res.status === 404) return { code: 1, lines: ['This is Codex, so aic watch does not wait here. The running core is older and cannot start the Codex watcher on request. Stop it and start AIC again with this version.', nextSteps] };
  if (!res.ok || !out || out.ok !== true) {
    return { code: 1, lines: [`This is Codex, so aic watch does not wait here. AIC could not start the watcher that wakes this conversation: ${out?.summary ?? out?.error ?? `HTTP ${res.status}`}`, nextSteps] };
  }
  if (!out.started && !out.already) {
    return { code: 1, lines: [`This is Codex, so aic watch does not wait here. AIC could not start the watcher that wakes this conversation${out.note ? `: ${out.note}` : '.'}`, nextSteps] };
  }
  const head = out.already
    ? 'This is Codex. AIC is already waking this conversation through the Codex shared server; you do not need to run aic watch.'
    : 'This is Codex. Asked AIC to wake this conversation through the Codex shared server; you do not need to run aic watch.';
  // 코어가 이 대화의 MCP 연결에 watcher 를 이었는가(rawdev 2026-12-09). 잇지 못했으면 codex_thread 로 start_work 를 부르라고 한다. 그래야
  // watcher 가 사람의 화면이 아니라 AI 가 도구를 부르는 작업을 따른다
  const follow =
    out.link === 'linked'
      ? 'AIC linked this watcher to the AIC connection of this conversation, so it follows the work you call tools on. If you call start_work again, pass codex_thread set to CODEX_THREAD_ID.'
      : out.link === 'known'
        ? 'The watcher follows the work you call tools on.'
        : out.link === 'several'
          ? 'Several Codex conversations are connected to AIC without codex_thread, so AIC cannot tell which one is this. Call start_work with codex_thread set to CODEX_THREAD_ID, so that the watcher follows the work you call tools on.'
          : 'If you have not done it yet, call start_work with codex_thread set to CODEX_THREAD_ID, so that the watcher follows the work you call tools on.';
  return {
    code: 0,
    lines: [head, ...(out.ready !== true && out.note ? [`Status: ${out.note}`] : []), follow],
  };
}

/** thread 는 받는 Codex 대화의 번호다. 차례의 글이 start_work 에 넘기라고 적는다. */
export function codexWakeMessage(wake: BridgeNotice, thread?: string): string {
  if (wake.kind === 'phone') return phoneWakeText(wake.id, wake.words);
  if (wake.kind === 'routine') return routineWakeText(wake.document, wake.id, thread);
  // 차례의 글은 aic watch 와 같은 것이다(turn-taking.md 5절 6번)
  if (wake.kind === 'turn') return turnWakeText(wake.document, wake.turn, { codexThread: thread });
  if (wake.kind === 'question') return questionWakeText(wake.document, wake.questions, { codexThread: thread });
  const id = JSON.stringify(wake.id);
  const document = JSON.stringify(wake.document);
  const intro = 'The AIC screen sent a notification to this conversation. Read the current state with the AIC MCP tools and handle the event only if it is still valid. You do not need a separate watch command. If the AIC MCP tools are not in your tool list, reuse an aic bridge session you already opened for this work or open one, and keep it open while you wait for cursor approval. When finished, release any cursor you hold with done: true, then close the bridge cleanly.';
  switch (wake.kind) {
    case 'selection':
      return `${intro}\n${selectionWakeText(wake.document, wake.selection ?? { id: wake.id, ...(wake.remote ? { remote: true } : {}) })}`;
    case 'switch':
      return `${intro}\nThis is switch proposal ${id} of work ${document}. Check the new base with read_changes and read_concept, and answer with answer_switch.`;
    case 'start':
      return `${intro}\nCheck the result of start request ${id} under start in list_documents. If a new work was created, begin with describe_document. If an existing work is continued, use read_changes and read_concept. If it was cancelled, ask the person what to do next.`;
    // [Allow] 로 커서가 이 대화에 왔다(rawdev 2026-12-09). 하던 고침을 잇거나, 할 것이 없으면 곧바로 done 으로 돌려준다
    case 'cursor':
      return `${intro}\nThe person allowed your request for the cursor on work ${document} (request ${id}), so you now hold the cursor. Continue the change you were asked to make. If nothing is left to do, call any tool of this work with done: true right away so the person can edit.`;
  }
}

/** Codex 를 셸 없이 부르는 방법. command 를 부르며 args 를 queue 인수 앞에 붙인다. */
export interface CodexCommand {
  command: string;
  args: string[];
  /** 어디서 찾았는지. 오류 글에 넣는다. */
  from: string;
  /** 찾지 못해 이름 codex 로 둔 경우, 실행하지 못하면 덧붙일 안내. */
  hint?: string;
}

/** Codex 에 아무것도 보내지 못한 실패. runCodexWatch 는 이 오류면 보내지 않은 알림의 처리를 기다리지 않는다. */
export class CodexNotSentError extends Error {
  readonly notSent = true;
}

/**
 * codex queue 가 넣기 전에 거절했다(Codex 0.163.0 의 session_queue_commands.rs). 짧은 시간 안에 공유 서버를 찾지 못해 자기 서버를 켰는데, 곧바로 다시 보니
 * 공유 서버가 있어 두 곳에 쓰지 않으려고 멈춘 것이다. 컴퓨터가 바쁠 때 이따금 난다. 넣지 않은 것이 분명하므로 잠시 뒤 다시 넣는다.
 */
class CodexRefusedError extends CodexNotSentError {}
const REFUSED = /cannot queue through an embedded app server while a local app-server daemon is running/i;
/** 거절되면 처음 것까지 이만큼 넣어 보고, 그래도 거절되면 보내지 못한 실패로 끝낸다. 그러면 코어가 공유 서버를 확인하고 watcher 를 다시 켠다. */
const REFUSED_TRIES = 5;

const SET_CODEX_BIN = 'Set the AIC_CODEX_BIN environment variable to the absolute path of codex.exe.';

/** npm 이 만든 codex.cmd 가 부르는 codex.js 를 그 폴더에서 찾는다. */
function npmCodexJs(dir: string, exists: (p: string) => boolean): string | undefined {
  const js = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  return exists(js) ? js : undefined;
}

/** Windows 의 환경 변수 이름은 대소문자를 가리지 않는다. 받은 env 가 보통 객체일 때도 Path, LocalAppData 같은 이름을 찾는다. */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key ? env[key] : undefined;
}

/**
 * Codex 데스크톱 앱이 둔 codex.exe 가운데 파일을 가장 나중에 고친 것. 앱은 <LOCALAPPDATA>\OpenAI\Codex\bin\<해시>\codex.exe 에 두고 PATH 에는
 * 넣지 않는다(rawdev 의 다른 PC, 2026-12-08). 앱이 버전을 올리면 해시 폴더가 늘어나므로 가장 새 것을 쓴다. 읽지 못한 폴더와 파일은 건너뛴다.
 */
function desktopCodex(dir: string, exists: (p: string) => boolean, list: (dir: string) => string[], modified: (p: string) => number): string | undefined {
  let names: string[];
  try { names = list(dir); } catch { return undefined; }
  let best: { exe: string; at: number } | undefined;
  for (const name of [...names].sort()) {
    const exe = path.join(dir, name, 'codex.exe');
    if (!exists(exe)) continue;
    let at: number;
    try { at = modified(exe); } catch { continue; }
    if (!best || at > best.at) best = { exe, at };
  }
  return best?.exe;
}

/**
 * Codex 를 부를 방법을 정한다. 셸은 쓰지 않는다(알림 글이 셸에 들어가면 안 된다). Node 는 셸 없이 .cmd 와 .bat 를 실행하지 못하고
 * 이름만 주면 PATH 에서 .exe 만 찾으므로, Windows 에서 npm 으로 설치해 codex.cmd 만 있으면 그 옆의 codex.js 를 node 로 부른다.
 * Windows 에서 순서는 AIC_CODEX_BIN, PATH, Codex 데스크톱 앱의 폴더다. 부를 때마다 다시 찾으므로 AIC 를 켠 뒤 설치한 Codex 도 찾는다.
 */
export function resolveCodex(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  o: {
    node?: string;
    exists?: (p: string) => boolean;
    /** 폴더의 이름 목록. 시험이 바꿔 넣는다. */
    list?: (dir: string) => string[];
    /** 파일을 고친 때(ms). 시험이 바꿔 넣는다. */
    modified?: (p: string) => number;
    /** env 에 LOCALAPPDATA 가 없을 때 <home>\AppData\Local 을 쓴다. */
    home?: string;
  } = {},
): CodexCommand {
  const node = o.node ?? process.execPath;
  const exists = o.exists ?? ((p: string) => fs.existsSync(p));
  const list = o.list ?? ((d: string) => fs.readdirSync(d));
  const modified = o.modified ?? ((p: string) => fs.statSync(p).mtimeMs);
  const bin = env.AIC_CODEX_BIN;
  if (bin) {
    if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)) {
      const js = npmCodexJs(path.dirname(bin), exists);
      if (js) return { command: node, args: [js], from: `${js} next to ${bin} from AIC_CODEX_BIN` };
      throw new CodexNotSentError(`${bin} from AIC_CODEX_BIN cannot be run without a shell, and npm's node_modules\\@openai\\codex\\bin\\codex.js was not found in that folder, so no notification was sent to Codex. ${SET_CODEX_BIN}`);
    }
    return { command: bin, args: [], from: `${bin} from AIC_CODEX_BIN` };
  }
  if (platform !== 'win32') return { command: 'codex', args: [], from: 'codex on PATH' };

  const dirs = (envValue(env, 'PATH') ?? '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  for (const dir of dirs) {
    const exe = path.join(dir, 'codex.exe');
    if (exists(exe)) return { command: exe, args: [], from: `${exe} on PATH` };
  }
  for (const dir of dirs) {
    if (!exists(path.join(dir, 'codex.cmd'))) continue;
    const js = npmCodexJs(dir, exists);
    if (js) return { command: node, args: [js], from: `${js} called by ${path.join(dir, 'codex.cmd')} on PATH` };
  }
  const appBin = path.join(envValue(env, 'LOCALAPPDATA') || path.join(o.home ?? os.homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  const desktop = desktopCodex(appBin, exists, list, modified);
  if (desktop) return { command: desktop, args: [], from: `${desktop} from the Codex desktop app` };
  return {
    command: 'codex', args: [], from: 'codex on PATH',
    hint: `Found neither codex.exe nor npm's codex.cmd and codex.js on PATH, and no codex.exe from the Codex desktop app under ${path.join(appBin, '<folder>', 'codex.exe')}. ${SET_CODEX_BIN}`,
  };
}

/** 실행 자체가 되지 않은 오류(execFile 이 프로세스를 띄우지 못함). 이때는 Codex 에 아무것도 가지 않았다. */
const NOT_STARTED = new Set(['ENOENT', 'EACCES', 'EINVAL']);

export interface CodexConnection {
  codex: CodexCommand;
  thread: string;
  /** 없으면 CLI의 로컬 경로를 쓴다. unix://를 보충하지 않는다. */
  remote?: string;
  tokenEnv?: string;
  signal: AbortSignal;
}

export interface CodexConnectionStatus {
  connected: true;
  serverAgent: string | null;
  thread: string | null;
  loaded: boolean | null;
  threadStatus?: string | null;
}

const CONNECT_HELP = 'Open this conversation on a reachable Codex app server, then run start_work again. For a server you selected, use aic watch --thread <UUID> --remote <address>. Starting a separate daemon does not prove that it controls the desktop conversation. Until connected, tell the AI in chat to read_selection.';

/**
 * 기존 서버에 읽기로만 연결해 대상 대화의 존재와 로딩 상태를 확인한다.
 * 서버 시작, 대화 resume, queue 변경은 하지 않는다. 미로딩 대화의 데스크톱 수신도 차단하지 않는다.
 */
export async function inspectCodexConnection(o: Omit<CodexConnection, 'thread'> & { thread?: string }, readStatus = false): Promise<CodexConnectionStatus> {
  return new Promise<CodexConnectionStatus>((resolve, reject) => {
    let closed = false;
    let serverAgent: string | null = null;
    let loaded: boolean | null = null;
    let threadStatus: string | null = null;
    let send: (value: unknown) => void;
    let dispose = () => undefined as void;
    let stderr = '';
    const finish = (error?: Error) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      o.signal.removeEventListener('abort', aborted);
      dispose();
      if (error) reject(error); else resolve({ connected: true, serverAgent, thread: o.thread ?? null, loaded, ...(readStatus ? { threadStatus } : {}) });
    };
    const failed = (detail: string) => {
      const token = o.tokenEnv ? process.env[o.tokenEnv] : undefined;
      const safe = token ? detail.split(token).join('[redacted]') : detail;
      finish(new CodexNotSentError(`Codex connection was not verified; no notification was sent. ${safe.slice(0, 1500)}\n${CONNECT_HELP}`));
    };
    const aborted = () => failed('Connection check stopped.');
    const timer = setTimeout(() => failed('Connection check timed out.'), 8000);
    if (o.signal.aborted) { aborted(); return; }
    o.signal.addEventListener('abort', aborted, { once: true });
    const initialize = () => send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'aic-watch', version: '1' } } });
    const receive = (data: string) => {
      if (closed) return;
      let m: any;
      try { m = JSON.parse(data); } catch { failed('Invalid app-server response.'); return; }
      if (m.id !== 0 && m.id !== 1 && m.id !== 2) return;
      if (m.error) { failed(`App server rejected the read-only connection check (${m.error.code ?? 'error'}).`); return; }
      if (!m.result) { failed('Missing app-server result.'); return; }
      if (m.id === 0) {
        serverAgent = typeof m.result.userAgent === 'string' ? m.result.userAgent.slice(0, 300) : null;
        send({ method: 'initialized', params: {} });
        send(o.thread && (o.remote || readStatus) ? { id: 1, method: 'thread/read', params: { threadId: o.thread, includeTurns: false } }
          : { id: 1, method: 'thread/loaded/list', params: {} });
      } else if ((o.thread && (o.remote || readStatus)) || m.id === 2) {
        if (m.result.thread?.id !== o.thread) failed('The selected server did not return this conversation.');
        else {
          const status = m.result.thread?.status?.type;
          threadStatus = typeof status === 'string' ? status : null;
          loaded = threadStatus === null ? null : threadStatus !== 'notLoaded';
          finish();
        }
      } else if (!Array.isArray(m.result.data)) failed('Invalid loaded-conversation list.');
      else if (!o.thread) finish();
      else if (m.result.data.includes(o.thread)) { loaded = true; finish(); }
      else if (m.result.nextCursor) send({ id: 1, method: 'thread/loaded/list', params: { cursor: m.result.nextCursor } });
      else send({ id: 2, method: 'thread/read', params: { threadId: o.thread, includeTurns: false } });
    };
    try {
      if (o.remote && /^wss?:\/\//.test(o.remote)) {
        const token = o.tokenEnv ? process.env[o.tokenEnv] : undefined;
        const address = new URL(o.remote);
        // CLI와 같은 경계: 인증 값은 TLS 또는 loopback에만 보낸다. 사전 확인이 CLI보다 먼저 값을 흘리면 안 된다.
        if (address.username || address.password || (token && address.protocol === 'ws:' && !['localhost', '127.0.0.1', '[::1]'].includes(address.hostname))) {
          failed('Use a wss:// server or a loopback ws:// address for token authentication, without URL credentials.');
          return;
        }
        const ws = new WebSocket(o.remote, { handshakeTimeout: 7000, maxPayload: 1024 * 1024,
          ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) });
        dispose = () => ws.terminate();
        send = (value) => { if (!closed) ws.send(JSON.stringify(value)); };
        ws.on('open', initialize);
        ws.on('message', (data) => receive(data.toString()));
        ws.on('error', () => failed('Could not connect or authenticate to the selected WebSocket server.'));
        ws.on('close', () => failed('App-server connection closed during the check.'));
      } else {
        const args = [...o.codex.args, 'app-server', 'proxy'];
        const socket = o.remote?.slice('unix://'.length);
        if (socket) args.push('--sock', socket);
        const child = spawn(o.codex.command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        // proxy는 소켓의 바이트만 중계한다. 제어 소켓은 stdio JSONL이 아니라 WebSocket이므로 HTTP Upgrade와 프레임도 필요하다.
        const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
        const ws = new WebSocket('ws://localhost/', { handshakeTimeout: 7000, maxPayload: 1024 * 1024, createConnection: () => stream as Socket });
        dispose = () => { ws.terminate(); stream.destroy(); child.kill(); };
        send = (value) => { if (!closed) ws.send(JSON.stringify(value)); };
        child.stderr.on('data', (data) => { stderr = (stderr + String(data)).slice(-1500); });
        child.stdin.on('error', () => failed(stderr || 'App-server proxy closed.'));
        child.on('error', (e: NodeJS.ErrnoException) => failed(`Could not run the Codex connection check (${e.code}). ${o.codex.from}. ${o.codex.hint ?? SET_CODEX_BIN}`));
        child.on('exit', () => failed(stderr || 'App-server proxy exited before verifying the connection.'));
        ws.on('open', initialize);
        ws.on('message', (data) => receive(data.toString()));
        ws.on('error', () => failed(stderr || 'Could not open the app-server control WebSocket.'));
        ws.on('close', () => failed(stderr || 'App-server control connection closed during the check.'));
      }
    } catch (e) { failed(`Could not open the app-server connection (${(e as NodeJS.ErrnoException).code ?? 'error'}).`); }
  });
}

export async function checkCodexConnection(o: CodexConnection): Promise<void> {
  await inspectCodexConnection(o);
}

/** 재개하지 못했다고 했지만 넣은 뒤 다시 읽은 대화가 열려 있을 때 log 에 적는 줄. 상태가 아니라 기록이다. */
export const QUEUED_OPEN_LINE = 'Queued in Codex. Codex said it could not resume the conversation, but the conversation is open in Codex, so Codex takes the notification from the queue.';

/** 옛 Codex 라 재개하라는 말 없이 넣었고 대화가 열려 있을 때 log 에 적는 줄. */
export const QUEUED_OLD_LINE = 'Queued in Codex without --resume, which this older Codex does not have. The conversation is open, so Codex takes the notification from the queue. Updating Codex also wakes closed conversations.';

export async function queueCodexWake(o: CodexConnection, wake: BridgeNotice, log?: (message: string) => void, delivery?: CodexWakeDelivery): Promise<string | undefined> {
  // 확인 중 실패하면 queue를 부르기 전이라 확실히 미전송이다. queue 호출 후의 불확실한 실패와 구분한다.
  const whenIdle = delivery?.whenIdle;
  const signal = delivery?.signal ?? o.signal;
  const probe = { ...o, signal };
  const alone = delivery?.alone ?? (<T>(put: () => Promise<T>) => put());
  // A busy thread can handle this in its current turn. Do not put it on the Codex queue yet.
  for (let refused = 0; ; await delay(1000, undefined, { signal })) {
    // 쉬는지 보고 넣기까지만 alone 안에서 한다. 바쁜 동안과 거절된 뒤에 기다리는 것이 다른 알림을 막지 않는다
    const done = await alone(async () => {
      if (!whenIdle) {
        await checkCodexConnection(probe);
        return { warning: signal.aborted ? undefined : await putCodexWake(o, wake, log, delivery) };
      }
      if (!await whenIdle.isCurrent()) return {};
      const { threadStatus } = await inspectCodexConnection(probe, true);
      // systemError 는 앞 턴이 오류로 끝난 것이다. 도는 턴이 없고 다음 턴이 시작되면 풀린다
      if (threadStatus === 'idle' || threadStatus === 'notLoaded' || threadStatus === 'systemError') {
        if (!await whenIdle.isCurrent() || signal.aborted) return {};
        return { warning: await putCodexWake(o, wake, log, delivery) };
      }
      if (threadStatus !== 'active') throw new CodexNotSentError(`Could not confirm that the Codex conversation is idle. No ${whenIdle.what} notification was sent.`);
      whenIdle.waiting();
      return null;
    }).catch((error: unknown) => {
      if (!(error instanceof CodexRefusedError) || (refused += 1) >= REFUSED_TRIES) throw error;
      delivery?.unmarkPending?.();
      log?.(`Codex did not reach its shared server in time and refused the ${wake.kind} ${wake.id} notification before queueing it. Trying again.`);
      return null;
    });
    if (done) return done.warning;
  }
}

/** codex queue 로 넣는다. 확인은 부르는 쪽이 했다. */
async function putCodexWake(o: CodexConnection, wake: BridgeNotice, log?: (message: string) => void, delivery?: CodexWakeDelivery): Promise<string | undefined> {
  const args = [...o.codex.args, 'queue', '--thread', o.thread, '--message', codexWakeMessage(wake, o.thread), '--resume'];
  if (o.remote) args.push('--remote', o.remote);
  if (o.tokenEnv) args.push('--remote-auth-token-env', o.tokenEnv);
  let stderr: string;
  let noResume = false;
  delivery?.markPending();
  try {
    const queue = (list: string[]) => exec(o.codex.command, list, { signal: o.signal, timeout: 30_000, windowsHide: true });
    ({ stderr } = await queue(args).catch((error: NodeJS.ErrnoException & { stderr?: string }) => {
      // 옛 Codex(0.163.0 에서 확인)의 queue 에는 --resume 이 없다. 인수를 읽다가 거절해 아무것도 넣지 않았으므로 빼고 한 번 더 부른다. 열려 있는 대화는 그래도 깨어난다
      if (!/unexpected argument '--resume'/.test(error.stderr ?? '')) throw error;
      noResume = true;
      return queue(args.filter((a) => a !== '--resume'));
    }));
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string };
    // execFile 의 오류 문장에는 전달한 메시지 전체가 들어갈 수 있다. Codex 가 그 메시지를 되풀이해 적었으면 사람의 말 앞에서 끊어, 오류의 글에 말이 남지 않게 한다
    if (typeof e.code === 'string' && NOT_STARTED.has(e.code)) {
      throw new CodexNotSentError(`Could not run Codex, so the notification was not sent (${e.code}). Tried: ${o.codex.from}. ${o.codex.hint ?? `To use a different Codex: ${SET_CODEX_BIN}`}\nRunning this again sends the notification again.`);
    }
    if (o.remote && /failed to connect to remote app server/i.test(e.stderr ?? '') && /os error 10061|ECONNREFUSED|connection refused/i.test(e.stderr ?? '')) {
      throw new CodexNotSentError(`The selected Codex server refused the connection before queueing; no notification was sent.\n${CONNECT_HELP}`);
    }
    const said = e.stderr?.split(WAKE_WORDS_MARK)[0].trim();
    if (said && REFUSED.test(said)) throw new CodexRefusedError(`Codex refused the notification before queueing it, because it did not reach its shared server in time; no notification was sent. ${said}`);
    throw new Error(`Could not confirm sending to Codex (${e.code ?? e.name}). ${said || 'Check the Codex executable and connection.'}\nCheck the queue of the conversation. Resend with --retry-pending only if the notification is not there.`);
  }
  if (noResume || /could not resume thread/i.test(stderr)) {
    // 대화가 앱에 열려 있거나 앞 알림을 처리하는 중이어도 Codex 는 재개하지 못했다고 쓰지만, 앱은 대기열에서 가져가 처리한다(rawdev 2026-12-09, 거짓 경고).
    // 넣기 전의 확인보다 넣은 뒤가 지금 상태에 가까우므로 같은 연결로 한 번 더 읽기로만 확인한다. 열려 있으면 경고 대신 한 줄을 적는다.
    // 이 확인이 실패하면 던지지 않고 경고를 그대로 둔다. 이미 넣었으므로 보냈는지의 판단은 바뀌지 않고 다시 보내지도 않는다
    const loaded = await inspectCodexConnection(o).then((r) => r.loaded, () => null);
    if (loaded === true) {
      log?.(noResume ? QUEUED_OLD_LINE : QUEUED_OPEN_LINE);
      return;
    }
    return 'Queued in Codex, but could not confirm that the conversation resumed. If you do not see the notification, open the same conversation yourself.';
  }
}
