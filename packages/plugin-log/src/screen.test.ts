// 로그 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(트리의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답하고, 파일은 코어의 WorkFiles 로 작업에 넣는다. 호스트의 readFile 은 넣은 바이트로 답한다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { WorkFiles } from '../../core/src/files/files.ts';
import { ok, world, type World } from '../../../tests/conformance/helpers.ts';
import { log } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  textContent = '';
  value = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_m, x: string) => x.toUpperCase())] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  removeEventListener() {}
  closest() { return null; }
  focus() {}
}

/** 화면의 vm 안에서 만든 값은 다른 realm 의 객체라 deepEqual 이 같다고 보지 않는다. JSON 으로 옮겨 견준다. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.children.map(text).join('') : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

/** 작업 폴더의 파일처럼 호스트가 주는 Blob. 바이트를 그대로 들고 slice 와 arrayBuffer 만 한다. */
class FakeBlob {
  constructor(private bytes: Uint8Array) {}
  get size() { return this.bytes.length; }
  slice(a = 0, b = this.bytes.length) { return new FakeBlob(this.bytes.subarray(a, b)); }
  // Buffer 의 slice 는 복사하지 않으므로 new Uint8Array 로 그 부분만 복사한다
  async arrayBuffer() { return new Uint8Array(this.bytes).buffer; }
}

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-log-screen-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;

type ReadMode = 'dataUrl' | 'blob' | 'large';
/**
 * edit 가 거짓이면 읽기만 하는 호스트 연결이다. read 는 호스트가 원본을 주는 방법이다: dataUrl(DB 의 크지 않은 파일), blob(작업 폴더의 파일),
 * large(DB 의 큰 파일이라 원본을 주지 않고 줄인 글만 준다). clock 을 주면 화면의 performance.now 가 된다.
 */
