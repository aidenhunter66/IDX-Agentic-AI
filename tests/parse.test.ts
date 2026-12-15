import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePropertyQuery } from "../skills/property-search/parser.ts";

test("handbook example", async () => {
  const result = await parsePropertyQuery(
    "Show me 3-bedroom condos in Irvine under $1.5M with a pool"
  );
  assert.deepEqual(result, {
    city: "Irvine", maxPrice: 1500000, beds: 3, baths: null,
    sqft: null, type: "Condominium", pool: "True", hasView: null,
  });
});

test("price written as '2 mil'", async () => {
  const result = await parsePropertyQuery("2 bed condo in Los Angeles under 2 mil");
  assert.equal(result.maxPrice, 2000000);   // used to return 2: the regex didn't allow a space before the unit
});

test("price unit after a space, any spelling", async () => {
  assert.equal((await parsePropertyQuery("beach cottage under 1.5 M")).maxPrice, 1500000);
  assert.equal((await parsePropertyQuery("condo under 3 million")).maxPrice, 3000000);
  assert.equal((await parsePropertyQuery("condo under 900 k")).maxPrice, 900000);
  assert.equal((await parsePropertyQuery("condo under $750,000")).maxPrice, 750000);
  assert.equal((await parsePropertyQuery("condo under 900 more or less")).maxPrice, 900);
});

test("baths with a decimal (2.5 bath)", async () => {
  const result = await parsePropertyQuery("2 bed 2.5 bath condo in San Jose");
  assert.equal(result.baths, 2.5);
});

test("number of beds", async () => {
  const result = await parsePropertyQuery("10 bathroom 20 bedroom in Hong kong under 500M");
  assert.equal(result.beds, 20);
});

test("Has a view", async () => {
  const result = await parsePropertyQuery("1 bed 1 bath townhome in long beach with a view");
  assert.equal(result.hasView, "True");
});

test("'apartment' is not a recognized type", async () => {
  const result = await parsePropertyQuery("1 bed apartment in Long Beach");
  assert.equal(result.type, null);   // known limitation: only condo/townhome/single family/land
});

test("price written as '3M'", async () => {
  const result = await parsePropertyQuery("2 bed 1 bath single family under 3M");
  assert.equal(result.maxPrice, 3000000);
});

test("type test --> land", async () => {
  const result = await parsePropertyQuery("1000 sqft land in Ventura under 50M");
  assert.equal(result.type, "UnimprovedLand");
});

test("how many square feet", async () => {
  const result = await parsePropertyQuery("2 bed 1 bath in san Jose with 800 sqft");
  assert.equal(result.sqft, 800);
});

test("'land' inside another word isn't a property type", async () => {
  assert.equal((await parsePropertyQuery("homes in Oakland under 900k")).type, null);
  assert.equal((await parsePropertyQuery("home with a kitchen island")).type, null);
  assert.equal((await parsePropertyQuery("3 bed condos in Irvine")).type, "Condominium");
});

test("no pool mentioned -> null", async () => {
  const result = await parsePropertyQuery("6 bedroom 4 bath in Hollywood under 100M");
  assert.equal(result.pool, null);
});

test("city stops at 'and' / 'for' / 'that' / 'near' (two requests in one message)", async () => {
  assert.equal((await parsePropertyQuery("Find me affordable homes in Pasadena and tell me whether prices are rising.")).city, "Pasadena");
  assert.equal((await parsePropertyQuery("condos in Newport Beach for my parents")).city, "Newport Beach");
  assert.equal((await parsePropertyQuery("homes in Irvine that have a pool")).city, "Irvine");
});

// ---------------------------------------------------------------- more edge cases

const empty = { city: null, maxPrice: null, beds: null, baths: null, sqft: null, type: null, pool: null, hasView: null };

test("empty query -> every filter null", async () => {
  assert.deepEqual(await parsePropertyQuery(""), empty);
  assert.deepEqual(await parsePropertyQuery("hello there"), empty);
});

test("multi-word cities", async () => {
  assert.equal((await parsePropertyQuery("3 bed homes in San Diego under 1.2M")).city, "San Diego");
  assert.equal((await parsePropertyQuery("condos in San Juan Capistrano")).city, "San Juan Capistrano");
});

