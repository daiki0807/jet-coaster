import { describe, expect, it } from "vitest";
import { buildMissionContext } from "../src/missions";
import { newPiece } from "../src/parts";
import { calcEnergies, createInitialStats, stepPhysics } from "../src/physics";
import { CHALLENGES, PRESETS } from "../src/presets";
import { decodeCourseFromHash, encodeCourseToHash } from "../src/share";
import { buildFrames, generateAutoRoute, sampleAt } from "../src/track";
import type { CarState, PhysicsConfig, Piece, PresetPieceEntry } from "../src/types";

function makePieces(entries: PresetPieceEntry[]): Piece[] {
  return entries.map(([t, overrides]) => Object.assign(newPiece(t), overrides));
}

function runSimulation(startY: number, pieces: Piece[], config: PhysicsConfig) {
  const built = buildFrames(startY, pieces, null);
  const car: CarState = { s: 6.5, v: 1.0 };
  const stats = createInitialStats(startY, 1.0, config);
  let status: "running" | "finished" | "failed" = "running";
  for (let i = 0; i < 6000; i++) {
    const res = stepPhysics(0.016, car, stats, built.frames, built.totalLen, config);
    status = res.status;
    if (status !== "running") break;
  }
  return { status, car, stats, built };
}

describe("物理シミュレーション（エネルギー保存・条件実験）", () => {
  it("摩擦なし（理想）では、位置エネルギー＋運動エネルギーがほぼ保存される", () => {
    const pieces = makePieces([
      ["down", { len: 18, pitch: -35 }],
      ["straight", { len: 10 }],
      ["up", { len: 18, pitch: 25 }],
      ["straight", { len: 10 }],
    ]);
    const config: PhysicsConfig = { gravityId: "earth", frictionId: "none" };
    const built = buildFrames(18, pieces, null);
    const car: CarState = { s: 10.0, v: 3.0 };
    const stats = createInitialStats(18, 3.0, config);
    const fr0 = sampleAt(built.frames, built.totalLen, car.s);
    const e0 = calcEnergies(fr0.p[1], car.v, config, stats.peakEnergy).total;

    for (let i = 0; i < 120; i++) {
      const res = stepPhysics(0.016, car, stats, built.frames, built.totalLen, config);
      if (res.status !== "running") break;
    }
    const fr1 = sampleAt(built.frames, built.totalLen, car.s);
    const e1 = calcEnergies(fr1.p[1], car.v, config, stats.peakEnergy).total;
    expect(Math.abs(e1 - e0) / e0).toBeLessThan(0.03);
  });

  it("摩擦が大きいほど最高速度が下がる", () => {
    const pieces = makePieces([
      ["downSteep", { len: 20, pitch: -50 }],
      ["straight", { len: 20 }],
    ]);
    const rNone = runSimulation(22, pieces, { gravityId: "earth", frictionId: "none" });
    const rNorm = runSimulation(22, pieces, { gravityId: "earth", frictionId: "normal" });
    const rHigh = runSimulation(22, pieces, { gravityId: "earth", frictionId: "high" });
    expect(rNone.stats.vmax).toBeGreaterThan(rNorm.stats.vmax);
    expect(rNorm.stats.vmax).toBeGreaterThan(rHigh.stats.vmax);
  });

  it("重力が大きい星ほど最高速度が大きい（月 < 地球 < 木星）", () => {
    const pieces = makePieces([
      ["downSteep", { len: 20, pitch: -50 }],
      ["straight", { len: 16 }],
    ]);
    const rMoon = runSimulation(22, pieces, { gravityId: "moon", frictionId: "normal" });
    const rEarth = runSimulation(22, pieces, { gravityId: "earth", frictionId: "normal" });
    const rJup = runSimulation(22, pieces, { gravityId: "jupiter", frictionId: "normal" });
    expect(rMoon.stats.vmax).toBeLessThan(rEarth.stats.vmax);
    expect(rEarth.stats.vmax).toBeLessThan(rJup.stats.vmax);
  });
});

