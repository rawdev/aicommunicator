// The example editor: a small program that stands in for a real editor (Godot, Unity, a drawing tool) with an extension that AIC can talk to.
// It keeps a scene of boxes in memory and in a JSON file in the project folder, shows a page where the person edits the boxes, and answers
// a small HTTP JSON API that the relay calls. It uses only what comes with Node.js.
//
//   OUTSIDE_TOOL_KEY=<a long random text> node editor.mjs
//
// Environment:
//   OUTSIDE_TOOL_KEY    required. The pairing key. The relay must send the same key (secrets.json "env" of the relay connection)
//   OUTSIDE_TOOL_PORT   default 4390. The editor listens on 127.0.0.1 only
//   OUTSIDE_TOOL_SCENE  default ./scene.json. The scene file
//
// Why a key and the Origin check: AIC keeps relays on standard input and output so that no other program or web page on this computer can
// call them. A port that answers without a key would open that hole again on the editor's side. So every API request needs the key in
// "Authorization: Bearer <key>", and a request that carries an Origin header other than the editor's own page is refused, because only a
// web page sends one. The Host header must be 127.0.0.1:<port> too, so a web page cannot reach the port through a name it controls.
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from './scene.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 1024 * 1024;
const MIN_KEY = 16;

const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const digest = (text) => createHash('sha256').update(text, 'utf8').digest();

class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function loadScene(file) {
  if (!fs.existsSync(file)) return S.newScene();
  return S.checkScene(JSON.parse(fs.readFileSync(file, 'utf8')));
}

