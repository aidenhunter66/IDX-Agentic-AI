// Child-process entry for the plugin: node handle.ts <sender> <message>
// The sender's number is turned into a hashed session key here (userIdFor).
// Prints the WhatsApp reply. onWhatsAppMessage never throws, so the exit code
// is only non-zero if Node itself fails.
import { onWhatsAppMessage, userIdFor } from "../src/whatsapp.ts";
import { closePool } from "../src/db.ts";

const [sender, ...words] = process.argv.slice(2);
try {
  process.stdout.write(await onWhatsAppMessage(words.join(" "), userIdFor(sender)));
} finally {
  await closePool();
}
