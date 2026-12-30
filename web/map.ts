import { AttributionControl, Map as GlMap, NavigationControl, type ExpressionSpecification, type GeoJSONSource, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { bestReport, levelOf } from "../shared/quake.ts";
import type { Quake, Shaking, Station } from "../shared/types.ts";

setWorkerUrl(workerUrl);

const dark = matchMedia("(prefers-color-scheme: dark)");
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const collection = (features: GeoJSON.Feature[] = []): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });
const point = (lon: number, lat: number, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
  type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties,
});

const RECENT_MS = 10 * 60_000;
const FAULTS = new URL("faults.geojson", document.baseURI).href;

const CREDITS = [
  'Sensors: <a href="https://geoshake.org/open-data">GeoShake</a> CC BY 4.0',
  '<a href="https://www.seismicportal.eu/">EMSC</a> CC BY 4.0',
  '<a href="https://earthquake.usgs.gov/">USGS</a>',
  'Faults: <a href="https://github.com/GEMScienceTools/gem-global-active-faults">GEM</a> CC BY-SA 4.0',
];

export interface MapPicks {
  quake(id: string): void;
  station(dev: string): void;
}

export class LiveMap {
  readonly gl: GlMap;
  private data: Record<string, GeoJSON.FeatureCollection> = { quakes: collection(), shaking: collection(), stations: collection() };
  private visible: Record<string, boolean> = { stations: true, faults: false };
  private flashes = new Map<string, number>();

  constructor(container: string, picks: MapPicks, start: { center: [number, number]; zoom: number }) {
    this.gl = new GlMap({ container, style: this.style(), ...start, attributionControl: false, dragRotate: false });
    this.gl.touchZoomRotate.disableRotation();
    this.gl.addControl(new AttributionControl({ compact: true, customAttribution: CREDITS }), "bottom-right");
    this.gl.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    this.gl.on("style.load", () => this.addLayers());
    dark.addEventListener("change", () => this.gl.setStyle(this.style()));

    // One handler, so a quake on top of a sensor wins the click.
    this.gl.on("click", (e) => {
      const box: [[number, number], [number, number]] = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
      const layers = ["quakes", "stations"].filter((l) => this.gl.getLayer(l));
      const hits = this.gl.queryRenderedFeatures(box, { layers });
      const quake = hits.find((h) => h.layer.id === "quakes");
      if (quake) picks.quake(String(quake.properties.id));
      else if (hits[0]) picks.station(String(hits[0].properties.dev));
    });
    for (const layer of ["quakes", "stations"]) {
      this.gl.on("mouseenter", layer, () => (this.gl.getCanvas().style.cursor = "pointer"));
      this.gl.on("mouseleave", layer, () => (this.gl.getCanvas().style.cursor = ""));
    }
  }

  private style = () => `https://tiles.openfreemap.org/styles/${dark.matches ? "dark" : "liberty"}`;

  private addLayers(): void {
    const { gl } = this;
    if (dark.matches) {
      // The stock dark style is nearly black everywhere. Give land, forest and sea their own colours.
      gl.setPaintProperty("background", "background-color", "#2b3a3d");
      const tint: Record<string, string> = { water: "#123a56", landcover_wood: "#2c4f3e", landuse_park: "#2f5642", landcover_glacier: "#6d8792", landcover_ice_shelf: "#6d8792" };
      for (const [id, colour] of Object.entries(tint)) if (gl.getLayer(id)) gl.setPaintProperty(id, "fill-color", colour);
    } else {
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

    gl.addSource("faults", { type: "geojson", data: this.visible.faults ? FAULTS : collection() });
    gl.addLayer({ id: "faults", type: "line", source: "faults", paint: { "line-color": css("--possible"), "line-opacity": 0.55, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.4, 10, 1.6] } });

    gl.addSource("stations", { type: "geojson", data: this.data.stations!, promoteId: "dev" });
    gl.addLayer({
      id: "stations", type: "circle", source: "stations", layout: { visibility: this.visible.stations ? "visible" : "none" },
      paint: {
        // Peak vertical movement each second in m/s². Around 0.02 is ordinary household noise.
        "circle-color": ["interpolate", ["linear"], pga, 0.02, css("--quiet"), 0.06, "#1d9a90", 0.25, "#e2a02c", 0.8, "#d8432c"],
        "circle-radius": ["interpolate", ["linear"], ["zoom"],
          1, ["interpolate", ["linear"], pga, 0.02, 2, 0.8, 7],
          9, ["interpolate", ["linear"], pga, 0.02, 6, 0.8, 22]],
        "circle-opacity": ["case", ["get", "online"], 0.85, 0.2],
        "circle-stroke-color": ["case", flash, css("--network"), css("--halo")],
        "circle-stroke-width": ["case", flash, 3, 1],
        "circle-radius-transition": { duration: 600 },
      },
    });

    gl.addSource("shaking", { type: "geojson", data: this.data.shaking! });
    gl.addLayer({ id: "shaking", type: "circle", source: "shaking", paint: { "circle-radius": 26, "circle-color": css("--possible"), "circle-opacity": 0.18, "circle-stroke-color": css("--possible"), "circle-stroke-width": 2 } });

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
    this.set("stations", list.map((s) => point(s.lon, s.lat, { dev: s.dev, online: s.online })));
  }

  setMotion(pga: Record<string, number>): void {
    if (!this.gl.getSource("stations")) return;
    for (const [dev, value] of Object.entries(pga)) this.gl.setFeatureState({ source: "stations", id: dev }, { pga: value });
  }

  flash(dev: string): void {
    if (!this.gl.getSource("stations")) return;
    this.gl.setFeatureState({ source: "stations", id: dev }, { flash: true });
    clearTimeout(this.flashes.get(dev));
    this.flashes.set(dev, window.setTimeout(() => {
      if (this.gl.getSource("stations")) this.gl.setFeatureState({ source: "stations", id: dev }, { flash: false });
    }, 4000));
  }

  show(name: "stations" | "faults", on: boolean): void {
    this.visible[name] = on;
    if (name === "faults") this.gl.getSource<GeoJSONSource>("faults")?.setData(on ? FAULTS : collection());
    else if (this.gl.getLayer(name)) this.gl.setLayoutProperty(name, "visibility", on ? "visible" : "none");
  }

  focus(lon: number, lat: number, zoom: number): void {
    this.gl.flyTo({ center: [lon, lat], zoom: Math.max(this.gl.getZoom(), zoom), duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1200 });
  }
}
