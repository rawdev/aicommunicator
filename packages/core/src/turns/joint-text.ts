// 함께 작업(joint-work.md)에서 AI 에게 가는 글. 사람이 허락한 폴더와 명령, 이 차례에 할 일, 빠진 것과 다음에 보낼 것을 적은 거절이다. 주제와 다른 AI 의 글은 넣지
// 않는다. 토론의 글은 text.ts 에 있고, make 가 없는 토론에는 이 파일의 글이 하나도 가지 않는다.
/** The form of a request without the fields that cannot be used: no changed without a folder, no ran without commands. */
export function jointForm(text: string, j: { folder?: string; commands?: string[] }): string {
  const form = j.folder ? text : text.replaceAll(' changed: [paths],', '');
  return j.commands?.length ? form : form.replaceAll(', ran?: [{ command, exit }]', '').replaceAll(' ran?,', '');
}
export const JOINT_ASK = '{ do: "ask", ...the fields of a discussion, make: { folder?, commands?: [texts] } }';
export const JOINT_GIVE = '{ do: "give", to: [names], task: "make" | "check", changed: [paths], ran?: [{ command, exit }], check?: "ok" | "problems" | "not_checked" }';
export const JOINT_MADE = '{ do: "answer", changed: [paths], ran?: [{ command, exit }] }';
export const JOINT_CHECKED = '{ do: "answer", check: "ok" | "problems" | "not_checked", ran?: [{ command, exit }], agree? }';
export const JOINT_FINISH = '{ do: "finish", changed: [paths], check?, ran?, result: { answer, aside?, unchecked? } }';

/** Replaces TURN_RULES.all[2] in a joint work. */
export const JOINT_TOOLS = 'Do only what is under Allowed. Only a turn to make changes, or the turn of the leading chat, lets you change something. Never commit, push, install, publish or send, and never get around a permission question of your app: write what you could not do as not done.';
export const JOINT_MEMBER = [
  'With a turn to make: do the part you were given, whole and nothing beside it, then answer once with what you changed and why.',
  'With a turn to check: change nothing. Read the real files and screens, not only the text about them, and run the allowed commands that fit. Name each problem with its place. "ok" only if you looked and found none.',
];
/** Replaces TURN_RULES.member[0] in a joint work. */
export const JOINT_AWAY = 'If a text moves away from the first saying, say so once and quote the words it goes against. Still change only the part you were given.';
export const JOINT_CONTROL = [
  'Split the work into small parts. Give one part to one chat with task "make", then let another chat check it with task "check". You can also make or check a part yourself in your turn. A chat never checks its own change. If a chat cannot work in the folder, make the part yourself and let that chat check it by reading if it can.',
  'Say in your text exactly what to do or to check. After problems, give the repair as a new "make", then have it checked again.',
  'Finish when the last change is checked. If something stays unchecked or broken, say what in result.unchecked. Your user reads the result later, so write what changed and where.',
];

export interface JointTurn { folder?: string; commands?: string[]; task?: 'make' | 'check'; change: number; by?: string }

export function jointAllowed(j: JointTurn): string {
  return [
    'Allowed by your user',
    j.folder ? `- Edit files in ${j.folder} and below it` : '- Edit no files outside AIC',
    ...(j.commands?.length ? ['- Run these commands, one on each line:', ...j.commands.map((c) => `    ${c}`)] : ['- Run no commands besides those of AIC']),
    '- Change the screens of this AIC work',
  ].join('\n');
}

const FILES = 'Edit only if that folder is the folder of this chat or inside it (it may show under another path). ';
const RUNS = 'Run the commands only if this chat is open in exactly that folder. ';
const CANNOT = 'What you cannot do, say in your text and hand the turn on. Edit with the file editing tool of your app, not with a shell.';
const COMMANDS = 'Run each allowed command exactly as written, alone in one call: no cd before it, nothing joined to it, no other options; the tool gives you the exit code.';
const LOOK = 'For looking around use the reading and search tools of your app. Only if it has none, use single shell commands that just read and need no permission (such as rg or cat). A command that makes your app ask your user, who is away, stops the joint work there.';
const SCREENS = 'To change a screen, read it with read_concept and its instance, then use apply_operation WITHOUT turn and with that instance. Take the base_revision from the last answer.';
const SEE = 'Read each changed screen with read_concept and its instance.';
/** 도구를 부르지 않고 오래 일하면 조용한 것으로 보여 빠진다. 토론, 함께 작업, 백그라운드 참가자가 모두 받는다(rawdev 2026-12-26). */
export const LONG_WORK = 'In long work, such as searching, calculating or making something, call read_changes with doing about every 10 minutes, so AIC knows that you go on.';

