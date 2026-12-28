# Schema Changelog

## 1.1.0 (unreleased)

### Files
- `way.schema.json` — one stage of a pilgrimage route as `routes/{route-id}/ways/stage-NN.json`, in the wire format the Pilgrim iOS app's importer reads. Flat moments (`"kind": "waypoint"` with `label` and `icon` as siblings), no `source` field, every field of the `stage` block required. A change to this file is a change to that app.
- `way-route.schema.json` — `routes/{route-id}/ways/route.json`, the route's card data.
- `way-report.schema.json` — `routes/{route-id}/ways/report.json`, the coverage report: per stage, the slice length against the declared distance, the moment and mark counts, and what was dropped; per route, the length-gate verdict and how thinly curated it is.

### Breaking
- **`stages.schema.json`: `interior.reflection` is now required** when a stage carries an `interior` block. All 118 stages in the dataset already have one — the 113 under `routes/*/stages.json` plus the Camino Português coastal variant's 5, counted here because `validate` runs this schema over a variant's `stages.json` exactly as it does a route's; a contribution that omits it now fails validation instead of silently losing the line a walker reads at the end of the stage.
- **`index.schema.json`: `release` is now required** at the top level, matching `^v\d+\.\d+\.\d+$`. It names the git tag the build will be published under, and consumers pin every package download to it.

