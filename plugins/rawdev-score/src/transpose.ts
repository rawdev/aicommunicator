// 조옮김. ABC 글의 음 이름만 바꾸고 길이, 꾸밈, 이음줄은 그대로 둔다. AI 가 음을 하나씩 옮기면 틀리기 쉬워 계산으로 한다.
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FIFTHS: Record<string, number> = { F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5 };
const MODES: Record<string, number> = { '': 0, maj: 0, ion: 0, mix: -1, dor: -2, m: -3, min: -3, aeo: -3, phr: -4, loc: -5, lyd: 1 };
const SHARPS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const ACC: Record<string, number> = { '^^': 2, '^': 1, '=': 0, _: -1, __: -2 };
const MARK: Record<string, string> = { '2': '^^', '1': '^', '0': '=', '-1': '_', '-2': '__' };

export interface Signature { fifths: number; acc: Record<string, number> }

/** 조의 조표. 모르는 조(HP, none 같은 것)는 null 이다. */
export function signature(key: string): Signature | null {
  const m = /^([A-G])([#b]?)\s*([A-Za-z]*)\s*((?:[\^_=]+[A-Ga-g]\s*)*)$/.exec(key.trim());
  if (!m) return key.trim() === 'none' ? { fifths: 0, acc: {} } : null;
  const word = m[3] === 'm' || m[3] === '' ? m[3] : m[3].toLowerCase().slice(0, 3);
  if (!(word in MODES)) return null;
  const fifths = FIFTHS[m[1]] + (m[2] === '#' ? 7 : m[2] === 'b' ? -7 : 0) + MODES[word];
  if (fifths > 7 || fifths < -7) return null;
  const acc: Record<string, number> = {};
  for (let i = 0; i < Math.abs(fifths); i += 1) acc[fifths > 0 ? SHARPS[i] : SHARPS[6 - i]] = Math.sign(fifths);
  for (const x of m[4].matchAll(/([\^_=]+)([A-Ga-g])/g)) acc[x[2].toUpperCase()] = ACC[x[1]] ?? 0;
  return { fifths, acc };
}

function spell(midi: number, sig: Signature): { letter: string; acc: number; octave: number } {
  const pc = ((midi % 12) + 12) % 12;
  const letters = Object.keys(PC);
  const fit = (acc: (l: string) => number) => letters.find((l) => (PC[l] + acc(l) + 24) % 12 === pc);
  const inKey = fit((l) => sig.acc[l] ?? 0);
  let letter = inKey ?? fit(() => 0);
  let acc = inKey ? sig.acc[inKey] ?? 0 : 0;
  if (!letter) { acc = sig.fifths < 0 ? -1 : 1; letter = fit(() => acc)!; }
  return { letter, acc, octave: Math.round((midi - acc - PC[letter] - 60) / 12) };
}

const chordName = (name: string, n: number, flats: boolean) => {
  const pc = (PC[name[0]] + (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0) + n + 120) % 12;
  return (flats ? ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] : ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])[pc];
};

/** 마디 하나의 글을 반음 n 만큼 옮긴다. from 은 지금의 조, to 는 옮긴 뒤의 조다. */
export function transposeText(text: string, n: number, from: Signature, to: Signature): string {
  const heard = new Map<string, number>();    // 이 마디에서 임시표가 붙은 음(지금의 글)
  const written = new Map<string, number>();  // 이 마디에서 마지막으로 적힌 임시표(옮긴 글)
  return text.replace(/"([^"]*)"|![^!]*!|\+[a-z().<>]+\+|\[[A-Za-z]:[^\]]*\]|(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)/g, (all, chord, acc, letter, marks) => {
    if (chord !== undefined) return /^[A-G]/.test(chord) ? `"${chord.replace(/^([A-G][#b]?)/, (x: string) => chordName(x, n, to.fifths < 0)).replace(/\/([A-G][#b]?)/, (_: string, x: string) => `/${chordName(x, n, to.fifths < 0)}`)}"` : all;
    if (letter === undefined) return all;
    const L = letter.toUpperCase();
    const octave = (letter === L ? 0 : 1) + [...marks].reduce((s: number, c: string) => s + (c === "'" ? 1 : -1), 0);
    const place = `${L}${octave}`;
    if (acc) heard.set(place, ACC[acc]);
    const midi = 60 + octave * 12 + PC[L] + (heard.get(place) ?? from.acc[L] ?? 0) + n;
    const s = spell(midi, to);
    // 조표와 다르거나, 이 마디에서 같은 이름의 음에 임시표를 적은 적이 있으면 늘 적는다
    const show = s.acc !== (to.acc[s.letter] ?? 0) || written.has(s.letter);
    if (show) written.set(s.letter, s.acc);
    return `${show ? MARK[String(s.acc)] : ''}${s.octave > 0 ? s.letter.toLowerCase() + "'".repeat(s.octave - 1) : s.letter + ','.repeat(-s.octave)}`;
  });
}