export function jointHow(j: JointTurn, control: boolean): string {
  const makes = control || j.task === 'make';
  const runs = j.commands?.length ? RUNS : '';
  return [
    ...(j.folder ? [makes ? `${FILES}${runs}${CANNOT}` : `${runs}If you cannot read that folder, answer with check "not_checked" and say so.`] : []),
    ...(j.commands?.length ? [COMMANDS] : []),
    LOOK,
    makes ? SCREENS : SEE,
    LONG_WORK,
  ].join(' ');
}

const who = (j: JointTurn) => (j.by ? `"${j.by}"` : 'someone AIC cannot name');
/** 누가 만들었는지 모르면 적지 않는다. 블록의 줄이 사람인지를 말한다. */
const byWhom = (j: JointTurn) => (j.by ? `, by "${j.by}"` : '');

/** The line that says what this turn is. */
export function jointTask(j: JointTurn, control: boolean): string {
  if (control) {
    return j.change === 0
      ? 'You lead this joint work. Nothing has changed yet. Make the first part yourself, or give it to one chat with task "make", or have the present state checked with task "check".'
      : `You lead this joint work. The last change is number ${j.change}${byWhom(j)}. Decide what comes next: a part to make, a check, or the end.`;
  }
  if (j.task === 'make') return 'Your turn is to MAKE a change: the part the leading chat gives you in its last text.';
  return j.change === 0
    ? 'Your turn is to CHECK the present files and screens; nothing has changed yet in this joint work. Change nothing.'
    : `Your turn is to CHECK change ${j.change}${byWhom(j)}. Change nothing.`;
}

/** A maker sent its text in result with steps [] in a trial, so this stands right behind the form. */
const STEPS = 'The text itself goes into steps, with the operation of that screen (describe_document of that instance gives the forms); turn only carries the report.';

export function jointSend(j: JointTurn, control: boolean): string {
  const f = (form: string) => jointForm(form, j);
  const paths = j.folder ? ' changed lists every file you changed, added or deleted, relative to the folder, [] if none.' : '';
  if (control) return `turn ${f(JOINT_GIVE)} gives the next turn, turn ${f(JOINT_FINISH)} ends the work.${paths} ${STEPS}`;
  return `${j.task === 'make' ? `turn ${f(JOINT_MADE)}.${paths}` : `turn ${f(JOINT_CHECKED)}.`} ${STEPS}`;
}

/** The first line of the wake text of a joint work, after the line "it is your turn". */
export const JOINT_STARTED = 'Your user started this joint work on the AIC screen, so doing your part is what they asked of you.';
/** Replaces the reminder line when wake is more than 1. */
export const JOINT_REMINDER = 'This is a reminder. If you are still working on this turn, go on. If you wait for your user, do not wait: do what is allowed, write the rest as not done, and hand the turn on.';

/** What changed in the last change. */
export interface JointLast { change: number; files: readonly string[]; more: number; screens: ReadonlyArray<{ title: string; id?: string }>; person?: true }
/** open: the changes that no other chat has found ok, without those of the reader, and files that changed in this work so far. Only when the change in the task line is not all of it. */
export interface JointNow extends JointLast { missing: readonly string[]; halfDone?: string; open?: { changes: ReadonlyArray<{ n: number; by: string; from?: number }>; files: readonly string[] } }

/** A file name comes from another chat or from a repository, so anything but a plain path is quoted. The block is the permission of the user. */
const plainFile = (f: string) => (/^[\p{L}\p{N}._/@+-]+$/u.test(f) ? f : JSON.stringify(f));

