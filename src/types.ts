export type Vec3 = [number, number, number];

export type PartGroup = "basic" | "sys" | "curve" | "thrill";

export type PieceParamKey = "len" | "pitch" | "yaw" | "bank" | "roll" | "hill";

export interface PartDef {
  n: string;
  ic: string;
  g: PartGroup;
  len: number;
  pitch?: number;
  yaw?: number;
  bank?: number;
  roll?: number;
  hill?: number;
  lift?: boolean;
  brake?: boolean;
  rel?: boolean;
  edit: PieceParamKey[];
  range?: Partial<Record<PieceParamKey, [number, number, number]>>;
}

export interface Piece {
  t: string;
  len: number;
  pitch: number;
  yaw: number;
  bank: number;
  roll: number;
  hill: number;
}

export interface Frame {
  p: Vec3;
  f: Vec3;
  u: Vec3;
  r: Vec3;
  s: number;
  lift: boolean;
  brake: boolean;
  st: boolean;
  auto: boolean;
  k: number;
  ku: number;
}

export interface SampledFrame {
  p: Vec3;
  f: Vec3;
  u: Vec3;
  r: Vec3;
  ku: number;
  lift: boolean;
  brake: boolean;
  st: boolean;
}

export interface AutoLink {
  sourceKey: string;
  variant: number;
  marginScale: number;
  liftHeight: number;
  route: Vec3[];
  length: number;
  collapsed: boolean;
}

export interface AutoLinkOptions {
  variant?: number;
  marginScale?: number;
  liftHeight?: number;
}

export type GravityId = "earth" | "moon" | "mars" | "jupiter";
export type FrictionId = "none" | "normal" | "high";
export type TimeOfDay = "day" | "sunset" | "night";
export type HeatmapMode = "normal" | "speed" | "gforce";

export interface PhysicsConfig {
  gravityId: GravityId;
  frictionId: FrictionId;
}

export interface CarState {
  s: number;
  v: number;
}

export interface RunStats {
  t: number;
  vmax: number;
  gmax: number;
  gmin: number;
  air: number;
  back: boolean;
  stall: number;
  backT: number;
  peakEnergy: number;
}

export interface HistoryPoint {
  s: number;
  v: number;
  y: number;
  g: number;
  ep: number;
  ek: number;
  t: number;
  vmax: number;
  gmax: number;
  gmin: number;
  air: number;
  back: boolean;
  stall: number;
  backT: number;
  peakEnergy: number;
}

export interface GhostPoint {
  t: number;
  s: number;
  v: number;
}

export interface MissionContext {
  goal: boolean;
  kmh: number;
  air: number;
  gmax: number;
  has: (partType: string) => boolean;
}

export interface MissionDef {
  id: string;
  ic: string;
  n: string;
  ok: (ctx: MissionContext) => boolean;
}

export interface ScoreResult {
  total: number;
  rows: [string, string, number][];
  stars: number;
}

export type PresetPieceEntry = [string, Partial<Omit<Piece, "t">>];

export interface CoursePreset {
  name: string;
  y: number;
  p: PresetPieceEntry[];
}

export interface RepairChallenge extends CoursePreset {
  id: string;
  level: "スロー" | "ミディアム" | "ハイ";
  goalText: string;
  hint: string;
  checkClear: (ctx: MissionContext) => boolean;
}
