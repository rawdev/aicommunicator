import { assigned, flatten, type Step } from '@aic/protocol/routine';

// 설계창의 실제 너비로 열 수만 바꾼다. 높이나 단계 수에 맞춰 책상과 글자를 축소하지 않는다.
export type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
export type Place = Rect & {
  step: Step;
  kind: 'desk' | 'code' | 'fork' | 'diamond' | 'repeat' | 'folded' | 'judge' | 'bypass';
  number?: number;
};
export type Wire = { via: Point[]; arrow: boolean; back: boolean; to?: Point };
type Label = Rect & { kind: 'yes' | 'no' | 'back'; step: Step };
export type Diagram = {
  height: number;
  places: Place[];
  wires: Wire[];
  labels: Label[];
  joints: (Point & { to?: Point })[];
};
type Run = { entry: Point; exits: Point[]; bottom: number };
type Group = Extract<Step, { inside: Step[] } | { do: 'if' }>;
const isGroup = (s: Step): s is Group => 'inside' in s || s.do === 'if';
const pt = (x: number, y: number): Point => ({ x, y });
const deskWidth = 282;
export const narrowDesk = 222;
const deskHeight = (width: number) => width < narrowDesk ? 198 : 136;
const size = (s: Step, width: number) => s.do === 'task'
  ? { w: Math.min(deskWidth, width), h: deskHeight(width) }
  : { w: Math.min(230, width), h: 64 };
const columnGap = 60;
const rowGap = 86;
const edge = 8;
const capacity = (width: number) => Math.max(1, Math.min(3, Math.floor((width + columnGap) / (deskWidth + columnGap))));
const spacing = (width: number, count: number) =>
  count === 1 ? 0 : Math.min(388, (width - deskWidth) / (count - 1));

