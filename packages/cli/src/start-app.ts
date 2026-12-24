// aic app(start-app.md). 바탕 화면의 AIC 아이콘이 부르는 명령이다. 코어를 켜고 관리 창을 연다. 새 프로그램을 담지 않고, 아이콘은 설치된 aic 를 부르기만
// 한다. 아이콘을 만들고 지우는 일은 이 파일이 만든 것에만 닿는다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInBrowser } from '../../core/src/host/open-browser.ts';
import { stopPngRenderer, svgToPng } from '../../core/src/render/png.ts';
import { underAppData } from '../../core/src/store/folders.ts';
import { DEFAULT_PORT, defaultDataDir, isNpxCache, type Layout } from './paths.ts';
import { ensureRunning, readKeys } from './run.ts';
import { which } from './setup.ts';

/** 우리가 만든 아이콘이라는 표시. 바로 가기의 설명, 앱의 묶음 이름, .desktop 의 칸에 적는다. */
export const ICON_MARK = 'net.aiakiv.aic.start-app';

/** 화면의 favicon(host-ui/src/index.html)과 같은 그림. */
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="1" y="10.5" width="62" height="43" rx="9" fill="#0f172a"/><path d="M 7 43.75 L 13.2 20.25 L 18.8 20.25 L 25 43.75 L 19.6 43.75 L 18.45 39 L 13.55 39 L 12.4 43.75 Z M 16 29.6 L 14.8 34.4 L 17.2 34.4 Z" fill="#f8fafc"/><rect x="28.5" y="20.25" width="5.5" height="23.5" rx="0.8" fill="#f8fafc"/><path d="M 55.02 25.31 C 51.42 22.07 45.89 22.26 42.53 25.75 C 39.16 29.24 39.16 34.76 42.53 38.25 C 45.89 41.74 51.42 41.93 55.02 38.69" fill="none" stroke="#3b82f6" stroke-width="5.5"/></svg>`;

const png = async (side: number) => Buffer.from((await svgToPng(LOGO, { side })).bytes);

/** PNG 를 그대로 담은 .ico. Windows Vista 부터 읽는다. */
export function icoOf(images: Array<{ side: number; png: Buffer }>): Buffer {
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(({ side, png: data }, i) => {
    const e = 6 + i * 16;
    // 256 은 0 으로 적는다
    head.writeUInt8(side % 256, e);
    head.writeUInt8(side % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(at, e + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

/** PNG 를 그대로 담은 .icns(ic07 은 128, ic08 은 256, ic09 는 512). */
export function icnsOf(images: Array<{ type: string; png: Buffer }>): Buffer {
  const parts = images.map(({ type, png: data }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'latin1');
    h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/** 아이콘이 부를 명령. 기본값과 다른 포트와 데이터 폴더만 붙인다. 아이콘에는 이 셸의 환경 변수가 없으므로 그것 없이 정해지는 기본 폴더와 견준다. 접속 구분자는 적지 않는다. */
export function appCommand(l: Layout, port: number, data: string, node = process.execPath): string[] {
  const args = [node, ...l.nodeArgs, 'app'];
  if (port !== DEFAULT_PORT) args.push('--port', String(port));
  if (path.resolve(data) !== path.resolve(defaultDataDir(process.platform, { ...process.env, AIC_HOME: undefined, XDG_DATA_HOME: undefined }))) args.push('--data', path.resolve(data));
  return args;
}

/** Windows 명령줄의 인자 하나. 끝의 역슬래시가 닫는 따옴표를 삼키지 않게 두 번 적는다. */
const winArg = (s: string) => (/^[\w.:\\/=-]+$/.test(s) ? s : `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`);
const shArg = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** .desktop 의 Exec 인자. 따옴표 안에서 뜻이 있는 글자와 % 를 푼다. 값의 역슬래시는 파일을 읽을 때 한 번 더 풀리므로 두 번 적는다. */
const desktopArg = (s: string) => `"${s.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Finder 에서 켠 앱의 PATH 에는 Homebrew, npm, ~/.local/bin 이 없어 claude 와 codex 를 찾지 못한다. 아이콘을 만든 셸의 PATH 를 적는다. */
export function macFiles(command: string[], PATH = process.env.PATH ?? ''): { plist: string; script: string } {
  const keys = { CFBundleName: 'AIC', CFBundleDisplayName: 'AIC', CFBundleIdentifier: ICON_MARK, CFBundleExecutable: 'AIC', CFBundleIconFile: 'AIC', CFBundlePackageType: 'APPL', CFBundleVersion: '1' };
  return {
    plist: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${Object.entries(keys)
      .map(([k, v]) => `  <key>${k}</key>\n  <string>${xml(v)}</string>\n`)
      .join('')}</dict>\n</plist>\n`,
    script: `#!/bin/sh\nexport PATH=${shArg(PATH)}:"$PATH"\nexec ${command.map(shArg).join(' ')}\n`,
  };
}

