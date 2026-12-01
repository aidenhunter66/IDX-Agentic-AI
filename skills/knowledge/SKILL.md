---
name: knowledge
description: Use for QUESTIONS ABOUT real estate concepts or the data itself, not for finding homes — e.g. "What does DOM mean?", "What is a list-to-close ratio?", "What's a cap rate / escrow / comps?", "What columns are in california_sold?", "What is L_Keyword2?", "What does the RESO field CumulativeDaysOnMarket mean?". Answers from indexed source documents (glossary, Trestle RESO field definitions, database schema, Week 5 market summaries). For live market numbers for a specific city use market-stats; for finding homes use property-search, semantic-search, or recommend.
metadata: { "openclaw": { "emoji": "📚", "requires": { "bins": ["node"] } } }
---

# Knowledge (RAG)

Answers definition and data questions using only indexed source documents, so it
doesn't make things up.

## Run

```bash
node {baseDir}/ask.ts "<the user's question, verbatim>"
```

## Rules

- Pass the user's question word for word.
- Send the output as-is, including the `Sources:` line at the end.
- If it says the answer isn't in its sources, tell the user that. Don't answer from your own knowledge instead.
- No memory between messages; include any needed context from earlier in the question.
