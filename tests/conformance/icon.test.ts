// 플러그인의 대표 아이콘(036 16절, rawdev 2026-11-25). 코어의 플러그인 목록은 manifest 의 icon 이 가리키는 파일이 폴더에 있고 검사를
// 지날 때만 그 경로를 싣는다. 화면은 그 경로를 /plugin/<id>/<경로> 로 읽어 그림으로만 보인다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine, openStorage, pluginIcon, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { runner, story } from './helpers.ts';

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const temps: string[] = [];
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#3366cc"/></svg>';

/** 쪽지 시험 플러그인을 임시 폴더로 복사하고 manifest 에 icon 을 적는다. file 을 주면 그 내용으로 아이콘 파일을 둔다. */
function withIcon(icon: unknown, file?: { name: string; content: string }): LoadedPlugin {
  const dir = fs.mkdtempSync(path.join(fixturesDir, 'tmp-icon-'));
  temps.push(dir);
  fs.copyFileSync(path.join(fixturesDir, 'plugin-fixture', 'logic.js'), path.join(dir, 'logic.js'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...fixture.manifest, ...(icon === undefined ? {} : { icon }) }));
  if (file) {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ui', file.name), file.content);
  }
  return runner.load(dir);
}

test('플러그인 목록의 icon: 파일이 있고 검사를 지날 때만 경로를 싣는다. 없거나 틀리면 칸이 없다', async () => {
  const good = withIcon('ui/icon.svg', { name: 'icon.svg', content: ICON });
  assert.equal(pluginIcon(good), 'ui/icon.svg');
  const engine = new Engine(await openStorage('sqlite::memory:'), runner, new Map([good, story].map((p) => [p.manifest.id, p])));
  const listed = engine.availablePlugins();
  assert.equal(listed.find((p) => p.package === 'aic.fixture')!.icon, 'ui/icon.svg');
  // manifest 에 icon 이 없는 플러그인은 칸이 없다
  assert.equal(pluginIcon(fixture), null);
  assert.equal('icon' in new Engine(await openStorage('sqlite::memory:'), runner, new Map([[fixture.manifest.id, fixture]])).availablePlugins()[0], false);

  // 파일이 없다
  assert.equal(pluginIcon(withIcon('ui/icon.svg')), null);
  // 손으로 넣은 폴더는 묶음 검사를 거치지 않는다. 코어가 같은 검사로 걸러 아이콘이 없는 것으로 본다
  assert.equal(pluginIcon(withIcon('ui/icon.svg', { name: 'icon.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' })), null);
  assert.equal(pluginIcon(withIcon('ui/icon.svg', { name: 'icon.svg', content: 'PNG' })), null);
  // 폴더가 없는 플러그인(코드로 만든 것)
  assert.equal(pluginIcon({ ...good, dir: undefined }), null);
});

test('icon 의 모양이 틀린 manifest 는 올리지 않는다', () => {
  assert.throws(() => withIcon('icon.svg', { name: 'icon.svg', content: ICON }), /icon "icon\.svg" must be an SVG file \(\.svg\) directly under ui\//);
  assert.throws(() => withIcon('ui/icon.png', { name: 'icon.png', content: 'x' }), /must be an SVG file/);
});
