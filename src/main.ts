import * as THREE from "three";
import QRCode from "qrcode";
import "./styles.css";
import { Snd } from "./audio";
import { TelemetryGraph, updateEnergyBar } from "./graph";
import { V } from "./math";
import { buildMissionContext, evaluateNewMissions, MISSIONS, scoreRun } from "./missions";
import { LABEL, newPiece, PARTS, rangeOf, UNIT } from "./parts";
import {
  calcEnergies,
  createInitialStats,
  currentG,
  FRICTION_PRESETS,
  GRAVITY_PRESETS,
  stepPhysics,
} from "./physics";
import { CHALLENGES, PRESETS } from "./presets";
import { CoasterScene, type FrameTelemetry } from "./scene";
import { decodeCourseFromHash, encodeCourseToHash } from "./share";
import { buildFrames, courseKey, generateAutoRoute, sampleAt } from "./track";
import type {
  AutoLink,
  AutoLinkOptions,
  CarState,
  Frame,
  FrictionId,
  GhostPoint,
  GravityId,
  HeatmapMode,
  HistoryPoint,
  MissionDef,
  PhysicsConfig,
  Piece,
  PresetPieceEntry,
  RepairChallenge,
  RunStats,
  ScoreResult,
  TimeOfDay,
  Vec3,
} from "./types";

/* =========================================================================
   状態管理
   ========================================================================= */
const cv = document.getElementById("cv") as HTMLCanvasElement;
const speedLinesCv = document.getElementById("speedLines") as HTMLCanvasElement;
const speedLinesCtx = speedLinesCv.getContext("2d")!;

let coasterScene: CoasterScene;
try {
  coasterScene = new CoasterScene(cv);
} catch (e) {
  document.body.innerHTML =
    '<div style="padding:40px;font-family:sans-serif">このブラウザは 3D表示（WebGL）に対応していません。Chrome や Safari の最新版でひらいてください。</div>';
  throw e;
}

let pieces: Piece[] = [];
let startY = 8;
let frames: Frame[] = [];
let totalLen = 0;
let userEndFrame: Frame | null = null;
let autoLink: AutoLink | null = null;
let courseConnected = false;
let connectionStale = false;
let selected = -1;
let lastActionWasLink = false;

const physicsConfig: PhysicsConfig = {
  gravityId: "earth",
  frictionId: "normal",
};

let activeChallenge: RepairChallenge | null = null;

// 走行状態
const PLAY_SPEEDS = [-1, 1, 2, 4];
const REWIND_RATE = 3;
const HIST_STEP = 0.01;
const HIST_MAX = 40000;

let running = false;
let finished = false;
let playSpeed = 1;
let car: CarState = { s: 0, v: 0 };
let stats: RunStats = createInitialStats(startY, 0, physicsConfig);
let history: HistoryPoint[] = [];
let scrubIndex: number | null = null;

// ゴースト比較
let savedGhost: GhostPoint[] = [];
let showGhost = true;

// 予想フラッグ
let flagMode = false;
let flagDistance: number | null = null;

// ミッション進捗
let missionsDone: string[] = [];
try {
  missionsDone = JSON.parse(localStorage.getItem("coaster_missions") || "[]");
} catch {
  missionsDone = [];
}

/* =========================================================================
   ヒートマップ用の事前・事後テレメトリ計算
   ========================================================================= */
function computeTrackTelemetry(): FrameTelemetry[] {
  if (frames.length < 2) return [];
  const simCar: CarState = { s: 6.5, v: 1.0 };
  const simStats = createInitialStats(startY, 1.0, physicsConfig);
  const out: FrameTelemetry[] = frames.map(() => ({ speedKmh: 0, gForce: 1.0 }));
  const dt = 0.016;
  for (let step = 0; step < 3000; step++) {
    const res = stepPhysics(dt, simCar, simStats, frames, totalLen, physicsConfig);
    const idx = Math.min(frames.length - 1, Math.max(0, Math.round(simCar.s / 0.5)));
    const fr = sampleAt(frames, totalLen, simCar.s);
    const kmh = Math.abs(simCar.v) * 3.6;
    const g = currentG(fr, simCar.v, physicsConfig);
    if (kmh > out[idx].speedKmh) {
      out[idx].speedKmh = kmh;
      out[idx].gForce = g;
    }
    if (res.status !== "running") break;
  }
  // 未到達区間を前後から補間して滑らかに見せる
  for (let i = 1; i < out.length; i++) {
    if (out[i].speedKmh === 0 && i < frames.length - 1 && out[i - 1].speedKmh > 0) {
      out[i].speedKmh = out[i - 1].speedKmh;
      out[i].gForce = out[i - 1].gForce;
    }
  }
  return out;
}

function refreshTrackVisuals(): void {
  const tel = coasterScene.heatmapMode !== "normal" ? computeTrackTelemetry() : undefined;
  coasterScene.buildTrackMeshes(frames, startY, courseConnected, tel);
  coasterScene.buildGuideMeshes(courseConnected, pieces.length > 0, userEndFrame, startY);
  if (flagDistance !== null && totalLen > 0) {
    coasterScene.setPredictionFlag(sampleAt(frames, totalLen, Math.min(flagDistance, totalLen)));
  } else {
    coasterScene.setPredictionFlag(null);
  }
}

function rebuild(): void {
  const built = buildFrames(startY, pieces, autoLink);
  frames = built.frames;
  totalLen = built.totalLen;
  userEndFrame = built.userEndFrame;
  courseConnected = built.courseConnected;
  connectionStale = built.connectionStale;

  refreshTrackVisuals();
  document.getElementById("hLen")!.textContent = String(Math.round(totalLen));

  let under = false;
  for (const f of frames) {
    if (f.p[1] < 0.6) {
      under = true;
      break;
    }
  }
  const w = document.getElementById("warn")!;
  if (under) {
    w.style.display = "block";
    w.textContent =
      "⚠ コースが地面の下にもぐっています。下りをへらすか、スタートの高さを上げてみよう。";
  } else {
    w.style.display = "none";
  }
  updateConnectionUI();

  if (frames.length) {
    let cx = 0,
      cy = 0,
      cz = 0;
    for (const f of frames) {
      cx += f.p[0];
      cy += f.p[1];
      cz += f.p[2];
    }
    coasterScene.updateSunPosition(
      new THREE.Vector3(cx / frames.length, cy / frames.length, cz / frames.length)
    );
  }
}

/* =========================================================================
   自動接続
   ========================================================================= */
