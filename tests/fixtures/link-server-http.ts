// 시험용 외부 연결 서버(link-server.ts)를 따로 켜는 입구. 화면 시험(check:screen)처럼 코어가 다른 프로세스일 때 쓴다(032 13.1절).
//   node --import tsx tests/fixtures/link-server-http.ts
// 로컬 HTTP 로 띄우고 첫 줄에 { url } 을 적는다. 그 뒤 표준 입력의 한 줄 JSON 명령마다 결과를 한 줄로 적는다.
//   { "edit": { "externalId": "...", "change": { "kind": "edited", "key": "s1", "text": "..." } } }  사람이 도구에서 손본다
//   { "nextSend": { "kind": "error", "error": "PAYMENT_REQUIRED", "payment": { ... } } }  다음 aic_send 응답을 정한다(032 31절 화면 시험)
// 표준 입력이 닫히면 끈다.
import readline from 'node:readline';
import '../ports.mjs';
import { LinkTestServer, type SendScript } from './link-server.ts';

const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true } });
const { url, close } = await tool.listen();
process.stdout.write(`${JSON.stringify({ url })}\n`);

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', (line) => {
  let reply: unknown;
  try {
    const cmd = JSON.parse(line) as { edit?: { externalId: string; change: Parameters<LinkTestServer['edit']>[1] }; nextSend?: SendScript };
    if (cmd.edit) {
      if (!tool.reps.has(cmd.edit.externalId)) throw new Error(`표현 ${cmd.edit.externalId} 이 없다`);
      reply = { ok: true, report: tool.edit(cmd.edit.externalId, cmd.edit.change) };
    } else if (cmd.nextSend) {
      tool.nextSend(cmd.nextSend);
      reply = { ok: true };
    } else reply = { ok: false, error: '모르는 명령' };
  } catch (e) {
    reply = { ok: false, error: (e as Error).message };
  }
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
lines.on('close', () => {
  close().then(() => process.exit(0));
});
