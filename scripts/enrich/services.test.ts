import { test } from "node:test";
import assert from "node:assert/strict";
import type { Position } from "../ways/types.js";
import type { OsmElement } from "./lodging.js";
import { addedServices, buildServicesQuery, dropUnsafeWater, listServices, toService } from "./services.js";

const LINE: Position[] = [[0, 42], [0.05, 42], [0.1, 42]];
const STAGES = [
  { index: 0, start: { coordinates: [0, 42] as Position }, end: { coordinates: [0.05, 42] as Position }, distanceKm: 4 },
  { index: 1, start: { coordinates: [0.05, 42] as Position }, end: { coordinates: [0.1, 42] as Position }, distanceKm: 4 },
];

const element = (tags: Record<string, string>, over: Partial<OsmElement> = {}): OsmElement =>
  ({ type: "node", id: 1, lat: 42, lon: 0.01, tags, ...over });

const kind = (tags: Record<string, string>, countries = ["ES"]) => {
  const service = toService(element(tags), "test-route", countries);
  return service && `${service.properties.type}/${service.properties.subtype}`;
};

test("one query asks for points, buildings and areas in every section", () => {
  const query = buildServicesQuery([[0, 42, 0.1, 42.1], [0.1, 42, 0.2, 42.1]]);
  assert.equal(query.match(/nwr\["shop"~/g)?.length, 2);
  assert.match(query, /out center tags;/);
});

test("a fountain is water when OSM maps it as drinking water", () => {
  assert.equal(kind({ amenity: "drinking_water" }), "water_source/fountain");
  assert.equal(kind({ amenity: "fountain", drinking_water: "yes" }), "water_source/fountain");
  assert.equal(kind({ natural: "spring", drinking_water: "yes" }), "water_source/spring");
});

test("water nobody has called safe is not listed", () => {
  const unsafe: Record<string, string>[] = [
    { drinking_water: "no" }, { drinking_water: "untreated" }, { "drinking_water:legal": "no" }, { access: "private" },
    { access: "customers" }, { disused: "yes" }, { note: "Fuera de servicio" }, { note: "Actualmente sin agua (junio 2019)" }, { note: "手水" },
    { description: "Agua non apta para o consumo humano" }, { "description:es": "Agua no potable" }, { name: "Fonte (água não potável)" },
    { note: 'marked by goverment as "no health guarantee"' }, { "removed:amenity": "yes" }, { "disused:amenity": "yes" }, { status: "closed" },
    { fixme: "Check if still working" }, { fixme: "Confirm location - possibly demolished." },
  ];
  for (const tags of unsafe) assert.equal(kind({ amenity: "drinking_water", ...tags }), null, JSON.stringify(tags));
  assert.equal(kind({ amenity: "fountain" }), null);
});

test("a mapper's note that praises or dates a fountain does not take it off the list", () => {
  const harmless: Record<string, string>[] = [
    { description: "not controlled by local authorities, but drinkable" }, { name: "Agua potable" }, { fixme: "Position approximate" },
  ];
  for (const tags of harmless) {
    assert.equal(kind({ amenity: "drinking_water", ...tags }), "water_source/fountain", JSON.stringify(tags));
  }
});

test("a building that used to be something else still counts for what it is now", () => {
  assert.equal(kind({ amenity: "atm", "disused:amenity": "bank" }), "money/atm");
  assert.equal(kind({ shop: "bakery", "disused:amenity": "bank" }), "supply/bakery");
  assert.equal(kind({ amenity: "cafe", "disused:amenity": "cafe" }), null);
  assert.equal(kind({ man_made: "water_tap", drinking_water: "yes", "disused:amenity": "drinking_water" }), null);
  assert.equal(kind({ man_made: "water_tap", drinking_water: "yes" }), "water_source/fountain");
});

test("a bar that also gives water is still a bar", () => {
  assert.equal(kind({ amenity: "bar", name: "Bar Uno", drinking_water: "yes" }), "food/bar");
  assert.equal(kind({ shop: "convenience", drinking_water: "yes" }), "supply/convenience_store");
});

test("a source that stops for part of the year says so", () => {
  const { properties } = toService(element({ amenity: "drinking_water", seasonal: "yes" }), "test-route", ["ES"])!;
  assert.equal(properties.waterReliability, "seasonal");
  const dry = toService(element({ amenity: "drinking_water", description: "En verano o épocas de sequía puede estar seca" }), "test-route", ["ES"])!;
  assert.equal(dry.properties.waterReliability, "seasonal");
});

test("a bar is a place to eat in Spain and a night out in Japan", () => {
  assert.equal(kind({ amenity: "bar" }), "food/bar");
  assert.equal(kind({ amenity: "bar" }, ["JP"]), null);
  assert.equal(kind({ amenity: "pub" }), null);
  assert.equal(kind({ amenity: "cafe" }, ["JP"]), "food/cafe");
});

test("shops that sell something to carry are listed", () => {
  assert.equal(kind({ shop: "supermarket" }), "supply/supermarket");
  assert.equal(kind({ shop: "convenience" }), "supply/convenience_store");
  assert.equal(kind({ shop: "bakery" }), "supply/bakery");
});

test("a vending machine counts for its drinks and food, not for its parking tickets", () => {
  assert.equal(kind({ amenity: "vending_machine", vending: "coffee;drinks" }), "supply/vending_machine");
  assert.equal(kind({ amenity: "vending_machine", vending: "parking_tickets" }), null);
  assert.equal(kind({ amenity: "vending_machine" }), null);
});

test("cash comes from a machine, or from a bank that is not said to lack one", () => {
  assert.equal(kind({ amenity: "atm" }), "money/atm");
  assert.equal(kind({ amenity: "bank" }), "money/atm");
  assert.equal(kind({ amenity: "bank", atm: "no" }), null);
});

test("in Japan cash for a foreign card comes from a convenience store or a post office, and not from a bank", () => {
  assert.equal(kind({ amenity: "bank", atm: "yes" }, ["JP"]), null);
  assert.equal(kind({ amenity: "post_office", name: "三角寺郵便局" }, ["JP"]), "money/atm");
  assert.equal(kind({ amenity: "post_office", name: "ヤマト運輸 丸亀営業所" }, ["JP"]), null);
  assert.equal(kind({ amenity: "post_office", name: "三津簡易郵便局" }, ["JP"]), null);
  assert.equal(kind({ amenity: "post_office", name: "三津簡易郵便局", atm: "yes" }, ["JP"]), "money/atm");
  assert.equal(kind({ amenity: "post_office" }), null);
  const shop = toService(element({ shop: "convenience", brand: "セブン-イレブン", "brand:en": "7-Eleven" }), "test-route", ["JP"])!;
  assert.equal(shop.properties.hasCash, true);
  const other = toService(element({ shop: "convenience", brand: "ローソン", "brand:en": "Lawson" }), "test-route", ["JP"])!;
  assert.ok(!("hasCash" in other.properties));
});

test("a public health center is listed, and a private specialist is not", () => {
  assert.equal(kind({ amenity: "clinic", name: "Centro de Salud de Sarria" }), "medical/health_center");
  assert.equal(kind({ amenity: "clinic", name: "Lezoko Osasun Zentroa" }), "medical/health_center");
  assert.equal(kind({ amenity: "doctors", name: "Consultorio médico" }), "medical/health_center");
  assert.equal(kind({ amenity: "clinic", name: "Aurizberriko osasun-zentroa" }), "medical/health_center");
  for (const name of ["Clínica Baviera", "Irungo Osasun Mentaleko Zentroa", "Centro de Salud Mental", "Gjøvik Hudlegesenter", "Trondheim Øyelegesenter", "Lilleaker Spesialistlegesenter"]) {
    assert.equal(kind({ amenity: "clinic", name }), null, name);
  }
  assert.equal(kind({ amenity: "clinic", name: "Centro de Salud Dental" , healthcare: "dentist" }), null);
  assert.equal(kind({ amenity: "pharmacy" }), "medical/pharmacy");
});

test("only a health center or a pharmacy carries a phone number", () => {
  const phone = (tags: Record<string, string>) =>
    toService(element({ phone: "+34 982 53 21 11", ...tags }), "test-route", ["ES"])?.properties.contact?.phone;
  assert.equal(phone({ amenity: "clinic", name: "Centro de Salud" }), "+34982532111");
  assert.equal(phone({ amenity: "restaurant", name: "Bar Uno" }), undefined);
});

test("water and food count only beside the path, and a shop or a pharmacy may be a short walk off it", () => {
  const at = (tags: Record<string, string>, meters: number, id: number) => element(tags, { id, lat: 42 + meters / 111_195 });
  const listed = listServices([
    at({ amenity: "drinking_water" }, 100, 1), at({ amenity: "drinking_water" }, 500, 2),
    at({ amenity: "pharmacy" }, 500, 3), at({ amenity: "pharmacy" }, 1500, 4),
  ], [], LINE, STAGES, "test-route", ["ES"]);
  assert.deepEqual(listed.map(({ properties }) => properties.osmId), ["node/1", "node/3"]);
});

test("the same shop mapped as a point and as a building is one shop", () => {
  const listed = listServices([
    element({ shop: "supermarket", name: "Dia" }, { id: 1 }),
    element({ shop: "supermarket", name: "Dia" }, { id: 2, type: "way", lat: undefined, lon: undefined, center: { lat: 42.0002, lon: 0.0101 } }),
    element({ amenity: "drinking_water" }, { id: 3 }), element({ amenity: "drinking_water" }, { id: 4, lon: 0.0101 }),
  ], [], LINE, STAGES, "test-route", ["ES"]);
  assert.deepEqual(listed.map(({ properties }) => properties.osmId), ["node/1", "node/3", "node/4"]);
});

test("services come in walking order with the stage and the town they stand in", () => {
  const listed = listServices([
    element({ amenity: "cafe", name: "Second" }, { id: 1, lon: 0.075 }), element({ amenity: "cafe", name: "First" }, { id: 2, lon: 0.025 }),
  ], [{ name: "Villa", kind: "village", coordinates: [0.075, 42] }], LINE, STAGES, "test-route", ["ES"]);
  assert.deepEqual(listed.map(({ properties: p }) => [p.name, p.stageIndex, p.kmFromStart, p.locality]), [["First", 0, 2, undefined], ["Second", 1, 6, "Villa"]]);
});

test("a tap in the waypoints leaves when OSM stops calling it safe, or no longer has it", () => {
  const tap = (id: number, lat = 42) => ({
    geometry: { type: "Point" as const, coordinates: [0.01, lat] as Position }, properties: { type: "water_source", name: "Unnamed", osmId: `node/${id}` },
  });
  const cafe = { ...tap(9), properties: { type: "food", name: "Bar", osmId: "node/9" } };
  const byHand = { ...tap(0), properties: { type: "water_source", name: "Fuente del Vino" } };
  const elements = [element({ amenity: "drinking_water" }, { id: 1 }), element({ amenity: "drinking_water", drinking_water: "no" }, { id: 2 })];
  const kept = dropUnsafeWater([tap(1), tap(2), tap(3), tap(4, 42.02), cafe, byHand], elements, LINE, ["ES"]);
  assert.deepEqual(kept, [tap(1), tap(4, 42.02), cafe, byHand]);
  assert.deepEqual(dropUnsafeWater([tap(5)], [element({ amenity: "cafe", name: "Bar" }, { id: 5 })], LINE, ["ES"]), []);
});

test("a town the day ends in counts as on the way, even where the mapped path passes it at a distance", () => {
  const village: Position = [0.05, 42.012];
  const stages = [{ ...STAGES[0], end: { coordinates: village } }, { ...STAGES[1], start: { coordinates: village } }];
  const at = (id: number, [lon, lat]: Position, meters: number) => element({ amenity: "cafe", name: `Bar ${id}` }, { id, lon, lat: lat + meters / 111_195 });
  const listed = listServices([at(1, village, 100), at(2, village, 900), at(3, [0.02, 42.012], 0)], [], LINE, stages, "test-route", ["ES"]);
  assert.deepEqual(listed.map(({ properties: p }) => [p.osmId, p.stageIndex, p.kmFromStart, p.offRouteMeters]), [["node/1", 1, 4, 100]]);
});

test("a place someone read about on an official page is placed like the mapped ones, and says it is not from the map", () => {
  const added = addedServices({ added: [
    { id: "rest-area", name: "Drinks machines", type: "supply", subtype: "vending_machine", coordinates: [0.02, 42.001], checkedOn: "2026-12-27", sources: ["https://example.org/"] },
  ] }, "test-route");
  const [cafe, machine] = listServices([element({ amenity: "cafe", name: "Bar" })], [], LINE, STAGES, "test-route", ["JP"], added);
  assert.equal(cafe.properties.source, "osm");
  assert.deepEqual(machine, {
    type: "Feature", id: "service-rest-area", geometry: { type: "Point", coordinates: [0.02, 42.001] },
    properties: {
      routeId: "test-route", name: "Drinks machines", type: "supply", subtype: "vending_machine", source: "curated", checkedOn: "2026-12-27",
      stageIndex: 0, kmFromStart: 1.6, offRouteMeters: 110,
    },
  });
  assert.deepEqual(addedServices({}, "test-route"), []);
});
