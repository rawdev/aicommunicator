// 두 실행 방식에 같은 파일 도구를 올린다. 폴더와 허락은 코어가 연결 때 정하며 AI가 고르지 않는다.
import { isDeepStrictEqual } from 'node:util';
import { McpServer, type ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AicError } from '../engine/engine.ts';
import { backgroundFiles } from './files.ts';
import { backgroundPolicy, checkGrant, storedGrant, type BackgroundGrant, type PermissionScope } from './permissions.ts';
import { recording } from './records.ts';

export type BackgroundFiles = ReturnType<typeof backgroundFiles>;
export type RegisterBackgroundTool = <A extends z.ZodRawShape>(name: string, config: { description: string; inputSchema: A }, cb: ToolCallback<A>) => void;

export const FILE_GUIDES: Readonly<Record<string, string>> = {
  list_files: 'List one directory in the approved folder. Leave directory out for its root. Use the returned relative names. Links and protected files are excluded.',
  read_file: 'Read UTF-8 text up to 1 MiB by relative path. Pass next as offset to continue. A null next means the end.',
  search_files: 'Find literal text in UTF-8 files within the approved folder or a relative directory. Results are bounded. A truncated result may have more matches.',
};

const response = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const refused = (why: string) => ({ ...response({ ok: false, error: 'PERMISSION_DENIED', summary: why }), isError: true });
const closed = () => refused('This role or its permissions are no longer active. Stop now.');

export function registerFileTools(register: RegisterBackgroundTool, files: BackgroundFiles, active: () => boolean) {
  const directory = z.string().max(500).optional();
  const read = (get: () => unknown) => {
    if (!active()) return closed();
    try {
      return response(get());
    } catch {
      return refused('Unavailable in the approved folder. Use relative names from list_files and small text files only.');
    }
  };
  register('list_files', { description: FILE_GUIDES.list_files, inputSchema: { directory } },
    ({ directory }) => read(() => files.list(directory)));
  register('read_file', { description: FILE_GUIDES.read_file, inputSchema: { path: z.string().min(1).max(500), offset: z.number().int().nonnegative().optional() } },
    ({ path, offset }) => read(() => files.read(path, offset)));
  register('search_files', { description: FILE_GUIDES.search_files, inputSchema: { query: z.string().trim().min(1).max(200), directory } },
    ({ query, directory }) => read(() => files.search(query, directory)));
}

export interface BackgroundStep {
  /** 같은 역할이 같은 허락으로 반복해도 실행 번호는 매번 다르다. */
  id: string;
  grant: BackgroundGrant;
  scope: PermissionScope;
}

export type StepRecorder = Pick<ReturnType<typeof recording>, 'previous' | 'save' | 'saved'>;

/** 루틴 실행기가 단계 하나에 붙이는 전용 MCP 서버. 현재 단계는 반드시 코어가 조회한다.
 * 완료, 교체, 취소 시에는 기존 연결로 결과를 내거나 파일을 읽고 쓸 수 없다. */
export function openBackgroundStep(o: {
  dataDir: string;
  current: () => BackgroundStep | null;
  submit: (id: string, result: string, files: readonly string[]) => void | Promise<void>;
  validate?: (result: string) => 'stuck' | 'done';
  recorder?: StepRecorder;
}) {
  const first = o.current();
  const grant = storedGrant(first?.grant);
  if (!first?.id || !grant || grant.scope.kind === 'discussion') throw new AicError('PERMISSION_DENIED', 'A routine needs an active task or recording role.');
  const id = first.id;
  const allow = checkGrant(grant, first.scope, o.dataDir);
  const policy = backgroundPolicy(grant.scope.kind, allow);
  let done = false;
  const active = () => {
    if (done) return false;
    try {
      const current = o.current();
      if (!current || current.id !== id) return false;
      // 같은 허락 번호라도 저장한 항목이 바뀌면 새로 연결해야 한다.
      if (!isDeepStrictEqual(storedGrant(current.grant), grant)) return false;
      checkGrant(grant, current.scope, o.dataDir);
      return true;
    } catch { return false; }
  };
  const server = new McpServer({ name: 'aic', version: '1.0.0' });
  if (allow.readFolder) registerFileTools(server.registerTool.bind(server), backgroundFiles(allow.readFolder, o.dataDir), active);
  const recorder = allow.save && (o.recorder ?? recording(grant, o.dataDir, active));
  if (recorder) {
    server.registerTool('save_file', {
      description: 'Save Markdown with title and text, never a path. For append, first use preview:true and only the title to read the previous ending without saving.',
      inputSchema: z.strictObject({ title: z.string().trim().min(1).max(200), text: z.string().min(1).max(1024 * 1024).optional(), preview: z.boolean().optional() }),
    }, ({ title, text, preview }) => {
      if (!active()) return closed();
      try {
        if (preview) return response({ previous: recorder.previous(title) });
        if (!text) return refused('Supply the text to save.');
        return response(recorder.save(title, text));
      } catch {
        return refused('Could not save this file. Check the approved folder, content and the limit of five files per step.');
      }
    });
  }
  server.registerTool('submit_result', {
    description: 'Submit the result of this step once. A recording role must first save the document.',
    inputSchema: z.strictObject({ result: z.string().trim().min(1).max(100_000) }),
  }, async ({ result }) => {
    if (!active()) return closed();
    let stuck = false;
    try {
      stuck = o.validate?.(result) === 'stuck';
    } catch (e) {
      return { ...response({ ok: false, error: 'INVALID_INPUT', summary: (e as Error).message }), isError: true };
    }
    if (recorder && !recorder.saved.length && !stuck) return refused('Save the document before submitting this result.');
    done = true;
    try {
      await o.submit(id, result, recorder?.saved ?? []);
      return response({ ok: true });
    } catch {
      // 저장이 끝났는지 모르는 상태에서 같은 실행이 결과를 두 번 내지 않게 한다.
      return { ...response({ ok: false, error: 'SUBMIT_FAILED', summary: 'AIC could not confirm the result. Stop now.' }), isError: true };
    }
  });
  return {
    server, policy, folder: allow.readFolder ?? null, active,
    previous: (title: string) => recorder?.previous(title) ?? null,
    close: async () => { done = true; await server.close(); },
  };
}
