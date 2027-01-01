// 설계는 AI가 쓴다. 이 화면은 선택과 질문을 전하고, 실제 대화 연결만 호스트에 맡긴다.
import {
  assigned,
  checkRoutine,
  flatten,
  running,
  resumable,
  type RoutineProgress,
  type RunSummary,
  type StepState,
  type StepProgress,
  type Assignment,
  type Routine,
  type Role,
  type Step,
  type Variable,
  type Worker,
} from '@aic/protocol/routine';
import { showClears, showRead, type ShowRead } from '@aic/plugin-sdk/show';
import { maxPoints, points, selectionFormat } from './selection.ts';
import { robot, drawDiagram } from './diagram.ts';
import type { Place } from './layout.ts';

type Mode = Assignment['mode'];
type Row = { id: string; routine: Routine };
type Snapshot = { base: string; instance: string; body: { routines: Row[] }; withOthers?: { routines: Row[] }; renderToken?: string };
type Caps = { language?: 'ko' | 'en'; routineRoles?: boolean; routineRuns?: boolean; viewState?: boolean; conceptSelection?: boolean; conceptPick?: boolean };
type State = { role: string; state: string; alias?: string };
type Reply = { ok?: boolean; summary?: string; error?: string; states?: State[] };
type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, string | number | boolean | (() => void) | ((e: Event) => void) | undefined>;
const stage = document.getElementById('stage')!;
const banner = document.getElementById('banner')!;
let snapshot: Snapshot | undefined,
  caps: Caps = {},
  rows: Row[] = [],
  selected: Row | undefined;
let picked: string[] = [],
  folded = new Set<string>(),
  variablesOpen = false;
let states: State[] = [],
  ticket = 0,
  hideTimer = 0,
  statusTimer = 0;
let draft = '',
  sending = false,
  lastPick = '',
  show: ShowRead | null = null;
const seen: string[] = [];
const t = (ko: string, en: string) => (caps.language === 'ko' ? ko : en);
const modeName = (m: Mode) =>
  ({ background: t('백그라운드 AI', 'Background AI'), existing: t('기존 대화창', 'Existing chat'), new: t('새 대화창', 'New chat') })[
    m
  ];
const app = (r: Worker) => (r.ai.engine === 'claude' ? 'Claude Code' : 'Codex');
const stepName = (s: Step) => ('title' in s ? s.title : s.do === 'end' ? t('끝내기', 'End') : s.do === 'set' ? s.name : s.to);
const tools = () =>
  ({
    webSearch: { name: t('웹 검색', 'Web search'), icon: 'search' },
    webFetch: { name: t('웹페이지 읽기', 'Read pages'), icon: 'globe' },
    readFolder: { name: t('폴더 읽기', 'Read folder'), icon: 'folder' },
    save: { name: t('파일 저장', 'Save file'), icon: 'record' },
  }) as const;
type Tool = keyof ReturnType<typeof tools>;
const modes: Mode[] = ['background', 'existing', 'new'];
const selectedItem = () => picked.at(-1) ?? '';
const worker = (r: Role | undefined): r is Worker => !!r && r.part !== 'lead';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, v] of Object.entries(props ?? {})) {
    if (typeof v === 'function') node.addEventListener(key, v as EventListener);
    else if (v !== false && v !== undefined) node.setAttribute(key, v === true ? '' : String(v));
  }
  const append = (child: Child) => {
    if (Array.isArray(child)) child.forEach(append);
    else if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : String(child));
  };
  children.forEach(append);
  return node;
}
const css = (name: string) => document.querySelector<HTMLElement>(name);
const div = (cls: string, ...content: Child[]) => el('div', { class: cls }, content);
const text = (s: string, cls = 'hint') => el('p', { class: cls }, s);
const strong = (s: string) => el('strong', null, s);
const iconPaths = {
  play: 'M6 4l13 8-13 8z',
  halt: 'M5 5h14v14H5z',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3',
  pause: 'M8 5v14 M16 5v14',
  minus: 'M5 12h14',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
  flow: 'M3 3h7v6H3z M14 15h7v6h-7z M6 9v9h8 M14 6h7 M18 3l3 3-3 3',
  lead: 'M4 18h16 M8 21h8 M12 18v3 M3 4h18v11H3z M7 10l3-3 4 4 3-3',
  work: 'M8 5V3h8v2 M3 6h18v14H3z M3 11q9 4 18 0 M11 12h2v3h-2z',
  evaluate: 'M5 3h14v18H5z M8 11l3 3 5-6 M9 17h6',
  loop: 'M4 10a8 8 0 0 1 14-3l2 2 M20 4v5h-5 M20 14a8 8 0 0 1-14 3l-2-2 M4 20v-5h5',
  record: 'M5 3h10l4 4v14H5z M14 3v6h5 M9 13h6 M9 17h6',
  background: 'M3 4h18v13H3z M8 21h8 M12 17v4 M7 9l2 2-2 2 M12 13h4',
  existing: 'M3 4h18v13H9l-5 4v-4H3z M7 9h10 M7 13h6',
  new: 'M3 4h18v13H9l-5 4v-4H3z M9 10h6 M12 7v6',
  for: 'M5 7h14l-3-3 M19 7l-3 3 M19 17H5l3 3 M5 17l3-3 M3 14V9 M21 10v5',
  if: 'M12 2l10 10-10 10L2 12z M12 8v4 M12 16h.01',
  set: 'M8 3H5v18h3 M16 3h3v18h-3 M9 10h6 M9 14h6',
  together: 'M12 3v4 M5 13V7h14v6 M2 14h6v6H2z M16 14h6v6h-6z',
  end: 'M5 20V4 M5 5q3-3 8 0t7 0v10q-3 3-7 0t-8 0',
  down: 'M5 9l7 7 7-7',
  up: 'M5 15l7-7 7 7',
  close: 'M5 5l14 14 M5 19L19 5',
  warn: 'M12 3L2 21h20z M12 9v5 M12 17h.01',
  check: 'M4 13l5 5L20 6',
  send: 'M21 3L3 10l8 3 3 8z M11 13L21 3',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M15 15l6 6',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M2 12h20 M12 2q-9 10 0 20 9-10 0-20z',
  folder: 'M3 6h7l2 3h9v11H3z',
  arrow: 'M3 12h18 M15 6l6 6-6 6',
};
type Icon = keyof typeof iconPaths;
function icon(name: Icon) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', iconPaths[name]);
  svg.append(path);
  return svg;
}
const button = (label: string, click: () => void, cls = '', glyph?: Icon, props: Props = {}) =>
  el('button', { type: 'button', class: cls, click, ...props }, glyph ? icon(glyph) : null, label);
const small = (label: string, click: () => void, glyph: Icon, disabled = false) =>
  button('', click, 'square', glyph, { 'aria-label': label, title: label, disabled });
function toast(message: string, error = false) {
  clearTimeout(hideTimer);
  banner.textContent = message;
  banner.hidden = false;
  banner.className = error ? 'error' : '';
  hideTimer = window.setTimeout(
    () => {
      banner.hidden = true;
    },
    error ? 8000 : 3000,
  );
}
let sequence = 0;
const pending = new Map<number, { resolve: (d: unknown) => void; reject: (e: Error) => void }>();
function call<T = Reply>(method: string, params?: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve: (v) => resolve(v as T), reject });
    parent.postMessage({ aic: 1, id, method, params }, '*');
  });
}
const describeError = (e: unknown) => (e instanceof Error ? e.message : String(e));

