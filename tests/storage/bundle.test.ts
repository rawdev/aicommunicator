// 작업 하나를 건네는 zip 묶음(bundle.ts, transfer.ts 의 exportWorkBundle, rawdev 2026-11-25). zip 쓰기와 읽기의 왕복(UTF-8 이름과
// 한국어 작업 이름), 다른 도구로 열리는지(있을 때만), 묶음의 모양(README.txt, work.sqlite, outputs/)과 work.sqlite 가 보통의 작업
// 내보내기와 같은지, 결과물 파일의 이름, 안내 파일의 글, 묶음 가져오기가 그 안의 work.sqlite 를 가져온 것과 같은지, 다른 사람이 준 zip 을
// 믿지 않고 거절하는 것(암호, 모양이 틀린 zip64, work.sqlite 없음, 폴더 안의 work.sqlite, CRC, 한도를 넘게 풀리는 것, 잘린 파일, 아무 글)과 임시
// 파일을 남기지 않고 zip 안의 이름으로 파일을 만들지 않는 것을 본다. 모두 SQLite 로 돈다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { AI_ID, Auth, exportWork, exportWorkBundle, HUMAN_ID, importStorage, openStorage, TransferError, type Storage } from '../../packages/core/src/index.ts';
import { BUNDLE_LIMITS, BundleError, bundleGuide, fileKind, GUIDE_LABELS, listZip, readZipEntry, safeOutputName, writeZip, type ZipInput } from '../../packages/core/src/store/bundle.ts';
import { story, world, type World } from '../conformance/helpers.ts';
import { englishDictionary } from '../e2e/host-lang.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-bundle-test-'));
let n = 0;
const file = (name: string, ext = 'sqlite') => path.join(dir, `${(n += 1)}-${name}.${ext}`);
/** 이 시험만의 빈 폴더. 가져오기가 임시 파일을 남기지 않는지 본다. */
const emptyDir = (name: string) => fs.mkdtempSync(path.join(dir, `${name}-`));
const at = (s: number) => `2026-11-25T00:00:0${s}.000Z`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0x00, 0x7f]);
const ART_TEXT = '첫 장면의 글.\n둘째 줄.\n\n둘째 장면의 글.';
const HTML = '<!doctype html><title>안녕</title><p>디자인</p>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
const NOW = new Date('2026-11-25T12:00:00.000Z');

let source: World;
let humanKey: string;
let plain: string;
let bundle: string;
let bundleResult: Awaited<ReturnType<typeof exportWorkBundle>>;
let storyVersion: string;

