import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import nodemailer from "nodemailer";
import { jsonStore } from "./store.ts";
import type { ListingRow } from "./listings.ts";
import type { MarketStats, WeeklySnapshot } from "./market.ts";
import type { CompCheck } from "./recommend.ts";
import { compLine } from "./format.ts";

// Week 11: email with a human-approval gate. Nothing is ever sent on the
// assistant's own initiative:
//   1. An agent drafts the email -> status "pending_approval", preview shown in WhatsApp.
//   2. The user names one recipient and replies "send" -> the draft is approved.
//   3. sendApprovedEmail refuses anything that isn't an approved, unchanged,
//      freshly approved draft.

export type EmailKind = "listings" | "property-summary" | "recommendation-digest" | "market-report" | "listing-alert";
export type EmailContent = { subject: string; text: string; html: string };
export type DraftStatus = "pending_approval" | "approved" | "sent" | "cancelled";
export type EmailDraft = EmailContent & {
  id: string;
  kind: EmailKind;
  to: string | null;
  createdAt: number;
  listingIds: string[];      // listings in the email (listing alerts remember them so they aren't re-sent)
  status: DraftStatus;
  approvedAt?: number;
  approvedHash?: string;     // to + subject + body at approval; sending checks nothing changed since
};

export const DRAFT_TTL_MS = 30 * 60 * 1000;       // an unapproved draft expires after 30 minutes
const APPROVAL_TTL_MS = 60 * 1000;                  // an approval is used right away, or not at all
export const MAX_EMAIL_LISTINGS = 10;
const dailyLimit = () => Number(process.env.IDX_EMAIL_DAILY_LIMIT ?? 20); // sends per user per 24 h

// ---------------------------------------------------------------- safety helpers

export class GuardrailError extends Error {}

// Removes secrets from any text that might be logged or shown to the user:
// every env value whose name looks secret, and anything shaped like an API key.
export function redact(text: string) {
  let out = String(text);
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 6 && /KEY|PASSWORD|PASS|SECRET|TOKEN/i.test(name)) out = out.split(value).join("[redacted]");
  }
  return out.replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, "[redacted]");
}

export const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
export function isValidRecipient(to: unknown): to is string {
  return typeof to === "string" && to.length <= 254 && new RegExp(`^${EMAIL_ADDRESS.source}$`).test(to);
}

// One recipient per email: the assistant isn't a bulk mailer.
export function recipientFrom(text: string): { to: string | null; error?: string } {
  const found = [...new Set(text.match(EMAIL_ADDRESS) ?? [])];
  if (found.length > 1) return { to: null, error: "I can only send each email to one address. Reply with the one address it should go to." };
  return { to: found[0] ?? null };
}

const escapeHtml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Subjects can't contain line breaks (that's how header injection works).
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
const hashOf = (d: Pick<EmailDraft, "to" | "subject" | "text" | "html">) =>
  crypto.createHash("sha256").update(JSON.stringify([d.to, d.subject, d.text, d.html])).digest("hex");

// ---------------------------------------------------------------- templates

const money = (n: number | null | undefined) => (n == null ? "?" : "$" + Math.round(n).toLocaleString("en-US"));
const typeName = (t: string | null) => (t ? t.replace(/([a-z])([A-Z])/g, "$1 $2") : null);
const monthName = (m: string) => new Date(`${m}-15`).toLocaleString("en-US", { month: "short", year: "numeric" });

export type EmailListing = { row: ListingRow; comps?: CompCheck | null; photo?: string | null; score?: number };
export type EmailParts = {
  subject: string;
  intro: string;
  listings?: EmailListing[];
  stats?: MarketStats | null;
  weekly?: WeeklySnapshot | null;
  takeaway?: string | null;
  outro: string;
  dataNote: string;
};

