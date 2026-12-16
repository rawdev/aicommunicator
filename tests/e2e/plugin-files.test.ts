// 플러그인이 plan 의 답으로 만드는 작업 파일(PlanOk.files)과 HTML 의 JSON 자리(as: "json")의 끝에서 끝까지(draft_3d_shape_files.md 2.3절, 4.2절,
// 5.2절, 6.1절 3번, 6.2절 2번, 6.3절, 6.4절, 7절, 8절 7번. rawdev 2026-12-16 10절의 추천을 모두 받음). 사람은 실제 호스트 API 로 조작하고, AI 는 MCP 로
// 그림을 읽는다. 파일을 만드는 플러그인은 시험용 패키지(tests/fixtures/shape-file-fixture.ts)다. 화면의 readFile 은 host.js 의 그 조각을 vm 으로
// 돌려 본다. 검사와 합치기의 순수한 부분은 packages/core/src/files/plugin-files.test.ts 가 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, exportWorkBundle, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { PLUGIN_FILE_MAX_BYTES } from '../../packages/core/src/files/plugin-files.ts';
import { DATA_OPEN } from '../../packages/core/src/files/merge.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { SCHEMA_VERSION } from '../../packages/core/src/store/sql.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { shapeFixture } from '../fixtures/shape-file-fixture.ts';
import { hostLang } from './host-lang.ts';

const PLUGIN = 'aic.fixture-shapes';
const COMPUTER = 'aaaabbbbccccddddeeeeffff00002222';
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let outside: string;
let n = 0;
const rid = () => `pf-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-plugin-files-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-plugin-files-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([shapeFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const auth = (key = humanKey) => ({ authorization: `Bearer ${key}` });
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...auth(key), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
/** 조작을 보낸다. 답을 그대로 돌려준다(거절도). */
const send = async (doc: string, steps: unknown[]) => api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
async function op(doc: string, steps: unknown[]) {
  const out = await send(doc, steps);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 2000));
  return out;
}
/** 거절되어야 하는 조작. 코드와 글을 보고, 파일 줄과 기준이 그대로인지(아무것도 저장하지 않음) 본다. */
async function refused(doc: string, steps: unknown[], code: string, pattern: RegExp) {
  const latest = await latestOf(doc);
  const rows = (await rowsOf(doc)).length;
  const out = await send(doc, steps);
  assert.equal(out.ok, false, JSON.stringify(out).slice(0, 2000));
  assert.equal(out.error, code, JSON.stringify(out).slice(0, 2000));
  assert.match(String(out.summary ?? out.message), pattern);
  assert.equal(await latestOf(doc), latest, '기준이 그대로다');
  assert.equal((await rowsOf(doc)).length, rows, '파일 줄이 그대로다');
  return out;
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: PLUGIN });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
const rowsOf = (doc: string) => storage.transaction(doc, (tx) => tx.workFiles());
const blobOf = (doc: string, digest: string) => storage.transaction(doc, (tx) => tx.blobBytes(digest));
const contentOf = (doc: string, id: string) => storage.transaction(doc, async (tx) => (await engine.history.view(tx, HUMAN_ID)).get(id)?.content as Record<string, unknown>);
const concept = async (doc: string) => (await api(`/api/documents/${doc}/concept`)).body as { shapes: Array<{ id: string; text: string; shape: string | null }>; files: Record<string, Record<string, unknown>> | null };
const noteOf = async (doc: string, text: string) => (await concept(doc)).shapes.find((s) => s.text === text)!;
const put = (after: Record<string, unknown>, files?: unknown[], extra: Record<string, unknown> = {}) => ({ op: 'shape.put', input: { after, ...(files ? { files } : {}), ...extra } });
const file = (name: string, text: string, fileName = 'shape') => ({ name, text, fileName });
async function save(doc: string, format: 'html' | 'svg') {
  return api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format });
}
async function download(doc: string, output: string) {
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${output}/file`, { headers: auth() });
  assert.equal(res.status, 200);
  return res.text();
}
/** 쪽의 JSON 데이터 칸의 글. */
const dataOf = (html: string) => {
  const at = html.indexOf(DATA_OPEN);
  assert.ok(at >= 0, html.slice(0, 500));
  return html.slice(at + DATA_OPEN.length, html.indexOf('</script>', at));
};
/** 그 작업의 알림 연결에서 알림의 종류와 값을 온 차례로 모은다. 종류가 없는 알림은 revision 이다. */
function events(doc: string) {
  const ctl = new AbortController();
  const seen: Array<{ kind: string; data: string }> = [];
  (async () => {
    const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: auth(), signal: ctl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let cut;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (data !== undefined) seen.push({ kind: /^event: (\S+)/m.exec(block)?.[1] ?? 'revision', data });
      }
    }
  })().catch(() => undefined);
  return { seen, stop: () => ctl.abort() };
}
const until = async (fn: () => Promise<boolean> | boolean, what: string) => {
  for (let i = 0; i < 100; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`기다리다 끝남: ${what}`);
};

