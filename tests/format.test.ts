// WhatsApp formatting (src/format.ts): listing cards, sold cards, market
// summaries and comp lines. Offline: built from fixture rows, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { listingCard, soldCard, marketSummary, marketCompareLine, compLine } from "../src/format.ts";
import type { ListingRow, SoldRow } from "../src/listings.ts";
import type { MarketStats } from "../src/market.ts";

const listing = (over: Partial<ListingRow> = {}): ListingRow => ({
  L_ListingID: "L1", L_DisplayId: "OC123", L_Address: "1 Main St", L_City: "Irvine", L_Zip: "92618",
  price: 1_234_567.4, beds: 3, baths: "2.00", sqft: 1500, type: "Condominium", status: "Active",
  lat: null, lng: null, YearBuilt: 2001, AssociationFee: 350, DaysOnMarket: 1, PoolPrivateYN: "1",
  ViewYN: "0", FireplaceYN: null, PhotoCount: 12, LA1_UserFirstName: null, LA1_UserLastName: null,
  LO1_OrganizationName: null, ...over,
});

const sold = (over: Partial<SoldRow> = {}) => ({
  ListingKey: 1, UnparsedAddress: "5 Elm Ave, Tustin", City: "Tustin", CloseDate: "2026-03-01",
  ClosePrice: 900_000, OriginalListPrice: null, ListPrice: 925_000, DaysOnMarket: 14, BedroomsTotal: 3,
  BathroomsTotalInteger: 2, LivingArea: 1234.6, PropertyType: "Residential", PropertySubType: null,
  YearBuilt: null, ListAgentFullName: null, ListOfficeName: null, BuyerOfficeName: null, ...over,
}) as SoldRow;

const stats = (over: Partial<MarketStats> = {}): MarketStats => ({
  area: "Irvine", type: null, months: 12, sales: 1234, dataThrough: "2026-05-20",
  medianPrice: 1_250_000, avgPrice: 1_400_000.6, medianPpsf: 812.4, medianDom: 21, avgDom: 30.4,
  saleToListPct: 100.456, overAskingPct: 41.6, activeListings: 2345, monthsOfSupply: 2.04, market: "seller's",
  trend: [
    { month: "2026-03", sales: 100, medianPrice: 1_200_000, medianPpsf: 800, medianDom: 20, partial: true },
    { month: "2026-04", sales: 120, medianPrice: 850_000, medianPpsf: null, medianDom: null, partial: false },
  ],
  trendChange: { from: "2026-03", to: "2026-04", pricePct: -29.166, domFrom: 20, domTo: null },
  ...over,
});

// ---------------------------------------------------------------- listingCard

test("listingCard: full row in the Week 10 emoji layout", () => {
  assert.equal(listingCard(listing(), 1), [
    "🏠 *1. 1 Main St, Irvine 92618*",
    "💰 $1,234,567 | 🛏 3bd/2ba | 📐 1,500 sqft",
    "📅 1 day on market · Condominium · Pool · HOA $350/mo",
    "MLS# OC123 · 12 photos",
  ].join("\n"));
});

test("listingCard: missing values show '?' and the details line is dropped when empty", () => {
  const card = listingCard(listing({
    beds: null, baths: null, sqft: null, type: null, DaysOnMarket: null, PoolPrivateYN: null,
    ViewYN: null, AssociationFee: null, PhotoCount: null,
  }), 7);
  assert.equal(card, [
    "🏠 *7. 1 Main St, Irvine 92618*",
    "💰 $1,234,567 | 🛏 ?bd/?ba | 📐 ? sqft",
    "MLS# OC123 · 0 photos",
  ].join("\n"));
  assert.doesNotMatch(card, /null|undefined|NaN/);
});

test("listingCard: day/days pluralization, including 0 days", () => {
  assert.match(listingCard(listing({ DaysOnMarket: 0 }), 1), /📅 0 days on market/);
  assert.match(listingCard(listing({ DaysOnMarket: 1 }), 1), /📅 1 day on market/);
  assert.match(listingCard(listing({ DaysOnMarket: 45 }), 1), /📅 45 days on market/);
});

test("listingCard: view shown only for '1', pool hidden for '0', a $0 HOA is left out", () => {
  const card = listingCard(listing({ PoolPrivateYN: "0", ViewYN: "1", AssociationFee: 0 }), 1);
  assert.match(card, /View/);
  assert.doesNotMatch(card, /Pool/);
  assert.doesNotMatch(card, /HOA/);
});

test("listingCard: baths stored as text are shown as numbers ('2.50' -> 2.5)", () => {
  assert.match(listingCard(listing({ baths: "2.50" }), 1), /3bd\/2\.5ba/);
  assert.match(listingCard(listing({ baths: "3" }), 1), /3bd\/3ba/);
});

