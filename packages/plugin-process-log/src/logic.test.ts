// 작업 과정 기록의 조작과 검사, AI 읽기, 생성(docs/ko/plugins/aiakiv-process-log.md 3절). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkDeterministic } from '@aic/plugin-sdk';
import type { GenerationStartOk } from '@aic/protocol';
import { checkForRegistry, checkManifest, checkMessageTable } from '../../manifest/src/index.ts';
import { Generations, pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { processLog, pluginDir } from './load.ts';

type Content = { title: string; decided: string; why?: string; code?: string; order: number };
const content = async (w: World, id: string, who: 'ai' | 'human' = 'ai') =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w[who].participant)).get(id)?.content)) as Content | undefined;
/** 읽기 글에서 플러그인이 쓴 부분. 그 앞의 머리 줄과 뒤의 메모함, 내 변경 목록은 코어가 붙인다. */
const logText = async (w: World, who: 'ai' | 'human' = 'ai', scope?: string | string[]) =>
  (await w.reads.readConcept(w[who], scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text
    .split('A missing section means none)\n\n')[1]
    .split('\n\nMemo box')[0]
    .replace(/ \*/g, '');
const order = async (w: World) => {
  const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
  return [...view.values()].filter((r) => r.type === 'log').sort((a, b) => (a.content as Content).order - (b.content as Content).order).map((r) => r.id);
};

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'log.add', as: '$저장', input: { title: '저장은 SQLite 한 파일로', decided: '작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다.', why: '설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다.' } },
      { op: 'log.add', as: '$백업', input: { title: '백업 명령', decided: '백업은 파일을 복사해서 한다.', code: 'cp data/aic.sqlite backup/aic.sqlite' } },
      { op: 'log.add', as: '$이름', input: { title: '작업 이름 규칙', decided: '작업 이름은 사람이 정한다.' } },
    ]),
  );
  return { ...r.ids, rev: r.revision, summary: r.summary } as Record<string, string> & { rev: string };
}

test('manifest 는 검사를 지나고, describe 의 id 와 버전이 manifest 와 같으며 AiAkiv 를 바깥 도구로 밝힌다', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  assert.equal(checkManifest(manifest), null);
  assert.equal(checkForRegistry(manifest), null);
  assert.deepEqual(manifest.requires.external, [{
    name: 'AiAkiv', kind: 'mcp', account: 'free', install: false,
    note: 'To send write-ups to AiAkiv, press [Connect AiAkiv] at the top of this screen, log in, and choose the project',
    connect: { connection: 'aiakiv', url: 'https://mcp.aiakiv.com/aic', title: 'AiAkiv', messages: 'link/aiakiv-messages.json' },
  }]);
  // connect 가 가리키는 메시지 표는 플러그인 폴더에 있고 코어의 검사를 통과한다(032 44.2절)
  assert.equal(checkMessageTable(fs.readFileSync(path.join(pluginDir, 'link', 'aiakiv-messages.json'))).ok, true);
  const d = runner.call(processLog, 'describe', []);
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
  assert.deepEqual(d.operations.map((o) => o.op), ['log.add', 'log.update', 'log.edit', 'log.move', 'log.remove', 'log.markSent']);
  // aiGuide 에 3.1절과 2절의 흐름이 있다
  for (const word of ['Decide with the person what to keep', 'one decision per memo', 'what, why and what to do next', 'Do not copy the conversation', 'secrets (keys, tokens, passwords)', 'language the person uses', 'begin_generation', 'finish_generation', 'read_link', 'send_artifact', 'update_representation', 'apply', 'propose_switch', 'go back to the instance you were working in', 'Two different requests: writing a memo here and saving to AiAkiv', 'Never tell the person a memo is saved to AiAkiv until the send succeeded', 'Do not use an AiAkiv memory tool', 'call log.markSent', 'Do not mark memos when the send failed', '[Save unsent memos to AiAkiv]', 'options.entities', 'the same spelling as earlier records', '[Connect AiAkiv]', 'Never ask the person for keys, tokens or passwords', '[Change] in the AiAkiv bar', 'read_selection', 'Read this screen as text with read_concept', 'read_image and read_content do not apply']) {
    assert.ok(d.aiGuide.includes(word), word);
  }
  // 사람에게 보이는 한국어 글에 줄표와 가운뎃점을 쓰지 않는다
  const html = fs.readFileSync(path.join(pluginDir, 'ui', 'index.html'), 'utf8');
  for (const [what, t] of [['manifest', JSON.stringify(manifest)], ['describe', JSON.stringify(d)], ['ui', html]] as const) assert.doesNotMatch(t, /[—·]/, what);
});

