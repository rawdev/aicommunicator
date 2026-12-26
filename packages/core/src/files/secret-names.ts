// 비밀 파일의 이름(work-folder.md 7절). folder.ts 가 쓰던 규칙을 그대로 옮겼다. 엔진의 plan 도 플러그인이 만드는 파일의 이름을 이것으로 본다
// (plugin-files.ts). folder.ts 는 엔진의 AicError 를 쓰므로 엔진이 folder.ts 를 부르면 두 모듈이 서로 부르는 고리가 생긴다. 그래서 둘 다 부르지
// 않는 이 모듈에 둔다(facts.ts 와 같은 까닭). folder.ts 가 다시 내보내므로 전에 부르던 곳은 그대로다.

/** 비밀 파일의 이름(작은 글자로 견준다). 점으로 시작하는 .mcp.json 과 .credentials.json 은 Claude Code 의 것이다. phone-link.json 은 휴대폰 앱의 비밀 값이 든 파일이다(phone/link.ts). 목록은 코어에 두고 버전마다 늘릴 수 있다. 사람이 줄이는 설정은 두지 않는다(7절). */
const SECRET_NAMES = new Set(['.env', '.npmrc', '.pypirc', '.netrc', '.git-credentials', 'credentials.json', '.credentials.json', 'secrets.json', 'keys.json', 'mcp.json', '.mcp.json', 'phone-link.json', 'aic-test-dsn.txt']);
/** SSH 의 비밀 키. 공개 키(.pub)는 아니다. */
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/;
/** 키와 인증서 묶음의 확장자. */
const SECRET_EXTENSION = /\.(pem|key|pfx|p12)$/;

/** 위의 규칙을 파일 이름의 글롭으로. 백그라운드 참가자가 읽지 못하게 막는 데 쓴다(packages/cli/src/background-ai.ts). 규칙을 바꾸면 여기도 바꾼다. */
export const secretGlobs = (): string[] => [
  ...SECRET_NAMES,
  '.env.*',
  ...['rsa', 'dsa', 'ecdsa', 'ed25519'].flatMap((k) => [`id_${k}`, `id_${k}_sk`]),
  ...['pem', 'key', 'pfx', 'p12'].map((e) => `*.${e}`),
];

/** 파일 이름 하나가 비밀 파일의 이름인가(.env 와 .env.*, *.pem, *.key, *.pfx, *.p12, SSH 키, 설정과 키 파일). */
export function secretName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return SECRET_NAMES.has(n) || n.startsWith('.env.') || SSH_KEY.test(n) || SECRET_EXTENSION.test(n);
}
