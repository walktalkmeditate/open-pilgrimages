import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "fs";
import { join } from "path";
import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchema } from "ajv";
import addFormats from "ajv-formats";
import { resolveInvokedPath } from "./cli.js";
import { wholeRoutes, type WholeRoute } from "./routes.js";
import type { Position, WayFile, WayReportFile, WayRouteFile } from "./ways/types.js";
import { SCHEMA_VERSION } from "./ways/types.js";
import {
  walkedLine,
  cumulativeMeters,
  haversineMeters,
  lineLengthMeters,
  boundariesForStages,
  simplify,
  strideCap,
  roundLine,
  routePoints,
  RDP_TOLERANCE_METERS,
  MAX_ROUTE_POINTS,
  SNAP_METERS,
  type Boundary,
} from "./ways/geo.js";
import { buildMoments, MOMENT_DROP_METERS, MOMENT_TYPES, type WaypointFeature } from "./ways/moments.js";
import { buildMarks, markedPlaces } from "./ways/marks.js";
import { buildStageBlock, midpointHours, type DatasetStage } from "./ways/stage.js";
import { wholeSecondISO } from "./ways/text.js";
import {
  buildReport,
  buildRouteCard,
  templeHoursCurrent,
  type ReportStageInput,
  type RouteMetadata,
} from "./ways/catalog.js";

type Ajv = InstanceType<typeof Ajv2020>;

export function stageFileName(index: number): string {
  return `stage-${String(index).padStart(2, "0")}.json`;
}

export interface RouteWaysInput {
  routeId: string;
  metadata: RouteMetadata & { lastUpdated: string };
  stages: DatasetStage[];
  waypoints: WaypointFeature[];
  /** lodging.geojson and services.geojson, on a route that has them. */
  lodging?: WaypointFeature[];
  services?: WaypointFeature[];
  routeGeoJson: unknown;
  walkedLineSource: "route.main.geojson" | "route.geojson";
  hasCover: boolean;
}

export interface RouteWaysResult {
  ways: WayFile[];
  route: WayRouteFile;
  report: WayReportFile;
  /** True when every stage cleared the length gate, so a package was built. */
  emitted: boolean;
}

/** A town at the end of a day is filed under the next one, and the walker who sleeps there needs its beds and water tonight. */
function isWhereTheDayEnds({ geometry, properties }: WaypointFeature, stageIndex: number, slice: Position[]): boolean {
  return properties.stageIndex === stageIndex + 1
    && ["accommodation", "water_source"].includes(properties.type)
    && haversineMeters(slice[slice.length - 1], geometry.coordinates) <= MOMENT_DROP_METERS;
}

