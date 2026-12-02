// Week 10 OpenClaw plugin: WhatsApp -> orchestrate() -> WhatsApp.
//
// It takes over reply generation (the `reply_dispatch` hook) for WhatsApp DMs:
// shows the typing indicator, runs the orchestrator, and sends its reply
// verbatim. The LLM agent never sees these messages, so it can't skip the
// orchestrator or rewrite its answer (both happened in Week 9). Slash
// commands (/new, /status, ...), groups, and other channels fall through to
// OpenClaw as before.
//
// OpenClaw loads plugins as CommonJS, so this file must not use `import.meta`
// or import the repo's ESM code (src/). Everything else runs in handle.ts, a
// normal Node process.
import { execFile } from "node:child_process";
import path from "node:path";

const ERROR_REPLY = "Sorry, I hit an issue. Please try again.";
const TIMEOUT_MS = 90_000;
const TIMEOUT_REPLY = "Sorry, that took too long. Please try again, or ask for something narrower.";

// One message at a time per user, in order, so quick follow-ups ("more")
// never race on the same session.
const queues = new Map<string, Promise<unknown>>();
function enqueue<T>(key: string, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(job, job);
  queues.set(key, next.catch(() => {}));
  return next;
}

// Runs the handler in its own Node process: a slow query or a crash can't
// block or take down the gateway, and every message gets a fresh DB pool.
function runHandler(handler: string, sender: string, message: string, log: (m: string) => void): Promise<string> {
  return new Promise((resolve) => {
    execFile(process.execPath, [handler, sender, message],
      { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, cwd: path.dirname(handler) },
      (err, stdout, stderr) => {
        if (stderr.trim()) log(`idx-whatsapp: ${stderr.trim().slice(0, 500)}`);
        if (err) {
          log(`idx-whatsapp: handler failed (${err.killed ? "timeout" : err.code ?? err.message})`);
          resolve(err.killed ? TIMEOUT_REPLY : ERROR_REPLY);
        } else {
          resolve(stdout.trim() || ERROR_REPLY);
        }
      });
  });
}

const plugin = {
  id: "idx-whatsapp",
  name: "IDX WhatsApp",
  description: "Answers WhatsApp DMs with the IDX real estate orchestrator directly.",
  register(api: any) {
    const log = (m: string) => (api.logger?.warn ?? console.error)(m);
    const handler = path.join(api.rootDir ?? path.dirname(api.source), "handle.ts");

    api.on("reply_dispatch", async (event: any, ctx: any) => {
      const c = event.ctx ?? {};
      const channel = String(c.OriginatingChannel ?? c.Provider ?? c.Surface ?? event.originatingChannel ?? "").toLowerCase();
      if (channel !== "whatsapp") return;
      if (/group|channel/i.test(String(c.ChatType ?? event.originatingChatType ?? ""))) return;
      const text = String(c.commandText ?? c.CommandBody ?? c.RawBody ?? c.Body ?? "").trim();
      if (!text || text.startsWith("/") || text.startsWith("[OpenClaw")) return;
      if (event.suppressUserDelivery || event.sendPolicy === "deny") return;
      const sender = String(c.SenderE164 ?? c.SenderId ?? c.From ?? "");
      if (!sender) return;

      await ctx.onReplyStart?.(); // WhatsApp "typing..." while the agents work
      const reply = await enqueue(sender, () => runHandler(handler, sender, text, log));

      const queuedFinal = ctx.dispatcher.sendFinalReply({ text: reply });
      const counts = ctx.dispatcher.getQueuedCounts();
      ctx.recordProcessed("completed", { reason: "idx_orchestrator" });
      ctx.markIdle("message_completed");
      return { handled: true, queuedFinal, counts };
    });
  },
};

export default plugin;
