// 영어 글에서 수 뒤의 낱말을 수에 맞춘다(rawdev 2026-11-30, AI 와 명령이 읽는 글을 영어로 옮긴 뒤). "1 parts" 처럼 1 에 여러 개의
// 꼴이 붙지 않게 한다. 여러 개의 꼴을 주지 않으면 s 를 붙인다.

/** "1 memo", "3 memos" 처럼 수와 낱말을 함께 돌려준다. */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
