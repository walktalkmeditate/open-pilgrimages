import type { Position, WayCoordinate, WayMoment } from "./types.js";
import { haversineMeters, projectOnLine, steady } from "./geo.js";
import { cap, nonEnglishNames } from "./text.js";

export interface WaypointProperties {
  routeId?: string;
  type: string;
  /** Who put this place here. `"osm"` is the sweep; anything else is curated. */
  source?: string;
  name?: string;
  nameLocalized?: Record<string, string>;
  description?: string;
  stageIndex?: number;
  kmFromStart?: number;
  /** A bed that has shut with no reopening in sight. */
  closed?: boolean;
  offRouteMeters?: number;
  templeNumber?: number;
  tradition?: string;
  denomination?: string;
  credentialStamp?: boolean;
  stampFee?: { currency?: string; amount?: number };
  subtype?: string;
  elevation?: number;
  hours?: string;
  bangaiNumber?: number;
  osmId?: string;
  seasonalAvailability?: { openMonths?: number[] };
}

export interface WaypointFeature {
  id?: string;
  type?: string;
  geometry: { type: string; coordinates: Position };
  properties: WaypointProperties;
}

export interface StagePlace {
  name: string;
  at: Position;
  localized?: Record<string, string>;
}

/**
 * The section's whole walked line, the stretch of it the stage these waypoints
 * were filed onto actually walks, and the one fact about the section that
 * decides which of its sacred sites are drawn — see dropReason for what the
 * line distinguishes, isNotableSacredSite for what the flag decides.
 */
export interface SectionContext {
  line: Position[];
  cumulative: number[];
  stageIndex: number;
  /** Where this stage begins and ends along the section line, in metres. */
  fromMeters: number;
  toMeters: number;
  /**
   * Whether any sacred site anywhere in this section came from somewhere other
   * than the OSM sweep. A stage's own waypoints cannot answer this: the
   * question is about the section, so the answer has to be carried in.
   */
  hasCuratedSacredSites: boolean;
}

export interface MomentInput {
  line: Position[];
  cumulative: number[];
  /** Already filtered to this stage's `stageIndex`. */
  waypoints: WaypointFeature[];
  start: StagePlace;
  end: StagePlace;
  section: SectionContext;
}

export interface MomentResult {
  moments: WayMoment[];
  dropped: string[];
  /** Moments that are neither the stage's start place nor its end place. */
  beyondEnds: number;
}

export const MOMENT_TYPES: readonly string[] = [
  "sacred_site",
  "cultural_site",
  "viewpoint",
  "town",
  "credential_stamp",
];

export const ICON_BY_TYPE: Record<string, string> = {
  sacred_site: "building.columns",
  cultural_site: "book.closed",
  viewpoint: "eye",
  town: "house.lodge",
  credential_stamp: "seal",
};

/** A place this far off the trail is a detour, not something you walk past. */
export const MOMENT_DROP_METERS = 300;

/** Close enough that the stage's own start or end place is already on the map. */
export const PLACE_MATCH_METERS = 150;

export const SIT_MINUTES = 5;

const SIT_TYPES = new Set(["sacred_site", "viewpoint"]);

const MOMENT_TEXT_MAX = 600;
/** WayImporter.maxLabelCharacters — a longer label is refused on the phone. */
const LABEL_MAX = 80;

const CURRENCY_SYMBOL: Record<string, string> = { JPY: "¥", EUR: "€", GBP: "£", USD: "$" };

export function iconFor(properties: WaypointProperties): string {
  if (properties.credentialStamp === true) return "seal";
  return ICON_BY_TYPE[properties.type] ?? "mappin";
}

/**
 * Which sacred sites a walker sees. Where the dataset has curated the places
 * that matter, an OSM sweep has to earn its place beside them; where it has
 * not, the sweep is all there is.
 *
 * So: a curated site is always drawn, and so is anything numbered — the
 * fudasho and the bangai are the route's structure, not places of interest.
 * A section whose sacred sites are *all* the OSM sweep draws the whole sweep,
 * because cutting it would leave that section nothing. Only where curated
 * sites already stand does a swept shrine have to show something for itself,
 * and what it has to show is a name in a language beyond the local one.
 *
 * Both halves are load-bearing. An earlier rule read `nameLocalized` alone,
 * corpus-wide, and it cut 66 of Camino Norte's 68 chapels and all 18 of Kumano
 * Nakahechi's oji — the oji being the entire reason that route is walked. And
 * the `ja` key stopped signalling anything the moment the enricher began
 * backfilling it from the bare `name` tag of every Japanese place, so a rule
 * that counted keys would now keep 186 of Shikoku's 210 shrines.
 *
 * Nothing is deleted: what is not drawn stays in waypoints.geojson, and this
 * decision can be reversed by editing this function alone.
 */
