import type { EnergySnapshot } from "./physics";
import type { HistoryPoint } from "./types";

export class TelemetryGraph {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dragging = false;
  private onScrub: (index: number) => void;
  private lastHistory: HistoryPoint[] = [];

  constructor(canvas: HTMLCanvasElement, onScrub: (index: number) => void) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.onScrub = onScrub;

    const pick = (clientX: number) => {
      if (this.lastHistory.length < 2) return;
      const rect = this.canvas.getBoundingClientRect();
      const padL = 34;
      const padR = 10;
      const x = Math.max(padL, Math.min(rect.width - padR, clientX - rect.left));
      const ratio = (x - padL) / Math.max(1, rect.width - padL - padR);
      const idx = Math.round(ratio * (this.lastHistory.length - 1));
      this.onScrub(Math.max(0, Math.min(this.lastHistory.length - 1, idx)));
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      if (this.lastHistory.length < 2) return;
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      pick(e.clientX);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      pick(e.clientX);
    });
    const end = () => {
      this.dragging = false;
    };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
  }

  render(history: HistoryPoint[], currentIdx?: number): void {
    this.lastHistory = history;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || 320;
    const h = this.canvas.clientHeight || 96;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padL = 34;
    const padR = 10;
    const padT = 16;
    const padB = 16;
    const plotW = Math.max(10, w - padL - padR);
    const plotH = Math.max(10, h - padT - padB);

    // 背景グリッド
    ctx.strokeStyle = "rgba(107,127,155,0.18)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 2; i++) {
      const y = padT + (plotH * i) / 2;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }

    if (history.length < 2) {
      ctx.fillStyle = "#6b7f9b";
      ctx.font = "11px sans-serif";
      ctx.fillText("走らせると「たかさ・はやさ・G」のグラフが出るよ", padL, padT + plotH / 2 + 4);
      ctx.restore();
      return;
    }

    let maxY = 20;
    let maxSpd = 60;
    let maxG = 5;
    for (const pt of history) {
      if (pt.y > maxY) maxY = pt.y;
      const kmh = Math.abs(pt.v) * 3.6;
      if (kmh > maxSpd) maxSpd = kmh;
      if (Math.abs(pt.g) > maxG) maxG = Math.abs(pt.g);
    }
    maxY = Math.ceil(maxY / 10) * 10;
    maxSpd = Math.ceil(maxSpd / 20) * 20;
    maxG = Math.max(5, Math.ceil(maxG));

    const drawLine = (color: string, getVal: (pt: HistoryPoint) => number, maxVal: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(history.length / 240));
      let started = false;
      for (let i = 0; i < history.length; i += step) {
        const pt = history[i];
        const x = padL + (i / (history.length - 1)) * plotW;
        const norm = Math.max(0, Math.min(1, getVal(pt) / maxVal));
        const y = padT + plotH * (1 - norm);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      const last = history[history.length - 1];
      ctx.lineTo(padL + plotW, padT + plotH * (1 - Math.max(0, Math.min(1, getVal(last) / maxVal))));
      ctx.stroke();
    };

    // たかさ（青）、はやさ（オレンジ）、G（赤）
    drawLine("#2f7de1", (pt) => Math.max(0, pt.y), maxY);
    drawLine("#ff7a3d", (pt) => Math.abs(pt.v) * 3.6, maxSpd);
    drawLine("#e0463c", (pt) => Math.max(0, pt.g), maxG);

    // 凡例
    ctx.font = "bold 10px sans-serif";
    ctx.fillStyle = "#2f7de1";
    ctx.fillText(`● たかさ(${maxY}m)`, padL, 11);
    ctx.fillStyle = "#ff7a3d";
    ctx.fillText(`● はやさ(${maxSpd}km/h)`, padL + 84, 11);
    ctx.fillStyle = "#e0463c";
    ctx.fillText(`● G(${maxG}G)`, padL + 188, 11);

    // 現在位置マーカー
    const idx =
      currentIdx !== undefined
        ? Math.max(0, Math.min(history.length - 1, currentIdx))
        : history.length - 1;
    const cx = padL + (idx / (history.length - 1)) * plotW;
    ctx.strokeStyle = "#20334d";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "#6b7f9b";
    ctx.font = "10px sans-serif";
    ctx.fillText("グラフをタップして見たい場面へジャンプ", padL, h - 4);
    ctx.restore();
  }
}

export function updateEnergyBar(
  epEl: HTMLElement,
  ekEl: HTMLElement,
  lossEl: HTMLElement,
  valEl: HTMLElement,
  snap: EnergySnapshot,
  peakEnergy: number
): void {
  const denom = Math.max(10, peakEnergy, snap.total);
  const epPct = Math.max(0, Math.min(100, (snap.ep / denom) * 100));
  const ekPct = Math.max(0, Math.min(100 - epPct, (snap.ek / denom) * 100));
  const lossPct = Math.max(0, Math.min(100 - epPct - ekPct, (snap.loss / denom) * 100));

  epEl.style.width = `${epPct.toFixed(1)}%`;
  ekEl.style.width = `${ekPct.toFixed(1)}%`;
  lossEl.style.width = `${lossPct.toFixed(1)}%`;
  valEl.textContent = `位置 ${Math.round(epPct)}% ／ 運動 ${Math.round(ekPct)}%`;
}
