export type PropertyFilters = {
  city: string | null;
  maxPrice: number | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  type: string | null;
  pool: string | null;
  hasView: string | null;
};

export async function parsePropertyQuery(query: string): Promise<PropertyFilters> {
 // \b so words ending in "in" don't count; punctuation ends the city ("homes in Irvine.").
 const cityMatch = query.match(/\bin ([A-Za-z\s]+?)(?:\s+under|\s+with|\s+at|\s+and\b|\s+for\b|\s+that\b|\s+near\b|\s*[,.?!]|$)/i);
 // Unit may follow a space and be spelled out: "1.5M", "1.5 M", "2 mil", "900k".
 const priceMatch = query.match(/under \$?([\d,.]+)\s*(million|mil|k|m)?\b/i);
 const bedsMatch = query.match(/(\d+)[\s-]*(bed|beds|bedroom|bedrooms)/i);
 const bathsMatch = query.match(/(\d+(?:\.5)?)[\s-]*(bath|baths|bathroom)/i);
 const sqftMatch = query.match(/(\d+)[\s,]*(sqft|sq ft|square feet)/i);
 const poolMatch = /pool/i.test(query);
 const viewMatch = /view/i.test(query);
 const typeMap: Record<string,string> = {
 condo: "Condominium", townhome: "Townhouse", townhouse: "Townhouse",
 "single family": "SingleFamilyResidence", land: "UnimprovedLand"
 };
 // Whole words only (plural ok), so "Oakland" or "kitchen island" isn't "land".
 const typeKey = Object.keys(typeMap).find(k =>
new RegExp(`\\b${k}s?\\b`, "i").test(query));
 let maxPrice = null;
 if (priceMatch) {
 maxPrice = Number(priceMatch[1].replace(/,/g, ""));
 if (priceMatch[2]?.toLowerCase() === "k") maxPrice *= 1000;
 if (priceMatch[2]?.toLowerCase().startsWith("m")) maxPrice *= 1_000_000;
 }
 return {
 city: cityMatch?.[1]?.trim() || null,
 maxPrice,
 beds: bedsMatch ? Number(bedsMatch[1]) : null,
 baths: bathsMatch ? Number(bathsMatch[1]) : null,
 sqft: sqftMatch ? Number(sqftMatch[1]) : null,
 type: typeKey ? typeMap[typeKey] : null,
 pool: poolMatch ? "True" : null,
 hasView: viewMatch ? "True" : null,
 };
}
