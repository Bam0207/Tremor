import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEmsc, parseGeoshake, parseGeoshakeOpen, parseStationLine, parseUsgs } from "../core/feeds.ts";
import { Quakes, WINDOW_MS } from "../core/quakes.ts";
import { bestReport, levelOf } from "../shared/quake.ts";
import type { Quake, Report } from "../shared/types.ts";

const T = Date.UTC(2026, 11, 30, 3, 56, 37);
const report = (over: Partial<Report>): Report => ({
  source: "usgs", id: "us1", originMs: T, lat: 7.8, lon: -80.7, depthKm: 10, mag: 3.7, magType: "ml", place: "Panama",
  receivedMs: T + 240_000, stations: null, author: null, url: null, ...over,
});
const sensor = (over: Partial<Report> = {}) => report({ source: "geoshake", id: "86", lat: 7.62, lon: -80.69, mag: null, stations: 6, receivedMs: T + 15_000, ...over });
function setup() {
  const changed: Quake[] = [];
  const removed: string[] = [];
  return { quakes: new Quakes({ changed: (q) => changed.push(q), removed: (id) => removed.push(id) }), changed, removed };
}

test("sensor and agency reports of one quake become one entry, upgraded to official", () => {
  const { quakes } = setup();
  quakes.add(sensor(), T + 15_000);
  assert.equal(levelOf(quakes.list()[0]!), "network");
  quakes.add(report({ source: "emsc", id: "e1" }), T + 120_000);
  quakes.add(report({}), T + 240_000);
  assert.equal(quakes.list().length, 1);
  assert.equal(levelOf(quakes.list()[0]!), "official");
  assert.equal(bestReport(quakes.list()[0]!).source, "usgs");
});

test("two quakes from the same agency stay separate even when close", () => {
  const { quakes } = setup();
  quakes.add(report({}), T + 1000);
  quakes.add(report({ id: "us2", originMs: T + 10_000 }), T + 1000);
  assert.equal(quakes.list().length, 2);
});

test("far apart or much later reports are not merged", () => {
  const { quakes } = setup();
  quakes.add(report({}), T + 1000);
  quakes.add(report({ source: "emsc", id: "e1", lat: 12 }), T + 1000);
  quakes.add(report({ source: "emsc", id: "e2", originMs: T + 60_000 }), T + 90_000);
  assert.equal(quakes.list().length, 3);
});

test("an update keeps the first arrival time, even if the agency changes the id", () => {
  const { quakes, changed } = setup();
  quakes.add(report({}), T + 240_000);
  quakes.add(report({ id: "us9", mag: 4.1, receivedMs: T + 900_000 }), T + 900_000, ["us1", "us9"]);
  assert.equal(quakes.list().length, 1);
  assert.equal(quakes.list()[0]!.reports[0]!.mag, 4.1);
  assert.equal(quakes.list()[0]!.reports[0]!.receivedMs, T + 240_000);
  quakes.add(report({ id: "us9", mag: 4.1, receivedMs: T + 960_000 }), T + 960_000);
  assert.equal(changed.length, 2, "an unchanged report is not re-announced");
});

test("a withdrawn sensor detection is marked, and an agency report outranks it", () => {
  const { quakes } = setup();
  quakes.add(sensor(), T + 15_000);
  quakes.retract("geoshake", "86");
  assert.equal(levelOf(quakes.list()[0]!), "retracted");
  quakes.add(report({}), T + 240_000);
  assert.equal(levelOf(quakes.list()[0]!), "official");
});

test("live only: old quakes are ignored on arrival and leave after an hour", () => {
  const { quakes, removed } = setup();
  quakes.add(report({}), T + WINDOW_MS + 1);
  assert.equal(quakes.list().length, 0);
  quakes.add(report({}), T + 1000);
  quakes.prune(T + WINDOW_MS + 1);
  assert.equal(quakes.list().length, 0);
  assert.deepEqual(removed, ["usgs:us1"]);
});

test("feeds: blasts are skipped and third-party agencies are kept", () => {
  assert.equal(parseUsgs({ id: "x", properties: { type: "quarry blast", time: T }, geometry: { coordinates: [1, 2, 3] } }, null), null);
  const emsc = { properties: { unid: "u", time: "2026-12-30T21:41:19.5Z", flynn_region: "OFF COAST OF TAIWAN", lat: 24.39, lon: 121.83, depth: 11, evtype: "ke", auth: "CWA", mag: 4.2, magtype: "ml" } };
  assert.equal(parseEmsc(emsc, null)?.author, "CWA");
  assert.equal(parseEmsc(emsc, null)?.place, "Off Coast of Taiwan");
  assert.equal(parseEmsc({ properties: { ...emsc.properties, evtype: "kx" } }, null), null);
  const e = { event_id: 86, originMs: T, lat: 7.6, lon: -80.7, nStations: 6, official: { lat: 7.8, lon: -80.7, magnitude: 3.7, source: "INETER", eventId: "i1" } };
  assert.deepEqual(parseGeoshake(e, T).map((r) => [r.source, r.receivedMs]), [["geoshake", T], ["ineter", null]]);
});

test("a quake already listed at startup never gains a made-up arrival time", () => {
  const { quakes, changed } = setup();
  quakes.add(report({ receivedMs: null }), T + 600_000);
  quakes.add(report({ receivedMs: T + 630_000 }), T + 630_000);
  assert.equal(quakes.list()[0]!.reports[0]!.receivedMs, null);
  assert.equal(changed.length, 1);
});

test("open catalogue: detections, withdrawals and closed stations", () => {
  const f = { properties: { code: "86", time: T, nst: 6, status: "automatic", place: "62 km SSE of Santiago" }, geometry: { coordinates: [-80.7, 7.6] } };
  assert.deepEqual([parseGeoshakeOpen(f, T)?.report.id, parseGeoshakeOpen(f, T)?.report.stations, parseGeoshakeOpen(f, T)?.deleted], ["86", 6, false]);
  assert.equal(parseGeoshakeOpen({ ...f, properties: { ...f.properties, status: "deleted" } }, T)?.deleted, true);
  assert.equal(parseStationLine("GW | G26T2 | 18.45 | -66.34 | 10 | GEO-26T2X | 2026-09-11T22:05:34Z | ")?.dev, "GEO-26T2X");
  assert.equal(parseStationLine("GW | G27XS | 36.2 | 43.9 | 0 | GEO-27XSY | 2026-09-09T00:00:00Z | 2026-11-13T00:00:00Z"), null);
});
