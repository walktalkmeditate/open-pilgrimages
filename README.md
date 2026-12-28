# Open Pilgrimages

A canonical, open-source dataset of pilgrimage routes worldwide.

192,083 GPS points. 11,766 waypoints. 167 stages. 15 routes across 3 traditions. All structured as JSON and GeoJSON.

## What's In the Box

The Route Points column counts `route.geojson` only. `route.main.geojson`, where a route has one, is a derived view of the same OSM data trimmed to the walked line, not additional coverage — counting it too would double the Camino Francés.

### Camino de Santiago

| Route | Distance | Topology | Tradition | Route Points | Waypoints | Stats |
|-------|----------|----------|-----------|-------------|-----------|-------|
| [Camino Frances](routes/camino-frances/) | 764 km | Linear | Christian | 33,192 | 2,912 | 41 years (1985-2025) |
| [Camino del Norte](routes/camino-norte/) | 788 km | Linear | Christian | 38,832 | 2,944 | 23 years (2003-2025) |
| [Camino Primitivo](routes/camino-primitivo/) | 263 km | Linear | Christian | 13,303 | 726 | 23 years (2003-2025) |
| [Camino Portugués (Central)](routes/camino-portugues/) | 243 km | Linear | Christian | 13,722 | 1,616 | 23 years (2003-2025) |
| [Camino Portugués da Costa (Coastal)](routes/camino-portugues/variants/coastal/) | 110 km | Linear | Christian | 5,546 | 1,043 | 23 years (2003-2025) |
| [Camino Inglés](routes/camino-ingles/) | 112 km | Linear | Christian | 4,823 | 480 | 23 years (2003-2025) |

The Camino Portugués da Costa entry above covers the Portuguese section (Porto → Caminha ferry → A Guarda); the Spanish continuation through Oia/Baiona/Vigo/Redondela is planned for a future release. The Camino Inglés also ships an A Coruña start variant stub, and the Camino Portugués ships Espiritual and Lisboa variant stubs — each with metadata only, full geometry/stages planned for future releases.

### Kumano Kodō

Four alternative ways to the same three shrines. They are not legs of one walk, so
there is no total: a walker picks one.

| Route | Distance | Topology | Tradition | Route Points | Waypoints | Stats |
|-------|----------|----------|-----------|-------------|-----------|-------|
| [Kumano Kodo (Nakahechi)](routes/kumano-kodo-nakahechi/) | 36 km | Network | Shinto/Buddhist | 3,786 | 114 | 22 years (2003-2024) |
| [Kohechi](routes/kumano-kodo-kohechi/) | 63 km | Linear | Shinto/Buddhist | 3,061 | 35 | — |
| [Iseji](routes/kumano-kodo-iseji/) | 170 km | Linear | Shinto/Buddhist | 0 | 0 | — |
| [Ōhechi](routes/kumano-kodo-ohechi/) | 90 km | Linear | Shinto/Buddhist | 0 | 0 | — |

The Nakahechi was `kumano-kodo` until 1.8.0; that id no longer exists. The Iseji and
Ōhechi ship as metadata only — OpenStreetMap does not yet hold enough of either trail
to draw a line — so their distances are planning estimates rather than measurements,
and neither has a `ways/` package.

### Shikoku 88 Temple Pilgrimage

Four dōjō — the four old provinces the circuit crosses. Unlike the Kumano Kodō's four
routes these are legs of one walk, so they do have a total: 1,140.9 km of walked line,
against the pilgrimage's traditional ~1,200 km figure. Sanuki ends on the exact
coordinate Awa begins from, which is what makes this the corpus's first circular
pilgrimage.

| Route | Distance | Topology | Tradition | Route Points | Waypoints | Stats |
|-------|----------|----------|-----------|-------------|-----------|-------|
| [Awa (Temples 1-23)](routes/shikoku-88-awa/) | 154.5 km | Linear | Buddhist | 7,660 | 195 | — |
| [Tosa (Temples 23-39)](routes/shikoku-88-tosa/) | 418.5 km | Linear | Buddhist | 16,190 | 368 | — |
| [Iyo (Temples 39-65)](routes/shikoku-88-iyo/) | 365.7 km | Linear | Buddhist | 14,893 | 934 | — |
| [Sanuki (Temples 65-88, and the return to Temple 1)](routes/shikoku-88-sanuki/) | 202.2 km | Linear | Buddhist | 9,678 | 383 | — |