function createConnection(variant?: number, opts: AutoLinkOptions = {}): void {
  if (!pieces.length) return;
  const previous = autoLink;
  autoLink = null;
  const baseBuilt = buildFrames(startY, pieces, null);
  frames = baseBuilt.frames;
  totalLen = baseBuilt.totalLen;
  userEndFrame = baseBuilt.userEndFrame;

  const v = variant === undefined ? (previous ? previous.variant : 0) : variant;
  const marginScale = opts.marginScale !== undefined ? opts.marginScale : previous ? previous.marginScale : 1;
  const liftHeight = opts.liftHeight !== undefined ? opts.liftHeight : previous ? previous.liftHeight : 0;

  let chosen = v;
  let made = generateAutoRoute(frames, userEndFrame, startY, chosen, marginScale, liftHeight);
  if (!made.ok && !previous && variant === undefined) {
    chosen = (chosen + 1) % 2;
    made = generateAutoRoute(frames, userEndFrame, startY, chosen, marginScale, liftHeight);
  }
  if (!made.ok) {
    autoLink = previous;
    rebuild();
    renderList();
    flash("まだ安全につなげません", made.error);
    return;
  }
  autoLink = {
    sourceKey: courseKey(startY, pieces),
    variant: chosen,
    marginScale,
    liftHeight,
    route: made.route,
    length: made.length,
    collapsed: previous ? previous.collapsed : true,
  };
  lastActionWasLink = true;
  rebuild();
  renderList();
  fitCamera(true);
  hideMsg();
}

function removeConnection(): void {
  autoLink = null;
  lastActionWasLink = false;
  rebuild();
  renderList();
}

function updateConnectionUI(): void {
  const btn = document.getElementById("connect") as HTMLButtonElement | null;
  const info = document.getElementById("guideInfo");
  if (!btn || !info) return;
  if (!pieces.length) {
    btn.disabled = true;
    btn.textContent = "🔗 パーツを追加してね";
    info.textContent = "🟢 緑の駅からコースを作ろう";
  } else if (courseConnected) {
    btn.disabled = true;
    btn.textContent = "✓ 駅につながっています";
    info.textContent = "✓ 1周できる形につながっています";
  } else if (connectionStale) {
    btn.disabled = false;
    btn.textContent = "🔄 スタートにつなぎ直す";
    info.textContent = "⚠ 調整したので接続が外れました";
  } else {
    btn.disabled = false;
    btn.textContent = "🔗 スタートにつなぐ";
    const d = userEndFrame ? V.len(V.sub([0, startY, 0], userEndFrame.p)) : 0;
    info.textContent = `🔴 ゴールから駅まで 約${Math.round(d)} m`;
  }
  const head = document.querySelector(".linkHead .nm");
  if (head && connectionStale) head.textContent = "⚠ 自動つなぎ（つなぎ直しが必要）";
}

/* =========================================================================
   カメラ制御
   ========================================================================= */
const orbit = { yaw: 0.72, pitch: 0.36, dist: 48, ctr: [0, 9, 4] as Vec3 };
let camMode = 3;
const chase: { pos: Vec3 | null } = { pos: null };
let cameraTween: {
  ctr: Vec3;
  dist: number;
  toCtr: Vec3;
  toDist: number;
  t0: number;
  dur: number;
} | null = null;

function orbitEye(): Vec3 {
  const c = Math.cos(orbit.pitch);
  return [
    orbit.ctr[0] + Math.sin(orbit.yaw) * c * orbit.dist,
    orbit.ctr[1] + Math.sin(orbit.pitch) * orbit.dist,
    orbit.ctr[2] + Math.cos(orbit.yaw) * c * orbit.dist,
  ];
}
function moveCamera(ctr: Vec3, dist: number, animate = true): void {
  const toCtr: Vec3 = [...ctr];
  const toDist = Math.max(8, Math.min(400, dist));
  if (!animate) {
    orbit.ctr = toCtr;
    orbit.dist = toDist;
    cameraTween = null;
    return;
  }
  cameraTween = { ctr: [...orbit.ctr], dist: orbit.dist, toCtr, toDist, t0: performance.now(), dur: 360 };
}
function updateCameraTween(now: number): void {
  if (!cameraTween) return;
  const q = Math.min(1, (now - cameraTween.t0) / cameraTween.dur);
  const t = q * q * (3 - 2 * q);
  orbit.ctr = V.lerp(cameraTween.ctr, cameraTween.toCtr, t);
  orbit.dist = cameraTween.dist + (cameraTween.toDist - cameraTween.dist) * t;
  if (q >= 1) cameraTween = null;
}
function fitCamera(animate = true): void {
  if (!frames.length) return;
  const mn: Vec3 = [1e9, 1e9, 1e9];
  const mx: Vec3 = [-1e9, -1e9, -1e9];
  for (const f of frames) {
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], f.p[i]);
      mx[i] = Math.max(mx[i], f.p[i]);
    }
  }
  const ctr: Vec3 = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2 + 2, (mn[2] + mx[2]) / 2];
  const rad = Math.max(12, V.len(V.sub(mx, mn)) / 2);
  moveCamera(ctr, rad * 1.75 + 12, animate);
}
function focusFrame(fr: Frame | null): void {
  if (!fr) return;
  moveCamera(V.add(fr.p, V.mul(fr.u, 1.2)), Math.max(20, Math.min(40, orbit.dist * 0.55)), true);
}

function viewBasis() {
  const eye = orbitEye();
  const f = V.norm(V.sub(orbit.ctr, eye));
  let r = V.cross(f, [0, 1, 0]);
  if (V.len(r) < 0.05) r = [1, 0, 0];
  else r = V.norm(r);
  return { r, u: V.norm(V.cross(r, f)), f };
}
function screenOffset(x: number, y: number, dist = orbit.dist): Vec3 {
  const rect = cv.getBoundingClientRect();
  const ndx = ((x - rect.left) / rect.width) * 2 - 1;
  const ndy = 1 - ((y - rect.top) / rect.height) * 2;
  const b = viewBasis();
  const half = dist * Math.tan(THREE.MathUtils.degToRad(58) / 2);
  const asp = Math.max(0.2, rect.width / rect.height);
  return V.add(V.mul(b.r, ndx * half * asp), V.mul(b.u, ndy * half));
}
function zoomAt(x: number, y: number, factor: number): void {
  cameraTween = null;
  const old = orbit.dist;
  const next = Math.max(8, Math.min(400, old * factor));
  const off = screenOffset(x, y, old);
  orbit.ctr = V.add(orbit.ctr, V.mul(off, 1 - next / old));
  orbit.dist = next;
}
function panBy(dx: number, dy: number): void {
  cameraTween = null;
  const b = viewBasis();
  const rect = cv.getBoundingClientRect();
  const scale = (2 * orbit.dist * Math.tan(THREE.MathUtils.degToRad(58) / 2)) / Math.max(1, rect.height);
  orbit.ctr = V.add(orbit.ctr, V.add(V.mul(b.r, -dx * scale), V.mul(b.u, dy * scale)));
}
function rotateBy(dx: number, dy: number): void {
  cameraTween = null;
  orbit.yaw -= dx * 0.008;
  orbit.pitch += dy * 0.006;
  orbit.pitch = Math.max(-0.12, Math.min(1.45, orbit.pitch));
}

