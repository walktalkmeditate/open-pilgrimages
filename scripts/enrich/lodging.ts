import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { byCodepoint, resolveInvokedPath } from "../cli.js";
import {
  boundariesForStages, cumulativeMeters, haversineMeters, projectOnLine, walkedLine, type AnchoredStage,
} from "../ways/geo.js";
import type { Position } from "../ways/types.js";
import { extractNameLocalized, queryOverpass, resolveName } from "./osm.js";

const ROOT = join(import.meta.dirname, "../..");
const SECTIONS = 24;
const MAX_OFF_ROUTE_METERS = 1000;
const SAME_PLACE_METERS = 150;

/**
 * tourism=apartment and =chalet are absent on purpose: many of them want a
 * stay of several nights, which is no use to someone walking on in the morning.
 */
const SUBTYPES: Record<string, string> = {
  hostel: "hostel",
  guest_house: "guesthouse",
  hotel: "hotel",
  motel: "motel",
  camp_site: "campsite",
  alpine_hut: "hut",
  wilderness_hut: "hut",
};

/** How far a settlement's name reaches, so a city's hotel is not filed under the hamlet beside it. */
const SETTLEMENT_REACH_METERS: Record<string, number> = { city: 4000, town: 2500, village: 1500, hamlet: 1000 };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type Box = [west: number, south: number, east: number, north: number];

export interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags: Record<string, string>;
}

export interface LodgingProperties {
  routeId: string;
  name: string;
  type: "accommodation";
  subtype: string;
  source: "osm" | "curated";
  osmId?: string;
  stageIndex?: number;
  kmFromStart?: number;
  offRouteMeters?: number;
  locality?: string;
  capacity?: number;
  checkedOn?: string;
  [key: string]: unknown;
}

export interface Lodging {
  type: "Feature";
  id: string;
  geometry: { type: "Point"; coordinates: Position };
  properties: LodgingProperties;
}

export interface Settlement {
  name: string;
  kind: string;
  coordinates: Position;
}

/** What people have checked by hand, kept apart from OSM so that a refresh never erases it. */
export interface CuratedLodging {
  places?: Record<string, { hide?: boolean; note?: string; set?: Record<string, unknown>; sources?: string[] }>;
  added?: Array<{
    id: string;
    name: string;
    subtype: string;
    coordinates: Position;
    facts: Record<string, unknown>;
    sources: string[];
  }>;
  /** Exact addresses, so a listing gets its link back as soon as OSM carries a new one. */
  deadWebsites?: string[];
}

export function sectionBoxes(line: Position[], sections: number): Box[] {
  const size = Math.ceil((line.length - 1) / sections);
  const boxes: Box[] = [];
  for (let from = 0; from < line.length - 1; from += size) {
    const part = line.slice(from, from + size + 1);
    const lons = part.map(([lon]) => lon);
    const lats = part.map(([, lat]) => lat);
    const south = Math.min(...lats);
    const north = Math.max(...lats);
    const latMargin = MAX_OFF_ROUTE_METERS / 110_000;
    const lonMargin = latMargin / Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);
    boxes.push([Math.min(...lons) - lonMargin, south - latMargin, Math.max(...lons) + lonMargin, north + latMargin]);
  }
  return boxes;
}

export function buildLodgingQuery(boxes: Box[]): string {
  const lodging = Object.keys(SUBTYPES).join("|");
  const settlements = Object.keys(SETTLEMENT_REACH_METERS).join("|");
  const clauses = boxes.map(([west, south, east, north]) => {
    const box = `(${[south, west, north, east].map((value) => value.toFixed(5)).join(",")})`;
    return `  nwr["tourism"~"^(${lodging})$"]${box};\n  node["place"~"^(${settlements})$"]${box};`;
  });
  return `[out:json][timeout:60];\n(\n${clauses.join("\n")}\n);\nout center tags;`;
}

export async function fetchLodging(
  line: Position[],
  routeId: string,
  sections: number = SECTIONS,
  query: (query: string, cacheKey: string) => Promise<unknown> = queryOverpass,
): Promise<OsmElement[]> {
  const found = new Map<string, OsmElement>();
  const boxes = sectionBoxes(line, sections);
  for (const [i, box] of boxes.entries()) {
    const data = await query(buildLodgingQuery([box]), `lodging-${routeId}-${i + 1}of${boxes.length}`);
    for (const element of (data as { elements: OsmElement[] }).elements) {
      found.set(`${element.type}/${element.id}`, element);
    }
  }
  return [...found.values()];
}

function positionOf(element: OsmElement): Position | undefined {
  const at = element.center ?? element;
  return at.lat === undefined || at.lon === undefined ? undefined : [at.lon, at.lat];
}

function wholeNumber(value: string | undefined): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

function phoneOf(tags: Record<string, string>): string | undefined {
  const listed = [tags["contact:phone"], tags.phone, tags["contact:mobile"]].filter(Boolean).join(";");
  return listed.split(/[;,]/).map((phone) => phone.replace(/[\s().-]/g, "")).find((phone) => /^\+\d{8,15}$/.test(phone));
}

