// Offline checks of the Week 11 email building blocks (src/email.ts): address
// validation, one-recipient rule, secret redaction, the "send" approval words,
// the email template, drafts and the WhatsApp preview. Nothing is sent and no
// database is used; state goes to temp files.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-emailh-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");
process.env.IDX_EMAIL_FILE = path.join(tmpDir, "email.json");
process.env.IDX_EMAIL_LOG = path.join(tmpDir, "email-log.jsonl");

const { isValidRecipient, recipientFrom, redact, APPROVE, renderEmail, draftEmail, previewDraft, saveDraft,
  getEmailState, updateEmailState, DRAFT_TTL_MS, MAX_EMAIL_LISTINGS, isDryRun } = await import("../src/email.ts");

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const withEnv = (vars: Record<string, string | undefined>, fn: () => void) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
};

// ---------------------------------------------------------------- addresses

test("isValidRecipient: ordinary addresses", () => {
  for (const ok of ["jane@example.com", "Jane.Doe+homes@mail.example.co.uk", "a_b-c%d@sub-domain.example.org", "X@Y.IO"]) {
    assert.equal(isValidRecipient(ok), true, ok);
  }
});

test("isValidRecipient: rejects non-addresses, extra text, and non-strings", () => {
  for (const bad of ["", "jane", "jane@", "@example.com", "jane@example", "jane@example.c", "jane @example.com",
    "jane@example.com, bob@example.com", "<jane@example.com>", "jane@example.com\nBcc: x@y.com", "jane@exa_mple.com"]) {
    assert.equal(isValidRecipient(bad), false, JSON.stringify(bad));
  }
  for (const bad of [null, undefined, 42, {}, ["jane@example.com"]]) assert.equal(isValidRecipient(bad), false);
});

test("isValidRecipient: longer than 254 characters is rejected", () => {
  const local = "a".repeat(64);
  const longDomain = Array.from({ length: 4 }, () => "b".repeat(60)).join(".") + ".com";
  assert.ok(`${local}@${longDomain}`.length > 254);
  assert.equal(isValidRecipient(`${local}@${longDomain}`), false);
  assert.equal(isValidRecipient(`${local}@example.com`), true);
});

test("recipientFrom: finds the address inside a sentence", () => {
  assert.deepEqual(recipientFrom("send it to jane@example.com please"), { to: "jane@example.com" });
  assert.deepEqual(recipientFrom("my client is bob.smith@example.com."), { to: "bob.smith@example.com" });
});

test("recipientFrom: no address -> null, no error", () => {
  assert.deepEqual(recipientFrom("send it to my client"), { to: null });
});

test("recipientFrom: the same address twice is still one recipient", () => {
  assert.deepEqual(recipientFrom("jane@example.com (jane@example.com)"), { to: "jane@example.com" });
});

test("recipientFrom: two different addresses -> refused with an explanation", () => {
  const r = recipientFrom("jane@example.com and bob@example.com");
  assert.equal(r.to, null);
  assert.match(r.error!, /one address/);
  assert.equal(recipientFrom("a@x.com; b@x.com; c@x.com").to, null);
});

test("recipientFrom: can be called repeatedly (the global regex keeps no state)", () => {
  for (let i = 0; i < 3; i++) assert.equal(recipientFrom("to jane@example.com").to, "jane@example.com");
});

// ---------------------------------------------------------------- redaction

test("redact: values of secret-looking env vars are replaced everywhere they appear", () => {
  withEnv({ TEST_API_KEY: "abcdef123456", MY_PASSWORD: "hunter2hunter2", SOME_TOKEN: "tok_999999" }, () => {
    assert.equal(redact("key abcdef123456 and again abcdef123456"), "key [redacted] and again [redacted]");
    assert.equal(redact("login failed for hunter2hunter2"), "login failed for [redacted]");
    assert.equal(redact("t=tok_999999"), "t=[redacted]");
  });
});

test("redact: short values (< 6 chars) and non-secret names are left alone", () => {
  withEnv({ SHORT_SECRET: "abc12", HOME_CITY_NAME: "Irvine-Spectrum" }, () => {
    assert.equal(redact("abc12"), "abc12");
    assert.equal(redact("Irvine-Spectrum"), "Irvine-Spectrum");
  });
});