The Stats column is empty on purpose: what the bureaus publish is measured over the
whole circuit, not per province, so the 21-year completion series lives in the
`pilgrimage.stats` block of all four sections' `metadata.json` rather than in a
per-section `stats.json`. See [docs/data-sources.md](docs/data-sources.md).

`shikoku-88` was a single route until these four sections replaced it; that id now
names the pilgrimage they belong to. Its 10 stages became 40 day stages cut mechanically
from the walked lines, and its waypoint count fell from 2,980 to 1,887 — which is a
correction rather than a loss. The old `route.geojson` was one MultiLineString of 77
separate lines, and flattening it drew chords straight across the island: 1,351 of
those 2,980 waypoints, 45% of them, sit more than 300 m from any of the four walked
lines the sections publish now.

### St. Olav Ways

The pilgrim ways to Nidaros Cathedral in Trondheim, where St Olav is buried. Like the
Kumano Kodō's routes they are alternatives, each its own way to the same end, so there
is no total. The Gudbrandsdalsleden is the first to ship; the others come later.

| Route | Distance | Topology | Tradition | Route Points | Waypoints | Stats |
|-------|----------|----------|-----------|-------------|-----------|-------|
| [Gudbrandsdalsleden](routes/st-olav-ways-gudbrandsdalsleden/) | 643 km | Linear | Christian | 32,943 | 1,059 | 7 years (2018-2024) |

Its elevation is EU-DEM 25 m rather
than SRTM, which has no data north of 60° N — see its `metadata.json`. Its season,
credential and pilgrim figures come from the national pilgrim office, which granted
their reuse under ODbL with attribution.

### Cammino Storico di Sant’Agostino

| Route | Distance | Topology | Tradition | Route Points | Waypoints | Stats |
|-------|----------|----------|-----------|-----------|-----------|-------|
| [Cammino Storico di Sant’Agostino](routes/cammino-storico-di-sant-agostino/) | 90 km | Linear | Christian | 0 | 0 | — |

Inaugurated 5–8 December 2026 in Lombardy. The entry documents the four walking days from
Cassago Brianza to Pavia, the credential, sacred sites, and transport. It links to the
organizer’s GPX downloads, whose open reuse terms are unverified. The published stages
and the gap between the Binasco tracks are documented in the [route guide](docs/cammino-storico-di-sant-agostino.html).

### Three Layers of Data

**Layer 1 — Geometry:** Full-resolution GPS trails from OpenStreetMap. Not simplified stage endpoints — actual trail paths with 3k-39k coordinate points per route.

**Layer 2 — Logistics:** 11,766 waypoints including water sources, pharmacies, hospitals, accommodation, restaurants, convenience stores, bus stops, and train stations. All but three carry a `stageIndex` and all but six a `kmFromStart`, for route-aware queries. All six exceptions are Kumano Kodō (Nakahechi) waypoints that its walked line does not reach.

**Layer 3 — Cultural & Spiritual:** Credential systems (Compostela, nokyocho, Dual Pilgrim), sacred site protocols, cultural practices, associated literature, and interior journey narratives per stage.

### Waypoint Coverage

| Type | Frances | Norte | Primitivo | Portugués | Coastal | Inglés | Awa | Tosa | Iyo | Sanuki | Nakahechi | Kohechi | Gudbrandsdalsleden |
|------|---------|-------|-----------|-----------|---------|--------|-----|------|-----|--------|-----------|---------|--------------------|
| Water sources | 764 | 665 | 92 | 167 | 48 | 84 | 1 | 1 | 4 | 1 | 1 | — | 21 |
| Medical (pharmacy/hospital) | 172 | 207 | 63 | 112 | 50 | 44 | 14 | 18 | 45 | 18 | — | — | 26 |
| Accommodation | 532 | 243 | 75 | 180 | 92 | 39 | 9 | 33 | 41 | 9 | 16 | 9 | 22 |
| Food (restaurant/cafe) | 713 | 772 | 265 | 600 | 425 | 152 | 29 | 27 | 92 | 85 | 10 | 2 | 170 |
| Transport (bus/train) | 511 | 664 | 180 | 431 | 302 | 136 | 25 | 162 | 494 | 111 | 28 | 8 | 696 |
| Supply (convenience/toilet) | 189 | 238 | 53 | 134 | 122 | 26 | 70 | 75 | 117 | 103 | 40 | 10 | 69 |
| Sacred sites | 9 | 68 | — | — | — | — | 43 | 39 | 136 | 50 | 18 | 5 | 36 |
| Towns | 36 | 51 | — | — | — | — | 2 | 8 | 7 | 6 | 2 | — | 16 |

