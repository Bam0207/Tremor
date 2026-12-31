import { Engine } from "../core/engine.ts";
import { alertForQuake, alertForShaking, type Alert, type AlertSettings } from "../shared/notify.ts";
import { bestReport, distanceKm, isOfficial, levelOf, sensorReport } from "../shared/quake.ts";
import type { FeedStatus, LiveMessage, Notice, Quake, Report, Shaking, State, Station } from "../shared/types.ts";
import { Intro } from "./intro.ts";
import { LiveMap, type Basemap, type Fault } from "./map.ts";

/** Where the Tremor server is: "" for this same site, a URL, or "none" to read the feeds from the browser. */
const SERVER: string = import.meta.env.VITE_SERVER ?? "";
const SERVERLESS = SERVER === "none";

const WINDOW_MS = 60 * 60_000;
const SHAKING_MS = 5 * 60_000;
const TRACE_SECONDS = 90;

// ---------- small helpers ----------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Builds an element. Text always goes in as text, never as HTML, because it comes from outside feeds. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function link(text: string, url: string | null): Node {
  if (!url) return document.createTextNode(text);
  const a = el("a", "", text);
  Object.assign(a, { href: url, target: "_blank", rel: "noopener" });
  return a;
}

const AGENCIES: Record<string, string> = { geoshake: "Home sensors", usgs: "USGS", emsc: "EMSC", afad: "AFAD", geonet: "GeoNet", ineter: "INETER" };
const nameOf = (r: Report) => (AGENCIES[r.source] ?? r.source.toUpperCase()) + (r.author ? `, via ${r.author}` : "");
const magText = (r: Report) => (r.mag === null ? "–" : r.mag.toFixed(1));

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  return `${Math.round(s / 60)} min`;
}
const ago = (ms: number) => (Date.now() - ms < 45_000 ? "Just now" : `${Math.max(1, Math.round((Date.now() - ms) / 60_000))} min ago`);

function placeOf(q: Quake): string {
  const named = q.reports.find((r) => r.source === "usgs" && r.place) ?? q.reports.find((r) => r.place);
  if (named) return named.place!;
  const r = bestReport(q);
  return `${Math.abs(r.lat).toFixed(2)}°${r.lat < 0 ? "S" : "N"}, ${Math.abs(r.lon).toFixed(2)}°${r.lon < 0 ? "W" : "E"}`;
}

const LEVEL_TEXT = { official: "", network: "Home sensors only, not yet confirmed", retracted: "False alarm, withdrawn" };

// ---------- state ----------

const quakes = new Map<string, Quake>();
let shaking: Shaking[] = [];
const stations = new Map<string, Station>();
const traces = new Map<string, number[]>();
let feeds: FeedStatus[] = [];
let notices: Notice[] = [];
let online = false;
let showAll = false;
const SHORT_LIST = 4;
let selected: { kind: "quake" | "station" | "fault"; id: string } | null = null;
let selectedFault: Fault | null = null;
let minMag = 0;

const BASEMAPS: readonly string[] = ["terrain", "light", "dark"] satisfies Basemap[];
// Opens dark with faults. "tremor.map" replaces an older key, so choices made before that became the default don't count.
const savedBasemap = localStorage.getItem("tremor.map") ?? "";
const basemap = (BASEMAPS.includes(savedBasemap) ? savedBasemap : "dark") as Basemap;
const setTheme = (b: Basemap) => (document.documentElement.dataset.theme = b === "dark" ? "dark" : "light");
setTheme(basemap); // before the map reads its colours

let following = localStorage.getItem("tremor.follow") === "1";
/** Seen arriving, rather than already there at startup. */
const isLive = (q: Quake) => q.reports.some((r) => r.receivedMs !== null) && Date.now() - bestReport(q).originMs < 20 * 60_000;

