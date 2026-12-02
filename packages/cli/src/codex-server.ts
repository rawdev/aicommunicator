import { spawn, type ChildProcess } from 'node:child_process';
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
    if (codex.hint) return report('unavailable', 'Codex was not found. AIC and Claude watch remain available.');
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
