// The offline helpers behind the multi-turn search (src/conversation.ts):
// reading bare answers, the order of follow-up questions, session -> filters,
// and the "Searching: ..." summary. No database queries run here.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-convh-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");
const { parsePendingAnswer, toFilters, nextQuestion, describeFilters } = await import("../src/conversation.ts");
const { closePool } = await import("../src/db.ts");

after(async () => {
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const session = (over = {}) => ({ conversationStep: 0, asked: [] as string[], page: 1, updatedAt: Date.now(), ...over });
const noFilters = { city: null, maxPrice: null, beds: null, baths: null, sqft: null, type: null, pool: null, hasView: null };

// ---------------------------------------------------------------- parsePendingAnswer

test("city answers: Title Cased, trailing punctuation dropped", () => {
  assert.deepEqual(parsePendingAnswer("city", "irvine"), { city: "Irvine" });
  assert.deepEqual(parsePendingAnswer("city", "Irvine."), { city: "Irvine" });
  assert.deepEqual(parsePendingAnswer("city", "  newport beach!! "), { city: "Newport Beach" });
  assert.deepEqual(parsePendingAnswer("city", "san juan capistrano?"), { city: "San Juan Capistrano" });
});

test("city answers: existing capitals are kept", () => {
  assert.deepEqual(parsePendingAnswer("city", "La Cañada"), {}); // non-ASCII isn't a bare city
  assert.deepEqual(parsePendingAnswer("city", "LA"), { city: "LA" });
});

test("city answers: digits, symbols, one letter or long sentences aren't a city", () => {
  assert.deepEqual(parsePendingAnswer("city", "92618"), {});
  assert.deepEqual(parsePendingAnswer("city", "I"), {});
  assert.deepEqual(parsePendingAnswer("city", "Irvine, CA"), {});
  assert.deepEqual(parsePendingAnswer("city", "somewhere near the beach with good schools please"), {});
});

test("budget answers: bare numbers with or without units", () => {
  assert.deepEqual(parsePendingAnswer("maxPrice", "1.2M"), { maxPrice: 1_200_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "1.2 m"), { maxPrice: 1_200_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "900k"), { maxPrice: 900_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "900 K"), { maxPrice: 900_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "2 mil"), { maxPrice: 2_000_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "3 million"), { maxPrice: 3_000_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "$950,000"), { maxPrice: 950_000 });
  assert.deepEqual(parsePendingAnswer("maxPrice", "750000."), { maxPrice: 750_000 });
});

test("budget answers: a sentence isn't a bare amount (the parser handles 'under 1M')", () => {
  assert.deepEqual(parsePendingAnswer("maxPrice", "about 1M"), {});
  assert.deepEqual(parsePendingAnswer("maxPrice", "under 1M"), {});
  assert.deepEqual(parsePendingAnswer("maxPrice", "Irvine"), {});
});

test("'any' / 'no limit' / 'skip' etc. answer nothing", () => {
  for (const skip of ["any", "Anything", "no preference", "No limit.", "doesn't matter", "doesnt matter", "none", "skip", "whatever"]) {
    assert.deepEqual(parsePendingAnswer("city", skip), {}, skip);
    assert.deepEqual(parsePendingAnswer("maxPrice", skip), {}, skip);
  }
});

test("no pending question, or one without a bare form (type), answers nothing", () => {
  assert.deepEqual(parsePendingAnswer(undefined, "Irvine"), {});
  assert.deepEqual(parsePendingAnswer("type", "condo"), {});
  assert.deepEqual(parsePendingAnswer("beds", "3"), {});
});

test("a city answer doesn't fill the budget and vice versa", () => {
  assert.deepEqual(parsePendingAnswer("maxPrice", "Pasadena"), {});
  assert.deepEqual(parsePendingAnswer("city", "1.5M"), {});
});

// ---------------------------------------------------------------- toFilters

test("toFilters: an empty session has every filter null", () => {
  assert.deepEqual(toFilters(session()), noFilters);
});

test("toFilters: copies the search fields and ignores the bookkeeping ones", () => {
  const f = toFilters(session({
    city: "Irvine", maxPrice: 1e6, beds: 3, baths: 2, sqft: 1500, type: "Condominium", pool: "True", hasView: "True",
    page: 4, asked: ["city"], lastArea: "Tustin",
  }));
  assert.deepEqual(f, { city: "Irvine", maxPrice: 1e6, beds: 3, baths: 2, sqft: 1500, type: "Condominium", pool: "True", hasView: "True" });
});

test("toFilters: 0 is kept (not turned into null)", () => {
  assert.equal(toFilters(session({ beds: 0 })).beds, 0);
});

// ---------------------------------------------------------------- nextQuestion

test("nextQuestion: city first, then budget, then type, then nothing", () => {
  assert.match(nextQuestion(session())!.text, /Which city/);
  assert.match(nextQuestion(session({ city: "Irvine" }))!.text, /budget/);
  assert.match(nextQuestion(session({ city: "Irvine", maxPrice: 1e6 }))!.text, /condo, townhome, or single family/);
  assert.equal(nextQuestion(session({ city: "Irvine", maxPrice: 1e6, type: "Condominium" })), null);
});

test("nextQuestion: a question already asked is skipped even if unanswered", () => {
  assert.equal(nextQuestion(session({ asked: ["city"] }))!.field, "maxPrice");
  assert.equal(nextQuestion(session({ asked: ["city", "maxPrice"] }))!.field, "type");
  assert.equal(nextQuestion(session({ asked: ["city", "maxPrice", "type"] })), null);
});

test("nextQuestion: fields given up front are never asked about", () => {
  assert.equal(nextQuestion(session({ type: "Townhouse", maxPrice: 5e5 }))!.field, "city");
  assert.equal(nextQuestion(session({ city: "Irvine", type: "Townhouse" }))!.field, "maxPrice");
});

// ---------------------------------------------------------------- describeFilters

test("describeFilters: nothing set reads 'no filters'", () => {
  assert.equal(describeFilters(noFilters), "no filters");
});

test("describeFilters: every filter, in a fixed order", () => {
  assert.equal(describeFilters({
    city: "Irvine", maxPrice: 1_200_000, beds: 3, baths: 2.5, sqft: 1500, type: "SingleFamilyResidence", pool: "True", hasView: "True",
  }), "Irvine · under $1,200,000 · 3+ bd · 2.5+ ba · 1,500+ sqft · Single Family Residence · pool · view");
});

test("describeFilters: single filters", () => {
  assert.equal(describeFilters({ ...noFilters, city: "Tustin" }), "Tustin");
  assert.equal(describeFilters({ ...noFilters, maxPrice: 950_000 }), "under $950,000");
  assert.equal(describeFilters({ ...noFilters, type: "Condominium" }), "Condominium");
  assert.equal(describeFilters({ ...noFilters, type: "UnimprovedLand" }), "Unimproved Land");
  assert.equal(describeFilters({ ...noFilters, pool: "True" }), "pool");
});

test("describeFilters: 0 values are treated as no filter", () => {
  assert.equal(describeFilters({ ...noFilters, maxPrice: 0, beds: 0, sqft: 0 }), "no filters");
});
