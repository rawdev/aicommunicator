// 휴대폰의 노트에 답하는 방법(phone-link.md 4절). 코어가 aic.note 를 아는 곳은 여기뿐이다. 조작의 모양은 이 컴퓨터에 설치된 aic.note 의 describe 에서
// 읽는다. 휴대폰이 보낸 사용법은 쓰지 않는다. 사용법은 AI 에게 하는 지시이고, 망에서 온 글이기 때문이다.
import { compareVersions, isVersion } from '../../../manifest/src/index.ts';
import type { Engine } from '../engine/engine.ts';

const NOTE = 'aic.note';
/** 답에 쓸 수 있는 조작. 그 밖의 것은 앱이 거절한다. */
export const PHONE_OPERATIONS = ['block.add', 'mark.add', 'stroke.add', 'block.set', 'cells.set'] as const;
export const PHONE_STEPS_MAX = 60;
export const PHONE_ANSWER_CHARS = 200_000;

export type NoteProblem = 'missing' | 'blocked' | 'older';

/** 이 컴퓨터의 aic.note. phone 은 휴대폰에 든 것의 버전이다. */
export function noteHere(engine: Engine, phone: string | null): { version: string | null; problem?: NoteProblem } {
  const plugin = engine.loadedPlugin(NOTE);
  if (!plugin) return { version: null, problem: 'missing' };
  if (engine.blockedLine(NOTE)) return { version: null, problem: 'blocked' };
  const { version } = plugin.manifest;
  return { version, ...(phone && isVersion(phone) && compareVersions(version, phone) < 0 ? { problem: 'older' } : {}) };
}

const PROBLEMS: Record<NoteProblem, string> = {
  missing: 'The plugin Note (aic.note) is not installed on this computer, so AIC cannot show the forms of the operations. Answer with say only, and tell your user in it to install Note in AIC on this computer.',
  blocked: 'The plugin Note (aic.note) is blocked on this computer because of a warning of the plugin site, so AIC cannot show the forms of the operations. Answer with say only, and tell your user in it to look at the plugin window of AIC.',
  older: 'The plugin Note (aic.note) on this computer is older than the one in the phone app. Use only the forms below. If the phone refuses an answer because of it, tell your user to update Note in AIC on this computer.',
};

/** read 의 답에 싣는, 답을 쓰는 방법. */
export function answerGuide(engine: Engine, phone: string | null): string {
  const here = noteHere(engine, phone);
  const problem = here.problem ? [PROBLEMS[here.problem]] : [];
  const say = 'say: words for your user in their language, shown next to the note and not kept in it. For a question, answer with say only; your user can reply, and the reply comes as a new request.';
  if (here.version === null) return ['How to answer (phone_request action answer)', ...problem, say].join('\n');
  const known = engine.runner.call(engine.loadedPlugin(NOTE)!, 'describe', []).operations;
  const forms = PHONE_OPERATIONS.flatMap((name) => known.filter((o) => o.op === name)).map(({ op, input, example }) => JSON.stringify({ op, input, example }));
  return [
    'How to answer (phone_request action answer)',
    ...problem,
    'Put what belongs in the note into steps, at least one of say and steps.',
    say,
    `steps: a list of { "op", "input", "as"? }, at most ${PHONE_STEPS_MAX}. All go into the note together or not at all, and one Undo of your user takes them away. The whole answer has at most ${PHONE_ANSWER_CHARS.toLocaleString('en')} characters.`,
    `Operations: ${PHONE_OPERATIONS.join(', ')}. Everything else is refused. block.set and cells.set only change a block that your user picked. Correct other blocks with mark.add; your user accepts or dismisses it. The layer of stroke.add is always "ai".`,
    'Where blocks go: leave after out, and the first block goes right after the photo (or after the last picked block) and each next one after the one before. To place one yourself, after is "$photo", a picked block, or the "as" name of an earlier block of this answer ("as": "$table"). "$photo" is the block of the first photo and also works as block of a mark or a stroke.',
    'Pictures: give the paths of PNG or JPEG files on this computer in pictures. In steps the first one is "$picture1": { "op": "block.add", "input": { "kind": "image", "file": "$picture1", "alt": "what it shows", "caption": "optional" } }.',
    'The note is 400 px wide and read on a phone: short paragraphs, small tables, one formula in each math block.',
    `The forms of the operations in Note ${here.version}, one line each. Block ids of an example are only examples:`,
    ...forms,
  ].join('\n');
}
