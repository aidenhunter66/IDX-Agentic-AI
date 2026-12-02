import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ListingRow } from "./listings.ts";

export interface UserSession {
  city?: string;
  maxPrice?: number;
  beds?: number;
  baths?: number;
  sqft?: number;
  type?: string;
  pool?: string;
  hasView?: string;
  lastResults?: ListingRow[];
  // Numbered listings last shown by any skill, so "similar to #2" can be resolved.
  lastShown?: { n: number; listingId: string }[];
  conversationStep: number;
  asked: string[];      // follow-up questions already asked, so each is asked once
  pending?: string;     // field the last reply was asking about, if any
  pendingAgent?: string; // orchestrator agent that asked the user something (e.g. market asked "which city?")
  lastArea?: string;     // city/ZIP of the last market answer, for "how about condos?" follow-ups
  lastAgent?: string;    // agent that answered last, for "what about condos?" follow-ups
  page: number;         // results page last shown
  updatedAt: number;
}

// Every skill call is a new `node` process, so sessions are kept in a JSON
// file instead of the handbook's in-memory Map. IDX_SESSIONS_FILE overrides
// the location (used by the tests).
const SESSIONS_FILE = process.env.IDX_SESSIONS_FILE
  ?? path.join(os.homedir(), ".openclaw", "idx-sessions.json");

// A session idle this long is treated as a new conversation.
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function load(): Record<string, UserSession> {
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8"));
  } catch {
    return {};
  }
}

// Write to a temp file and rename it over the old one, so a reader never sees
// a half-written file.
function save(sessions: Record<string, UserSession>) {
  fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
  const tmp = `${SESSIONS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2));
  fs.renameSync(tmp, SESSIONS_FILE);
}

// WhatsApp messages from different people are handled in separate processes
// at the same time (Week 10). Each read-modify-write holds a lock (a directory,
// since mkdir is atomic) so one user's update can't overwrite another's.
const LOCK = `${SESSIONS_FILE}.lock`;
const pause = new Int32Array(new SharedArrayBuffer(4));
function withLock<T>(fn: () => T): T {
  fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
  for (let waited = 0; ; waited += 5) {
    try {
      fs.mkdirSync(LOCK);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      // A lock older than 5s was left by a crashed process: take it over.
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 5000) fs.rmdirSync(LOCK); } catch {}
      if (waited > 10_000) throw new Error("Timed out waiting for the sessions file lock");
      Atomics.wait(pause, 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmdirSync(LOCK);
  }
}

const newSession = (): UserSession => ({ conversationStep: 0, asked: [], page: 1, updatedAt: Date.now() });

export function getSession(userId: string): UserSession {
  const session = load()[userId];
  if (!session || Date.now() - session.updatedAt > SESSION_TTL_MS) return newSession();
  return session;
}

export function updateSession(userId: string, updates: Partial<UserSession>) {
  return withLock(() => {
    const sessions = load();
    const current = sessions[userId];
    const base = !current || Date.now() - current.updatedAt > SESSION_TTL_MS ? newSession() : current;
    sessions[userId] = { ...base, ...updates, updatedAt: Date.now() };
    save(sessions);
    return sessions[userId];
  });
}

export function clearSession(userId: string) {
  withLock(() => {
    const sessions = load();
    delete sessions[userId];
    save(sessions);
  });
}