test('log.add: id 앞 글자 lg, 칸은 제목과 정한 것과 순서이고 빈 선택 칸은 두지 않으며, 요약에 새 id 가 있다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  assert.deepEqual([s.$저장, s.$백업, s.$이름], ['lg1', 'lg2', 'lg3']);
  assert.deepEqual(await content(w, s.$저장), { title: '저장은 SQLite 한 파일로', decided: '작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다.', why: '설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다.', order: 1024 });
  assert.deepEqual(Object.keys((await content(w, s.$이름))!), ['title', 'decided', 'order']);
  assert.equal((await content(w, s.$백업))!.code, 'cp data/aic.sqlite backup/aic.sqlite');
  assert.match(s.summary, /^Added memo \(lg1\): 저장은 SQLite 한 파일로\. Added memo \(lg2\): 백업 명령\. Added memo \(lg3\): 작업 이름 규칙\.$/);
  // 빈 선택 칸, null 은 두지 않는다. 줄바꿈은 LF 로 맞추고 코드의 들여쓰기는 지킨다
  const r = ok(await w.apply(w.human, s.rev, [{ op: 'log.add', as: '$새', input: { title: '  들여쓰기  ', decided: '첫 줄\r\n둘째 줄\r\n', why: '   ', code: '\n\n    indented()\r\n  next()  \n\n' } }]));
  assert.deepEqual(await content(w, r.ids.$새, 'human'), { title: '들여쓰기', decided: '첫 줄\n둘째 줄', code: '    indented()\n  next()', order: 4096 });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('입력을 믿지 않는다: 칸마다 모양과 길이를 확인해 고치는 방법을 적어 거절하고, 요청 전체가 저장되지 않는다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const add = (input: unknown) => w.apply(w.ai, s.rev, [{ op: 'log.add', input: input as Record<string, unknown> }]);
  const cases: Array<[string, unknown, RegExp]> = [
    ['제목 없음', { decided: '정함' }, /log\.add needs title/],
    ['정한 것 없음', { title: '제목' }, /log\.add needs decided/],
    ['빈 제목', { title: '  ', decided: '정함' }, /title is empty/],
    ['제목이 null', { title: null, decided: '정함' }, /cannot be cleared/],
    ['제목이 숫자', { title: 3, decided: '정함' }, /must be text\. It was a number/],
    ['정한 것이 목록', { title: '제목', decided: ['하나'] }, /It was a list/],
    ['까닭이 객체', { title: '제목', decided: '정함', why: { a: 1 } }, /why must be text/],
    ['제목에 줄바꿈', { title: '첫\n둘', decided: '정함' }, /Write title on one line/],
    ['모르는 칸', { title: '제목', decided: '정함', reason: '까닭' }, /unknown fields: reason\. The fields you can use are title, decided, why, code/],
    ['제목 201자', { title: '가'.repeat(201), decided: '정함' }, /title is 201 characters, over the limit of 200\. Shorten the title/],
    ['정한 것 4001자', { title: '제목', decided: '가'.repeat(4001) }, /decided is 4001 characters, over the limit of 4000/],
    ['까닭 4001자', { title: '제목', decided: '정함', why: '가'.repeat(4001) }, /why is 4001 characters/],
    ['코드 20001자', { title: '제목', decided: '정함', code: 'x'.repeat(20001) }, /20001 characters, over the limit of 20000\. Keep only the changed part/],
  ];
  for (const [what, input, reason] of cases) assert.match(fail(await add(input), 'INVALID_INPUT').summary, reason, what);
  // 객체가 아닌 input 은 코어가 먼저 거절하지만, 논리도 던지지 않고 돌려준다
  const plan = runner.call(processLog, 'plan', [{ records: {} }, { op: 'log.add', input: ['제목'] as never }, { tempNames: [], stepIndex: 0 }]);
  assert.deepEqual(plan, { error: 'INVALID_INPUT', summary: 'input must be an object of field names and values' });
  // 한도는 글자(코드 포인트)로 잰다. 그림 글자 200개는 UTF-16 으로 400 이지만 받는다
  ok(await w.apply(w.ai, s.rev, [{ op: 'log.add', input: { title: '😀'.repeat(200), decided: '가'.repeat(4000), why: '나'.repeat(4000), code: 'x'.repeat(20000) } }]));
  // 앞 조작이 맞아도 뒤 조작이 틀리면 아무것도 남지 않는다
  const before = await order(w);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.add', input: { title: '맞음', decided: '맞음' } }, { op: 'log.add', input: { title: '틀림' } }]), 'INVALID_INPUT');
  assert.deepEqual(await order(w), before);
  // 글이 이 요청의 임시 이름과 같으면 코어가 id 로 바꾸므로 받지 않는다
  const f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.add', as: '$a', input: { title: '$a', decided: '정함' } }]), 'INVALID_INPUT');
  assert.match(f.summary, /same as a temporary name/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.add', as: '$b', input: { title: '제목', decided: '정함', code: '$b' } }]), 'INVALID_INPUT');
  // 모르는 조작
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'item.add', input: {} }]), 'INVALID_INPUT').summary, /log\.add, log\.update, log\.edit, log\.move, log\.remove and log\.markSent/);
});

test('log.update: 준 칸만 고치고 why 와 code 는 null 이나 빈 글로 지우며, 바꿀 칸이 없거나 없는 메모면 거절한다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'log.update', input: { log: s.$저장, decided: '데이터는 SQLite 파일 하나에 둔다.', code: 'aic start --data ./data' } }]));
  assert.equal(r.summary, 'Edited memo lg1 (decision, code): 저장은 SQLite 한 파일로.');
  assert.deepEqual(await content(w, s.$저장), { title: '저장은 SQLite 한 파일로', decided: '데이터는 SQLite 파일 하나에 둔다.', why: '설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다.', code: 'aic start --data ./data', order: 1024 });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장, why: null, code: '' } }]));
  assert.deepEqual(Object.keys((await content(w, s.$저장))!), ['title', 'decided', 'order']);
  const same = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장, title: '저장은 SQLite 한 파일로' } }]));
  assert.match(same.summary, /Memo lg1 \(저장은 SQLite 한 파일로\): nothing changed/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장 } }]), 'INVALID_INPUT').summary, /no field to change/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장, decided: null } }]), 'INVALID_INPUT').summary, /cannot be cleared/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: 'lg99', title: '새' } }]), 'TARGET_NOT_FOUND').summary, /Memo lg99 was not found/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { title: '새' } }]), 'INVALID_INPUT').summary, /log needs a memo id/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장, titel: '새' } }]), 'INVALID_INPUT').summary, /unknown fields: titel/);
  // 같은 요청에서 더한 메모를 임시 이름으로 고친다
  const made = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'log.add', as: '$n', input: { title: '새 메모', decided: '처음' } },
    { op: 'log.update', input: { log: '$n', decided: '고침' } },
  ]));
  assert.equal((await content(w, made.ids.$n))!.decided, '고침');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

