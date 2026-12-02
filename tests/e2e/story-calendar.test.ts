// 스토리 0.3.0 의 달력과 절대시간(docs/ko/plugins/novel.md 16.2절, 16.3절). 지구 달력은 알려진 날짜, JavaScript Date,
// 그레고리력의 닫힌 식과 맞추어 보고, 다른 달력은 무작위 자료로 parse(format(t)) 가 t 를 그 단위로 내린 값인지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EARTH,
  EARTH_ID,
  checkCalendar,
  exampleText,
  formatAt,
  formatGap,
  formatSpan,
  maxDepth,
  parseTime,
  withBase,
  type CalendarData,
} from '../../packages/plugin-story/logic/calendar.ts';

const SEC = 1_000_000_000n;
const DAY = 86_400n * SEC;
const EPOCH = -719162n * DAY;
const fd = (a: bigint, b: bigint) => {
  const q = a / b;
  return a % b < 0n ? q - 1n : q;
};
/** 역산 그레고리력에서 1년 1월 1일부터 y 년 1월 1일까지의 날 수. 달력 모듈과 따로 계산한 값이다. */
const gregDays = (y: bigint) => {
  const k = y - 1n;
  return 365n * k + fd(k, 4n) - fd(k, 100n) + fd(k, 400n);
};
const yearStart = (y: bigint) => EPOCH + gregDays(y) * DAY;
const utc = (y: number, m: number, d = 1, h = 0, mi = 0, s = 0) => BigInt(Date.UTC(y, m, d, h, mi, s)) * 1_000_000n;

/** 시험마다 같은 수열을 내는 난수(xorshift32). */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
  const int = (a: number, b: number) => a + (next() % (b - a + 1));
  const bits = (n: number) => {
    let v = 0n;
    for (let i = 0; i < n; i += 32) v = (v << 32n) | BigInt(next());
    return v & ((1n << BigInt(n)) - 1n);
  };
  return {
    int,
    pick: <T>(xs: T[]): T => xs[next() % xs.length],
    /** 부호 있는 n 비트 정수. */
    signed: (n: number) => (next() & 1 ? -bits(n) : bits(n)),
    /** 겹치지 않게 k 개를 고른다. */
    take: <T>(xs: T[], k: number): T[] => {
      const pool = [...xs];
      const out: T[] = [];
      while (out.length < k && pool.length > 0) out.push(pool.splice(next() % pool.length, 1)[0]);
      return out;
    },
  };
}
type Rng = ReturnType<typeof rng>;

/** empire() 의 y 년의 처음. 한 해 390일, 13월에 그레고리력과 같은 규칙으로 윤일, 원년이 0 이다. */
const empireStart = (y: bigint) => (390n * (y - 1n) + fd(y - 1n, 4n) - fd(y - 1n, 100n) + fd(y - 1n, 400n)) * DAY;

const empire = (): CalendarData => {
  const r = checkCalendar({
    name: '제국력',
    epoch: '0',
    secondNs: '1000000000',
    day: [
      { name: '시', count: 24 },
      { name: '분', count: 60 },
      { name: '초', count: 60 },
    ],
    months: Array.from({ length: 13 }, (_, i) => ({ name: `${i + 1}월`, days: 30 })),
    leap: [{ rule: '4,!100,400', month: 13, days: 1 }],
    eras: [
      { name: '제국력', start: '0', direction: 1 },
      { name: '제국 이전', direction: -1 },
    ],
  });
  assert.ok(r.ok);
  return r.data;
};

test('지구 달력: 1970년 1월 1일 0시가 축의 0 이다', () => {
  assert.equal(EARTH_ID, 'earth');
  assert.equal(EARTH.epoch, '-62135596800000000000');
  assert.equal(maxDepth(EARTH), 5);
  assert.equal(formatAt(0n, EARTH, 0), '1970년');
  assert.equal(formatAt(0n, EARTH, 1), '1970년 1월');
  assert.equal(formatAt(0n, EARTH, 2), '1970년 1월 1일');
  assert.equal(formatAt(0n, EARTH, 4), '1970년 1월 1일 0시 0분');
  assert.equal(formatAt(0n, EARTH, 5), '1970년 1월 1일 0시 0분 0초');
  assert.equal(formatAt(-1n, EARTH, 5), '1969년 12월 31일 23시 59분 59초');
  assert.deepEqual(parseTime('1970년 1월 1일', EARTH), { lo: 0n, hi: DAY });
  assert.deepEqual(parseTime('1970년', EARTH), { lo: 0n, hi: 365n * DAY });
  assert.deepEqual(parseTime('1999년 12월 31일 23시 5분', EARTH), { lo: utc(1999, 11, 31, 23, 5), hi: utc(1999, 11, 31, 23, 6) });
  assert.deepEqual(parseTime('2026년 11월', EARTH), { lo: utc(2026, 10, 1), hi: utc(2026, 11, 1) });
  assert.equal(formatAt(utc(2026, 10, 9, 13, 45, 7) + 123n, EARTH, 5), '2026년 11월 9일 13시 45분 7초');
});

