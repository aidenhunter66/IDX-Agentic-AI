# Week 10: WhatsApp Communication Layer

## What I built
WhatsApp now talks to the orchestrator **directly**, following the handbook's architecture:

```
WhatsApp → OpenClaw channel → idx-whatsapp plugin → onWhatsAppMessage() → orchestrate()
         → agents → rets_property / california_sold → formatted reply → WhatsApp
```

Until now, every message went through OpenClaw's LLM agent (Claude Haiku), which was supposed to run
the orchestrator skill and pass its answer along. In Week 9 I caught it skipping the orchestrator
and writing its own email, and reordering answers. Week 10 takes the LLM out of that path:

- **`whatsapp-plugin/`** is a small OpenClaw plugin. It uses the `reply_dispatch` hook to take over
  replies for WhatsApp DMs. For each message it:
  1. starts WhatsApp's *typing…* indicator (the handbook's `sendTypingIndicator`)
  2. runs the handler in a separate Node process, with a 90-second timeout
  3. sends the handler's reply word for word

  Slash commands (`/new`, `/status`), group chats, other channels and OpenClaw's own heartbeat
  polls still go to OpenClaw as before.
- **`src/whatsapp.ts`** contains the handbook's `onWhatsAppMessage(message, userId)` and
  `formatForWhatsApp`:
  - Every error becomes "Sorry, I hit an issue. Please try again." The bot never crashes or goes silent.
  - `formatForWhatsApp` converts Markdown that LLM answers sometimes contain (`**bold**`, `# headings`,
    links, tables, `*` bullets) into WhatsApp formatting.
  - Very long replies are cut at a paragraph break, with a note.
- **Handbook-style listing cards** everywhere (search, semantic search, recommendations):
  ```
  🏠 *1. 1115 Cordova Street 123, Pasadena 91106*
  💰 $369,900 | 🛏 0bd/1ba | 📐 481 sqft
  📅 16 days on market · Condominium · View · HOA $425/mo
  MLS# 1188109625 · 26 photos
  ```
- **One conversation per WhatsApp user.** Sessions are keyed by the sender, so two people get
  separate searches. The phone number isn't stored: the session key is a short SHA-256 hash of it.

Files: `whatsapp-plugin/` (`index.ts`, `handle.ts`, `openclaw.plugin.json`, `package.json`),
`src/whatsapp.ts`, `tests/whatsapp.test.ts`, plus changes to `src/format.ts` (cards),
`src/session.ts` (locking), `src/conversation.ts` and `src/orchestrator.ts`.

## Challenges and how I solved them
- **The LLM sat between WhatsApp and my code.** Stricter skill instructions (my Week 9 fix) only make
  a model *more likely* to follow the rules. I read OpenClaw's plugin hook docs and source and found
  `reply_dispatch`. It hands a plugin the message, the typing callback and the reply dispatcher, so
  the plugin can answer without the model.
- **Typing indicator.** The simpler hook (`before_dispatch`) can return a reply but can't show
  *typing…*. `reply_dispatch` gives the plugin `onReplyStart`, which is what sends WhatsApp's
  "composing" status. To end the turn correctly, I followed the same steps OpenClaw's own ACP plugin uses:
  1. send the final reply
  2. read the queued counts
  3. record the turn as processed
  4. mark the session idle
- **Keeping the gateway safe.** The plugin runs inside the OpenClaw gateway, so a hung MySQL query
  or a crash in my code could freeze WhatsApp for everyone. The plugin runs each message in its own
  Node process instead (with `execFile`, so the message text never goes through a shell). It uses a
  90-second timeout and a friendly reply if anything fails.
- **Two users at once broke the sessions file.** With per-user sessions, two people messaging at the
  same moment run in two processes. Both read `idx-sessions.json`, changed their own entry and wrote
  the whole file back, so one person's search was lost. My test caught it. I fixed it with a lock (an
  atomic `mkdir`) around each read-modify-write, and atomic writes (temp file + rename). Messages from
  the *same* user are also queued in order, so a fast "more" can't overtake its search.
- **Markdown from the LLM.** RAG answers came back with `**bold**`, which WhatsApp shows as literal
  asterisks when nothing converts it. Before, OpenClaw's agent converted it. Now `formatForWhatsApp` does.
