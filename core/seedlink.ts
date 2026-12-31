import { readRecord, type Samples } from "./miniseed.ts";

const URL = "wss://rtserve.earthscope.org/seedlink";

/** `id` is NETWORK_STATION and `channel` is LOCATION_B_S_SS, as SeedLink 4 writes them. Both may use `*`. */
export interface Subscription {
  id: string;
  channel: string;
}

/** Splits a SeedLink 4 packet. Returns null for replies to commands. */
export function readPacket(buffer: ArrayBuffer): { id: string; format: string; payload: Uint8Array } | null {
  const b = new Uint8Array(buffer);
  if (b[0] !== 0x53 || b[1] !== 0x45) return null; // "SE"
  const idLength = b[16]!;
  return { id: new TextDecoder().decode(b.subarray(17, 17 + idLength)), format: String.fromCharCode(b[2]!), payload: b.subarray(17 + idLength) };
}

/**
 * Streams stations from EarthScope over a single connection, reconnecting as needed.
 * Returns a function that stops it.
 */
export function streamStations(stations: Subscription[], onSamples: (id: string, samples: Samples) => void, onStatus: (connected: boolean) => void): () => void {
  let stopped = false;
  let retryMs = 2000;
  let ws: WebSocket;
  let retry: ReturnType<typeof setTimeout>;

  const connect = () => {
    ws = new WebSocket(URL);
    ws.binaryType = "arraybuffer";
    let last = Date.now();
    let healthy = false;
    // One at a time: the service garbles commands that arrive before it has answered the last one.
    const commands = ["SLPROTO 4.0", ...stations.flatMap((s) => [`STATION ${s.id}`, `SELECT ${s.channel}`, "DATA"]), "END"];
    const next = () => {
      const command = commands.shift();
      if (command) ws.send(`${command}\r\n`);
    };
    const watchdog = setInterval(() => Date.now() - last > 45_000 && ws.close(), 5000);
    const current = ws;
    ws.onopen = () => {
      last = Date.now();
      next();
    };
    ws.onmessage = (m) => {
      if (typeof m.data === "string") return;
      const packet = readPacket(m.data);
      if (!packet) {
        last = Date.now();
        const reply = new TextDecoder().decode(m.data);
        if (reply.startsWith("ERROR")) console.warn(`[EarthScope] ${reply.trim()}`);
        return next();
      }
      if (packet.format !== "2") return;
      last = Date.now();
      if (!healthy) {
        healthy = true;
        retryMs = 2000;
        onStatus(true);
      }
      let samples: Samples;
      try {
        samples = readRecord(packet.payload);
      } catch (e) {
        return console.warn(`[${packet.id}] ${(e as Error).message}`);
      }
      onSamples(packet.id, samples);
    };
    ws.onclose = () => {
      clearInterval(watchdog);
      if (stopped || current !== ws) return;
      onStatus(false);
      retry = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 120_000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    ws.close();
  };
}