export function buildRouteWays(input: RouteWaysInput): RouteWaysResult {
  const { routeId, stages } = input;

  // Everything below indexes boundaries[] by stage.index as a plain array
  // subscript, on the assumption that a stage's declared index is also its
  // position in the array. A stages.json with no `stages` key hands this an
  // undefined; an empty one has no last stage for the anchors.push below to
  // read; a gap or duplicate index would silently pair a stage with another
  // stage's boundary. All three fail loud here instead of as a bare
  // TypeError naming neither route nor file, or as a wrong package deep in
  // the build. (The report's own stages array is different: a stalled stage
  // is skipped, so its index can be missing from that array entirely —
  // callers must look a stage up by its `index` field, never by position.)
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new Error(`${routeId}: stages.json has no stages array to build from`);
  }
  for (let i = 0; i < stages.length; i++) {
    if (stages[i].index !== i) {
      throw new Error(
        `${routeId}: stage ${i} declares index ${stages[i].index}; this build requires contiguous 0-based indices`,
      );
    }
  }

  // A waypoint of a moment type whose stageIndex is missing or out of range
  // matches no stage's `stageIndex` filter below, so it never becomes a
  // moment and never reaches a stage's own `dropped` list either — it just
  // vanishes. Collected here, once, against the whole route, so the report
  // says so instead.
  const routeDropped = input.waypoints
    .filter((w) => MOMENT_TYPES.includes(w.properties.type))
    .filter((w) => {
      const stageIndex = w.properties.stageIndex;
      return stageIndex === undefined || stageIndex < 0 || stageIndex >= stages.length;
    })
    .map((w) => {
      const label = `${w.id ?? "(no id)"} ("${w.properties.name ?? w.id ?? "unnamed"}")`;
      return w.properties.stageIndex === undefined
        ? `${label} has no stageIndex and was dropped`
        : `${label} has stageIndex ${w.properties.stageIndex}, outside 0..${stages.length - 1}, and was dropped`;
    });

  // Whether an OSM shrine has to earn its place beside curated ones is a fact
  // about the section, not about the shrine — so it is read once, here, from
  // the section's whole feature list. A stage sees only its own slice of that
  // list, and a stage that happens to hold no curated site would otherwise
  // conclude the section curates nothing and draw the entire sweep.
  const hasCuratedSacredSites = input.waypoints.some(
    (w) => w.properties.type === "sacred_site" && w.properties.source !== "osm",
  );

  // Each day has to end where the next begins. Where it does not, the ground
  // between the two places is walked by nobody: the cut below runs from one
  // stage's start anchor to the next one's, so a stage's own declared end is
  // never consulted, and a stage can measure the right number of kilometres
  // while being the wrong stretch of line. Reported as a gate failure rather
  // than thrown, for the same reason a length failure is — a dataset whose
  // stages do not chain yet is unfinished, not broken.
  const chainBreaks = stages.slice(0, -1).flatMap((stage, i) => {
    const meters = haversineMeters(stage.end.coordinates, stages[i + 1].start.coordinates);
    return meters <= SNAP_METERS
      ? []
      : [
          `stage ${i} ends at "${stage.end.name.en}" but stage ${i + 1} begins at ` +
            `"${stages[i + 1].start.name.en}", ${Math.round(meters)} m away`,
        ];
  });

  const marked = markedPlaces(input.waypoints, input.lodging, input.services);
  const line = walkedLine(input.routeGeoJson);
  const cumulative = cumulativeMeters(line);
  const boundaries = boundariesForStages(line, cumulative, input.stages);

  // A boundary that does not advance means an empty slice: the anchors
  // resolved to one point of the line. Report it and skip that stage alone,
  // rather than handing routePoints a slice with no vertices — a stall in
  // one stage says nothing about whether its neighbors' own anchors advance.
  // Two copies of this test drifted apart once already; one set is the fix.
  const stalled = new Set(
    input.stages
      .filter((s) => boundaries[s.index + 1].index <= boundaries[s.index].index)
      .map((s) => s.index),
  );

  const boundaryStalls = input.stages
    .filter((stage) => stalled.has(stage.index))
    .map((stage) => {
      // Boundaries only move forward, so one anchor pinned too far ahead
      // stalls every stage after it — and N-1 stages each reported the same
      // sentence, none of which said which anchor, or where it landed. Both
      // of this stage's boundaries are named instead, with the vertex they
      // share and how each was placed: the one that is hundreds of metres off
      // the line, or fell back to proportional, is the one to go and re-pin.
      const from = boundaries[stage.index];
      const to = boundaries[stage.index + 1];
      const placed = (name: string, boundary: Boundary) =>
        `"${name}" is ${Math.round(boundary.offMeters)} m off the line (${boundary.mode})`;
      return (
        `stage ${stage.index} runs from "${stage.start.name.en}" to "${stage.end.name.en}", ` +
        `but both anchors land on the same point of the walked line — vertex ${from.index} ` +
        `of ${line.length - 1}: ${placed(stage.start.name.en, from)}, ` +
        `${placed(stage.end.name.en, to)}`
      );
    });

  const ways: WayFile[] = [];
  const reportStages: ReportStageInput[] = [];

  for (const stage of input.stages) {
    if (stalled.has(stage.index)) continue;
    const from = boundaries[stage.index].index;
    const to = boundaries[stage.index + 1].index;

    // Round last: the app measures the rounded line, so the build must too.
    const slice = roundLine(
      strideCap(simplify(line.slice(from, to + 1), RDP_TOLERANCE_METERS), MAX_ROUTE_POINTS),
    );
    const sliceCumulative = cumulativeMeters(slice);
    const meters = lineLengthMeters(slice);
    const hours = midpointHours(stage.estimatedHours);

    const stageWaypoints = input.waypoints.filter((w) => w.properties.stageIndex === stage.index);
    // The whole section's line and the stretch of it this stage walks, carried
    // alongside the slice so a drop can say whether the place is off route or
    // merely filed onto a stage that never goes near it — and with it the
    // section-wide provenance answer the notability rule needs.
    const section = {
      line,
      cumulative,
      stageIndex: stage.index,
      fromMeters: cumulative[from],
      toMeters: cumulative[to],
      hasCuratedSacredSites,
    };
    const moments = buildMoments({
      line: slice,
      cumulative: sliceCumulative,
      waypoints: stageWaypoints,
      start: { name: stage.start.name.en, at: stage.start.coordinates, localized: stage.start.name },
      end: { name: stage.end.name.en, at: stage.end.coordinates, localized: stage.end.name },
      section,
    });
    const marks = buildMarks({
      line: slice,
      cumulative: sliceCumulative,
      waypoints: marked.filter((w) => w.properties.stageIndex === stage.index || isWhereTheDayEnds(w, stage.index, slice)),
      section,
    });
    const block = buildStageBlock(input.routeId, input.stages.length, stage);

    // No `source`: the app assigns .pilgrimage(routeId:stageIndex:) from the
    // stage block, and refuses a file whose block disagrees with what it
    // fetched. Writing one here would be a field nothing reads.
    ways.push({
      schemaVersion: SCHEMA_VERSION,
      id: `pilgrimage:${input.routeId}:${stage.index}`,
      // The stage block's name is already trimmed and capped to 120.
      title: block.name,
      departedAt: wholeSecondISO(input.metadata.lastUpdated),
      route: routePoints(slice, sliceCumulative, hours),
      totalDistanceMeters: Math.round(meters * 10) / 10,
      theirActiveSeconds: Math.round(hours * 3600),
      moments: moments.moments,
      marks: marks.marks,
      stage: block,
    });

    reportStages.push({
      index: stage.index,
      name: stage.name.en,
      sliceKm: meters / 1000,
      distanceKm: stage.distanceKm,
      boundaryMode: boundaries[stage.index].mode,
      routePoints: slice.length,
      moments: moments.moments.length,
      momentsBeyondEnds: moments.beyondEnds,
      momentsWithText: moments.moments.filter((m) => m.text !== undefined).length,
      marks: marks.marks.length,
      marksTrimmed: marks.trimmed,
      dropped: [...moments.dropped, ...marks.dropped].sort(),
    });
  }

  const report = buildReport({
    routeId: input.routeId,
    generatedAt: input.metadata.lastUpdated,
    walkedLine: {
      source: input.walkedLineSource,
      points: line.length,
      lengthKm: lineLengthMeters(line) / 1000,
    },
    stageCount: input.stages.length,
    stages: reportStages,
    dropped: routeDropped,
    gateReasons: [...chainBreaks, ...boundaryStalls],
  });

  return {
    ways: report.gate.passed ? ways : [],
    route: buildRouteCard(input.routeId, input.metadata, input.stages, input.hasCover),
    report,
    emitted: report.gate.passed,
  };
}

