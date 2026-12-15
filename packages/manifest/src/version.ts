// 버전과 버전 범위(036 4절). 코어와 aic 명령과 등록 사이트가 같은 계산을 하도록 여기 한 곳에 둔다.

/** 코어의 플러그인 계약 버전(036 12절 7번). 호환되지 않게 계약을 바꿀 때 코어를 맡은 세션이 올리고 999 에 적는다. */
export const PROTOCOL_VERSION = '0.1';

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const RANGE = /^(\^|~|>=)?(.+)$/;
const PROTOCOL = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** semver 인가(`숫자.숫자.숫자`, 뒤에 `-미리보기이름` 가능). 빌드 꼬리(`+...`)는 받지 않는다. 64자까지. */
export function isVersion(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 64 && VERSION.test(v);
}

/**
 * semver 로 견준다(033 4.3절). 숫자 셋을 차례로 견주고, 같으면 꼬리표(-beta.1)가 없는 쪽이 높다.
 * 꼬리표끼리는 점으로 나눈 조각마다 숫자는 숫자로, 글자는 글자로 견준다. 모양이 틀린 글도 던지지 않고 견준다.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, ...rest] = v.split('+')[0].split('-');
    return { nums: core.split('.').map((x) => Number(x) || 0), pre: rest.join('-') };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i += 1) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === '') return 1;
  if (y.pre === '') return -1;
  const xs = x.pre.split('.');
  const ys = y.pre.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    if (xs[i] === undefined) return -1;
    if (ys[i] === undefined) return 1;
    const nx = /^\d+$/.test(xs[i]) ? Number(xs[i]) : null;
    const ny = /^\d+$/.test(ys[i]) ? Number(ys[i]) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx < ny ? -1 : 1;
      continue;
    }
    if (nx !== null) return -1;
    if (ny !== null) return 1;
    if (xs[i] !== ys[i]) return xs[i] < ys[i] ? -1 : 1;
  }
  return 0;
}

/** 미리보기 버전인가(`-이름` 이 붙은 것). */
export function isPrerelease(v: string): boolean {
  return isVersion(v) && v.includes('-');
}

interface Range {
  op: '' | '^' | '~' | '>=';
  base: string;
  nums: [number, number, number];
}

function parseRange(range: unknown): Range | null {
  if (typeof range !== 'string') return null;
  const m = RANGE.exec(range);
  if (!m || !isVersion(m[2])) return null;
  const nums = m[2].split('-')[0].split('.').map(Number) as [number, number, number];
  return { op: (m[1] ?? '') as Range['op'], base: m[2], nums };
}

/** 받는 버전 범위인가. `1.2.3`(바로 그 버전), `^1.2.3`, `~1.2.3`, `>=1.2.3` 네 가지뿐이다(036 4절). */
export function isRange(range: unknown): range is string {
  return parseRange(range) !== null;
}

function coreLess(v: string, upper: [number, number, number]): boolean {
  const n = v.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (n[i] !== upper[i]) return n[i] < upper[i];
  return false;
}

/**
 * version 이 range 에 드는가. 뜻은 npm 과 같다. `^1.2.3` 은 2.0.0 아래, `^0.2.3` 은 0.3.0 아래, `^0.0.3` 은 0.0.4 아래,
 * `~1.2.3` 은 1.3.0 아래까지다. 미리보기 버전은 범위의 버전이 같은 숫자 셋의 미리보기일 때만 든다. 모양이 틀리면 false 다.
 */
export function satisfies(version: string, range: string): boolean {
  const r = parseRange(range);
  if (!r || !isVersion(version)) return false;
  if (isPrerelease(version)) {
    const same = version.split('-')[0] === r.base.split('-')[0];
    if (!same || !isPrerelease(r.base)) return false;
  }
  const cmp = compareVersions(version, r.base);
  if (r.op === '') return cmp === 0;
  if (cmp < 0) return false;
  if (r.op === '>=') return true;
  const [ma, mi, pa] = r.nums;
  const upper: [number, number, number] =
    r.op === '~' ? [ma, mi + 1, 0] : ma > 0 ? [ma + 1, 0, 0] : mi > 0 ? [0, mi + 1, 0] : [0, 0, pa + 1];
  return coreLess(version, upper);
}

/**
 * manifest 의 `requires.aic`(플러그인이 쓰는 가장 낮은 AIC 버전, rawdev 2026-12-15)를 그 AIC 의 버전이 채우는가. 가장 낮은 버전만 보고 위 한도는
 * 없다. 플러그인이 더 새로운 AIC 를 거절하는 일은 없어야 하기 때문이다. 견주는 법은 compareVersions 이므로 `1.20.0-beta.1` 은 `1.20.0` 을 채우지
 * 않는다. 둘 가운데 하나라도 semver 가 아니면 false 다.
 */
export function aicAccepts(required: string, aic: string): boolean {
  return isVersion(required) && isVersion(aic) && compareVersions(aic, required) >= 0;
}

/** manifest 의 `protocol` 칸으로 받는 모양인가. 계약이 실험 버전인 동안은 `0.<숫자>` 한 가지다(036 4절). */
export function isProtocolRange(range: unknown): range is string {
  return typeof range === 'string' && PROTOCOL.test(range) && range.startsWith('0.');
}

/**
 * `protocol` 범위가 코어의 계약 버전을 받는가. 0 으로 시작하는 버전에서는 가운데 숫자가 바뀌면 호환되지 않으므로 둘이 같아야 한다.
 * 1 이상이면 앞 숫자가 같고 코어의 가운데 숫자가 범위의 것 이상이어야 한다.
 */
export function protocolAccepts(range: string, coreProtocol: string = PROTOCOL_VERSION): boolean {
  const r = PROTOCOL.exec(range);
  const c = PROTOCOL.exec(coreProtocol);
  if (!r || !c) return false;
  const [rMajor, rMinor, cMajor, cMinor] = [r[1], r[2], c[1], c[2]].map(Number);
  if (rMajor !== cMajor) return false;
  return rMajor === 0 ? rMinor === cMinor : cMinor >= rMinor;
}