The four Shikoku columns are the four dōjō, which are sections of one circuit rather
than alternatives to each other; the 88 temples are split 23 / 16 / 26 / 23 between
them and are counted here under Sacred sites, alongside the shrines and wayside halls
OpenStreetMap records on the way.

### Statistics (`stats.json`)

Each route includes historical statistics sourced from official pilgrimage organizations. See [docs/data-sources.md](docs/data-sources.md) for the canonical source per route and how to refresh annually.

- **Camino Frances:** 41-year pilgrim count series (1985-2025) from the Oficina del Peregrino via Solvitur Ambulando JSON API. 242,179 pilgrims walked the Frances route in 2025 (45.6% of 531,000 total Compostelas). Per-route 2024 demographics (Spain 51.31%, USA 8.34%, Italy 5.44%, etc.).
- **Camino Portugués (Central):** 23-year pilgrim count series (2003-2025) from Solvitur Ambulando. 100,839 pilgrims in 2025 (19.0% of all Compostelas) — the second most-walked Camino.
- **Camino Portugués da Costa (Coastal):** 23-year series. 89,511 pilgrims in 2025 (16.9%) — the fastest-growing major Camino, jumping from 2,600 in 2016 to nearly 90,000 in 2025. Strongest female majority of any major Camino (61.3%).
- **Camino Inglés:** 23-year series. 30,204 pilgrims in 2025 (5.7%) — the shortest major Camino at ~112 km from Ferrol. Historic maritime arrival route for English, Irish, Scandinavian, and Flemish pilgrims.
- **Camino Primitivo:** 23-year series. 27,871 pilgrims in 2025 (5.2%) — the oldest Camino, walked by Alfonso II of Asturias in 814 CE. Most physically demanding with Puerto del Palo at 1,146 m.
- **Camino del Norte:** 23-year series. 21,521 pilgrims in 2025 (4.1%) — the longest non-Frances Camino at ~788 km, along the Bay of Biscay from Irún through the Basque Country, Cantabria, Asturias, and Galicia.
- **Shikoku 88:** 21-year walking completion series (2005-2025) from the Omotenashi Network. Foreign pilgrim share grew from 0.6% to 33%. Whole-circuit data, so it lives in the `pilgrimage.stats` block of all four dōjō's `metadata.json` rather than in a `stats.json` of any one of them.
- **Kumano Kodo:** 22-year foreign visitor series (2003-2024) from Tanabe City. Dual Pilgrim program data (14,238 registered from 78 countries).

## Quick Start

### Via jsDelivr CDN

Read the catalog from `@main`, then fetch route files pinned at the exact tag
its `release` field names:

```
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main/index.json
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/route.geojson
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/route.gpx
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/waypoints.geojson
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/lodging.geojson
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/services.geojson
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/stages.json
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/metadata.json
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/stats.json
```

Not `@v1`: jsDelivr caches a tag URL permanently, so that alias is frozen at a
March 2026 build and is no longer maintained.

### File Structure

```
routes/{route-id}/
  metadata.json        # Overview, tradition, culture, logistics, provenance
  route.geojson        # GeoJSON FeatureCollection — full-resolution LineString(s)
  route.gpx            # GPX 1.1 track — same geometry, for GPS apps and devices
  stages.json          # Stage-by-stage breakdown with interior journey narratives
  waypoints.geojson    # GeoJSON FeatureCollection — curated + OSM-sourced Points
  lodging.geojson      # Places to stay within 1 km of the route
  services.geojson     # Water, food, shops, pharmacies, health centers and cash along the route
  stats.json           # Historical statistics with sources
```

### Stage packages (`ways/`)