test('plan 이 만든 파일: 같은 저장 작업에서 blobs 에 넣고 이름을 파일 id 로 바꾼다. 형식, 넣은 사람, 만든 플러그인이 적히고 state.files 에 글이 없다', async () => {
  const doc = await work('넣기');
  const ev = events(doc);
  // 알림 연결이 열리기를 잠깐 기다린다. 늦게 열리면 아래 revision 알림을 기다리다 실패한다(잘못 지나가지는 않는다)
  await new Promise((r) => setTimeout(r, 100));
  const text = '{"v":[1,2,3],"name":"큐브"}';
  const out = await op(doc, [put({ text: '큐브', shape: '@f1', list: ['@f1', 'x @f1'], deep: { k: '@f1' } }, [file('@f1', text, 'C:\\모양\\cube')])]);
  const id = out.created.find((c: string) => c.startsWith('k'));
  // 글 값 전체가 이름인 곳만 파일 id 가 되고, 더 긴 글은 그대로다
  assert.deepEqual(await contentOf(doc, id), { text: '큐브', shape: 'file-1', list: ['file-1', 'x @f1'], deep: { k: 'file-1' } });
  const [row] = await rowsOf(doc);
  assert.deepEqual(
    { ...row, createdAt: undefined, keptUnusedAt: undefined },
    {
      id: 'file-1', digest: row.digest, mediaType: 'application/json; charset=utf-8', kind: 'text', encoding: 'utf-8', bytes: Buffer.byteLength(text), fileName: 'cube.json',
      width: null, height: null, reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: undefined, createdBy: HUMAN_ID, createdAt: undefined,
      location: 'db', path: null, vcsCommit: null, plugin: PLUGIN,
    },
  );
  assert.equal((await blobOf(doc, row.digest))!.toString('utf8'), text, '원본은 blobs 에 있다');
  // 화면의 파일 목록에도 만든 플러그인이 보인다
  const listed = ((await api(`/api/documents/${doc}/files`)).files as Array<Record<string, unknown>>).find((f) => f.id === 'file-1')!;
  assert.deepEqual([listed.plugin, listed.mediaType, listed.location, listed.large], [PLUGIN, 'application/json; charset=utf-8', 'db', false]);
  // 읽기(project)가 받는 사실에는 글이 없다. 줄인 글을 만들지 않는다(6.4절)
  const facts = (await concept(doc)).files!['file-1'];
  assert.equal(facts.plugin, PLUGIN);
  assert.equal('text' in facts || 'textOmitted' in facts, false, JSON.stringify(facts));
  // 다음 plan 도 사실만 받는다(글은 plan 에 가지 않는다)
  await op(doc, [put({ text: '본 것' }, undefined, { seen: true })]);
  assert.ok((await concept(doc)).shapes.some((s) => s.text === `seen file-1:none:${PLUGIN}`), JSON.stringify((await concept(doc)).shapes));
  // 파일 알림이 그 revision 알림보다 먼저 온다(화면이 그 파일을 읽기 전에 목록을 다시 읽는다)
  await until(() => ev.seen.some((e) => e.kind === 'revision' && e.data === out.revision), 'revision 알림');
  const fileAt = ev.seen.findIndex((e) => e.kind === 'file' && e.data === 'file-1');
  const revAt = ev.seen.findIndex((e) => e.kind === 'revision' && e.data === out.revision);
  assert.ok(fileAt >= 0 && fileAt < revAt, JSON.stringify(ev.seen));
  ev.stop();
});

