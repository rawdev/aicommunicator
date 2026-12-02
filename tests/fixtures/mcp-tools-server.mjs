// 시험용 일반 MCP 서버(relay.md 4.1절). AIC 용 중개기가 아니라서 aic_relay_describe 가 없다. 코어의 시험이 connections.json 에 이 파일을
// 실행 명령으로 적어 띄운다. 설치 패키지에 넣지 않는다.
//   AIC_TEST_MCP_TOOLS  더할 도구 이름의 목록이 든 파일. 이 파일이 바뀌면 서버가 notifications/tools/list_changed 를 보낸다
//   AIC_TEST_MCP_LOG    받은 호출을 한 줄에 JSON 하나로 덧붙일 파일
// 도구: query(읽기 전용 표시, structuredContent 로 답함), delete_all(지우기 표시), echo_text(표시 없음, 글로 답함), extra 파일의 도구(글로 답함).
import fs from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const toolsFile = process.env.AIC_TEST_MCP_TOOLS;
const logFile = process.env.AIC_TEST_MCP_LOG;
const note = (o) => {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...o })}\n`);
};
const extraNames = () => {
  try {
    return JSON.parse(fs.readFileSync(toolsFile, 'utf8'));
  } catch {
    return [];
  }
};

const BASE = [
  { name: 'query', description: 'Runs a read-only SQL query on the company DB', inputSchema: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'delete_all', description: 'Deletes every row', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: 'echo_text', description: 'Echoes the text <script>alert(1)</script>', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];

const server = new Server({ name: 'test-mcp', version: '0.1.0' }, { capabilities: { tools: { listChanged: true } } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...BASE, ...extraNames().map((name) => ({ name, description: `extra ${name}`, inputSchema: { type: 'object' } }))],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const args = req.params.arguments ?? {};
  note({ event: 'call', tool: req.params.name, args });
  if (req.params.name === 'query') return { content: [{ type: 'text', text: 'rows' }], structuredContent: { rows: [{ id: 1, sql: args.sql }] } };
  if (req.params.name === 'delete_all') return { content: [{ type: 'text', text: 'deleted' }] };
  if (req.params.name === 'echo_text') return { content: [{ type: 'text', text: args.text }] };
  if (extraNames().includes(req.params.name)) return { content: [{ type: 'text', text: `extra ${req.params.name}` }] };
  return { isError: true, content: [{ type: 'text', text: 'no such tool' }] };
});

await server.connect(new StdioServerTransport());
note({ event: 'started' });

// 도구 목록 파일이 바뀌면 알린다(4.1절 3번의 다시 고르기를 시험한다)
if (toolsFile) {
  let last = fs.existsSync(toolsFile) ? fs.readFileSync(toolsFile, 'utf8') : '';
  const timer = setInterval(() => {
    const now = fs.existsSync(toolsFile) ? fs.readFileSync(toolsFile, 'utf8') : '';
    if (now === last) return;
    last = now;
    void server.notification({ method: 'notifications/tools/list_changed' }).catch(() => undefined);
  }, 50);
  timer.unref();
}
