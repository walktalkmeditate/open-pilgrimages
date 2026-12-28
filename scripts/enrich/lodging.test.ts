import { test } from "node:test";
import assert from "node:assert/strict";
import type { Position } from "../ways/types.js";
import {
  addedLodging, applyCurated, buildLodgingQuery, cacheKey, fetchLodging, fetchSettlements, hostOf, inheritCurated, listLodging,
  mergeDuplicates, openMonths, placeAlong, sectionBoxes, sectionsFor, syncWaypoints, toLodging, walkBetween, type Lodging, type OsmElement,
} from "./lodging.js";

const LINE: Position[] = [[0, 42], [0.05, 42], [0.1, 42]];
const STAGES = [
  { index: 0, start: { coordinates: [0, 42] as Position }, end: { coordinates: [0.05, 42] as Position }, distanceKm: 4 },
  { index: 1, start: { coordinates: [0.05, 42] as Position }, end: { coordinates: [0.1, 42] as Position }, distanceKm: 4 },
];

function element(tags: Record<string, string>, over: Partial<OsmElement> = {}): OsmElement {
  return { type: "node", id: 1, lat: 42, lon: 0.01, tags: { tourism: "hostel", name: "Albergue Uno", ...tags }, ...over };
}

function lodging(tags: Record<string, string>, over: Partial<OsmElement> = {}): Lodging {
  const found = toLodging(element(tags, over), "test-route");
  assert.ok(found);
  return found;
}

test("one query asks for points, buildings and areas in every section", () => {
  const query = buildLodgingQuery([[0, 42, 0.1, 42.1], [0.1, 42, 0.2, 42.1]]);
  assert.equal(query.match(/nwr\["tourism"~/g)?.length, 2);
  assert.match(query, /out center tags;/);
});

test("the section boxes together cover the whole line with the margin around it", () => {
  const boxes = sectionBoxes(LINE, 2, 1000);
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0][0] < -0.01 && boxes[1][2] > 0.11);
  assert.ok(boxes[0][2] >= boxes[1][0]);
});

test("a longer line is asked about in more sections", () => {
  assert.equal(sectionsFor(764_000), 24);
  assert.equal(sectionsFor(36_000), 2);
  assert.equal(sectionsFor(5_000), 1);
});

test("a failed fetch is not swallowed", async () => {
  await assert.rejects(fetchLodging(LINE, "test-route", async () => { throw new Error("Overpass API 504"); }), /504/);
});

test("a national phone number gets its country's code when the route has one country", () => {
  const phone = (countries: string[], number: string) =>
    toLodging(element({ phone: number }), "test-route", countries)?.properties.contact?.phone;
  assert.equal(phone(["JP"], "088-689-0012"), "+81886890012");
  assert.equal(phone(["JP"], "090-1234-5678"), "+819012345678");
  assert.equal(phone(["ES"], "942 86 01 52"), "+34942860152");
  assert.equal(phone(["NO"], "61 26 46 50"), "+4761264650");
  assert.equal(phone(["PT", "ES"], "258 821 482"), undefined);
});

test("a Japanese toll-free number is left out, since it cannot be dialed from abroad", () => {
  assert.equal(toLodging(element({ phone: "0120-123-456" }), "test-route", ["JP"])?.properties.contact, undefined);
});

test("a number that is the wrong length for its country is left out", () => {
  assert.equal(toLodging(element({ phone: "942 86 01" }), "test-route", ["ES"])?.properties.contact, undefined);
});

test("an international number that is the wrong length for its country gives way to the next one", () => {
  const phone = (tags: Record<string, string>) => lodging(tags).properties.contact?.phone;
  assert.equal(phone({ phone: "+34 663 644 95", "contact:mobile": "+34 600904703" }), "+34600904703");
  assert.equal(phone({ phone: "+35196436366" }), undefined);
  assert.equal(phone({ phone: "+351 309 750 135" }), "+351309750135");
  assert.equal(phone({ phone: "+81 88 689 0012" }), "+81886890012");
  assert.equal(phone({ phone: "+81 90 1234 5678" }), "+819012345678");
  assert.equal(phone({ phone: "+33 5 59 37 28 21" }), "+33559372821");
});

