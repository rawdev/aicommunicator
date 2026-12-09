// aic usage(rawdev 2026-12-09). 코어가 데이터 폴더에 적은 AI 의 도구 호출마다의 글자 수(tool-usage.jsonl)와 서버 안내와 도구 목록의 크기
// (tool-usage-fixed.json)를 읽어 합계를 보인다. 파일만 읽으므로 코어가 켜져 있지 않아도 된다. 글자 수는 서로 견주는 값이고 토큰 수가 아니다.
import { readToolUsage, readToolUsageFixed, toolUsageFile, type ToolUsageFixed, type ToolUsageRecord } from '../../core/src/mcp/tool-usage.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 작업 표에 보이는 줄 수. --json 은 모두 싣는다. */
export const USAGE_TOP_WORKS = 10;
/** 고정 크기에서 보이는 큰 도구의 수. */
export const USAGE_TOP_TOOLS = 10;
/** 표 끝에 늘 붙이는 한 줄. */
export const USAGE_NOTE = 'Characters are a relative measure, not exact tokens. The usage screen of your chat app shows the real token totals.';
/** 도착한 날 글 크기(wire)를 보일 때 붙이는 한 줄(rawdev 2026-12-09). \uXXXX 는 AI 가 썼을 수도, 대화창이 JSON 을 쓰며 만들었을 수도 있다. */
export const USAGE_WIRE_NOTE = "Escapes may come from the AI or from the chat app's own JSON encoder, so this shows what arrived, not the exact token cost.";

export interface UsageToolRow {
  tool: string;
  calls: number;
  in_chars: number;
  out_chars: number;
  avg_out_chars: number;
  errors: number;
  out_images: number;
  out_image_chars: number;
  /** 날 글 크기를 잰 호출의 수와 그 호출들의 wire_in_chars, escaped_chars 의 합(tool-usage.ts). 옛 기록과 잴 수 없던 호출은 들지 않는다. */
  wire_calls: number;
  wire_in_chars: number;
  escaped_chars: number;
}

export interface UsageSummary {
  file: string;
  days: number;
  /** 이때부터의 호출만 셌다(ISO, UTC). */
  since: string;
  work: string | null;
  /** 파일에 기록이 하나라도 있는가. 없으면 코어가 아직 적지 않았거나 AIC_NO_TOOL_USAGE 로 껐다. */
  recorded: boolean;
  totals: { calls: number; in_chars: number; out_chars: number; errors: number; out_images: number; out_image_chars: number; wire_calls: number; wire_in_chars: number; escaped_chars: number };
  /** 도구마다. 들고 난 글자 수의 합이 큰 것이 앞이다. */
  tools: UsageToolRow[];
  /** apply_operation 의 연산 이름마다. calls 는 연산의 수다. 글자 수가 큰 것이 앞이다. */
  ops: Array<{ op: string; calls: number; in_chars: number }>;
  /** 작업마다. chars 는 들고 난 글자 수의 합이다. 큰 것이 앞이다. 작업이 없는 호출(list_documents 같은 것)은 들지 않는다. */
  works: Array<{ work: string; calls: number; chars: number }>;
  fixed: ToolUsageFixed | null;
}