describe("おてほんコース＆修理チャレンジ", () => {
  it("おてほんコース4種がすべてゴールできる", () => {
    const config: PhysicsConfig = { gravityId: "earth", frictionId: "normal" };
    for (const pr of PRESETS) {
      const res = runSimulation(pr.y, makePieces(pr.p), config);
      expect(res.status, pr.name).toBe("finished");
    }
  });

  it("修理チャレンジ3種は初期状態ではクリア条件を満たさない（修理が必要）", () => {
    const config: PhysicsConfig = { gravityId: "earth", frictionId: "normal" };
    for (const ch of CHALLENGES) {
      const pcs = makePieces(ch.p);
      const res = runSimulation(ch.y, pcs, config);
      const ctx = buildMissionContext(res.stats, pcs, res.status === "finished");
      expect(ch.checkClear(ctx), `${ch.id} should fail before repair`).toBe(false);
    }
  });

  it("修理チャレンジ①②③は想定どおりの修正でクリアできる", () => {
    const config: PhysicsConfig = { gravityId: "earth", frictionId: "normal" };

    // ① ループ途中で止まる → 下りを長く急にする
    const c1 = CHALLENGES[0];
    const p1 = makePieces(c1.p);
    p1[2].len = 24;
    p1[2].pitch = -60;
    const r1 = runSimulation(c1.y, p1, config);
    expect(c1.checkClear(buildMissionContext(r1.stats, p1, r1.status === "finished"))).toBe(true);

    // ② 6Gこえ → ループを大きく＆下りを少しおだやかに
    const c2 = CHALLENGES[1];
    const p2 = makePieces(c2.p);
    p2[2].len = 24;
    p2[2].pitch = -60;
    p2[3].len = 46;
    const r2 = runSimulation(c2.y, p2, config);
    expect(r2.status).toBe("finished");
    expect(r2.stats.gmax).toBeLessThanOrEqual(5.0);
    expect(c2.checkClear(buildMissionContext(r2.stats, p2, r2.status === "finished"))).toBe(true);

    // ③ まきあげなしでふわっと1.5秒 → スタートを高くしてこぶを増やす
    const c3 = CHALLENGES[2];
    const p3 = makePieces([
      ["downSteep", { len: 18, pitch: -55 }],
      ["hill", { len: 26, hill: 30 }],
      ["hill", { len: 26, hill: 28 }],
      ["brake", {}],
    ]);
    const r3 = runSimulation(28, p3, config);
    expect(c3.checkClear(buildMissionContext(r3.stats, p3, r3.status === "finished"))).toBe(true);
  });
});

describe("URL共有＆自動接続", () => {
  it("コースデータと実験設定をURLハッシュにエンコード・デコードできる", () => {
    const pieces = makePieces([
      ["lift", { len: 28, pitch: 40 }],
      ["loop", { len: 50 }],
      ["brake", {}],
    ]);
    const hash = encodeCourseToHash({
      startY: 12,
      pieces,
      autoLink: { variant: 1, marginScale: 1.2, liftHeight: 4 },
      physics: { gravityId: "moon", frictionId: "none" },
    });
    const decoded = decodeCourseFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.startY).toBe(12);
    expect(decoded!.pieces).toHaveLength(3);
    expect(decoded!.pieces[0].len).toBe(28);
    expect(decoded!.pieces[1].len).toBe(50);
    expect(decoded!.autoLink).toEqual({ variant: 1, marginScale: 1.2, liftHeight: 4 });
    expect(decoded!.physics).toEqual({ gravityId: "moon", frictionId: "none" });
  });

  it("Dubins自動接続で安全な帰り道が生成できる", () => {
    const pieces = makePieces([
      ["straight", { len: 20 }],
      ["curveR", { len: 20, yaw: 90 }],
      ["straight", { len: 20 }],
    ]);
    const built = buildFrames(10, pieces, null);
    const route = generateAutoRoute(built.frames, built.userEndFrame, 10);
    expect(route.ok).toBe(true);
    if (route.ok) {
      expect(route.route.length).toBeGreaterThan(10);
      expect(route.length).toBeGreaterThan(10);
    }
  });
});
