// Claude Code 의 받은 편지함에 글을 넣는 것의 시험(turn-taking.md 5절 5번). 진짜 편지함에는 쓰지 않고, 이 시험이 연 파이프나 임시 폴더의 소켓에만 쓴다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { claudeInbox, dropInboxEnv, inboxPath } from './claude-inbox.ts';

const freeAddress = () =>
  process.platform === 'win32' ? `\\\\.\\pipe\\aic-test-${randomUUID()}` : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-inbox-')), 'inbox.sock');

async function fakeInbox(t: TestContext, onLine: (line: string, socket: net.Socket) => void = () => undefined) {
  const address = freeAddress();
  const lines: string[] = [];
  const open = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    open.add(socket);
    socket.on('error', () => undefined);
    let rest = '';
    socket.on('data', (d) => {
      rest += d;
      let cut: number;
      while ((cut = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, cut);
        rest = rest.slice(cut + 1);
        lines.push(line);
        onLine(line, socket);
      }
    });
  });
  await new Promise<void>((r) => server.listen(address, r));
  t.after(async () => {
    for (const s of open) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return { address, lines };
}
const env = (address: string, token = 'test-token') => ({ CLAUDE_CODE_MESSAGING_SOCKET: address, CLAUDE_CODE_MESSAGING_TOKEN: token });

test('편지함에는 인증 한 줄과 글 한 줄을 차례로 쓰고, uds: 가 붙은 주소도 받는다', { timeout: 20_000 }, async (t) => {
  const inbox = await fakeInbox(t);
  const text = '차례다.\n"따옴표" 와 줄바꿈';
  assert.equal(await claudeInbox(env(`uds:${inbox.address}`), 50)!.send(text), true);
  assert.deepEqual(inbox.lines.map((l) => JSON.parse(l)), [
    { type: 'auth', token: 'test-token' },
    { type: 'user', message: { role: 'user', content: text } },
  ]);
});

test('듣는 곳이 없거나 글을 받지 않고 곧바로 끊으면 false 다', { timeout: 20_000 }, async (t) => {
  assert.equal(await claudeInbox(env(freeAddress()), 50)!.send('글'), false);
  const refusing = await fakeInbox(t, (line, socket) => { if (line.includes('auth')) socket.destroy(); });
  assert.equal(await claudeInbox(env(refusing.address), 500)!.send('글'), false);
});

test('주소와 토큰 가운데 하나라도 없거나, 이 컴퓨터의 편지함 모양이 아닌 주소면 편지함이 없는 것으로 본다', () => {
  assert.equal(claudeInbox({ CLAUDE_CODE_MESSAGING_SOCKET: freeAddress() }), null);
  assert.equal(claudeInbox({ CLAUDE_CODE_MESSAGING_TOKEN: 't' }), null);
  assert.equal(claudeInbox({}), null);
  const pipe = '\\\\.\\pipe\\cc-1';
  assert.equal(inboxPath(pipe, 'win32'), pipe);
  assert.equal(inboxPath(`uds:${pipe}`, 'win32'), pipe);
  // Claude Code 2.1.355 의 주소는 이름이 두 단계다
  const deep = '\\\\.\\pipe\\cc\\msg-1..a';
  assert.equal(inboxPath(deep, 'win32'), deep);
  for (const bad of ['\\\\other\\pipe\\cc-1', '\\\\.\\pipe\\..\\C:\\a', '\\\\.\\pipe\\a\\..\\..\\C:', '\\\\.\\pipe\\. .\\a', '\\\\.\\pipe\\a\\..', '\\\\.\\pipe\\a\\\\b', '\\\\.\\pipe\\a\\', '\\\\.\\pipe\\a/b', '\\\\.\\pipe\\', '\\\\.\\C:', 'C:\\cc.sock', '4321', '/tmp/cc.sock']) assert.equal(inboxPath(bad, 'win32'), null, bad);
  assert.equal(inboxPath('uds:/tmp/cc-socks-1/a.sock', 'linux'), '/tmp/cc-socks-1/a.sock');
  for (const bad of ['cc.sock', './cc.sock', '4321', pipe, '']) assert.equal(inboxPath(bad, 'linux'), null, bad);
});

test('편지함의 주소와 토큰을 지우고 다른 환경 변수는 그대로 둔다', () => {
  const vars: NodeJS.ProcessEnv = { ...env(freeAddress()), CLAUDE_CODE_MESSAGING_OTHER: 'x', AIC_KEY: 'k' };
  dropInboxEnv(vars);
  assert.deepEqual(vars, { AIC_KEY: 'k' });
});