const settings: AlertSettings = {
  enabled: false, lat: null, lon: null, radiusKm: 200, minMag: 2.5, includePossible: false,
  ...JSON.parse(localStorage.getItem("tremor.alerts") ?? "{}"),
};
const sent = new Map<string, Alert["stage"]>(JSON.parse(localStorage.getItem("tremor.sent") ?? "[]"));

const map = new LiveMap(
  "map",
  {
    quake: (id) => select("quake", id),
    station: (dev) => select("station", dev),
    fault: (fault) => {
      selectedFault = fault;
      select("fault", "");
    },
    describe,
  },
  settings.lat !== null && settings.lon !== null ? { center: [settings.lon, settings.lat], zoom: 6 } : { center: [-108, 28], zoom: innerWidth < 700 ? 1.2 : 2.2 },
  basemap,
);
if (import.meta.env.DEV) Object.assign(window, { tremorMap: map });

/** Newest first. Quakes nobody has measured yet always show. */
const recent = () => [...quakes.values()].filter((q) => (bestReport(q).mag ?? Infinity) >= minMag).sort((a, b) => bestReport(b).originMs - bestReport(a).originMs);
const unexplained = () => {
  const explained = new Set([...quakes.values()].map((q) => q.shaking?.id));
  return shaking.filter((s) => !explained.has(s.id) && Date.now() - s.detectedMs < SHAKING_MS);
};

// ---------- sensors and faults in words ----------

const OPERATORS: Record<string, string> = {
  AK: "Alaska Earthquake Center", BK: "UC Berkeley", CI: "Caltech and USGS", GS: "USGS", HV: "USGS Hawaiian Volcano Observatory",
  NN: "Nevada Seismological Laboratory", NP: "USGS", PR: "Puerto Rico Seismic Network", UO: "University of Oregon", UW: "University of Washington",
};
const SLIP: Record<string, string> = {
  Normal: "The ground pulls apart here, and one side drops.",
  Reverse: "The ground is squeezed here, and one side is pushed up.",
  Dextral: "The two sides slide past each other.",
  Sinistral: "The two sides slide past each other.",
  Strike: "The two sides slide past each other.",
  Spreading: "Two plates move apart here.",
  Subduction: "One plate slides beneath another here.",
};

function stationName(s: Station): string {
  return s.kind === "gov" ? s.name! : `Home sensor ${s.dev.replace("GEO-", "")}`;
}

/** Household noise reaches 0.03 m/s². Agency sites are far quieter, so less movement means more there. */
function movementWords(s: Station, now: number): string {
  return now < (s.kind === "gov" ? 0.005 : 0.03) ? "Still" : now < 0.15 ? "Light movement" : "Strong movement";
}

/** The label shown while hovering. */
function describe(kind: "quake" | "station", id: string): string | null {
  if (kind === "quake") {
    const q = quakes.get(id);
    if (!q) return null;
    const r = bestReport(q);
    return `${r.mag === null ? "Not measured yet" : `M ${magText(r)}`}, ${placeOf(q)}, ${ago(r.originMs).toLowerCase()}`;
  }
  const s = stations.get(id);
  if (!s) return null;
  const now = traces.get(id)?.at(-1);
  return stationName(s) + (!s.online ? ", offline" : now === undefined ? "" : `, ${movementWords(s, now).toLowerCase()}`);
}

// ---------- drawing ----------

function drawMap(): void {
  map.setQuakes(recent().reverse(), selected?.kind === "quake" ? selected.id : null, Date.now(), WINDOW_MS);
  map.setShaking(unexplained());
}

function drawSummary(): void {
  const live = [...stations.values()].filter((s) => s.online).length.toLocaleString("en-US");
  $("summary").textContent = online
    ? `${quakes.size} ${quakes.size === 1 ? "quake" : "quakes"} this hour, ${live} sensors`
    : "Connection lost. Reconnecting…";
}

