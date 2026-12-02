// Week 9 orchestrator: routing (classifyIntent), each agent through the single
// entry point, and mixed-intent handling. Uses the real database; sessions go
// to a temp file. Knowledge and LLM-fallback tests also call the UCSB gateway.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-orch-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");

const { classifyIntent, orchestrate, findCities, draftEmail, formatCombinedResponse, knowledgePart, marketTakeaway } =
  await import("../src/orchestrator.ts");
const { getSession } = await import("../src/session.ts");
const { closePool } = await import("../src/db.ts");

after(async () => {
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- routing

const ROUTES: [string, string[]][] = [
  // handbook example: mixed
  ["Find me affordable homes in Pasadena and tell me whether prices are rising.", ["search", "market"]],
  ["3 bed condo in Irvine under 1.5M", ["search"]],
  ["Find homes in Irvine", ["search"]],
  ["beach cottage under 1.5M", ["search"]],
  ["Pasadena homes under 1M", ["search"]],
  ["Are prices rising in Pasadena?", ["market"]],
  ["How fast do homes sell in Irvine?", ["market"]],
  ["condo prices in Irvine", ["market"]],
  ["Is Irvine or Tustin cheaper?", ["market"]],
  ["compare Irvine vs Newport Beach", ["market"]],
  ["is now a good time to buy in Riverside?", ["market"]],
  ["What does DOM mean?", ["knowledge"]],
  ["What is a list-to-close ratio?", ["knowledge"]],
  ["What's the list-to-close ratio in Irvine?", ["market"]],
  ["What columns are in california_sold?", ["knowledge"]],
  ["What is L_Keyword2?", ["knowledge"]],
  ["similar to #2", ["recommend"]],
  ["show me homes like the second one", ["recommend"]],
  ["Email this to my client", ["email"]],
  ["Draft an email about the Irvine market", ["email"]],
  ["Find 3 bed homes in Tustin and email my client a summary", ["search", "email"]],
  ["What is a cap rate and how is the market in Irvine?", ["market", "knowledge"]],
];

test("classifyIntent: rules route every agent and mixed requests", async () => {
  const wrong = [];
  for (const [q, want] of ROUTES) {
    const r = await classifyIntent(q, "routing");
    if (r.agents.join("+") !== want.join("+")) wrong.push(`${q} -> ${r.agents.join("+")} (want ${want.join("+")})`);
    else assert.equal(r.intent, want.length > 1 ? "mixed" : want[0]);
  }
  assert.deepEqual(wrong, []);
});

test("classifyIntent: small talk and off-topic go to the LLM and come back unknown", async () => {
  for (const q of ["hi", "what's the weather?"]) {
    const r = await classifyIntent(q, "routing");
    assert.equal(r.intent, "unknown", q);
  }
});

test("findCities: real city names, but not everyday words that are also cities", async () => {
  assert.deepEqual(await findCities("Is Irvine or Tustin cheaper?"), ["Irvine", "Tustin"]);
  assert.deepEqual(await findCities("homes in san juan capistrano"), ["San Juan Capistrano"]);
  assert.deepEqual(await findCities("Newport Beach vs Laguna Beach"), ["Newport Beach", "Laguna Beach"]);
  assert.deepEqual(await findCities("nice cool place with a mountain view, paradise"), []);
  assert.deepEqual(await findCities("condos in Orange"), ["Orange"]);
});

// ---------------------------------------------------------------- agents through the entry point

test("handbook example: search + market run together and are merged", async () => {
  const { route, text } = await orchestrate("Find me affordable homes in Pasadena and tell me whether prices are rising.", "mixed");
  assert.equal(route.intent, "mixed");
  assert.match(text, /🏠 \*Listings\*/);
  assert.match(text, /📊 \*Market\*/);
  // "affordable" becomes a price cap at Pasadena's median sale price
  const cap = Number(text.match(/Searching: Pasadena · under \$([\d,]+)/)![1].replace(/,/g, ""));
  assert.match(text, new RegExp(`median sale price \\(\\$${cap.toLocaleString("en-US")}\\)`));
  const prices = [...text.matchAll(/^💰 \$([\d,]+) \| /gm)].map((m) => Number(m[1].replace(/,/g, "")));
  assert.equal(prices.length, 5, "five listing cards");
  for (const p of prices) assert.ok(p <= cap);
  // and the market half answers the question
  assert.match(text, /Prices are \*(rising|falling|about flat)\*/);
  // results are numbered, so a follow-up can point at one
  assert.equal(getSession("mixed").lastShown?.length, 5);
});

test("search: multi-turn follow-ups go back to the search agent", async () => {
  const u = "multiturn";
  assert.match((await orchestrate("Find homes in Irvine", u)).text, /budget/i);
  const r2 = await orchestrate("Under 1.2M", u);
  assert.equal(r2.route.by, "follow-up");
  assert.match(r2.text, /condo, townhome, or single family/i);
  assert.match((await orchestrate("any", u)).text, /Found \d+ active listings \(showing 1–5/);
  assert.match((await orchestrate("more", u)).text, /showing 6–10/);
});

test("search: descriptive requests use semantic search", async () => {
  const { text } = await orchestrate("beach cottage under 1.5M", "semantic");
  assert.match(text, /closest matches/);
  assert.match(text, /Match: \d+%/);
});

test("market: asks for a city, then answers the bare reply; remembers it for 'what about condos?'", async () => {
  const u = "market";
  assert.match((await orchestrate("how's the market looking?", u)).text, /Which city/);
  const r = await orchestrate("irvine", u);
  assert.equal(r.route.by, "follow-up");
  assert.match(r.text, /\*Irvine market\*/);
  assert.match((await orchestrate("what about condos?", u)).text, /\*Irvine Condominium market\*/);
});

test("market: two cities are compared side by side", async () => {
  const { text } = await orchestrate("Is Irvine or Tustin cheaper?", "compare");
  assert.match(text, /^\*Irvine\*: \$[\d,]+ median/m);
  assert.match(text, /^\*Tustin\*: \$[\d,]+ median/m);
});

test("recommend: '#2' after a search uses that listing", async () => {
  const u = "recommend";
  await orchestrate("3 bed condos in Tustin under 1M", u);
  const second = getSession(u).lastShown!.find((s) => s.n === 2)!;
  const { route, text } = await orchestrate("similar to #2", u);
  assert.equal(route.intent, "recommend");
  assert.match(text, /^Homes similar to \*/);
  assert.equal((text.match(/Similarity: \d+\/100/g) ?? []).length, 5);
  assert.ok(!getSession(u).lastShown!.some((s) => s.listingId === second.listingId), "target not recommended to itself");
});

test("knowledge: definitions come from the RAG agent with sources", async () => {
  const { text } = await orchestrate("What does DOM mean?", "rag");
  assert.match(text, /days on market/i);
  assert.match(text, /_Sources: .*Real Estate Glossary/);
});

test("mixed knowledge + market: RAG only gets the definition half", async () => {
  assert.equal(knowledgePart("What is a cap rate and how is the market in Irvine?"), "What is a cap rate?");
  const { text } = await orchestrate("What is a cap rate and how is the market in Irvine?", "km");
  assert.match(text, /\*Irvine market\*/);
  assert.match(text, /📚 \*Answer\*\n[\s\S]*(net operating income|NOI)/i);
});

test("email: drafts from the last results, plain text, nothing sent", async () => {
  const u = "email";
  assert.match((await orchestrate("Email this to my client", u)).text, /nothing to put in an email yet/);
  await orchestrate("3 bed condos in Tustin under 1M", u);
  const { text } = await orchestrate("Email these to my client", u);
  assert.match(text, /Draft email\* \(not sent/);
  assert.match(text, /Subject: 5 homes in Tustin/);
  const body = text.split("\n\n").slice(1).join("\n\n");
  assert.doesNotMatch(body, /\*/, "no WhatsApp bold in the email body");
});

test("mixed search + email: email runs after the search and drafts its results", async () => {
  const { route, text } = await orchestrate("Find 3 bed condos in Tustin and email my client a summary", "search-email");
  assert.deepEqual(route.agents, ["search", "email"]);
  const firstListing = text.match(/\*1\. (.+?), Tustin/)![1];
  assert.match(text, new RegExp(`Subject: \\d homes? in Tustin[\\s\\S]*1\\. ${firstListing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.equal(text.match(/📧/g)?.length, 1, "one email heading");
});

test("unknown messages get a help reply instead of a guess", async () => {
  const { route, text } = await orchestrate("hi", "hello");
  assert.equal(route.intent, "unknown");
  assert.match(text, /I can help you find homes/);
});

// ---------------------------------------------------------------- formatting (offline)

test("formatCombinedResponse: one result as-is, several with headings and dividers", () => {
  assert.equal(formatCombinedResponse([{ agent: "market", text: "x" }]), "x");
  assert.equal(formatCombinedResponse([{ agent: "search", text: "a" }, { agent: "market", text: "b" }]),
    "🏠 *Listings*\na\n\n━━━━━━━━━━\n\n📊 *Market*\nb");
});

test("marketTakeaway: rising / falling / flat from the trend", () => {
  const base = { market: "seller's", saleToListPct: 101.2, trendChange: { from: "2026-04", to: "2026-08", pricePct: 5.1, domFrom: 13, domTo: 18 } } as any;
  assert.match(marketTakeaway(base)!, /^Prices are \*rising\*.*seller's market \(homes sell at ~101% of asking\)/);
  assert.match(marketTakeaway({ ...base, trendChange: { ...base.trendChange, pricePct: -4 } })!, /\*falling\*/);
  assert.match(marketTakeaway({ ...base, trendChange: { ...base.trendChange, pricePct: 1 } })!, /\*about flat\*/);
});

test("draftEmail: subject, listings, market snapshot, placeholders", () => {
  const listing = { L_Address: "1 Main St", L_City: "Irvine", L_Zip: "92618", price: 900000, beds: 3, baths: "2.5",
    sqft: 1500, type: "Townhouse", L_DisplayId: "123" } as any;
  const stats = { area: "Irvine", sales: 1000, dataThrough: "2026-09-17", medianPrice: 1_500_000, medianPpsf: 800,
    medianDom: 24, saleToListPct: 98.1, market: "balanced", trendChange: null } as any;
  const email = draftEmail([listing], stats);
  assert.match(email, /^Subject: 1 home in Irvine \+ market update\n\nHi \[Client name\],/);
  assert.match(email, /1\. 1 Main St, Irvine 92618\n   \$900,000 · 3 bd \/ 2\.5 ba · 1,500 sqft · Townhouse\n   MLS# 123/);
  assert.match(email, /Median sale price: \$1,500,000/);
  assert.match(email, /\[Your name\]$/);
  assert.match(draftEmail([], stats), /^Subject: Irvine market update/);
});

test("a bare city continues the last topic: market answers it, search refines with it", async () => {
  const u = "bare";
  await orchestrate("Find 3 bed condos in Tustin under 1M", u);
  await orchestrate("Are prices rising in Pasadena?", u);
  const r = await orchestrate("irvine", u);
  assert.deepEqual([r.route.agents, r.route.by], [["market"], "follow-up"]);
  assert.match(r.text, /\*Irvine market\*/);

  await orchestrate("Find 3 bed condos in Tustin under 1M", u);
  const s = await orchestrate("irvine", u);
  assert.deepEqual(s.route.agents, ["search"]);
  assert.match(s.text, /Searching: Irvine · under \$1,000,000 · 3\+ bd · Condominium/);
});

test("small talk mid-search gets the help reply, not the search again", async () => {
  const u = "smalltalk";
  await orchestrate("Find 3 bed condos in Tustin under 1M", u);
  assert.equal((await orchestrate("hi", u)).route.intent, "unknown");
  assert.match((await orchestrate("more", u)).text, /showing 6–10/);
});

test("a greeting while a search question is pending gets the help reply", async () => {
  const u = "greet-pending";
  assert.match((await orchestrate("3 bed homes in Irvine under 1.5M", u)).text, /condo, townhome, or single family/);
  assert.equal((await orchestrate("hi", u)).route.intent, "unknown");
  assert.match((await orchestrate("any", u)).text, /Found \d+ active listings/);
});

test("'#2' still works after paging with 'more'", async () => {
  const u = "paging-ref";
  await orchestrate("3 bed condos in Tustin under 1M", u);
  const second = getSession(u).lastShown!.find((s) => s.n === 2)!;
  assert.match((await orchestrate("more", u)).text, /showing 6–10/);
  assert.deepEqual(getSession(u).lastShown!.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(getSession(u).lastShown!.find((s) => s.n === 2)!.listingId, second.listingId);
  assert.match((await orchestrate("similar to #2", u)).text, /^Homes similar to \*/);
});
