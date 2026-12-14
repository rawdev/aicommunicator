// 설치 패키지를 packages/cli/dist 에 만든다(035 8절). dist 가 곧 npm 에 올릴 패키지의 뿌리다.
//   npm run build            (플러그인 빌드 뒤 이 파일)
//   npm pack ./packages/cli/dist
// esbuild 가 CLI 와 코어와 @aic/* 를 bin/aic.js 하나로 묶는다. 네이티브 모듈과 wasm 을 읽는 모듈은 의존으로 둔다.
// PostgreSQL 드라이버(pg)도 의존으로 둔다. --db postgres://... 일 때만 불러오므로 SQLite 만 쓰면 읽지 않는다(032 2.3절).
// MySQL 과 SQL Server 드라이버(mysql2, mssql)는 의존으로 두지 않고 drivers/ 에 한 파일씩 묶는다(032 45.1절 2번).
// SVG 를 PNG 로 그리는 resvg(@resvg/resvg-js)도 네이티브 모듈이라 의존으로 둔다. PNG 를 처음 만들 때 불러온다(032 30절 10번).
import { build } from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
// --out <폴더> 로 다른 곳에 만든다. 시험이 저장소의 dist 를 건드리지 않고 설치 패키지의 모양을 볼 때 쓴다.
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 && process.argv[outArg + 1] ? path.resolve(process.argv[outArg + 1]) : path.join(here, 'dist');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
// 만들기 전에 out 을 통째로 지운다. 다른 곳을 주었으면 비었거나 앞서 만든 설치 패키지일 때만 지운다.
if (out !== path.join(here, 'dist') && fs.existsSync(out) && fs.readdirSync(out).length > 0 && !fs.existsSync(path.join(out, 'bin', 'aic.js'))) {
  throw new Error(`${out} is not empty and is not an install package, so it is not removed. Give an empty folder or one that does not exist`);
}

// 패키지 이름은 rawdev 가 2026-11-09 정했다(035 11절 1번). rawdev 가 2026-11-25 저장소 없이 설치하게 하라고 해서 private 를 뺐다.
// 올리는 명령은 rawdev 가 직접 실행한다: npm publish ./packages/cli/dist (일회용 비밀번호를 묻는다).
const NAME = 'aicommunicator';
const cli = read(path.join(here, 'package.json'));
// MCP 공식 목록에 올리는 server.json. 목록은 npm 패키지의 mcpName 이 그 이름과 같은지 보고, 적힌 버전을 npm 에서 받는다. 어긋난 채로 올리지 않게 멈춘다.
const server = read(path.join(here, 'server.json'));
for (const [where, found] of [['version', server.version], ['packages[0].version', server.packages[0].version]]) {
  if (found !== cli.version) throw new Error(`packages/cli/server.json has ${where} ${found}, but packages/cli/package.json has ${cli.version}. Set both versions in server.json to ${cli.version}`);
}
const core = read(path.join(repo, 'packages/core/package.json'));
const EXTERNAL = ['better-sqlite3', 'pg', '@resvg/resvg-js', 'quickjs-emscripten', '@modelcontextprotocol/sdk', 'zod', 'ws'];
const dependencies = Object.fromEntries(EXTERNAL.map((name) => [name, core.dependencies[name] ?? cli.dependencies[name]]));
for (const [name, v] of Object.entries(dependencies)) if (!v) throw new Error(`Could not find the version of dependency ${name} in the package.json of core or cli`);
// MySQL 과 SQL Server 드라이버(032 45.1절 2번). 그대로 의존으로 두면 설치 크기에 66MB 가 더해지므로(mssql 의 42MB 는 Azure 로그인의 @azure/*)
// 의존에 두지 않고 각각 한 파일(drivers/<이름>.cjs)로 묶는다. 코어는 그 파일을 createRequire 로 부른다(core 의 store/server-db.ts 의 loadDriver).
// aic.js 에는 묶지 않는다(소스로 돌 때 부르는 이름이 aic.js 에 남는다)
const DRIVERS = [
  { name: 'mysql2', entry: 'mysql2/promise' },
  { name: 'mssql', entry: 'mssql' },
];
// Azure 로그인과 Always Encrypted 의 꾸러미는 거절하는 작은 대신 모듈로 바꾼다. SQL 로그인만 된다(032 45.1절 3번)
const AZURE = /^@azure\/(identity|keyvault-keys|core-auth)$/;
const azureStub = path.join(here, 'src', 'azure-stub.cjs');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'bin'), { recursive: true });

