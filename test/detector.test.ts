import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Detector, poissonAtLeast } from "../core/detector.ts";
import type { Station } from "../shared/types.ts";

const T = Date.UTC(2026, 11, 30);
const station = (dev: string, lat: number, over: Partial<Station> = {}): Station => ({ dev, kind: "home", name: null, lat, lon: -118, streaming: true, online: true, trusted: true, ...over });
function setup(stations: Station[]) {
  const d = new Detector(T - 3_600_000);
  d.setStations(stations);
  return (dev: string, seconds: number) => d.add({ dev, tMs: T + seconds * 1000 }, T + seconds * 1000);
}

test("one or two sensors never raise an alert", () => {
  const trigger = setup([station("A", 34), station("B", 34.1), station("C", 34.2)]);
  assert.equal(trigger("A", 0), null);
  assert.equal(trigger("A", 1), null);
  assert.equal(trigger("B", 3), null);
});

test("three neighbours in wave-travel time do, and later ones join the same group", () => {
  const trigger = setup([station("A", 34), station("B", 34.1), station("C", 34.2), station("D", 34.4)]);
  trigger("A", 0);
  trigger("B", 3);
  const s = trigger("C", 6);
  assert.equal(s?.stations.length, 3);
  assert.equal(trigger("D", 12)?.id, s?.id);
});

test("far away, badly timed or paused sensors don't count", () => {
  for (const [c, at] of [[station("C", 40), 6], [station("C", 34.2), 45], [station("C", 34.2, { trusted: false }), 6]] as const) {
    const trigger = setup([station("A", 34), station("B", 34.1), c]);
    trigger("A", 0);
    trigger("B", 3);
    assert.equal(trigger("C", at), null);
  }
});

test("a dense neighbourhood needs more than three", () => {
  const crowd = Array.from({ length: 60 }, (_, i) => station(`X${i}`, 33.7 + i * 0.01));
  const trigger = setup(crowd);
  trigger("X10", 0);
  trigger("X30", 4);
  assert.equal(trigger("X50", 8), null);
});

test("poisson tail", () => {
  assert.ok(Math.abs(poissonAtLeast(2, 1) - 0.2642) < 1e-3);
});

test("catches most real past detections", () => {
  const read = (f: string) => JSON.parse(readFileSync(new URL(`../fixtures/${f}`, import.meta.url), "utf8"));
  const base: any[] = read("stations.json");
  const events: any[] = read("past-events.json");
  const newest = Math.max(...base.map((s) => s.lastHealthMs));
  const caught = events.filter((e) => {
    const map = new Map(base.map((s) => [s.dev, station(s.dev, s.lat, { lon: s.lon, online: newest - s.lastHealthMs < 600_000, trusted: !s.alertStatus })]));
    for (const t of e.triggers) map.set(t.dev, station(t.dev, t.lat, { lon: t.lon }));
    const d = new Detector(e.originMs - 3_600_000);
    d.setStations([...map.values()]);
    return e.triggers.toSorted((a: any, b: any) => a.tMs - b.tMs).some((t: any) => d.add(t, t.tMs));
  });
  assert.ok(caught.length >= 27, `caught ${caught.length} of ${events.length}`);
});
