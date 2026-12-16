// 호스트와 주고받기(docs/ko/guide/plugin-guide.md 4절). 화면은 샌드박스 안에서 열리고 postMessage 로만 이야기한다.
let nextId = 1;
const waiting = new Map();
const listeners = new Map();

/** 호스트의 부름 하나. 답의 result 를 돌려주고, error 면 던진다. */
export function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ aic: 1, id, method, params }, '*');
  });
}
export const tell = (event, more = {}) => parent.postMessage({ aic: 1, event, ...more }, '*');
/** 호스트의 알림(change, show, show-clear)을 받는다. */
export const onEvent = (event, fn) => listeners.set(event, fn);

window.addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const d = e.data;
  if (typeof d !== 'object' || d === null || d.aic !== 1) return;
  if (d.event) { listeners.get(d.event)?.(d); return; }
  const w = waiting.get(d.id);
  if (!w) return;
  waiting.delete(d.id);
  if (d.error) w.reject(new Error(d.error));
  else w.resolve(d.result);
});

/** 답이 오지 않는 옛 호스트에서도 화면이 멈추지 않게 ms 까지만 기다린다. */
export const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms); })]);
