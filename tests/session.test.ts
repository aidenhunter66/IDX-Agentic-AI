// Per-user sessions (src/session.ts): defaults, merging updates, isolation
// between users, clearing, and the 6-hour idle expiry. Offline; the sessions
// file goes to a temp dir.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-session-"));
const FILE = path.join(tmpDir, "sessions.json");
process.env.IDX_SESSIONS_FILE = FILE;
const { getSession, updateSession, clearSession } = await import("../src/session.ts");

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const HOUR = 60 * 60 * 1000;
const writeRaw = (data: unknown) => fs.writeFileSync(FILE, JSON.stringify(data));
const readRaw = () => JSON.parse(fs.readFileSync(FILE, "utf8"));

test("a new user gets a fresh session: step 0, nothing asked, page 1", () => {
  const before = Date.now();
  const s = getSession("new-user");
  assert.equal(s.conversationStep, 0);
  assert.deepEqual(s.asked, []);
  assert.equal(s.page, 1);
  assert.equal(s.city, undefined);
  assert.ok(s.updatedAt >= before && s.updatedAt <= Date.now());
});

test("getSession doesn't write anything for an unknown user", () => {
  getSession("reader-only");
  const data = fs.existsSync(FILE) ? readRaw() : {};
  assert.equal(data["reader-only"], undefined);
});

test("updateSession saves fields and getSession returns them", () => {
  updateSession("u1", { city: "Irvine", maxPrice: 1_200_000 });
  const s = getSession("u1");
  assert.equal(s.city, "Irvine");
  assert.equal(s.maxPrice, 1_200_000);
  assert.equal(s.page, 1);
});

test("updateSession merges into the existing session instead of replacing it", () => {
  updateSession("u2", { city: "Tustin", beds: 3 });
  updateSession("u2", { maxPrice: 900_000 });
  const s = getSession("u2");
  assert.equal(s.city, "Tustin");
  assert.equal(s.beds, 3);
  assert.equal(s.maxPrice, 900_000);
});

test("updateSession returns the saved session", () => {
  const s = updateSession("u3", { type: "Condominium", page: 2 });
  assert.equal(s.type, "Condominium");
  assert.equal(s.page, 2);
  assert.deepEqual(s, getSession("u3"));
});

test("updateSession refreshes updatedAt even if the caller passes an old one", () => {
  const s = updateSession("u4", { city: "Irvine", updatedAt: 1 });
  assert.ok(Date.now() - s.updatedAt < 5000);
});

test("explicit undefined clears a field (used when a filter is removed)", () => {
  updateSession("u5", { city: "Irvine", pool: "True" });
  updateSession("u5", { pool: undefined });
  assert.equal(getSession("u5").pool, undefined);
  assert.equal(getSession("u5").city, "Irvine");
});

test("lists like asked and lastShown are saved and read back", () => {
  updateSession("u6", { asked: ["city", "maxPrice"], lastShown: [{ n: 1, listingId: "A" }, { n: 2, listingId: "B" }], lastShownBy: "search" });
  const s = getSession("u6");
  assert.deepEqual(s.asked, ["city", "maxPrice"]);
  assert.deepEqual(s.lastShown, [{ n: 1, listingId: "A" }, { n: 2, listingId: "B" }]);
  assert.equal(s.lastShownBy, "search");
});

test("users don't see each other's sessions", () => {
  updateSession("alice", { city: "Irvine" });
  updateSession("bob", { city: "Pasadena" });
  assert.equal(getSession("alice").city, "Irvine");
  assert.equal(getSession("bob").city, "Pasadena");
});

test("clearSession removes only that user", () => {
  updateSession("c1", { city: "Irvine" });
  updateSession("c2", { city: "Tustin" });
  clearSession("c1");
  assert.equal(getSession("c1").city, undefined);
  assert.equal(getSession("c2").city, "Tustin");
  assert.equal(readRaw().c1, undefined);
});

test("clearSession on a user with no session is harmless", () => {
  assert.doesNotThrow(() => clearSession("nobody-here"));
});

test("a session idle more than 6 hours starts over", () => {
  const data = fs.existsSync(FILE) ? readRaw() : {};
  data.idle = { city: "Irvine", conversationStep: 3, asked: ["city"], page: 4, updatedAt: Date.now() - 7 * HOUR };
  writeRaw(data);
  const s = getSession("idle");
  assert.equal(s.city, undefined);
  assert.equal(s.page, 1);
  assert.deepEqual(s.asked, []);
});

test("a session idle just under 6 hours is kept", () => {
  const data = readRaw();
  data.recent = { city: "Irvine", conversationStep: 1, asked: [], page: 1, updatedAt: Date.now() - 5.9 * HOUR };
  writeRaw(data);
  assert.equal(getSession("recent").city, "Irvine");
});

test("updating an expired session drops the old fields instead of reviving them", () => {
  const data = readRaw();
  data.stale = { city: "Irvine", beds: 4, conversationStep: 3, asked: ["city"], page: 3, updatedAt: Date.now() - 24 * HOUR };
  writeRaw(data);
  const s = updateSession("stale", { maxPrice: 800_000 });
  assert.equal(s.maxPrice, 800_000);
  assert.equal(s.city, undefined);
  assert.equal(s.beds, undefined);
  assert.equal(s.page, 1);
});

test("a corrupt sessions file gives fresh sessions, and the next update repairs it", () => {
  fs.writeFileSync(FILE, "{{{ broken");
  assert.equal(getSession("anyone").city, undefined);
  updateSession("anyone", { city: "Irvine" });
  assert.equal(getSession("anyone").city, "Irvine");
  assert.doesNotThrow(readRaw);
});
