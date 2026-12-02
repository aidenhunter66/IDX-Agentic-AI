import { embedQuery, loadIndex, topK } from "../../src/embeddings.ts";
import { activeListingIds, getListingsByIds } from "../../src/listings.ts";
import { parsePropertyQuery, type PropertyFilters } from "../property-search/parser.ts";
import { describeFilters } from "../../src/conversation.ts";
import { listingCard } from "../../src/format.ts";
import { closePool } from "../../src/db.ts";
import { updateSession } from "../../src/session.ts";

const TOP_K = 5;

// Ranks listings by meaning. Hard requirements the parser understands (city,
// max price, beds, pool, ...) are applied first as SQL filters, so "craftsman
// in Pasadena under 1.5M" only ranks Pasadena listings under $1.5M.
export async function semanticSearch(text: string, k = TOP_K, extra: Partial<PropertyFilters> = {}) {
  const index = loadIndex();
  if (!index) throw new Error("No embeddings index yet. Run: node build-index.ts");

  const filters = { ...(await parsePropertyQuery(text)), ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v != null)) };
  // rets_property only has Residential listings, so the parser's "land" type can
  // never match; here "lots of land" is a description, not a type filter.
  if (filters.type === "UnimprovedLand") filters.type = null;
  const hasFilters = Object.values(filters).some((v) => v !== null);
  const allowed = hasFilters ? new Set(await activeListingIds(filters)) : undefined;

  const matches = topK(await embedQuery(text), index, k, allowed);
  const rows = await getListingsByIds(matches.map((m) => m.id));
  const score = new Map(matches.map((m) => [m.id, m.score]));
  return {
    filters: hasFilters ? describeFilters(filters) : null,
    scope: index.scope,
    results: rows.map((row) => ({ row, score: score.get(row.id)! })),
  };
}

if (import.meta.main) {
  const text = process.argv.slice(2).join(" ");
  if (!text) {
    console.error('Usage: node semantic.ts "<description of the home>"');
    process.exit(1);
  }
  try {
    const { filters, scope, results } = await semanticSearch(text);
    if (filters) console.log(`Filters: ${filters}`);
    if (scope !== "all active listings") console.log(`(Index only covers ${scope}.)`);
    if (results.length === 0) {
      console.log("No active listings match those filters. Try removing one (city, price, beds...).");
    } else {
      // Remember the numbering so "similar to #2" works next (recommend skill).
      updateSession("default", { lastShown: results.map(({ row }, i) => ({ n: i + 1, listingId: row.L_ListingID })) });
      console.log(`Top ${results.length} closest matches:\n`);
      console.log(results.map(({ row, score }, i) =>
        `${listingCard(row, i + 1)}\nMatch: ${(score * 100).toFixed(0)}%`).join("\n\n"));
    }
  } finally {
    await closePool();
  }
}
