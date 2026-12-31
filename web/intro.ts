/** The opening screen: live sensor traces that react to touch, behind a wordmark that does too. */

const ROWS = 16;
const SAMPLES = 60; // seconds of movement across the screen
const WAVE_PX_S = 900;
const RIPPLE = 0.2;
const still = matchMedia("(prefers-reduced-motion: reduce)");

interface Row {
  dev: string;
  normal: number; // this sensor's usual movement
  values: number[];
}

interface Shock {
  x: number;
  y: number;
  start: number;
}

const middle = (v: readonly number[]) => v.toSorted((a, b) => a - b)[v.length >> 1] ?? 0;

/**
 * Each second's height, compared with that sensor's own normal. Sites differ a thousandfold, so raw values can't share a scale.
 * Everyday movement, within half to twice normal, stays a small ripple. Anything stronger rises towards 1.
 */
function height(row: Row, v: number): number {
  const doublings = Math.log2(Math.max(v, 1e-6) / row.normal);
  return doublings < 1 ? RIPPLE * Math.max(-1, doublings) : RIPPLE + (1 - RIPPLE) * Math.min(1, (doublings - 1) / 5);
}

/** A slow drift, in pixels, for the parts of a line that have no readings yet. */
const drift = (x: number, row: number, s: number) => 4.5 * Math.sin(x / 150 + s * 0.8 + row * 0.9) + 2.5 * Math.sin(x / 63 - s * 0.55 + row * 1.7);

export class Intro {
  private el: HTMLElement;
  private stage: HTMLElement;
  private words: HTMLElement;
  private note: HTMLElement;
  private canvas: HTMLCanvasElement;
  private letters: { el: HTMLElement; near: number }[];
  private rows: (Row | null)[] = Array(ROWS).fill(null);
  private shocks: Shock[] = [];
  private pointer = { x: -1e4, y: -1e4, energy: 0 };
  private lastSecond = performance.now();
  private open = true;

  get showing(): boolean {
    return this.open;
  }

  constructor(el: HTMLElement, done: () => void) {
    this.el = el;
    const find = (s: string) => el.querySelector<HTMLElement>(s)!;
    [this.stage, this.words, this.note] = [find(".stage"), find(".words"), find(".live-note")];
    this.canvas = el.querySelector("canvas")!;
    const mark = find(".wordmark");
    this.letters = [...mark.textContent!].map((c) => ({ el: Object.assign(document.createElement("span"), { textContent: c }), near: 0 }));
    mark.setAttribute("aria-label", mark.textContent!);
    mark.replaceChildren(...this.letters.map((l) => l.el));

    const length = () => el.scrollHeight - el.clientHeight;
    const leave = () => (still.matches ? this.finish(done) : el.scrollTo({ top: length(), behavior: "smooth" }));
    el.scrollTop = 0;
    el.onscroll = () => {
      const progress = Math.min(1, el.scrollTop / length());
      this.stage.style.opacity = String(1 - progress);
      this.words.style.transform = `translateY(${-progress * 90}px)`;
      if (progress > 0.97) this.finish(done);
    };
    find("#enter").onclick = leave;
    el.onkeydown = (e) => {
      if (e.key === "Escape") leave();
    };
    el.onpointermove = (e) => {
      const p = this.pointer;
      if (p.x > -1e3) p.energy = Math.min(1, p.energy + Math.hypot(e.clientX - p.x, e.clientY - p.y) / 700);
      [p.x, p.y] = [e.clientX, e.clientY];
    };
    el.onpointerleave = () => (this.pointer.x = -1e4);
    el.onpointerdown = (e) => this.shock(e.clientX, e.clientY);
    el.focus({ preventScroll: true });

    this.shock(innerWidth / 2, innerHeight);
    requestAnimationFrame(this.frame);
  }

  private shock(x: number, y: number): void {
    if (!still.matches) this.shocks.push({ x, y, start: performance.now() });
  }

  private finish(done: () => void): void {
    if (!this.open) return;
    this.open = false;
    done();
  }

