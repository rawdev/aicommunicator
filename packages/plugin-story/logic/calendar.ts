// 달력과 절대시간(docs/ko/plugins/novel.md 16.2절, 16.3절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 시각은 지구 달력(역산 그레고리력)의 1970년 1월 1일 0시를 0 으로 둔 부호 있는 나노초 수다. 시각 계산은 모두 BigInt
// 정수로 하고 실수는 쓰지 않는다. 연도에 제한이 없어서 해를 하나씩 돌지 않는다. 윤년 무늬는 간격들의 최소공배수 L 년마다
// 되풀이되므로, 한 주기 안의 누적 날 수 표를 한 번 만들고 주기의 몫과 나머지로 닫힌 식을 쓴다.

/** 달력 자료(novel.md 16.3.2절). record 와 JSON 에 그대로 두는 모양이다. */
export interface CalendarData {
  name: string;
  /** 이 달력의 1년 첫 달 1일 0시의 절대시간(10진 글자, 나노초). */
  epoch: string;
  /** 이 달력의 1초가 몇 나노초인가(10진 글자, 1 이상). */
  secondNs: string;
  /** 하루 안의 단위, 큰 것부터. 마지막 단위가 초다. 하루 길이 = count 의 곱 × secondNs. */
  day: { name: string; count: number }[];
  months: { name: string; days: number }[];
  /** 윤년 규칙. month 는 1 부터이고 days 는 이 버전에서 1 만 받는다. */
  leap?: { rule: string; month: number; days: number }[];
  /** 연호. direction 1 은 start 의 해부터 1년, 2년 으로 가고, -1 은 그 전으로 1년, 2년 거슬러 간다. */
  eras?: { name: string; start?: string; direction: 1 | -1 }[];
}

interface Span {
  lo: bigint;
  hi: bigint;
}

export const EARTH_ID = 'earth';

const NS_PER_SECOND = 1_000_000_000n;
/** 0001-01-01 0시는 1970-01-01 에서 719162 일 전이다. */
const EARTH_EPOCH = (-719162n * 86400n * NS_PER_SECOND).toString();

function freeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
}

