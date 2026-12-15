// More offline checks of the WhatsApp layer (src/whatsapp.ts): Markdown edge
// cases, the length cap, sender ids, and onWhatsAppMessage with a fake
// orchestrator (no database, no LLM). tests/whatsapp.test.ts has the end-to-end ones.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-wah-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json");
process.env.IDX_EMAIL_FILE = path.join(tmpDir, "email.json");
process.env.IDX_EMAIL_LOG = path.join(tmpDir, "email-log.jsonl");

const { formatForWhatsApp, userIdFor, onWhatsAppMessage, ERROR_REPLY } = await import("../src/whatsapp.ts");
const { closePool } = await import("../src/db.ts");

after(async () => {
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- formatForWhatsApp

test("bold and italic: several on one line, and stray ** removed", () => {
  assert.equal(formatForWhatsApp("**a** and **b** and __c__"), "*a* and *b* and _c_");
  assert.equal(formatForWhatsApp("price ** 2"), "price  2");
});

test("headings of every level, with trailing #s, become bold lines", () => {
  assert.equal(formatForWhatsApp("# One\n### Three ###\n###### Six"), "*One*\n*Three*\n*Six*");
  assert.equal(formatForWhatsApp("#hashtag stays"), "#hashtag stays");
});

test("bullets: '*' and '+' become '•', indentation is kept, '-' is left alone", () => {
  assert.equal(formatForWhatsApp("+ one\n  * nested\n- dash"), "• one\n  • nested\n- dash");
});

test("an inline *bold* in the middle of a line is not turned into a bullet", () => {
  assert.equal(formatForWhatsApp("Prices are *rising* now"), "Prices are *rising* now");
});

test("links: only http(s) links are unwrapped", () => {
  assert.equal(formatForWhatsApp("[a](http://x.test) [b](https://y.test/p?q=1)"), "a (http://x.test) b (https://y.test/p?q=1)");
  assert.equal(formatForWhatsApp("[mail](mailto:a@b.com)"), "[mail](mailto:a@b.com)");
});

test("tables with alignment colons become '·'-separated lines", () => {
  const table = "| City | Median | DOM |\n|:---|:---:|---:|\n| Irvine | $1.5M | 21 |\n| Tustin | $1.1M | 18 |";
  assert.equal(formatForWhatsApp(table), "City · Median · DOM\nIrvine · $1.5M · 21\nTustin · $1.1M · 18");
});

test("Windows line endings are normalized and blank runs collapsed", () => {
  assert.equal(formatForWhatsApp("a\r\n\r\n\r\n\r\nb\r\nc"), "a\n\nb\nc");
});

test("leading and trailing whitespace is trimmed; empty input stays empty", () => {
  assert.equal(formatForWhatsApp("\n\n  hello  \n\n"), "hello");
  assert.equal(formatForWhatsApp(""), "");
});

test("emoji and WhatsApp ~strike~ and ```code``` pass through", () => {
  const s = "🏠 ~old~ ```code``` _it_";
  assert.equal(formatForWhatsApp(s), s);
});

test("length cap: exactly 4000 chars isn't cut", () => {
  const s = "x".repeat(4000);
  assert.equal(formatForWhatsApp(s), s);
});

test("length cap: with no paragraph break, the text is cut hard at 4000 with a note", () => {
  const out = formatForWhatsApp("y".repeat(5000));
  assert.ok(out.startsWith("y".repeat(4000) + "\n\n_(Reply cut short."));
  assert.equal(out.split("\n\n")[0].length, 4000);
});

test("length cap: a paragraph break in the first half is ignored (cut stays near 4000)", () => {
  const out = formatForWhatsApp("a".repeat(100) + "\n\n" + "b".repeat(5000));
  assert.ok(out.length > 4000, "didn't throw away almost the whole reply");
  assert.match(out, /Reply cut short/);
});

// ---------------------------------------------------------------- userIdFor

test("userIdFor: 'wa:' + 16 hex chars", () => {
  assert.match(userIdFor("+19495550100"), /^wa:[0-9a-f]{16}$/);
});

test("userIdFor: the same number written differently is the same user", () => {
  const id = userIdFor("+19495550100");
  assert.equal(userIdFor("+1 (949) 555-0100"), id);
  assert.equal(userIdFor("+1.949.555.0100"), id);
  assert.equal(userIdFor("whatsapp:+19495550100"), id);
});

test("userIdFor: different numbers are different users; the number isn't in the id", () => {
  assert.notEqual(userIdFor("+19495550100"), userIdFor("+19495550101"));
  assert.doesNotMatch(userIdFor("+19495550100"), /9495550100/);
});

// ---------------------------------------------------------------- onWhatsAppMessage (fake orchestrator)

test("empty or whitespace messages get usage help and never reach the orchestrator", async () => {
  let called = false;
  const run = async () => { called = true; return { text: "x" }; };
  for (const msg of ["", "   ", "\n\t"]) assert.match(await onWhatsAppMessage(msg, "u", run), /3 bed homes in Irvine/);
  assert.equal(called, false);
});

test("the message is trimmed and the user id passed through", async () => {
  const seen: [string, string][] = [];
  await onWhatsAppMessage("  hello there \n", "wa:abc", async (t, u) => { seen.push([t, u]); return { text: "ok" }; });
  assert.deepEqual(seen, [["hello there", "wa:abc"]]);
});

test("the orchestrator's reply is WhatsApp-formatted", async () => {
  const out = await onWhatsAppMessage("q", "u", async () => ({ text: "## Title\n**bold**" }));
  assert.equal(out, "*Title*\n*bold*");
});

test("an empty reply from the orchestrator becomes the error reply", async () => {
  assert.equal(await onWhatsAppMessage("q", "u", async () => ({ text: "" })), ERROR_REPLY);
  assert.equal(await onWhatsAppMessage("q", "u", async () => ({ text: "  \n " })), ERROR_REPLY);
});

test("a thrown error becomes the error reply, and the logged message is redacted", async () => {
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.join(" ")); };
  try {
    const out = await onWhatsAppMessage("q", "u", async () => { throw new Error("bad key sk-abcdefghijklmnopqrstu"); });
    assert.equal(out, ERROR_REPLY);
  } finally {
    console.error = realError;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Orchestration error: bad key \[redacted\]/);
  assert.doesNotMatch(logged[0], /sk-abc/);
});

test("a rejected promise that isn't an Error still gets the error reply", async () => {
  const realError = console.error;
  console.error = () => {};
  try {
    assert.equal(await onWhatsAppMessage("q", "u", () => Promise.reject("plain string")), ERROR_REPLY);
  } finally {
    console.error = realError;
  }
});