let mouseDrag: { x: number; y: number; pan: boolean } | null = null;
let touchGesture: { x?: number; y?: number; cx?: number; cy?: number; d?: number } | null = null;
const touchPoints = new Map<number, { x: number; y: number }>();

function touchSnapshot() {
  const a = [...touchPoints.values()];
  if (a.length < 2) return null;
  return {
    cx: (a[0].x + a[1].x) / 2,
    cy: (a[0].y + a[1].y) / 2,
    d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y),
  };
}

cv.addEventListener("pointerdown", (e) => {
  if (running || finished) return;
  if (flagMode) {
    const idx = coasterScene.pickTrackFrameIndex(e.clientX, e.clientY, frames);
    if (idx !== null) {
      flagDistance = frames[idx].s;
      coasterScene.setPredictionFlag(sampleAt(frames, totalLen, flagDistance));
      setFlagMode(false);
      return;
    }
  }
  cv.setPointerCapture(e.pointerId);
  if (e.pointerType === "touch") {
    touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
    touchGesture = touchPoints.size >= 2 ? touchSnapshot() : { x: e.clientX, y: e.clientY };
  } else {
    mouseDrag = { x: e.clientX, y: e.clientY, pan: e.button !== 0 };
  }
});

cv.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" && touchPoints.has(e.pointerId)) {
    touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPoints.size >= 2) {
      const now = touchSnapshot();
      if (now && touchGesture && touchGesture.d && touchGesture.cx !== undefined && touchGesture.cy !== undefined) {
        zoomAt(now.cx, now.cy, touchGesture.d / Math.max(1, now.d));
        panBy(now.cx - touchGesture.cx, now.cy - touchGesture.cy);
      }
      touchGesture = now;
    } else if (touchGesture && touchGesture.x !== undefined && touchGesture.y !== undefined) {
      rotateBy(e.clientX - touchGesture.x, e.clientY - touchGesture.y);
      touchGesture = { x: e.clientX, y: e.clientY };
    }
    return;
  }
  if (!mouseDrag) return;
  const dx = e.clientX - mouseDrag.x;
  const dy = e.clientY - mouseDrag.y;
  if (mouseDrag.pan) panBy(dx, dy);
  else rotateBy(dx, dy);
  mouseDrag.x = e.clientX;
  mouseDrag.y = e.clientY;
});

function endPointer(e: PointerEvent): void {
  if (e.pointerType === "touch") {
    touchPoints.delete(e.pointerId);
    if (touchPoints.size === 1) {
      const a = [...touchPoints.values()][0];
      touchGesture = { x: a.x, y: a.y };
    } else {
      touchGesture = touchPoints.size >= 2 ? touchSnapshot() : null;
    }
  } else {
    mouseDrag = null;
  }
}
cv.addEventListener("pointerup", endPointer);
cv.addEventListener("pointercancel", endPointer);
cv.addEventListener("contextmenu", (e) => e.preventDefault());
cv.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (running || finished) return;
    const dy = Math.max(-120, Math.min(120, e.deltaY));
    zoomAt(e.clientX, e.clientY, Math.exp(dy * 0.0018));
  },
  { passive: false }
);

/* =========================================================================
   走行グラフ＆エネルギーバー
   ========================================================================= */
const graphCv = document.getElementById("graphCv") as HTMLCanvasElement;
const telemetryGraph = new TelemetryGraph(graphCv, (idx) => {
  if (!history[idx]) return;
  scrubIndex = idx;
  running = false;
  finished = true;
  Snd.silence();
  hideMsg();
  applySnapshot(history[idx]);
  telemetryGraph.render(history, idx);
});

const eEpEl = document.getElementById("eEp")!;
const eEkEl = document.getElementById("eEk")!;
const eLossEl = document.getElementById("eLoss")!;
const eValEl = document.getElementById("eVal")!;

/* =========================================================================
   走行シミュレーション・履歴・巻き戻し
   ========================================================================= */
function recordHistory(): void {
  const last = history[history.length - 1];
  if (last && stats.t - last.t < HIST_STEP) return;
  const fr = sampleAt(frames, totalLen, car.s);
  const g = currentG(fr, car.v, physicsConfig);
  const en = calcEnergies(fr.p[1], car.v, physicsConfig, stats.peakEnergy);
  history.push({
    s: car.s,
    v: car.v,
    y: fr.p[1],
    g,
    ep: en.ep,
    ek: en.ek,
    t: stats.t,
    vmax: stats.vmax,
    gmax: stats.gmax,
    gmin: stats.gmin,
    air: stats.air,
    back: stats.back,
    stall: stats.stall,
    backT: stats.backT,
    peakEnergy: stats.peakEnergy,
  });
  if (history.length > HIST_MAX) history.splice(0, 1000);
}

function applySnapshot(sn: HistoryPoint): void {
  car.s = sn.s;
  car.v = sn.v;
  stats.t = sn.t;
  stats.vmax = sn.vmax;
  stats.gmax = sn.gmax;
  stats.gmin = sn.gmin;
  stats.air = sn.air;
  stats.back = sn.back;
  stats.stall = sn.stall;
  stats.backT = sn.backT;
  stats.peakEnergy = sn.peakEnergy;
}

function saveGhostFromHistory(): void {
  if (history.length < 5) return;
  const step = Math.max(1, Math.floor(history.length / 400));
  savedGhost = [];
  for (let i = 0; i < history.length; i += step) {
    savedGhost.push({ t: history[i].t, s: history[i].s, v: history[i].v });
  }
  const last = history[history.length - 1];
  savedGhost.push({ t: last.t, s: last.s, v: last.v });
  refreshGhostBtn();
}

function sampleGhostAt(t: number): number | null {
  if (!showGhost || savedGhost.length < 2) return null;
  if (t <= savedGhost[0].t) return savedGhost[0].s;
  if (t >= savedGhost[savedGhost.length - 1].t) return savedGhost[savedGhost.length - 1].s;
  let lo = 0;
  let hi = savedGhost.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (savedGhost[m].t <= t) lo = m;
    else hi = m;
  }
  const a = savedGhost[lo];
  const b = savedGhost[hi];
  const r = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return a.s + (b.s - a.s) * r;
}

function startRun(): void {
  if (!pieces.length) {
    flash("パーツをおいてね", "左のパーツをクリックするとコースがのびます");
    return;
  }
  setFlagMode(false);
  rebuild();
  running = true;
  finished = false;
  scrubIndex = null;
  car = { s: 6.5, v: 1.0 };
  history.length = 0;
  setPlaySpeed(1);
  stats = createInitialStats(startY, 1.0, physicsConfig);
  hideMsg();
  Snd.start();
  document.getElementById("run")!.style.display = "none";
  document.getElementById("reset")!.style.display = "";
  document.getElementById("side")!.classList.add("run");
  document.getElementById("stage")!.classList.add("run");
}

