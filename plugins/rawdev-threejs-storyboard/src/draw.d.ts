// draw.js 의 타입. 계산의 뜻은 draw.js 의 주석에 있다.
export type Vec3 = [number, number, number];
/** [x, y, z, w]. */
export type Quat = [number, number, number, number];
/** 3x4 를 줄 차례로 적은 12개. */
export type Mat = number[];
/** [x0, y0, z0, x1, y1, z1]. */
export type Box = number[];
export type Ease = 'linear' | 'ease' | 'step';
export type Preset = 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
export type JointDef = [key: string, parent: string | null, at: Vec3];
export interface Proportions { height: number; shoulders: number; armLength: number; legLength: number; build: number }
export interface Words { bend: number; side: number; twist: number }
export interface MeshPart { v: string; i: string; w?: string; n?: string }
export interface Surface { metallic: number; roughness: number; emissive: Vec3; clearcoat: number; clearcoatRoughness: number }

export interface Character { id: string; name: string; source: 'mannequin' | { model: string }; position: Vec3; rotation: Vec3; proportions: Proportions | null; scale: number; color: string; hidden: boolean }
export interface ShapePart { name: string; color: string; joints: string[]; triangles: number; box: Box; surface?: Surface }
/** file 은 점을 담은 모양 파일의 id 다. 0.1.4 까지 만든 모양(점이 record 에 있음)에는 없다. */
export interface Model { id: string; name: string; joints: JointDef[]; parts: ShapePart[]; digest: string; file?: string; lods?: Array<string | null> }
export interface Pose { id: string; name: string; character: string; joints: Record<string, Vec3>; root: Vec3 }
export type Key = [t: number, x: number, y: number, z: number, ease?: Ease];
export type Target = { character: string; joint: string } | { prop: string };
export interface Track { id: string; target: { character?: string; joint?: string; prop?: string }; channel: 'rotation' | 'position' | 'scale' | 'opacity'; keys: Key[] }
export interface Clip { id: string; name: string; length: number; fps: number; tracks: Track[] }
export type PropShape = 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'model' | 'group';
export interface Attach { character: string; joint: string }
export interface GlbLink { file: string; offset?: Vec3; scale?: number }
export interface Prop { id: string; name: string; parent: string | null; attach: Attach | null; shape: PropShape; size?: number[]; radius?: number; height?: number; model?: string; position: Vec3; rotation: Vec3; scale: Vec3; color: string; hidden: boolean; glb?: GlbLink[] }
export interface Play { clip?: string; from?: number; pose?: string }
export interface CameraKey { t: number; target: Vec3; yaw: number; pitch: number; distance: number; fov: number; roll: number; ease: Ease }
export interface ReferenceImage { t: number; file: string | null }
export interface Shot { id: string; name: string; action: string; length: number; play: Play[]; camera: CameraKey[]; hide: string[]; transition?: number; zoom?: 'linear' | 'log'; references?: ReferenceImage[] }
export interface SceneCamera { target: Vec3; yaw: number; pitch: number; distance: number; fov: number; projection: 'perspective' | 'orthographic' }
export interface Camera extends SceneCamera { roll: number }
export interface Light { yaw: number; pitch: number; ambient: number; bloom?: number }
/** 어느 순간: 컷의 처음부터 t 초, 클립의 t 초, 자세 하나. null 은 쉬는 자세다. */
export type When = { shot: string; t: number } | { clip: string; t: number } | { pose: string } | null;
export interface SceneBody {
  characters: Character[]; models: Model[]; poses: Pose[]; clips: Clip[]; props: Prop[]; shots: Shot[];
  camera: SceneCamera; light: Light; scene: { background: string; floor: boolean; active: When };
}