export function linuxEntry(command: string[], icon: string): string {
  return `[Desktop Entry]\nType=Application\nName=AIC\nComment=Turn AIC on, restart it or turn it off\nExec=${command.map(desktopArg).join(' ')}\nIcon=${icon.replace(/\\/g, '\\\\')}\nTerminal=false\nCategories=Utility;\nX-AIC-Mark=${ICON_MARK}\n`;
}

export interface IconOptions {
  layout: Layout;
  port: number;
  data: string;
  platform?: NodeJS.Platform;
  home?: string;
  /** 아이콘을 둘 폴더. 시험과 AIC_APP_DIR 이 준다. 빼면 운영체제의 자리다. */
  dir?: string;
  /** 명령 창이 보이지 않게 켤 수 있는가를 볼 때 쓴다. 시험이 바꿔 넣는다. */
  headless?: () => string | null;
  /** 이 폴더에 쓴 파일이 앱 전용 사본으로 갈 수 있는가. 시험은 AppData 아래의 임시 폴더를 쓰므로 바꿔 넣는다. */
  mayBeCopy?: (dir: string) => boolean;
}

/** 바로 가기는 Windows 에 든 PowerShell 로 만들고 읽는다. 값은 환경 변수로 넘겨 따옴표를 풀 일이 없게 한다. */
function powershell(script: string, env: Record<string, string>): string {
  const exe = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);${script}`], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error(`PowerShell could not work with the AIC icon: ${(r.stderr || r.error?.message || `exit code ${r.status}`).trim()}`);
  return r.stdout.trim();
}

/** $env:AIC_LNK 의 바로 가기. WScript.Shell 은 시스템 코드 페이지에 없는 글자를 ? 로 바꾸므로 쓰지 않는다. */
const SHORTCUT = '$s=(New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($env:AIC_LNK)).ParseName([IO.Path]::GetFileName($env:AIC_LNK)).GetLink;';

interface Shortcut {
  target: string;
  args: string[];
  cwd: string;
  icon: string;
}

/** 바로 가기 하나를 만들거나 고친다. */
function writeShortcut(file: string, s: Shortcut): void {
  const fresh = !fs.existsSync(file);
  // 빈 파일이 있어야 바로 가기로 열어 채울 수 있다
  if (fresh) fs.writeFileSync(file, '');
  try {
    // 7 은 최소화한 창이다. conhost 를 쓰지 못할 때 명령 창이 앞에 나오지 않는다
    powershell(
      `${SHORTCUT}$s.Path=$env:AIC_TARGET;$s.Arguments=$env:AIC_ARGS;$s.WorkingDirectory=$env:AIC_CWD;$s.SetIconLocation($env:AIC_ICON,0);$s.Description=$env:AIC_MARK;$s.ShowCommand=7;$s.Save()`,
      { AIC_LNK: file, AIC_TARGET: s.target, AIC_ARGS: s.args.map(winArg).join(' '), AIC_CWD: s.cwd, AIC_ICON: s.icon, AIC_MARK: `AIC (${ICON_MARK})` },
    );
  } catch (e) {
    if (fresh) fs.rmSync(file, { force: true });
    throw e;
  }
}

/** 바로 가기의 대상 이름을 같은 길이의 이름으로 바꾸고, 다른 바로 가기를 가리켜도 된다는 표시(MS-SHLLINK 의 AllowLinkToLink)를 켠다. 옛 이름이 남으면 null 이다. */
export function linkToLink(lnk: Buffer, from: string, to: string): Buffer | null {
  let s = lnk.toString('latin1');
  for (const e of ['latin1', 'utf16le'] as const) {
    s = s.replaceAll(Buffer.from(from, e).toString('latin1'), Buffer.from(to, e).toString('latin1'));
    if (s.toLowerCase().includes(Buffer.from(from.toLowerCase(), e).toString('latin1'))) return null;
  }
  const out = Buffer.from(s, 'latin1');
  if (from.length !== to.length || out.equals(lnk)) return null;
  out.writeUInt32LE((out.readUInt32LE(20) | 0x800000) >>> 0, 20);
  return out;
}

/**
 * 바로 가기 inner 를 가리키는 바로 가기의 내용. 셸은 대상이 바로 가기이면 그 내용을 베껴 저장하므로, 확장자만 다른 빈 파일을 가리켜 만든 뒤 이름을
 * 바꾼다. 되지 않으면 null 이다.
 */
function shortcutTo(inner: string, s: Pick<Shortcut, 'cwd' | 'icon'>): Buffer | null {
  const stand = inner.replace(/k$/, 'q');
  const draft = `${inner}.draft.lnk`;
  try {
    fs.writeFileSync(stand, '');
    writeShortcut(draft, { ...s, target: stand, args: [] });
    return linkToLink(fs.readFileSync(draft), path.basename(stand), path.basename(inner));
  } finally {
    for (const f of [stand, draft]) fs.rmSync(f, { force: true });
  }
}

/** 바탕 화면의 아이콘이 가리키는 바로 가기. 데이터 폴더에 둔다. */
const innerShortcut = (o: IconOptions) => path.join(path.resolve(o.data), 'AIC.lnk');

/** 바탕 화면. OneDrive 로 옮긴 바탕 화면도 시스템이 안다. */
const windowsDesktop = () => powershell("[Environment]::GetFolderPath('Desktop')", {});

function iconPath(o: IconOptions): string {
  const platform = o.platform ?? process.platform;
  const home = o.home ?? os.homedir();
  if (platform === 'win32') {
    const dir = o.dir ?? windowsDesktop();
    if (!dir) throw new Error('Could not find the desktop folder of this account.');
    return path.join(dir, 'AIC.lnk');
  }
  if (platform === 'darwin') return path.join(o.dir ?? path.join(home, 'Applications'), 'AIC.app');
  return path.join(o.dir ?? path.join(home, '.local', 'share', 'applications'), 'aic.desktop');
}

/** 그 아이콘을 우리가 만들었는가. 없으면 null 이다. */
function ours(file: string, platform: NodeJS.Platform): boolean | null {
  if (!fs.existsSync(file)) return null;
  if (platform === 'win32') return powershell(`${SHORTCUT}$s.Description`, { AIC_LNK: file }).includes(ICON_MARK);
  try {
    return fs.readFileSync(platform === 'darwin' ? path.join(file, 'Contents', 'Info.plist') : file, 'utf8').includes(ICON_MARK);
  } catch {
    return false;
  }
}

/** 명령 창 없이 켜는 conhost. 켜지지 않아도 0 으로 끝나므로 Node 가 파일을 쓰는지로 본다. 되지 않으면 null 이다. */
export function headlessConsole(): string | null {
  const conhost = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe');
  if (!fs.existsSync(conhost)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-app-'));
  try {
    const file = path.join(dir, 'ok');
    spawnSync(conhost, ['--headless', process.execPath, '-e', "require('fs').writeFileSync(process.argv[1],'ok')", file], { timeout: 10_000, windowsHide: true, stdio: 'ignore' });
    for (let i = 0; i < 20 && !fs.existsSync(file); i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    return fs.existsSync(file) ? conhost : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 아이콘을 만든다. 이미 있으면 새로 고친다. 만든 곳을 준다. */
export async function installIcon(o: IconOptions): Promise<string> {
  if (isNpxCache(o.layout)) throw new Error('aic run through npx lives in a temporary npm folder, so an icon would stop working later. Install it with npm i -g aicommunicator, then run aic app install.');
  const platform = o.platform ?? process.platform;
  const file = iconPath(o);
  const mine = ours(file, platform);
  if (mine === false) throw new Error(`${file} already exists and was not made by AIC, so it was not changed. Rename it and run aic app install again.`);
  const command = appCommand(o.layout, o.port, o.data);
  try {
    if (platform === 'win32') {
      // 그림은 데이터 폴더에 둔다. 바로 가기는 그림을 담지 못하고 그림 파일의 위치만 안다
      const icon = path.join(o.data, 'aic.ico');
      fs.mkdirSync(o.data, { recursive: true });
      fs.writeFileSync(icon, icoOf(await Promise.all([256, 48, 32, 16].map(async (side) => ({ side, png: await png(side) })))));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const conhost = (o.headless ?? headlessConsole)();
      const [target, ...args] = conhost ? [conhost, '--headless', ...command] : command;
      const look = { cwd: o.home ?? os.homedir(), icon };
      const inner = innerShortcut(o);
      // Windows 는 바탕 화면의 바로 가기가 가리키는 프로그램에 그 그림을 쓴다. conhost 를 바로 가리키면 작업 관리자가 다른 프로그램의 conhost 에도 AIC
      // 그림을 보인다. 그래서 데이터 폴더의 바로 가기를 거친다. 그 폴더가 앱 전용 사본일 수 있으면 바탕 화면에서 찾지 못하므로 바로 가리킨다
      let outer: Buffer | null = null;
      if (!(o.mayBeCopy ?? underAppData)(o.data)) {
        writeShortcut(inner, { ...look, target, args });
        outer = shortcutTo(inner, look);
      }
      if (outer) fs.writeFileSync(file, outer);
      else {
        writeShortcut(file, { ...look, target, args });
        fs.rmSync(inner, { force: true });
      }
    } else if (platform === 'darwin') {
      const { plist, script } = macFiles(command);
      const icon = icnsOf(await Promise.all(([['ic07', 128], ['ic08', 256], ['ic09', 512]] as const).map(async ([type, side]) => ({ type, png: await png(side) }))));
      for (const d of ['MacOS', 'Resources']) fs.mkdirSync(path.join(file, 'Contents', d), { recursive: true });
      fs.writeFileSync(path.join(file, 'Contents', 'Info.plist'), plist);
      fs.writeFileSync(path.join(file, 'Contents', 'Resources', 'AIC.icns'), icon);
      fs.writeFileSync(path.join(file, 'Contents', 'MacOS', 'AIC'), script, { mode: 0o755 });
    } else {
      const icon = path.join(o.data, 'aic.png');
      fs.mkdirSync(o.data, { recursive: true });
      fs.writeFileSync(icon, await png(256));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, linuxEntry(command, icon), { mode: 0o755 });
    }
  } finally {
    stopPngRenderer();
  }
  return file;
}

/** 우리가 만든 아이콘만 지운다. 없으면 null 이다. */
export function removeIcon(o: IconOptions): string | null {
  const platform = o.platform ?? process.platform;
  const file = iconPath(o);
  const mine = ours(file, platform);
  if (mine === false) throw new Error(`${file} was not made by AIC, so it was not removed.`);
  if (mine === null) return null;
  fs.rmSync(file, { recursive: true, force: true });
  if (platform === 'win32') fs.rmSync(innerShortcut(o), { force: true });
  if (platform !== 'darwin') fs.rmSync(path.join(o.data, platform === 'win32' ? 'aic.ico' : 'aic.png'), { force: true });
  return file;
}

/**
 * 주소 줄 없는 창을 열 수 있는 브라우저. 없으면 null 이고 기본 브라우저를 쓴다. macOS 는 늘 null 이다. 이 창은 접속 구분자가 든 주소를 브라우저의
 * 명령줄로 받는데, 그러면 함께 쓰는 Mac 의 다른 계정이 브라우저를 끌 때까지 ps 로 읽을 수 있다. open 명령은 주소를 명령줄에 남기지 않는다.
 */
export function appBrowser(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (f: string) => boolean = fs.existsSync, find: (c: string) => string | null = which): string | null {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r);
    const files = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe'].flatMap((f) => roots.map((r) => path.win32.join(r, f)));
    return files.find(exists) ?? null;
  }
  if (platform === 'darwin') return null;
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium', 'chromium-browser'].map(find).find(Boolean) ?? null;
}

function openWindow(url: string, failed: () => void): void {
  const browser = appBrowser();
  if (!browser) return void openInBrowser(url, failed);
  const child = spawn(browser, [`--app=${url}`, '--window-size=420,360'], { detached: true, stdio: 'ignore' });
  child.on('error', () => openInBrowser(url, failed));
  child.unref();
}

/** 코어를 켜고 관리 창을 연다. AIC_NO_BROWSER 면 열지 않고 false 다. 접속 구분자가 든 주소는 출력하지 않는다. */
export async function openManager(l: Layout, port: number, data: string): Promise<boolean> {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error(`AIC needs Node.js 22.13 or later. This computer runs ${process.versions.node}.`);
  const info = await ensureRunning(l, data, port);
  const keys = readKeys(data);
  if (!keys) throw new Error(`keys.json with the connection IDs is missing: ${data}`);
  // npm 으로 새로 받은 뒤에도 전에 켠 코어가 돌고 있을 수 있다. 그 코어에는 이 화면이 없다
  const page = await fetch(`${info.url}/start.html`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (page?.status === 404) throw new Error(`AIC ${info.version} is still running, and that version has no manager window. Run aic stop in a terminal, then double-click the AIC icon again. The new version starts then.`);
  if (process.env.AIC_NO_BROWSER) return false;
  await new Promise<void>((resolve, reject) => {
    openWindow(`${info.url}/start.html#key=${keys.human}`, () => reject(new Error('Could not open a browser.')));
    // 브라우저를 켜지 못한 것은 바로 알 수 있다
    setTimeout(resolve, 500);
  });
  return true;
}

