import { query } from "./db.ts";
import { handleTurn, searchNow, describeFilters, toFilters } from "./conversation.ts";
import { getMarketStats, getWeeklySnapshot, suggestCities, type MarketStats } from "./market.ts";
import { loadIndex } from "./embeddings.ts";
import { findTarget, parseReference, recommendSimilar, validateWithComps, type Reference } from "./recommend.ts";
import { loadKnowledge, ragAnswer, generate } from "./rag.ts";
import { getListingsByListingIds, newListings, firstPhotos, MAX_ROWS, type ListingRow } from "./listings.ts";
import { getSession, updateSession } from "./session.ts";
import { listingCard, compLine, marketSummary, marketCompareLine } from "./format.ts";
import { parsePropertyQuery, type PropertyFilters } from "../skills/property-search/parser.ts";
import { semanticSearch } from "../skills/semantic-search/semantic.ts";
import { draftEmail, renderEmail, saveDraft, previewDraft, handleEmailReply, recipientFrom, getEmailState,
  updateEmailState, redact, EMAIL_ADDRESS, MAX_EMAIL_LISTINGS, type EmailKind, type EmailListing } from "./email.ts";

// Week 9: one entry point for every message. classifyIntent decides which
// agents a message needs; orchestrate runs them (in parallel when there are
// several) and merges their replies into one WhatsApp message.

export type Agent = "search" | "market" | "recommend" | "knowledge" | "email";
export type Classification = {
  intent: Agent | "mixed" | "unknown";
  agents: Agent[];
  by: "rules" | "follow-up" | "llm" | "none";
};
export type AgentResult = { agent: Agent; text: string; stats?: MarketStats | null };

// ---------------------------------------------------------------- cities

// City names in the data that are also everyday words ("nice", "cool",
// "paradise", "orange"). These only count after a word like "in" or "vs".
const AMBIGUOUS = new Set(["Alpine", "Bell", "Columbia", "Commerce", "Cool", "Elk", "Empire", "Encanto",
  "Freedom", "Herald", "Highland", "Homeland", "Imperial", "Lakeside", "Linda", "Marina", "Mineral",
  "Nice", "Onyx", "Orange", "Paradise", "Pioneer", "Rescue", "Seaside", "Surfside", "Thermal", "Vista",
  "Woodland", "Mountain View", "Sea Ranch"]);
const PLACE_WORD = /\b(in|near|around|of|for|vs\.?|versus|compare|comparing|and|between|than|or|to)\s+$/i;

let cityCache: string[] | null = null;
async function knownCities() {
  // Cities with a few sales or active listings, longest first so "San Juan
  // Capistrano" wins over "San Juan" and overlaps are resolved predictably.
  cityCache ??= (await query<{ City: string }>(
    `SELECT City FROM (
       SELECT City FROM california_sold WHERE City <> '' GROUP BY City HAVING COUNT(*) >= 5
       UNION SELECT L_City FROM rets_property WHERE L_City <> '' GROUP BY L_City HAVING COUNT(*) >= 3
     ) c WHERE City NOT IN ('Other', 'Unknown')`))
    .map((r) => r.City).sort((a, b) => b.length - a.length);
  return cityCache;
}