/** 글 결과물 하나, 플러그인 출력 넷(이름이 위험한 것, 겹치는 것, Windows 가 막는 이름), 내용이 없는 출력 하나, 메모의 그림이 있는 작업. */
before(async () => {
  source = await world(`sqlite:${file('source')}`, [story]);
  humanKey = await new Auth(source.storage).issue(HUMAN_ID);
  storyVersion = story.manifest.version;
  const firstEnd = ART_TEXT.indexOf('\n\n');
  await source.tx(async (t) => {
    const art = await t.putBlob(ART_TEXT);
    await t.insertArtifact({
      id: 'art-1',
      medium: 'text',
      digest: art,
      generation: 'gen-1',
      scope: null,
      mapping: [
        { key: 's1', label: '첫 장면', start: 0, end: firstEnd },
        { key: 's2', label: '둘째 장면', start: firstEnd + 2, end: ART_TEXT.length },
      ],
      missing: [],
      createdBy: AI_ID,
      createdAt: at(1),
    });
    const html = await t.putBlob(HTML);
    const png = await t.putBlobBytes(PNG);
    const svg = await t.putBlob(SVG);
    const out = (id: string, fileName: string, mediaType: string, format: string, digest: string, s: number) =>
      t.insertOutput({ id, instance: 'p1', base: 'h1', format, mediaType, fileName, digest, bytes: 1, basis: null, createdBy: AI_ID, createdAt: at(s) });
    await out('out-1', '디자인.html', 'text/html; charset=utf-8', 'html', html, 2);
    await out('out-2', 'CON.png', 'image/png', 'png', png, 3);
    await out('out-3', '../..\\evil\u202egnp.svg', 'image/svg+xml; charset=utf-8', 'svg', svg, 4);
    await out('out-4', '디자인.html', 'text/html; charset=utf-8', 'html', html, 5);
    await out('out-5', 'gone.html', 'text/html; charset=utf-8', 'html', 'f'.repeat(64), 6);
    // 메모의 그림은 메모함의 것이라 outputs/ 에 넣지 않는다(작업 파일에는 든다)
    const picture = await t.putBlobBytes(Buffer.from([1, 2, 3, 4]));
    await t.putCommonRecord({ id: 'memo-pic', type: 'memo', owner: null, content: { text: '그림', external: { tool: 'x', image: { digest: picture, mediaType: 'image/png', size: 4 } } }, rev: 'h1' });
  });
  plain = file('plain');
  await exportWork(source.storage, source.documentId, plain);
  bundle = file('bundle', 'zip');
  bundleResult = await exportWorkBundle(source.storage, source.documentId, bundle, { now: NOW, tmpDir: emptyDir('export') });
});
after(async () => {
  await source?.storage.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** SQLite 파일의 모든 표. 표를 만든 때가 적히는 schema_migrations 는 버전만 본다. */
function dump(f: string): Record<string, unknown[]> {
  const db = new Database(f, { readonly: true });
  try {
    const out: Record<string, unknown[]> = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>) {
      out[name] = name === 'schema_migrations' ? db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() : db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all();
    }
    return out;
  } finally {
    db.close();
  }
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** 작업 하나의 읽기. 가져온 두 저장소를 견줄 때 쓴다. */
const readWork = (s: Storage, id: string) =>
  s.transaction(id, async (tx) => ({ outputs: await tx.outputs(), artifacts: await tx.artifacts(), records: await tx.commonRecords(), all: await tx.allRevisions(), png: await tx.blobBytes(sha(PNG)) }));

describe('zip 쓰기와 읽기', () => {
  test('UTF-8 이름과 한국어 이름, 메모리의 바이트와 디스크의 파일이 왕복하고, 이름은 UTF-8 비트를 단다', async () => {
    const big = file('big', 'bin');
    const random = randomBytes(300_000);
    fs.writeFileSync(big, Buffer.concat([random, Buffer.alloc(200_000)]));
    const zip = file('roundtrip', 'zip');
    const entries: ZipInput[] = [
      { name: 'README.txt', data: Buffer.from('안내\n', 'utf8') },
      { name: '한글 폴더/이름 😀.txt', data: Buffer.from('한글 내용'.repeat(100), 'utf8') },
      { name: 'random.bin', data: randomBytes(1000) },
      { name: 'empty.txt', data: Buffer.alloc(0) },
      { name: 'big.bin', file: big },
    ];
    const bytes = await writeZip(zip, entries, NOW);
    assert.equal(fs.statSync(zip).size, bytes);
    assert.equal(fileKind(zip), 'zip');
    const listed = await listZip(zip);
    assert.deepEqual(listed.map((e) => e.name), entries.map((e) => e.name));
    assert.equal(listed.find((e) => e.name === 'random.bin')!.method, 0, '줄지 않는 바이트는 그대로 넣는다');
    assert.equal(listed.find((e) => e.name === 'big.bin')!.method, 8);
    for (const e of entries) assert.ok((await readZipEntry(zip, e.name)).equals('data' in e ? e.data : fs.readFileSync(e.file)), e.name);
    const raw = fs.readFileSync(zip);
    assert.equal(raw.readUInt16LE(6) & 0x0800, 0x0800, '일반 목적 비트 11(UTF-8 이름)');
    assert.ok(raw.includes(Buffer.from('한글 폴더/이름 😀.txt', 'utf8')));
  });

  test('있는 파일은 덮어쓰지 않고, 묶음 하나의 한도를 넘으면 만들지 않고 파일을 남기지 않으며, 위험한 이름은 넣지 않는다', async () => {
    const zip = file('limit', 'zip');
    await assert.rejects(writeZip(zip, [{ name: 'a.bin', data: randomBytes(5000) }], NOW, { limit: 4000 }), (e: Error) => e instanceof BundleError && e.code === 'RESOURCE_LIMIT' && /the limit of one bundle/.test(e.message));
    assert.equal(fs.existsSync(zip), false);
    const big = file('limit-big', 'bin');
    fs.writeFileSync(big, randomBytes(50_000));
    await assert.rejects(writeZip(zip, [{ name: 'a.txt', data: Buffer.from('a') }, { name: 'b.bin', file: big }], NOW, { limit: 20_000 }), (e: Error) => e instanceof BundleError && /the limit of one bundle/.test(e.message));
    assert.equal(fs.existsSync(zip), false, '흘려 쓰던 파일도 지운다');
    for (const name of ['../x', '/x', 'a\\b', 'a//b', 'C:/x', 'a/./b', '']) await assert.rejects(writeZip(file('bad-name', 'zip'), [{ name, data: Buffer.from('x') }], NOW), /cannot go into the bundle/, name);
    fs.writeFileSync(zip, 'before');
    await assert.rejects(writeZip(zip, [{ name: 'a.txt', data: Buffer.from('a') }], NOW), (e: NodeJS.ErrnoException) => e.code === 'EEXIST');
    assert.equal(fs.readFileSync(zip, 'utf8'), 'before');
  });
});

describe('결과물 파일의 이름', () => {
  test('경로 글자, 제어 글자, 방향 바꿈 글자, Windows 가 막는 이름, 앞뒤의 점과 공백을 고치고 100자 안으로 줄이며, 대소문자를 보지 않고 겹치면 번호를 붙인다', () => {
    const taken = new Set<string>();
    assert.equal(safeOutputName('a/b\\c:d*e?f"g<h>i|j', '.html', taken), 'a_b_c_d_e_f_g_h_i_j.html');
    assert.equal(safeOutputName('줄\n바꿈\t탭\u0000', '.txt', taken), '줄_바꿈_탭_.txt');
    assert.equal(safeOutputName('nul', '.txt', taken), '_nul.txt');
    // 확장자가 없는 이름은 그 이름 그대로다(전에는 slice(0, -0) 때문에 output 이 됐다)
    assert.equal(safeOutputName('README', '', taken), 'README');
    assert.equal(safeOutputName('Com1.backup', '.png', taken), '_Com1.backup.png');
    assert.equal(safeOutputName('  ..숨김. ', '.svg', taken), '숨김.svg');
    assert.equal(safeOutputName('', '.svg', taken), 'output.svg');
    assert.equal(safeOutputName('...', '.svg', taken), 'output-2.svg', 'output.svg 가 이미 있다');
    assert.equal(safeOutputName('evil\u202egnp.svg', '.svg', taken), 'evil_gnp.svg');
    assert.equal(safeOutputName('A_B_C_D_E_F_G_H_I_J', '.HTML', taken), 'A_B_C_D_E_F_G_H_I_J-2.HTML', '대소문자만 다른 이름도 겹친다');
    const long = safeOutputName('가'.repeat(300), '.txt', taken);
    assert.ok([...long].length <= 100 && Buffer.byteLength(long, 'utf8') <= 240 && long.endsWith('.txt'), long);
    const again = safeOutputName('가'.repeat(300), '.txt', taken);
    assert.ok(again.endsWith('-2.txt') && [...again].length <= 100 && again !== long, again);
    const emoji = safeOutputName('😀'.repeat(120), '.txt', new Set());
    assert.ok([...emoji].length <= 100 && emoji.endsWith('.txt'), emoji);
    assert.doesNotMatch(emoji.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''), /[\ud800-\udfff]/, '글자 가운데서 자르지 않는다');
  });
});

describe('작업 묶음 내보내기', () => {
  test('묶음에 README.txt, work.sqlite, outputs/ 의 결과물이 들고, 이름은 고쳐지며, 내용이 없는 것과 메모의 그림은 넣지 않는다', async () => {
    assert.equal(fileKind(bundle), 'zip');
    const names = (await listZip(bundle)).map((e) => e.name);
    assert.deepEqual(names, ['README.txt', 'work.sqlite', 'outputs/art-1 첫 장면, 둘째 장면.txt', 'outputs/디자인.html', 'outputs/_CON.png', 'outputs/_.._evil_gnp.svg', 'outputs/디자인-2.html']);
    assert.deepEqual(bundleResult.outputs, names.slice(2));
    assert.equal(bundleResult.skipped, 1);
    assert.equal(bundleResult.title, '시험');
    const read = (name: string) => readZipEntry(bundle, name);
    assert.equal((await read('outputs/art-1 첫 장면, 둘째 장면.txt')).toString('utf8'), '# 첫 장면\n\n첫 장면의 글.\n둘째 줄.\n\n# 둘째 장면\n\n둘째 장면의 글.\n');
    assert.equal((await read('outputs/디자인.html')).toString('utf8'), HTML);
    assert.ok((await read('outputs/_CON.png')).equals(PNG), 'PNG 는 바이트 그대로다');
    assert.equal((await read('outputs/_.._evil_gnp.svg')).toString('utf8'), SVG);
    // 다른 도구가 풀어도 zip 안의 이름이 경로가 되지 않는다
    for (const name of names) assert.ok(!name.includes('..') || name === 'outputs/_.._evil_gnp.svg', name);
    assert.ok(names.every((x) => !x.startsWith('/') && !x.includes('\\')));
  });

  test('work.sqlite 는 보통의 작업 내보내기와 같다(같은 작업, 같은 blob)', async () => {
    const inner = file('inner');
    fs.writeFileSync(inner, await readZipEntry(bundle, 'work.sqlite'));
    assert.equal(fileKind(inner), 'sqlite');
    assert.deepEqual(dump(inner), dump(plain));
    const db = new Database(inner, { readonly: true });
    try {
      assert.deepEqual(db.prepare('SELECT id, title FROM documents').all(), [{ id: source.documentId, title: '시험' }]);
      assert.ok((db.prepare('SELECT count(*) AS n FROM blobs').get() as { n: number }).n >= 5, '결과물, 출력, 메모의 그림이 든다');
    } finally {
      db.close();
    }
  });

  test('결과물이 없는 작업의 묶음에는 outputs/ 가 없다. 있는 파일은 덮어쓰지 않고 임시 파일을 남기지 않는다', async () => {
    const other = await source.engine.createDocument({ participant: AI_ID }, { title: '빈 작업', plugin: story.manifest.id });
    const tmp = emptyDir('export-empty');
    const zip = file('empty-work', 'zip');
    const r = await exportWorkBundle(source.storage, other.documentId, zip, { now: NOW, tmpDir: tmp });
    assert.deepEqual((await listZip(zip)).map((e) => e.name), ['README.txt', 'work.sqlite']);
    assert.deepEqual([r.outputs, r.skipped], [[], 0]);
    const guide = (await readZipEntry(zip, 'README.txt')).toString('utf8');
    assert.match(guide, /- Files in outputs\/: 0\n/);
    assert.doesNotMatch(guide, /- outputs\/: /, '든 것 목록에 outputs/ 가 없다');
    assert.deepEqual(fs.readdirSync(tmp), [], '작업 파일을 만든 임시 폴더를 지운다');
    const before = fs.readFileSync(zip);
    await assert.rejects(exportWorkBundle(source.storage, other.documentId, zip, { tmpDir: tmp }), (e: Error) => e instanceof TransferError && /It is not overwritten/.test(e.message));
    assert.ok(fs.readFileSync(zip).equals(before));
    const none = file('none', 'zip');
    await assert.rejects(exportWorkBundle(source.storage, '없는 작업', none, { tmpDir: tmp }), (e: Error) => e instanceof TransferError && /is not in this storage/.test(e.message));
    assert.equal(fs.existsSync(none), false);
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  test('다른 도구(bsdtar 나 unzip)로도 열린다. 그 도구가 없는 곳에서는 건너뛴다', async (t) => {
    const tools = [
      ...(process.platform === 'win32' ? [{ cmd: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), list: ['-tf'], extract: (to: string) => ['-xf', bundle, '-C', to] }] : []),
      { cmd: 'bsdtar', list: ['-tf'], extract: (to: string) => ['-xf', bundle, '-C', to] },
      { cmd: 'unzip', list: ['-Z1'], extract: (to: string) => ['-q', bundle, '-d', to] },
    ];
    const tool = tools.find((x) => (path.isAbsolute(x.cmd) ? fs.existsSync(x.cmd) : !spawnSync(x.cmd, ['--help'], { stdio: 'ignore' }).error));
    if (!tool) return t.skip('zip 을 여는 도구(Windows 의 tar.exe, bsdtar, unzip)가 없다');
    const listed = spawnSync(tool.cmd, [...tool.list, bundle], { encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    const lines = listed.stdout.split(/\r?\n/).filter(Boolean);
    assert.ok(lines.includes('README.txt') && lines.includes('work.sqlite'), listed.stdout);
    assert.equal(lines.filter((l) => l.startsWith('outputs/')).length, 5, listed.stdout);
    const to = emptyDir('tool');
    const extracted = spawnSync(tool.cmd, tool.extract(to), { encoding: 'utf8' });
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.ok(fs.readFileSync(path.join(to, 'work.sqlite')).equals(await readZipEntry(bundle, 'work.sqlite')));
    assert.ok(fs.readFileSync(path.join(to, 'README.txt')).equals(await readZipEntry(bundle, 'README.txt')));
    assert.ok(fs.readFileSync(path.join(to, 'outputs', '_CON.png')).equals(PNG));
  });
});

// zip64(draft_work_handoff.md 8절 B). 4GB 파일을 만들지 않고, 쓰기의 문턱을 작게 주어 크기, 위치, 항목 수를 zip64 로 적게 한 뒤 읽는다
describe('zip64 쓰기와 읽기', () => {
  /** 크기와 위치가 1000 바이트, 항목 수가 3 이상이면 zip64 로 적는다. */
  const SMALL = { zip64At: 1000, zip64Entries: 3 };
  const SIG = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };

  test('작은 문턱으로 쓰면 zip64 끝 기록과 덧붙임 칸이 들고, 읽기가 왕복한다. 다른 도구(Python 의 zipfile)도 읽는다', async (t) => {
    const big = file('z64-big', 'bin');
    fs.writeFileSync(big, Buffer.concat([randomBytes(40_000), Buffer.alloc(20_000)]));
    const streamed = randomBytes(30_000);
    const zip = file('z64', 'zip');
    const entries = [
      { name: 'README.txt', data: Buffer.from('안내\n', 'utf8') },
      { name: 'random.bin', data: randomBytes(5000) },
      { name: 'big.bin', file: big },
      { name: 'stored.mp4', file: big, store: true },
      { name: '한글/흐름.bin', size: streamed.length, open: async () => Readable.from([streamed]) },
      { name: 'last.txt', data: Buffer.from('끝') },
    ];
    await writeZip(zip, entries, NOW, SMALL);
    const raw = fs.readFileSync(zip);
    assert.ok(raw.includes(SIG(0x06064b50)), 'zip64 끝 기록');
    assert.ok(raw.includes(SIG(0x07064b50)), 'zip64 끝 기록의 위치 표시');
    assert.equal(raw.readUInt16LE(raw.length - 22 + 10), 0xffff, '보통 끝 기록의 항목 수는 표시');
    const listed = await listZip(zip);
    assert.deepEqual(listed.map((e) => e.name), entries.map((e) => e.name));
    assert.equal(listed.find((e) => e.name === 'stored.mp4')!.method, 0, 'store 는 그대로 넣는다');
    assert.ok((await readZipEntry(zip, 'random.bin')).equals((entries[1] as { data: Buffer }).data));
    assert.ok((await readZipEntry(zip, 'big.bin')).equals(fs.readFileSync(big)));
    assert.ok((await readZipEntry(zip, 'stored.mp4')).equals(fs.readFileSync(big)));
    assert.ok((await readZipEntry(zip, '한글/흐름.bin')).equals(streamed));
    assert.equal((await readZipEntry(zip, 'last.txt')).toString('utf8'), '끝');
    const py = spawnSync('python', ['-c', 'import sys'], { stdio: 'ignore' });
    if (py.error || py.status !== 0) return t.skip('python 이 없다');
    const script = [
      'import sys, zipfile, hashlib',
      "sys.stdout.reconfigure(encoding='utf-8')",
      'z = zipfile.ZipFile(sys.argv[1])',
      'assert z.testzip() is None',
      'for i in z.infolist(): print(i.filename, i.file_size, hashlib.sha256(z.read(i)).hexdigest())',
    ].join('\n');
    const out = spawnSync('python', ['-I', '-c', script, zip], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, entries.length);
    assert.equal(lines[2], `big.bin 60000 ${sha(fs.readFileSync(big))}`);
    assert.equal(lines[4], `한글/흐름.bin 30000 ${sha(streamed)}`);
  });

  test('흐름이 짐작한 크기보다 자라 머리에 둔 칸에 들지 않으면 만들지 않고 파일을 지운다', async () => {
    const zip = file('z64-grew', 'zip');
    // 짐작(10 바이트)에 넉넉한 몫을 더해도 문턱(200,000 바이트) 아래라 머리에 zip64 칸을 두지 않았는데 300,000 바이트가 온다
    await assert.rejects(writeZip(zip, [{ name: 'grew.bin', size: 10, store: true, open: async () => Readable.from([randomBytes(300_000)]) }], NOW, { zip64At: 200_000 }), /grew larger than expected/);
    assert.equal(fs.existsSync(zip), false);
  });

  test('항목 수와 크기 합의 한도: 쓰기는 maxEntries 를 넘으면 만들지 않고, 읽기는 zip64 의 항목 수와 푼 크기 합을 한도로 본다', async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `${i}.txt`, data: Buffer.from(String(i)) }));
    await assert.rejects(writeZip(file('z64-many', 'zip'), many, NOW, { maxEntries: 4 }), /5 entries, over the limit \(4\)/);
    const zip = file('z64-limits', 'zip');
    await writeZip(zip, many, NOW, SMALL);
    await assert.rejects(listZip(zip, { ...BUNDLE_LIMITS, entries: 4 }), (e: Error) => e instanceof BundleError && /has 5 entries, over the limit \(4\)/.test(e.message));
    await assert.rejects(listZip(zip, { ...BUNDLE_LIMITS, totalBytes: 4 }), (e: Error) => e instanceof BundleError && e.code === 'RESOURCE_LIMIT');
    assert.equal((await listZip(zip)).length, 5);
  });

  /** 작은 문턱으로 쓴 zip 의 한 곳을 고쳐 거절을 본다. */
  const tampered = async (name: string, change: (b: Buffer) => void) => {
    const zip = file(`z64-${name}`, 'zip');
    await writeZip(zip, [{ name: 'a.bin', data: randomBytes(3000) }, { name: 'b.bin', data: randomBytes(3000) }, { name: 'c.txt', data: Buffer.from('c') }], NOW, SMALL);
    const b = fs.readFileSync(zip);
    change(b);
    fs.writeFileSync(zip, b);
    return zip;
  };
  const eocd64 = (b: Buffer) => b.length - 22 - 20 - 56;
  const centralOf = (b: Buffer) => Number(b.readBigUInt64LE(eocd64(b) + 48));
  const rejects: Array<{ what: string; change: (b: Buffer) => void; message: RegExp }> = [
    { what: '보통 끝 기록과 zip64 끝 기록의 항목 수가 다름', change: (b) => b.writeUInt16LE(2, b.length - 22 + 10), message: /differs from its zip64 end record/ },
    { what: '정확히 다룰 수 없는 큰 값', change: (b) => b.writeBigUInt64LE(2n ** 60n, eocd64(b) + 48), message: /too large to be real/ },
    { what: '파일 밖을 가리키는 중앙 디렉터리', change: (b) => b.writeBigUInt64LE(BigInt(centralOf(b) + 7), eocd64(b) + 48), message: /does not match the end record/ },
    { what: 'zip64 끝 기록의 크기 칸', change: (b) => b.writeBigUInt64LE(45n, eocd64(b) + 4), message: /zip64 end record of the zip has the wrong shape/ },
    { what: '여러 조각의 위치 표시', change: (b) => b.writeUInt32LE(3, b.length - 22 - 20 + 16), message: /split into several parts/ },
    {
      what: '중앙 디렉터리의 zip64 크기를 고침',
      change: (b) => {
        // 첫 항목(a.bin, 3000 바이트)의 덧붙임 칸의 푼 크기
        const at = centralOf(b);
        b.writeBigUInt64LE(2999n, at + 46 + 'a.bin'.length + 4);
      },
      message: /size in the header of zip entry a\.bin differs|unpacked size/,
    },
    {
      what: '항목이 중앙 디렉터리 뒤를 가리킴',
      change: (b) => {
        // 둘째 항목(b.bin)의 위치(덧붙임 칸의 셋째 값). 첫 항목은 크기 둘만 zip64 다
        const at = centralOf(b);
        const second = at + 46 + 'a.bin'.length + 4 + 16;
        b.writeBigUInt64LE(BigInt(at + 100), second + 46 + 'b.bin'.length + 4 + 16);
      },
      message: /outside the file/,
    },
  ];
  for (const c of rejects) {
    test(`zip64 거절: ${c.what}`, async () => {
      const zip = await tampered(c.what.length.toString(36), c.change);
      await assert.rejects(readZipEntry(zip, 'a.bin'), (e: Error) => {
        assert.ok(e instanceof BundleError, `${e.constructor.name}: ${e.message}`);
        assert.match(e.message, c.message);
        return true;
      });
    });
  }
});

