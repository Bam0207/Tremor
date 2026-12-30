import { createReadStream, statSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { createGzip } from "node:zlib";
import type { FeedStatus, LiveMessage, Notice, State, Station } from "../shared/types.ts";
import { Detector } from "./detector.ts";
import { startEmsc, startGeoshake, startTsunami, startUsgs, type FeedHandlers } from "./feeds.ts";
import { Quakes } from "./quakes.ts";

const PORT = Number(process.env.PORT ?? 4310);
const HOST = process.env.HOST ?? "127.0.0.1";
const DIST = join(import.meta.dirname, "../dist");
const SHAKING_KEEP_MS = 5 * 60_000;

const clients = new Set<ServerResponse>();
function send(message: LiveMessage): void {
  const frame = `data: ${JSON.stringify(message)}\n\n`;
  for (const c of clients) {
    // A browser that can't keep up is dropped; it reconnects and reloads the full state.
    if (c.writableLength > 1_000_000) c.destroy();
    else c.write(frame);
  }
}

const quakes = new Quakes({
  changed: (quake) => send({ type: "quake", quake }),
  removed: (id) => send({ type: "quake-removed", id }),
});
const detector = new Detector(Date.now());
const feeds = new Map<string, FeedStatus>();
let stations: Station[] = [];
let notices: Notice[] = [];
let motion: Record<string, number> = {};

const handlers: FeedHandlers = {
  report(report, aliases) {
    quakes.add(report, Date.now(), aliases);
    quakes.linkShaking(detector.list());
  },
  retract: (source, id) => quakes.retract(source, id),
  stations(list) {
    stations = list;
    detector.setStations(list);
    send({ type: "stations", stations });
  },
  trigger(trigger) {
    send({ type: "trigger", dev: trigger.dev });
    const shaking = detector.add(trigger, Date.now());
    if (!shaking) return;
    console.log(`possible shaking: ${shaking.stations.join(", ")}`);
    quakes.linkShaking([shaking]);
    send({ type: "shaking", shaking });
  },
  motion(dev, pga) {
    motion[dev] = Math.max(motion[dev] ?? 0, Math.round(pga * 1e4) / 1e4);
  },
  notices(list) {
    if (JSON.stringify(list) === JSON.stringify(notices)) return;
    notices = list;
    send({ type: "notices", notices });
  },
  status(feed) {
    const changed = feeds.get(feed.name)?.connected !== feed.connected;
    feeds.set(feed.name, feed);
    if (changed) send({ type: "feeds", feeds: [...feeds.values()] });
  },
};

setInterval(() => {
  send({ type: "motion", pga: motion });
  motion = {};
}, 1000);
setInterval(() => {
  quakes.prune(Date.now());
  detector.prune(Date.now(), SHAKING_KEEP_MS);
}, 10_000);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".json": "application/json", ".geojson": "application/geo+json",
};

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();

  if (path === "/api/state") {
    const state: State = { quakes: quakes.list(), shaking: detector.list(), stations, feeds: [...feeds.values()], notices };
    return void res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(state));
  }
  if (path === "/api/live") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
    res.write("retry: 2000\n\n");
    clients.add(res);
    return void res.on("close", () => clients.delete(res));
  }

  let file: string;
  try {
    file = normalize(join(DIST, decodeURIComponent(path === "/" ? "/index.html" : path)));
    if (!file.startsWith(DIST + sep) || !statSync(file).isFile()) throw new Error("not found");
  } catch {
    return void res.writeHead(404).end("Not found");
  }
  const zip = /\bgzip\b/.test(String(req.headers["accept-encoding"]));
  res.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    ...(zip && { "content-encoding": "gzip" }),
  });
  if (req.method === "HEAD") return void res.end();
  const stream = createReadStream(file);
  if (zip) stream.pipe(createGzip()).pipe(res);
  else stream.pipe(res);
}).listen(PORT, HOST, () => console.log(`Tremor is running at http://localhost:${PORT}`));

startGeoshake(handlers);
startEmsc(handlers);
startUsgs(handlers);
startTsunami(handlers);
