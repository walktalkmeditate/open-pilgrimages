import type { Position, WayMark, WayMarkKind } from "./types.js";
import { projectOnLine, steady } from "./geo.js";
import { cap } from "./text.js";
import {
  dropReason,
  MOMENT_DROP_METERS,
  type SectionContext,
  type WaypointFeature,
} from "./moments.js";

/**
 * The six kinds the map has a glyph for. A waypoint of any other service type
 * — waymarker, camping, pass, information — draws nothing, so packaging it
 * would be dead weight on the download. No route in the dataset carries one
 * today; the skip exists so a future one does not break the build.
 */
export const MARK_KIND_BY_TYPE: Record<string, WayMarkKind> = {
  water_source: "water",
  food: "food",
  accommodation: "bed",
  transport: "transport",
  supply: "supply",
  medical: "medical",
};

export const MARK_NAME_MAX = 80;

/**
 * Same precision as geo.ts's line rounding (~0.11 m) — finer than any GPS
 * fix. Kept local rather than imported: it is a one-line rounding rule, not
 * shared state, and this file has no other reason to reach into geo.ts's
 * internals.
 */
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * PilgrimageWayImporter.maxMarks — a stage file with more is refused whole on
 * the phone. The Camino del Norte's day into Bilbao passes more than that.
 */
export const MAX_MARKS = 400;

/** What a walker cannot do without goes last when a stage is over the limit. A city's hotels can go. */
const isEssential = ({ type, subtype }: WaypointFeature["properties"]): boolean =>
  type === "water_source" || type === "medical" || (type === "accommodation" && !["hotel", "motel"].includes(subtype ?? ""));

/**
 * The beds the app draws are the hand-checked ones, and the app announces water
 * out loud, so that has to be the list of taps OSM still calls safe. Both lists
 * reach further from the path than the map does.
 */
export function markedPlaces(
  waypoints: WaypointFeature[],
  lodging?: WaypointFeature[],
  services?: WaypointFeature[],
): WaypointFeature[] {
  const of = (type: string, places: WaypointFeature[]) =>
    places.filter(({ properties: p }) => p.type === type && (p.offRouteMeters ?? 0) <= MOMENT_DROP_METERS);
  return [
    ...waypoints.filter(({ properties: { type } }) => type !== "accommodation" && type !== "water_source"),
    ...of("accommodation", lodging ?? waypoints),
    ...of("water_source", services ?? waypoints),
  ];
}

export interface MarkInput {
  line: Position[];
  cumulative: number[];
  /** Already filtered to this stage's `stageIndex`. */
  waypoints: WaypointFeature[];
  section: SectionContext;
}

export function buildMarks(
  input: MarkInput,
): { marks: WayMark[]; dropped: string[]; trimmed: number } {
  const marks: WayMark[] = [];
  const essential = new Set<string>();
  const dropped: string[] = [];

  for (const feature of input.waypoints) {
    const kind = MARK_KIND_BY_TYPE[feature.properties.type];
    if (!kind || feature.properties.closed) continue;

    const rawId = feature.id;
    if (!rawId) continue;

    const point = feature.geometry.coordinates;
    const projection = projectOnLine(input.line, input.cumulative, point);
    if (projection.offLineMeters > MOMENT_DROP_METERS) {
      dropped.push(
        dropReason(
          rawId,
          feature.properties.name,
          projection.offLineMeters,
          point,
          input.section,
        ),
      );
      continue;
    }

    // The waypoint's own id, unprefixed — same rationale as moments.ts's id
    // assignment: the Camino's ids are already `wp-fuente` and Shikoku's are
    // already `temple-12`, both already fit to be a mark id, so guessing at
    // a `wp-` prefix would either double it or hide a temple id behind one
    // for no reason.
    const id = rawId;
    if (isEssential(feature.properties)) essential.add(id);
    marks.push({
      id,
      kind,
      name: cap(feature.properties.name, MARK_NAME_MAX) ?? id,
      // The service's own place, not the line — a mark has no `pin` field
      // to hold that separately the way a moment does, so `at` is where the
      // fountain actually is, drawn off the trail; `frac` and `offLineMeters`
      // are what tell the walker how far and where along the way to find it.
      at: { lat: round6(point[1]), lon: round6(point[0]) },
      frac: steady(projection.frac),
      offLineMeters: Math.round(projection.offLineMeters * 10) / 10,
    });
  }

  // Over the app's limit, keep the essentials and then the ones nearest the trail: a walker passes
  // those, and the map only draws 40 at a time anyway. Failing the whole route
  // because one city day has 401 fountains would help nobody.
  let trimmed = 0;
  if (marks.length > MAX_MARKS) {
    trimmed = marks.length - MAX_MARKS;
    const rank = ({ id }: WayMark) => (essential.has(id) ? 0 : 1);
    marks.sort((a, b) => rank(a) - rank(b) || a.offLineMeters - b.offLineMeters || (a.id < b.id ? -1 : 1));
    marks.length = MAX_MARKS;
  }

  marks.sort((a, b) => a.frac - b.frac || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { marks, dropped, trimmed };
}