test('지구 달력: 윤년은 4,!100,400 이다', () => {
  const feb29 = parseTime('2000년 2월 29일', EARTH);
  assert.deepEqual(feb29, { lo: utc(2000, 1, 29), hi: utc(2000, 2, 1) });
  assert.equal(formatAt(feb29!.lo, EARTH, 2), '2000년 2월 29일');
  assert.equal(parseTime('1900년 2월 29일', EARTH), null);
  assert.equal(parseTime('2100년 2월 29일', EARTH), null);
  assert.ok(parseTime('2024년 2월 29일', EARTH));
  const y2000 = parseTime('2000년', EARTH)!;
  assert.equal(y2000.hi - y2000.lo, 366n * DAY);
  const y1900 = parseTime('1900년', EARTH)!;
  assert.equal(y1900.hi - y1900.lo, 365n * DAY);
  const feb2100 = parseTime('2100년 2월', EARTH)!;
  assert.equal(feb2100.hi - feb2100.lo, 28n * DAY);
});

test('지구 달력: 기원전 1년은 달력의 0년이고 1년 1월 1일보다 366일 앞이다', () => {
  const bc1 = parseTime('기원전 1년', EARTH);
  assert.deepEqual(bc1, { lo: EPOCH - 366n * DAY, hi: EPOCH });
  assert.deepEqual(parseTime('0년', EARTH), bc1);
  assert.deepEqual(parseTime('1년 전', EARTH), bc1);
  assert.deepEqual(parseTime('1년전', EARTH), bc1);
  assert.equal(formatAt(EPOCH - 1n, EARTH, 0), '기원전 1년');
  assert.equal(formatAt(EPOCH - 1n, EARTH, 5), '기원전 1년 12월 31일 23시 59분 59초');
  assert.equal(formatAt(EPOCH, EARTH, 2), '1년 1월 1일');
  assert.deepEqual(parseTime('기원후 1년', EARTH), parseTime('1년', EARTH));
  assert.equal(parseTime('기원후 1년', EARTH)!.lo, EPOCH);
  assert.equal(formatAt(parseTime('-5년', EARTH)!.lo, EARTH, 0), '기원전 6년');
  assert.ok(parseTime('기원전 1년 2월 29일', EARTH), '기원전 1년(0년)은 윤년이다');
  assert.equal(parseTime('기원전 2년 2월 29일', EARTH), null);
});

test('지구 달력: ±27만 년에서 JavaScript Date 와 같은 날짜를 내고, 읽으면 초로 내린 값이다', () => {
  const r = rng(7);
  for (let i = 0; i < 3000; i++) {
    const ms = Number(r.signed(53) % 8_640_000_000_000_000n);
    const t = BigInt(ms) * 1_000_000n + BigInt(r.int(0, 999_999));
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const year = y >= 1 ? `${y}년` : `기원전 ${1 - y}년`;
    const want = `${year} ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${d.getUTCHours()}시 ${d.getUTCMinutes()}분 ${d.getUTCSeconds()}초`;
    assert.equal(formatAt(t, EARTH, 5), want);
    const s = parseTime(want, EARTH)!;
    assert.equal(s.lo, BigInt(ms - (((ms % 1000) + 1000) % 1000)) * 1_000_000n);
    assert.equal(s.hi - s.lo, SEC);
    assert.equal(parseTime(year, EARTH)!.lo, yearStart(BigInt(y)));
  }
});

