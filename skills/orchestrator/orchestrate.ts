import { orchestrate } from "../../src/orchestrator.ts";
import { closePool } from "../../src/db.ts";

// Week 9 single entry point. Usage: node orchestrate.ts [--user <id>] [--debug] "<message>"
// --debug prints how the message was routed (to stderr).
const args = process.argv.slice(2);
let userId = "default";
if (args[0] === "--user") {
  userId = args[1];
  args.splice(0, 2);
}
const debug = args.includes("--debug");
const message = args.filter((a) => a !== "--debug").join(" ");
if (!message || !userId) {
  console.error('Usage: node orchestrate.ts [--user <id>] [--debug] "<message>"');
  process.exit(1);
}

try {
  const { route, text } = await orchestrate(message, userId);
  if (debug) console.error(`[route] ${route.intent} -> ${route.agents.join(" + ") || "none"} (by ${route.by})`);
  console.log(text);
} finally {
  await closePool();
}
