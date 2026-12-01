import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.loadEnvFile(path.join(os.homedir(), ".openclaw", ".env"));

// OpenAI embeddings, called directly. UCSB's AI Commons gateway (OPENAI_BASE_URL)
// has no embeddings model, so this uses a separate OpenAI key, OPENAI_EMBEDDINGS_KEY.
// Vectors from different models can't be compared: changing MODEL means rebuilding the index.
export const MODEL = "text-embedding-3-small";
export const DIMS = 1536;
const ENDPOINT = "https://api.openai.com/v1/embeddings";
const MAX_CHARS = 8000;   // handbook's safety cap; the model's limit is ~8k tokens
const MAX_RETRIES = 6;

export const DATA_DIR = process.env.IDX_DATA_DIR ?? path.join(import.meta.dirname, "..", "data");
const VECTORS_FILE = path.join(DATA_DIR, "listing-vectors.bin");
const META_FILE = path.join(DATA_DIR, "listing-vectors.json");

function apiKey() {
  const key = process.env.OPENAI_EMBEDDINGS_KEY;
  if (!key) throw new Error("OPENAI_EMBEDDINGS_KEY is not set in ~/.openclaw/.env");
  return key;
}

// Scales a vector to length 1, so cosine similarity is just a dot product.
function normalize(v: Float32Array) {
  let sum = 0;
  for (const x of v) sum += x * x;
  const len = Math.sqrt(sum) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= len;
  return v;
}

// One vector per text, in the same order. Retries on rate limits (429) and
// server errors, waiting as long as OpenAI asks (or with exponential backoff).
export async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  const input = texts.map((t) => t.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS) || " ");
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey()}` },
        body: JSON.stringify({ model: MODEL, input }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      // Network error or timeout (no response at all): retry the same way.
      if (attempt >= MAX_RETRIES) throw new Error(`OpenAI embeddings request failed: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    if (res.ok) {
      const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
      return json.data.sort((a, b) => a.index - b.index).map((d) => normalize(Float32Array.from(d.embedding)));
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= MAX_RETRIES) {
      const body = (await res.text()).slice(0, 300);
      throw new Error(`OpenAI embeddings failed (${res.status}): ${body}`);
    }
    const wait = Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait));
  }
}

export async function embedQuery(text: string) {
  return (await embedTexts([text]))[0];
}

// "SingleFamilyResidence" -> "Single Family Residence", "Mountains,Panoramic" -> "Mountains, Panoramic"
const words = (s: string | null) => s?.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/,/g, ", ") ?? null;

export type IndexRow = {
  id: number;
  L_Type_: string | null;
  L_City: string | null;
  L_Keyword2: number | null;
  LM_Dec_3: string | null;
  LM_Int2_3: number | null;
  YearBuilt: number | null;
  L_SystemPrice: number | null;
  ArchitecturalStyle: string | null;
  View: string | null;
  L_Remarks: string | null;
};

// The text that gets embedded for a listing: the handbook's fields (type, city,
// beds, baths, sqft, year, price, remarks) plus style and view, which are what
// descriptive searches ("craftsman with mountain views") usually ask about.
export function listingText(r: IndexRow) {
  return [
    `${words(r.L_Type_) ?? "Home"} in ${r.L_City ?? "California"}, CA.`,
    r.L_Keyword2 != null ? `${r.L_Keyword2} beds, ${Number(r.LM_Dec_3 ?? 0)} baths.` : null,
    r.LM_Int2_3 ? `${r.LM_Int2_3} sq ft.` : null,
    r.YearBuilt ? `Built ${r.YearBuilt}.` : null,
    r.L_SystemPrice ? `Price: $${r.L_SystemPrice.toLocaleString("en-US")}.` : null,
    r.ArchitecturalStyle ? `Style: ${words(r.ArchitecturalStyle)}.` : null,
    r.View ? `View: ${words(r.View)}.` : null,
    r.L_Remarks?.replace(/\s+/g, " ").trim(),
  ].filter(Boolean).join(" ");
}

// The saved index: vectors[i * DIMS .. (i + 1) * DIMS] belongs to ids[i] (rets_property.id).
export type VectorIndex = { model: string; builtAt: string; scope: string; ids: number[]; vectors: Float32Array };

export function saveIndex(index: VectorIndex) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const { vectors, ...meta } = index;
  fs.writeFileSync(VECTORS_FILE, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength));
  fs.writeFileSync(META_FILE, JSON.stringify(meta));
}

export function loadIndex(): VectorIndex | null {
  if (!fs.existsSync(META_FILE) || !fs.existsSync(VECTORS_FILE)) return null;
  const meta = JSON.parse(fs.readFileSync(META_FILE, "utf8"));
  const buf = fs.readFileSync(VECTORS_FILE);
  const vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  if (meta.model !== MODEL || vectors.length !== meta.ids.length * DIMS) {
    throw new Error(`Index in ${DATA_DIR} doesn't match ${MODEL}; rebuild it with build-index.ts`);
  }
  return { ...meta, vectors };
}

// Cosine similarity of two unit vectors.
export function cosine(a: Float32Array, b: Float32Array) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

// Top k listings by similarity to the query vector, best first. If `allowed` is
// given, only those ids are considered (used for city/price/etc. filters).
export function topK(query: Float32Array, index: VectorIndex, k: number, allowed?: Set<number>) {
  const scored: { id: number; score: number }[] = [];
  for (let i = 0; i < index.ids.length; i++) {
    const id = index.ids[i];
    if (allowed && !allowed.has(id)) continue;
    scored.push({ id, score: cosine(query, index.vectors.subarray(i * DIMS, (i + 1) * DIMS)) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, k);
}
