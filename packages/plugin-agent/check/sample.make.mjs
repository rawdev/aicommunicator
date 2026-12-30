// AI Agents 의 예제(계획 하나를 처음부터 끝까지, 한 번 되돌아간 뒤 통과)를 실제 코어로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-agent/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 와 포트 0 으로 켠다. 글과 이름은 예제로 지은 것이고, 글쓴이와 차례는 코어가 turn 요청에 주는 모양 그대로
// Engine.apply 의 문맥에 준다. 실제 차례(깨우기, [시작])는 tests/e2e/agent.test.ts 가 본다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, pluginSnapshot } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { fetchSample, writeSample } from '../../cli/src/sample.ts';
import { askOf, LEAD, member, PERSON } from './plans.mjs';

const PLAN = {
  title: 'Welcome email for the Brightfield library app',
  goal: 'One welcome email of about 150 words that a new member reads in a minute, with the opening hours and the loan rules right.',
  rules: 'Plain English. Only the facts in the library brief.',
  roles: [
    { name: 'Lead', about: 'Leads the plan and writes the conclusion.', part: 'lead' },
    { name: 'Writer', about: 'Writes the email.', part: 'work' },
    { name: 'Reader', about: 'Reads it as a new member who has never been to the library.', part: 'work' },
    { name: 'Judge', about: 'Checks the facts and the goal.', part: 'evaluate' },
  ],
  steps: [
    { key: 'draft', role: 'Writer', kind: 'write', title: 'Write the email', gets: 'The library brief', gives: 'The email', done: 'About 150 words, every fact from the brief' },
    { key: 'read', role: 'Reader', kind: 'check', title: 'Read as a new member', gets: 'The email', gives: 'Passed, or what is unclear', done: 'Every sentence is read once', needs: ['draft'], back: { to: 'draft', times: 1 } },
    { key: 'facts', role: 'Judge', kind: 'check', title: 'Check hours and rules', gets: 'The email and the brief', gives: 'Each fact with right or wrong', done: 'Every fact is compared with the brief', needs: ['draft'] },
    { key: 'final', role: 'Judge', kind: 'check', title: 'Final evaluation', gets: 'The email and the two checks', gives: 'Passed, or what to fix', done: 'Every done condition and the goal are checked', needs: ['read', 'facts'], back: { to: 'draft', times: 1 } },
  ],
};
const MEMBERS = ['Writer', 'Reader', 'Judge'];
const WORDS = 'Have three AI chats write the welcome email for the library app: one writes, one reads it as a new member, one checks the facts.';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const server = await startCoreServer({ engine, auth, plugins, port: 0, language: 'en' });
try {
  const { documentId } = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Library welcome email', plugin: 'aic.agent' });
  let n = 0;
  const latest = () => storage.transaction(documentId, async (t) => t.latestRevision());
  const act = async (writer, turn, steps, words) => {
    const participant = writer.kind === 'human' ? HUMAN_ID : AI_ID;
    const r = await engine.apply({ documentId, participant, tool: { name: 'check' }, writer, ...(turn ? { turn } : {}) }, { requestId: `s-${(n += 1)}`, base: await latest(), steps, ...(words ? { humanWords: words } : {}) });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const say = (text, more = {}) => ({ op: 'run.say', input: { plan: 'pl1', text, ...more } });
  const give = (to) => ({ do: 'give', to, members: MEMBERS });
  const next = async () => {
    const snap = await storage.transaction(documentId, async (t) => pluginSnapshot(await engine.history.view(t, AI_ID)));
    return runner.call(plugin, 'project', [snap, null, []]).text;
  };
  const writer = member('Writer', 'Codex');
  const reader = member('Reader', 'Claude Code');
  const judge = member('Judge', 'Codex');

  await act(LEAD, null, [{ op: 'plan.write', as: '$p', input: PLAN }], WORDS);
  await act(LEAD, askOf(await next()), [say('Here is the plan. Writer writes the email from the brief. Reader and Judge check it at the same time, and Judge makes the final evaluation. Brief: the library is open Monday to Saturday, 9 to 18. A member borrows up to 5 books for 3 weeks and can extend once online.')], WORDS);
  await act(writer, { do: 'answer' }, [say('Subject: Welcome to Brightfield Library. Hello, and welcome! Your card is ready. We are open Monday to Saturday, 9 to 18. You can borrow up to 5 books at a time, for 3 weeks, and extend a loan once in the app. Renewal happens through the member portal under the loans tab. See you soon!', { step: 'draft', outcome: 'done' })]);
  await act(LEAD, give(['Reader', 'Judge']), [say('Reader and Judge, please check the email at the same time.')]);
  await act(reader, { do: 'answer' }, [say('Unclear for a new member: "Renewal happens through the member portal under the loans tab" names a portal and a tab that the email never explains, and it says the same as the sentence before. Drop it or say "in the app, under My loans".', { step: 'read', outcome: 'problems' })]);
  await act(judge, { do: 'answer' }, [say('Facts: opening days right, hours right, 5 books right, 3 weeks right, one extension right. Nothing wrong.', { step: 'facts', outcome: 'done' })]);
  const op = await act(PERSON, null, [{ op: 'opinion.add', as: '$o', input: { plan: 'pl1', steps: ['draft'], text: 'Please end with where to ask for help: the desk on the ground floor.' } }]);
  await act(LEAD, give(['Writer']), [say('Back to step 1 once. Writer, remove the sentence about the portal, as Reader found, and end with where to ask for help, as the person asked.', { opinions: [op.ids.$o] })]);
  await act(writer, { do: 'answer' }, [say('Subject: Welcome to Brightfield Library. Hello, and welcome! Your card is ready. We are open Monday to Saturday, 9 to 18. You can borrow up to 5 books at a time, for 3 weeks, and extend a loan once in the app under My loans. If you need help, ask at the desk on the ground floor. See you soon!', { step: 'draft', outcome: 'done' })]);
  await act(LEAD, give(['Reader', 'Judge']), [say('The email changed. Please check it again.')]);
  await act(reader, { do: 'answer' }, [say('Clear now. Every sentence tells a new member something they can do.', { step: 'read', outcome: 'done' })]);
  await act(judge, { do: 'answer' }, [say('Facts are still right. The desk is in the brief too.', { step: 'facts', outcome: 'done' })]);
  await act(LEAD, give(['Judge']), [say('Judge, please make the final evaluation against the goal.')]);
  await act(judge, { do: 'answer' }, [say('Passed. About 70 words, so shorter than 150, but it reads in under a minute and has every fact. The goal asks for a one minute read, so I accept it.', { step: 'final', outcome: 'done' })]);
  assert.match(await next(), /^Next: finish/m);
  await act(LEAD, { do: 'finish', result: { answer: 'The welcome email is ready and checked.' } }, [say('Done. The welcome email passed the final evaluation after one round back. Whether to send it is your decision.')]);

  const out = path.join(pluginDir, 'samples', 'library-email.json');
  const r = writeSample(out, await fetchSample(server.url, humanKey, documentId));
  console.log(`library-email: ${r.chars} characters, ${r.revisions} revisions${r.warnings.length ? `, warnings: ${r.warnings.join(' / ')}` : ''}`);
  assert.deepEqual(r.warnings, []);
} catch (e) {
  console.error(`Failed: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  await server.close();
  await storage.close();
}
process.exit(process.exitCode ?? 0);
