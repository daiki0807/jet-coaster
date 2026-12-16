import { newPiece, PARTS } from "./parts";
import type { AutoLinkOptions, FrictionId, GravityId, Piece, PhysicsConfig } from "./types";

export interface SharedCoursePayload {
  startY: number;
  pieces: Piece[];
  autoLink?: AutoLinkOptions | null;
  physics?: Partial<PhysicsConfig>;
}

// URLサイズを小さく保つため、デフォルト値と同じパラメータを省略してシリアライズする
interface CompactPayload {
  y: number;
  p: Array<[string, Record<string, number>?]>;
  l?: [number, number, number];
  g?: GravityId;
  f?: FrictionId;
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeCourseToHash(payload: SharedCoursePayload): string {
  const compact: CompactPayload = {
    y: payload.startY,
    p: payload.pieces.map((pc) => {
      const def = newPiece(pc.t);
      const diff: Record<string, number> = {};
      for (const key of ["len", "pitch", "yaw", "bank", "roll", "hill"] as const) {
        if (pc[key] !== def[key]) diff[key] = pc[key];
      }
      return Object.keys(diff).length ? [pc.t, diff] : [pc.t];
    }),
  };
  if (payload.autoLink) {
    compact.l = [
      payload.autoLink.variant ?? 0,
      payload.autoLink.marginScale ?? 1,
      payload.autoLink.liftHeight ?? 0,
    ];
  }
  if (payload.physics?.gravityId && payload.physics.gravityId !== "earth") {
    compact.g = payload.physics.gravityId;
  }
  if (payload.physics?.frictionId && payload.physics.frictionId !== "normal") {
    compact.f = payload.physics.frictionId;
  }
  return "#c=" + toBase64Url(JSON.stringify(compact));
}

export function decodeCourseFromHash(hash: string): SharedCoursePayload | null {
  const m = hash.match(/(?:^#|&)c=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const raw = JSON.parse(fromBase64Url(m[1])) as CompactPayload;
    if (typeof raw.y !== "number" || !Array.isArray(raw.p)) return null;
    const pieces: Piece[] = [];
    for (const entry of raw.p) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !PARTS[entry[0]]) continue;
      const pc = newPiece(entry[0]);
      if (entry[1] && typeof entry[1] === "object") {
        for (const key of ["len", "pitch", "yaw", "bank", "roll", "hill"] as const) {
          if (typeof entry[1][key] === "number") pc[key] = entry[1][key];
        }
      }
      pieces.push(pc);
    }
    const autoLink: AutoLinkOptions | null =
      Array.isArray(raw.l) && raw.l.length === 3
        ? { variant: raw.l[0], marginScale: raw.l[1], liftHeight: raw.l[2] }
        : null;
    const physics: Partial<PhysicsConfig> = {};
    if (raw.g) physics.gravityId = raw.g;
    if (raw.f) physics.frictionId = raw.f;
    return { startY: raw.y, pieces, autoLink, physics };
  } catch {
    return null;
  }
}
