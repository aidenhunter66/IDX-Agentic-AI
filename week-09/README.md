# Week 9: Multi-Agent Orchestration

## What I built
One entry point, the `orchestrator` skill, now handles **every** WhatsApp message. It decides
which agents a message needs, runs them (in parallel when there are several), and merges their
answers into one reply. OpenClaw only sees this one skill (`agents.entries.main.skills: ["orchestrator"]`),
so the LLM no longer picks between six skills on its own.

`src/orchestrator.ts` follows the handbook's design:
- **`classifyIntent`** returns `search | market | recommend | knowledge | email`, or `mixed` when a
  message needs more than one of them. It works in three steps:
  1. Keyword rules handle the clear cases. They're instant, free and easy to test.
  2. Short replies to a question the bot just asked ("Irvine", "any", "more", "what about condos?")
     go back to the agent that asked.
  3. Anything else goes to the LLM (Claude Haiku via the UCSB gateway), which returns a JSON list of
     agents. Greetings and off-topic messages come back empty and get a help message.
- **The five agents** wrap the code from earlier weeks:

| Agent | Built in | What it does |
|---|---|---|
| propertySearchAgent | Weeks 3–4, 6 | Multi-turn filter search, or semantic search when the request is descriptive ("beach cottage") |
| marketStatsAgent | Week 5 | City/ZIP stats and trend, comparisons ("Irvine or Tustin?"), and a one-line answer ("Prices are *rising*: +5.1%…") |
| recommendationAgent | Week 7 | "Similar to #2" / "the second one" / MLS# / address, with comp checks |
| ragAgent | Week 8 | Definitions and data questions, with sources |
| emailDraftAgent | **new** | Plain-text client email built from the last results and/or a market snapshot. It's only a draft and is never sent |

- **`orchestrate`** runs the agents together and merges the results with `formatCombinedResponse`
  (a heading and a divider for each agent).

Files: `src/orchestrator.ts`, `skills/orchestrator/` (`SKILL.md`, `orchestrate.ts`),
`tests/orchestrator.test.ts`, plus small changes to `conversation.ts` (`searchNow`), `session.ts`,
`listings.ts`, `semantic.ts` and `parser.ts`. Debug the routing with
`node skills/orchestrator/orchestrate.ts --debug "<message>"`.

### Mixed-intent handling
The handbook example, "Find me affordable homes in Pasadena and tell me whether prices are
rising.", is routed to **search + market**. I went a step further than running the two side by side:

- **"Affordable" is defined from the market data.** The search waits for the market agent's
  result and caps the price at Pasadena's median sale price ($1,292,385). The reply states this
  ("Affordable" = under Pasadena's median…).
- **Email waits for the other agents.** "Find 3 bed condos in Tustin and email my client a summary"
  runs the search first, then drafts the email from the listings it just found.
- **Each agent gets its own part of the question.** In "What is a cap rate and how is the market in
  Irvine?", RAG only gets "What is a cap rate?", and the market agent answers the Irvine half.

## Challenges and how I solved them
- **The city regex grabbed the rest of the sentence.** "homes in Pasadena and tell me whether
  prices are rising" parsed the city as "Pasadena and tell me whether prices are rising". The parser
  now ends the city at "and", "for", "that" and "near" (with a new parse test).
- **"Affordable" isn't a number.** Instead of asking for a budget in the middle of a mixed request,
  I used the city's median sale price from the market agent as the cap.
- **Finding cities without "in".** Messages like "Is Irvine or Tustin cheaper?" or "Pasadena homes
  under 1M" don't say "in". I match against the real city list from the database. Many California
  cities are also everyday words (Orange, Paradise, Vista, Nice, Cool, Mountain View), so those only
  count after a word like "in" or "vs". Otherwise "condo with a mountain view" would be read as the city
  Mountain View.
- **Market vs. knowledge words overlap.** "What is a list-to-close ratio?" is a definition (RAG), but
  "What's the list-to-close ratio in Irvine?" is a number (market). The rule is that a named place
  means market, unless the message is two questions joined by "and".
- **Follow-ups went to the wrong agent.** Two cases:
  - After the market agent asked "Which city?", the next full search request was sent back to market.
  - A bare "irvine" mid-conversation re-printed the old search.

  Now only short replies follow up, and only when nothing else matches. A bare city goes to whichever
  topic came last (`lastAgent` and `lastArea` are stored in the session).
- **Small talk mid-search.** "hi" used to re-show the current search. Now only real follow-ups
  ("more", "start over", an answer to a pending question) continue a search, and anything else gets
  the help message.
- **Email formatting.** WhatsApp uses `*bold*`, but an email body shouldn't. The email draft is
  plain text with `[Client name]` / `[Your name]` placeholders. Sending with approval is Week 11.

- **The WhatsApp model sometimes skipped or rewrote the orchestrator.** During the WhatsApp test,
  the OpenClaw transcript showed that for "email these to my client", Haiku never ran
  `orchestrate.ts`. It wrote its own email from the earlier chat instead (`IMG_4246.PNG`). For the
  cap-rate question it did run the tool, but it reordered the sections (`IMG_4247.PNG`). I made the
  skill's rules stricter: always run the command, even if the answer seems to be in the chat already,
  and relay the output in the same order without rewording it.

## Results
- Tests: **102 / 102 passing** (`test-results.txt`). This includes 19 new orchestrator tests and 1 parser test:
  - routing for 22 example messages
  - LLM fallback for small talk
  - city detection
  - the handbook mixed query (every listing is under the median cap, and the reply says whether
    prices are rising)
  - multi-turn search follow-ups and semantic search
  - market follow-ups and comparisons
  - "#2" recommendations
  - RAG, including the knowledge + market split
  - email drafts, alone and after a search
  - bare-city routing and small talk
  - formatting

  All Weeks 2–8 tests pass too.
- `sample-output.txt`: an 11-message conversation through the single entry point, with the route
  for each message (`[route] mixed -> search + market (by rules)`).
- Screenshots (WhatsApp):
  - `IMG_4244.PNG`: the handbook mixed query. Listings are capped at Pasadena's median sale price
    ("Affordable" = under Pasadena's median sale price ($1,292,385)).
  - `IMG_4245.PNG`: "similar to #2" goes to the recommendation agent (similarity scores and comp checks).
  - `IMG_4246.PNG`: "email these to my client". The model wrote this draft itself instead of running the
    orchestrator (see Challenges), and I fixed it in the skill's rules.
  - `IMG_4247.PNG`: "what is a cap rate and how is the market in irvine" runs knowledge + market in
    one reply. RAG answers only the cap-rate half, and the market agent gives Irvine's numbers.
