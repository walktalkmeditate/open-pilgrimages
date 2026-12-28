# Open Pilgrimages

Canonical open-source pilgrimage route dataset. Three-layer schema: geometry, logistics, cultural/spiritual.

## Project Structure

A pilgrimage is a grouping in index.json, not a directory: every route
directory is a section, and a section's metadata.json names the pilgrimage
it belongs to. Pilgrimage ids and section ids share the docs site's page
namespace and may not collide.

```
routes/{route-id}/          # One directory per pilgrimage
  metadata.json             # Overview, tradition, culture, logistics
  route.geojson             # GeoJSON FeatureCollection (LineString/MultiLineString)
  route.gpx                 # GPX 1.1 track, generated from route.geojson (npm run build-assets)
  stages.json               # Stage breakdowns with interior journey
  waypoints.geojson         # GeoJSON FeatureCollection (Point features)
  lodging.geojson           # Every place to stay within 1 km of the walked line (npm run build-lodging, which also updates the beds in waypoints.geojson)
  lodging.curated.json      # Hand-checked lodging facts, added places and dead websites, laid over OSM by build-lodging
  services.geojson          # Water, food, shops, medicine and cash along the walked line (npm run build-services, which also drops unsafe taps from waypoints.geojson)
  services.curated.json     # Places an official page names and OSM lacks, added by build-services
  route.main.geojson        # Walked line: main route with variants removed (npm run build-main-line)
  ways/                     # Stage packages for the Pilgrim app (npm run build-ways)
  variants/{variant-id}/    # Sub-routes with same file structure
schema/                     # JSON Schema definitions
scripts/                    # Data pipeline (fetch, process, validate)
docs/                       # GitHub Pages documentation site
index.json                  # Route registry (auto-generated)
```

## Licenses

- Data (routes/, index.json): ODbL 1.0
- Code (schemas, scripts, docs): MIT

## Data Conventions

- Coordinates: `[longitude, latitude]`, optionally `[longitude, latitude, altitude]` (GeoJSON standard). Route geometry in `route.geojson` is currently 2D; per-stage elevation lives in `stages.json`.
- Sampled elevation: where a route's ascent, descent and high/low points were
  measured rather than taken from a guidebook, they come from SRTM 30 m at
  every vertex of the walked line, with a 20 m hysteresis threshold so the
  model's own noise is not counted as climbing, rounded to the nearest 10 m.
  `scripts/elevation.ts` is that rule, `npm run fetch-elevation` is the
  readings, `npm run apply-elevation` writes the figures into `stages.json`,
  and `kumano-kodo-kohechi` — whose `overview.elevationRange.elevationNote`
  states the method in prose — is the route it is pinned against. A figure a
  stages.json already declares is never re-derived without `--overwrite`:
  kohechi's stage 2 ascent sits on a rounding tie this method resolves the
  other way, and its own elevationNote says so. SRTM ends at 60° N: a section
  beyond it declares `overview.elevationRange.dataset` (`eudem25m`, EU-DEM 25 m)
  and its elevationNote says why; `fetch-elevation` refuses any dataset not in
  its `DATASETS` list.
- Guidebook heights on the five Caminos and the Nakahechi stand unless the
  terrain contradicts them. In December 2026, 57 stages were corrected from the
  same SRTM readings: a high or low point more than 30 m off, and a climb that
  misses the height difference of the stage's two ends by more than 60 m or
  falls outside what counting rises of 5 m to 20 m can give. The Caminos count
  rises of 10 m or more there, because that reproduces the Francés' published
  climbs; the Nakahechi keeps 20 m. Measure along `readWalk()` in
  `scripts/enrich/lodging.ts`: the source `apply-elevation` reads carries side
  branches on the Primitivo, Portugués and Inglés, about doubling their length.
  Each route's `elevationNote` says what was changed.
- Every committed `routes/**/*.geojson` is written by `collectionText` in
  `scripts/data-text.ts`: one feature per line. jsDelivr refuses files from a
  release of 50 MB or more, so `scripts/data-text.test.ts` fails when the
  tracked files pass 47.5 MB.
