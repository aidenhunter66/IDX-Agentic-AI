// One-time job: embeds every active listing and saves the vectors to data/.
// Re-run it if the listings change or the embedding model changes.
//
//   node build-index.ts                 # all active listings (~$0.40)
//   node build-index.ts --city Irvine   # one city, for a quick test
//
// Progress is saved after every page, so if the run stops (network error, rate
// limit, Ctrl-C), running the same command again continues where it left off
// instead of paying to re-embed what's already done.
import fs from "node:fs";
import path from "node:path";
import { embedTexts, listingText, saveIndex, MODEL, DIMS, DATA_DIR, type IndexRow } from "../../src/embeddings.ts";
import { query, closePool } from "../../src/db.ts";

const PAGE = 1000;   // rows fetched from MySQL at a time
const BATCH = 200;   // texts per OpenAI request (limit: 2048 texts / 300k tokens)

const PROGRESS_VECTORS = path.join(DATA_DIR, "build-progress.bin");
const PROGRESS_META = path.join(DATA_DIR, "build-progress.json");

const args = process.argv.slice(2);
const cityFlag = args.indexOf("--city");
const city = cityFlag === -1 ? null : args.slice(cityFlag + 1).join(" ");
if (cityFlag !== -1 && !city) {
  console.error('Usage: node build-index.ts [--city "<City>"]');
  process.exit(1);
}
const scope = city ?? "all active listings";

// Ids embedded by an earlier, unfinished run of the same build (same model and scope).
function loadProgress(): number[] {
  if (!fs.existsSync(PROGRESS_META) || !fs.existsSync(PROGRESS_VECTORS)) return [];
  const meta = JSON.parse(fs.readFileSync(PROGRESS_META, "utf8"));
  if (meta.model !== MODEL || meta.scope !== scope) return [];
  // Vectors are written before ids, so drop any vectors past the last saved id.
  fs.truncateSync(PROGRESS_VECTORS, meta.ids.length * DIMS * 4);
  return meta.ids;
}

try {
  const where = `WHERE L_Status = 'Active'${city ? " AND L_City = ?" : ""}`;
  const cityParams = city ? [city] : [];
  const [{ n: total }] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM rets_property ${where}`, cityParams);
  if (total === 0) {
    console.error(`No active listings${city ? ` in ${city}` : ""}.`);
    process.exit(1);
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const ids = loadProgress();
  if (ids.length) {
    console.error(`Resuming: ${ids.length}/${total} already embedded.`);
  } else {
    fs.writeFileSync(PROGRESS_VECTORS, "");
  }
  const start = Date.now();
  const resumedFrom = ids.length;
  let lastId = ids.length ? ids[ids.length - 1] : 0;

  // Keyset pagination (id > lastId) stays fast all the way through, unlike OFFSET.
  while (true) {
    const rows = await query<IndexRow>(
      `SELECT id, L_Type_, L_City, L_Keyword2, LM_Dec_3, LM_Int2_3, YearBuilt, L_SystemPrice,
              ArchitecturalStyle, View, L_Remarks
       FROM rets_property ${where} AND id > ? ORDER BY id LIMIT ${PAGE}`,
      [...cityParams, lastId]
    );
    if (rows.length === 0) break;

    const pageVectors = new Float32Array(rows.length * DIMS);
    for (let i = 0; i < rows.length; i += BATCH) {
      const vecs = await embedTexts(rows.slice(i, i + BATCH).map(listingText));
      vecs.forEach((vec, j) => pageVectors.set(vec, (i + j) * DIMS));
    }
    fs.appendFileSync(PROGRESS_VECTORS, Buffer.from(pageVectors.buffer));
    ids.push(...rows.map((r) => r.id));
    fs.writeFileSync(PROGRESS_META, JSON.stringify({ model: MODEL, scope, ids }));
    lastId = rows[rows.length - 1].id;

    const secs = (Date.now() - start) / 1000;
    const eta = (secs / (ids.length - resumedFrom)) * (total - ids.length);
    console.error(`${ids.length}/${total} embedded (${Math.round(secs)}s, ~${Math.ceil(eta / 60)} min left)`);
  }

  const buf = fs.readFileSync(PROGRESS_VECTORS);
  saveIndex({
    model: MODEL,
    builtAt: new Date().toISOString(),
    scope,
    ids,
    vectors: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4),
  });
  fs.rmSync(PROGRESS_VECTORS);
  fs.rmSync(PROGRESS_META);
  console.log(`Indexed ${ids.length} listings${city ? ` in ${city}` : ""} with ${MODEL}.`);
} catch (err) {
  console.error(`\nStopped: ${(err as Error).message}\nRun the same command again to continue where it left off.`);
  process.exitCode = 1;
} finally {
  await closePool();
}
