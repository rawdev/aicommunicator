// 폴더와 허락은 코어가 연결 때 정하며 AI가 고르지 않는다.
import type { ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { backgroundFiles } from './files.ts';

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
