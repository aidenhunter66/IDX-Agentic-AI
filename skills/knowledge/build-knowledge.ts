// Builds the Week 8 knowledge index from four sources:
//   1. knowledge/glossary.md            real estate terminology (stand-in for the Data Analyst Primer)
//   2. Trestle Property field docs      RESO-standard field definitions, downloaded from Cotality's
//                                        public docs and cached in data/ (not committed)
//   3. knowledge/schema.md              our two MySQL tables, generated from the live database
//   4. knowledge/market-summaries.md    Week 5 market summaries for the busiest cities
// Usage: node build-knowledge.ts [--offline]   (--offline reuses the cached Trestle file)
import fs from "node:fs";
import path from "node:path";
import { query, closePool } from "../../src/db.ts";
import { DATA_DIR } from "../../src/embeddings.ts";
import { getMarketStats, dataRange } from "../../src/market.ts";
import { marketSummary } from "../../src/format.ts";
import { indexDocuments, saveKnowledge, type Doc } from "../../src/rag.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");
const KNOWLEDGE_DIR = path.join(ROOT, "knowledge");
const TRESTLE_URL = "https://api.cotality.com/trestle/Documentation/MetaData/Resource/Property";
const TRESTLE_CACHE = path.join(DATA_DIR, "trestle-property-fields.md");
const MARKET_CITIES = 10;
const log = (m: string) => console.error(m);

// Our own descriptions of the columns people ask about most.
const DESCRIPTIONS: Record<string, Record<string, string>> = {
  rets_property: {
    id: "primary key (auto-increment)",
    L_ListingID: "MLS system listing ID; joins to california_sold.ListingKey",
    L_DisplayId: "MLS number shown to users (\"MLS#\")",
    L_Address: "street address", L_City: "city", L_Zip: "ZIP code", L_State: "state",
    L_Class: "property class (all rows are Residential)",
    L_Type_: "property subtype: SingleFamilyResidence, Condominium, Townhouse, ...",
    L_Keyword2: "bedrooms", LM_Dec_3: "bathrooms (decimal, e.g. 2.5)",
    L_SystemPrice: "current list price in dollars", LM_Int2_3: "living area in square feet",
    L_Keyword1: "lot size (text)", L_Status: "listing status (Active)",
    LMD_MP_Latitude: "latitude", LMD_MP_Longitude: "longitude",
    L_Remarks: "listing description written by the agent", L_Photos: "JSON array of photo URLs",
    LA1_UserFirstName: "listing agent first name", LA1_UserLastName: "listing agent last name",
    LO1_OrganizationName: "listing brokerage", ListingContractDate: "date the listing agreement was signed",
    YearBuilt: "year built", AssociationFee: "monthly HOA fee", DaysOnMarket: "days on market at data pull",
    PoolPrivateYN: "private pool ('1' = yes)", ViewYN: "has a view ('1' = yes)", FireplaceYN: "has a fireplace",
    View: "view types (Mountains, Ocean, ...)", ArchitecturalStyle: "architectural style",
    PreviousListPrice: "prior list price (price reductions)", StandardStatus: "RESO standard status",
    PhotoCount: "number of photos", ModificationTimestamp: "last modified time",
  },
  california_sold: {
    ListingKey: "listing ID; joins to rets_property.L_ListingID",
    ClosePrice: "final sale price", CloseDate: "date the sale closed (YYYY-MM-DD)",
    ListPrice: "list price when it went under contract", OriginalListPrice: "first asking price",
    DaysOnMarket: "days from listing to contract", PropertyType: "Residential",
    PropertySubType: "SingleFamilyResidence, Condominium, Townhouse, ...",
    LivingArea: "living area in square feet", BedroomsTotal: "bedrooms", BathroomsTotalInteger: "bathrooms",
    City: "city", PostalCode: "ZIP code", UnparsedAddress: "street address",
    ListingContractDate: "date the listing started", PurchaseContractDate: "date the offer was accepted",
    YearBuilt: "year built", AssociationFee: "monthly HOA fee", LotSizeAcres: "lot size in acres",
  },
};

const INTROS: Record<string, string> = {
  rets_property: "rets_property holds the ACTIVE listings (homes for sale now). Its core search fields use IDX's legacy names (L_SystemPrice, L_Keyword2, LM_Dec_3, LM_Int2_3, L_City); other fields use RESO names.",
  california_sold: "california_sold holds CLOSED sales (sold homes) used for market stats and comps. Its columns use RESO-standard names (ClosePrice, CloseDate, DaysOnMarket, LivingArea, ...).",
};