test('validate 가 셋째 인자로 이 요청에서 만든 파일의 글만 받는다. 파일 내용으로 거절하면 파일도 남지 않는다', async () => {
  const doc = await work('검사');
  await refused(doc, [put({ text: 'p', shape: '@a', other: '@b', probe: true }, [file('@a', '[1]'), file('@b', '[1, 2]')])], 'INVALID_STATE', /validate saw file-1:3,file-2:6$/);
  // 파일을 만들지 않은 요청에는 셋째 인자가 없다(지금까지와 같다)
  await refused(doc, [put({ text: 'p', probe: true })], 'INVALID_STATE', /validate saw no newFiles$/);
  // 파일 내용이 틀리면 플러그인이 거절한다. 같은 저장 작업이라 파일 줄과 blob 이 함께 버려진다
  await refused(doc, [put({ text: 'b', shape: '@a' }, [file('@a', '{"bad":true}')])], 'INVALID_STATE', /bad shape in file-1/);
  assert.deepEqual(await rowsOf(doc), []);
  assert.equal(await blobOf(doc, createHash('sha256').update('{"bad":true}').digest('hex')), null, 'blob 도 남지 않는다');
  // 이전 요청이 만든 파일은 다음 요청의 validate 에 다시 오지 않는다
  await op(doc, [put({ text: 'a', shape: '@a' }, [file('@a', '[1]')])]);
  await refused(doc, [put({ text: 'p', probe: true })], 'INVALID_STATE', /validate saw no newFiles$/);
  // 같은 바이트를 다시 만들면 있던 id 를 쓰고, 그 id 도 이 요청의 파일로 validate 에 온다
  await refused(doc, [put({ text: 'p', shape: '@z', probe: true }, [file('@z', '[1]', 'again')])], 'INVALID_STATE', /validate saw file-1:3$/);
});

test('같은 바이트: 플러그인이 만든 파일은 같은 id 를 다시 쓰고, 사람이 넣은 같은 바이트의 파일과는 다른 줄이다', async () => {
  const doc = await work('같은 바이트');
  await op(doc, [put({ text: 'a', shape: '@a' }, [file('@a', '{"same":1}', 'first')])]);
  await op(doc, [put({ text: 'b', shape: '@b', twin: '@c' }, [file('@b', '{"same":1}', 'second'), file('@c', '{"same":1}', 'third')])]);
  assert.equal((await noteOf(doc, 'b')).shape, 'file-1');
  assert.equal((await rowsOf(doc)).length, 1, '새 줄이 없다');
  assert.equal((await rowsOf(doc))[0].fileName, 'first.json');
  // 사람이 같은 바이트를 먼저 넣은 작업
  const other = await work('사람이 먼저');
  const up = await (await fetch(`${server.url}/api/documents/${other}/files?name=same.json`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: '{"same":1}' })).json();
  assert.equal(up.file.id, 'file-1');
  await op(other, [put({ text: 'p', shape: '@p' }, [file('@p', '{"same":1}')])]);
  assert.equal((await noteOf(other, 'p')).shape, 'file-2');
  const rows = await rowsOf(other);
  assert.deepEqual(rows.map((r) => [r.id, r.plugin, r.digest === rows[0].digest]), [['file-1', null, true], ['file-2', PLUGIN, true]]);
});

