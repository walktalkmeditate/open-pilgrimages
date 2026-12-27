import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import { buildMarks, MARK_KIND_BY_TYPE, MARK_NAME_MAX, markedPlaces, MAX_MARKS } from "./marks.js";
import { walkedLine, cumulativeMeters, simplify, roundLine, RDP_TOLERANCE_METERS, projectOnLine } from "./geo.js";
import type { SectionContext, WaypointFeature } from "./moments.js";
import type { Position } from "./types.js";

const FIXTURE = join(import.meta.dirname, "..", "fixtures", "way-fixture-route");
const loadJson = (name: string) => JSON.parse(readFileSync(join(FIXTURE, name), "utf-8"));

function stageSlice(from: number, to: number): { line: Position[]; cumulative: number[] } {
  const line = roundLine(simplify(walkedLine(loadJson("route.main.geojson")).slice(from, to + 1), RDP_TOLERANCE_METERS));
  return { line, cumulative: cumulativeMeters(line) };
}

/** The whole fixture route, and the vertices of it one stage walks. */
function sectionAt(from: number, to: number, stageIndex: number): SectionContext {
  const line = walkedLine(loadJson("route.main.geojson"));
  const cumulative = cumulativeMeters(line);
  return {
    line,
    cumulative,
    stageIndex,
    fromMeters: cumulative[from],
    toMeters: cumulative[to],
    hasCuratedSacredSites: true,
  };
}

/** A synthetic line that is the whole section and the whole stage at once. */
function wholeLineIsTheStage(line: Position[]): SectionContext {
  const cumulative = cumulativeMeters(line);
  return {
    line,
    cumulative,
    stageIndex: 0,
    fromMeters: 0,
    toMeters: cumulative[cumulative.length - 1],
    hasCuratedSacredSites: true,
  };
}

const waypointsForStage = (index: number): WaypointFeature[] =>
  loadJson("waypoints.geojson").features.filter((f: WaypointFeature) => f.properties.stageIndex === index);

test("every service type the dataset carries has a mark kind", () => {
  assert.deepEqual(MARK_KIND_BY_TYPE, {
    water_source: "water",
    food: "food",
    accommodation: "bed",
    transport: "transport",
    supply: "supply",
    medical: "medical",
  });
});

test("a water source becomes a water mark with its distance off the line", () => {
  const { line, cumulative } = stageSlice(0, 10);
  const { marks } = buildMarks({ line, cumulative, waypoints: waypointsForStage(0), section: sectionAt(0, 10, 0) });

  assert.deepEqual(marks.map((m) => m.id), ["wp-fuente"]);
  assert.equal(marks[0].kind, "water");
  assert.equal(marks[0].name, "Fuente del Camino");
  assert.ok(Math.abs(marks[0].frac - 0.6) < 1e-3);
  assert.ok(Math.abs(marks[0].offLineMeters - 33.4) < 0.3);
  // The fountain's own place — the fixture puts it at [0.006, 0.0003] — not
  // the point on the line nearest to it, which a mark has no `pin` to hold.
  assert.deepEqual(marks[0].at, { lat: 0.0003, lon: 0.006 });
});

test("an off-line mark's `at` is where the place is, not the line's nearest point to it", () => {
  const { line, cumulative } = stageSlice(0, 10);
  const { marks } = buildMarks({ line, cumulative, waypoints: waypointsForStage(0), section: sectionAt(0, 10, 0) });
  const mark = marks.find((m) => m.id === "wp-fuente")!;

  const onLine = projectOnLine(line, cumulative, [mark.at.lon, mark.at.lat]);
  assert.notDeepEqual(mark.at, { lat: onLine.at[1], lon: onLine.at[0] });
});

test("a service more than 300 m off the line is dropped and named in the warnings", () => {
  const { line, cumulative } = stageSlice(0, 10);
  const { marks, dropped } = buildMarks({ line, cumulative, waypoints: waypointsForStage(0), section: sectionAt(0, 10, 0) });
  assert.equal(marks.some((m) => m.id === "wp-far-fountain"), false);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /wp-far-fountain/);
});

// The same reading on the service side — awa's mis-indexed lodging was a mark,
// not a moment, and it is the one a walker would have been sent to.
test("a service on the section line but off this stage's slice names its stale stageIndex", () => {
  const { line, cumulative } = stageSlice(0, 10);
  const sectionLine = walkedLine(loadJson("route.main.geojson"));
  const { marks, dropped } = buildMarks({
    line,
    cumulative,
    waypoints: [
      {
        id: "wp-later-inn",
        type: "Feature",
        geometry: { type: "Point", coordinates: sectionLine[35] },
        properties: { routeId: "fixture-way", type: "accommodation", name: "Later Inn", stageIndex: 0 },
      },
    ],
    section: sectionAt(0, 10, 0),
  });

  assert.deepEqual(marks, []);
  assert.equal(dropped.length, 1);
  assert.match(
    dropped[0],
    /^wp-later-inn \("Later Inn"\) is 0 m from the section's walked line, [\d.]+ km along it, and stage 0 covers [\d.]+–[\d.]+ km — its stageIndex names a stage that does not reach it, so the \d+ m is to a different stretch of the same line$/,
  );
});

test("a bed that is closed is not drawn", () => {
  const { line, cumulative } = stageSlice(30, 40);
  const waypoints = waypointsForStage(2).map((w) => ({ ...w, properties: { ...w.properties, closed: true } }));
  const { marks } = buildMarks({ line, cumulative, waypoints, section: sectionAt(30, 40, 2) });
  assert.equal(marks.some(({ kind }) => kind === "bed"), false);
});