export interface RouteParts {
  stages: DatasetStage[];
  line: Position[];
  waypoints: WaypointFeature[];
  lodging?: WaypointFeature[];
  services?: WaypointFeature[];
}

/**
 * A variant's own food, shops and pharmacies. `enrich-waypoints` asks OSM for points only, and a small village's bars
 * are mapped as buildings, so the services list has the ones its waypoints lack.
 */
function withServices({ waypoints, services = [] }: RouteParts): WaypointFeature[] {
  const known = new Set(waypoints.map(({ properties: { osmId } }) => osmId));
  return [...waypoints, ...services.filter(({ properties: { type, osmId, offRouteMeters = 0 } }) =>
    ["food", "supply", "medical"].includes(type) && offRouteMeters <= MOMENT_DROP_METERS && !known.has(osmId))];
}

/** Open for most of those months, or saying nothing about its season. The app's marks have no season to warn with. */
function opensIn({ properties: { seasonalAvailability } }: WaypointFeature, months: number[]): boolean {
  const open = seasonalAvailability?.openMonths;
  return !open || months.filter((month) => open.includes(month)).length > months.length / 2;
}

/**
 * One walk out of two: all of `first`, then `rest` without its first `replaced` stages. The app holds one route at a
 * time, so a winter road that covers a single day is only useful there with the other weeks behind it.
 */
