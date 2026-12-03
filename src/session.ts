import os from "node:os";
import path from "node:path";
import type { ListingRow } from "./listings.ts";
import { jsonStore } from "./store.ts";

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
  lastShownBy?: "search" | "recommend"; // which agent produced lastShown (Week 11 email wording)
  similarTo?: string;   // address of the home the last recommendations were similar to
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
// file instead of the handbook's in-memory Map (with locking and atomic writes,
// see store.ts). IDX_SESSIONS_FILE overrides the location (used by the tests).
const SESSIONS_FILE = process.env.IDX_SESSIONS_FILE
  ?? path.join(os.homedir(), ".openclaw", "idx-sessions.json");

// A session idle this long is treated as a new conversation.
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

const store = jsonStore<UserSession>(SESSIONS_FILE);

const newSession = (): UserSession => ({ conversationStep: 0, asked: [], page: 1, updatedAt: Date.now() });

export function getSession(userId: string): UserSession {
  const session = store.read()[userId];
  if (!session || Date.now() - session.updatedAt > SESSION_TTL_MS) return newSession();
  return session;
}

export function updateSession(userId: string, updates: Partial<UserSession>) {
  return store.update((sessions) => {
    const current = sessions[userId];
    const base = !current || Date.now() - current.updatedAt > SESSION_TTL_MS ? newSession() : current;
    sessions[userId] = { ...base, ...updates, updatedAt: Date.now() };
    return sessions[userId];
  });
}

export function clearSession(userId: string) {
  store.update((sessions) => {
    delete sessions[userId];
  });
}
