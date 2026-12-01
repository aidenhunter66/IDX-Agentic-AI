# Week 7: Recommendation Engine

## Features implemented
A new `recommend` skill: point at a home you like and get the **5 most similar active
listings**, each with a **price check against recent sales**.

- **Hybrid similarity score (handbook formula, out of 100)**
  - Structured, up to 60: price within $50K / $150K / $300K = 20 / 12 / 5, same beds +15,
    same city +15, sqft within 300 / 700 = 10 / 5.
  - Semantic, up to 40: cosine similarity of the listing embeddings x 40. Reuses the Week 6
    index, so there's no new OpenAI cost. Scores all 55K active listings in about 2.5 seconds.
- **Comp validation from `california_sold`:** average $/sqft of residential sales in the same
  city, ±20% size, closed in the last 6 months, gives an estimated price. Each listing is
  labeled *X% above*, *X% below*, or *in line with comps* (within 5%).
- **Three ways to name the home:** `#2` (from the last results shown by property search,
  semantic search, or a previous recommendation), an `MLS#`, or a street address.
- **Chaining:** recommendations are numbered too, so "similar to #3" keeps exploring.

Files: `src/recommend.ts` (scoring, comps, finding the target), `skills/recommend/`
(`SKILL.md`, `recommend.ts`), `tests/recommend.test.ts`. Small additions: `lastShown` in
`src/session.ts`, saved by property search and semantic search; `compLine()` in `src/format.ts`.

## Challenges and how we solved them
- **Comps compared condos to houses.** The handbook's comp query uses all residential sales,
  so Hermosa Beach condos showed "40% below comps" because they were compared with beach
  houses. `california_sold.PropertySubType` uses the same type names as `rets_property`, so
  we compare condos with condos and houses with houses when there are at least 3 same-type
  sales, and fall back to the handbook query otherwise. The same condo then came out *in line
  with comps*.
- **Knowing which home "#2" means.** Each skill call is a separate process with no memory.
  We added a `lastShown` list (result number + listing ID) to the saved session. All three
  search skills write to it, and the recommend skill reads it. It's a separate field, so it
  doesn't interfere with property search's own "more" paging.
- **Recommending the same home back.** The table has a few duplicate rows of the same listing,
  so we exclude the target by listing ID, not just by row ID.
- **Missing data.** Some listings have no sqft or beds. A missing value earns no points (two
  unknowns don't count as a match), and a listing with no sqft or no recent sales shows "not
  enough comps" instead of dividing by zero.
- **Future-dated sales.** `california_sold` has some rows dated in the future, so the comp
  query also requires `CloseDate <= CURDATE()`.
- **Gateway wouldn't start.** An old gateway process was still running; fixed with
  `node openclaw.mjs gateway stop` before starting again.

## Results
- Tests: **70 / 70 passing** (`test-results.txt`): 13 new Week 7 tests (score tiers,
  missing data, reference parsing, comp math matching the handbook SQL, same-type comps,
  ranking and exclusions) plus all Weeks 2–6 tests still passing.
- `sample-output.txt`: CLI recommendations for a Pasadena house and a Hermosa Beach cottage.
- Screenshots (WhatsApp):
  - `IMG_4238.PNG`: semantic search "charming craftsman with character in Pasadena" returns 5 numbered results
  - `IMG_4239.PNG`: "show me homes similar to #1" returns 5 similar 3 bd / 2 ba Pasadena homes
    (similarity 90–91/100), each with a comp verdict