test('거절: JSON 이 아님, 2MB 넘음, 모르는 이름, 쓰지 않은 이름, 겹친 이름, 다른 임시 이름과 같음, 다른 답의 이름, 모르는 칸, 비밀 파일 이름. 모두 PLUGIN_FAILURE 이고 아무것도 저장하지 않는다', async () => {
  const doc = await work('거절');
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [file('@f1', '{"a":')])], 'PLUGIN_FAILURE', /text of file \$f1 is not JSON.*Nothing was saved/);
  await refused(doc, [{ op: 'shape.big', input: { count: 1, chars: PLUGIN_FILE_MAX_BYTES - 1 } }], 'PLUGIN_FAILURE', /2097153 bytes in UTF-8, over the limit of 2097152 bytes/);
  await refused(doc, [put({ text: 'x', shape: '@f1', other: '@f2' }, [file('@f1', '{}')])], 'PLUGIN_FAILURE', /\$f2, which looks like a temporary name but is not one of the files \(\$f1\)/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [file('@f1', '{}'), file('@f2', '[]')])], 'PLUGIN_FAILURE', /no value in the changes is exactly \$f2/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [file('@f1', '{}'), file('@f1', '[]')])], 'PLUGIN_FAILURE', /\$f1 appears twice/);
  await refused(doc, [{ ...put({ text: 'x', shape: '@f1' }, [file('@f1', '{}')]), as: '$f1' }], 'PLUGIN_FAILURE', /\$f1 is also a temporary name of a record or an operation/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [file('@f1', '{}')]), put({ text: 'y', shape: '@f1' })], 'PLUGIN_FAILURE', /put \$f1 in .*does not declare \$f1/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [{ ...file('@f1', '{}'), mediaType: 'text/html' }])], 'PLUGIN_FAILURE', /does not know: mediaType/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, [file('@f1', '{}', 'keys')])], 'PLUGIN_FAILURE', /becomes keys\.json, the name of a file that may hold keys or passwords/);
  await refused(doc, [put({ text: 'x', shape: '@f1' }, 'not a list' as never)], 'PLUGIN_FAILURE', /files must be a list/);
  assert.deepEqual(await rowsOf(doc), []);
  // 딱 2MB 는 받는다. 조작의 입력에 그대로 있던 $ 글(사람이 쓴 "$5")은 모르는 이름이 아니다
  await op(doc, [{ op: 'shape.big', input: { count: 1, chars: PLUGIN_FILE_MAX_BYTES - 2 } }]);
  assert.equal((await rowsOf(doc))[0].bytes, PLUGIN_FILE_MAX_BYTES);
  await op(doc, [put({ text: '$5', price: '$5', shape: '@f1' }, [file('@f1', '{"p":5}')])]);
  assert.equal((await noteOf(doc, '$5')).shape, 'file-2');
  // 빈 목록은 없는 것과 같다
  await op(doc, [put({ text: '빈 목록' }, [])]);
});

test('작업 폴더를 쓰는 작업이어도, 사람의 큰 파일 기준보다 커도 플러그인이 만든 파일은 늘 blobs 에 둔다', async () => {
  const doc = await work('폴더');
  const before = { folders: engine.workFolders, limits: engine.fileLimits };
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  engine.fileLimits = { ...engine.fileLimits, largeBytes: 1024 };
  try {
    const dir = path.join(outside, 'work');
    const set = await api(`/api/documents/${doc}/folder`, { path: dir });
    assert.equal(set.ok, true, JSON.stringify(set));
    const text = JSON.stringify({ points: Array.from({ length: 1000 }, (_, i) => i) });
    assert.ok(Buffer.byteLength(text) > 1024);
    await op(doc, [put({ text: '큰 모양', shape: '@s' }, [file('@s', text)])]);
    const [row] = await rowsOf(doc);
    assert.deepEqual([row.location, row.path, row.large, row.plugin], ['db', null, false, PLUGIN]);
    assert.equal((await blobOf(doc, row.digest))!.toString('utf8'), text);
    const written = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith('.aic')) : [];
    assert.deepEqual(written.filter((f) => /aic-files|aic-screens/.test(f)), [], `폴더에 쓰지 않는다: ${written.join(', ')}`);
    // 화면이 원본을 읽는다(DB 의 작은 파일과 같다)
    const res = await fetch(`${server.url}/api/documents/${doc}/files/${row.id}`, { headers: auth() });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), text);
  } finally {
    engine.workFolders = before.folders;
    engine.fileLimits = before.limits;
  }
});

