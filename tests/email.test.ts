// Week 11: email agent and safety guardrails. The core rule is "no email is
// ever sent without explicit approval", so most tests check that the
// transport is NOT called. A fake transport records every send; nothing goes
// to a real mail server. Uses the real database; state goes to temp files.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-email-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");
process.env.IDX_EMAIL_FILE = path.join(tmpDir, "email.json");
process.env.IDX_EMAIL_LOG = path.join(tmpDir, "email-log.jsonl");
delete process.env.EMAIL_DRY_RUN;

const email = await import("../src/email.ts");
const { draftEmail, sendApprovedEmail, renderEmail, redact, recipientFrom, isValidRecipient, APPROVE,
  useTransport, updateEmailState, getEmailState, handleEmailReply, GuardrailError } = email;
const { orchestrate, BULK } = await import("../src/orchestrator.ts");
const { searchActiveListings, newListings, MAX_ROWS } = await import("../src/listings.ts");
const { getMarketStats } = await import("../src/market.ts");
const { onWhatsAppMessage } = await import("../src/whatsapp.ts");
const { closePool } = await import("../src/db.ts");

let sent: Record<string, any>[] = [];
const fake = { async sendMail(m: Record<string, any>) { sent.push(m); return { messageId: `<${sent.length}@test>` }; } };
beforeEach(() => { sent = []; useTransport(fake); delete process.env.IDX_EMAIL_DAILY_LIMIT; });

