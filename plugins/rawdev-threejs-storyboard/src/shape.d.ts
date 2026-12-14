// shape.js 의 타입. 뜻은 shape.js 의 주석에 있다.
import type { JointDef, MeshPart, ShapePart } from './draw.js';
export const SHAPE_LIMITS: Readonly<{ code: number; triangles: number; bytes: number; parts: number; joints: number; size: number; names: number }>;
export const JOINT_NAME: RegExp;
export const COLOR: RegExp;
export function oneLine(text: string): boolean;
export function partName(name: string): boolean;
export function reservedName(name: string): boolean;
export class ShapeError extends Error {}
export interface Shape { joints: JointDef[]; parts: ShapePart[]; mesh: MeshPart[]; digest: string }
export function buildShape(code: string): Shape;