test('그리기: svg 를 그리는 부름(저장, read_image)에만 플러그인이 만든 파일의 글 전체가 가고, 한 부름에 500만 자까지다', async () => {
  const doc = await work('그리기');
  const a = '{"a":[1,2,3,4]}';
  const b = '{"b":"가나다라마바사"}';
  await op(doc, [put({ text: '둘', shape: '@a', more: '@b' }, [file('@a', a), file('@b', b)])]);
  const svg = await save(doc, 'svg');
  assert.equal(svg.ok, true, JSON.stringify(svg));
  const drawn = await download(doc, svg.output);
  assert.match(drawn, new RegExp(`<desc>file-1:text${a.length}:${PLUGIN},file-2:text${b.length}:${PLUGIN}</desc>`));
  // AI 의 그림(read_image). 크기가 글이 온 파일의 수를 알린다(너비 10 + 2 × 10)
  const ai = new Client({ name: 'plugin-files-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  try {
    await engine.apply({ documentId: doc, participant: AI_ID, tool: { name: 'test' } }, { requestId: rid(), base: await latestOf(doc), steps: [] });
    const image = (await ai.callTool({ name: 'read_image', arguments: { document: doc, size: 80 } })) as { content: Array<{ type: string; text?: string }> };
    const line = image.content.find((c) => c.type === 'text')!.text!;
    assert.match(line, /SVG original size 30×10/);
  } finally {
    await ai.close();
  }
  // html 과 읽기에는 가지 않는다
  const html = await save(doc, 'html');
  assert.equal(html.ok, true, JSON.stringify(html));
  assert.equal(JSON.parse(dataOf(await download(doc, html.output))).seen, `file-1:none:${PLUGIN},file-2:none:${PLUGIN}`);
  // 한 부름에 합쳐 500만 자까지다. 앞의 두 파일(380만 자)은 글이 오고 셋째는 빠진다
  const big = await work('큰 그리기');
  await op(big, [{ op: 'shape.big', input: { count: 3, chars: 1_900_000 } }]);
  const bigSvg = await save(big, 'svg');
  assert.equal(bigSvg.ok, true, JSON.stringify(bigSvg));
  assert.match(await download(big, bigSvg.output), new RegExp(`<desc>file-1:text1900002:${PLUGIN},file-2:text1900002:${PLUGIN},file-3:omitted:${PLUGIN}</desc>`));
});

test('HTML 의 JSON 자리: 내려받기와 묶음에서 데이터 칸의 "asset:키" 를 파일의 JSON 으로 바꾸고 </script 는 바꿔 적힌다. 되돌리면 옛 파일 id 를 다시 쓴다', async () => {
  const doc = await work('JSON 자리');
  const raw = JSON.stringify({ t: '</script><script>alert(1)</script>', u: '\u2028&\'', n: [1.5, -2] });
  const first = await op(doc, [put({ text: '모양', shape: '@s' }, [file('@s', raw)])]);
  const id = first.created.find((c: string) => c.startsWith('k'));
  const saved = await save(doc, 'html');
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const page = await download(doc, saved.output);
  assert.equal(page.split('</script>').length - 1, 1, '닫는 태그는 데이터 칸의 것 하나다');
  assert.doesNotMatch(page, /asset:s1/);
  assert.match(page, /\\u003c\/script\\u003e/);
  assert.deepEqual(JSON.parse(dataOf(page)), { shapes: [JSON.parse(raw)], seen: `file-1:none:${PLUGIN}` });
  const stored = await storage.transaction(doc, (tx) => tx.output(saved.output));
  assert.deepEqual(stored?.assets?.map((x) => [x.key, x.file, x.as]), [['s1', 'file-1', 'json']]);
  // 작업 묶음의 outputs/ 도 같은 글이다
  const zip = path.join(dataDir, `${doc}.zip`);
  await exportWorkBundle(storage, doc, zip, { tmpDir: fs.mkdtempSync(path.join(dataDir, 'tmp-')) });
  assert.equal((await readZipEntry(zip, 'outputs/shapes.html')).toString('utf8'), page);
  // 다른 파일로 바꾼 뒤 되돌리면 옛 파일 id 를 다시 가리키고, 그 파일은 그대로 있어 다시 합친다
  await op(doc, [put({ text: '모양', shape: '@s' }, [file('@s', '{"v":2}')], { note: id })]);
  assert.equal((await contentOf(doc, id)).shape, 'file-2');
  const restored = await api(`/api/documents/${doc}/restore`, { requestId: rid(), base: await latestOf(doc), to: first.revision });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal((await contentOf(doc, id)).shape, 'file-1');
  const again = await save(doc, 'html');
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(JSON.parse(dataOf(await download(doc, again.output))).shapes, [JSON.parse(raw)]);
  // 먼저 저장한 출력도 그대로 내려받는다
  assert.equal(await download(doc, saved.output), page);
});

test('HTML 의 JSON 자리 거절: 칸 밖의 asset:키, svg 의 JSON 자리, JSON 이 아닌 파일. 아무것도 저장하지 않는다', async () => {
  const doc = await work('JSON 자리 거절');
  const count = async () => ((await api(`/api/documents/${doc}/outputs`)).outputs as unknown[]).length;
  const res = await op(doc, [put({ text: '밖', shape: '@s', outside: true }, [file('@s', '{"a":1}')])]);
  const id = res.created.find((c: string) => c.startsWith('k'));
  const before = await count();
  const outsideBlock = await save(doc, 'html');
  assert.equal(outsideBlock.ok, false);
  assert.equal(outsideBlock.error, 'PLUGIN_FAILURE');
  assert.match(outsideBlock.summary, /Asset s1 of the plugin output is a JSON asset \(as: "json"\).*Nothing was saved/);
  await op(doc, [put({ text: '그림', shape: 'file-1', svgJson: true }, undefined, { note: id })]);
  const svg = await save(doc, 'svg');
  assert.equal(svg.error, 'PLUGIN_FAILURE');
  assert.match(svg.summary, /That goes only in an HTML output, not in svg/);
  // 사람이 넣은 JSON 이 아닌 글 파일을 JSON 자리로 쓰면 쪽을 만들지 않는다
  const up = await (await fetch(`${server.url}/api/documents/${doc}/files?name=x.json`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: '{"a":' })).json();
  await op(doc, [put({ text: '글', shape: up.file.id }, undefined, { note: id })]);
  const notJson = await save(doc, 'html');
  assert.equal(notJson.error, 'PLUGIN_FAILURE');
  assert.match(notJson.summary, new RegExp(`Asset s1 puts ${up.file.id} \\(x\\.json\\) into the page as JSON, but the file is not JSON`));
  assert.equal(await count(), before, '출력이 늘지 않는다');
});

