import { bestReport, distanceKm, levelOf, sensorReport } from "./quake.ts";
import type { Quake, Shaking } from "./types.ts";

export interface AlertSettings {
  enabled: boolean;
  lat: number | null;
  lon: number | null;
  radiusKm: number;
  /** Applies to official magnitudes only. Sensor detections have no reliable magnitude. */
  minMag: number;
  includePossible: boolean;
}

export interface Alert {
  /** Same key for the same quake, so later news replaces the earlier notification. */
  key: string;
  stage: "possible" | "network" | "official" | "retracted";
  distanceKm: number;
}

const MAX_AGE_MS = 15 * 60_000;

function within(s: AlertSettings, lat: number, lon: number): number | null {
  if (!s.enabled || s.lat === null || s.lon === null) return null;
  const d = distanceKm(s.lat, s.lon, lat, lon);
  return d <= s.radiusKm ? d : null;
}

export function alertForShaking(s: AlertSettings, c: Shaking, now: number): Alert | null {
  if (!s.includePossible || now - c.detectedMs > MAX_AGE_MS) return null;
  const d = within(s, c.lat, c.lon);
  return d === null ? null : { key: c.id, stage: "possible", distanceKm: d };
}

/** `sent` maps alert key to the last stage already shown. */
export function alertForQuake(
  s: AlertSettings,
  q: Quake,
  sent: ReadonlyMap<string, Alert["stage"]>,
  now: number,
): Alert | null {
  const best = bestReport(q);
  const level = levelOf(q);
  const key = q.shaking?.id ?? q.id;
  const previous = sent.get(key);
  const d = within(s, best.lat, best.lon);
  if (previous === level) return null;

  // Anyone who was alerted deserves the correction or confirmation, whatever the filters say.
  if (previous !== undefined) {
    if (previous === "official") return null;
    if (!s.enabled) return null;
    return { key, stage: level, distanceKm: d ?? distanceKm(s.lat ?? 0, s.lon ?? 0, best.lat, best.lon) };
  }
  if (d === null || level === "retracted" || now - best.originMs > MAX_AGE_MS) return null;
  if (level === "official" && !sensorReport(q) && (best.mag ?? -9) < s.minMag) return null;
  return { key, stage: level, distanceKm: d };
}
