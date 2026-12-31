import { distanceKm } from "../shared/quake.ts";
import type { Station } from "../shared/types.ts";
import type { FeedHandlers } from "./feeds.ts";
import list from "./gov-stations.json" with { type: "json" };
import { streamStations, type Subscription } from "./seedlink.ts";
import { ShakeWatcher } from "./shake.ts";

/** How many stations one browser follows. Each needs three slow requests to start, and the service is shared. */
const NEARBY = 45;
const SILENT_MS = 120_000;
const MAX_BACKLOG = 8;

const byId = new Map(list.map((s) => [s.id, s]));

/** US government and university strong-motion stations, streamed from EarthScope. */
export class GovSensors {
  private h: FeedHandlers;
  private watchers = new Map<string, ShakeWatcher>();
  private heard = new Map<string, number>();
  private queues = new Map<string, number[]>();
  private following = new Set<string>();
  private stop: (() => void) | null = null;
  private lastSent = "";

  constructor(h: FeedHandlers) {
    this.h = h;
    setInterval(() => this.playMotion(), 1000);
    setInterval(() => this.announce(), 15_000);
  }

  /** For the server: every station, one request per network. */
  followAll(): void {
    const networks = [...new Set(list.map((s) => s.id.split("_")[0]!))];
    this.follow(list.map((s) => s.id), networks.map((n) => ({ id: `${n}_*`, channel: "*_N_Z" })));
  }

  /** For a browser on its own: only the stations nearest to a place. */
  followNear(lat: number, lon: number): void {
    const nearest = list
      .map((s) => ({ s, km: distanceKm(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.km - b.km)
      .slice(0, NEARBY)
      .map(({ s }) => s);
    const kept = nearest.filter((s) => this.following.has(s.id)).length;
    if (kept > NEARBY * 0.7) return; // not worth reconnecting for a small move
    this.follow(nearest.map((s) => s.id), nearest.map(({ id, channel }) => ({ id, channel })));
  }

  private follow(ids: string[], subscriptions: Subscription[]): void {
    this.stop?.();
    this.following = new Set(ids);
    this.watchers.clear();
    this.heard.clear();
    this.queues.clear();
    const now = Date.now();
    for (const id of ids) this.heard.set(id, now); // assume live until it stays silent
    this.stop = streamStations(subscriptions, (id, samples) => {
      const station = byId.get(id);
      if (station?.channel !== samples.channel) return;
      let watcher = this.watchers.get(id);
      if (!watcher) this.watchers.set(id, (watcher = new ShakeWatcher(station.scale)));
      this.heard.set(id, Date.now());
      const { peaks, triggerMs } = watcher.add(samples);
      const queue = this.queues.get(id) ?? [];
      queue.push(...peaks);
      if (queue.length > MAX_BACKLOG) queue.splice(0, queue.length - MAX_BACKLOG);
      this.queues.set(id, queue);
      if (triggerMs !== null) this.h.trigger({ dev: id, tMs: triggerMs });
    }, (connected) => this.h.status({ name: "Government sensors", connected, lastDataMs: Date.now() }));
    this.announce();
  }

  /** Records arrive several seconds at a time. Play them back one second per second. */
  private playMotion(): void {
    for (const [id, queue] of this.queues) {
      const peak = queue.shift();
      if (peak !== undefined) this.h.motion(id, peak);
    }
  }

  private announce(): void {
    const now = Date.now();
    const stations: Station[] = list.map((s) => {
      const streaming = this.following.has(s.id);
      const online = !streaming || now - (this.heard.get(s.id) ?? 0) < SILENT_MS;
      return { dev: s.id, kind: "gov", name: s.name, lat: s.lat, lon: s.lon, online, streaming, trusted: true };
    });
    const summary = stations.map((s) => Number(s.online) + Number(s.streaming)).join("");
    if (summary === this.lastSent) return;
    this.lastSent = summary;
    this.h.stations("gov", stations);
  }
}
