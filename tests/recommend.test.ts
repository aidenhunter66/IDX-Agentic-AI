// Week 7 recommendation engine. Scoring and reference parsing are offline;
// the rest use the real idx_exchange database and the saved embeddings index.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { similarityScore, validateWithComps, parseReference, findTarget, recommendSimilar } from "../src/recommend.ts";
import { loadIndex } from "../src/embeddings.ts";
import { compLine } from "../src/format.ts";
import { query, closePool } from "../src/db.ts";

after(closePool);

const home = { price: 1_000_000, beds: 3, city: "Irvine", sqft: 1500 };

test("score: an identical home with identical meaning scores 100 (60 structured + 40 semantic)", () => {
  assert.equal(similarityScore(home, home, 1), 100);
  assert.equal(similarityScore(home, home, 0), 60);
});

test("score: handbook price tiers (<50K = 20, <150K = 12, <300K = 5, else 0)", () => {
  const priceOnly = (price: number) => similarityScore({ ...home, beds: null, city: null, sqft: null }, { ...home, price }, 0);
  assert.equal(priceOnly(1_049_999), 20);
  assert.equal(priceOnly(1_050_000), 12);
  assert.equal(priceOnly(1_149_999), 12);
  assert.equal(priceOnly(1_200_000), 5);
  assert.equal(priceOnly(1_300_000), 0);
});

test("score: same beds +15, same city +15, sqft <300 = 10, <700 = 5", () => {
  const base = { price: null, beds: null, city: null, sqft: null };
  assert.equal(similarityScore({ ...base, beds: 3 }, { ...base, beds: 3 }, 0), 15);
  assert.equal(similarityScore({ ...base, beds: 3 }, { ...base, beds: 4 }, 0), 0);
  assert.equal(similarityScore({ ...base, city: "Irvine" }, { ...base, city: "Irvine" }, 0), 15);
  assert.equal(similarityScore({ ...base, sqft: 1500 }, { ...base, sqft: 1799 }, 0), 10);
  assert.equal(similarityScore({ ...base, sqft: 1500 }, { ...base, sqft: 2100 }, 0), 5);
  assert.equal(similarityScore({ ...base, sqft: 1500 }, { ...base, sqft: 2200 }, 0), 0);
});

test("score: missing data earns no points instead of matching (null beds != null beds)", () => {
  const empty = { price: null, beds: null, city: null, sqft: null };
  assert.equal(similarityScore(empty, empty, 0), 0);
  assert.equal(similarityScore(home, empty, 0.5), 20);
});

test("parseReference: result number, MLS#, or address", () => {
  assert.deepEqual(parseReference("#2"), { kind: "number", n: 2 });
  assert.deepEqual(parseReference("similar to #3"), { kind: "number", n: 3 });
  assert.deepEqual(parseReference("more like the 2nd one"), { kind: "number", n: 2 });
  assert.deepEqual(parseReference("homes like MLS# 1162123582"), { kind: "mls", mls: "1162123582" });
  assert.deepEqual(parseReference("435 8th Street, Hermosa Beach 90254"),
    { kind: "address", address: "435 8th Street", city: "Hermosa Beach" });
  assert.deepEqual(parseReference("similar to 435 8th Street"), { kind: "address", address: "435 8th Street", city: null });
  assert.equal(parseReference("   "), null);
});

test("comps: price is avg $/sqft of recent similar-size sales times sqft, delta is % over comps", async () => {
  const c = await validateWithComps("Irvine", 1500, 1_500_000);
  assert.ok(c.compCount > 0);
  assert.ok(c.compPrice! > 0);
  assert.equal(c.deltaPct, Math.round(((1_500_000 - c.compPrice!) / c.compPrice!) * 1000) / 10);
});