async function setup(opts: { edit?: boolean; caps?: Record<string, unknown>; read?: ReadMode; clock?: () => number } = {}) {
  const edit = opts.edit ?? true;
  const sent: any[] = [];
  const shared: any[] = [];
  const picks: any[] = [];
  const calls: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  const w = await world('sqlite::memory:', [log]);
  const bytesOf = new Map<string, Uint8Array>();
  /** 사람이 고르거나 끌어다 놓은 파일. 코어의 같은 경로로 작업에 넣는다. */
  const addWorkFile = async (data: string | Uint8Array, name: string) => {
    fileCount += 1;
    const p = path.join(fileDir, `${fileCount}.bin`);
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    fs.writeFileSync(p, bytes);
    const f = (await new WorkFiles(w.engine, w.reads).add(w.human, p, name)).file;
    bytesOf.set(f.id, bytes);
    return { ok: true, file: { id: f.id, kind: f.kind, mediaType: f.mediaType, bytes: f.bytes, fileName: f.fileName, large: f.large, location: 'db' } };
  };
  let nextPick: { data: string | Uint8Array; name: string } | null = null;
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  const tokens = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human);
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit, selection: edit, conceptSelection: edit, files: { maxBytes: 1e9, largeBytes: 1e7, addFile: true, download: true }, ...(opts.caps ?? {}) }),
    shareSelection: async (p) => (shared.push(p), { ok: true, selection: `sel${shared.length}` }),
    setPick: async (p) => (picks.push(p), { ok: true }),
    applyOperation: async (req) => (sent.push(req.steps), w.engine.apply(w.human, { requestId: `ui-${sent.length}`, ...req })),
    pickFile: async () => {
      // 고를 파일은 한 번만 쓴다. 그 다음 고르기는 사람이 창을 닫은 것이다
      const next = nextPick;
      nextPick = null;
      return next ? addWorkFile(next.data, next.name) : { ok: false, cancelled: true };
    },
    addFile: async (p) => addWorkFile(new Uint8Array(await p.data.arrayBuffer()), p.name),
    readFile: async (p) => {
      const bytes = bytesOf.get(p.file);
      if (!bytes) return { ok: false, error: 'TARGET_NOT_FOUND', summary: `no ${p.file}` };
      const mode = opts.read ?? 'dataUrl';
      if (mode === 'large' && p.original) return { ok: false, error: 'RESOURCE_LIMIT', summary: 'large' };
      if (mode === 'large') return { ok: true, text: Buffer.from(bytes).toString('utf8').slice(0, 20000) };
      if (mode === 'blob') return { ok: true, blob: new FakeBlob(bytes) };
      return { ok: true, dataUrl: `data:text/plain;base64,${Buffer.from(bytes).toString('base64')}` };
    },
    undo: async () => ({ ok: true }),
    redo: async () => ({ ok: true }),
  };
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(msg);
      return;
    }
    calls.push(msg.method as string);
    const id = msg.id;
    last = answers[msg.method as string](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const docListeners = new Map<string, (e: unknown) => unknown>();
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    TextDecoder,
    atob,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    ...(opts.clock ? { performance: { now: opts.clock } } : {}),
    document: {
      documentElement: { lang: 'en' },
      title: 'Log',
      addEventListener: (type: string, fn: (e: unknown) => unknown) => { docListeners.set(type, fn); },
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl(id === 'search' || id === 'quickSaid' ? 'input' : id.endsWith('Btn') || id.startsWith('lv') || id === 'openFile' || id === 'quickSend' ? 'button' : 'div'));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const settle = async () => {
    for (let i = 0; i < 60; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  await settle();
  const el = (id: string) => els.get(id)!;
  const rows = () => findAll(el('rows'), (e) => e.className.split(' ').includes('row'));
  const row = (ref: string) => rows().find((e) => e.dataset.ref === ref);
  const cells = (ref: string) => row(ref)!.children.map(text);
  /** 줄이나 버튼을 누르고 그 뒤의 일이 끝날 때까지 기다린다. */
  const click = async (target: FakeEl, mods: Record<string, unknown> = {}) => {
    await target.handlers.get('click')!({ stopPropagation() {}, preventDefault() {}, ...mods });
    await settle();
  };
  const refresh = async () => {
    run('refresh()');
    await settle();
  };
  const ai = async (steps: Array<{ op: string; input?: Record<string, unknown> }>) => {
    const r = ok(await w.apply(w.ai, await w.latest(), steps));
    await refresh();
    return r;
  };
  const pickNext = (data: string | Uint8Array, name: string) => { nextPick = { data, name }; };
  const doc = async (type: string, ev: unknown) => { await docListeners.get(type)?.(ev); await settle(); };
  const rendered = () => posted.filter((m) => m.event === 'rendered').map((m) => tokens.get(m.token as string));
  return { w, el, rows, row, cells, click, refresh, ai, run, settle, sent, shared, picks, calls, posted, rendered, pickNext, addWorkFile, doc };
}
type T = Awaited<ReturnType<typeof setup>>;
const close = (t: T) => t.w.storage.close();

const APP_LOG = [
  '2026-12-09 10:00:00,120 [INFO] Server started on port 8080',
  '2026-12-09 10:00:02,004 [WARN] Slow query (812 ms)',
  '2026-12-09 10:00:03,512 [ERROR] Could not connect to the database',
  'java.net.ConnectException: Connection refused',
  '    at com.example.Db.open(Db.java:42)',
  '2026-12-09 10:00:04,000 [INFO] Retrying in 5 s',
];

test('빈 로그: ready 에 rendered 를 밝히고, 그린 뒤 그 revision 의 표를 돌려준다. 비었다는 글과 정하지 않은 형식이 보인다', async () => {
  const t = await setup();
  assert.deepEqual(plain(t.posted[0]), { aic: 1, event: 'ready', rendered: true });
  await t.refresh();
  assert.deepEqual(t.rendered(), [await t.w.latest()]);
  assert.equal(t.el('empty').textContent, 'The log is empty. Open a log file, drop one here, or ask the AI to load one.');
  assert.equal(t.el('fmt').textContent, 'Format: not set');
  assert.equal(t.el('openFile').hidden, false);
  assert.equal(t.el('menuBtn').hidden, false);
  await close(t);
});

test('AI 가 더한 줄과 형식: 형식이 없으면 줄 그대로 보이고, format.set 뒤에는 시각과 수준이 칸에 들고 오류와 경고 줄, 이어 붙은 줄이 표시된다', async () => {
  const t = await setup();
  await t.ai([{ op: 'line.append', input: { lines: APP_LOG } }]);
  assert.equal(t.el('viewport').className, 'raw');
  assert.deepEqual(t.cells('a3'), ['3', '', '', APP_LOG[2]]);
  assert.equal(t.el('count').textContent, '6 lines');
  await t.ai([{ op: 'format.set', input: { preset: 'space-date', join: true } }]);
  assert.equal(t.el('fmt').textContent, 'Format: space-date');
  assert.equal(t.el('viewport').className, '');
  assert.deepEqual(t.cells('a3'), ['3', '2026-12-09 10:00:03,512', 'error', 'Could not connect to the database']);
  assert.equal(t.row('a3')!.className, 'row lv-error added');
  assert.equal(t.row('a2')!.className, 'row lv-warn added');
  assert.equal(t.row('a4')!.className, 'row lv-error cont added');
  assert.equal(t.row('a1')!.className, 'row lv-info added');
  // 개념을 읽을 때마다(조작 둘) 그 revision 을 그렸다고 알린다
  assert.equal(t.rendered().length, 2);
  await close(t);
});

test('찾기와 수준 버튼: 찾는 글이 든 항목만, error 를 누르면 오류 항목과 그 이어 붙은 줄만 보인다. 저장하는 조작은 없다', async () => {
  const t = await setup();
  await t.ai([{ op: 'line.append', input: { lines: APP_LOG } }, { op: 'format.set', input: { preset: 'space-date', join: true } }]);
  await t.click(t.el('lvError'));
  assert.equal(t.el('lvError').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['a3', 'a4', 'a5']);
  assert.equal(t.el('count').textContent, '3 of 6 lines');
  await t.click(t.el('lvWarn'));
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['a2', 'a3', 'a4', 'a5']);
  await t.click(t.el('lvError'));
  await t.click(t.el('lvWarn'));
  t.el('search').value = 'REFUSED';
  await t.el('search').handlers.get('input')!({});
  await t.settle();
  // 찾는 글이 이어 붙은 줄에 있으면 그 항목 전체가 보인다
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['a3', 'a4', 'a5']);
  t.el('search').value = 'nothing like this';
  await t.el('search').handlers.get('input')!({});
  await t.settle();
  assert.equal(t.el('empty').textContent, 'No line matches.');
  assert.deepEqual(t.sent, []);
  await close(t);
});

