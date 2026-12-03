import fs from "node:fs";
import path from "node:path";

// A small JSON file shared by several processes (each WhatsApp message runs in
// its own process since Week 10). Writes are atomic (temp file + rename) and
// every read-modify-write holds a lock, so two users' updates can't overwrite
// each other. Used for sessions (session.ts) and email drafts (email.ts).

const pause = new Int32Array(new SharedArrayBuffer(4));

export function jsonStore<T>(file: string) {
  const lock = `${file}.lock`;

  function read(): Record<string, T> {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  }

  // Write to a temp file and rename it over the old one, so a reader never sees
  // a half-written file.
  function write(data: Record<string, T>) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  // The lock is a directory, since mkdir is atomic.
  function withLock<R>(fn: () => R): R {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let waited = 0; ; waited += 5) {
      try {
        fs.mkdirSync(lock);
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        // A lock older than 5s was left by a crashed process: take it over.
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmdirSync(lock); } catch {}
        if (waited > 10_000) throw new Error(`Timed out waiting for the lock on ${path.basename(file)}`);
        Atomics.wait(pause, 0, 0, 5);
      }
    }
    try {
      return fn();
    } finally {
      fs.rmdirSync(lock);
    }
  }

  return {
    read,
    // Reads the file, lets `fn` change it, and writes it back, all under the lock.
    update<R>(fn: (data: Record<string, T>) => R): R {
      return withLock(() => {
        const data = read();
        const result = fn(data);
        write(data);
        return result;
      });
    },
  };
}