function listingLines(l: EmailListing, i: number) {
  const r = l.row;
  return [
    `${i + 1}. ${r.L_Address}, ${r.L_City} ${r.L_Zip}`,
    `   ${money(r.price)} · ${r.beds ?? "?"} bd / ${r.baths == null ? "?" : Number(r.baths)} ba · ${r.sqft ? r.sqft.toLocaleString("en-US") + " sqft" : "size n/a"}` +
      (r.type ? ` · ${typeName(r.type)}` : ""),
    l.score != null ? `   Similarity: ${Math.round(l.score)}/100` : null,
    l.comps ? `   ${compLine(l.comps).replace(/\*/g, "")}` : null,
    `   MLS# ${r.L_DisplayId}${r.DaysOnMarket != null ? ` · ${r.DaysOnMarket} days on market` : ""}`,
  ].filter((x) => x != null) as string[];
}

function marketLines(s: MarketStats, w?: WeeklySnapshot | null) {
  const lines = [
    `${s.area}${s.type ? ` ${typeName(s.type)}` : ""} market (${s.sales.toLocaleString("en-US")} sales in the last ${s.months} months, data through ${s.dataThrough})`,
    `- Median sale price: ${money(s.medianPrice)}`,
    `- Median price per sqft: ${money(s.medianPpsf)}`,
    `- Typical days on market: ${s.medianDom ?? "?"}`,
    `- Homes sell at about ${s.saleToListPct?.toFixed(0) ?? "?"}% of asking${s.overAskingPct != null ? `; ${s.overAskingPct.toFixed(0)}% sold over asking` : ""}`,
    `- Active listings: ${s.activeListings.toLocaleString("en-US")}${s.monthsOfSupply != null ? ` (~${s.monthsOfSupply.toFixed(1)} months of supply${s.market ? `, ${s.market} market` : ""})` : ""}`,
  ];
  if (w) {
    lines.push("", `This week (7 days ending ${w.weekEnding}): ${w.sales} sale${w.sales === 1 ? "" : "s"}` +
      (w.medianPrice != null ? `, median ${money(w.medianPrice)}` : "") +
      ` (week before: ${w.prevSales}${w.prevMedianPrice != null ? `, median ${money(w.prevMedianPrice)}` : ""})`);
    if (w.top) lines.push(`Top sale this week: ${w.top.address}, ${money(w.top.price)}`);
  }
  if (s.trend.length) {
    lines.push("", "Monthly median sale price:");
    for (const m of s.trend.slice(-6)) lines.push(`- ${monthName(m.month)}${m.partial ? " (partial)" : ""}: ${money(m.medianPrice)} · ${m.sales} sales`);
  }
  return lines;
}

// Builds the plain-text and HTML versions of an email from the same parts. Every
// value from the database is HTML-escaped, so listing text can't inject markup.
export function renderEmail(p: EmailParts): EmailContent {
  const signoff = ["Best regards,", process.env.EMAIL_FROM_NAME || "Your real estate agent"];
  const text: string[] = ["Hi,", "", p.intro, ""];
  (p.listings ?? []).forEach((l, i) => text.push(...listingLines(l, i), ""));
  if (p.stats) text.push(...marketLines(p.stats, p.weekly), "");
  if (p.takeaway) text.push(p.takeaway.replace(/\*/g, ""), "");
  text.push(p.outro, "", ...signoff, "", `--`, p.dataNote);

  const css = {
    card: "border:1px solid #ddd;border-radius:8px;padding:12px;margin:0 0 12px",
    muted: "color:#666;font-size:13px",
  };
  const html: string[] = [`<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.45;color:#222;max-width:640px">`,
    `<p>Hi,</p>`, `<p>${escapeHtml(p.intro)}</p>`];
  (p.listings ?? []).forEach((l, i) => {
    const [title, ...rest] = listingLines(l, i);
    html.push(`<div style="${css.card}">`,
      l.photo ? `<img src="${escapeHtml(l.photo)}" alt="" width="280" style="display:block;border-radius:6px;margin-bottom:8px">` : "",
      `<b>${escapeHtml(title)}</b><br>`,
      rest.map((line) => `<span${line.includes("MLS#") ? ` style="${css.muted}"` : ""}>${escapeHtml(line.trim())}</span>`).join("<br>"),
      `</div>`);
  });
  if (p.stats) {
    const [head, ...rest] = marketLines(p.stats, p.weekly);
    html.push(`<h3 style="margin:16px 0 6px">${escapeHtml(head)}</h3>`,
      rest.map((line) => (line === "" ? "<br>" : `${escapeHtml(line)}<br>`)).join(""));
  }
  if (p.takeaway) html.push(`<p><b>${escapeHtml(p.takeaway.replace(/\*/g, ""))}</b></p>`);
  html.push(`<p>${escapeHtml(p.outro)}</p>`, `<p>${signoff.map(escapeHtml).join("<br>")}</p>`,
    `<p style="${css.muted}">${escapeHtml(p.dataNote)}</p>`, `</div>`);

  return { subject: oneLine(p.subject), text: text.join("\n"), html: html.filter(Boolean).join("\n") };
}

