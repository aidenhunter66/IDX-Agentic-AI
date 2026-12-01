---
name: semantic-search
description: Use when the user DESCRIBES the feel, style, or character of a home rather than just listing numbers — e.g. "charming craftsman with mountain views", "modern home with an open floor plan and a big backyard", "quiet beach cottage", "something like a Spanish hacienda". Finds the 5 active listings whose descriptions are closest in meaning (OpenAI embeddings + cosine similarity). Rule: if the message has ANY descriptive word (cottage, beach, craftsman, cozy, modern, charming, horse, barn, quiet...), use this skill, even when it also has a price or city ("beach cottage under 1.5M", "craftsman in Pasadena") and even with no city at all (it searches statewide; never ask for a city). Only for messages made entirely of filters ("3 bed condo in Irvine under 1.5M") and follow-ups in an ongoing search, use property-search instead.
metadata: { "openclaw": { "emoji": "🔎", "requires": { "bins": ["node"] } } }
---

# Semantic Search

Finds homes by meaning, not exact words: "charming craftsman with character" also
matches a listing that says "1920s bungalow with original woodwork".

## Search

```bash
node {baseDir}/semantic.ts "<the user's description, verbatim>"
```

Prints up to 5 WhatsApp-ready listing cards, best match first, each with a Match %.

Hard requirements in the message (city, "under $X", beds, baths, sqft, condo /
townhome / single family, pool, view) are applied as filters first, then the
remaining listings are ranked by how well their description matches.

## Rules

- Pass the user's words exactly as written; do not rephrase or summarize them.
- Send the script's output as-is. Do not invent, add, or change listings, prices, or details.
- Match % compares listings to each other; it is not a quality rating. Don't describe a
  65% match as a poor home.
- If there are no matches, suggest dropping one hard filter (city, price, beds).
- This search does not remember anything between messages. For "more" or refining an
  ongoing search, use property-search.
