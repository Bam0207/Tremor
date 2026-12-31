import { AttributionControl, Map as GlMap, NavigationControl, type IControl, type ExpressionSpecification, type GeoJSONSource, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { bestReport, distanceKm, levelOf } from "../shared/quake.ts";
import type { Quake, Shaking, Station } from "../shared/types.ts";

setWorkerUrl(workerUrl);

export type Basemap = "terrain" | "light" | "dark";
export interface Fault {
  name: string | null;
  slip: string | null;
}

const STYLES: Record<Basemap, string> = { terrain: "liberty", light: "positron", dark: "dark" };

/** The map never rotates, so this always points up. */
const northArrow: IControl = {
  onAdd() {
    const box = document.createElement("div");
    box.className = "maplibregl-ctrl north";
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", "North is up");
    box.innerHTML = '<svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true"><path d="M7 0 14 18 7 14 0 18Z" fill="currentColor"/></svg>N';
    return box;
  },
  onRemove() {},
};
/** One striped bar like a paper map's, a round number of miles long, with the same length in km. */
class ScaleBar implements IControl {
  private map!: GlMap;
  private box = document.createElement("div");

  onAdd(map: GlMap): HTMLElement {
    this.map = map;
    this.box.className = "maplibregl-ctrl scale";
    this.box.innerHTML = '<div class="stripes"><i></i><i></i><i></i><i></i></div><p><b></b><span></span></p>';
    map.on("move", this.draw);
    map.on("resize", this.draw);
    this.draw();
    return this.box;
  }

  onRemove(): void {
    this.map.off("move", this.draw);
    this.map.off("resize", this.draw);
  }

  private draw = (): void => {
    const y = this.map.getContainer().clientHeight / 2;
    const x = this.map.getContainer().clientWidth / 2;
    const km = this.map.unproject([x - 60, y]).distanceTo(this.map.unproject([x + 60, y])) / 1000;
    const most = km / 1.609344;
    const power = 10 ** Math.floor(Math.log10(most));
    const miles = power * ([5, 2, 1].find((n) => n * power <= most) ?? 1);
    const long = miles * 1.609344;
    const digits = long >= 100 ? 10 : long >= 10 ? 1 : 0.1;
    this.box.querySelector<HTMLElement>(".stripes")!.style.width = `${(120 * miles) / most}px`;
    this.box.querySelector("b")!.textContent = `${miles.toLocaleString("en-US", { maximumFractionDigits: 2 })} mi`;
    this.box.querySelector("span")!.textContent = `${(Math.round(long / digits) * digits).toLocaleString("en-US", { maximumFractionDigits: 1 })} km`;
  };
}

/** A circle on the globe, as a closed line. */
function ring(lon: number, lat: number, km: number): [number, number][] {
  const d = km / 6371;
  const f = (lat * Math.PI) / 180;
  return Array.from({ length: 97 }, (_, i) => {
    const a = (i / 96) * 2 * Math.PI;
    const g = Math.asin(Math.sin(f) * Math.cos(d) + Math.cos(f) * Math.sin(d) * Math.cos(a));
    const l = Math.atan2(Math.sin(a) * Math.sin(d) * Math.cos(f), Math.cos(d) - Math.sin(f) * Math.sin(g));
    return [lon + (l * 180) / Math.PI, (g * 180) / Math.PI];
  });
}

export interface Waves {
  lon: number;
  lat: number;
  reachKm: number;
  /** Speeds in km per second of the replay. */
  p: number;
  s: number;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const collection = (features: GeoJSON.Feature[] = []): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });
const point = (lon: number, lat: number, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
  type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties,
});

/** A solid triangle as a distance field, which lets the map recolour it and draw an outline. */
function triangle(): ImageData {
  const size = 40;
  const corners = [[20, 8], [33, 31], [7, 31]] as const;
  const image = new ImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = Infinity;
      let nearest = Infinity;
      corners.forEach(([ax, ay], i) => {
        const [bx, by] = corners[(i + 1) % 3]!;
        const [dx, dy] = [bx - ax, by - ay];
        inside = Math.min(inside, (dx * (y - ay) - dy * (x - ax)) / Math.hypot(dx, dy));
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        nearest = Math.min(nearest, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      });
      // 191 of 255 marks the edge, and each pixel of distance is worth 32, by the renderer's convention.
      image.data[(y * size + x) * 4 + 3] = Math.max(0, Math.min(255, 191 + (inside > 0 ? nearest : -nearest) * 32));
    }
  }
  return image;
}