// ---------------------------------------------------------------- step 1: draft

// The handbook's draftEmail: a draft is only ever "pending_approval".
export function draftEmail(to: string | null, content: EmailContent, kind: EmailKind, listingIds: string[] = []) {
  const draft: EmailDraft = {
    ...content, subject: oneLine(content.subject),
    id: crypto.randomBytes(4).toString("hex"), kind,
    to: isValidRecipient(to) ? to : null,
    createdAt: Date.now(), listingIds, status: "pending_approval",
  };
  return { draft, status: draft.status };
}

// ---------------------------------------------------------------- step 2: send

type Transport = { sendMail(msg: Record<string, unknown>): Promise<{ messageId?: string; message?: Buffer | string }> };
let transportOverride: Transport | null | undefined;
// Tests swap in a fake transport; `undefined` goes back to the real one.
export function useTransport(t: Transport | null | undefined) { transportOverride = t; }

export const isDryRun = () => process.env.EMAIL_DRY_RUN === "1";
const OUTBOX = () => process.env.IDX_EMAIL_OUTBOX ?? path.join(import.meta.dirname, "..", "data", "outbox");

function transport(): Transport | null {
  if (transportOverride !== undefined) return transportOverride;
  if (isDryRun()) {
    // Builds the real message but saves it as an .eml file instead of delivering it.
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true });
    return {
      async sendMail(msg) {
        const info = await t.sendMail(msg);
        fs.mkdirSync(OUTBOX(), { recursive: true });
        fs.writeFileSync(path.join(OUTBOX(), `${Date.now()}.eml`), info.message as Buffer);
        return info;
      },
    };
  }
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) return null;
  return nodemailer.createTransport({ service: "gmail", auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD } });
}

// The handbook's sendApprovedEmail, with the gate enforced here too, so no
// caller can skip it: the draft must be approved, approved within the last
// minute, unchanged since approval, and addressed to exactly one valid address.
export async function sendApprovedEmail(draft: EmailDraft): Promise<string> {
  if (draft.status !== "approved" || !draft.approvedAt) throw new GuardrailError("This email hasn't been approved.");
  if (Date.now() - draft.approvedAt > APPROVAL_TTL_MS) throw new GuardrailError("The approval is too old. Reply \"send\" again.");
  if (draft.approvedHash !== hashOf(draft)) throw new GuardrailError("The email changed after it was approved.");
  if (!isValidRecipient(draft.to)) throw new GuardrailError("The email needs one valid recipient address.");
  const t = transport();
  if (!t) throw new GuardrailError("Email sending isn't set up yet (EMAIL_USER and EMAIL_PASSWORD in ~/.openclaw/.env).");
  const info = await t.sendMail({
    from: process.env.EMAIL_USER || "idx-assistant@localhost",
    to: draft.to, subject: oneLine(draft.subject), text: draft.text, html: draft.html,
  });
  return info.messageId ?? "(no id)";
}

