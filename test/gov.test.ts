import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Detector } from "../core/detector.ts";
import stationList from "../core/gov-stations.json" with { type: "json" };
import { readRecord } from "../core/miniseed.ts";
import { readPacket } from "../core/seedlink.ts";
import { ShakeWatcher } from "../core/shake.ts";
import type { Station } from "../shared/types.ts";

const file = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url));

test("reads a real compressed record, and rejects a damaged one", () => {
  const bytes = new Uint8Array(file("record.mseed"));
  const r = readRecord(bytes);
  assert.equal(r.channel, "00_H_N_Z");
  assert.equal(r.rate, 100);
  assert.equal(new Date(r.startMs).toISOString(), "2026-12-30T20:00:00.000Z");
  assert.deepEqual([r.data.length, r.data[0], r.data.at(-1)], [224, -31069, -31067]);
  const damaged = bytes.slice();
  damaged[140]! ^= 0x55;
  assert.throws(() => readRecord(damaged));
});

test("splits a SeedLink packet and ignores command replies", () => {
  const packet = new Uint8Array(17 + 7 + 2);
  packet.set([0x53, 0x45, 0x32, 0x44]); // SE2D
  packet[16] = 7;
  packet.set(new TextEncoder().encode("CI_PASC"), 17);
  packet.set([1, 2], 24);
  const p = readPacket(packet.buffer);
  assert.deepEqual([p?.id, p?.format, [...p!.payload]], ["CI_PASC", "2", [1, 2]]);
  assert.equal(readPacket(new TextEncoder().encode("OK\r\n").buffer as ArrayBuffer), null);
});

/** Ten-second records of small noise, with stronger movement between two times. */
function feed(watcher: ShakeWatcher, seconds: number, shakeFrom: number, shakeTo: number, strength: number): number[] {
  const triggers: number[] = [];
  for (let start = 0; start < seconds; start += 10) {
    const data = Float64Array.from({ length: 1000 }, (_, i) => {
      const t = start + i / 100;
      const noise = 0.0001 * Math.sin(i * 2.1 + start);
      return 1000 * (5 + noise + (t >= shakeFrom && t < shakeTo ? strength * Math.sin(2 * Math.PI * 5 * t) : 0));
    });
    const { triggerMs } = watcher.add({ channel: "", startMs: start * 1000, rate: 100, data });
    if (triggerMs !== null) triggers.push(triggerMs / 1000);
  }
  return triggers;
}

test("a station triggers once when shaking starts, not on noise or while settling", () => {
  const found = feed(new ShakeWatcher(1000), 120, 65, 75, 0.02);
  assert.equal(found.length, 1);
  assert.ok(found[0]! >= 65 && found[0]! < 65.5, `at ${found[0]}`);
  assert.deepEqual(feed(new ShakeWatcher(1000), 120, 0, 0, 0), []);
  assert.deepEqual(feed(new ShakeWatcher(1000), 60, 5, 8, 0.02), []);
});

test("government stations agree on well-recorded past quakes", () => {
  const stations: Station[] = stationList.map((s) => ({ dev: s.id, kind: "gov", name: s.name, lat: s.lat, lon: s.lon, online: true, streaming: true, trusted: true }));
  const events: any[] = JSON.parse(file("gov-quakes.json").toString());
  const caught = events.filter((e) => {
    const d = new Detector(e.originMs - 3_600_000);
    d.setStations(stations);
    return e.triggers.toSorted((a: any, b: any) => a.tMs - b.tMs).some((t: any) => d.add(t, t.tMs));
  });
  assert.ok(caught.length >= 7, `caught ${caught.length} of ${events.length}`);
});