const RECENT_MS = 10 * 60_000;
const FAULTS = new URL("faults.geojson", document.baseURI).href;

const CREDITS = [
  'Sensors: <a href="https://geoshake.org/open-data">GeoShake</a> CC BY 4.0',
  '<a href="https://www.earthscope.org/">EarthScope</a>',
  '<a href="https://www.seismicportal.eu/">EMSC</a> CC BY 4.0',
  '<a href="https://earthquake.usgs.gov/">USGS</a>',
  'Faults: <a href="https://github.com/GEMScienceTools/gem-global-active-faults">GEM</a> CC BY-SA 4.0',
];

export interface MapPicks {
  quake(id: string): void;
  station(dev: string): void;
  fault(fault: Fault): void;
  /** Text for the hover label, or null for none. */
  describe(kind: "quake" | "station", id: string): string | null;
}

export class LiveMap {
  readonly gl: GlMap;
  private data: Record<string, GeoJSON.FeatureCollection> = { quakes: collection(), shaking: collection(), stations: collection() };
  private visible: Record<string, boolean> = { home: true, gov: true, faults: false };
  private basemap: Basemap;
  private flashes = new Map<string, number>();

  constructor(container: string, picks: MapPicks, start: { center: [number, number]; zoom: number }, basemap: Basemap) {
    this.basemap = basemap;
    this.gl = new GlMap({ container, style: this.style(), ...start, attributionControl: false, dragRotate: false });
    this.gl.touchZoomRotate.disableRotation();
    this.gl.keyboard.disableRotation();
    this.gl.addControl(new AttributionControl({ compact: true, customAttribution: CREDITS }), "bottom-right");
    this.gl.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    this.gl.addControl(northArrow, "bottom-right");
    this.gl.addControl(new ScaleBar(), "bottom-right");
    this.gl.on("style.load", () => this.addLayers());

    // One handler each, so a quake on top of a sensor wins.
    this.gl.on("click", (e) => {
      const hit = this.hit(e.point, 5);
      if (hit?.kind === "quake") picks.quake(hit.id);
      else if (hit?.kind === "station") picks.station(hit.id);
      else if (hit?.kind === "fault") picks.fault(hit.fault);
    });
    const tip = document.getElementById("tip")!;
    const hide = () => {
      tip.hidden = true;
      this.gl.getCanvas().style.cursor = "";
    };
    this.gl.on("mousemove", (e) => {
      const hit = this.hit(e.point, 3);
      const text = !hit ? null : hit.kind === "fault" ? (hit.fault.name ?? "Unnamed fault") : picks.describe(hit.kind, hit.id);
      if (!text) return hide();
      this.gl.getCanvas().style.cursor = "pointer";
      tip.textContent = text;
      tip.hidden = false;
      const { clientWidth: w, clientHeight: h } = this.gl.getContainer();
      tip.style.left = `${Math.min(e.point.x + 14, w - tip.offsetWidth - 8)}px`;
      tip.style.top = `${e.point.y + 16 + tip.offsetHeight > h ? e.point.y - tip.offsetHeight - 10 : e.point.y + 16}px`;
    });
    this.gl.on("mouseout", hide);
    this.gl.on("movestart", hide);
  }

  /** What is under the pointer: quakes first, then sensors, then faults. */
  private hit(p: { x: number; y: number }, reach: number): { kind: "quake" | "station"; id: string } | { kind: "fault"; fault: Fault } | null {
    const layers = ["quakes", "home", "gov", "faults"].filter((l) => this.gl.getLayer(l));
    const found = this.gl.queryRenderedFeatures([[p.x - reach, p.y - reach], [p.x + reach, p.y + reach]], { layers });
    const quake = found.find((f) => f.layer.id === "quakes");
    if (quake) return { kind: "quake", id: String(quake.properties.id) };
    const station = found.find((f) => f.source === "stations");
    if (station) return { kind: "station", id: String(station.properties.dev) };
    const fault = found[0]?.properties;
    return fault ? { kind: "fault", fault: { name: fault.name ?? null, slip: fault.slip ?? null } } : null;
  }