await build({
  entryPoints: [path.join(here, 'src/aic.ts')],
  outfile: path.join(out, 'bin/aic.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: [...EXTERNAL, ...DRIVERS.flatMap((d) => [d.name, d.entry])],
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __aicCreateRequire } from 'node:module';\nconst require = __aicCreateRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});

// 드라이버 묶음과 묶은 꾸러미들의 사용권 글(drivers/THIRD_PARTY_NOTICES.txt)
const coreRequire = createRequire(path.join(repo, 'packages/core/package.json'));
const bundledPackages = new Map();
for (const d of DRIVERS) {
  const result = await build({
    entryPoints: [coreRequire.resolve(d.entry)],
    outfile: path.join(out, 'drivers', `${d.name}.cjs`),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    plugins: [{ name: 'azure-stub', setup: (b) => b.onResolve({ filter: AZURE }, () => ({ path: azureStub })) }],
    // 줄여서 싣는다. 드라이버가 함수 이름을 읽는 곳이 있을 수 있어 이름은 남긴다
    minify: true,
    keepNames: true,
    legalComments: 'none',
    logLevel: 'warning',
    metafile: true,
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    const dir = packageDirOf(path.resolve(input));
    if (dir) bundledPackages.set(dir, [...(bundledPackages.get(dir) ?? []), d.name].filter((v, i, a) => a.indexOf(v) === i));
  }
}
fs.writeFileSync(path.join(out, 'drivers', 'THIRD_PARTY_NOTICES.txt'), noticesText(bundledPackages));

const copy = (from, to) => fs.cpSync(from, to, { recursive: true });

// 호스트 화면.
copy(path.join(repo, 'packages/host-ui/src'), path.join(out, 'host-ui'));

// 함께 들어가는 플러그인: packages/plugin-* 가운데 manifest 와 빌드가 있는 것. manifest, 논리 빌드, ui, LICENSE, 설명서와 예제 파일만 담는다.
const pluginNames = fs
  .readdirSync(path.join(repo, 'packages'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith('plugin-'))
  .map((e) => e.name)
  .sort();
const bundled = [];
for (const name of pluginNames) {
  const src = path.join(repo, 'packages', name);
  const manifestFile = path.join(src, 'manifest.json');
  if (!fs.existsSync(manifestFile)) continue;
  const manifest = read(manifestFile);
  if (!fs.existsSync(path.join(src, manifest.logic))) throw new Error(`Plugin ${name} has no build (${manifest.logic}). Build the plugins first with npm run build`);
  const dst = path.join(out, 'plugins', name);
  fs.mkdirSync(path.dirname(path.join(dst, manifest.logic)), { recursive: true });
  fs.copyFileSync(manifestFile, path.join(dst, 'manifest.json'));
  fs.copyFileSync(path.join(src, manifest.logic), path.join(dst, manifest.logic));
  if (fs.existsSync(path.join(src, 'ui'))) copy(path.join(src, 'ui'), path.join(dst, 'ui'));
  if (fs.existsSync(path.join(src, 'LICENSE'))) fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dst, 'LICENSE'));
  // 설명서와 예제 파일(037 5.1절). 플러그인 창의 [설명서] 와 read_plugin_manual 이 읽는다. 외부 연결의 메시지 표(032 44.2절)는
  // connectExternal 이 연결을 만들 때 복사하므로 함께 넣는다. 빠지면 messages_unreadable 로 거절된다
  const messages = (manifest.requires?.external ?? []).map((t) => t?.connect?.messages);
  for (const rel of [manifest.manual, ...(manifest.samples ?? []).map((s) => s.file), ...messages]) {
    if (typeof rel !== 'string' || !fs.existsSync(path.join(src, rel))) continue;
    fs.mkdirSync(path.dirname(path.join(dst, rel)), { recursive: true });
    fs.copyFileSync(path.join(src, rel), path.join(dst, rel));
  }
  bundled.push(`${manifest.id} ${manifest.version}`);
}

