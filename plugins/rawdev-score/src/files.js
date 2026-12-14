// 사람이 저장하는 파일의 내용: MIDI 와 MusicXML. ABC 는 compose 가 낸 글이고 WAV 는 synth.js 가 만든다. 화면만 쓴다.
import { parseAbc } from 'musicxml-io/abc';
import { serialize } from 'musicxml-io/musicxml';
import { compose } from './score.js';

/** MIDI 바이트. 성부의 악기는 본문에서 그 성부의 첫 줄에 적어야 성부마다 다르게 된다. */
export function midiOf(A, doc, opt = {}) {
  const c = compose(doc, opt);
  let { abc } = c;
  doc.voices.forEach((v, i) => {
    const as = /^[A-Za-z]\w*$/.test(v.id) ? v.id : `t${i + 1}`;
    abc = abc.replace(`\n[V:${as}] `, `\nV:${as}\n%%MIDI program ${v.program || 0}\n[V:${as}] `);
  });
  const out = A.getMidiFile(abc, { midiOutputType: 'binary', chordsOff: true });
  return Array.isArray(out) ? out[0] : out;
}

/** MusicXML 글. 라이브러리가 ABC 로 되돌리려고 넣는 값(miscellaneous)과 부를 때마다 바뀌는 id 는 뺀다. */
export function musicXmlOf(doc, opt = {}) {
  return serialize(parseAbc(compose(doc, opt).abc)).replace(/\n\s*<miscellaneous>[\s\S]*?<\/miscellaneous>/, '').replace(/(<(?:measure|note|attributes|direction|harmony|barline)\b[^>]*?) id="[^"]*"/g, '$1');
}
