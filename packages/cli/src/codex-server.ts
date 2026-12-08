import { spawn, type ChildProcess } from 'node:child_process';
import { outsideCodex } from '../../core/src/data-folder.ts';
import { codexServerDownText, restartAicText } from '../../core/src/host/start-guide.ts';
import { inspectCodexConnection, resolveCodex, type CodexCommand } from './watch-codex.ts';

export interface CodexServerResult {
  status: 'ready' | 'unavailable' | 'failed';
  note: string;
}

/** aic start가 소유하는 공유 서버. 기존 서버는 재사용하며 종료하지 않는다. */
export function manageCodexServer(o: { log?: (line: string) => void; codex?: CodexCommand } = {}) {
  let owned: ChildProcess | undefined;
  let flight: Promise<CodexServerResult> | undefined;
  let closed = false;
  const report = (status: CodexServerResult['status'], note: string): CodexServerResult => {
    o.log?.(`Codex shared server: ${status}. ${note}`);
    return { status, note };
  };
  const connected = async (codex: CodexCommand) => {
    try {
      await inspectCodexConnection({ codex, signal: AbortSignal.timeout(1200) });
      return true;
    } catch { return false; }
  };
  const stopOwned = async () => {
    const child = owned;
    owned = undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.once('error', () => resolve());
        child.kill();
      });
    }
  };
  const start = async (): Promise<CodexServerResult> => {
    if (closed) return report('failed', 'AIC is stopping.');
    let codex: CodexCommand;
    try { codex = o.codex ?? resolveCodex(); }
    catch (e) { return report('failed', (e as Error).message); }
    // 찾지 못한 곳과 고치는 방법(AIC_CODEX_BIN 과 AIC 다시 켜기)을 함께 적는다. 이 글은 aic start 의 출력과 AI 가 받는 글(codexServerDownText)에 들어간다
    if (codex.hint) return report('unavailable', `Codex was not found. ${codex.hint} Then ${restartAicText()}. AIC and Claude watch remain available.`);
    if (await connected(codex)) return report('ready', 'Using the existing server. Live delivery is checked separately.');
    if (closed) return report('failed', 'AIC is stopping.');
    // 우리가 소유한 서버가 살아 있지만 응답하지 않으면 먼저 정리한다. 외부 서버의 PID나 파일은 건드리지 않는다.
    await stopOwned();
    let detail = '';
    try {
      // daemon start는 Windows job에서 자식의 분리를 거절할 수 있다. 서버를 AIC의 일반 자식으로 직접 유지한다.
      const child = spawn(codex.command, [...codex.args, 'app-server', '--listen', 'unix://'], {
        stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
      });
      owned = child;
      child.stderr?.on('data', (data) => { detail = (detail + String(data)).slice(-1500); });
      child.on('error', (e: NodeJS.ErrnoException) => { detail = `Could not run Codex (${e.code ?? 'error'}).`; });
      child.on('exit', () => {
        if (owned === child) {
          owned = undefined;
          if (!closed) o.log?.('Codex shared server stopped. Run aic start again to restore it.');
        }
      });
      const until = Date.now() + 8000;
      while (!closed && Date.now() < until) {
        if (await connected(codex)) return report('ready', 'Started by AIC. Live delivery is checked separately.');
        if (child.exitCode !== null || child.signalCode !== null || detail.startsWith('Could not run Codex')) break;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await stopOwned();
      return report('failed', `${detail.trim() || 'The server did not become reachable.'} AIC remains available; no notification was queued.`);
    } catch (e) {
      await stopOwned();
      return report('failed', `${(e as Error).message} AIC remains available; no notification was queued.`);
    }
  };
  return {
    ensure(): Promise<CodexServerResult> {
      flight ??= start().finally(() => { flight = undefined; });
      return flight;
    },
    async close() {
      closed = true;
      await flight;
      await stopOwned();
    },
  };
}

/**
 * 켜진 코어에 Codex 의 공유 서버를 확인하고 없으면 켜 달라고 한다(POST /api/codex-server, 사람 키). aic watch --check-codex 가 공유 서버에 닿지
 * 못했을 때 실패를 알리기 전에 한 번 부른다(rawdev 2026-12-08). 그 코어는 사람의 계정으로 돌고 이미 답하는 서버는 그대로 쓴다. aic start 가 같은
 * 요청을 사람 키로 보낸다. ready 가 아니면 line 이 무엇을 했고 다음에 무엇을 할지다. 던지지 않는다.
 */
export async function askCoreToEnsureCodexServer(o: {
  /** 켜진 코어의 주소. 없으면 이 데이터 폴더로 켠 코어가 없다. */
  url?: string | null;
  /** 그 데이터 폴더의 사람 키. */
  key?: string | null;
  platform?: NodeJS.Platform;
  /** 시험이 바꿔 넣는다. */
  fetch?: typeof fetch;
}): Promise<{ ready: boolean; line: string }> {
  const where = outsideCodex(o.platform);
  const restart = `Restart AIC (aic stop, then aic open ${where}), then run this check again.`;
  const noCore = { ready: false, line: `The Codex shared server did not answer, and no AIC core is running for this data folder to start it. Start AIC with aic open ${where}, then run this check again.` };
  if (!o.url || !o.key) return noCore;
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${o.url.replace(/\/+$/, '')}/api/codex-server`, { method: 'POST', headers: { authorization: `Bearer ${o.key}` }, signal: AbortSignal.timeout(15_000) });
  } catch {
    return noCore;
  }
  if (res.status === 404) return { ready: false, line: `The running AIC cannot start the Codex shared server on request (it is an older version, or it runs without the shared server). ${restart}` };
  const out = (await res.json().catch(() => null)) as { status?: string; note?: string; error?: string } | null;
  if (!res.ok || typeof out?.status !== 'string') return { ready: false, line: `AIC did not start the Codex shared server (${out?.error ?? `HTTP ${res.status}`}). ${restart}` };
  if (out.status !== 'ready') return { ready: false, line: codexServerDownText(out.note ?? '', o.platform) };
  return { ready: true, line: `AIC checked the Codex shared server: ${out.note ?? 'ready.'}` };
}