test('3억 년 같은 큰 해도 해를 하나씩 돌지 않아 빠르다', () => {
  const started = performance.now();
  const cal = empire();
  const big = parseTime('3억 년', cal)!;
  assert.equal(big.lo, empireStart(300_000_000n));
  assert.equal(big.hi, empireStart(300_000_001n));
  assert.deepEqual(parseTime('제국력 3억 년', cal), big);
  assert.equal(formatAt(big.lo, cal, 0), '제국력 300000000년');
  assert.equal(formatAt(big.lo, cal, 1), '제국력 300000000년 1월');
  assert.equal(parseTime('제국력 65300년 3월', cal)!.lo, empireStart(65300n) + 60n * DAY);
  assert.equal(formatAt(parseTime('3억 년 전', cal)!.lo, cal, 0), '제국 이전 300000000년');

  const bc = parseTime('기원전 3억 년', EARTH)!;
  assert.deepEqual(bc, { lo: yearStart(1n - 300_000_000n), hi: yearStart(2n - 300_000_000n) });
  assert.deepEqual(parseTime('3억 년 전', EARTH), bc);
  assert.deepEqual(parseTime('3억 년전쯤', EARTH), bc);
  assert.equal(formatAt(bc.lo, EARTH, 2), '기원전 300000000년 1월 1일');
  assert.equal(formatAt(bc.hi - 1n, EARTH, 5), '기원전 300000000년 12월 31일 23시 59분 59초');
  // 큰 수의 여러 모양
  assert.equal(parseTime('3억 2000만 년', EARTH)!.lo, yearStart(320_000_000n));
  assert.equal(parseTime('3억2000만년', EARTH)!.lo, yearStart(320_000_000n));
  assert.equal(parseTime('1조 5억 년', EARTH)!.lo, yearStart(1_000_500_000_000n));
  assert.equal(parseTime('12만 년', EARTH)!.lo, yearStart(120_000n));
  assert.equal(parseTime('65,300년', EARTH)!.lo, yearStart(65_300n));
  assert.equal(parseTime('1,234만 5,678년', EARTH)!.lo, yearStart(12_345_678n));
  assert.equal(parseTime('2000만 3억 년', EARTH), null, '큰 단위는 큰 것부터');
  assert.equal(parseTime('3억 2000만 5000 3년', EARTH), null);
  assert.equal(parseTime('65,30년', EARTH), null);

  // ±10^25 나노초 근처와 10^15 년까지
  const r = rng(11);
  for (let i = 0; i < 2000; i++) {
    const y = r.signed(50);
    const s = parseTime(`${y}년`, EARTH)!;
    assert.equal(s.lo, yearStart(y));
    assert.equal(s.hi, yearStart(y + 1n));
    assert.equal(formatAt(s.lo, EARTH, 0), y >= 1n ? `${y}년` : `기원전 ${1n - y}년`);
    const t = r.signed(84);
    const text = formatAt(t, EARTH, 5);
    const back = parseTime(text, EARTH)!;
    assert.ok(back.lo <= t && t < back.hi && back.hi - back.lo === SEC, text);
  }
  const took = performance.now() - started;
  assert.ok(took < 3000, `${took}ms`);
});

