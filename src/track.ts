import { V } from "./math";
import { PARTS } from "./parts";
import type { AutoLink, Frame, Piece, SampledFrame, Vec3 } from "./types";

export const DS = 0.5;
export const PLATFORM = 9;
export const RMIN = 13;

export interface BuildTrackResult {
  frames: Frame[];
  totalLen: number;
  userEndFrame: Frame;
  courseConnected: boolean;
  connectionStale: boolean;
}

export function courseKey(startY: number, pieces: Piece[]): string {
  return JSON.stringify({ startY, pieces });
}

export function buildFrames(
  startY: number,
  pieces: Piece[],
  autoLink: AutoLink | null
): BuildTrackResult {
  const D = Math.PI / 180;
  const out: Frame[] = [];
  let p: Vec3 = [0, startY, 0];
  let f: Vec3 = [0, 0, 1];
  let r0: Vec3 = [1, 0, 0];
  let phi = 0;
  let s = 0;

  const push = (lift?: boolean, brake?: boolean, stn?: boolean, isAuto?: boolean) => {
    const u0 = V.norm(V.cross(f, r0));
    const u = V.rot(u0, f, phi);
    const r = V.rot(r0, f, phi);
    out.push({
      p: [p[0], p[1], p[2]],
      f: [f[0], f[1], f[2]],
      u,
      r,
      s,
      lift: !!lift,
      brake: !!brake,
      st: !!stn,
      auto: !!isAuto,
      k: 0,
      ku: 0,
    });
  };

  push(false, false, true);

  {
    const n = Math.round(PLATFORM / DS);
    const st = PLATFORM / n;
    for (let i = 0; i < n; i++) {
      p = V.add(p, V.mul(f, st));
      s += st;
      push(false, false, true);
    }
  }

  for (const pc of pieces) {
    const def = PARTS[pc.t];
    if (!def) continue;
    const L = Math.max(1, pc.len);
    const n = Math.max(2, Math.round(L / DS));
    const st = L / n;
    const th0 = Math.asin(Math.max(-1, Math.min(1, f[1])));
    const tgt = (pc.pitch || 0) * D;
    const amp = (pc.hill || 0) * D;
    const need = Math.abs((def.hill ? amp : tgt) - th0) * RMIN * 1.5;
    const Ltr = Math.min(L * 0.9, Math.max(2, need));
    const maxD = st / RMIN;
    let prevBank = 0;
    const isLoop = !!def.rel;
    const loopAxis: Vec3 = [r0[0], r0[1], r0[2]];
    const loopShift = isLoop ? (Math.abs(pc.pitch || 0) / 360) * 3.2 : 0;
    let prevLat = 0;

    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n;
      let dP: number;
      if (isLoop) {
        dP = (tgt * (0.6 + 0.75 * Math.sin(Math.PI * (t - 0.5 / n)))) / (n * 1.077);
      } else {
        const x = Math.min(1, (t * L) / Ltr);
        const S = x * x * (3 - 2 * x);
        const want = def.hill
          ? th0 * (1 - S) + amp * Math.sin(2 * Math.PI * t)
          : th0 + (tgt - th0) * S;
        const cur = Math.asin(Math.max(-1, Math.min(1, f[1])));
        dP = Math.max(-maxD, Math.min(maxD, want - cur));
      }

      let dR = ((pc.roll || 0) * D) / n;
      if (pc.bank) {
        const b = pc.bank * Math.sin(Math.PI * t) * D;
        dR += b - prevBank;
        prevBank = b;
      }
      const dY = ((pc.yaw || 0) * D) / n;

      if (isLoop) {
        const lat = loopShift * (t - Math.sin(2 * Math.PI * t) / (2 * Math.PI));
        const dLat = lat - prevLat;
        prevLat = lat;
        const dp = V.add(V.mul(f, st), V.mul(loopAxis, dLat));
        p = V.add(p, dp);
        s += V.len(dp);
        f = V.rot(f, r0, -dP);
        let u0 = V.norm(V.cross(f, r0));
        f = V.norm(f);
        u0 = V.norm(V.cross(f, r0));
        r0 = V.norm(V.cross(u0, f));
        const fAct = V.norm(dp);
        const rAct = V.norm(V.cross(u0, fAct));
        const uAct = V.norm(V.cross(fAct, rAct));
        phi -= dR;
        const u = V.rot(uAct, fAct, phi);
        const r = V.rot(rAct, fAct, phi);
        out.push({
          p: [p[0], p[1], p[2]],
          f: fAct,
          u,
          r,
          s,
          lift: !!def.lift,
          brake: !!def.brake,
          st: false,
          auto: false,
          k: 0,
          ku: 0,
        });
      } else {
        p = V.add(p, V.mul(f, st));
        s += st;
        f = V.rot(f, r0, -dP);
        let u0 = V.norm(V.cross(f, r0));
        f = V.rot(f, u0, dY);
        r0 = V.rot(r0, u0, dY);
        f = V.norm(f);
        u0 = V.norm(V.cross(f, r0));
        r0 = V.norm(V.cross(u0, f));
        {
          const cand = V.cross([0, 1, 0], f);
          if (V.len(cand) > 0.17) {
            const c = V.norm(cand);
            if (V.dot(c, r0) > 0.9) r0 = c;
          }
        }
        phi -= dR;
        push(def.lift, def.brake);
      }
    }
  }

  const userEndFrame = out[out.length - 1];
  const key = courseKey(startY, pieces);
  const courseConnected = !!(
    autoLink &&
    autoLink.sourceKey === key &&
    autoLink.route &&
    autoLink.route.length > 1
  );
  const connectionStale = !!autoLink && !courseConnected;

  if (courseConnected && autoLink) {
    const route = autoLink.route;
    const startR: Vec3 = [...userEndFrame.r];
    let linkTravel = 0;
    for (let i = 1; i < route.length; i++) {
      const prev = p;
      const next = route[Math.min(route.length - 1, i + 1)];
      p = [...route[i]];
      const ds = V.len(V.sub(p, prev));
      if (ds < 1e-5) continue;
      s += ds;
      linkTravel += ds;
      f = V.norm(V.sub(next, route[Math.max(0, i - 1)]));
      let rr = V.cross([0, 1, 0], f);
      if (V.len(rr) < 0.08) rr = out[out.length - 1].r;
      else rr = V.norm(rr);
      const rt = Math.min(1, linkTravel / 12);
      const rs = rt * rt * (3 - 2 * rt);
      let sr = V.sub(startR, V.mul(f, V.dot(startR, f)));
      if (V.len(sr) < 0.05) sr = out[out.length - 1].r;
      else sr = V.norm(sr);
      const rollAng = Math.atan2(V.dot(V.cross(sr, rr), f), V.dot(sr, rr));
      r0 = V.norm(V.rot(sr, f, rollAng * rs));
      phi = 0;
      push(false, i > route.length - 1 - PLATFORM / DS, false, true);
    }
  }

  {
    let onChain = false;
    for (const fr of out) {
      if (fr.lift) {
        onChain = true;
      } else if (onChain) {
        if (fr.f[1] >= -0.02) fr.lift = true;
        else onChain = false;
      }
    }
  }

  for (let i = 0; i < out.length - 1; i++) {
    const ds = out[i + 1].s - out[i].s;
    const df = V.sub(out[i + 1].f, out[i].f);
    out[i].ku = ds > 0 ? V.dot(df, out[i].u) / ds : 0;
  }
  if (out.length > 1) out[out.length - 1].ku = out[out.length - 2].ku;

  return {
    frames: out,
    totalLen: s,
    userEndFrame,
    courseConnected,
    connectionStale,
  };
}