test('파일 열기: 고른 파일을 화면이 먼저 읽어 줄 수와 끝 줄을 세고 log.load 하나로 저장한다. 그 뒤 AI 가 더한 줄은 파일의 줄 뒤에 이어진다', async () => {
  const t = await setup();
  await t.refresh();
  t.pickNext(`${APP_LOG.join('\n')}\n`, 'app.log');
  await t.click(t.el('openFile'));
  assert.equal(t.calls.filter((c) => c === 'pickFile').length, 1);
  assert.equal(t.sent.length, 1);
  const [step] = t.sent[0];
  assert.equal(step.op, 'log.load');
  assert.deepEqual(plain([step.input.lines, step.input.tail]), [6, APP_LOG]);
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']);
  assert.deepEqual(t.cells('f2'), ['2', '', '', APP_LOG[1]]);
  // 사람이 열었으니 옛 파일을 다시 읽지 않는다. readFile 은 한 번이다
  assert.equal(t.calls.filter((c) => c === 'readFile').length, 1);
  await t.ai([{ op: 'line.append', input: { lines: ['2026-12-09 10:00:05,000 [INFO] connected'] } }]);
  assert.deepEqual(t.rows().map((r) => r.dataset.ref).slice(-2), ['f6', 'a1']);
  assert.equal(t.calls.filter((c) => c === 'readFile').length, 1);
  // 고르는 창을 닫으면 아무것도 하지 않는다
  await t.click(t.el('openFile'));
  assert.equal(t.sent.length, 1);
  await close(t);
});

