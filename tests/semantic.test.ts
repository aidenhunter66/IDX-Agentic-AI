// Week 6 semantic search. The first tests are offline (math + text building);
// the rest call OpenAI and the real idx_exchange database, and need the index
// built by skills/semantic-search/build-index.ts.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cosine, topK, listingText, embedTexts, embedQuery, loadIndex, DIMS, type VectorIndex } from "../src/embeddings.ts";
import { getListingsByIds, activeListingIds } from "../src/listings.ts";
import { semanticSearch } from "../skills/semantic-search/semantic.ts";
import { query, closePool } from "../src/db.ts";

after(closePool);

const unit = (...xs: number[]) => {
  const v = Float32Array.from(xs);
  const len = Math.hypot(...xs);
  return v.map((x) => x / len);
};

// A tiny fake index with 3-dimensional vectors (ids 1, 2, 3).
const fakeIndex: VectorIndex = {
  model: "test", builtAt: "", scope: "test", ids: [1, 2, 3],
  vectors: Float32Array.from([...unit(1, 0, 0), ...unit(0, 1, 0), ...unit(1, 1, 0)]),
};
// topK reads vectors in chunks of DIMS, so pad the fake ones out to DIMS.
const padded: VectorIndex = { ...fakeIndex, vectors: new Float32Array(3 * DIMS) };
for (let i = 0; i < 3; i++) padded.vectors.set(fakeIndex.vectors.subarray(i * 3, i * 3 + 3), i * DIMS);
const pad = (v: Float32Array) => { const out = new Float32Array(DIMS); out.set(v); return out; };

test("cosine: identical = 1, perpendicular = 0, opposite = -1", () => {
  assert.ok(Math.abs(cosine(unit(1, 2, 3), unit(1, 2, 3)) - 1) < 1e-6);
  assert.ok(Math.abs(cosine(unit(1, 0), unit(0, 1))) < 1e-6);
  assert.ok(Math.abs(cosine(unit(1, 0), unit(-1, 0)) + 1) < 1e-6);
});

test("topK ranks by similarity, best first, and respects k", () => {
  const results = topK(pad(unit(1, 0.1, 0)), padded, 2);
  assert.deepEqual(results.map((r) => r.id), [1, 3]);
  assert.ok(results[0].score >= results[1].score);
});

test("topK only considers allowed ids (hard filters)", () => {
  const results = topK(pad(unit(1, 0, 0)), padded, 5, new Set([2]));
  assert.deepEqual(results.map((r) => r.id), [2]);
});

test("listing text has the handbook fields plus style and view, and no 'null'", () => {
  const text = listingText({
    id: 1, L_Type_: "SingleFamilyResidence", L_City: "Pasadena", L_Keyword2: 3, LM_Dec_3: "2.5",
    LM_Int2_3: 1800, YearBuilt: 1925, L_SystemPrice: 1250000, ArchitecturalStyle: "Craftsman",
    View: "Mountains,Hills", L_Remarks: "Original  woodwork\nand built-ins.",
  });
  assert.equal(text, "Single Family Residence in Pasadena, CA. 3 beds, 2.5 baths. 1800 sq ft. Built 1925. " +
    "Price: $1,250,000. Style: Craftsman. View: Mountains, Hills. Original woodwork and built-ins.");
  const sparse = listingText({
    id: 2, L_Type_: null, L_City: "Irvine", L_Keyword2: null, LM_Dec_3: null, LM_Int2_3: null,
    YearBuilt: null, L_SystemPrice: null, ArchitecturalStyle: null, View: null, L_Remarks: null,
  });
  assert.equal(sparse, "Home in Irvine, CA.");
});

test("OpenAI: vectors are unit length, in order, and similar texts score higher", async () => {
  const [craftsman, bungalow, condo] = await embedTexts([
    "Charming 1920s craftsman with original woodwork",
    "Historic bungalow full of character and built-ins",
    "Studio condo downtown with a rooftop gym",
  ]);
  assert.equal(craftsman.length, DIMS);
  assert.ok(Math.abs(cosine(craftsman, craftsman) - 1) < 1e-5);
  assert.ok(cosine(craftsman, bungalow) > cosine(craftsman, condo));
});

test("the saved index matches the model and has one vector per listing", () => {
  const index = loadIndex();
  assert.ok(index, "no index: run build-index.ts");
  assert.equal(index.vectors.length, index.ids.length * DIMS);
  assert.equal(new Set(index.ids).size, index.ids.length);
});

test("getListingsByIds keeps the requested order", async () => {
  const ids = (await activeListingIds({ city: "Irvine", maxPrice: null, beds: null, baths: null, sqft: null, type: null, pool: null, hasView: null })).slice(0, 3);
  const rows = await getListingsByIds([...ids].reverse());
  assert.deepEqual(rows.map((r) => r.id), [...ids].reverse());
});

test("semantic search returns 5 active listings, best match first", async () => {
  const { results } = await semanticSearch("bright modern home with an open floor plan in Irvine");
  assert.equal(results.length, 5);
  for (let i = 1; i < results.length; i++) assert.ok(results[i - 1].score >= results[i].score);
  for (const { row } of results) {
    assert.equal(row.status, "Active");
    assert.equal(row.L_City, "Irvine");
  }
});

test("hard filters in the query are applied before ranking", async () => {
  const { filters, results } = await semanticSearch("cozy family home with a big backyard in Irvine under 1.5M with a pool");
  assert.match(filters!, /Irvine · under \$1,500,000 · pool/);
  for (const { row } of results) {
    assert.ok(row.price <= 1500000);
    assert.equal(row.PoolPrivateYN, "1");
  }
});

test("meaning beats exact words: a craftsman query finds craftsman homes", async () => {
  const { results } = await semanticSearch("charming craftsman with character in Irvine");
  const ids = results.map((r) => r.row.id);
  const rows = await query<{ ArchitecturalStyle: string | null; L_Remarks: string | null }>(
    `SELECT ArchitecturalStyle, L_Remarks FROM rets_property WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  const craftsman = rows.filter((r) => /craftsman/i.test(`${r.ArchitecturalStyle} ${r.L_Remarks}`));
  assert.ok(craftsman.length >= 1, "expected at least one craftsman home in the top 5");
});

test("a query with no matching listings returns nothing instead of failing", async () => {
  const { results } = await semanticSearch("mansion in Irvine under 100k with 9 bedrooms");
  assert.equal(results.length, 0);
});

test("'lots of land' is a description, not a land-type filter (there are no land listings)", async () => {
  const { filters, results } = await semanticSearch("horse property with a barn and lots of land");
  assert.equal(filters, null);
  assert.equal(results.length, 5);
});

test("a query embedding works for a single short word", async () => {
  assert.equal((await embedQuery("pool")).length, DIMS);
});
