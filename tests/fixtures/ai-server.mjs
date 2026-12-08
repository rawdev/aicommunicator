// 시험용 AI 쪽 MCP 서버(rawdev 2026-12-08, AK evt_4aeadcbe). 플러그인의 manifest 가 requires.external[].ai 로 밝히는 서버를 대신한다. 시험이 aic plugin
// mcp 로 임시 Claude Desktop 설정 파일에 등록한 항목 그대로 띄워 도구 목록을 읽는다. 실제 대화창 설정은 건드리지 않는다. 설치 패키지에 넣지 않는다.
// 도구: echo_ai(받은 text 를 그대로 돌려준다) 하나.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'test-ai-server', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'echo_ai', description: 'Echoes the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== 'echo_ai') return { content: [{ type: 'text', text: `Unknown tool ${req.params.name}` }], isError: true };
  return { content: [{ type: 'text', text: String(req.params.arguments?.text ?? '') }] };
});

await server.connect(new StdioServerTransport());