test('연호: 시작한 해가 가장 늦은 앞으로 가는 연호로 적고, 그 전은 거슬러 가는 연호로 적는다', () => {
  const base = empire();
  const eras = (list: unknown[]) => {
    const r = checkCalendar({ ...base, eras: list });
    assert.ok(r.ok, r.ok ? '' : r.reason);
    return r.data;
  };
  const y100 = empireStart(100n);
  const y1000 = empireStart(1000n);
  // 100년 중간에 시작해도 100년 전체가 개항 1년이다. 거슬러 가는 연호는 시작이 없으면 가장 이른 앞으로 가는 연호의 해가 기준이다.
  const cal = eras([
    { name: '개항', start: String(y100 + 5n * DAY), direction: 1 },
    { name: '신력', start: String(y1000), direction: 1 },
    { name: '개항 전', direction: -1 },
  ]);
  assert.equal(formatAt(y100, cal, 0), '개항 1년');
  assert.equal(formatAt(y100 - 1n, cal, 0), '개항 전 1년');
  assert.equal(formatAt(0n, cal, 0), '개항 전 99년');
  assert.equal(formatAt(y1000 - 1n, cal, 0), '개항 900년');
  assert.equal(formatAt(y1000, cal, 0), '신력 1년');
  assert.deepEqual(parseTime('개항 901년', cal), parseTime('신력 1년', cal), '겹치는 연호로 적어도 같은 해다');
  assert.equal(parseTime('개항 전 99년', cal)!.lo, 0n);
  assert.equal(parseTime('99년 전', cal)!.lo, 0n);
  // 같은 해에 시작한 연호가 둘이면 시작이 늦은 것
  const tie = eras([
    { name: '전기', start: String(y100), direction: 1 },
    { name: '후기', start: String(y100 + DAY), direction: 1 },
  ]);
  assert.equal(formatAt(y100, tie, 0), '후기 1년');
  // 거슬러 가는 연호가 시작을 가지면 그 해가 기준이고, 기준과 앞으로 가는 연호 사이는 연호 없이 적는다
  const own = eras([
    { name: '개항', start: String(y100), direction: 1 },
    { name: '옛날', start: String(empireStart(50n)), direction: -1 },
  ]);
  assert.equal(formatAt(empireStart(49n), own, 0), '옛날 1년');
  assert.equal(formatAt(empireStart(50n), own, 0), '50년');
  assert.equal(formatAt(y100, own, 0), '개항 1년');
  // 시작이 없는 앞으로 가는 연호는 원년부터다. 그 전에 다른 연호가 없으면 0년, -1년 으로 적는다
  const noStart = eras([{ name: '제국력', direction: 1 }]);
  assert.equal(formatAt(0n, noStart, 0), '제국력 1년');
  assert.equal(formatAt(-1n, noStart, 0), '0년');
  assert.equal(formatAt(empireStart(-1n), noStart, 0), '-1년');
  assert.deepEqual(parseTime('-1년', noStart), { lo: empireStart(-1n), hi: empireStart(0n) });
});

// ---------------------------------------------------------------------------------------------------------------
// 무작위 달력

// 서로의 앞부분인 이름('봄달'과 '봄달빛', '첫'과 '첫 달', '가'와 '가 1', '왕국'과 '왕국 이전')을 일부러 넣었다.
const MONTH_POOL = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월', '13월', '봄달', '봄달빛', '첫', '첫 달', '서리달', '가', '가 1'];
const UNIT_POOL = ['시', '분', '초', '각', '푼', '찰나', '틱', '숨'];
const ERA_POOL = ['제국력', '신력', '개항', '왕국', '왕국 이전', '대붕괴 후', '기원후', '기원전'];
const INTERVALS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 100, 128, 400, 1000];

function randomCalendar(r: Rng): CalendarData {
  for (;;) {
    const months = r.take(MONTH_POOL, r.int(1, 14)).map((name) => ({ name, days: r.int(1, 40) }));
    const day = r.take(UNIT_POOL, r.int(1, 4)).map((name) => ({ name, count: r.int(1, 100) }));
    const secondNs = r.pick(['1', '7', '1000', '1000000000', String(r.int(1, 2 ** 31 - 1))]);
    const epoch = r.signed(72);
    const leap: { rule: string; month: number; days: number }[] = [];
    for (let i = r.int(0, 2); i > 0; i--) {
      const terms = r.take(INTERVALS, r.int(1, 3)).map((n) => (r.int(0, 2) === 0 ? '!' : '') + n);
      leap.push({ rule: terms.join(','), month: r.int(1, months.length), days: 1 });
    }
    const eras: { name: string; start?: string; direction: 1 | -1 }[] = [];
    let back = false;
    for (const name of r.take(ERA_POOL, r.int(0, 3))) {
      const direction: 1 | -1 = !back && r.int(0, 2) === 0 ? -1 : 1;
      if (direction === -1) back = true;
      const era: { name: string; start?: string; direction: 1 | -1 } = { name, direction };
      if (r.int(0, 3) > 0) era.start = String(epoch + r.signed(r.pick([40, 64, 80])));
      eras.push(era);
    }
    const checked = checkCalendar({ name: '무작위 달력', epoch: String(epoch), secondNs, day, months, leap, eras });
    if (checked.ok) return checked.data;
  }
}

const show = (cal: CalendarData) => JSON.stringify(cal);