/** 줄마다 "step N" 인 코드. */
const steps = (n: number) => Array.from({ length: n }, (_, i) => `step ${i + 1}`).join('\n');

test('log.edit: 칸 하나의 찾은 곳만 차례대로 바꾸고, 요약에는 바뀐 곳의 짧은 글만 있다. 범위 읽기의 글을 그대로 find 에 쓸 수 있다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const code = `${steps(60)}\n# marker\n${steps(60)}`;
  ok(await w.apply(w.ai, s.rev, [{ op: 'log.update', input: { log: s.$백업, code } }]));
  const edit = async (input: Record<string, unknown>) => w.apply(w.ai, await w.latest(), [{ op: 'log.edit', input }]);

  const r = ok(await edit({ log: s.$백업, field: 'code', edits: [{ find: '# marker', replace: '# changed marker' }] }));
  assert.match(r.summary, /^Edited memo lg2 \(code\): 1 edit: "\.\.\.[^"]*step 60⏎# changed marker⏎step 1⏎[^"]*\.\.\."\.$/);
  assert.ok(r.summary.length < 200, r.summary);
  assert.ok(!r.summary.includes('step 30'), '칸 전체를 요약에 넣지 않는다');
  assert.equal((await content(w, s.$백업))!.code, code.replace('# marker', '# changed marker'));

  // 차례대로 적용하고(둘째는 첫째가 만든 글을 찾는다), all 은 모든 곳을 바꾸며 그 수를 적는다
  const many = ok(await edit({ log: s.$백업, field: 'code', edits: [{ find: 'changed marker', replace: 'edited marker' }, { find: '# edited', replace: '# final' }, { find: 'step 7\n', replace: 'step seven\n', all: true }] }));
  assert.match(many.summary, /^Edited memo lg2 \(code\): 3 edits: "[^"]*# edited marker[^"]*"; "[^"]*# final marker[^"]*"; "[^"]*step seven[^"]*" \(2 places\)\.$/);
  assert.equal((await content(w, s.$백업))!.code, code.replace('# marker', '# final marker').split('step 7\n').join('step seven\n'));

  // 범위를 준 읽기의 정한 것을 그대로 find 에 넣으면 맞는다. 다른 칸은 그대로다
  const full = await logText(w, 'ai', s.$저장);
  const decided = full.split('\nDecision:\n')[1].split('\nReason:')[0];
  ok(await edit({ log: s.$저장, field: 'decided', edits: [{ find: decided, replace: `${decided} 백업은 따로 한다.` }] }));
  assert.deepEqual(await content(w, s.$저장), { title: '저장은 SQLite 한 파일로', decided: '작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다. 백업은 따로 한다.', why: '설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다.', order: 1024 });
  // 정한 것의 이름으로 요약에 적는다(decided 는 decision, why 는 reason)
  assert.match(ok(await edit({ log: s.$저장, field: 'why', edits: [{ find: '바로', replace: '곧바로' }] })).summary, /^Edited memo lg1 \(reason\): 1 edit: "[^"]*곧바로[^"]*"\.$/);
  // 받은 글의 CRLF 는 LF 로 읽는다. 제목도 고칠 수 있다
  ok(await edit({ log: s.$백업, field: 'code', edits: [{ find: '# final marker\r\nstep 1\r\n', replace: '# final marker\r\nstep one\r\n' }] }));
  assert.ok((await content(w, s.$백업))!.code!.includes('\n# final marker\nstep one\nstep 2\n'));
  ok(await edit({ log: s.$이름, field: 'title', edits: [{ find: '규칙', replace: '원칙' }] }));
  assert.equal((await content(w, s.$이름))!.title, '작업 이름 원칙');
  // 같은 요청에서 더한 메모를 임시 이름으로 고친다
  const made = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'log.add', as: '$n', input: { title: '새 메모', decided: '처음 정한 것' } },
    { op: 'log.edit', input: { log: '$n', field: 'decided', edits: [{ find: '처음', replace: '고쳐' }] } },
  ]));
  assert.equal((await content(w, made.ids.$n))!.decided, '고쳐 정한 것');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('log.edit: 맞는 곳이 없거나 여럿이면 아무것도 바꾸지 않고, 결과는 log.update 와 같은 검사와 한도를 지난다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const edit = async (input: Record<string, unknown>) => w.apply(w.ai, await w.latest(), [{ op: 'log.edit', input }]);
  const before = await content(w, s.$저장);
  const none = fail(await edit({ log: s.$저장, field: 'decided', edits: [{ find: 'SQLite', replace: 'sqlite' }, { find: '없는 글', replace: 'x' }] }), 'INVALID_INPUT');
  assert.match(none.summary, /^edits\[1\]: find matches no place \(0 matches\)\. Edits apply in order[^]*Read memo lg1 again with its id in the scope of read_concept[^]*Nothing was changed$/);
  const two = fail(await edit({ log: s.$백업, field: 'code', edits: [{ find: 'aic.sqlite', replace: 'x' }] }), 'INVALID_INPUT');
  assert.match(two.summary, /^edits\[0\]: find matches 2 places\.[^]*all: true[^]*Nothing was changed$/);
  assert.deepEqual(await content(w, s.$저장), before, '실패한 요청은 앞의 맞은 고침도 남기지 않는다');

  const cases: Array<[string, Record<string, unknown>, string, RegExp]> = [
    ['칸 없음', { log: s.$저장, edits: [{ find: 'a', replace: 'b' }] }, 'INVALID_INPUT', /log\.edit needs field, one of title, decided, why, code/],
    ['모르는 칸 이름', { log: s.$저장, field: 'reason', edits: [{ find: 'a', replace: 'b' }] }, 'INVALID_INPUT', /needs field/],
    ['모르는 입력 칸', { log: s.$저장, field: 'why', text: 'x', edits: [{ find: 'a', replace: 'b' }] }, 'INVALID_INPUT', /log\.edit has unknown fields: text/],
    ['빈 edits', { log: s.$저장, field: 'why', edits: [] }, 'INVALID_INPUT', /edits must be a non-empty list/],
    ['다른 도구의 칸 이름', { log: s.$저장, field: 'why', edits: [{ old_string: 'a', new_string: 'b' }] }, 'INVALID_INPUT', /unknown fields: old_string, new_string/],
    ['빈 find', { log: s.$저장, field: 'why', edits: [{ find: '', replace: 'b' }] }, 'INVALID_INPUT', /find is empty/],
    ['없는 칸 글', { log: s.$이름, field: 'why', edits: [{ find: 'a', replace: 'b' }] }, 'INVALID_INPUT', /Memo lg3 has no why to edit\. Write it with log\.update/],
    ['없는 메모', { log: 'lg99', field: 'why', edits: [{ find: 'a', replace: 'b' }] }, 'TARGET_NOT_FOUND', /Memo lg99 was not found/],
    ['정한 것 한도', { log: s.$저장, field: 'decided', edits: [{ find: '둔다.', replace: '가'.repeat(4000) }] }, 'INVALID_INPUT', /^After the edits: decided is \d+ characters, over the limit of 4000\.[^]*Nothing was changed$/],
    ['정한 것을 비움', { log: s.$저장, field: 'decided', edits: [{ find: '작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다.', replace: '' }] }, 'INVALID_INPUT', /^After the edits: decided is empty/],
    ['제목에 줄바꿈', { log: s.$저장, field: 'title', edits: [{ find: '한 파일로', replace: '한\n파일로' }] }, 'INVALID_INPUT', /After the edits: Write title on one line/],
  ];
  for (const [what, input, code, reason] of cases) assert.match(fail(await edit(input), code).summary, reason, what);
  assert.deepEqual(await content(w, s.$저장), before);
  // 코드는 20,000자까지 받는다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$백업, code: `${'x'.repeat(19990)}\nEND` } }]));
  assert.match(fail(await edit({ log: s.$백업, field: 'code', edits: [{ find: 'END', replace: 'E'.repeat(10) }] }), 'INVALID_INPUT').summary, /over the limit of 20000/);
  ok(await edit({ log: s.$백업, field: 'code', edits: [{ find: 'END', replace: 'E'.repeat(9) }] }));
  // 까닭과 코드를 모두 지우면 log.update 처럼 그 칸이 없어진다
  ok(await edit({ log: s.$저장, field: 'why', edits: [{ find: '설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다.', replace: '' }] }));
  assert.deepEqual(Object.keys((await content(w, s.$저장))!), ['title', 'decided', 'order']);
  // 다듬은 결과가 지금과 같으면 바뀐 것이 없다
  assert.match(ok(await edit({ log: s.$이름, field: 'decided', edits: [{ find: '정한다.', replace: '정한다.  ' }] })).summary, /^Memo lg3 \(작업 이름 규칙\): nothing changed\.$/);
});

