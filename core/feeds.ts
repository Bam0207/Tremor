import type { FeedStatus, Notice, Report, Station } from "../shared/types.ts";
import type { Trigger } from "./detector.ts";
import { WINDOW_MS } from "./quakes.ts";

export interface FeedHandlers {
  report(report: Report, aliases?: string[]): void;
  retract(source: string, id: string): void;
  stations(kind: Station["kind"], stations: Station[]): void;
  trigger(trigger: Trigger): void;
  motion(dev: string, pga: number): void;
  notices(notices: Notice[]): void;
  status(feed: FeedStatus): void;
}

const GEOSHAKE = "https://api.geoshake.org";
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s\-(/.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/ (Of|The|And) /g, (w) => w.toLowerCase());

// ---------- parsing (pure, tested) ----------

export function parseUsgs(f: any, receivedMs: number | null): { report: Report; aliases: string[]; deleted: boolean } | null {
  const p = f?.properties;
  const [lon, lat, depth] = f?.geometry?.coordinates ?? [];
  if (!p || p.type !== "earthquake" || num(lat) === null || num(lon) === null || num(p.time) === null || !str(f.id)) return null;
  return {
    deleted: p.status === "deleted",
    aliases: String(p.ids ?? "").split(",").filter(Boolean),
    report: {
      source: "usgs", id: f.id, originMs: p.time, lat, lon, depthKm: num(depth), mag: num(p.mag), magType: str(p.magType),
      place: str(p.place), receivedMs, stations: null, author: null,
      url: `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(f.id)}`,
    },
  };
}

export function parseEmsc(f: any, receivedMs: number | null): Report | null {
  const p = f?.properties;
  const originMs = Date.parse(p?.time);
  // Second letter "e" means earthquake; blasts and other events use different codes.
  if (!p || !str(p.unid) || Number.isNaN(originMs) || num(p.lat) === null || num(p.lon) === null || String(p.evtype)[1] !== "e") return null;
  return {
    source: "emsc", id: p.unid, originMs, lat: p.lat, lon: p.lon, depthKm: num(p.depth), mag: num(p.mag), magType: str(p.magtype),
    place: str(p.flynn_region) && titleCase(p.flynn_region), receivedMs, stations: null,
    author: p.auth && p.auth !== "EMSC" ? String(p.auth) : null,
    url: `https://www.seismicportal.eu/eventdetails.html?unid=${encodeURIComponent(p.unid)}`,
  };
}

/** The sensor network's own solution, plus the agency match it sometimes carries. */
export function parseGeoshake(e: any, receivedMs: number | null): Report[] {
  if (num(e?.event_id) === null || num(e.originMs) === null || num(e.lat) === null || num(e.lon) === null) return [];
  const out: Report[] = [{
    source: "geoshake", id: String(e.event_id), originMs: e.originMs, lat: e.lat, lon: e.lon, depthKm: null, mag: null, magType: null,
    place: null, receivedMs, stations: num(e.nStations), author: null, url: `https://map.geoshake.org/event/${e.event_id}`,
  }];
  const o = e.official;
  const source = str(o?.source)?.toLowerCase();
  // USGS and EMSC arrive directly, with better detail. Other agencies only reach us this way.
  if (source && source !== "usgs" && source !== "emsc" && str(o.eventId) && num(o.lat) !== null && num(o.lon) !== null) {
    out.push({
      source, id: o.eventId, originMs: e.originMs, lat: o.lat, lon: o.lon, depthKm: null, mag: num(o.magnitude), magType: null,
      place: null, receivedMs: null, stations: null, author: null, url: null,
    });
  }
  return out;
}

/** The same detection from GeoShake's open catalogue, which any website may read. */
export function parseGeoshakeOpen(f: any, receivedMs: number | null): { report: Report; deleted: boolean } | null {
  const p = f?.properties;
  if (!str(p?.code)) return null;
  const [lon, lat] = f.geometry?.coordinates ?? [];
  const [report] = parseGeoshake({ event_id: Number(p.code), originMs: p.time, lat, lon, nStations: p.nst }, receivedMs);
  return report ? { report: { ...report, place: str(p.place) }, deleted: p.status === "deleted" } : null;
}

/** One line of the FDSN station list. It has no health data, so listed stations count as online. */
export function parseStationLine(line: string): Station | null {
  const [, code, lat, lon, , site, , end] = line.split("|").map((c) => c.trim());
  if (line.startsWith("#") || !code || !lat || !lon || end) return null;
  return { dev: site || code, kind: "home", name: null, streaming: false, lat: Number(lat), lon: Number(lon), online: true, trusted: true };
}

