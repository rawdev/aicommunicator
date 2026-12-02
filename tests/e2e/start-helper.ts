// create_document 는 작업을 바로 만들지 않고 사람 화면에 선택창을 띄우는 시작할 작업을 연다(032 2.4절 5번). 작업이 필요한 시험은 사람이
// 선택창에서 고른 것처럼 사람 키로 고르고, 예전 create_document 의 응답 모양(documentId, revision, instance)으로 받는다.

/** 예전 create_document 의 응답 모양. 거절이면 ok 가 false 이고 나머지 칸은 거절의 것이다. */
export interface Made {
  ok: boolean;
  documentId: string;
  revision: string;
  instance: string;
  [k: string]: unknown;
}

/**
 * made 는 create_document 의 응답이다. 거절이면 그대로 돌려준다. pick 을 빼면 기본 저장소에 AI 가 정한 이름 그대로 고른다. 이어서 하게
 * 되면(같은 이름의 작업이 있으면) revision 과 instance 가 없다.
 */
export async function choose(url: string, humanKey: string, made: Record<string, unknown>, pick: { storage?: string; title?: string; document?: string } = {}): Promise<Made> {
  if (made.ok !== true || typeof made.start !== 'string') return made as Made;
  const res = await fetch(`${url}/api/starts/${encodeURIComponent(made.start)}/choose`, {
    method: 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: made.title, ...pick }),
  });
  const body = (await res.json()) as { ok: boolean; start?: { status: string; document?: string; revision?: string; instance?: string } };
  if (!body.ok || !body.start) return body as Made;
  const s = body.start;
  return { ok: true, status: s.status, documentId: s.document!, revision: s.revision!, instance: s.instance! };
}
