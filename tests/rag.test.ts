// Week 8 RAG. Chunking and prompt building are offline; retrieval needs the
// knowledge index (skills/knowledge/build-knowledge.ts) and OpenAI embeddings;
// answer tests also call the UCSB chat gateway.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chunkText, chunkDocs, buildPrompt, loadKnowledge, retrieve, ragAnswer } from "../src/rag.ts";
import { query, closePool } from "../src/db.ts";

after(closePool);

test("chunkText: handbook sizes (600 chars, 100 overlap) and covers the whole text", () => {
  const text = "x".repeat(1500);
  const chunks = chunkText(text);
  assert.deepEqual(chunks.map((c) => c.length), [600, 600, 500]);
});

test("chunkText: breaks at line ends, never mid-word", () => {
  const words = Array.from({ length: 300 }, (_, i) => `Field${i}`);
  const text = words.join(", ");
  for (const chunk of chunkText(text)) {
    for (const w of chunk.split(/[,\s]+/).filter(Boolean)) assert.match(w, /^Field\d+$/, `cut word: ${w}`);
  }
  const lines = Array.from({ length: 40 }, (_, i) => `- line ${i} with some text after it`).join("\n");
  for (const chunk of chunkText(lines)) assert.match(chunk, /^- line \d+/);
});

test("chunkText: consecutive chunks overlap so nothing falls between them", () => {
  const text = Array.from({ length: 200 }, (_, i) => `w${i}`).join(" ");
  const chunks = chunkText(text);
  for (let i = 1; i < chunks.length; i++) {
    const lastWordBefore = chunks[i - 1].split(" ").pop()!;
    assert.ok(chunks[i].includes(lastWordBefore), "expected overlap");
  }
  const all = new Set(chunks.flatMap((c) => c.split(" ")));
  for (let i = 0; i < 200; i++) assert.ok(all.has(`w${i}`));
});

test("chunkDocs: chunks never mix sections and carry 'Doc › Section' labels", () => {
  const chunks = chunkDocs([{ title: "Schema", content: "# Schema\nintro\n## table_a columns\nA1, A2\n## table_b columns\nB1, B2" }]);
  assert.deepEqual(chunks.map((c) => c.chunk), [
    "[Schema]\nintro", "[Schema › table_a columns]\nA1, A2", "[Schema › table_b columns]\nB1, B2"]);
  assert.ok(chunks.every((c) => c.source === "Schema"));
});

test("prompt tells the model to use only the context and admit when it can't answer", () => {
  const p = buildPrompt("What is DOM?", [{ source: "Glossary", chunk: "DOM means Days on Market." }]);
  assert.match(p, /ONLY the context/);
  assert.match(p, /don't have that in your sources/);
  assert.match(p, /\(source: Glossary\)\nDOM means Days on Market\./);
  assert.match(p, /Question: What is DOM\?$/);
});

const index = loadKnowledge();

test("the knowledge index has all four sources", () => {
  assert.ok(index, "no knowledge index: run build-knowledge.ts");
  const sources = new Set(index.chunks.map((c) => c.source));
  assert.deepEqual([...sources].sort(),
    ["Database Schema", "Market Summaries", "Real Estate Glossary", "Trestle RESO Property Fields"]);
});

test("retrieval: each test question finds the right source first", async () => {
  const top = async (q: string) => (await retrieve(q, index!))[0];
  assert.match((await top("What does DOM mean?")).chunk, /Days on Market/);
  assert.match((await top("What columns are in california_sold?")).chunk, /california_sold columns/);
  assert.match((await top("What is a list-to-close ratio?")).chunk, /list-to-close ratio/i);
  assert.equal((await top("What does the RESO field CumulativeDaysOnMarket mean?")).source !== "Market Summaries", true);
});

test("answer: 'What does DOM mean?'", async () => {
  const { answer, sources } = await ragAnswer("What does DOM mean?", index!);
  assert.match(answer, /days on market/i);
  assert.ok(sources.includes("Real Estate Glossary"));
});

test("answer: 'What columns are in california_sold?' lists every column", async () => {
  const { answer } = await ragAnswer("What columns are in california_sold?", index!);
  const cols = (await query<{ Field: string }>("SHOW COLUMNS FROM california_sold")).map((c) => c.Field);
  const missing = cols.filter((c) => !new RegExp(`\\b${c}\\b`).test(answer));
  assert.deepEqual(missing, []);
});

test("answer: 'What is a list-to-close ratio?' gives the formula", async () => {
  const { answer } = await ragAnswer("What is a list-to-close ratio?", index!);
  assert.match(answer, /ClosePrice\s*\/\s*ListPrice/);
  assert.match(answer, /100%/);
});

test("answer: legacy rets_property field names are explained (L_Keyword2 = bedrooms)", async () => {
  const { answer } = await ragAnswer("What is L_Keyword2 in rets_property?", index!);
  assert.match(answer, /bedroom/i);
});

test("answer: off-topic questions are refused instead of made up", async () => {
  const { answer } = await ragAnswer("What is the capital of France?", index!);
  assert.match(answer, /don't have|not in my sources|no information/i);
  assert.doesNotMatch(answer, /Paris/);
});
