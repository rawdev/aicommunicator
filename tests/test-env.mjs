// npm test 가 시험 파일보다 먼저 읽는 환경(package.json 의 test). 시험이 켜는 코어와 aic start 가 npm 과 등록 사이트에 새 버전을 묻지 않게
// 한다(035 14절). 새 버전 확인을 보는 시험(packages/core/src/registry/updates.test.ts, tests/e2e/updates.test.ts, cli.test.ts 의 그 시험)은
// 이 값을 지우거나 env 를 따로 주고 가짜 npm 과 가짜 사이트를 쓴다. 시험 프로세스와 그 아래에서 켜는 프로세스가 이 값을 물려받는다.
import os from 'node:os';
import path from 'node:path';
import './ports.mjs';

process.env.AIC_NO_UPDATE_CHECK = '1';
// 시험이 켜는 코어가 이 컴퓨터의 실제 claude 를 부르지 않게 한다. 토론의 백그라운드 참가자를 보는 시험(packages/cli/src/background-ai.test.ts)은 가짜 프로그램을 쓴다
process.env.AIC_NO_BACKGROUND = '1';
// Codex 의 셸에서 시험을 돌려도 aic watch 와 데이터 폴더 확인이 Codex 의 셸에서 부른 것으로 보지 않게 한다(2026-12-08). Codex 의 셸을 보는 시험은
// env 를 따로 준다
delete process.env.CODEX_THREAD_ID;
// Claude Code 의 셸에서 시험을 돌려도 시험이 그 대화의 받은 편지함에 글을 넣지 못하게 한다(turn-taking.md 5절 9번)
delete process.env.CLAUDE_CODE_MESSAGING_SOCKET;
delete process.env.CLAUDE_CODE_MESSAGING_TOKEN;
// 시험이 켜는 bridge 들이 이 시험을 돌리는 대화의 번호를 함께 쓰지 않게 한다(turn-taking.md 4절)
delete process.env.CLAUDE_CODE_SESSION_ID;
// 시험이 켜는 코어가 이 컴퓨터의 Claude Code 와 Codex 가 둔 파일(대화창의 제목, 설정)을 읽지 않게 한다. 없는 폴더다
process.env.CLAUDE_CONFIG_DIR = path.join(os.tmpdir(), 'aic-test-no-claude');
process.env.CODEX_HOME = path.join(os.tmpdir(), 'aic-test-no-codex');
delete process.env.CLAUDE_PID;
