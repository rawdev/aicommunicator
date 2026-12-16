// 플러그인 논리를 격리된 실행기에서 부른다(017 4.7절). 코어의 다른 모듈은 플러그인을 이 모듈로만 부른다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getQuickJS, shouldInterruptAfterDeadline, type QuickJSWASMModule } from 'quickjs-emscripten';
import type { PluginLogic } from '@aic/plugin-sdk';
import { checkManifest, type Manifest, type OsName, type PluginRequires } from '../../../manifest/src/index.ts';

export const RUNNER_VERSION = 'quickjs-emscripten@0.32.0';

// manifest 의 모양과 검사는 코어, aic 명령, 등록 사이트가 함께 쓰는 packages/manifest(npm 패키지 aicommunicator-plugin-check)에 있다(036 7절 5번). 저장소 안에서는 소스를 바로 가져온다.
export { checkManifest, type ExternalTool, type Manifest, type OsName, type PluginExample, type PluginRequires, type PluginSample } from '../../../manifest/src/index.ts';

/**
 * 실행 환경. 없는 칸은 운영체제를 가리지 않고 바깥 도구가 없다고 본다(034 2.1절). requires.aic(가장 낮은 AIC 버전)는 적었을 때만 싣는다.
 * list_plugins 와 호스트 화면의 플러그인 창이 그대로 보인다.
 */
export function pluginRequires(manifest: Manifest): PluginRequires {
  const r = manifest.requires;
  return { os: r?.os ?? 'any', external: r?.external ?? [], ...(r?.aic !== undefined ? { aic: r.aic } : {}) };
}

/** 지금 운영체제의 이름. 세 가지 밖이면 null 이다. */
export function currentOs(platform: string = process.platform): OsName | null {
  return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : null;
}

/** 이 컴퓨터의 운영체제에서 도는가. 코어는 이 값으로 막지 않고 목록에 알리기만 한다(034 2.1절). */
export function runsOnThisOs(requires: PluginRequires, platform: string = process.platform): boolean {
  if (requires.os === 'any') return true;
  const os = currentOs(platform);
  return os !== null && requires.os.includes(os);
}

export interface LoadedPlugin {
  manifest: Manifest;
  code: string;
  digest: string;
  dir?: string;
  /** 어디서 왔나(036 7절 6번). bundled 는 설치 패키지(소스로 켤 때는 저장소의 packages/)에 든 것, installed 는 데이터 폴더의 plugins/ 에 사람이 설치한 것. */
  origin?: 'bundled' | 'installed';
  /** 색인에 함께 남기는 추출기 버전. */
  extractorVersion: string;
}

export interface Limits {
  timeoutMs: number;
  memoryBytes: number;
  maxResultBytes: number;
}

/**
 * 한도의 근거는 docs/ko/design/plugin-system.md 의 "이 숫자들의 근거"에 있다(rawdev 2026-12-15 메모리를 64MB 에서 128MB 로, 2026-12-16 메모리를
 * 256MB 로, 시간을 2초에서 10초로 올림). 이 WASM 빌드의 QuickJS 는 할당 크기를 몰라 memoryBytes 는 실제 바이트가 아니라 덩어리 하나의 크기와
 * 할당 수(memoryBytes / 8 개쯤)만 막는다. 모든 호출이 WASM 메모리 하나(최대 2GB, 줄지 않는다)를 함께 쓰고, 2GB 이상의 memoryBytes 는 32비트에서
 * 넘친다. 호출은 코어의 주 스레드에서 돌아 10초 동안 다른 요청을 막을 수 있다. 화면은 그동안 다른 작업을 기다리는 표시를 보인다(onCall).
 * 요청 하나의 조작 처리 전체(engine.ts 의 REQUEST_BUDGET_MS)는 30초라, 10초 호출 하나가 그것을 다 쓰지 않는다(2026-12-16).
 */
export const DEFAULT_LIMITS: Limits = { timeoutMs: 10_000, memoryBytes: 256 * 1024 * 1024, maxResultBytes: 8 * 1024 * 1024 };

export class PluginCallError extends Error {
  constructor(
    readonly code: 'RESOURCE_LIMIT' | 'PLUGIN_FAILURE',
    message: string,
  ) {
    super(message);
  }
}

// 네트워크와 파일은 처음부터 없다. 시각과 난수는 내장돼 있어 호출 전에 없앤다(011 2.1절).
const PRELUDE = `
delete globalThis.Date;
Object.defineProperty(Math, 'random', { value() { throw new Error('random is not available'); } });
`;

