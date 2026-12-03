// 사용 통계 켜기와 묶음 받기에 붙이는 X-AIC-Client 머리글(rawdev 2026-12-03). 사용 통계는 처음에 꺼져 있고 사람만 화면에서 켠다. 켜 둔
// 동안에만 플러그인 묶음을 받을 때 aicommunicator 의 버전, 운영체제, AI 앱 이름, 받는 까닭을 머리글 하나로 보낸다. 키, 사용자 이름, 작업 id,
// 경로, 컴퓨터 이름은 보내지 않는다. 환경 변수 AIC_NO_STATS 는 파일과 상관없이 끈다.
import fs from 'node:fs';
import path from 'node:path';

/** 데이터 폴더의 usage-stats.json. `{ "on": true }` 일 때만 켜진 것이다. 화면의 사용 통계 버튼이 쓴다. */
export const usageStatsFile = (data: string) => path.join(data, 'usage-stats.json');

/** 환경 변수 AIC_NO_STATS 가 비지 않았고 0 이 아니면 사용 통계를 끈다(AIC_NO_UPDATE_CHECK 와 같은 모양). */
export function usageStatsForcedOff(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.AIC_NO_STATS;
  return v !== undefined && v !== '' && v !== '0';
}

/** 사용 통계가 켜져 있는가. 파일이 없거나 읽지 못하거나 on 이 true 가 아니면 꺼진 것이다. AIC_NO_STATS 가 있으면 늘 꺼진 것이다. */
export function usageStatsOn(data: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (usageStatsForcedOff(env)) return false;
  try {
    return (JSON.parse(fs.readFileSync(usageStatsFile(data), 'utf8')) as { on?: unknown } | null)?.on === true;
  } catch {
    return false;
  }
}

/** 묶음을 받는 까닭. install 은 aic plugin install, update 는 aic plugin update, state 는 상태 맞추기, screen 은 화면의 플러그인 창이다. */
export type DownloadVia = 'install' | 'update' | 'state' | 'screen';

/** 머리글에 넣을 것. 모두 빠질 수 있다. */
export interface DownloadStats {
  /** 받는 aicommunicator 의 버전. */
  aic?: string | null;
  /** AI 앱 이름. aiClientName 으로 거른 뒤에 넣는다. */
  ai?: string | null;
  via?: DownloadVia;
}

const AI_NAME = /^[a-z0-9][a-z0-9.-]{0,39}$/;
const AIC_VERSION = /^[0-9A-Za-z.+-]{1,40}$/;
const OS_NAME = /^[a-z0-9]{1,20}$/;

/** AI 앱 이름을 작은 글자로 바꾸고 모양([a-z0-9][a-z0-9.-]{0,39})이 맞지 않으면 버린다. MCP initialize 의 clientInfo.name 같은 앱이 스스로 알리는 값이다. */
export function aiClientName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const lower = name.trim().toLowerCase();
  return AI_NAME.test(lower) ? lower : undefined;
}

/**
 * aic 명령을 부른 AI 앱. AI 앱이 스스로 두는 환경 변수만 본다. Claude Code 는 CLAUDECODE=1 을 둔다. 다른 앱은 두는 변수를 확인하지 못해
 * 넣지 않았다.
 */
export function cliAiName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDECODE === '1') return 'claude-code';
  return undefined;
}

/** 머리글 값 `aic=1.2.0; os=win32; ai=claude-code; via=install`. 모양이 틀린 칸은 뺀다. */
export function clientHeaderValue(s: DownloadStats, platform: string = process.platform): string {
  const parts: string[] = [];
  if (s.aic && AIC_VERSION.test(s.aic)) parts.push(`aic=${s.aic}`);
  if (OS_NAME.test(platform)) parts.push(`os=${platform}`);
  const ai = aiClientName(s.ai);
  if (ai) parts.push(`ai=${ai}`);
  if (s.via) parts.push(`via=${s.via}`);
  return parts.join('; ');
}

/** 묶음 받기에 붙일 X-AIC-Client 값. 사용 통계가 꺼져 있으면(usageStatsOn) null 이고 머리글을 보내지 않는다. */
export function downloadClientHeader(data: string, s: DownloadStats, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | null {
  if (!usageStatsOn(data, env)) return null;
  const v = clientHeaderValue(s, platform);
  return v || null;
}