test("comps: matches the handbook query exactly when no type is given", async () => {
  // The handbook's 6-month window, counted back from the newest real sale instead
  // of today (the data is a snapshot; a window tied to today empties over time).
  const [{ last }] = await query<{ last: string }>(
    "SELECT MAX(CloseDate) AS last FROM california_sold WHERE CloseDate <= CURDATE()");
  const [row] = await query<{ avg_ppsf: string; n: number }>(
    `SELECT AVG(ClosePrice / NULLIF(LivingArea,0)) AS avg_ppsf, COUNT(*) AS n FROM california_sold
     WHERE City = 'Irvine' AND PropertyType = 'Residential' AND LivingArea BETWEEN 1200 AND 1800
       AND CloseDate > DATE_SUB(?, INTERVAL 6 MONTH) AND CloseDate <= ?`, [last, last]);
  assert.ok(Number(row.n) > 100, "a full 6 months of Irvine sales, not a window shrinking toward today");
  const c = await validateWithComps("Irvine", 1500, 1_000_000);
  assert.equal(c.compCount, Number(row.n));
  assert.equal(c.compPrice, Math.round(Number(row.avg_ppsf) * 1500));
  assert.equal(c.sameType, false);
});

test("comps: condos are compared with condos when there are enough sales", async () => {
  const c = await validateWithComps("Irvine", 1200, 900_000, "Condominium");
  assert.equal(c.sameType, true);
  assert.ok(c.compCount >= 3);
});

test("comps: no sqft or no sales gives no estimate instead of dividing by zero", async () => {
  assert.equal((await validateWithComps("Irvine", null, 1_000_000)).compPrice, null);
  const none = await validateWithComps("Nowhereville", 1500, 1_000_000);
  assert.equal(none.compCount, 0);
  assert.equal(none.deltaPct, null);
  assert.match(compLine(none), /not enough/);
});

test("compLine: within 5% is 'in line', otherwise above/below", () => {
  const c = { compPrice: 1_000_000, listPrice: 0, compCount: 10, sameType: true };
  assert.match(compLine({ ...c, deltaPct: 4.9 }), /in line with comps/);
  assert.match(compLine({ ...c, deltaPct: 12.3 }), /12\.3% above comps/);
  assert.match(compLine({ ...c, deltaPct: -8 }), /8\.0% below comps/);
  assert.match(compLine({ ...c, compCount: 2, deltaPct: 0 }), /few comps/);
});

test("findTarget: '#N' uses the last results shown; unknown numbers return null", async () => {
  const [{ L_ListingID }] = await query<{ L_ListingID: string }>(`SELECT L_ListingID FROM rets_property WHERE L_City = 'Irvine' LIMIT 1`);
  const target = await findTarget({ kind: "number", n: 2 }, [{ n: 1, listingId: "x" }, { n: 2, listingId: L_ListingID }]);
  assert.equal(target?.L_ListingID, L_ListingID);
  assert.equal(await findTarget({ kind: "number", n: 9 }, []), null);
});

test("recommendations: 5 active listings, best first, never the target itself, each with comps", async () => {
  const index = loadIndex()!;
  const target = (await findTarget({ kind: "address", address: "435 8th Street", city: "Hermosa Beach" }))!;
  assert.ok(target, "Hermosa Beach test listing not found");
  const { target: t, results } = await recommendSimilar(target, index);
  assert.equal(t.row.id, target.id);
  assert.equal(results.length, 5);
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    assert.equal(r.row.status, "Active");
    assert.notEqual(r.row.L_ListingID, target.L_ListingID);
    assert.ok(r.score > 0 && r.score <= 100);
    assert.ok("deltaPct" in r.comps);
    if (i > 0) assert.ok(results[i - 1].score >= r.score);
  }
});

test("recommendations favor the same city and bed count (structured half of the score)", async () => {
  const index = loadIndex()!;
  const [{ id }] = await query<{ id: number }>(
    `SELECT id FROM rets_property WHERE L_City = 'Irvine' AND L_Keyword2 = 3 AND LM_Int2_3 BETWEEN 1400 AND 1800 LIMIT 1`);
  const target = (await findTarget({ kind: "mls", mls: String((await query<{ L_DisplayId: string }>(
    `SELECT L_DisplayId FROM rets_property WHERE id = ?`, [id]))[0].L_DisplayId) }))!;
  const { results } = await recommendSimilar(target, index);
  for (const r of results) {
    assert.equal(r.row.L_City, "Irvine");
    assert.equal(r.row.beds, 3);
  }
});
