import { createHash } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { byCodepoint, resolveInvokedPath } from "../cli.js";
import {
  boundariesForStages, cumulativeMeters, haversineMeters, lineLengthMeters, projectOnLine, walkedLine, type AnchoredStage,
} from "../ways/geo.js";
import type { Position } from "../ways/types.js";
import { anchorsFrom, mainLine } from "./build-main-line.js";
import { extractNameLocalized, queryOverpass, resolveName } from "./osm.js";
import { collectionText } from "../data-text.js";

const ROOT = join(import.meta.dirname, "../..");
const SECTION_METERS = 32_000;
export const MAX_OFF_ROUTE_METERS = 1000;
/** Neighbouring points of one path are closer than this; a longer step is where two paths were stitched together. */
const STITCH_METERS = 800;
/** Some stage towns are pinned a kilometre or so from the path through them. Further than this, the path is missing. */
const UNMAPPED_METERS = 2_000;
/** The Minho at Caminha is 4 km across to A Guarda. A wider gap at the end of a walk is missing map, not water. */
const LONGEST_FERRY_METERS = 5_000;
export const SAME_PLACE_METERS = 150;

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

/** Rural Japan maps a hamlet as a quarter of the city that absorbed it. These only name a place no settlement above reaches. */
const QUARTER_REACH_METERS: Record<string, number> = { quarter: 1500, neighbourhood: 1000 };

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
  nextBedCheckedOn?: string;
  /** Shut with no reopening in sight, where a season or a holiday belongs in `notice` alone. */
  closed?: boolean;
  nameLocalized?: Record<string, string>;
  [key: string]: unknown;
}

export interface Lodging {
  type: "Feature";
  id: string;
  geometry: { type: "Point"; coordinates: Position };
  properties: LodgingProperties;
}

/** A point the walk passes, before anyone has worked out where along it. */
export interface RoadsidePlace {
  geometry: { type: "Point"; coordinates: Position };
  properties: { source: "osm" | "curated"; [key: string]: unknown };
}

export interface Settlement {
  name: string;
  kind: string;
  coordinates: Position;
}

/** What people have checked by hand, kept apart from OSM so that a refresh never erases it. */
export interface CuratedLodging {
  places?: Record<string, { hide?: boolean; note?: string; name?: string; set?: Record<string, unknown>; sources?: string[] }>;
  added?: Array<{
    id: string;
    name: string;
    subtype: string;
    coordinates: Position;
    native?: string;
    facts: Record<string, unknown>;
    sources: string[];
  }>;
  /** Town names OSM has only in their own script, spelled so a visitor can read them. */
  localities?: Record<string, string>;
  /** Long stretches someone looked along and found no open bed, each named by the osmId or added id of the last bed before it. */
  stretches?: Array<{ after: string; checkedOn: string; note: string; sources: string[] }>;
  /** Exact addresses, so a listing gets its link back as soon as OSM carries a new one. */
  deadWebsites?: string[];
}

/**
 * A route without a route.main.geojson has only route.geojson, which strings
 * every branch and variant into one line: 411 km for the 263 km Primitivo.
 * Distances along that would put most beds in the wrong place, so the walk is
 * found instead: the shortest way along those paths through each stage's towns.
 */
export function walkBetween(stitched: Position[], anchors: Position[]): { line: Position[]; legs: number[] } {
  const paths: Position[][] = [[stitched[0]]];
  for (let i = 1; i < stitched.length; i++) {
    if (haversineMeters(stitched[i - 1], stitched[i]) > STITCH_METERS) paths.push([stitched[i]]);
    else paths[paths.length - 1].push(stitched[i]);
  }
  const { line, legs, missing, snaps } = mainLine(paths, anchors);
  if (missing.length > 0) throw new Error(missing.join("; "));
  const end = anchors[anchors.length - 1];
  const lastGap = snaps[snaps.length - 1];
  const lost = snaps.findIndex((meters, i) => meters > (i === snaps.length - 1 ? LONGEST_FERRY_METERS : UNMAPPED_METERS));
  if (lost !== -1) throw new Error(`${anchors[lost].join(",")} is ${(snaps[lost] / 1000).toFixed(1)} km from any mapped path`);
  // The coastal Portugués ends across the Minho from its last mapped step, so the crossing is a straight line.
  if (lastGap > UNMAPPED_METERS) {
    legs[legs.length - 1] += haversineMeters(line[line.length - 1], end);
    line.push(end);
  }
  return { line, legs };
}