test("contact details carry the first phone and the website, and never an email", () => {
  const { properties } = lodging({
    "contact:phone": "+34 948 76 00 31;+34 657866361",
    website: "https://example.org/",
    email: "host@example.org",
  });
  assert.deepEqual(properties.contact, { phone: "+34948760031", url: "https://example.org/" });
  assert.doesNotMatch(JSON.stringify(properties), /host@example/);
});

test("a phone without a country code is left out", () => {
  assert.equal(lodging({ phone: "948 76 00 31" }).properties.contact, undefined);
});

test("beds and rooms are whole numbers or absent", () => {
  const { properties } = lodging({ beds: "40", rooms: "3-5" });
  assert.equal(properties.capacity, 40);
  assert.ok(!("rooms" in properties));
});

test("a fact OSM does not hold is absent", () => {
  const { properties } = lodging({});
  for (const key of ["contact", "capacity", "rooms", "host", "hours", "seasonalAvailability", "amenities", "reservable", "checkedOn"]) {
    assert.ok(!(key in properties), key);
  }
});

test("a building's center is its position", () => {
  const place = lodging({}, { type: "way", lat: undefined, lon: undefined, center: { lat: 42.001, lon: 0.02 } });
  assert.deepEqual(place.geometry.coordinates, [0.02, 42.001]);
  assert.equal(place.properties.osmId, "way/1");
});

test("a place with no name, and a tourist apartment, are not listed", () => {
  assert.equal(toLodging({ ...element({}), tags: { tourism: "hostel" } }, "test-route"), null);
  assert.equal(toLodging(element({ tourism: "apartment" }), "test-route"), null);
});

test("a place OSM gives two names is listed under the first", () => {
  assert.equal(lodging({ name: "Albergue Peregrinos;Casa del Santo" }).properties.name, "Albergue Peregrinos");
});