export function sampleAt(frames: Frame[], totalLen: number, sInput: number): SampledFrame {
  const s = Math.max(0, Math.min(totalLen, sInput));
  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (frames[m].s <= s) lo = m;
    else hi = m;
  }
  const A = frames[lo];
  const B = frames[hi];
  const d = B.s - A.s;
  const t = d > 1e-9 ? (s - A.s) / d : 0;
  const f = V.norm(V.lerp(A.f, B.f, t));
  let u = V.norm(V.lerp(A.u, B.u, t));
  const r = V.norm(V.cross(u, f));
  u = V.norm(V.cross(f, r));
  return {
    p: V.lerp(A.p, B.p, t),
    f,
    u,
    r,
    ku: A.ku + (B.ku - A.ku) * t,
    lift: A.lift,
    brake: A.brake,
    st: A.st,
  };
}

/* --- 自動接続（Dubins経路） --- */
export function routeIsSafe(route: Vec3[], baseFrames: Frame[]) {
  let minY = 1e9;
  let minR = 1e9;
  let collision = false;
  for (const p of route) minY = Math.min(minY, p[1]);
  for (let i = 2; i < route.length - 2; i++) {
    const a = V.norm(V.sub(route[i], route[i - 1]));
    const b = V.norm(V.sub(route[i + 1], route[i]));
    const ang = Math.acos(Math.max(-1, Math.min(1, V.dot(a, b))));
    if (ang > 1e-5) minR = Math.min(minR, V.len(V.sub(route[i + 1], route[i])) / ang);
  }
  for (let i = 10; i < route.length - 10 && !collision; i += 3) {
    const p = route[i];
    for (let j = 8; j < baseFrames.length - 10; j += 4) {
      if (V.len(V.sub(p, baseFrames[j].p)) < 2.4) {
        collision = true;
        break;
      }
    }
  }
  return { ok: minY >= 0.65 && minR >= RMIN * 0.72 && !collision, minY, minR, collision };
}