- Derived hours: a section whose `estimatedHours` were computed rather than
  authored says so in `overview.hoursNote` — the rule, any factor and where it
  was fitted, and the published times the result was checked against. The four
  Shikoku dōjō are Naismith at two paces (5 km/h + 600 m/h for min, 3.5 km/h +
  500 m/h for max, whole hours) with no roughness factor;
  `kumano-kodo-kohechi` is Naismith times a factor fitted on the Nakahechi. A
  reader has to be able to tell a derived figure from an asserted one.
- No `difficulty` is written for a route whose stages were measured rather
  than graded. The thresholds that would produce one fit this corpus at 79%
  and miss Kumano entirely; an absent key renders as nothing, which is honest.
- Altitude: meters
- Distance: kilometers
- Localized strings: `{ "en": "...", "es": "...", "ja": "..." }` — `en` always required
- Schema version: SemVer in every file (`"schemaVersion": "1.0.0"`)
- Route IDs: kebab-case (`camino-frances`, `shikoku-88-awa`, `kumano-kodo-nakahechi`)
- Stage numbers of a walkable route are public addresses:
  `honor.pilgrimapp.org/<route>/<stage>` (counted from 1) opens that stage in
  Pilgrim, and shared links outlive releases. Changing a route's stage count,
  or moving a stage's start or end more than 500 m, is a MAJOR release. Ship
  it *as* that release through `/release`, tag pushed right behind the merge,
  never as a content PR that bumps the major version (that version becomes
  `index.json`'s `release`, so downloads would point at a missing tag).
  `npm run check-stage-numbering` compares against the nearest release tag
  behind HEAD; renaming a stage is fine.
- Pilgrimage: `pilgrimage: { id, name, kind, order }` in a section's metadata,
  plus an optional `circular`. `kind` is `legs` (walked one after another; the
  sections must chain) or `alternatives` (each section its own way to the same
  end; exempt from chaining, and no summed distance). `circular: true` says the
  legs return to where they began, so the last section's final stage must close
  against the first section's first stage. Every section of one pilgrimage
  repeats it, as they repeat `kind` and `name`. It belongs on the block and not
  on a section's `overview.topology`, which describes that section alone:
  Shikoku's four dōjō are each linear, and only the circuit they add up to
  closes.
- A `legs` section that ships metadata-only with `ways: null` warns instead of
  failing, and the chain breaks at it rather than measuring across it.
- Walked line: `osm.relations` is required for any section with a ways/
  package. A name query pulls in spurs and variants.
- Drafted stage text carries `"drafted": true` and cannot be merged; clearing
  the flag needs a ticked line in the section's review checklist —
  `docs/review/<section-id>.md` where the PR's content work is one section,
  otherwise `docs/review/<pilgrimage-id>.md`. In a section's own file a line
  reads `- [x] stage 0`; in a pilgrimage's it must name the section,
  `- [x] kumano-kodo-kohechi stage 0`, since every section has a stage 0 and
  one bare tick would otherwise clear them all. Only the file's own form
  counts, and only at the top level: a tick inside a fence or blockquote is
  quoted prose, not a review. A section shipping drafted text must have one of
  those files, and where a checklist applies to a section every one of its
  stages needs a line in it — an unlisted stage is refused exactly as an
  unticked one is, or deleting the flag and its line together would be quieter
  than leaving the flag on. Any task-list bullet GitHub renders counts (`-`,
  `*`, `+`, `1.`), nested under a heading item included.

## Commands

```bash
npm run validate      # Validate all data against schemas
npm run pipeline      # Fetch + process + validate + build index
npm run fetch         # Fetch route geometry from OSM
npm run build-index   # Regenerate index.json
npm run build-ways            # Build routes/{route-id}/ways/ from the walked line + stages + waypoints
npm run build-lodging <id>    # Write routes/{route-id}/lodging.geojson from OSM and lodging.curated.json, and bring the beds in waypoints.geojson into step (network)
npm run build-services <id>   # Write routes/{route-id}/services.geojson from OSM, and drop water OSM calls unsafe from waypoints.geojson (network)
npm run check-lodging-links <id>  # Visit every host's website; record the dead ones in lodging.curated.json (network)
npm run build-main-line <id>  # Derive route.main.geojson from OSM member ways (network)
npm run fetch-roads   # Fetch road-corridor data from Overpass into .cache/ (gitignored) — network
npm run build-roads   # Render docs/assets/roads/{route-id}.svg from the .cache/ fetched above; no network access
npm run fetch-elevation # Sample SRTM 30 m elevations at every vertex of the walked line into .cache/ (gitignored) — network; writes nothing to routes/
npm run apply-elevation # Write per-stage gain/loss/high/low and Naismith hours into routes/{route-id}/stages.json from the .cache/ readings above; no network. Never replaces a figure the file already declares unless given --overwrite
npm run build-assets  # Regenerate docs/ pages and assets — routes/{route-id}/route.gpx, the glyphs, profiles and sparklines, and docs/{pilgrimage-id}.html
npm run warm-cdn [tag] # After a release, request every file of it from jsDelivr once, so no walker meets a first refusal — network
npm run check-site    # Check docs/, README.md and index.json still agree; run it after build-assets
```

`pipeline` stops at `validate`. A change that adds or renames a section, or
touches anything a page renders, needs `build-assets` and `check-site` after
it, and the regenerated pages committed — CI compares the whole of `docs`
against a fresh build.

## Consumers

- pilgrim-ios: Decodes route.geojson and waypoints.geojson via GeoJSONFeatureCollection Codable type
- jsDelivr CDN: `https://cdn.jsdelivr.net/gh/walktalkmeditate/open-pilgrimages@main/index.json` for the catalog, then `@{release}/routes/{routeId}/` for packages — see Stage Packages below

## Stage Packages

A stage's marks come from three files: beds from `lodging.geojson`, water from
`services.geojson`, and everything else from `waypoints.geojson`. A route
without one of the first two falls back to its waypoints. The app reads water
aloud, so a tap has to be on the list of safe ones to be drawn at all.

`ways/` holds one Way file per stage, in the wire format the Pilgrim iOS app's
`PilgrimageWayImporter` reads — **not** what Swift's synthesized `Codable`
would write. A moment is flat (`"kind": "waypoint"` with `label` and `icon` as
siblings), a stage file carries no `source` field, and every field of the
`stage` block is required. `schema/way.schema.json` is that contract; changing
it changes the app.

The app holds one route at a time and never looks inside `variants/`. So a
variant that replaces the start of its parent can name a `wholeRoute` in its
`metadata.json`: `build-ways` joins the variant to the rest of the parent and
writes `routes/{wholeRoute.id}/ways/`, and `build-index` lists it with
`packageOnly: true`. Nothing in that directory is edited by hand, and its stage
numbers are public links like any other route's. With `months`, beds known to
shut for most of them are left out, because the app's marks carry no season.

Where the official relation is not the road people walk, the walked one goes
under `osm.replacements` in `metadata.json`, never at the end of
`osm.relations`: those are joined in order, so it would become a tail. The
Norte takes the coast from Soto de Luiña to Cadavedo this way.

Stages are cut from `route.main.geojson` when a route has one, never from
`route.geojson`, which bundles optional variants: the Camino Francés' committed
geometry is 994 km against 764 km of stages.

`enrich-waypoints` measures the other line — its 300 m corridor and the
`stageIndex` / `kmFromStart` it writes all run along `route.geojson` — so on a
route that has a main line it refuses rather than write an assignment
`build-ways` disagrees with. `--overwrite-stage-index` waives the refusal, and
still prints it. The corridor itself is left where it is: measured against the
walked line instead, it would newly exclude 105 waypoints across the corpus, 46
of them Kumano Nakahechi's Nachi and Shingū cluster, and would change no
package — all 105 are already named in a `ways/report.json` dropped list.

Everything the build writes is deterministic — `departedAt` and the report's
`generatedAt` come from the route's own `metadata.json` `lastUpdated`, not from
wall-clock time, so CI's drift check has something stable to diff.

Consumers read `index.json` from `@main` and pin every file they then download
to the tag its `release` field names. The `v1` alias is not maintained:
jsDelivr caches tag URLs permanently, so moving it changes nothing anyone
sees.

## Interior Journey Content

The `interior` field in stages.json is editorial content (not sourced from OSM). It contains stage themes, narratives about the pilgrim experience, common emotional/spiritual experiences, and reflection prompts. This content is clearly separated from factual data.
