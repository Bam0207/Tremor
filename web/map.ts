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

  private style = () => `https://tiles.openfreemap.org/styles/${dark.matches ? "dark" : "positron"}`;

  private addLayers(): void {
    const { gl } = this;
    if (dark.matches) {
      // The stock dark style barely separates land from sea.
      gl.setPaintProperty("background", "background-color", "#26313d");
      for (const l of gl.getStyle().layers) if (l.type === "fill" && "source-layer" in l && l["source-layer"] === "water") gl.setPaintProperty(l.id, "fill-color", "#121a22");
    }
    document.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    const pga: ExpressionSpecification = ["coalesce", ["feature-state", "pga"], 0];
    const flash: ExpressionSpecification = ["boolean", ["feature-state", "flash"], false];
    const levelColour: ExpressionSpecification = ["match", ["get", "level"], "official", css("--official"), "network", css("--network"), css("--quiet")];

    gl.addSource("faults", { type: "geojson", data: this.visible.faults ? "/faults.geojson" : collection() });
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
        "circle-stroke-color": css("--network"),
        "circle-stroke-width": ["case", flash, 3, 0],
        "circle-radius-transition": { duration: 600 },
      },
    });

    gl.addSource("shaking", { type: "geojson", data: this.data.shaking! });
    gl.addLayer({ id: "shaking", type: "circle", source: "shaking", paint: { "circle-radius": 26, "circle-color": css("--possible"), "circle-opacity": 0.18, "circle-stroke-color": css("--possible"), "circle-stroke-width": 2 } });

    gl.addSource("quakes", { type: "geojson", data: this.data.quakes! });
    gl.addLayer({
      id: "quakes", type: "circle", source: "quakes", layout: { "circle-sort-key": ["-", 0, ["get", "size"]] },
      paint: {
        "circle-radius": ["interpolate", ["exponential", 1.7], ["get", "size"], 1, 5, 4, 12, 8, 44],
        "circle-color": levelColour, "circle-opacity": ["*", 0.6, ["get", "fresh"]],
        "circle-stroke-color": levelColour, "circle-stroke-width": ["case", ["get", "selected"], 4, 1.5], "circle-stroke-opacity": ["get", "fresh"],
      },
    });
  }

  private set(name: string, features: GeoJSON.Feature[]): void {
    this.data[name] = collection(features);
    this.gl.getSource<GeoJSONSource>(name)?.setData(this.data[name]!);
  }

  setQuakes(quakes: Quake[], selected: string | null, now: number, windowMs: number): void {
    this.set("quakes", quakes.map((q) => {
      const r = bestReport(q);
      const fresh = Math.max(0.45, 1 - (now - r.originMs) / windowMs);
      return point(r.lon, r.lat, { id: q.id, level: levelOf(q), size: r.mag ?? 3, fresh, selected: q.id === selected });
    }));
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
    if (name === "faults") this.gl.getSource<GeoJSONSource>("faults")?.setData(on ? "/faults.geojson" : collection());
    else if (this.gl.getLayer(name)) this.gl.setLayoutProperty(name, "visibility", on ? "visible" : "none");
  }

  focus(lon: number, lat: number, zoom: number): void {
    this.gl.flyTo({ center: [lon, lat], zoom: Math.max(this.gl.getZoom(), zoom), duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1200 });
  }
}
