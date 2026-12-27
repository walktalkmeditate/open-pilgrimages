# Data Sources for Pilgrimage Statistics

This guide documents where the annual pilgrim statistics come from, and how to refresh them when new data is published. A route's own figures live in its `routes/{id}/stats.json`; figures counted over a whole pilgrimage live in the `pilgrimage.stats` block its sections repeat, because a pilgrimage has no directory.

The route data in this repository is meant to be reproducible: every figure should be traceable to a primary source. When you refresh stats for a new year, follow this guide so future contributors can audit the data and update it without re-discovering the sources.

---

## Camino de Santiago routes (Francés, Portugués, Inglés, Primitivo, Norte, etc.)

**Primary source: Solvitur Ambulando** (`solviturambulando.es`) — a machine-readable JSON API that mirrors and extends the Oficina del Peregrino (Pilgrim's Office of the Cathedral of Santiago de Compostela) annual statistics with per-route age, gender, motivation, and nationality breakdowns.

This source applies to:
- `routes/camino-frances/stats.json`
- `routes/camino-portugues/stats.json`
- (Future) any other Camino route added to this repo

Solvitur Ambulando is the recommended primary source because:
1. It covers **2003-present** with per-route Compostela counts (the underlying Oficina PDFs only go back to 2004)
2. It provides **per-route demographics** (age, gender, motivation, nationality), which the Oficina PDFs publish only as all-Camino aggregates
3. It separates **Camino Portugués Central from Coastal** even for pre-2016 years (the Oficina PDFs combined them under "Portugués" before 2016)
4. It is **machine-readable JSON** (no PDF parsing required)
5. It is updated within ~1-2 months of year-end, before the Oficina PDF is typically published

### How to fetch

The endpoint pattern:
```
https://solviturambulando.es/api/yearly-demographics.json?year={YEAR}&v=5
```

The endpoint is gzip-encoded and requires a browser-like `User-Agent` and a `Referer` header. Direct `curl` without these headers returns `Forbidden: external access to data API not allowed`.

Working fetch command (macOS/Linux):

```bash
year=2025
curl -sL --compressed \
  -H "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" \
  -H "Accept: application/json, text/plain, */*" \
  -H "Referer: https://solviturambulando.es/statistics/${year}" \
  "https://solviturambulando.es/api/yearly-demographics.json?year=${year}&v=5" \
  -o "${year}_raw.gz"
gunzip -c "${year}_raw.gz" > "${year}.json"
```

To fetch all years 2003-current:

```bash
mkdir -p /tmp/solvitur && cd /tmp/solvitur
for year in $(seq 2003 2025); do
  curl -sL --compressed \
    -H "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" \
    -H "Referer: https://solviturambulando.es/statistics/${year}" \
    "https://solviturambulando.es/api/yearly-demographics.json?year=${year}&v=5" \
    -o "${year}_raw.gz"
  gunzip -c "${year}_raw.gz" > "${year}.json"
done
rm -f *_raw.gz
```

### Response structure

Each yearly file is a JSON object with this shape:

```json
{
  "year": "2024",
  "caminos": ["Francés", "Portugués", "Portugués Costa", "Inglés", "Primitivo",
              "Norte", "Via de la Plata", "De Invierno", "Muxia-Finisterre",
              "Otros caminos", ...],
  "datasets": {
    "age": {
      "groups": ["< 18", "18 - 45", "46 - 65", "> 65"],
      "series": [
        { "name": "< 18", "data": [24986, 6383, 2981, 1688, ...] },
        { "name": "18 - 45", "data": [95637, 38431, 30627, ...] },
        ...
      ]
    },
    "gender": {
      "groups": ["Man", "Woman", "N/A"],
      "series": [
        { "name": "Man", "data": [108905, 41623, ...] },
        { "name": "Woman", "data": [127217, 53799, ...] },
        ...
      ]
    },
    "motivo": {
      "groups": ["Religious", "Religious & Other", "Non-religious", "N/A"],
      "series": [...]
    },
    "country": {
      "groups": ["España", "Estados Unidos", "Italia", "Alemania", "Portugal", ...],
      "series": [...]
    }
  }
}
```

**Key insight:** Each `datasets.{key}.series[i].data` is an array indexed by `caminos[]`. So:
- `datasets.age.series[1].data[1]` = number of pilgrims aged 18-45 walking the Portugués Central route

⚠ **CRITICAL: The order of routes in `caminos[]` varies by year.** Francés is always at index 0 and Portugués (Central) is always at index 1, but every other route can shift positions. For example, "Portugués Costa" was at index 6 in 2003-2004, index 8 in 2005-2007, index 7 in 2010, index 5 in 2020, and index 2 in 2024-2025. **Always use `caminos.index('route name')` to find the right index — never hardcode a position.**

To compute the **total count for a specific route**, look up the index by name and sum across all age series:

```python
import json
data = json.load(open('2024.json'))
route_idx = data['caminos'].index('Portugués')  # Central — always at index 1
total = sum(s['data'][route_idx] for s in data['datasets']['age']['series'])
# → 95495

# For Coastal, MUST look up by name (index varies by year):
coastal_idx = data['caminos'].index('Portugués Costa')  # In 2024 this is 2, in 2003 it was 6
coastal_total = sum(s['data'][coastal_idx] for s in data['datasets']['age']['series'])
# → 74755
```

### Refreshing the stats files

When a new year's data becomes available on Solvitur (typically 1-2 months after year-end):

1. Fetch the JSON for the new year using the command above
2. Compute totals and demographics for the routes you care about
3. Update the `annualPilgrims.trend` array in each route's `stats.json` with a new entry
4. Update `latest`, `lastUpdated`, and `dataYear`
5. Update `demographics` (use the most recent complete year — currently 2024 because 2025 data may still be incomplete during early Q1)
6. Commit with a message like `data: refresh camino stats with 2026 figures from Solvitur`

### Verified URL patterns

| Source | URL pattern | Year coverage | Format |
|---|---|---|---|
| **Solvitur Ambulando JSON API** (primary) | `https://solviturambulando.es/api/yearly-demographics.json?year={YEAR}&v=5` | 2003-present | JSON (gzipped) |
| Solvitur Ambulando per-year HTML | `https://solviturambulando.es/statistics/{YEAR}` | 2003-present | HTML with charts |
| Oficina del Peregrino — annual PDFs (2004-2019) | `https://oficinadelperegrino.com/wp-content/uploads/2016/02/peregrinaciones{YEAR}.pdf` | 2004-2019 | PDF (Spanish) |
| Oficina del Peregrino — annual PDFs (2020-2021) | `https://catedral.df-server.info/est/peregrinaciones{YEAR}.pdf` | 2020-2021 | PDF (Spanish) |
| Oficina del Peregrino landing page | `https://oficinadelperegrino.com/en/statistics/` | — | HTML iframe → catedral.df-server.info |
| Cathedral of Santiago stats dashboard | `https://catedral.df-server.info/est/index.html` | 2004-2021 | HTML with year-selector PDF download |

**Important:** As of April 2026, the Oficina del Peregrino has not published PDF reports for 2022, 2023, 2024, or 2025. Their year-selector dropdown ends at 2021. For those years (and going forward) Solvitur Ambulando is the only machine-readable source.

### Data quality cross-check

When this dataset was first populated (April 2026), the Solvitur API and the Oficina PDFs were cross-checked for 2004-2021 (18 overlapping years). The two sources agree to within 0.1-2% on per-route counts each year. The small discrepancies are likely due to:
- Solvitur's Central/Coastal back-attribution for pre-2016 years
- Minor reclassifications (e.g., pilgrims who used multiple routes)
- Rounding in PDF text extraction

For the canonical data in this repo, we use Solvitur as the primary source. The Oficina PDFs remain a useful audit reference; download them for the historical record.

### Falling back to PDFs (for historical audit)

To download all 18 historical Oficina PDFs (2004-2021):

```bash
mkdir -p /tmp/oficina-pdfs && cd /tmp/oficina-pdfs

# 2004-2019 use the WordPress upload path
for year in $(seq 2004 2019); do
  curl -sLO "https://oficinadelperegrino.com/wp-content/uploads/2016/02/peregrinaciones${year}.pdf"
done

# 2020-2021 are only on the catedral subdomain
for year in 2020 2021; do
  curl -sLO "https://catedral.df-server.info/est/peregrinaciones${year}.pdf"
done
```

To extract text from the PDFs (requires `poppler` for `pdftotext`):

```bash
brew install poppler  # macOS
sudo apt install poppler-utils  # Debian/Ubuntu

for pdf in peregrinaciones*.pdf; do
  year=$(basename "$pdf" .pdf | sed 's/peregrinaciones//')
  pdftotext -layout "$pdf" "${year}.txt"
done
```

The PDFs are Spanish-only. Each contains the same sections in the same order:
1. **Cover page** — "Informe estadístico Año NNNN"
2. **Total pilgrims** — opening sentence "Durante todo el Año NNNN... un total absoluto de NNN.NNN peregrinos"
3. **Sexos** — gender split
4. **Medios** — mode of travel (Pie/Bicicleta/Caballo/Vela/Silla de ruedas)
5. **Motivos** — motivation (Religioso/Religioso y otros/No religioso)
6. **Edades** — age groups (<30, 30-60, >60)
7. **Países** — top nationalities
8. **Autonomías** — Spanish autonomous communities
9. **Caminos** — per-route table (the data Solvitur exposes via API)
10. **Procedencias** — starting points

Note: pre-2016 PDFs do NOT track Portugués Coastal separately. The "Camino Portugués" line in those years includes Central + Coastal combined. Solvitur back-attributes them — its 2004 Coastal figure of 810 is from internal classification, not from the original PDF.

---

## Kumano Kodo

**Authoritative source:** Tanabe City Kumano Tourism Bureau (田辺市熊野ツーリズムビューロー), which collects dual-pilgrim certifications and publishes them.

The Kumano Kodo and the Camino de Santiago have a unique dual-pilgrim agreement (since 2015): walking ≥7 routes between both pilgrimages earns a "Dual Pilgrim" certification at either trail. The Tanabe Bureau tracks numbers of Dual Pilgrim certifications.

For total Kumano Kodo pilgrims (not just dual), Wakayama Prefecture and the local tourism bureaus publish visitor counts but not standardized per-route totals.

**URLs:**
- https://www.tb-kumano.jp/en/dual-pilgrim/ (English)
- https://www.tb-kumano.jp/ (Japanese, more current)

There is no equivalent of Solvitur Ambulando's machine-readable dataset for Kumano. Pilgrim statistics for Kumano in `routes/kumano-kodo-nakahechi/stats.json` should cite the Tanabe Bureau and be marked as approximate where exact figures aren't published.

---

## Shikoku 88 Temple Pilgrimage

**Authoritative source:** Shikoku Henro Tourism Promotion Association (四国遍路情報) and individual temple registers.

There is no central agency that publishes annual pilgrim statistics for Shikoku 88. Each temple maintains its own pilgrim register (nōkyōchō stamps), but these are not aggregated centrally. Estimates are derived from:

- Bus pilgrimage operators (~50-70% of pilgrims travel by bus)
- Walking pilgrim surveys
- Shukubo (temple lodging) registers
- Tourism Ministry of Japan (国土交通省) regional visitor data

**Useful URLs:**
- https://shikoku.gr.jp/pilgrimage/ (Shikoku Tourism Authority)
- https://www.henro88map.com/ (English-language Henro guide)
- https://shikoku88.net/en/

**The 21-year walking-completion series:** what the bureaus publish is measured over the whole circuit, not per province, and the Shikoku 88 is four sections with no directory of its own to hold a file. So the series lives in the `pilgrimage.stats` block of each dōjō's `routes/shikoku-88-{awa,tosa,iyo,sanuki}/metadata.json` — repeated identically in all four, the way `name`, `kind` and `circular` already are, with `npm run validate` refusing sections that disagree. Its `dataNote` is what says the figures are the circuit's and not the dōjō's, which is why the schema requires it.

`npm run build-index` lifts a summary of that block to `pilgrimages[]` in `index.json` — `lastUpdated`, `dataYear`, `dataNote` and `annualPilgrims.latest`, and nothing more. The registry is the catalog every consumer downloads before anything else, and `pilgrimages[]` is there so one can see what a pilgrimage is without fetching its sections; twenty-one years of per-year counts is not that, and no route's own `stats.json` is copied into the registry either. Fetch the series from any section that carries it.

The series itself is the Omotenashi Network's Henro Ambassador certificates (2005–2025, fiscal year 1 July – 30 June), counting only self-powered pilgrims who pass through the Maeyama salon — walking and cycling counted separately, each with the year's foreign share. Refresh it from <https://www.omotenashi88.net/list_henrotaishi.html>, in all four files at once.

`routes/shikoku-88-*/stats.json` stays available for a figure that really is one dōjō's, and none exists today. A per-section file is the wrong home for a circuit-wide count, and so is a per-section sparkline: `build-assets` keys `docs/assets/sparklines/{id}.svg` on the id of the thing the figure describes, so drawing this series four times would tell a reader of the Awa page that 1,622 people completed Awa.

---

## St. Olav Ways

**Authoritative source for pilgrim counts:** Nasjonalt pilegrimssenter, the national pilgrim office at Nidarosdomen, <https://www.pilegrimsleden.no/>. Its annual statistics report — for 2024, <https://www.pilegrimsleden.no/assets/images/Statistikk-2024-Pilegrimsleden.-St.Olavsvegene-til-Trondheim.pdf> — counts long-distance walkers (more than two days) registered on arrival at Nidaros Pilegrimsgård in Trondheim, by the route they walked, and long-distance walkers setting out from the regional pilgrim centre in Oslo.

**Used with permission.** The site states no licence for its content, so reuse was asked for, and in October 2026 the office granted it by email under ODbL 1.0 with attribution. Its facts are used in this dataset's own words, with no text reproduced, and every field that rests on it is listed in the `provenance` entry for it in `routes/st-olav-ways-gudbrandsdalsleden/metadata.json`:

- `routes/st-olav-ways-gudbrandsdalsleden/stats.json` — the Gudbrandsdalsleden's long-distance walkers on arrival, 2018–2024, and the Oslo starters, 2012–2024.
- `pilgrimage.stats` in the section's `metadata.json` — long-distance walkers on arrival by all the St. Olav Ways, 2018–2024. Like Shikoku's circuit figures, these are the whole pilgrimage's, not one section's, and every section of `st-olav-ways` will repeat the block.
- `routes/st-olav-ways-gudbrandsdalsleden/lodging.geojson` — the pilgrim lodging OpenStreetMap lacks, each with the page it came from in `lodging.curated.json`.
- The credential system, season, practices, etiquette, historical significance, the Dovrefjell stage warnings, and the cross-checks of distance and days.

**Refreshing the figures:** each year's report replaces the last; take the "Langvandrere til Nidaros pilegrimsgård" table by route, and the Oslo starters table, and update both files together. The office's own news pages sometimes give a newer total before the report — the 2025 figure of 1,793 pilgrims received — but without saying whether short walkers are included, so it is recorded in `dataNote` rather than in the series.

**Sourced elsewhere:** OpenStreetMap (ODbL) for the walked line, stage anchors, waypoints, terrain (surface tags), railway stations and airports; Wikidata (CC0) for St Olav, Olsok and the facts about Norway; EU-DEM v1.1 (Copernicus, full, free and open with attribution) for elevation, because SRTM has no data north of 60° N. Day divisions, distances and hours are derived from those, by rules written out in the section's own `metadata.json`. The stage text is editorial writing grounded in the OpenStreetMap features on each stage; `docs/review/st-olav-ways-gudbrandsdalsleden.md` records what each stage was written from, and its review.

---

## Places to stay

`routes/*/lodging.geojson` is built by `npm run build-lodging <route-id>` from two layers:

- **OpenStreetMap (ODbL)** — every hostel, guesthouse, hotel, motel, campsite and staffed hut within 1 km of the walked line. Places marked closed, abandoned or disused are left out, and no email address is published. Mappers often mix up the kinds, so a name that says what a place is wins over its tag: a Spanish hostal is a small hotel, and an albergue has bunks.
- **`lodging.curated.json`** — what was checked by hand: places OpenStreetMap lacks, duplicates and closed places to hide, corrected facts, notices, long stretches confirmed to have no bed, and websites that no longer work. Each fact carries the page it came from and the date it was read.

Prices are ranges in `logistics.accommodationPrices`, taken from hosts' own published tariffs or an official one, each with its currency, date and sources. A price far outside the rest is named in the note, not used to stretch the range.

Facts come from the host, the council, the regional government, an official tourism body or a pilgrim association. Where none of them publishes it, a closure or a phone number is taken only when two independent guides agree, and a closure only one source reports becomes a notice. alberguescaminosantiago.com and the Federación's pages often share one record, so together they count as one. Do not copy from directories whose terms reserve their listings, such as Gronze or a booking site. Galicia's own lodging register is CC BY-SA 4.0, which does not mix with ODbL: read it to check whether a stretch is empty or a place still exists, but take no value from it, and cite the page the value did come from.

Credit is due under CC BY 4.0 to the Federación Española de Asociaciones de Amigos del Camino de Santiago, to Turismo Asturias (Principado de Asturias), to Open Data Euskadi (Basque Government) and to the Junta de Castilla y León for its Registro de Turismo, and each has a `provenance` entry on the routes that use it.

`build-lodging` also carries what was checked into `waypoints.geojson`, where the app's stage packages get their beds: beds the list leaves out leave it too, and the rest take the listed name, kind and hours. A place shut with no reopening in sight carries `closed: true` beside its `notice`, and the packages do not draw it; take the flag off when it reopens. A bed that leaves is not added back by itself, so the script names each one it removes. Run `build-ways` after it.

**Refreshing:** run `check-lodging-links`, then `build-lodging`, for each route. That check finds websites that no longer answer, not the ones someone else has taken over: read a site before trusting it, because lapsed addresses turn into gambling pages. Notices carry dates, so read every one again at the start of each season.

---

## Water, food and help

`routes/*/services.geojson` is built by `npm run build-services <route-id>` from OpenStreetMap. Nobody has checked it on foot, and whoever shows it should say so. `services.curated.json` beside it adds what the map lacks and an official page names, with that page: today only the drinks machines on the Nakahechi that the Tanabe City Kumano Tourism Bureau tells walkers to count on. On the coastal Portugués the drawn line stops at the Caminha ferry, so for the last 3 km into A Guarda `kmFromStart` and `offRouteMeters` are measured from a straight line to the town and are approximate, for beds as well.

- **Water and food** count within 300 m of the walked line. **Shops, pharmacies, health centers and cash** count within 1 km, with `offRouteMeters` saying how far. Where a day ends in a town the mapped path passes at a distance, like Cadavedo, what stands within 600 m of the town counts too, measured from the town.
- **Water** has to be mapped as drinking water. Anything marked undrinkable, untreated, private, for customers or out of order is left out, by a tag or by a mapper's own note, and `build-services` takes it out of `waypoints.geojson` as well, because the app reads those aloud as water ahead.
- **Health centers** are places named as public ones (centro de salud, consultorio, osasun zentroa, centro de saúde, legevakt, 診療所). OpenStreetMap's clinics are mostly private specialists.
- **Bars** count as food in Spain, Portugal and France, where they open for breakfast, and not in Japan or Norway.
- **Cash** is a machine, or a bank not said to lack one. In Japan it is a post office or a 7-Eleven (`hasCash`), the two whose machines are sure to take a foreign card. Couriers' depots are mapped as post offices too, and a 簡易郵便局 is most often a counter with no machine, so both are left out.

The app's marks for food and shops come from `waypoints.geojson`, and `enrich-waypoints` asks OpenStreetMap for points only. On a route joined from a variant, `build-ways` adds what the variant's `services.geojson` has besides, because the bars in Valcarlos are mapped as buildings.

A missing tap is the safe mistake here, since a walker then carries more. A tap that is not there is the dangerous one, so when a tag is in doubt, leave the water out.

**Refreshing:** run `build-services`, then `build-ways`, for each route.

---

## When you add a new route

When you add a new pilgrimage route to this repository:

1. **Identify the canonical statistical source** for that route. For most pilgrimages this will be a national tourism bureau, religious organization, or pilgrim certification office.
2. **Document the source in this file** under a new section, with URLs and the data refresh procedure.
3. **In `stats.json`**, cite the source in the `sources` array with the URL, access date, and notes.
4. **Mark approximate figures clearly** with a `note` field on the trend entry.
5. **Prefer machine-readable JSON APIs** over PDF scraping when available.

This guide is the canonical reference for where stats come from — keeping it up to date is part of the contributor responsibility.
