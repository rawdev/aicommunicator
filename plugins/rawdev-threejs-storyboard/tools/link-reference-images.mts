import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { ReferenceImage, Shot } from '../src/draw.js';

type Frame = { id: string; shot: string; time: number; file?: string | null; source?: string | null; role?: string };
type Source = { shots: { id: string; duration: number }[]; frames: Frame[] };
type Link = { from: string; screens: { instance: string; targets: string[] }[] };
type Step = { op: 'shot.references'; input: { id: string; references: ReferenceImage[] } };
const round = (t: number) => Math.round(t * 10000) / 10000;

export function planReferenceLinks(shots: Shot[], source: Source, links: Link[], target: string, images: Set<string>) {
  const frames = new Map(source.frames.map((frame) => [frame.id, frame]));
  const targets = new Map<string, Set<string>>();
  for (const link of links) {
    const linked = link.screens.filter((screen) => screen.instance === target).flatMap(({ targets }) => targets);
    if (linked.length) {
      const ids = targets.get(link.from) ?? new Set();
      for (const id of linked) ids.add(id);
      targets.set(link.from, ids);
    }
  }
  function imageOf(frame: Frame) {
    const visited = new Set<string>();
    let item: Frame | undefined = frame;
    while (item?.source && !visited.has(item.id)) {
      visited.add(item.id);
      item = frames.get(item.source);
    }
    return item?.file && !item.source && images.has(item.file) ? item.file : null;
  }
  const matches = new Map<string, ReferenceImage[]>();
  const conflicts = new Set<string>();
  const unresolved = new Set<string>();
  const overlaps = new Set<string>();
  for (const item of source.shots) {
    const ids = targets.get(item.id);
    if (!ids) continue;
    const cuts = shots.filter((shot) => ids.has(shot.id));
    const sourceImages = new Map<number, string | null>();
    for (const frame of source.frames.filter((frame) => frame.shot === item.id && frame.time < item.duration)
      .sort((a, b) => a.time - b.time || Number(a.role === 'start') - Number(b.role === 'start'))) {
      const file = imageOf(frame);
      if (!file) unresolved.add(frame.id);
      sourceImages.set(round(frame.time), file);
    }
    sourceImages.set(round(item.duration), null);
    const timeline = [...sourceImages].sort(([a], [b]) => a - b);
    let start = 0;
    for (const cut of cuts) {
      const end = round(start + cut.length);
      if (overlaps.has(cut.id)) conflicts.add(cut.id);
      overlaps.add(cut.id);
      const atStart = timeline.findLast(([t]) => t <= start)?.[1] ?? null;
      let previous = atStart;
      const references: ReferenceImage[] = atStart ? [{ t: 0, file: atStart }] : [];
      for (const [t, file] of timeline) {
        if (t <= start || t >= end || file === previous) continue;
        references.push({ t: round(t - start), file });
        previous = file;
      }
      if (references.some(({ file }) => file)) matches.set(cut.id, references);
      start = end;
    }
  }
  const kept: string[] = [];
  const steps: Step[] = [];
  for (const shot of shots) {
    const references = matches.get(shot.id);
    if (!references || conflicts.has(shot.id)) continue;
    if (shot.references?.length) { kept.push(shot.id); continue; }
    steps.push({ op: 'shot.references', input: { id: shot.id, references } });
  }
  return { steps, conflicts: [...conflicts], unresolved: [...unresolved], kept };
}

