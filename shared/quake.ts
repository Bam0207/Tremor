import { SENSOR_SOURCE, type Level, type Quake, type Report } from "./types.ts";

export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * rad) / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLon - aLon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const isOfficial = (r: Report) => r.source !== SENSOR_SOURCE;

export function levelOf(q: Quake): Level {
  if (q.reports.some(isOfficial)) return "official";
  return q.retracted ? "retracted" : "network";
}

const PRIORITY = ["usgs", "emsc"];
const rank = (r: Report) => {
  if (!isOfficial(r)) return 99;
  const i = PRIORITY.indexOf(r.source);
  return i < 0 ? 50 : i;
};

/** The report to show for location, time and magnitude: official figures beat sensor estimates. */
export function bestReport(q: Quake): Report {
  return q.reports.reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

export function sensorReport(q: Quake): Report | undefined {
  return q.reports.find((r) => !isOfficial(r));
}
