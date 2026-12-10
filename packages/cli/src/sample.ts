// aic export-sample 의 일(037 5.2절). 켜진 코어의 호스트 API 에서 사람 키로 작업의 history 를 예제(aic-sample/1)로 받아 파일로
// 쓴다. 지울 것(참여자 이름, 연결 정의, 인증 값, 비밀값)은 코어의 내보내기가 뺀다. 035 4절의 방식대로 인자를 읽지 않고 프로세스를
// 끝내지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { charCount, checkSample, SAMPLE_MAX_CHARS, type SampleFile } from '../../manifest/src/index.ts';

export interface ExportedSample {
  file: string;
  /** 파일의 글자 수. 예제 하나의 한도와 견준다. */
  chars: number;
  revisions: number;
  plugins: string[];
  /** 파일은 썼지만 pack 이나 등록 사이트가 거절할 까닭. */
  warnings: string[];
}

/** 켜진 코어에서 예제를 받는다. 코어가 거절하면 그 까닭으로 던진다. */
export async function fetchSample(url: string, key: string, document: string): Promise<SampleFile> {
  const res = await fetch(`${url}/api/documents/${encodeURIComponent(document)}/sample`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000) });
  if (res.status === 401) throw new Error('The core did not accept the connection ID. Check that keys.json in the data folder belongs to this core');
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; sample?: SampleFile; summary?: string; error?: string };
  if (!res.ok || body.ok !== true || !body.sample) throw new Error(`Could not export the sample: ${body.summary ?? body.error ?? `the core answered ${res.status}`}`);
  return body.sample;
}

/** 예제를 파일로 쓴다. 폴더가 없으면 만들고, 있는 파일은 덮어쓴다. 한도를 넘거나 모양이 틀려도 쓰고 주의로 알린다. */
export function writeSample(out: string, sample: SampleFile): ExportedSample {
  const text = `${JSON.stringify(sample, null, 1)}\n`;
  const chars = charCount(text);
  const warnings: string[] = [];
  if (chars > SAMPLE_MAX_CHARS) {
    warnings.push(`The sample file is over ${SAMPLE_MAX_CHARS.toLocaleString('en-US')} characters (${chars.toLocaleString('en-US')} characters). aic plugin pack and the registry site will reject it. Make it again from a smaller work`);
  }
  const problem = checkSample(sample);
  if (problem) warnings.push(`The sample has the wrong shape: ${problem}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  return { file: out, chars, revisions: sample.revisions.length, plugins: sample.plugins.map((p) => `${p.package} ${p.version}`), warnings };
}