test('끌어다 놓은 파일도 addFile 로 작업에 넣고 같은 log.load 하나로 연다. AI 가 log.load 한 파일은 화면이 개념을 보고 읽는다', async () => {
  const t = await setup();
  await t.refresh();
  const data = new TextEncoder().encode('one\ntwo\n');
  await t.doc('drop', { preventDefault() {}, dataTransfer: { types: ['Files'], files: [{ name: 'drop.txt', arrayBuffer: async () => data.buffer }] } });
  assert.deepEqual([t.calls.includes('addFile'), t.sent.length, t.sent[0][0].op, t.sent[0][0].input.lines], [true, 1, 'log.load', 2]);
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['f1', 'f2']);
  const other = await t.addWorkFile('x1\nx2\nx3', 'other.log');
  await t.ai([{ op: 'log.load', input: { file: other.file.id } }]);
  assert.deepEqual(t.rows().map((r) => r.dataset.ref), ['f1', 'f2', 'f3']);
  assert.deepEqual(t.cells('f3'), ['3', '', '', 'x3']);
  await close(t);
});

test('20,000 줄 한도: 파일의 마지막 20,000 줄을 보이고 몇 줄 가운데인지 알린다. 줄 번호는 파일의 번호 그대로다', async () => {
  const t = await setup();
  await t.refresh();
  const lines = Array.from({ length: 20050 }, (_, i) => `2026-12-09T10:00:00Z INFO request ${i + 1}`);
  t.pickNext(lines.join('\n'), 'big.log');
  await t.click(t.el('openFile'));
  assert.equal(t.sent[0][0].input.lines, 20050);
  assert.equal(t.sent[0][0].input.tail.length, 50);
  assert.equal(t.el('notice').textContent, 'Showing the last 20,000 of 20,050 lines.');
  assert.equal(t.el('count').textContent, '20,000 lines');
  assert.deepEqual(t.rows().at(-1)!.dataset.ref, 'f20050');
  assert.equal(t.run('built.refs[0]'), 'f51');
  // AI 가 더한 줄도 함께 20,000 줄 안에 든다
  await t.ai([{ op: 'line.append', input: { lines: ['tail 1', 'tail 2'] } }]);
  assert.equal(t.run('built.refs[0]'), 'f53');
  assert.equal(t.el('notice').textContent, 'Showing the last 20,000 of 20,052 lines.');
  await close(t);
});

test('작업 폴더의 16MB 넘는 파일: 끝의 16MB 만 풀고 앞부분은 줄바꿈만 세어 줄 번호를 맞춘다', async () => {
  const t = await setup({ read: 'blob' });
  await t.refresh();
  const line = (i: number) => `2026-12-09T10:00:00Z INFO ${String(i).padStart(8, '0')} ${'x'.repeat(60)}`;
  const count = 260_000; // 한 줄 약 90 바이트, 모두 약 23MB
  const big = Array.from({ length: count }, (_, i) => line(i + 1)).join('\n') + '\n';
  assert.ok(Buffer.byteLength(big) > 16 * 1024 * 1024);
  t.pickNext(big, 'huge.log');
  await t.click(t.el('openFile'));
  assert.equal(t.sent[0][0].input.lines, count);
  assert.equal(t.run('built.refs.at(-1)'), `f${count}`);
  assert.equal(t.run('built.raws.at(-1)'), line(count));
  assert.equal(t.run('built.refs[0]'), `f${count - 19999}`);
  assert.equal(t.run('built.raws[0]'), line(count - 19999));
  await close(t);
});