describe('안내 파일', () => {
  test('영어 다음 한국어이고, 작업 이름, 내보낸 날, 결과물 수, 플러그인과 버전이 있으며, 폴더 경로나 키는 없다', async () => {
    const guide = (await readZipEntry(bundle, 'README.txt')).toString('utf8');
    const [english, korean] = guide.split('\n----------------------------------------\n');
    assert.ok(english && korean, guide);
    assert.match(english, /^AIC work: "시험"\n/);
    assert.match(english, /This zip file holds a work made with AIC \(AiCommunicator\)/);
    assert.match(korean, /^\nAIC 작업: "시험"\n/);
    assert.match(korean, /AIC\(AiCommunicator\)로 만든 작업/);
    for (const part of [english, korean]) {
      assert.ok(part.split('\n').length < 60, `한 언어가 60줄 안이다(${part.split('\n').length})`);
      assert.ok(part.includes('2026-11-25'));
      assert.ok(part.includes(`    ${story.manifest.id} ${storyVersion}`), '인스턴스의 플러그인과 버전');
      assert.ok(part.includes('npm i -g aicommunicator') && part.includes('aic open') && part.includes('aic import') && part.includes('aic plugin install'));
      assert.ok(part.includes('Node.js 22.13'));
    }
    assert.match(english, /- Files in outputs\/: 5\n- Outputs left out because their content was missing: 1\n/);
    assert.match(korean, /- outputs\/ 에 든 파일: 5개\n- 내용이 없어 넣지 못한 결과물: 1개\n/);
    // 화면의 글은 각 언어의 실제 글이다
    assert.ok(english.includes(`Next to "Open work", press the "Import a work" button`) && english.includes('Press "Import"'));
    assert.ok(korean.includes('"작업 열기" 옆의 "작업 가져오기" 버튼') && korean.includes('"가져오기" 를 누르면'));
    // 내보낸 사람의 폴더, 컴퓨터 이름, 키는 없다
    for (const secret of [dir, os.tmpdir(), os.homedir(), os.hostname(), humanKey, path.basename(dir)]) assert.ok(!guide.includes(secret), secret);
    assert.ok(!fs.readFileSync(bundle).includes(Buffer.from(humanKey)), '묶음 어디에도 접속 키가 없다');
    assert.doesNotMatch(guide, /[—·]/);
  });

  test('안내 파일이 가리키는 화면의 영어 글은 lang-en.js 의 그 버튼과 제목의 글과 같다', () => {
    const dict = englishDictionary();
    for (const k of Object.keys(GUIDE_LABELS.ko) as Array<keyof typeof GUIDE_LABELS.ko>) assert.equal(dict[GUIDE_LABELS.ko[k]], GUIDE_LABELS.en[k], GUIDE_LABELS.ko[k]);
  });

  test('작업 이름의 줄바꿈과 보이지 않는 방향 바꿈 글자는 한 줄로 바뀌고, 플러그인이 없으면 그렇게 적는다', () => {
    const guide = bundleGuide({ title: '첫 줄\n둘째 줄\u202e 끝', exportedOn: '2026-11-25', outputs: 0, skipped: 0, plugins: [] });
    assert.match(guide, /^AIC work: "첫 줄 둘째 줄 끝"\n/);
    assert.ok(!guide.includes('\u202e'));
    assert.match(guide, /- Plugins it uses: none recorded/);
    assert.match(guide, /- 쓰는 플러그인: 적힌 것이 없습니다/);
    assert.doesNotMatch(guide, /Outputs left out/);
  });
});

