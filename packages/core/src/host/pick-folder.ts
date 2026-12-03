// 이 컴퓨터의 폴더 고르는 창(work-folder.md 6절 2번, 12절 30번, rawdev 2026-12-03 "운영체제 창"). 코어는 사람의 컴퓨터에서 돌므로 그 운영체제의
// 창을 띄워 사람이 고른 폴더의 경로를 화면에 돌려준다. 명령은 execFile 로 정해진 인자만 주어 부르고, 셸을 거치지 않는다. 시작 폴더와 창 제목은
// 인자 하나나 환경 변수로 넘기며, 스크립트의 글(PowerShell, AppleScript)에 넣지 않는다. 스크립트의 글은 늘 같다.
import { execFile, type ExecFileException } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';

export interface PickFolderOptions {
  /** 창이 처음 보이는 폴더. 이 컴퓨터의 절대 경로이고, 빼면 운영체제가 정한다. */
  start?: string;
  /** 창의 제목. */
  title?: string;
}

/** 폴더를 고르는 창을 띄우고, 사람이 고른 폴더의 경로를 돌려준다. 취소했거나 시간이 다 되면 null 이다. */
export type PickFolder = (opts: PickFolderOptions) => Promise<string | null>;

/** 창을 띄우는 도구. Linux 는 zenity 나 kdialog 가 PATH 에 있을 때만 있다. */
export type PickTool = { kind: 'windows' } | { kind: 'mac' } | { kind: 'zenity'; file: string } | { kind: 'kdialog'; file: string };

/** execFile 에 그대로 넘기는 명령. args 의 한 칸이 프로그램이 받는 인자 하나다. env 는 이 프로세스의 환경 변수에 더한다. */
export interface PickCommand {
  kind: PickTool['kind'];
  file: string;
  args: string[];
  env: Record<string, string>;
}

/** 사람이 고르지 않고 두면 이만큼 기다린 뒤 창을 닫고 취소한 것으로 본다. */
export const PICK_TIMEOUT_MS = 10 * 60_000;

/**
 * Windows 의 창. Vista 부터의 폴더 고르는 창(IFileOpenDialog, FOS_PICKFOLDERS)을 PowerShell 5.1 에서 띄운다. 창 제목과 시작 폴더는 환경 변수
 * AIC_PICK_TITLE, AIC_PICK_START 로 읽는다. 맨 위에 두는(TopMost) 보이지 않는 창을 주인으로 두어 브라우저 뒤에 숨지 않게 한다. 고른 경로는
 * UTF-8 을 base64 로 적어 내보낸다. 이 컴퓨터의 코드 페이지와 상관없이 한글 폴더 이름이 그대로 오게 하려는 것이다.
 */
