// 제조사 응답의 검사(032 4.1절). 고른 프로토콜 버전의 출력 스키마(성공의 상태별 모양과 오류 모양)와 스키마 밖의 규칙(link-tools.md
// 3.5절)으로 본다. 스키마 검사기는 MCP SDK 클라이언트의 자동 검사와 같은 것이고, 스키마는 제조사가 선언하는 공개 스키마 그대로다.
// 어긋난 응답은 외부가 적용하지 않았다는 증거가 아니다. 부르는 쪽이 결과 불명으로 다룬다. DB 를 모른다.
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { isIdentifier, isLinkError, plainUnknownFields, toolSchemas, type LinkError, type ToolName, type ToolOutputs } from '@aic/link-protocol';
import type { CallOutcome } from './client.ts';

/**
 * 검사한 응답. 성공의 unknownFields 는 AI 에게 이름을 옮겨 적어도 되는 모르는 칸의 자리이고, unknownFieldsHidden 은 이름이 그 모양이 아니라
 * 수만 알리는 모르는 칸이다(032 31.2절). 원문에는 모두 남는다.
 */
export type Checked<T> =
  | { kind: 'success'; value: T; unknownFields: string[]; unknownFieldsHidden: number }
  | { kind: 'error'; value: LinkError }
  | { kind: 'invalid'; problems: string[] };

const validator = new AjvJsonSchemaValidator();
const compiled = new Map<ToolName, (v: unknown) => { valid: boolean; errorMessage?: string }>();

function outputCheck(tool: ToolName) {
  let check = compiled.get(tool);
  if (!check) {
    check = validator.getValidator(toolSchemas(tool).outputSchema) as (v: unknown) => { valid: boolean; errorMessage?: string };
    compiled.set(tool, check);
  }
  return check;
}

/** 받은 결과의 structuredContent. 원문을 남길 때 쓴다. */
export function structuredOf(outcome: CallOutcome): unknown {
  if (outcome.kind !== 'response') return undefined;
  const r = outcome.result as { structuredContent?: unknown } | null;
  return r && typeof r === 'object' ? r.structuredContent : undefined;
}

/**
 * 응답 하나를 검사한다. rules 는 성공 모양에만 거는 스키마 밖의 규칙이다. 오류 응답의 isError 와 오류 모양이 맞지 않는 것,
 * structuredContent 가 없는 것, 도구의 결과 대신 JSON-RPC 오류가 온 것도 어긋난 응답이다.
 */
export function checkResponse<K extends ToolName>(tool: K, outcome: CallOutcome, rules: (value: ToolOutputs[K]) => string[]): Checked<ToolOutputs[K]> {
  if (outcome.kind === 'rpc_error') {
    // JSON-RPC 오류의 글은 제조사의 자유 글이라 까닭에 옮기지 않는다. 원문 blob 에는 남는다(032 31.2절 3번).
    return { kind: 'invalid', problems: [`An MCP error came instead of the tool's result (code ${outcome.code}). Tool errors must come with isError and the error shape`] };
  }
  if (outcome.kind !== 'response') throw new Error('A result that is not a response is not checked');
  const result = outcome.result as { structuredContent?: unknown; isError?: unknown } | null;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { kind: 'invalid', problems: ['The tool\'s result is not an object'] };
  const content = result.structuredContent;
  if (content === undefined || content === null) return { kind: 'invalid', problems: ['There is no structuredContent. The four tools put their results in structuredContent'] };
  const checked = outputCheck(tool)(content);
  if (!checked.valid) return { kind: 'invalid', problems: [`Does not match the output schema of ${tool}: ${checked.errorMessage ?? 'reason unknown'}`] };
  const isError = result.isError === true;
  if (isLinkError(content)) {
    if (!isError) return { kind: 'invalid', problems: ['It has the error shape but isError is not true'] };
    return { kind: 'error', value: content };
  }
  if (isError) return { kind: 'invalid', problems: ['isError is true but it does not have the error shape'] };
  const value = content as ToolOutputs[K];
  const problems = rules(value);
  if (problems.length > 0) return { kind: 'invalid', problems };
  const unknown = plainUnknownFields(tool, value);
  return { kind: 'success', value, unknownFields: unknown.fields, unknownFieldsHidden: unknown.hidden };
}

/**
 * 어긋난 응답에서 외부 id 로 보이는 것. 믿지 않으므로 표현을 만들지 않고 AI 에게 알리기만 한다(032 4.4절). 식별자 모양(보이는 ASCII
 * 128자까지, 빈칸 없음)일 때만 돌려준다. AI 에게 감싸지 않고 가는 값이라 여러 줄 글이나 문장을 옮기지 않기 위해서다.
 */
export function externalIdHint(outcome: CallOutcome): string | undefined {
  const s = structuredOf(outcome) as { representation?: { externalId?: unknown } } | undefined;
  const id = s?.representation?.externalId;
  return isIdentifier(id) ? id : undefined;
}
