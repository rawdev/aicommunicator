// 주소를 이 컴퓨터의 기본 브라우저로 연다(032 35절). AI 의 start_work 가 사람의 화면을 열 때와 aic open 이 쓴다. 코어는 이 컴퓨터에서만
// 돌므로 연 브라우저는 사람의 것이다. 주소에는 사람의 접속 키가 붙어 있으므로 어디에도 적지 않는다.
import { spawn } from 'node:child_process';

/** 여는 명령을 띄웠으면 true 다. 명령을 찾지 못하면 onError 를 부른다(띄운 뒤에 알 수 있다). */
export function openInBrowser(url: string, onError: () => void = () => undefined): boolean {
  const opts = { detached: true, stdio: 'ignore' as const, windowsHide: true };
  try {
    const child =
      process.platform === 'win32'
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], { ...opts, windowsVerbatimArguments: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], opts);
    child.on('error', onError);
    child.unref();
    return true;
  } catch {
    onError();
    return false;
  }
}
