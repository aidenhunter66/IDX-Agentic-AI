import { query } from "./db.ts";
import { dataRange } from "./market.ts";
import { DIMS, cosine, embedQuery, listingText, type IndexRow, type VectorIndex } from "./embeddings.ts";
import { getListingsByIds, type ListingRow } from "./listings.ts";

// The fields the structured half of the score compares.
export type ScoreFields = { price: number | null; beds: number | null; city: string | null; sqft: number | null };

// Handbook hybrid score, out of 100: up to 60 for structured similarity
// (price, beds, city, sqft) plus up to 40 for meaning (embedding cosine x 40).
// A missing value on either side earns no points for that field.
export function similarityScore(target: ScoreFields, candidate: ScoreFields, semanticSim: number) {
  let score = 0;
  if (target.price != null && candidate.price != null) {
    const priceDiff = Math.abs(target.price - candidate.price);
    if (priceDiff < 50_000) score += 20;
    else if (priceDiff < 150_000) score += 12;
    else if (priceDiff < 300_000) score += 5;
  }
  if (target.beds != null && target.beds === candidate.beds) score += 15;
  if (target.city != null && target.city === candidate.city) score += 15;
  if (target.sqft != null && candidate.sqft != null) {
    const sqftDiff = Math.abs(target.sqft - candidate.sqft);
    if (sqftDiff < 300) score += 10;
    else if (sqftDiff < 700) score += 5;
  }
  score += semanticSim * 40;
  return Math.round(score * 100) / 100;
}

export type CompCheck = {
  compPrice: number | null;  // avg $/sqft of comps x this listing's sqft
  listPrice: number;
  compCount: number;
  deltaPct: number | null;   // + means listed above comps
  sameType: boolean;         // comps are the same type (condo vs condo), not all residential
};

const MIN_SAME_TYPE_COMPS = 3;

// Is the list price supported by recent sales? Handbook comp check: average
// $/sqft of residential sales in the same city, within +/-20% of the size, closed
// in the 6 months up to the newest real sale (future-dated rows are ignored).
// Improvement: compare condos with condos, houses with houses, when there are at
// least 3 same-type sales; otherwise fall back to all residential sales.
export async function validateWithComps(city: string, sqft: number | null, price: number, type: string | null = null): Promise<CompCheck> {
  const none = { compPrice: null, listPrice: price, compCount: 0, deltaPct: null, sameType: false };
  if (!sqft) return none;
  const { last } = await dataRange(); // the 6 months up to the newest sale, not up to today
  const comps = async (subType: string | null) => {
    const [row] = await query<{ avg_ppsf: string | null; comp_count: number }>(
      `SELECT AVG(ClosePrice / NULLIF(LivingArea, 0)) AS avg_ppsf, COUNT(*) AS comp_count
       FROM california_sold
       WHERE City = ? AND PropertyType = 'Residential'
         ${subType ? "AND PropertySubType = ?" : ""}
         AND LivingArea BETWEEN ? AND ?
         AND CloseDate > DATE_SUB(?, INTERVAL 6 MONTH)
         AND CloseDate <= ?`,
      [city, ...(subType ? [subType] : []), sqft * 0.8, sqft * 1.2, last, last],
    );
    return { avgPpsf: Number(row.avg_ppsf ?? 0), compCount: Number(row.comp_count) };
  };
  let found = type ? await comps(type) : null;
  const sameType = found != null && found.compCount >= MIN_SAME_TYPE_COMPS;
  if (!sameType) found = await comps(null);
  if (!found!.avgPpsf) return { ...none, compCount: found!.compCount };
  const compPrice = Math.round(found!.avgPpsf * sqft);
  return {
    compPrice, listPrice: price, compCount: found!.compCount, sameType,
    deltaPct: Math.round(((price - compPrice) / compPrice) * 1000) / 10,
  };
}

// What the user said they like: "#2" (from the last results shown), an MLS#,
// or an address ("435 8th Street, Hermosa Beach").
export type Reference =
  | { kind: "number"; n: number }
  | { kind: "mls"; mls: string }
  | { kind: "address"; address: string; city: string | null };