test("redact: anything shaped like an API key is removed even if it's not in env", () => {
  assert.equal(redact("used sk-proj_ABCDEFGHIJKLmnop here"), "used [redacted] here");
  assert.equal(redact("pk-123456789012 and rk-abcdefghijklmnop"), "[redacted] and [redacted]");
  assert.equal(redact("sk-short"), "sk-short");
});

test("redact: non-string input is stringified, plain text is unchanged", () => {
  assert.equal(redact("nothing secret here"), "nothing secret here");
  assert.equal(redact(12345 as unknown as string), "12345");
});

// ---------------------------------------------------------------- approval words

test("APPROVE: the explicit approvals", () => {
  for (const yes of ["send", "Send", "SEND", "send it", "Send it!", "send now", "send the email", "approve", "approved",
    "approve and send", "confirm", "yes send", "yes, send it", "  send  ", "send..."]) {
    assert.match(yes, APPROVE, yes);
  }
});

test("APPROVE: anything else, including sentences that contain 'send', isn't approval", () => {
  for (const no of ["ok", "yes", "sure", "looks good", "go ahead", "send it to jane@example.com", "don't send",
    "can you send it later", "send?", "please send", "sending", "resend", "send it tomorrow", "confirm?", ""]) {
    assert.doesNotMatch(no, APPROVE, no);
  }
});

// ---------------------------------------------------------------- renderEmail

const row = {
  L_ListingID: "L1", L_DisplayId: "OC123", L_Address: "1 Main St", L_City: "Irvine", L_Zip: "92618", price: 1_000_000,
  beds: 3, baths: "2.50", sqft: 1500, type: "SingleFamilyResidence", status: "Active", lat: null, lng: null, YearBuilt: null,
  AssociationFee: null, DaysOnMarket: 12, PoolPrivateYN: null, ViewYN: null, FireplaceYN: null, PhotoCount: 3,
  LA1_UserFirstName: null, LA1_UserLastName: null, LO1_OrganizationName: null,
};
const base = { subject: "Homes for you", intro: "Here are some homes.", outro: "Let me know!", dataNote: "Data: MLS snapshot." };

test("renderEmail: plain text has greeting, intro, listings, outro, sign-off and data note in order", () => {
  withEnv({ EMAIL_FROM_NAME: undefined }, () => {
    const { text } = renderEmail({ ...base, listings: [{ row }] });
    assert.equal(text, [
      "Hi,", "", "Here are some homes.", "",
      "1. 1 Main St, Irvine 92618",
      "   $1,000,000 · 3 bd / 2.5 ba · 1,500 sqft · Single Family Residence",
      "   MLS# OC123 · 12 days on market", "",
      "Let me know!", "", "Best regards,", "Your real estate agent", "", "--", "Data: MLS snapshot.",
    ].join("\n"));
  });
});

test("renderEmail: sign-off uses EMAIL_FROM_NAME when set", () => {
  withEnv({ EMAIL_FROM_NAME: "Dana <Realty>" }, () => {
    const { text, html } = renderEmail(base);
    assert.match(text, /Best regards,\nDana <Realty>/);
    assert.match(html, /Best regards,<br>Dana &lt;Realty&gt;/);
  });
});