export interface TreeJoint { key: string; parent: number; at: Vec3; offset: Vec3 }
export interface BodyPart { name: string | null; color: string | null; joints: number[]; pos: number[]; idx: number[]; a: number[] | null; b: number[] | null; w: number[] | null; normals?: number[]; surface?: Surface }
export interface PoseState { characters: Map<string, { joints: Map<string, Quat>; root: Vec3 }>; props: Map<string, { position: Vec3 | null; q: Quat | null }> }
export interface CharacterFrames { base: Mat; W: Mat[]; S: Mat[] }
export interface World { when: When; pose: PoseState; characters: Map<string, CharacterFrames>; props: Map<string, Mat>; opacity?: Map<string, number>; hidden: Set<string>; camera: Camera }
export interface Index {
  meshes: Record<string, MeshPart[]>;
  characters: Map<string, Character>; poses: Map<string, Pose>; clips: Map<string, Clip>; props: Map<string, Prop>; models: Map<string, Model>; shots: Map<string, Shot>;
  camera: SceneCamera; light: Light; scene: SceneBody['scene']; memo: Map<string, unknown>;
}
export interface Frame { eye: Vec3; right: Vec3; up: Vec3; forward: Vec3; q: Quat }
export interface Lens { m: Mat; ortho: boolean; k: number; w: number; h: number; frame: Frame }
export interface InFrame { x0: number; x1: number; y0: number; y1: number; cut: boolean }
export interface Held { joint: string; word: 'bend' | 'side' | 'twist'; value: number; wanted: number }
export interface Reach { joints: Record<string, Vec3>; at: Vec3; miss: number; reachable: boolean; held: Held[] }
export interface Over { word: 'bend' | 'side' | 'twist'; value: number; min: number; max: number }
export interface Highlight { joints: Array<[character: string, joint: string]>; props: string[]; parts: Array<[record: string, part: string]> }
export interface PaintOptions { ids?: boolean; skeleton?: boolean; labels?: boolean; highlight?: Highlight | null; budget?: number; most?: number }

