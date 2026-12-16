import { PLATFORM, sampleAt } from "./track";
import type {
  CarState,
  Frame,
  FrictionId,
  GravityId,
  PhysicsConfig,
  RunStats,
  SampledFrame,
} from "./types";

export const EARTH_G = 9.8;
export const LIFT_SPEED = 4.5;
export const STATION_SPEED = 3.0;
export const AIR_G = 0.3;
export const SCARY_G = 6.0;

export const GRAVITY_PRESETS: Record<GravityId, { label: string; icon: string; g: number }> = {
  earth:   { label: "地球", icon: "🌍", g: 9.8 },
  moon:    { label: "月",   icon: "🌙", g: 1.62 },
  mars:    { label: "火星", icon: "🔴", g: 3.72 },
  jupiter: { label: "木星", icon: "🟠", g: 24.8 },
};

export const FRICTION_PRESETS: Record<
  FrictionId,
  { label: string; drag: number; roll: number }
> = {
  none:   { label: "なし（理想）", drag: 0,      roll: 0 },
  normal: { label: "ふつう",       drag: 0.0022, roll: 0.09 },
  high:   { label: "おおきい",     drag: 0.0055, roll: 0.24 },
};

export function getGravityValue(config: PhysicsConfig): number {
  return GRAVITY_PRESETS[config.gravityId]?.g ?? EARTH_G;
}

export function getFrictionParams(config: PhysicsConfig): { drag: number; roll: number } {
  return FRICTION_PRESETS[config.frictionId] ?? FRICTION_PRESETS.normal;
}

export function currentG(fr: SampledFrame, velocity: number, config: PhysicsConfig): number {
  const g = getGravityValue(config);
  return (g * fr.u[1] + velocity * velocity * fr.ku) / EARTH_G;
}

export interface EnergySnapshot {
  ep: number; // 位置エネルギー (J/kg)
  ek: number; // 運動エネルギー (J/kg)
  total: number;
  loss: number; // ピークからの減少分（摩擦・ブレーキ）
}

export function calcEnergies(
  height: number,
  velocity: number,
  config: PhysicsConfig,
  peakEnergy: number
): EnergySnapshot {
  const g = getGravityValue(config);
  const ep = Math.max(0, g * Math.max(0, height));
  const ek = 0.5 * velocity * velocity;
  const total = ep + ek;
  const loss = Math.max(0, peakEnergy - total);
  return { ep, ek, total, loss };
}

export function createInitialStats(startY: number, v0: number, config: PhysicsConfig): RunStats {
  const g = getGravityValue(config);
  const initialE = Math.max(1, g * Math.max(0, startY) + 0.5 * v0 * v0);
  return {
    t: 0,
    vmax: 0,
    gmax: g / EARTH_G,
    gmin: g / EARTH_G,
    air: 0,
    back: false,
    stall: 0,
    backT: 0,
    peakEnergy: initialE,
  };
}

export type StepOutcome =
  | { status: "running" }
  | { status: "finished" }
  | { status: "failed"; reason: string };

export function stepPhysics(
  dt: number,
  car: CarState,
  stats: RunStats,
  frames: Frame[],
  totalLen: number,
  config: PhysicsConfig
): StepOutcome {
  const gVal = getGravityValue(config);
  const { drag, roll } = getFrictionParams(config);
  const steps = Math.min(40, Math.max(1, Math.ceil(dt / 0.002)));
  const h = dt / steps;

  for (let i = 0; i < steps; i++) {
    const fr = sampleAt(frames, totalLen, car.s);
    let a = -gVal * fr.f[1];
    if (drag > 0) a -= drag * car.v * Math.abs(car.v);
    if (roll > 0 && Math.abs(car.v) > 0.05) a -= roll * Math.sign(car.v);
    if (fr.brake && car.v > 1.6) a -= 9.0;

    car.v += a * h;
    if (fr.lift && car.v < LIFT_SPEED) car.v = LIFT_SPEED;
    if (fr.st && car.v < STATION_SPEED) car.v = STATION_SPEED;
    car.s += car.v * h;

    const nowE = Math.max(0, gVal * Math.max(0, fr.p[1])) + 0.5 * car.v * car.v;
    if (nowE > stats.peakEnergy) stats.peakEnergy = nowE;

    if (car.s > PLATFORM && Math.abs(car.v) > 2 && currentG(fr, car.v, config) < AIR_G) {
      stats.air += h;
    }
    if (car.v < -0.4) stats.back = true;
    if (car.s < 0.05) {
      car.s = 0.05;
      if (car.v < 0) car.v = 0;
    }
    if (stats.back && fr.st && car.s < PLATFORM * 0.8) {
      return { status: "failed", reason: "スタートまでもどってきちゃった…" };
    }
    if (car.s >= totalLen - 0.05) {
      car.s = totalLen - 0.05;
      car.v = Math.max(0, car.v);
      return { status: "finished" };
    }
  }

  stats.t += dt;
  stats.vmax = Math.max(stats.vmax, car.v);
  const frNow = sampleAt(frames, totalLen, car.s);
  const gNow = currentG(frNow, car.v, config);
  stats.gmax = Math.max(stats.gmax, gNow);
  stats.gmin = Math.min(stats.gmin, gNow);
  stats.stall = Math.abs(car.v) < 0.6 && car.s > PLATFORM ? stats.stall + dt : 0;
  if (car.v < -0.5) stats.backT += dt;

  if (stats.stall > 2.5) return { status: "failed", reason: "とちゅうで止まってしまった…" };
  if (stats.backT > 4) return { status: "failed", reason: "のぼりきれずに、もどってしまった…" };
  return { status: "running" };
}
