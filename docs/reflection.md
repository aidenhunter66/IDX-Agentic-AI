# Reflection

## What worked
- **Rules first, LLM second.** The orchestrator routes most messages with simple rules, which are
  fast, free and easy to test, and only asks the LLM when the rules can't tell. That made routing
  predictable and easy to test.
- **The WhatsApp plugin.** In Week 9 the LLM sometimes skipped my orchestrator or rewrote its
  answers. Moving to a plugin that sends WhatsApp messages straight to my code fixed that for good.
- **Medians over averages.** The sold data has a few typo'd prices, and medians kept the market
  stats from getting thrown off.
- **The email approval step.** Nothing sends unless the user replies "send", and the tests make
  sure words like "ok" or "yes" don't count.

## What was hard
- The data didn't always match the handbook. The join key matched 0 rows, and pool/view were
  stored as `'1'` instead of `'True'`. I learned to check the data myself instead of assuming.
- Natural language is messy. Cities like Orange and Mountain View are also normal words, and
  "send it later" contains "send". A lot of my time went into edge cases like these.

## What I would change
- Use an LLM to parse search queries instead of regex, so it handles more ways of asking.
- Store embeddings in a real vector database instead of local files.
- Connect to live MLS data instead of a snapshot.
