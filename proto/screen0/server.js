// 개념 화면 시제품의 서버. 브라우저 화면과 MCP 를 한 프로그램에서 내준다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Core, OpError } from './core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4310);
const dataDir = process.env.DATA_DIR || path.join(here, 'data');
const core = new Core(dataDir);

const GUIDE = `너는 사람과 함께 소설을 설계한다. 사람은 브라우저에서 "개념 화면" 을 보고 있고, 너는 이 도구로 같은 화면을 읽고 고친다. 본문을 바로 쓰지 않는다. 먼저 화면을 맞추고, 본문은 사람이 원할 때 만든다.

규칙
- 작업을 시작할 때 read_concept 를 먼저 부른다.
- 사람이 말하거나 바로잡아 준 것은 정한 것이다. 사실이나 장면에 적는다. 범위가 불분명해도 메모로 미루지 말고, 더 좁은 쪽에 적은 뒤 묻는다.
- 사실 줄은 이야기 전체에 적용되고, 장면의 글 줄은 그 장면에만 적용된다.
- 메모는 사람이 아직 정하지 않았다고 말한 생각을 두는 곳이다.
- 사람의 말을 글자 그대로 옮기지 말고, 네가 이해한 뜻으로 적는다. "그 겨울" 은 어느 겨울인지, "그" 는 누구인지 드러나게 적는다. 그래야 사람이 화면을 보고 네 이해가 맞는지 안다. 어느 쪽인지 모르겠으면 묻는다.
- 바꾼 것은 사람의 화면에 바로 보인다. 그래서 답에 화면 내용을 되풀이하지 말고 짧게 말한다. 네가 어떻게 이해했는지, 묻고 싶은 것만 말한다.
- 답을 받지 못한 질문은 되풀이하지 않는다. 메모로 남긴다.
- 사람이 화면에서 직접 고친 것은 응답의 human_changes 로 온다. 꼭 읽고 따른다.

글 속 표시
- 인물과 장소는 [철수](n1) 처럼 쓴다. 대괄호 안 글자가 이름과 같으면 이름을 바꿀 때 함께 바뀐다. [그](n1) 처럼 다른 글자로 쓰면 그 글자가 남는다.
- 장면이나 사실을 가리킬 때는 번호를 글로 쓰지 말고 [장면 1](s1) 처럼 id 로 쓴다. 화면은 늘 지금 번호로 보여 준다.`;

const OPS = `steps 의 op:
- node.add(name, kind, note) node.update(node, name, kind, note) node.remove(node)
- relation.add(a, b, name) relation.update(relation, name) relation.remove(relation)
- row.add(list: "fact"|"scene", after, title, lines) row.move(row, after) row.update(row, title) row.remove(row). after 는 앞 줄의 id 이고 맨 앞이면 null.
- line.add(parent, after, text) line.update(line, text) line.remove(line)
- memo.add(text, target) memo.update(memo, text) memo.attach(memo, target) memo.remove(memo)
같은 요청 안에서 새로 만드는 것은 "as": "$이름" 으로 이름을 주고 $이름 으로 가리킨다. 예:
{"steps":[{"op":"node.add","as":"$민수","input":{"name":"민수","kind":"인물"}},{"op":"row.add","as":"$사실","input":{"list":"fact","after":null}},{"op":"line.add","input":{"parent":"$사실","text":"[민수]($민수)는 등대를 지킨다"}}]}`;

const reply = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 1) }] });

function withHuman(o) {
  const human = core.takeHuman();
  return reply(human.length ? { ...o, human_changes: human } : o);
}

