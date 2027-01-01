// 토론과 루틴이 공유하는 권한 검사. 제안은 화면에만 쓰고, 허락은 로컬 사용자의 선택으로만 만든다.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { BackgroundApproval, BackgroundEngine, BackgroundPays, BackgroundPermissions, PermissionRequest } from '@aic/protocol';
import { z } from 'zod';
import { AicError } from '../engine/engine.ts';
import { backgroundFolder } from '../turns/joint.ts';

export type BackgroundKind = 'discussion' | 'task' | 'record';

const reason = z.string().trim().min(1).max(500).regex(/^[^\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]+$/u);
const folder = z.string().trim().min(1).max(300);
const how = z.enum(['new', 'append']);
const ask = z.strictObject({ reason });
export const readRequest = z.strictObject({
  webSearch: ask.optional(),
  webFetch: ask.optional(),
  readFolder: z.strictObject({ reason, folder: folder.optional() }).optional(),
});
const recordRequest = z.strictObject({ save: z.strictObject({ reason, folder: folder.optional(), how }) });
const choice = z.strictObject({
  webSearch: z.boolean(), webFetch: z.boolean(), readFolder: folder.optional(),
  save: z.strictObject({ folder, how }).optional(),
});
const approvals = z.array(z.strictObject({ role: z.string().min(1), allow: choice }));
const scope = z.strictObject({
  document: z.string().min(1), owner: z.string().min(1), role: z.string().min(1),
  kind: z.enum(['discussion', 'task', 'record']), engine: z.enum(['claude', 'codex']),
  model: z.string().nullable(), effort: z.string().nullable(),
  account: z.string().nullable(), pays: z.enum(['plan', 'key', 'unknown']),
});
const grant = z.strictObject({ id: z.string().uuid(), scope, allow: choice, folderId: z.string().nullable() });

/** owner는 토론 번호 또는 허락한 루틴의 버전, role은 변경할 수 없는 배정 번호다. */
export type PermissionScope = z.infer<typeof scope>;
export type BackgroundGrant = z.infer<typeof grant>;
export type BackgroundLogin = { account: string | null; pays: BackgroundPays };

export const noPermissions = (): BackgroundPermissions => ({ webSearch: false, webFetch: false });
const invalid = (why: string) => new AicError('INVALID_INPUT', why, 'background_permissions');
const changed = () => new AicError('INVALID_STATE', 'These background permissions no longer match the role. Review the role and its permissions again.', 'turn_changed');

export function permissionRequest(kind: BackgroundKind, raw: unknown): PermissionRequest {
  const parsed = (kind === 'record' ? recordRequest : readRequest).safeParse(raw);
  if (!parsed.success) throw invalid('Propose only permissions this role can use. Supply a short reason for each. Only a routine recorder can request save.');
  return parsed.data;
}

/** 홈과 AIC 데이터 경로 등의 제한은 공동 작업과 동일하다. 임의의 링크를 따라 다른 폴더를 허락하지 않는다. */
export function permissionFolder(raw: string, dataDir: string | null): string {
  const actual = backgroundFolder(raw, dataDir, (why) => `Cannot use this background folder: ${why}`);
  if (actual !== raw) throw new AicError('INVALID_STATE', 'Choose the actual folder shown by the folder check.', 'background_folder_changed');
  return actual;
}

export function checkApprovals(input: unknown, roles: readonly string[]): BackgroundApproval[] {
  if (input === undefined) throw new AicError('INVALID_STATE', 'Reload the screen to choose permissions for each background role.', 'turn_make_unseen');
  const parsed = approvals.safeParse(input);
  if (!parsed.success) throw invalid('Choose permissions for each background role on this computer.');
  const choices = new Map(parsed.data.map((a) => [a.role, a]));
  if (parsed.data.length !== roles.length || choices.size !== roles.length || new Set(roles).size !== roles.length || roles.some((r) => !choices.has(r))) throw changed();
  return roles.map((r) => choices.get(r)!);
}

function compatible(kind: BackgroundKind, engine: BackgroundEngine, allow: BackgroundPermissions): boolean {
  if (kind === 'record') return !!allow.save && !allow.readFolder && !allow.webFetch && !allow.webSearch;
  return !allow.save && (engine !== 'codex' || allow.webFetch === allow.webSearch);
}