function remember() {
  if (caps.viewState && selected)
    void call('saveViewState', { value: { record: selected.id, folded: [...folded], variablesOpen } }).catch(() => {});
}
function setRow(row?: Row) {
  clearRun();
  if (row?.id !== selected?.id) draft = '';
  selected = row;
  states = [];
  picked = [];
  folded.clear();
  variablesOpen = false;
}
async function readStates() {
  clearTimeout(statusTimer);
  const id = ++ticket;
  if (!selected || !caps.routineRoles || document.hidden) return;
  try {
    const out = await call('routineRoleStates', { record: selected.id });
    if (id !== ticket || !out.states) return;
    if (JSON.stringify(states) !== JSON.stringify(out.states)) {
      states = out.states;
      // 실제 대화 상태가 변해도 입력 중인 질문과 누르는 중인 책상은 그대로 둔다.
      for (const slot of Array.from(stage.querySelectorAll<HTMLElement>('[data-connection]'))) {
        const role = selected.routine.roles.find((r) => r.key === slot.dataset.connection);
        if (worker(role)) slot.replaceChildren(roleState(role) ?? '');
      }
    }
    if (
      states.some((s) => ['waiting', 'busy', 'offline', 'stuck', 'selected'].includes(s.state)) &&
      selected.routine.roles.some((r) => worker(r) && r.ai.mode !== 'background')
    )
      statusTimer = window.setTimeout(readStates, states.some((s) => s.state === 'waiting') ? 2600 : 12000);
  } catch {
    /* 상태 조회가 실패해도 설계를 보고 질문할 수 있다. */
  }
}
async function connect(role: Worker) {
  if (!caps.routineRoles || !selected || role.ai.mode === 'background') return;
  try {
    const out = await call('openRoutineRole', { record: selected.id, role: role.key });
    if (!out.ok) throw Error(out.summary || t('대화창 목록을 열 수 없습니다.', 'Could not list chats.'));
    await readStates();
  } catch (e) {
    toast(describeError(e), true);
  }
}
let refreshing = false,
  queued = false;
