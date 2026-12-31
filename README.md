# Tremor

A live earthquake map. It combines home sensors, government sensors and official agency feeds, and shows when each one reported a quake. Nothing older than an hour is kept.

**Experimental. Not a safety warning system.** Follow your local authorities.

## Run it

Needs [Node.js](https://nodejs.org) 24 or newer.

```bash
npm install
npm start
```

Then open http://localhost:4310.

| Command | What it does |
|---|---|
| `npm run dev` | Server plus a page that reloads as you edit, at http://localhost:5173 |
| `npm test` | Tests for quake matching, shaking detection and alert rules |
| `npm run check` | Type check |

`PORT` and `HOST` change where the server listens. By default only your own computer can reach it.

## Online version

Every push to `main` publishes the page to https://bam0207.github.io/Tremor/ (`.github/workflows/pages.yml`). This needs **Settings > Pages > Source** set to **GitHub Actions**.

GitHub Pages can't run a server, so there the browser reads the feeds itself. It shows agency reports, tsunami notices and confirmed home-sensor detections. It also follows the 45 government sensors nearest to where you zoom in. Second-by-second movement from home sensors needs the server, because GeoShake's live stream can't be read from other websites. Once the server is hosted somewhere, set the repository variable `TREMOR_SERVER` to its address and the page will use it.

## How it works

One server holds a single connection to each feed and passes updates to every open browser.

| Feed | How | Used for |
|---|---|---|
| [GeoShake](https://geoshake.org/open-data) | Live stream | Home sensor movement and detections |
| [EarthScope](https://docs.earthscope.org/service/seedlink) | Live stream | Movement from about 800 US government and university stations |
| [EMSC](https://www.seismicportal.eu/) | Live push | Agency reports worldwide |
| [USGS](https://earthquake.usgs.gov/) | Checked every 30 s | Agency reports, strongest in the US |
| [US National Weather Service](https://www.weather.gov/documentation/services-web-api) | Checked every 60 s | Tsunami notices |

- `core/engine.ts` ties the parts below together, on the server or in the browser.
- `core/feeds.ts` connects to the feeds. Add a new source here.
- `core/gov.ts` follows the government stations: `seedlink.ts` streams them, `miniseed.ts` decodes them and `shake.ts` spots shaking. `node scripts/gov-stations.ts` refreshes the station list.
- `core/quakes.ts` joins reports of the same quake.
- `core/detector.ts` finds "possible shaking": three or more neighbouring sensors triggering within wave-travel time, allowing for how often each one is bumped.
- `shared/notify.ts` decides who gets alerted. It runs in the browser, so locations never reach the server.
- `web/` holds the pages. `intro.ts` is the opening screen, `map.ts` the map, and `history.html` the history of sensors. Photo credits are in its captions. `scripts/faults.py` prepares the fault layer in QGIS.

"Reached Tremor after" is measured from the quake's start to the moment this server received the report. Reports that arrived before the server started have no time.

## Data credits

- Typeface: Archivo, SIL Open Font License
- Sensor data, including `fixtures/`: GeoShake Global Seismic Network, [10.7914/ft1b-4x43](https://doi.org/10.7914/ft1b-4x43), CC BY 4.0
- Government and university station data, including `fixtures/gov-quakes.json` and `record.mseed`: EarthScope and the networks AK, BK, CI, GS, HV, NN, NP, PR, UO and UW
- EMSC / SeismicPortal, CC BY 4.0
- U.S. Geological Survey; National Weather Service
- Faults (simplified): GEM Global Active Faults, CC BY-SA 4.0
- Map: OpenFreeMap, OpenMapTiles, OpenStreetMap contributors
