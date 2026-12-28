/**
 * How the data files are written. Indented all the way down, a third of the
 * repository was spaces, and in 1.17.0 that took a release past the 50 MB
 * above which jsDelivr refuses files it has not served before.
 */

/** A GeoJSON collection with one feature on each line, so a diff still shows which place changed. */
export function collectionText({ features, ...rest }: { features: unknown[] } & Record<string, unknown>): string {
  const head = Object.entries(rest).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`).join("");
  const lines = features.map((feature) => `    ${JSON.stringify(feature)}`).join(",\n");
  return `{\n${head}  "features": [${lines && `\n${lines}\n  `}]\n}\n`;
}
