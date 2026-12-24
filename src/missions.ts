import { SCARY_G } from "./physics";
import type { MissionContext, MissionDef, Piece, RunStats, ScoreResult } from "./types";

export const MISSIONS: MissionDef[] = [
  { id: "goal",   ic: "🏁", n: "ゴールする",           ok: (r) => r.goal },
  { id: "fast",   ic: "💨", n: "60km/h をこえる",      ok: (r) => r.kmh >= 60 },
  { id: "air",    ic: "🎈", n: "ふわっと1.5秒",        ok: (r) => r.air >= 1.5 },
  { id: "loop",   ic: "⭕", n: "ループを回ってゴール",  ok: (r) => r.goal && r.has("loop") },
  { id: "safe",   ic: "🛡", n: "4Gをこえずにゴール",   ok: (r) => r.goal && r.gmax <= 4 },
  { id: "nolift", ic: "⛰", n: "まきあげなしでゴール",  ok: (r) => r.goal && !r.has("lift") },
];

export function scoreRun(stats: RunStats, totalLen: number, goal: boolean): ScoreResult {
  const kmh = stats.vmax * 3.6;
  const sp = Math.round(kmh * 2);
  const air = Math.round(stats.air * 120);
  const thrill = Math.round(Math.max(0, Math.min(stats.gmax, 5) - 1) * 70);
  const len = Math.round(totalLen * 0.6);
  const bonus = goal ? 300 : 0;
  const over = stats.gmax > SCARY_G ? -Math.round((stats.gmax - SCARY_G) * 150) : 0;

  const rows: [string, string, number][] = [
    ["💨 はやさ", `${kmh.toFixed(0)} km/h`, sp],
    ["🎈 ふわっと", `${stats.air.toFixed(1)} 秒`, air],
    ["😆 ドキドキ", `${stats.gmax.toFixed(1)} G`, thrill],
    ["📏 ながさ", `${Math.round(totalLen)} m`, len],
  ];
  if (goal) rows.push(["🏁 ゴール", "できた！", bonus]);
  if (over) rows.push(["⚠ こわすぎ", `${stats.gmax.toFixed(1)} G`, over]);

  const total = Math.max(0, sp + air + thrill + len + bonus + over);
  const stars =
    total >= 1350 ? 5 : total >= 1050 ? 4 : total >= 800 ? 3 : total >= 500 ? 2 : 1;
  return { total, rows, stars };
}

export function buildMissionContext(
  stats: RunStats,
  pieces: Piece[],
  goal: boolean
): MissionContext {
  return {
    goal,
    kmh: stats.vmax * 3.6,
    air: stats.air,
    gmax: stats.gmax,
    has: (partType: string) => pieces.some((p) => p.t === partType),
  };
}

export function evaluateNewMissions(
  ctx: MissionContext,
  doneIds: string[]
): MissionDef[] {
  const got: MissionDef[] = [];
  for (const m of MISSIONS) {
    if (doneIds.includes(m.id) || !m.ok(ctx)) continue;
    got.push(m);
  }
  return got;
}
