/** "geoshake" is the home-sensor network. Every other source is an official agency. */
export type Source = string;
export const SENSOR_SOURCE = "geoshake";

export interface Report {
  source: Source;
  id: string;
  originMs: number;
  lat: number;
  lon: number;
  depthKm: number | null;
  mag: number | null;
  magType: string | null;
  place: string | null;
  /** When Tremor received this report live. Null when it came from backfill, so its speed is unknown. */
  receivedMs: number | null;
  /** Home sensors that agreed (sensor network only). */
  stations: number | null;
  /** Agency that did the analysis, when a source passes on someone else's. */
  author: string | null;
  url: string | null;
}

export type Level = "network" | "official" | "retracted";

export interface Quake {
  id: string;
  reports: Report[];
  /** Tremor's own "possible shaking" detection that preceded this quake, if any. */
  shaking: { id: string; detectedMs: number } | null;
  /** The sensor network withdrew it as a false alarm and no agency reported it. */
  retracted: boolean;
}

export interface Shaking {
  id: string;
  detectedMs: number;
  lat: number;
  lon: number;
  stations: string[];
}

export interface Station {
  dev: string;
  /** "gov" covers US government and university stations. */
  kind: "home" | "gov";
  name: string | null;
  lat: number;
  lon: number;
  online: boolean;
  /** Whether Tremor is receiving its second-by-second movement. */
  streaming: boolean;
  /** False while the network has paused the station or is still warming it up. */
  trusted: boolean;
}

/** A tsunami notice from the US National Weather Service. */
export interface Notice {
  id: string;
  title: string;
  area: string;
  sentMs: number;
  receivedMs: number | null;
  url: string;
}

export interface FeedStatus {
  name: string;
  connected: boolean;
  lastDataMs: number | null;
}

export interface State {
  quakes: Quake[];
  shaking: Shaking[];
  stations: Station[];
  feeds: FeedStatus[];
  notices: Notice[];
  /** The last minute of movement at the liveliest sensors, so a new visitor sees something at once. */
  recent: Record<string, number[]>;
}

export type LiveMessage =
  | { type: "quake"; quake: Quake }
  | { type: "quake-removed"; id: string }
  | { type: "shaking"; shaking: Shaking }
  | { type: "stations"; kind: Station["kind"]; stations: Station[] }
  | { type: "motion"; pga: Record<string, number> }
  | { type: "trigger"; dev: string }
  | { type: "notices"; notices: Notice[] }
  | { type: "feeds"; feeds: FeedStatus[] };
