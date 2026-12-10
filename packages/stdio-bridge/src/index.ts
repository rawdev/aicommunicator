// 표준 입출력만 쓰는 AI 대화창을 127.0.0.1 의 MCP HTTP 연결로 이어 준다(017 2.2절).
// 내용을 해석하지 않고 메시지를 그대로 옮긴다. 키는 환경 변수로 받는다. 옮기는 규칙은 aic bridge 와 같다(cli/src/bridge.ts 의 relay).
import { runBridge } from '../../cli/src/bridge.ts';

const url = process.env.AIC_URL ?? 'http://127.0.0.1:4320/mcp';
const key = process.env.AIC_KEY;
if (!key) {
  console.error("Put the AI's connection ID in the AIC_KEY environment variable");
  process.exit(2);
}

await runBridge(url, key);