export function joinRoutes(first: RouteParts, rest: RouteParts, replaced: number, months?: number[]) {
  const cut = boundariesForStages(rest.line, cumulativeMeters(rest.line), rest.stages)[replaced].index;
  const shift = first.stages.length - replaced;
  const later = (places: WaypointFeature[] = []) =>
    places.filter(({ properties: { stageIndex = -1 } }) => stageIndex >= replaced)
      .map((place) => ({ ...place, properties: { ...place.properties, stageIndex: place.properties.stageIndex! + shift } }));
  // Where the two meet, a bed or a tap listed under the later day is shown on both, so one copy is enough.
  const both = (own: WaypointFeature[] = [], others: WaypointFeature[] = []) => {
    const known = new Set(others.map(({ id }) => id));
    return [...own.filter(({ id }) => !known.has(id)), ...others];
  };
  return {
    stages: [...first.stages, ...rest.stages.slice(replaced)].map((stage, index) => ({ ...stage, index })),
    waypoints: [...withServices(first), ...later(rest.waypoints)],
    lodging: both(first.lodging, later(rest.lodging)).filter((bed) => !months || opensIn(bed, months)),
    services: both(first.services, later(rest.services)),
    routeGeoJson: { features: [{ geometry: { type: "LineString", coordinates: [...first.line, ...rest.line.slice(cut)] } }] },
  };
}

function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function createValidator(root: string): Ajv {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const name of ["way.schema.json", "way-route.schema.json", "way-report.schema.json"]) {
    ajv.addSchema(loadJson(join(root, "schema", name)) as AnySchema, name);
  }
  return ajv;
}

/**
 * metadata.json's two untyped fields this build cannot do without. `id` names
 * every file written — every stage id, the report's routeId, the card's id —
 * so an absent one would spell a literal "undefined" through the whole
 * package; `lastUpdated` is what every departedAt is built from, and is what
 * makes the build deterministic enough for CI's drift check.
 */
