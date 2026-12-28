import { existsSync, writeFileSync } from "fs";
import { join } from "path";
import { byCodepoint, resolveInvokedPath } from "../cli.js";
import { cumulativeMeters, haversineMeters, lineLengthMeters, projectOnLine, type AnchoredStage } from "../ways/geo.js";
import type { Position } from "../ways/types.js";
import {
  cacheKey, fetchSettlements, localityOf, MAX_OFF_ROUTE_METERS, nameOf, overpassQuery, phoneOf, placeAlong, positionOf, readableTowns,
  readCurated, readWalk, SAME_PLACE_METERS, sectionBoxes, sectionsFor, type Box, type OsmElement, type Settlement,
} from "./lodging.js";
import { extractNameLocalized, queryOverpass } from "./osm.js";
import { collectionText } from "../data-text.js";

/** Nobody detours half a kilometer for a tap, and one that far off would hide a dry stretch. */
const BESIDE_THE_PATH_METERS = 300;

const CLAUSES = [
  '["amenity"~"^(drinking_water|bar|cafe|restaurant|fast_food|vending_machine|pharmacy|clinic|doctors|atm|bank|post_office)$"]',
  '["amenity"="fountain"]["drinking_water"="yes"]',
  '["man_made"="water_tap"]["drinking_water"="yes"]',
  '["natural"="spring"]["drinking_water"="yes"]',
  '["shop"~"^(supermarket|convenience|bakery|general|greengrocer|grocery|deli)$"]',
  '["healthcare"="centre"]',
];

const SHOPS: Record<string, string> = {
  supermarket: "supermarket", convenience: "convenience_store", general: "convenience_store", grocery: "convenience_store",
  bakery: "bakery", greengrocer: "greengrocer", deli: "deli",
};

/** The village doctor's own words for the place, in each language along these routes. */
const PUBLIC_HEALTH_CENTER =
  /centro (m[eé]dico )?de sa[lú]|centro de sa[uú]de|consultorio (m[eé]dico|local|de)|ambulatorio|osasun[- ](zentro|etxe|gune)|unidade de sa[uú]de|extens[aã]o de sa[uú]de|\bUSF\b|\bUCSP\b|legevakt|legekontor|legesenter|helsesenter|診療所/i;

/** Places that carry a health center's name and would send a hurt walker away. */
const NOT_FOR_WALKERS = /mental|adikzio|adicci|drogo|administra|hudlege|øyelege|spesialist|dental/i;

/** What mappers write by hand on a tap that no tag has caught up with. */
const NOT_WATER =
  /sin agua|no water|fuera de servicio|no funciona|sem [aá]gua|手水|no potable|n(on|[aã]o) (apta|pot[aá]vel)|no apta|non potable|not? drinkable|undrinkable|health guarantee|garant[ií]a sanitaria|still working|demolished/i;
const SOMETIMES_DRY = /puede estar seca|se seca|sequ[ií]a/i;
const HAND_WRITTEN = /^(name|note|description|fixme)(:|$)/i;

/** The one chain whose machines all take a foreign card, beside the post office. Others do in some shops. */
const JAPANESE_CASH = /7-?eleven|セブン.?イレブン/i;

export interface ServiceProperties {
  routeId: string;
  name: string;
  type: "water_source" | "food" | "supply" | "medical" | "money";
  subtype: string;
  source: "osm" | "curated";
  osmId?: string;
  checkedOn?: string;
  stageIndex?: number;
  kmFromStart?: number;
  offRouteMeters?: number;
  locality?: string;
  hours?: string;
  hasCash?: boolean;
  waterReliability?: "seasonal";
  contact?: { phone: string };
  nameLocalized?: Record<string, string>;
  [key: string]: unknown;
}

export interface Service {
  type: "Feature";
  id: string;
  geometry: { type: "Point"; coordinates: Position };
  properties: ServiceProperties;
}

export function buildServicesQuery(boxes: Box[]): string {
  return overpassQuery(boxes, (box) => CLAUSES.map((clause) => `nwr${clause}${box}`).join(";\n  "), "center tags");
}

const handWritten = (tags: Record<string, string>): string =>
  Object.entries(tags).filter(([key]) => HAND_WRITTEN.test(key)).map(([, value]) => value).join(" ");

function isSafeToDrink(tags: Record<string, string>): boolean {
  if (tags["drinking_water:legal"] === "no" || !["yes", "treated", undefined].includes(tags.drinking_water)) return false;
  if (!["yes", "permissive", "public", undefined].includes(tags.access)) return false;
  return !NOT_WATER.test(handWritten(tags)) && !["closed", "broken", "out_of_order"].includes(tags.operational_status ?? tags.status);
}

