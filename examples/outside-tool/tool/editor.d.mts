// Types of editor.mjs for the tests of the AIC source.
import type { Scene } from './scene.mjs';

export interface Editor {
  url: string;
  port: number;
  scene(): Scene;
  close(): Promise<void>;
}

export function startEditor(options: { key: string; port?: number; sceneFile?: string }): Promise<Editor>;
