# IDX Agentic AI

Multi-agent real estate assistant built on [OpenClaw](https://github.com/openclaw/openclaw) for the IDX Exchange AI Agentic Engineer Internship (Summer 2026).

Queries two MLS datasets in MySQL (`idx_exchange`):
- `rets_property`: active California listings
- `california_sold`: sold transactions (2026)

## Layout
| Path | Contents |
|---|---|
| `skills/` | OpenClaw skills (loaded via `skills.load.extraDirs`) |
| `src/` | Shared TypeScript code (DB access, parsers) |
| `python/` | Analytics, embeddings, RAG |
| `tests/` | Test queries and suites |
| `docs/` | Architecture and schema notes |
| `whatsapp-plugin/` | Week 10 OpenClaw plugin: WhatsApp DMs → `onWhatsAppMessage` → orchestrator |
| `knowledge/` | RAG source documents (glossary, generated schema and market summaries) |
| `week-N/` | Weekly deliverable evidence (screenshots, demos) |

## Setup
1. Install OpenClaw and run `openclaw onboard`.
2. Import `rets_property.sql` and `california_sold.sql` into a MySQL database named `idx_exchange`.
3. Copy `.env.example` to `~/.openclaw/.env` and fill in the values. `OPENAI_EMBEDDINGS_KEY` is a direct OpenAI key (`sk-...`), separate from the UCSB AI Commons gateway key, because the gateway has no embeddings model.
4. Build the embeddings index once (~$0.50): `node skills/semantic-search/build-index.ts`. Vectors are saved to `data/` (gitignored).
5. Build the RAG knowledge index (seconds, under $0.01): `node skills/knowledge/build-knowledge.ts`. Regenerates `knowledge/schema.md` and `knowledge/market-summaries.md` and downloads the Trestle RESO field docs into `data/`.
6. Make the Week 9 orchestrator the single entry point: in `~/.openclaw/openclaw.json` set `agents.entries.main.skills` to `["orchestrator"]`. The other skill folders stay as standalone CLIs that the orchestrator reuses.
7. Week 10 WhatsApp layer: link the plugin so WhatsApp DMs go straight to the orchestrator (from your OpenClaw checkout): `node openclaw.mjs plugins install --link <repo>/whatsapp-plugin --force --accept-capabilities`, then restart the gateway.
8. Week 11 email: set `EMAIL_USER` (Gmail address) and `EMAIL_PASSWORD` (a Gmail [app password](https://myaccount.google.com/apppasswords)) in `~/.openclaw/.env`, or set `EMAIL_DRY_RUN=1` to save approved emails to `data/outbox/` instead of sending them. Emails are only sent after the user replies "send" to a draft.

## Progress
- [x] Week 0: Environment setup ([proof: WhatsApp round-trip](week-0/week0-agentic-ai.png))
- [x] Week 1: Architecture fundamentals ([workflow notes](week-01/architecture-workflow.md))
- [x] Week 2: Natural language property search ([tests](week-02/test-results.txt), [WhatsApp demo](week-02/IMG_4040.jpeg))
- [x] Week 3: MLS database integration ([tests](week-03/test-results.txt), [sample output](week-03/sample-output.txt), [WhatsApp search](week-03/IMG_4047.jpeg), [WhatsApp comps](week-03/IMG_4048.png))
- [x] Week 4: Conversational search agent ([tests](week-04/test-results.txt), [sample conversation](week-04/sample-conversation.txt), WhatsApp: [1](week-04/IMG_4133.PNG) [2](week-04/IMG_4134.PNG) [3](week-04/IMG_4135.PNG) [4](week-04/IMG_4136.PNG) [5](week-04/IMG_4137.PNG))
- [x] Week 5: Market statistics agent ([tests](week-05/test-results.txt), [sample output](week-05/sample-output.txt), WhatsApp: [1](week-05/IMG_4138.PNG) [2](week-05/IMG_4139.PNG) [3](week-05/IMG_4140.PNG))
- [x] Week 6: Embeddings & vector search ([README](week-06/README.md), [tests](week-06/test-results.txt), [sample output](week-06/sample-output.txt))
- [x] Week 7: Recommendation engine ([README](week-07/README.md), [tests](week-07/test-results.txt), [sample output](week-07/sample-output.txt))
- [x] Week 8: RAG pipeline ([README](week-08/README.md), [tests](week-08/test-results.txt), [sample output](week-08/sample-output.txt))
- [x] Week 9: Multi-agent orchestration ([README](week-09/README.md), [tests](week-09/test-results.txt), [sample output](week-09/sample-output.txt))
- [x] Week 10: WhatsApp layer ([README](week-10/README.md), [tests](week-10/test-results.txt), [sample conversation](week-10/sample-conversation.txt))
- [x] Week 11: Email agents & safety guardrails ([README](week-11/README.md), [tests](week-11/test-results.txt), [sample conversation](week-11/sample-conversation.txt), [sample market report](week-11/sample-market-report.html))
- [ ] Week 12: Capstone
  - [x] [Architecture diagram](docs/architecture.md)
  - [x] [Schema notes](docs/schemaAnnotationDoc.md)
  - [x] [Reflection](docs/reflection.md)
  - [ ] Demo video