export function isNotableSacredSite(
  properties: WaypointProperties,
  hasCuratedSacredSites: boolean,
): boolean {
  if (properties.type !== "sacred_site") return true;
  if (properties.source !== "osm") return true;
  if (typeof properties.templeNumber === "number") return true;
  if (typeof properties.bangaiNumber === "number") return true;
  if (!hasCuratedSacredSites) return true;
  return Object.keys(properties.nameLocalized ?? {}).some((language) => language !== "ja");
}

function feeText(fee: WaypointProperties["stampFee"]): string {
  if (!fee || typeof fee.amount !== "number" || !fee.currency) return "";
  const symbol = CURRENCY_SYMBOL[fee.currency];
  return symbol ? ` (${symbol}${fee.amount})` : ` (${fee.amount} ${fee.currency})`;
}

/**
 * The line a card shows when the dataset gave a place no description. Built
 * only from fields that are already facts about the place, never invented.
 */
const SUBTYPE_WORDS: Record<string, string> = {
  temple: "Temple",
  church: "Church",
  wayside_shrine: "Wayside shrine",
  monastery: "Monastery",
  village: "Village",
  town: "Town",
  city: "City",
  hamlet: "Hamlet",
  viewpoint: "Viewpoint",
  museum: "Museum",
  ruins: "Ruins",
  castle: "Castle",
  spring: "Spring",
  fountain: "Fountain",
};