function kindOf(tags: Record<string, string>, countries: string[]): Pick<ServiceProperties, "type" | "subtype"> | null {
  const isJapan = countries.includes("JP");
  const { amenity } = tags;
  const isTap = amenity === "fountain" || tags.man_made === "water_tap" || tags.natural === "spring";
  if (amenity === "drinking_water" || (isTap && tags.drinking_water === "yes")) {
    return isSafeToDrink(tags) ? { type: "water_source", subtype: tags.natural === "spring" ? "spring" : "fountain" } : null;
  }
  // A Japanese or Norwegian bar opens for the evening. A Spanish one opens for breakfast.
  const isEvening = amenity === "bar" && countries.some((country) => ["JP", "NO"].includes(country));
  if (["bar", "cafe", "restaurant", "fast_food"].includes(amenity) && !isEvening) return { type: "food", subtype: amenity };
  if (SHOPS[tags.shop]) return { type: "supply", subtype: SHOPS[tags.shop] };
  if (amenity === "vending_machine") {
    return /drinks|food|water|milk/.test(tags.vending ?? "") ? { type: "supply", subtype: "vending_machine" } : null;
  }
  if (amenity === "pharmacy") return { type: "medical", subtype: "pharmacy" };
  if (["clinic", "doctors"].includes(amenity) || tags.healthcare === "centre") {
    const isSpecialist = !["clinic", "doctor", "centre", undefined].includes(tags.healthcare);
    const isPublic = PUBLIC_HEALTH_CENTER.test(tags.name ?? "") && !NOT_FOR_WALKERS.test(tags.name);
    return !isSpecialist && isPublic ? { type: "medical", subtype: "health_center" } : null;
  }
  // Couriers' depots are mapped as post offices too, and a 簡易 one is a counter in a shop, most often with no machine.
  const isPostOffice = amenity === "post_office" && /郵便局|post office/i.test(tags.name ?? "") && (!tags.name.includes("簡易") || tags.atm === "yes");
  const givesCash = isJapan ? isPostOffice : amenity === "atm" || (amenity === "bank" && tags.atm !== "no");
  return givesCash ? { type: "money", subtype: "atm" } : null;
}

const GONE = ["abandoned", "disused", "removed", "demolished"];

/** A bank that closed can still have its cash machine, so an old use counts only when it is the one listed now. */
function isGone(tags: Record<string, string>): boolean {
  const oldUses = GONE.map((state) => tags[`${state}:amenity`]).filter(Boolean);
  return GONE.some((state) => tags[state] === "yes")
    || oldUses.some((use) => ["yes", "drinking_water", tags.amenity].includes(use))
    || /^\s*(closed|off)\b/i.test(tags.opening_hours ?? "");
}

export function toService(element: OsmElement, routeId: string, countries: string[]): Service | null {
  const tags = element.tags ?? {};
  const coordinates = positionOf(element);
  const kind = coordinates && !isGone(tags) ? kindOf(tags, countries) : null;
  if (!coordinates || !kind) return null;

  const phone = kind.type === "medical" ? phoneOf(tags, countries) : undefined;
  const isPartOfTheYear = kind.type === "water_source"
    && ([tags.seasonal, tags.intermittent].some((value) => value && value !== "no") || SOMETIMES_DRY.test(handWritten(tags)));
  const facts = {
    nameLocalized: extractNameLocalized(tags),
    hours: tags.opening_hours,
    hasCash: (countries.includes("JP") && Boolean(tags.shop) && JAPANESE_CASH.test(`${tags.brand} ${tags["brand:en"]} ${tags.name}`)) || undefined,
    waterReliability: isPartOfTheYear ? "seasonal" as const : undefined,
    contact: phone ? { phone } : undefined,
  };
  return {
    type: "Feature",
    id: `service-${element.type}${element.id}`,
    geometry: { type: "Point", coordinates },
    properties: {
      routeId, name: nameOf(tags)?.split(";")[0].trim() || "Unnamed", ...kind, source: "osm", osmId: `${element.type}/${element.id}`,
      ...Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)),
    },
  };
}

/** What services.curated.json holds: places the map lacks and an official page names, with that page beside them. */
export interface CuratedServices {
  added?: (Pick<ServiceProperties, "name" | "nameLocalized" | "type" | "subtype" | "hours" | "checkedOn"> & {
    id: string;
    coordinates: Position;
    sources: string[];
  })[];
}

export function addedServices({ added = [] }: CuratedServices, routeId: string): Service[] {
  return added.map(({ id, coordinates, sources: _, ...facts }) => ({
    type: "Feature",
    id: `service-${id}`,
    geometry: { type: "Point", coordinates },
    properties: { routeId, ...facts, source: "curated" },
  }));
}

function isListedTwice(kept: Service[], { geometry, properties: { name, subtype } }: Service): boolean {
  return name !== "Unnamed" && kept.some((other) =>
    other.properties.name === name && other.properties.subtype === subtype
    && haversineMeters(other.geometry.coordinates, geometry.coordinates) <= SAME_PLACE_METERS);
}

/** The day's walk goes into these villages, however far off the mapped path passes. */
const VILLAGE_REACH_METERS = 600;

