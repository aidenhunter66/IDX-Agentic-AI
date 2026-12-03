// Week 10 WhatsApp layer: message formatting, per-sender sessions, error
// handling, and the OpenClaw plugin driven with fake gateway objects (it runs
// the real handler in a child process against the real database).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-wa-"));
process.env.IDX_SESSIONS_FILE = path.join(tmpDir, "sessions.json"); // the plugin's child processes inherit this
process.env.IDX_EMAIL_FILE = path.join(tmpDir, "email.json");
process.env.IDX_EMAIL_LOG = path.join(tmpDir, "email-log.jsonl");

const { formatForWhatsApp, userIdFor, onWhatsAppMessage, ERROR_REPLY } = await import("../src/whatsapp.ts");
const { getSession } = await import("../src/session.ts");
const { closePool } = await import("../src/db.ts");
const plugin = (await import("../whatsapp-plugin/index.ts")).default;

after(async () => {
  await closePool();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- formatting

test("formatForWhatsApp: Markdown becomes WhatsApp formatting", () => {
  assert.equal(formatForWhatsApp("A **cap rate** is __NOI__ / value"), "A *cap rate* is _NOI_ / value");
  assert.equal(formatForWhatsApp("## Irvine market\ntext"), "*Irvine market*\ntext");
  assert.equal(formatForWhatsApp("see [Trestle](https://example.com/x)"), "see Trestle (https://example.com/x)");
  assert.equal(formatForWhatsApp("* one\n* two"), "• one\n• two");
  assert.equal(formatForWhatsApp("| City | Median |\n|---|---|\n| Irvine | $1.5M |"), "City · Median\nIrvine · $1.5M");
  assert.equal(formatForWhatsApp("a\n\n\n\nb"), "a\n\nb");
});

test("formatForWhatsApp: agent output that is already WhatsApp-style is unchanged", () => {
  const card = "🏠 *1. 1 Main St, Irvine 92618*\n💰 $900,000 | 🛏 3bd/2ba | 📐 1,500 sqft\n_* partial month_";
  assert.equal(formatForWhatsApp(card), card);
});

test("formatForWhatsApp: very long replies are cut at a paragraph with a note", () => {
  const long = Array.from({ length: 200 }, (_, i) => `paragraph ${i} `.repeat(4)).join("\n\n");
  const out = formatForWhatsApp(long);
  assert.ok(out.length < 4200);
  assert.match(out, /Reply cut short/);
  assert.match(out, /paragraph \d+\n\n_\(Reply/);
});

test("userIdFor: one stable session per sender, phone number not stored", () => {
  const a = userIdFor("+1 (805) 555-0100"), b = userIdFor("+18055550100"), c = userIdFor("+18055550199");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^wa:[0-9a-f]{16}$/);
  assert.ok(!a.includes("8055550100"));
});

// ---------------------------------------------------------------- handler

test("onWhatsAppMessage: handbook query end to end, WhatsApp-formatted", async () => {
  const reply = await onWhatsAppMessage("Find me affordable homes in Pasadena and tell me whether prices are rising.", "wa:handler");
  assert.match(reply, /^🏠 \*Listings\*/);
  assert.match(reply, /💰 \$[\d,]+ \| 🛏 \d+bd\/[\d.]+ba \| 📐 [\d,?]+ sqft/);
  assert.match(reply, /📅 \d+ days? on market/);
  assert.match(reply, /📊 \*Market\*/);
  assert.doesNotMatch(reply, /\*\*/);
});

test("onWhatsAppMessage: errors become a friendly reply, never a crash", async () => {
  const failing = async () => { throw new Error("db down"); };
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await onWhatsAppMessage("homes in Irvine", "wa:err", failing), ERROR_REPLY);
  } finally {
    console.error = original;
  }
  assert.match(await onWhatsAppMessage("   ", "wa:err"), /Send me a message like/);
});

// ---------------------------------------------------------------- plugin

