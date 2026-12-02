// picture.js 의 타입. 계산은 picture.js 에 있다.
import type { SequenceDraw, SequenceWorld } from '@aic/plugin-sdk/sequence';

export interface PictureTask {
  id: string;
  parent: string | null;
  title: string;
  status: 'todo' | 'doing' | 'done';
  /** 그 가지에 붙은 질문 중 답을 기다리는 것의 수. */
  asks: number;
}

export const TP_SIZE: { width: number; height: number };
export function taskPictureParts(tasks: PictureTask[], size?: { width: number; height: number }): { world: SequenceWorld; draw: SequenceDraw };