// ---------------------------------------------------------------- per-user state

export type SavedSearch = { filters: Record<string, unknown>; label: string; to: string | null; savedAt: number; alerted: string[] };
type EmailState = { draft?: EmailDraft; savedSearch?: SavedSearch; sent?: number[] };

const store = jsonStore<EmailState>(process.env.IDX_EMAIL_FILE ?? path.join(os.homedir(), ".openclaw", "idx-email.json"));
const LOG_FILE = () => process.env.IDX_EMAIL_LOG ?? path.join(os.homedir(), ".openclaw", "idx-email-log.jsonl");

export const getEmailState = (userId: string): EmailState => store.read()[userId] ?? {};
export function updateEmailState(userId: string, fn: (s: EmailState) => void) {
  return store.update((all) => {
    const s = (all[userId] ??= {});
    fn(s);
    return s;
  });
}

// Every send attempt goes to an append-only log (no message bodies, no secrets).
function audit(entry: Record<string, unknown>) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE()), { recursive: true });
    fs.appendFileSync(LOG_FILE(), JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
  } catch {}
}

export function saveDraft(userId: string, draft: EmailDraft) {
  updateEmailState(userId, (s) => { s.draft = draft; });
}

const pendingDraft = (s: EmailState) => s.draft?.status === "pending_approval" ? s.draft : null;
const expired = (d: EmailDraft) => Date.now() - d.createdAt > DRAFT_TTL_MS;

// The WhatsApp preview of a draft. The body is shown exactly as it will be sent.
export function previewDraft(d: EmailDraft, note?: string) {
  const footer = d.to
    ? `Reply *send* to send it to ${d.to}, or *cancel* to discard it. Nothing is sent until you reply *send*.`
    : `Reply with your client's email address to address it (one address). Nothing is sent until you reply *send*.`;
  return [
    note ?? null,
    `📧 *Draft email* (not sent, waiting for your approval)`,
    `To: ${d.to ?? "_not set yet_"}`,
    `Subject: ${d.subject}`,
    "",
    d.text,
    "",
    "━━━━━━━━━━",
    footer,
    `_Drafts expire after ${DRAFT_TTL_MS / 60000} minutes._`,
  ].filter((x) => x != null).join("\n");
}

