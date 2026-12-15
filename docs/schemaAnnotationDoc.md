# Schema Notes

These are my notes on the two tables I used (`rets_property` and `california_sold`): which fields I
used, what they mean, and the problems I ran into.

## The two tables

- **rets_property**: 55,212 active listings. Every row is `Active`, so there are no pending or
  withdrawn listings in my copy.
- **california_sold**: 98,552 sold homes. Every row is `Residential`. The real close dates go from
  March 2026 to September 2026 (the handbook says 2021–2025, but that's not what's in the data).

## Field names

The hardest part at first was that the two tables name the same things differently.
`california_sold` uses the standard RESO names, but `rets_property` uses old IDX names that don't
tell you what they are. This is the mapping I used:

| What it is | rets_property | california_sold |
|---|---|---|
| Listing ID | `L_ListingID` | `ListingKey` |
| Price | `L_SystemPrice` (asking) | `ClosePrice` (sold), `ListPrice` |
| Beds | `L_Keyword2` | `BedroomsTotal` |
| Baths | `LM_Dec_3` | `BathroomsTotalInteger` |
| Square feet | `LM_Int2_3` | `LivingArea` |
| Home type | `L_Type_` | `PropertySubType` |
| City / ZIP | `L_City` / `L_Zip` | `City` / `PostalCode` |
| Address | `L_Address` | `UnparsedAddress` |

A few `rets_property` fields already use the standard names, like `YearBuilt`, `AssociationFee`,
`DaysOnMarket`, `PoolPrivateYN` and `ViewYN`.

Since the `L_` names aren't in the Trestle docs, I made my own schema document for the RAG agent
(Week 8) so it can answer questions like "what is L_Keyword2?".

## Joining the tables

The handbook says to join the tables with `CAST(L_ListingID AS UNSIGNED) = ListingKey`. When I
tested it, it matched 0 rows. The IDs come from different systems (`L_ListingID` is 10 digits like
`1118422731` and `ListingKey` is 9 digits like `430440317`). That kind of makes sense, because a
home that's for sale right now usually isn't in the sold table yet.

So I connected the tables by city, ZIP and home type instead:
- **Market stats:** sold prices come from `california_sold`, and the number of active listings
  comes from `rets_property` for the same city or ZIP.
- **Comps:** to check a listing's price, I look at recent sales in the same city with similar
  square feet and work out the price per square foot.
- **Same home type:** `L_Type_` and `PropertySubType` use the same values (`Condominium`,
  `SingleFamilyResidence`, etc.), so I compare condos with condos and houses with houses. Before
  that, condos in Hermosa Beach looked way underpriced because they were being compared to beach
  houses.

## Problems I ran into

- **Pool and view aren't True/False.** The handbook filters on `PoolPrivateYN = 'True'`, but the
  data stores `'1'` for yes and blank or NULL for no. Searching for `'True'` returned nothing, so
  I search for `'1'`.
- **Dates are stored as text.** `CloseDate` is text like `2026-05-14`. It still sorts fine, but
  a few rows have impossible dates in the future (one is in 2072).
- **The data doesn't update.** The handbook counts "last 12 months" back from today, but the data
  stops in September 2026, so that window would eventually find nothing. I count back from the
  newest real sale instead.
- **Bad prices.** A few sales have a close price more than 10x the list price (typos). These threw
  off the averages, so I use medians for market stats.
- **Missing data.** Some homes have no square feet (77 sold, 204 active) and some listings have
  no description. I skip those for price per square foot so nothing divides by zero.
- **Duplicate IDs.** 3 listing IDs show up twice in `rets_property`, so I only take the first one
  when looking a listing up.
- **Cities that are normal words.** Some cities are words like Orange, Vista or Mountain View, so
  "condo with a mountain view" was being read as the city Mountain View. Now those only count as a
  city after words like "in".

## Which agent uses what

| Agent | Table | Main fields |
|---|---|---|
| Property search | rets_property | city, price, beds, baths, sqft, type, pool, view |
| Semantic search | rets_property | `L_Remarks` (the description) plus the basic home details |
| Market stats | california_sold | `ClosePrice`, `ListPrice`, `CloseDate`, `DaysOnMarket`, `LivingArea` |
| Recommendations | both | price, beds, city, sqft for scoring, and sold comps for the price check |
| Email | both | the results above, plus the first photo from `L_Photos` |