function websiteOf(tags: Record<string, string>): string | undefined {
  const url = tags["contact:website"] ?? tags.website;
  return url && /^https?:\/\//.test(url) && URL.canParse(url) ? url : undefined;
}

/** A month counts when the place is open on any day of it; `hours` keeps the exact dates. */
export function openMonths(hours: string): number[] | undefined {
  const month = `(${MONTHS.join("|")})\\s*\\d{0,2}`;
  const season = hours.match(new RegExp(`^${month}\\s*-\\s*${month}(?![\\d,])(.*)$`));
  if (!season || /\boff\b|closed/.test(season[3]) || MONTHS.some((name) => season[3].includes(name))) return undefined;
  const first = MONTHS.indexOf(season[1]) + 1;
  const last = MONTHS.indexOf(season[2]) + 1;
  return MONTHS.map((_, i) => i + 1).filter((m) => first <= last ? m >= first && m <= last : m >= first || m <= last);
}

export function hostOf(tags: Record<string, string>): string | undefined {
  if (tags.tourism === "hostel") {
    if (/municipal/i.test(tags.name)) return "municipal";
    if (/parroquial/i.test(tags.name)) return "parish";
    if (/xunta/i.test(tags.name)) return "public";
  }
  const operator = tags["operator:type"];
  if (operator === "private" || operator === "religious") return operator;
  return operator === "government" || operator === "public" ? "public" : undefined;
}

function amenitiesOf(tags: Record<string, string>): string[] {
  const offered = (value: string | undefined) => value !== undefined && value !== "no";
  return [
    offered(tags.internet_access) && "wifi",
    offered(tags.kitchen) && "kitchen",
    offered(tags.washing_machine) && "laundry",
    offered(tags.breakfast) && "breakfast",
    offered(tags.dinner) && "dinner",
    tags.wheelchair === "yes" && "wheelchair",
  ].filter((amenity) => amenity !== false);
}

export function toLodging(element: OsmElement, routeId: string): Lodging | null {
  const tags = element.tags ?? {};
  const subtype = SUBTYPES[tags.tourism];
  const name = resolveName(tags)?.split(";")[0].trim();
  const coordinates = positionOf(element);
  if (!subtype || !name || !coordinates) return null;

  const phone = phoneOf(tags);
  const url = websiteOf(tags);
  const months = tags.opening_hours && openMonths(tags.opening_hours);
  const amenities = amenitiesOf(tags);
  const facts = {
    nameLocalized: extractNameLocalized(tags),
    host: hostOf(tags),
    capacity: wholeNumber(tags.beds) ?? wholeNumber(tags.capacity),
    rooms: wholeNumber(tags.rooms),
    contact: phone || url ? { ...(phone && { phone }), ...(url && { url }) } : undefined,
    hours: tags.opening_hours,
    seasonalAvailability: months ? { openMonths: months } : undefined,
    amenities: amenities.length > 0 ? amenities : undefined,
    reservable: tags.reservation ? tags.reservation !== "no" : undefined,
    checkedOn: /^\d{4}-\d{2}-\d{2}$/.test(tags.check_date ?? "") ? tags.check_date : undefined,
  };

  return {
    type: "Feature",
    id: `lodging-${element.type}${element.id}`,
    geometry: { type: "Point", coordinates },
    properties: {
      routeId,
      name,
      type: "accommodation",
      subtype,
      source: "osm",
      osmId: `${element.type}/${element.id}`,
      ...Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)),
    },
  };
}

function localityOf(at: Position, settlements: Settlement[]): string | undefined {
  let best: { name: string; share: number } | undefined;
  for (const { name, kind, coordinates } of settlements) {
    const share = haversineMeters(at, coordinates) / SETTLEMENT_REACH_METERS[kind];
    if (share <= 1 && share < (best?.share ?? Infinity)) best = { name, share };
  }
  return best?.name;
}

/**
 * Stages declare rounded distances that differ slightly from the line's own
 * length, so a place is measured as a share of its stage. Kilometres printed
 * beside a stage then add up to the figure that stage already shows.
 */
export function placeLodging(
  lodgings: Lodging[],
  line: Position[],
  stages: ReadonlyArray<AnchoredStage & { index: number }>,
  settlements: Settlement[],
): Lodging[] {
  const cumulative = cumulativeMeters(line);
  const total = cumulative[cumulative.length - 1];
  const edges = boundariesForStages(line, cumulative, stages).map(({ index }) => cumulative[index]);

  return lodgings.flatMap((lodging) => {
    const at = lodging.geometry.coordinates;
    const { frac, offLineMeters } = projectOnLine(line, cumulative, at);
    if (offLineMeters > MAX_OFF_ROUTE_METERS) return [];

    const along = frac * total;
    const next = edges.findIndex((edge, i) => i > 0 && along < edge);
    const i = next === -1 ? stages.length - 1 : next - 1;
    const share = Math.max(0, Math.min(1, (along - edges[i]) / (edges[i + 1] - edges[i])));
    const before = stages.slice(0, i).reduce((sum, stage) => sum + stage.distanceKm, 0);
    const locality = localityOf(at, settlements);

    return [{
      ...lodging,
      properties: {
        ...lodging.properties,
        stageIndex: stages[i].index,
        kmFromStart: Math.round((before + share * stages[i].distanceKm) * 10) / 10,
        offRouteMeters: Math.round(offLineMeters / 10) * 10,
        ...(locality && { locality }),
      },
    }];
  });
}

