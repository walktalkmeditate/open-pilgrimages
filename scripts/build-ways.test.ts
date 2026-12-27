import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync, rmSync, existsSync, readdirSync } from "fs";
import { join } from "path";
import { execFileSync } from "child_process";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { buildRouteWays, joinRoutes, stageFileName } from "./build-ways.js";
import type { DatasetStage } from "./ways/stage.js";
import type { WaypointFeature } from "./ways/moments.js";

const ROOT = join(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "scripts", "fixtures", "way-fixture-route");
const loadJson = (path: string) => JSON.parse(readFileSync(path, "utf-8"));
const fixture = (name: string) => loadJson(join(FIXTURE, name));

function validator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const name of ["way.schema.json", "way-route.schema.json", "way-report.schema.json"]) {
    ajv.addSchema(loadJson(join(ROOT, "schema", name)), name);
  }
  return ajv;
}

function build(overrides: { stages?: DatasetStage[]; lodging?: WaypointFeature[] } = {}) {
  const stagesFile = fixture("stages.json");
  return buildRouteWays({
    routeId: "fixture-way",
    metadata: fixture("metadata.json"),
    stages: overrides.stages ?? stagesFile.stages,
    waypoints: fixture("waypoints.geojson").features,
    lodging: overrides.lodging,
    routeGeoJson: fixture("route.main.geojson"),
    walkedLineSource: "route.main.geojson",
    hasCover: false,
  });
}

/** The fixture's stage 2 is deliberately long; this is the passing variant. */
function passingStages(): DatasetStage[] {
  const stages: DatasetStage[] = fixture("stages.json").stages;
  return stages.map((s) => (s.index === 2 ? { ...s, distanceKm: 1.1 } : s));
}

/**
 * A throwaway repo under ROOT — nested there, not in the system temp dir, so
 * node can resolve the bare "tsx" loader, the same reason build-index.test.ts
 * nests its own.
 */
function tempRepo(): string {
  const dir = mkdtempSync(join(ROOT, ".build-ways-test-"));
  cpSync(join(ROOT, "schema"), join(dir, "schema"), { recursive: true });
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(dir, "package.json"));
  mkdirSync(join(dir, "routes"), { recursive: true });
  return dir;
}

/** Copies the fixture in under `id`, with stage 2 made honest so the route emits. */
function addRoute(dir: string, id: string): string {
  const routeDir = join(dir, "routes", id);
  cpSync(FIXTURE, routeDir, { recursive: true });

  const metadataPath = join(routeDir, "metadata.json");
  writeFileSync(metadataPath, JSON.stringify({ ...loadJson(metadataPath), id }, null, 2));

  const stagesPath = join(routeDir, "stages.json");
  const stagesFile = loadJson(stagesPath);
  stagesFile.stages[2].distanceKm = 1.1;
  writeFileSync(stagesPath, JSON.stringify(stagesFile, null, 2));

  return routeDir;
}

