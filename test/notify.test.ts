import assert from "node:assert/strict";
import { test } from "node:test";
import { alertForQuake, alertForShaking, type AlertSettings } from "../shared/notify.ts";
import type { Quake, Report } from "../shared/types.ts";

const T = Date.UTC(2026, 11, 30);
const me: AlertSettings = { enabled: true, lat: 34, lon: -118, radiusKm: 200, minMag: 3, includePossible: false };
const report = (over: Partial<Report>): Report => ({
  source: "usgs", id: "1", originMs: T, lat: 34.2, lon: -118, depthKm: 5, mag: 3.5, magType: "ml", place: null, receivedMs: T,
  stations: null, author: null, url: null, ...over,
});
const quake = (reports: Report[], over: Partial<Quake> = {}): Quake => ({ id: "q", reports, shaking: null, retracted: false, ...over });
const sensor = report({ source: "geoshake", mag: null });

test("respects distance, magnitude, age and the off switch", () => {
  const none = new Map();
  assert.equal(alertForQuake(me, quake([report({})]), none, T)?.stage, "official");
  assert.equal(alertForQuake(me, quake([report({ lat: 40 })]), none, T), null);
  assert.equal(alertForQuake(me, quake([report({ mag: 2 })]), none, T), null);
  assert.equal(alertForQuake(me, quake([report({})]), none, T + 16 * 60_000), null);
  assert.equal(alertForQuake({ ...me, enabled: false }, quake([report({})]), none, T), null);
  assert.equal(alertForQuake({ ...me, lat: null }, quake([report({})]), none, T), null);
});

test("sensor detections alert without a magnitude, then once more when official", () => {
  assert.equal(alertForQuake(me, quake([sensor]), new Map(), T)?.stage, "network");
  assert.equal(alertForQuake(me, quake([sensor]), new Map([["q", "network"]]), T), null);
  assert.equal(alertForQuake(me, quake([sensor, report({ mag: 1 })]), new Map([["q", "network"]]), T)?.stage, "official");
  assert.equal(alertForQuake(me, quake([sensor, report({})]), new Map([["q", "official"]]), T), null);
});

test("people who were alerted hear about a false alarm, others don't", () => {
  const q = quake([sensor], { retracted: true });
  assert.equal(alertForQuake(me, q, new Map([["q", "network"]]), T)?.stage, "retracted");
  assert.equal(alertForQuake(me, q, new Map(), T), null);
});

test("possible shaking is opt-in and shares its key with the later quake", () => {
  const s = { id: "s1", detectedMs: T, lat: 34, lon: -118, stations: ["A", "B", "C"] };
  assert.equal(alertForShaking(me, s, T), null);
  assert.equal(alertForShaking({ ...me, includePossible: true }, s, T)?.key, "s1");
  assert.equal(alertForQuake(me, quake([sensor], { shaking: { id: "s1", detectedMs: T } }), new Map([["s1", "possible"]]), T)?.key, "s1");
});
