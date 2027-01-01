// 모의 AI가 만드는 예시. 실제 설계창에서는 AI가 문서에 기록한 내용만 보인다.
import { flatten, type Routine, type Step, type Worker } from '@aic/protocol/routine';
export type Language = 'ko' | 'en';
export type Part = Worker['part'];
export type Task = Extract<Step, { do: 'task' }>;
export const labels = (lang: Language) => (ko: string, en: string) => (lang === 'ko' ? ko : en);
export function unique(prefix: string, used: string[]): string {
  let i = 1;
  while (used.includes(prefix + i)) i++;
  return prefix + i;
}
export const newKey = (d: Routine, prefix: string) =>
  unique(prefix, [...flatten(d.steps).map((s) => s.key), ...d.vars.map((v) => v.name)]);
export function addRole(d: Routine, part: Part, lang: Language): Worker {
  const t = labels(lang);
  const name = {
    work: t('담당자', 'Worker'),
    evaluate: t('검토 담당', 'Reviewer'),
    loop: t('반복 판단', 'Loop judge'),
    record: t('기록 담당', 'Recorder'),
  }[part];
  const role: Worker = {
    key: unique(
      'role',
      d.roles.map((r) => r.key),
    ),
    name: unique(
      name + ' ',
      d.roles.map((r) => r.name),
    ),
    part,
    about: {
      work: t('맡은 일을 처리하고 결과를 정리합니다.', 'Complete the task and report the result.'),
      evaluate: t('앞 단계의 결과를 기준에 맞춰 평가합니다.', 'Review the previous result against the criteria.'),
      loop: t('각 바퀴가 끝나면 조건을 확인합니다.', 'Check the conditions at the end of each lap.'),
      record: t('받은 결과를 마크다운 문서로 정리합니다.', 'Write the results as Markdown.'),
    }[part],
    ai: { mode: 'background', engine: 'claude' },
  };
  if (part === 'record')
    role.permissions = { save: { reason: t('결과를 마크다운 파일로 남깁니다.', 'Keep the result as a Markdown file.'), how: 'new' } };
  d.roles.push(role);
  return role;
}
export function task(d: Routine, role: Worker, lang: Language): Task {
  const t = labels(lang);
  return {
    key: newKey(d, 'task'),
    do: 'task',
    role: role.key,
    title: role.name,
    does: role.about,
    uses: [],
    gives: role.part === 'record' ? t('마크다운 파일', 'Markdown file') : t('작업 결과', 'Result'),
  };
}
export function makeLoop(d: Routine): Extract<Step, { do: 'loop' }> {
  return {
    key: newKey(d, 'loop'),
    title: 'Review the result',
    do: 'loop',
    role: addRole(d, 'loop', 'en').key,
    inside: [],
    conditions: [{ key: 'c1', text: 'Three sources are included' }],
    after: 'stop',
    laps: 5,
  };
}
export function makeRoutine(key: string, lang: Language): Routine {
  const t = labels(lang);
  const d: Routine = {
    key,
    title: t('회사별 소식 정리', 'Company news briefs'),
    goal: t(
      '회사마다 최신 소식을 찾고 출처를 대조해 짧은 글로 정리합니다.',
      'Find the latest news for each company, check sources and write a short brief.',
    ),
    vars: [],
    steps: [],
    start: { by: 'person' },
    roles: [
      {
        key: 'lead',
        part: 'lead',
        name: t('진행 AI', 'Lead AI'),
        about: t('역할을 나누고 순서와 종료 조건을 설계합니다.', 'Plan the roles, sequence and finish conditions.'),
      },
    ],
  };
  const each = t('회사들', 'companies'),
    item = t('회사', 'company');
  d.vars = [
    { name: each, type: 'list', first: [t('가온전자', 'Acme'), t('다온산업', 'Beacon')] },
    { name: item, type: 'text' },
  ];
  const find = addRole(d, 'work', lang);
  find.name = t('소식 찾기', 'Find news');
  find.about = t(
    '이번 회사의 최근 소식을 찾고 날짜와 원문 주소를 수집합니다.',
    'Collect recent news with publication dates and source links.',
  );
  find.permissions = {
    webSearch: { reason: t('회사별 최신 소식을 찾습니다.', 'Find the latest company news.') },
    webFetch: { reason: t('기사의 날짜와 내용을 확인합니다.', 'Verify article dates and details.') },
  };
  const compare = addRole(d, 'work', lang);
  compare.name = t('출처 대조', 'Check sources');
  compare.about = t(
    '같은 사건을 다룬 기사를 묶고 출처가 일치하는 사실만 남깁니다.',
    'Group articles about the same event and retain verified facts.',
  );
  compare.ai = { mode: 'existing', engine: 'codex' };
  const writer = addRole(d, 'work', lang);
  writer.name = t('소식 쓰기', 'Write a brief');
  writer.about = t(
    '확인한 사실을 세 문장으로 적고 원문 주소를 덧붙입니다.',
    'Write three sentences about verified facts and include source links.',
  );
  writer.ai = { mode: 'new', engine: 'claude' };
  d.steps = [
    {
      do: 'for',
      key: 'perCompany',
      title: t('회사마다 반복', 'For each company'),
      each,
      as: item,
      laps: 10,
      inside: [
        { ...task(d, find, lang), key: 'find', uses: [item], gives: t('날짜와 출처가 있는 기사 목록', 'Dated articles with sources') },
        {
          ...task(d, compare, lang),
          key: 'check',
          uses: [item, 'find'],
          gives: t('확인한 사실과 원문 주소', 'Facts and source links'),
        },
        { ...task(d, writer, lang), key: 'write', uses: [item, 'check'], gives: t('회사별 소식과 출처', 'Company brief and sources') },
      ],
    },
  ];
  return d;
}