test('마이그레이션 16: 옛 SQLite 저장소(15 까지)를 열면 files.plugin 칸을 더하고 옛 파일은 표시가 없다', async () => {
  const dbFile = path.join(dataDir, 'old-16.sqlite');
  const first = await openStorage(`sqlite:${dbFile}`);
  await new Auth(first).ensureDefaults();
  const eng = new Engine(first, runner, new Map([[PLUGIN, shapeFixture]]));
  const made = await eng.createDocument({ participant: HUMAN_ID }, { title: '옛 작업', plugin: PLUGIN });
  const doc = made.documentId!;
  const r = await eng.apply({ documentId: doc, participant: HUMAN_ID, tool: { name: 'test' } }, { requestId: rid(), base: (await first.transaction(doc, (tx) => tx.latestRevision()))!, steps: [put({ text: 'a', shape: '@a' }, [file('@a', '[1]')])] });
  assert.equal(r.ok, true, JSON.stringify(r));
  await first.close();
  const db = new Database(dbFile);
  db.exec('ALTER TABLE files DROP COLUMN plugin');
  db.exec('DELETE FROM schema_migrations WHERE version >= 16');
  db.close();
  const reopened = await openStorage(`sqlite:${dbFile}`);
  try {
    assert.equal(SCHEMA_VERSION, 17);
    assert.equal(await reopened.schemaVersion(), 17);
    assert.ok((await reopened.tables()).find((t) => t.name === 'files')!.columns.includes('plugin'));
    assert.deepEqual((await reopened.transaction(doc, (tx) => tx.workFiles())).map((f) => [f.id, f.plugin]), [['file-1', null]]);
  } finally {
    await reopened.close();
  }
});

