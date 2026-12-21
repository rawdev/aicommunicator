import fs from 'node:fs';
import path from 'node:path';
import type { chromium } from './browser.mts';

export const shots = [
  { letter: 'A', name: '백악기 지구와 개척선', duration: 3, action: '백악기 지구 왼쪽으로 개척선이 접근한다.', camera: '우주에서 천천히 전진한다.' },
  { letter: 'B', name: '은백색 선체의 반사광', duration: 2, action: '선체 위를 흰 반사광이 지나간다.', camera: '같은 방향으로 이동하며 개척선에 접근한다.' },
  { letter: 'C', name: '지구 뒤를 도는 배', duration: 2, action: '개척선이 지구 가장자리를 따라 뒤로 돌아간다.', camera: '행성 가장자리를 따라 오른쪽으로 흐른다.' },
  { letter: 'D', name: '대기권 진입', duration: 2, action: '빛나는 대기층이 화면을 가로지른다.', camera: '진입 방향으로 기울며 위쪽 구름층을 향한다.' },
  { letter: 'E', name: '구름 아래 원시림', duration: 2, action: '구름이 열리며 원시림이 드러난다.', camera: '구름 사이로 천천히 내려간다.' },
  { letter: 'F', name: '숲 위의 수정 나무', duration: 2.5, action: '수정 나무들이 수관 위로 모습을 드러낸다.', camera: '하강을 이어가며 숲을 향한다.' },
  { letter: 'G', name: '공룡 무리 위를 스치는 그림자', duration: 2.5, action: '배의 그림자가 숲과 공룡 무리를 건넌다.', camera: '하강을 늦추고 무리의 이동을 따라간다.' },
] as const;