  setBasemap(basemap: Basemap): void {
    this.basemap = basemap;
    this.gl.setStyle(this.style(), { diff: false });
  }

  private style = () => `https://tiles.openfreemap.org/styles/${STYLES[this.basemap]}`;

  private addLayers(): void {
    const { gl } = this;
    if (this.basemap === "dark") {
      // The stock dark style is nearly black everywhere. Give land, forest and sea their own colours.
      gl.setPaintProperty("background", "background-color", "#2b3a3d");
      const tint: Record<string, string> = { water: "#123a56", landcover_wood: "#2c4f3e", landuse_park: "#2f5642", landcover_glacier: "#6d8792", landcover_ice_shelf: "#6d8792" };
      for (const layer of gl.getStyle().layers) {
        if (layer.type !== "symbol" || !layer.layout?.["text-field"]) continue;
        gl.setPaintProperty(layer.id, "text-color", "#b9c7cc");
        gl.setPaintProperty(layer.id, "text-halo-color", "#1a2529");
      }
      for (const [id, colour] of Object.entries(tint)) if (gl.getLayer(id)) gl.setPaintProperty(id, "fill-color", colour);
    } else if (this.basemap === "terrain") {
      // Stronger relief shading and warmer land than the stock style.
      gl.setPaintProperty("background", "background-color", "#efe9d2");
      if (gl.getLayer("natural_earth")) {
        gl.setLayerZoomRange("natural_earth", 0, 10);
        gl.setPaintProperty("natural_earth", "raster-opacity", ["interpolate", ["linear"], ["zoom"], 0, 0.95, 6, 0.6, 9, 0.1]);
        gl.setPaintProperty("natural_earth", "raster-saturation", 0.45);
      }
      if (gl.getLayer("water")) gl.setPaintProperty("water", "fill-color", "#8cc5de");
    }
    document.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    const pga: ExpressionSpecification = ["coalesce", ["feature-state", "pga"], 0];
    const flash: ExpressionSpecification = ["boolean", ["feature-state", "flash"], false];
    const wave: ExpressionSpecification = ["boolean", ["feature-state", "wave"], false];

    // Peak vertical movement each second in m/s². Around 0.02 is ordinary household noise.
    const movement: ExpressionSpecification = ["interpolate", ["linear"], pga, 0.02, css("--quiet"), 0.06, "#1d9a90", 0.25, "#e2a02c", 0.8, "#d8432c"];

    gl.addSource("faults", { type: "geojson", data: this.visible.faults ? FAULTS : collection() });
    if (this.basemap === "dark") {
      gl.addLayer({ id: "faults-glow", type: "line", source: "faults", paint: { "line-color": css("--fault"), "line-opacity": 0.22, "line-blur": 4, "line-width": ["interpolate", ["linear"], ["zoom"], 2, 2, 10, 12] } });
    }
    gl.addLayer({ id: "faults", type: "line", source: "faults", paint: { "line-color": css("--fault"), "line-opacity": 0.85, "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.5, 6, 1.2, 10, 2.4] } });

    gl.addSource("stations", { type: "geojson", data: this.data.stations!, promoteId: "dev" });
    gl.addLayer({
      id: "home", type: "circle", source: "stations", filter: ["==", ["get", "kind"], "home"], layout: { visibility: this.visible.home ? "visible" : "none" },
      paint: {
        "circle-color": movement,
        "circle-radius": ["interpolate", ["linear"], ["zoom"],
          1, ["interpolate", ["linear"], pga, 0.02, 2, 0.8, 7],
          9, ["interpolate", ["linear"], pga, 0.02, 6, 0.8, 22]],
        "circle-opacity": ["case", ["get", "online"], 0.85, 0.2],
        "circle-stroke-color": ["case", wave, css("--possible"), flash, css("--network"), css("--halo")],
        "circle-stroke-width": ["case", wave, 3.5, flash, 3, 1],
        "circle-radius-transition": { duration: 600 },
      },
    });

    this.gl.addImage("gov-sensor", triangle(), { pixelRatio: 2, sdf: true });
    gl.addLayer({
      id: "gov", type: "symbol", source: "stations", filter: ["==", ["get", "kind"], "gov"],
      layout: {
        visibility: this.visible.gov ? "visible" : "none", "icon-image": "gov-sensor", "icon-allow-overlap": true, "icon-ignore-placement": true,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 1, 0.35, 5, 0.6, 9, 1.1],
      },
      paint: {
        "icon-color": movement, "icon-halo-color": ["case", wave, css("--possible"), flash, css("--network"), css("--halo")],
        "icon-halo-width": ["case", wave, 3, flash, 2.5, 1], "icon-opacity": ["case", ["get", "online"], 0.95, 0.25],
      },
    }, "home"); // under the home sensors, which are fewer

    gl.addSource("shaking", { type: "geojson", data: this.data.shaking! });
    gl.addLayer({ id: "shaking", type: "circle", source: "shaking", paint: { "circle-radius": 26, "circle-color": css("--possible"), "circle-opacity": 0.18, "circle-stroke-color": css("--possible"), "circle-stroke-width": 2 } });

    gl.addSource("waves", { type: "geojson", data: collection() });
    gl.addLayer({
      id: "waves", type: "line", source: "waves",
      paint: {
        "line-color": ["match", ["get", "wave"], "P", css("--possible"), css("--official")],
        "line-width": ["match", ["get", "wave"], "P", 2.5, 5], "line-blur": ["match", ["get", "wave"], "P", 0.5, 2], "line-opacity": ["get", "strength"],
      },
    });

    this.addMarkers();
    gl.addSource("quakes", { type: "geojson", data: this.data.quakes! });
    gl.addLayer({
      id: "quakes", type: "symbol", source: "quakes",
      layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["get", "originMs"] },
      paint: { "icon-opacity": ["get", "fresh"] },
    });
  }

  /** Number and circle are one picture, so where quakes overlap the newest stays readable. */
  private addMarkers(): void {
    for (const f of this.data.quakes!.features) {
      const { icon, level, label, size, selected, recent } = f.properties!;
      if (this.gl.hasImage(icon)) continue;
      const radius = 11 + 35 * ((1.6 ** Math.max(0, size - 1) - 1) / (1.6 ** 7 - 1));
      const ring = recent ? 6 : 0;
      const half = Math.ceil(radius + ring + 3);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = half * 4; // drawn at 2x for sharp screens
      const c = canvas.getContext("2d")!;
      c.scale(2, 2);
      const disc = (r: number, fill: string) => {
        c.fillStyle = fill;
        c.beginPath();
        c.arc(half, half, r, 0, Math.PI * 2);
        c.fill();
      };
      const colour = css(level === "official" ? "--official" : level === "network" ? "--network" : "--quiet");
      if (ring) {
        c.globalAlpha = 0.35;
        disc(radius + ring, colour);
        c.globalAlpha = 1;
      }
      disc(radius + (selected ? 3 : 1.5), css(selected ? "--ink" : "--halo"));
      disc(radius, colour);
      c.fillStyle = css("--on-marker");
      c.font = `700 ${Math.round(6 + radius * 0.5)}px "Avenir Next", "Segoe UI", system-ui, sans-serif`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(label, half, half + 0.5);
      this.gl.addImage(icon, c.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 2 });
    }
  }