test('무작위 달력과 무작위 시각에서 parse(format(t)) 는 t 를 그 단위로 내린 구간이다', () => {
  const r = rng(2026);
  let checks = 0;
  for (let k = 0; k < 150; k++) {
    const cal = randomCalendar(r);
    const epoch = BigInt(cal.epoch);
    const times = [0n, epoch, epoch - 1n, epoch + 1n, r.signed(84), r.signed(84), r.signed(64), epoch + r.signed(48), epoch + r.signed(56)];
    for (const e of cal.eras ?? []) if (e.start) times.push(BigInt(e.start), BigInt(e.start) - 1n);
    for (const t of times) {
      let outer = { lo: t - (1n << 200n), hi: t + (1n << 200n) };
      for (let d = 0; d <= maxDepth(cal); d++) {
        const text = formatAt(t, cal, d);
        const s = parseTime(text, cal);
        if (!s) assert.fail(`읽지 못함: ${text} / t=${t} d=${d} / ${show(cal)}`);
        if (!(s.lo <= t && t < s.hi)) assert.fail(`구간 밖: ${text} / t=${t} [${s.lo}, ${s.hi}) / ${show(cal)}`);
        // [lo, hi) 는 같은 글이 되는 가장 큰 구간이다(곧 그 단위 하나다)
        assert.equal(formatAt(s.lo, cal, d), text);
        assert.equal(formatAt(s.hi - 1n, cal, d), text);
        assert.notEqual(formatAt(s.lo - 1n, cal, d), text);
        assert.notEqual(formatAt(s.hi, cal, d), text);
        assert.ok(outer.lo <= s.lo && s.hi <= outer.hi, '작은 단위는 큰 단위 안에 있다');
        outer = s;
        assert.deepEqual(parseTime(formatSpan(s.lo, s.hi, cal), cal), s);
        checks++;
      }
    }
    const sample = exampleText(cal);
    assert.ok(parseTime(sample, cal), `${sample} / ${show(cal)}`);
  }
  assert.ok(checks > 5000, String(checks));
});

/** 윤년 규칙을 글 그대로 다시 풀어 해의 날 수를 낸다. 모듈의 주기 표와 따로 계산한 값이다. */
function naiveYearDays(cal: CalendarData, y: number): number {
  let days = cal.months.reduce((a, m) => a + m.days, 0);
  for (const l of cal.leap ?? []) {
    const terms = l.rule
      .split(',')
      .map((x) => ({ neg: x.startsWith('!'), n: Number(x.replace('!', '')) }))
      .sort((a, b) => b.n - a.n);
    const hit = terms.find((t) => ((y % t.n) + t.n) % t.n === 0);
    if (hit && !hit.neg) days += l.days;
  }
  return days;
}