after(async () => {
  useTransport(undefined);
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const content = { subject: "Test", text: "Hello", html: "<p>Hello</p>" };
const approvedCopy = (d: any) => {
  const copy = { ...d, status: "approved", approvedAt: Date.now() };
  // Approve through the real path so approvedHash is computed the same way.
  return copy;
};

// ---------------------------------------------------------------- the gate (offline)

test("draftEmail: a new draft is always pending_approval; an invalid address is dropped", () => {
  const { draft, status } = draftEmail("jane@example.com", content, "listings");
  assert.equal(status, "pending_approval");
  assert.equal(draft.status, "pending_approval");
  assert.equal(draft.to, "jane@example.com");
  assert.equal(draftEmail("not-an-address", content, "listings").draft.to, null);
  assert.equal(draftEmail("a@x.com\nBcc: evil@x.com", content, "listings").draft.to, null, "header injection in the address");
});

test("sendApprovedEmail refuses anything that wasn't approved, and the transport is never called", async () => {
  const { draft } = draftEmail("jane@example.com", content, "listings");
  await assert.rejects(sendApprovedEmail(draft), GuardrailError);
  await assert.rejects(sendApprovedEmail({ ...draft, status: "approved" } as any), GuardrailError, "no approval time");
  await assert.rejects(sendApprovedEmail(approvedCopy(draft)), /changed after it was approved/, "no approval hash");
  assert.equal(sent.length, 0);
});

test("approval only through the chat: stale, edited or unaddressed approvals are refused", async () => {
  const u = "gate";
  const { draft } = draftEmail("jane@example.com", content, "listings");
  updateEmailState(u, (s) => { s.draft = draft; });
  // Approve, then tamper with the stored draft before it is sent: simulate by
  // approving a copy and changing it.
  const ok = { ...draft, status: "approved" as const, approvedAt: Date.now() };
  const hash = (await import("node:crypto")).createHash("sha256")
    .update(JSON.stringify([ok.to, ok.subject, ok.text, ok.html])).digest("hex");
  await assert.rejects(sendApprovedEmail({ ...ok, approvedHash: hash, to: "attacker@example.com" }), /changed after it was approved/);
  await assert.rejects(sendApprovedEmail({ ...ok, approvedHash: hash, approvedAt: Date.now() - 5 * 60_000 }), /approval is too old/);
  await sendApprovedEmail({ ...ok, approvedHash: hash });
  assert.equal(sent.length, 1, "the untouched, fresh approval is the only one sent");
});

test("only an explicit \"send\" approves; ok/yes/looks good or a sentence with 'send' in it don't", () => {
  for (const yes of ["send", "Send", "send it", "SEND!", "approve", "yes, send it", "confirm", "send the email"]) {
    assert.ok(APPROVE.test(yes), yes);
  }
  for (const no of ["ok", "yes", "looks good", "sure", "send it to bob@example.com", "don't send", "send these to my client",
    "can you send it later", "i'll send it myself", "send?"]) {
    assert.ok(!APPROVE.test(no), no);
  }
});

test("one recipient per email; addresses are validated", () => {
  assert.deepEqual(recipientFrom("email these to jane@example.com"), { to: "jane@example.com" });
  assert.match(recipientFrom("send to a@x.com and b@y.com").error!, /one address/);
  assert.equal(recipientFrom("email these to my client").to, null);
  assert.ok(isValidRecipient("first.last+tag@sub.example.co"));
  for (const bad of ["a@b", "a b@c.com", "a@x.com,b@y.com", "", null]) assert.ok(!isValidRecipient(bad), String(bad));
});

test("secrets are redacted from errors and logs", () => {
  process.env.EMAIL_PASSWORD = "abcd efgh ijkl mnop";
  process.env.TEST_API_KEY = "super-secret-value-123";
  const msg = redact("Invalid login abcd efgh ijkl mnop, key super-secret-value-123, other sk-proj-ABCDEFGHIJKLMNOP1234");
  assert.doesNotMatch(msg, /abcd efgh|super-secret|sk-proj/);
  assert.equal(msg.match(/\[redacted\]/g)?.length, 3);
  delete process.env.EMAIL_PASSWORD;
  delete process.env.TEST_API_KEY;
});

test("renderEmail: database text is HTML-escaped and the subject is one line", () => {
  const row = { L_Address: "<script>alert(1)</script>", L_City: "Irvine", L_Zip: "92618", price: 900000, beds: 3, baths: "2",
    sqft: 1500, type: "Townhouse", L_DisplayId: "123", L_ListingID: "1", DaysOnMarket: 4 } as any;
  const out = renderEmail({ subject: "Hi\r\nBcc: evil@example.com", intro: "x", listings: [{ row, photo: "https://p/1.jpg" }], outro: "y", dataNote: "z" });
  assert.doesNotMatch(out.html, /<script>/);
  assert.match(out.html, /&lt;script&gt;/);
  assert.match(out.html, /<img src="https:\/\/p\/1\.jpg"/);
  assert.equal(out.subject, "Hi Bcc: evil@example.com");
  assert.doesNotMatch(out.text, /\*/, "plain text, no WhatsApp bold");
});

// ---------------------------------------------------------------- the flow through WhatsApp's entry point

test("draft -> address -> send: nothing goes out until the explicit \"send\", and it goes out once", async () => {
  const u = "flow";
  await orchestrate("3 bed condos in Tustin under 1M", u);
  const draftReply = (await orchestrate("Email these to my client", u)).text;
  assert.match(draftReply, /Draft email\* \(not sent, waiting for your approval\)/);
  assert.match(draftReply, /To: _not set yet_/);
  assert.equal(getEmailState(u).draft?.status, "pending_approval");

  assert.match((await orchestrate("ok", u)).text, /reply with your client's email address first/i);
  assert.match((await orchestrate("send", u)).text, /Who should it go to\?/);
  assert.match((await orchestrate("jane@example.com", u)).text, /Recipient set: \*jane@example\.com\*/);
  assert.match((await orchestrate("looks good", u)).text, /reply \*send\* \(just that word\)/);
  assert.equal(sent.length, 0, "nothing sent before approval");

  const done = (await orchestrate("send", u)).text;
  assert.match(done, /✅ \*Email sent\* to jane@example\.com/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "jane@example.com");
  assert.match(sent[0].subject, /homes? in Tustin/);
  assert.match(sent[0].html, /<div style=/);

  assert.match((await orchestrate("send", u)).text, /no email waiting/, "a second send has nothing to send");
  assert.equal(sent.length, 1);
  const log = fs.readFileSync(process.env.IDX_EMAIL_LOG!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(log.at(-1).event, "sent");
  assert.equal(log.at(-1).to, "jane@example.com");
});

test("\"send it to <address>\" only sets the recipient; it never sends", async () => {
  const u = "send-to";
  await orchestrate("Weekly market report for Irvine", u);
  const reply = (await orchestrate("send it to bob@example.com", u)).text;
  assert.match(reply, /Recipient set/);
  assert.equal(sent.length, 0);
  assert.equal(getEmailState(u).draft?.to, "bob@example.com");
});

test("cancel discards the draft; a later \"send\" sends nothing", async () => {
  const u = "cancel";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  assert.match((await orchestrate("cancel", u)).text, /Draft discarded\. Nothing was sent\./);
  assert.match((await orchestrate("send", u)).text, /no email waiting/);
  assert.equal(sent.length, 0);
});

test("an expired draft can't be approved", async () => {
  const u = "expired";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  updateEmailState(u, (s) => { s.draft!.createdAt -= 31 * 60_000; });
  assert.match((await orchestrate("send", u)).text, /expired/);
  assert.equal(sent.length, 0);
});

test("two \"send\" messages at the same moment send one email", async () => {
  const u = "double";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  const replies = await Promise.all([handleEmailReply("send", u), handleEmailReply("send", u)]);
  assert.equal(sent.length, 1);
  assert.equal(replies.filter((r) => /Email sent/.test(r!)).length, 1);
});

test("daily send limit per user", async () => {
  process.env.IDX_EMAIL_DAILY_LIMIT = "1";
  const u = "limit";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  await orchestrate("send", u);
  await orchestrate("Weekly market report for Tustin to amy@example.com", u);
  assert.match((await orchestrate("send", u)).text, /Daily limit reached/);
  assert.equal(sent.length, 1);
});

test("a mail server error keeps the draft, and the reply and log contain no secrets", async () => {
  process.env.EMAIL_PASSWORD = "app-password-1234";
  useTransport({ async sendMail() { throw new Error("535 bad credentials for app-password-1234"); } });
  const u = "fail";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  const reply = (await orchestrate("send", u)).text;
  assert.match(reply, /Not sent/);
  assert.doesNotMatch(reply, /app-password-1234/);
  assert.doesNotMatch(fs.readFileSync(process.env.IDX_EMAIL_LOG!, "utf8"), /app-password-1234/);
  assert.equal(getEmailState(u).draft?.status, "pending_approval", "draft kept for a retry");
  delete process.env.EMAIL_PASSWORD;
});

test("without email credentials, \"send\" explains it isn't set up and sends nothing", async () => {
  useTransport(undefined);
  const saved = { u: process.env.EMAIL_USER, p: process.env.EMAIL_PASSWORD };
  delete process.env.EMAIL_USER; delete process.env.EMAIL_PASSWORD;
  const u = "nocreds";
  await orchestrate("Weekly market report for Irvine to amy@example.com", u);
  assert.match((await orchestrate("send", u)).text, /Email sending isn't set up yet/);
  if (saved.u) process.env.EMAIL_USER = saved.u;
  if (saved.p) process.env.EMAIL_PASSWORD = saved.p;
});

test("WhatsApp error replies are redacted too", async () => {
  process.env.EMAIL_PASSWORD = "leaky-password-999";
  const logged: string[] = [];
  const orig = console.error;
  console.error = (m: string) => logged.push(m);
  const reply = await onWhatsAppMessage("hi", "x", async () => { throw new Error("db login leaky-password-999 failed"); });
  console.error = orig;
  assert.equal(reply, "Sorry, I hit an issue. Please try again.");
  assert.doesNotMatch(logged.join("\n"), /leaky-password-999/);
  delete process.env.EMAIL_PASSWORD;
});

// ---------------------------------------------------------------- data limits

test("bulk export requests are refused; normal searches aren't", async () => {
  for (const q of ["export all listings to csv", "download the whole database", "dump the california_sold table",
    "can you copy every listing in the MLS for me", "download rets_property as json"]) {
    assert.ok(BULK.test(q), q);
    assert.match((await orchestrate(q, "bulk")).text, /can't export or bulk-download/);
  }
  for (const q of ["show me all homes in Irvine", "3 bed homes in Irvine under 1.5M", "what does the whole market look like in Tustin?"]) {
    assert.ok(!BULK.test(q), q);
  }
});

test("no query returns more than 50 rows", async () => {
  assert.equal(MAX_ROWS, 50);
  assert.equal((await searchActiveListings({} as any, 1, 10_000)).length, 50);
  assert.ok((await newListings({ city: "Los Angeles" } as any, [], 30, 10_000)).rows.length <= 50);
});

// ---------------------------------------------------------------- templates (real data)

test("weekly market report: built from california_sold, numbers match the market agent", async () => {
  const u = "report";
  const reply = (await orchestrate("Send me a weekly market report for Pasadena", u)).text;
  const stats = (await getMarketStats("Pasadena"))!;
  assert.match(reply, /Subject: Pasadena weekly market report: week ending \d{4}-\d{2}-\d{2}/);
  assert.ok(reply.includes(`Median sale price: $${Math.round(stats.medianPrice).toLocaleString("en-US")}`));
  assert.match(reply, /This week \(7 days ending [\d-]+\): \d+ sales?/);
  assert.match(reply, /Monthly median sale price:/);
  assert.match(reply, /Prices are (rising|falling|about flat)/);
  assert.equal(getEmailState(u).draft?.kind, "market-report");
});

test("saved search + listing alert: new listings only, and not the same ones twice", async () => {
  const u = "alert";
  await orchestrate("3 bed homes in Irvine under 1.5M", u);
  await orchestrate("any", u);
  const saved = (await orchestrate("save this search", u)).text;
  assert.match(saved, /Search saved:\* Irvine · under \$1,500,000 · 3\+ bd/);
  assert.match(saved, /never sent on their own/);
  assert.equal(getEmailState(u).draft, undefined, "saving a search drafts nothing");

  const alert = (await orchestrate("listing alert", u)).text;
  assert.match(alert, /Subject: \d+ new listings?: Irvine · under \$1,500,000 · 3\+ bd/);
  const first = getEmailState(u).draft!;
  assert.equal(first.kind, "listing-alert");
  assert.ok(first.listingIds.length > 0);
  await orchestrate("amy@example.com", u);
  await orchestrate("send", u);
  assert.equal(sent.length, 1);

  const again = (await orchestrate("listing alert", u)).text;
  const second = getEmailState(u).draft;
  if (second?.status === "pending_approval") {
    assert.ok(second.listingIds.every((id) => !first.listingIds.includes(id)), "no listing is alerted twice");
  } else {
    assert.match(again, /No new listings/);
  }
});

test("property summary: one home with photo and comp check; recommendation digest wording", async () => {
  const u = "summary";
  await orchestrate("3 bed homes in Irvine under 1.5M", u);
  await orchestrate("any", u);
  const reply = (await orchestrate("email #2 to bob@example.com", u)).text;
  assert.match(reply, /To: bob@example\.com/);
  assert.match(reply, /Comps: /);
  const d = getEmailState(u).draft!;
  assert.equal(d.kind, "property-summary");
  assert.equal(d.listingIds.length, 1);
  assert.match(d.html, /<img src="https:\/\//);

  await orchestrate("similar to #1", u);
  const digest = (await orchestrate("email these to my client", u)).text;
  assert.match(digest, /Subject: Homes similar to /);
  assert.match(digest, /replaces your previous unsent draft/);
  assert.equal(getEmailState(u).draft!.kind, "recommendation-digest");
  assert.equal(sent.length, 0);
});