  private set(name: string, features: GeoJSON.Feature[]): void {
    this.data[name] = collection(features);
    this.gl.getSource<GeoJSONSource>(name)?.setData(this.data[name]!);
  }

  setQuakes(quakes: Quake[], selected: string | null, now: number, windowMs: number): void {
    const features = quakes.map((q) => {
      const r = bestReport(q);
      const fresh = Math.max(0.75, 1 - (now - r.originMs) / windowMs);
      const level = levelOf(q);
      const label = r.mag === null ? "?" : r.mag.toFixed(1);
      const recent = now - r.originMs < RECENT_MS;
      const isSelected = q.id === selected;
      return point(r.lon, r.lat, {
        id: q.id, level, label, size: Math.min(9, r.mag ?? 3), selected: isSelected, recent, fresh, originMs: r.originMs,
        icon: ["quake", level, label, isSelected, recent].join("|"),
      });
    });
    this.data.quakes = collection(features);
    if (this.gl.getSource("quakes")) this.addMarkers(); // otherwise the style is still loading and will do it
    this.set("quakes", features);
  }

  setShaking(list: Shaking[]): void {
    this.set("shaking", list.map((s) => point(s.lon, s.lat, { id: s.id })));
  }

  setStations(list: Station[]): void {
    this.set("stations", list.map((s) => point(s.lon, s.lat, { dev: s.dev, kind: s.kind, online: s.online })));
  }

