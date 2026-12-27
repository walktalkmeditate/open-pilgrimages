import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { basename, dirname, join } from "path";

/**
 * "Which directories are sections?" has one answer, and it lives here rather
 * than in whichever script happened to need it first: a section is any
 * directory with a metadata.json, and a route's variants/ subdirectory holds
 * more of them. `validate` (which polices stages, chains and drafted text)
 * and `check-drafted-diff` (the CI gate that refuses a review-less strip)
 * have to agree on that set exactly, or a section one of them walks and the
 * other does not is a section only half-checked — which is how drafted text
 * under variants/ could once have reached main unreviewed.
 */
export function findRouteDirectories(root: string): string[] {
  const dirs: string[] = [];

  function walk(dir: string) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (!statSync(full).isDirectory()) continue;
      if (existsSync(join(full, "metadata.json"))) {
        dirs.push(full);
      }
      const variantsDir = join(full, "variants");
      if (existsSync(variantsDir) && statSync(variantsDir).isDirectory()) {
        walk(variantsDir);
      }
    }
  }

  walk(join(root, "routes"));
  return dirs;
}

/** A variant's `wholeRoute`: the variant in place of its parent's first stages, and the parent's own stages after it. */
export interface WholeRoute {
  id: string;
  name: Record<string, string>;
  description: Record<string, string>;
  replacesFirstStages: number;
  /** The months the route is for, when it is not for the whole year. */
  months?: number[];
}

/** Every whole route a variant names. Its directory holds a `ways/` package for the app and nothing else. */
export function wholeRoutes(root: string): (WholeRoute & { dir: string; variantDir: string; parentDir: string })[] {
  return findRouteDirectories(root).filter((dir) => basename(dirname(dir)) === "variants").flatMap((variantDir) => {
    const { wholeRoute } = JSON.parse(readFileSync(join(variantDir, "metadata.json"), "utf-8")) as { wholeRoute?: WholeRoute };
    if (!wholeRoute) return [];
    const dir = join(root, "routes", wholeRoute.id);
    if (existsSync(join(dir, "metadata.json"))) throw new Error(`"${wholeRoute.id}" is a route of its own, so no variant can name it`);
    return [{ ...wholeRoute, dir, variantDir, parentDir: join(variantDir, "..", "..") }];
  });
}
