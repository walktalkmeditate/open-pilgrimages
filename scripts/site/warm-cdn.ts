import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { resolveInvokedPath } from "../cli.js";
import { CDN_REPO_BASE } from "./cdn.js";

/**
 * Asks jsDelivr for every data file of a release, once, right after it ships.
 *
 * jsDelivr fetches a file from GitHub the first time anyone asks and then
 * keeps it for good. That first fetch can fail: in 1.18.0 it did for five of
 * the 208 files the app downloads, and each answered 403 for the next minute.
 * Whoever asks first should be this script and not a walker.
 */
const ROOT = join(import.meta.dirname, "..", "..");
const USER_AGENT = "open-pilgrimages-warm-cdn/1.0 (+https://github.com/walktalkmeditate/open-pilgrimages)";
const AT_ONCE = 8;
const ROUNDS = 4;
const TIMEOUT_MS = 30_000;
/** jsDelivr caches a refusal for 60 seconds. */
export const REFUSAL_LASTS_MS = 65_000;

export interface Missing {
  url: string;
  reason: string;
}

interface Options {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

async function ask(url: string, fetchImpl: typeof fetch): Promise<Missing | undefined> {
  try {
    const response = await fetchImpl(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await response.arrayBuffer();
    return response.status === 200 ? undefined : { url, reason: `HTTP ${response.status}` };
  } catch (error) {
    return { url, reason: error instanceof Error ? error.message : String(error) };
  }
}

async function askAll(urls: string[], fetchImpl: typeof fetch): Promise<Missing[]> {
  const waiting = [...urls];
  const missing: Missing[] = [];
  const worker = async () => {
    for (let url = waiting.shift(); url !== undefined; url = waiting.shift()) {
      const failed = await ask(url, fetchImpl);
      if (failed) missing.push(failed);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return missing;
}

/** What is still missing after a few rounds: nothing, when all is well. */
export async function warmCdn(urls: string[], options: Options = {}): Promise<Missing[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let missing = await askAll(urls, fetchImpl);
  for (let round = 1; round < ROUNDS && missing.length > 0; round++) {
    console.log(`  ${missing.length} not served yet, asking again in ${REFUSAL_LASTS_MS / 1000} seconds`);
    await sleepImpl(REFUSAL_LASTS_MS);
    missing = await askAll(missing.map(({ url }) => url), fetchImpl);
  }
  return missing;
}

async function main(): Promise<void> {
  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as { version: string };
  const tag = process.argv[2] ?? `v${version}`;
  const paths = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", tag, "index.json", "routes"], { cwd: ROOT, encoding: "utf-8" })
    .split("\0").filter(Boolean);
  console.log(`Asking jsDelivr for the ${paths.length} data files of ${tag}`);

  const missing = await warmCdn(paths.map((path) => `${CDN_REPO_BASE}@${tag}/${path}`));
  for (const { url, reason } of missing) console.error(`  FAIL  ${url}: ${reason}`);
  console.log(`${paths.length - missing.length}/${paths.length} served.`);
  if (missing.length > 0) process.exit(1);
}

if (import.meta.filename === resolveInvokedPath(process.argv[1])) {
  main();
}