test("renderEmail: missing beds, baths and size read '?' / 'size n/a'", () => {
  const { text } = renderEmail({ ...base, listings: [{ row: { ...row, beds: null, baths: null, sqft: null, type: null, DaysOnMarket: null } }] });
  assert.match(text, /\$1,000,000 · \? bd \/ \? ba · size n\/a\n/);
  assert.match(text, /MLS# OC123\n/);
});

test("renderEmail: similarity score is rounded and comp lines lose their WhatsApp stars", () => {
  const comps = { compPrice: 950_000, listPrice: 1_000_000, compCount: 6, deltaPct: 5.3, sameType: true };
  const { text, html } = renderEmail({ ...base, listings: [{ row, score: 87.6, comps }] });
  assert.match(text, /Similarity: 88\/100/);
  assert.match(text, /Comps: ~\$950,000 .* 5\.3% above comps/);
  assert.doesNotMatch(text, /\*/);
  assert.doesNotMatch(html, /\*/);
});

test("renderEmail: listings are numbered 1..n in order", () => {
  const { text } = renderEmail({ ...base, listings: [1, 2, 3].map((i) => ({ row: { ...row, L_Address: `${i} Oak St` } })) });
  assert.match(text, /1\. 1 Oak St[\s\S]*2\. 2 Oak St[\s\S]*3\. 3 Oak St/);
});

test("renderEmail: a photo becomes an escaped <img>, no photo means no <img>", () => {
  const { html } = renderEmail({ ...base, listings: [{ row, photo: 'https://x.test/a.jpg?a=1&b="2"' }] });
  assert.match(html, /<img src="https:\/\/x\.test\/a\.jpg\?a=1&amp;b=&quot;2&quot;"/);
  assert.doesNotMatch(renderEmail({ ...base, listings: [{ row }] }).html, /<img/);
});

test("renderEmail: every piece of user or database text is HTML-escaped", () => {
  const evil = `<script>alert('x')</script> & "quotes"`;
  const { html } = renderEmail({
    subject: "s", intro: evil, outro: evil, dataNote: evil, takeaway: evil,
    listings: [{ row: { ...row, L_Address: evil, L_City: evil } }],
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt; &amp; &quot;quotes&quot;/);
});

test("renderEmail: subject is one line, trimmed and capped at 200 characters", () => {
  assert.equal(renderEmail({ ...base, subject: "  Hello\r\nBcc: evil@x.com  " }).subject, "Hello Bcc: evil@x.com");
  assert.equal(renderEmail({ ...base, subject: "x".repeat(500) }).subject.length, 200);
});

const stats = {
  area: "Irvine", type: "Condominium", months: 12, sales: 1500, dataThrough: "2026-05-20", medianPrice: 1_100_000,
  avgPrice: 1_200_000, medianPpsf: 750, medianDom: 18, avgDom: 25, saleToListPct: 99.6, overAskingPct: 35.2,
  activeListings: 400, monthsOfSupply: 3.2, market: "seller's" as const,
  trend: Array.from({ length: 8 }, (_, i) => ({
    month: `2025-${String(i + 1).padStart(2, "0")}`, sales: 100 + i, medianPrice: 1_000_000 + i * 10_000,
    medianPpsf: 700, medianDom: 20, partial: i === 7,
  })),
  trendChange: null,
};

test("renderEmail: market section lists the key numbers and only the last 6 months", () => {
  const { text } = renderEmail({ ...base, stats });
  assert.match(text, /Irvine Condominium market \(1,500 sales in the last 12 months, data through 2026-05-20\)/);
  assert.match(text, /- Median sale price: \$1,100,000/);
  assert.match(text, /- Median price per sqft: \$750/);
  assert.match(text, /- Typical days on market: 18/);
  assert.match(text, /- Homes sell at about 100% of asking; 35% sold over asking/);
  assert.match(text, /- Active listings: 400 \(~3\.2 months of supply, seller's market\)/);
  assert.doesNotMatch(text, /Jan 2025|Feb 2025/);
  assert.match(text, /- Mar 2025: \$1,020,000 · 102 sales/);
  assert.match(text, /- Aug 2025 \(partial\): \$1,070,000 · 107 sales/);
});

test("renderEmail: market section with unknown numbers doesn't print 'null'", () => {
  const { text } = renderEmail({ ...base, stats: { ...stats, type: null, medianDom: null, saleToListPct: null, overAskingPct: null,
    monthsOfSupply: null, market: null, medianPpsf: null, trend: [] } });
  assert.match(text, /^Irvine market \(/m);
  assert.match(text, /about \?% of asking\n/);
  assert.match(text, /- Active listings: 400\n/);
  assert.doesNotMatch(text, /null|NaN|Monthly median/);
});

test("renderEmail: weekly snapshot line, top sale and singular 'sale'", () => {
  const weekly = { weekEnding: "2026-05-20", sales: 1, medianPrice: 900_000, prevSales: 4, prevMedianPrice: 950_000,
    top: { address: "9 Top Ln", price: 2_500_000 } };
  const { text } = renderEmail({ ...base, stats, weekly });
  assert.match(text, /This week \(7 days ending 2026-05-20\): 1 sale, median \$900,000 \(week before: 4, median \$950,000\)/);
  assert.match(text, /Top sale this week: 9 Top Ln, \$2,500,000/);
  const quiet = renderEmail({ ...base, stats, weekly: { ...weekly, sales: 0, medianPrice: null, prevMedianPrice: null, top: null } }).text;
  assert.match(quiet, /: 0 sales \(week before: 4\)/);
  assert.doesNotMatch(quiet, /Top sale/);
});

test("renderEmail: the takeaway is included without stars", () => {
  const { text, html } = renderEmail({ ...base, takeaway: "Prices are *rising*." });
  assert.match(text, /\nPrices are rising\.\n/);
  assert.match(html, /<p><b>Prices are rising\.<\/b><\/p>/);
});

test("renderEmail: no listings, stats or takeaway -> just intro and outro", () => {
  const { text } = renderEmail(base);
  assert.doesNotMatch(text, /MLS#|market \(|Similarity/);
  assert.match(text, /Here are some homes\.\n\nLet me know!/);
});

// ---------------------------------------------------------------- drafts & preview

const content = { subject: "Subject\nline", text: "Body", html: "<p>Body</p>" };

test("draftEmail: random 8-hex id, one-line subject, default empty listingIds, timestamp", () => {
  const before = Date.now();
  const { draft } = draftEmail("jane@example.com", content, "market-report");
  assert.match(draft.id, /^[0-9a-f]{8}$/);
  assert.equal(draft.subject, "Subject line");
  assert.deepEqual(draft.listingIds, []);
  assert.equal(draft.kind, "market-report");
  assert.ok(draft.createdAt >= before);
  assert.equal(draft.approvedAt, undefined);
  assert.notEqual(draftEmail(null, content, "listings").draft.id, draft.id);
});

test("draftEmail: null or invalid recipients are left unset; listingIds are kept", () => {
  assert.equal(draftEmail(null, content, "listings").draft.to, null);
  assert.equal(draftEmail("two@x.com, three@x.com", content, "listings").draft.to, null);
  assert.deepEqual(draftEmail(null, content, "listings", ["A", "B"]).draft.listingIds, ["A", "B"]);
});

test("previewDraft: addressed draft shows To, Subject, body and the send/cancel footer", () => {
  const { draft } = draftEmail("jane@example.com", { ...content, text: "Line 1\nLine 2" }, "listings");
  const p = previewDraft(draft);
  assert.match(p, /^📧 \*Draft email\* \(not sent, waiting for your approval\)\nTo: jane@example\.com\nSubject: Subject line\n\nLine 1\nLine 2\n/);
  assert.match(p, /Reply \*send\* to send it to jane@example\.com, or \*cancel\* to discard it/);
  assert.match(p, new RegExp(`_Drafts expire after ${DRAFT_TTL_MS / 60000} minutes\\._$`));
});

test("previewDraft: unaddressed draft asks for an address; a note goes on top", () => {
  const { draft } = draftEmail(null, content, "listings");
  const p = previewDraft(draft, "Heads up: 3 listings.");
  assert.match(p, /^Heads up: 3 listings\.\n📧/);
  assert.match(p, /To: _not set yet_/);
  assert.match(p, /Reply with your client's email address/);
  assert.doesNotMatch(p, /send it to/);
});

test("drafts expire after 30 minutes; at most 10 listings per email", () => {
  assert.equal(DRAFT_TTL_MS, 30 * 60 * 1000);
  assert.equal(MAX_EMAIL_LISTINGS, 10);
});

test("saveDraft / getEmailState: saved per user, other state is kept", () => {
  const { draft } = draftEmail(null, content, "listings");
  updateEmailState("u1", (s) => { (s as Record<string, unknown>).other = 1; });
  saveDraft("u1", draft);
  const s = getEmailState("u1") as Record<string, unknown>;
  assert.equal((s.draft as { id: string }).id, draft.id);
  assert.equal(s.other, 1);
  assert.deepEqual(getEmailState("someone-else"), {});
});

test("isDryRun only for EMAIL_DRY_RUN=1", () => {
  withEnv({ EMAIL_DRY_RUN: "1" }, () => assert.equal(isDryRun(), true));
  withEnv({ EMAIL_DRY_RUN: "true" }, () => assert.equal(isDryRun(), false));
  withEnv({ EMAIL_DRY_RUN: undefined }, () => assert.equal(isDryRun(), false));
});