// 노드의 위쪽 가운데로 들어오고 아래로 나온다. 나란히 진행한 일은 다음 단계 앞에서 합친다.
export function layout(steps: Step[], width: number, folded: ReadonlySet<string>): Diagram {
  const chart: Diagram = { height: 0, places: [], wires: [], labels: [], joints: [] };
  const numbers = new Map(flatten(steps).filter((s) => !isGroup(s)).map((s, i) => [s.key, i + 1]));
  const line = (points: Point[], arrow = true, back = false, to?: Point) => {
    const via = points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
    if (via.length > 1) chart.wires.push({ via, arrow, back, to });
  };
  const place = (step: Step, kind: Place['kind'], cx: number, y: number, w: number, h: number): Run => {
    chart.places.push({ step, kind, number: numbers.get(step.key), x: cx - w / 2, y, width: w, height: h });
    const bottom = y + h;
    return { entry: pt(cx, y), bottom, exits: step.do === 'end' ? [] : [pt(cx, bottom + (kind === 'desk' || kind === 'judge' ? 9 : 0))] };
  };
  const sign = (step: Step, kind: Label['kind'], cx: number, cy: number, w: number) => {
    chart.labels.push({ step, kind, x: cx - w / 2, y: cy - 12, width: w, height: 24 });
  };

  function join(run: Run, target: Point) {
    if (!run.exits.length) return;
    const stop = pt(target.x, target.y - edge);
    const bend = run.bottom + (target.y - run.bottom) / 2;
    const first = run.exits[0];
    if (run.exits.length === 1) {
      line(first.x === target.x ? [first, stop] : [first, pt(first.x, bend), pt(stop.x, bend), stop]);
      return;
    }
    const xs = [target.x, ...run.exits.map((p) => p.x)];
    const lo = Math.min(...xs), hi = Math.max(...xs);
    for (const p of run.exits) line([p, pt(p.x, bend)], false, false, target);
    line([pt(lo, bend), pt(hi, bend)], false, false, target);
    for (const x of new Set(xs)) if (x === target.x || (x > lo && x < hi)) chart.joints.push({ ...pt(x, bend), to: target });
    line([pt(target.x, bend), stop]);
  }

  function row(list: Step[], x: number, y: number, w: number): Run {
    const pitch = spacing(w, list.length);
    const height = Math.max(...list.map((s) => size(s, w).h));
    const cy = y + height / 2;
    let right = 0;
    const cells = list.map((s, i) => {
      const center = x + w / 2 + (i - (list.length - 1) / 2) * pitch;
      const box = size(s, w);
      if (i > 0) line([pt(right, cy), pt(center - box.w / 2 - edge, cy)]);
      right = center + box.w / 2;
      return place(s, s.do === 'task' ? 'desk' : 'code', center, cy - box.h / 2, box.w, box.h);
    });
    return { entry: cells[0].entry, bottom: y + height, exits: cells.at(-1)!.exits };
  }

  // 일반 순서는 한 줄에 최대 세 책상이다. 끝에서 다음 줄의 첫 책상까지 선을 돌린다.
  function sequence(list: Step[], x: number, y: number, w: number): Run {
    const runs: Run[] = [];
    for (let i = 0; i < list.length;) {
      const s = list[i];
      const begin = i++;
      let current: Run;
      if (isGroup(s)) current = group(s, x, y, w);
      else {
        while (i < list.length && i - begin < capacity(w) && !isGroup(list[i]) && list[i - 1].do !== 'end') i++;
        current = row(list.slice(begin, i), x, y, w);
      }
      if (runs.length) join(runs.at(-1)!, current.entry);
      runs.push(current);
      y = current.bottom + rowGap;
    }
    return { ...runs.at(-1)!, entry: runs[0].entry };
  }

  // 휴대폰에서는 각 책상의 왼쪽으로 갈라지고 오른쪽에서 모인다. 위아래 책상은 서로 연결하지 않는다.
  function stackedTasks(head: Run, list: Step[], x: number, w: number): Run {
    const span = Math.max(1, Math.min(deskWidth, w - 60));
    const mid = x + w / 2;
    const offset = Math.min(w / 2, span / 2 + 68);
    const left = mid - offset, right = mid + offset;
    let bottom = head.bottom;
    let firstExit: number | undefined;
    let lastInput = 0;
    for (const s of list) {
      const box = size(s, span);
      const top = bottom + 70;
      const cy = top + box.h / 2;
      const cell = place(s, s.do === 'task' ? 'desk' : 'code', mid, top, box.w, box.h);
      line([pt(left, cy), pt(mid - box.w / 2 - edge, cy)]);
      if (lastInput) chart.joints.push(pt(left, lastInput));
      lastInput = cy;
      if (cell.exits.length) {
        line([pt(mid + box.w / 2, cy), pt(right, cy)], false);
        if (firstExit) chart.joints.push(pt(right, cy));
        firstExit ??= cy;
      }
      bottom = cell.bottom;
    }
    const splitY = head.bottom + 30;
    line([head.exits[0], pt(mid, splitY), pt(left, splitY), pt(left, lastInput)], false);
    if (firstExit === undefined) return { entry: head.entry, bottom, exits: [] };
    line([pt(right, firstExit), pt(right, bottom)], false);
    return { entry: head.entry, bottom, exits: [pt(right, bottom)] };
  }

  function split(s: Extract<Step, { do: 'if' | 'together' }>, x: number, y: number, w: number): Run {
    const condition = s.do === 'if';
    const paths = condition ? [s.then, s.else ?? []] : s.inside.map((child) => [child]);
    const simple = paths.every((items) => !items.length || (items.length === 1 && !isGroup(items[0])));
    const mid = x + w / 2;
    const headWidth = Math.min(condition ? 214 : 294, w);
    const head = condition
      ? place(s, 'diamond', mid, y, headWidth, 124)
      : place(s, 'fork', mid, y, headWidth, 46);
    const child = (i: number, left: number, top: number, span: number) =>
      paths[i].length
        ? sequence(paths[i], left, top, span)
        : place(s, 'bypass', left + span / 2, top + 16, Math.min(132, span), 48);
    if (s.do === 'together' && simple && paths.length > capacity(w)) return stackedTasks(head, s.inside, x, w);
    const lanes: Run[] = [];

    // 한 단계씩 갈리는 경우 두 책상 사이에 마름모를 둔다.
    if (condition && simple && capacity(w) === 3) {
      const offset = spacing(w, 3);
      for (let i = 0; i < 2; i++) {
        const dir = i === 0 ? -1 : 1;
        const center = mid + dir * offset;
        const path = child(i, center - deskWidth / 2, y + 16, deskWidth);
        const width = paths[i].length ? size(paths[i][0], deskWidth).w : 132;
        const start = mid + dir * headWidth / 2;
        const end = center - dir * (width / 2 + edge);
        line([pt(start, y + 62), pt(end, y + 62)]);
        sign(s, i ? 'no' : 'yes', (start + end) / 2, y + 43, Math.abs(end - start));
        lanes.push(path);
      }
    } else if (paths.length <= capacity(w) || (condition && simple && w >= 314)) {
      // 넓은 화면의 병렬 단계와 긴 조건 분기는 서로 다른 열에 놓는다.
      const gap = w >= 600 ? columnGap : 26;
      const span = Math.min(simple ? deskWidth : w, (w - gap * (paths.length - 1)) / paths.length);
      const pitch = simple && paths.length <= capacity(w) ? spacing(w, paths.length) : span + gap;
      const below = condition || !simple;
      const branchY = below ? head.bottom + 37 : y + 23;
      for (let i = 0; i < paths.length; i++) {
        const left = mid + (i - (paths.length - 1) / 2) * pitch - span / 2;
        const path = child(i, left, branchY + (condition ? 67 : 86), span);
        const tx = path.entry.x;
        const dir = Math.sign(tx - mid);
        const from = below || !dir ? head.exits[0] : pt(mid + dir * headWidth / 2, branchY);
        const to = pt(tx, path.entry.y - edge);
        line(dir ? [from, pt(from.x, branchY), pt(tx, branchY), to] : [from, to]);
        if (condition) sign(s, i ? 'no' : 'yes', tx, branchY + 24, 56);
        lanes.push(path);
      }
    } else {
      // 한 줄에 놓을 수 없으면 왼쪽에서 각각 분기하고 오른쪽에서 합친다.
      // 이 경우에도 병렬 작업끼리 순서 화살표를 이어서는 안 된다.
      const inset = Math.max(0, Math.min(38, (w - 210) / 2));
      const left = x + inset, span = w - inset * 2;
      const startY = head.bottom + 34;
      let top = startY + 64;
      for (let i = 0; i < paths.length; i++) {
        const path = child(i, left, top, span);
        const portY = path.entry.y - 39;
        line([pt(x, portY), pt(path.entry.x, portY), pt(path.entry.x, path.entry.y - edge)]);
        if (condition) sign(s, i ? 'no' : 'yes', (x + path.entry.x) / 2, portY, 48);
        if (i) chart.joints.push(pt(x, portY));
        lanes.push(path);
        top = path.bottom + 118;
      }
      line([head.exits[0], pt(mid, startY), pt(x, startY), pt(x, lanes.at(-1)!.entry.y - 39)], false);
      let firstExit: number | undefined;
      for (const lane of lanes) {
        if (!lane.exits.length) continue;
        const outlet = lane.bottom + 39;
        for (const p of lane.exits) line([p, pt(p.x, outlet), pt(x + w, outlet)], false);
        if (firstExit !== undefined) chart.joints.push(pt(x + w, outlet));
        firstExit ??= outlet;
      }
      const bottom = lanes.at(-1)!.bottom + 39;
      if (firstExit !== undefined) line([pt(x + w, firstExit), pt(x + w, bottom)], false);
      return { entry: head.entry, bottom, exits: firstExit === undefined ? [] : [pt(x + w, bottom)] };
    }
    return { entry: head.entry, bottom: Math.max(head.bottom, ...lanes.map((a) => a.bottom)), exits: lanes.flatMap((a) => a.exits) };
  }

  function group(s: Group, x: number, y: number, w: number): Run {
    const mid = x + w / 2;
    if (folded.has(s.key)) return place(s, 'folded', mid, y, Math.min(350, w), 64);
    if (s.do === 'if' || s.do === 'together') {
      if (!assigned(s)) return split(s, x, y, w);
      const judge = place(s, 'judge', mid, y, Math.min(deskWidth, w), deskHeight(w));
      const paths = split(s, x, judge.bottom + rowGap, w);
      join(judge, paths.entry);
      return { ...paths, entry: judge.entry };
    }

    // 반복은 오른쪽 여백을 자기 되돌림 선으로 예약한다. 안쪽 반복과 선을 공유하지 않는다.
    const inset = Math.max(0, Math.min(w < 500 ? 24 : 45, w - 224));
    const span = w - inset;
    const center = x + span / 2;
    const headWidth = Math.max(1, Math.min(338, span - 36));
    const head = place(s, 'repeat', center, y, headWidth, 50);
    let body = sequence(s.inside, x, head.bottom + 68, span);
    join(head, body.entry);
    if (s.do === 'loop') {
      const judge = place(s, 'judge', center, body.bottom + rowGap, Math.min(span, deskWidth), deskHeight(span));
      join(body, judge.entry);
      body = judge;
    }
    const bottom = body.bottom + 45;
    if (!body.exits.length) return { entry: head.entry, bottom, exits: [] };
    const right = x + w;
    const [first, ...others] = body.exits;
    for (const p of others) line([p, pt(p.x, bottom)], false);
    line([first, pt(first.x, bottom), pt(right, bottom), pt(right, y + 25), pt(center + headWidth / 2 + 5, y + 25)], true, true);
    const space = right - center - headWidth / 2;
    if (space > 154) sign(s, 'back', right - space / 2, y + 25, Math.min(116, space - 44));
    const exit = pt(first.x, bottom);
    return { entry: head.entry, bottom, exits: [exit] };
  }

  if (steps.length) {
    const run = sequence(steps, edge, 24, Math.max(1, width - edge * 2));
    chart.height = run.bottom + 28;
  }
  return chart;
}
