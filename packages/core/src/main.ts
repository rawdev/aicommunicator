// 코어 프로그램. 사람의 컴퓨터에서 도는 프로그램 하나가 DB, 화면, MCP 를 함께 맡는다(011 2절).
// 소스로 켤 때 쓴다. 켜는 일은 start.ts 에 있고, 설치 패키지의 aic start 도 같은 함수를 부른다(035 9절).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openInBrowser } from './host/open-browser.ts';
import { folderPicker } from './host/pick-folder.ts';
import { newAiConnection } from './host/start-guide.ts';
import { startCore, type StartOptions } from './start.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4320' },
    data: { type: 'string', default: path.join(root, 'data') },
    // 저장 DB 의 DSN(032 2.3절 4번). 빼면 data 폴더의 aic.sqlite 다.
    db: { type: 'string' },
    // 연결 정의 파일과 인증 정보 파일(032 4.2절). 빼면 data 폴더의 connections.json 과 secrets.json 이다. 사람이 파일을 고친다.
    connections: { type: 'string' },
    secrets: { type: 'string' },
  },
});

// 특별한 플러그인은 없다. packages 의 plugin-* 가운데 빌드가 있는 것을 모두 올리고, 데이터 폴더의 plugins/ 에 설치한 것도 읽는다
// (034 5절, 036 7절 7번). packages/ 를 설치 패키지에 든 것으로 본다. 한 폴더 안에 같은 패키지 id 가 둘이면 켜지 않는다.
let core: Awaited<ReturnType<typeof startCore>>;
const options: StartOptions = {
  port: Number(values.port),
  data: values.data,
  pluginDirs: [path.join(root, 'packages'), path.join(values.data, 'plugins')],
  db: values.db,
  connections: values.connections,
  secrets: values.secrets,
  // 다시 켜도 "AI 에게 처음 할 말" 칸이 다시 열리지 않게 이 프로세스에서 하나만 쓴다(032 25.1절)
  aiConnection: newAiConnection(),
  // 플러그인을 설치해 다시 켜도 방금 닫은 사용 통계 안내가 다시 나오지 않게 이 프로세스에서 하나만 쓴다(registry.md 6절)
  usagePrompt: { closed: false },
  // AI 의 start_work 가 사람의 화면을 열고(032 35절), aic stop 처럼 요청으로 끌 수 있다. AIC_NO_BROWSER 가 있으면 화면을 열지 않는다. 폴더 고르는 창도
  // 같다(work-folder.md 12절 30번). 창을 띄울 도구가 없는 컴퓨터면 folderPicker 가 undefined 다
  ...(process.env.AIC_NO_BROWSER ? {} : { openScreen: (url: string) => openInBrowser(url), openFolder: (folder: string) => openInBrowser(folder), pickFolder: folderPicker() }),
  requestStop: () => stop(),
};
let restarting: Promise<void> | null = null;
/**
 * 호스트 화면에서 플러그인을 설치한 뒤 같은 프로세스에서 코어를 닫고 같은 포트로 다시 켠다(036 8절). 코어는 켤 때만 플러그인을 읽는다.
 * 다시 켜지 못하면 끝낸다.
 */
const restart = () => {
  restarting ??= (async () => {
    console.log('Restarting the core because the plugins changed');
    const port = core.server.port;
    await core.close();
    core = await startCore({ ...options, port, requestRestart: restart });
    console.log(`Restarted. Screen: ${core.url}/#key=${core.keys.human}`);
  })()
    .catch((e: Error) => {
      console.error(`Could not restart the core: ${e.message}`);
      process.exit(1);
    })
    .finally(() => {
      restarting = null;
    });
};
try {
  core = await startCore({ ...options, requestRestart: restart });
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

console.log(`Screen: ${core.url}/#key=${core.keys.human}`);
console.log(`MCP settings: ${core.mcpFile}`);

// 끌 때 저장소를 닫는다. 창을 닫을 때(SIGHUP, Windows 의 SIGBREAK)도 같다. 두 번 불려도 한 번만 닫는다
let stopping = false;
function stop(): void {
  if (stopping) return;
  stopping = true;
  Promise.resolve(restarting)
    .then(() => core.close())
    .then(
    () => process.exit(0),
    (e) => {
      console.error((e as Error).message);
      process.exit(1);
    },
  );
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('SIGHUP', stop);
if (process.platform === 'win32') process.on('SIGBREAK', stop);
