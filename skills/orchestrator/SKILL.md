---
name: orchestrator
description: The single entry point for EVERY user message in this real estate assistant. Run it for all messages, including home searches, follow-ups ("Irvine", "under 1.2M", "any", "more", "start over", "#2"), market questions, "homes similar to...", definitions ("What does DOM mean?"), email drafts, and greetings. It decides which agents to use (search, market, recommend, knowledge, email) and combines their answers.
metadata: { "openclaw": { "emoji": "🧠", "requires": { "bins": ["node"] } } }
---

# Orchestrator

One command handles every message. It classifies the message, runs the right
agent(s) (several at once for mixed requests like "find affordable homes in
Pasadena and tell me whether prices are rising"), and prints one WhatsApp-ready reply.

## Run

```bash
node {baseDir}/orchestrate.ts "<the user's message, verbatim>"
```

## Rules

- Run it for EVERY user message, even short replies like "Irvine", "any", "more", or "#2".
  It remembers the conversation (current search, last results, last city) between messages.
- Pass the message word for word. Don't rephrase it, fix it, or add earlier messages.
- ALWAYS run the command, even when earlier messages already contain the answer. Never write
  emails, listings, market numbers, or definitions yourself. "Email these to my client" must
  run the command: it builds the draft from the saved results.
- Send the output exactly as printed: same order, same wording, same formatting. Don't add,
  remove, reorder, summarize, or "improve" sections, listings, numbers, or sources, and don't add an intro line.
- If it prints a question ("Which city...?", "What is your budget?"), send that question as-is.
- Emails need the user's approval. The command drafts them and only sends after the user replies
  exactly "send". Pass "send", "cancel" and email addresses to the command word for word, and never
  say an email was sent unless the command printed "Email sent".