/** The local browser generates raster stand-ins. The production plugin never runs this code. */
function paint(canvas: HTMLCanvasElement, shot: number, movement = 0) {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width, h = canvas.height;
  let seed = 2239 + shot * 197;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const ellipse = (x: number, y: number, rx: number, ry: number, fill: string | CanvasGradient) => {
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI); ctx.fillStyle = fill; ctx.fill();
  };
  const polygon = (points: number[][], fill: string | CanvasGradient) => {
    ctx.beginPath(); points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  };
  const ship = (x: number, y: number, size: number, roll: number) => {
    ctx.save(); ctx.translate(x, y); ctx.rotate(roll); ctx.scale(size, size);
    const metal = ctx.createLinearGradient(0, -40, 22, 44);
    metal.addColorStop(0, '#fcfded'); metal.addColorStop(.2, '#b6d4de');
    metal.addColorStop(.49, '#4b647c'); metal.addColorStop(.65, '#d9eced'); metal.addColorStop(1, '#122a45');
    polygon([[-160, 0], [-116, -21], [-52, -23], [-10, -46], [16, -49], [36, -27], [100, -18], [151, -6], [172, 2], [98, 20], [22, 24], [-45, 37], [-65, 28], [-61, 19], [-121, 18]], metal);
    polygon([[-52, -10], [15, -31], [35, -25], [60, -16], [2, -9]], '#34556d');
    polygon([[-38, 20], [-1, 15], [111, 12], [55, 20], [-62, 26]], '#9df1ff');
    if (shot === 1) {
      const glow = ctx.createRadialGradient(-35 + 90 * movement, -16, 0, -35 + 90 * movement, -16, 56);
      glow.addColorStop(0, '#fffde2'); glow.addColorStop(.17, '#fff2c8aa'); glow.addColorStop(1, '#b6d9ff00');
      ellipse(-35 + 90 * movement, -16, 56, 23, glow);
    }
    ctx.restore();
  };
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  if (shot < 3) {
    sky.addColorStop(0, '#040916'); sky.addColorStop(1, '#16334b');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 300; i++) {
      const x = random() * w, y = random() * h, alpha = .12 + random() * .68, radius = .25 + random() * 1.05;
      ellipse(x, y, radius, radius, `rgba(206,225,255,${alpha})`);
    }
    const cx = shot === 0 ? 666 : shot === 1 ? 827 : 610, cy = shot === 2 ? 343 : 341, radius = shot === 1 ? 280 : shot === 2 ? 288 : 225;
    const atmosphere = ctx.createRadialGradient(cx, cy, radius - 5, cx, cy, radius + 34);
    atmosphere.addColorStop(0, '#58b8f788'); atmosphere.addColorStop(.24, '#398ff95c'); atmosphere.addColorStop(1, '#367fe800');
    ellipse(cx, cy, radius + 34, radius + 34, atmosphere);
    const ocean = ctx.createRadialGradient(cx - radius * .37, cy - radius * .4, radius * .12, cx, cy, radius * 1.02);
    ocean.addColorStop(0, '#98d8ea'); ocean.addColorStop(.45, '#2678a0'); ocean.addColorStop(.84, '#163956'); ocean.addColorStop(1, '#10223c');
    ellipse(cx, cy, radius, radius, ocean);
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy); ctx.scale(radius / 200, radius / 200);
    polygon([[-190,-94],[-139,-121],[-100,-97],[-69,-99],[-23,-53],[-37,-27],[-52,-24],[-54,17],[-78,40],[-101,23],[-116,-4],[-153,-10],[-165,-54]], '#5c8967');
    polygon([[-65,2],[-29,3],[-14,28],[14,22],[34,61],[15,101],[4,135],[-41,183],[-63,127],[-50,95],[-73,48]], '#6e9061');
    polygon([[37,-78],[85,-94],[106,-79],[133,-89],[184,-62],[187,-26],[130,-14],[102,-32],[112,9],[89,43],[68,38],[44,14],[55,-4],[23,-30]], '#7a9671');
    for (let i = 0; i < 95; i++) {
      const x = random() * 390 - 195, y = random() * 394 - 197, s = 3 + random() * 30;
      ellipse(x, y, s, 1.1 + random() * 5.8, `rgba(226,247,249,${.08 + random() * .21})`);
    }
    ctx.restore();
    ship(shot === 0 ? 249 + movement * 113 : shot === 1 ? 425 : 776, shot === 2 ? 179 : 302, shot === 0 ? .66 : shot === 1 ? 1.57 : .58, shot === 2 ? -.23 : -.12);
  } else {
    sky.addColorStop(0, shot === 3 ? '#1b4569' : '#2c7183');
    sky.addColorStop(.62, '#85b7ba'); sky.addColorStop(1, '#d7cda7');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 44; i++) {
      const x = random() * w, y = 42 + random() * 232, s = 12 + random() * 100;
      ellipse(x, y, s, 3.5 + random() * 16, `rgba(220,244,238,${random() * .28})`);
    }
    if (shot === 3) {
      const heat = ctx.createLinearGradient(110, 74, 720, 350);
      heat.addColorStop(0, '#fc986300'); heat.addColorStop(.7, '#f4b37677'); heat.addColorStop(1, '#fff8be');
      polygon([[80,80],[514,201],[788,327],[607,275],[335,202]], heat);
      ship(744, 319, .9, .27);
    }
    for (let layer = 0; layer < 6; layer++) {
      const y = (shot === 3 ? 439 : 261) + layer * 42;
      const tint = ['#577e80', '#507a71', '#376c5d', '#26584d', '#1f4942', '#163630'][layer];
      const ridge = [[-1,h],[-1,y]];
      for (let x = -1; x < w + 30; x += 30) ridge.push([x, y + Math.sin(x / (70 + layer * 11) + layer) * 14 + random() * 12]);
      ridge.push([w + 30,h]); polygon(ridge, tint);
      for (let i = 0; i < 100; i++) {
        const x = random() * w, s = 4 + random() * (7 + layer * 4);
        const offset = Math.sin(x / (70 + layer * 11) + layer) * 14 + random() * 14;
        ellipse(x, y + offset, s, s * .52, tint);
      }
    }
    if (shot >= 5) {
      for (const [x, y, s] of [[253,435,74],[446,357,93],[637,417,69],[759,353,105],[954,447,48]]) {
        const crystal = ctx.createLinearGradient(x - s, y, x + s, y - s);
        crystal.addColorStop(0, '#28566d'); crystal.addColorStop(.6, '#78c6d6'); crystal.addColorStop(1, '#dff6ee');
        polygon([[x-s*.22,y],[x-s*.17,y-s*.7],[x+s*.08,y-s*1.18],[x+s*.27,y-s*.74],[x+s*.19,y]], crystal);
        polygon([[x,y-s*.48],[x-s*.7,y-s*.93],[x-s*.26,y-s*.67],[x,y-s*.3]], crystal);
        polygon([[x,y-s*.22],[x+s*.62,y-s*.8],[x+s*.47,y-s*.45],[x,y-s*.05]], crystal);
      }
    }
    if (shot === 6) {
      ellipse(564 + movement * 110, 531, 292, 53, 'rgba(5,17,30,.57)');
      for (const [x, y, s] of [[400,563,.55],[581,490,.62],[690,574,.9],[921,509,.55]]) {
        ctx.save();ctx.translate(x,y);ctx.scale(s,s);
        polygon([[-110,-12],[-64,-18],[-38,-35],[17,-42],[36,-26],[48,-31],[60,-66],[70,-102],[89,-126],[110,-123],[114,-114],[95,-109],[81,-88],[76,-42],[64,-1],[48,7],[44,48],[35,48],[30,13],[-2,16],[-13,53],[-23,53],[-30,10],[-58,-2]], '#273630');ctx.restore();
      }
      ship(642, 163, .62, -.14);
    }
  }
}