test('DB 의 큰 파일은 호스트가 원본을 주지 않으므로 앞부분(줄인 글)을 보이고 그렇다고 알린다', async () => {
  const t = await setup({ read: 'large' });
  await t.refresh();
  t.pickNext(APP_LOG.join('\n'), 'big.log');
  await t.click(t.el('openFile'));
  assert.equal(t.sent[0][0].input.lines, undefined, '앞부분만 읽었으니 줄 수를 보내지 않는다');
  assert.equal(t.el('notice').textContent, 'This file is large, so the screen shows only its first part.');
  assert.equal(t.rows().length, 6);
  await close(t);
});

test('줄 고르기: 그냥 누르면 한 줄, Ctrl 은 더하고 빼며, Shift 는 범위다. Enter 로 고른 줄과 말을 shareSelection 으로 보낸다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  await t.refresh();
  t.pickNext(APP_LOG.join('\n'), 'app.log');
  await t.click(t.el('openFile'));
  await t.ai([{ op: 'line.append', input: { lines: ['2026-12-09 10:00:05,000 [ERROR] again'] } }, { op: 'format.set', input: { preset: 'space-date', join: true } }]);
  await t.click(t.row('f3')!);
  assert.equal(t.el('quickTalk').hidden, false);
  assert.equal(t.el('quickCount').textContent, 'Line 3');
  assert.equal(t.row('f3')!.className.includes('picked'), true);
  await t.click(t.row('f5')!, { shiftKey: true });
  assert.deepEqual(plain(t.run('picked')), ['f3', 'f4', 'f5']);
  await t.click(t.row('a1')!, { ctrlKey: true });
  await t.click(t.row('f4')!, { ctrlKey: true });
  assert.deepEqual(plain(t.run('picked')), ['f3', 'f5', 'a1']);
  assert.equal(t.el('quickCount').textContent, '3 lines selected');
  // 고르기만 한 것도 호스트에 알린다
  const pick = t.picks.at(-1);
  assert.deepEqual(plain(pick.payload.lines.map((x: { ref: string }) => x.ref)), ['f3', 'f5', 'a1']);
  t.el('quickSaid').value = 'why did it fail?';
  await t.el('quickSaid').handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
  await t.settle();
  assert.equal(t.shared.length, 1);
  const s = t.shared[0];
  const fileId = t.sent[0][0].input.file;
  assert.deepEqual(plain([s.role, s.said, s.payload.format, s.payload.file, s.records]), ['change', 'why did it fail?', 'aic.log/selection-1', fileId, ['lg1', 'lc1']]);
  assert.deepEqual(plain(s.payload.lines), [
    { ref: 'f3', raw: APP_LOG[2], rec: 'lg1' },
    { ref: 'f5', raw: APP_LOG[4], rec: 'lg1' },
    { ref: 'a1', raw: '2026-12-09 10:00:05,000 [ERROR] again', rec: 'lc1' },
  ]);
  assert.equal(t.el('quickSaid').value, '');
  // 같은 줄 하나를 다시 누르면 풀린다. Esc 도 푼다
  await t.click(t.row('f3')!);
  await t.click(t.row('f3')!);
  assert.deepEqual(plain(t.run('picked')), []);
  assert.equal(t.el('quickTalk').hidden, true);
  // 고른 줄의 설명은 코어가 논리의 describeSelection 으로 만든다
  const read = await t.w.concept(t.w.ai);
  assert.ok(read);
  assert.deepEqual(t.sent.length, 1, '고르기와 보내기는 조작을 저장하지 않는다');
  await close(t);
});

