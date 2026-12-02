// 제조사 점검(032 31.5절, link-tools.md 11절). 연결 정의 파일의 서버에 붙어 도구 넷의 스키마와 규칙을 단계마다 확인한다. 코어를 켜지 않는다.
//   npm run check:link -- <연결 이름>          tools/list 와 aic_describe 만 본다
//   npm run check:link -- <연결 이름> --yes    시험용 표현을 실제로 만들어 보내기, 같은 requestId, 관찰, 갱신까지 본다
//   npm run check:link -- <중개기 연결> --call <action> --input <JSON>   중개기(relay: true)의 describe 를 보이고 action 하나를 실제로 부른다
// --data <폴더> 를 빼면 저장소의 data 폴더다. 코어처럼 그 폴더의 connections.json 과 secrets.json 을 읽는다(--connections, --secrets 로 바꾼다).
// 실패가 하나라도 있으면 종료 코드 1 이다. 설치 패키지의 aic check-link 도 같은 함수(checkLink)를 부른다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkLink } from '../packages/core/src/link/vendor-check.ts';
import { defaultStorageIn } from '../packages/core/src/store/storages.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { data: { type: 'string' }, connections: { type: 'string' }, secrets: { type: 'string' }, yes: { type: 'boolean', short: 'y' }, call: { type: 'string' }, input: { type: 'string' } },
  });
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const { values, positionals } = parsed;
const name = positionals[0];
if (!name) {
  console.error('점검할 연결 이름을 준다: npm run check:link -- <연결 이름> [--yes] [--data <폴더>] [--call <action> --input <JSON>]');
  process.exit(2);
}
// 중개기 연결의 시험 호출(relay.md 4절 5번). 입력은 JSON 글이다
let input;
if (values.input !== undefined) {
  try {
    input = JSON.parse(values.input);
  } catch {
    console.error('--input 은 JSON 이어야 한다');
    process.exit(2);
  }
}
const data = path.resolve(values.data ?? path.join(root, 'data'));
try {
  const report = await checkLink({
    name,
    connections: path.resolve(values.connections ?? path.join(data, 'connections.json')),
    secrets: path.resolve(values.secrets ?? path.join(data, 'secrets.json')),
    // 점검은 작업 없이 돌므로 기본 저장소의 OAuth 로그인을 쓴다(032 46.2절 3번)
    storage: defaultStorageIn(data),
    write: values.yes ?? false,
    ...(values.call ? { relayCall: { action: values.call, ...(input !== undefined ? { input } : {}) } } : {}),
  });
  process.stdout.write(`${report.lines.join('\n')}\n`, () => process.exit(report.code));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