// Column names, 8 per line, so the chunker can break between lines.
const wrapNames = (names: string[]) =>
  Array.from({ length: Math.ceil(names.length / 8) }, (_, i) =>
    names.slice(i * 8, i * 8 + 8).join(", ") + (i * 8 + 8 >= names.length ? "." : ","));

async function schemaDoc(): Promise<string> {
  const parts = ["# Database Schema", "",
    "The project's MySQL database has two tables: rets_property (active listings) and california_sold (sold homes).",
    "Join them with CAST(rets_property.L_ListingID AS UNSIGNED) = california_sold.ListingKey, or by city / ZIP for market-level analysis."];
  for (const table of ["rets_property", "california_sold"]) {
    const cols = await query<{ Field: string; Type: string }>(`SHOW COLUMNS FROM ${table}`);
    const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    const desc = DESCRIPTIONS[table];
    parts.push("", `## ${table} overview`, "", `${INTROS[table]} It has ${Number(n).toLocaleString("en-US")} rows and ${cols.length} columns.`,
      "", `## ${table} columns`, "", `All ${cols.length} columns in ${table}:`, ...wrapNames(cols.map((c) => c.Field)),
      "", `## ${table} field types and meanings`, "",
      ...cols.map((c) => `- ${c.Field} (${c.Type})${desc[c.Field] ? `: ${desc[c.Field]}` : ""}`));
  }
  return parts.join("\n") + "\n";
}

async function marketDoc(): Promise<string> {
  const { last } = await dataRange();
  const cities = await query<{ City: string }>(
    `SELECT City FROM california_sold WHERE PropertyType = 'Residential'
       AND CloseDate > DATE_SUB(?, INTERVAL 12 MONTH) AND CloseDate <= ?
     GROUP BY City ORDER BY COUNT(*) DESC LIMIT ?`, [last, last, MARKET_CITIES]);
  const parts = ["# Market Summaries", "",
    `Week 5 market analytics for the ${cities.length} California cities with the most sales in the last 12 months,`,
    `generated ${new Date().toISOString().slice(0, 10)} from california_sold and rets_property.`];
  for (const { City } of cities) {
    const stats = await getMarketStats(City);
    if (stats) parts.push("", `## ${City} market`, "", marketSummary(stats).replace(/\*/g, ""));
  }
  return parts.join("\n") + "\n";
}

async function trestleDoc(offline: boolean): Promise<string> {
  if (offline && fs.existsSync(TRESTLE_CACHE)) return fs.readFileSync(TRESTLE_CACHE, "utf8");
  try {
    const res = await fetch(TRESTLE_URL, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const decode = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#x2B;/g, "+").replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
    const rows = [...html.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g)]
      .map((m) => m.slice(1).map(decode));
    if (rows.length < 100) throw new Error(`only parsed ${rows.length} fields`);
    const doc = ["# Trestle RESO Property Fields", "",
      `RESO Data Dictionary field definitions for the Property resource, from the Trestle (Cotality) metadata docs: ${TRESTLE_URL}`, "",
      ...rows.map(([name, type, , description]) => `- ${name} (${type}): ${description}`)].join("\n") + "\n";
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TRESTLE_CACHE, doc);
    log(`Trestle: ${rows.length} fields`);
    return doc;
  } catch (err) {
    if (fs.existsSync(TRESTLE_CACHE)) {
      log(`Trestle download failed (${(err as Error).message}); using cached copy.`);
      return fs.readFileSync(TRESTLE_CACHE, "utf8");
    }
    throw err;
  }
}

try {
  const offline = process.argv.includes("--offline");
  const schema = await schemaDoc();
  const market = await marketDoc();
  fs.writeFileSync(path.join(KNOWLEDGE_DIR, "schema.md"), schema);
  fs.writeFileSync(path.join(KNOWLEDGE_DIR, "market-summaries.md"), market);
  const docs: Doc[] = [
    { title: "Real Estate Glossary", content: fs.readFileSync(path.join(KNOWLEDGE_DIR, "glossary.md"), "utf8") },
    { title: "Trestle RESO Property Fields", content: await trestleDoc(offline) },
    { title: "Database Schema", content: schema },
    { title: "Market Summaries", content: market },
  ];
  const index = await indexDocuments(docs, log);
  saveKnowledge(index);
  const counts = docs.map((d) => `${d.title}: ${index.chunks.filter((c) => c.source === d.title).length}`).join(", ");
  console.log(`Indexed ${index.chunks.length} chunks (${counts}).`);
} catch (err) {
  console.error(`Build failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