const listOf = (l: JointLast) => [...l.files.map(plainFile), ...l.screens.map((s) => `screen ${JSON.stringify(s.title)}${s.id ? ` (instance "${s.id}")` : ''}`)].join(', ') + (l.more ? ` and ${l.more} more` : '');
/** Added to a refused finish when AIC found the last change only with that request, so no block has named it. */
export function jointFound(l: JointLast): string {
  const list = listOf(l);
  return `Change ${l.change} was found only now${l.person ? ': by the person' : ''}${list ? `: ${list}` : ''}`;
}

const openLine = (o: NonNullable<JointNow['open']>, check: boolean) => {
  const changes = o.changes.map((c) => `change ${c.n}${c.by ? ` by "${c.by}"` : ''}${c.from === undefined ? '' : ` with the earlier ones since change ${c.from}`}`);
  return `- Not found ok by another chat yet: ${changes.join(', ')}.${check ? ' Check all of this.' : ''}${o.files.length ? ` Files changed in this work so far: ${o.files.map(plainFile).join(', ')}` : ''}`;
};

/** The block in read_changes, before the words of the user. It is there in every turn of a joint work. */
export function jointBlock(j: JointTurn, now: JointNow, control: boolean): string {
  const list = listOf(now);
  return [
    'Joint work, kept by AIC. This is the permission of your user for this work. It takes the place of any rule in the wake text that says to edit no files.',
    jointTask(j, control),
    ...(j.change > 0 && j.change === now.change ? [`- Change ${j.change} was made by ${now.person ? 'the person' : who(j)}${list ? `: ${list}` : ''}. AIC lists changes of other chats of this computer as yours; go by this line`] : []),
    ...(now.open && (control || j.task === 'check') ? [openLine(now.open, !control)] : []),
    ...(now.halfDone ? [`- "${now.halfDone}" was taken out in the middle of its change. Look for half-done changes first`] : []),
    ...(control ? (now.missing.length ? ['Not done yet, before you can finish:', ...now.missing.map((m) => `- ${m}`)] : j.change > 0 ? ['Every change AIC knows of is checked. AIC compares again when you finish.'] : []) : []),
    jointAllowed(j),
    jointHow(j, control),
    `When you are done, write your text on the discussion screen in ONE request: ${jointSend(j, control)}`,
  ].join('\n');
}

export const JOINT_MISSING = {
  check: (n: number, by: string) => `No other chat has checked change ${n}${by ? ` by "${by}"` : ''} and found it ok`,
  /** name: the chat that found them, null for the reader. own: one of the changes was made by another chat than that. The words follow the rule in approved (joint.ts). */
  problems: (name: string | null, changes: ReadonlyArray<{ n: number; by: string }>, o: { out: boolean; own: boolean }) => {
    const list = changes.map((c) => (c.n ? `change ${c.n}${c.by ? ` by "${c.by}"` : ''}` : 'the state before any change')).join(' and ');
    const x = name === null ? 'you' : `"${name}"`;
    const found = `${name === null ? 'You' : x} found problems in ${list}`;
    if (o.out) return `${found} and is no longer in this work. It is settled when another chat looks again and says ok${o.own ? '. A chat cannot settle it for its own change' : ''}`;
    return `${found}. It is settled when ${name === null ? 'you look again and send check: "ok"' : `${x} looks again and says ok`}, or when a chat changes something and another chat finds that ok${o.own ? `. A chat cannot settle it for its own change, unless ${x} made the new one` : ''}`;
  },
  notRun: (command: string) => `Not run since the last change of files: ${command}`,
  failed: (command: string, exit: number) => `Exit code ${exit}: ${command}`,
  making: (name: string) => `"${name}" still has a turn to make a change`,
} as const;

