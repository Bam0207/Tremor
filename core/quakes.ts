import { bestReport, distanceKm, isOfficial, sensorReport } from "../shared/quake.ts";
import type { Quake, Report, Shaking } from "../shared/types.ts";

/** Tremor is live only: quakes leave the map after this long. */
export const WINDOW_MS = 60 * 60_000;

// Two agencies place the same quake close together. Sensor-network positions are rougher.
const OFFICIAL = { seconds: 20, km: 100 };
const SENSOR = { seconds: 40, km: 150 };

function mismatch(a: Report, b: Report): number {
  const limit = isOfficial(a) && isOfficial(b) ? OFFICIAL : SENSOR;
  const t = Math.abs(a.originMs - b.originMs) / 1000 / limit.seconds;
  const d = distanceKm(a.lat, a.lon, b.lat, b.lon) / limit.km;
  return t > 1 || d > 1 ? Infinity : t + d;
}

export interface QuakeEvents {
  changed(quake: Quake): void;
  removed(id: string): void;
}

/** Joins reports from every feed into one entry per earthquake. */
export class Quakes {
  private quakes = new Map<string, Quake>();
  private events: QuakeEvents;

  constructor(events: QuakeEvents) {
    this.events = events;
  }

  list(): Quake[] {
    return [...this.quakes.values()];
  }

  /** `aliases` are other ids the same source has used for this quake. */
  add(report: Report, now: number, aliases: string[] = []): void {
    if (now - report.originMs > WINDOW_MS || report.originMs - now > 60_000) return;
    const ids = new Set([report.id, ...aliases]);
    let quake = this.list().find((q) => q.reports.some((r) => r.source === report.source && ids.has(r.id)));

    if (quake) {
      const i = quake.reports.findIndex((r) => r.source === report.source && ids.has(r.id));
      const old = quake.reports[i]!;
      // First sighting decides the arrival time. Unknown (seen at startup) stays unknown.
      const next = { ...report, receivedMs: old.receivedMs };
      if (JSON.stringify(old) === JSON.stringify(next)) return;
      quake.reports[i] = next;
      if (!isOfficial(next)) quake.retracted = false;
    } else {
      let best = Infinity;
      for (const q of this.quakes.values()) {
        if (q.reports.some((r) => r.source === report.source)) continue; // one source, two ids: two quakes
        const m = Math.min(...q.reports.map((r) => mismatch(r, report)));
        if (m < best) [best, quake] = [m, q];
      }
      if (quake) quake.reports.push(report);
      else {
        quake = { id: `${report.source}:${report.id}`, reports: [report], shaking: null, retracted: false };
        this.quakes.set(quake.id, quake);
      }
    }
    this.events.changed(quake);
  }

  retract(source: string, id: string): void {
    for (const q of this.quakes.values()) {
      const report = q.reports.find((r) => r.source === source && r.id === id);
      if (!report) continue;
      if (q.reports.length > 1) q.reports = q.reports.filter((r) => r !== report);
      else if (q.retracted) return;
      else q.retracted = true;
      this.events.changed(q);
      return;
    }
  }

  /** Ties an earlier "possible shaking" detection to the quake that explains it. */
  linkShaking(shaking: readonly Shaking[]): void {
    for (const q of this.quakes.values()) {
      if (q.shaking) continue;
      const at = bestReport(q);
      const hit = shaking.find((s) => {
        const delay = (s.detectedMs - at.originMs) / 1000;
        const km = distanceKm(s.lat, s.lon, at.lat, at.lon);
        return delay > -10 && delay < 90 && km < (sensorReport(q) ? 250 : 200);
      });
      if (!hit) continue;
      q.shaking = { id: hit.id, detectedMs: hit.detectedMs };
      this.events.changed(q);
    }
  }

  prune(now: number): void {
    for (const q of this.quakes.values()) {
      if (now - bestReport(q).originMs <= WINDOW_MS) continue;
      this.quakes.delete(q.id);
      this.events.removed(q.id);
    }
  }
}