// Only these whole messages approve a send. "ok", "yes", "sure" or a message
// that merely contains "send" never do.
export const APPROVE = /^\s*(?:yes,?\s+)?(?:send|send it|send now|send the email|approve|approved|approve and send|confirm)\s*[.!]*\s*$/i;
const CANCEL = /^\s*(?:cancel|discard|don'?t send|do not send|delete|never ?mind|scrap)(?:\s+(?:it|that|this|the (?:email|draft)))?\s*[.!]*\s*$/i;
const MAYBE = /^\s*(?:ok(?:ay)?|yes|yeah|yep|sure|looks good|lgtm|perfect|great|go ahead|do it|sounds good)\s*[.!]*\s*$/i;
// A message that only gives an address ("jane@x.com", "send it to jane@x.com").
const ADDRESS_ONLY = /^\s*(?:(?:please\s+)?(?:send|email|address)?\s*(?:it|this|that|them|the email)?\s*(?:to|is)?:?\s*)?(?:my client(?:'s)? (?:email )?(?:is|at)?\s*)?\S+@\S+(?:\s*(?:,|;|and)?\s*\S+@\S+)*\s*(?:instead)?[.!]*\s*$/i;

// Replies to a pending draft: an address, "send" or "cancel". Returns null when
// the message isn't about the draft (it then goes to normal routing and the
// draft stays pending).
export async function handleEmailReply(text: string, userId: string): Promise<string | null> {
  const state = getEmailState(userId);
  const d = pendingDraft(state);

  if (APPROVE.test(text)) {
    if (!d) return "There's no email waiting to be sent. Ask me to draft one first, e.g. \"email these to my client\".";
    if (expired(d)) {
      updateEmailState(userId, (s) => { delete s.draft; });
      return "That draft expired (drafts last 30 minutes), so nothing was sent. Ask me to draft it again.";
    }
    if (!d.to) return "Who should it go to? Reply with your client's email address first. Nothing has been sent.";
    const recent = (state.sent ?? []).filter((t) => Date.now() - t < 86_400_000);
    if (recent.length >= dailyLimit()) return `Daily limit reached (${dailyLimit()} emails in 24 hours). Nothing was sent; the draft is kept.`;

    // Approve under the lock: a second "send" arriving at the same moment finds
    // the draft already approved and can't send it twice.
    const approved = updateEmailState(userId, (s) => {
      if (s.draft?.id === d.id && s.draft.status === "pending_approval") {
        s.draft.status = "approved";
        s.draft.approvedAt = Date.now();
        s.draft.approvedHash = hashOf(s.draft);
      }
    }).draft;
    if (!approved || approved.id !== d.id || approved.approvedHash == null || approved.status !== "approved") {
      return "That email is already being sent.";
    }
    try {
      const messageId = await sendApprovedEmail(approved);
      updateEmailState(userId, (s) => {
        if (s.draft?.id === d.id) delete s.draft;
        s.sent = [...(s.sent ?? []).filter((t) => Date.now() - t < 86_400_000), Date.now()];
        if (d.kind === "listing-alert" && s.savedSearch) s.savedSearch.alerted = [...new Set([...s.savedSearch.alerted, ...d.listingIds])];
      });
      audit({ event: "sent", user: userId, to: d.to, subject: d.subject, kind: d.kind, draftId: d.id, messageId, dryRun: isDryRun() });
      return `✅ *Email sent* to ${d.to}\nSubject: ${d.subject}` +
        (isDryRun() ? "\n_(Dry run: the message was saved to the outbox folder, not delivered.)_" : "");
    } catch (err) {
      const reason = redact((err as Error).message);
      updateEmailState(userId, (s) => {
        if (s.draft?.id === d.id) { s.draft.status = "pending_approval"; delete s.draft.approvedAt; delete s.draft.approvedHash; }
      });
      audit({ event: "failed", user: userId, to: d.to, kind: d.kind, draftId: d.id, reason });
      console.error(`Email send failed: ${reason}`);
      return `⚠️ Not sent: ${err instanceof GuardrailError ? reason : "the email server returned an error."} The draft is kept: reply *send* to try again or *cancel* to discard it.`;
    }
  }

  if (!d) return null;
  if (CANCEL.test(text)) {
    updateEmailState(userId, (s) => { if (s.draft?.id === d.id) s.draft.status = "cancelled"; });
    return "🗑 Draft discarded. Nothing was sent.";
  }
  if (ADDRESS_ONLY.test(text)) {
    if (expired(d)) return null;
    const { to, error } = recipientFrom(text);
    if (error) return error;
    if (!to) return null;
    // Changing the recipient never sends: the user sees the draft again and approves it.
    updateEmailState(userId, (s) => { if (s.draft?.id === d.id) s.draft.to = to; });
    return `📧 Recipient set: *${to}*\nSubject: ${d.subject}\n\nReply *send* to send it, or *cancel* to discard it. Nothing has been sent.`;
  }
  // "ok" / "yes" / "looks good" are not approval: only "send" sends.
  if (MAYBE.test(text)) {
    return d.to
      ? `To send "${d.subject}" to ${d.to}, reply *send* (just that word). Nothing has been sent.`
      : "Reply with your client's email address first, then *send*. Nothing has been sent.";
  }
  return null;
}
