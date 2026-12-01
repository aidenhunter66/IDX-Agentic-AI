import { loadIndex } from "../../src/embeddings.ts";
import { findTarget, parseReference, recommendSimilar } from "../../src/recommend.ts";
import { getSession, updateSession } from "../../src/session.ts";
import { listingCard, compLine } from "../../src/format.ts";
import { closePool } from "../../src/db.ts";

// Usage: node recommend.ts [--user <id>] "<#2 | MLS# | address>"
const args = process.argv.slice(2);
let userId = "default";
if (args[0] === "--user") {
  userId = args[1];
  args.splice(0, 2);
}
const text = args.join(" ");
if (!text) {
  console.error('Usage: node recommend.ts [--user <id>] "<#2 | MLS# | address>"');
  process.exit(1);
}

try {
  const index = loadIndex();
  if (!index) throw new Error("No embeddings index yet. Run: node skills/semantic-search/build-index.ts");

  const ref = parseReference(text);
  const target = ref && await findTarget(ref, getSession(userId).lastShown);
  if (!target) {
    console.log(ref?.kind === "number"
      ? `I don't have a #${ref.n} from the last results. Send the MLS# or address of the home instead.`
      : "I couldn't find that listing. Send its MLS# (shown on each result) or street address.");
  } else {
    const { target: t, results } = await recommendSimilar(target, index);
    updateSession(userId, { lastShown: results.map((r, i) => ({ n: i + 1, listingId: r.row.L_ListingID })) });
    const { row } = t;
    console.log(`Homes similar to *${row.L_Address}, ${row.L_City}* ($${row.price.toLocaleString("en-US")} · ${row.beds ?? "?"} bd · ${row.sqft?.toLocaleString("en-US") ?? "?"} sqft)`);
    console.log(`This home: ${compLine(t.comps)}\n`);
    console.log(results.map(({ row, score, comps }, i) =>
      `${listingCard(row, i + 1)}\nSimilarity: ${Math.round(score)}/100\n${compLine(comps)}`).join("\n\n"));
  }
} finally {
  await closePool();
}