const mod2pi = (a: number): number => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

type DubinsType = "LSL" | "RSR" | "LSR" | "RSL" | "RLR" | "LRL";

function dubinsParams(
  type: DubinsType,
  alpha: number,
  beta: number,
  d: number
): [number, number, number] | null {
  const sa = Math.sin(alpha);
  const sb = Math.sin(beta);
  const ca = Math.cos(alpha);
  const cb = Math.cos(beta);
  const cab = Math.cos(alpha - beta);
  let p2: number;
  let tmp: number;
  let t: number;
  let p: number;
  let q: number;

  if (type === "LSL") {
    p2 = 2 + d * d - 2 * cab + 2 * d * (sa - sb);
    if (p2 < 0) return null;
    tmp = Math.atan2(cb - ca, d + sa - sb);
    t = mod2pi(-alpha + tmp);
    p = Math.sqrt(p2);
    q = mod2pi(beta - tmp);
  } else if (type === "RSR") {
    p2 = 2 + d * d - 2 * cab + 2 * d * (-sa + sb);
    if (p2 < 0) return null;
    tmp = Math.atan2(ca - cb, d - sa + sb);
    t = mod2pi(alpha - tmp);
    p = Math.sqrt(p2);
    q = mod2pi(-beta + tmp);
  } else if (type === "LSR") {
    p2 = -2 + d * d + 2 * cab + 2 * d * (sa + sb);
    if (p2 < 0) return null;
    p = Math.sqrt(p2);
    tmp = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p);
    t = mod2pi(-alpha + tmp);
    q = mod2pi(-beta + tmp);
  } else if (type === "RSL") {
    p2 = d * d - 2 + 2 * cab - 2 * d * (sa + sb);
    if (p2 < 0) return null;
    p = Math.sqrt(p2);
    tmp = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p);
    t = mod2pi(alpha - tmp);
    q = mod2pi(beta - tmp);
  } else if (type === "RLR") {
    tmp = (6 - d * d + 2 * cab + 2 * d * (sa - sb)) / 8;
    if (Math.abs(tmp) > 1) return null;
    p = mod2pi(2 * Math.PI - Math.acos(tmp));
    t = mod2pi(alpha - Math.atan2(ca - cb, d - sa + sb) + p / 2);
    q = mod2pi(alpha - beta - t + p);
  } else {
    tmp = (6 - d * d + 2 * cab + 2 * d * (-sa + sb)) / 8;
    if (Math.abs(tmp) > 1) return null;
    p = mod2pi(2 * Math.PI - Math.acos(tmp));
    t = mod2pi(-alpha - Math.atan2(ca - cb, d + sa - sb) + p / 2);
    q = mod2pi(beta - alpha - t + p);
  }
  return [t, p, q];
}

