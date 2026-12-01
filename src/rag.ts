import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, DIMS, MODEL, cosine, embedQuery, embedTexts } from "./embeddings.ts";

// Week 8 RAG: chunk documents -> embed chunks -> retrieve the closest chunks for a
// question -> have the LLM answer using only those chunks.

export type Doc = { title: string; content: string };
export type Chunk = { source: string; chunk: string };
export type KnowledgeIndex = { model: string; builtAt: string; chunks: Chunk[]; vectors: Float32Array };

const CHUNKS_FILE = path.join(DATA_DIR, "knowledge-chunks.json");
const VECTORS_FILE = path.join(DATA_DIR, "knowledge-vectors.bin");

// Handbook chunker (600 chars, 100 overlap), with one change: a chunk ends at the
// last line break before the limit (or, failing that, the last space), so
// definitions and column names aren't cut mid-word. The overlap likewise starts
// at a line or word boundary.
export function chunkText(text: string, chunkSize = 600, overlap = 100): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end);
      const sp = text.lastIndexOf(" ", end);
      if (nl > start + chunkSize / 2) end = nl;
      else if (sp > start + chunkSize / 2) end = sp;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= text.length) break;
    // Step back `overlap` chars, then forward to the next line (or word) start.
    let next = end - overlap;
    const lineStart = text.indexOf("\n", next);
    const wordStart = text.indexOf(" ", next);
    if (lineStart !== -1 && lineStart < end) next = lineStart + 1;
    else if (wordStart !== -1 && wordStart < end) next = wordStart + 1;
    start = Math.max(next, start + 1);
  }
  return chunks;
}

// Split a markdown document at its headings so no chunk spans two sections, then
// chunk each section. Every chunk is labeled with its document and section
// ("Database Schema › california_sold columns") so it keeps its context.
export function chunkDocs(docs: Doc[]): Chunk[] {
  const out: Chunk[] = [];
  for (const doc of docs) {
    for (const section of doc.content.split(/^(?=#{1,3} )/m)) {
      const heading = section.match(/^#{1,3} (.+)$/m)?.[1].trim();
      const body = section.replace(/^#{1,3} .+\n?/, "").trim();
      if (!body) continue;
      const label = heading && heading !== doc.title ? `${doc.title} › ${heading}` : doc.title;
      for (const chunk of chunkText(body)) out.push({ source: doc.title, chunk: `[${label}]\n${chunk}` });
    }
  }
  return out;
}

export async function indexDocuments(docs: Doc[], log = (_: string) => {}): Promise<KnowledgeIndex> {
  const chunks = chunkDocs(docs);
  const vectors = new Float32Array(chunks.length * DIMS);
  const BATCH = 100;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const vecs = await embedTexts(chunks.slice(i, i + BATCH).map((c) => c.chunk));
    vecs.forEach((v, j) => vectors.set(v, (i + j) * DIMS));
    log(`embedded ${Math.min(i + BATCH, chunks.length)}/${chunks.length} chunks`);
  }
  return { model: MODEL, builtAt: new Date().toISOString(), chunks, vectors };
}

export function saveKnowledge(index: KnowledgeIndex) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(VECTORS_FILE, Buffer.from(index.vectors.buffer, index.vectors.byteOffset, index.vectors.byteLength));
  fs.writeFileSync(CHUNKS_FILE, JSON.stringify({ model: index.model, builtAt: index.builtAt, chunks: index.chunks }));
}

export function loadKnowledge(): KnowledgeIndex | null {
  if (!fs.existsSync(CHUNKS_FILE) || !fs.existsSync(VECTORS_FILE)) return null;
  const meta = JSON.parse(fs.readFileSync(CHUNKS_FILE, "utf8"));
  const buf = fs.readFileSync(VECTORS_FILE);
  const vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  if (meta.model !== MODEL || vectors.length !== meta.chunks.length * DIMS) {
    throw new Error("Knowledge index is stale. Run: node skills/knowledge/build-knowledge.ts");
  }
  return { ...meta, vectors };
}

export type Retrieved = Chunk & { score: number };

export function retrieveWith(qVec: Float32Array, index: KnowledgeIndex, topK = 4): Retrieved[] {
  return index.chunks
    .map((c, i) => ({ ...c, score: cosine(qVec, index.vectors.subarray(i * DIMS, (i + 1) * DIMS)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export async function retrieve(question: string, index: KnowledgeIndex, topK = 4) {
  return retrieveWith(await embedQuery(question), index, topK);
}

// Chat model for answers. The handbook uses gpt-4o-mini; the UCSB gateway offers
// Claude models through the same OpenAI-style API.
const CHAT_MODEL = process.env.IDX_RAG_MODEL ?? "claude-v4.5-haiku";

export function buildPrompt(question: string, chunks: Chunk[]) {
  const context = chunks.map((c, i) => `[${i + 1}] (source: ${c.source})\n${c.chunk}`).join("\n\n");
  return [
    "Answer the question using ONLY the context below. If the context doesn't contain the answer,",
    "say you don't have that in your sources instead of guessing.",
    "Be concise (WhatsApp message: short paragraphs or a short list, *bold* for key terms, no tables or headers).",
    "When listing columns, list every column the context gives for that table.",
    "",
    `Context:\n${context}`,
    "",
    `Question: ${question}`,
  ].join("\n");
}

export async function generate(prompt: string): Promise<string> {
  const base = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: CHAT_MODEL, messages: [{ role: "user", content: prompt }], max_tokens: 800, temperature: 0 }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Chat request failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

export async function ragAnswer(question: string, index: KnowledgeIndex, topK = 4) {
  const chunks = await retrieve(question, index, topK);
  const answer = await generate(buildPrompt(question, chunks));
  return { answer, sources: [...new Set(chunks.map((c) => c.source))], chunks };
}
