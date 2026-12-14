// MCP 공식 목록(registry.modelcontextprotocol.io)에 올리는 packages/cli/server.json. 버전을 올릴 때 함께 바뀌었는지, 적힌 명령이
// aic bridge 인지 본다. 버전이 어긋나면 build.mjs 도 멈춘다. 전체 모양은 올리기 전에 mcp-publisher validate 로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name: string) => JSON.parse(fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));

test('server.json 의 버전은 설치 패키지의 버전과 같고, 설명은 100자 안이며, npx 로 aic bridge 를 부른다', () => {
  const server = read('server.json');
  assert.equal(server.version, read('package.json').version, 'packages/cli/server.json 의 version 을 package.json 과 맞춘다');
  assert.equal(server.packages.length, 1);
  const [pkg] = server.packages;
  assert.equal(pkg.version, server.version, 'packages[0].version 도 맞춘다');
  assert.equal(pkg.identifier, 'aicommunicator');
  assert.deepEqual(pkg.transport, { type: 'stdio' });
  assert.deepEqual(pkg.packageArguments, [{ type: 'positional', value: 'bridge' }]);
  assert.ok(server.description.length <= 100, `설명이 ${server.description.length}자다`);
});