test('log.edit: 보낸 메모의 칸을 고치면 log.update 처럼 보낸 뒤 고침이 된다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'log.markSent', input: { logs: [s.$저장], representation: 'r-1a2b' } }]));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.edit', input: { log: s.$저장, field: 'decided', edits: [{ find: '하나에', replace: '한 개에' }] } }]));
  assert.deepEqual((await content(w, s.$저장) as Content & { sent?: unknown }).sent, { to: 'AiAkiv', representation: 'r-1a2b', changed: true });
});

test('log.move: 대개 옮긴 메모 하나만 바뀌고, 사이에 자리가 없으면 모두 다시 매기며 차례는 그대로다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const [a, b, c] = [s.$저장, s.$백업, s.$이름];
  const front = ok(await w.apply(w.ai, s.rev, [{ op: 'log.move', input: { log: c, after: null } }]));
  assert.equal(front.summary, 'Moved memo (lg3 작업 이름 규칙): to the top.');
  assert.deepEqual(await order(w), [c, a, b]);
  assert.equal((await content(w, c))!.order, 0);
  const back = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: c } }]));
  assert.match(back.summary, /to the end/);
  assert.deepEqual(await order(w), [a, b, c]);
  const mid = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: c, after: a } }]));
  assert.match(mid.summary, /after lg1/);
  assert.deepEqual(await order(w), [a, c, b]);
  // 한 번 옮길 때 바뀐 것은 그 메모 하나다
  const touched = async (rev: string) => ((await w.reads.readHistory(w.ai, rev)) as { changes: Array<{ record: string; position: { moved?: boolean } | null }> }).changes;
  assert.deepEqual((await touched(mid.revision)).map((x) => [x.record, x.position?.moved ?? false]), [[c, true]]);
  // 같은 틈으로 계속 넣으면 자리가 떨어지고, 그때 모두 다시 매긴다. 차례는 늘 맞고 다시 매긴 메모는 옮긴 것으로 적지 않는다
  const sizes: number[] = [];
  for (let i = 1; i <= 11; i += 1) {
    const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: i % 2 ? b : c, after: a } }]));
    const changes = await touched(r.revision);
    sizes.push(changes.length);
    if (changes.length > 1) assert.deepEqual(changes.filter((x) => x.position?.moved).map((x) => x.record), [i % 2 ? b : c]);
    assert.deepEqual(await order(w), i % 2 ? [a, b, c] : [a, c, b], `옮김 ${i}`);
  }
  assert.deepEqual(sizes, [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1], '열 번째에 자리가 떨어져 다시 매긴다');
  assert.deepEqual(await Promise.all([a, b, c].map(async (id) => (await content(w, id))!.order)), [1024, 1536, 2048]);
  // 이미 그 자리면 바꾸지 않는다
  const still = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: a, after: null } }]));
  assert.match(still.summary, /is already at the top/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: a, after: a } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: a, after: 'lg99' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: a, after: 3 } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('log.remove 는 그 메모만 지우고, 지운 메모는 고치거나 옮기지 못한다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'log.remove', input: { log: s.$백업 } }]));
  assert.equal(r.summary, 'Removed memo (lg2): 백업 명령.');
  assert.deepEqual(await order(w), [s.$저장, s.$이름]);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$백업, title: '다시' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.remove', input: { log: s.$백업 } }]), 'TARGET_NOT_FOUND');
  // 새 메모는 맨 뒤에 붙는다
  const n = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.add', as: '$n', input: { title: '새', decided: '새' } }]));
  assert.deepEqual(await order(w), [s.$저장, s.$이름, n.ids.$n]);
});

