// 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는 설정(cursor.md 6절 8번). 이 AIC 설치 하나에 값 하나이고, 언어처럼 데이터 폴더의
// settings.json 에 둔다. 기본은 꺼짐이다. 이 컴퓨터의 사람만 화면의 전체 설정에서 켜고 끈다.
import { readSettings, writeSettings } from './language.ts';

/** data 가 있으면 그 폴더의 settings.json 을 읽고 쓴다. 없으면 메모리에만 둔다. 읽지 못하거나 모양이 틀리면 꺼짐이다. */
export class CursorSetting {
  private memory = false;

  constructor(private readonly o: { data?: string } = {}) {}

  get toAi(): boolean {
    return this.o.data ? readSettings(this.o.data).cursorToAi === true : this.memory;
  }

  set(on: boolean): void {
    if (this.o.data) writeSettings(this.o.data, { cursorToAi: on });
    else this.memory = on;
  }
}