function stopRun(): void {
  running = false;
  finished = false;
  scrubIndex = null;
  history.length = 0;
  setPlaySpeed(1);
  Snd.silence();
  document.getElementById("run")!.style.display = "";
  document.getElementById("reset")!.style.display = "none";
  document.getElementById("side")!.classList.remove("run");
  document.getElementById("stage")!.classList.remove("run");
  chase.pos = null;
  coasterScene.placeGhost(null);
  hideMsg();
  telemetryGraph.render([]);
}

function rewind(dt: number): void {
  if (!history.length) {
    setPlaySpeed(1);
    return;
  }
  const target = stats.t - dt * REWIND_RATE;
  while (history.length > 1 && history[history.length - 1].t > target) history.pop();
  applySnapshot(history[history.length - 1]);
  scrubIndex = history.length - 1;
  if (history.length <= 1) {
    history.length = 0;
    scrubIndex = null;
    setPlaySpeed(1);
  }
}

function setPlaySpeed(sp: number): void {
  playSpeed = sp;
  document.querySelectorAll<HTMLButtonElement>("#speedseg button").forEach((b) => {
    const on = Number(b.dataset.speed) === sp;
    b.classList.toggle("on", on);
    b.classList.toggle("rew", on && sp < 0);
  });
  if (sp < 0) {
    if (finished) {
      finished = false;
      document.getElementById("side")!.classList.add("run");
    }
    running = true;
    hideMsg();
  }
}

function shiftPlaySpeed(d: number): void {
  if (!running && !finished) return;
  const i = PLAY_SPEEDS.indexOf(playSpeed);
  setPlaySpeed(PLAY_SPEEDS[Math.max(0, Math.min(PLAY_SPEEDS.length - 1, i + d))]);
}

function scoreHTML(sc: ScoreResult): string {
  return (
    `<div class="rank">${"★".repeat(sc.stars)}<span class="off">${"★".repeat(5 - sc.stars)}</span></div>` +
    `<div class="total">スリル点数 <b>${sc.total}</b> てん</div>` +
    '<div class="score">' +
    sc.rows
      .map(
        (r) =>
          `<div>${r[0]}</div><div class="m">${r[1]}</div><div class="p${r[2] < 0 ? " pen" : ""}">${r[2] > 0 ? "+" : ""}${r[2]}</div>`
      )
      .join("") +
    "</div>"
  );
}

function missionHTML(got: MissionDef[]): string {
  if (!got.length) return "";
  return (
    '<div class="cleared">🎉 ミッションクリア！<br>' +
    got.map((m) => `${m.ic} ${m.n}`).join("<br>") +
    "</div>"
  );
}

function finishRun(): void {
  if (finished) return;
  finished = true;
  running = false;
  saveGhostFromHistory();
  Snd.silence();
  Snd.fanfare();
  document.getElementById("side")!.classList.remove("run");
  const sc = scoreRun(stats, totalLen, true);
  const ctx = buildMissionContext(stats, pieces, true);
  const got = evaluateNewMissions(ctx, missionsDone);
  if (got.length) {
    missionsDone.push(...got.map((m) => m.id));
    try {
      localStorage.setItem("coaster_missions", JSON.stringify(missionsDone));
    } catch {
      // ignore
    }
    renderMissions();
  }
  const chalCleared = activeChallenge && activeChallenge.checkClear(ctx);
  const chalHtml = chalCleared
    ? `<div class="cleared">🔧 修理チャレンジ「${activeChallenge!.level}」クリア！</div>`
    : activeChallenge
      ? `<div class="next">🔧 チャレンジ目標：${activeChallenge.goalText}（あと少し！）</div>`
      : "";
  const flagHtml =
    flagDistance !== null
      ? `<div class="next">🚩 予想フラッグ（${Math.round(flagDistance)}m）まで到達できたよ！</div>`
      : "";

  flash(
    "ゴール！ 🎉",
    scoreHTML(sc) +
      chalHtml +
      flagHtml +
      `<div class="next">かかった時間 ${stats.t.toFixed(1)} 秒　／　いちばん軽いG ${stats.gmin.toFixed(1)} G</div>` +
      missionHTML(got)
  );
}

function failRun(why: string): void {
  if (finished) return;
  finished = true;
  running = false;
  saveGhostFromHistory();
  Snd.silence();
  Snd.sad();
  document.getElementById("side")!.classList.remove("run");
  const ctx = buildMissionContext(stats, pieces, false);
  const got = evaluateNewMissions(ctx, missionsDone);
  if (got.length) {
    missionsDone.push(...got.map((m) => m.id));
    try {
      localStorage.setItem("coaster_missions", JSON.stringify(missionsDone));
    } catch {
      // ignore
    }
    renderMissions();
  }
  const flagHtml =
    flagDistance !== null
      ? `<div class="next">🚩 予想フラッグ：${Math.round(flagDistance)}m ／ じっさいの最高到達：${Math.round(car.s)}m</div>`
      : "";
  flash(
    why,
    "スピードが足りません。<br>" +
      "① スタートの高さを上げる　② まきあげを長く・急にする<br>" +
      "③ 高いところにある山やループを小さくする" +
      flagHtml +
      `<div class="next">ここまでの記録：最高 ${(stats.vmax * 3.6).toFixed(0)} km/h ／ ふわっと ${stats.air.toFixed(1)} 秒</div>` +
      missionHTML(got)
  );
}

function flash(big: string, sm?: string): void {
  const m = document.getElementById("msg")!;
  m.querySelector(".big")!.textContent = big;
  m.querySelector(".sm")!.innerHTML = sm || "";
  m.style.display = "block";
}
function hideMsg(): void {
  document.getElementById("msg")!.style.display = "none";
}

/* =========================================================================
   一人称スピード線オーバーレイ
   ========================================================================= */
function drawSpeedLines(speedKmh: number, active: boolean): void {
  const w = cv.clientWidth || window.innerWidth;
  const h = cv.clientHeight || window.innerHeight;
  if (speedLinesCv.width !== w || speedLinesCv.height !== h) {
    speedLinesCv.width = w;
    speedLinesCv.height = h;
  }
  speedLinesCtx.clearRect(0, 0, w, h);
  if (!active || speedKmh < 48) return;

  const intensity = Math.min(1, (speedKmh - 48) / 55);
  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.hypot(cx, cy);
  const count = Math.round(14 + intensity * 22);
  speedLinesCtx.strokeStyle = `rgba(255,255,255,${(0.18 + intensity * 0.34).toFixed(2)})`;
  speedLinesCtx.lineWidth = 1.6;
  const t = performance.now() * 0.012;
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2 + Math.sin(t + i * 3.1) * 0.04;
    const r0 = maxR * (0.56 + ((i * 37 + Math.floor(t * 7)) % 17) * 0.014);
    speedLinesCtx.beginPath();
    speedLinesCtx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    speedLinesCtx.lineTo(cx + Math.cos(ang) * maxR, cy + Math.sin(ang) * maxR);
    speedLinesCtx.stroke();
  }
}

