import type { FeedStatus, LiveMessage, Notice, State, Station } from "../shared/types.ts";
import { Detector } from "./detector.ts";
import { startEmsc, startGeoshake, startGeoshakeOpen, startTsunami, startUsgs, type FeedHandlers } from "./feeds.ts";
import { Quakes } from "./quakes.ts";

const SHAKING_KEEP_MS = 5 * 60_000;

/**
 * Everything that turns feeds into live messages. The server runs one for all visitors.
 * Where there is no server, such as GitHub Pages, each browser runs its own.
 */
export class Engine {
  private quakes: Quakes;
  private detector = new Detector(Date.now());
  private feeds = new Map<string, FeedStatus>();
  private stations: Station[] = [];
  private notices: Notice[] = [];
  private motion: Record<string, number> = {};
  private send: (message: LiveMessage) => void;

  constructor(send: (message: LiveMessage) => void) {
    this.send = send;
    this.quakes = new Quakes({
      changed: (quake) => send({ type: "quake", quake }),
      removed: (id) => send({ type: "quake-removed", id }),
    });
  }

  state(): State {
    return { quakes: this.quakes.list(), shaking: this.detector.list(), stations: this.stations, feeds: [...this.feeds.values()], notices: this.notices };
  }

  /** `sensorStream` needs a server: GeoShake doesn't let other websites read its per-second stream. */
  start({ sensorStream }: { sensorStream: boolean }): void {
    const h = this.handlers();
    if (sensorStream) {
      startGeoshake(h);
      setInterval(() => {
        this.send({ type: "motion", pga: this.motion });
        this.motion = {};
      }, 1000);
    } else startGeoshakeOpen(h);
    startEmsc(h);
    startUsgs(h);
    startTsunami(h);
    setInterval(() => {
      this.quakes.prune(Date.now());
      this.detector.prune(Date.now(), SHAKING_KEEP_MS);
    }, 10_000);
  }

  private handlers(): FeedHandlers {
    return {
      report: (report, aliases) => {
        this.quakes.add(report, Date.now(), aliases);
        this.quakes.linkShaking(this.detector.list());
      },
      retract: (source, id) => this.quakes.retract(source, id),
      stations: (list) => {
        this.stations = list;
        this.detector.setStations(list);
        this.send({ type: "stations", stations: list });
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
        this.motion[dev] = Math.max(this.motion[dev] ?? 0, Math.round(pga * 1e4) / 1e4);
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
