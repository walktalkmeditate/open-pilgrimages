import { createHash } from "crypto";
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
 * So is =wilderness_hut: an open emergency shelter with no host or beds, which
 * nobody should be sent to as the next place to sleep.
 */
const SUBTYPES: Record<string, string> = {
  hostel: "hostel",
  guest_house: "guesthouse",
  hotel: "hotel",
  motel: "motel",
  camp_site: "campsite",
  alpine_hut: "hut",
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
  hours?: string;
  seasonalAvailability?: { openMonths: number[] };
  contact?: { phone?: string; url?: string };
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

export function sectionBoxes(line: Position[], sections: number, marginMeters: number): Box[] {
  const size = Math.ceil((line.length - 1) / sections);
  const boxes: Box[] = [];
  for (let from = 0; from < line.length - 1; from += size) {
    const part = line.slice(from, from + size + 1);
    const lons = part.map(([lon]) => lon);
    const lats = part.map(([, lat]) => lat);
    const south = Math.min(...lats);
    const north = Math.max(...lats);
    const latMargin = marginMeters / 110_000;
    const lonMargin = latMargin / Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);
    boxes.push([Math.min(...lons) - lonMargin, south - latMargin, Math.max(...lons) + lonMargin, north + latMargin]);
  }
  return boxes;
}

const overpassBox = ([west, south, east, north]: Box) =>
  `(${[south, west, north, east].map((value) => value.toFixed(5)).join(",")})`;

export function buildLodgingQuery(box: Box): string {
  return `[out:json][timeout:60];\nnwr["tourism"~"^(${Object.keys(SUBTYPES).join("|")})$"]${overpassBox(box)};\nout center tags;`;
}

/** queryOverpass serves a cached answer by its key alone, so the key has to change with the question. */
export function cacheKey(name: string, query: string): string {
  return `${name}-${createHash("sha256").update(query).digest("hex").slice(0, 12)}`;
}

type Ask = (query: string, cacheKey: string) => Promise<unknown>;

export async function fetchLodging(
  line: Position[],
  routeId: string,
  sections: number = SECTIONS,
  ask: Ask = queryOverpass,
): Promise<OsmElement[]> {
  const found = new Map<string, OsmElement>();
  const boxes = sectionBoxes(line, sections, MAX_OFF_ROUTE_METERS);
  for (const [i, box] of boxes.entries()) {
    const query = buildLodgingQuery(box);
    const data = await ask(query, cacheKey(`lodging-${routeId}-${i + 1}of${boxes.length}`, query));
    for (const element of (data as { elements: OsmElement[] }).elements) {
      found.set(`${element.type}/${element.id}`, element);
    }
  }
  return [...found.values()];
}

/** A place can stand a kilometre off the line and still belong to a town whose center is far beyond it. */
export async function fetchSettlements(line: Position[], routeId: string, ask: Ask = queryOverpass): Promise<Settlement[]> {
  const kinds = Object.keys(SETTLEMENT_REACH_METERS).join("|");
  const margin = MAX_OFF_ROUTE_METERS + Math.max(...Object.values(SETTLEMENT_REACH_METERS));
  const clauses = sectionBoxes(line, SECTIONS, margin).map((box) => `  node["place"~"^(${kinds})$"]${overpassBox(box)};`);
  const query = `[out:json][timeout:60];\n(\n${clauses.join("\n")}\n);\nout body;`;
  const data = await ask(query, cacheKey(`settlements-${routeId}`, query));
  return (data as { elements: OsmElement[] }).elements.flatMap((element) => {
    const name = resolveName(element.tags);
    const coordinates = positionOf(element);
    return name && coordinates ? [{ name, kind: element.tags.place, coordinates }] : [];
  });
}

function positionOf(element: OsmElement): Position | undefined {
  const at = element.center ?? element;
  return at.lat === undefined || at.lon === undefined ? undefined : [at.lon, at.lat];
}

function wholeNumber(value: string | undefined): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

function phoneOf(tags: Record<string, string>): string | undefined {
  const listed = [tags["contact:phone"], tags.phone, tags["contact:mobile"], tags.mobile].filter(Boolean).join(";");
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
    const said = `${tags.name} ${tags.operator ?? ""}`;
    if (/xunta/i.test(said)) return "public";
    if (/municipal|ayuntamiento|junta vecinal/i.test(said)) return "municipal";
    if (/parr?oqui/i.test(said)) return "parish";
  }
  const operator = tags["operator:type"];
  if (operator === "private" || operator === "religious") return operator;
  return operator === "government" || operator === "public" ? "public" : undefined;
}