/* =========================================================================
   毎フレーム更新
   ========================================================================= */
let last = performance.now();
let graphTick = 0;

function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  coasterScene.resize();
  updateCameraTween(now);
  coasterScene.tickAmbient(dt);

  if (playSpeed < 0 && (running || finished)) {
    rewind(dt);
  } else if (running) {
    for (let k = 0; k < playSpeed && running; k++) {
      recordHistory();
      const res = stepPhysics(dt, car, stats, frames, totalLen, physicsConfig);
      if (res.status === "finished") finishRun();
      else if (res.status === "failed") failRun(res.reason);
    }
  }

  coasterScene.guideGroup.visible = !running && !finished;

  if (running || finished) {
    const fr = sampleAt(frames, totalLen, car.s);
    const gNow = currentG(fr, car.v, physicsConfig);
    if (running && playSpeed > 0) stats.gmax = Math.max(stats.gmax, gNow);
    Snd.update(dt * Math.max(1, playSpeed), car.v, fr, running && playSpeed > 0, gNow);

    for (let i = 0; i < 3; i++) {
      const cfr = sampleAt(frames, totalLen, Math.max(0.05, car.s - i * 2.75));
      const cg = currentG(cfr, car.v, physicsConfig);
      coasterScene.placeCar(i, cfr, dt, running, cg, !(camMode === 1 && i === 0));
    }

    // ゴースト車両
    const ghostS = sampleGhostAt(stats.t);
    if (ghostS !== null && running) {
      coasterScene.placeGhost(sampleAt(frames, totalLen, Math.min(totalLen, ghostS)));
    } else {
      coasterScene.placeGhost(null);
    }

    const cam = coasterScene.camera;
    if (camMode === 1) {
      const targetFov = 72 + Math.min(18, Math.abs(car.v) * 0.65);
      cam.fov += (targetFov - cam.fov) * Math.min(1, dt * 6);
      cam.updateProjectionMatrix();
      const eye = V.add(fr.p, V.add(V.mul(fr.u, 1.05), V.mul(fr.f, 0.52)));
      const look = V.add(eye, V.add(V.mul(fr.f, 10), V.mul(fr.u, -0.35)));
      cam.up.set(fr.u[0], fr.u[1], fr.u[2]);
      cam.position.set(eye[0], eye[1], eye[2]);
      cam.lookAt(look[0], look[1], look[2]);
    } else {
      if (Math.abs(cam.fov - 62) > 0.1) {
        cam.fov = 62;
        cam.updateProjectionMatrix();
      }
      const up = V.norm(V.lerp([0, 1, 0], fr.u, 0.45));
      const climbBoost = Math.max(0, fr.f[1]) * 4.2;
      const want = V.add(fr.p, V.add(V.mul(fr.f, -7.8), V.mul(up, 4.0 + climbBoost)));
      chase.pos = chase.pos ? V.lerp(chase.pos, want, Math.min(1, dt * 8)) : want;
      if (chase.pos[1] < 1.2) chase.pos[1] = 1.2;
      cam.up.set(up[0], up[1], up[2]);
      cam.position.set(chase.pos[0], chase.pos[1], chase.pos[2]);
      const tgt = V.add(fr.p, V.mul(fr.u, 0.9));
      cam.lookAt(tgt[0], tgt[1], tgt[2]);
    }

    coasterScene.updateSunPosition(new THREE.Vector3(fr.p[0], fr.p[1], fr.p[2]));

    const kmh = Math.abs(car.v) * 3.6;
    document.getElementById("hSpd")!.textContent = kmh.toFixed(0);
    document.getElementById("hHgt")!.textContent = fr.p[1].toFixed(1);
    document.getElementById("hAir")!.textContent = stats.air.toFixed(1);
    const ge = document.getElementById("hG")!;
    ge.textContent = gNow.toFixed(1);
    ge.style.color = gNow > 4.0 ? "#e0463c" : gNow < 0.3 ? "#2f7de1" : "";

    const en = calcEnergies(fr.p[1], car.v, physicsConfig, stats.peakEnergy);
    updateEnergyBar(eEpEl, eEkEl, eLossEl, eValEl, en, stats.peakEnergy);
    drawSpeedLines(kmh, camMode === 1 && running && playSpeed > 0);

    if (++graphTick % 3 === 0) {
      telemetryGraph.render(history, scrubIndex ?? undefined);
    }

    if (running && playSpeed > 0 && stats.back && Math.abs(car.v) < 6) {
      flash(
        "もどっている…",
        "スピードが足りなかったみたい。<br>スタートを高くするか、ループを小さくしてみよう。"
      );
    } else if (running && (playSpeed < 0 || (!finished && Math.abs(car.v) >= 6))) {
      hideMsg();
    }
  } else {
    const cam = coasterScene.camera;
    if (Math.abs(cam.fov - 58) > 0.1) {
      cam.fov = 58;
      cam.updateProjectionMatrix();
    }
    const eye = orbitEye();
    cam.up.set(0, 1, 0);
    cam.position.set(eye[0], eye[1], eye[2]);
    cam.lookAt(orbit.ctr[0], orbit.ctr[1], orbit.ctr[2]);
    document.getElementById("hSpd")!.textContent = "0";
    document.getElementById("hHgt")!.textContent = startY.toFixed(1);
    document.getElementById("hG")!.textContent = (
      GRAVITY_PRESETS[physicsConfig.gravityId].g / 9.8
    ).toFixed(1);
    document.getElementById("hG")!.style.color = "";
    document.getElementById("hAir")!.textContent = "0.0";

    const idleEn = calcEnergies(startY, 0, physicsConfig, Math.max(10, GRAVITY_PRESETS[physicsConfig.gravityId].g * Math.max(1, startY)));
    updateEnergyBar(eEpEl, eEkEl, eLossEl, eValEl, idleEn, Math.max(10, idleEn.total));
    drawSpeedLines(0, false);

    if (frames.length) {
      for (let i = 0; i < 3; i++) {
        const cfr = sampleAt(frames, totalLen, Math.max(0.2, 6.5 - i * 2.75));
        coasterScene.placeCar(i, cfr, dt, false, 1.0, true);
      }
    }
  }

  coasterScene.render();
  requestAnimationFrame(frame);
}

/* =========================================================================
   UI構築・イベント
   ========================================================================= */
function buildPalette(): void {
  const boxes: Record<string, HTMLElement> = {
    basic: document.getElementById("g_basic")!,
    sys: document.getElementById("g_sys")!,
    curve: document.getElementById("g_curve")!,
    thrill: document.getElementById("g_thrill")!,
  };
  for (const key in PARTS) {
    const d = PARTS[key];
    const b = document.createElement("button");
    b.className = "part";
    b.innerHTML = `<span class="ic">${d.ic}</span><span>${d.n}</span>`;
    b.onclick = () => {
      pieces.push(newPiece(key));
      selected = pieces.length - 1;
      lastActionWasLink = false;
      rebuild();
      renderList();
    };
    boxes[d.g].appendChild(b);
  }
}