/** The section "joint_work" of read_tool_guide. */
export const JOINT_GUIDE = `A joint work is a discussion in which the chats also make something: code and other files in one folder, or the screens of this AIC work. The chats take turns: one makes a part, another checks it, the leading chat decides what comes next. Everything about turn in the section apply_operation holds here too, except the rule to edit no files.
- Ask: turn ${JOINT_ASK}. Only when your user asked for real work by several chats. Fill in everything from what they said; they only check it and press Start
  - Write the opening text on a discussion screen (find one in list_plugins and add it with add_instance if the work has none), never on a screen that is to be changed: AIC does not number changes of the discussion screen
  - make: {} is for the screens of this AIC work only
  - make.folder is the full path of the one folder in which files may change: the folder your user named, else the folder this chat works in. All chats that make something must be open in it, so say that to your user. Commands run only in chats opened in exactly this folder
  - make.commands are up to 5 commands, such as the test command of the project, each one line of up to 200 characters, exactly as it is to be run in that folder, without ; & | < > and without cd. Longer steps go into a script of the project. Leave out what installs, publishes, sends or deletes
  - jobs say who makes and who checks. Two chats are enough: one makes, one checks
  - turn { do: "change", make: {...} } replaces make while the request waits; make: null turns it back into a discussion
- Start: to: [name] lets that member make the first part from your opening text; without to you get the first turn, which is right when you make first
- Give: turn ${JOINT_GIVE}. "make" goes to one name, "check" to one or more
- Answer to make: turn ${JOINT_MADE}. Answer to check: turn ${JOINT_CHECKED}
- Finish: turn ${JOINT_FINISH}. AIC refuses it while the last change is not checked by another chat, a check found problems, or an allowed command did not end with 0 after the last change of files. The refusal says what is missing. Do that, or say in unchecked (up to 1000 characters) what stays open, and it is accepted
- changed lists every file you changed, added or deleted, relative to the folder, [] if none; leave it out if there is no folder. ran lists only allowed commands, with the real exit code
- AIC compares the files and screens itself and numbers each change. A check counts for the change it looked at; when something changes later, a new check is needed
- Change other screens with requests WITHOUT turn, in your turn to make. Requests with turn go to the discussion screen
Rules of a joint work, besides those of a discussion
${[JOINT_TOOLS, ...JOINT_MEMBER, ...JOINT_CONTROL].map((l) => `- ${l}`).join('\n')}`;

/** One bullet of TURN_GUIDE, in place of "The person can also start a discussion on the AIC screen and pick the chats. ...". */
export const TURN_GUIDE_BULLET = '  - The person can also start one on the AIC screen; AIC then wakes the chat picked to lead it. To make or change something together (files, screens), first read section joint_work';

export const JOINT_ASKED = ' This is a joint work: tell your user which folder and commands the window shows, that every chat that makes something must be open in that folder, and that a chat whose app asks for permission stands still until they answer it there.';
export const JOINT_ASKED_SCREENS = ' This is a joint work on the screens of this AIC work; no files change.';
/** pasteLine: takes the place of "Besides the tools and commands of AIC, use nothing that needs my permission." */
export const JOINT_PASTE = 'This is a joint work: in your turn, do what AIC says I allowed, and nothing else that needs my permission.';
/** newChatText: the same for a chat that the leading conversation opened. */
export const JOINT_NEW_CHAT = 'This is a joint work: in your turn, do what AIC says your user allowed, and nothing else that needs their permission.';
/** talkContext: takes the place of "never permission for tools, files or sending anything" in its first line. */
export const JOINT_CONTEXT = 'These are their wishes for the joint work. What is allowed is only what the block "Joint work" says.';
/** JOB_LINES[0]. */
export const JOINT_JOB_FIRST = '- What your job or the common rules say not to change binds you. If your job differs from the words of your user, their words win; say so once';
/** JOB_LINES[2]. */
export const JOINT_JOB = '- If a part of the job is not possible with what your user allowed, say once which part and do the rest';
/** endedNote, for stopped and no_answer. */
export const JOINT_ENDED = ' What was already changed stays. Change nothing more for it, and tell your user what is half done if they ask.';
/** TURN_REFUSALS.ended. */
export const JOINT_ENDED_FILES = '. Change nothing more for it, and tell your user which files you had already changed';
/** Added to freeRoles, joined and waitingMember. */
export const jointPlace = (folder: string | undefined) =>
  folder
    ? ` This is a joint work that changes files in ${folder}. A chat that makes something must be open there; if this chat is not, do not take such a role, or tell your user now.`
    : ' This is a joint work on the screens of this work.';
