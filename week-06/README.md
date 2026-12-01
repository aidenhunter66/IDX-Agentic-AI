# Week 6: Semantic Property Search

## What we built
A new `semantic-search` skill that finds homes by **meaning**, not exact keywords.
A user can describe a feel or style ("charming craftsman with character", "beach cottage",
"horse property with a barn") and get the 5 closest active listings from `rets_property`.

How it works:
1. **Index (one-time):** `skills/semantic-search/build-index.ts` turns each of the 55,212 active
   listings into a short text (type, city, beds/baths, sqft, year, price, style, view, remarks)
   and embeds it with OpenAI `text-embedding-3-small` (1536 dims). Vectors are saved to `data/`
   (gitignored, ~324 MB). Cost: about $0.40.
2. **Search:** `semantic.ts` embeds the user's message and ranks listings by cosine similarity.
3. **Hybrid filtering:** the Week 2 regex parser still pulls out hard filters (city, max price,
   beds, pool, view), which are applied in SQL *before* ranking. So "craftsman in Pasadena"
   only ranks Pasadena listings.

## Changes
- **New:** `src/embeddings.ts` (OpenAI calls, cosine, top-K, save/load index),
  `skills/semantic-search/` (`SKILL.md`, `build-index.ts`, `semantic.ts`), `tests/semantic.test.ts`.
- `src/listings.ts`: added `activeListingIds()` and `getListingsByIds()` (parameterized SQL).
- `skills/property-search/SKILL.md` and `skills/semantic-search/SKILL.md`: clear routing rule.
  Any descriptive word goes to semantic search; messages made only of filters go to property search.
- `parser.ts`: two bug fixes (below).
- `.env.example`, `README.md`, `.gitignore`: setup for the embeddings key and the `data/` folder.

## Problems we hit
- **UCSB gateway has no embeddings.** `/v1/embeddings` returned 404, so we added a separate
  direct OpenAI key (`OPENAI_EMBEDDINGS_KEY`) just for embeddings. Chat still uses the UCSB key.
- **First index build died partway with no error shown.** We rewrote it to be resumable:
  it saves progress per page, retries on rate limits and network errors, and can be rerun
  to continue. The second run indexed all 55,212 listings in about 20 minutes.
- **"lots of land" returned nothing.** The parser treated "land" as a land-type filter, but
  the table only has residential listings. It also matched "land" inside "Oakland" and
  "kitchen island". Fixed with whole-word matching, and semantic search ignores the land type.
- **"under 1.5 M" returned nothing.** The price regex didn't allow a space before the unit,
  so it read $1.50. Now "1.5 M", "2 mil" and "3 million" all work. This also fixed our
  long-standing failing "2 mil" test.
- **Agent picked the wrong skill.** "beach cottage under 1.5M" went to property search, which
  asked for a city. We fixed it by tightening the skill descriptions.
- **WhatsApp wouldn't connect (status 405).** OpenClaw was sending an outdated WhatsApp Web
  version number. We patched it to fetch the current version from WhatsApp.

## Results
- Tests: **57 / 57 passing** (`test-results.txt`), including 13 new semantic search tests.
- `sample-output.txt`: CLI output for the three demo queries.
- Screenshots (WhatsApp):
  - `IMG_4233.PNG`: "charming craftsman with character in Pasadena" returns 5 Pasadena homes
  - `IMG_4234.PNG`: "beach cottages under 1.5M" returns Hermosa Beach, Long Beach, Cambria, Huntington Beach, Malibu
  - `IMG_4235.PNG`: "horse property with a barn and lots of land" returns Shafter, Sun Valley, Palmdale, Bonsall