function buildLabControls(): void {
  const gravBox = document.getElementById("gravPills")!;
  gravBox.innerHTML = "";
  (Object.keys(GRAVITY_PRESETS) as GravityId[]).forEach((id) => {
    const p = GRAVITY_PRESETS[id];
    const b = document.createElement("button");
    b.className = "pill" + (physicsConfig.gravityId === id ? " on" : "");
    b.textContent = `${p.icon} ${p.label}`;
    b.onclick = () => {
      physicsConfig.gravityId = id;
      buildLabControls();
      refreshTrackVisuals();
    };
    gravBox.appendChild(b);
  });

  const fricBox = document.getElementById("fricPills")!;
  fricBox.innerHTML = "";
  (Object.keys(FRICTION_PRESETS) as FrictionId[]).forEach((id) => {
    const p = FRICTION_PRESETS[id];
    const b = document.createElement("button");
    b.className = "pill" + (physicsConfig.frictionId === id ? " on" : "");
    b.textContent = p.label;
    b.onclick = () => {
      physicsConfig.frictionId = id;
      buildLabControls();
      refreshTrackVisuals();
    };
    fricBox.appendChild(b);
  });
}

function renderChallenges(): void {
  const box = document.getElementById("challenges")!;
  box.innerHTML = "";
  for (const ch of CHALLENGES) {
    const b = document.createElement("button");
    b.className = "chalBtn" + (activeChallenge?.id === ch.id ? " active" : "");
    const tagCls = ch.level === "スロー" ? "slow" : ch.level === "ミディアム" ? "mid" : "high";
    b.innerHTML = `<span class="chalTag ${tagCls}">${ch.level}</span><span>${ch.name}</span>`;
    b.onclick = () => {
      if (
        (pieces.length || autoLink) &&
        activeChallenge?.id !== ch.id &&
        !confirm("いまのコースを修理チャレンジに入れかえますか？")
      ) {
        return;
      }
      stopRun();
      activeChallenge = ch;
      physicsConfig.gravityId = "earth";
      physicsConfig.frictionId = "normal";
      buildLabControls();
      loadCourse(ch.p, ch.y);
      renderChallenges();
      updateChallengeBanner();
    };
    box.appendChild(b);
  }
}

function updateChallengeBanner(): void {
  const el = document.getElementById("chalBanner")!;
  if (!activeChallenge) {
    el.style.display = "none";
    return;
  }
  el.style.display = "block";
  el.innerHTML =
    `<div class="ct"><span>${activeChallenge.name}（${activeChallenge.level}）</span>` +
    `<button class="chClose" id="chCloseBtn">とじる</button></div>` +
    `<div>🎯 目標：<b>${activeChallenge.goalText}</b></div>` +
    `<div class="chHint">💡 ヒント：${activeChallenge.hint}</div>`;
  document.getElementById("chCloseBtn")!.onclick = () => {
    activeChallenge = null;
    updateChallengeBanner();
    renderChallenges();
  };
}

function renderMissions(): void {
  const box = document.getElementById("missions")!;
  box.innerHTML = "";
  for (const m of MISSIONS) {
    const d = document.createElement("div");
    d.className = "mis" + (missionsDone.includes(m.id) ? " done" : "");
    d.textContent = (missionsDone.includes(m.id) ? "✅ " : m.ic + " ") + m.n;
    box.appendChild(d);
  }
  document.getElementById("misCount")!.textContent = `${missionsDone.length}/${MISSIONS.length}`;
}

function renderList(): void {
  const el = document.getElementById("list")!;
  el.innerHTML = "";
  if (!pieces.length) {
    el.innerHTML = '<div class="empty">上のパーツをクリックして<br>コースをつくろう！</div>';
    renderEditor();
    return;
  }
  pieces.forEach((pc, i) => {
    const d = PARTS[pc.t];
    const row = document.createElement("div");
    row.className = "row" + (i === selected ? " sel" : "");
    row.innerHTML = `<span class="no">${i + 1}</span><span class="ic">${d.ic}</span><span class="nm">${d.n}</span>`;
    const mk = (txt: string, cls: string | null, fn: () => void) => {
      const b = document.createElement("button");
      b.textContent = txt;
      if (cls) b.className = cls;
      b.onclick = (e) => {
        e.stopPropagation();
        fn();
      };
      row.appendChild(b);
    };
    mk("↑", null, () => {
      if (i > 0) {
        [pieces[i - 1], pieces[i]] = [pieces[i], pieces[i - 1]];
        selected = i - 1;
        lastActionWasLink = false;
        rebuild();
        renderList();
      }
    });
    mk("↓", null, () => {
      if (i < pieces.length - 1) {
        [pieces[i + 1], pieces[i]] = [pieces[i], pieces[i + 1]];
        selected = i + 1;
        lastActionWasLink = false;
        rebuild();
        renderList();
      }
    });
    mk("✕", "del", () => {
      pieces.splice(i, 1);
      selected = Math.min(selected, pieces.length - 1);
      lastActionWasLink = false;
      rebuild();
      renderList();
    });
    row.onclick = () => {
      selected = i;
      renderList();
    };
    el.appendChild(row);
  });

  if (autoLink) {
    const link = autoLink;
    const group = document.createElement("div");
    group.className = "linkGroup";
    const head = document.createElement("div");
    head.className = "linkHead";
    head.innerHTML = `<span>${link.collapsed ? "▶" : "▼"}</span><span class="nm">${
      connectionStale ? "⚠ 自動つなぎ（つなぎ直しが必要）" : "🔗 自動つなぎ"
    }</span><span>${Math.round(link.length || 0)}m</span>`;
    const del = document.createElement("button");
    del.textContent = "✕";
    del.title = "自動つなぎを削除";
    del.onclick = (e) => {
      e.stopPropagation();
      removeConnection();
    };
    head.appendChild(del);
    head.onclick = () => {
      link.collapsed = !link.collapsed;
      renderList();
    };
    group.appendChild(head);
    if (!link.collapsed) {
      const body = document.createElement("div");
      body.className = "linkBody";
      body.innerHTML =
        '<div class="steps">① ゴールの向きをなめらかに戻す<br>② コースの外側を安全に回る<br>③ 同じ向きで緑の駅へ入る</div>';
      const fld = (
        name: string,
        min: number,
        max: number,
        step: number,
        value: number,
        onchange: (v: number) => void
      ) => {
        const f = document.createElement("div");
        f.className = "fld";
        f.innerHTML = `<label><span>${name}</span><b>${value}</b></label>`;
        const r = document.createElement("input");
        r.type = "range";
        r.min = String(min);
        r.max = String(max);
        r.step = String(step);
        r.value = String(value);
        r.onchange = () => onchange(Number(r.value));
        f.appendChild(r);
        body.appendChild(f);
      };
      fld("まわり道の大きさ", 0.8, 1.8, 0.1, link.marginScale, (v) =>
        createConnection(link.variant, { marginScale: v, liftHeight: link.liftHeight })
      );
      fld("つなぎ部分の高さ", 0, 20, 2, link.liftHeight, (v) =>
        createConnection(link.variant, { marginScale: link.marginScale, liftHeight: v })
      );
      const bs = document.createElement("div");
      bs.className = "btns";
      const alt = document.createElement("button");
      alt.className = "btn";
      alt.textContent = "↔ 別のつなぎ方";
      alt.onclick = () =>
        createConnection((link.variant + 1) % 2, {
          marginScale: link.marginScale,
          liftHeight: link.liftHeight,
        });
      const again = document.createElement("button");
      again.className = "btn";
      again.textContent = "↻ つなぎ直す";
      again.onclick = () =>
        createConnection(link.variant, {
          marginScale: link.marginScale,
          liftHeight: link.liftHeight,
        });
      bs.append(alt, again);
      body.appendChild(bs);
      group.appendChild(body);
    }
    el.appendChild(group);
  }
  renderEditor();
}

