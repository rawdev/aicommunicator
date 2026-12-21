// 논리를 QuickJS 에 넣을 파일 하나로 묶고 화면 파일을 만든다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGIC_BUILD } from './build-options.mjs';
import { buildPage } from './screen/page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
await build(LOGIC_BUILD(here));

// 사람의 화면(ui/index.html)을 만든다(screen/page.mjs). 같으면 쓰지 않는다
const page = await buildPage(here);
fs.mkdirSync(path.join(here, 'ui'), { recursive: true });
const p = path.join(here, 'ui/index.html');
if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== page) fs.writeFileSync(p, page);