function drawList(): void {
  const rows = unexplained().map((s) => {
    const b = el("button", "", el("span", "mag possible-text", "?"),
      el("span", "", el("span", "place", "Possible shaking"), el("span", "sub", `${s.stations.length} sensors`)),
      el("time", "", ago(s.detectedMs)));
    b.onclick = () => map.focus(s.lon, s.lat, 7);
    return el("li", "", b);
  });
  const all = recent();
  const isOpen = (q: Quake) => selected?.kind === "quake" && selected.id === q.id;
  for (const q of all.filter((q, i) => showAll || i < SHORT_LIST || isOpen(q))) {
    const r = bestReport(q);
    const level = levelOf(q);
    const text = el("span", "", el("span", "place", placeOf(q)));
    if (LEVEL_TEXT[level]) text.append(el("span", "sub", LEVEL_TEXT[level]));
    const b = el("button", "", el("span", `mag ${level}-text`, magText(r)), text, el("time", "", ago(r.originMs)));
    b.dataset.key = q.id;
    b.setAttribute("aria-expanded", String(isOpen(q)));
    b.onclick = () => (isOpen(q) ? deselect() : select("quake", q.id));
    rows.push(el("li", isOpen(q) ? "open" : "", b, ...(isOpen(q) ? [quakeCard(q)] : [])));
  }
  if (!rows.length && online) rows.push(el("li", "empty", minMag ? `No quakes of ${minMag} or more in the past hour.` : "No quakes reported in the past hour."));
  const list = $("list");
  // Redrawing replaces the buttons, so give keyboard focus back to the same one.
  const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  list.replaceChildren(...rows);
  if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  const more = $("more");
  more.hidden = all.length <= SHORT_LIST;
  more.textContent = showAll ? "Show fewer" : `Show all ${all.length}`;
  more.setAttribute("aria-expanded", String(showAll));
}

/** "Home sensors 3 min 20 s before USGS", only when Tremor saw both arrive live. */
function firstText(q: Quake): string {
  const sensor = sensorReport(q);
  const agency = q.reports.filter((r) => isOfficial(r) && r.receivedMs !== null).sort((a, b) => a.receivedMs! - b.receivedMs!)[0];
  if (!sensor) return "";
  if (sensor.receivedMs === null || !agency) return "Also detected by home sensors";
  const lead = agency.receivedMs! - sensor.receivedMs;
  return lead > 0 ? `Home sensors ${duration(lead)} before ${nameOf(agency)}` : `${nameOf(agency)} ${duration(-lead)} before home sensors`;
}

/** What a quake of this size usually means for people nearby. Depth and distance change it a lot. */
function sizeWords(mag: number | null): string {
  if (mag === null) return "No agency has measured its size yet.";
  if (mag < 2.5) return "Usually too small to feel.";
  if (mag < 5.5) return "Often felt. Usually causes little or no damage.";
  if (mag < 6) return "Can cause slight damage to buildings.";
  if (mag < 7) return "Can cause a lot of damage in populated areas.";
  if (mag < 8) return "A major quake. Can cause serious damage.";
  return "A great quake. Can destroy communities near the center.";
}