function renderEditor(): void {
  const wrap = document.getElementById("editorWrap")!;
  const ed = document.getElementById("editor")!;
  if (selected < 0 || selected >= pieces.length) {
    wrap.style.display = "none";
    return;
  }
  const pc = pieces[selected];
  const d = PARTS[pc.t];
  wrap.style.display = "";
  document.getElementById("editorTitle")!.textContent = `${selected + 1}番目「${d.n}」の調整`;
  ed.innerHTML = "";
  for (const key of d.edit) {
    const [mn, mx, st] = rangeOf(pc.t, key);
    const f = document.createElement("div");
    f.className = "fld";
    f.innerHTML = `<label><span>${LABEL[key]}</span><b>${pc[key]}${UNIT[key]}</b></label>`;
    const r = document.createElement("input");
    r.type = "range";
    r.min = String(mn);
    r.max = String(mx);
    r.step = String(st);
    r.value = String(pc[key]);
    r.oninput = () => {
      pc[key] = Number(r.value);
      f.querySelector("b")!.textContent = pc[key] + UNIT[key];
      lastActionWasLink = false;
      rebuild();
    };
    f.appendChild(r);
    ed.appendChild(f);
  }
}

function loadCourse(
  list: Array<PresetPieceEntry | Piece>,
  y?: number,
  linkOpts?: AutoLinkOptions | null
): void {
  autoLink = null;
  flagDistance = null;
  pieces = (list || [])
    .map((o) => {
      if (Array.isArray(o)) {
        const p = newPiece(o[0]);
        Object.assign(p, o[1]);
        return p;
      }
      const p = newPiece(o.t);
      Object.assign(p, o);
      return p;
    })
    .filter((p) => !!PARTS[p.t]);
  if (y !== undefined) startY = y;
  (document.getElementById("sh") as HTMLInputElement).value = String(startY);
  document.getElementById("shV")!.textContent = `${startY} m`;
  selected = -1;
  lastActionWasLink = false;
  rebuild();
  renderList();
  if (linkOpts) {
    createConnection(linkOpts.variant || 0, {
      marginScale: linkOpts.marginScale || 1,
      liftHeight: linkOpts.liftHeight || 0,
    });
  } else {
    fitCamera(true);
  }
}

// 予想フラッグモード
const flagBtn = document.getElementById("flagBtn") as HTMLButtonElement;
function setFlagMode(on: boolean): void {
  flagMode = on;
  flagBtn.classList.toggle("flagOn", on);
  flagBtn.textContent = on ? "🚩 レールをタップ！" : flagDistance !== null ? "🚩 旗あり" : "🚩 予想旗";
  cv.style.cursor = on ? "crosshair" : "";
}
flagBtn.onclick = () => {
  if (flagMode) {
    setFlagMode(false);
    return;
  }
  if (flagDistance !== null && confirm("いま立てている予想フラッグを消しますか？\n（キャンセルで場所を置き直せます）")) {
    flagDistance = null;
    coasterScene.setPredictionFlag(null);
    setFlagMode(false);
    return;
  }
  setFlagMode(true);
};

// ゴーストボタン
const ghostBtn = document.getElementById("ghostBtn") as HTMLButtonElement;
function refreshGhostBtn(): void {
  ghostBtn.classList.toggle("on", showGhost && savedGhost.length > 0);
  ghostBtn.textContent = savedGhost.length ? (showGhost ? "👻 ゴーストON" : "👻 ゴーストOFF") : "👻 ゴーストなし";
  ghostBtn.disabled = savedGhost.length === 0;
}
ghostBtn.onclick = () => {
  showGhost = !showGhost;
  refreshGhostBtn();
};
refreshGhostBtn();

// グラフ開閉ボタン
const graphBtn = document.getElementById("graphBtn") as HTMLButtonElement;
const graphWrap = document.getElementById("graphWrap")!;
graphBtn.onclick = () => {
  const open = graphWrap.classList.toggle("open");
  graphBtn.classList.toggle("on", open);
  if (open) telemetryGraph.render(history, scrubIndex ?? undefined);
};

// ヒートマップ切替
const heatBtn = document.getElementById("heatBtn") as HTMLButtonElement;
const HEAT_ORDER: HeatmapMode[] = ["normal", "speed", "gforce"];
const HEAT_LABEL: Record<HeatmapMode, string> = {
  normal: "🎨 レール色",
  speed:  "🔥 はやさ色",
  gforce: "⚡ G色",
};
heatBtn.onclick = () => {
  const next = HEAT_ORDER[(HEAT_ORDER.indexOf(coasterScene.heatmapMode) + 1) % HEAT_ORDER.length];
  coasterScene.heatmapMode = next;
  heatBtn.textContent = HEAT_LABEL[next];
  heatBtn.classList.toggle("on", next !== "normal");
  refreshTrackVisuals();
};

// 昼・夕暮れ・夜 3段階切替
const todBtn = document.getElementById("tod") as HTMLButtonElement;
const TOD_ORDER: TimeOfDay[] = ["day", "sunset", "night"];
const TOD_LABEL: Record<TimeOfDay, string> = {
  day:    "☀️ 昼",
  sunset: "🌇 夕暮れ",
  night:  "🌙 夜",
};
todBtn.onclick = () => {
  const next = TOD_ORDER[(TOD_ORDER.indexOf(coasterScene.timeOfDay) + 1) % TOD_ORDER.length];
  coasterScene.applyTimeOfDay(next);
  todBtn.textContent = TOD_LABEL[next];
};

// URL / QRコード共有
const shareModal = document.getElementById("shareModal")!;
const shareUrlInput = document.getElementById("shareUrl") as HTMLInputElement;
const qrBox = document.getElementById("qrBox")!;