function sampleDubins(
  a: Vec3,
  b: Vec3,
  userEndFrame: Frame,
  startHeading: number,
  radius: number,
  type: DubinsType,
  params: [number, number, number],
  liftHeight: number
): Vec3[] {
  const modes = type.split("");
  const segs = params.map((x) => x * radius);
  const total = segs[0] + segs[1] + segs[2];
  let x = a[2];
  let z = a[0];
  let th = startHeading;
  let travel = 0;
  const flatSpeed = Math.hypot(userEndFrame.f[0], userEndFrame.f[2]);
  const m0 = Math.max(-1.5, Math.min(1.5, userEndFrame.f[1] / Math.max(0.15, flatSpeed))) * total;
  const yAt = (u: number) => {
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;
    const h00 = 1 - 10 * u3 + 15 * u4 - 6 * u5;
    const h10 = u - 6 * u3 + 8 * u4 - 3 * u5;
    const h01 = 10 * u3 - 15 * u4 + 6 * u5;
    const h11 = -4 * u3 + 7 * u4 - 3 * u5;
    const bump = 64 * u3 * (1 - u) * (1 - u) * (1 - u);
    return a[1] * h00 + m0 * h10 + b[1] * h01 + 0 * h11 + Math.max(0, liftHeight) * bump;
  };
  const route: Vec3[] = [[z, a[1], x]];
  for (let k = 0; k < 3; k++) {
    let left = segs[k];
    while (left > 1e-6) {
      const dl = Math.min(DS, left);
      const nt =
        modes[k] === "L" ? th + dl / radius : modes[k] === "R" ? th - dl / radius : th;
      if (modes[k] === "S") {
        x += Math.cos(th) * dl;
        z += Math.sin(th) * dl;
      } else if (modes[k] === "L") {
        x += radius * (Math.sin(nt) - Math.sin(th));
        z += radius * (-Math.cos(nt) + Math.cos(th));
      } else {
        x += radius * (Math.sin(th) - Math.sin(nt));
        z += radius * (Math.cos(nt) - Math.cos(th));
      }
      th = nt;
      left -= dl;
      travel += dl;
      route.push([z, yAt(Math.min(1, travel / total)), x]);
    }
  }
  route[route.length - 1] = [...b];
  return route;
}

export interface AutoRouteSuccess {
  ok: true;
  route: Vec3[];
  length: number;
  radius: number;
  type: DubinsType;
  sideValue: number;
}

export interface AutoRouteError {
  ok: false;
  error: string;
}

export function generateAutoRoute(
  frames: Frame[],
  userEndFrame: Frame | null,
  startY: number,
  variant = 0,
  marginScale = 1,
  liftHeight = 0
): AutoRouteSuccess | AutoRouteError {
  if (!userEndFrame) return { ok: false, error: "ゴール地点を見つけられませんでした。" };
  const base = frames.slice();
  const a: Vec3 = [...userEndFrame.p];
  const b: Vec3 = [0, startY, 0];
  if (a[1] < 0.65) {
    return { ok: false, error: "ゴールが地面の下にあります。最後の下りをゆるくしてください。" };
  }
  let h0 = Math.atan2(userEndFrame.f[0], userEndFrame.f[2]);
  if (Math.hypot(userEndFrame.f[0], userEndFrame.f[2]) < 0.08) h0 = 0;
  const dx = b[2] - a[2];
  const dy = b[0] - a[0];
  const theta = Math.atan2(dy, dx);
  const direct = Math.hypot(dx, dy);
  const types: DubinsType[] = ["LSL", "RSR", "LSR", "RSL", "RLR", "LRL"];
  const candidates: AutoRouteSuccess[] = [];

  for (const baseR of [RMIN, 18, 25, 34, 46, 62]) {
    const radius = baseR * marginScale;
    const d = direct / radius;
    const alpha = mod2pi(h0 - theta);
    const beta = mod2pi(-theta);
    for (const type of types) {
      const params = dubinsParams(type, alpha, beta, d);
      if (!params) continue;
      const route = sampleDubins(a, b, userEndFrame, h0, radius, type, params, liftHeight);
      const safe = routeIsSafe(route, base);
      if (!safe.ok) continue;
      const mid = route[Math.floor(route.length / 2)];
      const chord: Vec3 = [b[0] - a[0], 0, b[2] - a[2]];
      let side: Vec3 = [chord[2], 0, -chord[0]];
      if (V.len(side) < 0.1) side = [1, 0, 0];
      else side = V.norm(side);
      const sideValue = V.dot(V.sub(mid, V.mul(V.add(a, b), 0.5)), side);
      const length = route.reduce((n, pt, i) => (i ? n + V.len(V.sub(pt, route[i - 1])) : 0), 0);
      candidates.push({ ok: true, route, length, radius, type, sideValue });
    }
  }

  if (candidates.length) {
    const preferred = candidates.filter((c) => (variant % 2 ? c.sideValue < 0 : c.sideValue >= 0));
    return (preferred.length ? preferred : candidates).sort((x, y) => x.length - y.length)[0];
  }
  return {
    ok: false,
    error:
      "既存のレールを安全によけながら駅へ戻る経路が見つかりません。最後に直線かゆるいカーブを追加してください。",
  };
}
