import { query } from "./db.ts";
import { dataRange } from "./market.ts";
import type { PropertyFilters } from "../skills/property-search/parser.ts";

// One row from searchActiveListings. mysql2 returns DECIMAL columns as strings.
export type ListingRow = {
  L_ListingID: string;
  L_DisplayId: string;
  L_Address: string;
  L_City: string;
  L_Zip: string;
  price: number;
  beds: number | null;
  baths: string | null;
  sqft: number | null;
  type: string | null;
  status: string;
  lat: string | null;
  lng: string | null;
  YearBuilt: number | null;
  AssociationFee: number | null;
  DaysOnMarket: number | null;
  PoolPrivateYN: string | null;
  ViewYN: string | null;
  FireplaceYN: string | null;
  PhotoCount: number | null;
  LA1_UserFirstName: string | null;
  LA1_UserLastName: string | null;
  LO1_OrganizationName: string | null;
};

// One row from getSoldComps.
export type SoldRow = {
  ListingKey: number;
  UnparsedAddress: string;
  City: string;
  CloseDate: string;
  ClosePrice: number;
  OriginalListPrice: number | null;
  ListPrice: number | null;
  DaysOnMarket: number | null;
  BedroomsTotal: number | null;
  BathroomsTotalInteger: number | null;
  LivingArea: number | null;
  PropertyType: string;
  PropertySubType: string | null;
  YearBuilt: number | null;
  ListAgentFullName: string | null;
  ListOfficeName: string | null;
  BuyerOfficeName: string | null;
};

// Builds the WHERE clause shared by the search and count queries.
function activeWhere(filters: PropertyFilters) {
  let where = `WHERE L_Status = 'Active'`;
  const params: any[] = [];

  if (filters.city)     { where += " AND L_City = ?";         params.push(filters.city); }
  if (filters.maxPrice) { where += " AND L_SystemPrice <= ?"; params.push(filters.maxPrice); }
  if (filters.beds)     { where += " AND L_Keyword2 >= ?";    params.push(filters.beds); }
  if (filters.baths)    { where += " AND LM_Dec_3 >= ?";      params.push(filters.baths); }
  if (filters.sqft)     { where += " AND LM_Int2_3 >= ?";     params.push(filters.sqft); }
  if (filters.type)     { where += " AND L_Type_ = ?";        params.push(filters.type); }
  // The parser outputs "True", but these columns store '1' (yes) or ''/NULL (no).
  if (filters.pool)     { where += " AND PoolPrivateYN = '1'"; }
  if (filters.hasView)  { where += " AND ViewYN = '1'"; }

  return { where, params };
}

const LISTING_COLUMNS = `
  L_ListingID, L_DisplayId, L_Address, L_City, L_Zip,
  L_SystemPrice AS price, L_Keyword2 AS beds, LM_Dec_3 AS baths,
  LM_Int2_3 AS sqft, L_Type_ AS type, L_Status AS status,
  LMD_MP_Latitude AS lat, LMD_MP_Longitude AS lng,
  YearBuilt, AssociationFee, DaysOnMarket,
  PoolPrivateYN, ViewYN, FireplaceYN, PhotoCount,
  LA1_UserFirstName, LA1_UserLastName, LO1_OrganizationName`;

// Week 11 guardrail: no query returns more than 50 rows to a user, so the
// assistant can't be used to bulk-download the MLS data.
export const MAX_ROWS = 50;

export async function searchActiveListings(filters: PropertyFilters, page = 1, limit = 10) {
  limit = Math.max(1, Math.min(limit, MAX_ROWS));
  const offset = (page - 1) * limit;
  const { where, params } = activeWhere(filters);
  const sql = `SELECT ${LISTING_COLUMNS} FROM rets_property ${where} ORDER BY L_SystemPrice ASC LIMIT ? OFFSET ?`;
  return query<ListingRow>(sql, [...params, limit, offset]);
}

// Primary keys (rets_property.id) of every active listing matching the filters.
// Used by semantic search to rank only listings that pass the hard filters.
export async function activeListingIds(filters: PropertyFilters) {
  const { where, params } = activeWhere(filters);
  const rows = await query<{ id: number }>(`SELECT id FROM rets_property ${where}`, params);
  return rows.map((r) => r.id);
}