test("a moment-type waypoint never becomes a mark", () => {
  const { line, cumulative } = stageSlice(10, 30);
  const { marks } = buildMarks({ line, cumulative, waypoints: waypointsForStage(1), section: sectionAt(10, 30, 1) });
  assert.deepEqual(marks.map((m) => m.id), ["wp-cafe"]);
  assert.equal(marks[0].kind, "food");
});

test("the last stage carries a mark of every remaining kind, ordered by frac", () => {
  const { line, cumulative } = stageSlice(30, 40);
  const { marks } = buildMarks({ line, cumulative, waypoints: waypointsForStage(2), section: sectionAt(30, 40, 2) });
  assert.deepEqual(marks.map((m) => m.kind), ["bed", "medical", "supply", "transport"]);
  assert.deepEqual(marks.map((m) => Math.round(m.frac * 10) / 10), [0.2, 0.4, 0.6, 0.8]);
});

test("a mark name is capped at eighty characters", () => {
  const line: Position[] = [[0, 0], [0.01, 0]];
  const { marks } = buildMarks({
    line,
    cumulative: cumulativeMeters(line),
    waypoints: [
      {
        id: "wp-long",
        type: "Feature",
        geometry: { type: "Point", coordinates: [0.005, 0] },
        properties: { routeId: "fixture-way", type: "food", name: "x".repeat(200), stageIndex: 0 },
      },
    ],
    section: wholeLineIsTheStage(line),
  });
  assert.equal(marks[0].name.length, MARK_NAME_MAX);
});

test("a stage over the app's mark limit keeps the ones nearest the trail", () => {
  const line: Position[] = [[0, 0], [0.01, 0]];
  const waypoints: WaypointFeature[] = Array.from({ length: MAX_MARKS + 5 }, (_, i) => ({
    id: `wp-${String(i).padStart(4, "0")}`,
    type: "Feature",
    geometry: { type: "Point", coordinates: [0.005, i * 0.0000005] },
    properties: { routeId: "fixture-way", type: "water_source", name: `f${i}`, stageIndex: 0 },
  }));

  const { marks, trimmed } = buildMarks({
    line,
    cumulative: cumulativeMeters(line),
    waypoints,
    section: wholeLineIsTheStage(line),
  });

  assert.equal(marks.length, MAX_MARKS);
  assert.equal(trimmed, 5);
  // The five farthest off the line are the five that went.
  for (const id of ["wp-0400", "wp-0401", "wp-0402", "wp-0403", "wp-0404"]) {
    assert.equal(marks.some((m) => m.id === id), false, `${id} should have been trimmed`);
  }
});

test("a waypoint with no mapped kind is skipped without a warning", () => {
  const line: Position[] = [[0, 0], [0.01, 0]];
  const { marks, dropped } = buildMarks({
    line,
    cumulative: cumulativeMeters(line),
    waypoints: [
      {
        id: "wp-sign",
        type: "Feature",
        geometry: { type: "Point", coordinates: [0.005, 0] },
        properties: { routeId: "fixture-way", type: "waymarker", name: "Arrow", stageIndex: 0 },
      },
    ],
    section: wholeLineIsTheStage(line),
  });
  assert.deepEqual(marks, []);
  assert.deepEqual(dropped, []);
});

const place = (id: string, type: string, over: Partial<WaypointFeature["properties"]> = {}): WaypointFeature => ({
  id, type: "Feature", geometry: { type: "Point", coordinates: [0.005, 0] }, properties: { type, name: id, stageIndex: 0, ...over },
});

test("the beds come from the checked list and the water from the list of safe water, where a route has them", () => {
  const waypoints = [place("old-bed", "accommodation"), place("old-tap", "water_source"), place("cafe", "food"), place("town", "town")];
  const lodging = [place("bed", "accommodation"), place("bed-in-the-next-valley", "accommodation", { offRouteMeters: 900 })];
  const services = [place("tap", "water_source"), place("shop", "supply")];
  assert.deepEqual(markedPlaces(waypoints, lodging, services).map(({ id }) => id), ["cafe", "town", "bed", "tap"]);
  assert.deepEqual(markedPlaces(waypoints).map(({ id }) => id), ["cafe", "town", "old-bed", "old-tap"]);
});

test("over the app's mark limit, hotels and cafes go before water, medicine and hostels", () => {
  const line: Position[] = [[0, 0], [0.01, 0]];
  const at = (id: string, type: string, i: number, subtype?: string): WaypointFeature =>
    ({ ...place(id, type, { subtype }), geometry: { type: "Point", coordinates: [0.005, i * 0.0000005] } });
  const waypoints = [
    ...Array.from({ length: MAX_MARKS }, (_, i) => at(`cafe-${String(i).padStart(4, "0")}`, "food", i)),
    at("far-tap", "water_source", 2000), at("far-pharmacy", "medical", 2000), at("far-albergue", "accommodation", 2000, "hostel"),
    at("far-hotel", "accommodation", 2000, "hotel"),
  ];
  const { marks, trimmed } = buildMarks({ line, cumulative: cumulativeMeters(line), waypoints, section: wholeLineIsTheStage(line) });
  const kept = new Set(marks.map(({ id }) => id));
  assert.equal(marks.length, MAX_MARKS);
  assert.equal(trimmed, 4);
  assert.deepEqual(["far-tap", "far-pharmacy", "far-albergue", "far-hotel", "cafe-0399"].map((id) => kept.has(id)), [true, true, true, false, false]);
});
