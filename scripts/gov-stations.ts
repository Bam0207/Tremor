// Rebuilds core/gov-stations.json: US strong-motion stations that are streaming now.
// Run with: node scripts/gov-stations.ts
import { writeFileSync } from "node:fs";
import { readPacket } from "../core/seedlink.ts";

const NETWORKS = ["CI", "NC", "BK", "UW", "UO", "NP", "PR", "AK", "HV", "NN", "GS"];
const MAX_DELAY_S = 20;

const streams = await new Promise<Map<string, number>>((resolve, reject) => {
  const found = new Map<string, number>();
  const ws = new WebSocket("wss://rtserve.earthscope.org/seedlink");
  ws.binaryType = "arraybuffer";
  let i = 0;
  const ask = () => {
    if (i < NETWORKS.length) return ws.send(`INFO STREAMS ${NETWORKS[i++]}_*\r\n`);
    ws.close();
    resolve(found);
  };
  ws.onerror = () => reject(new Error("could not reach EarthScope"));
  ws.onopen = () => ws.send("SLPROTO 4.0\r\n");
  ws.onmessage = (m) => {
    const packet = typeof m.data === "string" ? null : readPacket(m.data);
    if (packet) {
      const info = JSON.parse(new TextDecoder().decode(packet.payload));
      for (const s of info.station ?? []) for (const c of s.stream ?? []) if (/_[HE]_N_Z$/.test(c.id)) found.set(`${s.id} ${c.id}`, (Date.now() - Date.parse(c.end_time)) / 1000);
    }
    ask();
  };
});

const fdsn = async (level: string) => {
  const res = await fetch(`https://service.earthscope.org/fdsnws/station/1/query?net=${NETWORKS}&level=${level}&format=text&channel=HNZ,ENZ&endafter=${new Date().toISOString().slice(0, 10)}`);
  if (!res.ok) throw new Error(`station service answered ${res.status}`);
  return (await res.text()).split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("|"));
};
const [channels, sites] = await Promise.all([fdsn("channel"), fdsn("station")]);
const names = new Map(sites.map((s) => [`${s[0]}_${s[1]}`, s[5]!]));

const candidates = channels.flatMap(([net, sta, loc, cha, lat, lon, , , , , , scale, , units, rate]) => {
  const id = `${net}_${sta}`;
  const channel = `${loc}_${cha!.split("").join("_")}`;
  const delay = streams.get(`${id} ${channel}`);
  if (delay === undefined || delay > MAX_DELAY_S || units?.toUpperCase() !== "M/S**2" || !(Number(scale) > 1000)) return [];
  return [{ id, channel, name: names.get(id) ?? sta!, lat: +Number(lat).toFixed(4), lon: +Number(lon).toFixed(4), scale: Number(scale), score: delay + (Number(rate) > 100 ? 5 : 0) }];
});
const best = new Map<string, (typeof candidates)[number]>(); // some stations have several sensors
for (const c of candidates) if (c.score < (best.get(c.id)?.score ?? Infinity)) best.set(c.id, c);
const list = [...best.values()].sort((a, b) => a.id.localeCompare(b.id)).map(({ score, ...s }) => s);
writeFileSync("core/gov-stations.json", `[\n${list.map((s) => JSON.stringify(s)).join(",\n")}\n]\n`);
const count: Record<string, number> = {};
for (const s of list) count[s.id.slice(0, 2)] = (count[s.id.slice(0, 2)] ?? 0) + 1;
console.log(`${list.length} of ${candidates.length} fresh channels kept, one per station`, count);
