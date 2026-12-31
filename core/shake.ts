import type { Samples } from "./miniseed.ts";

const SHORT_S = 0.5;
const LONG_S = 30;
const TRIGGER = 6;
const RESET = 2;
/** Below this, m/s², a jump is electronic noise rather than ground motion. */
const FLOOR = 0.0003;

/**
 * Follows one government station. Turns raw counts into movement each second, and triggers when
 * the last half second is much stronger than the last half minute (the usual STA/LTA method).
 */
export class ShakeWatcher {
  private scale: number;
  private nextMs = -Infinity;
  private seconds = 0;
  private previous = 0;
  private filtered = 0;
  private short = 0;
  private long = 0;
  private triggered = false;

  constructor(countsPerUnit: number) {
    this.scale = 1 / countsPerUnit;
  }

  /** Returns the peak movement of each second in m/s², and the time of a trigger if there was one. */
  add({ startMs, rate, data }: Samples): { peaks: number[]; triggerMs: number | null } {
    if (Math.abs(startMs - this.nextMs) > 1000) {
      this.seconds = this.filtered = this.short = this.long = 0;
      this.previous = (data[0] ?? 0) * this.scale;
      this.triggered = false;
    }
    this.nextMs = startMs + (data.length / rate) * 1000;

    const keep = Math.exp((-2 * Math.PI * 1) / rate); // removes drift slower than 1 Hz
    const shortStep = 1 / (SHORT_S * rate);
    const longStep = 1 / (LONG_S * rate);
    const peaks: number[] = [];
    let triggerMs: number | null = null;
    for (let i = 0; i < data.length; i++) {
      const value = data[i]! * this.scale;
      this.filtered = keep * (this.filtered + value - this.previous);
      this.previous = value;
      this.seconds += 1 / rate;
      const size = Math.abs(this.filtered);
      const second = Math.floor(i / rate);
      peaks[second] = Math.max(peaks[second] ?? 0, size);

      const settling = this.seconds < LONG_S;
      this.short += (size - this.short) * shortStep;
      // While settling, a plain running average gets to a fair baseline sooner. A shaking station keeps its old one.
      if (!this.triggered) this.long += (size - this.long) * (settling ? Math.max(longStep, 1 / (this.seconds * rate)) : longStep);
      if (settling) continue;
      const ratio = this.short / this.long;
      if (!this.triggered && ratio > TRIGGER && this.short > FLOOR) {
        this.triggered = true;
        triggerMs ??= startMs + (i / rate) * 1000;
      } else if (this.triggered && ratio < RESET) this.triggered = false;
      // A lasting change, such as machinery starting, becomes the new normal.
      if (this.triggered) this.long += (size - this.long) * longStep * 0.1;
    }
    return { peaks, triggerMs };
  }
}