// ---- 다른 사람이 준 zip 을 꾸미는 도우미. bundle.ts 의 쓰기와 따로 만든다 ----
interface Raw {
  name: string;
  data: Buffer;
  method?: number;
  flags?: number;
  crc?: number;
  size?: number;
  body?: Buffer;
  extra?: Buffer;
}
/** zip64 덧붙임 칸(id 1). values 는 8 바이트 값의 차례다. */
function zip64Extra(values: Array<number | bigint>): Buffer {
  const b = Buffer.alloc(4 + values.length * 8);
  b.writeUInt16LE(1, 0);
  b.writeUInt16LE(values.length * 8, 2);
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + i * 8));
  return b;
}
function craft(entries: Raw[], opts: { zip64Locator?: boolean; total?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let pos = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const body = e.body ?? (method === 8 ? zlib.deflateRawSync(e.data) : e.data);
    const name = Buffer.from(e.name, 'utf8');
    const extra = e.extra ?? Buffer.alloc(0);
    const crc = e.crc ?? zlib.crc32(e.data);
    const size = e.size ?? e.data.length;
    const flags = e.flags ?? 0x0800;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(flags, 6);
    l.writeUInt16LE(method, 8);
    l.writeUInt32LE(crc >>> 0, 14);
    l.writeUInt32LE(body.length, 18);
    l.writeUInt32LE(size, 22);
    l.writeUInt16LE(name.length, 26);
    l.writeUInt16LE(extra.length, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc >>> 0, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt32LE(pos, 42);
    const local = Buffer.concat([l, name, extra, body]);
    locals.push(local);
    centrals.push(Buffer.concat([c, name, extra]));
    pos += local.length;
  }
  const central = Buffer.concat(centrals);
  const locator = Buffer.alloc(opts.zip64Locator ? 20 : 0);
  if (opts.zip64Locator) locator.writeUInt32LE(0x07064b50, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(opts.total ?? entries.length, 8);
  end.writeUInt16LE(opts.total ?? entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(pos, 16);
  return Buffer.concat([...locals, central, locator, end]);
}

describe('작업 묶음 가져오기', () => {
  let target: Storage;
  let sqlite: Buffer;
  const write = (name: string, b: Buffer) => {
    const f = file(name, 'zip');
    fs.writeFileSync(f, b);
    return f;
  };
  before(async () => {
    target = await openStorage(`sqlite:${file('import-target')}`);
    sqlite = fs.readFileSync(plain);
  });
  after(async () => {
    await target?.close();
  });

  test('묶음을 가져오면 그 안의 work.sqlite 를 가져온 것과 같고, 확인 단계는 아무것도 넣지 않으며, 임시 파일을 남기지 않는다', async () => {
    const tmp = emptyDir('import');
    const checked = await importStorage(target, bundle, { check: true, tmpDir: tmp });
    assert.equal(checked.checked, true);
    assert.deepEqual(checked.works.map((w) => [w.id, w.title]), [[source.documentId, '시험']]);
    assert.deepEqual(checked.plugins.map((p) => p.plugin), [story.manifest.id]);
    assert.equal(await target.documentCount(), 0, '확인만 하면 넣지 않는다');
    assert.deepEqual(fs.readdirSync(tmp), []);
    const done = await importStorage(target, bundle, { tmpDir: tmp });
    assert.equal(done.checked, false);
    assert.deepEqual(fs.readdirSync(tmp), [], '푼 work.sqlite 를 지운다');
    // 같은 작업 파일을 따로 가져온 저장소와 견준다
    const other = await openStorage(`sqlite:${file('import-plain')}`);
    try {
      const inner = file('import-inner');
      fs.writeFileSync(inner, await readZipEntry(bundle, 'work.sqlite'));
      const fromSqlite = await importStorage(other, inner);
      assert.deepEqual(done, fromSqlite);
      const [a, b] = [await readWork(target, source.documentId), await readWork(other, source.documentId)];
      assert.deepEqual(a, b);
      assert.ok(a.png?.equals(PNG));
      assert.equal(a.outputs.length, 5);
    } finally {
      await other.close();
    }
    // 이름이 아니라 내용으로 가린다. .sqlite 이름의 zip 도, .zip 이름의 SQLite 파일도 가져온다
    const renamed = file('bundle-as-sqlite');
    fs.copyFileSync(bundle, renamed);
    assert.equal((await importStorage(target, renamed, { check: true, tmpDir: tmp })).works.length, 1);
    const sqliteAsZip = write('sqlite-as-zip', sqlite);
    assert.equal((await importStorage(target, sqliteAsZip, { check: true, tmpDir: tmp })).works.length, 1);
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  test('zip 안의 다른 항목은 읽지 않고, 경로를 넘는 이름(../x, 절대 경로)은 어디에도 쓰지 않는다', async () => {
    const tmp = emptyDir('traversal');
    const tag = randomBytes(6).toString('hex');
    const names = [`../x-${tag}.txt`, `/abs-${tag}.txt`, `..\\y-${tag}.txt`, `C:/c-${tag}.txt`, `outputs/../../z-${tag}.txt`];
    const zip = write('traversal', craft([...names.map((name) => ({ name, data: Buffer.from('나쁜 파일') })), { name: 'work.sqlite', data: sqlite }]));
    const r = await importStorage(target, zip, { check: true, tmpDir: tmp });
    assert.equal(r.works.length, 1);
    assert.deepEqual(fs.readdirSync(tmp), []);
    const roots = [tmp, dir, process.cwd(), os.tmpdir(), path.parse(tmp).root, path.parse(process.cwd()).root];
    for (const base of roots) {
      for (const name of [`x-${tag}.txt`, `abs-${tag}.txt`, `y-${tag}.txt`, `c-${tag}.txt`, `z-${tag}.txt`]) {
        assert.equal(fs.existsSync(path.join(base, name)), false, path.join(base, name));
        assert.equal(fs.existsSync(path.resolve(base, '..', name)), false, path.resolve(base, '..', name));
      }
    }
  });

  const MB = 1024 * 1024;
  const zeros = Buffer.alloc(8 * MB);
  const cases: Array<{ what: string; zip: () => Buffer; message: RegExp; code?: string; limits?: Record<string, number> }> = [
    { what: '암호를 건 항목', zip: () => craft([{ name: 'work.sqlite', data: sqlite, flags: 0x0801 }]), message: /password-protected zip/ },
    { what: '다른 항목에 건 암호', zip: () => craft([{ name: 'work.sqlite', data: sqlite }, { name: 'other.txt', data: Buffer.from('x'), flags: 0x0801 }]), message: /password-protected zip entry \(other\.txt\)/ },
    { what: 'zip64 끝 기록이 없는 위치 표시', zip: () => craft([{ name: 'work.sqlite', data: sqlite }], { zip64Locator: true }), message: /zip64 end record is not right before its locator/ },
    { what: 'zip64 끝 기록 없이 적은 항목 수 표시', zip: () => craft([{ name: 'work.sqlite', data: sqlite }], { total: 0xffff }), message: /uses zip64, but the zip64 end record is missing/ },
    { what: 'zip64 칸이 모자란 크기 표시', zip: () => craft([{ name: 'work.sqlite', data: sqlite, size: 0xffffffff, extra: Buffer.from([0x01, 0x00, 0x04, 0x00, 0, 0, 0, 0]) }]), message: /zip64 field, but the field is missing or too short/ },
    { what: '두 번 나오는 zip64 칸', zip: () => craft([{ name: 'work.sqlite', data: sqlite, extra: Buffer.concat([zip64Extra([sqlite.length]), zip64Extra([sqlite.length])]) }]), message: /two zip64 fields/ },
    { what: 'work.sqlite 가 없음', zip: () => craft([{ name: 'README.txt', data: Buffer.from('안내') }]), message: /The zip has no work\.sqlite/ },
    { what: '폴더 안에만 있는 work.sqlite', zip: () => craft([{ name: 'sub/work.sqlite', data: sqlite }]), message: /top of the zip has no work\.sqlite \(sub\/work\.sqlite/ },
    { what: '대소문자가 다른 이름', zip: () => craft([{ name: 'Work.SQLite', data: sqlite }]), message: /top of the zip has no work\.sqlite/ },
    { what: '두 번 나오는 work.sqlite', zip: () => craft([{ name: 'work.sqlite', data: sqlite }, { name: 'work.sqlite', data: sqlite }]), message: /more than one/ },
    { what: 'CRC 가 다름', zip: () => craft([{ name: 'work.sqlite', data: sqlite, crc: zlib.crc32(sqlite) ^ 1 }]), message: /CRC of work\.sqlite does not match/ },
    { what: '적힌 크기보다 크게 풀리는 항목', zip: () => craft([{ name: 'work.sqlite', data: zeros, size: 100 }]), message: /unpacked larger than the size written in the zip \(100 bytes\), so unpacking stopped/ },
    { what: '적힌 크기보다 작게 풀리는 항목', zip: () => craft([{ name: 'work.sqlite', data: sqlite, size: sqlite.length + 10 }]), message: /unpacked size of work\.sqlite \(\d+ bytes\) differs from the size written in the zip \(\d+ bytes\)/ },
    { what: '한도를 넘어 풀리는 항목', zip: () => craft([{ name: 'work.sqlite', data: zeros, size: MB }]), message: /went over the limit \(1048576 bytes\)/, code: 'RESOURCE_LIMIT', limits: { sqliteBytes: MB } },
    { what: '한도를 넘는 크기가 적힌 항목', zip: () => craft([{ name: 'work.sqlite', data: zeros }]), message: /gives 8388608 bytes, over the limit \(1048576 bytes\)/, code: 'RESOURCE_LIMIT', limits: { sqliteBytes: MB } },
    { what: '항목 수 한도', zip: () => craft([...[1, 2, 3, 4].map((i) => ({ name: `${i}.txt`, data: Buffer.from('x') })), { name: 'work.sqlite', data: sqlite }]), message: /has 5 entries, over the limit \(3\)/, code: 'RESOURCE_LIMIT', limits: { entries: 3 } },
    { what: '다루지 않는 압축 방식', zip: () => craft([{ name: 'work.sqlite', data: sqlite, method: 12, body: Buffer.from('bzip2 인 척') }]), message: /compression method \(12\)/ },
    { what: '중간이 잘린 파일', zip: () => fs.readFileSync(bundle).subarray(0, Math.floor(fs.statSync(bundle).size / 2)), message: /Could not find the end record/ },
    { what: '끝이 한 바이트 잘린 파일', zip: () => fs.readFileSync(bundle).subarray(0, fs.statSync(bundle).size - 1), message: /Could not find the end record/ },
    { what: '내용이 잘린 deflate', zip: () => craft([{ name: 'work.sqlite', data: sqlite, body: zlib.deflateRawSync(sqlite).subarray(0, 100) }]), message: /Could not unpack|unpacked size/ },
    { what: 'zip 머리만 있는 아무 글', zip: () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('아무 글'.repeat(20))]), message: /Could not find the end record/ },
    { what: 'SQLite 가 아닌 work.sqlite(zip 안의 zip)', zip: () => craft([{ name: 'work.sqlite', data: fs.readFileSync(bundle) }]), message: /work\.sqlite in the zip is not an AIC SQLite storage file/ },
    { what: '아무 글', zip: () => Buffer.from('zip 도 SQLite 도 아닌 글'), message: /not an AIC SQLite storage file/ },
  ];
  for (const c of cases) {
    test(`거절: ${c.what}. 까닭을 알리고 아무것도 넣지 않으며 임시 파일을 남기지 않는다`, async () => {
      const tmp = emptyDir('reject');
      const before = await target.documentCount();
      const zip = write('reject', c.zip());
      for (const check of [true, false]) {
        await assert.rejects(importStorage(target, zip, { check, tmpDir: tmp, ...(c.limits ? { limits: c.limits } : {}) }), (e: Error) => {
          assert.ok(e instanceof TransferError, `${e.constructor.name}: ${e.message}`);
          assert.match(e.message, c.message);
          assert.equal(e.code, c.code ?? 'INVALID_INPUT');
          return true;
        });
        assert.deepEqual(fs.readdirSync(tmp), [], '임시 파일을 남기지 않는다');
      }
      assert.equal(await target.documentCount(), before);
    });
  }

  test('꾸민 도우미로 만든 올바른 zip 은 받는다(위의 거절이 도우미 탓이 아니다)', async () => {
    const zip = write('crafted-ok', craft([{ name: 'README.txt', data: Buffer.from('안내') }, { name: 'work.sqlite', data: sqlite }]));
    assert.equal((await importStorage(target, zip, { check: true, tmpDir: emptyDir('crafted') })).works.length, 1);
    const stored = write('crafted-stored', craft([{ name: 'work.sqlite', data: sqlite, method: 0 }]));
    assert.equal((await importStorage(target, stored, { check: true, tmpDir: emptyDir('crafted') })).works.length, 1);
  });
});
