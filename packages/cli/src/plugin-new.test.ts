// 플러그인 시작 틀(template/plugin)과 aic plugin new, guide, install <폴더> 의 시험. 시작 틀로 만든 플러그인을 코어에 올려
// describe 의 조작이 실제로 저장되고 개념 읽기에 보이는지, 설치 패키지에 시작 틀과 지침 파일이 들어가는지 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, readBundle } from '../../manifest/src/index.ts';
import { PluginRunner, readInstalled } from '../../core/src/index.ts';
import { startCore } from '../../core/src/start.ts';
import { installFolder, isBundleSource, isPluginFolder, newPlugin, newPluginLines, packPlugin, readPluginGuide } from './plugins.ts';
import { layout } from './paths.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-new-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const runner = await PluginRunner.create();
const l = layout(here);
const FILES = ['LICENSE', 'README.md', 'docs/manual.md', 'logic.js', 'manifest.json', 'ui/icon.svg', 'ui/index.html'];

test('aic plugin new 는 시작 틀을 복사해 id 와 이름을 바꾸고, 그 폴더는 pack 과 사이트 검사를 지난다', () => {
  const parent = tmp();
  const dir = path.join(parent, 'plugin-groceries');
  const made = newPlugin(l.templateDir, 'rawdev.groceries', dir);
  assert.deepEqual(made, { dir, id: 'rawdev.groceries', title: 'groceries' });

  const packed = packPlugin(dir, runner);
  assert.equal(packed.registryProblem, null);
  assert.deepEqual(packed.notices, [], '시작 틀에는 설명서와 대표 아이콘이 있어 알림이 없다(037 6절, 036 16절)');
  assert.equal(packed.bundle.manifest.icon, 'ui/icon.svg');
  assert.equal(packed.fileName, 'rawdev.groceries-0.1.0.tgz');
  assert.deepEqual([...packed.bundle.files.keys()].sort(), FILES);
  const m = packed.bundle.manifest;
  assert.deepEqual(
    { id: m.id, title: m.title, version: m.version, dataVersion: m.dataVersion, protocol: m.protocol, license: m.license, logic: m.logic, ui: m.ui, manual: m.manual, requires: m.requires },
    { id: 'rawdev.groceries', title: 'groceries', version: '0.1.0', dataVersion: 1, protocol: PROTOCOL_VERSION, license: 'Apache-2.0', logic: 'logic.js', ui: 'ui/index.html', manual: 'docs/manual.md', requires: { os: 'any', external: [] } },
  );
  // 설명서의 첫 줄 제목이 이름으로 바뀐다
  assert.ok(fs.readFileSync(path.join(dir, 'docs', 'manual.md'), 'utf8').startsWith('# groceries manual\n'));
  assert.ok(fs.readFileSync(path.join(l.templateDir, 'docs', 'manual.md'), 'utf8').startsWith('# List manual\n'), '시작 틀의 설명서는 그대로다');
  assert.ok(m.about && m.examples && m.examples.length > 0);

  // 논리의 id 와 이름도 바뀐다. 코어가 예약한 조작 이름(core.)은 없고, 조작마다 입력 설명과 예가 있다
  const d = runner.call(runner.load(dir), 'describe', []);
  assert.deepEqual({ id: d.id, title: d.title, version: d.version }, { id: 'rawdev.groceries', title: 'groceries', version: '0.1.0' });
  assert.ok(d.aiGuide.includes('The groceries screen (rawdev.groceries)'), d.aiGuide);
  for (const o of d.operations) {
    assert.ok(!o.op.startsWith('core.'), o.op);
    assert.ok(Object.keys(o.input).length > 0 && Array.isArray(o.example), o.op);
  }
  assert.ok(fs.readFileSync(path.join(dir, 'ui', 'index.html'), 'utf8').includes('<title>groceries</title>'));
  assert.ok(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').startsWith('# groceries\n'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(l.templateDir, 'manifest.json'), 'utf8')).id, 'my.list', '시작 틀은 그대로다');

  const lines = newPluginLines(made, parent);
  assert.equal(lines[0], `Created the folder for plugin rawdev.groceries (groceries): ${dir}`);
  assert.ok(lines.some((x) => x.includes('aic plugin pack plugin-groceries')));
  assert.ok(lines.some((x) => x.includes('aic plugin install plugin-groceries')));
  assert.ok(lines.some((x) => x.includes('aic plugin guide')));
  assert.ok(newPluginLines(made, path.join(parent, 'elsewhere')).some((x) => x.includes(`aic plugin pack ${dir}`)), '지금 폴더 밖이면 절대 경로다');

  // 비어 있지 않은 폴더, 틀린 id, 코어가 예약한 id, 파일은 거절하고 아무것도 만들지 않는다
  assert.throws(() => newPlugin(l.templateDir, 'rawdev.other', dir), /is not empty/);
  for (const bad of ['groceries', 'Rawdev.groceries', 'rawdev.g', 'rawdev.groceries.x', 'rawdev.장보기', 'aic.link']) {
    const to = path.join(parent, `bad-${bad.length}-${bad.replace(/[^a-z]/gi, '')}`);
    assert.throws(() => newPlugin(l.templateDir, bad, to), /account\.plugin-name|a name built into the core/, bad);
    assert.equal(fs.existsSync(to), false, bad);
  }
  const file = path.join(parent, 'a-file');
  fs.writeFileSync(file, 'x');
  assert.throws(() => newPlugin(l.templateDir, 'rawdev.file', file), /is not a folder/);
  assert.throws(() => newPlugin(path.join(parent, 'no-template'), 'rawdev.none', path.join(parent, 'none')), /The starter template is missing/);
  // 빈 폴더는 받는다
  const empty = path.join(parent, 'empty');
  fs.mkdirSync(empty);
  newPlugin(l.templateDir, 'rawdev.empty', empty);
  assert.deepEqual([...packPlugin(empty, runner).bundle.files.keys()].sort(), FILES);
});

test('이름에 따옴표, 역슬래시, $&, < 가 있어도 논리와 화면에 그대로 들어가고, 여러 줄이나 너무 긴 이름은 거절한다', () => {
  const title = `철수's \\ $& <목록>`;
  const dir = path.join(tmp(), 'p');
  newPlugin(l.templateDir, 'rawdev.quote', dir, { title });
  const p = runner.load(dir);
  assert.equal(p.manifest.title, title);
  assert.equal(runner.call(p, 'describe', []).title, title);
  assert.ok(fs.readFileSync(path.join(dir, 'ui', 'index.html'), 'utf8').includes("<title>철수's \\ $&amp; &lt;목록&gt;</title>"));
  assert.ok(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').startsWith(`# ${title}\n`));
  assert.equal(packPlugin(dir, runner).registryProblem, null);
  assert.throws(() => newPlugin(l.templateDir, 'rawdev.lines', path.join(tmp(), 'q'), { title: '두\n줄' }), /must be a single line/);
  assert.throws(() => newPlugin(l.templateDir, 'rawdev.long', path.join(tmp(), 'q'), { title: '가'.repeat(101) }), /title is over 100 characters/);
});

/** 상태를 손으로 들고 plan 만 불러 차례를 본다. 새 줄은 item<번호> 로 짓는다(코어와 같다). */
function planWorld(dir: string) {
  const plugin = runner.load(dir);
  const records: Record<string, { id: string; type: string; owner: string; content: { title: string; order: string } }> = {};
  let n = 0;
  const plan = (op: { op: string; as?: string; input?: Record<string, unknown> }) =>
    runner.call(plugin, 'plan', [{ records }, op, { tempNames: op.as ? [op.as] : [], stepIndex: 0 }]) as { error?: string; summary: string; changes?: { id: string; type: string; after: { title: string; order: string } | null }[] };
  const apply = (op: { op: string; input?: Record<string, unknown> }) => {
    const r = plan(op);
    assert.equal(r.error, undefined, r.summary);
    for (const c of r.changes!) {
      const id = c.id.startsWith('$') ? `item${(n += 1)}` : c.id;
      if (c.after === null) delete records[id];
      else records[id] = { id, type: c.type, owner: 'p1', content: c.after };
    }
    return r;
  };
  const titles = () =>
    Object.values(records)
      .sort((a, b) => (a.content.order < b.content.order ? -1 : a.content.order > b.content.order ? 1 : a.id < b.id ? -1 : 1))
      .map((r) => r.content.title);
  return { plugin, records, plan, apply, titles, idOf: (title: string) => Object.values(records).find((r) => r.content.title === title)!.id };
}

test('시작 틀의 차례: 맨 앞, 사이, 맨 뒤에 넣고 옮기기를 여러 번 되풀이해도 차례가 맞고, 같은 입력이면 같은 결과다', () => {
  const dir = path.join(tmp(), 'p');
  newPlugin(l.templateDir, 'rawdev.order', dir);
  const w = planWorld(dir);
  const model: string[] = [];
  // 시각과 난수가 없는 격리 실행기에 맞춰, 자리는 정해진 수열로 고른다
  let x = 7;
  const next = (k: number) => (x = (x * 1103515245 + 12345) % 2147483648) % k;
  for (let i = 0; i < 160; i += 1) {
    const title = `줄${i}`;
    const kind = next(4);
    if (kind === 0 || model.length === 0) {
      w.apply({ op: 'item.add', input: { title, after: null } });
      model.unshift(title);
    } else if (kind === 1) {
      w.apply({ op: 'item.add', input: { title } });
      model.push(title);
    } else if (kind === 2) {
      const at = next(model.length);
      w.apply({ op: 'item.add', input: { title, after: w.idOf(model[at]) } });
      model.splice(at + 1, 0, title);
    } else {
      const from = next(model.length);
      const moving = model.splice(from, 1)[0];
      const at = model.length === 0 ? -1 : next(model.length + 1) - 1;
      w.apply({ op: 'item.move', input: { item: w.idOf(moving), after: at < 0 ? null : w.idOf(model[at]) } });
      model.splice(at + 1, 0, moving);
      // 옮긴 자리를 채우려고 새 줄도 하나 더한다
      w.apply({ op: 'item.add', input: { title } });
      model.push(title);
    }
    assert.deepEqual(w.titles(), model, `${i}번째`);
  }
  for (const r of Object.values(w.records)) assert.match(r.content.order, /^[0-9a-z]*[1-9a-z]$/);
  // 같은 상태와 입력이면 같은 결과다
  const op = { op: 'item.add', input: { title: '끝', after: w.idOf(model[3]) } };
  assert.equal(JSON.stringify(w.plan(op)), JSON.stringify(w.plan(op)));
  const project = () => JSON.stringify(runner.call(w.plugin, 'project', [{ records: w.records }, null, []]));
  assert.equal(project(), project());
  // 거절은 까닭과 함께 돌려준다
  assert.equal(w.plan({ op: 'constructor' }).error, 'INVALID_INPUT');
  assert.equal(w.plan({ op: 'item.update', input: { item: 'item9999', title: 'x' } }).error, 'TARGET_NOT_FOUND');
  assert.equal(w.plan({ op: 'item.move', input: { item: 'item1', after: 'item1' } }).error, 'INVALID_INPUT');
  assert.equal(w.plan({ op: 'item.add', as: '$우유', input: { title: '$우유' } }).error, 'INVALID_INPUT', '임시 이름과 같은 이름');
  assert.equal(w.plan({ op: 'item.add', input: { title: '가'.repeat(201) } }).error, 'INVALID_INPUT');
});

test('시작 틀로 만든 플러그인을 코어에 올려 describe 의 조작 예를 그대로 보내고, 사람의 조작까지 개념 읽기에 보인다', { timeout: 60_000 }, async () => {
  const parent = tmp();
  newPlugin(l.templateDir, 'rawdev.groceries', path.join(parent, 'plugin-groceries'));
  const core = await startCore({ port: 0, data: tmp(), language: 'ko', pluginDirs: [parent], log: () => {}, error: () => {} });
  try {
    assert.deepEqual([...core.plugins.keys()], ['rawdev.groceries']);
    const ui = await fetch(`${core.url}/plugin/rawdev.groceries/ui/index.html`);
    assert.equal(ui.status, 200);
    assert.match(ui.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
    assert.ok((await ui.text()).includes('<title>groceries</title>'));

    const call = async (key: string, p: string, body?: unknown) => {
      const res = await fetch(`${core.url}${p}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(res.status, 200, p);
      return (await res.json()) as Record<string, any>;
    };
    const { ai, human } = core.keys;
    const doc = await call(human, '/api/documents', { title: '장보기', plugin: 'rawdev.groceries' });
    const id = doc.documentId as string;
    let base = doc.revision as string;
    const concept = (key: string, q = '') => call(key, `/api/documents/${id}/concept${q}`);
    const op = async (key: string, steps: unknown[]) => {
      const r = await call(key, `/api/documents/${id}/operations`, { requestId: randomUUID(), base, steps });
      if (r.ok) base = r.revision;
      return r;
    };
    const rows = (json: { items: { id: string; title: string }[] }) => json.items.map((x) => `${x.id} ${x.title}`);
    const empty = await concept(ai);
    assert.deepEqual(empty.body, { items: [] });
    assert.match(empty.text, /groceries is empty/);

    // describe 의 조작마다 예를 차례로 그대로 보낸다(AI 의 apply_operation 과 같은 길)
    const described = runner.call(core.plugins.get('rawdev.groceries')!, 'describe', []);
    const expected: Record<string, string[]> = {
      'item.add': ['item1 Buy milk', 'item2 Buy bread'],
      'item.update': ['item1 Buy two cartons of milk', 'item2 Buy bread'],
      'item.move': ['item2 Buy bread', 'item1 Buy two cartons of milk'],
      'item.remove': ['item2 Buy bread'],
    };
    assert.deepEqual(described.operations.map((o) => o.op), Object.keys(expected));
    for (const o of described.operations) {
      const r = await op(ai, o.example as unknown[]);
      assert.equal(r.ok, true, `${o.op}: ${JSON.stringify(r)}`);
      assert.deepEqual(rows((await concept(ai)).body), expected[o.op], o.op);
    }

    // AI 가 고친 뒤라 커서가 AI 에게 있다(032 33절). 사람이 가져온 뒤 고친다
    assert.equal((await call(human, `/api/documents/${id}/cursor`, { action: 'take' })).taken, true);
    // 사람이 화면에서 하듯 보낸다. 한 요청에 셋을 더하고(뒤 줄은 앞 줄의 $이름 뒤에), 다음 요청에서 옮기고 고치고 지운다
    const added = await op(human, [
      { op: 'item.add', as: '$a', input: { title: '달걀', after: null } },
      { op: 'item.add', as: '$b', input: { title: '두부', after: '$a' } },
      { op: 'item.add', input: { title: '사과' } },
    ]);
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.ids.$a, 'item3');
    assert.equal(added.ids.$b, 'item4');
    assert.deepEqual(rows((await concept(human)).body), ['item3 달걀', 'item4 두부', 'item2 Buy bread', 'item5 사과']);
    const changed = await op(human, [
      { op: 'item.move', input: { item: 'item5', after: 'item3' } },
      { op: 'item.update', input: { item: 'item4', title: '두부 한 모' } },
      { op: 'item.remove', input: { item: 'item2' } },
    ]);
    assert.equal(changed.ok, true, JSON.stringify(changed));
    const final = ['item3 달걀', 'item5 사과', 'item4 두부 한 모'];
    assert.deepEqual(rows((await concept(human)).body), final);
    // 가져온 사람이 커서를 쥐고 있다. 아래의 AI 조작이 커서가 아니라 조작 때문에 거절되는지 보려고 [Done] 으로 돌려준다(032 47절 5번,
    // rawdev 2026-12-06). 예전에는 커서가 늘 사람에게 있는 것으로 보여 AI 가 바로 썼다
    assert.equal((await call(human, `/api/documents/${id}/cursor`, { action: 'done' })).changed, true);
    // AI 의 읽기: 화면이 그리는 withOthers 에는 바로 보이고, 합친 뒤에는 AI 가 읽는 글에도 보인다
    assert.deepEqual(rows((await concept(ai)).withOthers), final);
    assert.equal((await op(ai, [])).ok, true);
    const read = await concept(ai);
    assert.deepEqual(rows(read.body), final);
    assert.match(read.text, /groceries \(3 lines\)\n1\. \(item3\) 달걀\n2\. \(item5\) 사과\n3\. \(item4\) 두부 한 모/);

    // 좁혀 읽기. 범위의 줄만 글에 나온다
    const scoped = await concept(ai, '?scope=item5');
    assert.match(scoped.text, /Lines read: item5/);
    assert.match(scoped.text, /2\. \(item5\) 사과/);
    assert.doesNotMatch(scoped.text, /\(item3\) 달걀/);
    const badScope = await concept(ai, '?scope=item2');
    assert.equal(badScope.ok, false);
    assert.equal(badScope.error, 'TARGET_NOT_FOUND');

    // 거절은 요청 전체를 막고 까닭을 돌려준다
    const before = base;
    for (const [steps, code] of [
      [[{ op: 'item.rename', input: { item: 'item3', title: 'x' } }], 'INVALID_INPUT'],
      [[{ op: 'item.update', input: { item: 'item2', title: 'x' } }], 'TARGET_NOT_FOUND'],
      [[{ op: 'item.add', input: { title: '  ' } }], 'INVALID_INPUT'],
      [[{ op: 'item.add', input: { title: '김' } }, { op: 'item.remove', input: { item: 'item99' } }], 'TARGET_NOT_FOUND'],
    ] as const) {
      const r = await op(ai, [...steps]);
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal(r.error, code, JSON.stringify(r));
    }
    assert.equal(base, before);
    assert.deepEqual(rows((await concept(ai)).body), final, '거절된 요청의 앞 조작도 남지 않는다');
  } finally {
    await core.close();
  }
});

test('aic plugin install <폴더> 는 검사해 묶은 뒤 데이터 폴더의 plugins/plugin-<id> 에 설치한다', () => {
  const parent = tmp();
  const dir = path.join(parent, 'plugin-groceries');
  newPlugin(l.templateDir, 'rawdev.groceries', dir);
  assert.equal(isPluginFolder(dir), true);
  assert.equal(isBundleSource(dir), false, '폴더는 묶음 파일로 읽지 않는다');
  assert.equal(isBundleSource('rawdev.groceries-0.1.0.tgz'), true);
  assert.equal(isPluginFolder(path.join(parent, 'rawdev.groceries')), false);

  const data = tmp();
  const lines: string[] = [];
  const rec = installFolder({ data, bundled: [] }, dir, runner, false, (x) => lines.push(x));
  assert.deepEqual([rec.id, rec.version, rec.direct, rec.registry], ['rawdev.groceries', '0.1.0', true, undefined]);
  assert.ok(lines.includes(`Installed rawdev.groceries 0.1.0 (${dir})`), lines.join('\n'));
  const installed = path.join(data, 'plugins', 'plugin-rawdev.groceries');
  assert.deepEqual(fs.readdirSync(installed).sort(), ['LICENSE', 'README.md', 'docs', 'logic.js', 'manifest.json', 'ui']);
  assert.ok(fs.existsSync(path.join(installed, 'docs', 'manual.md')), '설명서도 설치된다(037 5.1절)');
  assert.equal(readInstalled(data).get('rawdev.groceries')?.version, '0.1.0');

  // 고쳐서 같은 버전을 다시 설치하면 덮어쓴다
  fs.appendFileSync(path.join(dir, 'logic.js'), '\n// 고침\n');
  installFolder({ data, bundled: [] }, dir, runner, false, () => {});
  assert.ok(fs.readFileSync(path.join(installed, 'logic.js'), 'utf8').endsWith('// 고침\n'));

  // 사이트에 올릴 때만 필요한 칸이 빠지면 알리기만 하고 설치한다
  const local = path.join(parent, 'plugin-local');
  newPlugin(l.templateDir, 'rawdev.local', local);
  const m = JSON.parse(fs.readFileSync(path.join(local, 'manifest.json'), 'utf8'));
  delete m.about;
  fs.writeFileSync(path.join(local, 'manifest.json'), JSON.stringify(m));
  const localLines: string[] = [];
  installFolder({ data, bundled: [] }, local, runner, false, (x) => localLines.push(x));
  assert.ok(localLines.some((x) => x.includes('Fix before uploading to the site') && x.includes('about')), localLines.join('\n'));

  // 논리가 describe 에 답하지 않거나 manifest 가 없는 폴더는 설치하지 않는다
  const broken = path.join(parent, 'plugin-broken');
  newPlugin(l.templateDir, 'rawdev.broken', broken);
  fs.writeFileSync(path.join(broken, 'logic.js'), 'globalThis.__aicPlugin = {};\n');
  assert.throws(() => installFolder({ data, bundled: [] }, broken, runner, false, () => {}), /describe/);
  assert.equal(fs.existsSync(path.join(data, 'plugins', 'plugin-rawdev.broken')), false);
  assert.throws(() => installFolder({ data, bundled: [] }, tmp(), runner, false, () => {}), / has no manifest\.json$/);
});

test('명령으로 부른다: aic plugin new 는 ./plugin-<이름> 에 만들고, install <폴더> 는 설치하고, guide 는 지침을 보인다', { timeout: 120_000 }, () => {
  const cwd = tmp();
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd });
  const made = aic('plugin', 'new', 'rawdev.cli-made', '--title', '명령 목록');
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /Created the folder for plugin rawdev\.cli-made \(명령 목록\)/);
  assert.match(made.stdout, /aic plugin install plugin-cli-made/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'plugin-cli-made', 'manifest.json'), 'utf8')).title, '명령 목록');
  const again = aic('plugin', 'new', 'rawdev.cli-made');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /is not empty/);
  const badId = aic('plugin', 'new', 'CliMade');
  assert.equal(badId.status, 1);
  assert.match(badId.stderr, /account\.plugin-name/);
  assert.equal(fs.existsSync(path.join(cwd, 'plugin-CliMade')), false);

  const data = tmp();
  const installed = aic('plugin', 'install', 'plugin-cli-made', '--data', data);
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /Installed rawdev\.cli-made 0\.1\.0/);
  assert.match(installed.stdout, /No running core was found/);
  assert.ok(fs.existsSync(path.join(data, 'plugins', 'plugin-rawdev.cli-made', 'logic.js')));

  // 지침 파일은 다른 작업이 쓰는 중이라 아직 없을 수 있다. 있으면 그대로 보이고 없으면 없다고 알린다
  const guide = aic('plugin', 'guide');
  if (fs.existsSync(l.guideFile)) {
    assert.equal(guide.status, 0, guide.stderr);
    assert.ok(guide.stdout.trim().length > 0);
  } else {
    assert.equal(guide.status, 1);
    assert.match(guide.stderr, /The guide file is missing/);
  }
  const file = path.join(tmp(), 'guide.md');
  assert.throws(() => readPluginGuide(file), /The guide file is missing/);
  fs.writeFileSync(file, '# 지침\n');
  assert.equal(readPluginGuide(file), '# 지침\n');
});

test('aic plugin pack 은 폴더에 build.mjs 가 있으면 그 폴더에서 먼저 돌리고 출력을 보인다. 실패하면 묶지 않는다. install <폴더> 는 돌리지 않는다(rawdev 2026-11-30)', { timeout: 120_000 }, () => {
  const cwd = tmp();
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd });
  const dir = path.join(cwd, 'plugin-built');
  newPlugin(l.templateDir, 'rawdev.built', dir);
  // build.mjs 는 그 폴더에서 돈다(상대 경로). 화면 파일을 다시 쓰고 한 줄을 찍는다
  fs.writeFileSync(path.join(dir, 'build.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('ui/index.html', fs.readFileSync('ui/index.html', 'utf8').replace('</body>', '<!-- built -->\\n</body>'));\nconsole.log('빌드 출력: 화면 파일을 다시 썼다');\n");
  const out = path.join(cwd, 'built.tgz');
  const packed = aic('plugin', 'pack', dir, '--out', out);
  assert.equal(packed.status, 0, packed.stderr);
  const at = (s: string) => packed.stdout.indexOf(s);
  assert.ok(at(`Running build.mjs before packing: node build.mjs (${dir})`) >= 0, packed.stdout);
  assert.ok(at('빌드 출력: 화면 파일을 다시 썼다') > at('Running build.mjs before packing'), `빌드의 출력은 알린 줄 뒤에 나온다\n${packed.stdout}`);
  assert.ok(at('Made the package') > at('빌드 출력'), `묶음은 빌드한 뒤에 만든다\n${packed.stdout}`);
  const bundle = readBundle(fs.readFileSync(out));
  assert.ok(bundle.files.get('ui/index.html')!.toString('utf8').includes('<!-- built -->'), '빌드한 화면 파일이 묶음에 들었다');
  assert.equal(bundle.files.has('build.mjs'), false);

  // 빌드가 실패하면 그 출력과 까닭을 보이고 묶음 파일을 만들지 않는다
  fs.writeFileSync(path.join(dir, 'build.mjs'), "console.error('빌드 오류: 일부러 실패');\nprocess.exit(3);\n");
  const failedOut = path.join(cwd, 'failed.tgz');
  const failed = aic('plugin', 'pack', dir, '--out', failedOut);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /빌드 오류: 일부러 실패/);
  assert.match(failed.stderr, /build\.mjs failed \(exit code 3\)\. Nothing was packed/);
  assert.equal(fs.existsSync(failedOut), false);

  // build.mjs 가 없으면 돌리지 않는다
  const plain = path.join(cwd, 'plugin-plain');
  newPlugin(l.templateDir, 'rawdev.plain', plain);
  const plainPacked = aic('plugin', 'pack', plain, '--out', path.join(cwd, 'plain.tgz'));
  assert.equal(plainPacked.status, 0, plainPacked.stderr);
  assert.ok(!plainPacked.stdout.includes('build.mjs'), plainPacked.stdout);

  // install <폴더> 는 build.mjs 를 돌리지 않는다(실패하는 build.mjs 가 있어도 설치한다)
  const data = tmp();
  const installed = aic('plugin', 'install', dir, '--data', data);
  assert.equal(installed.status, 0, installed.stderr);
  assert.ok(!installed.stdout.includes('build.mjs') && !installed.stderr.includes('빌드 오류'), installed.stdout + installed.stderr);
});

test('설치 패키지에 시작 틀과 지침 파일이 들어가고 layout 이 그 위치를 가리킨다', { timeout: 120_000 }, () => {
  const build = path.resolve(here, '..', 'build.mjs');
  const out = path.join(tmp(), 'pkg');
  const hadGuide = fs.existsSync(l.guideFile);
  const r = spawnSync(process.execPath, [build, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const li = layout(path.join(out, 'bin'));
  assert.equal(li.mode, 'installed');
  assert.equal(li.templateDir, path.join(out, 'template', 'plugin'));
  assert.equal(li.guideFile, path.join(out, 'plugin-guide.md'));
  for (const f of FILES) assert.equal(fs.readFileSync(path.join(li.templateDir, f), 'utf8'), fs.readFileSync(path.join(l.templateDir, f), 'utf8'), f);
  if (hadGuide) assert.ok(fs.existsSync(li.guideFile), '지침 파일이 있으면 설치 패키지에도 들어간다');
  // 설치 패키지의 시작 틀로도 만들어진다
  const dir = path.join(tmp(), 'plugin-from-dist');
  newPlugin(li.templateDir, 'rawdev.from-dist', dir);
  assert.equal(packPlugin(dir, runner).registryProblem, null);
  // --out 으로 준 폴더가 비어 있지 않고 설치 패키지도 아니면 지우지 않는다
  const other = tmp();
  fs.writeFileSync(path.join(other, 'keep.txt'), 'x');
  const refused = spawnSync(process.execPath, [build, '--out', other], { encoding: 'utf8' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /is not empty and is not an install package, so it is not removed/);
  assert.ok(fs.existsSync(path.join(other, 'keep.txt')));
});