document.getElementById("shareBtn")!.onclick = async () => {
  if (!pieces.length) {
    alert("パーツを1つ以上置いてから共有してね。");
    return;
  }
  const link =
    courseConnected && autoLink
      ? { variant: autoLink.variant, marginScale: autoLink.marginScale, liftHeight: autoLink.liftHeight }
      : null;
  const hash = encodeCourseToHash({ startY, pieces, autoLink: link, physics: physicsConfig });
  const url = `${location.origin}${location.pathname}${hash}`;
  shareUrlInput.value = url;
  qrBox.innerHTML = "";
  try {
    const qrCanvas = document.createElement("canvas");
    await QRCode.toCanvas(qrCanvas, url, { width: 210, margin: 2 });
    qrBox.appendChild(qrCanvas);
  } catch {
    qrBox.textContent = "（コースが長いためQRコードを作れませんでした。URLをコピーして使ってね）";
  }
  shareModal.classList.add("open");
};

document.getElementById("copyShareBtn")!.onclick = async () => {
  const btn = document.getElementById("copyShareBtn")!;
  try {
    await navigator.clipboard.writeText(shareUrlInput.value);
    btn.textContent = "✓ コピーしたよ！";
    setTimeout(() => (btn.textContent = "📋 URLをコピー"), 1400);
  } catch {
    shareUrlInput.select();
    document.execCommand("copy");
  }
};
document.getElementById("closeShareBtn")!.onclick = () => shareModal.classList.remove("open");
shareModal.onclick = (e) => {
  if (e.target === shareModal) shareModal.classList.remove("open");
};

// 既存コントロールの接続
(document.getElementById("sh") as HTMLInputElement).oninput = (e) => {
  startY = Number((e.target as HTMLInputElement).value);
  document.getElementById("shV")!.textContent = `${startY} m`;
  lastActionWasLink = false;
  rebuild();
};
document.getElementById("undo")!.onclick = () => {
  if (lastActionWasLink && autoLink) autoLink = null;
  else pieces.pop();
  selected = pieces.length - 1;
  lastActionWasLink = false;
  rebuild();
  renderList();
};
document.getElementById("clear")!.onclick = () => {
  if (pieces.length && !confirm("コースをぜんぶ消しますか？")) return;
  pieces = [];
  autoLink = null;
  activeChallenge = null;
  flagDistance = null;
  selected = -1;
  lastActionWasLink = false;
  rebuild();
  renderList();
  renderChallenges();
  updateChallengeBanner();
  fitCamera(true);
};
document.getElementById("save")!.onclick = () => {
  const b = document.getElementById("save")!;
  const t = "💾 ほぞん";
  try {
    const link =
      courseConnected && autoLink
        ? { variant: autoLink.variant, marginScale: autoLink.marginScale, liftHeight: autoLink.liftHeight }
        : null;
    localStorage.setItem("coaster_v1", JSON.stringify({ startY, pieces, autoLink: link }));
    b.textContent = "✓ ほぞんした";
    setTimeout(() => (b.textContent = t), 1200);
  } catch {
    alert("このひらき方ではコースをほぞんできません。");
  }
};
document.getElementById("load")!.onclick = () => {
  let s: string | null = null;
  try {
    s = localStorage.getItem("coaster_v1");
  } catch {
    // ignore
  }
  if (!s) {
    alert("ほぞんされたコースがありません。");
    return;
  }
  try {
    const o = JSON.parse(s);
    stopRun();
    activeChallenge = null;
    updateChallengeBanner();
    renderChallenges();
    loadCourse(o.pieces, o.startY, o.autoLink);
  } catch {
    alert("ほぞんしたコースを読みこめませんでした。");
  }
};

document.getElementById("run")!.onclick = startRun;
document.getElementById("reset")!.onclick = stopRun;
document.querySelectorAll<HTMLButtonElement>("#speedseg button").forEach((b) => {
  b.onclick = () => {
    if (!running && !finished) return;
    setPlaySpeed(Number(b.dataset.speed));
  };
});
document.getElementById("connect")!.onclick = () =>
  createConnection(autoLink ? autoLink.variant : undefined);
document.getElementById("viewStart")!.onclick = () => focusFrame(frames[0] ?? null);
document.getElementById("viewGoal")!.onclick = () =>
  focusFrame(courseConnected ? frames[frames.length - 1] ?? null : userEndFrame);
document.getElementById("viewAll")!.onclick = () => fitCamera(true);
document.querySelectorAll<HTMLButtonElement>("#camseg button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("#camseg button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    camMode = Number(b.dataset.cam);
    chase.pos = null;
  };
});

const sndBtn = document.getElementById("snd") as HTMLButtonElement;
function refreshSndBtn(): void {
  sndBtn.textContent = Snd.on ? "🔊 音あり" : "🔇 音なし";
  sndBtn.style.opacity = Snd.on ? "" : "0.55";
}
sndBtn.onclick = () => {
  Snd.init();
  Snd.setOn(!Snd.on);
  refreshSndBtn();
};
refreshSndBtn();

// おてほんコース
{
  const sel = document.getElementById("preset") as HTMLSelectElement;
  for (const pr of PRESETS) {
    const o = document.createElement("option");
    o.value = pr.name;
    o.textContent = pr.name;
    sel.appendChild(o);
  }
  sel.onchange = () => {
    const k = sel.value;
    if (!k) return;
    const pr = PRESETS.find((x) => x.name === k);
    if (!pr) return;
    if ((pieces.length || autoLink) && !confirm("いま作っているコースをおてほんに入れかえますか？")) {
      sel.value = "";
      return;
    }
    stopRun();
    activeChallenge = null;
    updateChallengeBanner();
    renderChallenges();
    loadCourse(pr.p, pr.y);
    sel.value = "";
  };
}

addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement)?.tagName === "INPUT") return;
  if (e.key === "v" || e.key === "V") {
    (document.querySelector(`#camseg button[data-cam="${camMode === 3 ? 1 : 3}"]`) as HTMLElement)?.click();
  }
  if (e.key === "m" || e.key === "M") sndBtn.click();
  if (e.key === " ") {
    e.preventDefault();
    if (running) stopRun();
    else startRun();
  }
  if (e.key === "ArrowLeft" && (running || finished)) {
    e.preventDefault();
    shiftPlaySpeed(-1);
  }
  if (e.key === "ArrowRight" && (running || finished)) {
    e.preventDefault();
    shiftPlaySpeed(1);
  }
});

/* =========================================================================
   起動
   ========================================================================= */
buildPalette();
buildLabControls();
renderChallenges();
renderMissions();

const shared = decodeCourseFromHash(location.hash);
if (shared) {
  if (shared.physics?.gravityId) physicsConfig.gravityId = shared.physics.gravityId;
  if (shared.physics?.frictionId) physicsConfig.frictionId = shared.physics.frictionId;
  buildLabControls();
  loadCourse(shared.pieces, shared.startY, shared.autoLink);
} else {
  loadCourse([], 8);
}

requestAnimationFrame(frame);