/** Opens beneath a quake in the list: its size, who reported it and who else saw it. */
function quakeCard(q: Quake): HTMLElement {
  const best = bestReport(q);
  const level = levelOf(q);
  const facts: string[] = [];
  if (best.depthKm !== null) facts.push(`${Math.round(best.depthKm)} km deep`);
  if (settings.lat !== null && settings.lon !== null) facts.push(`${Math.round(distanceKm(settings.lat, settings.lon, best.lat, best.lon))} km from you`);

  const row = (r: Report) => el("li", "", el("span", "", link(nameOf(r), r.url)),
    el("b", "", r.mag !== null && isOfficial(r) ? `M ${magText(r)}` : r.stations ? `${r.stations} sensors` : ""),
    el("span", "sub", r.receivedMs === null ? "Reported before Tremor was watching" : `Arrived ${duration(r.receivedMs - best.originMs)} after the quake`));
  const others = q.reports.filter((r) => r !== best).sort((a, b) => (a.receivedMs ?? Infinity) - (b.receivedMs ?? Infinity));

  const play = el("button", "play", wavesFor === q.id ? "Stop the replay" : "Watch the waves spread");
  play.dataset.key = `play ${q.id}`;
  play.onclick = () => toggleWaves(q);

  const card = el("div", "card",
    el("h3", "", "Size"),
    el("p", "", best.mag === null ? sizeWords(null) : `Magnitude ${magText(best)}. ${sizeWords(best.mag)}`),
    ...(facts.length ? [el("p", "sub", facts.join(", "))] : []),
    el("h3", "", "Data source"), el("ul", "reports", row(best)),
    el("h3", "", "Also reported by"),
    others.length ? el("ul", "reports", ...others.map(row)) : el("p", "sub", level === "retracted" ? "No one. The home sensors withdrew it." : "No other source yet."));
  const first = firstText(q);
  if (first && first !== "Also detected by home sensors") card.append(el("p", "network-text first", first));
  card.append(play);
  if (wavesFor === q.id) card.append(el("p", "sub", waveNote));
  return card;
}

/** Typical speeds in the crust, km/s. Real waves speed up with depth and vary by region. */
const P_SPEED = 6;
const S_SPEED = 3.5;
const WAVE_SHOW_S = 9;
let wavesFor: string | null = null;
let waveNote = "";

/** Replays the first and second waves of a quake moving out over the map. */
function toggleWaves(q: Quake): void {
  const playing = wavesFor === q.id;
  wavesFor = null;
  map.stopWaves();
  if (!playing) {
    const r = bestReport(q);
    const reachKm = Math.min(900, 60 * 1.75 ** Math.max(0, (r.mag ?? 3) - 1));
    const speedUp = Math.max(1, Math.round(reachKm / S_SPEED / WAVE_SHOW_S));
    wavesFor = q.id;
    waveNote = `A simplified replay at ${speedUp} times real speed. The fast P wave (orange) arrives first, then the stronger S wave (red). Sensors light up as the P wave passes.`;
    map.playWaves({ lon: r.lon, lat: r.lat, reachKm, p: P_SPEED * speedUp, s: S_SPEED * speedUp }, () => {
      wavesFor = null;
      drawList();
    });
  }
  drawList();
}

function stationDetail(s: Station): Node[] {
  const values = traces.get(s.dev) ?? [];
  const network = s.dev.split("_")[0]!;
  const about = el("p", "sub", s.kind === "gov" ? `Run by ${OPERATORS[network] ?? network}. Station ${s.dev.replace("_", " ")}.` : "Location is approximate.");
  if (!s.online) return [el("p", "sub", "This sensor is offline."), about];
  if (!s.streaming) {
    return [el("p", "sub", s.kind === "gov" ? "Zoom in on this area to follow its movement live."
      : "Second-by-second movement isn't available in this online version. Quakes this sensor helps confirm still appear on the map."), about];
  }
  if (values.length < 2) return [el("p", "sub", "Waiting for readings…"), about];
  const top = Math.max(s.kind === "gov" ? 0.003 : 0.03, ...values);
  const x = (i: number) => ((TRACE_SECONDS - values.length + i) / (TRACE_SECONDS - 1)) * 300;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 300 64");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "trace");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${(62 - (v / top) * 58).toFixed(1)}`).join(""));
  svg.append(path);
  const now = values.at(-1)!;
  return [
    el("p", "sub", `${movementWords(s, now)}, ${now < 0.0001 ? "under 0.0001" : now.toFixed(s.kind === "gov" ? 4 : 3)} m/s²`),
    svg,
    el("p", "sub", "Last 90 seconds. A single sensor also picks up footsteps and traffic."),
    about,
  ];
}