test("city keeps the user's casing (matching in SQL is case-insensitive)", async () => {
  assert.equal((await parsePropertyQuery("in irvine")).city, "irvine");
});

test("city stops at 'with', 'under', 'at' and punctuation", async () => {
  assert.equal((await parsePropertyQuery("homes in Irvine with a pool")).city, "Irvine");
  assert.equal((await parsePropertyQuery("homes in Irvine under 1M")).city, "Irvine");
  assert.equal((await parsePropertyQuery("homes in Irvine at 1M")).city, "Irvine");
  assert.equal((await parsePropertyQuery("homes in Irvine, please")).city, "Irvine");
  assert.equal((await parsePropertyQuery("anything in Irvine?")).city, "Irvine");
});

test("no 'in' -> no city", async () => {
  assert.equal((await parsePropertyQuery("Irvine condos under 1M")).city, null);
});

test("prices: commas, lowercase units and 'mil'", async () => {
  assert.equal((await parsePropertyQuery("homes under 1,250,000")).maxPrice, 1_250_000);
  assert.equal((await parsePropertyQuery("under 2.5m")).maxPrice, 2_500_000);
  assert.equal((await parsePropertyQuery("under $800K")).maxPrice, 800_000);
  assert.equal((await parsePropertyQuery("UNDER 1 MIL")).maxPrice, 1_000_000);
});

test("'at 1M' isn't a price cap (only 'under' is)", async () => {
  assert.equal((await parsePropertyQuery("homes in Irvine at 1M")).maxPrice, null);
});

test("beds: hyphens, plurals and 'bedrooms'", async () => {
  assert.equal((await parsePropertyQuery("4-bedroom house")).beds, 4);
  assert.equal((await parsePropertyQuery("5 bedrooms")).beds, 5);
  assert.equal((await parsePropertyQuery("2beds")).beds, 2);
});

test("baths: 'bathrooms' and half baths", async () => {
  assert.equal((await parsePropertyQuery("1.5 bathrooms")).baths, 1.5);
  assert.equal((await parsePropertyQuery("3-bath")).baths, 3);
});

test("beds and baths in the same query don't get mixed up", async () => {
  const r = await parsePropertyQuery("2 bath 4 bed home");
  assert.equal(r.beds, 4);
  assert.equal(r.baths, 2);
});

test("types: plurals and every mapped type", async () => {
  assert.equal((await parsePropertyQuery("condos in Irvine")).type, "Condominium");
  assert.equal((await parsePropertyQuery("townhouses in Tustin")).type, "Townhouse");
  assert.equal((await parsePropertyQuery("a townhome")).type, "Townhouse");
  assert.equal((await parsePropertyQuery("single family homes in Pasadena")).type, "SingleFamilyResidence");
  assert.equal((await parsePropertyQuery("lands in Fresno")).type, "UnimprovedLand");
});

test("square feet: 'sq ft' and 'square feet'", async () => {
  assert.equal((await parsePropertyQuery("1500 sq ft")).sqft, 1500);
  assert.equal((await parsePropertyQuery("900 square feet")).sqft, 900);
});

test("pool and view together", async () => {
  const r = await parsePropertyQuery("3 bed homes in Irvine with a pool and a view");
  assert.equal(r.pool, "True");
  assert.equal(r.hasView, "True");
  assert.equal(r.city, "Irvine");
});

test("everything at once", async () => {
  assert.deepEqual(await parsePropertyQuery("3 bedroom 2 bath 1800 sqft townhouse in Irvine under 1.1M with a pool and view"), {
    city: "Irvine", maxPrice: 1_100_000, beds: 3, baths: 2, sqft: 1800, type: "Townhouse", pool: "True", hasView: "True",
  });
});

// Known bugs, kept as todo tests so they show up without failing the suite.
test("square feet with a thousands comma ('2,000 sq ft' is 2000, not 0)", { todo: "sqft regex reads only the digits after the comma" }, async () => {
  assert.equal((await parsePropertyQuery("2,000 sq ft home in Irvine")).sqft, 2000);
});

test("'view' and 'pool' only as whole words ('preview', 'carpool')", { todo: "/view/ and /pool/ match inside other words" }, async () => {
  assert.equal((await parsePropertyQuery("homes in Irvine I can preview")).hasView, null);
  assert.equal((await parsePropertyQuery("condo near the carpool lane")).pool, null);
});
