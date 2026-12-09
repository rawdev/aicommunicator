// 창 바깥(배경)을 눌러 닫기(rawdev 2026-12-09 "전체 설정 창 안에서 끌다가 바깥에서 떼면 창이 닫힌다"). 창 안에서 누르고 배경에서 떼면
// 브라우저가 click 을 배경(공통 조상)에 보내므로, 누르기(pointerdown)와 click 이 모두 배경일 때만 닫히는지를 host.js 의 closeOnBackdrop 과
// [전체 설정] 창의 연결 줄을 가짜 요소로 돌려 본다. 다섯 창(통계, 그림, 플러그인, 작업 열기, 전체 설정)이 모두 이 함수를 쓰는지도 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

/** addEventListener 와 이벤트 보내기만 하는 가짜 요소. 실제 DOM 처럼 이벤트는 대상에서 이 요소까지 올라온 것으로 본다. */
class FakeEl {
  name: string;
  hidden = false;
  listeners: Record<string, Array<(ev: { target: unknown }) => void>> = {};
  constructor(name: string) {
    this.name = name;
  }
  addEventListener(type: string, fn: (ev: { target: unknown }) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  fire(type: string, target: unknown) {
    for (const fn of this.listeners[type] ?? []) fn({ target });
  }
}

function load() {
  const settingsDialog = new FakeEl('settingsDialog');
  const panel = new FakeEl('panel');
  let closed = 0;
  const code = [
    slice('/** 창 바깥(배경)을 누르면 닫는다.', "undoBtn.addEventListener('click'"),
    slice('closeOnBackdrop(settingsDialog, closeSettings);', 'document.addEventListener('),
  ].join('\n');
  const env = vm.createContext({
    settingsDialog,
    closeSettings: () => {
      closed += 1;
      settingsDialog.hidden = true;
    },
  });
  vm.runInContext(code, env);
  return { settingsDialog, panel, closed: () => closed };
}

test('전체 설정: 창 안에서 누르고 배경에서 떼면 닫지 않는다', () => {
  const m = load();
  m.settingsDialog.fire('pointerdown', m.panel);
  m.settingsDialog.fire('click', m.settingsDialog);
  assert.equal(m.closed(), 0);
  assert.equal(m.settingsDialog.hidden, false);
});

test('전체 설정: 배경에서 누르고 배경에서 떼면 닫는다', () => {
  const m = load();
  m.settingsDialog.fire('pointerdown', m.settingsDialog);
  m.settingsDialog.fire('click', m.settingsDialog);
  assert.equal(m.closed(), 1);
  assert.equal(m.settingsDialog.hidden, true);
});

test('전체 설정: 창 안을 누른 기억은 다음 click 에 남지 않는다', () => {
  const m = load();
  // 배경에서 눌렀지만 창 안에서 뗀 click 은 닫지 않는다
  m.settingsDialog.fire('pointerdown', m.settingsDialog);
  m.settingsDialog.fire('click', m.panel);
  assert.equal(m.closed(), 0);
  // 그 뒤 누르기 없이 온 click 도 닫지 않는다
  m.settingsDialog.fire('click', m.settingsDialog);
  assert.equal(m.closed(), 0);
  // 창 안에서 끌어 배경에서 뗀 뒤, 다시 배경을 제대로 누르면 닫는다
  m.settingsDialog.fire('pointerdown', m.panel);
  m.settingsDialog.fire('click', m.settingsDialog);
  assert.equal(m.closed(), 0);
  m.settingsDialog.fire('pointerdown', m.settingsDialog);
  m.settingsDialog.fire('click', m.settingsDialog);
  assert.equal(m.closed(), 1);
});

test('배경을 눌러 닫는 창 다섯이 모두 closeOnBackdrop 을 쓰고, click 만 보는 옛 방식은 남지 않았다', () => {
  for (const d of ['statsDialog', 'imageDialog', 'pluginDialog', 'homeDialog', 'settingsDialog']) {
    assert.match(HOST, new RegExp(`closeOnBackdrop\\(${d}, `), `${d} 가 closeOnBackdrop 을 쓴다`);
    assert.doesNotMatch(HOST, new RegExp(`${d}\\.addEventListener\\('click'`), `${d} 에 click 만 보는 연결이 없다`);
  }
  assert.doesNotMatch(HOST, /if \(ev\.target === \w+(Dialog|Overlay)\)/);
});
