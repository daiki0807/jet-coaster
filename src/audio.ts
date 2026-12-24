import type { SampledFrame } from "./types";

interface FilterChan {
  f: BiquadFilterNode;
  g: GainNode;
}

class SoundEngine {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  noise: AudioBuffer | null = null;
  roll: FilterChan | null = null;
  wind: FilterChan | null = null;
  brake: FilterChan | null = null;
  on = true;
  ready = false;
  dist = 0;
  nextChain = 0;
  nextJoint = 0;
  cheerCooldown = 0;

  constructor() {
    try {
      this.on = localStorage.getItem("coaster_snd") !== "0";
    } catch {
      this.on = true;
    }
  }

  init(): void {
    if (this.ctx) return;
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      const c = new AC();
      this.ctx = c;
      this.master = c.createGain();
      this.master.gain.value = this.on ? 0.85 : 0;
      this.master.connect(c.destination);
      const n = Math.floor(2 * c.sampleRate);
      const buf = c.createBuffer(1, n, c.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;

      const chan = (type: BiquadFilterType, freq: number, q?: number): FilterChan => {
        const src = c.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const f = c.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        if (q) f.Q.value = q;
        const g = c.createGain();
        g.gain.value = 0;
        src.connect(f);
        f.connect(g);
        g.connect(this.master!);
        src.start();
        return { f, g };
      };
      this.roll = chan("lowpass", 300);
      this.wind = chan("highpass", 1400);
      this.brake = chan("bandpass", 2600, 1.2);
      this.ready = true;
    } catch {
      this.ctx = null;
    }
  }

  setOn(v: boolean): void {
    this.on = v;
    if (this.master) this.master.gain.value = v ? 0.85 : 0;
    try {
      localStorage.setItem("coaster_snd", v ? "1" : "0");
    } catch {
      // ignore
    }
  }

  hit(freq: number, q: number, dur: number, vol: number): void {
    if (!this.ready || !this.on || !this.ctx || !this.noise || !this.master) return;
    const c = this.ctx;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  tone(
    freq: number,
    at: number,
    dur: number,
    vol: number,
    type: OscillatorType = "triangle"
  ): void {
    if (!this.ready || !this.on || !this.ctx || !this.master) return;
    const c = this.ctx;
    const t = c.currentTime + at;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  // 大きな落下やふわっと瞬間の「わーっ！」風の軽い歓声シンセ
  cheer(): void {
    if (!this.ready || !this.on || !this.ctx || !this.master) return;
    const c = this.ctx;
    const t = c.currentTime;
    const freqs = [440, 554, 659];
    freqs.forEach((base, idx) => {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(base, t + idx * 0.03);
      o.frequency.exponentialRampToValueAtTime(base * 1.45, t + 0.25 + idx * 0.03);
      g.gain.setValueAtTime(0.001, t + idx * 0.03);
      g.gain.linearRampToValueAtTime(0.055, t + 0.08 + idx * 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42 + idx * 0.03);
      o.connect(g);
      g.connect(this.master!);
      o.start(t + idx * 0.03);
      o.stop(t + 0.45 + idx * 0.03);
    });
  }

  start(): void {
    this.init();
    if (!this.ready || !this.ctx) return;
    if (this.ctx.state === "suspended") this.ctx.resume();
    this.dist = 0;
    this.nextChain = 0;
    this.nextJoint = 0;
    this.cheerCooldown = 1.5;
  }

  silence(): void {
    if (!this.ready) return;
    if (this.roll) this.roll.g.gain.value = 0;
    if (this.wind) this.wind.g.gain.value = 0;
    if (this.brake) this.brake.g.gain.value = 0;
  }

  fanfare(): void {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, i * 0.11, 0.5, 0.22));
  }

  sad(): void {
    [392, 330, 262].forEach((f, i) => this.tone(f, i * 0.16, 0.5, 0.18, "sine"));
  }

  update(dt: number, v: number, fr: SampledFrame, live: boolean, gForce?: number): void {
    if (!this.ready || !this.roll || !this.wind || !this.brake) return;
    const sp = Math.abs(v);
    const ease = (node: GainNode, target: number) => {
      node.gain.value += (target - node.gain.value) * Math.min(1, dt * 9);
    };
    if (!live) {
      this.silence();
      return;
    }
    ease(this.roll.g, Math.min(0.34, sp * 0.019) * (fr.lift ? 0.6 : 1));
    this.roll.f.frequency.value = 190 + sp * 40;
    ease(this.wind.g, Math.min(0.2, Math.pow(Math.max(0, sp - 6) / 18, 2) * 0.2));
    ease(this.brake.g, fr.brake && sp > 2 ? 0.13 : 0);
    this.dist += sp * dt;

    if (this.cheerCooldown > 0) this.cheerCooldown -= dt;
    if (this.cheerCooldown <= 0 && sp > 14 && ((gForce !== undefined && gForce < 0.2) || fr.f[1] < -0.65)) {
      this.cheer();
      this.cheerCooldown = 4.0;
    }

    if (fr.lift) {
      if (this.dist > this.nextChain) {
        this.nextChain = this.dist + 0.75;
        this.hit(1400, 6, 0.075, 0.42);
      }
      this.nextJoint = this.dist + 6;
    } else if (sp > 1) {
      if (this.dist > this.nextJoint) {
        this.nextJoint = this.dist + 7.5;
        this.hit(230, 2.2, 0.1, Math.min(0.28, 0.05 + sp * 0.011));
      }
    }
  }
}

export const Snd = new SoundEngine();