export function parseStation(s: any, now: number): Station | null {
  if (!str(s?.dev) || num(s.lat) === null || num(s.lon) === null) return null;
  return { dev: s.dev, kind: "home", name: null, lat: s.lat, lon: s.lon, streaming: true, online: now - (num(s.lastHealthMs) ?? 0) < 10 * 60_000, trusted: !s.alertStatus };
}

export function parseNotice(f: any, receivedMs: number | null): Notice | null {
  const p = f?.properties;
  const sentMs = Date.parse(p?.sent);
  if (!str(p?.id) || !str(p?.event) || Number.isNaN(sentMs) || p.status !== "Actual") return null;
  return { id: p.id, title: p.event, area: str(p.areaDesc) ?? "", sentMs, receivedMs, url: "https://www.tsunami.gov/" };
}

// ---------- connections ----------

/** Runs `task` forever. A gap in polling means arrival times can't be trusted, so `live` turns false. */
async function poll(name: string, everyMs: number, h: FeedHandlers, task: (live: boolean) => Promise<void>): Promise<never> {
  let lastOk = 0;
  for (;;) {
    try {
      await task(Date.now() - lastOk < everyMs * 2.5);
      lastOk = Date.now();
      h.status({ name, connected: true, lastDataMs: lastOk });
    } catch (e) {
      console.warn(`[${name}] ${(e as Error).message}`);
      h.status({ name, connected: false, lastDataMs: lastOk || null });
    }
    await sleep(everyMs);
  }
}

export function startUsgs(h: FeedHandlers): void {
  void poll("USGS", 30_000, h, async (live) => {
    const feed = await getJson("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson");
    for (const f of feed.features) {
      const parsed = parseUsgs(f, live ? Date.now() : null);
      if (!parsed) continue;
      if (parsed.deleted) h.retract("usgs", parsed.report.id);
      else h.report(parsed.report, parsed.aliases);
    }
  });
}

export function startEmsc(h: FeedHandlers): void {
  const backfill = async () => {
    const start = new Date(Date.now() - WINDOW_MS).toISOString().slice(0, 19);
    const res = await fetch(`https://www.seismicportal.eu/fdsnws/event/1/query?format=json&limit=300&starttime=${start}`, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 204) return;
    if (!res.ok) throw new Error(`EMSC answered ${res.status}`);
    for (const f of ((await res.json()) as any).features) {
      const r = parseEmsc(f, null);
      if (r) h.report(r);
    }
  };

  let retryMs = 1000;
  const connect = () => {
    const ws = new WebSocket("wss://www.seismicportal.eu/standing_order/websocket");
    let last = Date.now();
    // Sockets can die silently. Quiet spells of 15 minutes are rare enough to just reconnect.
    const watchdog = setInterval(() => Date.now() - last > 15 * 60_000 && ws.close(), 30_000);
    ws.onopen = () => {
      retryMs = 1000;
      h.status({ name: "EMSC", connected: true, lastDataMs: Date.now() });
      backfill().catch((e) => console.warn(`[EMSC] backfill: ${e.message}`));
    };
    ws.onmessage = (m) => {
      last = Date.now();
      try {
        const msg = JSON.parse(String(m.data));
        const r = parseEmsc(msg.data, msg.action === "create" ? last : null);
        if (r && msg.action === "delete") h.retract("emsc", r.id);
        else if (r) h.report(r);
        h.status({ name: "EMSC", connected: true, lastDataMs: last });
      } catch (e) {
        console.warn(`[EMSC] ${(e as Error).message}`);
      }
    };
    ws.onclose = () => {
      clearInterval(watchdog);
      h.status({ name: "EMSC", connected: false, lastDataMs: last });
      setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 60_000);
    };
  };
  connect();
}

export function startTsunami(h: FeedHandlers): void {
  const seen = new Map<string, number | null>();
  const events = ["Warning", "Watch", "Advisory", "Information Statement"].map((k) => encodeURIComponent(`Tsunami ${k}`)).join(",");
  void poll("Tsunami", 60_000, h, async (live) => {
    const feed = await getJson(`https://api.weather.gov/alerts/active?event=${events}`);
    const notices: Notice[] = [];
    for (const f of feed.features) {
      const n = parseNotice(f, live ? Date.now() : null);
      if (!n) continue;
      if (!seen.has(n.id)) seen.set(n.id, n.receivedMs);
      notices.push({ ...n, receivedMs: seen.get(n.id)! });
    }
    h.notices(notices);
  });
}