export function makePlugin(manifest: Manifest, code: string, dir?: string): LoadedPlugin {
  const digest = createHash('sha256').update(code).digest('hex');
  return {
    manifest,
    code,
    digest,
    dir,
    extractorVersion: `${manifest.id}@${manifest.version}#${digest.slice(0, 12)}/${RUNNER_VERSION}`,
  };
}

/** 플러그인 호출의 시작과 끝을 듣는 쪽. 호출 하나(call)나 묶음 하나(callEach)마다 start 와 end 를 한 번씩 받는다. */
export type PluginCallObserver = (phase: 'start' | 'end', plugin: LoadedPlugin) => void;

export class PluginRunner {
  private constructor(private readonly quickjs: QuickJSWASMModule) {}

  /**
   * 호출의 시작과 끝을 알 쪽(rawdev 2026-12-15). 호출은 코어의 주 스레드에서 돌아 그동안 코어가 다른 요청에 답하지 못한다. 화면 서버가 이것으로
   * 화면의 요청이 부른 호출을 그 화면에 알린다(host/server.ts 의 plugin-call). start 는 플러그인 코드를 올리기 바로 전에, end 는 실행 문맥을 버린
   * 뒤에 부른다. 실행 문맥을 만들지 못해 던지면 둘 다 부르지 않는다. 듣는 쪽은 던지지 않아야 한다. has 는 알리지 않는다.
   */
  onCall: PluginCallObserver | null = null;

  static async create(): Promise<PluginRunner> {
    return new PluginRunner(await getQuickJS());
  }

  /** 플러그인 패키지 폴더를 읽어 올린다. 모든 패키지를 같은 방법으로 읽는다. manifest 의 모양이 틀리면 올리지 않고 까닭을 던진다. */
  load(dir: string): LoadedPlugin {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;
    const problem = checkManifest(manifest);
    if (problem) throw new Error(`${problem}: ${dir}`);
    return makePlugin(manifest, fs.readFileSync(path.join(dir, manifest.logic), 'utf8'), dir);
  }

  private readonly hasCache = new Map<string, boolean>();