// Listings by primary key, returned in the same order as `ids`.
export async function getListingsByIds(ids: number[]) {
  if (ids.length === 0) return [];
  const rows = await query<ListingRow & { id: number }>(
    `SELECT id, ${LISTING_COLUMNS} FROM rets_property WHERE id IN (${ids.map(() => "?").join(", ")})`,
    ids
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r) => r != null);
}

export async function countActiveListings(filters: PropertyFilters) {
  const { where, params } = activeWhere(filters);
  const rows = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM rets_property ${where}`, params);
  return rows[0].n;
}

export async function getSoldComps(city: string, months = 12) {
  // CloseDate is stored as 'YYYY-MM-DD' text; a few rows have impossible
  // future dates, so the window ends at the newest real sale (dataRange).
  const sql = `
    SELECT
      ListingKey, UnparsedAddress, City, CloseDate, ClosePrice,
      OriginalListPrice, ListPrice, DaysOnMarket,
      BedroomsTotal, BathroomsTotalInteger, LivingArea,
      PropertyType, PropertySubType, YearBuilt,
      ListAgentFullName, ListOfficeName, BuyerOfficeName
    FROM california_sold
    WHERE City = ?
      AND CloseDate > DATE_SUB(?, INTERVAL ? MONTH)
      AND CloseDate <= ?
      AND PropertyType = 'Residential'
    ORDER BY CloseDate DESC
    LIMIT 50
  `;
  const { last } = await dataRange(); // windows count back from the newest sale, not today
  return query<SoldRow>(sql, [city, last, months, last]);
}

// Listings by MLS system ID (L_ListingID), in the same order as `listingIds`.
// Used to re-load the numbered results a user was last shown.
export async function getListingsByListingIds(listingIds: string[]) {
  if (listingIds.length === 0) return [];
  const rows = await query<ListingRow>(
    `SELECT ${LISTING_COLUMNS} FROM rets_property WHERE L_ListingID IN (${listingIds.map(() => "?").join(", ")})`,
    listingIds
  );
  const byId = new Map(rows.map((r) => [r.L_ListingID, r]));
  return listingIds.map((id) => byId.get(id)).filter((r) => r != null);
}

// Week 11 listing alerts: active listings matching a saved search that came on
// the market in the last `days` days. The data is a snapshot, so "today" is the
// newest listing contract date in the table, not the clock. Listings already
// sent in an earlier alert are skipped.
export async function newListings(filters: PropertyFilters, exclude: string[] = [], days = 7, limit = 10) {
  const { where, params } = activeWhere(filters);
  const [{ snapshot }] = await query<{ snapshot: string }>(
    `SELECT DATE_FORMAT(MAX(ListingContractDate), '%Y-%m-%d') AS snapshot FROM rets_property
     WHERE L_Status = 'Active' AND ListingContractDate <= CURDATE()`);
  const skip = exclude.length ? ` AND L_ListingID NOT IN (${exclude.map(() => "?").join(", ")})` : "";
  const rows = await query<ListingRow>(
    `SELECT ${LISTING_COLUMNS} FROM rets_property ${where}
       AND OnMarketDate >= DATE_SUB(?, INTERVAL ? DAY) AND OnMarketDate <= ?${skip}
     ORDER BY OnMarketDate DESC, L_SystemPrice ASC LIMIT ?`,
    [...params, snapshot, days, snapshot, ...exclude, Math.min(limit, MAX_ROWS)]);
  return { snapshot, rows };
}

// The first photo URL of each listing (L_Photos is a JSON array of URLs).
export async function firstPhotos(listingIds: string[]) {
  if (listingIds.length === 0) return new Map<string, string>();
  const rows = await query<{ L_ListingID: string; L_Photos: string | null }>(
    `SELECT L_ListingID, L_Photos FROM rets_property WHERE L_ListingID IN (${listingIds.map(() => "?").join(", ")})`,
    listingIds);
  const out = new Map<string, string>();
  for (const r of rows) {
    try {
      const url = JSON.parse(r.L_Photos ?? "[]")[0];
      if (typeof url === "string" && url.startsWith("https://")) out.set(r.L_ListingID, url);
    } catch {}
  }
  return out;
}