function readRouteMetadata(path: string): RouteMetadata & { id: string; lastUpdated: string; wholeRoute?: WholeRoute } {
  const metadata = loadJson(path) as RouteMetadata & { id?: unknown; lastUpdated?: unknown; wholeRoute?: WholeRoute };
  if (typeof metadata.id !== "string") {
    throw new Error(`metadata.json has no string "id", which names every file this build writes`);
  }
  if (typeof metadata.lastUpdated !== "string") {
    throw new Error(`metadata.json has no string "lastUpdated", which every departedAt is built from`);
  }
  return { ...metadata, id: metadata.id, lastUpdated: metadata.lastUpdated };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

/** What a route directory holds for this build, or nothing where a file it needs is missing. */
function readRouteInput(routeDir: string): Omit<RouteWaysInput, "metadata"> & { metadata: ReturnType<typeof readRouteMetadata> } | undefined {
  const metadataPath = join(routeDir, "metadata.json");
  const stagesPath = join(routeDir, "stages.json");
  const waypointsPath = join(routeDir, "waypoints.geojson");
  if (!existsSync(metadataPath) || !existsSync(stagesPath) || !existsSync(waypointsPath)) return undefined;

  const walkedLineSource = existsSync(join(routeDir, "route.main.geojson")) ? "route.main.geojson" : "route.geojson";
  const geoPath = join(routeDir, walkedLineSource);
  if (!existsSync(geoPath)) return undefined;

  const metadata = readRouteMetadata(metadataPath);
  // The two casts below are the only place this build takes a file's word for
  // its shape. buildRouteWays checks the stages array itself, and names the
  // route when it is not one.
  const stagesFile = loadJson(stagesPath) as { stages?: unknown };
  const waypointsFile = loadJson(waypointsPath) as { features?: unknown };

  const features = (file: string) =>
    existsSync(join(routeDir, file)) ? (loadJson(join(routeDir, file)) as { features: WaypointFeature[] }).features : undefined;

  return {
    routeId: metadata.id,
    metadata,
    stages: stagesFile.stages as DatasetStage[],
    waypoints: waypointsFile.features as WaypointFeature[],
    lodging: features("lodging.geojson"),
    services: features("services.geojson"),
    routeGeoJson: loadJson(geoPath),
    walkedLineSource,
    hasCover: existsSync(join(routeDir, "cover.jpg")),
  };
}

/** The whole route a variant makes with its parent, for the variants that name one. */
function readWholeRoute(variantDir: string): RouteWaysInput | undefined {
  const variant = readRouteInput(variantDir);
  const whole = variant?.metadata.wholeRoute;
  if (!variant || !whole) return undefined;
  const parent = readRouteInput(join(variantDir, "..", ".."));
  if (!parent) throw new Error(`"${whole.id}" needs its parent route, which has files missing`);

  const parts = (input: RouteWaysInput): RouteParts => ({ ...input, line: walkedLine(input.routeGeoJson) });
  return {
    ...joinRoutes(parts(variant), parts(parent), whole.replacesFirstStages, whole.months),
    routeId: whole.id,
    metadata: {
      ...parent.metadata, name: whole.name, description: whole.description,
      lastUpdated: [variant.metadata.lastUpdated, parent.metadata.lastUpdated].sort()[1],
    },
    walkedLineSource: parent.walkedLineSource,
    hasCover: parent.hasCover,
  };
}

/**
 * Builds one route's package, or explains in `failures` why it built none.
 * Throws only on a fault in this route's own inputs — main() catches that per
 * route, so one unbuildable route cannot take the others down with it.
 */
function buildRouteDirectory(routeDir: string, ajv: Ajv, failures: string[]): void {
  const waysDir = join(routeDir, "ways");
  // Cleared before every guard below, not after them: a route that loses an
  // input file (or never had one) must not keep a package an earlier build
  // left behind. A stale package would outlive the data that justified it,
  // and CI's drift check would never see it go.
  rmSync(waysDir, { recursive: true, force: true });

  const input = readRouteInput(routeDir);
  if (input) writePackage(waysDir, input, ajv, failures);
}

function writePackage(waysDir: string, input: RouteWaysInput, ajv: Ajv, failures: string[]): void {
  const { routeId, metadata } = input;
  const result = buildRouteWays(input);

  mkdirSync(waysDir, { recursive: true });

  if (!ajv.validate("way-report.schema.json", result.report)) {
    failures.push(`${routeId}: report.json is invalid — ${JSON.stringify(ajv.errors)}`);
    return;
  }
  writeJson(join(waysDir, "report.json"), result.report);

  for (const droppedLine of result.report.dropped) {
    console.log(`${routeId}: ${droppedLine}`);
  }

  // A coverage failure is reported, not fatal: a dataset whose routes do not
  // all have a walked line yet is unfinished, not broken, and `npm run
  // pipeline` has to stay runnable while that is true. Only a schema failure
  // — a package that would not decode on the phone — exits non-zero.
  if (!result.emitted) {
    const reasons = result.report.gate.reasons ?? [];
    const reasonNote = reasons.length > 0 ? `, ${reasons.length} route-level reason(s)` : "";
    console.log(
      `${routeId}: no package — ${result.report.gate.failing.length} stage(s) outside the gate${reasonNote}`,
    );
    for (const index of result.report.gate.failing) {
      // A stalled, skipped stage leaves a gap in report.stages, so a failing
      // index is no longer that array's position — find the stage that
      // declares it instead of subscripting.
      const stage = result.report.stages.find((s) => s.index === index)!;
      console.log(
        `    stage ${index} ("${stage.name}"): the walked line measures ` +
          `${stage.sliceKm.toFixed(2)} km against a declared ${stage.distanceKm} km`,
      );
    }
    for (const reason of reasons) console.log(`    ${reason}`);
    return;
  }

  // A pilgrimage that declares hours the card could not carry is a dataset
  // that meant to say something and was not understood — said out loud, like a
  // dropped waypoint, rather than left as a silently missing field.
  const declaredTempleHours = templeHoursCurrent(metadata);
  if (declaredTempleHours !== undefined && result.route.stampHours === undefined) {
    console.log(
      `${routeId}: templeHours "${declaredTempleHours}" is not HH:MM-HH:MM, so route.json carries no stampHours`,
    );
  }

  if (!ajv.validate("way-route.schema.json", result.route)) {
    failures.push(`${routeId}: route.json is invalid — ${JSON.stringify(ajv.errors)}`);
    return;
  }
  writeJson(join(waysDir, "route.json"), result.route);

  for (const way of result.ways) {
    if (!ajv.validate("way.schema.json", way)) {
      failures.push(`${routeId}: ${way.id} is invalid — ${JSON.stringify(ajv.errors)}`);
      continue;
    }
    writeJson(join(waysDir, stageFileName(way.stage.index)), way);
  }

  const coverage = result.report.places.sparse
    ? `sparse (${result.report.places.placesPerStage} places per stage — ${result.report.places.note})`
    : `${result.report.places.placesPerStage} places per stage`;
  console.log(`${routeId}: ${result.ways.length} stage(s), listed, ${coverage}`);
  const trimmed = result.report.stages.filter((stage) => stage.marksTrimmed > 0);
  for (const stage of trimmed) {
    console.log(`    stage ${stage.index}: ${stage.marksTrimmed} mark(s) over the app's limit, farthest from the line dropped`);
  }
}

function main(): void {
  const root = join(import.meta.dirname, "..");
  const routesDir = join(root, "routes");
  const ajv = createValidator(root);
  const failures: string[] = [];

  for (const entry of readdirSync(routesDir).sort()) {
    const routeDir = join(routesDir, entry);
    if (!statSync(routeDir).isDirectory()) continue;

    // Per route, the same isolation the ajv branches above already have: a
    // malformed stages.json used to throw out of the loop entirely, after the
    // rmSync above had already deleted this route's package — and every
    // route after it in the alphabet kept whatever an earlier build left
    // behind, silently, because the run never reached them.
    try {
      buildRouteDirectory(routeDir, ajv, failures);
    } catch (error) {
      failures.push(`${entry}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // After every route, because the loop above clears each package it finds, these included.
  for (const { id, dir, variantDir } of wholeRoutes(root)) {
    try {
      const input = readWholeRoute(variantDir);
      if (input) writePackage(join(dir, "ways"), input, ajv, failures);
    } catch (error) {
      failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (failures.length > 0) {
    console.error("\nBuild failed:");
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  main();
}
