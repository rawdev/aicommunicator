// sol 리뷰: 기존 실제 브라우저 6단계를 그대로 돌린 뒤 기본 스타일과 원본 hover의 우선순위를 확인한다.
// 마지막 반례의 통과는 결함이 재현됐다는 뜻이다. 구현과 기존 시험은 바꾸지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(root, 'packages/plugin-html-design/check');
const source = fs.readFileSync(path.join(dir, 'screen.check.mjs'), 'utf8');
const marker = 'if (shots) {';
if (!source.includes(marker)) throw new Error('기존 브라우저 시험의 삽입 위치를 찾지 못했다');
const extra = String.raw`
await step('sol F2 반례: 보통 상태의 배경색을 바꾸면 원본 hover의 배경색 변화가 사라진다', async () => {
  const colorAt = async (hover) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1090, y: 990 });
    await inner('document.querySelector("[data-aic-key=cta]").scrollIntoView({block:"center"})');
    const b = (await boxes(['cta'])).cta;
    if (hover) {
      const p = await toPage({x:b.x+b.width/2,y:b.y+b.height/2});
      await send('Input.dispatchMouseEvent', {type:'mouseMoved',x:p.x,y:p.y});
      await waitFor(() => inner('document.querySelector("[data-aic-key=cta]").matches(":hover")'), 'hover');
    }
    await sleep(350);
    return inner('getComputedStyle(document.querySelector("[data-aic-key=cta]")).backgroundColor');
  };
  const originalNormal = await colorAt(false);
  const originalHover = await colorAt(true);
  assert.notEqual(originalNormal, originalHover, '원본에는 배경색 hover 변화가 있다');
  const count = rendered();
  ok(await w.apply(w.human, await w.latest(), [{op:'style.set',input:{element:cta,property:'background-color',value:'#aa1122',state:'none'}}]));
  pushes.push({aic:1,event:'change',rev:await w.latest()});
  await waitFor(() => rendered() > count, '스타일 변경을 다시 그림');
  const changedNormal = await colorAt(false);
  const changedHover = await colorAt(true);
  assert.equal(changedNormal, 'rgb(170, 17, 34)');
  assert.equal(changedHover, changedNormal, '원본 hover 색이 일반 상태의 높은 우선순위에 막혔다');
  console.log('sol hover values:', JSON.stringify({originalNormal,originalHover,changedNormal,changedHover}));
});

`;
const transient = path.join(dir, '.sol-review-' + randomUUID() + '.mjs');
try {
  fs.writeFileSync(transient, source.replace(marker, extra + marker));
  const child = spawn(process.execPath, ['--import', 'tsx', transient], { cwd: root, stdio: 'inherit', env: process.env, windowsHide: true });
  process.exitCode = await new Promise((resolve,reject) => {child.once('error',reject);child.once('exit',code=>resolve(code??1));});
} finally { fs.unlinkSync(transient); }