test("plugin: loads the way OpenClaw loads it (CommonJS: no import.meta, no ESM-only repo code)", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "whatsapp-plugin", "index.ts"), "utf8")
    .replace(/^\s*\/\/.*$/gm, ""); // ignore comments
  assert.doesNotMatch(src, /import\.meta/);
  assert.doesNotMatch(src, /from "\.\.\/src\//);
  for (const m of src.matchAll(/from "([^"]+)"/g)) assert.match(m[1], /^node:/, `only Node built-ins: ${m[1]}`);
});

function loadPlugin() {
  let handler: any;
  plugin.register({ on: (name: string, fn: any) => { if (name === "reply_dispatch") handler = fn; }, logger: { warn: () => {} },
    rootDir: path.join(import.meta.dirname, "..", "whatsapp-plugin") });
  assert.ok(handler, "plugin registers reply_dispatch");
  return handler;
}

function fakeTurn(body: string, over: Record<string, unknown> = {}) {
  const calls = { typing: 0, sent: [] as string[], processed: "", idle: "" };
  const event = { ctx: { OriginatingChannel: "whatsapp", ChatType: "direct", SenderE164: "+18055550100", CommandBody: body, ...over } };
  const ctx = {
    onReplyStart: async () => { calls.typing++; },
    dispatcher: {
      sendFinalReply: (p: { text: string }) => { calls.sent.push(p.text); return true; },
      getQueuedCounts: () => ({ tool: 0, block: 0, final: calls.sent.length }),
    },
    recordProcessed: (outcome: string) => { calls.processed = outcome; },
    markIdle: (reason: string) => { calls.idle = reason; },
  };
  return { event, ctx, calls };
}

test("plugin: a WhatsApp DM shows typing, runs the orchestrator, sends its reply verbatim", async () => {
  const handler = loadPlugin();
  const { event, ctx, calls } = fakeTurn("Is Irvine or Tustin cheaper?");
  const result = await handler(event, ctx);
  assert.deepEqual(result, { handled: true, queuedFinal: true, counts: { tool: 0, block: 0, final: 1 } });
  assert.equal(calls.typing, 1);
  assert.equal(calls.sent.length, 1);
  assert.match(calls.sent[0], /^\*Irvine\*: \$[\d,]+ median[\s\S]*\n\*Tustin\*: /);
  assert.deepEqual([calls.processed, calls.idle], ["completed", "message_completed"]);
});

test("plugin: each sender has their own conversation", async () => {
  const handler = loadPlugin();
  const a = fakeTurn("Find homes in Irvine", { SenderE164: "+15550000001" });
  const b = fakeTurn("Find homes in Tustin", { SenderE164: "+15550000002" });
  await Promise.all([handler(a.event, a.ctx), handler(b.event, b.ctx)]);
  assert.equal(getSession(userIdFor("+15550000001")).city, "Irvine");
  assert.equal(getSession(userIdFor("+15550000002")).city, "Tustin");
});

test("plugin: quick messages from one sender are answered in order", async () => {
  const handler = loadPlugin();
  const sender = { SenderE164: "+15550000003" };
  const t1 = fakeTurn("3 bed condos in Tustin under 1M", sender);
  const t2 = fakeTurn("more", sender);
  await Promise.all([handler(t1.event, t1.ctx), handler(t2.event, t2.ctx)]); // sent together
  assert.match(t1.calls.sent[0], /showing 1–5/);
  assert.match(t2.calls.sent[0], /showing 6–10/);
});

test("plugin: slash commands, groups, other channels and system polls go to OpenClaw", async () => {
  const handler = loadPlugin();
  for (const [body, over] of [
    ["/new", {}],
    ["/status", {}],
    ["homes in Irvine", { ChatType: "group" }],
    ["homes in Irvine", { OriginatingChannel: "telegram" }],
    ["[OpenClaw heartbeat poll]", {}],
    ["   ", {}],
  ] as [string, Record<string, unknown>][]) {
    const { event, ctx, calls } = fakeTurn(body, over);
    assert.equal(await handler(event, ctx), undefined, `${body} ${JSON.stringify(over)}`);
    assert.equal(calls.typing + calls.sent.length, 0);
  }
});