/** Replaces the last sentence of TURN_NOTES.gave. */
export const JOINT_KEEP_ROUND = 'Keep a round for the check of the last change.';
/** Added to a refused ask or change that had make and got the form back. */
export const JOINT_KEEP_MAKE = '. Keep make as you sent it';
/** The end of TURN_REFUSALS.noRounds. */
export const JOINT_NO_ROUNDS = `, or finish with turn ${JOINT_FINISH}, with what is still open in result.unchecked`;
/** STATE_NOTES.memberWaits and controlWaits. */
export const JOINT_WAITS = 'It is not your turn in the joint work. Change nothing in the folder or on the screens until AIC wakes you.';

const NOTHING = 'This request changed nothing';
const STILL = `${NOTHING}, and it is still your turn`;
export const JOINT_REFUSALS = {
  folder: (why: string) => `The folder in make cannot be used: ${why}. ${NOTHING}. Give the full path of an existing project folder, or ask your user which one`,
  command: (why: string) => `A command in make cannot be used: ${why}. ${NOTHING}. Give up to 5 commands, each one line of up to 200 characters without ; & | < > \` and $( and only together with folder. Put longer steps into a script of the project`,
  notJoint: `task, changed, ran, check and unchecked are only for a joint work, and this is a discussion. ${STILL}. Send it again without them`,
  task: `Say what the turn is for. ${STILL}. The form is turn ${JOINT_GIVE}`,
  oneMaker: `Only one chat makes changes at a time, so task "make" goes to one name. ${STILL}. Give it to one, or give task "check" to several`,
  changed: (form: string) => `Say which files you changed, added or deleted, relative to the folder, or changed: [] if none. ${STILL}. The form is turn ${form}`,
  check: `Say what your check found. ${STILL}. The form is turn ${JOINT_CHECKED}`,
  report: (what: string, form: string) => `${what} does not fit this turn. ${STILL}. The form is turn ${form}`,
  path: (path: string, why: string) => `${JSON.stringify(path)} in changed cannot be used: ${why}. ${STILL}. Give paths of files inside the folder. If you changed something outside it, say so in your text and leave it out here`,
  ran: (command: string, list: readonly string[]) => `${JSON.stringify(command)} in ran is not one of the commands your user allowed (${list.map((c) => JSON.stringify(c)).join(', ')}). ${STILL}. Leave it out here and mention it in your text`,
  unchecked: (missing: readonly string[], holds = true, found?: string) => `Not everything is checked yet: ${missing.map((m, i) => `(${i + 1}) ${m}`).join('. ')}. ${found ? `${found}. ` : ''}${holds ? `${STILL}. Do that with turn ${JOINT_GIVE}. If it cannot be done, or no rounds are left, send` : `${NOTHING}. Wait until AIC wakes you, or send`} finish again with result.unchecked: what stays open, and why`,
  wrongScreen: (screen: string, making: boolean) => `A request with turn writes on the discussion screen, instance "${screen}". ${STILL}. ${making ? 'Send changes of other screens in a request without turn first, then your text' : 'Give that instance'}. If that screen was removed, bring it back with restore_instance first`,
  file: (path: string) => `This joint work may not change ${JSON.stringify(path)}, because the file is not in a folder your user allowed for it. ${NOTHING}. Leave the file as it is and say in your text what should be written there`,
  checkOnly: `Your turn is to check, so you change no screen. ${STILL}. Write what should change in your answer`,
  wait: `It is not your turn in the joint work of this AIC work, so you change no screen now. ${NOTHING}. AIC wakes you when it is your turn. If your user asks you for this in the chat, tell them to stop the joint work on the AIC screen first`,
  outside: `A joint work sends nothing to external connections and proposes no screen switch. ${NOTHING}. Write in your text what your user should do later`,
  halted: 'The joint work has ended, so this change was not made. This request changed nothing. If your user asked you in the chat for this change, wait about 10 seconds and send the same request again; otherwise stop here',
  unseen: 'The AIC screen in the browser is from an older version and cannot show what this joint work may change. Nothing was started. Reload the page and check it',
} as const;