export function sectionsFor(lineMeters: number): number {
  return Math.max(1, Math.ceil(lineMeters / SECTION_METERS));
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

/** One request for the whole line: a busy Overpass refuses many small ones sooner than a single larger one. */
export function overpassQuery(boxes: Box[], clause: (box: string) => string, out: string): string {
  return `[out:json][timeout:180];\n(\n${boxes.map((box) => `  ${clause(overpassBox(box))};`).join("\n")}\n);\nout ${out};`;
}

export function buildLodgingQuery(boxes: Box[]): string {
  const kinds = Object.keys(SUBTYPES).join("|");
  return overpassQuery(boxes, (box) => `nwr["tourism"~"^(${kinds})$"]${box}`, "center tags");
}

/** queryOverpass serves a cached answer by its key alone, so the key has to change with the question. */
export function cacheKey(name: string, query: string): string {
  return `${name}-${createHash("sha256").update(query).digest("hex").slice(0, 12)}`;
}

type Ask = (query: string, cacheKey: string) => Promise<unknown>;

export async function fetchLodging(line: Position[], routeId: string, ask: Ask = queryOverpass): Promise<OsmElement[]> {
  const query = buildLodgingQuery(sectionBoxes(line, sectionsFor(lineLengthMeters(line)), MAX_OFF_ROUTE_METERS));
  return ((await ask(query, cacheKey(`lodging-${routeId}`, query))) as { elements: OsmElement[] }).elements;
}

/** A place can stand a kilometre off the line and still belong to a town whose center is far beyond it. */
export async function fetchSettlements(
  line: Position[],
  routeId: string,
  ask: Ask = queryOverpass,
  countries: string[] = [],
): Promise<Settlement[]> {
  const quarters = countries.includes("JP") ? Object.keys(QUARTER_REACH_METERS) : [];
  const kinds = [...Object.keys(SETTLEMENT_REACH_METERS), ...quarters].join("|");
  const margin = MAX_OFF_ROUTE_METERS + Math.max(...Object.values(SETTLEMENT_REACH_METERS));
  const boxes = sectionBoxes(line, sectionsFor(lineLengthMeters(line)), margin);
  const query = overpassQuery(boxes, (box) => `node["place"~"^(${kinds})$"]${box}`, "body");
  const data = await ask(query, cacheKey(`settlements-${routeId}`, query));
  return (data as { elements: OsmElement[] }).elements.flatMap((element) => {
    const name = nameOf(element.tags);
    const coordinates = positionOf(element);
    return name && coordinates ? [{ name, kind: element.tags.place, coordinates }] : [];
  });
}

export const nameOf = (tags: Record<string, string>): string | undefined =>
  tags["name:en"] || tags["name:ja-Latn"] || tags["name:ja_rm"] || resolveName(tags);

export function positionOf(element: OsmElement): Position | undefined {
  const at = element.center ?? element;
  return at.lat === undefined || at.lon === undefined ? undefined : [at.lon, at.lat];
}

function wholeNumber(value: string | undefined): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

const NATIONAL_NUMBERS: Record<string, { code: string; pattern: RegExp }> = {
  ES: { code: "+34", pattern: /^[6-9]\d{8}$/ },
  PT: { code: "+351", pattern: /^[239]\d{8}$/ },
  NO: { code: "+47", pattern: /^[2-9]\d{7}$/ },
  JP: { code: "+81", pattern: /^0(?!120|800)(?:[5789]0\d{8}|[1-9]\d{8})$/ },
};

function internationalNumber(phone: string, countries: string[]): string | undefined {
  // Without a country code a number is only readable where the route stays in one country.
  const national = countries.length === 1 ? NATIONAL_NUMBERS[countries[0]] : undefined;
  if (national?.pattern.test(phone)) return national.code + phone.replace(/^0/, "");
  if (!/^\+\d{8,15}$/.test(phone)) return undefined;
  const known = Object.values(NATIONAL_NUMBERS).find(({ code }) => phone.startsWith(code));
  if (!known) return phone;
  const local = (known.code === "+81" ? "0" : "") + phone.slice(known.code.length);
  return known.pattern.test(local) ? phone : undefined;
}

export function phoneOf(tags: Record<string, string>, countries: string[]): string | undefined {
  const listed = [tags["contact:phone"], tags.phone, tags["contact:mobile"], tags.mobile].filter(Boolean).join(";");
  return listed
    .split(/[;,/]/)
    .map((phone) => internationalNumber(phone.replace(/\(0\)|[^\d+]/g, ""), countries))
    .find(Boolean);
}

function websiteOf(tags: Record<string, string>): string | undefined {
  const listed = (tags["contact:website"] ?? tags.website ?? "").split(/;\s*(?=https?:\/\/)/);
  const url = listed.find((value) => /^https?:\/\//.test(value) && URL.canParse(value));
  if (!url) return undefined;
  return /^[\x21-\x7e]+$/.test(url) ? url : new URL(url).href;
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
    if (/municipal|ayuntamiento|junta vecinal|junta de freguesia/i.test(said)) return "municipal";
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

/** Mappers mix these up often: a Spanish hostal is a small hotel, and an albergue has bunks however it is tagged. */
function kindOf(mapped: string, name: string): string {
  const hasBunks = /\b(albergue|hostel)\b|aterpetxe/i.test(name);
  const isHotel = /\bhotel\b/i.test(name);
  const hasRooms = isHotel || /\bhostal\b|\bpensi[oó]n\b|\bpens[aã]o\b|\bresidencial\b/iu.test(name);
  if (hasBunks && !hasRooms && ["hotel", "guesthouse"].includes(mapped)) return "hostel";
  if (hasRooms && !hasBunks && mapped === "hostel") return isHotel ? "hotel" : "guesthouse";
  return mapped;
}

export function toLodging(element: OsmElement, routeId: string, countries: string[] = []): Lodging | null {
  const tags = element.tags ?? {};
  const mapped = SUBTYPES[tags.tourism];
  const name = nameOf(tags)?.split(";")[0].trim();
  const coordinates = positionOf(element);
  if (!mapped || !name || !coordinates || isShut(tags)) return null;
  const subtype = kindOf(mapped, name);

  const phone = phoneOf(tags, countries);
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

  // Some open rest shelters are mapped as staffed huts. One with nobody to call and no beds counted is no place to plan a night.
  if (subtype === "hut" && !facts.contact && !facts.capacity) return null;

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

function nearestWithin(at: Position, settlements: Settlement[], reach: Record<string, number>): Settlement | undefined {
  let best: { settlement: Settlement; share: number } | undefined;
  for (const settlement of settlements) {
    const share = haversineMeters(at, settlement.coordinates) / (reach[settlement.kind] ?? 0);
    if (share <= 1 && share < (best?.share ?? Infinity)) best = { settlement, share };
  }
  return best?.settlement;
}

const settlementOf = (at: Position, settlements: Settlement[]): Settlement | undefined =>
  nearestWithin(at, settlements, SETTLEMENT_REACH_METERS) ?? nearestWithin(at, settlements, QUARTER_REACH_METERS);

export const localityOf = (at: Position, settlements: Settlement[]): string | undefined => settlementOf(at, settlements)?.name;

/** OSM gives a town with two languages both names, as in "Grau / Grado". */
const isNamedIn = (town: string, text: string): boolean =>
  town.split("/").some((name) => ` ${wordsOf(text).join(" ")} `.includes(` ${wordsOf(name).join(" ")} `));

/**
 * Northern Spain maps a street corner as a hamlet, so Padrón's public hostel is nearer to one of those than to Padrón.
 * Only a hamlet gives way: a hostel in Grado can be called "La Quintana" with a hamlet of that name close by.
 * A campsite is named after the town it lies outside of, so the hamlet says better where it is.
 */
function ownTownOf({ geometry: { coordinates }, properties: { name, subtype } }: Lodging, settlements: Settlement[]): string | undefined {
  const nearest = settlementOf(coordinates, settlements);
  if (nearest?.kind !== "hamlet" || subtype === "campsite" || isNamedIn(nearest.name, name)) return nearest?.name;
  const named = settlements.filter((town) => isNamedIn(town.name, name) && !isNamedIn(town.name, nearest.name));
  return (nearestWithin(coordinates, named, SETTLEMENT_REACH_METERS) ?? nearest).name;
}

/**
 * Stages declare rounded distances that differ slightly from the line's own
 * length, so a place is measured as a share of its stage. Kilometres printed
 * beside a stage then add up to the figure that stage already shows.
 */
export function placeAlong<T extends RoadsidePlace>(
  places: T[],
  line: Position[],
  stages: ReadonlyArray<AnchoredStage & { index: number }>,
  settlements: Settlement[],
  townOf: (place: T) => string | undefined = ({ geometry }) => localityOf(geometry.coordinates, settlements),
): T[] {
  const cumulative = cumulativeMeters(line);
  const total = cumulative[cumulative.length - 1];
  const edges = boundariesForStages(line, cumulative, stages).map(({ index }) => cumulative[index]);

  return places.flatMap((place) => {
    const at = place.geometry.coordinates;
    const { frac, offLineMeters } = projectOnLine(line, cumulative, at);
    // Someone put a hand-added place on this route on purpose, like the inns of an onsen village a bus ride off it.
    if (offLineMeters > MAX_OFF_ROUTE_METERS && place.properties.source !== "curated") return [];

    const along = frac * total;
    const next = edges.findIndex((edge, i) => i > 0 && along < edge);
    const i = next === -1 ? stages.length - 1 : next - 1;
    const share = Math.max(0, Math.min(1, (along - edges[i]) / (edges[i + 1] - edges[i])));
    const before = stages.slice(0, i).reduce((sum, stage) => sum + stage.distanceKm, 0);
    const locality = townOf(place);

    return [{
      ...place,
      properties: {
        ...place.properties,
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
  "residencial", "pensao", "alojamento", "local", "guesthouse",
  "de", "del", "la", "el", "los", "las", "da", "do", "dos", "peregrinos", "peregrino",
]);

const wordsOf = (name: string): string[] =>
  name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** A name made only of generic words keeps them all, or every "Albergue de Peregrinos" would match on nothing. */
function nameKey(name: string): string {
  const own = wordsOf(name).filter((word) => !GENERIC_WORDS.has(word));
  return (own.length > 0 ? own : wordsOf(name)).join(" ");
}

/** What the name itself promises: a bunk among others, or a room of your own. */
function nightOf(name: string): "bunk" | "room" | undefined {
  if (/albergue|refugio|g[iî]te|hostel\b/i.test(name)) return "bunk";
  return /hostal|hotel|pensi[oó]n/i.test(name) ? "room" : undefined;
}

type Placed = { geometry: Lodging["geometry"]; properties: { name: string; subtype: string } };

function isSamePlace(a: Placed, b: Placed): boolean {
  if (haversineMeters(a.geometry.coordinates, b.geometry.coordinates) > SAME_PLACE_METERS) return false;
  const [one, other] = [a.properties, b.properties];
  const oneIsCampsite = one.subtype !== other.subtype && [one.subtype, other.subtype].includes("campsite");
  if (wordsOf(one.name).join(" ") === wordsOf(other.name).join(" ")) return !oneIsCampsite;

  const nights = new Set([nightOf(one.name), nightOf(other.name)]);
  return one.subtype === other.subtype
    && !(nights.has("bunk") && nights.has("room"))
    && nameKey(one.name) === nameKey(other.name);
}

/**
 * `hours` and the months read from them describe one timetable, so they are only ever taken together.
 * A closure belongs to the entry it was written for: the one kept may be the same place, open again.
 */
function fillGaps(kept: Lodging, other: Lodging): Lodging {
  const { hours, seasonalAvailability, closed: _, notice: __, ...facts } = other.properties;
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
 * because "Hotel San Antón" and "Albergue San Antón" are two different nights.
 * Only a name that is the same to the word is one place whatever OSM calls it:
 * mappers disagree on the type far more often than neighbors share a full name.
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
  return added.map(({ id, name, native, subtype, coordinates, facts }) => {
    const months = typeof facts.hours === "string" ? openMonths(facts.hours) : undefined;
    return {
      type: "Feature",
      id: `lodging-${id}`,
      geometry: { type: "Point", coordinates },
      properties: {
        routeId, name, ...(native && { nameLocalized: { ja: native } }), type: "accommodation", subtype, source: "curated",
        ...(months && { seasonalAvailability: { openMonths: months } }), ...facts,
      },
    };
  });
}

function withoutDeadWebsite(lodging: Lodging, deadWebsites: string[] = []): Lodging {
  const { contact, ...facts } = lodging.properties;
  if (!contact?.url || !deadWebsites.includes(contact.url)) return lodging;
  const { url: _, ...reachable } = contact;
  return { ...lodging, properties: { ...facts, ...(Object.keys(reachable).length > 0 && { contact: reachable }) } };
}

export function applyCurated(
  lodgings: Lodging[],
  { places = {}, deadWebsites = [] }: CuratedLodging,
): { places: Lodging[]; unmatched: string[] } {
  const listed = new Set(lodgings.map(({ properties }) => properties.osmId));
  return {
    places: lodgings
      .filter(({ properties }) => !places[properties.osmId ?? ""]?.hide)
      .map((lodging) => {
        const { name, set } = places[lodging.properties.osmId ?? ""] ?? {};
        return { ...lodging, properties: { ...lodging.properties, ...(name && { name, subtype: kindOf(lodging.properties.subtype, name) }), ...set } };
      })
      .map((lodging) => withoutDeadWebsite(lodging, deadWebsites)),
    unmatched: Object.keys(places).filter((osmId) => !listed.has(osmId)),
  };
}

export function readableTowns(settlements: Settlement[], { localities = {} }: CuratedLodging): Settlement[] {
  return settlements.map((town) => ({ ...town, name: localities[town.name] ?? town.name }));
}

/** Hidden places leave and checked facts arrive before any merge, so a merge can undo neither. */
export function listLodging(
  elements: OsmElement[],
  settlements: Settlement[],
  line: Position[],
  stages: ReadonlyArray<AnchoredStage & { index: number }>,
  curated: CuratedLodging,
  routeId: string,
  countries: string[] = [],
): { places: Lodging[]; unmatched: string[] } {
  const found = elements.map((element) => toLodging(element, routeId, countries)).filter((lodging) => lodging !== null);
  const { places, unmatched } = applyCurated(found, curated);
  const added = addedLodging(curated, routeId).map((lodging) => withoutDeadWebsite(lodging, curated.deadWebsites));
  const checkedIds = new Set([
    ...added.map(({ id }) => id),
    ...places.filter(({ properties }) => curated.places?.[properties.osmId ?? ""]?.set).map(({ id }) => id),
  ]);
  const towns = readableTowns(settlements, curated);
  const placed = placeAlong([...added, ...places], line, stages, towns, (lodging) => lodging.properties.locality ?? ownTownOf(lodging, towns));
  const listed = mergeDuplicates(placed, checkedIds);
  listed.sort((a, b) => a.properties.kmFromStart! - b.properties.kmFromStart! || byCodepoint(a.id, b.id));
  for (const { after, checkedOn } of curated.stretches ?? []) {
    const last = listed.find(({ id, properties }) => properties.osmId === after || id === `lodging-${after}`);
    if (last) last.properties.nextBedCheckedOn = checkedOn;
    else unmatched.push(after);
  }
  return { places: listed, unmatched };
}

interface Waypoint {
  id?: string;
  geometry: Lodging["geometry"];
  properties: { type?: string; osmId?: string; name: string; subtype: string; [key: string]: unknown };
}

function asListed<T extends Waypoint>(waypoint: T, { properties: bed }: Lodging): T {
  const { hours: _, closed: __, ...facts } = waypoint.properties;
  return {
    ...waypoint,
    properties: {
      ...facts,
      name: facts.name === bed.nameLocalized?.ja ? facts.name : bed.name,
      subtype: bed.subtype,
      icon: bed.subtype,
      ...(bed.hours && { hours: bed.hours }),
      ...(bed.closed && { closed: true }),
    },
  };
}

/**
 * The walking packages take their beds from the waypoints, so the lodging list has the last word there as well.
 * A bed it leaves out has closed, has no name or is not lodging, unless OSM only gave the place a new id.
 */
export function syncWaypoints<T extends Waypoint>(
  waypoints: T[],
  lodgings: Lodging[],
  line: Position[],
  { places = {} }: CuratedLodging,
): T[] {
  const cumulative = cumulativeMeters(line);
  const listed = new Map(lodgings.filter(({ properties }) => properties.osmId).map((bed) => [bed.properties.osmId, bed]));
  const present = new Set(waypoints.map(({ properties }) => properties.osmId));

  return waypoints.flatMap((waypoint) => {
    const { type, osmId } = waypoint.properties;
    if (type !== "accommodation" || !osmId) return [waypoint];
    if (places[osmId]?.hide) return [];

    const bed = listed.get(osmId);
    if (bed) return [asListed(waypoint, bed)];

    const moved = [...listed.values()].find((other) => !present.has(other.properties.osmId) && isSamePlace(waypoint, other));
    if (!moved) {
      const isInReach = projectOnLine(line, cumulative, waypoint.geometry.coordinates).offLineMeters <= MAX_OFF_ROUTE_METERS;
      return isInReach ? [] : [waypoint];
    }
    const newId = moved.properties.osmId;
    present.add(newId);
    const followed = asListed(waypoint, moved);
    return [{
      ...followed,
      id: `wp-osm-accommodation-${newId!.replace("/", "")}`,
      geometry: moved.geometry,
      properties: { ...followed.properties, osmId: newId },
    }];
  });
}

/** The route directory a script was asked about, and the line its days are measured on. */
export function readWalk(path: string) {
  const routeDir = join(ROOT, "routes", path);
  const read = (file: string) => JSON.parse(readFileSync(join(routeDir, file), "utf-8"));
  const line = existsSync(join(routeDir, "route.main.geojson"))
    ? walkedLine(read("route.main.geojson"))
    : walkBetween(
      walkedLine(read("route.geojson")),
      anchorsFrom(routeDir, path).anchors.map(({ coordinates }) => coordinates),
    ).line;
  return { routeDir, read, line, stages: read("stages.json").stages as Array<AnchoredStage & { index: number }> };
}

/**
 * A side route leaves from a town its parent already checked. Without the parent's facts it would list that town's
 * closed doors again. A stretch with no bed belongs to one line, so those stay behind.
 */
export function inheritCurated(own: CuratedLodging, parent: CuratedLodging, line: Position[]): CuratedLodging {
  const cumulative = cumulativeMeters(line);
  const isNear = ({ coordinates }: { coordinates: Position }) => projectOnLine(line, cumulative, coordinates).offLineMeters <= MAX_OFF_ROUTE_METERS;
  return {
    ...own,
    places: { ...parent.places, ...own.places },
    added: [...(own.added ?? []), ...(parent.added ?? []).filter(isNear)],
    localities: { ...parent.localities, ...own.localities },
    deadWebsites: [...(own.deadWebsites ?? []), ...(parent.deadWebsites ?? [])],
  };
}

export function readCurated(dir: string): CuratedLodging {
  const file = join(dir, "lodging.curated.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: npm run build-lodging <route-id>, or <route-id>/variants/<variant-id>");

  const { routeDir, read, line, stages } = readWalk(path);
  const { id: routeId, parentRouteId, overview } = read("metadata.json");
  const own = readCurated(routeDir);
  const curated = parentRouteId ? inheritCurated(own, readCurated(join(ROOT, "routes", parentRouteId)), line) : own;

  const settlements = await fetchSettlements(line, path.replaceAll("/", "-"), queryOverpass, overview.countries);
  const elements = await fetchLodging(line, path.replaceAll("/", "-"));
  const { places, unmatched } = listLodging(elements, settlements, line, stages, curated, routeId, overview.countries);

  writeFileSync(join(routeDir, "lodging.geojson"), collectionText({ type: "FeatureCollection", features: places }));
  if (existsSync(join(routeDir, "waypoints.geojson"))) {
    const waypoints = read("waypoints.geojson");
    const features = syncWaypoints<Waypoint>(waypoints.features, places, line, curated);
    const kept = new Set(features.map(({ properties }) => properties.osmId));
    for (const { properties } of waypoints.features as Waypoint[]) {
      if (properties.type !== "accommodation" || kept.has(properties.osmId)) continue;
      console.log(`  ${properties.name} (${properties.osmId}) left the waypoints; put it back by hand if it is open`);
    }
    writeFileSync(join(routeDir, "waypoints.geojson"), collectionText({ ...waypoints, features }));
  }
  const declaredKm = stages.reduce((sum, stage) => sum + stage.distanceKm, 0);
  console.log(
    `${path}: ${places.length} places to stay, from ${elements.length} OSM elements, along ` +
    `${(lineLengthMeters(line) / 1000).toFixed(0)} km (stages say ${declaredKm.toFixed(0)})`,
  );
  const ownIds = new Set([...Object.keys(own.places ?? {}), ...(own.stretches ?? []).map(({ after }) => after)]);
  for (const osmId of unmatched.filter((id) => ownIds.has(id))) console.warn(`  ⚠ ${osmId} is hand-checked but OSM no longer lists it as open`);
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
