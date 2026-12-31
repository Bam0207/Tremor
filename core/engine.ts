import type { FeedStatus, LiveMessage, Notice, State, Station } from "../shared/types.ts";
import { Detector } from "./detector.ts";
import { startEmsc, startGeoshake, startGeoshakeOpen, startTsunami, startUsgs, type FeedHandlers } from "./feeds.ts";
import { GovSensors } from "./gov.ts";
import { Quakes } from "./quakes.ts";

const RECENT_SECONDS = 60;
const RECENT_STATIONS = 40;
const SHAKING_KEEP_MS = 5 * 60_000;

/**
 * Everything that turns feeds into live messages. The server runs one for all visitors.
 * Where there is no server, such as GitHub Pages, each browser runs its own.
 */
export class Engine {
  private quakes: Quakes;
  private detector = new Detector(Date.now());
  private feeds = new Map<string, FeedStatus>();
  private stations: Record<Station["kind"], Station[]> = { home: [], gov: [] };
  private gov: GovSensors | null = null;
  private notices: Notice[] = [];
  private motion: Record<string, number> = {};
  private recent = new Map<string, number[]>();
  private send: (message: LiveMessage) => void;

  constructor(send: (message: LiveMessage) => void) {
    this.send = send;
    this.quakes = new Quakes({
      changed: (quake) => send({ type: "quake", quake }),
      removed: (id) => send({ type: "quake-removed", id }),
    });
  }

  state(): State {
    return { quakes: this.quakes.list(), shaking: this.detector.list(), stations: [...this.stations.home, ...this.stations.gov], feeds: [...this.feeds.values()], notices: this.notices, recent: this.liveliest() };
  }

  private liveliest(): Record<string, number[]> {
    const ranked = [...this.recent]
      .filter(([, v]) => v.length > 10)
      .map(([dev, v]) => ({ dev, v, lift: Math.max(...v) / (v.toSorted((a, b) => a - b)[v.length >> 1] || Infinity) }))
      .sort((a, b) => b.lift - a.lift);
    return Object.fromEntries(ranked.slice(0, RECENT_STATIONS).map(({ dev, v }) => [dev, v]));
  }

  /** `sensorStream` needs a server: GeoShake doesn't let other websites read its per-second stream. */
  start({ sensorStream }: { sensorStream: boolean }): void {
    const h = this.handlers();
    this.gov = new GovSensors(h);
    if (sensorStream) {
      startGeoshake(h);
      this.gov.followAll();
    } else startGeoshakeOpen(h);
    setInterval(() => {
      this.send({ type: "motion", pga: this.motion });
      for (const [dev, v] of Object.entries(this.motion)) {
        const past = this.recent.get(dev) ?? [];
        past.push(v);
        if (past.length > RECENT_SECONDS) past.shift();
        this.recent.set(dev, past);
      }
      this.motion = {};
    }, 1000);
    startEmsc(h);
    startUsgs(h);
    startTsunami(h);
    setInterval(() => {
      this.quakes.prune(Date.now());
      this.detector.prune(Date.now(), SHAKING_KEEP_MS);
    }, 10_000);
  }

  /** Without a server, follow the government sensors around this place. */
  focus(lat: number, lon: number): void {
    this.gov?.followNear(lat, lon);
  }

  private handlers(): FeedHandlers {
    return {
      report: (report, aliases) => {
        this.quakes.add(report, Date.now(), aliases);
        this.quakes.linkShaking(this.detector.list());
      },
      retract: (source, id) => this.quakes.retract(source, id),
      stations: (kind, list) => {
        this.stations[kind] = list;
        this.detector.setStations([...this.stations.home, ...this.stations.gov].filter((s) => s.streaming));
        this.send({ type: "stations", kind, stations: list });
      },
      trigger: (trigger) => {
        this.send({ type: "trigger", dev: trigger.dev });
        const shaking = this.detector.add(trigger, Date.now());
        if (!shaking) return;
        console.log(`possible shaking: ${shaking.stations.join(", ")}`);
        this.quakes.linkShaking([shaking]);
        this.send({ type: "shaking", shaking });
      },
      motion: (dev, pga) => {
        this.motion[dev] = Math.max(this.motion[dev] ?? 0, Math.round(pga * 1e5) / 1e5);
      },
      notices: (list) => {
        if (JSON.stringify(list) === JSON.stringify(this.notices)) return;
        this.notices = list;
        this.send({ type: "notices", notices: list });
      },
      status: (feed) => {
        const changed = this.feeds.get(feed.name)?.connected !== feed.connected;
        this.feeds.set(feed.name, feed);
        if (changed) this.send({ type: "feeds", feeds: [...this.feeds.values()] });
      },
    };
  }
}