/** Sensors and faults open at the top of the panel. Quakes open beneath their own row instead. */
function drawDetail(): void {
  const box = $("detail");
  const s = selected?.kind === "station" ? stations.get(selected.id) : undefined;
  const f = selected?.kind === "fault" ? selectedFault : null;
  if (!s && !f) {
    box.hidden = true;
    return;
  }
  const close = el("button", "close", "×");
  close.setAttribute("aria-label", "Close");
  close.onclick = deselect;
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren(el("header", "", el("h2", "", s ? stationName(s) : f!.name ?? "Unnamed fault"), close),
    ...(s ? stationDetail(s) : [el("p", "sub", SLIP[f!.slip?.split(/[-_]/)[0] ?? ""] ?? "How this fault moves isn't recorded.")]));
  box.hidden = false;
  if (hadFocus) close.focus();
}

function deselect(): void {
  selected = null;
  drawDetail();
  drawList();
  drawMap();
}

function select(kind: "quake" | "station" | "fault", id: string): void {
  selected = { kind, id };
  if (narrow.matches) openTool(null); // the details open underneath
  const q = kind === "quake" && quakes.get(id);
  if (q) map.focus(bestReport(q).lon, bestReport(q).lat, 6);
  drawDetail();
  drawList();
  drawMap();
  if (q) $("list").querySelector(".open")?.scrollIntoView({ block: "nearest" });
  else $("side-scroll").scrollTop = 0;
}

function drawNotices(): void {
  $("notices").replaceChildren(...notices.map((n) => el("div", "notice", el("strong", "", n.title), el("p", "sub", n.area),
    el("p", "sub", `Sent ${ago(n.sentMs).toLowerCase()} by the US National Weather Service. `, link("tsunami.gov", n.url)))));
}

function drawFeeds(): void {
  const label: Record<string, string> = { Tsunami: "US tsunami notices" };
  $("feeds").replaceChildren(...feeds.map((f) => el("li", "", el("i", `dot ${f.connected ? "network" : "retracted"}`), `${label[f.name] ?? f.name}: ${f.connected ? "connected" : "reconnecting"}`)));
  $("feeds-state").textContent = `${feeds.filter((f) => f.connected).length} of ${feeds.length}`;
}

function drawAll(): void {
  drawSummary();
  drawList();
  drawDetail();
  drawNotices();
  drawFeeds();
  drawMap();
}

// ---------- notifications ----------

const STAGE_TITLE: Record<Alert["stage"], string> = {
  possible: "Possible shaking nearby", network: "Quake detected by home sensors", official: "Quake confirmed", retracted: "False alarm withdrawn",
};

function show(title: string, body: string, tag: string, onclick?: () => void): void {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    // `renotify` is missing from TypeScript's types but makes a replaced notification sound again.
    const n = new Notification(title, { body, tag, renotify: true } as NotificationOptions);
    n.onclick = () => {
      window.focus();
      onclick?.();
    };
  } catch {
    $("alert-note").textContent = "This browser doesn't allow page notifications. Try a desktop browser.";
  }
}

function deliver(alert: Alert | null, body: (a: Alert) => string, onclick: () => void): void {
  if (!alert) return;
  sent.set(alert.key, alert.stage);
  localStorage.setItem("tremor.sent", JSON.stringify([...sent].slice(-50)));
  show(STAGE_TITLE[alert.stage], body(alert), alert.key, onclick);
}

function considerQuake(q: Quake): void {
  const r = bestReport(q);
  deliver(alertForQuake(settings, q, sent, Date.now()),
    (a) => `${r.mag === null ? "" : `M ${magText(r)}, `}${placeOf(q)}, ${Math.round(a.distanceKm)} km from you`,
    () => select("quake", q.id));
}

// ---------- alert settings ----------