test('describe 의 조작 예는 그대로 보내면 된다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  await sample(w);
  const d = runner.call(processLog, 'describe', []);
  for (const o of d.operations) {
    if (!o.example) continue;
    ok(await w.apply(w.ai, await w.latest(), o.example as never));
  }
});

test('읽기: 전체는 메모마다 id, 순서, 제목, 칸의 앞부분이고, scope 로 고르면 그 메모 전체다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  assert.match(await logText(w), /^There are no process memos\. Talk with the person and write what you agree to keep with log\.add\.$/);
  const s = await sample(w);
  const long = `${'긴 까닭 '.repeat(40)}끝`;
  ok(await w.apply(w.ai, s.rev, [{ op: 'log.update', input: { log: s.$이름, why: long, code: 'a\nb\nc' } }]));
  const all = await logText(w);
  assert.match(all, /^3 process memos, in list order from the top/);
  assert.match(all, /\n1\. \(lg1\) 저장은 SQLite 한 파일로\n   AiAkiv: not sent to AiAkiv\n   Decision: 작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다\.\n   Reason: 설치할 서버가 없어야 개인 컴퓨터에서 바로 켤 수 있다\.\n2\. \(lg2\) 백업 명령\n   AiAkiv: not sent to AiAkiv\n   Decision: 백업은 파일을 복사해서 한다\.\n   Code, 1 line: cp data\/aic\.sqlite backup\/aic\.sqlite\n3\. \(lg3\) 작업 이름 규칙/);
  assert.match(all, /   Reason: (긴 까닭 ){24}\.\.\. \(201 characters in all\)\n   Code, 3 lines: a b c$/);
  assert.doesNotMatch(all, /끝/, '전체 읽기에는 앞부분만 나온다');
  assert.match((await w.reads.readConcept(w.ai, { target: s.$이름 })).text, /Read memos lg3 in full\n/);
  assert.equal(await logText(w, 'ai', s.$이름), `Read 1 of 3 process memos in full\n\nMemo (lg3), number 3 in the list\nAiAkiv: not sent to AiAkiv\nTitle: 작업 이름 규칙\nDecision:\n작업 이름은 사람이 정한다.\nReason:\n${long}\nCode:\n\`\`\`\na\nb\nc\n\`\`\``);
  // 여럿을 고르면 목록의 차례로 다 적는다
  const two = await logText(w, 'ai', [s.$이름, s.$저장]);
  assert.match(two, /^Read 2 of 3 process memos in full\n\nMemo \(lg1\), number 1 in the list\nAiAkiv: not sent to AiAkiv\nTitle: 저장은 SQLite 한 파일로\n[^]*\n\nMemo \(lg3\), number 3 in the list\n/);
  assert.doesNotMatch(two, /백업 명령/);
  // 코드에 ``` 가 있으면 울타리를 더 길게 한다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$백업, code: 'echo ```' } }]));
  assert.match(await logText(w, 'ai', s.$백업), /Code:\n````\necho ```\n````/);
  assert.match(await logText(w, 'ai', s.$백업), /Reason: not written/);
  await assert.rejects(w.reads.readConcept(w.ai, { target: 'lg99' }), (e: { code?: string }) => e.code === 'TARGET_NOT_FOUND');
  assert.ok(checkDeterministic(() => runner.call(processLog, 'project', [{ records: {} }, null, []]), JSON.stringify));
  // 아직 공통 history 에 들지 않은 내 변경에는 * 가 붙는다
  assert.match((await w.reads.readConcept(w.ai)).text, /1\. \(lg1\) \* 저장은/);
});

const gens = (w: World) => new Generations(w.engine, w.reads);
let n = 0;
const begin = (w: World, scope: string[] | null, medium = 'text') =>
  gens(w).begin(w.ai, { requestId: `g${(n += 1)}`, base: w.first, scope, medium } as never);
const started = (r: Awaited<ReturnType<typeof begin>>) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as GenerationStartOk;
};

test('생성: scope 의 메모마다 구간 하나이고 열쇠는 메모 id, 이름은 제목이다. 재료에 메모 전체와 쓰는 규칙이 있다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  // 목록의 차례로 구간을 낸다
  const g = started(await gens(w).begin(w.ai, { requestId: 'g-a', base: s.rev, scope: [s.$이름, s.$저장], medium: 'text' }));
  assert.deepEqual(g.sections, [{ key: s.$저장, label: '저장은 SQLite 한 파일로' }, { key: s.$이름, label: '작업 이름 규칙' }]);
  assert.match(g.material, /Write a write-up from 2 process memos\./);
  // 규칙은 영어지만 기록 글은 사람이 쓰는 언어로 쓴다는 줄이 맨 앞에 있다
  assert.match(g.material, /Rules for writing the write-up\n- Write it in the language the person uses with you[^\n]*does not mean the write-up should be in English\.\n- Write one section for each memo\. In each section, write what was decided, why it was decided that way, and what to do next/);
  assert.match(g.material, /Do not copy the conversation/);
  assert.match(g.material, /secrets \(keys, tokens, passwords\)/);
  assert.match(g.material, /Memo \(lg1\)\nTitle: 저장은 SQLite 한 파일로\nDecision:\n작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다\.\nReason:\n설치할 서버가 없어야/);
  assert.doesNotMatch(g.material, /백업 명령/, 'scope 밖의 메모는 재료에 없다');
  // 본문을 넣으면 결과물이 되고 대응의 이름은 제목이다
  const f = await gens(w).finish(w.ai, { generation: g.generation, body: `<<${s.$저장}>>\n무엇을: SQLite 파일 하나.\n왜: 서버 없이 켠다.\n\n<<${s.$이름}>>\n작업 이름은 사람이 정한다.` });
  assert.equal(f.ok, true, JSON.stringify(f));
  const a = await gens(w).readArtifact(w.human, (f as { artifact: string }).artifact);
  assert.deepEqual(a.mapping.map((m) => [m.key, m.label]), [[s.$저장, '저장은 SQLite 한 파일로'], [s.$이름, '작업 이름 규칙']]);
  assert.deepEqual(a.changes?.scenes.map((x) => x.state), ['same', 'same']);
  // 옮기기만 하면 메모가 바뀐 것이 아니다. 칸을 고치면 바뀐 것이다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: s.$백업, after: null } }]));
  assert.deepEqual((await gens(w).readArtifact(w.human, a.id)).changes?.scenes.map((x) => x.state), ['same', 'same']);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$이름, why: '사람이 부르는 이름이라서.' } }]));
  assert.deepEqual((await gens(w).readArtifact(w.human, a.id)).changes?.scenes.map((x) => x.state), ['same', 'changed']);
  // 결과물 글에서 고른 구간의 메모가 후보다
  const at = a.mapping[1];
  const sel = await gens(w).select(w.human, { artifact: a.id, start: at.start, end: at.start + 4, text: a.text.slice(at.start, at.start + 4) });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  const read = await gens(w).readSelection(w.ai);
  assert.deepEqual(read.candidates, [{ id: s.$이름, label: 'Memo lg3: 작업 이름 규칙', why: "The selected text is in this memo's section" }]);
});

test('생성: scope 를 빼면 전체이고, 메모가 없거나 글이 아닌 매체거나 메모가 아닌 id 면 고치는 방법을 적어 거절한다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  assert.match(fail(await begin(w, null), 'INVALID_STATE').summary, /There are no process memos to keep\. .*log\.add first/);
  const s = await sample(w);
  const g = started(await gens(w).begin(w.ai, { requestId: 'g-all', base: s.rev, scope: null, medium: 'text' }));
  assert.deepEqual(g.sections.map((x) => x.key), [s.$저장, s.$백업, s.$이름]);
  fail(await gens(w).begin(w.ai, { requestId: 'g-none', base: s.rev, scope: ['lg99'], medium: 'text' }), 'TARGET_NOT_FOUND');
  // 매체와 메모가 아닌 것은 논리를 바로 불러 본다(코어는 text 말고는 부르기 전에 거절한다)
  const state = { records: { lg1: { id: 'lg1', type: 'log', owner: 'p1', content: { title: '제목', decided: '정함', order: 1024 } } } };
  assert.equal((runner.call(processLog, 'prepareGeneration', [state, { targets: null }, 'image']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  const odd = { records: { ...state.records, x1: { id: 'x1', type: 'other', owner: 'p1', content: {} } } };
  assert.match((runner.call(processLog, 'prepareGeneration', [odd, { targets: ['x1'] }, 'text']) as { summary: string }).summary, /scope takes memo ids/);
  assert.ok(checkDeterministic(() => runner.call(processLog, 'prepareGeneration', [state, { targets: null }, 'text']), JSON.stringify));
  assert.deepEqual(runner.call(processLog, 'interpretSelection', [state, { text: '아무 글', targets: [] }]), { candidates: [] });
  assert.deepEqual(runner.call(processLog, 'resolveTarget', [state, { id: 'lg1' }]), { found: true, label: 'Memo lg1: 제목' });
  assert.deepEqual(runner.call(processLog, 'resolveTarget', [state, { id: 'lg9' }]), { found: false });
});

test('validate 는 내용의 모양이 틀린 메모를 거절한다', () => {
  const rec = (c: unknown, type = 'log') => ({ records: { lg1: { id: 'lg1', type, owner: 'p1', content: c } } });
  const check = (c: unknown, type?: string) => runner.call(processLog, 'validate', [rec(c, type), ['lg1']]);
  assert.deepEqual(check({ title: '제목', decided: '정함', order: 1 }), []);
  assert.deepEqual(check({ title: '제목', decided: '정함', why: '까닭', code: 'x', order: -5 }), []);
  assert.deepEqual(check({ title: '제목', decided: '정함', order: 1, sent: { to: 'AiAkiv', representation: 'r-1', at: '20:58', changed: true } }), []);
  const bad: Array<[unknown, RegExp, string?]> = [
    [{ title: '', decided: '정함', order: 1 }, /title must be text that is not empty/],
    [{ title: '제목', order: 1 }, /decided/],
    [{ title: '제목', decided: '정함', why: '', order: 1 }, /why/],
    [{ title: '제목', decided: '정함', order: 1.5 }, /order must be an integer/],
    [{ title: '제목', decided: '정함', order: '1' }, /order must be an integer/],
    [{ title: '제\n목', decided: '정함', order: 1 }, /one line/],
    [{ title: '제목', decided: '정함', order: 1, extra: true }, /unknown fields: extra/],
    [{ title: '제목', decided: '정함', order: 1, sent: 'r-1' }, /sent must be an object/],
    [{ title: '제목', decided: '정함', order: 1, sent: { to: 'AiAkiv' } }, /sent\.representation/],
    [{ title: '제목', decided: '정함', order: 1, sent: { to: 'AiAkiv', representation: 'r-1', changed: false } }, /sent\.changed/],
    [{ title: '제목', decided: '정함', order: 1, sent: { to: 'AiAkiv', representation: 'r-1', by: 'x' } }, /sent has unknown fields: by/],
    [{ title: '가'.repeat(201), decided: '정함', order: 1 }, /limit of 200 characters/],
    [[], /not an object/],
    [{ title: '제목', decided: '정함', order: 1 }, /type node, which this screen does not have/, 'node'],
  ];
  for (const [c, reason, type] of bad) {
    const v = check(c, type);
    assert.equal(v.length, 1, JSON.stringify(c));
    assert.equal(v[0].level, 'error');
    assert.match(v[0].message, reason);
  }
  assert.deepEqual(runner.call(processLog, 'extractRefs', [{ id: 'lg1', type: 'log', owner: 'p1', content: { title: '제목', decided: '정함', order: 1 } }]), []);
});

test('describeSelection: 화면이 고른 메모를 차례, 제목, 칸의 앞부분으로 적고, 지워진 메모는 gone 에 넣으며 모양이 틀리면 거절한다', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  const st = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
  const describe = (selection: unknown, current?: string) => runner.call(processLog, 'describeSelection' as 'describe', [st, { selection, redrawn: null, ...(current ? { current } : {}) }] as unknown as []) as any;
  const sel = (logs: string[], labels?: Record<string, string>) => ({ format: 'aic.process-log/selection-1', rev: s.rev, logs, ...(labels ? { labels } : {}) });

  const two = describe(sel([s.$백업, s.$저장]));
  assert.deepEqual(two.targets, [s.$백업, s.$저장]);
  assert.deepEqual(two.gone, []);
  assert.ok(two.text.startsWith(`Revision when selected: ${s.rev}.\n`), two.text);
  assert.match(two.text, /Selected memos \(2\):/);
  assert.ok(two.text.includes(`- (${s.$백업}) number 2 in the list: 백업 명령\n  AiAkiv: not sent to AiAkiv\n  Decision: 백업은 파일을 복사해서 한다.\n  Code, 1 line: cp data/aic.sqlite backup/aic.sqlite\n`), two.text);
  assert.ok(two.text.includes(`- (${s.$저장}) number 1 in the list: 저장은 SQLite 한 파일로\n  AiAkiv: not sent to AiAkiv\n  Decision: 작업 데이터는 데이터 폴더의 SQLite 파일 하나에 둔다.\n  Reason: 설치할 서버가`), two.text);
  assert.ok(two.text.indexOf(s.$백업) < two.text.indexOf(`(${s.$저장})`), '고른 차례대로 적는다');
  assert.match(two.text, /give its memo id in the scope of read_concept/);

  const later = describe(sel(['lg99'], { lg99: '옛 메모' }), 'h99');
  assert.deepEqual(later.targets, []);
  assert.deepEqual(later.gone, ['lg99']);
  assert.match(later.text, /Something changed after that \(now h99\)/);
  assert.match(later.text, /- \(lg99\) 옛 메모 \(removed since\)/);

  const none = describe(sel([]));
  assert.match(none.text, /No memo is selected\. The words are about the whole process log \(3 process memos\)\./);

  for (const bad of [null, {}, { format: 'x' }, { ...sel([]), rev: 3 }, { ...sel([]), logs: 'lg1' }, { ...sel([]), logs: [1] }, { ...sel([]), labels: [] }, sel(Array.from({ length: 201 }, (_, i) => `lg${i}`))]) {
    assert.equal(describe(bad).error, 'INVALID_INPUT', JSON.stringify(bad).slice(0, 80));
  }
  assert.ok(checkDeterministic(() => describe(sel([s.$저장])), (v) => JSON.stringify(v)));
  await w.storage.close();
});

test('log.markSent: 보낸 메모에 표시를 적고, 고치면 보낸 뒤 고침이 되며, 다시 적으면 꺼진다. 표시는 생성 재료를 바꾸지 않는다(0.1.9)', async () => {
  const w = await world('sqlite::memory:', [processLog]);
  const s = await sample(w);
  // 결과물을 만든 뒤 표시를 적어도 결과물의 메모는 바뀐 것이 아니다
  const g = started(await gens(w).begin(w.ai, { requestId: 'g-m', base: s.rev, scope: [s.$저장, s.$백업], medium: 'text' }));
  const f = await gens(w).finish(w.ai, { generation: g.generation, body: `<<${s.$저장}>>\nSQLite.\n\n<<${s.$백업}>>\n복사.` });
  assert.equal(f.ok, true, JSON.stringify(f));
  const marked = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.markSent', input: { logs: [s.$저장, s.$백업, s.$저장], representation: 'r-1a2b', at: '2026-12-01 20:58' } }]));
  assert.match(marked.summary, /^Marked 2 memos as saved to AiAkiv \(r-1a2b\): lg1, lg2\.$/);
  assert.deepEqual((await content(w, s.$저장) as Content & { sent?: unknown }).sent, { to: 'AiAkiv', representation: 'r-1a2b', at: '2026-12-01 20:58' });
  assert.deepEqual((await gens(w).readArtifact(w.human, (f as { artifact: string }).artifact)).changes?.scenes.map((x) => x.state), ['same', 'same']);
  let all = await logText(w);
  assert.match(all, /Marks from log\.markSent: 2 saved, 0 edited after saving, 1 not sent to AiAkiv\./);
  assert.match(all, /These memos are kept in this AIC work only/);
  assert.match(all, /1\. \(lg1\) 저장은 SQLite 한 파일로\n   AiAkiv: saved \(AiAkiv, r-1a2b, 2026-12-01 20:58\)\n/);
  // 옮기기는 표시를 그대로 둔다. 칸을 고치면 보낸 뒤 고침이다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.move', input: { log: s.$저장 } }]));
  assert.deepEqual((await content(w, s.$저장) as Content & { sent?: unknown }).sent, { to: 'AiAkiv', representation: 'r-1a2b', at: '2026-12-01 20:58' });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$저장, why: '서버가 없어서.' } }]));
  assert.deepEqual((await content(w, s.$저장) as Content & { sent?: unknown }).sent, { to: 'AiAkiv', representation: 'r-1a2b', at: '2026-12-01 20:58', changed: true });
  // 바뀐 것이 없는 고침은 표시를 그대로 둔다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.update', input: { log: s.$백업, title: '백업 명령' } }]));
  assert.equal(((await content(w, s.$백업)) as Content & { sent?: { changed?: true } }).sent?.changed, undefined);
  all = await logText(w);
  assert.match(all, /1 saved, 1 edited after saving, 1 not sent/);
  assert.match(all, /AiAkiv: edited after it was saved \(AiAkiv, r-1a2b, 2026-12-01 20:58\)/);
  // 다시 보내고 적으면 꺼진다. at 을 빼면 at 이 없다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.markSent', input: { logs: [s.$저장], representation: 'r-1a2b' } }]));
  assert.deepEqual((await content(w, s.$저장) as Content & { sent?: unknown }).sent, { to: 'AiAkiv', representation: 'r-1a2b' });
  // representation null 은 잘못 적은 표시를 지운다
  const cleared = ok(await w.apply(w.ai, await w.latest(), [{ op: 'log.markSent', input: { logs: [s.$백업, s.$이름], representation: null } }]));
  assert.match(cleared.summary, /Cleared the sent mark of 1 memo: lg2/);
  assert.equal(((await content(w, s.$백업)) as Content & { sent?: unknown }).sent, undefined);
  // 입력 거절
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ representation: 'r-1' }, /needs logs/],
    [{ logs: [], representation: 'r-1' }, /needs logs/],
    [{ logs: ['lg99'], representation: 'r-1' }, /Memo lg99 was not found/],
    [{ logs: [s.$저장] }, /needs representation/],
    [{ logs: [s.$저장], representation: '' }, /representation must be text/],
    [{ logs: [s.$저장], representation: 'r\n1' }, /one line/],
    [{ logs: [s.$저장], representation: 'r'.repeat(101) }, /limit of 100/],
    [{ logs: [s.$저장], representation: 'r-1', at: 5 }, /at must be text or be left out/],
    [{ logs: [s.$저장], representation: 'r-1', by: 'x' }, /unknown fields: by/],
  ];
  for (const [input, reason] of bad) {
    const r = fail(await w.apply(w.ai, await w.latest(), [{ op: 'log.markSent', input }]), /lg99/.test(JSON.stringify(input)) ? 'TARGET_NOT_FOUND' : 'INVALID_INPUT');
    assert.match(r.summary, reason, JSON.stringify(input));
  }
});
