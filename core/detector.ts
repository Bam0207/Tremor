import { distanceKm } from "../shared/quake.ts";
import type { Shaking, Station } from "../shared/types.ts";

export interface Trigger {
  dev: string;
  tMs: number;
}

export interface DetectorOptions {
  radiusKm: number;
  minStations: number;
  /** How unlikely it must be that everyday bumps alone caused the group of triggers. */
  maxChance: number;
}

export const DEFAULTS: DetectorOptions = { radiusKm: 100, minStations: 3, maxChance: 1e-2 };

const WAVE_KM_S = 3; // slowest wave worth waiting for
const TIMING_SLACK_S = 2;
const RATE_WINDOW_MS = 60 * 60_000;
const PRIOR_S = 1000; // a typical sensor is bumped about once in 1,000 seconds
const JOIN_MS = 60_000;

/** Chance of seeing at least `k` events when `mean` are expected. */
export function poissonAtLeast(k: number, mean: number): number {
  let term = Math.exp(-mean);
  let below = 0;
  for (let i = 0; i < k; i++) {
    below += term;
    term *= mean / (i + 1);
  }
  return Math.max(0, 1 - below);
}

/**
 * Finds groups of neighbouring sensors that all triggered within the time a seismic wave
 * needs to pass between them. Each sensor's own bump rate counts against it, so a dense
 * or noisy neighbourhood needs more agreement than a quiet one.
 */
export class Detector {
  private stations = new Map<string, Station>();
  private history = new Map<string, number[]>();
  private active: Shaking[] = [];
  private startMs: number;
  private options: DetectorOptions;

  constructor(startMs: number, options: Partial<DetectorOptions> = {}) {
    this.startMs = startMs;
    this.options = { ...DEFAULTS, ...options };
  }

  setStations(list: readonly Station[]): void {
    this.stations = new Map(list.map((s) => [s.dev, s]));
  }

  list(): Shaking[] {
    return this.active;
  }

  private bumpsPerSecond(dev: string, now: number): number {
    const watched = Math.min(RATE_WINDOW_MS, Math.max(0, now - this.startMs)) / 1000;
    const bumps = (this.history.get(dev) ?? []).filter((t) => now - t > JOIN_MS && now - t < RATE_WINDOW_MS);
    return (bumps.length + 1) / (watched + PRIOR_S);
  }

  /** Returns a new or grown group of shaking stations, or null. */
  add(trigger: Trigger, now: number): Shaking | null {
    const here = this.stations.get(trigger.dev);
    const past = this.history.get(trigger.dev) ?? [];
    this.history.set(trigger.dev, [...past.filter((t) => now - t < RATE_WINDOW_MS), trigger.tMs]);
    if (!here?.trusted || now - trigger.tMs > JOIN_MS || trigger.tMs - now > 10_000) return null;

    const ongoing = this.active.find(
      (s) => now - s.detectedMs < JOIN_MS && distanceKm(s.lat, s.lon, here.lat, here.lon) < this.options.radiusKm * 1.5,
    );
    if (ongoing) {
      if (ongoing.stations.includes(here.dev)) return null;
      ongoing.stations.push(here.dev);
      return ongoing;
    }

    const group = [here];
    let expected = 0;
    for (const s of this.stations.values()) {
      if (s.dev === here.dev || !s.trusted || !s.online) continue;
      const km = distanceKm(here.lat, here.lon, s.lat, s.lon);
      if (km > this.options.radiusKm) continue;
      const reach = km / WAVE_KM_S + TIMING_SLACK_S;
      expected += this.bumpsPerSecond(s.dev, now) * reach * 2;
      if (this.history.get(s.dev)?.some((t) => Math.abs(t - trigger.tMs) <= reach * 1000)) group.push(s);
    }
    if (group.length < this.options.minStations) return null;
    if (poissonAtLeast(group.length - 1, expected) > this.options.maxChance) return null;

    const shaking: Shaking = {
      id: `shaking:${here.dev}:${trigger.tMs}`,
      detectedMs: now,
      lat: group.reduce((n, s) => n + s.lat, 0) / group.length,
      lon: group.reduce((n, s) => n + s.lon, 0) / group.length,
      stations: group.map((s) => s.dev),
    };
    this.active.push(shaking);
    return shaking;
  }

  prune(now: number, keepMs: number): void {
    this.active = this.active.filter((s) => now - s.detectedMs < keepMs);
  }
}