// Every known city mentioned in the text, in the order they appear. A city
// matches in Title Case ("Irvine") or, in any case, right after a place word
// ("in irvine", "vs tustin").
export async function findCities(text: string): Promise<string[]> {
  const found: { city: string; at: number }[] = [];
  const taken: [number, number][] = [];
  for (const city of await knownCities()) {
    const re = new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
    for (const m of text.matchAll(re)) {
      const at = m.index!, end = at + m[0].length;
      if (taken.some(([s, e]) => at < e && end > s)) continue;
      const afterPlaceWord = PLACE_WORD.test(text.slice(0, at));
      const titleCase = m[0] === city;
      if (afterPlaceWord || (titleCase && !AMBIGUOUS.has(city))) {
        found.push({ city, at });
        taken.push([at, end]);
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.city);
}

// The whole message is just a city name, in any case ("irvine").
async function bareCity(text: string) {
  const t = text.trim().replace(/[.!?]+$/, "").toLowerCase();
  return (await knownCities()).find((c) => c.toLowerCase() === t) ?? null;
}

const ZIP = /\b(9[0-6]\d{3})\b/;

// ---------------------------------------------------------------- classify

const RULES: Record<Agent, RegExp> = {
  email: /\b(e-?mail|draft|write (?:it |this |that )?up|write (?:me |them |my client )?an? |send (?:this|these|it|that|them|#\d{1,2}) to|save (?:this |my |the )?search|(?:listing|new[- ]listings?|new homes?) alerts?|alert me|(?:weekly |monthly )?market report|weekly report)\b/i,
  recommend: /\b(similar|more like|(?:homes?|houses?|ones?|anything|something|places?|listings?) like|comparable to)\b/i,
  knowledge: /\b(what (?:does|do) .+ (?:mean|stand for)|mean(?:s|ing)? of|defin(?:e|ition)|columns?|fields?|schema|RESO|L_[A-Za-z]\w*|LM_\w+|what(?: is|'s| are) (?:an? |the term )(?!good time)|explain (?:what|how) (?:an? )?)\b/i,
  market: /\b((?<!on the )(?<!on )market|median|average (?:sale |home )?prices?|(?:home |house |condo )?prices? (?:are |have been |been )?(?:rising|falling|going|trend|up|down|changing)|(?:are|is) (?:home |house )?prices|(?:home|house|condo|townho\w+) (?:prices|values)|prices? (?:in|for) |trends?|days on market|how (?:fast|quickly|long) .*sell|price per (?:sq|square)|\$\/sqft|inventory|months of supply|good time to (?:buy|sell)|apprecia|sale-to-list|list-to-close|over asking|compare|vs\.?|versus|buyer'?s market|seller'?s market|appreciat)/i,
  search: /\b(find|show me|looking for|look for|search|for sale|listings?|available|i want|i need|get me|any (?:homes?|houses?|condos?))\b/i,
};
// Words that make a search "descriptive" (style, feel, setting): these go to
// semantic search instead of the structured filters.
const DESCRIPTIVE = /\b(cottage|bungalow|beach|ocean ?front|waterfront|craftsman|spanish|victorian|mid-?century|modern|contemporary|farmhouse|cabin|ranch[- ]style|horse|barn|acreage|cozy|charming|quiet|private|secluded|open floor plan|updated|remodeled|renovated|turnkey|move-in ready|fixer|luxury|historic|walkable|garden|big (?:back)?yard|large (?:back)?yard|guest house|adu|vineyard)\b/i;
const HOME_WORD = /\b(homes?|houses?|condos?|townho(?:me|use)s?|propert(?:y|ies)|places?|cottages?|bungalows?|cabins?)\b/i;
const AFFORDABLE = /\b(affordable|cheap(?:er|est)?|inexpensive|budget|starter|entry[- ]level|low[- ]priced)\b/i;
// Greetings and thanks are never an answer to "Which city?" or "What budget?".
const SMALL_TALK = /^\s*(hi|hello|hey|yo|thanks|thank you|thx|ok|okay|cool|great|bye|good (morning|afternoon|evening))\b[\s!.]*$/i;
const FOLLOW_UP = /^\s*(more|next( page| 5)?|show more|start over|new search|reset|any|anything|no preference|no limit|skip)\s*[.!]?\s*$/i;

function rulesClassify(text: string, filters: PropertyFilters, cities: string[], hasPlace: boolean): Agent[] {
  // "save this search" and "listing alert" are email requests, not new searches.
  const forSearch = text.replace(/\bsave (?:this |my |the |a )?search\b/gi, "save it").replace(/\b(?:listing|new[- ]listings?) alerts?\b/gi, "alert me");
  const isSearch = RULES.search.test(forSearch);
  const hit = new Set((Object.keys(RULES) as Agent[]).filter((a) => (a === "search" ? isSearch : RULES[a].test(text))));
  // "Is Irvine or Tustin cheaper?" compares two markets.
  if (cities.length >= 2 && /\b(cheaper|more expensive|better|bigger|faster|or)\b/i.test(text)) hit.add("market");
  const hasFilters = filters.beds != null || filters.baths != null || filters.sqft != null ||
    filters.maxPrice != null || filters.pool != null || filters.hasView != null;

  // "What is a list-to-close ratio?" is a definition; "...in Irvine" is a market number.
  if (hit.has("knowledge") && hit.has("market") && !hasPlace) hit.delete("market");
  // With a place, a market question wins, unless it is two questions joined by "and"
  // ("What is a cap rate and how is the market in Irvine?").
  if (hit.has("knowledge") && hasPlace && hit.has("market") && !/\?.*\?|\band (?:how|what|is|are)\b/i.test(text)) hit.delete("knowledge");
  // "#2" or an MLS number with no other request means "more like this one".
  if (/^\s*(?:similar to |like )?(?:#\d{1,2}|\d{7,})\s*$/.test(text)) hit.add("recommend");
  // Home words + filters or a descriptive word is a search, even without "find".
  if (HOME_WORD.test(text) && (hasFilters || DESCRIPTIVE.test(text) || AFFORDABLE.test(text))) hit.add("search");
  if (hasFilters && !hit.has("market")) hit.add("search");
  // "homes similar to #2" is a recommendation, not a new search.
  if (hit.has("recommend")) hit.delete("search");
  // An email request about listings/markets doesn't need those words to run their agents again,
  // unless the user also asked to find or look something up ("find condos in Irvine and email me").
  if (hit.has("email") && !isSearch) hit.delete("search");
  if (hit.has("email") && !/\b(how|are|is|what)\b/i.test(text)) hit.delete("market");
  // "How fast do homes sell in Irvine?" mentions homes but is only a market question.
  if (hit.has("market") && hit.has("search") && !isSearch && !hasFilters && !DESCRIPTIVE.test(text) && !AFFORDABLE.test(text)) {
    hit.delete("search");
  }
  return [...hit];
}

const LLM_PROMPT = `You route messages for a California real estate WhatsApp assistant. Agents:
- search: find homes/listings for sale (filters or a description)
- market: market numbers for a city/ZIP (prices, trends, days on market, inventory, comparisons)
- recommend: homes similar to one specific home the user points at
- knowledge: definitions of real estate terms or the database's columns/fields
- email: draft an email (listings, one property, market report, new-listing alert) or save a search for alerts
Reply with ONLY a JSON array of the agents the message needs (one or more), or [] if none fit
(greetings, small talk, off-topic). Example: ["search","market"]

Message: `;

async function llmClassify(text: string): Promise<Agent[]> {
  try {
    const raw = await generate(LLM_PROMPT + JSON.stringify(text));
    const arr = JSON.parse(raw.match(/\[[^\]]*\]/)?.[0] ?? "[]");
    return arr.filter((a: string): a is Agent => a in RULES);
  } catch {
    return [];
  }
}

const ORDER: Agent[] = ["search", "recommend", "market", "knowledge", "email"];
const finish = (agents: Agent[], by: Classification["by"]): Classification => {
  const sorted = ORDER.filter((a) => agents.includes(a));
  return {
    intent: sorted.length === 0 ? "unknown" : sorted.length === 1 ? sorted[0] : "mixed",
    agents: sorted,
    by: sorted.length === 0 ? "none" : by,
  };
};

// Decides which agents a message needs. Rules handle the clear cases (fast,
// free, testable); anything they can't place goes to the LLM. Short replies to
// a question the bot just asked ("Irvine", "any", "more") go back to the agent
// that asked.
export async function classifyIntent(text: string, userId = "default"): Promise<Classification> {
  const session = getSession(userId);
  const filters = await parsePropertyQuery(text);
  const cities = await findCities(text);
  const hasPlace = cities.length > 0 || filters.city != null || ZIP.test(text);

  const agents = rulesClassify(text, filters, cities, hasPlace);
  const short = text.trim().split(/\s+/).length <= 4;
  if (agents.length === 0 && session.pendingAgent === "market" && short) return finish(["market"], "follow-up");
  // A bare city with no question pending continues the last topic (market by default).
  if (agents.length === 0 && !session.pending && await bareCity(text)) {
    return finish([session.lastAgent === "search" ? "search" : "market"], "follow-up");
  }
  // "What about condos?" / "how about Tustin?" continues the last topic.
  if (agents.length === 0 && /^\s*(what|how) about\b/i.test(text) && session.lastAgent && session.lastAgent in RULES) {
    return finish([session.lastAgent as Agent], "follow-up");
  }
  if (agents.length === 0 || (short && agents.every((a) => a === "search"))) {
    if ((session.pending && short && !SMALL_TALK.test(text)) || (session.lastResults && FOLLOW_UP.test(text))) {
      return finish(["search"], "follow-up");
    }
  }
  if (agents.length) return finish(agents, "rules");
  return finish(await llmClassify(text), "llm");
}

// ---------------------------------------------------------------- agents

// Structured search (multi-turn, asks for missing city/budget/type) or, for
// descriptive requests, semantic search. `direct` skips the follow-up
// questions and searches with what it has (used when another agent runs too).
export async function propertySearchAgent(text: string, userId: string,
  opts: { direct?: boolean; extra?: Partial<PropertyFilters>; note?: string } = {}): Promise<AgentResult> {
  const filters = await parsePropertyQuery(text);
  if (!filters.city) filters.city = (await findCities(text))[0] ?? await bareCity(text) ?? null;
  const extra = { ...opts.extra, city: filters.city };

  if (DESCRIPTIVE.test(text)) {
    const { filters: desc, results } = await semanticSearch(text, 5, extra);
    if (results.length === 0) {
      return { agent: "search", text: `${desc ? `Filters: ${desc}\n` : ""}No active listings match. Try removing a filter.` };
    }
    updateSession(userId, { lastShown: results.map(({ row }, i) => ({ n: i + 1, listingId: row.L_ListingID })), lastShownBy: "search" });
    return {
      agent: "search",
      text: [desc ? `Filters: ${desc}` : null, opts.note, `Top ${results.length} closest matches:\n`,
        results.map(({ row, score }, i) => `${listingCard(row, i + 1)}\nMatch: ${(score * 100).toFixed(0)}%`).join("\n\n")]
        .filter(Boolean).join("\n"),
    };
  }

  if (opts.direct || opts.extra?.maxPrice) {
    const out = await searchNow(userId, { ...filters, ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v != null)) });
    return { agent: "search", text: opts.note ? out.replace("\n", `\n${opts.note}\n`) : out };
  }
  // A city found without "in" ("Pasadena homes under 1M") is passed on so the
  // multi-turn search doesn't ask for it again.
  const message = filters.city && !(await parsePropertyQuery(text)).city ? `${text} in ${filters.city}` : text;
  return { agent: "search", text: await handleTurn(userId, message) };
}

// A sentence that answers "are prices rising?" / "good time to buy?" from the numbers.
export function marketTakeaway(s: MarketStats) {
  const parts: string[] = [];
  const c = s.trendChange;
  if (c) {
    const dir = c.pricePct > 2 ? "rising" : c.pricePct < -2 ? "falling" : "about flat";
    parts.push(`Prices are *${dir}*: the median sale price moved ${c.pricePct >= 0 ? "+" : ""}${c.pricePct.toFixed(1)}% over the period shown`);
  }
  if (s.market) parts.push(`it's a ${s.market} market${s.saleToListPct != null ? ` (homes sell at ~${s.saleToListPct.toFixed(0)}% of asking)` : ""}`);
  return parts.length ? parts.join(", and ") + "." : null;
}

export async function marketStatsAgent(text: string, userId: string): Promise<AgentResult> {
  const session = getSession(userId);
  const cities = await findCities(text);
  const zip = text.match(ZIP)?.[1];
  const bare = await bareCity(text);
  const areas = cities.length ? cities : bare ? [bare] : zip ? [zip] : session.lastArea ? [session.lastArea] : session.city ? [session.city] : [];
  let type = (await parsePropertyQuery(text)).type;
  if (type === "UnimprovedLand") type = null;

  if (areas.length === 0) {
    // A one-word reply that isn't a known city: suggest close spellings.
    const word = text.trim().replace(/[.!?]+$/, "");
    if (session.pendingAgent === "market" && /^[A-Za-z][A-Za-z\s]{2,30}$/.test(word)) {
      const suggestions = await suggestCities(word);
      if (suggestions.length) return { agent: "market", text: `I don't have sales for "${word}". Did you mean: ${suggestions.join(", ")}?` };
    }
    updateSession(userId, { pendingAgent: "market" });
    return { agent: "market", text: "Which city or ZIP code should I look at?" };
  }
  updateSession(userId, { pendingAgent: undefined, lastArea: areas.length === 1 ? areas[0] : session.lastArea });

  if (areas.length > 1) {
    const lines = await Promise.all(areas.map(async (a) => {
      const s = await getMarketStats(a, type);
      return s ? marketCompareLine(s) : `*${a}*: no recent sales`;
    }));
    return { agent: "market", text: lines.join("\n") };
  }
  const stats = await getMarketStats(areas[0], type);
  if (!stats) return { agent: "market", text: `No recent ${type ? type + " " : ""}sales found for ${areas[0]}.`, stats: null };
  const takeaway = marketTakeaway(stats);
  return { agent: "market", text: marketSummary(stats) + (takeaway ? `\n\n${takeaway}` : ""), stats };
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: 5 };

export async function recommendationAgent(text: string, userId: string): Promise<AgentResult> {
  const session = getSession(userId);
  const ordinal = text.match(/\b(first|second|third|fourth|fifth|last)\b/i)?.[1].toLowerCase();
  let ref: Reference | null = ordinal ? { kind: "number", n: ORDINALS[ordinal] } : parseReference(text);
  // "more like that one" names no home: use the top result shown last (as in the handbook).
  if (!ref || (ref.kind === "address" && !/\d/.test(ref.address))) ref = { kind: "number", n: 1 };

  const index = loadIndex();
  if (!index) throw new Error("No embeddings index yet. Run: node skills/semantic-search/build-index.ts");
  const target = await findTarget(ref, session.lastShown);
  if (!target) {
    return {
      agent: "recommend",
      text: ref.kind === "number"
        ? `I don't have a #${ref.n} from the last results. Send the MLS# or address of the home instead.`
        : "I couldn't find that listing. Send its MLS# (shown on each result) or street address.",
    };
  }
  const { target: t, results } = await recommendSimilar(target, index);
  updateSession(userId, { lastShown: results.map((r, i) => ({ n: i + 1, listingId: r.row.L_ListingID })),
    lastShownBy: "recommend", similarTo: `${t.row.L_Address}, ${t.row.L_City}` });
  const { row } = t;
  return {
    agent: "recommend",
    text: [
      `Homes similar to *${row.L_Address}, ${row.L_City}* ($${row.price.toLocaleString("en-US")} · ${row.beds ?? "?"} bd · ${row.sqft?.toLocaleString("en-US") ?? "?"} sqft)`,
      `This home: ${compLine(t.comps)}\n`,
      results.map(({ row, score, comps }, i) =>
        `${listingCard(row, i + 1)}\nSimilarity: ${Math.round(score)}/100\n${compLine(comps)}`).join("\n\n"),
    ].join("\n"),
  };
}

export async function ragAgent(text: string): Promise<AgentResult> {
  const index = loadKnowledge();
  if (!index) throw new Error("No knowledge index yet. Run: node skills/knowledge/build-knowledge.ts");
  const { answer, sources } = await ragAnswer(text, index);
  return { agent: "knowledge", text: `${answer}\n\n_Sources: ${sources.join(", ")}_` };
}

// ---------------------------------------------------------------- email (Week 11)

// Week 11: the email agent only ever *drafts*. The draft is saved as
// "pending_approval" and shown in WhatsApp; email.ts sends it only after the
// user names one recipient and replies "send".
const SAVE_SEARCH = /\bsave (?:this |my |the |a )?search\b/i;
const ALERT = /\b(?:(?:listing|new[- ]listings?|new homes?) alerts?|alert me)\b|\bnew listings?\b/i;
const REPORT = /\b(?:(?:weekly|monthly) )?(?:market )?report\b/i;
const PICK = /#(\d{1,2})\b|\b(first|second|third|fourth|fifth|last) (?:one|home|house|listing|property)\b/i;
const DATA_NOTE = "Based on MLS listing and recorded sales data. Prices and availability can change, so please confirm details before acting on them.";

// Listings with a comp check and a photo for each, as an email shows them.
async function emailListings(rows: ListingRow[], scores: Map<string, number> = new Map()): Promise<EmailListing[]> {
  rows = rows.slice(0, MAX_EMAIL_LISTINGS);
  const [photos, comps] = await Promise.all([
    firstPhotos(rows.map((r) => r.L_ListingID)),
    Promise.all(rows.map((r) => validateWithComps(r.L_City, r.sqft, r.price, r.type).catch(() => null))),
  ]);
  return rows.map((row, i) => ({ row, comps: comps[i], photo: photos.get(row.L_ListingID) ?? null, score: scores.get(row.L_ListingID) }));
}

// Filters named in the message ("alert me about 3 bed homes in Irvine"), or null.
async function filtersFrom(text: string) {
  const parsed = await parsePropertyQuery(text);
  if (!parsed.city) parsed.city = (await findCities(text))[0] ?? null;
  return parsed.city ? parsed : null;
}

function draftReply(userId: string, to: string | null, kind: EmailKind, parts: Parameters<typeof renderEmail>[0],
  listingIds: string[] = [], note?: string): AgentResult {
  const { draft } = draftEmail(to, renderEmail(parts), kind, listingIds);
  const replaced = getEmailState(userId).draft?.status === "pending_approval";
  saveDraft(userId, draft);
  const notes = [note, replaced ? "_(This replaces your previous unsent draft.)_" : null].filter(Boolean).join("\n");
  return { agent: "email", text: previewDraft(draft, notes || undefined) };
}

export async function emailDraftAgent(text: string, userId: string, stats: MarketStats | null = null): Promise<AgentResult> {
  const session = getSession(userId);
  const { to, error } = recipientFrom(text);
  const plain = text.replace(EMAIL_ADDRESS, " ");
  const saved = getEmailState(userId).savedSearch;

  // "Save this search" / "alert me about new 3 bed homes in Irvine": remember the
  // filters for listing alerts. Saving never sends anything.
  if (SAVE_SEARCH.test(plain) || ALERT.test(plain)) {
    const named = await filtersFrom(plain);
    const filters = named ?? (saved?.filters as PropertyFilters | undefined) ?? (session.city ? toFilters(session) : null);
    if (!filters) {
      return { agent: "email", text: "There's no search to use yet. Search first (e.g. \"3 bed homes in Irvine under 1.5M\"), then say \"save this search\"." };
    }
    const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => v != null)) as PropertyFilters;
    const label = describeFilters(clean);
    const isNew = !saved || describeFilters(saved.filters as PropertyFilters) !== label;
    const savedSearch = updateEmailState(userId, (s) => {
      s.savedSearch = { filters: clean, label, to: to ?? s.savedSearch?.to ?? null, savedAt: Date.now(), alerted: isNew ? [] : s.savedSearch!.alerted };
    }).savedSearch!;

    if (!ALERT.test(plain)) {
      return {
        agent: "email",
        text: `🔔 *Search saved:* ${label}${savedSearch.to ? ` (alerts go to ${savedSearch.to})` : ""}\n` +
          `Say *listing alert* any time to draft an email of new listings that match. Alerts are never sent on their own: each one waits for your *send*.`,
      };
    }
    const { snapshot, rows } = await newListings(clean, savedSearch.alerted, 7, MAX_EMAIL_LISTINGS);
    if (rows.length === 0) {
      return { agent: "email", text: `No new listings for ${label} in the last 7 days of data (through ${snapshot}) that you haven't already been sent. Nothing to email.` };
    }
    return draftReply(userId, savedSearch.to, "listing-alert", {
      subject: `${rows.length} new listing${rows.length === 1 ? "" : "s"}: ${label}`,
      intro: `${rows.length === 1 ? "A new listing matches" : `${rows.length} new listings match`} your search (${label}), listed in the 7 days up to ${snapshot}:`,
      listings: await emailListings(rows),
      outro: "Reply to let me know which ones you'd like to see in person.",
      dataNote: DATA_NOTE,
    }, rows.map((r) => r.L_ListingID), error);
  }

  // Weekly market report from california_sold.
  if (REPORT.test(plain)) {
    const area = (await findCities(plain))[0] ?? plain.match(ZIP)?.[1] ?? stats?.area ?? session.lastArea ?? session.city;
    if (!area) return { agent: "email", text: "Which city or ZIP code should the market report cover? E.g. \"weekly market report for Irvine\"." };
    const [s, weekly] = await Promise.all([stats?.area === area ? stats : getMarketStats(area), getWeeklySnapshot(area)]);
    if (!s) return { agent: "email", text: `No recent sales found for ${area}, so there's no report to draft.` };
    return draftReply(userId, to, "market-report", {
      subject: `${s.area} weekly market report: week ending ${weekly.weekEnding}`,
      intro: `Here's this week's ${s.area} housing market report, based on recorded home sales.`,
      stats: s, weekly, takeaway: marketTakeaway(s),
      outro: "Happy to talk through what this means for buying or selling.",
      dataNote: `Sales data through ${s.dataThrough}. ${DATA_NOTE}`,
    }, [], error);
  }

  // "Email #2 to ..." / "send the second one to ...": a one-home summary.
  const pick = plain.match(PICK);
  if (pick && session.lastShown?.length) {
    const n = pick[1] ? Number(pick[1]) : pick[2].toLowerCase() === "last" ? Math.max(...session.lastShown.map((s) => s.n)) : ORDINALS[pick[2].toLowerCase()];
    const shown = session.lastShown.find((s) => s.n === n);
    const [row] = shown ? await getListingsByListingIds([shown.listingId]) : [];
    if (!row) return { agent: "email", text: `I don't have a #${n} from the last results.` };
    return draftReply(userId, to, "property-summary", {
      subject: `${row.L_Address}, ${row.L_City}: $${row.price.toLocaleString("en-US")}`,
      intro: "Here's a home I think you'll like, with a check against recent comparable sales:",
      listings: await emailListings([row]),
      outro: "Let me know if you'd like to see it in person.",
      dataNote: DATA_NOTE,
    }, [row.L_ListingID], error);
  }

  // The listings the user just saw (search results or recommendations) and/or a market snapshot.
  const wantsMarket = stats != null || /\b(market|prices?|trends?|stats|numbers)\b/i.test(plain);
  const wantsListings = /\b(homes?|houses?|listings?|results?|these|them|those|properties|condos?|townho\w+)\b/i.test(plain) || !wantsMarket;
  const rows = wantsListings && session.lastShown?.length
    ? await getListingsByListingIds(session.lastShown.slice(-5).map((s) => s.listingId)) : [];
  if (wantsMarket && !stats) {
    const area = (await findCities(plain))[0] ?? plain.match(ZIP)?.[1] ?? session.lastArea ?? session.city ?? rows[0]?.L_City;
    if (area) stats = await getMarketStats(area);
  }
  if (rows.length === 0 && !stats) {
    return { agent: "email", text: "There's nothing to put in an email yet. Search for homes or ask about a city's market first, then say \"email this to my client\"." };
  }
  const digest = rows.length > 0 && session.lastShownBy === "recommend";
  const city = stats?.area ?? (rows.length && rows.every((l) => l.L_City === rows[0].L_City) ? rows[0].L_City : null);
  const subject = digest ? `Homes similar to ${session.similarTo ?? "one you liked"}` : [
    rows.length ? `${rows.length} home${rows.length === 1 ? "" : "s"}${city ? ` in ${city}` : " for you"}` : null,
    stats ? `${rows.length ? "" : `${stats.area} `}market update` : null,
  ].filter(Boolean).join(" + ");
  return draftReply(userId, to, digest ? "recommendation-digest" : rows.length ? "listings" : "market-report", {
    subject,
    intro: digest ? `Here are homes similar to ${session.similarTo ?? "the one you liked"}, each checked against recent comparable sales:`
      : rows.length ? "Here are some homes that match what you're looking for:" : `Here's a quick update on the ${stats!.area} market:`,
    listings: await emailListings(rows),
    stats, takeaway: stats ? marketTakeaway(stats) : null,
    outro: rows.length ? "Let me know which ones you'd like to see in person, and I'll set up showings." : "Happy to talk through what this means for your search.",
    dataNote: stats ? `Sales data through ${stats.dataThrough}. ${DATA_NOTE}` : DATA_NOTE,
  }, rows.map((r) => r.L_ListingID), error);
}

// ---------------------------------------------------------------- orchestrate

// In a two-part question, the part RAG should answer ("What is a cap rate" from
// "What is a cap rate and how is the market in Irvine?"), so it doesn't also
// answer the market half from its market summaries.
export function knowledgePart(text: string) {
  const parts = text.split(/\s+and\s+(?=how|what|is|are|tell)|\?\s+/i);
  return parts.find((p) => RULES.knowledge.test(p) && !RULES.market.test(p))?.replace(/\??$/, "?") ?? text;
}

const HEADINGS: Record<Agent, string> = {
  search: "🏠 *Listings*", market: "📊 *Market*", recommend: "🧭 *Similar homes*", knowledge: "📚 *Answer*", email: "📧 *Email*",
};

export function formatCombinedResponse(results: AgentResult[]) {
  if (results.length === 1) return results[0].text;
  return results.map((r) => r.text.startsWith(HEADINGS[r.agent].slice(0, 2)) ? r.text : `${HEADINGS[r.agent]}\n${r.text}`).join("\n\n━━━━━━━━━━\n\n");
}

// Week 11 guardrail: the assistant shows at most 50 rows at a time and never
// exports or bulk-downloads the MLS datasets.
export const BULK = /\b(export|download|dump|scrape|extract|copy)\b.{0,40}\b(all|entire|whole|full|every|complete)\b.{0,30}\b(listings?|homes?|propert(?:y|ies)|sales|data(?:base|set)?|tables?|records|rows|mls)\b|\b(export|download|dump)\b.{0,30}\b(csv|excel|spreadsheet|json|sql|database|dataset|tables?)\b|\b(rets_property|california_sold)\b.{0,20}\b(dump|export|download)\b/i;
export const BULK_REPLY = `I can't export or bulk-download the MLS data. I can show up to ${MAX_ROWS} results at a time, so try a narrower search like "3 bed homes in Irvine under 1.5M".`;

export async function orchestrate(text: string, userId = "default") {
  // A reply to a pending email draft ("send", "cancel", an address) is handled
  // before anything else, so "send" can never be read as something new.
  const emailReply = await handleEmailReply(text, userId);
  if (emailReply != null) return { route: finish(["email"], "follow-up"), text: emailReply };
  if (BULK.test(text)) return { route: finish([], "rules"), text: BULK_REPLY };

  const full = text;
  // Email addresses only matter to the email agent; the other agents (and the
  // routing) see the message without them, so "jane@irvine.com" isn't a city.
  text = text.replace(EMAIL_ADDRESS, "my client");
  const route = await classifyIntent(text, userId);
  const { agents } = route;
  if (agents.length === 0) {
    return {
      route,
      text: "I can help you find homes, check a city's market, find homes similar to one you like, explain real estate terms, or draft an email (sent only when you approve it). For example: \"3 bed homes in Irvine under 1.5M\" or \"Are prices rising in Pasadena?\"",
    };
  }
  if (!agents.includes("market")) updateSession(userId, { pendingAgent: undefined, lastAgent: agents[0] });
  else updateSession(userId, { lastAgent: agents.length === 1 ? "market" : agents[0] });

  const mixed = agents.length > 1;
  const run = async (agent: Agent): Promise<AgentResult> => {
    try {
      switch (agent) {
        case "market": return await marketP!;
        case "search": return await searchP!;
        case "recommend": return await recommendationAgent(text, userId);
        case "knowledge": return await ragAgent(mixed ? knowledgePart(text) : text);
        default: throw new Error(`unexpected agent ${agent}`);
      }
    } catch (err) {
      return { agent, text: `(The ${agent} agent hit an error: ${redact((err as Error).message)})` };
    }
  };

  // Market runs first-class; search may need its result ("affordable" = under
  // the city's median sale price), so it awaits the same promise instead of
  // querying twice. Everything else starts at the same time.
  const parsed = await parsePropertyQuery(text);
  const hasPlace = parsed.city != null || (await findCities(text)).length > 0;
  const needsMedian = agents.includes("search") && hasPlace && AFFORDABLE.test(text) && parsed.maxPrice == null;
  const marketP = agents.includes("market") || needsMedian ? marketStatsAgent(text, userId) : null;
  const searchP = agents.includes("search") ? (async () => {
    let extra: Partial<PropertyFilters> = {};
    let note: string | undefined;
    if (needsMedian) {
      const m = await marketP!;
      if (m.stats) {
        extra = { maxPrice: Math.round(m.stats.medianPrice) };
        note = `_"Affordable" = under ${m.stats.area}'s median sale price ($${Math.round(m.stats.medianPrice).toLocaleString("en-US")})._`;
      }
    }
    return propertySearchAgent(text, userId, { direct: mixed, extra, note });
  })() : null;

  // Email goes last: it summarizes what the other agents just found.
  const first = await Promise.all(agents.filter((a) => a !== "email").map(run));
  if (agents.includes("email")) {
    const stats = first.find((r) => r.agent === "market")?.stats ?? null;
    first.push(await emailDraftAgent(full, userId, stats).catch((err) =>
      ({ agent: "email" as const, text: `(The email agent hit an error: ${redact((err as Error).message)})` })));
  }
  // An email request usually just needs the draft, not the listings repeated.
  const shown = agents.includes("email") && !RULES.search.test(text) ? first.filter((r) => r.agent === "email") : first;
  return { route, text: formatCombinedResponse(shown) };
}