const GENERIC_WORDS = new Set([
  "albergue", "albergues", "hostal", "hostel", "hotel", "pension", "casa", "rural", "refugio", "gite", "camping",
  "de", "del", "la", "el", "los", "las", "peregrinos", "peregrino",
]);

/** A name made only of generic words keeps them all, or every "Albergue de Peregrinos" would match on nothing. */
function nameKey(name: string): string {
  const words = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const own = words.filter((word) => !GENERIC_WORDS.has(word));
  return (own.length > 0 ? own : words).join(" ");
}

/**
 * Distance alone never merges two places: albergues stand next door to each
 * other all along a village street. The subtype has to match as well, because
 * a hotel and an albergue under one name are two different nights.
 */
export function mergeDuplicates(lodgings: Lodging[]): Lodging[] {
  const kept: Lodging[] = [];
  for (const lodging of lodgings) {
    const twin = kept.findIndex((other) =>
      other.properties.subtype === lodging.properties.subtype
      && nameKey(other.properties.name) === nameKey(lodging.properties.name)
      && haversineMeters(other.geometry.coordinates, lodging.geometry.coordinates) <= SAME_PLACE_METERS);
    if (twin === -1) kept.push(lodging);
    else if (Object.keys(lodging.properties).length > Object.keys(kept[twin].properties).length) kept[twin] = lodging;
  }
  return kept;
}

export function addedLodging({ added = [] }: CuratedLodging, routeId: string): Lodging[] {
  return added.map(({ id, name, subtype, coordinates, facts }) => ({
    type: "Feature",
    id: `lodging-${id}`,
    geometry: { type: "Point", coordinates },
    properties: { routeId, name, type: "accommodation", subtype, source: "curated", ...facts },
  }));
}

export function applyCurated(
  lodgings: Lodging[],
  { places = {}, deadWebsites = [] }: CuratedLodging,
): { places: Lodging[]; unmatched: string[] } {
  const dead = new Set(deadWebsites);
  const listed = new Set(lodgings.map(({ properties }) => properties.osmId));
  return {
    places: lodgings
      .filter(({ properties }) => !places[properties.osmId ?? ""]?.hide)
      .map((lodging) => {
        const { contact, ...facts } = lodging.properties as LodgingProperties & { contact?: { phone?: string; url?: string } };
        const { url, ...reachable } = contact ?? {};
        const kept = url && !dead.has(url) ? { ...reachable, url } : reachable;
        return {
          ...lodging,
          properties: {
            ...facts,
            ...(Object.keys(kept).length > 0 && { contact: kept }),
            ...places[facts.osmId ?? ""]?.set,
          },
        };
      }),
    unmatched: Object.keys(places).filter((osmId) => !listed.has(osmId)),
  };
}

function settlementsIn(elements: OsmElement[]): Settlement[] {
  return elements.flatMap((element) => {
    const name = resolveName(element.tags ?? {});
    const coordinates = positionOf(element);
    const kind = element.tags?.place;
    return name && coordinates && kind in SETTLEMENT_REACH_METERS ? [{ name, kind, coordinates }] : [];
  });
}

async function main() {
  const routeId = process.argv[2];
  if (!routeId) throw new Error("Usage: npm run build-lodging <route-id>");

  const routeDir = join(ROOT, "routes", routeId);
  const read = (file: string) => JSON.parse(readFileSync(join(routeDir, file), "utf-8"));
  const mainLine = existsSync(join(routeDir, "route.main.geojson")) ? "route.main.geojson" : "route.geojson";
  const line = walkedLine(read(mainLine));
  const { stages } = read("stages.json");
  const curated: CuratedLodging = existsSync(join(routeDir, "lodging.curated.json")) ? read("lodging.curated.json") : {};

  const elements = await fetchLodging(line, routeId);
  const named = elements.map((element) => toLodging(element, routeId)).filter((lodging) => lodging !== null);
  const candidates = [...named, ...addedLodging(curated, routeId)];
  const { places, unmatched } = applyCurated(
    mergeDuplicates(placeLodging(candidates, line, stages, settlementsIn(elements))), curated);
  places.sort((a, b) =>
    a.properties.kmFromStart! - b.properties.kmFromStart! || byCodepoint(a.id, b.id));

  writeFileSync(
    join(routeDir, "lodging.geojson"),
    JSON.stringify({ type: "FeatureCollection", features: places }, null, 2) + "\n",
  );
  console.log(`${routeId}: ${places.length} places to stay, from ${elements.length} OSM elements`);
  for (const osmId of unmatched) console.warn(`  ⚠ ${osmId} is hand-checked but no longer in OSM`);
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