function drawAlerts(): void {
  const permission = "Notification" in window ? Notification.permission : "denied";
  const ready = settings.enabled && settings.lat !== null && permission === "granted";
  $("alerts-title").textContent = ready ? "Alerts near me: on" : "Alerts near me: off";
  $<HTMLInputElement>("alert-enabled").checked = settings.enabled;
  $<HTMLSelectElement>("alert-radius").value = String(settings.radiusKm);
  $<HTMLSelectElement>("alert-mag").value = String(settings.minMag);
  $<HTMLInputElement>("alert-possible").checked = settings.includePossible;
  $("alert-place").textContent = settings.lat === null
    ? "Choose a location to start getting alerts."
    : `Watching around ${settings.lat.toFixed(2)}, ${settings.lon!.toFixed(2)}.`;
  if (settings.enabled && permission === "denied") $("alert-place").textContent = "Notifications are blocked. Allow them for this site in your browser's settings.";
}

function save(change: Partial<AlertSettings>): void {
  Object.assign(settings, change);
  localStorage.setItem("tremor.alerts", JSON.stringify(settings));
  drawAlerts();
}

async function askPermission(): Promise<void> {
  if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission();
  drawAlerts();
}

const round = (n: number) => Math.round(n * 100) / 100;
$("alert-enabled").onchange = async (e) => {
  save({ enabled: (e.target as HTMLInputElement).checked });
  if (settings.enabled) await askPermission();
};
$("alert-radius").onchange = (e) => save({ radiusKm: Number((e.target as HTMLSelectElement).value) });
$("alert-mag").onchange = (e) => save({ minMag: Number((e.target as HTMLSelectElement).value) });
$("alert-possible").onchange = (e) => save({ includePossible: (e.target as HTMLInputElement).checked });
$("use-center").onclick = () => {
  const c = map.gl.getCenter().wrap();
  save({ lat: round(c.lat), lon: round(c.lng) });
};
$("locate").onclick = () => {
  $("alert-place").textContent = "Finding your location…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      save({ lat: round(coords.latitude), lon: round(coords.longitude) });
      map.focus(coords.longitude, coords.latitude, 7);
    },
    () => ($("alert-place").textContent = "Couldn't get your location. Move the map there and choose Use map center."),
    { timeout: 15_000 },
  );
};
$("alert-test").onclick = async () => {
  await askPermission();
  if (!("Notification" in window) || Notification.permission !== "granted") {
    $("alert-place").textContent = "Notifications are blocked. Allow them for this site in your browser's settings.";
    return;
  }
  show("Tremor test", "This is only a test. There is no earthquake.", "test");
};

$("show-home").onchange = (e) => map.show("home", (e.target as HTMLInputElement).checked);
$("show-gov").onchange = (e) => map.show("gov", (e.target as HTMLInputElement).checked);
$("show-faults").onchange = (e) => showFaults((e.target as HTMLInputElement).checked);

// ---------- bottom bar ----------

function showFaults(on: boolean): void {
  $<HTMLInputElement>("show-faults").checked = on;
  map.show("faults", on);
}
showFaults(basemap === "dark");

for (const input of document.querySelectorAll<HTMLInputElement>("input[name=basemap]")) {
  input.checked = input.value === basemap;
  input.onchange = () => {
    const chosen = input.value as Basemap;
    localStorage.setItem("tremor.map", chosen);
    setTheme(chosen);
    showFaults(chosen === "dark");
    map.setBasemap(chosen);
  };
}

$<HTMLInputElement>("follow").checked = following;
$("follow").onchange = (e) => {
  following = (e.target as HTMLInputElement).checked;
  localStorage.setItem("tremor.follow", following ? "1" : "0");
};

$("more").onclick = () => {
  showAll = !showAll;
  drawList();
};
$("options-button").onclick = () => {
  const open = $("options").hidden;
  $("options").hidden = !open;
  $("options-button").setAttribute("aria-expanded", String(open));
};

$("min-mag").oninput = (e) => {
  minMag = Number((e.target as HTMLInputElement).value);
  $("min-mag-text").textContent = minMag ? `${minMag.toFixed(1)}+` : "All";
  $("options-button").textContent = minMag ? `Options (${minMag.toFixed(1)}+)` : "Options";
  drawList();
  drawMap();
};