/** Runs the build without throwing on a non-zero exit, so the test can read both. */
function runBuildWays(dir: string): { status: number; output: string } {
  try {
    const stdout = execFileSync(
      process.execPath,
      ["--import", "tsx", join(dir, "scripts", "build-ways.ts")],
      { cwd: dir, encoding: "utf-8" },
    );
    return { status: 0, output: stdout };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failure.status ?? -1, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

const EMITTED_PACKAGE = ["report.json", "route.json", "stage-00.json", "stage-01.json", "stage-02.json"];

test("a route with no stages refuses to build rather than throw a bare TypeError", () => {
  assert.throws(() => build({ stages: [] }), /fixture-way: stages\.json has no stages/);
});

test("a stages.json with no stages key at all refuses to build rather than die on a bare TypeError", () => {
  // `build` above defaults an absent override back to the fixture's own
  // stages, so this one goes straight at buildRouteWays with the undefined a
  // stages.json missing the key would actually hand it.
  assert.throws(
    () =>
      buildRouteWays({
        routeId: "fixture-way",
        metadata: fixture("metadata.json"),
        stages: undefined as unknown as DatasetStage[],
        waypoints: fixture("waypoints.geojson").features,
        routeGeoJson: fixture("route.main.geojson"),
        walkedLineSource: "route.main.geojson",
        hasCover: false,
      }),
    /fixture-way: stages\.json has no stages array to build from/,
  );
});

test("a non-contiguous stage index refuses to build rather than silently misalign the boundaries", () => {
  const stages = passingStages();
  stages[1] = { ...stages[1], index: 5 };
  assert.throws(
    () => build({ stages }),
    /fixture-way: stage 1 declares index 5; this build requires contiguous 0-based indices/,
  );
});

test("stageFileName zero-pads to two digits", () => {
  assert.equal(stageFileName(0), "stage-00.json");
  assert.equal(stageFileName(7), "stage-07.json");
  assert.equal(stageFileName(32), "stage-32.json");
});

test("a stage more than ten percent off its declared distance fails the route's build", () => {
  const result = build();
  assert.equal(result.emitted, false);
  assert.equal(result.report.gate.passed, false);
  assert.deepEqual(result.report.gate.failing, [2]);
  assert.equal(result.ways.length, 0);
});

test("the failure message names the stage and both figures", () => {
  const result = build();
  const stage = result.report.stages[2];
  assert.equal(stage.index, 2);
  assert.equal(stage.distanceKm, 0.9);
  assert.ok(Math.abs(stage.sliceKm - 1.112) < 1e-3, `${stage.sliceKm}`);
});

test("a stage that does not end where the next begins fails the route's gate, naming both places", () => {
  const stages = passingStages();
  // Half a degree of nobody's-walking between one day's end and the next
  // day's start — the shape a route stitched together from separate day
  // guides has. Every stage still measures right, because the cut runs from
  // one start anchor to the next and never consults a stage's declared end.
  stages[0] = {
    ...stages[0],
    end: { name: { en: "Wrong Turn" }, coordinates: [0.5, 0.5] },
  };

  const result = build({ stages });

  assert.equal(result.emitted, false);
  assert.equal(result.ways.length, 0);
  assert.equal(result.report.gate.passed, false);
  assert.deepEqual(result.report.gate.failing, []);
  assert.equal(result.report.gate.reasons?.length, 1);
  assert.match(
    result.report.gate.reasons![0],
    /^stage 0 ends at "Wrong Turn" but stage 1 begins at "Middle", \d+ m away$/,
  );
});

test("a route whose stages do join up carries no gate reasons at all", () => {
  const report = build({ stages: passingStages() }).report;
  assert.equal(report.gate.passed, true);
  assert.equal("reasons" in report.gate, false, "an empty reasons key would churn every report");
});

test("a route whose stages all pass the gate emits one Way per stage", () => {
  const result = build({ stages: passingStages() });
  assert.equal(result.emitted, true);
  assert.deepEqual(result.ways.map((w) => w.id), [
    "pilgrimage:fixture-way:0",
    "pilgrimage:fixture-way:1",
    "pilgrimage:fixture-way:2",
  ]);
});

test("every emitted file validates against its schema", () => {
  const ajv = validator();
  const result = build({ stages: passingStages() });
  for (const way of result.ways) {
    assert.ok(ajv.validate("way.schema.json", way), `${way.id}: ${JSON.stringify(ajv.errors)}`);
  }
  assert.ok(ajv.validate("way-route.schema.json", result.route), JSON.stringify(ajv.errors));
  assert.ok(ajv.validate("way-report.schema.json", result.report), JSON.stringify(ajv.errors));
});

test("a stage Way carries the clock, geometry, moments, marks and stage block", () => {
  const way = build({ stages: passingStages() }).ways[0];

  // No source: the app assigns it from the stage block.
  assert.equal("source" in way, false);
  assert.equal(way.title, "Start Town to Middle");
  // Deterministic: the route's own lastUpdated, never wall-clock time.
  assert.equal(way.departedAt, "2026-08-19T00:00:00Z");
  assert.deepEqual(way.route, [
    { lat: 0, lon: 0, t: 0 },
    { lat: 0, lon: 0.01, t: 10800 },
  ]);
  assert.ok(Math.abs(way.totalDistanceMeters - 1111.9) < 0.5, `${way.totalDistanceMeters}`);
  assert.equal(way.theirActiveSeconds, 10800);
  assert.deepEqual(way.moments.map((m) => m.id), ["wp-start-town", "wp-shrine", "wp-museum", "stage-end"]);
  assert.deepEqual(way.marks.map((m) => m.id), ["wp-fuente"]);
  assert.equal(way.stage.count, 3);
  assert.equal(way.stage.closing, "What did you bring that you do not need?");
});

test("a moment is written flat, the way the importer reads it", () => {
  const moment = build({ stages: passingStages() }).ways[0].moments[1];
  assert.equal(moment.id, "wp-shrine");
  assert.equal(moment.kind, "waypoint");
  assert.equal(moment.label, "Roadside Shrine");
  assert.equal(moment.icon, "building.columns");
  assert.equal(moment.sitMinutes, 5);
  assert.deepEqual(moment.pin, { lat: 0.0002, lon: 0.005 });
  // The regression this guards: Way's synthesized Codable would nest these.
  assert.equal(typeof (moment as unknown as { kind: unknown }).kind, "string");
});

test("nothing nil is written as null — the importer treats absent as absent", () => {
  const way = build({ stages: passingStages() }).ways[0];
  const text = JSON.stringify(way);
  assert.equal(text.includes("null"), false, text);
  assert.equal("tzIdentifier" in way, false, "no route's metadata carries a time zone");
  assert.equal("weather" in way, false);
  assert.equal("expires" in way, false);
});

test("the report counts moments, marks, and what was dropped", () => {
  const report = build({ stages: passingStages() }).report;
  assert.deepEqual(report.stages.map((s) => s.moments), [4, 5, 2]);
  assert.deepEqual(report.stages.map((s) => s.momentsBeyondEnds), [2, 3, 0]);
  // The bed 220 m into the last stage stands in the town where the day before ends, so both days carry it.
  assert.deepEqual(report.stages.map((s) => s.marks), [1, 2, 4]);
  assert.deepEqual(report.stages[1].dropped.length, 1);
  assert.deepEqual(report.stages[0].dropped.length, 1);
  assert.deepEqual(report.stages.map((s) => s.marksTrimmed), [0, 0, 0]);
  assert.equal(report.walkedLine.source, "route.main.geojson");
  assert.equal(report.walkedLine.points, 41);
});

test("a waypoint with no stageIndex matches no stage and is named in the route-level dropped list", () => {
  const report = build({ stages: passingStages() }).report;
  assert.equal(report.dropped.length, 1);
  assert.match(report.dropped[0], /wp-orphan-shrine/);
  assert.match(report.dropped[0], /no stageIndex/);
  // Never silently absorbed into a stage's own count either.
  assert.equal(report.stages.every((s) => !s.dropped.some((d) => d.includes("wp-orphan-shrine"))), true);
});

test("the report flags coverage without gating on it", () => {
  const report = build({ stages: passingStages() }).report;
  assert.equal(report.gate.passed, true);
  // Two of three stages carry a place beyond their own ends, so not sparse.
  assert.equal(report.places.sparse, false);
  assert.equal(report.places.stagesWithMomentBeyondEnds, 2);
  assert.equal(report.places.halfOfStages, 2);
  assert.ok(Math.abs(report.places.placesPerStage - 1.7) < 0.05, `${report.places.placesPerStage}`);
});

test("the build is deterministic — the same inputs give byte-identical output", () => {
  assert.equal(
    JSON.stringify(build({ stages: passingStages() })),
    JSON.stringify(build({ stages: passingStages() })),
  );
});

test("running build-ways.ts as a CLI writes a package and a report", () => {
  // Nested inside the repo root so node can resolve the bare "tsx" loader,
  // the same reason build-index.test.ts nests its temp repo.
  const dir = mkdtempSync(join(ROOT, ".build-ways-test-"));
  try {
    mkdirSync(join(dir, "routes"), { recursive: true });
    cpSync(FIXTURE, join(dir, "routes", "fixture-way"), { recursive: true });
    cpSync(join(ROOT, "schema"), join(dir, "schema"), { recursive: true });
    cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(dir, "package.json"));

    // Make the fixture's third stage honest so the package is emitted.
    const stagesPath = join(dir, "routes", "fixture-way", "stages.json");
    const stagesFile = loadJson(stagesPath);
    stagesFile.stages[2].distanceKm = 1.1;
    writeFileSync(stagesPath, JSON.stringify(stagesFile, null, 2));

    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", join(dir, "scripts", "build-ways.ts")],
      { cwd: dir, encoding: "utf-8" },
    );

    assert.match(output, /fixture-way: 3 stage\(s\), listed/);
    const waysDir = join(dir, "routes", "fixture-way", "ways");
    assert.deepEqual(readdirSync(waysDir).sort(), [
      "report.json", "route.json", "stage-00.json", "stage-01.json", "stage-02.json",
    ]);
    assert.equal(loadJson(join(waysDir, "stage-00.json")).id, "pilgrimage:fixture-way:0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing route leaves a report behind but no package", () => {
  const dir = mkdtempSync(join(ROOT, ".build-ways-test-"));
  try {
    mkdirSync(join(dir, "routes"), { recursive: true });
    cpSync(FIXTURE, join(dir, "routes", "fixture-way"), { recursive: true });
    cpSync(join(ROOT, "schema"), join(dir, "schema"), { recursive: true });
    cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(dir, "package.json"));

    // The fixture's stage 2 is 23.6% long as committed. A coverage failure is
    // reported, not fatal — an unfinished dataset is not a broken build.
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", join(dir, "scripts", "build-ways.ts")],
      { cwd: dir, encoding: "utf-8" },
    );

    assert.match(output, /fixture-way: no package — 1 stage\(s\) outside the gate/);
    assert.match(output, /stage 2 \("Bend to End Town"\): the walked line measures 1\.11 km against a declared 0\.9 km/);

    const waysDir = join(dir, "routes", "fixture-way", "ways");
    assert.deepEqual(readdirSync(waysDir), ["report.json"]);
    assert.equal(existsSync(join(waysDir, "route.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a route whose stages.json has no stages array fails by name and leaves the other routes built", () => {
  const dir = tempRepo();
  try {
    addRoute(dir, "aaa-broken");
    addRoute(dir, "zzz-good");

    // The key itself goes missing — a hand-edit, or a fetch that wrote {}.
    const stagesPath = join(dir, "routes", "aaa-broken", "stages.json");
    const stagesFile = loadJson(stagesPath);
    delete stagesFile.stages;
    writeFileSync(stagesPath, JSON.stringify(stagesFile, null, 2));

    const { status, output } = runBuildWays(dir);

    assert.equal(status, 1);
    assert.match(output, /aaa-broken: stages\.json has no stages array/);
    // The route after it in the alphabet still built: a per-route throw used
    // to leave the loop entirely, after the failing route's own package had
    // already been deleted and before any later route was even looked at.
    assert.deepEqual(readdirSync(join(dir, "routes", "zzz-good", "ways")).sort(), EMITTED_PACKAGE);
    assert.equal(existsSync(join(dir, "routes", "aaa-broken", "ways")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a metadata.json with no string id fails that route by name, rather than writing \"undefined\" into every id", () => {
  const dir = tempRepo();
  try {
    addRoute(dir, "aaa-broken");
    addRoute(dir, "zzz-good");

    const metadataPath = join(dir, "routes", "aaa-broken", "metadata.json");
    const metadata = loadJson(metadataPath);
    delete metadata.id;
    writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));

    const { status, output } = runBuildWays(dir);

    assert.equal(status, 1);
    assert.match(output, /aaa-broken: metadata\.json has no string "id"/);
    assert.deepEqual(readdirSync(join(dir, "routes", "zzz-good", "ways")).sort(), EMITTED_PACKAGE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a route that loses an input file leaves no stale package behind", () => {
  const dir = mkdtempSync(join(ROOT, ".build-ways-test-"));
  try {
    mkdirSync(join(dir, "routes"), { recursive: true });
    cpSync(FIXTURE, join(dir, "routes", "fixture-way"), { recursive: true });
    cpSync(join(ROOT, "schema"), join(dir, "schema"), { recursive: true });
    cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(dir, "package.json"));

    const stagesPath = join(dir, "routes", "fixture-way", "stages.json");
    const stagesFile = loadJson(stagesPath);
    stagesFile.stages[2].distanceKm = 1.1;
    writeFileSync(stagesPath, JSON.stringify(stagesFile, null, 2));

    const runBuildWays = () =>
      execFileSync(process.execPath, ["--import", "tsx", join(dir, "scripts", "build-ways.ts")], {
        cwd: dir,
        encoding: "utf-8",
      });

    runBuildWays();
    const waysDir = join(dir, "routes", "fixture-way", "ways");
    assert.deepEqual(readdirSync(waysDir).sort(), [
      "report.json", "route.json", "stage-00.json", "stage-01.json", "stage-02.json",
    ]);

    // The route loses an input between builds — a re-fetch that dropped a
    // file, say. The earlier build's package must not survive this one.
    rmSync(join(dir, "routes", "fixture-way", "waypoints.geojson"));
    runBuildWays();
    assert.equal(existsSync(waysDir), false, "a skipped route must not keep a stale package");

    execFileSync(process.execPath, ["--import", "tsx", join(dir, "scripts", "build-index.ts")], {
      cwd: dir,
      encoding: "utf-8",
    });
    const index = loadJson(join(dir, "index.json"));
    const entry = index.routes.find((r: { id: string }) => r.id === "fixture-way");
    assert.equal(entry?.ways, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stage whose anchors land on one point fails the gate and emits nothing", () => {
  const result = build({
    stages: [
      {
        index: 0,
        name: { en: "There and back" },
        start: { name: { en: "Ryōzen-ji" }, coordinates: [0, 0] },
        end: { name: { en: "Ryōzen-ji again" }, coordinates: [0, 0] },
        distanceKm: 1.1,
      },
    ],
  });

  assert.equal(result.emitted, false);
  assert.equal(result.report.gate.passed, false);
  assert.match(
    (result.report.gate.reasons ?? []).join("\n"),
    /both anchors land on the same point of the walked line/,
  );
  assert.match((result.report.gate.reasons ?? []).join("\n"), /Ryōzen-ji/);
  assert.equal(result.ways.length, 0);
});

test("a stall names the boundary that would not leave room", () => {
  // One mis-pinned anchor — stage 1's start, put at the line's far end —
  // stalls stage 1 and every stage after it. Both stalls used to say only
  // "both anchors land on the same point", which is true of both and names
  // neither the anchor that put them there nor where on the line it landed.
  const result = build({
    stages: [
      {
        index: 0,
        name: { en: "Start to the end" },
        start: { name: { en: "Ryōzen-ji" }, coordinates: [0, 0] },
        end: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
        distanceKm: 4.4,
      },
      {
        index: 1,
        name: { en: "Backwards" },
        start: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
        end: { name: { en: "Middle Village" }, coordinates: [0.01, 0] },
        distanceKm: 1.1,
      },
      {
        index: 2,
        name: { en: "Backwards again" },
        start: { name: { en: "Middle Village" }, coordinates: [0.01, 0] },
        end: { name: { en: "Corner Hamlet" }, coordinates: [0.02, 0.01] },
        distanceKm: 1.1,
      },
    ],
  });

  const reasons = result.report.gate.reasons ?? [];
  assert.equal(reasons.length, 2);
  assert.match(reasons[0], /stage 1 runs from "End Town" to "Middle Village"/);
  assert.match(reasons[0], /vertex 40 of 40/);
  // Every anchor here sits exactly on the line: nothing is mis-mapped, the
  // boundaries simply ran out of line to advance along.
  assert.match(reasons[0], /"End Town" is 0 m off the line \(snap\)/);
  assert.match(reasons[0], /"Middle Village" is 0 m off the line \(proportional\)/);
  assert.match(reasons[1], /stage 2 runs from "Middle Village" to "Corner Hamlet"/);
  assert.match(reasons[1], /"Corner Hamlet" is 0 m off the line \(proportional\)/);
});

test("coverage counts the route's stages, not the ones that survived the cut", () => {
  const result = build({
    stages: [
      {
        index: 0,
        name: { en: "Start to the end" },
        start: { name: { en: "Ryōzen-ji" }, coordinates: [0, 0] },
        end: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
        distanceKm: 4.4,
      },
      {
        index: 1,
        name: { en: "Backwards" },
        start: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
        end: { name: { en: "Middle Village" }, coordinates: [0.01, 0] },
        distanceKm: 1.1,
      },
      {
        index: 2,
        name: { en: "Backwards again" },
        start: { name: { en: "Middle Village" }, coordinates: [0.01, 0] },
        end: { name: { en: "Corner Hamlet" }, coordinates: [0.02, 0.01] },
        distanceKm: 1.1,
      },
    ],
  });

  // Two of the three stages stalled and were skipped, so report.stages holds
  // one row. Coverage still describes the route: half of three is two.
  assert.deepEqual(result.report.stages.map((s) => s.index), [0]);
  assert.equal(result.report.places.halfOfStages, 2);
});

test("a stage's declared offLineMeters reaches stageBoundaries through build-ways, not just geo.ts's own unit test", () => {
  // The middle anchor sits ~4.4 km off the fixture line — the shape a
  // declaring anchor takes — and declares that figure on its own `start`.
  // geo.test.ts already pins stageBoundaries' half of this; this test pins
  // that build-ways.ts actually threads stages.json's declaration through to
  // it. Strip the wiring at build-ways.ts:118-122 and this anchor loses its
  // declaration on the way in, falls back to the 500 m default radius, and
  // mode flips to "proportional" — a change geo.test.ts cannot see because it
  // calls stageBoundaries directly.
  const stages: DatasetStage[] = [
    {
      index: 0,
      name: { en: "Start to Ferry Landing" },
      start: { name: { en: "Start Town" }, coordinates: [0, 0] },
      end: { name: { en: "Ferry Landing" }, coordinates: [0.02, -0.04] },
      distanceKm: 1.1,
    },
    {
      index: 1,
      name: { en: "Ferry Landing to Bend" },
      start: { name: { en: "Ferry Landing" }, coordinates: [0.02, -0.04], offLineMeters: 4448 },
      end: { name: { en: "Bend" }, coordinates: [0.02, 0.01] },
      distanceKm: 2.2,
    },
    {
      index: 2,
      name: { en: "Bend to End Town" },
      start: { name: { en: "Bend" }, coordinates: [0.02, 0.01] },
      end: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
      distanceKm: 1.1,
    },
  ];

  const result = build({ stages });

  assert.equal(result.report.stages.find((s) => s.index === 1)?.boundaryMode, "snap");
});

test("a declaration written only on the earlier stage's end still lifts the boundary between them", () => {
  // Same anchor and figure as the wiring test above, but the declaration
  // moves to stage 0's `end` instead of stage 1's `start` — the other side of
  // the same seam. stages.json happens to write both sides for every
  // declaring pair today, but nothing requires that; a boundary must take the
  // declaration from either anchor of the pair it sits between; otherwise a
  // declaration written only on a non-final `end` is dropped and this anchor
  // falls back to "proportional" with no signal that anything changed.
  const stages: DatasetStage[] = [
    {
      index: 0,
      name: { en: "Start to Ferry Landing" },
      start: { name: { en: "Start Town" }, coordinates: [0, 0] },
      end: { name: { en: "Ferry Landing" }, coordinates: [0.02, -0.04], offLineMeters: 4448 },
      distanceKm: 1.1,
    },
    {
      index: 1,
      name: { en: "Ferry Landing to Bend" },
      start: { name: { en: "Ferry Landing" }, coordinates: [0.02, -0.04] },
      end: { name: { en: "Bend" }, coordinates: [0.02, 0.01] },
      distanceKm: 2.2,
    },
    {
      index: 2,
      name: { en: "Bend to End Town" },
      start: { name: { en: "Bend" }, coordinates: [0.02, 0.01] },
      end: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
      distanceKm: 1.1,
    },
  ];

  const result = build({ stages });

  assert.equal(result.report.stages.find((s) => s.index === 1)?.boundaryMode, "snap");
});

test("a stalled stage is skipped alone; its neighbor still cuts and reports", () => {
  const result = build({
    stages: [
      {
        index: 0,
        name: { en: "There and back" },
        start: { name: { en: "Ryōzen-ji" }, coordinates: [0, 0] },
        end: { name: { en: "Ryōzen-ji again" }, coordinates: [0, 0] },
        distanceKm: 1.1,
      },
      {
        index: 1,
        name: { en: "Ryōzen-ji to End Town" },
        start: { name: { en: "Ryōzen-ji again" }, coordinates: [0, 0] },
        end: { name: { en: "End Town" }, coordinates: [0.02, 0.02] },
        distanceKm: 4.2,
      },
    ],
  });

  assert.equal(result.emitted, false);
  assert.equal(result.report.gate.passed, false);
  assert.match((result.report.gate.reasons ?? []).join("\n"), /stage 0 runs from "Ryōzen-ji"/);
  assert.equal(result.ways.length, 0);
  assert.deepEqual(
    result.report.stages.map((s) => s.index),
    [1],
  );
});

test("a day shows the beds of the town it ends in, though the next day starts among them", () => {
  const stages = passingStages();
  const [lon, lat] = stages[0].end.coordinates;
  const bed = (id: string, north: number): WaypointFeature => ({
    id, type: "Feature", geometry: { type: "Point", coordinates: [lon, lat + north / 111_195] },
    properties: { type: "accommodation", subtype: "hostel", name: id, stageIndex: 1, offRouteMeters: north },
  });
  const { ways } = build({ stages, lodging: [bed("in-the-square", 100), bed("across-the-fields", 290 + 100)] });
  const beds = (stage: number) => ways[stage].marks.filter(({ kind }) => kind === "bed").map(({ id }) => id);
  assert.deepEqual(beds(0), ["in-the-square"]);
  assert.deepEqual(beds(1), ["in-the-square"]);
});

/** A one-day road that leaves from the fixture's first town and reaches "Middle" another way. */
const DETOUR = { type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [0.005, -0.002], [0.01, 0]] } };
const place = (id: string, type: string, stageIndex: number, coordinates: [number, number]): WaypointFeature =>
  ({ id, type: "Feature", geometry: { type: "Point", coordinates }, properties: { type, name: id, stageIndex, offRouteMeters: 0 } });
const mapped = (id: string, type: string, lon: number, osmId = id): WaypointFeature => {
  const feature = place(id, type, 0, [lon, -0.0018]);
  return { ...feature, properties: { ...feature.properties, osmId } };
};
const detourStage = (): DatasetStage => ({ ...passingStages()[0], name: { en: "Start Town to Middle by the river" }, distanceKm: 1.2 });

test("a side road and the rest of its parent make one walk", () => {
  const joined = joinRoutes(
    { stages: [detourStage()], line: DETOUR.geometry.coordinates as [number, number][], waypoints: [mapped("river-cafe", "food", 0.005)], services: [mapped("river-cafe-again", "food", 0.005, "river-cafe"), mapped("river-bar", "food", 0.006), mapped("river-cash", "money", 0.006)], lodging: [place("inn", "accommodation", 0, [0.01, 0.0002])] },
    {
      stages: passingStages(), line: [[0, 0], [0.01, 0], [0.02, 0], [0.02, 0.01], [0.02, 0.02]], waypoints: fixture("waypoints.geojson").features,
      lodging: [place("inn", "accommodation", 1, [0.01, 0.0002]), place("high-hut", "accommodation", 0, [0.005, 0])],
    },
    1,
  );
  const { ways, route, emitted } = buildRouteWays({
    ...joined, routeId: "fixture-winter", metadata: fixture("metadata.json"), walkedLineSource: "route.main.geojson", hasCover: false,
  });

  assert.equal(emitted, true);
  assert.deepEqual(route.stages.map(({ index, name }) => [index, name]), [[0, "Start Town to Middle by the river"], [1, "Middle to Bend"], [2, "Bend to End Town"]]);
  assert.deepEqual(ways.map(({ id, stage }) => [id, stage.count]), [0, 1, 2].map((i) => [`pilgrimage:fixture-winter:${i}`, 3]));
  const marks = (stage: number) => ways[stage].marks.map(({ id }) => id);
  assert.deepEqual(marks(0), ["river-cafe", "river-bar", "inn"]);
  assert.deepEqual(marks(1), ["inn", "wp-cafe"]);
});

test("a variant that names a whole route gets that package too, and loses it with the name", () => {
  const dir = tempRepo();
  try {
    const parent = addRoute(dir, "fixture-way");
    const variant = join(parent, "variants", "river");
    const writeVariant = (wholeRoute?: object) => {
      mkdirSync(variant, { recursive: true });
      const write = (name: string, value: object) => writeFileSync(join(variant, name), JSON.stringify(value));
      write("metadata.json", { ...fixture("metadata.json"), id: "river", parentRouteId: "fixture-way", wholeRoute });
      write("stages.json", { stages: [detourStage()] });
      write("route.geojson", { type: "FeatureCollection", features: [DETOUR] });
      write("waypoints.geojson", { type: "FeatureCollection", features: [] });
    };
    const ways = join(dir, "routes", "fixture-winter", "ways");

    writeVariant({ id: "fixture-winter", name: { en: "Fixture, winter" }, description: { en: "By the river." }, replacesFirstStages: 1 });
    assert.equal(runBuildWays(dir).status, 0);
    assert.deepEqual(readdirSync(ways).sort(), EMITTED_PACKAGE);
    const card = loadJson(join(ways, "route.json"));
    assert.deepEqual([card.id, card.name, card.summary, card.stageCount], ["fixture-winter", "Fixture, winter", "By the river.", 3]);

    writeVariant();
    assert.equal(runBuildWays(dir).status, 0);
    assert.equal(existsSync(ways), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("both days show the bus stop of the town where the side road ends", () => {
  const bus = (stageIndex: number) => place("bus", "transport", stageIndex, [0.01, 0.0002]);
  const { waypoints } = joinRoutes(
    { stages: [detourStage()], line: [[0, 0], [0.01, 0]], waypoints: [bus(0)] },
    { stages: passingStages(), line: [[0, 0], [0.01, 0], [0.02, 0], [0.02, 0.01], [0.02, 0.02]], waypoints: [bus(1)] },
    1,
  );
  assert.deepEqual(waypoints.map(({ id, properties }) => [id, properties.stageIndex]), [["bus", 0], ["bus", 1]]);
});

test("a route for the winter leaves out a bed that is shut for most of it", () => {
  const bed = (id: string, openMonths?: number[]): WaypointFeature => {
    const feature = place(id, "accommodation", 0, [0.005, 0]);
    return { ...feature, properties: { ...feature.properties, ...(openMonths && { seasonalAvailability: { openMonths } }) } };
  };
  const beds = [bed("all-year", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), bed("says-nothing"), bed("closed-in-january", [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), bed("easter-to-october", [3, 4, 5, 6, 7, 8, 9, 10])];
  const parts = { stages: passingStages(), line: [[0, 0], [0.01, 0], [0.02, 0], [0.02, 0.01], [0.02, 0.02]] as [number, number][], waypoints: [] };
  const listed = (months?: number[]) => joinRoutes({ ...parts, stages: [detourStage()], lodging: beds }, parts, 1, months).lodging.map(({ id }) => id);
  assert.deepEqual(listed([11, 12, 1, 2, 3]), ["all-year", "says-nothing", "closed-in-january"]);
  assert.equal(listed().length, 4);
});