export const WINDOWS_PICK_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class AicFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  private class FileOpenDialog { }

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint count, IntPtr specs);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem item);
    void AddPlace(IShellItem item, int where);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr filter);
  }

  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItem {
    void BindToHandler(IntPtr bc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem item);

  private const uint FOS_NOCHANGEDIR = 0x8;
  private const uint FOS_PICKFOLDERS = 0x20;
  private const uint FOS_FORCEFILESYSTEM = 0x40;
  private const uint FOS_PATHMUSTEXIST = 0x800;
  private const uint SIGDN_FILESYSPATH = 0x80058000;
  private const int ERROR_CANCELLED = unchecked((int)0x800704C7);

  public static string Pick(string title, string start) {
    IFileDialog dialog = (IFileDialog)new FileOpenDialog();
    dialog.SetOptions(FOS_NOCHANGEDIR | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
    if (!String.IsNullOrEmpty(title)) dialog.SetTitle(title);
    if (!String.IsNullOrEmpty(start)) {
      try {
        IShellItem folder;
        SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out folder);
        dialog.SetFolder(folder);
      } catch (Exception) {
        // 시작 폴더를 열지 못하면 운영체제가 정한 곳에서 연다
      }
    }
    using (Form owner = new Form()) {
      owner.TopMost = true;
      owner.ShowInTaskbar = false;
      owner.FormBorderStyle = FormBorderStyle.None;
      owner.StartPosition = FormStartPosition.CenterScreen;
      owner.Size = new System.Drawing.Size(1, 1);
      owner.Opacity = 0;
      owner.Show();
      owner.Activate();
      int hr = dialog.Show(owner.Handle);
      if (hr == ERROR_CANCELLED) return null;
      Marshal.ThrowExceptionForHR(hr);
      IShellItem result;
      dialog.GetResult(out result);
      string picked;
      result.GetDisplayName(SIGDN_FILESYSPATH, out picked);
      return picked;
    }
  }
}
'@
$picked = [AicFolderPicker]::Pick($env:AIC_PICK_TITLE, $env:AIC_PICK_START)
if ($null -eq $picked) { [Console]::Out.Write('CANCEL') } else { [Console]::Out.Write('OK:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($picked))) }
`;

/**
 * macOS 의 창(choose folder). 창 제목과 시작 폴더는 run 처리기의 인자(argv 의 1번, 2번)로 받는다. 취소(-128)는 빈 글을 돌려준다. 고른 폴더는
 * POSIX 경로로 돌려준다.
 */
export const MAC_PICK_SCRIPT = [
  'on run argv',
  'set t to item 1 of argv',
  'set s to item 2 of argv',
  'try',
  'if s is "" then',
  'set f to choose folder with prompt t',
  'else',
  'set f to choose folder with prompt t default location (POSIX file s)',
  'end if',
  'on error number -128',
  'return ""',
  'end try',
  'return POSIX path of f',
  'end run',
];

/** 이 운영체제의 PowerShell 5.1. PATH 를 거치지 않아 작업 폴더나 PATH 에 놓인 다른 프로그램이 대신 불리지 않는다. */
function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  return path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** PATH 에서 실행할 수 있는 파일을 찾는다(Linux 의 zenity, kdialog). */
function onPath(command: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    const file = path.posix.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // 없다
    }
  }
  return null;
}

/**
 * 이 컴퓨터에서 창을 띄울 도구. Windows 와 macOS 는 늘 있다. 그 밖(Linux)은 화면(DISPLAY 나 WAYLAND_DISPLAY)이 있고 zenity 나 kdialog 가 PATH 에
 * 있을 때만이고, 없으면 null 이다.
 */
export function pickTool(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): PickTool | null {
  if (platform === 'win32') return { kind: 'windows' };
  if (platform === 'darwin') return { kind: 'mac' };
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  const zenity = onPath('zenity', env);
  if (zenity) return { kind: 'zenity', file: zenity };
  const kdialog = onPath('kdialog', env);
  return kdialog ? { kind: 'kdialog', file: kdialog } : null;
}

/**
 * 창을 띄우는 명령. 시작 폴더와 제목은 args 의 한 칸이나 env 의 값으로만 들어가고, 스크립트의 글과 셸 문장에는 들지 않는다. 시작 폴더는 절대 경로일
 * 때만 쓴다(옵션으로 읽히지 않게 하려는 것이다).
 */
export function pickCommand(tool: PickTool, opts: PickFolderOptions, env: NodeJS.ProcessEnv = process.env): PickCommand {
  const title = opts.title ?? '';
  const start = opts.start && path.isAbsolute(opts.start) ? opts.start : '';
  switch (tool.kind) {
    case 'windows':
      return {
        kind: 'windows',
        file: windowsPowerShell(env),
        args: ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(WINDOWS_PICK_SCRIPT, 'utf16le').toString('base64')],
        env: { AIC_PICK_TITLE: title, AIC_PICK_START: start },
      };
    case 'mac':
      return { kind: 'mac', file: '/usr/bin/osascript', args: [...MAC_PICK_SCRIPT.flatMap((line) => ['-e', line]), title, start], env: {} };
    case 'zenity':
      return { kind: 'zenity', file: tool.file, args: ['--file-selection', '--directory', '--title', title, ...(start ? ['--filename', `${start.replace(/\/+$/, '')}/`] : [])], env: {} };
    case 'kdialog':
      return { kind: 'kdialog', file: tool.file, args: ['--title', title, '--getexistingdirectory', start || (env.HOME ?? '/')], env: {} };
  }
}

/**
 * 명령의 끝을 읽는다. 고른 경로, 취소면 null 이다. 명령이 실패했으면 던진다. code 는 끝난 코드(없으면 0)다. zenity 와 kdialog 는 취소가 끝난
 * 코드 1 이고, osascript 는 스크립트가 취소를 빈 글로 바꾼다.
 */
export function readPicked(kind: PickTool['kind'], code: number, stdout: string, stderr = ''): string | null {
  if (kind === 'windows') {
    const out = stdout.trim();
    if (code === 0 && out === 'CANCEL') return null;
    const m = /^OK:([A-Za-z0-9+/]*={0,2})$/.exec(out);
    if (code === 0 && m) return Buffer.from(m[1], 'base64').toString('utf8') || null;
    throw new Error(`The folder picker failed: ${stderr.trim() || out || `exit code ${code}`}`);
  }
  if (kind === 'mac' && code !== 0 && /-128\b/.test(stderr)) return null;
  if ((kind === 'zenity' || kind === 'kdialog') && code === 1) return null;
  if (code !== 0) throw new Error(`The folder picker failed: ${stderr.trim() || `exit code ${code}`}`);
  // 폴더 이름이 빈칸으로 끝날 수 있으므로 끝의 줄바꿈 하나만 뗀다. osascript 의 폴더 경로는 / 로 끝난다
  const picked = stdout.replace(/\r?\n$/, '');
  if (!picked) return null;
  return kind === 'mac' && picked.length > 1 ? picked.replace(/\/+$/, '') : picked;
}

/** execFile 과 같은 모양. 시험이 바꿔 넣는다. */
export type RunFile = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number; maxBuffer: number; encoding: 'utf8' },
  done: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => unknown;

/** 이 프로세스에 지금 열린 창이 있는가. 코어를 다시 켜도(036 8절) 같은 프로세스면 둘을 띄우지 않는다. */
let picking = false;

/**
 * 이 컴퓨터에서 폴더 고르는 창을 띄우는 방법. 창을 띄울 도구가 없으면 undefined 다(화면에 [찾아보기] 가 없다). 한 번에 창 하나만 띄우고, 열려 있는
 * 동안의 다른 요청은 picker_busy 로 거절한다. timeoutMs(기본 10분)가 지나면 창을 닫고 취소한 것으로 본다.
 */
export function folderPicker(o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; timeoutMs?: number; run?: RunFile } = {}): PickFolder | undefined {
  const env = o.env ?? process.env;
  const tool = pickTool(o.platform ?? process.platform, env);
  if (!tool) return undefined;
  const run: RunFile = o.run ?? (execFile as unknown as RunFile);
  const timeout = o.timeoutMs ?? PICK_TIMEOUT_MS;
  return (opts) => {
    if (picking) return Promise.reject(new AicError('INVALID_STATE', 'A folder picker is already open on this computer. Choose a folder there or close it first', 'picker_busy'));
    const cmd = pickCommand(tool, opts, env);
    picking = true;
    return new Promise<string | null>((resolve, reject) => {
      const done = (error: ExecFileException | null, stdout: string, stderr: string) => {
        picking = false;
        // 시간이 다 되어 닫은 창은 취소와 같다
        if (error?.killed) return resolve(null);
        if (error && typeof error.code !== 'number') return reject(new Error(`Could not show the folder picker: ${error.message}`));
        try {
          resolve(readPicked(cmd.kind, typeof error?.code === 'number' ? error.code : 0, stdout ?? '', stderr ?? ''));
        } catch (e) {
          reject(e);
        }
      };
      try {
        run(cmd.file, cmd.args, { env: { ...env, ...cmd.env }, windowsHide: true, timeout, maxBuffer: 1024 * 1024, encoding: 'utf8' }, done);
      } catch (e) {
        // 프로그램을 띄우지도 못했다(인자나 환경 변수가 틀림)
        done(Object.assign(new Error((e as Error).message), { code: 'EINVAL' }) as ExecFileException, '', '');
      }
    });
  };
}
