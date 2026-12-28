import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { collectionText } from "./data-text.js";

const ROOT = join(import.meta.dirname, "..");
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf-8" }).split("\0").filter(Boolean);

describe("how data files are written", () => {
  const collection = {
    type: "FeatureCollection",
    generatedBy: "a script",
    features: [
      { type: "Feature", id: "a", geometry: { type: "Point", coordinates: [-1.2, 43.1] }, properties: { name: "Fuente\nvieja" } },
      { type: "Feature", id: "b", geometry: { type: "LineString", coordinates: [[-1.2, 43.1], [-1.3, 43.2]] }, properties: {} },
    ],
  };

  it("gives each place a line of its own, so a change to one shows as one line", () => {
    const text = collectionText(collection);
    assert.equal(text.split("\n").filter((line) => line.includes('"Feature"')).length, 2);
    assert.deepEqual(JSON.parse(text), collection);
    assert.ok(text.endsWith("}\n"));
  });

  it("writes an empty collection", () => {
    assert.deepEqual(JSON.parse(collectionText({ type: "FeatureCollection", features: [] })), { type: "FeatureCollection", features: [] });
  });
});

describe("what a release weighs", () => {
  /** Past 50 MB jsDelivr can no longer fall back to the whole release, and refuses files it has not served before. */
  const CDN_LIMIT_MB = 50;

  it("stays under the CDN's limit, with room for the next one", () => {
    const megabytes = tracked.reduce((sum, path) => sum + (statSync(join(ROOT, path), { throwIfNoEntry: false })?.size ?? 0), 0) / 1_000_000;
    assert.ok(megabytes < CDN_LIMIT_MB * 0.95, `the repository holds ${megabytes.toFixed(1)} MB`);
  });

  it("is not made of spaces: every collection has a line for each place", () => {
    const spread = tracked.filter((path) => path.startsWith("routes/") && path.endsWith(".geojson") && existsSync(join(ROOT, path))).filter((path) => {
      const text = readFileSync(join(ROOT, path), "utf-8");
      return text !== collectionText(JSON.parse(text));
    });
    assert.deepEqual(spread, []);
  });
});
