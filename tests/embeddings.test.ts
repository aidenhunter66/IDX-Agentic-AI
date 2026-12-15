// Embeddings plumbing (src/embeddings.ts) without calling OpenAI: fetch is
// replaced by a fake, and the index files go to a temp IDX_DATA_DIR.
// (tests/semantic.test.ts covers the real API and the real saved index.)
import { test, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-emb-"));
process.env.IDX_DATA_DIR = tmpDir;
const { embedTexts, embedQuery, saveIndex, loadIndex, topK, cosine, listingText, DIMS, MODEL, DATA_DIR } =
  await import("../src/embeddings.ts");

const realFetch = globalThis.fetch;
const realKey = process.env.OPENAI_EMBEDDINGS_KEY;
after(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENAI_EMBEDDINGS_KEY; else process.env.OPENAI_EMBEDDINGS_KEY = realKey;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- fake OpenAI

type Call = { url: string; init: RequestInit; body: { model: string; input: string[] } };
let calls: Call[] = [];
let replies: (() => Response | Promise<Response>)[] = [];
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const embeddingsReply = (...vectors: number[][]) => () => json({ data: vectors.map((embedding, index) => ({ index, embedding })) });

beforeEach(() => {
  calls = [];
  replies = [];
  process.env.OPENAI_EMBEDDINGS_KEY = "sk-test-0000000000000000";
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    const next = replies.shift();
    if (!next) throw new Error("unexpected fetch");
    return next();
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const close = (a: ArrayLike<number>, b: number[]) =>
  assert.ok(b.every((x, i) => Math.abs(a[i] - x) < 1e-6), `${Array.from(a)} != ${b}`);

test("DATA_DIR follows IDX_DATA_DIR", () => {
  assert.equal(DATA_DIR, tmpDir);
});

test("embedTexts: one request with the model, the key, and every text", async () => {
  replies.push(embeddingsReply([1, 0], [0, 1]));
  await embedTexts(["first", "second"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/embeddings");
  assert.equal(calls[0].init.method, "POST");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer sk-test-0000000000000000");
  assert.deepEqual(calls[0].body, { model: MODEL, input: ["first", "second"] });
});

test("embedTexts: whitespace is collapsed, empty text becomes ' ', long text is capped at 8000 chars", async () => {
  replies.push(embeddingsReply([1], [1], [1]));
  await embedTexts(["  lots \n\n of\tspace  ", "   ", "x".repeat(20_000)]);
  const [a, b, c] = calls[0].body.input;
  assert.equal(a, "lots of space");
  assert.equal(b, " ");
  assert.equal(c.length, 8000);
});

test("embedTexts: results come back in input order even if the API reorders them", async () => {
  replies.push(() => json({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }));
  const [first, second] = await embedTexts(["a", "b"]);
  close(first, [1, 0]);
  close(second, [0, 1]);
});

test("embedTexts: vectors are normalized to unit length", async () => {
  replies.push(embeddingsReply([3, 4], [0, 0, 10]));
  const [a, b] = await embedTexts(["a", "b"]);
  close(a, [0.6, 0.8]);
  close(b, [0, 0, 1]);
  assert.ok(a instanceof Float32Array);
});

test("embedTexts: an all-zero vector stays zero instead of becoming NaN", async () => {
  replies.push(embeddingsReply([0, 0, 0]));
  const [v] = await embedTexts(["a"]);
  close(v, [0, 0, 0]);
});

test("embedQuery: embeds one text and returns its vector", async () => {
  replies.push(embeddingsReply([0, 5]));
  close(await embedQuery("hello"), [0, 1]);
  assert.deepEqual(calls[0].body.input, ["hello"]);
});

test("embedTexts: a 400 fails at once with the status and the start of the body", async () => {
  replies.push(() => new Response("bad input " + "x".repeat(1000), { status: 400 }));
  await assert.rejects(embedTexts(["a"]), (err: Error) => {
    assert.match(err.message, /^OpenAI embeddings failed \(400\): bad input x+$/);
    assert.ok(err.message.length < 360, "body is cut to 300 chars");
    return true;
  });
  assert.equal(calls.length, 1, "a client error is not retried");
});

test("embedTexts: 401 is not retried either", async () => {
  replies.push(() => new Response("invalid key", { status: 401 }));
  await assert.rejects(embedTexts(["a"]), /\(401\): invalid key/);
  assert.equal(calls.length, 1);
});

test("embedTexts: a 429 is retried after Retry-After, then succeeds", async () => {
  replies.push(() => new Response("slow down", { status: 429, headers: { "retry-after": "0.01" } }));
  replies.push(embeddingsReply([1, 0]));
  const [v] = await embedTexts(["a"]);
  close(v, [1, 0]);
  assert.equal(calls.length, 2);
});

test("embedTexts: 500s are retried too", async () => {
  replies.push(() => new Response("oops", { status: 500, headers: { "retry-after": "0.01" } }));
  replies.push(() => new Response("oops", { status: 503, headers: { "retry-after": "0.01" } }));
  replies.push(embeddingsReply([0, 1]));
  close((await embedTexts(["a"]))[0], [0, 1]);
  assert.equal(calls.length, 3);
});

test("embedTexts: gives up after 6 retries (7 requests) and reports the last status", async () => {
  for (let i = 0; i < 7; i++) replies.push(() => new Response("still down", { status: 502, headers: { "retry-after": "0.001" } }));
  await assert.rejects(embedTexts(["a"]), /\(502\): still down/);
  assert.equal(calls.length, 7);
});

test("embedTexts: a network error (no response) is retried", async () => {
  replies.push(() => { throw new TypeError("fetch failed"); });
  replies.push(embeddingsReply([1]));
  close((await embedTexts(["a"]))[0], [1]); // waits ~1s (first backoff step)
  assert.equal(calls.length, 2);
});

// ---------------------------------------------------------------- saved index

const row = (fill: number) => new Float32Array(DIMS).fill(fill);
const vectorsOf = (...rows: Float32Array[]) => {
  const out = new Float32Array(rows.length * DIMS);
  rows.forEach((r, i) => out.set(r, i * DIMS));
  return out;
};

test("loadIndex: null when nothing has been built", () => {
  assert.equal(loadIndex(), null);
});

test("saveIndex -> loadIndex round-trips ids, metadata and every float", () => {
  const vectors = vectorsOf(row(0.25), row(-0.5), row(1 / 3));
  saveIndex({ model: MODEL, builtAt: "2026-12-01T00:00:00Z", scope: "test", ids: [10, 20, 30], vectors });
  const loaded = loadIndex()!;
  assert.deepEqual(loaded.ids, [10, 20, 30]);
  assert.equal(loaded.model, MODEL);
  assert.equal(loaded.scope, "test");
  assert.equal(loaded.builtAt, "2026-12-01T00:00:00Z");
  assert.equal(loaded.vectors.length, 3 * DIMS);
  assert.deepEqual(Array.from(loaded.vectors), Array.from(vectors));
  assert.equal(fs.statSync(path.join(tmpDir, "listing-vectors.bin")).size, 3 * DIMS * 4);
});

test("saveIndex writes only a slice when given a subarray view", () => {
  const big = vectorsOf(row(9), row(1), row(2));
  saveIndex({ model: MODEL, builtAt: "", scope: "slice", ids: [1, 2], vectors: big.subarray(DIMS) });
  assert.deepEqual(Array.from(loadIndex()!.vectors), Array.from(vectorsOf(row(1), row(2))));
});

test("loadIndex refuses an index built with another model", () => {
  saveIndex({ model: "text-embedding-ada-002", builtAt: "", scope: "", ids: [1], vectors: vectorsOf(row(1)) });
  assert.throws(() => loadIndex(), /doesn't match text-embedding-3-small; rebuild it/);
});

test("loadIndex refuses an index whose vector count doesn't match its ids", () => {
  saveIndex({ model: MODEL, builtAt: "", scope: "", ids: [1, 2, 3], vectors: vectorsOf(row(1), row(2)) });
  assert.throws(() => loadIndex(), /rebuild it/);
});

test("loadIndex: null if only one of the two files exists", () => {
  saveIndex({ model: MODEL, builtAt: "", scope: "", ids: [1], vectors: vectorsOf(row(1)) });
  fs.rmSync(path.join(tmpDir, "listing-vectors.bin"));
  assert.equal(loadIndex(), null);
});

// ---------------------------------------------------------------- ranking

const basis = (i: number) => { const v = new Float32Array(DIMS); v[i] = 1; return v; };
const mix = (a: number, b: number) => { const v = new Float32Array(DIMS); const l = Math.hypot(a, b); v[0] = a / l; v[1] = b / l; return v; };
const index = { model: MODEL, builtAt: "", scope: "", ids: [1, 2, 3, 4], vectors: vectorsOf(basis(0), basis(1), mix(1, 1), mix(1, -1)) };

test("cosine: a zero vector scores 0 against anything", () => {
  assert.equal(cosine(new Float32Array(DIMS), basis(0)), 0);
});

test("topK: all results when k is larger than the index, best first", () => {
  const r = topK(mix(2, 1), index, 50);
  assert.equal(r.length, 4);
  assert.equal(r[0].id, 3);
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].score >= r[i].score);
});

test("topK: k = 0 returns nothing", () => {
  assert.deepEqual(topK(basis(0), index, 0), []);
});

test("topK: an empty allowed set returns nothing; unknown allowed ids are ignored", () => {
  assert.deepEqual(topK(basis(0), index, 5, new Set()), []);
  assert.deepEqual(topK(basis(0), index, 5, new Set([4, 999])).map((r) => r.id), [4]);
});

test("topK: scores are cosine similarities (1 for an exact match, negative for opposite)", () => {
  const neg = new Float32Array(DIMS); neg[1] = -1;
  const r = topK(neg, index, 4);
  assert.equal(r[r.length - 1].id, 2);
  assert.ok(Math.abs(r[r.length - 1].score + 1) < 1e-6);
  assert.ok(Math.abs(topK(basis(1), index, 1)[0].score - 1) < 1e-6);
});

test("topK on an empty index returns nothing", () => {
  assert.deepEqual(topK(basis(0), { ...index, ids: [], vectors: new Float32Array() }, 5), []);
});

// ---------------------------------------------------------------- listing text

const blank = { id: 1, L_Type_: null, L_City: null, L_Keyword2: null, LM_Dec_3: null, LM_Int2_3: null,
  YearBuilt: null, L_SystemPrice: null, ArchitecturalStyle: null, View: null, L_Remarks: null };

test("listingText: no type or city falls back to 'Home in California'", () => {
  assert.equal(listingText(blank), "Home in California, CA.");
});

test("listingText: 0 beds (studio) is kept; missing baths are 0", () => {
  assert.equal(listingText({ ...blank, L_City: "Irvine", L_Keyword2: 0 }), "Home in Irvine, CA. 0 beds, 0 baths.");
});

test("listingText: baths text is normalized ('2.00' -> 2)", () => {
  assert.match(listingText({ ...blank, L_Keyword2: 3, LM_Dec_3: "2.00" }), /3 beds, 2 baths\./);
});

test("listingText: 0 sqft, year and price are left out rather than printed as 0", () => {
  assert.equal(listingText({ ...blank, LM_Int2_3: 0, YearBuilt: 0, L_SystemPrice: 0 }), "Home in California, CA.");
});

test("listingText: CamelCase styles and comma lists become readable words", () => {
  const text = listingText({ ...blank, L_Type_: "UnimprovedLand", ArchitecturalStyle: "MidCentury,Modern", View: "Ocean,CityLights" });
  assert.equal(text, "Unimproved Land in California, CA. Style: Mid Century, Modern. View: Ocean, City Lights.");
});

test("listingText: whitespace-only remarks add nothing", () => {
  assert.equal(listingText({ ...blank, L_Remarks: "  \n\t " }), "Home in California, CA.");
});
