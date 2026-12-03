import crypto from "node:crypto";
import { orchestrate } from "./orchestrator.ts";
import { redact } from "./email.ts";

// Week 10: the WhatsApp layer. The OpenClaw plugin (whatsapp-plugin/) hands
// every WhatsApp DM to onWhatsAppMessage and sends back whatever it returns:
//   WhatsApp -> OpenClaw channel -> idx-whatsapp plugin -> onWhatsAppMessage
//            -> orchestrate() -> agents -> MySQL -> formatted reply -> WhatsApp

export const ERROR_REPLY = "Sorry, I hit an issue. Please try again.";
const MAX_CHARS = 4000; // keeps one reply readable on a phone (WhatsApp allows ~65k)

// Each WhatsApp sender gets their own conversation (search, last results, last
// city). The phone number itself isn't stored: sessions are keyed by a short hash.
export function userIdFor(senderId: string) {
  return "wa:" + crypto.createHash("sha256").update(senderId.replace(/[^\d+]/g, "")).digest("hex").slice(0, 16);
}

// WhatsApp only understands *bold*, _italic_, ~strike~ and ```code```. Agent
// text is already in that style, but LLM answers (RAG) can come back as
// Markdown; this converts or removes what WhatsApp would show as raw symbols.
export function formatForWhatsApp(text: string): string {
  let out = text
    .replace(/\r\n/g, "\n")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")                      // **bold** -> *bold*
    .replace(/__(.+?)__/g, "_$1_")                          // __italic__ -> _italic_
    .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, "*$1*")             // # Heading -> *Heading*
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 ($2)")  // [text](url) -> text (url)
    .replace(/^(\s*)[*+]\s+/gm, "$1• ")                     // * item -> • item (a leading * would start bold)
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*\n?/gm, "") // table separator rows
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, row: string) => row.split("|").map((c) => c.trim()).filter(Boolean).join(" · "))
    .replace(/\*\*/g, "")                                   // stray unmatched **
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (out.length > MAX_CHARS) {
    const cut = out.lastIndexOf("\n\n", MAX_CHARS);
    out = out.slice(0, cut > MAX_CHARS / 2 ? cut : MAX_CHARS).trimEnd() + "\n\n_(Reply cut short. Ask for less at once, or say \"more\".)_";
  }
  return out;
}

// The handbook's message handler. Never throws: a failure becomes a short
// apology for the user, and the details go to the log (never the user's keys).
// `run` is the orchestrator; tests pass a failing one to check the error reply.
export async function onWhatsAppMessage(message: string, userId: string,
  run: (text: string, userId: string) => Promise<{ text: string }> = orchestrate): Promise<string> {
  const text = message.trim();
  if (!text) return "Send me a message like \"3 bed homes in Irvine under 1.5M\" or \"Are prices rising in Pasadena?\"";
  try {
    const result = await run(text, userId);
    return formatForWhatsApp(result.text) || ERROR_REPLY;
  } catch (err) {
    console.error(`Orchestration error: ${redact((err as Error).message)}`);
    return ERROR_REPLY;
  }
}
