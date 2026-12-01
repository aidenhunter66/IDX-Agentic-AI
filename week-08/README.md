# Week 8: Retrieval-Augmented Generation (RAG)

## What I built
A new `knowledge` skill that answers real estate and data questions ("What does DOM mean?",
"What columns are in california_sold?", "What is a list-to-close ratio?") using **only indexed
source documents**, so the agent cites its sources instead of making things up.

The pipeline follows the handbook's four steps (`src/rag.ts`):
1. **Chunk:** split each document into 600-character chunks with 100 characters of overlap.
2. **Index:** embed every chunk with OpenAI `text-embedding-3-small` and save the vectors to
   `data/` (gitignored). 337 chunks, built in about 7 seconds for under $0.01.
3. **Retrieve:** embed the question and take the 4 chunks with the highest cosine similarity.
4. **Generate:** send those chunks to the LLM (Claude Haiku via the UCSB gateway, in place of
   the handbook's gpt-4o-mini) with "answer using ONLY the context". The reply ends with a
   `Sources:` line.

### Knowledge sources
| Source | Where it comes from |
|---|---|
| Real Estate Glossary (`knowledge/glossary.md`) | Written for this project: DOM, CDOM, list-to-close ratio, comps, cap rate, escrow, months of supply, and more, each tied to my column names |
| Trestle RESO Property Fields | 769 RESO field definitions downloaded from Cotality's public Trestle docs at build time |
| Database Schema (`knowledge/schema.md`) | Generated from the live database: every column and type in both tables, plus what the legacy names mean (L_Keyword2 = bedrooms) |
| Market Summaries (`knowledge/market-summaries.md`) | Week 5 market summaries for the 10 cities with the most sales |

Files: `src/rag.ts`, `skills/knowledge/` (`SKILL.md`, `build-knowledge.ts`, `ask.ts`),
`knowledge/`, `tests/rag.test.ts`. Rebuild with `node skills/knowledge/build-knowledge.ts`.

## Challenges and how I solved them
- **The "Real Estate Data Analyst Primer" isn't public.** I searched the web and Google Drive
  and couldn't find it, so I wrote my own glossary covering the same terms (DOM, list-to-close
  ratio, etc.). The Trestle docs *are* public, so the build script downloads them directly.
- **The handbook is confidential, but the repo is public.** I didn't copy the handbook's schema
  table. The schema document is generated from the live database (`SHOW COLUMNS`) with my own
  descriptions, and the downloaded Trestle file stays in the gitignored `data/` folder.
- **The chunker cut words in half.** The column list was one long line, so the handbook's
  fixed 600-character cut split "PropertyType" into "ropertyType". I now end each chunk at the
  last line break (or space) before the limit, and the overlap also starts on a word boundary.
- **"What columns are in california_sold?" missed 9 columns.** Retrieval kept choosing the
  per-column detail chunks (each line repeated "california_sold.") over the actual list. I fixed
  it by splitting documents at their headings before chunking, labeling every chunk with its
  section ("Database Schema › california_sold columns"), and removing the repeated table prefix.
  Now the full list ranks first, and a test checks that all 46 columns appear in the answer.
- **No embeddings on the UCSB gateway (from Week 6).** Embeddings use the direct OpenAI key;
  answer generation uses the free UCSB gateway chat models.
- **Off-topic questions.** The prompt tells the model to say "I don't have that in my sources"
  when the context doesn't contain the answer. A test checks that "What is the capital of
  France?" is refused rather than answered from memory.

## Results
- Tests: **82 / 82 passing** (`test-results.txt`): 12 new RAG tests (chunk sizes and overlap,
  no cut words, section labels, prompt rules, retrieval for each question, the three handbook
  answers, legacy field names, and refusing off-topic questions) plus all Weeks 2–7 tests.
- `sample-output.txt`: CLI answers to the three handbook questions, a legacy field question,
  and an off-topic question.
- Screenshots (WhatsApp):
  - `IMG_4240.PNG`: "What does DOM mean?" answered as Days on Market (Sources: Real Estate Glossary),
    and the start of the california_sold answer
  - `IMG_4241.PNG`: "What columns are in california_sold?" lists all 46 columns (Sources: Database Schema)