/** 기록을 합친다. days 일 안의 호출만이고, work 를 주면 그 작업의 호출만이다. */
export function summarizeToolUsage(records: ToolUsageRecord[], o: { file: string; days: number; work?: string | null; now?: number; fixed?: ToolUsageFixed | null }): UsageSummary {
  const now = o.now ?? Date.now();
  const since = now - o.days * DAY_MS;
  const work = o.work ?? null;
  const picked = records.filter((r) => Date.parse(r.at) >= since && (work === null || r.work === work));
  const totals = { calls: 0, in_chars: 0, out_chars: 0, errors: 0, out_images: 0, out_image_chars: 0, wire_calls: 0, wire_in_chars: 0, escaped_chars: 0 };
  const tools = new Map<string, UsageToolRow>();
  const ops = new Map<string, { op: string; calls: number; in_chars: number }>();
  const works = new Map<string, { work: string; calls: number; chars: number }>();
  for (const r of picked) {
    const images = r.out_images ?? 0;
    const imageChars = r.out_image_chars ?? 0;
    totals.calls += 1;
    totals.in_chars += r.in_chars;
    totals.out_chars += r.out_chars;
    totals.out_images += images;
    totals.out_image_chars += imageChars;
    if (r.error) totals.errors += 1;
    const t = tools.get(r.tool) ?? { tool: r.tool, calls: 0, in_chars: 0, out_chars: 0, avg_out_chars: 0, errors: 0, out_images: 0, out_image_chars: 0, wire_calls: 0, wire_in_chars: 0, escaped_chars: 0 };
    t.calls += 1;
    t.in_chars += r.in_chars;
    t.out_chars += r.out_chars;
    t.out_images += images;
    t.out_image_chars += imageChars;
    if (r.error) t.errors += 1;
    if (r.wire_in_chars !== undefined) {
      const escaped = r.escaped_chars ?? 0;
      for (const x of [totals, t]) {
        x.wire_calls += 1;
        x.wire_in_chars += r.wire_in_chars;
        x.escaped_chars += escaped;
      }
    }
    tools.set(r.tool, t);
    for (const x of r.ops ?? []) {
      const row = ops.get(x.op) ?? { op: x.op, calls: 0, in_chars: 0 };
      row.calls += x.n;
      row.in_chars += x.in_chars;
      ops.set(x.op, row);
    }
    if (r.work) {
      const w = works.get(r.work) ?? { work: r.work, calls: 0, chars: 0 };
      w.calls += 1;
      w.chars += r.in_chars + r.out_chars;
      works.set(r.work, w);
    }
  }
  for (const t of tools.values()) t.avg_out_chars = Math.round(t.out_chars / t.calls);
  const byName = <T>(key: (x: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  return {
    file: o.file,
    days: o.days,
    since: new Date(since).toISOString(),
    work,
    recorded: records.length > 0,
    totals,
    tools: [...tools.values()].sort((a, b) => b.in_chars + b.out_chars - (a.in_chars + a.out_chars) || byName<UsageToolRow>((x) => x.tool)(a, b)),
    ops: [...ops.values()].sort((a, b) => b.in_chars - a.in_chars || byName<{ op: string }>((x) => x.op)(a, b)),
    works: [...works.values()].sort((a, b) => b.chars - a.chars || byName<{ work: string }>((x) => x.work)(a, b)),
    fixed: o.fixed ?? null,
  };
}

/** 데이터 폴더의 두 파일을 읽어 합친다. */
export function toolUsageSummary(data: string, o: { days: number; work?: string | null; now?: number }): UsageSummary {
  return summarizeToolUsage(readToolUsage(data), { file: toolUsageFile(data), fixed: readToolUsageFixed(data), ...o });
}

const num = (n: number) => n.toLocaleString('en-US');

/** 첫 칸은 왼쪽, 나머지는 오른쪽에 맞춘 표. 줄마다 앞에 두 칸을 둔다. */
function table(head: string[], rows: Array<Array<string | number>>): string[] {
  const cells = [head, ...rows.map((r) => r.map((c) => (typeof c === 'number' ? num(c) : c)))];
  const widths = head.map((_, i) => Math.max(...cells.map((r) => r[i].length)));
  return cells.map((r) => `  ${r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('   ')}`.trimEnd());
}

/** aic usage 가 적는 줄. */
export function usageLines(s: UsageSummary): string[] {
  const lines: string[] = [];
  const f = s.fixed;
  if (f) {
    lines.push(`Fixed cost: in the AI's context in every conversation (measured when the core started, ${f.at})`);
    lines.push(`  Server instructions: ${num(f.instructions_chars)} chars`);
    lines.push(`  Tool list (tools/list): ${num(f.tools_list_chars)} chars for ${f.tools.length} tools`);
    lines.push(`  Largest tools:`);
    lines.push(...table(['tool', 'chars', 'description chars'], f.tools.slice(0, USAGE_TOP_TOOLS).map((t) => [t.name, t.chars, t.description_chars])).map((l) => `  ${l}`));
  } else {
    lines.push('Fixed cost: not measured yet. The core measures it each time it starts.');
  }
  lines.push('');
  const scope = `${s.days === 1 ? 'the last day' : `the last ${num(s.days)} days`} (since ${s.since})${s.work ? `, work ${s.work}` : ''}`;
  if (!s.recorded) {
    lines.push(`No tool calls are recorded yet (${s.file}). The core records the size of every MCP tool call there, unless AIC_NO_TOOL_USAGE is set.`);
  } else if (s.totals.calls === 0) {
    lines.push(`No tool calls in ${scope}.`);
  } else {
    const t = s.totals;
    lines.push(`Tool calls in ${scope}: ${num(t.calls)} calls, ${num(t.in_chars)} chars in, ${num(t.out_chars)} chars out, ${num(t.errors)} error(s)`);
    if (t.wire_calls > 0) {
      // 도착한 날 글 크기(wire in)와 \uXXXX 의 수는 잰 기록이 있을 때만 칸을 더한다. 잰 호출이 없는 도구는 - 이다
      const wired = (r: UsageToolRow, v: number) => (r.wire_calls > 0 ? v : '-');
      lines.push(
        ...table(
          ['tool', 'calls', 'in chars', 'wire in', 'escaped', 'out chars', 'avg out', 'errors'],
          s.tools.map((r) => [r.tool, r.calls, r.in_chars, wired(r, r.wire_in_chars), wired(r, r.escaped_chars), r.out_chars, r.avg_out_chars, r.errors]),
        ),
      );
      lines.push('');
      lines.push(`Arguments as they arrived (wire in), measured for ${num(t.wire_calls)} of ${num(t.calls)} calls: ${num(t.wire_in_chars)} chars`);
      lines.push(
        t.escaped_chars > 0
          ? `${num(t.escaped_chars)} chars arrived as \\uXXXX escapes (about 6 chars each instead of 1). Ask the AI to write non-ASCII text such as Korean as is.`
          : 'No chars arrived as \\uXXXX escapes.',
      );
      lines.push(USAGE_WIRE_NOTE);
    } else {
      lines.push(...table(['tool', 'calls', 'in chars', 'out chars', 'avg out', 'errors'], s.tools.map((r) => [r.tool, r.calls, r.in_chars, r.out_chars, r.avg_out_chars, r.errors])));
    }
    if (t.out_images > 0) {
      lines.push('');
      lines.push(`Images in replies: ${num(t.out_images)} (${num(t.out_image_chars)} base64 chars, not counted in out chars)`);
      lines.push(...table(['tool', 'images', 'base64 chars'], s.tools.filter((r) => r.out_images > 0).map((r) => [r.tool, r.out_images, r.out_image_chars])));
    }
    lines.push('');
    lines.push('Operations sent with apply_operation (calls = number of operations):');
    if (s.ops.length > 0) lines.push(...table(['op', 'calls', 'in chars'], s.ops.map((r) => [r.op, r.calls, r.in_chars])));
    else lines.push('  none');
    lines.push('');
    lines.push(`Works${s.works.length > USAGE_TOP_WORKS ? ` (top ${USAGE_TOP_WORKS})` : ''} by chars in + out:`);
    if (s.works.length > 0) lines.push(...table(['work', 'calls', 'chars in+out'], s.works.slice(0, USAGE_TOP_WORKS).map((r) => [r.work, r.calls, r.chars])));
    else lines.push('  none');
  }
  lines.push('');
  lines.push(USAGE_NOTE);
  return lines;
}
