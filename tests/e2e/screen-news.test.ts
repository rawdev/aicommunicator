// AIC 가 새로 바뀐 뒤에도 옛 화면이 열려 있는 탭(host-screen.md 2절). 화면 파일이 다른 코어 둘을 같은 포트에 차례로 켜고, 다시 이은 알림 연결로 host.js 가
// 그것을 아는지 본다. 브라우저로 보는 것은 tests/browser/screen-news.check.mjs 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startCore } from '../../packages/core/src/start.ts';
import { hostLang } from './host-lang.ts';

process.env.AIC_NO_BROWSER = '1';
const ui = path.resolve(import.meta.dirname, '../../packages/host-ui/src');
const HOST = fs.readFileSync(path.join(ui, 'host.js'), 'utf8');

/** 이 탭이 읽은 해시가 loaded 인 화면. */
function tab(loaded: string, language: 'ko' | 'en' = 'ko') {
  const lang = hostLang(language);
  const from = HOST.indexOf('function checkScreenFiles(');
  const line = { hidden: true, children: [] as any[], drawn: 0, replaceChildren(...kids: any[]) { this.children = kids; this.drawn += 1; } };
  let reloads = 0;
  const env = vm.createContext({
    ...lang,
    document: { querySelector: () => ({ content: loaded }), getElementById: (id: string) => (id === 'screenNews' ? line : null) },
    location: { reload: () => (reloads += 1) },
    h: (tag: string, _props: unknown, text: string) => ({ tag, text }),
    button: (text: string, click: () => void) => ({ tag: 'button', text, click }),
  });
  vm.runInContext(HOST.slice(from, HOST.indexOf('\n}\n', from) + 2), env);
  return { line, warnings: lang.warnings, reloads: () => reloads, check: (now: string | null) => void (env.checkScreenFiles as (x: string | null) => void)(now) };
}

test('화면 파일이 다른 AIC 로 바뀌면 다시 이은 알림 연결이 다른 해시를 주고, 탭은 한 줄로 알린다. 스스로 새로고침하지 않는다', { timeout: 60_000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-screen-news-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const other = path.join(data, 'ui');
  fs.cpSync(ui, other, { recursive: true });
  fs.appendFileSync(path.join(other, 'host.js'), '\n// 새 화면\n');
  let port = 0;
  /** 코어를 켜서 index.html 의 해시와 사람, 원격 사람, AI 의 알림 연결이 받은 해시를 읽는다. */
  let remote = '';
  const read = async (hostUiDir?: string) => {
    const core = await startCore({ port, data: path.join(data, 'core'), language: 'ko', pluginDirs: [], openScreen: () => true, log: () => {}, error: () => {}, ...(hostUiDir ? { hostUiDir } : {}) });
    port = Number(new URL(core.url).port);
    const stop = new AbortController();
    try {
      remote ||= ((await (await fetch(`${core.url}/api/participants`, { method: 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'human', name: 'Pia' }) })).json()) as any).key;
      const events = async (key: string) => (await fetch(`${core.url}/api/events`, { headers: { authorization: `Bearer ${key}` }, signal: stop.signal })).headers.get('x-aic-screen');
      const res = await fetch(`${core.url}/`);
      assert.match(res.headers.get('content-security-policy')!, /default-src/);
      return { page: /<meta name="aic-screen" content="([^"]*)">/.exec(await res.text())![1], human: await events(core.keys.human), remote: await events(remote), ai: await events(core.keys.ai) };
    } finally {
      stop.abort();
      await core.close();
    }
  };
  const [first, again, next] = [await read(), await read(), await read(other)];
  assert.match(first.page, /^[0-9a-f]{16}$/);
  assert.deepEqual(first, { page: first.page, human: first.page, remote: first.page, ai: null });
  assert.deepEqual(again, first, '같은 파일이면 코어를 다시 켜도 같다');
  assert.notEqual(next.page, first.page);
  assert.deepEqual([next.human, next.remote], [next.page, next.page]);

  const open = tab(first.page);
  open.check(first.human);
  open.check(again.human);
  assert.deepEqual([open.line.hidden, open.line.drawn], [true, 0]);
  open.check(next.human);
  open.check(next.human);
  assert.deepEqual([open.line.hidden, open.line.drawn, open.line.children.map((c) => c.text)], [false, 1, ['AIC 가 새로 바뀌었습니다. 새로고침하면 새 화면이 나옵니다', '새로고침']]);
  assert.equal(open.reloads(), 0);
  open.line.children[1].click();
  assert.equal(open.reloads(), 1);
  open.check(first.human);
  assert.deepEqual([open.line.hidden, open.line.children], [true, []], '앞의 AIC 로 돌아오면 내린다');
  const english = tab(first.page, 'en');
  english.check(next.human);
  assert.deepEqual([english.line.children.map((c) => c.text), english.warnings], [['AIC has changed. Reload to see the new screen', 'Reload'], []]);
});