const earth: CalendarData = {
  name: '지구 달력',
  epoch: EARTH_EPOCH,
  secondNs: NS_PER_SECOND.toString(),
  day: [
    { name: '시', count: 24 },
    { name: '분', count: 60 },
    { name: '초', count: 60 },
  ],
  months: [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((days, i) => ({ name: `${i + 1}월`, days })),
  leap: [{ rule: '4,!100,400', month: 2, days: 1 }],
  eras: [
    { name: '기원후', start: EARTH_EPOCH, direction: 1 },
    { name: '기원전', direction: -1 },
  ],
};
/** 내장 지구 달력(novel.md 16.3.3절). 고칠 수 없게 얼려 둔다. */
export const EARTH: CalendarData = freeze(earth);

/** 앞으로 가는 연호 가운데 이 이름은 연도가 그대로일 때(1년이 달력의 1년일 때) 글에 붙이지 않는다. */
const HIDDEN_ERA = '기원후';
/** 윤년 무늬의 주기 상한. 한 주기의 표를 만들기 때문이다. */
const MAX_PERIOD = 100000;
const TOP_KEYS = ['name', 'epoch', 'secondNs', 'day', 'months', 'leap', 'eras'];
const DECIMAL = /^-?\d+$/;

// ---------------------------------------------------------------------------------------------------------------
// 자료 검사

class Bad extends Error {}
const bad = (reason: string): never => {
  throw new Bad(reason);
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
/** 없는 칸. JSON 에서 온 null 도 없는 것으로 본다(withBase 로 바탕의 칸을 지울 때 쓴다). */
const absent = (v: unknown) => v === undefined || v === null;

function onlyKeys(o: Record<string, unknown>, keys: string[], where: string) {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${where} has an unknown field: ${k}`);
}

function decimal(v: unknown, reason: string): string {
  if (typeof v !== 'string' || !DECIMAL.test(v)) bad(reason);
  return BigInt(v as string).toString();
}

/** 글로 읽고 쓰는 이름. 읽을 때 빈칸을 하나로 줄이고 "쯤" 과 "?" 를 지우므로, 그런 이름은 다시 읽히지 않는다. */
function label(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '' || v !== v.replace(/\s+/g, ' ').trim() || /쯤|\?/.test(v)) {
    bad(`The name of ${what} is empty or has characters that cannot be used (spaces at the start or end, double spaces, 쯤, ?).`);
  }
  return v as string;
}

interface Term {
  n: number;
  neg: boolean;
}

/** "4,!100,400" 을 항 목록으로. 간격이 MAX_PERIOD 를 넘으면 주기 검사가 거절하도록 그 값 그대로 둔다. */
function ruleTerms(rule: unknown): Term[] {
  const unreadable = () => bad(`Could not read the leap year rule: ${JSON.stringify(rule)}. Write it like "4,!100,400".`);
  if (typeof rule !== 'string') return unreadable();
  const terms: Term[] = [];
  const seen = new Set<string>();
  for (const part of rule.split(',')) {
    const m = /^\s*(!?)([1-9]\d*)\s*$/.exec(part);
    if (!m) return unreadable();
    if (seen.has(m[2])) bad(`The leap year rule has the same interval twice: ${JSON.stringify(rule)}`);
    seen.add(m[2]);
    const big = BigInt(m[2]);
    terms.push({ n: big > BigInt(MAX_PERIOD) ? MAX_PERIOD + 1 : Number(big), neg: m[1] === '!' });
  }
  return terms;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

function normalize(input: unknown): CalendarData {
  if (!isObject(input)) return bad('The calendar data must be an object.');
  const o = input;
  onlyKeys(o, TOP_KEYS, 'The calendar data');
  if (typeof o.name !== 'string' || o.name.trim() === '') bad('The name of the calendar is empty.');
  const epoch = decimal(o.epoch, 'The time of year 1 (epoch) must be decimal integer text.');
  const secondNs = decimal(o.secondNs, 'The length of one second (secondNs) must be decimal integer text.');
  if (BigInt(secondNs) <= 0n) bad('The length of one second (secondNs) must be 1 or more.');

  if (!Array.isArray(o.day) || o.day.length === 0) bad('The units of a day (day) are empty.');
  const day = (o.day as unknown[]).map((u) => {
    if (!isObject(u)) return bad('A unit of a day must be { name, count }.');
    onlyKeys(u, ['name', 'count'], 'A unit of a day');
    const name = label(u.name, 'a unit of a day');
    if (/^\d/.test(name)) bad(`The name of a unit of a day cannot start with a digit: ${name}`);
    if (!isCount(u.count)) bad(`The count of the unit of a day ${name} must be an integer of 1 or more.`);
    return { name, count: u.count as number };
  });

  if (!Array.isArray(o.months) || o.months.length === 0) bad('The months (months) are empty.');
  const months = (o.months as unknown[]).map((m) => {
    if (!isObject(m)) return bad('A month must be { name, days }.');
    onlyKeys(m, ['name', 'days'], 'A month');
    const name = label(m.name, 'a month');
    if (!isCount(m.days)) bad(`The number of days (days) of the month ${name} must be an integer of 1 or more.`);
    return { name, days: m.days as number };
  });
  const monthNames = new Set<string>();
  for (const m of months) {
    if (monthNames.has(m.name)) bad(`A month name appears twice: ${m.name}`);
    monthNames.add(m.name);
  }

  const leap: NonNullable<CalendarData['leap']> = [];
  let period = 1;
  if (!absent(o.leap)) {
    if (!Array.isArray(o.leap)) bad('The leap years (leap) must be a list.');
    for (const l of o.leap as unknown[]) {
      if (!isObject(l)) return bad('A leap year rule must be { rule, month, days }.');
      onlyKeys(l, ['rule', 'month', 'days'], 'A leap year rule');
      const terms = ruleTerms(l.rule);
      const month = l.month;
      if (typeof month !== 'number' || !Number.isSafeInteger(month) || month < 1 || month > months.length) {
        bad(`The month that gets the extra day in a leap year (month) must be from 1 to ${months.length}.`);
      }
      if (l.days !== 1) bad('The number of days added in a leap year (days) can only be 1 in this version.');
      for (const t of terms) {
        period = (period / gcd(period, t.n)) * t.n;
        if (period > MAX_PERIOD) bad(`The cycle of the leap year rules (the least common multiple of the intervals) is over ${MAX_PERIOD} years.`);
      }
      leap.push({ rule: terms.map((t) => (t.neg ? '!' : '') + t.n).join(','), month: month as number, days: 1 });
    }
  }

  const eras: NonNullable<CalendarData['eras']> = [];
  if (!absent(o.eras)) {
    if (!Array.isArray(o.eras)) bad('The eras (eras) must be a list.');
    const names = new Set<string>();
    for (const e of o.eras as unknown[]) {
      if (!isObject(e)) return bad('An era must be { name, start?, direction }.');
      onlyKeys(e, ['name', 'start', 'direction'], 'An era');
      const name = label(e.name, 'an era');
      if (/^[\d-]/.test(name)) bad(`The name of an era cannot start with a digit or -: ${name}`);
      if (names.has(name)) bad(`An era name appears twice: ${name}`);
      names.add(name);
      if (e.direction !== 1 && e.direction !== -1) bad(`The direction (direction) of the era ${name} must be 1 or -1.`);
      const era: NonNullable<CalendarData['eras']>[number] = { name, direction: e.direction as 1 | -1 };
      if (!absent(e.start)) era.start = decimal(e.start, `The start (start) of the era ${name} must be decimal integer text.`);
      eras.push(era);
    }
    if (eras.filter((e) => e.direction === -1).length > 1) bad('There can be only one era that counts backward (direction -1).');
  }

  const data: CalendarData = { name: (o.name as string).trim(), epoch, secondNs, day, months };
  if (leap.length > 0) data.leap = leap;
  if (eras.length > 0) data.eras = eras;
  return data;
}

/** 달력 자료를 검사하고 고르게 한 사본을 돌려준다. 틀리면 이유를 한 문장으로 준다. */
export function checkCalendar(input: unknown): { ok: true; data: CalendarData } | { ok: false; reason: string } {
  try {
    return { ok: true, data: normalize(input) };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: e.message };
    throw e;
  }
}

/** 바탕 달력에 바꿀 칸만 덮는다(novel.md 16.3.3절). 얕게 합치고 base 칸은 뺀다. 검사는 checkCalendar 가 한다. */
export function withBase(base: CalendarData, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base, ...patch };
  delete out.base;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 풀어 둔 달력

interface Era {
  name: string;
  dir: 1 | -1;
  /** 앞으로 가는 연호는 1년이 되는 달력의 해, 거슬러 가는 연호는 1년 전이 되는 해의 다음 해(Yb). */
  ys: bigint;
  start: bigint;
  index: number;
  /** 글에 이름을 붙이지 않는다. 기원후이고 1년이 달력의 1년일 때만이라 이름이 없어도 같은 해로 읽힌다. */
  hidden: boolean;
}

interface Compiled {
  data: CalendarData;
  epoch: bigint;
  dayNs: bigint;
  /** 하루 단위 하나의 길이(나노초). */
  unitNs: bigint[];
  units: { name: string; count: bigint }[];
  months: { name: string; days: bigint }[];
  /** 평년의 날 수. */
  base: bigint;
  leaps: { terms: Term[]; month: number; days: bigint }[];
  /** 윤년 무늬의 주기 L(년). */
  period: bigint;
  periodNum: number;
  /** cum[r] = 0년부터 r 해 동안의 날 수(0 <= r <= L). */
  cum: bigint[];
  /** 한 주기의 날 수 = cum[L]. */
  cycle: bigint;
  /** 0년의 처음에서 1년의 처음(epoch)까지의 날 수. */
  g1: bigint;
  /** 앞으로 가는 연호. ys 가 큰 것부터, 같으면 start 가 늦은 것, 그다음 자료의 순서. */
  forward: Era[];
  backward: Era | null;
  eras: Era[];
}

interface Parts {
  y: bigint;
  /** 달의 번호(0 부터). */
  m: number;
  /** 날(1 부터). */
  day: bigint;
  units: bigint[];
}

const floorDiv = (a: bigint, b: bigint) => {
  const q = a / b;
  return a % b < 0n ? q - 1n : q;
};
const mod = (a: bigint, b: bigint) => {
  const r = a % b;
  return r < 0n ? r + b : r;
};

/** 간격이 큰 항부터 보아 r 을 나누어떨어뜨리는 첫 항이 정한다. 항들의 간격이 모두 주기를 나누므로 Y mod L 로 보아도 같다. */
function leapAt(terms: Term[], r: number): boolean {
  for (const t of terms) if (r % t.n === 0) return !t.neg;
  return false;
}

function build(d: CalendarData): Compiled {
  const second = BigInt(d.secondNs);
  const units = d.day.map((u) => ({ name: u.name, count: BigInt(u.count) }));
  const unitNs: bigint[] = new Array(units.length);
  let len = second;
  for (let i = units.length - 1; i >= 0; i--) {
    unitNs[i] = len;
    len *= units[i].count;
  }
  const months = d.months.map((m) => ({ name: m.name, days: BigInt(m.days) }));
  const base = months.reduce((a, m) => a + m.days, 0n);
  const leaps = (d.leap ?? []).map((l) => ({
    terms: ruleTerms(l.rule).sort((a, b) => b.n - a.n),
    month: l.month - 1,
    days: BigInt(l.days),
  }));
  let periodNum = 1;
  for (const l of leaps) for (const t of l.terms) periodNum = (periodNum / gcd(periodNum, t.n)) * t.n;
  // 한 주기의 누적 날 수. r 은 주기 안의 해 번호라 Number 로 충분하고, 날 수는 BigInt 로 쌓는다.
  const cum: bigint[] = new Array(periodNum + 1);
  cum[0] = 0n;
  for (let r = 0; r < periodNum; r++) {
    let extra = 0n;
    for (const l of leaps) if (leapAt(l.terms, r)) extra += l.days;
    cum[r + 1] = cum[r] + base + extra;
  }
  const c: Compiled = {
    data: d,
    epoch: BigInt(d.epoch),
    dayNs: len,
    unitNs,
    units,
    months,
    base,
    leaps,
    period: BigInt(periodNum),
    periodNum,
    cum,
    cycle: cum[periodNum],
    g1: 0n,
    forward: [],
    backward: null,
    eras: [],
  };
  c.g1 = daysTo(c, 1n);

  const list = d.eras ?? [];
  const forward: Era[] = [];
  list.forEach((e, index) => {
    if (e.direction !== 1) return;
    const start = e.start !== undefined ? BigInt(e.start) : c.epoch;
    const ys = split(c, start).y;
    forward.push({ name: e.name, dir: 1, ys, start, index, hidden: e.name === HIDDEN_ERA && ys === 1n });
  });
  const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
  forward.sort((a, b) => cmp(b.ys, a.ys) || cmp(b.start, a.start) || a.index - b.index);
  c.forward = forward;
  const bi = list.findIndex((e) => e.direction === -1);
  if (bi >= 0) {
    const e = list[bi];
    let yb = 1n;
    let start = c.epoch;
    if (e.start !== undefined) {
      start = BigInt(e.start);
      yb = split(c, start).y;
    } else if (forward.length > 0) {
      yb = forward.reduce((a, f) => (f.ys < a ? f.ys : a), forward[0].ys);
    }
    c.backward = { name: e.name, dir: -1, ys: yb, start, index: bi, hidden: false };
  }
  c.eras = [...forward, ...(c.backward ? [c.backward] : [])].sort((a, b) => a.index - b.index);
  return c;
}

/** 0년의 처음에서 y 년의 처음까지의 날 수(y 가 0 보다 작으면 음수). */
function daysTo(c: Compiled, y: bigint): bigint {
  const q = floorDiv(y, c.period);
  return q * c.cycle + c.cum[Number(y - q * c.period)];
}

function yearLength(c: Compiled, y: bigint): bigint {
  const r = Number(mod(y, c.period));
  return c.cum[r + 1] - c.cum[r];
}

/** 0년의 처음에서 d 날째(0 부터)가 든 해. 주기의 몫을 나눗셈으로, 주기 안의 해를 이분 검색으로 찾는다. */
function yearOfDay(c: Compiled, d: bigint): bigint {
  const q = floorDiv(d, c.cycle);
  const rem = d - q * c.cycle;
  let lo = 0;
  let hi = c.periodNum - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.cum[mid] <= rem) lo = mid;
    else hi = mid - 1;
  }
  return q * c.period + BigInt(lo);
}

function monthLengths(c: Compiled, y: bigint): bigint[] {
  const lens = c.months.map((m) => m.days);
  if (c.leaps.length > 0) {
    const r = Number(mod(y, c.period));
    for (const l of c.leaps) if (leapAt(l.terms, r)) lens[l.month] += l.days;
  }
  return lens;
}

/** 절대시간을 해, 달, 날, 하루의 단위로 푼다. */
function split(c: Compiled, t: bigint): Parts {
  const rel = t - c.epoch;
  const dayIndex = floorDiv(rel, c.dayNs);
  let within = rel - dayIndex * c.dayNs;
  const d = dayIndex + c.g1;
  const y = yearOfDay(c, d);
  let left = d - daysTo(c, y);
  const lens = monthLengths(c, y);
  let m = 0;
  while (left >= lens[m]) {
    left -= lens[m];
    m++;
  }
  const units = c.unitNs.map((u) => {
    const v = within / u;
    within -= v * u;
    return v;
  });
  return { y, m, day: left + 1n, units };
}

/** depth 단위(0 해, 1 달, 2 날, 3.. 하루의 단위)의 구간. parts 에서 depth 까지의 칸만 쓴다. */
function spanOf(c: Compiled, p: Parts, depth: number): Span {
  const at = (days: bigint) => c.epoch + days * c.dayNs;
  let days = daysTo(c, p.y) - c.g1;
  if (depth === 0) return { lo: at(days), hi: at(days + yearLength(c, p.y)) };
  const lens = monthLengths(c, p.y);
  for (let i = 0; i < p.m; i++) days += lens[i];
  if (depth === 1) return { lo: at(days), hi: at(days + lens[p.m]) };
  let lo = at(days + p.day - 1n);
  if (depth === 2) return { lo, hi: lo + c.dayNs };
  for (let i = 0; i < depth - 2; i++) lo += p.units[i] * c.unitNs[i];
  return { lo, hi: lo + c.unitNs[depth - 3] };
}

// 같은 달력을 매번 풀지 않도록 자료의 JSON 글로 기억해 둔다. 결과는 자료에만 달려 있어 결정성에 영향이 없다.
const cache = new Map<string, Compiled>();
const CACHE_SIZE = 64;

function compile(cal: CalendarData): Compiled {
  let key: string | null = null;
  try {
    key = JSON.stringify(cal);
  } catch {
    key = null;
  }
  const hit = key !== null ? cache.get(key) : undefined;
  if (hit) return hit;
  const checked = checkCalendar(cal);
  if (!checked.ok) throw new Error(`The calendar data is wrong: ${checked.reason}`);
  const c = build(checked.data);
  if (key !== null) {
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string);
    cache.set(key, c);
  }
  return c;
}

// ---------------------------------------------------------------------------------------------------------------
// 글로 보이기

export function maxDepth(cal: CalendarData): number {
  return 2 + cal.day.length;
}

const depthOf = (c: Compiled, depth: number) =>
  Math.max(0, Math.min(c.units.length + 2, Number.isFinite(depth) ? Math.trunc(depth) : 0));

function yearText(c: Compiled, y: bigint): string {
  const f = c.forward.find((e) => e.ys <= y);
  if (f) {
    const n = y - f.ys + 1n;
    return f.hidden ? `${n}년` : `${f.name} ${n}년`;
  }
  const b = c.backward;
  if (b && y < b.ys) return `${b.name} ${b.ys - y}년`;
  return `${y}년`;
}

function partsText(c: Compiled, p: Parts, depth: number): string {
  const out = [yearText(c, p.y)];
  if (depth >= 1) out.push(c.months[p.m].name);
  if (depth >= 2) out.push(`${p.day}일`);
  for (let i = 0; i < depth - 2; i++) out.push(`${p.units[i]}${c.units[i].name}`);
  return out.join(' ');
}

/** 시각 t 를 depth 단위까지 글로(0 해, 1 달, 2 날, 3 부터 하루의 단위). 수는 자리 구분 없이 적는다. */
export function formatAt(t: bigint, cal: CalendarData, depth: number): string {
  const c = compile(cal);
  return partsText(c, split(c, t), depthOf(c, depth));
}

/** 구간 [lo, hi) 가 어느 단위 하나와 꼭 맞으면 그 단위까지의 글, 아니면 "처음 ~ 끝" 이다. */
export function formatSpan(lo: bigint, hi: bigint, cal: CalendarData): string {
  const c = compile(cal);
  const p = split(c, lo);
  const max = c.units.length + 2;
  for (let d = 0; d <= max; d++) {
    const s = spanOf(c, p, d);
    if (s.lo === lo && s.hi === hi) return partsText(c, p, d);
  }
  return `${partsText(c, p, max)} ~ ${partsText(c, split(c, hi), max)}`;
}

const BIG_UNITS: { name: string; value: bigint }[] = [
  { name: '만', value: 10n ** 4n },
  { name: '억', value: 10n ** 8n },
  { name: '조', value: 10n ** 12n },
  { name: '경', value: 10n ** 16n },
];

/** a / b 를 반올림(반은 올림). a >= 0, b > 0. */
const roundDiv = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);

function amount(ns: bigint, len: bigint, word: string): string {
  const v = roundDiv(ns, len);
  if (v < 10000n) return `${v}${word}`;
  let i = 0;
  while (i + 1 < BIG_UNITS.length && v >= BIG_UNITS[i + 1].value) i++;
  for (;;) {
    const tenths = roundDiv(ns * 10n, len * BIG_UNITS[i].value);
    if (tenths >= 100000n && i + 1 < BIG_UNITS.length) {
      i++;
      continue;
    }
    const frac = tenths % 10n;
    return `${tenths / 10n}${frac === 0n ? '' : `.${frac}`}${BIG_UNITS[i].name} ${word}`;
  }
}

/** 시간의 길이를 대강의 글로("≈ 3억 년", "≈ 1.2만 년", "≈ 40일", "≈ 6시간"). 해는 평년의 길이로 본다. */
export function formatGap(ns: bigint, cal: CalendarData): string {
  const c = compile(cal);
  const n = ns < 0n ? -ns : ns;
  const scale = [
    { len: c.base * c.dayNs, word: '년' },
    { len: c.dayNs, word: '일' },
    ...c.units.map((u, i) => ({ len: c.unitNs[i], word: u.name === '시' ? '시간' : u.name })),
  ];
  const pick = scale.find((s) => n >= s.len) ?? scale[scale.length - 1];
  return `≈ ${amount(n, pick.len, pick.word)}`;
}

/** 그 달력의 글 모양 보기("제국력 1년 3월 4일"). 읽지 못한 글을 거절할 때 요약에 적는다. */
export function exampleText(cal: CalendarData): string {
  const c = compile(cal);
  const earthLike = c.forward.some((e) => e.hidden);
  const era = earthLike ? undefined : c.eras.find((e) => e.dir === 1 && !e.hidden);
  const y = earthLike ? 1999n : era ? era.ys : 1n;
  const m = Math.min(2, c.months.length - 1);
  const lens = monthLengths(c, y);
  const day = lens[m] < 4n ? lens[m] : 4n;
  const year = earthLike ? '1999년' : era ? `${era.name} 1년` : '1년';
  return `${year} ${c.months[m].name} ${day}일`;
}

// ---------------------------------------------------------------------------------------------------------------
// 글 읽기

const GROUP = /(\d{1,3}(?:,\d{3})+|\d+) ?([만억조경])?/y;
const DIGITS = /\d+/y;
const DAY = /(\d+) ?일/y;

const sp = (s: string, pos: number) => (s[pos] === ' ' ? pos + 1 : pos);

/** pos 에서 시작하는 이름들. 뒤가 빈칸이나 글 끝인 것을 먼저, 그다음 긴 것을 먼저 본다. */
function candidates(names: string[], s: string, pos: number): string[] {
  const edge = (n: string) => (pos + n.length === s.length || s[pos + n.length] === ' ' ? 0 : 1);
  return names
    .map((name, index) => ({ name, index }))
    .filter((x) => s.startsWith(x.name, pos))
    .sort((a, b) => edge(a.name) - edge(b.name) || b.name.length - a.name.length || a.index - b.index)
    .map((x) => x.name);
}

/** "3억 2000만", "1,999", "12만" 같은 수 뒤의 "년" 까지. 큰 단위는 큰 것부터 한 번씩, 단위 없는 수는 맨 끝에만. */
function readYearNumber(s: string, pos: number): { n: bigint; end: number } | null {
  let total = 0n;
  let last: bigint | null = null;
  let p = pos;
  let any = false;
  for (;;) {
    GROUP.lastIndex = p;
    const g = GROUP.exec(s);
    if (!g) break;
    const v = BigInt(g[1].replace(/,/g, ''));
    any = true;
    p = GROUP.lastIndex;
    if (!g[2]) {
      total += v;
      break;
    }
    const u = BIG_UNITS.find((b) => b.name === g[2])!.value;
    if (last !== null && u >= last) return null;
    total += v * u;
    last = u;
    if (s[p] === ' ' && /\d/.test(s[p + 1] ?? '')) p++;
    else if (!/\d/.test(s[p] ?? '')) break;
  }
  if (!any) return null;
  p = sp(s, p);
  if (s[p] !== '년') return null;
  return { n: total, end: p + 1 };
}

/** 해 다음의 달, 날, 하루의 단위. 적은 마지막 단위의 구간을 돌려준다. */
function readRest(c: Compiled, s: string, pos: number, y: bigint): Span | null {
  if (pos === s.length) return spanOf(c, { y, m: 0, day: 1n, units: [] }, 0);
  const p = sp(s, pos);
  const names = c.months.map((m) => m.name);
  for (const name of candidates(names, s, p)) {
    const r = readDay(c, s, p + name.length, y, names.indexOf(name));
    if (r) return r;
  }
  return null;
}

function readDay(c: Compiled, s: string, pos: number, y: bigint, m: number): Span | null {
  if (pos === s.length) return spanOf(c, { y, m, day: 1n, units: [] }, 1);
  DAY.lastIndex = sp(s, pos);
  const dm = DAY.exec(s);
  if (!dm) return null;
  const day = BigInt(dm[1]);
  if (day < 1n || day > monthLengths(c, y)[m]) return null;
  let at = DAY.lastIndex;
  const units: bigint[] = [];
  while (at !== s.length) {
    const unit = c.units[units.length];
    if (!unit) return null;
    DIGITS.lastIndex = sp(s, at);
    const nm = DIGITS.exec(s);
    if (!nm) return null;
    let e = DIGITS.lastIndex;
    if (!s.startsWith(unit.name, e)) {
      if (s[e] === ' ' && s.startsWith(unit.name, e + 1)) e++;
      else return null;
    }
    const v = BigInt(nm[0]);
    if (v >= unit.count) return null;
    units.push(v);
    at = e + unit.name.length;
  }
  return spanOf(c, { y, m, day, units }, 2 + units.length);
}

/** pos 에서 해를 읽고 나머지를 읽는다. era 가 있으면 연호의 해(1 이상), 없으면 달력의 해(음수도 된다)다. */
function readTime(c: Compiled, s: string, pos: number, era: Era | null): Span | null {
  let neg = false;
  if (!era && s[pos] === '-') {
    neg = true;
    pos++;
  }
  const num = readYearNumber(s, pos);
  if (!num) return null;
  let y: bigint;
  if (era) {
    if (num.n < 1n) return null;
    y = era.dir === 1 ? era.ys + num.n - 1n : era.ys - num.n;
  } else {
    y = neg ? -num.n : num.n;
  }
  return readRest(c, s, num.end, y);
}

/**
 * 글을 시각의 구간으로 읽는다. 적은 마지막 단위가 구간의 폭이다("1999년" 은 그 해, "1999년 3월 4일" 은 그 하루).
 * "쯤" 과 "?" 는 지운다. 앞에 연호를 적거나, 거슬러 가는 연호가 있으면 끝에 "전" 을 적을 수 있다("3억 년 전").
 * 읽지 못하면 null 이다.
 */
export function parseTime(text: string, cal: CalendarData): Span | null {
  const c = compile(cal);
  if (typeof text !== 'string') return null;
  const s = text.replace(/쯤|\?/g, '').replace(/\s+/g, ' ').trim();
  if (s === '') return null;
  const names = c.eras.map((e) => e.name);
  for (const name of candidates(names, s, 0)) {
    const r = readTime(c, s, sp(s, name.length), c.eras[names.indexOf(name)]);
    if (r) return r;
  }
  const plain = readTime(c, s, 0, null);
  if (plain) return plain;
  if (c.backward && s.endsWith('전')) return readTime(c, s.slice(0, -1).trimEnd(), 0, c.backward);
  return null;
}
