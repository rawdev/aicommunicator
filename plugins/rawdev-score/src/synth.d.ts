interface Sound { t: number; d: number; pitch: number; velocity: number }
export function soundLength(notes: Sound[]): number;
export function level(x: Float32Array): Float32Array;
export function render(notes: Sound[], rate?: number, step?: ((done: number) => unknown) | null): Promise<Float32Array | null>;
export function wavOf(x: Float32Array, rate?: number): ArrayBuffer;