test('무작위 달력에서 해의 처음은 해를 하나씩 더해 간 값과 같다(-400년에서 400년)', () => {
  const r = rng(99);
  for (let k = 0; k < 60; k++) {
    const cal = randomCalendar(r);
    const dayNs = cal.day.reduce((a, u) => a * BigInt(u.count), BigInt(cal.secondNs));
    const starts = new Map<number, bigint>([[1, BigInt(cal.epoch)]]);
    for (let y = 1; y <= 400; y++) starts.set(y + 1, starts.get(y)! + BigInt(naiveYearDays(cal, y)) * dayNs);
    for (let y = 0; y >= -400; y--) starts.set(y, starts.get(y + 1)! - BigInt(naiveYearDays(cal, y)) * dayNs);
    for (let y = -400; y <= 400; y++) {
      const s = parseTime(`${y}년`, cal);
      assert.deepEqual(s, { lo: starts.get(y)!, hi: starts.get(y + 1)! }, `${y}년 / ${show(cal)}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 자료 검사

const good = (): Record<string, any> => ({
  name: '제국력',
  epoch: '0',
  secondNs: '1000000000',
  day: [
    { name: '시', count: 24 },
    { name: '분', count: 60 },
  ],
  months: [
    { name: '1월', days: 30 },
    { name: '2월', days: 30 },
    { name: '3월', days: 30 },
  ],
  leap: [{ rule: '4,!100,400', month: 2, days: 1 }],
  eras: [
    { name: '제국력', start: '0', direction: 1 },
    { name: '제국 이전', direction: -1 },
  ],
});

test('달력 자료 검사: 틀린 자료는 영어 이유와 함께 거절한다', () => {
  assert.ok(checkCalendar(good()).ok);
  const cases: [string, (d: Record<string, any>) => void][] = [
    ['이름이 빔', (d) => (d.name = '  ')],
    ['이름이 없음', (d) => delete d.name],
    ['epoch 가 수', (d) => (d.epoch = 0)],
    ['epoch 가 소수 글자', (d) => (d.epoch = '1.5')],
    ['epoch 가 빈 글자', (d) => (d.epoch = '')],
    ['secondNs 가 0', (d) => (d.secondNs = '0')],
    ['secondNs 가 음수', (d) => (d.secondNs = '-5')],
    ['secondNs 가 수', (d) => (d.secondNs = 1000)],
    ['day 가 빔', (d) => (d.day = [])],
    ['day 의 count 가 0', (d) => (d.day[0].count = 0)],
    ['day 의 count 가 정수가 아님', (d) => (d.day[1].count = 1.5)],
    ['day 의 이름이 빔', (d) => (d.day[0].name = '')],
    ['day 의 이름이 숫자로 시작', (d) => (d.day[0].name = '1각')],
    ['months 가 빔', (d) => (d.months = [])],
    ['months 의 days 가 0', (d) => (d.months[1].days = 0)],
    ['months 의 이름이 겹침', (d) => (d.months[1].name = '1월')],
    ['months 의 이름에 쯤', (d) => (d.months[1].name = '2월쯤')],
    ['months 의 이름에 겹친 빈칸', (d) => (d.months[1].name = '둘째  달')],
    ['윤년 규칙을 읽지 못함', (d) => (d.leap[0].rule = 'every 4')],
    ['윤년 규칙에 빈 항', (d) => (d.leap[0].rule = '4,,100')],
    ['윤년 규칙에 0', (d) => (d.leap[0].rule = '0')],
    ['윤년 규칙에 같은 간격', (d) => (d.leap[0].rule = '4,!4')],
    ['윤년 규칙이 글이 아님', (d) => (d.leap[0].rule = 4)],
    ['윤년의 달이 범위 밖', (d) => (d.leap[0].month = 4)],
    ['윤년의 달이 0', (d) => (d.leap[0].month = 0)],
    ['윤년의 days 가 2', (d) => (d.leap[0].days = 2)],
    ['윤년 주기가 100000 을 넘음', (d) => (d.leap[0].rule = '4,!100,400,99991')],
    ['윤년 주기가 여러 규칙을 합쳐 100000 을 넘음', (d) => d.leap.push({ rule: '997', month: 1, days: 1 }, { rule: '991', month: 3, days: 1 })],
    ['윤년이 목록이 아님', (d) => (d.leap = { rule: '4', month: 2, days: 1 })],
    ['연호 이름이 빔', (d) => (d.eras[0].name = '')],
    ['연호 이름이 겹침', (d) => (d.eras[1].name = '제국력')],
    ['연호 이름이 숫자로 시작', (d) => (d.eras[0].name = '2공화국')],
    ['연호 방향이 0', (d) => (d.eras[0].direction = 0)],
    ['연호 방향이 글자', (d) => (d.eras[0].direction = '1')],
    ['연호 시작이 10진 글자가 아님', (d) => (d.eras[0].start = 'abc')],
    ['연호 시작이 수', (d) => (d.eras[0].start = 5)],
    ['거슬러 가는 연호가 둘', (d) => d.eras.push({ name: '고대', direction: -1 })],
    ['모르는 칸', (d) => (d.color = 'red')],
    ['합친 뒤 남은 base 칸', (d) => (d.base = 'earth')],
    ['달에 모르는 칸', (d) => (d.months[0].note = '겨울')],
  ];
  for (const [name, change] of cases) {
    const d = good();
    change(d);
    const r = checkCalendar(d);
    assert.equal(r.ok, false, name);
    // 이유는 AI 가 읽는 영어 문장이다. 사람이 적은 이름이 섞일 수는 있다
    if (!r.ok) assert.match(r.reason, /^[A-Z][a-z]* [a-z]/, name);
  }
  for (const v of [null, undefined, [], 'earth', 5]) assert.equal(checkCalendar(v).ok, false);
});

test('달력 자료 검사는 고르게 한 사본을 준다', () => {
  const d = good();
  d.epoch = '-007';
  d.leap[0].rule = ' 4 , !100 ,400';
  d.eras = null;
  const r = checkCalendar(d);
  assert.ok(r.ok);
  assert.equal(r.data.epoch, '-7');
  assert.equal(r.data.leap![0].rule, '4,!100,400');
  assert.ok(!('eras' in r.data));
  assert.notEqual(r.data.months, d.months, '사본이다');
  const noStart = checkCalendar({ ...good(), eras: [{ name: '제국력', start: null, direction: 1 }] });
  assert.ok(noStart.ok);
  assert.deepEqual(noStart.data.eras, [{ name: '제국력', direction: 1 }]);
  const e = checkCalendar(EARTH);
  assert.ok(e.ok);
  assert.deepEqual(e.data, EARTH);
  assert.ok(Object.isFrozen(EARTH) && Object.isFrozen(EARTH.months[1]), '내장 지구 달력은 얼려 둔다');
  assert.throws(() => formatAt(0n, { ...EARTH, months: [] }, 0), /The calendar data is wrong/);
});

test('withBase: 지구 달력을 바탕으로 바꿀 칸만 덮는다', () => {
  const merged = withBase(EARTH, { base: 'earth', name: '화성 달력', epoch: '5' });
  assert.ok(!('base' in merged));
  assert.equal(merged.name, '화성 달력');
  assert.equal(merged.months, EARTH.months);
  const r = checkCalendar(merged);
  assert.ok(r.ok);
  const mars = r.data;
  assert.deepEqual(parseTime('1년', mars), { lo: 5n, hi: 5n + 365n * DAY });
  // 기원후의 시작은 지구 달력의 원년 그대로라, 이 달력의 1년은 기원후 1970년이다. 이름을 빼면 다른 해로 읽히므로 붙여 보인다.
  assert.equal(formatAt(5n, mars, 0), '기원후 1970년');
  assert.deepEqual(parseTime('기원후 1970년', mars), { lo: 5n, hi: 5n + 365n * DAY });
  // null 은 바탕의 칸을 지운다
  const plain = checkCalendar(withBase(EARTH, { eras: null, leap: null }));
  assert.ok(plain.ok);
  assert.ok(!('eras' in plain.data) && !('leap' in plain.data));
  assert.equal(formatAt(EPOCH - 1n, plain.data, 0), '0년');
  assert.equal(EARTH.name, '지구 달력', '바탕은 그대로다');
});

// ---------------------------------------------------------------------------------------------------------------
// 글

test('읽을 때 쯤과 ? 와 겹친 빈칸은 무시한다', () => {
  const want = parseTime('1999년 3월', EARTH);
  assert.ok(want);
  for (const text of ['1999년 3월쯤', '1999년쯤 3월?', '  1999년   3월 ', '1999 년 3월', '1999년3월', '?1999년 3월??', '1999년\t3월']) {
    assert.deepEqual(parseTime(text, EARTH), want, text);
  }
});

test('읽지 못하는 글은 null 이다', () => {
  for (const text of [
    '둘째 날 아침',
    '1999년 13월',
    '1999년 2월 30일',
    '1999년 4월 31일',
    '',
    '쯤',
    '3월 4일',
    '1999',
    '1999년 4일',
    '1999년 3월 4일 24시',
    '1999년 3월 4일 5분',
    '1999년 3월 4일 1시 60분',
    '1999년 3월 0일',
    '기원전 0년',
    '기원전 -5년',
    '-5년 전',
    '기원후 0년',
    '기원전 3억 년 전',
    '1999년 3월 4일 아침',
    '제국력 1999년',
  ]) {
    assert.equal(parseTime(text, EARTH), null, text);
  }
  const cal = empire();
  assert.equal(parseTime('제국력 0년', cal), null);
  assert.equal(parseTime('제국력 -3년', cal), null);
  assert.ok(parseTime('-3년', cal), '연호 없이 적은 해는 음수도 된다');
});

test('formatSpan: 단위 하나와 꼭 맞으면 그 글, 아니면 처음 ~ 끝', () => {
  for (const text of ['1999년', '1999년 3월', '1999년 3월 4일', '1999년 3월 4일 5시', '기원전 1년 2월 29일', '1999년 12월 31일 23시 59분 59초']) {
    const s = parseTime(text, EARTH)!;
    assert.equal(formatSpan(s.lo, s.hi, EARTH), text);
  }
  assert.equal(formatSpan(0n, 2n * DAY, EARTH), '1970년 1월 1일 0시 0분 0초 ~ 1970년 1월 3일 0시 0분 0초');
  assert.equal(formatSpan(1n, DAY, EARTH), '1970년 1월 1일 0시 0분 0초 ~ 1970년 1월 2일 0시 0분 0초');
});

test('formatGap: 큰 단위부터 대강의 길이를 적는다', () => {
  const year = 365n * DAY;
  const hour = 3600n * SEC;
  assert.equal(formatGap(300_000_000n * year, EARTH), '≈ 3억 년');
  assert.equal(formatGap(12_000n * year, EARTH), '≈ 1.2만 년');
  assert.equal(formatGap(12_345n * year, EARTH), '≈ 1.2만 년');
  assert.equal(formatGap(12_500n * year, EARTH), '≈ 1.3만 년', '반은 올린다');
  assert.equal(formatGap(99_999_999n * year, EARTH), '≈ 1억 년');
  assert.equal(formatGap(9_999n * year + 200n * DAY, EARTH), '≈ 1만 년');
  assert.equal(formatGap(1_500_000_000_000n * year, EARTH), '≈ 1.5조 년');
  assert.equal(formatGap(40n * year, EARTH), '≈ 40년');
  assert.equal(formatGap(40n * year + 182n * DAY, EARTH), '≈ 40년');
  assert.equal(formatGap(40n * year + 183n * DAY, EARTH), '≈ 41년');
  assert.equal(formatGap(40n * DAY, EARTH), '≈ 40일');
  assert.equal(formatGap(6n * hour, EARTH), '≈ 6시간');
  assert.equal(formatGap(30n * 60n * SEC, EARTH), '≈ 30분');
  assert.equal(formatGap(59n * SEC, EARTH), '≈ 59초');
  assert.equal(formatGap(0n, EARTH), '≈ 0초');
  // 한 해가 3만 일인 달력: 날로 적는 길이도 만 단위가 된다. 하루의 단위가 '시' 가 아니면 '간' 을 붙이지 않는다.
  const odd = checkCalendar({ ...good(), day: [{ name: '각', count: 10 }, { name: '푼', count: 100 }], months: [{ name: '긴 달', days: 30000 }], leap: null });
  assert.ok(odd.ok);
  assert.equal(formatGap(3n * 100n * SEC, odd.data), '≈ 3각');
  assert.equal(formatGap(20_000n * 1000n * SEC, odd.data), '≈ 2만 일');
  assert.equal(formatGap(15_000n * 100n * SEC, odd.data), '≈ 1500일');
});

test('exampleText: 그 달력의 모양 보기이고 다시 읽힌다', () => {
  assert.equal(exampleText(EARTH), '1999년 3월 4일');
  assert.deepEqual(parseTime(exampleText(EARTH), EARTH), { lo: utc(1999, 2, 4), hi: utc(1999, 2, 5) });
  const cal = empire();
  assert.equal(exampleText(cal), '제국력 1년 3월 4일');
  assert.equal(parseTime(exampleText(cal), cal)!.lo, 63n * DAY);
  const short = checkCalendar({ ...good(), months: [{ name: '긴 달', days: 3 }, { name: '짧은 달', days: 2 }], leap: null, eras: null });
  assert.ok(short.ok);
  assert.equal(exampleText(short.data), '1년 짧은 달 2일');
  assert.ok(parseTime(exampleText(short.data), short.data));
});

test('같은 입력에서 같은 결과가 나온다', () => {
  const run = () => {
    const r = rng(5);
    const out: string[] = [];
    for (let k = 0; k < 20; k++) {
      const cal = randomCalendar(r);
      const copy = JSON.parse(JSON.stringify(cal)) as CalendarData;
      for (let i = 0; i < 5; i++) {
        const t = r.signed(80);
        const d = r.int(0, maxDepth(cal));
        const text = formatAt(t, cal, d);
        assert.equal(formatAt(t, copy, d), text, '같은 내용의 다른 객체도 같다');
        const s = parseTime(text, copy)!;
        out.push(text, String(s.lo), String(s.hi), formatSpan(s.lo, s.hi + 1n, cal), formatGap(t < 0n ? -t : t, cal), exampleText(cal));
      }
    }
    return out;
  };
  assert.deepEqual(run(), run());
});