// The list sits above the basemap buttons, whatever their height.
new ResizeObserver(() => document.documentElement.style.setProperty("--bar", `${$("basemaps").offsetHeight}px`)).observe($("basemaps"));

// ---------- the bar on the right ----------

const tools = [...document.querySelectorAll<HTMLButtonElement>("#tools button")];
const drawerOf = (b: HTMLButtonElement) => $(b.getAttribute("aria-controls")!);

/** Opens one tool's panel and closes the others. With null, closes them all. */
function openTool(tool: HTMLButtonElement | null): void {
  for (const b of tools) {
    b.setAttribute("aria-expanded", String(b === tool));
    drawerOf(b).hidden = b !== tool;
  }
}
for (const b of tools) {
  b.onclick = () => openTool(b.getAttribute("aria-expanded") === "true" ? null : b);
  drawerOf(b).onkeydown = (e) => {
    if (e.key !== "Escape") return;
    openTool(null);
    b.focus();
  };
}

// Phones have no room for the basemap buttons on the map, so there they sit in Layers.
const narrow = matchMedia("(max-width: 960px)");
const placeBasemaps = () => {
  if (narrow.matches) $("layers-title").after($("basemaps"));
  else $("layers").before($("basemaps"));
};
narrow.onchange = placeBasemaps;
placeBasemaps();

// ---------- opening screen ----------

const root = document.documentElement;
const intro = !root.classList.contains("intro") ? null : new Intro($("intro"), () => {
  root.classList.remove("intro");
  // A trackpad keeps scrolling after the fingers lift. Wait for that to end, or it would zoom the map.
  map.gl.scrollZoom.disable();
  let quiet = 0;
  const wait = () => {
    clearTimeout(quiet);
    quiet = window.setTimeout(() => {
      removeEventListener("wheel", wait);
      map.gl.scrollZoom.enable();
    }, 200);
  };
  addEventListener("wheel", wait, { passive: true });
  wait();
  map.gl.getCanvas().focus({ preventScroll: true });
});

// ---------- list width ----------

const MIN_WIDTH = 240;
let sideWidth = Number(localStorage.getItem("tremor.width")) || 300;

/** Stops short of the centered title, so the two never overlap. */
function setSideWidth(width: number, remember = true): void {
  const max = Math.max(MIN_WIDTH, Math.min(640, $("masthead").getBoundingClientRect().left - 24));
  const shown = Math.round(Math.min(max, Math.max(MIN_WIDTH, width)));
  $("side").style.setProperty("--side-width", `${shown}px`);
  const handle = $("resize");
  handle.setAttribute("aria-valuenow", String(shown));
  handle.setAttribute("aria-valuemin", String(MIN_WIDTH));
  handle.setAttribute("aria-valuemax", String(Math.round(max)));
  if (!remember) return;
  sideWidth = shown;
  localStorage.setItem("tremor.width", String(shown));
}

$("resize").onpointerdown = (e) => {
  const handle = $("resize");
  const offset = $("side").getBoundingClientRect().width - e.clientX;
  handle.setPointerCapture(e.pointerId);
  handle.classList.add("dragging");
  handle.onpointermove = (m) => setSideWidth(m.clientX + offset);
  handle.onlostpointercapture = () => {
    handle.onpointermove = null;
    handle.classList.remove("dragging");
  };
  e.preventDefault();
};
$("resize").onkeydown = (e) => {
  const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
  if (!step) return;
  e.preventDefault();
  setSideWidth(sideWidth + step);
};
addEventListener("resize", () => innerWidth > 960 && setSideWidth(sideWidth, false));
if (innerWidth > 960) setSideWidth(sideWidth, false);

// ---------- live connection ----------

