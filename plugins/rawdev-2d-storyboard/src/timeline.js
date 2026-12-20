export const FIELD_KEYS = ['composition', 'camera', 'action', 'lighting', 'continuity', 'avoid', 'connection'];
export const FIELD_LABELS = {
  composition: 'Composition and subject',
  camera: 'Camera movement and speed',
  action: 'Subject and environment timing',
  lighting: 'Lighting and mood',
  continuity: 'Keep consistent',
  avoid: 'Avoid',
  connection: 'Connection to adjacent shots',
};

export function effectiveFields(project, scene, shot) {
  return Object.fromEntries(FIELD_KEYS.map((key) => [
    key,
    shot?.fields?.[key]?.trim() || scene?.fields?.[key]?.trim() || project?.fields?.[key]?.trim() || '',
  ]));
}

export function effectiveRatio(project, scene, shot) {
  return shot?.ratio || scene?.ratio || project?.ratio || '16:9';
}

export function effectivePrompt(project, scene, shot) {
  if (typeof shot.prompt === 'string') return shot.prompt;
  const fields = effectiveFields(project, scene, shot);
  return [
    `${shot.name}\nDuration ${shot.duration} s. Aspect ratio ${effectiveRatio(project, scene, shot)}.`,
    ...FIELD_KEYS.filter((key) => fields[key]).map((key) => `${FIELD_LABELS[key]}: ${fields[key]}`),
  ].join('\n');
}

export function refsFor(model, shot) {
  const scene = model.scenes.find((item) => item.id === shot.scene);
  const ids = new Set([...(model.project.refs ?? []), ...(scene?.refs ?? []), ...(shot.refs ?? [])]);
  return model.assets.filter((item) => ids.has(item.id));
}

export function framesFor(model, shotId) {
  return model.frames.filter((frame) => frame.shot === shotId).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

export function resolveFrameFile(model, frame) {
  const visited = new Set();
  let current = typeof frame === 'string' ? model.frames.find((item) => item.id === frame) : frame;
  while (current && !visited.has(current.id)) {
    if (current.file) return current.file;
    visited.add(current.id);
    current = model.frames.find((item) => item.id === current.source);
  }
  return null;
}

const center = { x: 0, y: 0, zoom: 1 };

export function framingAt(shot, local) {
  const { from = center, to = center, ease = 'linear' } = shot.motion ?? {};
  const progress = Math.max(0, Math.min(1, local / shot.duration));
  const weight = ease === 'smooth' ? progress * progress * (3 - 2 * progress) : progress;
  return {
    x: from.x + (to.x - from.x) * weight,
    y: from.y + (to.y - from.y) * weight,
    zoom: from.zoom + (to.zoom - from.zoom) * weight,
  };
}

export function sampleTimeline(model, globalSeconds) {
  if (!model.shots.length) return null;
  const time = Math.max(0, Math.min(model.duration, Number.isFinite(globalSeconds) ? globalSeconds : 0));
  const shot = model.shots.find((item) => time < item.start + item.duration) ?? model.shots.at(-1);
  const scene = model.scenes.find((item) => item.id === shot.scene);
  const local = Math.max(0, Math.min(shot.duration, time - shot.start));
  const frames = framesFor(model, shot.id).filter((item) => resolveFrameFile(model, item));
  const nextIndex = frames.findIndex((item) => item.time > local);
  const frame = nextIndex < 0 ? frames.at(-1) ?? null : frames[Math.max(0, nextIndex - 1)];
  const nextFrame = nextIndex > 0 && shot.transition === 'dissolve' ? frames[nextIndex] : null;
  const fade = nextFrame ? Math.min(.5, (nextFrame.time - frame.time) / 2) : 0;
  const mix = fade ? Math.max(0, Math.min(1, (local - nextFrame.time + fade) / fade)) : 0;
  const take = model.takes.find((item) => item.id === shot.accepted) ?? null;
  const videoTime = take && local < take.out - take.in - 1e-7 ? take.in + local : null;
  const notes = model.notes.filter((item) => item.shot === shot.id && Math.abs(item.time - local) < .5);
  return { shot, scene, local, time, frame, nextFrame, mix, framing: framingAt(shot, local), take, videoTime, notes };
}
