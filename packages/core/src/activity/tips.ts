// AI 가 사람에게 건네는 팁(rawdev 2026-11-26 "코어가 ai에게 tip을 받을 수 있게 하고, 사용자가 대기 상태에 있다면 ai 혹은 aic가 aic 화면에
// tip을 출력하게 하는거야"). 사람은 화면에서 플러그인을 더하지 못하고 AI 에게 말해야 하는데, AI 에게 무엇을 시킬 수 있는지 모른다. AI 가
// MCP 도구의 tip 칸에 적은 한 줄을 화면의 팁 줄이 보인다. doing 과 같이 지금 보여 줄 것이지 기록이 아니므로 저장하지 않는다. 코어를 다시
// 켜면 비어서 시작한다. 작업에 매이지 않고 코어에 목록 하나다. AI 참여자의 것만 두는지는 부르는 쪽이 참여자의 종류를 보고 정한다.

/** 팁 한 줄의 한도(코드 포인트). 넘으면 자른다. doing 과 같다. */
export const TIP_MAX = 120;
/** 코어가 지니는 팁의 수. 넘으면 오래된 것을 버린다. */
export const TIPS_KEPT = 20;

/** 화면이 읽는 팁 하나. at 은 마지막으로 받은 때다. */
export interface TipView {
  text: string;
  at: string;
}

/** AI 가 적은 팁을 한 줄로 모으고(줄바꿈과 이어진 공백은 공백 하나) 한도에서 자른다. 빈 글은 적지 않은 것으로 본다. */
export function tipLine(text: string | undefined): string | null {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return [...one].slice(0, TIP_MAX).join('');
}

export class Tips {
  /** 최근 것이 앞이다. */
  private list: TipView[] = [];

  /** 바뀌면 부른다. 서버가 작업에 매이지 않는 알림 연결에 event: tips 로 보낸다. */
  constructor(
    private readonly changed: () => void = () => {},
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** 팁 하나를 받는다. 같은 글이 있으면 시각만 새로 하고 맨 앞으로 옮긴다. 빈 글이면 아무것도 하지 않고 false 다. */
  add(text: string | undefined): boolean {
    const one = tipLine(text);
    if (!one) return false;
    this.list = [{ text: one, at: this.now() }, ...this.list.filter((t) => t.text !== one)].slice(0, TIPS_KEPT);
    this.changed();
    return true;
  }

  /** 지금 팁 목록. 최근 것이 앞이다. */
  view(): TipView[] {
    return this.list.map((t) => ({ ...t }));
  }
}