function setStations(list: Station[], kind?: Station["kind"]): void {
  for (const [dev, s] of stations) if (!kind || s.kind === kind) stations.delete(dev);
  for (const s of list) stations.set(s.dev, s);
  map.setStations([...stations.values()]);
}

let loadedOnce = false;
function applyState(state: State): void {
  quakes.clear();
  for (const q of state.quakes) quakes.set(q.id, q);
  ({ shaking, feeds, notices } = state);
  setStations(state.stations);
  for (const [dev, v] of Object.entries(state.recent)) if (!traces.has(dev)) traces.set(dev, v);
  online = true;
  drawAll();
  if (innerWidth > 960) setSideWidth(sideWidth, false); // the title just changed width
  if (loadedOnce) state.quakes.forEach(considerQuake); // catch up after a dropped connection
  loadedOnce = true;
}

async function loadState(): Promise<void> {
  const res = await fetch(`${SERVER}/api/state`);
  if (!res.ok) throw new Error(`state answered ${res.status}`);
  applyState(await res.json());
}

function receive(m: LiveMessage): void {
  switch (m.type) {
    case "motion":
      for (const [dev, v] of Object.entries(m.pga)) {
        const t = traces.get(dev) ?? [];
        t.push(v);
        if (t.length > TRACE_SECONDS) t.shift();
        traces.set(dev, t);
      }
      map.setMotion(m.pga);
      intro?.motion(m.pga, traces, [...stations.values()].filter((s) => s.online).length);
      if (selected?.kind === "station") drawDetail();
      return;
    case "trigger":
      return map.flash(m.dev);
    case "quake": {
      const isNew = !quakes.has(m.quake.id);
      quakes.set(m.quake.id, m.quake);
      if (isNew && following && !intro?.showing && isLive(m.quake) && (bestReport(m.quake).mag ?? Infinity) >= minMag) {
        select("quake", m.quake.id);
        toggleWaves(m.quake);
      }
      // Quakes found at startup are old news. Only alert on what arrives while watching.
      if (m.quake.reports.some((r) => r.receivedMs !== null)) considerQuake(m.quake);
      break;
    }
    case "quake-removed":
      quakes.delete(m.id);
      break;
    case "shaking":
      shaking = [...shaking.filter((s) => s.id !== m.shaking.id), m.shaking];
      if (!sent.has(m.shaking.id)) {
        deliver(alertForShaking(settings, m.shaking, Date.now()), (a) => `${m.shaking.stations.length} sensors, about ${Math.round(a.distanceKm)} km from you. Not confirmed.`,
          () => map.focus(m.shaking.lon, m.shaking.lat, 7));
      }
      break;
    case "stations":
      setStations(m.stations, m.kind);
      return drawSummary();
    case "feeds":
      feeds = m.feeds;
      return drawFeeds();
    case "notices":
      notices = m.notices;
      return drawNotices();
  }
  drawSummary();
  drawList();
  drawMap();
}

if (SERVERLESS) {
  const engine = new Engine(receive);
  applyState(engine.state());
  engine.start({ sensorStream: false });
  // The browser can follow only some government sensors at once, so follow the ones being looked at.
  let settle = 0;
  const follow = () => {
    const c = map.gl.getCenter().wrap();
    engine.focus(c.lat, c.lng);
  };
  map.gl.on("moveend", () => {
    clearTimeout(settle);
    if (map.gl.getZoom() >= 5) settle = window.setTimeout(follow, 1500);
  });
  if (settings.lat !== null && settings.lon !== null) engine.focus(settings.lat, settings.lon);
  else engine.focus(34.05, -118.25); // Los Angeles, where home sensors are densest
} else {
  const live = new EventSource(`${SERVER}/api/live`);
  const lost = () => {
    online = false;
    drawSummary();
  };
  live.onopen = () => void loadState().catch(lost);
  live.onmessage = (e) => receive(JSON.parse(e.data));
  live.onerror = lost;
}

setInterval(() => {
  drawList();
  drawMap();
}, 15_000);
drawAlerts();
