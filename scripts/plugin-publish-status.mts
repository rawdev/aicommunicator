// 저장소의 플러그인 폴더(packages/plugin-*)와 등록 사이트를 견줘, 사이트에 올라가지 않은 것을 집계한다(읽기만 한다. 올리지 않는다).
// 폴더를 aic plugin pack 과 같은 방법으로 묶어 sha256 을 내고, 사이트의 그 버전의 sha256 과 견준다.
//   node --import tsx scripts/plugin-publish-status.mts [--registry <주소>]
// 상태: 같음(사이트의 최신 버전과 묶음이 같다), 버전 올려야 함(같은 버전인데 묶음이 다르다. 사이트는 올린 버전을 바꾸지 못한다),
// 올리지 않음(폴더의 버전이 사이트에 없다), 사이트에 없음(플러그인 자체가 없다), 묶지 못함(검사에 걸린다).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PluginRunner } from '../packages/core/src/index.ts';
import { packPlugin } from '../packages/cli/src/plugins.ts';

const args = process.argv.slice(2);
const flag = args.indexOf('--registry');
const registry = (flag >= 0 ? args[flag + 1] : process.env.AIC_REGISTRY || 'https://aic.aiakiv.net').replace(/\/+$/, '');
const root = path.resolve(import.meta.dirname, '..');
const dirs = fs
  .readdirSync(path.join(root, 'packages'))
  .filter((d) => d.startsWith('plugin-') && fs.existsSync(path.join(root, 'packages', d, 'manifest.json')))
  .sort();

const runner = await PluginRunner.create();
const rows: string[][] = [];
const todo: string[] = [];
for (const d of dirs) {
  const dir = path.join(root, 'packages', d);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { id: string; version: string };
  const dirty = execFileSync('git', ['status', '--short', '--', `packages/${d}`], { cwd: root, encoding: 'utf8' }).trim() ? '있음' : '없음';
  let local = '';
  let state = '';
  try {
    const packed = packPlugin(dir, runner);
    local = createHash('sha256').update(packed.buffer).digest('hex');
    if (packed.registryProblem) state = `묶지 못함: ${packed.registryProblem}`;
  } catch (e) {
    state = `묶지 못함: ${(e as Error).message}`;
  }
  let latest = '';
  if (!state) {
    const res = await fetch(`${registry}/api/plugins/${encodeURIComponent(manifest.id)}`, { headers: { accept: 'application/json' } });
    if (res.status === 404) state = '사이트에 없음';
    else if (!res.ok) state = `사이트가 ${res.status} 로 답함`;
    else {
      const info = (await res.json()) as { latest?: string; versions?: Array<{ version: string; sha256: string }> };
      latest = info.latest ?? '';
      const same = info.versions?.find((v) => v.version === manifest.version);
      if (!same) state = '올리지 않음';
      else if (same.sha256 !== local) state = '버전 올려야 함(같은 버전인데 묶음이 다르다)';
      else state = latest === manifest.version ? '같음' : `같음(사이트의 최신은 ${latest})`;
    }
  }
  if (state !== '같음') todo.push(`${manifest.id} ${manifest.version}: ${state}`);
  rows.push([manifest.id, manifest.version, latest || '-', dirty, state]);
}
runner.dispose?.();

const head = ['플러그인', '폴더 버전', '사이트 최신', '커밋 전 변경', '상태'];
const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (r: string[]) => r.map((c, i) => c.padEnd(width[i])).join('  ');
console.log(`등록 사이트: ${registry}`);
console.log(line(head));
for (const r of rows) console.log(line(r));
console.log(todo.length ? `\n사이트에 올라가지 않은 것 ${todo.length}개:\n${todo.map((t) => `  ${t}`).join('\n')}` : '\n모두 사이트와 같다.');