test("a plain season gives the months the place is open on any day of", () => {
  assert.deepEqual(openMonths("Mar-Oct"), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(openMonths("Apr 15-Jun 15 14:30-22:00"), [4, 5, 6]);
  assert.deepEqual(openMonths("Mar 01- Nov 01: 08:30-21:30"), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("a season that crosses New Year keeps both ends", () => {
  assert.deepEqual(openMonths("Dec-Feb"), [1, 2, 12]);
});

test("hours that name no single season give no months", () => {
  assert.equal(openMonths("12:00-22:00"), undefined);
  assert.equal(openMonths("Jan-Dec 12:00-22:00; Feb off"), undefined);
  assert.equal(openMonths("Mar-May, Sep-Oct"), undefined);
});

test("the host is read from an albergue's name before its operator type", () => {
  assert.equal(hostOf({ tourism: "hostel", name: "Albergue Municipal de Nájera", "operator:type": "private" }), "municipal");
  assert.equal(hostOf({ tourism: "hostel", name: "Albergue parroquial San Juan" }), "parish");
  assert.equal(hostOf({ tourism: "hostel", name: "Albergue Uno", "operator:type": "private" }), "private");
  assert.equal(hostOf({ tourism: "hostel", name: "Albergue Uno" }), undefined);
});

test("a place takes its stage and its distance in the stages' own kilometres", () => {
  const [first, second] = placeAlong(
    [lodging({}, { lon: 0.025 }), lodging({}, { id: 2, lon: 0.075 })], LINE, STAGES, []);
  assert.equal(first.properties.stageIndex, 0);
  assert.equal(first.properties.kmFromStart, 2);
  assert.equal(second.properties.stageIndex, 1);
  assert.equal(second.properties.kmFromStart, 6);
});

test("a place says how far off the road it stands, and past 1 km is dropped", () => {
  const placed = placeAlong(
    [lodging({}, { lat: 42.005 }), lodging({}, { id: 2, lat: 42.02 })], LINE, STAGES, []);
  assert.equal(placed.length, 1);
  assert.equal(placed[0].properties.offRouteMeters, 560);
});

test("a place is named for the settlement it stands in, not a nearer hamlet's reach", () => {
  const settlements = [
    { name: "Ciudad", kind: "city", coordinates: [0.03, 42] as Position },
    { name: "Aldea", kind: "hamlet", coordinates: [0.03, 42.012] as Position },
  ];
  const [placed] = placeAlong([lodging({}, { lon: 0.03, lat: 42.002 })], LINE, STAGES, settlements);
  assert.equal(placed.properties.locality, "Ciudad");
});

test("two different hostels next door to each other are both kept", () => {
  assert.equal(mergeDuplicates([lodging({}), lodging({ name: "Albergue Dos" }, { id: 2 })]).length, 2);
});

test("a hotel and an albergue sharing a name are both kept", () => {
  const pair = [lodging({ name: "Hotel Jakue", tourism: "hotel" }), lodging({ name: "Albergue Jakue" }, { id: 2 })];
  assert.equal(mergeDuplicates(pair).length, 2);
});

test("one place mapped as a point and a building becomes the fuller record", () => {
  const merged = mergeDuplicates([
    lodging({ name: "Albergue Santa Clara" }),
    lodging({ name: "Santa Clara", beds: "20" }, { type: "way", id: 2 }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].properties.osmId, "way/2");
});

test("two places with the same generic name in different villages are both kept", () => {
  const generic = { name: "Albergue de Peregrinos" };
  assert.equal(mergeDuplicates([lodging(generic), lodging(generic, { id: 2, lon: 0.05 })]).length, 2);
});

test("a hand-checked fact wins over the OSM one", () => {
  const { places } = applyCurated([lodging({ beds: "20" })], { places: { "node/1": { set: { capacity: 32, checkedOn: "2026-12-26" } } } });
  assert.equal(places[0].properties.capacity, 32);
  assert.equal(places[0].properties.checkedOn, "2026-12-26");
});

const kindOfPlace = (tourism: string, name: string) => toLodging(element({ tourism, name }), "test-route")?.properties.subtype;

test("a place that calls itself an albergue or a hostel is a hostel, whatever its mapper chose", () => {
  assert.equal(kindOfPlace("hotel", "Albergue de Peregrinos"), "hostel");
  assert.equal(kindOfPlace("hotel", "Erromesen aterpetxea"), "hostel");
  assert.equal(kindOfPlace("guest_house", "Bilbao Central Hostel"), "hostel");
});

test("a Spanish hostal or a pension rents rooms, so it is a guesthouse and not a hostel", () => {
  assert.equal(kindOfPlace("hostel", "Hostal Lar"), "guesthouse");
  assert.equal(kindOfPlace("hostel", "Pensión Sarasate"), "guesthouse");
  assert.equal(kindOfPlace("hostel", "Pensão Favorita"), "guesthouse");
});

test("a place that calls itself a hotel is not a hostel", () => {
  assert.equal(kindOfPlace("hostel", "Hotel Álvaro"), "hotel");
});

test("a name that promises both bunks and rooms, or neither, keeps the mapped kind", () => {
  assert.equal(kindOfPlace("hostel", "Albergue-Hostal Haizea"), "hostel");
  assert.equal(kindOfPlace("hotel", "Hotel y Albergue El Congreso"), "hotel");
  assert.equal(kindOfPlace("hostel", "Beilari"), "hostel");
});

test("a hand-checked name decides the kind too, unless the kind was checked as well", () => {
  const kindWith = (entry: object) =>
    applyCurated([lodging({ tourism: "guest_house", name: "宇和島ユースホステル" })], { places: { "node/1": entry } }).places[0].properties.subtype;
  assert.equal(kindWith({ name: "Uwajima Youth Hostel" }), "hostel");
  assert.equal(kindWith({ name: "Uwajima Youth Hostel", set: { subtype: "guesthouse" } }), "guesthouse");
});

test("a place does not close because an old entry for it did", () => {
  const reopened = lodging({}, { id: 1 });
  const old = lodging({}, { id: 2 });
  Object.assign(old.properties, { closed: true, notice: "Closed since 2020." });
  const [merged] = mergeDuplicates([reopened, old], new Set([reopened.id]));
  assert.deepEqual([merged.properties.closed, merged.properties.notice], [undefined, undefined]);
});

test("a hidden place is not listed", () => {
  assert.equal(applyCurated([lodging({})], { places: { "node/1": { hide: true } } }).places.length, 0);
});

type Bed = { type: string; name: string; subtype: string; osmId: string; [key: string]: unknown };

const bed = (over: Partial<Bed> = {}, at: Position = [0.01, 42]) => ({
  id: "wp-osm-accommodation-node1",
  geometry: { type: "Point" as const, coordinates: at },
  properties: { type: "accommodation", name: "Old Name", subtype: "hostel", icon: "hostel", osmId: "node/1", ...over } as Bed,
});

test("a bed by the route that is not on the lodging list leaves the waypoints", () => {
  assert.deepEqual(syncWaypoints([bed()], [], LINE, {}), []);
});

test("a bed beyond the lodging list's reach stays among the waypoints", () => {
  const far = bed({}, [0.01, 42.05]);
  assert.deepEqual(syncWaypoints([far], [], LINE, {}), [far]);
});

test("a hidden bed leaves the waypoints however far off it stands", () => {
  assert.deepEqual(syncWaypoints([bed({}, [0.01, 42.05])], [], LINE, { places: { "node/1": { hide: true } } }), []);
});

test("a waypoint that is not a bed is left alone", () => {
  const bar = bed({ type: "food", name: "Bar" });
  assert.deepEqual(syncWaypoints([bar], [lodging({})], LINE, {}), [bar]);
});

test("a bed among the waypoints takes the name, kind and hours the lodging list gives it", () => {
  const listed = lodging({ name: "New Name", tourism: "guest_house", opening_hours: "Apr-Oct" });
  const [{ properties }] = syncWaypoints([bed({ hours: "Mar-Nov" })], [listed], LINE, {});
  assert.deepEqual(
    [properties.name, properties.subtype, properties.icon, properties.hours],
    ["New Name", "guesthouse", "guesthouse", "Apr-Oct"],
  );
});

test("hours the lodging list no longer gives are not left among the waypoints", () => {
  assert.equal("hours" in syncWaypoints([bed({ hours: "Mar-Nov" })], [lodging({})], LINE, {})[0].properties, false);
});

test("a waypoint keeps its name only when that is the listed place's own Japanese name", () => {
  const nameAfter = (name: string, nameLocalized: Record<string, string>) => {
    const listed = lodging({ name: "New Name" });
    listed.properties.nameLocalized = nameLocalized;
    return syncWaypoints([bed({ name })], [listed], LINE, {})[0].properties.name;
  };
  assert.equal(nameAfter("民宿くもも", { ja: "民宿くもも" }), "民宿くもも");
  assert.equal(nameAfter("Erromesen aterpetxea", { eu: "Erromesen aterpetxea" }), "New Name");
});

test("a closure on the lodging list is marked on the waypoint, and lifted with it", () => {
  const listed = lodging({});
  listed.properties.closed = true;
  const [shut] = syncWaypoints([bed()], [listed], LINE, {});
  assert.equal(shut.properties.closed, true);
  assert.equal("closed" in syncWaypoints([shut], [lodging({})], LINE, {})[0].properties, false);
});

test("a bed that OSM now maps under another id follows it there, and keeps its place in the walking order", () => {
  const moved = lodging({}, { type: "way", id: 9, lat: undefined, lon: undefined, center: { lat: 42.0001, lon: 0.0101 } });
  Object.assign(moved.properties, { stageIndex: 0, kmFromStart: 0.9 });
  const [followed] = syncWaypoints([bed({ name: "Albergue Uno", kmFromStart: 0.8 })], [moved], LINE, {});
  assert.deepEqual(
    [followed.id, followed.properties.osmId, followed.properties.kmFromStart, followed.geometry.coordinates],
    ["wp-osm-accommodation-way9", "way/9", 0.8, [0.0101, 42.0001]],
  );
});

test("a bed is not listed twice when both its old and its new id are waypoints", () => {
  const moved = lodging({}, { id: 9 });
  const both = [bed({ name: "Albergue Uno" }), bed({ name: "Albergue Uno", osmId: "node/9" })];
  assert.deepEqual(syncWaypoints(both, [moved], LINE, {}).map(({ properties }) => properties.osmId), ["node/9"]);
});

test("a hand-checked entry whose place has left OSM is reported", () => {
  assert.deepEqual(applyCurated([lodging({})], { places: { "node/9": { set: { capacity: 4 } } } }).unmatched, ["node/9"]);
});

test("a website mapped with accented letters is written as a valid address", () => {
  assert.equal(lodging({ website: "http://www.halsetløkka.no/" }).properties.contact?.url, "http://www.xn--halsetlkka-6cb.no/");
  assert.equal(lodging({ website: "https://aviles.es/pedro-solís" }).properties.contact?.url, "https://aviles.es/pedro-sol%C3%ADs");
});

test("the first of several websites is the one given", () => {
  assert.equal(lodging({ website: "https://ut.no/hytte/10792;https://frich.no/" }).properties.contact?.url, "https://ut.no/hytte/10792");
  assert.equal(lodging({ website: "https://example.org/room?lang=es;id=42" }).properties.contact?.url, "https://example.org/room?lang=es;id=42");
  assert.equal(lodging({ website: "frich.no; https://frich.no/" }).properties.contact?.url, "https://frich.no/");
});

test("a website that is already valid stays as it was mapped", () => {
  assert.equal(lodging({ website: "https://example.org" }).properties.contact?.url, "https://example.org");
});

test("a website that no longer works is left out and the phone stays", () => {
  const place = lodging({ phone: "+34948760031", website: "http://gone.example/" });
  const { places } = applyCurated([place], { deadWebsites: ["http://gone.example/"] });
  assert.deepEqual(places[0].properties.contact, { phone: "+34948760031" });
});

test("a place whose only contact was a dead website has no contact", () => {
  const { places } = applyCurated([lodging({ website: "http://gone.example/" })], { deadWebsites: ["http://gone.example/"] });
  assert.ok(!("contact" in places[0].properties));
});

test("a place OSM lacks is added as a curated one", () => {
  const [place] = addedLodging({
    added: [{
      id: "albergue-nuevo", name: "Albergue Nuevo", subtype: "hostel", coordinates: [0.02, 42],
      facts: { capacity: 14, checkedOn: "2026-12-26" }, sources: ["https://example.org/"],
    }],
  }, "test-route");
  assert.equal(place.id, "lodging-albergue-nuevo");
  assert.equal(place.properties.source, "curated");
  assert.equal(place.properties.capacity, 14);
  assert.ok(!("osmId" in place.properties));
});

test("a place OSM marks as closed, abandoned or disused is not listed", () => {
  const shut: Record<string, string>[] = [
    { opening_hours: "closed" }, { opening_hours: "off" }, { abandoned: "yes" }, { disused: "yes" },
    { "disused:tourism": "hostel" },
  ];
  for (const tags of shut) assert.equal(toLodging(element(tags), "test-route"), null, JSON.stringify(tags));
});

test("an open emergency shelter is not a place to stay", () => {
  assert.equal(toLodging(element({ tourism: "wilderness_hut" }), "test-route"), null);
});

test("a plain mobile number is a phone", () => {
  assert.deepEqual(lodging({ mobile: "+34 609 658 158" }).properties.contact, { phone: "+34609658158" });
});

test("the host is also read from who operates an albergue", () => {
  const host = (operator: string, name = "Albergue Uno") => hostOf({ tourism: "hostel", name, operator });
  assert.equal(host("Municipal"), "municipal");
  assert.equal(host("Junta Vecinal de El Acebo"), "municipal");
  assert.equal(host("Parroquia de San Miguel"), "parish");
  assert.equal(host("Xunta de Galicia", "Albergue Municipal de Arzúa"), "public");
  assert.equal(host("Junta de Freguesia de Rubiães"), "municipal");
  assert.equal(host("", "Albergue Paroquial São João da Cruz dos Caminhos"), "parish");
});

test("an albergue and a hostal sharing a name are both kept when OSM calls both hostels", () => {
  const pair = [lodging({ name: "Albergue Puente Fitero" }), lodging({ name: "Hostal Puente Fitero" }, { id: 2 })];
  assert.equal(mergeDuplicates(pair).length, 2);
});

test("a merged place keeps the facts only its other record holds", () => {
  const [merged] = mergeDuplicates([
    lodging({ website: "https://example.org/" }),
    lodging({ phone: "+34948760031", beds: "20", rooms: "2" }, { type: "way", id: 2 }),
  ]);
  assert.equal(merged.properties.capacity, 20);
  assert.deepEqual(merged.properties.contact, { url: "https://example.org/", phone: "+34948760031" });
});

test("a merged place never pairs one record's hours with another's season", () => {
  const [merged] = mergeDuplicates([
    lodging({ opening_hours: "Mar-Oct" }),
    lodging({ opening_hours: "12:00-22:00", beds: "20", rooms: "2", phone: "+34948760031" }, { type: "way", id: 2 }),
  ]);
  assert.equal(merged.properties.hours, "12:00-22:00");
  assert.ok(!("seasonalAvailability" in merged.properties));
});

const TWINS = [
  element({}, { id: 1 }),
  element({ beds: "20", rooms: "2", phone: "+34948760031" }, { id: 2 }),
];

test("hiding a duplicate never takes the real place with it", () => {
  const { places } = listLodging(TWINS, [], LINE, STAGES, { places: { "node/2": { hide: true } } }, "test-route");
  assert.deepEqual(places.map(({ properties }) => properties.osmId), ["node/1"]);
});

test("a hand-checked fact survives a merge with a fuller record", () => {
  const curated = { places: { "node/1": { set: { capacity: 14, checkedOn: "2026-12-26" } } } };
  const { places, unmatched } = listLodging(TWINS, [], LINE, STAGES, curated, "test-route");
  assert.equal(places.length, 1);
  assert.equal(places[0].properties.capacity, 14);
  assert.deepEqual(unmatched, []);
});

test("towns are looked for as far out as their names reach", async () => {
  let asked = "";
  await fetchSettlements(LINE, "test-route", async (query) => { asked = query; return { elements: [] }; });
  const [, south] = asked.match(/\((-?[\d.]+),/)!;
  assert.ok(Number(south) < 42 - 4500 / 111_000);
});

test("a changed query is never answered from the old one's cache", () => {
  assert.notEqual(cacheKey("lodging-test-1of2", "a"), cacheKey("lodging-test-1of2", "b"));
  assert.equal(cacheKey("lodging-test-1of2", "a"), cacheKey("lodging-test-1of2", "a"));
});

test("the walk between stage towns leaves out side branches stitched into the same line", () => {
  const east: Position[] = [[0, 42], [0.004, 42], [0.008, 42], [0.012, 42]];
  const branch: Position[] = [[0.004, 42.05], [0.004, 42.045], [0.004, 42.04]];
  const { line } = walkBetween([...branch, ...east], [[0, 42], [0.012, 42]]);
  assert.deepEqual(line, east);
});

test("a stage the line does not connect is refused", () => {
  assert.throws(() => walkBetween([[0, 42], [0.004, 42], [1, 42], [1.004, 42]], [[0, 42], [1.004, 42]]), /no connected path/);
});

test("a mountain hut nobody can call or book is a shelter, not lodging", () => {
  assert.equal(toLodging(element({ tourism: "alpine_hut" }), "test-route"), null);
  assert.ok(toLodging(element({ tourism: "alpine_hut", website: "https://example.org/" }), "test-route"));
  assert.ok(toLodging(element({ tourism: "alpine_hut", beds: "12" }), "test-route"));
});

test("one place mapped twice under exactly the same name is one place, whatever each record calls it", () => {
  const pair = [
    lodging({ name: "Txiki Polit", tourism: "hotel" }),
    lodging({ name: "Txiki Polit", phone: "+34943835357" }, { id: 2 }),
  ];
  assert.equal(mergeDuplicates(pair).length, 1);
});

test("a campsite and the hostel on it are both kept", () => {
  const pair = [lodging({ name: "Gran Camping Zarautz", tourism: "camp_site" }), lodging({ name: "Gran Camping Zarautz" }, { id: 2 })];
  assert.equal(mergeDuplicates(pair).length, 2);
});

test("a place outside every town's reach takes the name of the quarter it stands in", () => {
  const settlements = [
    { name: "Chikatsuyu", kind: "quarter", coordinates: [0.03, 42.003] as Position },
    { name: "Tanabe", kind: "city", coordinates: [0.09, 42] as Position },
  ];
  const localityAt = (lon: number) => placeAlong([lodging({}, { lon })], LINE, STAGES, settlements)[0].properties.locality;
  assert.equal(localityAt(0.03), "Chikatsuyu");
  assert.equal(localityAt(0.05), "Tanabe");
});

test("a Japanese name is given in Latin letters where OSM has them", () => {
  assert.equal(lodging({ name: "ホテル昴", "name:ja-Latn": "Hotel Subaru" }).properties.name, "Hotel Subaru");
  assert.equal(lodging({ name: "ホテル昴", "name:ja_rm": "Hoteru Subaru" }).properties.name, "Hoteru Subaru");
  assert.equal(lodging({ name: "ホテル昴", "name:ja-Latn": "Hoteru", "name:en": "Hotel Subaru" }).properties.name, "Hotel Subaru");
});

test("a place added by hand keeps its place in the list however far off the road it stands", () => {
  const curated = { added: [{ id: "yunomine", name: "Yunomine Inn", subtype: "guesthouse", coordinates: [0.05, 42.025] as Position, facts: {}, sources: [] }] };
  const { places } = listLodging([], [], LINE, STAGES, curated, "test-route");
  assert.equal(places.length, 1);
  assert.equal(places[0].properties.offRouteMeters, 2780);
});

test("a place added by hand gives way to the same one once OSM has it, and keeps its checked facts", () => {
  const curated = { added: [{ id: "uno", name: "Albergue Uno", subtype: "hostel", coordinates: [0.01, 42] as Position, facts: { capacity: 14 }, sources: [] }] };
  const { places } = listLodging([element({ beds: "20", phone: "+34948760031" })], [], LINE, STAGES, curated, "test-route");
  assert.equal(places.length, 1);
  assert.equal(places[0].properties.capacity, 14);
  assert.equal(places[0].properties.contact?.phone, "+34948760031");
});

test("a hand-given name replaces one in a script the reader may not know, which stays beside it", () => {
  const place = lodging({ name: "ホテル昴" });
  const { places } = applyCurated([place], { places: { "node/1": { name: "Hotel Subaru" } } });
  assert.equal(places[0].properties.name, "Hotel Subaru");
  assert.deepEqual(places[0].properties.nameLocalized, { ja: "ホテル昴" });
});

test("a season given by hand becomes months like any other", () => {
  const [place] = addedLodging({
    added: [{ id: "a", name: "A", subtype: "hostel", coordinates: [0, 42], facts: { hours: "Jun-Sep" }, sources: [] }],
  }, "test-route");
  assert.deepEqual(place.properties.seasonalAvailability, { openMonths: [6, 7, 8, 9] });
});

test("the last bed before a hand-checked stretch says when it was checked", () => {
  const stretches = [
    { after: "node/1", checkedOn: "2026-12-26", note: "Nothing until Dos", sources: ["https://example.org/"] },
    { after: "tres", checkedOn: "2026-12-25", note: "Nothing after Tres", sources: ["https://example.org/"] },
  ];
  const added = [{ id: "tres", name: "Albergue Tres", subtype: "hostel", coordinates: [0.05, 42] as Position, facts: {}, sources: [] }];
  const found = [element({}), element({ name: "Albergue Dos" }, { id: 2, lon: 0.03 })];
  const { places } = listLodging(found, [], LINE, STAGES, { stretches, added }, "test-route");
  assert.deepEqual(places.map(({ properties }) => properties.nextBedCheckedOn), ["2026-12-26", undefined, "2026-12-25"]);
});

test("a checked stretch whose last bed is no longer listed is reported", () => {
  const stretches = [{ after: "node/9", checkedOn: "2026-12-26", note: "Nothing until Dos", sources: ["https://example.org/"] }];
  assert.deepEqual(listLodging([element({})], [], LINE, STAGES, { stretches }, "test-route").unmatched, ["node/9"]);
});

test("a dead website goes even where a person had written it in", () => {
  const curated = {
    deadWebsites: ["http://gone.example/"],
    places: { "node/1": { set: { contact: { phone: "+34948760031", url: "http://gone.example/" }, checkedOn: "2026-12-26" } } },
    added: [{ id: "dos", name: "Albergue Dos", subtype: "hostel", coordinates: [0.03, 42] as Position, facts: { contact: { url: "http://gone.example/" } }, sources: [] }],
  };
  const { places } = listLodging([element({})], [], LINE, STAGES, curated, "test-route");
  assert.deepEqual(places.map(({ properties }) => properties.contact), [{ phone: "+34948760031" }, undefined]);
});

test("a walk that ends across a ferry reaches its last town", () => {
  const quay: Position = [0.012, 42];
  const { line, legs } = walkBetween([[0, 42], [0.006, 42], quay], [[0, 42], [0.006, 42], [0.06, 42]]);
  assert.deepEqual(line.slice(-2), [quay, [0.06, 42]]);
  assert.equal(Math.round(legs[1] / 100), 45);
});

test("a walk whose mapped path ends far short of its last town stops the build", () => {
  assert.throws(() => walkBetween([[0, 42], [0.006, 42], [0.012, 42]], [[0, 42], [0.2, 42]]), /15\.\d km from any mapped path/);
});

test("a stage town with no path near it stops the build", () => {
  assert.throws(() => walkBetween([[0, 42], [0.006, 42], [0.012, 42]], [[0, 42], [0.006, 42.05], [0.012, 42]]), /5\.6 km from any mapped path/);
});

test("a town whose name OSM has only in its own script can be given one a visitor can read", () => {
  const settlements = [{ name: "長浜", kind: "town", coordinates: [0.01, 42] as Position }];
  const { places } = listLodging([element({})], settlements, LINE, STAGES, { localities: { 長浜: "Nagahama" } }, "test-route");
  assert.equal(places[0].properties.locality, "Nagahama");
});

const HAMLET = { name: "A Trabanca", kind: "hamlet", coordinates: [0.01, 42] as Position };
const townOf = (tags: Record<string, string>, settlements: Parameters<typeof listLodging>[1], curated = {}) =>
  listLodging([element(tags)], settlements, LINE, STAGES, curated, "test-route").places[0].properties.locality;

test("a hostel named after its town is filed there, not under the hamlet beside it", () => {
  const padron = { name: "Padrón", kind: "town", coordinates: [0.015, 42] as Position };
  assert.equal(townOf({ name: "Albergue de Peregrinos de Padrón" }, [HAMLET, padron]), "Padrón");
  assert.equal(townOf({ name: "Albergue Uno" }, [HAMLET, padron]), "A Trabanca");
});

test("a town in the name counts in either of its languages, and only within its reach", () => {
  const grado = (lon: number) => ({ name: "Grau / Grado", kind: "town", coordinates: [lon, 42] as Position });
  assert.equal(townOf({ name: "Albergue de Grado" }, [HAMLET, grado(0.03)]), "Grau / Grado");
  assert.equal(townOf({ name: "Albergue de Grado" }, [HAMLET, grado(0.09)]), "A Trabanca");
});

test("a town keeps a place that is named after a hamlet nearby", () => {
  const grado = { name: "Grado", kind: "town", coordinates: [0.01, 42] as Position };
  const quintana = { name: "La Quintana", kind: "hamlet", coordinates: [0.015, 42] as Position };
  assert.equal(townOf({ name: "Albergue La Quintana" }, [grado, quintana]), "Grado");
});

test("a campsite stays under the hamlet it lies in, not the town it is named after", () => {
  const ribadesella = { name: "Ribadesella", kind: "town", coordinates: [0.03, 42] as Position };
  assert.equal(townOf({ name: "Camping Ribadesella", tourism: "camp_site" }, [HAMLET, ribadesella]), "A Trabanca");
});

test("a hamlet whose own name holds the shorter one keeps its places", () => {
  const abaixo = { name: "Gontán de Abaixo", kind: "hamlet", coordinates: [0.01, 42] as Position };
  const gontan = { name: "Gontán", kind: "hamlet", coordinates: [0.012, 42] as Position };
  assert.equal(townOf({ name: "Albergue de Gontán" }, [abaixo, gontan]), "Gontán de Abaixo");
});

test("a town someone wrote down by hand wins over the map", () => {
  assert.equal(townOf({}, [HAMLET], { places: { "node/1": { set: { locality: "Neda" } } } }), "Neda");
});

test("a side route knows what was checked on its parent, and its own facts win", () => {
  const added = (id: string, lon: number) => ({ id, name: id, subtype: "hostel", coordinates: [lon, 42] as Position, facts: {}, sources: [] });
  const parent = {
    places: { "node/1": { hide: true }, "node/2": { set: { capacity: 4 } } }, added: [added("in-the-shared-town", 0.01), added("a-hundred-km-on", 1.2)],
    localities: { "町": "Machi" }, deadWebsites: ["https://dead.example/"], stretches: [{ after: "node/1", checkedOn: "2026-12-26", note: "", sources: [] }],
  };
  const own = { places: { "node/2": { set: { capacity: 6 } } }, added: [added("in-the-valley", 0.05)] };
  const curated = inheritCurated(own, parent, LINE);
  assert.deepEqual(curated.places, { "node/1": { hide: true }, "node/2": { set: { capacity: 6 } } });
  assert.deepEqual(curated.added?.map(({ id }) => id), ["in-the-valley", "in-the-shared-town"]);
  assert.deepEqual([curated.localities, curated.deadWebsites, curated.stretches], [{ "町": "Machi" }, ["https://dead.example/"], undefined]);
});