// @aic/link-protocol 은 자기 파일 위치에서 ../schema/ 를 읽는다. 묶인 파일이 bin/aic.js 이므로 패키지 뿌리의 schema/ 에 둔다.
copy(path.join(repo, 'packages/link-protocol/schema'), path.join(out, 'schema'));

// aic plugin new 가 복사하는 시작 틀과 aic plugin guide 가 보이는 지침 파일(paths.ts 의 layout). 지침 파일은 아직 없을 수 있다.
copy(path.join(here, 'template'), path.join(out, 'template'));
if (fs.existsSync(path.join(here, 'plugin-guide.md'))) fs.copyFileSync(path.join(here, 'plugin-guide.md'), path.join(out, 'plugin-guide.md'));

fs.copyFileSync(path.join(here, 'LICENSE'), path.join(out, 'LICENSE'));
fs.copyFileSync(path.join(here, 'README.md'), path.join(out, 'README.md'));

const pkg = {
  name: NAME,
  version: cli.version,
  mcpName: server.name,
  description: 'A local tool where an AI and a person work while looking at the same concept screen. Start it with the aic command and register the MCP server in your AI chat',
  license: 'MIT',
  homepage: 'https://aic.aiakiv.net',
  repository: { type: 'git', url: 'git+https://github.com/rawdev/aicommunicator.git', directory: 'packages/cli' },
  bugs: { url: 'https://github.com/rawdev/aicommunicator/issues' },
  keywords: ['aicommunicator', 'aic', 'mcp', 'ai', 'plugin'],
  publishConfig: { access: 'public' },
  type: 'module',
  bin: { aic: 'bin/aic.js' },
  engines: { node: '>=22.13' },
  dependencies,
};
fs.writeFileSync(path.join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`Built the install package: ${out} (${NAME} ${cli.version}, plugins ${bundled.join(', ') || 'none'})`);

/** 묶은 파일이 든 꾸러미의 폴더(node_modules/<이름> 이나 node_modules/@범위/<이름>). 꾸러미 밖의 파일(대신 모듈)이면 null 이다. */
function packageDirOf(file) {
  const parts = file.split(path.sep);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= parts.length) return null;
  return parts.slice(0, at + (parts[at + 1].startsWith('@') ? 3 : 2)).join(path.sep);
}

/** 묶은 꾸러미마다 이름, 버전, 사용권과 그 사용권 글. 사용권 파일이 없는 꾸러미는 package.json 의 license 만 적는다. */
function noticesText(dirs) {
  const blocks = [...dirs.entries()]
    .map(([dir, drivers]) => {
      const p = read(path.join(dir, 'package.json'));
      const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
      const text = file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : `(No license file in the package. License: ${p.license ?? 'unknown'})`;
      return { name: p.name, text: `${p.name} ${p.version} (${p.license ?? 'unknown'}), in ${drivers.map((d) => `drivers/${d}.cjs`).join(', ')}\n${'-'.repeat(72)}\n${text}\n` };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return `Third-party software bundled in drivers/mysql2.cjs and drivers/mssql.cjs of the aicommunicator install package.\nThe Azure packages (@azure/identity, @azure/keyvault-keys, @azure/core-auth) are not bundled; a small module that refuses Azure sign-in takes their place.\n\n${blocks.map((b) => b.text).join('\n')}`;
}