/** 오류 글에서 접속 구분자를 뺀다. 코어의 기록 끝에 화면 주소가 있을 수 있다. */
export function withoutKeys(text: string, data: string): string {
  const keys = readKeys(data);
  let out = text.replace(/#key=[^\s"'<>]+/g, '#key=...');
  for (const k of [keys?.human, keys?.ai]) if (k) out = out.split(k).join('...');
  return out;
}

/** 아이콘으로 켜면 명령 창이 없어 오류가 보이지 않는다. 오류를 적은 작은 화면을 만들어 연다. 만든 파일을 준다. */
export function showStartError(message: string, data: string, korean = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('ko')): string {
  const t = korean
    ? { title: 'AIC 를 켜지 못했습니다', what: '아래 글을 AI 대화창에 붙여 넣고 고쳐 달라고 하면 됩니다. 고친 뒤 AIC 아이콘을 다시 두 번 누르세요.' }
    : { title: 'AIC could not start', what: 'Paste the text below into an AI chat and ask it to fix this. Then double-click the AIC icon again.' };
  const html = `<!doctype html>\n<html lang="${korean ? 'ko' : 'en'}">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${t.title}</title>\n<style>:root{color-scheme:light dark}body{max-width:640px;margin:40px auto;padding:0 20px;font:15px/1.6 system-ui,"Malgun Gothic",sans-serif}pre{padding:12px;border:1px solid #8886;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}</style>\n<h1>${t.title}</h1>\n<p>${t.what}</p>\n<pre>${xml(withoutKeys(message, data))}</pre>\n</html>\n`;
  const write = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'start-app-error.html');
    fs.writeFileSync(file, html);
    return file;
  };
  let file: string;
  try {
    file = write(data);
  } catch {
    // 데이터 폴더에 쓰지 못하는 것이 그 오류일 수 있다
    file = write(path.join(os.tmpdir(), 'aic-start-app'));
  }
  if (!process.env.AIC_NO_BROWSER) openInBrowser(file);
  return file;
}