function saveScene(file, scene) {
  const { selected: _s, selectionVersion: _v, frame: _f, ...kept } = scene;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(kept, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Refusal(413, 'the request is over 1MB'));
        req.destroy();
        return;
      }
      parts.push(c);
    });
    req.on('end', () => {
      try {
        resolve(parts.length === 0 ? {} : JSON.parse(Buffer.concat(parts).toString('utf8')));
      } catch {
        reject(new Refusal(400, 'the body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

// ---- Input checks. The relay checks the same shapes before it calls; the editor checks again because it is the last place ----

const list = (v, what, max) => {
  if (!Array.isArray(v) || v.length > max) throw new Refusal(400, `${what} is a list of at most ${max} items`);
  return v;
};
const toolId = (v) => {
  if (typeof v !== 'string' || !S.TOOL_ID.test(v)) throw new Refusal(400, 'a box id looks like t12');
  return v;
};
const recordId = (v) => {
  if (typeof v !== 'string' || !S.RECORD_ID.test(v)) throw new Refusal(400, 'a record id is lowercase letters and digits, starting with a letter');
  return v;
};
const fullValues = (v) => {
  const p = S.valuesProblem(S.valuesOf(v ?? {}));
  if (p) throw new Refusal(400, p);
  return S.valuesOf(v);
};
const someValues = (v) => {
  const p = S.someValuesProblem(v);
  if (p) throw new Refusal(400, p);
  return v;
};

function setItem(it) {
  if (typeof it !== 'object' || it === null) throw new Refusal(400, 'each box is an object');
  const out = { id: toolId(it.id), ...someValues(S.valuesOf(it)) };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  if (it.expect !== undefined) out.expect = fullValues(it.expect);
  if (it.aicId !== undefined) out.aicId = recordId(it.aicId);
  if (it.base !== undefined) out.base = fullValues(it.base);
  return out;
}

/**
 * Start the editor. Returns its address and a way to stop it. The tests start it on port 0 (a free port) with a scene file in a
 * temporary folder.
 */
export async function startEditor({ key, port = 4390, sceneFile = path.resolve('scene.json') }) {
  if (typeof key !== 'string' || key.length < MIN_KEY) throw new Error(`OUTSIDE_TOOL_KEY must be at least ${MIN_KEY} characters`);
  const keyDigest = digest(key);
  const scene = loadScene(sceneFile);
  const page = fs.readFileSync(path.join(here, 'page.html'), 'utf8');
  let origin = '';
  let hostHeader = '';

  const changedBy = (fn) => {
    const before = scene.version;
    const out = fn();
    if (scene.version !== before) saveScene(sceneFile, scene);
    return out;
  };

  function check(req) {
    if (req.headers.host !== hostHeader) throw new Refusal(403, 'wrong Host header');
    const o = req.headers.origin;
    if (o !== undefined && o !== origin) throw new Refusal(403, 'requests from web pages are not accepted');
    const auth = req.headers.authorization ?? '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!timingSafeEqual(digest(given), keyDigest)) throw new Refusal(401, 'wrong or missing key');
  }

  async function api(req, url) {
    check(req);
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/scene') {
      const since = url.searchParams.get('since');
      return S.sceneView(scene, since !== null && /^[0-9]{1,15}$/.test(since) ? Number(since) : undefined);
    }
    if (route === 'GET /api/selection') return S.selectionView(scene);
    if (route === 'GET /api/page') return { ...S.sceneView(scene), selected: S.selectionView(scene).selected, frame: scene.frame ?? 0 };
    if (req.method !== 'POST') throw new Refusal(404, 'no such address');
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new Refusal(415, 'send JSON');
    const body = await readBody(req);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Refusal(400, 'the body is a JSON object');
    switch (url.pathname) {
      case '/api/link': {
        if (typeof body.link !== 'string' || !S.LINK_KEY.test(body.link)) throw new Refusal(400, 'link is 32 lowercase hex digits');
        return { ...changedBy(() => S.linkScene(scene, body.link)), version: scene.version };
      }
      case '/api/set': {
        const items = list(body.boxes, 'boxes', 200).map(setItem);
        return { ...changedBy(() => S.setBoxes(scene, items)), version: scene.version };
      }
      case '/api/create': {
        const items = list(body.boxes, 'boxes', 200).map((it) => ({ aicId: recordId(it?.aicId), ...fullValues(it) }));
        return { ...changedBy(() => S.createBoxes(scene, items)), version: scene.version };
      }
      case '/api/delete': {
        const boxes = list(body.boxes ?? [], 'boxes', 200).map((it) => ({ id: toolId(it?.id), ...(it?.expect !== undefined ? { expect: fullValues(it.expect) } : {}) }));
        const forget = list(body.forget ?? [], 'forget', S.LIMITS.removed).map(toolId);
        return { ...changedBy(() => S.deleteBoxes(scene, boxes, forget)), version: scene.version };
      }
      case '/api/reveal':
        return S.reveal(scene, list(body.ids, 'ids', 200).map(toolId));
      case '/api/edit':
        return edit(body);
      default:
        throw new Refusal(404, 'no such address');
    }
  }

  // What the person does in the editor's page
  function edit(body) {
    switch (body.do) {
      case 'create':
        return { id: changedBy(() => S.editCreate(scene, fullValues(body))) };
      case 'set': {
        const v = someValues(S.valuesOf(body));
        if (!changedBy(() => S.editSet(scene, toolId(body.id), v))) throw new Refusal(404, 'no such box');
        return { ok: true };
      }
      case 'delete':
        return { ok: changedBy(() => S.editDelete(scene, list(body.ids, 'ids', 200).map(toolId))) };
      case 'copy':
        return { ids: changedBy(() => S.editCopy(scene, list(body.ids, 'ids', 200).map(toolId))) };
      case 'select':
        return S.select(scene, list(body.ids, 'ids', 200).map(toolId));
      default:
        throw new Refusal(400, 'do is create, set, delete, copy or select');
    }
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, type, text, extra = {}) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
      res.end(text);
    };
    try {
      const url = new URL(req.url ?? '/', origin);
      if (url.pathname.startsWith('/api/')) {
        const out = await api(req, url);
        send(200, 'application/json; charset=utf-8', JSON.stringify(out));
        return;
      }
      if (req.headers.host !== hostHeader) throw new Refusal(403, 'wrong Host header');
      if (req.method === 'GET' && url.pathname === '/') {
        send(200, 'text/html; charset=utf-8', page, { 'content-security-policy': PAGE_CSP, 'referrer-policy': 'no-referrer' });
        return;
      }
      throw new Refusal(404, 'no such address');
    } catch (e) {
      const status = e instanceof Refusal ? e.status : 500;
      if (!(e instanceof Refusal)) console.error(e);
      if (!res.headersSent) send(status, 'application/json; charset=utf-8', JSON.stringify({ error: e instanceof Refusal ? e.message : 'the editor failed' }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  hostHeader = `127.0.0.1:${actual}`;
  origin = `http://${hostHeader}`;
  return {
    url: origin,
    port: actual,
    scene: () => scene,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// Run as a program
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const key = process.env.OUTSIDE_TOOL_KEY ?? '';
  if (key.length < MIN_KEY) {
    console.error(`Set OUTSIDE_TOOL_KEY to a random text of at least ${MIN_KEY} characters, the same one you put in secrets.json for the relay.`);
    process.exit(2);
  }
  const port = Number(process.env.OUTSIDE_TOOL_PORT ?? 4390);
  const sceneFile = path.resolve(process.env.OUTSIDE_TOOL_SCENE ?? 'scene.json');
  const editor = await startEditor({ key, port, sceneFile });
  console.log(`Example editor. Scene file: ${sceneFile}`);
  console.log(`Open this address in your browser. It holds the key, so do not share it:`);
  console.log(`${editor.url}/#key=${encodeURIComponent(key)}`);
}