// ---- 화면의 readFile(host.js) ----

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

/** host.js 의 파일 목록 칸과 readFile 을 가짜 api, fetch 로 돌린다. lists 는 api 가 차례로 돌려줄 목록이고 bodies 는 파일 id 의 원본 바이트다. */
function hostFiles(lists: Array<Array<Record<string, unknown>>>, bodies: Record<string, Buffer>) {
  const calls = { api: 0, fetch: [] as string[] };
  const env = vm.createContext({
    ...hostLang('ko'),
    lang: 'ko',
    documentId: 'doc-1',
    key: 'k',
    TextDecoder,
    Blob,
    URLSearchParams,
    api: async () => ({ files: lists[Math.min(calls.api++, lists.length - 1)] }),
    fetch: async (url: string) => {
      calls.fetch.push(url);
      const id = /files\/([^/?]+)/.exec(url)![1];
      return { ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, blob: async () => new Blob([new Uint8Array(bodies[id])]), text: async () => bodies[id].toString('utf8') };
    },
    dataUrlOf: async (blob: Blob) => `data:;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`,
    fileCard: async () => 'card',
    refreshFolderBand: () => undefined,
    refusalText: (o: { summary?: string }) => String(o.summary),
  });
  const files = slice('let fileListOf = null;', '/** 지금 화면에서 파일을 더할 때의 한도');
  const read = slice('  async readFile(params) {', '  /**\n   * 작업의 파일 하나를 원본 그대로 사람에게 내려받게 한다');
  vm.runInContext(`${files}\nthis.methods = {\n${read}};`, env);
  return { methods: (env as unknown as { methods: { readFile(p: unknown): Promise<Record<string, unknown>> } }).methods, calls };
}

const fact = (id: string, more: Record<string, unknown> = {}) => ({ id, kind: 'text', mediaType: 'application/json; charset=utf-8', encoding: 'utf-8', bytes: 10, fileName: `${id}.json`, large: false, original: true, location: 'db', reduced: null, ...more });

test('화면의 readFile: DB 의 작은 글 파일 원본은 dataUrl 과 함께 글(text)을 준다. 목록에 없으면 한 번만 다시 읽는다', async () => {
  const json = '{"모양":[1,2]}';
  const { methods, calls } = hostFiles(
    [[fact('file-1')], [fact('file-1'), fact('file-2'), fact('file-3', { encoding: 'utf-16le', mediaType: 'text/plain; charset=utf-16le' }), fact('file-4', { encoding: 'x-none' }), fact('file-5', { kind: 'image', mediaType: 'image/png', encoding: null })]],
    { 'file-1': Buffer.from('[1]'), 'file-2': Buffer.from(json), 'file-3': Buffer.from('가나', 'utf16le'), 'file-4': Buffer.from('"é"'), 'file-5': Buffer.from([0x89, 0x50]) },
  );
  // 기억한 목록(file-1 만)에 없는 file-2 는 목록을 한 번 다시 읽고 찾는다
  const two = await methods.readFile({ file: 'file-2', original: true });
  assert.equal(calls.api, 2);
  assert.equal(two.ok, true, JSON.stringify(two));
  assert.equal(two.text, json);
  assert.equal(two.dataUrl, `data:;base64,${Buffer.from(json).toString('base64')}`, '옛 화면이 쓰는 dataUrl 도 그대로다');
  // 인코딩대로 푼다. 브라우저가 모르는 이름이면 UTF-8 이다
  assert.equal((await methods.readFile({ file: 'file-3', original: true })).text, '가나');
  assert.equal((await methods.readFile({ file: 'file-4', original: true })).text, '"é"');
  // 그림은 글이 없다
  const png = await methods.readFile({ file: 'file-5', original: true });
  assert.equal('text' in png, false);
  assert.ok(String(png.dataUrl).startsWith('data:'));
  // 다시 읽어도 없으면 없는 파일이다(한 번만 다시 읽는다)
  const before = calls.api;
  const none = await methods.readFile({ file: 'file-9', original: true });
  assert.equal(none.error, 'TARGET_NOT_FOUND');
  assert.equal(calls.api, before + 1);
});