### Added, non-breaking
- `waypoints.schema.json`: optional `rooms`, `host`, `locality`, `offRouteMeters` and `checkedOn`, written by `build-lodging` into `routes/{route-id}/lodging.geojson`. That file uses this schema, and `validate` also requires a real `stageIndex` and a `kmFromStart` on each of its places.
- `waypoints.schema.json`: an optional `notice` on a place to stay — one sentence on a closure or a change a walker needs before setting out, such as a winter closure.
- `waypoints.schema.json`: an optional `nextBedCheckedOn` on a place to stay — the date someone looked along the stretch after it and found no open lodging before the next one listed. Warn a walker about a long gap only where it is present; elsewhere the map may just be missing a place.
- `pilgrimage.schema.json`: an optional `logistics.accommodationPrices` — what a night costs by kind of lodging, with the date it was checked and its sources. `accommodationNotes` could say a price but not when or where it came from. Each price names its `currency`, and its `kind` covers Japanese and Norwegian lodging as well as Spanish and Portuguese.
- `index.schema.json`: an optional per-route `ways` object — `stageCount`, `bytes`, `placesPerStage`, `sparse`. Present only for a route whose every stage cleared the length gate; absent means apps hide the route.
- `stages.schema.json`: an optional `offLineMeters` on a stage's `start` and `end` — on the shared `$defs/NamedLocation`, so `stages[].start.offLineMeters` and `stages[].end.offLineMeters` — declared when the anchor is a village or landmark the trail passes near but does not reach. A measurement that still agrees with the declared figure downgrades `validateWalkedLine`'s complaint from an error to a warning; one that no longer agrees stays an error, which is why the declaration is a number rather than a note.
- `waypoints.schema.json`: an optional `source` (`"osm"` or `"curated"`) marking where a waypoint came from, and an optional `osmId` recording which OSM element it was sourced from. `osmId` now matches `^(node|way|relation)/[0-9]+$` — it originally admitted only `node/`, which would have refused a shrine or precinct OSM maps as a way.
- `index.schema.json`: an optional top-level `pilgrimages[]` array — `id`, `name`, `kind`, `sections`, and optionally `distanceKm`/`stageCount` — derived from the sections that declare membership, plus an optional per-route `pilgrimage` string pointing back at its pilgrimage's `id`.
- `pilgrimage.schema.json`: an optional `pilgrimage` block (`id`, `name`, `kind`, `order`, and optionally `circular`) naming the pilgrimage a section belongs to, and an optional `osm` block (`relations`, `superroute`, `query`, `note`) recording the OSM relations behind a section's `ways/` package. `note` says why the relation list is what it is where the choice is not obvious — the Kohechi pins a Nakahechi relation so its line reaches the shrine it is named for arriving at. It was already being written and was validating only because `additionalProperties` defaults open.
- `pilgrimage.schema.json`: an optional `overview.hoursNote`, a `LocalizedString` recording how each stage's `estimatedHours` was arrived at — the rule, the factor and where it was fitted, any choice the rule did not determine, and the published times the result was checked against. `distanceNote` and `elevationRange.elevationNote` already carry that duty for the other two derived quantities; hours had nowhere to say it.
- `pilgrimage.schema.json`: an optional `pilgrimage.stats` object carrying counts measured over the whole walk — `lastUpdated`, `dataYear`, `dataNote` and `annualPilgrims` required when the block is present, plus optional `demographics`, `seasonalDistribution`, `modeOfTravel`, `infrastructure` and `sources`. Every section of the pilgrimage repeats it and `validate` refuses sections that disagree, exactly as `name`, `kind` and `circular` are repeated: spec §2 makes a pilgrimage index-level only, so it has no directory to hold a file of its own. The block is not a file either, so it carries neither `schemaVersion` nor `routeId`; `routes/{id}/stats.json` is unchanged and still holds the figures that really are one route's. `dataNote` is required rather than optional because a whole-circuit figure sitting in a section's metadata is one a reader takes for that section's own. The Shikoku 88's twenty-one years of Omotenashi Network walking completions are the first block of this kind — the file that held them went with `routes/shikoku-88/` when the pilgrimage became four dōjō.
- `index.schema.json`: an optional `stats` on a `pilgrimages[]` entry — `lastUpdated`, `dataYear`, `dataNote` and `annualPilgrims.latest`, absent for a pilgrimage whose sections carry none. A summary of the sections' agreed block rather than the block itself: `additionalProperties: false` at both depths is what keeps the year series, demographics and infrastructure out. `pilgrimages[]` exists so a consumer can see what a pilgrimage is without fetching its sections, and `index.json` is the one file every consumer downloads from `@main` before anything else — no route's own `stats.json` is copied into it either.
- `way-route.schema.json`: an optional `stampHours` object (`opens`, `closes`, both `HH:MM`) on a route's card, carried from the pilgrimage's `infrastructure.templeHours` where it declares one. It is the **stamp office's** hours, not the temple grounds': on the Shikoku henro the nōkyōjo shuts at 17:00, and a walker who arrives after it gets no stamp and must come back for one. Absent rather than empty where a pilgrimage declares nothing, which today is every route but the four dōjō. No ordering rule is imposed on the pair — an office whose hours span midnight is not this schema's business to refuse.
- `pilgrimage.schema.json`: an optional top-level `metadataOnly` string, present only on a section that deliberately ships with no walked line (spec §4.3) and saying in one sentence why. `check-site` used to infer that intent from a missing `route.geojson`, which reads the same on disk whether a section can never have geometry or simply never had `fetch-osm` run over it; the declaration is what separates the two. Single-purpose by design: a section with a line never carries it, which is why `osm.note` could not do this job — the Kohechi and the Nakahechi both carry one alongside a full line.
- `pilgrimage.schema.json`: an optional `wholeRoute` on a variant that replaces its parent's first stages, naming the route the two make together.
- `pilgrimage.schema.json`: an optional `osm.replacements` — relations walked in place of a stretch of the ones in `osm.relations`, each between its own two ends. The Norte's own relation crosses an empty mountain after Soto de Luiña where nearly everyone takes the coast.
- `index.schema.json`: an optional per-route `packageOnly: true` for such a route. Its directory holds a `ways/` package and nothing else.

## 1.0.0 (2026-03-26)

Initial release.

### Files
- `index.schema.json` — Route registry validation
- `pilgrimage.schema.json` — Route metadata (overview, tradition, cultural, logistics, provenance)
- `stages.schema.json` — Stage breakdowns with interior journey
- `route.schema.json` — Route geometry GeoJSON properties
- `waypoints.schema.json` — Waypoint GeoJSON properties

### Three-layer data model
- **Layer 1 (Geometry)**: GeoJSON LineString/MultiLineString routes, Point waypoints
- **Layer 2 (Logistics)**: Stage distances, elevation, accommodation, water, services, warnings
- **Layer 3 (Cultural/Spiritual)**: Tradition, credential systems, literature, practices, interior journey

### Supported topologies
- Linear (Camino Frances)
- Circular (Shikoku 88)
- Network with variants (Kumano Kodo)

### Localization
- `LocalizedString` pattern: `{ "en": "...", "ja": "..." }` with English always required

### Waypoint taxonomy
15 types: town, accommodation, sacred_site, water_source, credential_stamp, viewpoint, food, medical, transport, waymarker, cultural_site, camping, pass, information, supply