export interface Drawing {
  readonly EASES: readonly Ease[];
  readonly PRESETS: Readonly<Record<Preset, [number, number]>>;
  readonly PROPORTIONS: Readonly<Proportions>;
  readonly RANGE: Readonly<Record<string, number[]>>;
  readonly MAX_TRIANGLES: number;
  readonly ASPECT: number;
  readonly DEFAULT_CAMERA: Readonly<SceneCamera>;
  readonly DEFAULT_LIGHT: Readonly<Light>;
  readonly DEFAULT_SCENE: Readonly<SceneBody['scene']>;
  clamp(v: number, a: number, b: number): number;
  rnd(v: number, n: number): number;
  rnd3(v: readonly number[], n: number): Vec3;
  add(a: readonly number[], b: readonly number[]): Vec3;
  sub(a: readonly number[], b: readonly number[]): Vec3;
  mulS(a: readonly number[], s: number): Vec3;
  dot(a: readonly number[], b: readonly number[]): number;
  cross(a: readonly number[], b: readonly number[]): Vec3;
  len(a: readonly number[]): number;
  unit(a: readonly number[]): Vec3;
  mix3(a: readonly number[], b: readonly number[], t: number): Vec3;
  qMul(a: Quat, b: Quat): Quat;
  qInv(q: Quat): Quat;
  qAxis(axis: readonly number[], deg: number): Quat;
  qRot(q: Quat, v: readonly number[]): Vec3;
  qFrom(a: readonly number[]): Quat;
  qEuler(q: Quat, order?: readonly number[]): Vec3;
  qAngle(a: Quat, b: Quat): number;
  slerp(a: Quat, b: Quat, t: number): Quat;
  wrap(a: number): number;
  angles(a: readonly number[]): Vec3;
  anglesOf(q: Quat): Vec3;
  mMul(a: Mat, b: Mat): Mat;
  mFrom(p: readonly number[], q: Quat, s?: readonly number[]): Mat;
  mPoint(m: Mat, p: readonly number[]): Vec3;
  mInv(m: Mat): Mat | null;
  mPos(m: Mat): Vec3;
  mSplit(m: Mat): { position: Vec3; q: Quat; scale: Vec3 };
  standardOf(key: string): { base: string; right: boolean } | null;
  fromWords(key: string, w: Partial<Words>): Vec3 | null;
  toWords(key: string, a: readonly number[]): Words | null;
  outOfRange(key: string, a: readonly number[], slack?: number): Over[];
  proportionsOf(p?: Partial<Proportions> | null): Proportions;
  mannequinJoints(p?: Partial<Proportions> | null): JointDef[];
  mannequinParts(p?: Partial<Proportions> | null, level?: number): BodyPart[];
  shapeMesh(p: { shape: PropShape; size?: number[]; radius?: number; height?: number }, level?: number): { pos: number[]; idx: number[] };
  shapeBox(p: { shape: PropShape; size?: number[]; radius?: number; height?: number }, model?: Model | null): Box | null;
  unionBox(list: Box[]): Box | null;
  pointsBox(pos: number[]): Box;
  packPart(pos: number[], idx: number[], weights: Array<[number, number, number]> | null, normals?: number[]): MeshPart;
  measurePart(m: unknown, joints: number): { triangles: number; box: number[] } | null;
  unpackPart(m: unknown): { pos: number[]; idx: number[]; a: number[] | null; b: number[] | null; w: number[] | null; normals?: number[] } | null;
  meshDigest(mesh: MeshPart[]): string;
  readonly MESH_FORMAT: string;
  meshFile(mesh: MeshPart[], parts: Array<{ name: string }>, digest: string): string;
  fileMesh(file: unknown, model: { digest: string; parts: Array<{ name: string }> }, whole?: boolean): MeshPart[] | null;
  index(body: SceneBody, meshes?: Record<string, MeshPart[]>): Index;
  jointTree(ix: Index, characterId: string): TreeJoint[];
  jointIndex(ix: Index, characterId: string): Map<string, number>;
  bodyParts(ix: Index, id: string, level?: number): BodyPart[];
  modelOf(ix: Index, id: string): Model | null;
  trianglesIn(ix: Index, id: string): number;
  trackAt(track: Track, t: number): number[];
  poseAt(ix: Index, when: When): PoseState;
  jointsAt(ix: Index, when: When, characterId: string): { rotations: Quat[]; root: Vec3 };
  propAt(ix: Index, when: When, id: string): { parent: string | null; attach: Attach | null; position: Vec3; q: Quat; scale: Vec3 };
  characterWorld(ix: Index, id: string, pose: PoseState): CharacterFrames;
  worldAt(ix: Index, when: When): World;
  jointPos(ix: Index, world: World, characterId: string, key: string): Vec3 | null;
  placePoints(part: BodyPart, frames: Mat[] | null, base: Mat): number[];
  trianglesAt(ix: Index, when: When, level?: number): Array<{ record: string; part: string | null; color: string; joints: number[]; points: number[]; triangles: number[]; source: BodyPart }>;
  jointOfTriangle(part: BodyPart, n: number): number;
  hullPoints(ix: Index, world: World, id: string): Vec3[];
  boundsOf(ix: Index, world: World, id: string): Box | null;
  fovOfLens(mm: number): number;
  lensOfFov(fov: number): number;
  eyeOf(c: SceneCamera | CameraKey): Vec3;
  orbitOf(eye: readonly number[], target: readonly number[]): { yaw: number; pitch: number; distance: number };
  cameraAt(keys: CameraKey[], t: number, logarithmic?: boolean): Camera;
  cameraFrame(c: Camera): Frame;
  shotCamera(ix: Index, shotId: string, t: number): { eye: Vec3; target: Vec3; q: Quat; fov: number; roll: number };
  lensOf(c: Camera, w: number, h: number): Lens;
  project(lens: Lens, p: readonly number[]): Vec3 | null;
  shows(ix: Index, world: World, lens: Lens, id: string, localBoxes?: Box[]): boolean;
  inFrame(ix: Index, world: World, camera: Camera, id: string): InFrame | null;
  presetCamera(ix: Index, world: World, name: Preset): Camera;
  reach(ix: Index, pose: PoseState, characterId: string, endKey: string, target: readonly number[], pole?: readonly number[] | null): Reach | null;
  overlaps(ix: Index, world: World): Array<{ a: [string, string]; b: [string, string]; depth: number }>;
  lowest(ix: Index, world: World, id: string): Array<{ part: string; y: number }>;
  nearestOn(ix: Index, world: World, propId: string, point: readonly number[], within?: number): { at: Vec3; distance: number } | null;
  mixHex(a: string, b: string, t: number): string;
  xml(t: unknown): string;
  paint(ix: Index, world: World, camera: Camera, w: number, h: number, opts?: PaintOptions): { body: string; triangles: number; faces: number; boxes: number; left: number };
}
export const TD: Drawing;
