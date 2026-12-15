// Offline edge cases for the Week 8 RAG pieces (src/rag.ts): chunking odd
// input, section labels, the prompt, and ranking with a fake index.
// tests/rag.test.ts covers the real knowledge index and LLM answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, chunkDocs, buildPrompt, retrieveWith } from "../src/rag.ts";
import { DIMS, MODEL } from "../src/embeddings.ts";

// ---------------------------------------------------------------- chunkText

test("chunkText: empty or whitespace-only text gives no chunks", () => {
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("   \n\n  "), []);
});

test("chunkText: text shorter than a chunk is one trimmed chunk", () => {
  assert.deepEqual(chunkText("  short text \n"), ["short text"]);
  const exact = "a".repeat(600);
  assert.deepEqual(chunkText(exact), [exact]);
});

test("chunkText: no chunk is longer than chunkSize", () => {
  const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  for (const c of chunkText(text)) assert.ok(c.length <= 600, `${c.length}`);
  for (const c of chunkText(text, 100, 20)) assert.ok(c.length <= 100, `${c.length}`);
});

test("chunkText: one long word with no spaces is cut hard but fully covered and terminates", () => {
  const text = "x".repeat(2000);
  const chunks = chunkText(text, 600, 100);
  assert.ok(chunks.length >= 4 && chunks.length < 10, `${chunks.length} chunks`);
  assert.ok(chunks.every((c) => c.length <= 600));
  assert.equal(chunks[chunks.length - 1].length > 0, true);
});

test("chunkText: every word of the input appears in some chunk", () => {
  const words = Array.from({ length: 500 }, (_, i) => `w${i}`);
  const chunks = chunkText(words.join(" "), 120, 30);
  const seen = new Set(chunks.flatMap((c) => c.split(/\s+/)));
  for (const w of words) assert.ok(seen.has(w), `${w} missing`);
});

test("chunkText: no word is ever split across chunks when there are spaces", () => {
  const words = Array.from({ length: 300 }, (_, i) => `token${i}`);
  const valid = new Set(words);
  for (const c of chunkText(words.join(" "), 100, 25)) {
    for (const w of c.split(/\s+/)) assert.ok(valid.has(w), `partial word "${w}"`);
  }
});

test("chunkText: zero overlap still makes progress and covers everything", () => {
  const words = Array.from({ length: 200 }, (_, i) => `z${i}`);
  const chunks = chunkText(words.join(" "), 80, 0);
  const seen = new Set(chunks.flatMap((c) => c.split(/\s+/)));
  assert.equal(seen.size, words.length);
});

test("chunkText: overlap larger than chunk size still terminates", () => {
  const chunks = chunkText("abc ".repeat(100), 50, 80);
  assert.ok(chunks.length > 0 && chunks.length < 1000);
});

// ---------------------------------------------------------------- chunkDocs

test("chunkDocs: a document with no headings is labeled with its title", () => {
  assert.deepEqual(chunkDocs([{ title: "Glossary", content: "DOM: days on market." }]),
    [{ source: "Glossary", chunk: "[Glossary]\nDOM: days on market." }]);
});

test("chunkDocs: a heading equal to the title isn't repeated in the label", () => {
  const [c] = chunkDocs([{ title: "Glossary", content: "# Glossary\nDOM: days on market." }]);
  assert.equal(c.chunk, "[Glossary]\nDOM: days on market.");
});

test("chunkDocs: #, ## and ### start sections; #### doesn't", () => {
  const content = "# A\na body\n## B\nb body\n### C\nc body\n#### D\nd body";
  const labels = chunkDocs([{ title: "Doc", content }]).map((c) => c.chunk.split("\n")[0]);
  assert.deepEqual(labels, ["[Doc › A]", "[Doc › B]", "[Doc › C]"]);
  assert.match(chunkDocs([{ title: "Doc", content }])[2].chunk, /#### D\nd body/);
});

test("chunkDocs: headings with no body are skipped", () => {
  const chunks = chunkDocs([{ title: "Doc", content: "# Empty\n\n# Full\ntext" }]);
  assert.deepEqual(chunks.map((c) => c.chunk), ["[Doc › Full]\ntext"]);
});

test("chunkDocs: intro text before the first heading keeps the doc title", () => {
  const chunks = chunkDocs([{ title: "Doc", content: "intro\n# S\nbody" }]);
  assert.deepEqual(chunks.map((c) => c.chunk), ["[Doc]\nintro", "[Doc › S]\nbody"]);
});

test("chunkDocs: '#' without a space (like #hashtag) is not a heading", () => {
  const chunks = chunkDocs([{ title: "Doc", content: "#hashtag line\nmore" }]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].chunk, "[Doc]\n#hashtag line\nmore");
});

test("chunkDocs: every chunk's source is its document; several docs stay separate", () => {
  const chunks = chunkDocs([{ title: "One", content: "# X\nx" }, { title: "Two", content: "# Y\ny" }]);
  assert.deepEqual(chunks.map((c) => c.source), ["One", "Two"]);
});

test("chunkDocs: no docs -> no chunks", () => {
  assert.deepEqual(chunkDocs([]), []);
});

// ---------------------------------------------------------------- buildPrompt

test("buildPrompt: numbered context blocks with sources, then the question last", () => {
  const p = buildPrompt("What is DOM?", [{ source: "Glossary", chunk: "DOM = days" }, { source: "Schema", chunk: "col" }]);
  assert.match(p, /Context:\n\[1\] \(source: Glossary\)\nDOM = days\n\n\[2\] \(source: Schema\)\ncol\n\nQuestion: What is DOM\?$/);
});

test("buildPrompt: with no chunks the instructions to refuse are still there", () => {
  const p = buildPrompt("anything", []);
  assert.match(p, /ONLY the context/);
  assert.match(p, /don't have that in your sources/);
  assert.match(p, /Context:\n\n\nQuestion: anything$/);
});

// ---------------------------------------------------------------- retrieveWith

const vec = (i: number) => { const v = new Float32Array(DIMS); v[i] = 1; return v; };
const kIndex = (n: number) => {
  const vectors = new Float32Array(n * DIMS);
  for (let i = 0; i < n; i++) vectors.set(vec(i), i * DIMS);
  return { model: MODEL, builtAt: "", chunks: Array.from({ length: n }, (_, i) => ({ source: `S${i}`, chunk: `c${i}` })), vectors };
};

test("retrieveWith: best match first, with its score, default top 4", () => {
  const q = new Float32Array(DIMS); q[2] = 0.9; q[5] = 0.4; q[0] = 0.1;
  const r = retrieveWith(q, kIndex(8));
  assert.equal(r.length, 4);
  assert.deepEqual(r.slice(0, 3).map((c) => c.chunk), ["c2", "c5", "c0"]);
  assert.ok(Math.abs(r[0].score - 0.9) < 1e-6);
  assert.equal(r[0].source, "S2");
});

test("retrieveWith: topK larger than the index returns everything; topK 0 nothing", () => {
  assert.equal(retrieveWith(vec(0), kIndex(3), 10).length, 3);
  assert.deepEqual(retrieveWith(vec(0), kIndex(3), 0), []);
});

test("retrieveWith: empty index -> nothing", () => {
  assert.deepEqual(retrieveWith(vec(0), { model: MODEL, builtAt: "", chunks: [], vectors: new Float32Array() }), []);
});
