// The shared JSON store (src/store.ts) that sessions and email drafts live in:
// reads, atomic writes, the directory lock, stale-lock takeover, and several
// processes updating the same file at once. Offline; files go to a temp dir.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { jsonStore } from "../src/store.ts";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-store-"));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

let n = 0;
const fresh = () => path.join(tmpDir, `store-${++n}.json`);

test("read: a missing file is an empty object", () => {
  assert.deepEqual(jsonStore(fresh()).read(), {});
});

test("read: a corrupt or empty file is an empty object instead of a crash", () => {
  const file = fresh();
  fs.writeFileSync(file, "{ not json");
  assert.deepEqual(jsonStore(file).read(), {});
  fs.writeFileSync(file, "");
  assert.deepEqual(jsonStore(file).read(), {});
});

test("update: writes the change, returns fn's result, and a new store sees it", () => {
  const file = fresh();
  const store = jsonStore<{ count: number }>(file);
  const result = store.update((data) => { data.a = { count: 1 }; return "done"; });
  assert.equal(result, "done");
  assert.deepEqual(store.read(), { a: { count: 1 } });
  assert.deepEqual(jsonStore(file).read(), { a: { count: 1 } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { a: { count: 1 } });
});

test("update: keeps other keys", () => {
  const store = jsonStore<number>(fresh());
  store.update((d) => { d.a = 1; });
  store.update((d) => { d.b = 2; });
  store.update((d) => { delete d.a; });
  assert.deepEqual(store.read(), { b: 2 });
});

test("update: creates missing parent directories", () => {
  const file = path.join(tmpDir, "deep", "er", "still", "store.json");
  jsonStore<number>(file).update((d) => { d.x = 1; });
  assert.deepEqual(jsonStore<number>(file).read(), { x: 1 });
});

test("update: leaves no lock directory or temp file behind", () => {
  const file = fresh();
  jsonStore<number>(file).update((d) => { d.x = 1; });
  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.startsWith(path.basename(file)) && f !== path.basename(file));
  assert.deepEqual(leftovers, []);
});

test("update: if fn throws, the error propagates, the file is unchanged and the lock is released", () => {
  const file = fresh();
  const store = jsonStore<number>(file);
  store.update((d) => { d.x = 1; });
  assert.throws(() => store.update((d) => { d.x = 99; throw new Error("boom"); }), /boom/);
  assert.deepEqual(store.read(), { x: 1 });
  assert.equal(fs.existsSync(`${file}.lock`), false);
  store.update((d) => { d.x = 2; }); // would time out if the lock had been left behind
  assert.deepEqual(store.read(), { x: 2 });
});

test("update: recovers from a corrupt file by starting over", () => {
  const file = fresh();
  fs.writeFileSync(file, "garbage");
  jsonStore<number>(file).update((d) => { d.ok = 1; });
  assert.deepEqual(jsonStore<number>(file).read(), { ok: 1 });
});

test("update: a lock left by a crashed process (> 5s old) is taken over", () => {
  const file = fresh();
  const lock = `${file}.lock`;
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  const started = Date.now();
  jsonStore<number>(file).update((d) => { d.x = 1; });
  assert.ok(Date.now() - started < 2000, "should not wait for a stale lock");
  assert.deepEqual(jsonStore<number>(file).read(), { x: 1 });
  assert.equal(fs.existsSync(lock), false);
});

test("update: nested updates on different files don't block each other", () => {
  const a = jsonStore<number>(fresh());
  const b = jsonStore<number>(fresh());
  a.update((da) => { da.x = 1; b.update((db) => { db.y = 2; }); });
  assert.deepEqual(a.read(), { x: 1 });
  assert.deepEqual(b.read(), { y: 2 });
});

test("the file is pretty-printed JSON (readable when debugging)", () => {
  const file = fresh();
  jsonStore<{ a: number }>(file).update((d) => { d.k = { a: 1 }; });
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify({ k: { a: 1 } }, null, 2));
});

test("unicode and nested values round-trip", () => {
  const store = jsonStore<unknown>(fresh());
  const value = { name: "Señora Ñúñez 🏠", list: [1, "two", { three: null }], flag: false };
  store.update((d) => { d.v = value; });
  assert.deepEqual(store.read().v, value);
});

test("concurrency: 4 processes x 25 increments of one counter lose no updates", async () => {
  const file = fresh();
  const storeUrl = new URL("../src/store.ts", import.meta.url).href;
  const script = `
    import { jsonStore } from ${JSON.stringify(storeUrl)};
    const s = jsonStore(${JSON.stringify(file)});
    for (let i = 0; i < 25; i++) s.update((d) => { d.count = (d.count ?? 0) + 1; d["p" + process.pid] = (d["p" + process.pid] ?? 0) + 1; });
  `;
  const run = promisify(execFile);
  await Promise.all(Array.from({ length: 4 }, () => run(process.execPath, ["--input-type=module", "-e", script])));
  const data = jsonStore<number>(file).read();
  assert.equal(data.count, 100);
  const perProcess = Object.entries(data).filter(([k]) => k.startsWith("p")).map(([, v]) => v);
  assert.deepEqual(perProcess, [25, 25, 25, 25]);
  assert.equal(fs.existsSync(`${file}.lock`), false);
});
