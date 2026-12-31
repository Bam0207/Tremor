import { createReadStream, statSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { createGzip } from "node:zlib";
import { Engine } from "../core/engine.ts";
import type { LiveMessage } from "../shared/types.ts";

const PORT = Number(process.env.PORT ?? 4310);
const HOST = process.env.HOST ?? "127.0.0.1";
const DIST = join(import.meta.dirname, "../dist");

const clients = new Set<ServerResponse>();
function send(message: LiveMessage): void {
  const frame = `data: ${JSON.stringify(message)}\n\n`;
  for (const c of clients) {
    // A browser that can't keep up is dropped; it reconnects and reloads the full state.
    if (c.writableLength > 1_000_000) c.destroy();
    else c.write(frame);
  }
}

const engine = new Engine(send);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".woff2": "font/woff2",
  ".json": "application/json", ".geojson": "application/geo+json",
};

/** All of it is public data, so a page hosted elsewhere may read it. */
const OPEN = { "access-control-allow-origin": "*" };

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();

  if (path === "/api/state") {
    return void res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", ...OPEN }).end(JSON.stringify(engine.state()));
  }
  if (path === "/api/live") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no", ...OPEN });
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

engine.start({ sensorStream: true });