export async function transferReferenceLinks({ url, human, document, from, to, apply = false, overrides = {} }: {
  url: string; human: string; document: string; from: string; to: string; apply?: boolean; overrides?: Record<string, ReferenceImage[]>;
}) {
  const address = new URL(url);
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || address.username || address.password) throw new Error('Use the local AIC address at http://127.0.0.1.');
  const route = `/api/documents/${encodeURIComponent(document)}`;
  async function read<T>(name: string, body?: object): Promise<T> {
    const res = await fetch(new URL(`${route}/${name}`, address), {
      headers: { authorization: `Bearer ${human}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const result = await res.json() as T & { ok?: boolean; summary?: string };
    if (!res.ok || result.ok === false) throw new Error(result.summary ?? `${name} returned HTTP ${res.status}`);
    return result;
  }
  type Concept<T> = { base: string; body: T; withOthers?: T };
  const [source, destination, linked, files, screens] = await Promise.all([
    read<Concept<Source>>(`concept?instance=${encodeURIComponent(from)}`),
    read<Concept<{ shots: Shot[] }>>(`concept?instance=${encodeURIComponent(to)}`),
    read<{ base: string; links: Link[]; total: number }>(`screen-links?instance=${encodeURIComponent(from)}`),
    read<{ files: { id: string; kind: string }[] }>('files'),
    read<{ instances: { id: string; package: string }[] }>('instances'),
  ]);
  const packages = new Map(screens.instances.map((screen) => [screen.id, screen.package]));
  if (packages.get(from) !== 'rawdev.2d-storyboard' || packages.get(to) !== 'rawdev.threejs-storyboard') throw new Error('Choose a 2D storyboard as the source and a 3D storyboard as the target in this work.');
  if (source.base !== destination.base || linked.base !== destination.base || linked.links.length !== linked.total) throw new Error('The link or storyboard snapshot changed or is incomplete. Try again.');
  const cuts = (destination.withOthers ?? destination.body).shots;
  const images = new Set(files.files.filter(({ kind }) => kind === 'image').map(({ id }) => id));
  const plan = planReferenceLinks(cuts, source.withOthers ?? source.body, linked.links, to, images);
  for (const [id, references] of Object.entries(overrides)) {
    const cut = cuts.find((item) => item.id === id);
    if (!cut || !Array.isArray(references) || references.some((item) => !item || !Number.isFinite(item.t) || item.t < 0 || item.t >= cut.length || (item.file !== null && !images.has(item.file)))) {
      throw new Error(`Invalid reference override for ${id}. Use local times and image file IDs from this work.`);
    }
    if (cut.references?.length) continue;
    const previous = plan.steps.find((step) => step.input.id === id);
    if (previous) previous.input.references = references;
    else plan.steps.push({ op: 'shot.references', input: { id, references } });
  }
  const { steps, ...diagnostics } = plan;
  const result = { cuts: steps.length, imageStarts: steps.reduce((total, step) => total + step.input.references.length, 0), ...diagnostics };
  if (!apply || !steps.length) return result;
  if (diagnostics.conflicts.length || diagnostics.unresolved.length) throw new Error('Resolve the overlapping links or unavailable source frames before applying.');
  const written = await read<{ revision?: string; summary?: string }>('operations', {
    requestId: `reference-import-${crypto.randomUUID()}`, base: destination.base, instance: to,
    steps: [{ op: 'scene.references', input: { cuts: steps.map(({ input }) => input) } }],
  });
  return { ...result, revision: written.revision };
}

async function main() {
  const { values } = parseArgs({ options: {
    document: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, data: { type: 'string' },
    overrides: { type: 'string' },
    url: { type: 'string', default: 'http://127.0.0.1:4320' }, apply: { type: 'boolean', default: false },
  } });
  const { document, from, to, data, url, apply } = values;
  if (!document || !from || !to || !data || from === to) throw new Error('Provide --document, --from (2D screen), --to (3D screen), and --data (local AIC data directory). Use --apply to write.');
  const { human } = JSON.parse(await fs.readFile(path.join(data, 'keys.json'), 'utf8')) as { human: string };
  if (!human) throw new Error('The local AIC human connection ID is missing.');
  const overrides = values.overrides ? JSON.parse(await fs.readFile(values.overrides, 'utf8')) as Record<string, ReferenceImage[]> : undefined;
  console.log(JSON.stringify(await transferReferenceLinks({ url, human, document, from, to, apply, overrides })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
