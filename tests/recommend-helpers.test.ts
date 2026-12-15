// Offline edge cases for the recommendation score and reference parsing
// (src/recommend.ts) and the market median (src/market.ts). No queries run.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { similarityScore, parseReference } from "../src/recommend.ts";
import { median } from "../src/market.ts";
import { closePool } from "../src/db.ts";

after(closePool);

const none = { price: null, beds: null, city: null, sqft: null };

// ---------------------------------------------------------------- similarityScore

test("score: semantic half is similarity x 40, rounded to 2 decimals", () => {
  assert.equal(similarityScore(none, none, 0.5), 20);
  assert.equal(similarityScore(none, none, 0.123456), 4.94);
  assert.equal(similarityScore(none, none, 1 / 3), 13.33);
});

test("score: negative similarity lowers the score", () => {
  assert.equal(similarityScore(none, none, -0.25), -10);
});

test("score: price difference is symmetric (cheaper or pricier scores the same)", () => {
  const t = { ...none, price: 1_000_000 };
  for (const d of [10_000, 100_000, 200_000, 400_000]) {
    assert.equal(similarityScore(t, { ...none, price: 1_000_000 + d }, 0), similarityScore(t, { ...none, price: 1_000_000 - d }, 0), `±${d}`);
  }
});

test("score: tier edges are exclusive (exactly 50K/150K/300K drops a tier)", () => {
  const t = { ...none, price: 500_000 };
  assert.equal(similarityScore(t, { ...none, price: 550_000 }, 0), 12);
  assert.equal(similarityScore(t, { ...none, price: 650_000 }, 0), 5);
  assert.equal(similarityScore(t, { ...none, price: 800_000 }, 0), 0);
  assert.equal(similarityScore(t, { ...none, price: 549_999 }, 0), 20);
});

test("score: sqft edges are exclusive (exactly 300 -> 5, exactly 700 -> 0)", () => {
  const t = { ...none, sqft: 1000 };
  assert.equal(similarityScore(t, { ...none, sqft: 1299 }, 0), 10);
  assert.equal(similarityScore(t, { ...none, sqft: 1300 }, 0), 5);
  assert.equal(similarityScore(t, { ...none, sqft: 1699 }, 0), 5);
  assert.equal(similarityScore(t, { ...none, sqft: 1700 }, 0), 0);
  assert.equal(similarityScore(t, { ...none, sqft: 700 }, 0), 5);
});

test("score: city match is exact (case matters, as the database is consistent)", () => {
  assert.equal(similarityScore({ ...none, city: "Irvine" }, { ...none, city: "Irvine" }, 0), 15);
  assert.equal(similarityScore({ ...none, city: "Irvine" }, { ...none, city: "irvine" }, 0), 0);
  assert.equal(similarityScore({ ...none, city: "Irvine" }, { ...none, city: null }, 0), 0);
});

test("score: a known target vs a candidate missing everything earns only the semantic part", () => {
  const t = { price: 1e6, beds: 3, city: "Irvine", sqft: 1500 };
  assert.equal(similarityScore(t, none, 0.8), 32);
  assert.equal(similarityScore(none, t, 0.8), 32);
});

test("score: 0 beds (studio) matches 0 beds", () => {
  assert.equal(similarityScore({ ...none, beds: 0 }, { ...none, beds: 0 }, 0), 15);
});

test("score: structured part is never more than 60", () => {
  const t = { price: 1e6, beds: 3, city: "Irvine", sqft: 1500 };
  assert.equal(similarityScore(t, t, 0), 60);
});

// ---------------------------------------------------------------- parseReference

test("parseReference: '#N' and spoken numbers", () => {
  assert.deepEqual(parseReference("#3"), { kind: "number", n: 3 });
  assert.deepEqual(parseReference("similar to #10"), { kind: "number", n: 10 });
  assert.deepEqual(parseReference("homes like the 2nd one"), { kind: "number", n: 2 });
  assert.deepEqual(parseReference("more like number 4"), { kind: "number", n: 4 });
  assert.deepEqual(parseReference("like no. 5"), { kind: "number", n: 5 });
  assert.deepEqual(parseReference("show me homes similar to #1"), { kind: "number", n: 1 });
  assert.deepEqual(parseReference("similar to that 3rd listing"), { kind: "number", n: 3 });
  assert.deepEqual(parseReference("  #7  "), { kind: "number", n: 7 });
});

test("parseReference: 7+ digits anywhere is an MLS number", () => {
  assert.deepEqual(parseReference("similar to MLS 12345678"), { kind: "mls", mls: "12345678" });
  assert.deepEqual(parseReference("like 1234567"), { kind: "mls", mls: "1234567" });
  assert.deepEqual(parseReference("homes like OC24123456"), { kind: "address", address: "OC24123456", city: null });
});

test("parseReference: addresses, with the city after a comma and the ZIP dropped", () => {
  assert.deepEqual(parseReference("similar to 123 Main St, Irvine 92618"), { kind: "address", address: "123 Main St", city: "Irvine" });
  assert.deepEqual(parseReference("homes like 742 Evergreen Terrace"), { kind: "address", address: "742 Evergreen Terrace", city: null });
  assert.deepEqual(parseReference("435 8th Street, Hermosa Beach"), { kind: "address", address: "435 8th Street", city: "Hermosa Beach" });
});

test("parseReference: nothing usable -> null", () => {
  assert.equal(parseReference(""), null);
  assert.equal(parseReference("#"), null);
  assert.equal(parseReference("similar to 123"), null);
  assert.equal(parseReference("   "), null);
});

// ---------------------------------------------------------------- median

test("median: single value, two values, negatives and decimals", () => {
  assert.equal(median([7]), 7);
  assert.equal(median([1, 2]), 1.5);
  assert.equal(median([-5, -1, -3]), -3);
  assert.equal(median([0.1, 0.2, 0.3, 0.4]), 0.25);
});

test("median: sorts numerically (not as strings) and doesn't change the input", () => {
  const values = [100, 20, 3];
  assert.equal(median(values), 20);
  assert.deepEqual(values, [100, 20, 3]);
});

test("median: duplicates and a large list", () => {
  assert.equal(median([5, 5, 5, 1]), 5);
  assert.equal(median(Array.from({ length: 10_001 }, (_, i) => 10_000 - i)), 5000);
});