export async function makeFixture(browser: Awaited<ReturnType<typeof chromium>>, destination: string) {
  fs.mkdirSync(destination, { recursive: true });
  const existing = process.env.AIC_2D_FIXTURE_MEDIA;
  const images: string[][] = [];
  for (const [index, shot] of shots.entries()) {
    const supplied = existing && path.join(existing, `${shot.letter}.png`);
    const synth = await browser.main(`(()=>{ const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=675;const __name=fn=>fn;const paint=${paint.toString()};return [0,.54].map(t=>{paint(canvas,${index},t);return canvas.toDataURL('image/png').split(',')[1];});})()`) as string[];
    const paths = synth.map((bytes, count) => {
      const image = path.join(destination, `Storyboard-${shot.letter}-${count ? 'end' : 'start'}.png`);
      fs.writeFileSync(image, !count && supplied && fs.existsSync(supplied) ? fs.readFileSync(supplied) : Buffer.from(bytes, 'base64'));
      return image;
    });
    images.push(paths);
  }
  const prior = process.env.AIC_2D_FIXTURE_VIDEO;
  if (prior && fs.existsSync(prior)) {
    const video = path.join(destination, `Storyboard-A-preview${path.extname(prior)}`);
    fs.copyFileSync(prior, video);
    return { images, video, priorVideo: true };
  }
  const result = await browser.main(`new Promise(async (resolve,reject)=>{try {
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const __name=fn=>fn;const paint=${paint.toString()};
    const stream=canvas.captureStream(24);const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});const blocks=[];
    recorder.ondataavailable=e=>blocks.push(e.data);
    recorder.onstop=()=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(new Blob(blocks,{type:'video/webm'}));};
    paint(canvas,0);recorder.start();const start=performance.now();
    const timer=setInterval(()=>{const time=(performance.now()-start)/3000;paint(canvas,0,Math.min(time,1));if(time>=1){clearInterval(timer);recorder.stop();}},42);
  }catch(e){reject(e)}})`);
  const video = path.join(destination, 'Storyboard-A-preview.webm');
  fs.writeFileSync(video, Buffer.from(result, 'base64'));
  return { images, video, priorVideo: false };
}
