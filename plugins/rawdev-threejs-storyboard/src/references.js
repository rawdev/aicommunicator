// A null file starts an intentional gap. Anchors past a shortened cut's end stay stored.
export const timedReferences = (shot) => (shot?.references ?? []).filter(({ t }) => t < shot.length);
export const referenceAt = (shot, time) => timedReferences(shot).findLast(({ t }) => t <= time) ?? null;

export function splitReferences(shot, time, round) {
  const before = (shot.references ?? []).filter(({ t }) => t < time);
  const after = (shot.references ?? []).filter(({ t }) => t >= time).map(({ t, file }) => ({ t: round(t - time), file }));
  if (before.at(-1)?.file && after[0]?.t !== 0) after.unshift({ t: 0, file: before.at(-1).file });
  return [before, after];
}