async function refresh() {
  if (refreshing) {
    queued = true;
    return;
  }
  refreshing = true;
  try {
    do {
      queued = false;
      const first = !snapshot;
      const lastCaps = caps;
      const [next, settings] = await Promise.all([call<Snapshot>('readConcept'), call<Caps>('capabilities')]);
      caps = settings;
      document.documentElement.lang = caps.language ?? 'en';
      const view =
        first && caps.viewState
          ? (await call<{ value?: { record?: string; folded?: string[]; variablesOpen?: boolean } }>('readViewState').catch(() => null))
              ?.value
          : undefined;
      const previous = selected;
      snapshot = next;
      rows = (next.withOthers ?? next.body)?.routines ?? [];
      const row = rows.find((r) => r.id === (previous?.id ?? view?.record)) ?? rows[0];
      if (first || !row || row.id !== previous?.id) {
        setRow(row);
        if (row && row.id === view?.record) {
          if (Array.isArray(view.folded)) folded = new Set(view.folded);
          variablesOpen = view.variablesOpen === true;
        }
      } else {
        selected = row;
        if (JSON.stringify(row.routine) !== JSON.stringify(previous.routine)) {
          clearRun();
          states = [];
          const available = points(row.routine);
          picked = picked.filter((k) => available.has(k));
        }
      }
      if (
        first ||
        previous?.id !== row?.id ||
        JSON.stringify(row?.routine) !== JSON.stringify(previous?.routine) ||
        caps.language !== lastCaps.language ||
        caps.conceptSelection !== lastCaps.conceptSelection ||
        caps.routineRuns !== lastCaps.routineRuns ||
        caps.routineRoles !== lastCaps.routineRoles
      )
        render();
      if (next.renderToken) parent.postMessage({ aic: 1, event: 'rendered', token: next.renderToken }, '*');
      syncPick();
      void readStates();
      void pollRun();
    } while (queued);
  } catch (e) {
    toast(describeError(e), true);
  } finally {
    refreshing = false;
  }
}
// 선택만 해도 대화창에서 "이것"을 물을 수 있다. 보내기 전에는 AI를 깨우지 않는다.
// 사용자가 질문을 직접 보낼 때만 고른 책상의 요약을 붙인다. 전체 결과나 변수, 대화 정보는 붙이지 않는다.
function selectedBrief() {
  if (pinned || !progress || picked.length !== 1 || !picked[0].startsWith('step:')) return;
  const key = picked[0].slice(5);
  const mark = previous?.run === progress.id && previous.step === key ? previous.mark : progress.marks[key];
  const summary = problem(mark) ?? mark?.summary;
  if (!mark || !summary) return;
  return { key, state: mark.state, summary };
}
function packet(sendBrief = false) {
  const base = snapshot!.base;
  const brief = sendBrief ? selectedBrief() : undefined;
  return {
    base,
    records: selected ? [selected.id] : [],
    payload: { format: selectionFormat, rev: base, record: selected?.id ?? null, items: [...picked], ...(brief ? { brief } : {}) },
  };
}
function syncPick() {
  if (!caps.conceptPick || !snapshot || sending) return;
  const data = picked.length && !pinned ? packet() : null;
  const key = data ? JSON.stringify(data) : '';
  if (lastPick === key) return;
  lastPick = key;
  void call('setPick', data).catch(() => {
    if (lastPick === key) lastPick = '';
  });
}
function choose(key: string, e: MouseEvent) {
  if (sending) return;
  previous = undefined;
  banner.hidden = true;
  const [kind, k] = key.split(':');
  const multi = e.ctrlKey || e.metaKey || e.shiftKey;
  const has = picked.includes(key);
  let next = multi ? picked.filter((x) => x !== key) : [];
  if (kind === 'mode') next = next.filter((x) => !x.startsWith('mode:' + k + ':'));
  if (!has || (!multi && picked.length > 1)) next.push(key);
  else if (kind === 'mode' && !multi) next.push('role:' + k);
  if (next.length > maxPoints) {
    toast(t('한 번에 100개까지 고를 수 있습니다.', 'Select up to 100 items.'), true);
    return;
  }
  picked = next;
  render(true);
  syncPick();
}
function clear() {
  previous = undefined;
  picked = [];
  render();
  syncPick();
}
function item(key: string, cls: string, body: Child, props: Props = {}) {
  return el(
    'button',
    {
      type: 'button',
      class: cls,
      'data-key': key,
      'aria-pressed': String(picked.includes(key)),
      click: (e: Event) => choose(key, e as MouseEvent),
      ...props,
    },
    body,
  );
}
const preference = () => picked.some((k) => k.startsWith('mode:'));
const advice = () => t('이 방식이 적합할까요? 다른 방법도 알려 주세요.', 'Is this mode suitable? Suggest alternatives.');
function label(d: Routine, key: string) {
  const [kind, k, part] = key.split(':');
  const role = d.roles.find((r) => r.key === k);
  const step = flatten(d.steps).find((s) => s.key === k);
  if (kind === 'mode') return role?.name + ' / ' + modeName(part as Mode);
  if (kind === 'tool') return role?.name + ' / ' + tools()[part as Tool].name;
  if (kind === 'role') return role!.name;
  if (kind === 'step' && step) return stepName(step);
  if (kind === 'condition' && step?.do === 'loop') return step.conditions.find((c) => c.key === part)!.text;
  if (kind === 'var') return k;
  if (kind === 'rules') return t('공통 지시', 'Shared instructions');
  return d.title;
}
async function send() {
  if (!snapshot || !caps.conceptSelection || sending) return;
  const words = draft.trim() || (preference() ? advice() : '');
  if (!words) {
    css('#ask')?.focus();
    return;
  }
  const data = packet(true);
  sending = true;
  const submit = css('#send') as HTMLButtonElement;
  submit.disabled = true;
  try {
    const response = await call('shareSelection', { ...data, role: 'change', said: words });
    if (!response.ok) throw Error(response.summary || response.error || t('AI에게 보내지 못했습니다.', 'Could not send to the AI.'));
    lastPick = '';
    if (draft.trim() === words || !draft.trim()) draft = '';
    picked = [];
    toast(t('AI에게 보냈습니다.', 'Sent to the AI.'));
  } catch (e) {
    toast(describeError(e), true);
  } finally {
    sending = false;
    render();
    syncPick();
  }
}
function describeQuestion(input: HTMLInputElement, submit: HTMLButtonElement) {
  const brief = selectedBrief();
  const action = brief ? t('요약과 함께 보내기', 'Send with summary') :
    preference() && !draft.trim() ? t('AI에게 검토 요청', 'Ask for advice') : t('AI에게 보내기', 'Send to AI');
  submit.lastChild!.textContent = action;
  submit.title = brief ? action + '\n' + brief.summary : action;
  submit.setAttribute('aria-label', action);
  if (brief) submit.dataset.brief = t('요약 포함', 'Summary');
  else delete submit.dataset.brief;
  input.placeholder = !selected
    ? t('AI에게 맡길 일을 설명하세요.', 'Describe the routine you want.')
    : preference()
      ? advice()
      : brief
        ? t('요약과 함께 질문하기', 'Ask with summary')
        : picked.length
          ? t('선택한 부분을 AI에게 물어보세요.', 'Ask a question or request a change.')
          : t('AI에게 질문하거나 변경을 요청하세요.', 'Ask about the design or request a change.');
}
function askBar() {
  if (pinned) return div('read-only', pastId ? t('이때 사용한 설계와 결과입니다. 현재 설계로 돌아가면 AI에게 질문할 수 있습니다.', 'This was the design used for that run. Return to the latest design to ask your AI.')
    : t('설계가 바뀌어 승인한 절차로 계속합니다. 다음 실행 전에 새 설계를 확인하세요.', 'The design changed. This run uses the approved version. Review the new design before starting again.'));
  if (!caps.conceptSelection) return div('read-only', t('이 화면에서는 설계만 볼 수 있습니다.', 'Read-only view'));
  const choice = preference();
  const input = el('input', {
    id: 'ask',
    type: 'text',
    'aria-label': t('AI에게 질문이나 지시', 'Ask or instruct the AI'),
    autocomplete: 'off',
    input: () => {
      draft = input.value;
      submit.disabled = sending || (!draft.trim() && !choice);
      if (choice) describeQuestion(input, submit);
    },
    keydown: (e: Event) => {
      const key = e as KeyboardEvent;
      if (key.key === 'Enter' && !key.isComposing && key.keyCode !== 229) {
        key.preventDefault();
        void send();
      }
    },
  });
  input.value = draft;
  const submit = button('', () => void send(), 'primary', 'send', {
    id: 'send',
    disabled: sending || (!draft.trim() && !choice),
  });
  describeQuestion(input, submit);
  const targets = picked.map((k) => label(selected!.routine, k));
  return div(
    'ask',
    picked.length > 0 &&
      el(
        'button',
        { type: 'button', class: 'picked', title: targets.join(', '), 'aria-label': t('선택 해제', 'Clear selection'), click: clear },
        el('span', null, targets[0]),
        targets.length > 1 ? ' +' + (targets.length - 1) : null,
        icon('close'),
      ),
    input,
    submit,
  );
}
type RunSeat = { role: string; ai: Assignment; alias?: string; access: Tool[]; steps: string[]; revoked: boolean };
type RunReply = Reply & { stamp: string; view?: RoutineProgress | null; history?: RunSummary[]; assignments?: RunSeat[]; pinned?: Routine };
let progress: RoutineProgress | undefined;
let pinned: Routine | undefined;
let seats: RunSeat[] = [], past: RunSummary[] = [];
let pastId = '', stamp = '', runTimer = 0, query = 0;
let previous: { run: string; step: string; lap: number; mark?: StepProgress } | undefined;
const live = () => !!progress && (running(progress.state) || resumable(progress.state)) && !pastId;
const runPlan = () => pinned ?? selected?.routine;
const stateLabel = (s: StepState | 'nothing' | 'pending') => ({
  running: t('진행 중', 'Working'), waiting: t('대기 중', 'Waiting'), done: t('완료', 'Done'),
  paused: t('일시 중지', 'Paused'), failed: t('실행 실패', 'Failed'), skipped: t('건너뜀', 'Skipped'),
  stopped: t('멈춤', 'Stopped'), limit: t('횟수 도달', 'Limit reached'), ended: t('반복 종료', 'Ended'),
  nothing: t('할 일 없음', 'No work'), stuck: t('확인 필요', 'Blocked'), pending: t('시작 전', 'Pending'),
})[s];
const issueText = (issue?: string) => ({
  permission: t('권한이 없어 이 단계에서 멈췄습니다.', 'Stopped because access was denied.'),
  login: t('AI 앱에 다시 로그인하세요.', 'Sign in to the AI app again.'),
  limit: t('AI 사용량 한도에 도달했습니다.', 'AI usage limit reached.'),
  account: t('계정이나 요금 방식이 바뀌었습니다.', 'The account or billing method changed.'),
  missing: t('AI 프로그램을 찾을 수 없습니다.', 'AI program unavailable.'),
  review: t('계정과 모델, 허락한 폴더를 확인하세요.', 'Check the account, model and approved folder.'),
  no_result: t('두 번 시도했지만 결과를 받지 못했습니다.', 'No result after two attempts.'),
  revoked: t('사용자가 허락을 취소했습니다.', 'Permission revoked.'),
  removed: t('루틴이나 화면이 삭제되어 실행을 멈췄습니다.', 'The routine or screen was removed, so the run stopped.'),
  busy: t('대화창에서 다른 일을 마치기를 기다립니다.', 'Waiting for this chat to finish other work.'),
  offline: t('연결한 대화창이 다시 열리기를 기다립니다.', 'Waiting for the assigned chat to reconnect.'),
  uncertain: t('이전 요청을 처리했는지 대화창에서 확인하세요.', 'Check the chat before repeating the previous request.'),
  interrupted: t('AI가 권한을 확인하고 종료했는지 알 수 없습니다. 결과를 확인하고 다시 시도하세요.', 'Could not confirm permissions before the AI stopped. Check the result before retrying.'),
  file: t('저장한 파일을 확인한 뒤 다시 시도하세요.', 'Check the saved files before retrying.'),
  variable: t('변수의 값이나 반복 횟수를 확인하세요.', 'Check variable values and repeat counts.'),
  storage: t('실행 기록을 저장할 수 없습니다.', 'Cannot save execution progress.'),
} as Record<string, string>)[issue ?? ''];
function permissionProblem(m?: StepProgress) {
  if (m?.issue === 'permission') {
    if (m.result === 'WebFetch') return t('웹페이지 읽기가 거절됐습니다.', 'Reading the web page was denied.');
    if (m.result === 'WebSearch' || m.result === 'web_search') return t('웹 검색이 거절됐습니다.', 'Web search was denied.');
    if (m.result === 'save_file') return t('파일 저장이 거절됐습니다.', 'Saving the file was denied.');
    if (m.result && ['read_file','list_files','search_files'].includes(m.result))
      return t('폴더 읽기가 거절됐습니다.', 'Reading the folder was denied.');
  }
}
function problem(m?: StepProgress) {
  return permissionProblem(m) ?? issueText(m?.issue);
}
const elapsed = (from: number, until?: number) => {
  const seconds = Math.max(0, Math.floor(((until ?? Date.now()) - from) / 1000));
  return (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
    [Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
};
function time(from: number, until?: number) {
  return el('time', until === undefined ? { 'data-clock': from } : null, elapsed(from, until));
}
function clearRun() {
  ++query;
  clearTimeout(runTimer);
  progress = pinned = undefined;
  previous = undefined;
  seats = [];
  past = [];
  pastId = stamp = '';
}
async function pollRun() {
  clearTimeout(runTimer);
  const id = ++query;
  if (!selected || !caps.routineRuns || document.hidden || pastId) return;
  try {
    const out = await call<RunReply>('routineRunState', { record: selected.id, since: stamp });
    if (id !== query) return;
    if (!out.ok) throw Error(out.summary);
    if (out.stamp !== stamp && 'view' in out) {
      const wasPinned = pinned;
      const before = progress;
      stamp = out.stamp;
      progress = out.view ?? undefined;
      seats = out.assignments ?? [];
      past = out.history ?? [];
      pinned = out.pinned;
      if (Boolean(wasPinned) !== Boolean(pinned)) {
        picked = [];
        syncPick();
      }
      if (before || progress || past.length) render(false, !wasPinned && !pinned);
    }
  } catch {
    if (id === query && live()) toast(t('실행 상태를 다시 확인하고 있습니다.', 'Reconnecting to this run.'));
  } finally {
    if (id === query && !pastId)
      runTimer = window.setTimeout(pollRun, live() ? 5000 : 20000);
  }
}
async function chooseHistory(value: string) {
  if (!selected || live()) return;
  const id = ++query;
  clearTimeout(runTimer);
  if (!value) {
    pastId = stamp = '';
    previous = undefined;
    await pollRun();
    return;
  }
  try {
    const out = await call<RunReply>('routineRunState', { record: selected.id, past: value });
    if (id !== query) return;
    if (!out.view) throw Error(out.summary);
    picked = [];
    previous = undefined;
    progress = out.view;
    pinned = out.pinned;
    pastId = value;
    render();
    syncPick();
  } catch {
    toast(t('지난 실행을 불러오지 못했습니다.', 'Could not load this run.'), true);
    if (!pastId) void pollRun();
  }
}
async function control(action: 'start' | 'stop' | 'retry' | 'change' | 'revoke' | 'limit', role?: string) {
  if (!selected || !caps.routineRuns || pastId) return;
  const record = selected.id;
  try {
    const out = await call('openRoutineRun', { record, action, role, run: live() ? progress?.id : undefined });
    if (!out.ok) throw Error(out.summary);
  } catch (error) { toast(describeError(error), true); }
  finally {
    if (selected?.id === record) { void pollRun(); void readStates(); }
  }
}
const runStep = (key: string) => progress?.marks[key];
function currentStep(d: Routine) {
  const v = progress;
  if (!v) return;
  const steps = flatten(d.steps);
  return steps.find(s => s.key === v.where) ??
    steps.find(s => v.marks[s.key]?.state === 'running' && v.marks[s.key].ai && !v.marks[s.key].decided) ??
    steps.find(s => v.marks[s.key]?.state === 'waiting');
}
function followStep(d: Routine, s: Step) {
  previous = undefined;
  for (const group of flatten(d.steps)) {
    const children = 'inside' in group ? group.inside : group.do === 'if' ? [...group.then, ...group.else ?? []] : [];
    if (flatten(children).some(child => child.key === s.key)) folded.delete(group.key);
  }
  picked = ['step:' + s.key];
  render(true);
  syncPick();
  const dest = css('[data-desk="' + CSS.escape(s.key) + '"]') ?? css('[data-key="step:' + CSS.escape(s.key) + '"]');
  dest?.scrollIntoView({ block: 'center' });
}
function runLine(d: Routine) {
  const v = progress;
  if (!v) return null;
  const steps = flatten(d.steps), current = currentStep(d);
  const repeat = steps.find(s => {
    const m = v.marks[s.key];
    return m?.lap && ['running', 'paused', 'waiting', 'limit'].includes(m.state);
  });
  const lap = repeat && v.marks[repeat.key];
  const others = steps.filter(s => s !== current && v.marks[s.key]?.state === 'running' && v.marks[s.key].ai && !v.marks[s.key].decided).length;
  const detail = [lap && [lap.item, lap.lap + ' / ' + lap.max].filter(Boolean).join('  '),
    current && stepName(current) + (others ? t(' 외 ' + others + '개', ' and ' + others + ' more') : ''),
    (current && problem(v.marks[current.key])) ?? issueText(v.issue) ?? v.reason].filter(Boolean).join('   ');
  return div('run-line state-' + v.state,
    el('strong', { role: 'status' }, pastId ? t('지난 실행', 'Past run') : stateLabel(v.state)),
    current ? button(detail, () => followStep(d, current), 'now', undefined, { title: detail }) : el('span', { class: 'now', title: detail }, detail),
    time(v.started, v.finished ?? (resumable(v.state) && v.where ? v.marks[v.where]?.finished : undefined)),
  );
}
function runButtons() {
  if (!caps.routineRuns) return null;
  const action = (key: 'start' | 'stop' | 'retry' | 'limit', title: string, glyph: Icon) =>
    button(title, () => void control(key), 'run-action ' + key, glyph, { 'data-run': key, title, 'aria-label': title });
  if (pastId) return button(t('현재로', 'Latest'), () => void chooseHistory(''), 'run-action', 'arrow');
  if (!live()) return action('start', t('지금 시작', 'Start'), 'play');
  return div('run-actions',
    progress?.state === 'paused' && action('retry', t('다시 시도', 'Retry'), 'play'),
    progress?.state === 'limit' && action('limit', t('계속하기', 'Continue'), 'play'),
    action('stop', t('멈추기', 'Stop'), 'halt'));
}
function runHistory() {
  if (!past.length || live()) return null;
  return el('select', { class: 'ref runs', 'aria-label': t('지난 실행', 'Past runs'),
    change: (e: Event) => void chooseHistory((e.target as HTMLSelectElement).value) },
    el('option', { value: '', selected: !pastId }, t('지난 실행 보기', 'View past runs')),
    past.map(row => el('option', { value: row.id, selected: pastId === row.id, disabled: row.state === 'nothing' },
      new Date(row.started).toLocaleString(caps.language), '   ', stateLabel(row.state), row.count ? ' × ' + row.count : '', row.state === 'nothing' && row.reason ? '   ' + row.reason : '')));
}
window.setInterval(() => {
  if (!document.hidden && progress) for (const clock of Array.from(document.querySelectorAll<HTMLElement>('[data-clock]')))
    clock.textContent = elapsed(Number(clock.dataset.clock));
}, 1000);
function progressIcon(s: StepState | 'pending', m?: StepProgress) {
  const glyph: Icon | null = s === 'done' ? 'check' : s === 'running' ? 'play' : s === 'waiting' ? 'clock' :
    s === 'skipped' ? 'minus' : s === 'pending' ? null : m?.issue === 'permission' ? 'lock' :
      s === 'paused' || s === 'stopped' ? 'pause' : 'warn';
  return el('span', { class: 'sign', title: stateLabel(s), 'aria-label': stateLabel(s) }, glyph && icon(glyph));
}
function deskDetails(s: Step, m: StepProgress | undefined, role: Worker) {
  const job = s.do === 'task' ? s.does : s.do === 'if' ? condition(s) : s.do === 'loop' ? s.conditions.map(c => c.text).join(', ') : role.about;
  const summary = problem(m) ?? m?.summary ?? job;
  return el('span', { class: 'desk-note', title: summary }, el('span', null, summary));
}
function taskResult(m: StepProgress) {
  const result = problem(m);
  return div('task-result state-' + m.state,
    div('outcome', progressIcon(m.state, m), strong(stateLabel(m.state)), time(m.at, m.finished),
      m.lap !== undefined && strong(m.lap + ' / ' + m.max)),
    result && text(result, 'attention'),
    !result && m.summary && m.summary !== m.result && fact(t('작업 요약', 'Summary'), m.summary),
    m.result && !permissionProblem(m) && text(m.result, 'full-output'),
    m.branch !== undefined && fact(t('판단', 'Decision'), m.branch ? t('예', 'Yes') : t('아니요', 'No')),
    m.checks?.map(v => fact(v.met ? t('충족', 'Met') : t('미충족', 'Unmet'), v.reason)),
    m.files?.map(file => fact(t('저장한 파일', 'Saved'), file)),
    !!m.left && text(t('최대 횟수 때문에 남긴 항목 ', 'Items left at the limit ') + m.left, 'attention'),
  );
}
function stepResults(step: string, current?: StepProgress) {
  const run = progress?.id;
  const laps = progress?.earlier?.flatMap((row, index) => row.steps.includes(step) ? [{ ...row, index }] : []);
  if (!laps?.length || !run) return current && taskResult(current);
  const old = previous?.run === run && previous.step === step ? previous : undefined;
  async function readLap(index: string) {
    if (!index) {
      previous = undefined;
      render(false, true);
      return;
    }
    if (!selected || !run) return;
    const req = previous = { run, step, lap: Number(index) };
    try {
      const out = await call<Reply & { mark?: StepProgress }>('routineRunState',
        { record: selected.id, past: run, step, lap: req.lap });
      if (req !== previous || run !== progress?.id) return;
      if (!out.ok || !out.mark) throw Error();
      previous.mark = out.mark;
    } catch {
      if (req !== previous) return;
      previous = undefined;
      toast(t('이전 바퀴의 결과를 읽을 수 없습니다.', 'Could not read this earlier result.'), true);
    }
    render(false, true);
  }
  const mark = old?.mark ?? current;
  return [
    el('select', { class: 'ref lap-results', 'aria-label': t('바퀴별 결과', 'Results by lap'),
      change: (event: Event) => void readLap((event.target as HTMLSelectElement).value) },
      el('option', { value: '', selected: !old }, t('이번 바퀴와 이전 결과 ' + laps.length + '개', 'Current lap and ' + laps.length + ' earlier results')),
      laps.reverse().map(l => el('option', { value: String(l.index), selected: old?.lap === l.index },
        t(l.lap + '번째', 'Lap ' + l.lap), l.item ? '  ' + l.item : ''))),
    mark && taskResult(mark),
  ];
}
function runActions(r: Worker) {
  const row = seats.find(item => item.role === r.key);
  if (!row || !live()) return null;
  const names = tools();
  return div('run-role',
    fact(t('허락한 도구', 'Allowed tools'), row.revoked ? t('허락 취소됨', 'Revoked') :
      row.access.length ? row.access.map(key => names[key].name).join(', ') : t('추가 권한 없음', 'No extra permissions')),
    progress?.state === 'paused' && button(t('담당 변경', 'Reassign'), () => void control('change', r.key), 'connect', 'work', { 'data-run': 'change' }),
    !row.revoked && progress?.state !== 'limit' && button(t('허락 취소', 'Revoke'), () => void control('revoke', r.key), 'revoke', undefined, { 'data-run': 'revoke' }),
  );
}

function roleState(r: Worker) {
  const info = states.find((s) => s.role === r.key);
  const status = info?.state ?? '';
  if (r.ai.mode === 'background') return status === 'review' ? t('사용 가능 여부 확인 필요', 'Check availability') : null;
  const name = (
    {
      selected: t('연결됨', 'Connected'),
      busy: t('다른 일을 하는 중', 'Busy'),
      waiting: t('연결 대기', 'Waiting for chat'),
      offline: t('대화창 닫힘', 'Chat closed'),
      stuck: t('연결 확인 필요', 'Check chat'),
      unchecked: t('연결됨', 'Connected'),
      unassigned: t('연결 전', 'Not connected'),
      review: t('연결 확인 필요', 'Check chat'),
    } as Record<string, string>
  )[status];
  if (!name) return null;
  return el('span', { class: 'connection ' + status }, info?.alias && el('bdi', null, info.alias), info?.alias ? '  ' : '', name);
}
function toolItems(r: Worker) {
  const names = tools();
  const keys = (Object.keys(names) as Tool[]).filter((key) => r.permissions?.[key]);
  return keys.length
    ? div(
        'tools',
        keys.map((key) =>
          item('tool:' + r.key + ':' + key, 'tool', [icon(names[key].icon), names[key].name], { title: r.permissions![key]!.reason }),
        ),
      )
    : null;
}
function warning(r: Worker) {
  const limit =
    r.part === 'record'
      ? t('AIC는 기록 단계에 웹이나 폴더 읽기 도구를 주지 않습니다.', 'AIC excludes web access and folder reading for recorders.')
      : r.ai.engine === 'codex'
        ? t('Codex는 웹 검색과 웹페이지 읽기를 함께 허락합니다.', 'Codex groups web search and page access.')
        : t('Claude Code는 웹 검색과 웹페이지 읽기를 따로 허락합니다.', 'Claude Code treats web search and page access separately.');
  return div(
    'warning',
    icon('warn'),
    el(
      'span',
      null,
      strong(t('권한 문제로 이 단계에서 멈출 수 있습니다.', 'Permissions may stop this step.')),
      ' ',
      limit,
      ' ',
      t(
        '앱에서 추가 확인이 필요하면 대화창을 쓰는 방법을 AI에게 물어보세요.',
        'Ask about using a chat if the app requires confirmation.',
      ),
    ),
  );
}
function roleControls(r: Worker) {
  const mode = r.ai.mode;
  const proposed = picked.find((k) => k.startsWith('mode:' + r.key + ':'))?.split(':')[2];
  return div(
    'choices',
    div('caption', t('AI와 검토할 방식', 'Discuss an option with the AI')),
    div(
      'modes',
      modes.map((m) =>
        item('mode:' + r.key + ':' + m, 'mode', [icon(m), modeName(m), m === mode && el('small', null, t('현재', 'Current'))], {
          'data-mode': m,
        }),
      ),
    ),
    (proposed ?? mode) === 'background'
      ? warning(r)
      : text(
          (proposed ?? mode) === 'existing'
            ? t(
                '이전 대화가 답에 영향을 줄 수 있습니다. 권한은 해당 앱의 설정을 따릅니다.',
                'Earlier messages may affect answers. App permissions apply.',
              )
            : t(
                '새 대화창은 처음에 한 번 열고 다음 단계에도 같은 대화를 씁니다.',
                'A new chat opens once and is reused for later steps.',
              ),
        ),
    proposed
      ? text(t('선택한 방식은 AI에게 의견으로 전달됩니다.', 'This preference is sent to the AI for consideration.'), 'proposal')
      : caps.routineRoles &&
          mode !== 'background' &&
          button(
            mode === 'existing' ? t('기존 대화창 연결', 'Connect existing chat') : t('새 대화창 연결', 'Connect new chat'),
            () => void connect(r),
            'connect',
            mode,
            { 'data-assign': r.key },
          ),
  );
}
function value(v: unknown): string {
  if (v === undefined) return t('아직 값이 없습니다.', 'No initial value.');
  if (typeof v === 'boolean') return v ? t('예', 'Yes') : t('아니요', 'No');
  if (Array.isArray(v)) return v.length ? v.join(', ') : t('빈 목록', 'Empty list');
  if (v && typeof v === 'object') {
    if ('var' in v) return String(v.var);
    if ('add' in v) return t(String(v.add) + ' 더하기', 'Add ' + String(v.add));
    if ('push' in v) return t(String(v.push) + ' 추가', 'Append ' + String(v.push));
  }
  return String(v);
}
function condition(s: Extract<Step, { do: 'if' }>) {
  if (!Array.isArray(s.when)) return s.when.ask;
  return s.when
    .map(
      (c) =>
        c.var +
        ' ' +
        (c.is === 'empty'
          ? t('값이 없음', 'is empty')
          : c.is === 'filled'
            ? t('값이 있음', 'has a value')
            : c.is === 'has'
              ? t(value(c.to) + ' 포함', 'includes ' + value(c.to))
              : c.is + ' ' + value(c.to)),
    )
    .join(s.join === 'any' ? t(' 또는 ', ' or ') : t(' 그리고 ', ' and '));
}
function loopText(s: Extract<Step, { do: 'for' | 'loop' }>) {
  if (s.do === 'loop') return s.conditions.map((c) => c.text).join(', ');
  if ('each' in s) return t(s.each + ' 목록에서 ' + s.as + ' 하나씩', 'For each ' + s.as + ' in ' + s.each);
  return t(s.count + '회 반복', 'Repeat ' + s.count + ' times');
}
const limit = (n: number) => t('최대 ' + n + '회', 'Up to ' + n + ' laps');
function fact(name: string, body: Child) {
  return div('fact', el('span', null, name), el('div', null, body));
}
function roleName(r: Role) {
  return {
    work: t('작업', 'Work'),
    lead: t('설계', 'Design'),
    evaluate: t('평가', 'Review'),
    record: t('기록', 'Record'),
    loop: t('반복 판단', 'Loop judge'),
  }[r.part];
}
function inspector(d: Routine): HTMLElement | null {
  if (!picked.length) return null;
  const [kind, key, part] = selectedItem().split(':');
  const all = flatten(d.steps);
  const s = kind === 'step' || kind === 'condition' ? all.find((s) => s.key === key) : undefined;
  let r = d.roles.find((r) => r.key === (s ? assigned(s) : ['role', 'tool', 'mode'].includes(kind) ? key : null));
  const mark = s && runStep(s.key);
  const seat = !pastId && progress ? seats.find(a => a.role === r?.key) : null;
  if (worker(r) && (mark?.ai || seat)) r = { ...r, ai: mark?.ai ?? seat!.ai };
  const name = (key: string) => all.find((s) => s.key === key);
  const names = (keys: string[]) => keys.map((key) => (name(key) ? stepName(name(key)!) : key)).join(', ');
  const info: Child[] = [];
  const title = kind === 'mode' ? r!.name : kind === 'condition' && s ? stepName(s) : label(d, selectedItem());
  if (kind === 'plan') info.push(text(d.goal), d.rules && fact(t('공통 지시', 'Instructions'), d.rules));
  if (kind === 'rules') info.push(text(d.rules!));
  if (kind === 'var') {
    const v = d.vars.find((v) => v.name === key)!;
    if (progress) {
      info.push(fact(t('현재 값', 'Current value'), value(progress.values[key])));
      const source = name(progress.written[key]);
      if (source) info.push(fact(t('마지막 변경', 'Last changed by'), stepName(source)));
    }
    info.push(fact(t('처음 값', 'Initial value'), value(v.first)));
    if (v.keep) info.push(text(t('작업을 마치면 이 값을 다음 실행의 시작 값으로 씁니다.', 'The final value starts the next run.')));
    const uses = all.filter(
      (a) =>
        (a.do === 'task' && (a.uses.includes(key) || a.sets?.includes(key))) ||
        (a.do === 'set' && (a.name === key || (typeof a.to === 'object' && 'var' in a.to && a.to.var === key))) ||
        (a.do === 'for' && (a.as === key || ('each' in a ? a.each : a.count) === key)) ||
        (a.do === 'if' &&
          (Array.isArray(a.when)
            ? a.when.some((c) => c.var === key || (typeof c.to === 'object' && 'var' in c.to && c.to.var === key))
            : a.when.uses.includes(key))),
    );
    if (uses.length) info.push(fact(t('관련 단계', 'Steps'), uses.map(stepName).join(', ')));
  }
  if (kind === 'tool' && worker(r)) {
    const request = r.permissions![part as Tool]!;
    info.push(
      text(request.reason),
      'folder' in request && request.folder && fact(t('제안한 폴더', 'Suggested folder'), request.folder),
      'how' in request &&
        fact(t('기록 방식', 'Writing'), request.how === 'append' ? t('이어 쓰기', 'Append') : t('새 파일', 'New file')),
      text(t('AI가 제안한 도구입니다. 선택해도 권한이 부여되지 않습니다.', 'This is an AI proposal. Selecting it grants no access.')),
    );
  } else if (s) {
    switch (s.do) {
      case 'task':
        info.push(
          text(s.does),
          s.uses.length > 0 && fact(t('받는 내용', 'Inputs'), names(s.uses)),
          fact(t('결과', 'Output'), s.gives),
          !!s.sets?.length && fact(t('바꾸는 값', 'Updates'), s.sets.join(', ')),
        );
        break;
      case 'if':
        info.push(
          fact(t('조건', 'Condition'), condition(s)),
          !Array.isArray(s.when) && s.when.uses.length > 0 && fact(t('받는 내용', 'Inputs'), names(s.when.uses)),
        );
        break;
      case 'loop':
        info.push(
          fact(
            t('끝낼 조건', 'Finish when'),
            s.conditions.map((c) => item('condition:' + s.key + ':' + c.key, 'condition', c.text)),
          ),
          fact(
            limit(s.laps),
            s.after === 'stop'
              ? t('횟수를 채우면 멈춥니다.', 'Stop at the limit.')
              : t('횟수를 채우면 다음 단계로 넘어갑니다.', 'Continue at the limit.'),
          ),
        );
        break;
      case 'for':
        info.push(fact(limit(s.laps), loopText(s)));
        if ('each' in s) {
          const source = d.vars.find((v) => v.name === s.each);
          if (source) info.push(fact(t('처음 목록', 'Initial list'), value(source.first)));
        }
        break;
      case 'set':
        info.push(fact(s.name, value(s.to)));
        break;
      case 'end':
        info.push(text(s.why));
        break;
      case 'together':
        info.push(fact(t('함께 진행', 'In parallel'), s.inside.map(stepName).join(', ')));
        break;
    }
  } else if (r) {
    info.push(text(r.about));
    const jobs = all.filter((s) => assigned(s) === r.key).map(stepName);
    if (jobs.length && (jobs.length > 1 || jobs[0] !== r.name)) info.push(fact(t('맡은 단계', 'Steps'), jobs.join(', ')));
    if (r.part === 'lead') info.push(text(t('진행 AI는 설계만 맡습니다.', 'This AI only designs the routine.')));
    if (worker(r) && r.ai.mode === 'background' && (r.ai.model || r.ai.effort))
      info.push(fact(t('모델', 'Model'), [r.ai.model, r.ai.effort].filter(Boolean).join(' ')));
  }
  if (worker(r)) {
    info.unshift(
      div(
        'assignment',
        icon(r.ai.mode),
        strong(app(r)),
        el('span', null, modeName(r.ai.mode)),
        progress ? seat?.alias && el('bdi', null, seat.alias) : el('span', { 'data-connection': r.key }, roleState(r)),
      ),
    );
    info.push(toolItems(r));
  }
  if (s && progress) info.unshift(stepResults(s.key, mark));
  const withModes = kind !== 'tool' && kind !== 'condition';
  return el(
    'aside',
    { id: 'inspector', 'aria-label': t('선택한 내용', 'Selected item') },
    div('detail', el('h2', null, title), info),
    withModes && worker(r) && (live() ? runActions(r) : pastId ? null : roleControls(r)),
    small(t('닫기', 'Close'), clear, 'close'),
  );
}
function desk(s: Step, r: Worker, number?: number) {
  const judge = number === undefined;
  const raw = runStep(s.key);
  // 반복과 질문의 책상은 판단을 맡는 AI가 실제로 호출된 뒤에만 진행을 나타낸다.
  const m = judge && raw?.decided && raw.branch !== undefined ? { ...raw, state: 'done' as const, finished: raw.decided }
    : judge && !raw?.ai && raw?.state !== 'skipped' ? undefined : raw;
  const state = m?.state ?? 'pending';
  const seat = !pastId && progress ? seats.find(row => row.role === r.key) : null;
  const actual = m?.ai ?? seat?.ai;
  if (actual) r = { ...r, ai: actual };
  const title = judge ? r.name : stepName(s);
  const name = [r.name, app(r), modeName(r.ai.mode), seat?.alias].filter(Boolean).join(', ');
  const active = picked.some((k) => k.startsWith('mode:' + r.key + ':') || k.startsWith('tool:' + r.key + ':'));
  const job = el('span', { class: 'job' }, title);
  const mode = el('span', { class: 'method', title: modeName(r.ai.mode) },
    progress ? progressIcon(state, m) : icon(r.ai.mode));
  const note = deskDetails(s, m, r);
  const agent = item(
    'role:' + r.key,
    'agent',
    [
      robot(r.ai.engine, number),
      judge && [job, mode, note],
      el('span', { class: 'byline' }, el('span', { class: 'by-app' }, app(r), seat?.alias && [' ', el('bdi', null, seat.alias)]),
        progress ? el('span', { class: 'desk-state' },
          state === 'running' || state === 'waiting' ? [state === 'running' ? t('진행 ', 'Active ') : t('대기 ', 'Wait '), time(m!.at)]
            : m?.issue === 'permission' && state === 'paused' ? t('권한 필요', 'Access') : stateLabel(state)) :
          el('span', { 'data-connection': r.key }, roleState(r))),
    ],
    { title: name + '\n' + r.about, 'aria-label': name },
  );
  return el(
    'article',
    {
      class: 'desk ' + r.part + (judge ? ' judge' : '') + (active ? ' considering' : '') + (progress ? ' state-' + state : ''),
      'data-state': progress ? state : undefined,
      'data-desk': s.key,
      'aria-label': title,
    },
    !judge && item('step:' + s.key, 'task', [job, mode, note], {
      title: title + '\n' + modeName(r.ai.mode),
      'aria-label': [number + '. ' + title, modeName(r.ai.mode), progress && stateLabel(state), note.textContent].filter(Boolean).join(', '),
    }),
    agent,
  );
}

function flowItem(d: Routine, { step: s, kind, number }: Place) {
  const m = runStep(s.key);
  const status = m ? ' state-' + m.state : '';
  const r = d.roles.find((role) => role.key === assigned(s));
  if (kind === 'bypass') return div('bypass', t('다음 단계로', 'Continue'));
  if ((kind === 'desk' || kind === 'judge') && worker(r)) return desk(s, r, number);
  const title = stepName(s);
  if (kind === 'code') {
    const glyph = s.do === 'end' ? 'end' : 'set';
    return item('step:' + s.key, 'code ' + glyph + status, [
      icon(glyph),
      el('strong', null, s.do === 'set' ? s.name + ' = ' + value(s.to) : title),
    ], { title });
  }
  const closed = folded.has(s.key);
  const repeat = s.do === 'for' || s.do === 'loop';
  const type = repeat ? s.do : s.do === 'if' ? 'if' : 'together';
  const note = repeat ? loopText(s) : s.do === 'if' ? condition(s) : t('동시에 진행', 'In parallel');
  const toggle = button(
    '',
    () => {
      if (closed) folded.delete(s.key);
      else folded.add(s.key);
      remember();
      render();
    },
    'fold',
    closed ? 'down' : 'up',
    {
      'aria-expanded': String(!closed),
      'aria-label': title + ' ' + (closed ? t('펼치기', 'Expand') : t('접기', 'Collapse')),
      'data-fold': s.key,
    },
  );
  return div(
    'group ' + kind + ' ' + type + status,
    item('step:' + s.key, 'groupName', [
      kind !== 'diamond' && icon(type),
      strong(title),
      repeat && el('span', { class: 'count' }, m?.lap !== undefined ? (m.item ? m.item + '  ' : '') + m.lap + ' / ' + m.max : limit(s.laps)),
    ], { title: title + '\n' + note }),
    toggle,
  );
}

let flowObserver: ResizeObserver | undefined;
function drawFlow(d: Routine) {
  flowObserver = drawDiagram(css('.flow')!, d.steps, folded, (p) => flowItem(d, p), ({ kind, step }) => {
    if (kind === 'yes') return t('예', 'Yes');
    if (kind === 'no') return t('아니요', 'No');
    return step.do === 'for' && 'each' in step ? t('다음 ' + step.as, 'Next ' + step.as) : t('다음 바퀴', 'Next lap');
  }, progress?.marks);
}
function heading(d?: Routine) {
  const check = d && checkRoutine(d, caps.language);
  const count = check && Number.isSafeInteger(check.calls) ? check.calls.toLocaleString(caps.language) : '?';
  const selector =
    rows.length > 1
      ? el(
          'select',
          {
            'aria-label': t('루틴 선택', 'Choose a routine'),
            disabled: sending,
            change: (e: Event) => {
              const id = (e.target as HTMLSelectElement).value;
              setRow(rows.find((x) => x.id === id));
              render(true);
              remember();
              syncPick();
              void readStates();
              void pollRun();
            },
          },
          rows.map((row) => el('option', { value: row.id, selected: row.id === selected?.id }, row.routine.title)),
        )
      : null;
  return el(
    'header',
    null,
    div('symbol', icon('flow')),
    d ? item('plan', 'goal', el('h1', null, d.title), { title: d.goal }) : el('h1', null, 'AI Agents'),
    selector,
    d && runLine(d),
    div(
      'meter',
      check && el('strong', { class: check.high ? 'high' : '' }, progress ? t('AI 호출 ' + progress.calls + '회', progress.calls + ' AI calls') : t('AI 최대 ' + count + '회', 'Up to ' + count + ' AI calls')),
      el('span', null, progress ? t('설계 최대 ' + count + '회', 'Planned up to ' + count) : t('설계 단계', 'Design only')),
    ),
    d && runButtons(),
  );
}
function board(d: Routine) {
  const all = flatten(d.steps);
  const check = checkRoutine(d, caps.language);
  const extras = d.roles.filter((r) => !all.some((s) => assigned(s) === r.key));
  const list = extras.map((r) =>
    el('div', { class: 'extra' }, item('role:' + r.key, 'ref', [icon(r.part), r.name]), worker(r) && toolItems(r)),
  );
  const variable = (v: Variable) => {
    const current = progress ? progress.values[v.name] : v.first;
    return item('var:' + v.name, 'ref variable', [strong(v.name), current !== undefined && el('span', null, value(current))]);
  };
  const meta = div(
    'meta',
    list,
    runHistory(),
    d.rules && item('rules', 'ref', [icon('record'), t('공통 지시', 'Instructions')]),
    d.vars.length > 0 &&
      button(
        t('변수 ' + d.vars.length + '개', 'Variables (' + d.vars.length + ')'),
        () => {
          variablesOpen = !variablesOpen;
          remember();
          render();
        },
        'ref',
        variablesOpen ? 'up' : 'down',
        { 'data-variables': '', 'aria-expanded': String(variablesOpen) },
      ),
  );
  const caution = check.high ? t('반복 횟수가 커서 AI 사용량이 많을 수 있습니다.', 'High repeat counts may increase usage.') : null;
  const notes = [caution, ...check.warnings].filter(Boolean);
  const chat = check.needsChat
    ? t('대화창이 필요하며 진행 중 확인을 요청할 수 있습니다.', 'Chats are needed. You may need to confirm during the routine.')
    : null;
  const background = d.roles.some((r) => worker(r) && r.ai.mode === 'background')
    ? t('백그라운드 AI는 권한 문제로 멈출 수 있습니다.', 'A background AI may stop if it lacks permission.')
    : null;
  return el(
    'section',
    { id: 'board', 'data-record': selected?.id, tabindex: 0, 'aria-label': t('전체 흐름', 'Routine flow') },
    div(
      'overview',
      meta,
      variablesOpen && div('variables', d.vars.map(variable)),
      div('flow'),
      progress?.files.length ? div('notes saved-files', icon('record'), progress.files.join(', ')) : null,
      div('notes', background && el('span', { class: 'attention' }, icon('warn'), background), chat && el('span', null, chat)),
      notes.length > 0 &&
        div(
          'notices',
          notes.map((msg) => text(msg!, 'attention')),
        ),
    ),
  );
}
function empty() {
  return div(
    'empty',
    div(
      'invitation',
      div('sample', icon('search'), icon('arrow'), icon('evaluate'), icon('arrow'), icon('record')),
      el('h2', null, t('어떤 일을 AI에게 맡길까요?', 'What would you like your AI to do?')),
      text(
        t(
          '예를 들어 “회사마다 새 소식을 찾아서 출처와 함께 세 문장으로 정리해 줘”라고 요청해 보세요.',
          'Try “Find news for each company and write a three-sentence brief with sources.”',
        ),
      ),
      askBar(),
      text(
        t(
          'AI가 설계하면 여기에서 전체 흐름을 보고 각 단계를 골라 질문할 수 있습니다.',
          'Once your AI designs the routine, select any step here to ask about it.',
        ),
      ),
    ),
  );
}
function render(reset = false, keepQuestion = false) {
  if (!snapshot) return;
  const previousRecord = css('#board')?.dataset.record;
  const y = css('#board')?.scrollTop ?? 0,
    info = css('#inspector')?.scrollTop ?? 0;
  flowObserver?.disconnect();
  const active = document.activeElement as HTMLInputElement | null;
  const owner = active?.closest<HTMLElement>('[data-desk]')?.dataset.desk;
  const focus =
    active?.id === 'ask'
      ? '#ask'
      : active?.dataset.key
        ? (owner ? '[data-desk="' + CSS.escape(owner) + '"] ' : '') + '[data-key="' + CSS.escape(active.dataset.key) + '"]'
        : active?.classList.contains('lap-results')
          ? '.lap-results'
        : active?.dataset.fold
          ? '[data-fold="' + CSS.escape(active.dataset.fold) + '"]'
          : active?.hasAttribute('data-variables')
            ? '[data-variables]'
            : null;
  const d = runPlan();
  stage.className = [
    !d ? 'welcome' : '',
    selected && show?.targets.includes(selected.id) ? 'shown' : '',
  ].join(' ');
  if (d) {
    const detail = inspector(d);
    const ask = css('.ask');
    if (keepQuestion && ask?.parentElement === stage && css('#board')) {
      // 상태 갱신 때문에 한글 조합이 끊기거나 입력하던 내용이 사라지지 않도록 질문칸은 그대로 둔다.
      css('header')!.replaceWith(heading(d));
      css('#board')!.replaceWith(board(d));
      css('#inspector')?.remove();
      if (detail) stage.insertBefore(detail, ask);
      describeQuestion(ask.querySelector('input')!, ask.querySelector<HTMLButtonElement>('#send')!);
    } else {
      stage.replaceChildren(heading(d), board(d));
      if (detail) stage.append(detail);
      stage.append(askBar());
    }
    drawFlow(d);
    if (detail) detail.scrollTop = reset ? 0 : info;
    const boardEl = css('#board')!;
    boardEl.scrollTop = boardEl.dataset.record === previousRecord ? y : 0;
  } else stage.replaceChildren(heading(), empty());
  if (focus && document.hasFocus()) {
    const back = css(focus) as HTMLInputElement | null;
    if (back) {
      back.focus({ preventScroll: true });
      if (back.id === 'ask') back.setSelectionRange(active!.selectionStart, active!.selectionEnd);
      if ((reset || back.dataset.fold) && back.closest('#board, #inspector')) {
        // 방식 버튼을 눌렀을 때 그 아래 권한 안내까지 함께 보여 준다.
        const choices = back.closest('.choices');
        (choices ?? back.closest('.desk') ?? back).scrollIntoView({ block: choices ? 'start' : 'nearest' });
      }
    }
  }
}
window.addEventListener('message', (e) => {
  if (e.source !== parent || !e.data || e.data.aic !== 1) return;
  const d = e.data;
  if (d.event === 'routine-run') {
    if (!document.hidden && !pastId) void pollRun();
    return;
  }
  if (d.event === 'change') {
    void refresh();
    return;
  }
  if (d.event === 'show' || d.event === 'focus') {
    if (d.event === 'show') show = showRead(d, seen);
    const targets = d.event === 'focus' ? d.targets : show?.targets;
    const row = rows.find((r) => targets?.includes(r.id));
    if (row && !sending) {
      setRow(row);
      folded.clear();
      render();
      syncPick();
      void readStates();
      void pollRun();
    }
    return;
  }
  if (d.event === 'show-clear') {
    if (showClears(d, show)) {
      show = null;
      stage.classList.remove('shown');
    }
    return;
  }
  const reply = pending.get(d.id);
  if (reply) {
    pending.delete(d.id);
    if (d.error) reply.reject(new Error(d.error));
    else reply.resolve(d.result);
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { void readStates(); void pollRun(); }
});
window.addEventListener('focus', () => {
  void readStates();
  void pollRun();
});
stage.addEventListener('pointerdown', () => {
  if (show) {
    parent.postMessage({ aic: 1, event: 'show-clear', id: show.id }, '*');
    show = null;
    stage.classList.remove('shown');
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.isComposing && !sending) {
    if (document.activeElement?.id === 'ask' && draft) css('#ask')?.blur();
    else clear();
  }
});
parent.postMessage({ aic: 1, event: 'ready', rendered: true, supports: ['show'] }, '*');