test('긴 줄과 많은 줄을 골라도 선택 내용은 48KB 안이다. 줄마다 앞 500자만 싣고 남은 줄의 수는 more 로 보낸다', async () => {
  const t = await setup();
  await t.ai([{ op: 'line.append', input: { lines: Array.from({ length: 300 }, (_, i) => `${i} ${'y'.repeat(1500)}`) } }]);
  t.run('picked = built.refs.slice()');
  t.run('render()');
  await t.settle();
  t.el('quickSaid').value = 'all of these';
  await t.click(t.el('quickSend'));
  const p = t.shared[0].payload;
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 48 * 1024, String(Buffer.byteLength(JSON.stringify(p))));
  assert.ok(p.lines.every((x: { raw: string }) => x.raw.length <= 500));
  assert.equal(p.lines.length + p.more, 300);
  await close(t);
});

test('모두 지우기는 메뉴 안에 있고 한 번 더 묻는다. [Clear] 만 log.clear 하나를 보내고 [Cancel] 은 아무것도 보내지 않는다', async () => {
  const t = await setup();
  await t.ai([{ op: 'line.append', input: { lines: ['a', 'b'] } }]);
  const menuButton = (label: string) => findAll(t.el('menu'), (e) => e.tag === 'button' && text(e) === label)[0];
  await t.click(t.el('menuBtn'));
  assert.equal(t.el('menu').hidden, false);
  await t.click(menuButton('Clear all'));
  assert.match(text(t.el('menu')), /Clear all lines from this screen\? The file stays in the work files\./);
  await t.click(menuButton('Cancel'));
  assert.equal(t.el('menu').hidden, true);
  assert.deepEqual(t.sent, []);
  await t.click(t.el('menuBtn'));
  await t.click(menuButton('Clear all'));
  await t.click(menuButton('Clear'));
  assert.deepEqual(plain(t.sent), [[{ op: 'log.clear', input: {} }]]);
  assert.equal(t.rows().length, 0);
  await close(t);
});

test('읽기만 하는 보기: 파일 열기, 메뉴, 말할 칸이 없고 줄을 눌러도 보내지 않는다', async () => {
  const t = await setup({ edit: false });
  await t.ai([{ op: 'line.append', input: { lines: ['a'] } }]);
  assert.equal(t.el('openFile').hidden, true);
  assert.equal(t.el('menuBtn').hidden, true);
  await t.click(t.row('a1')!);
  assert.equal(t.el('quickTalk').hidden, true);
  await close(t);
});

test('호스트가 language "ko" 를 주면 화면 글이 한국어다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  await t.ai([{ op: 'line.append', input: { lines: ['a', 'b'] } }]);
  assert.equal(t.el('fmt').textContent, '형식: 정하지 않음');
  assert.equal(t.el('count').textContent, '2줄');
  assert.equal(t.el('search').getAttribute('placeholder'), '찾기');
  await close(t);
});

test('형식으로 모든 줄을 읽는 데 3초가 넘으면 나머지 줄은 그대로 보이고 그렇다고 알린다', async () => {
  let now = 0;
  const t = await setup({ clock: () => (now += 400) });
  await t.ai([{ op: 'line.append', input: { lines: Array.from({ length: 3000 }, (_, i) => `2026-12-09 10:00:00 ERROR line ${i + 1}`) } }, { op: 'format.set', input: { preset: 'space-date' } }]);
  assert.match(t.el('notice').textContent, /^Reading the lines with the format took too long, so lines from line \d+ on are shown as they are\.$/);
  assert.equal(t.row('a3000')!.className, 'row added');
  await close(t);
});

test('Ctrl+Z 와 Ctrl+Y 는 글 칸 밖에서만 호스트의 undo 와 redo 로 넘긴다', async () => {
  const t = await setup();
  await t.refresh();
  const key = (k: string, extra: Record<string, unknown> = {}) => t.doc('keydown', { key: k, ctrlKey: true, preventDefault() {}, target: { closest: () => null }, ...extra });
  await key('z');
  await key('y');
  await key('z', { target: { closest: () => ({}) } });
  assert.deepEqual(plain(t.calls.filter((c) => c === 'undo' || c === 'redo')), ['undo', 'redo']);
  await close(t);
});
