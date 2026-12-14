// 시험에 쓰는 곡. rich 는 못갖춘마디, 되풀이, 첫째와 둘째 마침, 조바꿈, 꾸밈음, 셋잇단음, 겹친 성부, 가사가 모두 있다.
export const rich = `X:1
T:Test piece
C:AIC
M:4/4
L:1/8
Q:1/4=120
K:G
%%score {RH LH}
V:RH clef=treble name="Right"
V:LH clef=bass name="Left"
[V:RH] D2 |: "G"G2 [GBd]2 (3ABc d2 | "D7"(^F2 G)A {g}B4 | [K:D] A>B c<d e4 |1 f2 e2 d4 :|2 [df]2 .g2 !trill!a4 |]
w: A-ve Ma-ri-a gra-ti-a | ple-na Do-mi | nus te-cum be ne | dic-ta tu | in mu-li
[V:LH] z2 |: G,,4 B,,4 | D,4 D,,4 | [K:D] A,,2 C,2 E,4 |1 D,8 :|2 D,4- D,4 |]
`;
export const ode = `X:1
T:Ode to Joy
M:4/4
L:1/4
Q:1/4=110
%%score {1 2}
V:1 clef=treble name="Right hand"
V:2 clef=bass name="Left hand"
K:C
[V:1] E E F G | G F E D | C C D E | E>D D2 |]
[V:2] C,2 G,2 | G,,2 B,,2 | C,2 G,2 | G,,4 |]
`;
/** 한 마디에 여덟 음표까지 있는 긴 곡. */
export function long(bars: number, voices = 2): string {
  let s = `X:1\nT:Long\nM:4/4\nL:1/8\nQ:1/4=100\n${Array.from({ length: voices }, (_, v) => `V:${v + 1} clef=${v % 2 ? 'bass' : 'treble'}`).join('\n')}\nK:C\n`;
  for (let i = 0; i < bars; i += 4) for (let v = 0; v < voices; v += 1) s += `[V:${v + 1}] ${Array.from({ length: Math.min(4, bars - i) }, (_, k) => Array.from({ length: 8 }, (_x, n) => 'CDEFGAB'[(i * 3 + k * 5 + n * (v + 2)) % 7] + (v % 2 ? ',' : '')).join('').replace(/(.{4,8})/, '$1 ')).join(' | ')} |\n`;
  return s;
}
