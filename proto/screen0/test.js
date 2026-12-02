// 코어와 MCP 연결을 끝까지 한 번 돌려 본다. 빈 임시 폴더를 저장 위치로 쓴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const PORT = 4399;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-screen0-'));
const base = `http://127.0.0.1:${PORT}`;
const proc = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT, DATA_DIR: DATA }, stdio: 'pipe' });
await new Promise((ok) => proc.stdout.once('data', ok));

const post = (p, b) => fetch(base + p, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json());
const view = () => fetch(`${base}/api/view`).then((r) => r.json());

try {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;
  const callJ = async (name, args) => JSON.parse(await call(name, args));

  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ['apply_operation', 'begin_generation', 'finish_generation', 'read_concept', 'read_selection', 'restore']);

  // 임시 이름, 글 속 표시, 만든 id
  let r = await callJ('apply_operation', { human_words: '철수가 있어', steps: [
    { op: 'node.add', as: '$c', input: { name: '철수', kind: '인물' } },
    { op: 'row.add', as: '$s', input: { list: 'scene', after: null } },
    { op: 'line.add', input: { parent: '$s', text: '[철수]($c) 가 기다린다' } },
    { op: 'row.add', as: '$t', input: { list: 'scene', after: '$s', lines: ['[장면 1]($s) 을 떠올리는 [그]($c)'] } },
  ] });
  assert.equal(r.ok, true);
  assert.equal(r.created.length, 5);
  const [c, s1] = [r.ids.$c, r.ids.$s];
  let text = await call('read_concept');
  assert.match(text, /\[철수\]\(n1\) 가 기다린다/);
  assert.match(text, /\[장면 1\]\(s1\) 을 떠올리는 \[그\]\(n1\)/);

  // 이름을 바꾸면 표시 글자 없는 곳만 바뀐다. 장면을 옮기면 번호가 따라간다.
  r = await callJ('apply_operation', { steps: [{ op: 'node.update', input: { node: c, name: '민수' } }, { op: 'row.move', input: { row: s1, after: 's2' } }] });
  assert.equal(r.ok, true);
  text = await call('read_concept');
  assert.match(text, /\[민수\]\(n1\) 가 기다린다/);
  assert.match(text, /\[장면 2\]\(s1\) 을 떠올리는 \[그\]\(n1\)/);

  // 조작 하나가 틀리면 모두 거절된다.
  const before = (await view()).rev;
  r = await callJ('apply_operation', { steps: [{ op: 'node.add', input: { name: '영희' } }, { op: 'line.update', input: { line: 'l99', text: 'x' } }] });
  assert.equal(r.ok, false);
  assert.equal((await view()).rev, before);
  assert.ok(!(await call('read_concept')).includes('영희'));

  // 화면 표시: AI 의 변경에 표시가 붙고, 사람의 조작으로 사라진다.
  let v = await view();
  assert.equal(v.scenes.find((x) => x.id === 's1').mark, 'latest');
  r = await post('/api/op', { steps: [{ op: 'line.update', input: { line: 'l1', text: '[민수] 가 형을 기다린다' } }] });
  assert.equal(r.ok, true);
  v = await view();
  assert.equal(v.scenes.find((x) => x.id === 's1').mark, '');

  // 사람이 고친 줄을 AI 가 모른 채 덮으면 거절되고, 변경이 함께 온다. 그 뒤에는 된다.
  r = await callJ('apply_operation', { steps: [{ op: 'line.update', input: { line: 'l1', text: '[민수](n1) 가 영희를 기다린다' } }] });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'STALE');
  assert.ok(r.human_changes.join().includes('형을 기다린다'));
  r = await callJ('apply_operation', { steps: [{ op: 'line.update', input: { line: 'l1', text: '[민수](n1) 가 형을 오래 기다린다' } }] });
  assert.equal(r.ok, true);

  // 사람이 [이름] 으로 쓰면 있는 node 로 이어지고, 없으면 새로 생긴다.
  await post('/api/op', { steps: [{ op: 'line.update', input: { line: 'l2', text: '[민수] 와 [영희]' } }] });
  v = await view();
  assert.ok(v.nodes.some((n) => n.name === '영희'));
  assert.equal(v.nodes.filter((n) => n.name === '민수').length, 1);

  // 메모도 본문을 쓸 때 참고로 온다. 결과물과 선택.
  await callJ('apply_operation', { steps: [{ op: 'memo.add', input: { text: '이유는 미정', target: 'n1' } }] });
  const gen = await call('begin_generation');
  assert.match(gen, /구속력이 없다/);
  assert.match(gen, /이유는 미정/);
  const g = JSON.parse(gen.split('\n\n')[0]).generation;
  r = await callJ('finish_generation', { generation: g, content: '<<s2>>\n첫 글.\n\n<<s1>>\n둘째 글.' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing_scenes, []);
  v = await view();
  assert.equal(v.artifacts[0].sections[1].text, '둘째 글.');
  await post('/api/selection', { quote: '첫 글', artifact: r.artifact, scene: 's2', words: '여기 고쳐' });
  r = await callJ('read_selection');
  assert.equal(r.quote, '첫 글');
  assert.equal(r.words, '여기 고쳐');

  // 되돌리기와 다시 켜기
  const revBefore = (await view()).rev;
  r = await callJ('restore', { to_revision: 'h2' });
  assert.equal(r.ok, true);
  assert.ok((await call('read_concept')).includes('[철수](n1) 가 기다린다'));
  assert.ok((await view()).rev > revBefore);

  // 다른 곳에서 온 요청은 막는다.
  const bad = await fetch(`${base}/api/view`, { headers: { origin: 'https://example.com' } });
  assert.equal(bad.status, 403);

  await client.close();
  console.log('모두 통과');
} finally {
  proc.kill();
}
