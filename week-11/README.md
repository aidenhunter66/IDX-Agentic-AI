# Week 11: Email Agents & Safety Guardrails

## What I built
The email agent can now actually **send** email, but only through a draft-then-approve gate. No email
ever leaves without an explicit "send" from the user:

```
"email #2 to my client"  →  draft saved as pending_approval, full preview shown in WhatsApp
"client@example.com"     →  recipient set (still not sent)
"send"                   →  approved → sendApprovedEmail() → nodemailer (Gmail) → "✅ Email sent"
```

- **`src/email.ts`** follows the handbook's two steps:
  - `draftEmail(to, content, kind)` only ever returns `status: "pending_approval"`.
  - `sendApprovedEmail(draft)` enforces the gate itself, so no other code path can skip it. It refuses
    a draft unless it was approved in the last minute, hasn't changed since (it checks a hash), and
    has exactly one valid recipient.
- **Four email templates** from the handbook's use cases, each in plain text and HTML:

| Template | Trigger | Data |
|---|---|---|
| Listing alert | "save this search", then "listing alert" | New `rets_property` listings matching the saved search from the last 7 days of data, never the same listing twice |
| Weekly market report | "weekly market report for Pasadena" | `california_sold`: 12-month stats, **this week vs. last week**, top sale, monthly trend |
| Property summary card | "email #2 to my client" | One listing with its photo, price, details and comp check |
| Recommendation digest | "email these" after "similar to #2" | The similar homes with similarity scores and comp checks |

- **A pending draft** takes an email address as its recipient. Only *send* (or *approve* / *confirm*)
  sends it, and *cancel* discards it. "ok" or "looks good" just get a reminder that only *send* sends.
- **Saved searches** (`~/.openclaw/idx-email.json`) outlive the 6-hour chat session and remember
  which listings were already alerted.

Files: `src/email.ts`, `src/store.ts`, `tests/email.test.ts`, plus changes to `src/orchestrator.ts`,
`src/listings.ts`, `src/market.ts`, `src/session.ts`, `src/whatsapp.ts` and the orchestrator skill's rules.

## Safety guardrails
| Handbook rule | How I enforced it |
|---|---|
| Never send without explicit approval | Drafts start as `pending_approval`. Only an exact "send" / "approve" / "confirm" approves one, and `sendApprovedEmail` re-checks it. Drafts expire after 30 minutes. "send it to bob@…" only sets the recipient. |
| Never expose keys or credentials in logs | `redact()` strips secret-looking env values and `sk-…` keys from errors before they're logged or shown. The audit log stores no bodies or secrets. |
| Return at most 50 rows per query | Searches cap at `MAX_ROWS = 50`. Emails hold at most 10 listings. |
| Never export or bulk-download MLS data | "export all listings to csv" or "dump the california_sold table" is refused. |
| Every outbound action needs a human | No scheduled or automatic sends. Even listing alerts wait for *send*. |

I also added a few of my own:
- one recipient per email
- 20 sends per user per day
- two "send" messages at once send only once
- failed sends keep the draft
- HTML escaping, and no line breaks in subjects (to block header injection)
- an append-only audit log (`~/.openclaw/idx-email-log.jsonl`)

## Challenges and how I solved them
- **Where to enforce approval.** Checking for "send" in the chat handler alone isn't enough, since
  future code could call the send function directly. So `sendApprovedEmail` re-checks everything,
  including a hash of the recipient, subject and body taken at approval.
- **"send" vs. "send it to bob@…".** Both contain *send*. Only whole-message replies count as approval.
  My tests list phrases that must never approve ("ok", "yes", "send it later", "don't send").
- **Double sends.** WhatsApp messages run in separate processes (Week 10), so two quick "send"
  messages could both see a pending draft. I moved the sessions' file lock into a shared `store.ts`
  and approve drafts under it, so the second "send" finds the draft already approved.
- **"Save this search" was read as a new search.** The word "search" matched the search agent's rule.
  That rule now ignores "save this search" and "listing alert".
- **Email addresses confused the parsers.** "jane@irvine.com" could look like the city Irvine, so only
  the email agent sees addresses now. Routing and the other agents see "my client" instead.
- **"New" listings in a snapshot.** The data isn't live, so "the last 7 days" counts back from the
  newest date in the data, not from today.
- **Credentials.** `EMAIL_USER` and a Gmail app password live only in `~/.openclaw/.env`, which is never
  committed. Without them, "send" explains that email isn't set up. `EMAIL_DRY_RUN=1` saves emails to
  `data/outbox/` instead of sending them.

## Results
- Tests: **135 / 135 passing** (`test-results.txt`), including 21 new email and safety-guardrail tests
  with a fake mail transport:
  - unapproved, stale, edited or unaddressed drafts are never sent
  - only exact approval phrases count
  - bad, multiple or injected addresses are rejected
  - secrets are redacted
  - cancel, expiry, the daily limit and simultaneous sends
  - bulk-export refusal and the 50-row cap
  - templates built from real data

  All Weeks 2–10 tests pass too.
- `sample-conversation.txt`: a 12-message dry-run conversation covering search, property summary,
  *send*, saved search, listing alert, cancel, market report and the bulk-export refusal.
- `sample-market-report.html`: the Pasadena report as the client receives it (open it in a browser).
- Screenshots of the real WhatsApp test with **real Gmail sends**. I blacked out my email address
  because this repo is public. The audit log shows exactly two sends, one for each *send* I typed.
  - `email-1-search.png`: the Irvine search the emails are built from.
  - `email-2-property-summary-sent.png`: "email #2 to my client" drafts a summary ("To: not set yet").
    My address sets the recipient, and only *send* sends it.
  - `email-3-saved-search-alert.png`: "save this search", then "listing alert" drafts 7 new listings,
    and *cancel* discards the draft.
  - `email-4-market-report-and-export.png`: "send weekly market report for pasadena to …" only *drafts*
    the report, even though the message starts with "send". It went out after a separate *send*. Then
    "export all listings to csv" is refused.
  - `gmail-1-property-summary.png` and `gmail-2-market-report.png`: the two emails in my Gmail inbox.
    The property card has the listing photo and comp check, and the report matches the approved draft
    exactly.