function buildMcp() {
  const server = new McpServer({ name: 'aic-screen0', version: '0.0.1' }, { instructions: GUIDE });

  server.registerTool('read_concept', {
    description: `개념 화면을 읽는다. 작업을 시작할 때 먼저 부른다.\n\n${GUIDE}`,
    inputSchema: { scope: z.array(z.string()).optional().describe('장면 id 들. 빼면 전체') },
  }, async ({ scope }) => {
    const human = core.takeHuman();
    const t = core.renderForAi({ scope: scope?.length ? scope : null });
    return reply(human.length ? `${t}\n\n사람이 화면에서 고친 것:\n- ${human.join('\n- ')}` : t);
  });

  server.registerTool('apply_operation', {
    description: `화면을 바꾼다. 조작은 모두 하나로 저장되거나 모두 거절된다. human_words 에는 이 변경을 일으킨 사람의 말을 옮겨 적는다.\n\n${OPS}`,
    inputSchema: {
      steps: z.array(z.object({ op: z.string(), as: z.string().optional(), input: z.record(z.any()).optional() })),
      human_words: z.string().optional(),
      selection: z.string().optional(),
    },
  }, async ({ steps, human_words, selection }) => {
    try {
      return withHuman({ ok: true, ...core.apply('ai', steps, { human_words, selection }) });
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      return withHuman({ ok: false, error: e.code, summary: e.message });
    }
  });

  server.registerTool('restore', {
    description: '지난 revision 의 내용으로 되돌린다. 지난 기록은 남는다.',
    inputSchema: { to_revision: z.string() },
  }, async ({ to_revision }) => {
    try {
      return withHuman({ ok: true, ...core.restore('ai', to_revision) });
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      return withHuman({ ok: false, error: e.code, summary: e.message });
    }
  });

  server.registerTool('read_selection', {
    description: '사람이 결과물에서 고른 부분과 그 말을 읽는다. 사람이 "여기", "이 문장" 이라고 하면 부른다.',
    inputSchema: {},
  }, async () => withHuman(core.selection ? { ok: true, ...core.selection } : { ok: true, selection: null, summary: '지금 고른 것이 없다' }));

  server.registerTool('begin_generation', {
    description: '본문을 쓰기 시작한다. 쓸 때 지켜야 할 개념과 형식을 돌려준다. 사람이 본문을 원할 때 부른다.',
    inputSchema: { scope: z.array(z.string()).optional().describe('장면 id 들. 빼면 전체') },
  }, async ({ scope }) => {
    const s = core.state;
    const sc = scope?.length ? scope.filter((x) => s.scenes.includes(x)) : [...s.scenes];
    const g = core.newId('g');
    core.gens[g] = { scope: sc, rev: s.rev };
    const concept = core.renderForAi({ scope: scope?.length ? sc : null, memoLabel: '메모(참고. 아직 정하지 않은 생각이라 구속력이 없다)' });
    const human = core.takeHuman();
    return reply(`${JSON.stringify({ ok: true, generation: g, format: '장면마다 <<s2>> 처럼 장면 id 표시로 시작한다. 글 속 표시 없이 보통 글로 쓴다. 다 쓰면 finish_generation 에 넣는다.' })}\n\n${concept}${human.length ? `\n\n사람이 화면에서 고친 것:\n- ${human.join('\n- ')}` : ''}`);
  });

  server.registerTool('finish_generation', {
    description: '쓴 본문을 넣는다. 사람의 화면에 결과물로 나타난다.',
    inputSchema: { generation: z.string(), content: z.string() },
  }, async ({ generation, content }) => {
    const g = core.gens[generation];
    if (!g) return withHuman({ ok: false, error: 'TARGET_NOT_FOUND', summary: `${generation} 을 찾을 수 없다` });
    const parts = [...content.matchAll(/<<(s\d+)>>([\s\S]*?)(?=<<s\d+>>|$)/g)].map((m) => ({ scene: m[1], text: m[2].trim() }));
    const bad = parts.filter((p) => !core.state.scenes.includes(p.scene)).map((p) => p.scene);
    if (bad.length) return withHuman({ ok: false, error: 'INVALID_INPUT', summary: `모르는 장면 표시 ${bad.join(', ')}` });
    const sections = parts.length ? parts : [{ scene: null, text: content.trim() }];
    const id = core.newId('a');
    core.artifacts.push({ id, basis: `h${g.rev}`, sections, at: Date.now() });
    core.persist({ who: 'ai', artifact: id, basis: `h${g.rev}`, content });
    core.notify();
    return withHuman({ ok: true, artifact: id, basis: `h${g.rev}`, missing_scenes: g.scope.filter((x) => !parts.some((p) => p.scene === x)) });
  });

  return server;
}

// HTTP
const sse = new Set();
core.listeners.add((rev) => {
  for (const r of sse) r.write(`data: ${rev}\n\n`);
});

function localOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try {
    return ['127.0.0.1', 'localhost'].includes(new URL(o).hostname);
  } catch {
    return false;
  }
}

function body(req) {
  return new Promise((ok, no) => {
    let d = '';
    req.on('data', (c) => { d += c; });
    req.on('end', () => {
      try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); }
    });
  });
}

function json(res, code, o) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(o));
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!localOrigin(req)) return json(res, 403, { error: 'origin' });
  try {
    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const server = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      return await transport.handleRequest(req, res, await body(req));
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${core.state.rev}\n\n`);
      sse.add(res);
      req.on('close', () => sse.delete(res));
      return undefined;
    }
    if (url.pathname === '/api/view') return json(res, 200, core.view());
    if (url.pathname === '/api/op' && req.method === 'POST') {
      const b = await body(req);
      try {
        return json(res, 200, { ok: true, ...core.apply('human', b.steps) });
      } catch (e) {
        if (!(e instanceof OpError)) throw e;
        return json(res, 200, { ok: false, error: e.code, summary: e.message });
      }
    }
    if (url.pathname === '/api/selection' && req.method === 'POST') {
      const b = await body(req);
      core.selection = b.quote ? { id: core.newId('a').replace('a', 'sel'), artifact: b.artifact, quote: b.quote, scene: b.scene || null, words: b.words || null } : null;
      core.persist({ who: 'human', selection: core.selection });
      core.notify();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/reset' && req.method === 'POST') {
      const b = await body(req);
      core.reset(b.kind);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(here, 'index.html')));
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e.message) });
    return undefined;
  }
});

httpServer.listen(PORT, '127.0.0.1', () => {
  console.log(`화면: http://127.0.0.1:${PORT}/`);
  console.log(`MCP:  http://127.0.0.1:${PORT}/mcp`);
});