export function approveBackground(target: PermissionScope, input: unknown, dataDir: string | null): BackgroundGrant {
  const value = grant.safeParse({ id: randomUUID(), scope: target, allow: input, folderId: null });
  if (!value.success || !compatible(target.kind, target.engine, value.data.allow)) throw invalid('The requested permissions are not supported for this role or program. Codex web search and page reading must be selected together.');
  value.data.folderId = folderIdentity(value.data.allow, dataDir);
  return value.data;
}

function folderIdentity(allow: BackgroundPermissions, dataDir: string | null) {
  const folder = allow.readFolder ?? allow.save?.folder;
  if (!folder) return null;
  // 실제 경로가 같아도 사람이 고른 뒤 디렉터리가 통째로 교체되면 다시 확인한다.
  const actual = permissionFolder(folder, dataDir);
  const s = fs.lstatSync(actual, { bigint: true, throwIfNoEntry: false });
  if (!s?.isDirectory()) throw changed();
  return [s.dev, s.ino, s.birthtimeNs].join('.');
}

/** 손상된 허락은 취소로 읽는다. 옛 토론의 폴더로 되돌아가지 않는다. */
export function storedGrant(raw: unknown): BackgroundGrant | null {
  const value = grant.safeParse(raw);
  return value.success && compatible(value.data.scope.kind, value.data.scope.engine, value.data.allow) ? value.data : null;
}

export function sameApprovedFolder(saved: BackgroundGrant, dataDir: string | null): boolean {
  try {
    return folderIdentity(saved.allow, dataDir) === saved.folderId;
  } catch { return false; }
}

export function checkGrant(saved: BackgroundGrant, target: PermissionScope, dataDir: string | null): BackgroundPermissions {
  const actual = storedGrant(saved);
  if (!actual || (Object.keys(scope.shape) as (keyof PermissionScope)[]).some((key) => actual.scope[key] !== target[key])) throw changed();
  if (!sameApprovedFolder(actual, dataDir)) throw changed();
  return actual.allow;
}

/** 실제 폴더 이름과 계정 정보는 실행 인자에 넣지 않는다. */
export interface BackgroundPolicy {
  kind: BackgroundKind;
  webSearch: boolean;
  webFetch: boolean;
  files: boolean;
}

export class BackgroundPermissionError extends Error {}

/** 프로세스 경계를 건넌 뒤에도 허락한 조합을 늘리거나 둘로 나누지 않는다. */
export function programPolicy(engine: BackgroundEngine, policy?: BackgroundPolicy): BackgroundPolicy {
  if (policy === undefined) return backgroundPolicy('discussion', noPermissions());
  if (!policy || !['discussion', 'task', 'record'].includes(policy.kind)
    || ![policy.webSearch, policy.webFetch, policy.files].every((v) => typeof v === 'boolean')
    || (policy.kind === 'record' && (policy.files || policy.webFetch || policy.webSearch))
    || (engine === 'codex' && policy.webSearch !== policy.webFetch)) {
    throw new BackgroundPermissionError('This program cannot enforce the selected permissions.');
  }
  return policy;
}

export function backgroundPolicy(kind: BackgroundKind, allow: BackgroundPermissions): BackgroundPolicy {
  return { kind, webSearch: allow.webSearch, webFetch: allow.webFetch, files: !!allow.readFolder };
}

export const DISCUSSION_TOOLS = ['describe_document', 'read_changes', 'read_concept', 'read_content', 'read_image', 'read_tool_guide', 'apply_operation'] as const;
export const FILE_TOOLS = ['list_files', 'read_file', 'search_files'] as const;

/** 실행 프로그램과 MCP가 같은 목록을 쓴다. 역할이 도구의 이름을 직접 지정할 수 없다. */
export function backgroundTools(policy: BackgroundPolicy): string[] {
  const base = policy.kind === 'discussion' ? DISCUSSION_TOOLS : ['submit_result'];
  if (policy.kind === 'record') return [...base, 'save_file'];
  return policy.files ? [...base, ...FILE_TOOLS] : [...base];
}