function isShut(tags: Record<string, string>): boolean {
  return tags.abandoned === "yes" || tags.disused === "yes" || "disused:tourism" in tags
    || /^\s*(closed|off)\b/i.test(tags.opening_hours ?? "");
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
  if (!subtype || !name || !coordinates || isShut(tags)) return null;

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

/** What the name itself promises: a bunk among others, or a room of your own. */
function nightOf(name: string): "bunk" | "room" | undefined {
  if (/albergue|refugio|g[iî]te|hostel\b/i.test(name)) return "bunk";
  return /hostal|hotel|pensi[oó]n/i.test(name) ? "room" : undefined;
}

function isSamePlace(a: Lodging, b: Lodging): boolean {
  const nights = new Set([nightOf(a.properties.name), nightOf(b.properties.name)]);
  return a.properties.subtype === b.properties.subtype
    && !(nights.has("bunk") && nights.has("room"))
    && nameKey(a.properties.name) === nameKey(b.properties.name)
    && haversineMeters(a.geometry.coordinates, b.geometry.coordinates) <= SAME_PLACE_METERS;
}

/** `hours` and the months read from them describe one timetable, so they are only ever taken together. */
function fillGaps(kept: Lodging, other: Lodging): Lodging {
  const { hours, seasonalAvailability, ...facts } = other.properties;
  const timetable = kept.properties.hours ? {} : { ...(hours && { hours }), ...(seasonalAvailability && { seasonalAvailability }) };
  const contact = { ...other.properties.contact, ...kept.properties.contact };
  return {
    ...kept,
    properties: {
      ...facts,
      ...timetable,
      ...kept.properties,
      ...(Object.keys(contact).length > 0 && { contact }),
    },
  };
}

/**
 * Distance alone never merges two places: albergues stand next door to each
 * other all along a village street. The kind of night has to match as well,
 * because a hotel and an albergue under one name are two different nights.
 */
export function mergeDuplicates(lodgings: Lodging[], checkedIds: ReadonlySet<string> = new Set()): Lodging[] {
  const weight = (lodging: Lodging) =>
    checkedIds.has(lodging.id) ? Infinity : Object.keys(lodging.properties).length;
  const kept: Lodging[] = [];
  for (const lodging of lodgings) {
    const twin = kept.findIndex((other) => isSamePlace(other, lodging));
    if (twin === -1) kept.push(lodging);
    else {
      kept[twin] = weight(lodging) > weight(kept[twin])
        ? fillGaps(lodging, kept[twin])
        : fillGaps(kept[twin], lodging);
    }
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
        const { contact, ...facts } = lodging.properties;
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

/** Hidden places leave and checked facts arrive before any merge, so a merge can undo neither. */
export function listLodging(
  elements: OsmElement[],
  settlements: Settlement[],
  line: Position[],
  stages: ReadonlyArray<AnchoredStage & { index: number }>,
  curated: CuratedLodging,
  routeId: string,
): { places: Lodging[]; unmatched: string[] } {
  const found = elements.map((element) => toLodging(element, routeId)).filter((lodging) => lodging !== null);
  const { places, unmatched } = applyCurated(found, curated);
  const added = addedLodging(curated, routeId);
  const checkedIds = new Set([
    ...added.map(({ id }) => id),
    ...places.filter(({ properties }) => curated.places?.[properties.osmId ?? ""]?.set).map(({ id }) => id),
  ]);
  const listed = mergeDuplicates(placeLodging([...added, ...places], line, stages, settlements), checkedIds);
  listed.sort((a, b) => a.properties.kmFromStart! - b.properties.kmFromStart! || byCodepoint(a.id, b.id));
  return { places: listed, unmatched };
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

  const settlements = await fetchSettlements(line, routeId);
  const elements = await fetchLodging(line, routeId);
  const { places, unmatched } = listLodging(elements, settlements, line, stages, curated, routeId);

  writeFileSync(
    join(routeDir, "lodging.geojson"),
    JSON.stringify({ type: "FeatureCollection", features: places }, null, 2) + "\n",
  );
  console.log(`${routeId}: ${places.length} places to stay, from ${elements.length} OSM elements`);
  for (const osmId of unmatched) console.warn(`  ⚠ ${osmId} is hand-checked but OSM no longer lists it as open`);
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