  setMotion(pga: Record<string, number>): void {
    if (!this.gl.getSource("stations")) return;
    for (const [dev, value] of Object.entries(pga)) this.gl.setFeatureState({ source: "stations", id: dev }, { pga: value });
  }

  private waveFrame = 0;
  private lit: string[] = [];

  playWaves(w: Waves, done: () => void): void {
    this.stopWaves();
    const north = w.reachKm / 111;
    const east = north / Math.max(0.2, Math.cos((w.lat * Math.PI) / 180));
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const { clientWidth, clientHeight } = this.gl.getContainer();
    const narrow = clientWidth <= 960;
    this.gl.fitBounds([[w.lon - east, Math.max(-84, w.lat - north)], [w.lon + east, Math.min(84, w.lat + north)]], {
      padding: narrow ? { top: clientHeight * 0.18, bottom: clientHeight * 0.36, left: 10, right: 10 } : { top: 95, bottom: 70, left: 60, right: 144 },
      duration: reduced ? 0 : 1400,
    });
    const waiting = this.data.stations!.features
      .map((f) => ({ dev: String(f.properties!.dev), km: distanceKm(w.lat, w.lon, (f.geometry as GeoJSON.Point).coordinates[1]!, (f.geometry as GeoJSON.Point).coordinates[0]!) }))
      .filter((s) => s.km < w.reachKm)
      .sort((a, b) => a.km - b.km);
    const start = performance.now() + (reduced ? 0 : 1500);
    const frame = (now: number) => {
      const t = Math.max(0, (now - start) / 1000);
      const source = this.gl.getSource<GeoJSONSource>("waves");
      if (source) {
        source.setData(collection((["P", "S"] as const).flatMap((wave) => {
          const km = t * (wave === "P" ? w.p : w.s);
          if (km <= 0 || km > w.reachKm) return [];
          return [{ type: "Feature", properties: { wave, strength: 1 - 0.8 * (km / w.reachKm) }, geometry: { type: "LineString", coordinates: ring(w.lon, w.lat, km) } }];
        })));
        while (waiting[0] && waiting[0].km <= t * w.p) {
          const { dev } = waiting.shift()!;
          this.lit.push(dev);
          this.gl.setFeatureState({ source: "stations", id: dev }, { wave: true });
        }
      }
      if (t * w.s < w.reachKm) this.waveFrame = requestAnimationFrame(frame);
      else {
        this.stopWaves();
        done();
      }
    };
    this.waveFrame = requestAnimationFrame(frame);
  }

  stopWaves(): void {
    cancelAnimationFrame(this.waveFrame);
    this.gl.getSource<GeoJSONSource>("waves")?.setData(collection());
    if (this.gl.getSource("stations")) for (const dev of this.lit) this.gl.setFeatureState({ source: "stations", id: dev }, { wave: false });
    this.lit = [];
  }

  flash(dev: string): void {
    if (!this.gl.getSource("stations")) return;
    this.gl.setFeatureState({ source: "stations", id: dev }, { flash: true });
    clearTimeout(this.flashes.get(dev));
    this.flashes.set(dev, window.setTimeout(() => {
      if (this.gl.getSource("stations")) this.gl.setFeatureState({ source: "stations", id: dev }, { flash: false });
    }, 4000));
  }

  show(name: "home" | "gov" | "faults", on: boolean): void {
    this.visible[name] = on;
    if (name === "faults") this.gl.getSource<GeoJSONSource>("faults")?.setData(on ? FAULTS : collection());
    else if (this.gl.getLayer(name)) this.gl.setLayoutProperty(name, "visibility", on ? "visible" : "none");
  }

  focus(lon: number, lat: number, zoom: number): void {
    // On phones the list covers the lower half, so aim for the middle of what's left.
    const offset: [number, number] = [0, innerWidth <= 960 ? -0.21 * innerHeight : 0];
    this.gl.flyTo({ center: [lon, lat], offset, zoom: Math.max(this.gl.getZoom(), zoom), duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1200 });
  }
}
