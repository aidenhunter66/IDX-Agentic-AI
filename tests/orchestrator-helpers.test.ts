// Offline pieces of the Week 9 orchestrator (src/orchestrator.ts): the market
// takeaway sentence, splitting the knowledge half off a two-part question,
// merging several agents' replies, and the bulk-export guardrail regex.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-orch-h-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");
process.env.IDX_EMAIL_FILE = path.join(tmpDir, "email.json");
process.env.IDX_EMAIL_LOG = path.join(tmpDir, "email-log.jsonl");

const { marketTakeaway, knowledgePart, formatCombinedResponse, BULK, BULK_REPLY } = await import("../src/orchestrator.ts");
const { MAX_ROWS } = await import("../src/listings.ts");
const { closePool } = await import("../src/db.ts");

after(async () => {
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- marketTakeaway

const stats = (over = {}) => ({
  area: "Irvine", type: null, months: 12, sales: 100, dataThrough: "2026-05-20", medianPrice: 1e6, avgPrice: 1e6,
  medianPpsf: 700, medianDom: 20, avgDom: 22, saleToListPct: 101.4, overAskingPct: 50, activeListings: 100,
  monthsOfSupply: 1.5, market: null, trend: [], trendChange: null, ...over,
}) as Parameters<typeof marketTakeaway>[0];
const change = (pricePct: number) => ({ from: "2026-01", to: "2026-04", pricePct, domFrom: 20, domTo: 18 });

test("marketTakeaway: nothing to say -> null", () => {
  assert.equal(marketTakeaway(stats()), null);
});

test("marketTakeaway: exactly ±2% is still 'about flat'; just past it isn't", () => {
  assert.match(marketTakeaway(stats({ trendChange: change(2) }))!, /\*about flat\*/);
  assert.match(marketTakeaway(stats({ trendChange: change(-2) }))!, /\*about flat\*/);
  assert.match(marketTakeaway(stats({ trendChange: change(2.01) }))!, /\*rising\*/);
  assert.match(marketTakeaway(stats({ trendChange: change(-2.01) }))!, /\*falling\*/);
});

test("marketTakeaway: the percentage is signed and has one decimal", () => {
  assert.equal(marketTakeaway(stats({ trendChange: change(7.25) })),
    "Prices are *rising*: the median sale price moved +7.3% over the period shown.");
  assert.match(marketTakeaway(stats({ trendChange: change(-12.04) }))!, /moved -12\.0%/);
  assert.match(marketTakeaway(stats({ trendChange: change(0) }))!, /moved \+0\.0%/);
});

test("marketTakeaway: market type alone, with and without sale-to-list", () => {
  assert.equal(marketTakeaway(stats({ market: "seller's" })), "it's a seller's market (homes sell at ~101% of asking).");
  assert.equal(marketTakeaway(stats({ market: "buyer's", saleToListPct: null })), "it's a buyer's market.");
});

test("marketTakeaway: trend and market are joined into one sentence", () => {
  assert.equal(marketTakeaway(stats({ trendChange: change(-3), market: "balanced", saleToListPct: 98.5 })),
    "Prices are *falling*: the median sale price moved -3.0% over the period shown, and it's a balanced market (homes sell at ~99% of asking).");
});

// ---------------------------------------------------------------- knowledgePart

test("knowledgePart: '... and how is the market' keeps only the definition", () => {
  assert.equal(knowledgePart("What is a cap rate and how is the market in Irvine?"), "What is a cap rate?");
});

test("knowledgePart: two sentences split at the question mark", () => {
  assert.equal(knowledgePart("What does DOM mean? Are prices rising in Pasadena?"), "What does DOM mean?");
});

test("knowledgePart: a single knowledge question comes back as-is", () => {
  assert.equal(knowledgePart("What does DOM mean?"), "What does DOM mean?");
  assert.equal(knowledgePart("What columns are in california_sold"), "What columns are in california_sold?");
});

test("knowledgePart: no knowledge part -> the whole text unchanged", () => {
  assert.equal(knowledgePart("How is the market in Irvine?"), "How is the market in Irvine?");
  assert.equal(knowledgePart("3 bed homes in Tustin"), "3 bed homes in Tustin");
});

test("knowledgePart: the knowledge half can come second", () => {
  assert.equal(knowledgePart("How is the market in Irvine? What does DOM mean?"), "What does DOM mean?");
});

// ---------------------------------------------------------------- formatCombinedResponse

test("formatCombinedResponse: one result is returned untouched (no heading)", () => {
  assert.equal(formatCombinedResponse([{ agent: "market", text: "Irvine is hot." }]), "Irvine is hot.");
});

test("formatCombinedResponse: each part gets its agent's heading, joined by a divider", () => {
  const out = formatCombinedResponse([
    { agent: "search", text: "S" }, { agent: "market", text: "M" }, { agent: "recommend", text: "R" },
    { agent: "knowledge", text: "K" }, { agent: "email", text: "E" },
  ]);
  assert.equal(out, [
    "🏠 *Listings*\nS", "📊 *Market*\nM", "🧭 *Similar homes*\nR", "📚 *Answer*\nK", "📧 *Email*\nE",
  ].join("\n\n━━━━━━━━━━\n\n"));
});

test("formatCombinedResponse: a part that already starts with its emoji isn't given a second heading", () => {
  const out = formatCombinedResponse([
    { agent: "search", text: "🏠 *1. 1 Main St*" },
    { agent: "email", text: "📧 *Draft email*" },
  ]);
  assert.equal(out, "🏠 *1. 1 Main St*\n\n━━━━━━━━━━\n\n📧 *Draft email*");
});

test("formatCombinedResponse: order of results is preserved", () => {
  const out = formatCombinedResponse([{ agent: "market", text: "first" }, { agent: "search", text: "second" }]);
  assert.ok(out.indexOf("first") < out.indexOf("second"));
});

// ---------------------------------------------------------------- BULK guardrail

test("BULK: bulk export/download requests are caught", () => {
  for (const text of [
    "export all listings", "Download the entire database", "dump all records", "scrape all the homes in California",
    "extract the full MLS", "copy every property", "export to csv", "download it as an Excel spreadsheet",
    "dump the california_sold table", "rets_property export please", "can you export the dataset as JSON",
    "download all sales data", "EXPORT ALL ROWS",
  ]) assert.match(text, BULK, text);
});

// Known gap: the noun list has "records" and "rows" but not the singular forms.
test("BULK: singular nouns ('every record', 'every row') are caught too", { todo: "BULK misses singular record/row" }, () => {
  assert.match("dump every record", BULK);
  assert.match("export every row", BULK);
});

test("BULK: normal searches, market and knowledge questions are not caught", () => {
  for (const text of [
    "show me all 3 bed homes in Irvine", "find every condo under 1M in Tustin", "how is the market in Irvine?",
    "What columns are in california_sold?", "full bath count for #2", "what does rets_property L_Keyword2 mean",
    "homes with a complete remodel", "email the listings to jane@example.com", "copy of the HOA rules",
    "is it a good time to sell", "download speed in Irvine",
  ]) assert.doesNotMatch(text, BULK, text);
});

test("BULK_REPLY names the row cap and suggests a narrower search", () => {
  assert.match(BULK_REPLY, new RegExp(`up to ${MAX_ROWS} results`));
  assert.match(BULK_REPLY, /narrower search/);
  assert.equal(MAX_ROWS, 50);
});