export function startGeoshake(h: FeedHandlers): void {
  const name = "Home sensors";
  const pollEvents = async (live: boolean) => {
    for (const e of await getJson(`${GEOSHAKE}/api/events`)) for (const r of parseGeoshake(e, live ? Date.now() : null)) h.report(r);
  };

  const listen = async () => {
    const abort = new AbortController();
    let last = Date.now();
    const watchdog = setInterval(() => Date.now() - last > 20_000 && abort.abort(new Error("stream went quiet")), 5000);
    try {
      const res = await fetch(`${GEOSHAKE}/api/live`, { signal: abort.signal, headers: { accept: "text/event-stream" } });
      if (!res.ok || !res.body) throw new Error(`stream answered ${res.status}`);
      let buffer = "";
      let lastStatus = 0;
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        last = Date.now();
        if (last - lastStatus > 5000) h.status({ name, connected: true, lastDataMs: (lastStatus = last) });
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop()!;
        for (const frame of frames) {
          if (!frame.startsWith("data:")) continue;
          let m: any;
          try {
            m = JSON.parse(frame.slice(5));
          } catch {
            continue;
          }
          const p = m.payload;
          if (m.type === "feat" && str(p?.dev)) h.motion(p.dev, num(p.pga_v) ?? num(p.pga) ?? 0);
          else if (m.type === "trigger" && str(p?.dev) && num(p.t_ms) !== null) h.trigger({ dev: p.dev, tMs: p.t_ms });
          else if (m.type === "event") {
            for (const r of parseGeoshake(p, last)) h.report(r);
            pollEvents(true).catch(() => {});
          }
        }
      }
      throw new Error("stream ended");
    } finally {
      clearInterval(watchdog);
    }
  };

  void (async () => {
    let retryMs = 1000;
    for (;;) {
      const started = Date.now();
      await listen().catch((e) => console.warn(`[${name}] ${e.message}`));
      h.status({ name, connected: false, lastDataMs: Date.now() });
      retryMs = Date.now() - started > 60_000 ? 1000 : Math.min(retryMs * 2, 60_000);
      await sleep(retryMs);
    }
  })();

  // Their public limit is 100 requests per 5 minutes. These use about 17.
  const quiet: FeedHandlers = { ...h, status: () => {} };
  void poll(`${name}: events`, 30_000, quiet, pollEvents);
  void poll(`${name}: stations`, 120_000, quiet, async () => {
    const now = Date.now();
    h.stations("home", (await getJson(`${GEOSHAKE}/api/stations`)).map((s: any) => parseStation(s, now)).filter(Boolean));
  });
  void poll(`${name}: retractions`, 60_000, quiet, async () => {
    const start = new Date(Date.now() - WINDOW_MS).toISOString().slice(0, 19);
    const feed = await getJson(`${GEOSHAKE}/fdsnws/event/1/query?format=geojson&includedeleted=only&starttime=${start}`);
    for (const f of feed.features) if (f.properties?.status === "deleted") h.retract("geoshake", String(f.properties.code));
  });
}

/** For pages without a server: confirmed detections and station positions, but no per-second movement. */
export function startGeoshakeOpen(h: FeedHandlers): void {
  void poll("Home sensors", 30_000, h, async (live) => {
    const start = new Date(Date.now() - WINDOW_MS).toISOString().slice(0, 19);
    const feed = await getJson(`${GEOSHAKE}/fdsnws/event/1/query?format=geojson&includedeleted=true&starttime=${start}`);
    for (const f of feed.features) {
      const parsed = parseGeoshakeOpen(f, live ? Date.now() : null);
      if (parsed?.deleted) h.retract("geoshake", parsed.report.id);
      else if (parsed) h.report(parsed.report);
      else if (f.properties?.status === "deleted") h.retract("geoshake", String(f.properties.code));
    }
  });
  void poll("Home sensors: stations", 600_000, { ...h, status: () => {} }, async () => {
    const res = await fetch(`${GEOSHAKE}/fdsnws/station/1/query?network=GW&level=station&format=text`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`station list answered ${res.status}`);
    h.stations("home", (await res.text()).split("\n").map(parseStationLine).filter((s) => s !== null));
  });
}