  /**
   * 플러그인이 그 함수를 가졌는지(선택적 함수 describeSelection, renderOutput, 032 30절). 코드 digest 마다 한 번만 실제로 본다.
   * 코드를 올리지 못하면 없는 것으로 본다. 그 플러그인의 다른 호출이 같은 까닭으로 실패를 알린다.
   */
  has(plugin: LoadedPlugin, fn: keyof PluginLogic): boolean {
    const key = `${plugin.digest}:${String(fn)}`;
    const known = this.hasCache.get(key);
    if (known !== undefined) return known;
    const rt = this.quickjs.newRuntime();
    rt.setMemoryLimit(DEFAULT_LIMITS.memoryBytes);
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + DEFAULT_LIMITS.timeoutMs));
    const vm = rt.newContext();
    let found = false;
    try {
      for (const [code, name] of [[PRELUDE, 'prelude.js'], [plugin.code, 'plugin.js']] as const) {
        const res = vm.evalCode(code, name);
        if (res.error) {
          res.error.dispose();
          return false;
        }
        res.value.dispose();
      }
      const res = vm.evalCode(`typeof (globalThis.__aicPlugin && globalThis.__aicPlugin[${JSON.stringify(fn)}]) === 'function'`, 'has.js');
      if (res.error) res.error.dispose();
      else {
        found = vm.dump(res.value) === true;
        res.value.dispose();
      }
    } finally {
      vm.dispose();
      rt.dispose();
    }
    this.hasCache.set(key, found);
    return found;
  }

  /** 호출마다 새 실행 문맥을 만들고 끝나면 버린다. 모듈 전역 변수의 상태는 다음 호출에 넘어가지 않는다. */
  call<K extends keyof PluginLogic>(
    plugin: LoadedPlugin,
    fn: K,
    args: Parameters<NonNullable<PluginLogic[K]>>,
    limits: Limits = DEFAULT_LIMITS,
  ): ReturnType<NonNullable<PluginLogic[K]>> {
    const rt = this.quickjs.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes);
    rt.setMaxStackSize(1024 * 1024);
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
    const vm = rt.newContext();
    try {
      this.onCall?.('start', plugin);
      const run = (code: string, name: string) => {
        const res = vm.evalCode(code, name);
        if (res.error) {
          const dumped = vm.dump(res.error);
          res.error.dispose();
          throw classify(dumped);
        }
        return res.value;
      };
      run(PRELUDE, 'prelude.js').dispose();
      run(plugin.code, 'plugin.js').dispose();
      const input = vm.newString(JSON.stringify(args));
      vm.setProp(vm.global, '__aicInput', input);
      input.dispose();
      const handle = run(
        `(function () {
          var f = globalThis.__aicPlugin && globalThis.__aicPlugin[${JSON.stringify(fn)}];
          if (typeof f !== 'function') throw new Error('plugin has no ' + ${JSON.stringify(fn)});
          var r = f.apply(globalThis.__aicPlugin, JSON.parse(globalThis.__aicInput));
          return JSON.stringify(r === undefined ? null : r);
        })()`,
        'call.js',
      );
      const text = vm.getString(handle);
      handle.dispose();
      if (text.length > limits.maxResultBytes) throw new PluginCallError('RESOURCE_LIMIT', `The return value of plugin ${String(fn)} is too large`);
      return JSON.parse(text);
    } finally {
      vm.dispose();
      rt.dispose();
      this.onCall?.('end', plugin);
    }
  }

  /**
   * 같은 함수를 입력마다 차례로 부르고 결과를 같은 차례로 돌려준다. call 과 달리 실행 문맥을 한 번만 만들고 플러그인 코드도 한 번만 올린다.
   * 묶음을 올리는 데 호출마다 십수 ms 가 들어, record 천 개를 들이면 참조를 뽑는 데에만 수십 초가 걸렸기 때문이다(2026-12-06).
   * 그래서 앞 입력의 호출이 모듈 전역 변수에 남긴 값을 다음 입력의 호출이 본다. 호출 사이의 모듈 상태에 기대지 않아야 하는 함수에만 쓴다.
   * extractRefs 는 약속상 record 하나만 보고 답하는 함수다(plugin-system.md 4절, 5절). 시간 한도와 돌려주는 값의 크기는 입력마다 따로 보고,
   * 메모리 한도는 call 처럼 실행 문맥 하나에 건다. 입력 하나가 실패하면 call 이 던졌을 오류를 그대로 던진다. 입력이 없으면 문맥을 만들지 않는다.
   */
  callEach<K extends keyof PluginLogic>(
    plugin: LoadedPlugin,
    fn: K,
    argsList: Array<Parameters<NonNullable<PluginLogic[K]>>>,
    limits: Limits = DEFAULT_LIMITS,
  ): Array<ReturnType<NonNullable<PluginLogic[K]>>> {
    if (argsList.length === 0) return [];
    const rt = this.quickjs.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes);
    rt.setMaxStackSize(1024 * 1024);
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
    const vm = rt.newContext();
    try {
      this.onCall?.('start', plugin);
      const run = (code: string, name: string) => {
        const res = vm.evalCode(code, name);
        if (res.error) {
          const dumped = vm.dump(res.error);
          res.error.dispose();
          throw classify(dumped);
        }
        return res.value;
      };
      run(PRELUDE, 'prelude.js').dispose();
      run(plugin.code, 'plugin.js').dispose();
      const out: Array<ReturnType<NonNullable<PluginLogic[K]>>> = [];
      for (const args of argsList) {
        // 입력마다 시간 한도를 새로 건다. 앞 입력들이 쓴 시간이 다음 입력의 한도를 줄이지 않는다
        rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
        const input = vm.newString(JSON.stringify(args));
        vm.setProp(vm.global, '__aicInput', input);
        input.dispose();
        const handle = run(
          `(function () {
            var f = globalThis.__aicPlugin && globalThis.__aicPlugin[${JSON.stringify(fn)}];
            if (typeof f !== 'function') throw new Error('plugin has no ' + ${JSON.stringify(fn)});
            var r = f.apply(globalThis.__aicPlugin, JSON.parse(globalThis.__aicInput));
            return JSON.stringify(r === undefined ? null : r);
          })()`,
          'call.js',
        );
        const text = vm.getString(handle);
        handle.dispose();
        if (text.length > limits.maxResultBytes) throw new PluginCallError('RESOURCE_LIMIT', `The return value of plugin ${String(fn)} is too large`);
        out.push(JSON.parse(text));
      }
      return out;
    } finally {
      vm.dispose();
      rt.dispose();
      this.onCall?.('end', plugin);
    }
  }
}

function classify(dumped: unknown): PluginCallError {
  const d = dumped as { name?: string; message?: string } | undefined;
  const message = d?.message ?? JSON.stringify(dumped);
  if (/interrupted|out of memory|stack overflow/i.test(message)) {
    return new PluginCallError('RESOURCE_LIMIT', `The plugin went over a limit: ${message}`);
  }
  return new PluginCallError('PLUGIN_FAILURE', `Plugin failed: ${d?.name ?? 'Error'}: ${message}`);
}
