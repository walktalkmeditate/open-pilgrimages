import { readFileSync, writeFileSync, existsSync } from "fs";
import { lookup } from "dns/promises";
import { join } from "path";
import { byCodepoint, resolveInvokedPath } from "../cli.js";
import type { CuratedLodging, Lodging } from "./lodging.js";

const ROOT = join(import.meta.dirname, "../..");
const TIMEOUT_MS = 8_000;
const AT_ONCE = 24;

export interface Answer {
  status: number;
  finalUrl: string;
  body: string;
}

type Failure = "no such address" | "no answer";
type Verdict = "works" | "dead" | "look";

const TAKEN_OVER = new RegExp([
  "domain (name )?is for sale", "buy this domain", "dominio en venta", "dom[ií]nio [àa] venda", "売り出し中",
  "slot gacor", "situs (slot|judi)", "judi online", "slot online", "hugedomains", "sedoparking", "parkingcrew",
].join("|"), "i");
const RESELLERS = /(^|\.)(sedo|dan|afternic|hugedomains|nicsell|godaddy|above|bodis|parklogic)\.com$/;

/** The name without its ending: hosts move from .es to .com, and blogs from one country's address to another. */
const siteOf = (url: string) => new URL(url).hostname.replace(/^(www|es|en|m)\./, "").replace(/(\.[a-z]{2,3}){1,2}$/, "");

/** Only what is certainly gone is dead. A slow or refusing server may be fine tomorrow, so it keeps its link. */
export function judge(url: string, answer: Answer | Failure): Verdict {
  if (answer === "no such address") return "dead";
  if (answer === "no answer") return "works";
  if (answer.status === 404 || answer.status === 410) return "dead";
  if (answer.status >= 400) return "works";
  if (TAKEN_OVER.test(answer.body) || RESELLERS.test(new URL(answer.finalUrl).hostname)) return "dead";
  return siteOf(answer.finalUrl) === siteOf(url) ? "works" : "look";
}

async function visit(url: string): Promise<Answer | Failure> {
  for (let attempt = 1; ; attempt++) {
    try {
      await lookup(new URL(url).hostname);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTFOUND") return "no answer";
      if (attempt === 3) return "no such address";
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; open-pilgrimages/1.0; +https://github.com/walktalkmeditate/open-pilgrimages)" },
    });
    return { status: response.status, finalUrl: response.url, body: (await response.text()).slice(0, 300_000) };
  } catch {
    return "no answer";
  }
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: npm run check-lodging-links <route-id>");
  const routeDir = join(ROOT, "routes", path);
  const curatedPath = join(routeDir, "lodging.curated.json");

  const online = await visit("https://example.org/");
  if (typeof online === "string") throw new Error("No internet connection, so every site would look dead.");

  const places: Lodging[] = JSON.parse(readFileSync(join(routeDir, "lodging.geojson"), "utf-8")).features;
  const names = new Map(places.flatMap(({ properties: { contact, name } }) => (contact?.url ? [[contact.url, name] as const] : [])));
  const waiting = [...names.keys()];
  const verdicts = new Map<string, Verdict>();
  const moved: string[] = [];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let url = waiting.pop(); url; url = waiting.pop()) {
      const answer = await visit(url);
      const verdict = judge(url, answer);
      verdicts.set(url, verdict);
      if (verdict === "look" && typeof answer !== "string") moved.push(`${names.get(url)}: ${url} -> ${answer.finalUrl}`);
    }
  }));

  const dead = [...verdicts].filter(([, verdict]) => verdict === "dead").map(([url]) => url);
  const curated: CuratedLodging = existsSync(curatedPath) ? JSON.parse(readFileSync(curatedPath, "utf-8")) : { schemaVersion: "1.0.0" };
  const all = [...new Set([...(curated.deadWebsites ?? []), ...dead])].sort(byCodepoint);
  writeFileSync(curatedPath, JSON.stringify({ ...curated, deadWebsites: all }, null, 2) + "\n");

  console.log(`${path}: ${verdicts.size} websites, ${dead.length} newly dead, ${moved.length} moved`);
  for (const line of moved.sort(byCodepoint)) console.log(`  ? ${line}`);
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
