---
name: recommend
description: Use when the user points at ONE specific home and wants more like it — "similar to #2", "more like the second one", "homes like MLS# 1162123582", "anything like 435 8th Street, Hermosa Beach?". Returns the 5 most similar active listings (hybrid score: price, beds, city, sqft + meaning) with a price check against recent sales comps. For new searches from scratch use property-search or semantic-search instead.
metadata: { "openclaw": { "emoji": "🧭", "requires": { "bins": ["node"] } } }
---

# Recommend Similar Homes

Finds active listings similar to a home the user likes, and checks each price
against recent comparable sales in `california_sold`.

## Run

```bash
node {baseDir}/recommend.ts "<reference>"
```

`<reference>` is just the home the user means, one of:
- a result number from the last list shown: `#2`
- an MLS number (shown as "MLS# ..." on every result): `1162123582`
- a street address, with the city after a comma if known: `435 8th Street, Hermosa Beach`

## Rules

- Send the output as-is (WhatsApp formatting). Do not drop the Comps lines.
- "Similarity: NN/100" combines price, beds, city, size (60 pts) and description meaning (40 pts).
- "Comps" compares the list price to the average $/sqft of similar-size homes sold in the
  same city in the last 6 months. "above comps" means priced higher than recent sales suggest.
  It is an estimate, not an appraisal.
- If the script says it can't find the home, ask the user for the MLS# or address.
- Results are numbered 1–5, so the user can say "similar to #3" again to keep exploring.