  /** Called with each second of movement. `traces` holds what came before. */
  motion(pga: Record<string, number>, traces: ReadonlyMap<string, readonly number[]>, sensors: number): void {
    if (!this.open) return;
    if (this.rows.includes(null)) {
      const used = new Set(this.rows.map((r) => r?.dev));
      const lively = [...traces]
        .filter(([dev, v]) => v.length >= 4 && !used.has(dev) && middle(v) > 0)
        .map(([dev, v]) => ({ dev, normal: middle(v), values: v.slice(-SAMPLES), peak: Math.max(...v) / middle(v) }))
        .sort((a, b) => b.peak - a.peak);
      this.rows = this.rows.map((r) => r ?? lively.shift() ?? null);
    }
    for (const row of this.rows) {
      if (!row) continue;
      row.values.push(pga[row.dev] ?? row.normal);
      if (row.values.length > SAMPLES + 2) row.values.shift();
      row.normal = middle(row.values) || row.normal;
    }
    this.lastSecond = performance.now();
    const live = this.rows.filter(Boolean).length;
    if (live) this.note.textContent = `Each line is one of ${sensors.toLocaleString("en-US")} real sensors, moving right now.`;
  }

  private push(x: number, y: number, now: number): number {
    let sum = 0;
    const p = this.pointer;
    if (p.energy > 0.01) sum += p.energy * Math.exp(-(((x - p.x) / 90) ** 2) - ((y - p.y) / 60) ** 2) * Math.sin(now / 45 + (x - p.x) / 13);
    for (const s of this.shocks) {
      const t = (now - s.start) / 1000;
      const behind = Math.hypot(x - s.x, y - s.y) - t * WAVE_PX_S;
      sum += 0.9 * Math.exp(-((behind / 110) ** 2)) * Math.exp(-t * 1.1) * Math.sin(behind / 14);
    }
    return sum;
  }

  private frame = (now: number): void => {
    if (!this.open) return;
    const { canvas } = this;
    const scale = Math.min(2, devicePixelRatio);
    const [w, h] = [this.el.clientWidth, this.el.clientHeight];
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) [canvas.width, canvas.height] = [Math.round(w * scale), Math.round(h * scale)];
    const c = canvas.getContext("2d")!;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, w, h);
    this.shocks = this.shocks.filter((s) => now - s.start < 4000);
    this.pointer.energy *= 0.965;

    const top = h * 0.75;
    const gap = (h - 74 - top) / (ROWS - 1);
    const tall = Math.min(52, h * 0.065);
    const step = w / SAMPLES;
    const slide = still.matches ? 1 : Math.min(1, (now - this.lastSecond) / 1000);
    const seconds = still.matches ? 0 : now / 1000;
    c.lineWidth = 1.1;
    c.lineJoin = "round";
    for (let i = 0; i < ROWS; i++) {
      const y = top + i * gap;
      const row = this.rows[i];
      const heights = row ? row.values.map((v) => height(row, v)) : [];
      c.beginPath();
      for (let x = 0; x <= w + 6; x += 6) {
        // Seconds back from the right edge, eased so each reading is a rounded peak.
        const at = heights.length - 1 - (w - x) / step - 1 + slide;
        const k = Math.floor(at);
        const f = (1 - Math.cos((at - k) * Math.PI)) / 2;
        const value = (heights[k] ?? 0) * (1 - f) + (heights[k + 1] ?? 0) * f;
        const missing = (k in heights ? 0 : 1 - f) + (k + 1 in heights ? 0 : f);
        c.lineTo(x, y - value * tall + missing * drift(x, i, seconds) + this.push(x, y, now) * 13);
      }
      const depth = i / (ROWS - 1);
      c.strokeStyle = `rgb(255 ${Math.round(236 - depth * 122)} ${Math.round(226 - depth * 160)} / ${0.14 + depth * 0.36})`;
      c.stroke();
      // Hide the lines behind this one, so the rows stack like hills.
      c.lineTo(w + 6, h);
      c.lineTo(0, h);
      c.fillStyle = "rgb(30 22 22 / 0.34)";
      c.fill();
    }

    if (!still.matches) {
      for (const l of this.letters) {
        const box = l.el.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const target = Math.exp(-((Math.hypot(x - this.pointer.x, (y - this.pointer.y) * 1.3) / 190) ** 2));
        l.near += (target - l.near) * 0.12;
        l.el.style.fontVariationSettings = `"wdth" ${(96 + l.near * 16).toFixed(1)}, "wght" ${(780 + l.near * 70).toFixed(0)}`;
        l.el.style.transform = `translateY(${(this.push(x, y, now) * 9).toFixed(1)}px)`;
      }
    }
    if (still.matches) setTimeout(() => requestAnimationFrame(this.frame), 1000);
    else requestAnimationFrame(this.frame);
  };
}