test("listingCard: an empty-string baths value is '?' not 0", () => {
  assert.match(listingCard(listing({ baths: "" }), 1), /3bd\/\?ba/);
});

test("listingCard: prices are rounded to whole dollars with thousands separators", () => {
  assert.match(listingCard(listing({ price: 999_999.5 }), 1), /💰 \$1,000,000 \|/);
  assert.match(listingCard(listing({ price: 850 }), 1), /💰 \$850 \|/);
  assert.match(listingCard(listing({ AssociationFee: 1234.4 }), 1), /HOA \$1,234\/mo/);
});

test("listingCard: the number shown is the one passed in (paged results keep their numbers)", () => {
  assert.match(listingCard(listing(), 12), /^🏠 \*12\. /);
});

// ---------------------------------------------------------------- soldCard

test("soldCard: sale price, date, list price and size", () => {
  assert.equal(soldCard(sold(), 2), [
    "*2. 5 Elm Ave, Tustin*",
    "Sold $900,000 on 2026-03-01 (listed $925,000)",
    "3 bd / 2 ba · 1,235 sqft · 14 days on market",
  ].join("\n"));
});

test("soldCard: missing list price, beds, size and DOM become '?'", () => {
  const card = soldCard(sold({ ListPrice: null, BedroomsTotal: null, LivingArea: null, DaysOnMarket: null }), 1);
  assert.match(card, /\(listed \?\)/);
  assert.match(card, /\? bd \/ 2 ba · \? sqft · \? days on market/);
  assert.doesNotMatch(card, /null|NaN/);
});

test("soldCard: 0 days on market is shown as 0, not '?'", () => {
  assert.match(soldCard(sold({ DaysOnMarket: 0 }), 1), /· 0 days on market/);
});

// ---------------------------------------------------------------- marketSummary

test("marketSummary: full summary, line by line", () => {
  assert.equal(marketSummary(stats()), [
    "*Irvine market* (1,234 sales, data through 2026-05-20)",
    "Median sale price: $1,250,000 (avg $1,400,001)",
    "Median price/sqft: $812",
    "Days on market: 21 median (avg 30)",
    "Sale-to-list: 100.5% of asking (median) · 42% sold over asking",
    "Active listings: 2,345 · ~2.0 months of supply",
    "Market: *seller's market*",
    "",
    "*Monthly trend* (median price · sales · median DOM)",
    "Mar 2026*: $1.20M · 100 · 20",
    "Apr 2026: $850K · 120 · ?",
    "_* partial month_",
    "Mar 2026 → Apr 2026: median price -29.2%, DOM 20 → ?",
  ].join("\n"));
});

test("marketSummary: property type is spelled out in the heading", () => {
  assert.match(marketSummary(stats({ type: "SingleFamilyResidence" })), /^\*Irvine Single Family Residence market\*/);
  assert.match(marketSummary(stats({ type: "Condominium" })), /^\*Irvine Condominium market\*/);
});

test("marketSummary: small samples (< 30 sales) carry a caution; 30 or more don't", () => {
  assert.match(marketSummary(stats({ sales: 29 })), /_Small sample \(29 sales\), treat with caution\._/);
  assert.doesNotMatch(marketSummary(stats({ sales: 30 })), /Small sample/);
});

test("marketSummary: unknown months of supply, market and nulls never print 'null'", () => {
  const out = marketSummary(stats({
    monthsOfSupply: null, market: null, medianPpsf: null, medianDom: null, avgDom: null,
    saleToListPct: null, overAskingPct: null,
  }));
  assert.match(out, /^Active listings: 2,345$/m);
  assert.doesNotMatch(out, /Market: /);
  assert.match(out, /Median price\/sqft: \?/);
  assert.match(out, /Days on market: \? median \(avg \?\)/);
  assert.match(out, /Sale-to-list: \? of asking \(median\) · \? sold over asking/);
  assert.doesNotMatch(out, /null|NaN|undefined/);
});

test("marketSummary: no partial months means no footnote; no trend change means no change line", () => {
  const out = marketSummary(stats({
    trend: [{ month: "2026-04", sales: 5, medianPrice: 500_000, medianPpsf: 400, medianDom: 9, partial: false }],
    trendChange: null,
  }));
  assert.doesNotMatch(out, /partial month/);
  assert.doesNotMatch(out, /→/);
  assert.match(out, /Apr 2026: \$500K · 5 · 9$/);
});

test("marketSummary: an empty trend still prints the trend heading and nothing else", () => {
  const out = marketSummary(stats({ trend: [], trendChange: null }));
  assert.ok(out.endsWith("*Monthly trend* (median price · sales · median DOM)"));
});

