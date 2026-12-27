import { test } from "node:test";
import assert from "node:assert/strict";
import { judge, type Answer } from "./lodging-links.js";

const page = (over: Partial<Answer> = {}) =>
  judge("https://www.albergue.example/", { status: 200, finalUrl: "https://albergue.example/es", body: "<h1>Albergue</h1>", ...over });

test("a page that answers from its own address works", () => {
  assert.equal(page(), "works");
});

test("an address that no longer exists, or a page that is gone, is dead", () => {
  assert.equal(judge("https://gone.example/", "no such address"), "dead");
  assert.equal(page({ status: 404 }), "dead");
  assert.equal(page({ status: 410 }), "dead");
});

test("a server that is only having trouble is left alone", () => {
  assert.equal(judge("https://slow.example/", "no answer"), "works");
  for (const status of [403, 429, 500, 503]) assert.equal(page({ status }), "works");
});

test("a domain for sale, or one now selling gambling, is dead", () => {
  for (const body of ["This domain is for sale", "Dominio en venta", "Situs slot gacor hari ini", "このドメインは売り出し中です", "Buy this domain"]) {
    assert.equal(page({ body }), "dead", body);
  }
  assert.equal(page({ finalUrl: "https://sedo.com/search" }), "dead");
});

test("ordinary legal text and site-builder code are not mistaken for either", () => {
  for (const body of ["Book your time slot online", "tutela judicial efectiva", "casino de Santander a 200 m", '{"status":"Suspended"}']) {
    assert.equal(page({ body }), "works", body);
  }
});

test("a site that now sends visitors to a different address needs a person to look", () => {
  assert.equal(page({ finalUrl: "https://otherhotel.example/" }), "look");
});

test("a site that only changed its ending, or a blog its country, still works", () => {
  assert.equal(judge("http://www.hotelsanlazaro.es/", { status: 200, finalUrl: "https://hotelsanlazaro.com/", body: "" }), "works");
  assert.equal(judge("http://casadachanca.blogspot.com.es/", { status: 200, finalUrl: "http://casadachanca.blogspot.com/", body: "" }), "works");
});
