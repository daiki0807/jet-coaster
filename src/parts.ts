import type { PartDef, Piece, PieceParamKey } from "./types";

export const PARTS: Record<string, PartDef> = {
  straight:  { n: "まっすぐ",         ic: "▬",  g: "basic",  len: 10, edit: ["len", "pitch"] },
  up:        { n: "ゆるい上り",       ic: "↗",  g: "basic",  len: 10, pitch: 25, edit: ["len", "pitch"] },
  upSteep:   { n: "きゅうな上り",     ic: "⤴",  g: "basic",  len: 10, pitch: 50, edit: ["len", "pitch"] },
  down:      { n: "ゆるい下り",       ic: "↘",  g: "basic",  len: 10, pitch: -25, edit: ["len", "pitch"] },
  downSteep: { n: "きゅうな下り",     ic: "⤵",  g: "basic",  len: 14, pitch: -55, edit: ["len", "pitch"] },

  lift:      { n: "まきあげ",         ic: "⛓",  g: "sys",    len: 22, pitch: 38, lift: true, edit: ["len", "pitch"] },
  brake:     { n: "ブレーキ",         ic: "🛑", g: "sys",    len: 14, brake: true, edit: ["len", "pitch"] },

  curveR:    { n: "右カーブ",         ic: "↷",  g: "curve",  len: 14, yaw: 60, bank: 25, edit: ["len", "yaw", "bank", "pitch"] },
  curveL:    { n: "左カーブ",         ic: "↶",  g: "curve",  len: 14, yaw: -60, bank: -25, edit: ["len", "yaw", "bank", "pitch"] },
  uturnR:    { n: "右Uターン",        ic: "⤿",  g: "curve",  len: 24, yaw: 180, bank: 40, edit: ["len", "yaw", "bank", "pitch"] },
  uturnL:    { n: "左Uターン",        ic: "⤾",  g: "curve",  len: 24, yaw: -180, bank: -40, edit: ["len", "yaw", "bank", "pitch"] },

  loop:      { n: "ループ",           ic: "⭕", g: "thrill", len: 46, pitch: 360, rel: true, edit: ["len", "pitch"],
               range: { pitch: [180, 720, 15], len: [24, 90, 2] } },
  hill:      { n: "こぶ（ふわっ）",   ic: "⌒",  g: "thrill", len: 26, hill: 24, edit: ["len", "hill", "yaw"] },
  twist:     { n: "ひねり",           ic: "🌀", g: "thrill", len: 18, roll: 360, edit: ["len", "roll", "pitch"] },
  screw:     { n: "コークスクリュー", ic: "🍥", g: "thrill", len: 24, roll: 360, yaw: 90, edit: ["len", "roll", "yaw", "pitch"] },
};

export const LABEL: Record<PieceParamKey, string> = {
  len: "長さ",
  pitch: "上り下り",
  yaw: "まがり",
  bank: "かたむき",
  roll: "ひねり",
  hill: "こぶの大きさ",
};

export const UNIT: Record<PieceParamKey, string> = {
  len: "m",
  pitch: "°",
  yaw: "°",
  bank: "°",
  roll: "°",
  hill: "°",
};

export const RANGE: Record<PieceParamKey, [number, number, number]> = {
  len: [4, 60, 1],
  pitch: [-80, 80, 5],
  yaw: [-180, 180, 5],
  bank: [-60, 60, 5],
  roll: [-360, 360, 15],
  hill: [5, 60, 5],
};

export function newPiece(type: string): Piece {
  const d = PARTS[type];
  const p: Piece = {
    t: type,
    len: d?.len ?? 10,
    pitch: d?.pitch ?? 0,
    yaw: d?.yaw ?? 0,
    bank: d?.bank ?? 0,
    roll: d?.roll ?? 0,
    hill: d?.hill ?? 0,
  };
  return p;
}

export function rangeOf(type: string, key: PieceParamKey): [number, number, number] {
  return PARTS[type]?.range?.[key] ?? RANGE[key];
}
