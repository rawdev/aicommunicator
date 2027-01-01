import type { RoutineProgress, Step } from '@aic/protocol/routine';
import { layout, narrowDesk, type Diagram, type Place, type Point } from './layout.ts';

function svg<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, number | string>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

export function robot(engine: 'claude' | 'codex', number?: number) {
  const bot = svg('svg', { class: 'robot ' + engine, viewBox: '-46 -58 92 94', 'aria-hidden': 'true' });
  bot.append(svg('use', { href: '#bot-' + engine }));
  const label = svg('text', { x: 0, y: 22, 'text-anchor': 'middle' });
  label.textContent = number === undefined ? '?' : String(number).padStart(2, '0');
  bot.append(label);
  return bot;
}

// 선이 짧을 때 앞뒤 꺾임이 겹치지 않도록 각 구간의 절반까지만 둥글린다.
function path(points: Point[]) {
  const length = (a: Point, b: Point) => Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  const near = (a: Point, b: Point, r: number) =>
    [a.x + Math.sign(b.x - a.x) * r, a.y + Math.sign(b.y - a.y) * r].join(' ');
  let d = 'M' + points[0].x + ' ' + points[0].y;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const r = Math.min(16, length(a, b) / 2, length(b, c) / 2);
    d += ' L' + near(b, a, r) + ' Q' + b.x + ' ' + b.y + ' ' + near(b, c, r);
  }
  return d + ' L' + points.at(-1)!.x + ' ' + points.at(-1)!.y;
}

function wiring(chart: Diagram, width: number, marks?: RoutineProgress['marks']) {
  const layer = svg('svg', { class: 'wires', 'aria-hidden': 'true', viewBox: '0 0 ' + width + ' ' + chart.height });
  const defs = svg('defs', {});
  for (const name of ['flow-arrow', 'back-arrow', 'idle-arrow', 'live-arrow', 'blocked-arrow']) {
    const arrow = svg('marker', {
      id: name, viewBox: '0 0 12 12', refX: 10, refY: 6, markerWidth: 12, markerHeight: 12,
      markerUnits: 'userSpaceOnUse', orient: 'auto',
    });
    arrow.append(svg('path', { d: 'M1 1 11 6 1 11Z' }));
    defs.append(arrow);
  }
  layer.append(defs);
  const at = (tip: Point) => chart.places.find(p => tip.x >= p.x - 10 && tip.x <= p.x + p.width + 10 &&
    tip.y >= p.y - 10 && tip.y <= p.y + p.height + 10);
  const notReached = (p: Point) => {
    const box = at(p);
    const m = box && marks?.[box.step.key];
    return !!marks && (!m || m.state === 'skipped' || box?.kind === 'bypass' && m.branch);
  };
  for (const wire of chart.wires) {
    const line = svg('path', { d: path(wire.via), class: wire.back ? 'back' : 'forward' });
    if (wire.to && (notReached(wire.to) || at(wire.via[0]) && notReached(wire.via[0]))) line.classList.add('idle');
    if (wire.arrow) {
      const tip = wire.via.at(-1)!;
      const box = marks && at(tip);
      const m = box && marks?.[box.step.key];
      const route = !marks ? '' : wire.back ? 'back'
        : !m || m.state === 'skipped' || box?.kind === 'bypass' && m.branch ? 'idle'
        : m.state === 'running' || m.state === 'waiting' ? 'live'
        : m.state !== 'done' ? 'blocked' : '';
      if (route) line.classList.add(route);
      line.setAttribute('marker-end', 'url(#' + (route || (wire.back ? 'back' : 'flow')) + '-arrow)');
    }
    layer.append(line);
  }
  for (const p of chart.joints) layer.append(svg('circle', {
    cx: p.x, cy: p.y, r: 3.8, class: p.to && notReached(p.to) ? 'idle' : '',
  }));
  return layer;
}

function position(node: HTMLElement, box: Point & { width: number; height: number }) {
  node.style.left = box.x + 'px';
  node.style.top = box.y + 'px';
  node.style.width = box.width + 'px';
  node.style.height = box.height + 'px';
}

export function drawDiagram(
  container: HTMLElement,
  steps: Step[],
  folded: ReadonlySet<string>,
  nodeFor: (p: Place) => HTMLElement,
  caption: (label: Diagram['labels'][number]) => string,
  marks?: RoutineProgress['marks'],
) {
  // 크기를 바꿔도 선택한 버튼, 키보드 초점과 대화 연결 상태는 유지한다.
  const nodes = new Map<string, HTMLElement>();
  const links = document.createElement('div');
  links.className = 'links';
  container.append(links);
  let previous = 0;
  function draw() {
    const width = container.clientWidth;
    if (!width || width === previous) return;
    previous = width;
    const graph = layout(steps, width, folded);
    container.style.height = graph.height + 'px';
    links.replaceChildren(wiring(graph, width, marks));
    for (const label of graph.labels) {
      const node = document.createElement('span');
      const branch = marks?.[label.step.key]?.branch;
      node.className = 'route ' + label.kind + (branch !== undefined && label.kind !== 'back' ?
        ((label.kind === 'yes') === branch ? ' chosen' : ' unused') : '');
      node.textContent = node.title = caption(label);
      position(node, label);
      links.append(node);
    }
    for (const p of graph.places) {
      const key = p.kind + ':' + p.step.key;
      let node = nodes.get(key);
      if (!node) {
        node = nodeFor(p);
        nodes.set(key, node);
        container.append(node);
      }
      node.classList.toggle('narrow', p.width < narrowDesk);
      position(node, p);
    }
  }
  draw();
  const observer = new ResizeObserver(draw);
  observer.observe(container);
  return observer;
}
