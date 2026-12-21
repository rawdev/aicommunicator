let seq = 0;
const waiting = new Map();
const listeners = new Map();

export function call(method, params = {}) {
  if (window.parent === window) return Promise.reject(new Error('Open this screen inside AIC.'));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`AIC did not answer ${method}.`)); }, 60000);
    waiting.set(id, { resolve, reject, timer });
    parent.postMessage({ aic: 1, id, method, params }, '*');
  });
}

export function tell(event, values) { parent.postMessage({ aic: 1, event, ...values }, '*'); }
export function on(event, fn) { listeners.set(event, fn); }

window.addEventListener('message', (event) => {
  const data = event.data;
  if (event.source !== parent || data?.aic !== 1) return;
  if (data.event) { listeners.get(data.event)?.(data); return; }
  const reply = waiting.get(data.id);
  if (!reply) return;
  waiting.delete(data.id);
  clearTimeout(reply.timer);
  if (data.error) reply.reject(new Error(data.error));
  else reply.resolve(data.result);
});