export function parseReference(text: string): Reference | null {
  const t = text.trim()
    .replace(/^(show me |find |get me )?(more )?(homes?|houses?|listings?|places?|ones?)?\s*(similar to|similar|like)\s+/i, "")
    .replace(/^(the |that |this )/i, "")
    .trim();
  const mls = t.match(/\b(\d{7,})\b/);
  if (mls) return { kind: "mls", mls: mls[1] };
  const num = t.match(/^(?:#|no\.?\s*|number\s*)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:one|listing|home|house))?$/i);
  if (num) return { kind: "number", n: Number(num[1]) };
  if (!/[a-z]/i.test(t)) return null;
  const [address, city] = t.split(",").map((s) => s.trim());
  return { kind: "address", address, city: city?.replace(/\s+\d{5}$/, "") || null };
}

// The last numbered results shown to the user, so "#2" can be resolved.
export type ShownListing = { n: number; listingId: string };

type TargetRow = IndexRow & { L_ListingID: string };
const TARGET_COLUMNS = `id, L_ListingID, L_Type_, L_City, L_Keyword2, LM_Dec_3, LM_Int2_3, YearBuilt,
  L_SystemPrice, ArchitecturalStyle, View, L_Remarks`;

export async function findTarget(ref: Reference, lastShown: ShownListing[] = []): Promise<TargetRow | null> {
  if (ref.kind === "number") {
    const shown = lastShown.find((s) => s.n === ref.n);
    if (!shown) return null;
    return (await query<TargetRow>(
      `SELECT ${TARGET_COLUMNS} FROM rets_property WHERE L_ListingID = ? ORDER BY id LIMIT 1`, [shown.listingId]))[0] ?? null;
  }
  if (ref.kind === "mls") {
    return (await query<TargetRow>(
      `SELECT ${TARGET_COLUMNS} FROM rets_property WHERE L_DisplayId = ? OR L_ListingID = ? ORDER BY id LIMIT 1`,
      [ref.mls, ref.mls]))[0] ?? null;
  }
  const params: string[] = [`%${ref.address}%`];
  let where = "L_Address LIKE ?";
  if (ref.city) { where += " AND L_City = ?"; params.push(ref.city); }
  return (await query<TargetRow>(`SELECT ${TARGET_COLUMNS} FROM rets_property WHERE ${where} ORDER BY id LIMIT 1`, params))[0] ?? null;
}

export type Recommendation = { row: ListingRow & { id: number }; score: number; comps: CompCheck };

// Scores every active listing against the target and returns the top k, each
// with a comp check. The target's own vector comes from the index (or is
// embedded on the fly if it isn't indexed).
export async function recommendSimilar(target: TargetRow, index: VectorIndex, k = 5) {
  const position = new Map(index.ids.map((id, i) => [id, i]));
  const pos = position.get(target.id);
  const targetVec = pos != null
    ? index.vectors.subarray(pos * DIMS, (pos + 1) * DIMS)
    : await embedQuery(listingText(target));

  const t: ScoreFields = { price: target.L_SystemPrice, beds: target.L_Keyword2, city: target.L_City, sqft: target.LM_Int2_3 };
  const candidates = await query<{ id: number; L_ListingID: string } & ScoreFields>(
    `SELECT id, L_ListingID, L_SystemPrice AS price, L_Keyword2 AS beds, L_City AS city, LM_Int2_3 AS sqft
     FROM rets_property WHERE L_Status = 'Active'`);

  const scored: { id: number; score: number }[] = [];
  for (const c of candidates) {
    // Skip the target itself, including duplicate rows of the same listing.
    if (c.id === target.id || c.L_ListingID === target.L_ListingID) continue;
    const i = position.get(c.id);
    if (i == null) continue;
    const sim = cosine(targetVec, index.vectors.subarray(i * DIMS, (i + 1) * DIMS));
    scored.push({ id: c.id, score: similarityScore(t, c, sim) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, k);

  const rows = await getListingsByIds(top.map((s) => s.id));
  const score = new Map(top.map((s) => [s.id, s.score]));
  const [targetRow] = await getListingsByIds([target.id]);
  const [targetComps, ...comps] = await Promise.all([
    validateWithComps(targetRow.L_City, targetRow.sqft, targetRow.price, targetRow.type),
    ...rows.map((r) => validateWithComps(r.L_City, r.sqft, r.price, r.type)),
  ]);
  return {
    target: { row: targetRow, comps: targetComps },
    results: rows.map((row, i): Recommendation => ({ row, score: score.get(row.id)!, comps: comps[i] })),
  };
}
