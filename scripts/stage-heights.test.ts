import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
/** The smallest rise a route counts as climbing, so the most its total can leave out. CLAUDE.md says why they differ. */
const smallestRise = (route: string) => (route.startsWith("camino-") ? 10 : 20);
/** Past this, the line's height beside a place is not the place's own. */
const BESIDE_THE_LINE_METERS = 500;

interface Anchor { coordinates: number[]; offLineMeters?: number }
interface Stage {
  name: { en: string };
  start: Anchor;
  end: Anchor;
  elevationGainMeters?: number;
  elevationLossMeters?: number;
  highPointMeters?: number;
  lowPointMeters?: number;
}

const heightOf = ({ coordinates, offLineMeters = 0 }: Anchor) => (offLineMeters > BESIDE_THE_LINE_METERS ? undefined : coordinates[2]);

function shortfalls({ start, end, elevationGainMeters: up, elevationLossMeters: down, highPointMeters: high, lowPointMeters: low }: Stage, tolerance: number): string[] {
  if (up === undefined || down === undefined || high === undefined || low === undefined) return [];
  const from = heightOf(start) ?? NaN;
  const to = heightOf(end) ?? NaN;
  const needs: Array<[string, number, number]> = [
    ["climb to its high point", high - from, up],
    ["climb from its low point", to - low, up],
    ["descent from its high point", high - to, down],
    ["descent to its low point", from - low, down],
  ];
  return needs.filter(([, needed, given]) => needed - given > tolerance)
    .map(([what, needed, given]) => `${what} takes ${needed} m, ${given} m given`);
}

test("every stage climbs and descends enough to reach its own high and low points", () => {
  const impossible = readdirSync(join(ROOT, "routes")).flatMap((route) => {
    const path = join(ROOT, "routes", route, "stages.json");
    if (!existsSync(path)) return [];
    const { stages } = JSON.parse(readFileSync(path, "utf-8")) as { stages: Stage[] };
    return stages.flatMap((stage) => shortfalls(stage, smallestRise(route)).map((what) => `${route}, ${stage.name.en}: ${what}`));
  });
  assert.deepEqual(impossible, []);
});

test("a stage whose climb cannot reach its high point is named", () => {
  const at = (meters: number) => ({ coordinates: [0, 0, meters] });
  const stage = { name: { en: "a" }, start: at(68), end: at(0), elevationGainMeters: 280, elevationLossMeters: 350, lowPointMeters: 0 };
  assert.deepEqual(shortfalls({ ...stage, highPointMeters: 350 }, 10), []);
  assert.deepEqual(shortfalls({ ...stage, highPointMeters: 400 }, 10), [
    "climb to its high point takes 332 m, 280 m given",
    "descent from its high point takes 400 m, 350 m given",
  ]);
});
