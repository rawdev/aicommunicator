// Types of scene.mjs for the tests of the AIC source.

export interface Values {
  name: string;
  x: number;
  y: number;
  color: string;
}
export interface Box extends Values {
  id: string;
  aicId: string | null;
  base: Values | null;
}
export interface Removed {
  id: string;
  aicId: string | null;
  base: Values;
}
export interface Scene {
  format: string;
  link: string | null;
  next: number;
  version: number;
  selectionVersion: number;
  selected: string[];
  boxes: Box[];
  removed: Removed[];
  frame?: number;
}
export interface SceneView {
  version: number;
  selectionVersion: number;
  changed: boolean;
  link?: string | null;
  boxes?: Box[];
  removed?: Removed[];
}
export interface SetItem extends Partial<Values> {
  id: string;
  expect?: Values;
  aicId?: string;
  base?: Values;
}

export const SCENE_FORMAT: string;
export const COLORS: string[];
export const LIMITS: { name: number; x: number; y: number; boxes: number; removed: number };
export const TOOL_ID: RegExp;
export const RECORD_ID: RegExp;
export const LINK_KEY: RegExp;

export function newScene(): Scene;
export function valuesOf(o: Values): Values;
export function sameValues(a: Values | null | undefined, b: Values | null | undefined): boolean;
export function valuesProblem(v: unknown): string | null;
export function someValuesProblem(v: Partial<Values>): string | null;
export function checkScene(s: unknown): Scene;
export function sceneView(scene: Scene, since?: number): SceneView;
export function selectionView(scene: Scene): { selectionVersion: number; selected: string[] };
export function linkScene(scene: Scene, link: string): { changed: boolean };
export function setBoxes(scene: Scene, items: SetItem[]): { missing: string[]; skipped: string[] };
export function createBoxes(scene: Scene, items: Array<Values & { aicId: string }>): { boxes: Array<{ aicId: string; id: string; created: boolean }> };
export function deleteBoxes(scene: Scene, boxes: Array<{ id: string; expect?: Values }>, forget: string[]): { deleted: string[]; skipped: string[]; forgotten: number };
export function reveal(scene: Scene, ids: string[]): { selectionVersion: number; selected: string[] };
export function select(scene: Scene, ids: string[], frame?: boolean): { selectionVersion: number; selected: string[] };
export function editCreate(scene: Scene, v: Values): string;
export function editSet(scene: Scene, id: string, v: Partial<Values>): boolean;
export function editDelete(scene: Scene, ids: string[]): boolean;
export function editCopy(scene: Scene, ids: string[]): string[];