// 병렬 작업과 조건, 반복을 함께 그리는 설계. 같은 화면에서 긴 이름과 열 수 변경도 시험한다.
export function makeDeskRoutine(key: string): Routine {
  const d = makeRoutine(key, 'ko');
  d.title = '반도체 6개사 주간 브리핑';
  d.roles = d.roles.slice(0, 1);
  d.vars[0].first = ['다온전자', '이음소재', '가온반도체', '새빛장비', '누리회로', '한결테크'];
  d.vars.push({ name: '재확인필요', type: 'yesno' }, { name: '검증자료', type: 'text' });
  const missions = {
    filings: '이번 주 공시에서 투자 금액과 증설 계획을 찾습니다.',
    press: '생산량을 다룬 기사와 발표 날짜를 모읍니다.',
    past: '지난주 보고서에서 비교할 수치를 찾습니다.',
    dedup: '같은 발표를 인용한 기사를 하나로 묶습니다.',
    trace: '기사의 근거를 공시 원문과 대조합니다.',
    numbers: '기사와 공시의 월 생산량이 같은지 확인합니다.',
    verify: '공시 원문에서 현재 생산량과 증설 후 목표를 구분합니다.',
    confirm: '수치가 일치하는 출처를 확정합니다.',
    write: '확인한 수치와 변경 사항을 세 문장으로 씁니다.',
    edit: '초안의 수치와 출처가 맞는지 검토합니다.',
    save: '검토한 기사를 회사별 마크다운 파일로 남깁니다.',
  };
  const job = (
    id: keyof typeof missions, name: string, engine: Worker['ai']['engine'], mode: Worker['ai']['mode'],
    uses: string[], part: Part = 'work',
  ): Task => {
    const role = addRole(d, part, 'ko');
    role.name = name;
    role.about = missions[id];
    role.ai = { mode, engine };
    if (id === 'filings') role.permissions = { webSearch: { reason: '회사의 공시를 찾습니다.' } };
    if (id === 'past') role.permissions = { readFolder: { reason: '지난주 보고서와 비교합니다.' } };
    if (id === 'verify') {
      role.permissions = { webFetch: { reason: '공시 첨부 자료에서 월 생산량을 확인합니다.' } };
    }
    return { ...task(d, role, 'ko'), key: id, uses };
  };
  const loop = d.steps[0] as Extract<Step, { do: 'for' }>;
  loop.laps = 6;
  loop.inside = [
    {
      do: 'together', key: 'gather', title: '동시 수집',
      inside: [
        job('filings', '공시 수집', 'claude', 'background', ['회사']),
        job('press', '기사 수집', 'codex', 'existing', ['회사']),
        job('past', '지난주 자료 확인', 'codex', 'background', ['회사']),
      ],
    },
    job('dedup', '중복 보도 정리', 'claude', 'new', ['filings', 'press', 'past']),
    job('trace', '출처 대조', 'codex', 'existing', ['dedup'], 'evaluate'),
    { ...job('numbers', '수치 검증', 'claude', 'background', ['trace'], 'evaluate'), sets: ['재확인필요'] },
    {
      do: 'if', key: 'mismatch', title: '수치가 다른가요?',
      when: [{ var: '재확인필요', is: '=', to: true }],
      then: [{ ...job('verify', '원문 재확인', 'claude', 'background', ['numbers']), sets: ['검증자료'] }],
      else: [{ ...job('confirm', '기존 근거 확정', 'codex', 'existing', ['trace'], 'evaluate'), sets: ['검증자료'] }],
    },
    job('write', '기사 초안 작성', 'claude', 'new', ['회사', '검증자료']),
    job('edit', '최종 검토', 'codex', 'existing', ['write'], 'evaluate'),
    job('save', '보고서 저장', 'codex', 'background', ['edit'], 'record'),
  ];
  return d;
}