- **Bugs found by testing the full WhatsApp flow:**
  - "#2" stopped working after "more", because paging replaced the numbered list. Now earlier numbers
    from the same search are kept.
  - "hi" while the bot was waiting for an answer ("condo, townhome, or single family?") was treated
    as the answer. Greetings and thanks now get the help reply instead.
- **The plugin installed fine but never ran.** My first WhatsApp test looked right
  (`IMG_4248`–`IMG_4250`), but OpenClaw's transcript showed the LLM agent still calling
  `orchestrate.ts` as a tool. The gateway log explained why:
  `idx-whatsapp failed during load: SyntaxError: Cannot use 'import.meta' outside a module`.
  OpenClaw loads plugins as CommonJS, and my plugin used `import.meta` and imported my ESM code from
  `src/`. When the plugin failed, WhatsApp quietly fell back to the Week 9 path. I made the plugin
  self-contained:
  - It only uses Node built-ins.
  - It finds its folder with `api.rootDir`.
  - It passes the sender to `handle.ts`, which does the session hashing.

  Then I confirmed with `openclaw plugins inspect idx-whatsapp --runtime` that it loads, with
  `reply_dispatch` registered. I also added a test that fails if the plugin uses `import.meta` or
  imports anything but Node built-ins. Lesson: a green test suite didn't prove the plugin loads inside
  OpenClaw. Checking the transcript and the log did.
- **Typos aren't understood.** In my test I typed "3 *bes* homes in irvine". The parser didn't
  recognize "bes" as bedrooms, so the search ran without a 3+ bed filter and showed studios
  (`IMG_4248`). The search header ("Searching: irvine · under $1,500,000") does show which filters
  were applied, so the user can see the missing one.
- **Installing the plugin needs my consent.** OpenClaw asks for explicit consent
  (`--accept-capabilities`) before loading a local plugin, because plugins run inside the gateway.
  I reviewed the plugin code and installed it myself.

## Results
- Tests: **115 / 115 passing** (`test-results.txt`). This includes 11 new WhatsApp-layer tests:
  - Markdown conversion, and agent text left unchanged
  - cutting long replies
  - per-sender session keys that don't contain the phone number
  - the handbook query end to end in card format
  - errors becoming a friendly reply
  - the plugin driven with fake OpenClaw objects: typing shown, reply sent word for word, turn marked complete
  - two senders at once
  - in-order replies for one sender
  - slash commands, groups, other channels and heartbeat polls left to OpenClaw
  - the plugin file is safe for OpenClaw's CommonJS loader

  There are also 2 new orchestrator tests (greeting while a question is pending, "#2" after paging),
  and all Weeks 2–9 tests pass too.
- `sample-conversation.txt`: an 8-message WhatsApp conversation through the plugin's handler:
  search with a follow-up question, a greeting, paging, a recommendation, an email draft, a market
  question and a definition.
- **Screenshots through the plugin (the real Week 10 path).** After fixing the plugin and restarting
  the gateway, I sent the test conversation again. OpenClaw's agent transcript for that period has
  **zero** `orchestrate.ts` tool calls; its only event is `/new`. So every reply came straight from the
  plugin, with no LLM in between.
  - `plugin-1.png`:
    - `/new` is still handled by OpenClaw.
    - "3 bed homes in irvine under 1.5M" triggers the type question.
    - "hi" gets the help message, without answering the pending question.
    - "any" gives 3+ bed cards in the handbook format.
  - `plugin-2.png`: "more" shows results 6–10.
  - `plugin-3.png`: "similar to #2" *after* paging still finds 15 Brookfield (#2 on the first page),
    with similarity scores and comp checks.
  - `plugin-4.png`: "email these to my client" gives the orchestrator's email draft, word for word.
  - `plugin-5.png`: the handbook query "find me affordable homes in pasadena and tell me whether prices
    are rising". Listings are capped at Pasadena's median sale price, followed by the market section.
  - `plugin-6.png`: "what is a cap rate?" shows WhatsApp formatting (no literal `**`) and the sources line.
- Screenshots from the first test (`IMG_4248`–`IMG_4250`). These came through the **Week 9
  path** because the plugin had failed to load (see Challenges): the LLM ran the orchestrator skill and
  relayed its output. They show the new cards and email draft, and the "3 *bes*" typo that skipped the
  bedroom filter.