Each route can carry a ready-to-walk package: one file per stage, in the exact
JSON the [Pilgrim](https://pilgrimapp.org) iOS app decodes, plus the route's
card data and a coverage report.

```
routes/{route-id}/
  route.main.geojson    # the walked line: the main route, variants removed
  ways/
    stage-00.json       # one stage, one Way — geometry, moments, marks, words
    stage-01.json
    route.json           # name, country, distance, stage list — the catalog card
    report.json           # what this route can and cannot promise a walker
```

Regenerate with `npm run build-ways` (part of `npm run pipeline`). One bar
decides what ships, and one flag describes it:

- **The length gate.** Every stage's slice of the walked line must measure
  within 10 % of that stage's `distanceKm`. One failing stage means no package
  and no `ways` entry in `index.json`, so apps hide the route.
- **The coverage flag.** `index.json`'s `ways` entry carries `placesPerStage`
  and `sparse`. A route is sparse when fewer than half its stages carry a
  meaningful place beyond their own start and end towns — it is still listed,
  and apps say so on its card.

`report.json` is written either way — a route that fails the gate is exactly
the one whose report you want to read.

**Fetching this from the CDN.** Read the catalog from `@main`, then fetch
package files pinned at the exact tag its `release` field names:

```
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main/index.json
https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@v1.19.0/routes/camino-frances/ways/route.json
```

Not `@v1`: jsDelivr caches a tag URL permanently, so that alias still serves a
March 2026 build. It is no longer moved on release.

### JavaScript

```js
const CATALOG = 'https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main';

// @main always serves the current catalog; index.release names the tag every
// route file below is pinned to
const index = await fetch(`${CATALOG}/index.json`).then(r => r.json());
const BASE = CATALOG.replace('@main', `@${index.release}`);

// Full-resolution route on a map
const route = await fetch(`${BASE}/routes/camino-frances/route.geojson`).then(r => r.json());
map.addSource('camino', { type: 'geojson', data: route });

// Find water sources near stage 14
const waypoints = await fetch(`${BASE}/routes/camino-frances/waypoints.geojson`).then(r => r.json());
const water = waypoints.features.filter(f =>
  f.properties.type === 'water_source' && f.properties.stageIndex === 14
);

// Historical pilgrim counts
const stats = await fetch(`${BASE}/routes/camino-frances/stats.json`).then(r => r.json());
const trend = stats.annualPilgrims.trend; // [{year: 1985, count: 690}, ...]
```

### Swift

```swift
struct Catalog: Decodable { let release: String }

let catalogURL = "https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main"
let (catalogData, _) = try await URLSession.shared.data(from: URL(string: "\(catalogURL)/index.json")!)
let release = try JSONDecoder().decode(Catalog.self, from: catalogData).release
let base = catalogURL.replacingOccurrences(of: "@main", with: "@\(release)")

let url = URL(string: "\(base)/routes/camino-frances/route.geojson")!
let (data, _) = try await URLSession.shared.data(from: url)
let features = try MKGeoJSONDecoder().decode(data)
```

### Python

```python
import json, urllib.request

CATALOG = "https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main"
index = json.loads(urllib.request.urlopen(f"{CATALOG}/index.json").read())
BASE = CATALOG.replace("@main", f"@{index['release']}")

# Load waypoints and filter by type
url = f"{BASE}/routes/shikoku-88-awa/waypoints.geojson"
wp = json.loads(urllib.request.urlopen(url).read())
temples = [f for f in wp["features"] if f["properties"].get("templeNumber")]
print(f"{len(temples)} temples")  # this dojo's share of the 88

# Load stats
url = f"{BASE}/routes/camino-frances/stats.json"
stats = json.loads(urllib.request.urlopen(url).read())
for year in stats["annualPilgrims"]["trend"][-5:]:
    print(f"  {year['year']}: {year['count']:,} pilgrims")
```

## Schema

All data files conform to [JSON Schema 2020-12](schema/) definitions. See the [documentation site](https://open.pilgrimag.es/) for the full reference.

### Key Conventions

- **Coordinates:** `[longitude, latitude]` or `[longitude, latitude, altitude]` (GeoJSON standard)
- **Distances:** kilometers
- **Localized strings:** `{ "en": "...", "es": "...", "ja": "..." }` — English always required
- **Route IDs:** kebab-case (`camino-frances`, `shikoku-88-awa`, `kumano-kodo-nakahechi`)
- **Schema version:** SemVer in every file (`"schemaVersion": "1.0.0"`)
- **Versioning:** Read the catalog from `@main`, then pin every file you download to the exact tag its `release` field names. `@v1` is frozen at whatever jsDelivr cached — it is no longer moved on release. MINOR adds optional fields. MAJOR = breaking. A walkable route's stage numbers are public addresses (`honor.pilgrimapp.org/<route>/<stage>` opens that stage in Pilgrim, counted from 1), so changing a route's stage count or moving a stage's start or end more than 500 m is MAJOR. A redraw ships *as* the MAJOR release itself, through the release procedure, with the tag pushed right behind the merge: `package.json`'s version becomes `index.json`'s `release`, so a content PR that bumps the major version alone would point downloads at a tag that does not exist yet. CI's `check-stage-numbering` compares against the nearest release tag behind this commit.
- **Pilgrimage / section / stage:** A pilgrimage groups the sections (route directories) that name it; see [CLAUDE.md](CLAUDE.md) for the model.

### Waypoint Types

15 types covering diverse pilgrimage traditions:

`town` `accommodation` `sacred_site` `water_source` `credential_stamp` `viewpoint` `food` `medical` `transport` `waymarker` `cultural_site` `camping` `pass` `information` `supply`

### Data Sources

Hand-curated waypoints have no `source` field. OSM-sourced waypoints are tagged with `"source": "osm"` and `"osmId": "node/12345678"` for traceability. Every statistic includes its source URL.

## For AI Agents

This dataset is structured for programmatic consumption. If you're an AI agent or LLM building pilgrimage-related features:

- **Route discovery:** Fetch `index.json` for the list of all routes with IDs, distances, and topologies.
- **Package-only routes:** An entry with `packageOnly: true` is a variant joined to the rest of its parent for the Pilgrim app, like the Camino Francés by its winter road. Its directory holds `ways/` and nothing else, so read its stages from there and do not count it as another route.
- **Route geometry:** Each `route.geojson` is a standard RFC 7946 GeoJSON FeatureCollection with LineString geometry. Coordinates are `[lon, lat]`.
- **Waypoint queries:** Filter `waypoints.geojson` features by `properties.type` (e.g., `water_source`, `medical`, `accommodation`), `properties.stageIndex`, or `properties.kmFromStart`.
- **Stage data:** `stages.json` has `stageCount` and a `stages` array. Each stage has `distanceKm`, `elevationGainMeters`, `elevationLossMeters`, `difficulty`, `start`/`end` coordinates, and optional `interior` (editorial narrative).
- **Statistics:** `stats.json` has `annualPilgrims.trend` (array of `{year, count}`), `demographics`, `seasonalDistribution`, and `sources` with URLs.
- **Schema validation:** JSON Schema 2020-12 definitions are in `schema/`. Use `npm run validate` to check all data.

### OSM-sourced vs curated waypoints

- **Curated** waypoints (no `source` field) are hand-verified sacred sites, towns, and landmarks. Higher quality, fewer quantity.
- **OSM** waypoints (`"source": "osm"`) are automatically enriched from OpenStreetMap within 300m of the route. Higher quantity, OSM quality. Each has an `osmId` for provenance.

## Data Sources & Attribution

Route geometry and infrastructure waypoints sourced from [OpenStreetMap](https://www.openstreetmap.org) via the [Overpass API](https://overpass-api.de/). Statistics from official pilgrimage organizations. Interior journey narratives are editorial content.

**Required attribution:**

> Contains information from [Open Pilgrimages](https://github.com/walktalkmeditate/open-pilgrimages), made available under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).
> Route data &copy; [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

## Development

```bash
git clone https://github.com/walktalkmeditate/open-pilgrimages.git
cd open-pilgrimages
npm install
npm run validate      # Validate all data against schemas
npm run build-index   # Regenerate index.json from route metadata
npm run stats         # Dataset statistics report
npm run pipeline      # Full pipeline: fetch + build-index + validate
npm run fetch-roads   # Fetch road-corridor data from Overpass into .cache/ (gitignored) — the only command that touches the network
npm run build-roads   # Render docs/assets/roads/{route-id}.svg from the .cache/ fetched above; no network access
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on adding routes, improving data quality, and contributing interior journey content.

## License

- **Data** (everything under `routes/` and `index.json`): [Open Database License (ODbL) 1.0](LICENSE-DATA)
- **Code** (schemas, scripts, documentation): [MIT](LICENSE)

## Part of the Pilgrim Ecosystem

- [Pilgrim](https://pilgrimapp.org) — A walking companion app for pilgrims (iOS)
- [open.pilgrimag.es](https://open.pilgrimag.es) — Documentation and schema reference
