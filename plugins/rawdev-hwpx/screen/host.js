// Talking with the host (plugin guide section 4). The screen runs in a sandbox and talks only with postMessage.
let nextId = 1;
const waiting = new Map();
const listeners = new Map();

/** One call to the host. Gives the result of the answer, and throws when the answer is an error. */
export function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ aic: 1, id, method, params }, '*');
  });
}
export const tell = (event, more = {}) => parent.postMessage({ aic: 1, event, ...more }, '*');
/** Notices from the host (change, show, show-clear). */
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

/** Waits at most ms, so an old host that does not answer does not stop the screen. */
export const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms); })]);
