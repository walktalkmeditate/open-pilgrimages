import assert from "node:assert/strict";
import { test } from "node:test";
import { REFUSAL_LASTS_MS, warmCdn } from "./warm-cdn.js";

/** A CDN that answers each address from its own list, and 200 once the list is used up. */
function cdn(answers: Record<string, number[]> = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    return new Response("{}", { status: answers[url]?.shift() ?? 200 });
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
}

const waits: number[] = [];
const sleepImpl = async (ms: number) => { waits.push(ms); };

test("asks for every file once", async () => {
  const { asked, fetchImpl } = cdn();
  assert.deepEqual(await warmCdn(["/a", "/b", "/c"], { fetchImpl, sleepImpl }), []);
  assert.deepEqual(asked.sort(), ["/a", "/b", "/c"]);
});

test("asks again only for a refused file, after the refusal has run out", async () => {
  waits.length = 0;
  const { asked, fetchImpl } = cdn({ "/b": [403] });
  assert.deepEqual(await warmCdn(["/a", "/b"], { fetchImpl, sleepImpl }), []);
  assert.deepEqual(asked.filter((url) => url === "/b").length, 2);
  assert.deepEqual(asked.filter((url) => url === "/a").length, 1);
  assert.deepEqual(waits, [REFUSAL_LASTS_MS]);
});

test("names the files that never came", async () => {
  const { fetchImpl } = cdn({ "/b": [404, 404, 404, 404, 404, 404] });
  assert.deepEqual(await warmCdn(["/a", "/b"], { fetchImpl, sleepImpl }), [{ url: "/b", reason: "HTTP 404" }]);
});

test("counts a request that broke off as a file still to come", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    if (++calls === 1) throw new Error("connection reset");
    return new Response("{}");
  }) as unknown as typeof fetch;
  assert.deepEqual(await warmCdn(["/a"], { fetchImpl, sleepImpl }), []);
});