test("marketSummary: rising prices get a '+' sign", () => {
  const out = marketSummary(stats({ trendChange: { from: "2026-01", to: "2026-04", pricePct: 4.04, domFrom: 30, domTo: 18 } }));
  assert.match(out, /Jan 2026 → Apr 2026: median price \+4\.0%, DOM 30 → 18/);
  const flat = marketSummary(stats({ trendChange: { from: "2026-01", to: "2026-04", pricePct: 0, domFrom: 30, domTo: 30 } }));
  assert.match(flat, /median price \+0\.0%/);
});

test("marketSummary: trend prices under $1M are in K, $1M and up in M with 2 decimals", () => {
  const trend = [
    { month: "2026-01", sales: 1, medianPrice: 1_000_000, medianPpsf: null, medianDom: 1, partial: false },
    { month: "2026-02", sales: 1, medianPrice: 12_345_678, medianPpsf: null, medianDom: 1, partial: false },
    { month: "2026-03", sales: 1, medianPrice: 49_400, medianPpsf: null, medianDom: 1, partial: false },
  ];
  const out = marketSummary(stats({ trend, trendChange: null }));
  assert.match(out, /Jan 2026: \$1\.00M/);
  assert.match(out, /Feb 2026: \$12\.35M/);
  assert.match(out, /Mar 2026: \$49K/);
});

test("marketSummary: every month from January to December gets its own name", () => {
  const trend = Array.from({ length: 12 }, (_, i) => ({
    month: `2025-${String(i + 1).padStart(2, "0")}`, sales: 1, medianPrice: 500_000, medianPpsf: null, medianDom: 1, partial: false,
  }));
  const out = marketSummary(stats({ trend, trendChange: null }));
  for (const m of ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]) {
    assert.match(out, new RegExp(`^${m} 2025: `, "m"));
  }
});

// ---------------------------------------------------------------- marketCompareLine

test("marketCompareLine: one line per city with the key numbers", () => {
  assert.equal(marketCompareLine(stats()),
    "*Irvine*: $1,250,000 median · $812/sqft · 21 DOM · 100.5% of asking · 1,234 sales · seller's");
});

test("marketCompareLine: no market label when it's unknown, '?' for missing numbers", () => {
  const line = marketCompareLine(stats({ market: null, medianPpsf: null, medianDom: null, saleToListPct: null }));
  assert.equal(line, "*Irvine*: $1,250,000 median · ?/sqft · ? DOM · ? of asking · 1,234 sales");
});

// ---------------------------------------------------------------- compLine

const comp = (over = {}) => ({ compPrice: 1_000_000, listPrice: 1_100_000, compCount: 8, deltaPct: 10, sameType: true, ...over });

test("compLine: no comp price or no delta means 'not enough' rather than a number", () => {
  const none = "Comps: not enough recent similar-size sales to compare";
  assert.equal(compLine(comp({ compPrice: null })), none);
  assert.equal(compLine(comp({ deltaPct: null })), none);
  assert.equal(compLine(comp({ compPrice: null, deltaPct: null, compCount: 0 })), none);
});

test("compLine: ±5% exactly counts as in line; just over doesn't", () => {
  assert.match(compLine(comp({ deltaPct: 5 })), /\*in line with comps\*/);
  assert.match(compLine(comp({ deltaPct: -5 })), /\*in line with comps\*/);
  assert.match(compLine(comp({ deltaPct: 5.01 })), /\*5\.0% above comps\*/);
  assert.match(compLine(comp({ deltaPct: -5.06 })), /\*5\.1% below comps\*/);
});

test("compLine: full wording for same-type comps", () => {
  assert.equal(compLine(comp()), "Comps: ~$1,000,000 (8 same-type, similar-size sales, last 6 mo) · *10.0% above comps*");
});

test("compLine: fallback to all residential says 'similar-size' only", () => {
  assert.match(compLine(comp({ sameType: false })), /\(8 similar-size sales, last 6 mo\)/);
});

test("compLine: fewer than 3 comps are flagged, and one comp is singular", () => {
  assert.match(compLine(comp({ compCount: 1 })), /\(1 same-type, similar-size sale, last 6 mo, few comps\)/);
  assert.match(compLine(comp({ compCount: 2 })), /2 same-type, similar-size sales, last 6 mo, few comps\)/);
  assert.doesNotMatch(compLine(comp({ compCount: 3 })), /few comps/);
});

// Known bug, kept as a todo test: shortMoney rounds 999,600 up to "$1000K".
test("marketSummary: a median just under $1M reads $1.00M, not $1000K", { todo: "shortMoney rounds to 1000K below the $1M cutoff" }, () => {
  const trend = [{ month: "2026-01", sales: 1, medianPrice: 999_600, medianPpsf: null, medianDom: 1, partial: false }];
  assert.match(marketSummary(stats({ trend, trendChange: null })), /Jan 2026: \$1\.00M/);
});