function inStageTowns(
  found: Service[], settlements: Settlement[], line: Position[], stages: ReadonlyArray<AnchoredStage & { index: number }>,
): Service[] {
  const cumulative = cumulativeMeters(line);
  let km = 0;
  const towns = stages.map(({ end, distanceKm }, i) => ({ at: end.coordinates, km: (km += distanceKm), stage: stages[i + 1] ?? stages[i] }))
    .filter(({ at }) => projectOnLine(line, cumulative, at).offLineMeters > BESIDE_THE_PATH_METERS);
  return found.flatMap((service) => {
    const at = service.geometry.coordinates;
    const town = towns.find((candidate) => haversineMeters(candidate.at, at) <= VILLAGE_REACH_METERS);
    if (!town) return [];
    const locality = localityOf(at, settlements);
    return [{
      ...service,
      properties: {
        ...service.properties, stageIndex: town.stage.index, kmFromStart: Math.round(town.km * 10) / 10,
        offRouteMeters: Math.round(haversineMeters(town.at, at) / 10) * 10, ...(locality && { locality }),
      },
    }];
  });
}

export function listServices(
  elements: OsmElement[],
  settlements: Settlement[],
  line: Position[],
  stages: ReadonlyArray<AnchoredStage & { index: number }>,
  routeId: string,
  countries: string[],
  added: Service[] = [],
): Service[] {
  const found = [...elements.flatMap((element) => toService(element, routeId, countries) ?? []), ...added];
  const placed = new Map(placeAlong(found, line, stages, settlements).map((service) => [service.id, service]));
  for (const service of inStageTowns(found, settlements, line, stages)) {
    const beside = placed.get(service.id);
    if (!beside || beside.properties.offRouteMeters! > service.properties.offRouteMeters!) placed.set(service.id, service);
  }
  const listed: Service[] = [];
  for (const service of placed.values()) {
    const reach = ["water_source", "food"].includes(service.properties.type) ? BESIDE_THE_PATH_METERS : MAX_OFF_ROUTE_METERS;
    if (service.properties.offRouteMeters! <= reach && !isListedTwice(listed, service)) listed.push(service);
  }
  return listed.sort((a, b) => a.properties.kmFromStart! - b.properties.kmFromStart! || byCodepoint(a.id, b.id));
}

interface Waypoint {
  geometry: Service["geometry"];
  properties: { type?: string; osmId?: string; name: string; [key: string]: unknown };
}

/** The app tells a walker there is water ahead from these, so one that OSM now calls unsafe or has lost has to go. */
export function dropUnsafeWater<T extends Waypoint>(waypoints: T[], elements: OsmElement[], line: Position[], countries: string[]): T[] {
  const cumulative = cumulativeMeters(line);
  const mapped = new Map(elements.map((element) => [`${element.type}/${element.id}`, element]));
  return waypoints.filter(({ geometry, properties: { type, osmId } }) => {
    if (type !== "water_source" || !osmId) return true;
    const element = mapped.get(osmId);
    if (element) return toService(element, "", countries)?.properties.type === "water_source";
    // Past the edge of what was asked for, no answer says nothing about the tap.
    return projectOnLine(line, cumulative, geometry.coordinates).offLineMeters > MAX_OFF_ROUTE_METERS;
  });
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: npm run build-services <route-id>, or <route-id>/variants/<variant-id>");

  const { routeDir, read, line, stages } = readWalk(path);
  const { id: routeId, overview } = read("metadata.json");
  const name = path.replaceAll("/", "-");
  const boxes = sectionBoxes(line, sectionsFor(lineLengthMeters(line)), MAX_OFF_ROUTE_METERS);
  const query = buildServicesQuery(boxes);
  const { elements } = await queryOverpass(query, cacheKey(`services-${name}`, query)) as { elements: OsmElement[] };
  if (elements.length === 0) throw new Error(`${path}: the map server returned nothing, so the files stay as they are`);
  const settlements = await fetchSettlements(line, name, queryOverpass, overview.countries);
  const added = existsSync(join(routeDir, "services.curated.json")) ? addedServices(read("services.curated.json"), routeId) : [];
  const services = listServices(elements, readableTowns(settlements, readCurated(routeDir)), line, stages, routeId, overview.countries, added);

  writeFileSync(join(routeDir, "services.geojson"), collectionText({ type: "FeatureCollection", features: services }));
  if (existsSync(join(routeDir, "waypoints.geojson"))) {
    const waypoints = read("waypoints.geojson") as { features: Waypoint[] };
    const features = dropUnsafeWater(waypoints.features, elements, line, overview.countries);
    for (const { properties } of waypoints.features.filter((waypoint) => !features.includes(waypoint))) {
      console.log(`  ${properties.osmId} left the waypoints: OSM no longer calls it safe drinking water`);
    }
    writeFileSync(join(routeDir, "waypoints.geojson"), collectionText({ ...waypoints, features }));
  }
  const count = (type: string) => services.filter(({ properties }) => properties.type === type).length;
  console.log(
    `${path}: ${services.length} services from ${elements.length} OSM elements: ` +
    ["water_source", "food", "supply", "medical", "money"].map((type) => `${count(type)} ${type}`).join(", "),
  );
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
