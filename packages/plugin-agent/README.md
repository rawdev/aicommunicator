# AI Agents (`aic.agent`)

AI가 루틴을 설계합니다. 사용자는 책상이나 담당 AI, 조건을 골라 질문하거나 수정을 요청합니다. **지금 시작** 버튼을 누르고 담당과 권한을 확인하면 코어가 순서와 반복 조건에 따라 실행합니다. 역할마다 백그라운드 AI, 기존 대화창, 새 대화창을 쓸 수 있습니다. 책상에는 맡은 일과 진행 상태가 보이며, 결과를 받으면 요약을 표시합니다. 책상을 누르면 전체 결과와 이전 바퀴의 결과도 볼 수 있습니다.

AIC는 책상별 작업 메모를 이 컴퓨터의 파일에 저장합니다. 같은 책상이 같은 회사를 다시 맡으면 지난 메모를 참고합니다. 정확한 날짜나 누적 건수처럼 다음 실행에 필요한 값은 AI에게 보관해 달라고 하세요.

Your AI designs a routine. Select a desk, role or condition to discuss a change. Press **Start** and confirm the assignments and permissions. The core runs the steps, branches and loops. Each desk shows a mission, progress and outcome. Select a desk to read its full result or revisit earlier laps. AIC stores a short note locally for each desk and item. Ask the AI to keep specific values across runs. Scheduling, delayed laps, calls to other routines and jumps are reserved for later phases.

[설계 문서](docs/design.md)와 [사용 안내](docs/manual.md)를 참고하세요.

## Development

From the repository root, run `node packages/plugin-agent/build.mjs` to bundle the QuickJS logic and the standalone browser screen. Generated files stay out of Git.

```sh
node --import tsx --import ./tests/test-env.mjs --test packages/plugin-agent/src/logic.test.ts packages/plugin-agent/src/layout.test.ts packages/core/src/routines/machine.test.ts tests/e2e/agent-designer.test.ts
node --import tsx tests/browser/agent.check.mjs
```

The browser check uses an isolated profile, a temporary core and simulated AI connections. Set `AIC_SHOTS` to keep the screenshots.

The separate live checks use subscription quota. After `npm run build`, run `node --import tsx tests/agent-live.check.mts simple` to test Claude Code and Codex in sequence. The `conditions` case uses two loop judges and restarts a temporary core. The `mixed` case uses a background role and two temporary Claude Code conversations, with the OS window-opening step simulated.