/** `wayside_shrine` → `Wayside shrine`, for a subtype the table has not met. */
function subtypeWord(subtype: string): string {
  const spaced = subtype.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function composedText(properties: WaypointProperties): string | undefined {
  const parts: string[] = [];

  if (typeof properties.templeNumber === "number") {
    parts.push(`Temple ${properties.templeNumber}`);
  } else if (typeof properties.bangaiNumber === "number") {
    parts.push(`Bangai ${properties.bangaiNumber}`);
  } else if (properties.subtype) {
    // A numbered temple is named by its number; everything else is named by
    // what it is. Without this branch a place that is not a fudasho gets no
    // line at all, which is the whole of Camino Norte's 0%.
    parts.push(SUBTYPE_WORDS[properties.subtype] ?? subtypeWord(properties.subtype));
  }

  const school =
    cap(properties.denomination, 80) ??
    (properties.tradition
      ? properties.tradition.charAt(0).toUpperCase() + properties.tradition.slice(1)
      : undefined);
  if (school) parts.push(school);

  if (typeof properties.elevation === "number") {
    parts.push(`${Math.round(properties.elevation)} m`);
  }

  if (properties.credentialStamp === true) {
    parts.push(`stamp available${feeText(properties.stampFee)}`);
  }

  const hours = cap(properties.hours, 80);
  if (hours) parts.push(hours);

  return parts.length > 0 ? parts.join(" · ") : undefined;
}

const coordinate = (p: Position): WayCoordinate => ({ lat: p[1], lon: p[0] });

/**
 * Two different faults wear the same distance, and only the section's own line
 * tells them apart.
 *
 * A place the stage genuinely passes, measured too far from the slice, is a
 * detour (or a corner the RDP pass cut) and the distance is what a reader
 * needs. A place whose nearest point on the section line lies outside the
 * stretch this stage walks is not off route at all: `stageIndex` filed it onto
 * a stage that never comes near it, and the distance measured is to trail
 * somewhere else entirely. Reported as a distance it reads as an enrichment
 * fault — routes/shikoku-88-awa's report said "GuestHouse & Cafe Green House is
 * 34688 m from the line" about a place 182 m from that section's line and the
 * end anchor of the very stage it names.
 *
 * build-ways filters by `stageIndex === stage.index` and drops only the
 * out-of-range indices loudly, so a stale-but-in-range one mis-files silently.
 * This is the sentence that says so. The test is the stage's own span and not
 * the 300 m limit again: a place 54 m from the Primitivo's line and 329 m from
 * stage 0's simplified slice is a corner, not a wrong index, and gets the
 * distance it deserves.
 */
export function dropReason(
  id: string,
  name: string | undefined,
  offSliceMeters: number,
  point: Position,
  section: SectionContext,
): string {
  const label = `${id} ("${name ?? id}")`;
  const offSlice = Math.round(offSliceMeters);

  const onSection = projectOnLine(section.line, section.cumulative, point);
  const alongMeters = onSection.frac * section.cumulative[section.cumulative.length - 1];
  const km = (meters: number): string => (meters / 1000).toFixed(1);

  // Outside the stage's stretch by more than the same limit, measured along the
  // line rather than across it. A line does not have to begin at its first
  // stage's anchor: the Kohechi's runs 290 m through Kōyasan before stage 0
  // starts, and that town's shukubo, cafés and bus stops sit on the lead-in
  // with a stageIndex of 0 that is perfectly right. The slack is what keeps
  // those out of a message about a wrong index.
  const beyondStage = Math.max(section.fromMeters - alongMeters, alongMeters - section.toMeters);

  if (onSection.offLineMeters <= MOMENT_DROP_METERS && beyondStage > MOMENT_DROP_METERS) {
    return (
      `${label} is ${Math.round(onSection.offLineMeters)} m from the section's walked line, ` +
      `${km(alongMeters)} km along it, and stage ${section.stageIndex} covers ` +
      `${km(section.fromMeters)}–${km(section.toMeters)} km — its stageIndex names a stage that ` +
      `does not reach it, so the ${offSlice} m is to a different stretch of the same line`
    );
  }

  return `${label} is ${offSlice} m from the line, beyond the ${MOMENT_DROP_METERS} m limit`;
}

function placeMoment(
  id: string,
  place: StagePlace,
  line: Position[],
  cumulative: number[],
): WayMoment {
  const projection = projectOnLine(line, cumulative, place.at);
  const moment: WayMoment = {
    id,
    frac: steady(projection.frac),
    kind: "waypoint",
    label: cap(place.name, LABEL_MAX) ?? place.name,
    icon: "house.lodge",
    at: coordinate([steady(projection.at[0]), steady(projection.at[1])]),
    pin: coordinate(place.at),
  };
  const names = nonEnglishNames(place.localized);
  if (names) moment.names = names;
  return moment;
}

export function buildMoments(input: MomentInput): MomentResult {
  const { line, cumulative, waypoints, start, end, section } = input;
  const moments: WayMoment[] = [];
  const dropped: string[] = [];
  const beyondEndIds = new Set<string>();

  let startHasPlace = false;
  let endHasPlace = false;

  for (const feature of waypoints) {
    const properties = feature.properties;
    if (!MOMENT_TYPES.includes(properties.type)) continue;
    // Before anything else: a place this rule cuts is not drawn, not reported
    // as dropped, and does not stand in for the stage's own anchor.
    if (!isNotableSacredSite(properties, section.hasCuratedSacredSites)) continue;

    const rawId = feature.id;
    if (!rawId) continue;

    const point = feature.geometry.coordinates;
    const nearStart = haversineMeters(point, start.at) <= PLACE_MATCH_METERS;
    const nearEnd = haversineMeters(point, end.at) <= PLACE_MATCH_METERS;

    const projection = projectOnLine(line, cumulative, point);
    if (projection.offLineMeters > MOMENT_DROP_METERS) {
      dropped.push(dropReason(rawId, properties.name, projection.offLineMeters, point, section));
      continue;
    }

    // Any real place standing where the anchor would stand replaces it. This
    // used to require `type === "town"`, which is why Shikoku — whose days end
    // at temples — shipped 17 pairs of pins at zero metres apart.
    if (nearStart) startHasPlace = true;
    if (nearEnd) endHasPlace = true;

    // The Camino's ids are already `wp-sjpp`; Shikoku's are `temple-12`. Both
    // conventions are already fit to be a moment id, so the raw id is used
    // as-is rather than guessed at — prefixing the first would double it to
    // `wp-wp-sjpp`, and prefixing the second would hide `temple-3` behind
    // `wp-temple-3` for no reason.
    const id = rawId;
    const moment: WayMoment = {
      id,
      frac: steady(projection.frac),
      kind: "waypoint",
      label: cap(properties.name, LABEL_MAX) ?? id,
      icon: iconFor(properties),
      at: coordinate([steady(projection.at[0]), steady(projection.at[1])]),
      pin: coordinate(point),
    };

    const composed = composedText(properties);
    const described = cap(properties.description, MOMENT_TEXT_MAX);
    // A description used to replace the composed line rather than follow it,
    // so the twelve temples somebody wrote about were the twelve that lost
    // their number. Identity first, then the words.
    const text = [composed, described].filter(Boolean).join(" · ") || undefined;
    if (text) moment.text = cap(text, MOMENT_TEXT_MAX);

    const names = nonEnglishNames(properties.nameLocalized);
    if (names) moment.names = names;

    if (SIT_TYPES.has(properties.type)) moment.sitMinutes = SIT_MINUTES;

    moments.push(moment);
    if (!nearStart && !nearEnd) beyondEndIds.add(id);
  }

  if (!startHasPlace) moments.push(placeMoment("stage-start", start, line, cumulative));
  if (!endHasPlace) moments.push(placeMoment("stage-end", end, line, cumulative));

  moments.sort((a, b) => a.frac - b.frac || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { moments, dropped, beyondEnds: beyondEndIds.size };
}
